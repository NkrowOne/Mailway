import { db, now } from '../core/db';
import { withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import type { ClosedDomain } from '../engine/recepcioncerrada';
import type { ClosedDomainsResult } from '../engine/types';
import { fireAlert, resolveAlert } from './alerts';
import { getJsonSetting, setJsonSetting } from './settings';

/**
 * Clientes cuyos buzones ya no reciben correo (`clients.recepcion_cerrada_at`).
 * Suspender un cliente cierra el acceso, pero el correo le sigue llegando;
 * esto es el paso siguiente: cada mensaje se rechaza y quien escribe recibe el
 * error (engine/recepcioncerrada.ts). Lo pide Skyway al acabar el plazo de
 * descarga de un contrato terminado, o antes si el cliente lo solicita.
 *
 * El motor se deja siempre igual que la base de datos: lo llaman la ruta que
 * cambia el cliente, el borrado de un dominio, la medición de su MX y el
 * vigilante, que repite lo que no se pudo aplicar.
 */

const CLAVE_ESTADO = 'motor_recepcion_cerrada';
const ALERTA = 'engine_recepcion_cerrada';

interface EstadoCierre {
  /** Los que se cerraron la última vez: al salir de la lista hay que volver a activarlos. */
  dominios: string[];
  /** La última escritura no se aplicó: se repite. */
  recargaPendiente: boolean;
  at: number;
}

export interface ReceptionResult {
  /** El motor está como dice la base de datos. */
  applied: boolean;
  error: string | null;
}

export function dominiosCerrados(): ClosedDomain[] {
  return (
    db
      .prepare(
        `SELECT d.domain, d.recepcion_externa FROM domains d JOIN clients c ON c.id = d.client_id
          WHERE c.recepcion_cerrada_at IS NOT NULL ORDER BY d.domain`,
      )
      .all() as { domain: string; recepcion_externa: number }[]
  ).map((r) => ({ domain: r.domain, external: r.recepcion_externa === 1 }));
}

/** Deja el motor con la lista actual. Nunca lanza: lo que falle queda en `error` y lo repite el vigilante. */
export async function sincronizarRecepcionCerrada(): Promise<ReceptionResult> {
  if (!engineConfigured()) return { applied: false, error: 'El servidor de correo no está configurado.' };
  return withLock('motor:recepcion-cerrada', async () => {
    const cerrados = dominiosCerrados();
    const previo = getJsonSetting<EstadoCierre>(CLAVE_ESTADO);
    // Sin nadie cerrado, ni antes ni ahora, no hay nada que mirar en el motor.
    if (cerrados.length === 0 && !previo) return { applied: true, error: null };
    const siguen = new Set(cerrados.map((d) => d.domain));
    const reopen = (previo?.dominios ?? []).filter((d) => !siguen.has(d));
    let r: ClosedDomainsResult;
    try {
      r = await getEngine().syncClosedDomains(cerrados, { reopen, reload: previo?.recargaPendiente === true });
    } catch (err) {
      // Se anotan todos: si alguno llegó a cerrarse, al salir de la lista se abre.
      anotar([...siguen, ...reopen], true);
      return avisar((err as Error).message);
    }
    if (r.customized && cerrados.length > 0) {
      anotar([...siguen], true);
      return avisar('La fase RCPT del servidor de correo (session.rcpt.script o MtaStageRcpt.script) tiene un guion ajeno a Mailway, que no se ha modificado.');
    }
    const fallo = r.errors.length > 0 ? r.errors.slice(0, 5).join(' · ') : null;
    anotar(fallo ? [...siguen, ...reopen] : [...siguen], fallo !== null);
    if (fallo) return avisar(fallo);
    resolveAlert(ALERTA);
    return { applied: true, error: null };
  });
}

function anotar(dominios: string[], recargaPendiente: boolean): void {
  setJsonSetting(CLAVE_ESTADO, { dominios, recargaPendiente, at: now() } satisfies EstadoCierre);
}

function avisar(error: string): ReceptionResult {
  fireAlert({
    severity: 'warning',
    type: 'engine_recepcion',
    dedupeKey: ALERTA,
    title: 'No se ha podido cerrar o abrir la recepción de correo de un cliente',
    message: error,
    remedy: 'El sistema volverá a intentarlo cada 10 minutos. Si el error continúa, revisa el estado del servidor de correo.',
  });
  return { applied: false, error };
}
