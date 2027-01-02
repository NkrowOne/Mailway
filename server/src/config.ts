import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dataDir = process.env.MAILWAY_DATA_DIR
  ? path.resolve(process.env.MAILWAY_DATA_DIR)
  : path.resolve(process.cwd(), 'data');

fs.mkdirSync(dataDir, { recursive: true });

/**
 * Clave maestra del panel: firma sesiones y cifra secretos (contraseñas de
 * aplicación SMTP, credenciales del motor). Se genera una vez y se persiste
 * en el volumen de datos; MAILWAY_SECRET la sobreescribe si se define.
 */
function loadSecret(): string {
  const fromEnv = process.env.MAILWAY_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  const secretFile = path.join(dataDir, '.secret');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 16) return existing;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

const port = Number(process.env.PORT || 4100);

/**
 * URL interna de este panel para Traefik. Skyway nombra el contenedor
 * `skyway-<proyecto>-<servicio>` e inyecta ambos nombres en el entorno, así
 * que desplegado con Skyway se deduce sin que nadie tenga que mirarlo.
 */
function detectPanelBackend(): string {
  const explicit = process.env.MAILWAY_PANEL_BACKEND_URL?.trim();
  if (explicit) return explicit;
  const project = process.env.SKYWAY_PROJECT?.trim();
  const service = process.env.SKYWAY_SERVICE?.trim();
  if (project && service) return `http://skyway-${project}-${service}:${port}`;
  return '';
}

/** Valor de `trustProxy` que recibe Fastify. */
export type TrustProxy = boolean | string | ((address: string, hop: number) => boolean);

/**
 * Cuántos proxies hay delante del panel. Con `true`, Fastify se creería la
 * primera IP de X-Forwarded-For, que la pone el propio cliente: cualquiera
 * podría cambiar de IP en cada intento y saltarse los límites de intentos.
 * Por defecto se confía en un salto (Traefik, el despliegue normal).
 */
export function parseTrustProxy(raw = process.env.MAILWAY_TRUST_PROXY?.trim()): TrustProxy {
  if (!raw) return confiarEnSaltos(1);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^\d+$/.test(raw)) return confiarEnSaltos(Number(raw));
  return raw; // lista de IPs o CIDR separadas por comas
}

/**
 * Un número de saltos se entrega a Fastify como función. Desde la 5.12.5,
 * Fastify no admite un número (no puede saber si el par inmediato es un
 * proxy) y deja de creer X-Forwarded-*: todas las peticiones parecerían
 * venir de Traefik, con un único cupo de intentos por IP para todo el mundo,
 * la IP de Traefik en la actividad y los enlaces en http. La función conserva
 * el modelo de siempre: se confía en los `saltos` más cercanos al panel, al
 * que solo se llega por Traefik o por las redes internas de Docker (ver
 * docs/SEGURIDAD.md). Con 0 no se confía en ningún proxy, como antes.
 */
function confiarEnSaltos(saltos: number): TrustProxy {
  if (saltos === 0) return false;
  return (_address, hop) => hop < saltos;
}

export const config = {
  /** Versión publicada; va sincronizada con los package.json y la documentación. */
  version: '1.17.1',
  port,
  trustProxy: parseTrustProxy(),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  dbPath: path.join(dataDir, 'mailway.db'),
  secret: loadSecret(),
  /** Fuerza el motor de demostración (sin servidor de correo real). */
  demoMode: process.env.MAILWAY_DEMO === '1',
  /**
   * Valores iniciales para el asistente de configuración; útiles cuando el
   * stack se levanta con docker-compose y ya se sabe dónde está Stalwart.
   */
  engineDefaults: {
    url: process.env.STALWART_URL || '',
    adminUser: process.env.STALWART_ADMIN_USER || 'admin',
    adminPassword: process.env.STALWART_ADMIN_PASSWORD || '',
    smtpHost: process.env.STALWART_SMTP_HOST || '',
    smtpPort: Number(process.env.STALWART_SMTP_PORT || 587),
  },
  webmailUrlDefault: process.env.MAILWAY_WEBMAIL_URL || '',
  /**
   * URL pública del panel (enlaces de configuración, autoconfiguración).
   * Skyway inyecta PUBLIC_URL en los servicios con dominio.
   */
  panelUrlDefault: (process.env.MAILWAY_PANEL_URL || process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  /**
   * Token de puesta en marcha: si se define, crear el primer administrador
   * lo exige. Evita que el primer visitante de un panel recién publicado se
   * quede con la instancia. El instalador lo genera y lo muestra.
   */
  setupToken: process.env.MAILWAY_SETUP_TOKEN?.trim() || '',
  /**
   * Secreto compartido con el webmail (Roundcube) para su complemento de
   * cambio de contraseña, que llama a /api/webmail/password. Sin él, esa
   * ruta está desactivada.
   */
  webmailToken: process.env.MAILWAY_WEBMAIL_TOKEN?.trim() || '',
  /**
   * Secreto compartido con el contenedor que copia el correo de otro
   * proveedor (`mailway-traslado`). Sin él, el traslado no se ofrece en «Mi
   * buzón» y sus rutas responden 404. Se lee al usarlo para que las pruebas
   * puedan cambiarlo.
   */
  trasladoToken: process.env.MAILWAY_TRASLADO_TOKEN?.trim() || '',
  /** Token fijo para el proveedor HTTP de Traefik (si no, se genera y se guarda). */
  traefikTokenOverride: process.env.MAILWAY_TRAEFIK_TOKEN?.trim() || '',
  mailHostnameDefault: process.env.MAILWAY_MAIL_HOSTNAME || '',
  publicIpDefault: process.env.MAILWAY_PUBLIC_IP || '',
  sessionTtlHours: Number(process.env.MAILWAY_SESSION_TTL_HOURS || 24 * 7),
  isProduction: process.env.NODE_ENV === 'production',

  /**
   * Marca blanca: Traefik sondea `/api/traefik/config` de este panel y recibe
   * las rutas de los dominios propios de cada cliente. Aquí se define a qué
   * contenedor debe enviar Traefik el tráfico de cada tipo de dominio.
   */
  traefik: {
    /** Contenedor del webmail dentro de la red del proxy. */
    webmailBackend: process.env.MAILWAY_WEBMAIL_BACKEND_URL || 'http://mailway-webmail:80',
    /**
     * Contenedor de este mismo panel. Como lo despliega Skyway, su nombre lo
     * genera Skyway: sin este valor, los dominios de tipo "panel" se desactivan.
     */
    panelBackend: detectPanelBackend(),
    /** Nombre del certresolver de Traefik. En Skyway es "le". */
    certResolver: process.env.MAILWAY_TRAEFIK_CERTRESOLVER || 'le',
  },

  /**
   * Bulwark, uno de los dos correos web (los clientes nuevos nacen con el que
   * elijan los Ajustes, Roundcube por defecto; deploy/bulwark/README.md). Solo está disponible
   * con los tres valores, que son un contrato con el despliegue (compose e
   * instalador):
   * - `url`: su API de administración por la red interna, nunca la pasarela
   *   (http://mailway-bulwark:3000). Con ella el panel aplica la marca de
   *   cada cliente y la política.
   * - `adminPassword`: su ADMIN_PASSWORD. Nunca sale en errores ni registros.
   * - `backendUrl`: el destino de Traefik para los nombres de los clientes que
   *   lo usan, su pasarela (http://mailway-bulwark-gw:8080).
   * Se leen al usarlos (nadie los copia) para que las pruebas puedan cambiarlos.
   */
  bulwark: {
    url: process.env.MAILWAY_BULWARK_URL?.trim() || '',
    // Sin recortar: Bulwark la compara con su ADMIN_PASSWORD tal cual.
    adminPassword: process.env.MAILWAY_BULWARK_ADMIN_PASSWORD || '',
    backendUrl: process.env.MAILWAY_BULWARK_BACKEND_URL?.trim() || '',
  },

  /**
   * Exportador del traspaso de Roundcube a Bulwark
   * (deploy/roundcube/traspaso): un sitio aparte del contenedor del webmail,
   * en el puerto 8081, que no se publica ni tiene rutas de Traefik y exige
   * MAILWAY_WEBMAIL_TOKEN. El panel lo alcanza por la red interna en los dos
   * modos (Skyway y autónomo). Se lee al usarlo para que las pruebas lo
   * cambien.
   */
  roundcubeTraspasoUrl: process.env.MAILWAY_ROUNDCUBE_TRASPASO_URL?.trim() || 'http://mailway-webmail:8081',

  /**
   * Webmail de marca de cada dominio sin que nadie lo pida: al comprobarse la
   * propiedad de un dominio de correo se da de alta webmail.<dominio> y su
   * registro en Cloudflare (whitelabel.ts, asegurarWebmailDeDominio). Es el
   * valor del interruptor general mientras no se cambie en Ajustes. Apagado:
   * todos acceden por la dirección general, que lleva a cada buzón a su correo
   * web, y la de marca se pide para quien la quiera.
   * MAILWAY_WEBMAIL_AUTOMATICO=1 lo activa; los que ya existen se conservan.
   */
  webmailAutomatico: process.env.MAILWAY_WEBMAIL_AUTOMATICO === '1',

  /**
   * Un cliente demuestra que el dominio es suyo antes de darlo de alta
   * (modules/propiedadprevia.ts). Sin variable de entorno a propósito: en un
   * servidor de correo real no se desactiva. En la demostración no hay DNS
   * que comprobar y se simula después, desde la ficha (modules/demo.ts).
   */
  propiedadAntesDelAlta: process.env.MAILWAY_DEMO !== '1',

  /** Vigilante: cada cuántos segundos se comprueba la salud del sistema. */
  watchdogIntervalSeconds: Number(process.env.MAILWAY_WATCHDOG_INTERVAL || 60),
  /** Desactiva el vigilante (útil en desarrollo y en los tests). */
  watchdogDisabled: process.env.MAILWAY_WATCHDOG_DISABLED === '1',
};
