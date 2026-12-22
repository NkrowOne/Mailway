import { now } from '../core/db';
import { getEngine } from '../engine';
import { fireAlert, resolveAlert } from './alerts';
import { auditSystem } from './audit';
import { borradoReal, guardarBorradoReal, hayBorradoPendiente, leerBorradoReal, type BorradoReal } from './borradoreal';

/**
 * Reconstrucción del almacén del motor (ver `borradoreal.ts`): cuándo toca y
 * cómo ha terminado. La hace `deploy/copias.sh almacen` durante la copia
 * externa; aparte de `borradoreal.ts` porque este usa el motor, que a su vez
 * anota allí cada borrado.
 */

const DIA = 24 * 60 * 60 * 1000;
/** Rehacer el almacén alarga la parada de esa noche: como mucho, una vez por semana. */
export const DIAS_ENTRE_RECONSTRUCCIONES = 7;
const ALERTA = 'borrado_real';

export interface Preparacion {
  ok: true;
  necesario: boolean;
  /** Lo borrado antes de este momento queda fuera del almacén nuevo. */
  inicio: number | null;
  motivo: string;
}

/**
 * Antes de parar el motor: decide si toca rehacer el almacén y, si toca, pide
 * al motor que limpie lo eliminado. `inicio` se toma antes de esa limpieza: un
 * buzón borrado mientras tanto espera a la siguiente.
 */
export async function prepararReconstruccion(motoresAnteriores: number, t = now()): Promise<Preparacion> {
  guardarBorradoReal({ motoresAnteriores });
  const e = leerBorradoReal();
  const no = (motivo: string): Preparacion => ({ ok: true, necesario: false, inicio: null, motivo });
  if (!hayBorradoPendiente(e)) return no('No se ha borrado ningún buzón desde la última vez.');
  if (e.inicioAt !== undefined && t - e.inicioAt < DIAS_ENTRE_RECONSTRUCCIONES * DIA - DIA / 2) {
    return no(`Se ha hecho hace menos de ${DIAS_ENTRE_RECONSTRUCCIONES} días.`);
  }
  const motor = getEngine();
  if ((await motor.detectSerie()) !== '1') return no('El motor no es Stalwart 1.x.');
  await motor.purgeDeletedData();
  return { ok: true, necesario: true, inicio: t, motivo: '' };
}

/** Resultado de la reconstrucción, que da `deploy/copias.sh` con el motor ya en marcha. */
export function registrarReconstruccion(bien: boolean, inicio: number, t = now()): BorradoReal {
  if (bien) {
    guardarBorradoReal({ inicioAt: inicio, terminadaAt: t });
    auditSystem('engine.store_rebuilt', { inicio, terminada: t });
    resolveAlert(ALERTA);
  } else {
    auditSystem('engine.store_rebuild_failed', { inicio });
    fireAlert({
      severity: 'warning',
      type: ALERTA,
      dedupeKey: ALERTA,
      title: 'El borrado completo del correo eliminado no ha terminado',
      message: 'El motor de correo sigue funcionando con su almacén anterior y no se ha perdido correo. Los buzones eliminados aún están en sus ficheros.',
      remedy: 'Se repite en la copia externa de la próxima noche. Si vuelve a fallar, el motivo está en el registro de las copias de Skyway.',
    });
  }
  return borradoReal();
}
