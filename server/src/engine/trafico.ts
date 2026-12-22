/**
 * Aviso de tráfico: el objeto `x:WebHook` de Stalwart 0.16 y 1.x con el que el
 * motor cuenta a Mailway quién se conecta y quién envía (Ley 25/2007). Lo que
 * se guarda y para qué, en `modules/trafico.ts`.
 *
 * Comprobado contra v0.16.27 y v1.3.1 en ejecución: los nombres de los sucesos,
 * la firma (`X-Signature`: HMAC-SHA256 del cuerpo en base64) y que un envío que
 * falla se repite hasta `discardAfter`. Las dos series usan los mismos nombres.
 *
 * Solo se piden estos sucesos: ninguno lleva el asunto ni el contenido.
 */
export const SUCESOS_TRAFICO = [
  'auth.success',
  'queue.authenticated-message-queued',
  'smtp.connection-end',
  'imap.connection-end',
  'pop3.connection-end',
  'manage-sieve.connection-end',
] as const;

/** Ruta del panel que recibe los avisos: por ella se reconoce el objeto en el motor. */
export const RUTA_AVISO_TRAFICO = '/api/motor/trafico';

/** Mientras el panel no responde, el motor guarda los avisos y los repite: un día. */
const DESCARTE_MS = 86_400_000;
/** Entre avisos, y entre reintentos: cada uno fallido deja una línea en el registro del motor. */
const PAUSA_ENTRE_AVISOS_MS = 5000;

export interface TrafficHookInput {
  /** Dirección completa del panel en la red interna, terminada en RUTA_AVISO_TRAFICO. */
  url: string;
  /** Clave de la firma. El motor nunca la devuelve. */
  secret: string;
  /** Vuelve a escribirlo aunque parezca igual (cambio de clave o recarga pendiente). */
  force?: boolean;
}

export interface TrafficHookResult {
  /** false si esta versión del motor no sabe avisar (Stalwart 0.15). */
  supported: boolean;
  changed: boolean;
  errors: string[];
}

/** Lo que se lee de `x:WebHook`. */
export interface AvisoMotor {
  id: string;
  url?: string;
  enable?: boolean;
  level?: string;
  events?: Record<string, boolean>;
  eventsPolicy?: string;
  discardAfter?: number;
  throttle?: number;
}

export const PROPIEDADES_AVISO = ['url', 'enable', 'level', 'events', 'eventsPolicy', 'discardAfter', 'throttle'];

/** Los ajustes que se escriben. `trace`: el fin de una conexión no sale en `info`. */
export function avisoDeseado(entrada: TrafficHookInput): Record<string, unknown> {
  return {
    url: entrada.url,
    enable: true,
    level: 'trace',
    eventsPolicy: 'include',
    events: Object.fromEntries(SUCESOS_TRAFICO.map((s) => [s, true])),
    signatureKey: { '@type': 'Value', secret: entrada.secret },
    discardAfter: DESCARTE_MS,
    throttle: PAUSA_ENTRE_AVISOS_MS,
  };
}

function alDia(actual: AvisoMotor, url: string): boolean {
  const activos = Object.entries(actual.events ?? {}).filter(([, v]) => v).map(([k]) => k);
  return (
    actual.url === url &&
    actual.enable !== false &&
    actual.level === 'trace' &&
    actual.eventsPolicy === 'include' &&
    actual.discardAfter === DESCARTE_MS &&
    actual.throttle === PAUSA_ENTRE_AVISOS_MS &&
    activos.length === SUCESOS_TRAFICO.length &&
    SUCESOS_TRAFICO.every((s) => activos.includes(s))
  );
}

/**
 * Qué hay que cambiar en el motor. Los avisos que no son de Mailway (otra
 * ruta) no se tocan; si el de Mailway está repetido, queda uno.
 *
 * El que no está bien se sustituye por uno nuevo en lugar de cambiarlo: con la
 * dirección anterior caída, 0.16 sigue reintentando la entrega pendiente con los
 * ajustes de antes y no manda nada con los nuevos (visto con v0.16.27).
 */
export function cambiosDeAviso(
  actuales: AvisoMotor[],
  entrada: TrafficHookInput,
): { create: Record<string, Record<string, unknown>>; update: Record<string, Record<string, unknown>>; destroy: string[] } {
  const propios = actuales.filter((a) => typeof a.url === 'string' && a.url.endsWith(RUTA_AVISO_TRAFICO));
  const bueno = entrada.force ? undefined : propios.find((a) => alDia(a, entrada.url));
  return {
    create: bueno ? {} : { t: avisoDeseado(entrada) },
    update: {},
    destroy: propios.filter((a) => a !== bueno).map((a) => a.id),
  };
}
