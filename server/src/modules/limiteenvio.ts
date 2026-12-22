import type { FastifyInstance } from 'fastify';
import { db, now } from '../core/db';
import { normalizeHostname } from '../core/hostnames';
import { withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import { ultimaApiDelMotor, ultimaSerieDelMotor } from '../engine/apiconocida';
import { MAX_TOPE_ENVIO, normalizarLimites, topeDeEnvio, type SendLimitsInput, type SendLimitsResult } from '../engine/limiteenvio';
import type { MailEngine } from '../engine/types';
import { fireAlert, resolveAlert } from './alerts';
import { audit, auditSystem } from './audit';
import { requireAdmin } from './auth';
import { exigirSinMantenimiento, mantenimientoActivo } from './mantenimiento';
import { getJsonSetting, setJsonSetting } from './settings';

/**
 * Límite de envío por buzón (engine/limiteenvio.ts). La API `/v1/send` tiene
 * su cupo, pero un buzón que entra por SMTP con su contraseña o con una de
 * aplicación (o desde el correo web) enviaba sin tope: una contraseña robada
 * bastaba para dañar la reputación de la IP que comparten todos los clientes.
 *
 * Cada plan dice cuántos destinatarios al día admite cada buzón
 * (`smtpDailyLimit`) y este módulo lo lleva al motor: calcula el tope de cada
 * dominio y lo concilia al arrancar, tras cada cambio que lo altera (un plan,
 * el plan de un cliente, un dominio) y desde el vigilante, que además repite
 * la comprobación cada hora por si alguien lo tocó en el motor. Nada de esto
 * bloquea una ruta: va en segundo plano, y mientras un dominio nuevo no está
 * conciliado le vale el tope del «resto».
 *
 * El tope del motor es el del plan MÁS el cupo diario de la API del plan: la
 * API se autentica en el SMTP como el buzón remitente y el motor no distingue
 * sus envíos, así que con solo el del plan un cliente que usa la API se
 * quedaría sin poder enviar antes de agotar su cupo. Los dos contadores
 * empiezan a medianoche UTC (el del motor es una ventana fija de un día), de
 * modo que la API nunca choca con el motor antes que con su propio cupo, y a
 * cada buzón le queda al menos el del plan para sus programas de correo.
 */

/** Destinatarios al día por buzón de un plan que no lo indica. */
export const ENVIOS_POR_BUZON_POR_DEFECTO = 1000;
/** Tope de quien se autentica con un dominio que el panel no conoce (o aún no ha conciliado). */
export const TOPE_DEL_RESTO = ENVIOS_POR_BUZON_POR_DEFECTO;

const CLAVE_ESTADO = 'motor_limite_envio';
const ALERTA = 'engine_send_limit';
const CERROJO = 'motor:limite-envio';

export interface EstadoLimiteEnvio {
  /** Última vez que se comprobó en el motor (con o sin cambios). */
  comprobadoEn: number;
  /** Lo que se quería dejar en esa comprobación; null si no llegó a quedar aplicado. */
  huella: string | null;
  /** La escritura pudo llegar al motor sin su recarga: la siguiente recarga pase lo que pase. */
  recargaPendiente: boolean;
  /** Errores y avisos del motor en la última comprobación (sin secretos). */
  errores: string[];
  avisos: string[];
}

export function estadoLimiteEnvio(): EstadoLimiteEnvio | null {
  return getJsonSetting<EstadoLimiteEnvio>(CLAVE_ESTADO);
}

/**
 * Tope de un buzón en el motor: lo que el plan le deja enviar más el cupo
 * diario de la API del plan (ver arriba). Con la API sin límite diario (0) no
 * hay cupo que sumar: el del plan acota también lo que el buzón envía por API.
 */
export function topeDelPlan(plan: { smtpDailyLimit: number; apiDailyLimit: number }): number {
  return topeDeEnvio(plan.smtpDailyLimit + Math.max(0, plan.apiDailyLimit));
}

function dominioDe(usuario: string | null): string | null {
  if (!usuario) return null;
  const arroba = usuario.lastIndexOf('@');
  return arroba > 0 && arroba < usuario.length - 1 ? normalizeHostname(usuario.slice(arroba + 1)) : null;
}

/**
 * Lo que debe tener el motor: el tope de cada dominio de cada cliente, según
 * su plan. Cuentan también los dominios con los que aún se autentica algún
 * buzón durante un cambio de dominio (su usuario del motor puede no ser ya de
 * un dominio dado de alta). Si un dominio saliera con dos topes, el menor.
 */
export function limitesDeseados(): SendLimitsInput {
  const domains: Record<string, number> = {};
  const anotar = (dominio: string | null, tope: number) => {
    if (!dominio) return;
    domains[dominio] = Math.min(domains[dominio] ?? MAX_TOPE_ENVIO, tope);
  };
  const deDominios = db
    .prepare(
      `SELECT d.domain AS dominio, p.smtp_daily_limit AS smtp, p.api_daily_limit AS api
       FROM domains d JOIN clients c ON c.id = d.client_id JOIN plans p ON p.id = c.plan_id`,
    )
    .all() as { dominio: string; smtp: number; api: number }[];
  for (const f of deDominios) {
    anotar(normalizeHostname(f.dominio), topeDelPlan({ smtpDailyLimit: f.smtp, apiDailyLimit: f.api }));
  }
  const deUsuarios = db
    .prepare(
      `SELECT m.usuario_motor AS actual, m.usuario_cambiando_a AS nuevo, m.login_anterior AS anterior,
              p.smtp_daily_limit AS smtp, p.api_daily_limit AS api
       FROM mailboxes m JOIN domains d ON d.id = m.domain_id
         JOIN clients c ON c.id = d.client_id JOIN plans p ON p.id = c.plan_id
       WHERE m.usuario_motor IS NOT NULL OR m.usuario_cambiando_a IS NOT NULL OR m.login_anterior IS NOT NULL`,
    )
    .all() as { actual: string | null; nuevo: string | null; anterior: string | null; smtp: number; api: number }[];
  for (const f of deUsuarios) {
    const tope = topeDelPlan({ smtpDailyLimit: f.smtp, apiDailyLimit: f.api });
    for (const usuario of [f.actual, f.nuevo, f.anterior]) anotar(dominioDe(usuario), tope);
  }
  return { defaultDaily: TOPE_DEL_RESTO, domains };
}

/**
 * Lo deseado en una línea comparable: con el motor al que va (0.15 y 0.16 lo
 * guardan distinto) y su serie. 1.x lo guarda como 0.16, pero tras pasar de
 * una a otra el vigilante lo vuelve a comprobar en el motor nuevo: no
 * depende de que la migración lo haya copiado.
 */
function huellaDe(deseado: SendLimitsInput): string {
  const limites = normalizarLimites(deseado);
  const motor = [ultimaApiDelMotor(), ultimaSerieDelMotor()];
  return JSON.stringify([motor, limites.porDefecto, [...limites.dominios]]);
}

/** ¿Lo último que quedó aplicado en el motor es lo que hoy pide la base? */
export function limiteEnvioAlDia(): boolean {
  const estado = estadoLimiteEnvio();
  return Boolean(estado) && !estado!.recargaPendiente && estado!.errores.length === 0 && estado!.huella === huellaDe(limitesDeseados());
}

function avisar(errores: string[]): void {
  fireAlert({
    severity: 'warning',
    type: 'engine_send_limit',
    dedupeKey: ALERTA,
    title: 'El límite de envío por buzón no está aplicado',
    message: `El servidor de correo no ha aceptado el límite de envío por buzón de los planes. Detalle: ${errores.slice(0, 5).join(' · ')}`,
    remedy:
      'Mientras tanto, un buzón puede superar por SMTP el límite de envío de su plan. Se reintentará automáticamente; si no se resuelve, revisa el registro del servidor de correo y ejecuta «sudo mailway comprobar».',
  });
}

/**
 * Deja en el motor el límite de envío de cada dominio y abre o cierra su
 * aviso. Devuelve null si no hay motor o está en mantenimiento (lo repite el
 * vigilante al terminar). Lanza si el motor no responde: quien llama decide.
 *
 * `motor` es para la provisión durante un cambio de versión, que trabaja con
 * el motor sin el guardián del mantenimiento.
 */
export async function aplicarLimiteEnvio(opciones: { motor?: MailEngine } = {}): Promise<SendLimitsResult | null> {
  if (!opciones.motor && (!engineConfigured() || mantenimientoActivo())) return null;
  return withLock(CERROJO, async () => {
    const motor = opciones.motor ?? getEngine();
    const previo = estadoLimiteEnvio();
    const deseado = limitesDeseados();
    let resultado: SendLimitsResult;
    try {
      resultado = await motor.applySendLimits(deseado, { reload: Boolean(previo?.recargaPendiente) });
    } catch (err) {
      // No se sabe hasta dónde llegó: la próxima vez se recarga aunque el
      // motor ya tenga guardado lo que se le pide.
      setJsonSetting(CLAVE_ESTADO, {
        comprobadoEn: now(),
        huella: null,
        recargaPendiente: true,
        errores: [err instanceof Error ? err.message : String(err)],
        avisos: [],
      } satisfies EstadoLimiteEnvio);
      throw err;
    }
    // La huella se calcula después de hablar con el motor: ya se sabe su versión.
    const bien = resultado.errors.length === 0;
    setJsonSetting(CLAVE_ESTADO, {
      comprobadoEn: now(),
      huella: bien ? huellaDe(deseado) : null,
      recargaPendiente: !bien,
      errores: resultado.errors,
      avisos: resultado.warnings,
    } satisfies EstadoLimiteEnvio);
    if (resultado.changed) {
      auditSystem('engine.send_limit_synced', {
        domains: Object.keys(deseado.domains).length,
        errors: resultado.errors.length,
      });
    }
    if (bien) resolveAlert(ALERTA, { notify: true, what: 'límite de envío por buzón' });
    else avisar(resultado.errors);
    return resultado;
  });
}

/* ------------------------------ Segundo plano ------------------------------ */

const enCurso = new Set<Promise<void>>();
let programado = false;

/**
 * Concilia el límite sin esperarlo: lo llaman las rutas que cambian un plan,
 * el plan de un cliente o un dominio. Varias llamadas seguidas se juntan en
 * una. Si falla (motor caído, mantenimiento), el estado guardado deja de
 * estar al día y el vigilante lo repite.
 */
export function programarLimiteEnvio(): void {
  if (programado || !engineConfigured()) return;
  programado = true;
  const promesa = (async () => {
    // Al siguiente turno: se juntan los cambios de la misma petición.
    await new Promise((resolve) => setImmediate(resolve));
    programado = false;
    await aplicarLimiteEnvio();
  })()
    .catch(() => {
      // Nunca afecta a la ruta que lo lanzó: el estado y el aviso lo dicen.
    })
    .finally(() => enCurso.delete(promesa));
  enCurso.add(promesa);
}

/** Espera a que terminen las conciliaciones en segundo plano (pruebas y herramientas). */
export async function esperarLimiteEnvio(): Promise<void> {
  while (enCurso.size > 0) await Promise.allSettled([...enCurso]);
}

/* ---------------------------------- Rutas ---------------------------------- */

export function registerLimiteEnvioRoutes(app: FastifyInstance): void {
  /** Estado del límite para Ajustes → Servidor de correo. Solo lee la base. */
  app.get('/api/engine/send-limits', async (req) => {
    requireAdmin(req);
    const estado = estadoLimiteEnvio();
    const deseado = normalizarLimites(limitesDeseados());
    return {
      configured: engineConfigured(),
      upToDate: limiteEnvioAlDia(),
      checkedAt: estado?.comprobadoEn ?? null,
      defaultDaily: deseado.porDefecto,
      domains: deseado.dominios.size,
      limits: deseado.topes,
      errors: estado?.errores ?? [],
      warnings: estado?.avisos ?? [],
    };
  });

  /** Aplica ya el límite de los planes en el motor. */
  app.post('/api/engine/send-limits', async (req) => {
    requireAdmin(req);
    exigirSinMantenimiento();
    const resultado = await aplicarLimiteEnvio();
    if (!resultado) return { applied: false, changed: false, errors: [], warnings: [] };
    audit(req, 'engine.send_limit_applied', { changed: resultado.changed, errors: resultado.errors.length });
    return {
      applied: resultado.errors.length === 0,
      changed: resultado.changed,
      errors: resultado.errors,
      warnings: resultado.warnings,
    };
  });
}
