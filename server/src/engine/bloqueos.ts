/**
 * Bloqueos automáticos de direcciones IP del motor (Stalwart 0.16 y 1.x).
 *
 * Stalwart cuenta cuatro cosas de cada IP a lo largo de un día y, al pasar de
 * su umbral, deja de aceptar sus conexiones, para siempre si no se le dice otra
 * cosa: fallos de contraseña (100), destinatarios que no existen (35),
 * conexiones que se cierran sin hacer nada (150) y rutas web de escáner (30).
 *
 * «Para siempre» es un problema con los cuatro (comprobado con 1.3.1 en
 * ejecución, server/test/panel-motor-real.test.ts):
 *
 * - Fallos de contraseña: con Bulwark los titulares entran con su IP real y
 *   una pestaña abierta tras cambiar la contraseña reintenta con la anterior:
 *   en minutos bloquearía a una oficina entera, también en IMAP y SMTP.
 * - Destinatarios que no existen: basta con que un servidor de Google u
 *   Outlook entregue 36 mensajes en un día a direcciones mal escritas, a un
 *   buzón eliminado o a un dominio que ya no está. Desde entonces, ningún
 *   cliente recibe lo que llegue por esa IP, sin aviso para nadie.
 * - Las otras dos: varios abonados de un operador comparten una IP, y el
 *   equipo infectado de uno dejaría sin correo a los demás.
 *
 * Con una hora de bloqueo los umbrales frenan igual a quien prueba contraseñas
 * o direcciones, y quien envía correo legítimo lo reintenta durante días: el
 * mensaje llega con retraso, pero llega. Al caducar, la cuenta empieza de cero.
 */
export const CADUCIDAD_BLOQUEO_MS = 60 * 60 * 1000;

/** Duración de cada bloqueo en `x:Security`, en milisegundos; null es para siempre (el valor del motor). */
export const PERIODOS_BLOQUEO = ['authBanPeriod', 'abuseBanPeriod', 'loiterBanPeriod', 'scanBanPeriod'] as const;

export type AjustesBloqueo = Partial<Record<(typeof PERIODOS_BLOQUEO)[number], number | null>>;

/** Los que no caducan, o tardan más de lo previsto, con su valor nuevo. Un periodo más corto se respeta. */
export function periodosPorCorregir(ajustes: AjustesBloqueo): AjustesBloqueo {
  const correctos = (periodo: number | null | undefined) =>
    typeof periodo === 'number' && periodo > 0 && periodo <= CADUCIDAD_BLOQUEO_MS;
  return Object.fromEntries(
    PERIODOS_BLOQUEO.filter((clave) => !correctos(ajustes[clave])).map((clave) => [clave, CADUCIDAD_BLOQUEO_MS]),
  );
}

/** `x:BlockedIp`, con lo que mira Mailway. */
export interface BloqueoIp {
  id: string;
  reason?: string;
  expiresAt?: string | null;
}

/** Los motivos que pone el motor. `manual` y `other` son de quien lo administra: no se tocan. */
const MOTIVOS_AUTOMATICOS = new Set(['authFailure', 'rcptToFailure', 'loitering', 'portScanning']);

/**
 * Bloqueos automáticos que sobran: los que se crearon sin fecha de fin y los
 * que ya han caducado, que el motor conserva guardados con su IP.
 */
export function bloqueosQueSobran(bloqueos: BloqueoIp[], ahora: number): { sinFin: string[]; caducados: string[] } {
  const automaticos = bloqueos.filter((b) => MOTIVOS_AUTOMATICOS.has(b.reason ?? ''));
  return {
    sinFin: automaticos.filter((b) => !b.expiresAt).map((b) => b.id),
    caducados: automaticos.filter((b) => b.expiresAt && Date.parse(b.expiresAt) < ahora).map((b) => b.id),
  };
}

export interface AutoBansResult {
  /** false con Stalwart 0.15, que no sabe poner fecha de fin a un bloqueo. */
  supported: boolean;
  /** Se ha corregido la duración o se ha retirado algún bloqueo sin fecha de fin. */
  changed: boolean;
  /** Bloqueos sin fecha de fin retirados. */
  lifted: number;
  errors: string[];
}
