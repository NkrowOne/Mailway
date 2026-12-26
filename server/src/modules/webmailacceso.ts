import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { db, now } from '../core/db';
import { notFound, unauthorized } from '../core/errors';
import { loginParaMotor, resolverBuzon } from './direcciones';
import { ajustesCorreoWeb, motorCorreoWebEnServicio, type MotorCorreoWeb } from './webmailmotor';
import { tokenWebmailValido } from './webmailtoken';
import { logoServicioComoDataUrl } from './marcaservicio';
import { getInstanceSettings } from './settings';
import { anotarUsoConocido } from './trafico';
import { anotarDisenoAnterior } from './traspasoroundcube';

/*
 * Quién puede acceder a cada webmail, y la bienvenida de Bulwark.
 *
 * Cada webmail propio de un cliente (webmail.<dominio> y los demás nombres de
 * tipo «webmail» de client_domains) es de esa empresa: solo acceden los
 * buzones de ese mismo cliente. La dirección general del webmail del servidor
 * no es de ningún cliente y sigue abierta a todos. No es lo que protege el
 * correo (cada buzón solo ve lo suyo, con su contraseña): es que una empresa
 * no vea a gente de otra entrando por su dirección y con su marca.
 *
 * Lo preguntan, con el secreto compartido del webmail (X-Mailway-Token):
 *  - Roundcube (complemento mailway_acceso), después de que IMAP acepte la
 *    contraseña.
 *  - La pasarela de Bulwark (deploy/bulwark/nginx/mailway.js), en las rutas
 *    con las que Bulwark comprueba el acceso y guarda la sesión.
 * Los dos dejan pasar si el panel no responde: el webmail nunca depende del
 * panel para funcionar. Roundcube lo dice (`webmail: "roundcube"`): si el
 * buzón es de un cliente con Bulwark, ha entrado en Roundcube dentro
 * de Bulwark y lo que cree o cambie allí se copiará a Bulwark
 * (traspasoroundcube.ts). Anotarlo nunca cambia la respuesta.
 *
 * La dirección general es también el acceso único: una sola pantalla para todos
 * los titulares que lleva a cada uno a Bulwark o a Roundcube, el que usa su
 * cliente. La pasarela pregunta aquí cuál es (destinoCorreoWeb) y solo lo dice
 * a quien ha escrito bien su contraseña.
 *
 * La bienvenida («Hemos cambiado tu bandeja de correo») la pinta un script de
 * la pasarela de Bulwark, una vez por buzón y solo a los que ya existían
 * cuando su cliente pasó de Roundcube a Bulwark. La firma el
 * servicio (su nombre y su logotipo, en marcaservicio.ts), no el cliente.
 * La misma respuesta lleva siempre, a los buzones del cliente que usa
 * Bulwark, el enlace a su «Mi buzón»: el script lo pone en
 * Configuración («Cambiar contraseña»), porque Bulwark no cambia contraseñas.
 */

/** Nombre de host tal como llega del webmail: minúsculas, sin punto final. */
const NOMBRE_HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

const consultaSchema = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    // Como lo publica Traefik: también con puerto o con punto final.
    .transform((v) => v.replace(/:\d*$/, '').replace(/\.+$/, ''))
    .refine((v) => NOMBRE_HOST_RE.test(v), 'El nombre del webmail no es válido.'),
  user: z.string().trim().min(1).max(320),
  /** IP de quien usa el correo web (la manda Roundcube; el motor solo ve la suya). */
  ip: z.string().trim().max(64).optional(),
  /** Bienvenida: verla otra vez a petición del titular (Configuración → «Guía de la bandeja»). */
  repaso: z.boolean().optional(),
  /** Quién pregunta por el acceso: «roundcube» (mailway_acceso). Un valor desconocido no es un error. */
  webmail: z.string().max(40).optional(),
});

const destinoSchema = z.object({ user: z.string().trim().min(1).max(320) });

/** Cliente dueño de un webmail propio, o null si el nombre no es de ningún cliente. */
export function clienteDelWebmail(host: string): string | null {
  const fila = db
    .prepare(`SELECT client_id FROM client_domains WHERE hostname = ? AND kind = 'webmail'`)
    .get(host) as { client_id: string } | undefined;
  return fila?.client_id ?? null;
}

/**
 * ¿Puede `usuario` (dirección o usuario del motor: durante un cambio de
 * dominio puede ser la dirección anterior) usar el webmail `host`? En la
 * dirección general, siempre; en un webmail de cliente, solo sus buzones.
 * Lo que no es un buzón de Mailway (otra cuenta del motor) no entra en el
 * webmail de ningún cliente.
 */
export function accesoWebmailPermitido(host: string, usuario: string): boolean {
  const cliente = clienteDelWebmail(host);
  if (!cliente) return true;
  const buzon = resolverBuzon(usuario);
  return buzon !== null && buzon.clientId === cliente;
}

/** Nombre de la dirección general del webmail (Ajustes), o vacío si no la hay. */
function hostGeneral(): string {
  try {
    return new URL(getInstanceSettings().webmailUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Buzón de `usuario` si es del cliente dueño del webmail `host`; en la dirección general, cualquiera. */
function buzonDelWebmail(host: string, usuario: string): { mailboxId: string; clientId: string } | null {
  const cliente = clienteDelWebmail(host);
  if (!cliente && host !== hostGeneral()) return null;
  const buzon = resolverBuzon(usuario);
  return buzon && (!cliente || buzon.clientId === cliente) ? buzon : null;
}

export interface DestinoCorreoWeb {
  /** Con qué usuario comprueba el motor la contraseña (durante un cambio de dominio puede no ser su dirección). */
  usuario: string;
  correoWeb: MotorCorreoWeb;
}

/**
 * Adónde lleva el acceso único a `usuario`. Responde igual exista o no el
 * buzón: lo que no se conoce es Roundcube y el mismo usuario que ha llegado,
 * que es también lo que recibe un titular normal de Roundcube.
 */
export function destinoCorreoWeb(usuario: string): DestinoCorreoWeb {
  const buzon = resolverBuzon(usuario);
  if (!buzon) return { usuario, correoWeb: 'roundcube' };
  const correoWeb = motorCorreoWebEnServicio(buzon.clientId);
  try {
    return { usuario: loginParaMotor(buzon.mailboxId), correoWeb };
  } catch {
    // Con un cambio de usuario a medias no se sabe cuál vale: se prueba lo tecleado.
    return { usuario, correoWeb };
  }
}

/**
 * ¿Le toca la bienvenida? Su cliente usa ya Bulwark, pasó a él
 * desde Roundcube (bulwark_desde) cuando el buzón ya existía, y el titular
 * aún no la ha cerrado.
 */
export function debeVerBienvenida(mailboxId: string, clientId: string): boolean {
  if (motorCorreoWebEnServicio(clientId) !== 'bulwark') return false;
  const fila = db
    .prepare(
      `SELECT m.created_at, m.bienvenida_correo_web_at, c.bulwark_desde
       FROM mailboxes m JOIN domains d ON d.id = m.domain_id JOIN clients c ON c.id = d.client_id
       WHERE m.id = ? AND c.id = ?`,
    )
    .get(mailboxId, clientId) as
    | { created_at: number; bienvenida_correo_web_at: number | null; bulwark_desde: number | null }
    | undefined;
  if (!fila || fila.bulwark_desde === null || fila.bienvenida_correo_web_at !== null) return false;
  return fila.created_at < fila.bulwark_desde;
}

export interface MarcaBienvenida {
  /** Nombre del servicio (Ajustes → Identidad del servidor). */
  nombre: string;
  /**
   * Logotipos del servicio como data URL (o null): el script los pinta en el
   * dominio del webmail de cada cliente, que no puede pedírselos al panel.
   */
  logoClaro: string | null;
  logoOscuro: string | null;
}

/**
 * Quién firma la bienvenida: el logotipo del servicio subido en Ajustes (con
 * el nombre de la instancia) o, sin él, Nubimio, la empresa que da Mailway:
 * el script de la pasarela lleva su logotipo en vector.
 */
export function marcaDeLaBienvenida(): MarcaBienvenida {
  const logoClaro = logoServicioComoDataUrl('logoClaro');
  const logoOscuro = logoServicioComoDataUrl('logoOscuro');
  if (!logoClaro && !logoOscuro) return { nombre: 'Nubimio', logoClaro: null, logoOscuro: null };
  return { nombre: getInstanceSettings().brandName, logoClaro, logoOscuro };
}

export interface Bienvenida {
  mostrar: boolean;
  marca?: MarcaBienvenida;
  /** Lo que la política deja usar: la bienvenida no habla de lo que no hay. */
  funciones?: { calendario: boolean; contactos: boolean };
  /**
   * «Mi buzón» del cliente, donde se cambia la contraseña. Va también sin
   * bienvenida (`mostrar: false`) a los buzones del cliente que usa el correo
   * web nuevo: el script lo enlaza en Configuración.
   */
  miBuzonUrl?: string | null;
}

/**
 * «Mi buzón» del cliente: su panel de marca blanca activo o, si no tiene, el
 * de la instancia. El mismo que Bulwark enlaza en su pantalla de acceso
 * (correoweb.ts) y, como allí, solo con https: con un panel en http
 * (desarrollo), sin enlace.
 */
function miBuzonDelCliente(clientId: string): string | null {
  const fila = db
    .prepare(
      `SELECT hostname FROM client_domains
       WHERE client_id = ? AND kind = 'panel' AND status = 'active'
       ORDER BY is_primary DESC, activated_at ASC, created_at ASC LIMIT 1`,
    )
    .get(clientId) as { hostname: string } | undefined;
  const base = fila ? `https://${fila.hostname.toLowerCase()}` : getInstanceSettings().panelUrl.replace(/\/+$/, '');
  return base.startsWith('https://') ? `${base}/mi-buzon` : null;
}

/**
 * La bienvenida para `usuario` en el webmail `host`. Con `repaso`, la guía a
 * petición del titular: sale aunque ya la haya visto o su buzón sea nuevo,
 * pero solo a un buzón del cliente dueño de ese webmail (o, en la dirección
 * general, de cualquiera) que usa Bulwark. A esos buzones, con bienvenida o sin ella, se les da su «Mi
 * buzón»; a los demás, nada.
 */
export function bienvenidaPara(host: string, usuario: string, opciones: { repaso?: boolean } = {}): Bienvenida {
  const buzon = buzonDelWebmail(host, usuario);
  if (!buzon || motorCorreoWebEnServicio(buzon.clientId) !== 'bulwark') return { mostrar: false };
  const miBuzonUrl = miBuzonDelCliente(buzon.clientId);
  const toca = opciones.repaso || debeVerBienvenida(buzon.mailboxId, buzon.clientId);
  if (!toca) return { mostrar: false, miBuzonUrl };
  const ajustes = ajustesCorreoWeb();
  return {
    mostrar: true,
    // La da el servicio, no la empresa del cliente: su logotipo, no el del webmail.
    marca: marcaDeLaBienvenida(),
    funciones: { calendario: ajustes.calendario, contactos: ajustes.contactos },
    miBuzonUrl,
  };
}

/** El titular ha cerrado (o terminado) la bienvenida: no se le vuelve a mostrar. */
export function marcarBienvenidaVista(host: string, usuario: string): boolean {
  const buzon = buzonDelWebmail(host, usuario);
  if (!buzon) return false;
  return (
    db
      .prepare('UPDATE mailboxes SET bienvenida_correo_web_at = ? WHERE id = ? AND bienvenida_correo_web_at IS NULL')
      .run(now(), buzon.mailboxId).changes > 0
  );
}

/** Rutas del webmail: sin secreto configurado no existen, como las demás /api/webmail/*. */
function exigirTokenWebmail(cabecera: unknown): void {
  if (!config.webmailToken) throw notFound('Ruta no encontrada.');
  if (!tokenWebmailValido(cabecera)) throw unauthorized('El token del webmail no es válido.', 'webmail_token_invalid');
}

export function registerWebmailAccesoRoutes(app: FastifyInstance): void {
  /*
   * ¿Puede este usuario usar este webmail? No comprueba contraseñas (eso lo
   * hace el motor), así que no cuenta fallos. Siempre 200 con un sí o un no:
   * quien pregunta no tiene que interpretar códigos.
   */
  app.post('/api/webmail/acceso', async (req, reply) => {
    exigirTokenWebmail(req.headers['x-mailway-token']);
    const { host, user, webmail, ip } = consultaSchema.parse(req.body ?? {});
    reply.header('Cache-Control', 'no-store');
    const permitido = accesoWebmailPermitido(host, user);
    // Solo anota (nunca lanza ni habla con el motor): el acceso no espera a nada.
    if (permitido && webmail === 'roundcube') {
      anotarDisenoAnterior(user);
      anotarUsoConocido(user, ip, 'webmail');
    }
    return { permitido };
  });

  /*
   * Acceso único: usuario del motor y correo web de una dirección. Solo lo
   * pregunta la pasarela, con el secreto del webmail, y no lo dice a nadie que
   * no haya escrito antes una contraseña buena. Siempre 200.
   */
  app.post('/api/webmail/destino', async (req, reply) => {
    exigirTokenWebmail(req.headers['x-mailway-token']);
    const { user } = destinoSchema.parse(req.body ?? {});
    reply.header('Cache-Control', 'no-store');
    return destinoCorreoWeb(user);
  });

  /*
   * Bienvenida de Bulwark. La pasarela de Bulwark solo pregunta por
   * el usuario que Bulwark acaba de comprobar contra el motor (su cookie
   * firmada), así que esto no sirve para averiguar qué direcciones existen.
   */
  app.post('/api/webmail/bienvenida', async (req, reply) => {
    exigirTokenWebmail(req.headers['x-mailway-token']);
    const { host, user, repaso } = consultaSchema.parse(req.body ?? {});
    reply.header('Cache-Control', 'no-store');
    return bienvenidaPara(host, user, { repaso });
  });

  app.post('/api/webmail/bienvenida/vista', async (req, reply) => {
    exigirTokenWebmail(req.headers['x-mailway-token']);
    const { host, user } = consultaSchema.parse(req.body ?? {});
    reply.header('Cache-Control', 'no-store');
    return { ok: true, marcada: marcarBienvenidaVista(host, user) };
  });
}
