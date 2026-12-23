import { now } from '../core/db';
import { withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import type { AutoBansResult } from '../engine/bloqueos';
import { fireAlert, resolveAlert } from './alerts';
import { auditSystem } from './audit';
import { getJsonSetting, setJsonSetting } from './settings';

/**
 * Bloqueos automáticos de direcciones IP del motor: que todos caduquen, y
 * retirar los que ya había sin fecha de fin (el porqué, en engine/bloqueos.ts).
 * Lo hace el vigilante cada hora y no solo los ajustes recomendados, que se
 * aplican al instalar: así lo reciben las instalaciones que ya existían, con
 * solo actualizar, y se repara si alguien lo cambia en el motor.
 */

const CLAVE_ESTADO = 'motor_bloqueos';
const ALERTA = 'engine_auto_bans';

interface EstadoBloqueos {
  comprobadoEn: number;
  /** Se empezó a escribir y no consta que el motor lo haya aplicado: la próxima vez se recarga sin más. */
  recargaPendiente: boolean;
}

function anotar(recargaPendiente: boolean): void {
  setJsonSetting(CLAVE_ESTADO, { comprobadoEn: now(), recargaPendiente } satisfies EstadoBloqueos);
}

/** Lanza si el motor no responde (quien llama decide); lo que el motor rechaza abre un aviso. */
export async function aplicarCaducidadBloqueos(): Promise<AutoBansResult | null> {
  if (!engineConfigured()) return null;
  return withLock('motor:bloqueos', async () => {
    const reload = getJsonSetting<EstadoBloqueos>(CLAVE_ESTADO)?.recargaPendiente === true;
    // Antes de empezar: si el panel se detiene a mitad, lo escrito no se queda sin aplicar.
    anotar(true);
    const r = await getEngine().syncAutoBans({ reload });
    anotar(r.errors.length > 0);
    // Solo cuántos: las direcciones IP no se copian al registro del panel.
    if (r.changed) auditSystem('engine.auto_bans_synced', { lifted: r.lifted, errors: r.errors.length });
    if (r.errors.length === 0) {
      resolveAlert(ALERTA, { notify: true, what: 'caducidad de los bloqueos automáticos' });
      return r;
    }
    fireAlert({
      severity: 'warning',
      type: 'engine_auto_bans',
      dedupeKey: ALERTA,
      title: 'Los bloqueos automáticos de direcciones IP no caducan',
      message: `El servidor de correo puede rechazar de forma indefinida los mensajes de otro servidor, para todos los clientes. Detalle: ${r.errors.slice(0, 5).join(' · ')}`,
      remedy:
        'El sistema volverá a intentarlo cada 10 minutos. Si el error continúa, aplica los ajustes recomendados en Ajustes → Servidor de correo y revisa el registro del servidor de correo.',
    });
    return r;
  });
}
