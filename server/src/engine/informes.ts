/**
 * Informes automáticos de otros servidores que llegan a postmaster@ de cada
 * dominio: los agregados de DMARC y los de TLS (TLS-RPT).
 *
 * El DMARC que propone Mailway pide esos informes a postmaster@<dominio>
 * (modules/zonefile.ts), y postmaster@ es un alias hacia el buzón de quien se
 * ocupa del correo en la empresa. Sin más, esa persona recibe cada día uno o
 * dos mensajes de Google, Microsoft… con un fichero comprimido que no está
 * hecho para leerse. El motor ya sabe qué hacer con ellos: los analiza y los
 * guarda 30 días, y un ajuste decide si además los entrega. Mailway lo deja en
 * «no entregar»: el informe se queda en el motor y no llega a ningún buzón.
 *
 * Cómo lo hace Stalwart (leído en su código: v0.15.5, v0.16.27 y v1.3.1):
 *
 * - 0.16 y 1.x (`x:ReportSettings`): cuenta como informe el mensaje sin
 *   autenticar dirigido a una de las direcciones de `inboundReportAddresses`
 *   (de serie, `postmaster@*`) que además lleva un informe: un adjunto XML o
 *   JSON, uno comprimido con nombre de informe o un message/feedback-report.
 *   Con `inboundReportForwarding` en false se le quita ese destinatario y los
 *   demás lo reciben igual. Un mensaje normal a postmaster@ sigue llegando a
 *   quien eligió el cliente.
 * - 0.15 (`report.analysis.forward`): no mira el contenido. En false descarta
 *   entero cualquier mensaje con un destinatario postmaster@: también el que
 *   escribe una persona, el que va además a otros destinatarios y el que envía
 *   un buzón autenticado. Eso es perder correo, así que en 0.15 no se toca:
 *   allí Mailway deja de pedir los informes a postmaster@ (zonefile.ts) y los
 *   que ya se piden se siguen entregando hasta migrar el motor.
 */

/** Dirección de los informes en el motor: postmaster@ de cualquier dominio. */
export const DIRECCION_INFORMES = 'postmaster@*';

/** Lo que se lee de `x:ReportSettings` (Stalwart 0.16 y 1.x). */
export interface AjustesInformes016 {
  /** Direcciones cuyos informes analiza el motor, como conjunto (`{ "postmaster@*": true }`). */
  inboundReportAddresses?: unknown;
  /** Entregar además el informe a su destinatario (de serie, true). */
  inboundReportForwarding?: unknown;
}

/** Las direcciones activas del conjunto leído, tal cual las guarda el motor. */
function direccionesInformes016(valor: unknown): string[] {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return [];
  return Object.entries(valor as Record<string, unknown>)
    .filter(([, activa]) => activa === true)
    .map(([direccion]) => direccion);
}

function incluyePostmaster(direcciones: string[]): boolean {
  return direcciones.some((d) => d.trim().toLowerCase() === DIRECCION_INFORMES);
}

/** ¿Se quedan en el motor los informes que llegan a postmaster@? */
export function informesRetenidos016(leido: AjustesInformes016 | null): boolean {
  if (!leido) return false;
  return leido.inboundReportForwarding === false && incluyePostmaster(direccionesInformes016(leido.inboundReportAddresses));
}

/**
 * Lo que hay que escribir en `x:ReportSettings` para retenerlos, o null si ya
 * está. Las direcciones que alguien haya añadido en el motor se conservan: el
 * conjunto se escribe entero solo cuando le falta postmaster@.
 */
export function cambioInformes016(leido: AjustesInformes016 | null): Record<string, unknown> | null {
  if (informesRetenidos016(leido)) return null;
  const cambio: Record<string, unknown> = {};
  if (leido?.inboundReportForwarding !== false) cambio.inboundReportForwarding = false;
  const direcciones = direccionesInformes016(leido?.inboundReportAddresses);
  if (!incluyePostmaster(direcciones)) {
    cambio.inboundReportAddresses = Object.fromEntries([...direcciones, DIRECCION_INFORMES].map((d) => [d, true]));
  }
  return cambio;
}
