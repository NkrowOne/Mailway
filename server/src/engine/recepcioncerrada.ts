import { DESCRIPCION_016, bloque015, expresion016, type ExpresionMotor } from './antispam';
import { condicionDominios, normalizarDominiosRemotos } from './recepcion';

/**
 * Dominios que ya no reciben correo: los de un cliente cuyo contrato ha
 * terminado y cuyo plazo para llevárselo ha pasado, o que ha pedido dejar de
 * recibirlo. El motor rechaza cada mensaje y quien escribe recibe el error.
 *
 * Por qué no basta con lo que ya ofrece el motor (comprobado con 0.15.5,
 * 0.16.27 y 1.3.1 en ejecución, server/test/panel-motor-real.test.ts):
 *
 * - Quitar al buzón el permiso de recibir: el motor acepta el mensaje y
 *   después lo devuelve. Con correo no deseado, cuyo remitente es falso, esa
 *   devolución llega a quien no ha escrito nada y daña la reputación de la IP,
 *   que comparten todos los clientes.
 * - Quitar o desactivar el dominio: el rechazo («Relay not allowed») cuenta
 *   como destinatario fallido, y con 35 al día Stalwart bloquea la IP de quien
 *   envía, para siempre. Un servidor de Google u Outlook bloqueado deja sin su
 *   correo a los demás clientes.
 *
 * Por eso rechaza un guion de Sieve en la fase RCPT: responde al momento, con
 * un texto que se entiende, y no cuenta como fallo. Es uno solo, fijo; a qué
 * dominios se aplica lo dice el selector de la fase.
 *
 * Si el MX del dominio ya apunta a otro proveedor (`externo`), lo que se envía
 * desde este servidor tiene que salir hacia allí: solo se rechaza lo que llega
 * de Internet. En 1.x, además, el dominio se desactiva en el motor, que así
 * deja de tenerlo por suyo y lo entrega por su MX; en 0.15 lo hacen las reglas
 * de engine/recepcion.ts, y en 0.16 no hay forma (se avisa desde antes, en
 * modules/recepcion.ts).
 *
 * Mailway es el dueño del selector. Si la administración del motor ha puesto
 * el suyo, no se toca.
 */

export interface ClosedDomain {
  domain: string;
  /** Su MX público apunta a otro servidor. */
  external: boolean;
}

export const GUION_CERRADO_ID = 'mailway-recepcion-cerrada';

/** 5.2.1: el buzón existe, pero no admite mensajes. Sin tildes: no todos los servidores las admiten aquí. */
export const RECHAZO_CERRADO = '550 5.2.1 Este buzon ya no recibe mensajes. / This mailbox no longer accepts messages.';

export const GUION_CERRADO = [
  'require ["reject"];',
  '',
  '# Mailway: dominios que ya no reciben correo. El selector de la fase RCPT dice cuales.',
  `reject "${RECHAZO_CERRADO}";`,
  'stop;',
].join('\n');

const USAR = `'${GUION_CERRADO_ID}'`;

/** Qué guion corre en la fase RCPT; ninguno si no hay dominios cerrados. */
export function selectorCerrado(cerrados: ClosedDomain[]): ExpresionMotor {
  const aqui = normalizarDominiosRemotos(cerrados.filter((d) => !d.external).map((d) => d.domain));
  const fuera = normalizarDominiosRemotos(cerrados.filter((d) => d.external).map((d) => d.domain));
  return {
    si: [
      ...(aqui.length > 0 ? [[condicionDominios(aqui), USAR] as [string, string]] : []),
      ...(fuera.length > 0 ? [[`is_empty(authenticated_as) && ${condicionDominios(fuera)}`, USAR] as [string, string]] : []),
    ],
    sino: 'false',
  };
}

/* -------------------------------- 0.16 y 1.x ------------------------------- */

/** `x:SieveSystemScript` del rechazo (sin id). */
export function guionCerrado016(): Record<string, unknown> {
  return { name: GUION_CERRADO_ID, description: DESCRIPCION_016, isActive: true, contents: GUION_CERRADO };
}

export const selectorCerrado016 = (cerrados: ClosedDomain[]) => expresion016(selectorCerrado(cerrados));

/** ¿Es el selector de Mailway, o el de serie (ningún guion)? Cualquier otro es de la administración del motor. */
export function esSelectorNuestro016(valor: unknown): boolean {
  if (valor === null || valor === undefined) return true;
  const { match, else: sino } = valor as { match?: Record<string, { then?: unknown }>; else?: unknown };
  return sino === 'false' && Object.values(match ?? {}).every((m) => m.then === USAR);
}

/* ----------------------------------- 0.15 ---------------------------------- */

const SELECTOR_015 = 'session.rcpt.script';
const GUION_015 = `sieve.trusted.scripts.${GUION_CERRADO_ID}`;
/** Se vacían antes de escribir: no queda la condición de un dominio que ya no está. */
export const PREFIJOS_CERRADO_015 = [SELECTOR_015, GUION_015] as const;

/** Lista vacía → {}: el motor vuelve a su valor de serie. */
export function ajustesCerrado015(cerrados: ClosedDomain[]): Record<string, string> {
  const selector = selectorCerrado(cerrados);
  if (selector.si.length === 0) return {};
  return { [`${GUION_015}.contents`]: GUION_CERRADO, ...bloque015(SELECTOR_015, selector) };
}

export function esClaveCerrado015(clave: string): boolean {
  return PREFIJOS_CERRADO_015.some((p) => clave === p || clave.startsWith(`${p}.`));
}

/** Lo mismo que `esSelectorNuestro016`, con las claves de 0.15. */
export function esSelectorNuestro015(leidos: Record<string, string>): boolean {
  return Object.entries(leidos).every(([clave, valor]) => {
    if (clave === SELECTOR_015) return valor === 'false';
    if (!clave.startsWith(`${SELECTOR_015}.`)) return true;
    if (clave.endsWith('.then')) return valor === USAR;
    return clave.endsWith('.else') ? valor === 'false' : true;
  });
}
