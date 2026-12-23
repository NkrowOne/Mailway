import { db, now } from '../core/db';
import { withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import type { RemoteDomainsResult } from '../engine/types';
import { fireAlert, resolveAlert } from './alerts';
import { getJsonSetting, setJsonSetting } from './settings';

/**
 * Dominios con la recepción en otro proveedor: su MX público apunta a otro
 * servidor (un traslado en preparación o un dominio que solo envía desde
 * Mailway). Mientras sea así, el motor entrega por ese MX lo que se envía
 * desde aquí a sus direcciones; véase engine/recepcion.ts.
 *
 * La lista sale de la última medición DEFINITIVA del MX de cada dominio
 * (refreshDomainDns): una consulta fallida no la cambia. Si el MX pasa a este
 * servidor, el dominio sale de la lista en la siguiente medición; mientras
 * tanto, lo que salga por MX y vuelva aquí se entrega en local.
 */

const CLAVE_ESTADO = 'motor_recepcion_externa';
const ALERTA_PERSONALIZADA = 'engine_recepcion_personalizada';
const ALERTA_RECARGA = 'engine_recepcion_recarga';
const ALERTA_SIN_SOPORTE = 'engine_recepcion_sin_soporte';

interface EstadoRecepcion {
  dominios: string[];
  /** La última escritura no se aplicó (la recarga del motor falló): se repite. */
  recargaPendiente: boolean;
  at: number;
}

export function dominiosConRecepcionExterna(): string[] {
  return (
    db.prepare('SELECT domain FROM domains WHERE recepcion_externa = 1 ORDER BY domain').all() as { domain: string }[]
  ).map((r) => r.domain);
}

/**
 * Los que hay que avisar si el motor no puede entregarles por su MX. Un cliente
 * suspendido se está yendo o no paga: pedir que cambie el MX a este servidor le
 * quitaría el correo a su proveedor nuevo (como en el aviso de su DNS). Cuando
 * se va, Skyway cierra la recepción y el motor ya entrega fuera.
 */
function dominiosSinEntregaExterna(): string[] {
  return (
    db
      .prepare('SELECT d.domain FROM domains d JOIN clients c ON c.id = d.client_id WHERE d.recepcion_externa = 1 AND c.suspended = 0 ORDER BY d.domain')
      .all() as { domain: string }[]
  ).map((r) => r.domain);
}

/**
 * Deja el motor con la lista actual. La llaman la medición de un dominio
 * cuando su recepción cambia, el borrado de un dominio y el vigilante (que
 * repara lo que no se pudo aplicar: un motor caído o una recarga fallida).
 * Nunca lanza.
 */
export async function sincronizarRecepcionExterna(): Promise<RemoteDomainsResult | null> {
  if (!engineConfigured()) return null;
  return withLock('motor:recepcion', async () => {
    const dominios = dominiosConRecepcionExterna();
    const previo = getJsonSetting<EstadoRecepcion>(CLAVE_ESTADO);
    let r: RemoteDomainsResult;
    try {
      r = await getEngine().syncRemoteDomains(dominios, { reload: previo?.recargaPendiente === true });
    } catch {
      // Motor caído: ya lo avisa el vigilante del motor; se reintenta después.
      return null;
    }

    if (r.unsupported) {
      // Stalwart 0.16 y 1.x: las reglas de 0.15 no valen y aún no hay equivalente
      // comprobado. Se avisa solo si algún dominio las necesita.
      const afectados = dominiosSinEntregaExterna();
      if (afectados.length > 0) {
        fireAlert({
          severity: 'warning',
          type: 'engine_recepcion',
          dedupeKey: ALERTA_SIN_SOPORTE,
          actualizar: true,
          title: 'El correo enviado desde este servidor no llega a los dominios que reciben en otro proveedor',
          message:
            `Dominios: ${afectados.join(', ')}. Con Stalwart 0.16 y 1.x, esos mensajes se entregan en los buzones de este servidor, o se rechazan si la dirección no existe en él.`,
          remedy:
            'Cambia el MX de esos dominios a este servidor cuando sus buzones estén listos. Hasta entonces, avisa a quien les escriba desde aquí.',
        });
      } else {
        resolveAlert(ALERTA_SIN_SOPORTE);
      }
      resolveAlert(ALERTA_PERSONALIZADA);
      setJsonSetting(CLAVE_ESTADO, { dominios, recargaPendiente: false, at: now() } satisfies EstadoRecepcion);
      return r;
    }
    resolveAlert(ALERTA_SIN_SOPORTE);

    if (r.customized) {
      // Sin dominios afectados, la personalización no estorba a nada.
      if (dominios.length > 0) {
        fireAlert({
          severity: 'warning',
          type: 'engine_recepcion',
          dedupeKey: ALERTA_PERSONALIZADA,
          actualizar: true,
          title: 'El servidor de correo tiene personalizada la entrega de los mensajes',
          message:
            `Las reglas session.rcpt.directory, queue.strategy.route o queue.strategy.schedule tienen valores ajenos a Mailway y no se han modificado. ` +
            `Mientras tanto, el correo enviado desde aquí a ${dominios.join(', ')}, que reciben en otro proveedor, se entrega en los buzones de este servidor o se rechaza.`,
          remedy:
            'Elimina esas claves en la administración de Stalwart y Mailway escribirá las suyas. Si la personalización es necesaria, añade las reglas de docs/INTEGRACIONES.md («Recepción en otro proveedor»).',
        });
      } else {
        resolveAlert(ALERTA_PERSONALIZADA);
      }
      return r;
    }
    resolveAlert(ALERTA_PERSONALIZADA);

    if (r.errors.length > 0) {
      fireAlert({
        severity: 'warning',
        type: 'engine_recepcion',
        dedupeKey: ALERTA_RECARGA,
        title: 'El servidor de correo no ha aplicado la entrega de los dominios con el correo en otro proveedor',
        message: `Con errores en su configuración, Stalwart no aplica ningún cambio hasta que se reinicia: ${r.errors.slice(0, 5).join(' · ')}`,
        remedy: 'Corrige esos errores en la administración de Stalwart o reinicia el contenedor del motor. Se reintenta automáticamente.',
      });
    } else if (r.changed || previo?.recargaPendiente) {
      resolveAlert(ALERTA_RECARGA, { notify: Boolean(previo?.recargaPendiente), what: 'entrega de los dominios con el correo en otro proveedor' });
    }
    setJsonSetting(CLAVE_ESTADO, { dominios, recargaPendiente: r.errors.length > 0, at: now() } satisfies EstadoRecepcion);
    return r;
  });
}
