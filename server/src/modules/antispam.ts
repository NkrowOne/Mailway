import type { FastifyInstance } from 'fastify';
import { now } from '../core/db';
import { withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import { DIAS_SPAM, FRECUENCIA_REGLAS_MS } from '../engine/antispam';
import type { AntispamResult, EngineAntispamStatus } from '../engine/types';
import { fireAlert, resolveAlert } from './alerts';
import { audit, auditSystem } from './audit';
import { requireAdmin } from './auth';
import { exigirSinMantenimiento } from './mantenimiento';
import { getJsonSetting, setJsonSetting } from './settings';

/**
 * Filtro de correo no deseado del motor (engine/antispam.ts), con el
 * remitente propio, el borrado de Spam y la retención de los informes
 * automáticos que llegan a postmaster@ (engine/informes.ts): el vigilante lo
 * deja como lo quiere Mailway en cada instalación, también en las que ya
 * existían (basta con actualizar), y Ajustes → Servidor de correo enseña su
 * estado. Nada de esto bloquea una ruta ni la puesta en marcha: si el motor
 * no puede descargar sus reglas, el resto se aplica igual y se reintenta.
 */

const CLAVE_ESTADO = 'motor_antispam';
const ALERTA = 'engine_antispam';
/** Margen para que el motor descargue sus reglas antes de avisar de que faltan. */
const MARGEN_DESCARGA_MS = 2 * 60 * 60 * 1000;

export interface EstadoAntispamGuardado {
  /** Última vez que se comprobó y aplicó (con o sin cambios). */
  comprobadoEn: number;
  /** Última vez que se le pidieron al motor las reglas de Stalwart. */
  reglasPedidasEn: number | null;
  /** Errores y avisos de la última aplicación (sin secretos: vienen del motor). */
  errores: string[];
  avisos: string[];
}

export function estadoAntispamGuardado(): EstadoAntispamGuardado | null {
  return getJsonSetting<EstadoAntispamGuardado>(CLAVE_ESTADO);
}

/** Lo que falta en el estado del motor, en frases para el aviso; vacío si está todo. */
export function carenciasAntispam(estado: EngineAntispamStatus): string[] {
  const faltan: string[] = [];
  if (!estado.enabled) faltan.push('el filtro está desactivado en el servidor de correo');
  if (!estado.rules.loaded) faltan.push('el servidor de correo no tiene las reglas de Stalwart');
  if (!estado.mailwayRules) faltan.push('faltan las reglas de Mailway contra la suplantación de marcas');
  if (!estado.strictDnsbl) faltan.push('faltan las listas de bloqueo estrictas de Mailway');
  if (!estado.senderGuard) {
    faltan.push('falta la comprobación de Mailway que impide enviar con una dirección ajena como remitente');
  }
  if (estado.junkRetentionDays !== DIAS_SPAM) {
    faltan.push(`el correo de Spam no se elimina a los ${DIAS_SPAM} días`);
  }
  // null es Stalwart 0.15, que no puede retenerlos: no es una carencia.
  if (estado.reportsHeld === false) {
    faltan.push('los informes automáticos de otros servidores que llegan a postmaster@ se siguen entregando en los buzones');
  }
  return faltan;
}

/**
 * Aplica el filtro de Mailway en el motor y abre o cierra su aviso. Pide las
 * reglas de Stalwart una vez por semana (o ya, con `actualizarReglas`). Si
 * algo falta, solo avisa cuando ya ha pasado el margen de la descarga: en
 * 0.16 la hace una tarea del motor, que tarda un poco. Lanza si el motor no
 * responde (quien llama decide qué hacer).
 */
export async function aplicarAntispam(
  opciones: { actualizarReglas?: boolean } = {},
): Promise<{ resultado: AntispamResult; estado: EngineAntispamStatus | null } | null> {
  if (!engineConfigured()) return null;
  return withLock('motor:antispam', async () => {
    const previo = estadoAntispamGuardado();
    const tocaReglas =
      Boolean(opciones.actualizarReglas) ||
      !previo?.reglasPedidasEn ||
      now() - previo.reglasPedidasEn >= FRECUENCIA_REGLAS_MS;
    const motor = getEngine();
    const resultado = await motor.applyAntispam({ updateRules: tocaReglas });
    const reglasPedidasEn = resultado.rulesRequested ? now() : (previo?.reglasPedidasEn ?? null);
    setJsonSetting(CLAVE_ESTADO, {
      comprobadoEn: now(),
      reglasPedidasEn,
      errores: resultado.errors,
      avisos: resultado.warnings,
    } satisfies EstadoAntispamGuardado);
    if (resultado.changed) {
      auditSystem('engine.antispam_synced', {
        rulesRequested: resultado.rulesRequested,
        errors: resultado.errors.length,
        warnings: resultado.warnings.length,
      });
    }

    const estado = await motor.getAntispamStatus().catch(() => null);
    const faltan = estado ? carenciasAntispam(estado) : [];
    const enMargen = reglasPedidasEn !== null && now() - reglasPedidasEn < MARGEN_DESCARGA_MS;
    if (resultado.errors.length > 0 || (faltan.length > 0 && !enMargen)) {
      const detalle = [...resultado.errors, ...resultado.warnings].slice(0, 5).join(' · ');
      fireAlert({
        severity: 'warning',
        type: 'engine_antispam',
        dedupeKey: ALERTA,
        title: 'El filtro de correo no deseado no está completo',
        message:
          (faltan.length > 0 ? `En el servidor de correo ${faltan.join('; ')}. ` : '') +
          (detalle ? `Detalle: ${detalle}` : 'Mientras tanto, parte del correo no deseado puede llegar a la bandeja de entrada.'),
        remedy:
          'Comprueba que el servidor puede salir a Internet por HTTPS hacia github.com y ejecuta «sudo mailway comprobar», que revisa también el resolutor DNS del servidor de correo. Se vuelve a intentar cada hora; también puedes aplicarlo en Ajustes → «Servidor de correo».',
      });
    } else if (faltan.length === 0) {
      resolveAlert(ALERTA, { notify: true, what: 'filtro de correo no deseado' });
    }
    return { resultado, estado };
  });
}

export function registerAntispamRoutes(app: FastifyInstance): void {
  /** Estado del filtro para Ajustes → Servidor de correo. No falla si el motor no responde. */
  app.get('/api/engine/antispam', async (req) => {
    requireAdmin(req);
    const guardado = estadoAntispamGuardado();
    let estado: EngineAntispamStatus | null = null;
    let error: string | null = null;
    if (!engineConfigured()) {
      error = 'El motor de correo aún no está configurado.';
    } else {
      try {
        estado = await getEngine().getAntispamStatus();
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      status: estado,
      error,
      missing: estado ? carenciasAntispam(estado) : [],
      checkedAt: guardado?.comprobadoEn ?? null,
      rulesRequestedAt: guardado?.reglasPedidasEn ?? null,
      errors: guardado?.errores ?? [],
      warnings: guardado?.avisos ?? [],
    };
  });

  /** Aplica ya el filtro de Mailway y pide al motor las reglas de Stalwart. */
  app.post('/api/engine/antispam', async (req) => {
    requireAdmin(req);
    exigirSinMantenimiento();
    const r = await aplicarAntispam({ actualizarReglas: true });
    if (!r) return { applied: false, changed: false, rulesRequested: false, errors: [], warnings: [], status: null };
    audit(req, 'engine.antispam_applied', {
      changed: r.resultado.changed,
      rulesRequested: r.resultado.rulesRequested,
      errors: r.resultado.errors.length,
    });
    return {
      applied: r.resultado.errors.length === 0,
      changed: r.resultado.changed,
      rulesRequested: r.resultado.rulesRequested,
      errors: r.resultado.errors,
      warnings: r.resultado.warnings,
      status: r.estado,
    };
  });
}
