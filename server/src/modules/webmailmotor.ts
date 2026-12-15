import { config } from '../config';
import { db } from '../core/db';
import { ultimaApiDelMotor } from '../engine/apiconocida';

/*
 * Correo web de cada cliente: Bulwark (el correo web nuevo, el principal) o
 * Roundcube (la alternativa, y el que se sirve mientras el nuevo no puede).
 * Aquí solo lo que hay que saber deprisa y sin esperar a nadie: si Bulwark está instalado, qué ha elegido cada cliente y
 * a qué clientes se les sirve de verdad. Lo usan las rutas de Traefik
 * (whitelabel.ts), los ajustes recomendados del motor (engineops.ts) y la
 * sincronización de la marca (correoweb.ts). No importa ningún otro módulo
 * del panel para que todos puedan importarlo sin ciclos.
 */

export type MotorCorreoWeb = 'roundcube' | 'bulwark';

export interface EstadoBulwark {
  /** Hay al menos una de sus variables: alguien ha empezado a instalarlo. */
  configurado: boolean;
  /** Están las tres y son válidas: se puede elegir para un cliente. */
  disponible: boolean;
  /** Por qué no está disponible, para la administración (null si lo está). */
  motivo: string | null;
}

function urlHttp(valor: string): boolean {
  try {
    const url = new URL(valor);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !!url.hostname;
  } catch {
    return false;
  }
}

/**
 * Bulwark está disponible con sus tres variables (config.ts): la API de
 * administración, su contraseña y el destino de Traefik. Con una sola que
 * falte no se ofrece: sin la API no habría marca ni política, y sin destino
 * los nombres de sus clientes no tendrían adónde ir.
 */
export function estadoBulwark(): EstadoBulwark {
  const { url, adminPassword, backendUrl } = config.bulwark;
  const configurado = Boolean(url || adminPassword.trim() || backendUrl);
  const faltan = [
    !url && 'MAILWAY_BULWARK_URL',
    !adminPassword.trim() && 'MAILWAY_BULWARK_ADMIN_PASSWORD',
    !backendUrl && 'MAILWAY_BULWARK_BACKEND_URL',
  ].filter((v): v is string => Boolean(v));
  if (faltan.length > 0) {
    return {
      configurado,
      disponible: false,
      motivo: configurado
        ? `La instalación del correo web nuevo está incompleta: falta ${faltan.join(', ')} en el entorno del panel.`
        : 'El correo web nuevo no está instalado en este servidor.',
    };
  }
  if (!urlHttp(url)) {
    return {
      configurado,
      disponible: false,
      motivo: 'MAILWAY_BULWARK_URL no es una dirección http(s):// válida (sin usuario ni contraseña).',
    };
  }
  if (!urlHttp(backendUrl)) {
    return {
      configurado,
      disponible: false,
      motivo: 'MAILWAY_BULWARK_BACKEND_URL no es una dirección http(s):// válida (sin usuario ni contraseña).',
    };
  }
  return { configurado, disponible: true, motivo: null };
}

export function bulwarkDisponible(): boolean {
  return estadoBulwark().disponible;
}

/* ------------------------- Ajustes generales ------------------------------ */

/**
 * Ajustes del correo web nuevo para toda la instancia. La política de Bulwark
 * es una sola para todos (no la hay por dominio), así que sus funciones se
 * deciden aquí; lo que va por cliente es la elección y la marca.
 */
export interface AjustesCorreoWeb {
  /** Correo web con el que nacen los clientes nuevos (el nuevo, salvo que se elija Roundcube). */
  paraNuevos: MotorCorreoWeb;
  /** Calendario y tareas (CalDAV/JMAP del motor). */
  calendario: boolean;
  /** Contactos del servidor (CardDAV/JMAP). */
  contactos: boolean;
  /** Archivos del motor (FileNode/WebDAV): ocupan la cuota del buzón. */
  archivos: boolean;
  /** Relé de notificaciones push propio (https) o vacío para el alojado de Bulwark. */
  relePush: string;
}

const AJUSTE_GENERAL = 'correo_web_general';

export const AJUSTES_CORREO_WEB_POR_DEFECTO: AjustesCorreoWeb = {
  paraNuevos: 'bulwark',
  calendario: true,
  contactos: true,
  archivos: false,
  relePush: '',
};

/** Se lee de la tabla settings sin pasar por settings.ts: este módulo no depende de otros. */
export function ajustesCorreoWeb(): AjustesCorreoWeb {
  const fila = db.prepare('SELECT value FROM settings WHERE key = ?').get(AJUSTE_GENERAL) as { value: string } | undefined;
  let guardados: Partial<AjustesCorreoWeb> = {};
  try {
    guardados = fila ? (JSON.parse(fila.value) as Partial<AjustesCorreoWeb>) : {};
  } catch {
    guardados = {};
  }
  const d = AJUSTES_CORREO_WEB_POR_DEFECTO;
  return {
    // El nuevo es el principal: solo un «roundcube» guardado lo cambia.
    paraNuevos: guardados.paraNuevos === 'roundcube' ? 'roundcube' : d.paraNuevos,
    calendario: typeof guardados.calendario === 'boolean' ? guardados.calendario : d.calendario,
    contactos: typeof guardados.contactos === 'boolean' ? guardados.contactos : d.contactos,
    archivos: typeof guardados.archivos === 'boolean' ? guardados.archivos : d.archivos,
    relePush: typeof guardados.relePush === 'string' ? guardados.relePush : d.relePush,
  };
}

export function guardarAjustesCorreoWeb(ajustes: AjustesCorreoWeb): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(AJUSTE_GENERAL, JSON.stringify(ajustes), Date.now());
}

/**
 * ¿Toca intentar el nuevo para un cliente que se da de alta ahora? Lo elegido
 * para los clientes nuevos y Bulwark disponible. La versión del motor y su
 * CORS los comprueba el alta antes de guardarlo (correoWebParaClienteNuevo,
 * en correoweb.ts): sin ellos, el cliente nace con Roundcube.
 */
export function bulwarkParaClientesNuevos(): boolean {
  return ajustesCorreoWeb().paraNuevos === 'bulwark' && bulwarkDisponible();
}

/** Lo que ha elegido el cliente (lo guardado), se pueda servir o no. */
export function motorCorreoWebDe(clientId: string): MotorCorreoWeb {
  const row = db.prepare('SELECT webmail_motor FROM clients WHERE id = ?').get(clientId) as
    | { webmail_motor: MotorCorreoWeb }
    | undefined;
  return row?.webmail_motor === 'bulwark' ? 'bulwark' : 'roundcube';
}

/**
 * ¿Se sirve el correo web nuevo? Hace falta Bulwark disponible y Stalwart
 * 0.16 (la última versión conocida del motor: no se espera a preguntarle).
 * Si deja de estar disponible o el motor vuelve a 0.15, los webmail de sus
 * clientes vuelven a Roundcube: nunca se quedan sin destino.
 */
export function bulwarkEnServicio(): boolean {
  return bulwarkDisponible() && ultimaApiDelMotor() === 'jmap016';
}

/** Clientes cuyos webmail propios van ahora a Bulwark. */
export function clientesConBulwarkEnServicio(): Set<string> {
  if (!bulwarkEnServicio()) return new Set();
  const filas = db.prepare(`SELECT id FROM clients WHERE webmail_motor = 'bulwark'`).all() as { id: string }[];
  return new Set(filas.map((f) => f.id));
}

/** El correo web que usan de verdad los webmail propios del cliente. */
export function motorCorreoWebEnServicio(clientId: string): MotorCorreoWeb {
  return motorCorreoWebDe(clientId) === 'bulwark' && bulwarkEnServicio() ? 'bulwark' : 'roundcube';
}

/**
 * ¿Necesita el motor CORS permisivo? Mientras Bulwark esté disponible y algún
 * cliente lo tenga elegido, o los nuevos vayan a nacer con él: su navegador
 * habla JMAP con el motor desde webmail.<dominio>, otro origen. Si no, se
 * quita (ajustes recomendados).
 */
export function corsPermisivoNecesario(): boolean {
  if (!bulwarkDisponible()) return false;
  // Con el nuevo para los clientes nuevos (lo predeterminado), el próximo
  // nace con él: el CORS se queda abierto aunque hoy ningún cliente lo use.
  if (ajustesCorreoWeb().paraNuevos === 'bulwark') return true;
  return Boolean(db.prepare(`SELECT 1 FROM clients WHERE webmail_motor = 'bulwark' LIMIT 1`).get());
}
