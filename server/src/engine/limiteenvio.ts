import { isValidHostname, normalizeHostname } from '../core/hostnames';

/**
 * Límite de envío por buzón en el motor: cuántos destinatarios admite
 * Stalwart en 24 horas a cada buzón que se autentica (SMTP 465/587, Roundcube
 * y, por JMAP, Bulwark). Sin él, quien roba la contraseña de un buzón o una de
 * sus contraseñas de aplicación envía sin tope y la IP del servidor, que
 * comparten todos los clientes, acaba en las listas de bloqueo.
 *
 * Cómo se consigue con lo que ofrece Stalwart (comprobado con 0.15.5 y
 * 0.16.27 en ejecución, server/test/panel-motor-real.test.ts):
 *
 * - Un limitador de entrada con la clave `authenticated_as` lleva un contador
 *   por usuario autenticado. Si su condición menciona `rcpt`, el motor lo
 *   evalúa en cada RCPT TO en vez de en MAIL FROM: cuenta destinatarios, que
 *   es lo que daña la reputación, y no mensajes (un mensaje admite 100). Al
 *   superarlo responde «452 4.4.5 Rate limit exceeded»: un rechazo temporal,
 *   que no devuelve nada ni pierde el mensaje en el programa de correo.
 * - El tope no es un dato de la cuenta: los limitadores son reglas globales.
 *   Para que dependa del plan, una búsqueda en memoria (`mailway-envio`) dice
 *   el tope de cada dominio y hay un limitador por cada tope distinto, cuya
 *   condición compara el de la búsqueda para el dominio del usuario
 *   autenticado. El dominio sale del usuario, nunca del remitente del sobre,
 *   que elige quien envía.
 * - Un limitador más, el «resto», cubre a quien se autentica con un dominio
 *   que no está en la búsqueda (uno recién dado de alta que aún no se ha
 *   conciliado): nadie envía sin tope.
 * - El correo entrante no se autentica (`authenticated_as` vacío): nada de
 *   esto le afecta.
 *
 * Qué dominios y qué topes es cosa del panel (modules/limiteenvio.ts); aquí
 * solo está lo que comparten los drivers.
 */

/** Búsqueda en memoria del motor: dominio → destinatarios al día por buzón. */
export const BUSQUEDA_ENVIO = 'mailway-envio';
/** Prefijo de los limitadores de Mailway (el id en 0.15; la descripción en 0.16 lleva el suyo). */
export const PREFIJO_LIMITADOR_ENVIO = 'mailway-envio-';
/** Limitador de los dominios que no están en la búsqueda. */
export const LIMITADOR_RESTO = `${PREFIJO_LIMITADOR_ENVIO}resto`;
/**
 * Entrada que nunca falta en la búsqueda. Stalwart 0.15 no crea la búsqueda
 * mientras no tiene ninguna entrada y, sin ella, la condición del «resto»
 * falla al evaluarse, que para el motor es «no aplicar el limitador». Ningún
 * buzón puede ser de un dominio `.invalid`.
 */
export const DOMINIO_CENTINELA = 'sin-dominio.invalid';
/** Ventana de los limitadores: un día. */
export const PERIODO_ENVIO_MS = 24 * 60 * 60 * 1000;
/** Máximo que admite la cuenta de un limitador en Stalwart 0.16. */
export const MAX_TOPE_ENVIO = 1_000_000;

export interface SendLimitsInput {
  /** Destinatarios al día por buzón para los dominios que no están en `domains`. */
  defaultDaily: number;
  /** Dominio → destinatarios al día de cada uno de sus buzones. */
  domains: Record<string, number>;
}

export interface SendLimitsResult {
  /** Se ha escrito algo en el motor. */
  changed: boolean;
  /** Errores y avisos de la recarga (con errores, el motor no aplica lo nuevo). */
  errors: string[];
  warnings: string[];
}

/** Dominio del usuario autenticado, en el lenguaje de expresiones del motor. */
const DOMINIO_DEL_USUARIO = "email_part(authenticated_as, 'domain')";

/** Tope válido para el motor: entero entre 1 y el máximo de Stalwart. */
export function topeDeEnvio(valor: number): number {
  if (!Number.isFinite(valor)) return MAX_TOPE_ENVIO;
  return Math.min(MAX_TOPE_ENVIO, Math.max(1, Math.floor(valor)));
}

/**
 * Condición del limitador de un tope: usuario autenticado de un dominio con
 * ese tope en la búsqueda. `rcpt` hace que cuente destinatarios (ver arriba).
 */
export function condicionDeTope(tope: number): string {
  return `!is_empty(authenticated_as) && !is_empty(rcpt) && key_get('${BUSQUEDA_ENVIO}', ${DOMINIO_DEL_USUARIO}) == '${tope}'`;
}

/** Condición del «resto»: usuario autenticado de un dominio sin tope en la búsqueda. */
export function condicionDelResto(): string {
  return `!is_empty(authenticated_as) && !is_empty(rcpt) && !key_exists('${BUSQUEDA_ENVIO}', ${DOMINIO_DEL_USUARIO})`;
}

export interface LimitesNormalizados {
  /** Tope del «resto». */
  porDefecto: number;
  /** Dominio (minúsculas, válido) → tope, ordenado por dominio. */
  dominios: Map<string, number>;
  /** Topes distintos de los dominios, de menor a mayor. */
  topes: number[];
}

/**
 * Lo pedido, listo para comparar con lo que hay en el motor: dominios en
 * minúsculas (los que no son un nombre válido se descartan: irían tal cual a
 * una clave de ajustes del motor) y topes dentro de lo que admite Stalwart.
 */
export function normalizarLimites(input: SendLimitsInput): LimitesNormalizados {
  const pares: [string, number][] = [];
  for (const [nombre, tope] of Object.entries(input.domains)) {
    const dominio = normalizeHostname(nombre);
    if (!isValidHostname(dominio) || dominio === DOMINIO_CENTINELA) continue;
    pares.push([dominio, topeDeEnvio(tope)]);
  }
  pares.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dominios = new Map(pares);
  const topes = [...new Set(dominios.values())].sort((a, b) => a - b);
  return { porDefecto: topeDeEnvio(input.defaultDaily), dominios, topes };
}

/* ------------------------------ Stalwart 0.15 ------------------------------ */

/** Prefijo de los ajustes de la búsqueda (cada dominio es una clave). */
export const PREFIJO_BUSQUEDA_015 = `lookup.${BUSQUEDA_ENVIO}`;
/** Prefijo de los limitadores de entrada de Stalwart 0.15. */
export const PREFIJO_LIMITADORES_015 = 'queue.limiter.inbound';

function limitador015(id: string, condicion: string, tope: number): [string, string][] {
  const base = `${PREFIJO_LIMITADORES_015}.${id}`;
  return [
    [`${base}.enable`, 'true'],
    [`${base}.key.0`, 'authenticated_as'],
    [`${base}.match`, condicion],
    [`${base}.rate`, `${tope}/1d`],
  ];
}

/** Todos los ajustes de Mailway para el límite de envío en Stalwart 0.15. */
export function ajustesLimiteEnvio015(input: SendLimitsInput): Record<string, string> {
  const limites = normalizarLimites(input);
  const ajustes: [string, string][] = [[`${PREFIJO_BUSQUEDA_015}.${DOMINIO_CENTINELA}`, '0']];
  for (const [dominio, tope] of limites.dominios) ajustes.push([`${PREFIJO_BUSQUEDA_015}.${dominio}`, String(tope)]);
  for (const tope of limites.topes) {
    ajustes.push(...limitador015(`${PREFIJO_LIMITADOR_ENVIO}${tope}`, condicionDeTope(tope), tope));
  }
  ajustes.push(...limitador015(LIMITADOR_RESTO, condicionDelResto(), limites.porDefecto));
  return Object.fromEntries(ajustes);
}

/**
 * De lo leído en el motor, lo que gestiona Mailway: la búsqueda entera y los
 * limitadores con su prefijo (los de serie de Stalwart, `ip` y `sender`, no).
 */
export function soloLimiteEnvio015(leidos: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(leidos).filter(
      ([clave]) =>
        clave.startsWith(`${PREFIJO_BUSQUEDA_015}.`) ||
        clave.startsWith(`${PREFIJO_LIMITADORES_015}.${PREFIJO_LIMITADOR_ENVIO}`),
    ),
  );
}

/** Ids de los limitadores de Mailway que hay entre las claves leídas. */
export function limitadoresDeEnvio015(leidos: Record<string, string>): string[] {
  const ids = new Set<string>();
  const prefijo = `${PREFIJO_LIMITADORES_015}.`;
  for (const clave of Object.keys(leidos)) {
    if (!clave.startsWith(`${prefijo}${PREFIJO_LIMITADOR_ENVIO}`)) continue;
    ids.add(clave.slice(prefijo.length).split('.')[0]!);
  }
  return [...ids].sort();
}

export function mismosAjustes(a: Record<string, string>, b: Record<string, string>): boolean {
  const clavesA = Object.keys(a);
  return clavesA.length === Object.keys(b).length && clavesA.every((clave) => a[clave] === b[clave]);
}

/* ------------------------------ Stalwart 0.16 ------------------------------ */

/** Prefijo de la descripción de los limitadores de Mailway (`x:MtaInboundThrottle`). */
export const DESCRIPCION_LIMITADOR_016 = 'Mailway: envío por buzón';

export interface Limitador016 {
  description: string;
  enable: boolean;
  key: Record<string, boolean>;
  match: { match: Record<string, never>; else: string };
  rate: { count: number; period: number };
}

function limitador016(etiqueta: string, condicion: string, tope: number): Limitador016 {
  return {
    description: `${DESCRIPCION_LIMITADOR_016} (${etiqueta})`,
    enable: true,
    key: { authenticatedAs: true },
    match: { match: {}, else: condicion },
    rate: { count: tope, period: PERIODO_ENVIO_MS },
  };
}

/** Los limitadores de Mailway para Stalwart 0.16, por su descripción. */
export function limitadoresEnvio016(input: SendLimitsInput): Map<string, Limitador016> {
  const limites = normalizarLimites(input);
  const deseados = new Map<string, Limitador016>();
  for (const tope of limites.topes) {
    const l = limitador016(`${tope} al día`, condicionDeTope(tope), tope);
    deseados.set(l.description, l);
  }
  const resto = limitador016('resto', condicionDelResto(), limites.porDefecto);
  deseados.set(resto.description, resto);
  return deseados;
}

/** Entradas de la búsqueda para Stalwart 0.16 (con la centinela): dominio → valor. */
export function busquedaEnvio016(input: SendLimitsInput): Map<string, string> {
  const limites = normalizarLimites(input);
  const entradas = new Map<string, string>([[DOMINIO_CENTINELA, '0']]);
  for (const [dominio, tope] of limites.dominios) entradas.set(dominio, String(tope));
  return entradas;
}
