import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, now } from '../core/db';
import { generateMailboxPassword, hashPassword, randomId } from '../core/crypto';
import { badRequest, conflict, notFound } from '../core/errors';
import { buzonLockKey, clientLockKey, mailboxStateLockKey, withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import { audit } from './audit';
import { exigirSinMantenimiento, mantenimientoActivo } from './mantenimiento';
import { createUser, requireAdmin, requireClientAccess, requirePanelAdmin } from './auth';
import { clienteExigeCuentaNubimio, nombreCuentaNubimio, sinAccesoLocal } from './cuentaobligatoria';
import { borrarLlave, listarLlaves, retirarLlaves } from './llaves';
import { dominiosExentos, loginParaMotor } from './direcciones';
import { MAX_TOPE_ENVIO } from '../engine/limiteenvio';
import { ENVIOS_POR_BUZON_POR_DEFECTO, programarLimiteEnvio } from './limiteenvio';
import { sincronizarRecepcionCerrada, type ReceptionResult } from './recepcioncerrada';
import { cancelarTrasladosSuspendidos } from './traslado';

/* --------------------------------- Planes -------------------------------- */

export interface Plan {
  id: string;
  name: string;
  maxDomains: number;
  maxMailboxes: number;
  maxAliases: number;
  mailboxQuotaMb: number;
  apiDailyLimit: number;
  apiPerMinuteLimit: number;
  /** Destinatarios al día de cada buzón por SMTP y correo web (modules/limiteenvio.ts). */
  smtpDailyLimit: number;
  notes: string;
}

interface PlanRow {
  id: string;
  name: string;
  max_domains: number;
  max_mailboxes: number;
  max_aliases: number;
  mailbox_quota_mb: number;
  api_daily_limit: number;
  api_per_minute_limit: number;
  smtp_daily_limit: number;
  notes: string;
}

function toPlan(row: PlanRow): Plan {
  return {
    id: row.id,
    name: row.name,
    maxDomains: row.max_domains,
    maxMailboxes: row.max_mailboxes,
    maxAliases: row.max_aliases,
    mailboxQuotaMb: row.mailbox_quota_mb,
    apiDailyLimit: row.api_daily_limit,
    apiPerMinuteLimit: row.api_per_minute_limit,
    smtpDailyLimit: row.smtp_daily_limit,
    notes: row.notes,
  };
}

export function getPlan(id: string): Plan {
  const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(id) as PlanRow | undefined;
  if (!row) throw notFound('Plan no encontrado.');
  return toPlan(row);
}

export function listPlans(): Plan[] {
  return (db.prepare('SELECT * FROM plans ORDER BY max_mailboxes').all() as PlanRow[]).map(toPlan);
}

/** Planes de ejemplo la primera vez que arranca la instancia. */
export function ensureDefaultPlans(): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM plans').get() as { c: number }).c;
  if (count > 0) return;
  const insert = db.prepare(
    `INSERT INTO plans (id, name, max_domains, max_mailboxes, max_aliases, mailbox_quota_mb,
       api_daily_limit, api_per_minute_limit, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const t = now();
  insert.run('plan_basico', 'Básico', 1, 5, 10, 2048, 500, 30, 'Para empezar: un dominio y 5 buzones.', t);
  insert.run('plan_negocio', 'Negocio', 3, 25, 50, 5120, 5000, 120, 'Varios dominios y equipo mediano.', t);
  insert.run('plan_agencia', 'Agencia', 10, 100, 200, 10240, 20000, 300, 'Para agencias con muchos clientes finales.', t);
}

function clientCountOfPlan(planId: string): number {
  return (
    db.prepare('SELECT COUNT(*) AS c FROM clients WHERE plan_id = ?').get(planId) as { c: number }
  ).c;
}

/* -------------------------------- Clientes -------------------------------- */

export interface Client {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
  planId: string;
  suspended: boolean;
  /** Una suspensión o reactivación del cliente aún debe conciliarse con el motor. */
  suspensionPending: boolean;
  /** Desde cuándo sus buzones rechazan el correo que llega (recepcioncerrada.ts); null, lo reciben. */
  receptionClosedAt: number | null;
  /** Se guarda el texto de sus envíos por la API (solo cuentas propias del servicio). */
  guardarEnvios: boolean;
  notes: string;
  createdAt: number;
  /** Referencia en un sistema externo (p. ej. "skyway:project:<id>"), o null. */
  externalRef: string | null;
  /**
   * Correo web elegido para sus webmail propios: Bulwark o Roundcube. Se cambia con PUT /api/clients/:id/webmail
   * (correoweb.ts).
   */
  webmailMotor: 'roundcube' | 'bulwark';
  /**
   * Buzones contratados, si se cobran por unidades: su límite es ese número
   * cuando es menor que el del plan. Lo pone la integración (Skyway, con las
   * cuotas del cliente). Null = manda el plan.
   */
  buzonesContratados: number | null;
}

interface ClientRow {
  id: string;
  name: string;
  slug: string;
  contact_email: string;
  plan_id: string;
  suspended: number;
  suspension_pending: string | null;
  recepcion_cerrada_at: number | null;
  guardar_envios: number;
  notes: string;
  created_at: number;
  external_ref: string | null;
  webmail_motor: 'roundcube' | 'bulwark';
  buzones_contratados: number | null;
}

function toClient(row: ClientRow): Client {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    contactEmail: row.contact_email,
    planId: row.plan_id,
    suspended: row.suspended === 1,
    suspensionPending: row.suspension_pending != null,
    receptionClosedAt: row.recepcion_cerrada_at,
    guardarEnvios: row.guardar_envios === 1,
    notes: row.notes,
    createdAt: row.created_at,
    externalRef: row.external_ref ?? null,
    webmailMotor: row.webmail_motor === 'bulwark' ? 'bulwark' : 'roundcube',
    buzonesContratados: row.buzones_contratados ?? null,
  };
}

/**
 * El plan de un cliente tal como se le aplica: con los buzones contratados por
 * unidades, su máximo es ese número si es menor que el del plan. Es el que se
 * enseña y se comprueba de cada cliente; `getPlan` es el plan del catálogo.
 */
export function planDe(client: Client): Plan {
  const plan = getPlan(client.planId);
  const contratados = client.buzonesContratados ?? plan.maxMailboxes;
  return { ...plan, maxMailboxes: Math.min(plan.maxMailboxes, contratados) };
}

/**
 * El cliente tal y como lo puede ver quien pregunta. Las notas son internas
 * de la administración (acuerdos, incidencias, precios): un usuario del
 * propio cliente no debe leerlas.
 */
export function clientForViewer(client: Client, viewerIsAdmin: boolean): Client | Omit<Client, 'notes'> {
  if (viewerIsAdmin) return client;
  const { notes: _notas, ...visible } = client;
  return visible;
}

/**
 * Un cliente suspendido no crea nada: ni recursos del plan ni credenciales
 * nuevas (claves de API, contraseñas de aplicación) que seguirían vivas al
 * reactivarlo sin que nadie las hubiera pedido con el cliente en regla.
 *
 * `viewerIsAdmin === false`: quien lo lee es un usuario del propio cliente,
 * que no puede reactivarlo; se le dice a quién acudir. Sin indicarlo (vías sin
 * usuario del panel), el mensaje es el de la administración.
 */
export function assertClientActive(clientId: string, viewerIsAdmin?: boolean): void {
  if (getClient(clientId).suspended) {
    throw badRequest(
      viewerIsAdmin === false
        ? 'Tu cuenta está suspendida: no es posible crear recursos ni credenciales. Ponte en contacto con tu proveedor.'
        : 'Este cliente está suspendido. No es posible crear recursos ni credenciales hasta que se reactive.',
      'client_suspended',
    );
  }
}

export function getClient(id: string): Client {
  const row = db.prepare('SELECT * FROM clients WHERE id = ?').get(id) as ClientRow | undefined;
  if (!row) throw notFound('Cliente no encontrado.');
  return toClient(row);
}

export function listClients(): Client[] {
  return (db.prepare('SELECT * FROM clients ORDER BY created_at DESC').all() as ClientRow[]).map(
    toClient,
  );
}

export interface ClientUsage {
  domains: number;
  mailboxes: number;
  aliases: number;
  apiKeys: number;
  messagesLast30d: number;
}

/**
 * Direcciones que los estándares exigen en todo dominio de correo (RFC 5321:
 * postmaster; RFC 2142: abuse). Son alias del cliente, pero no cuentan para
 * el límite de su plan: un plan pequeño no debe impedir tenerlas.
 */
export const DIRECCIONES_OBLIGATORIAS = ['postmaster', 'abuse'] as const;

export function esDireccionObligatoria(localPart: string): boolean {
  return (DIRECCIONES_OBLIGATORIAS as readonly string[]).includes(localPart);
}

export function getClientUsage(clientId: string): ClientUsage {
  const domains = (
    db.prepare('SELECT COUNT(*) AS c FROM domains WHERE client_id = ?').get(clientId) as { c: number }
  ).c;
  const mailboxes = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM mailboxes m JOIN domains d ON d.id = m.domain_id
         WHERE d.client_id = ?`,
      )
      .get(clientId) as { c: number }
  ).c;
  const aliases = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM aliases a JOIN domains d ON d.id = a.domain_id
         WHERE d.client_id = ? AND a.local_part NOT IN ('postmaster', 'abuse')`,
      )
      .get(clientId) as { c: number }
  ).c;
  const apiKeys = (
    db
      .prepare('SELECT COUNT(*) AS c FROM api_keys WHERE client_id = ? AND revoked_at IS NULL')
      .get(clientId) as { c: number }
  ).c;
  const messagesLast30d = (
    db
      .prepare('SELECT COUNT(*) AS c FROM messages WHERE client_id = ? AND created_at >= ?')
      .get(clientId, now() - 30 * 24 * 3600_000) as { c: number }
  ).c;
  return { domains, mailboxes, aliases, apiKeys, messagesLast30d };
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function formatMbText(mb: number): string {
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${mb} MB`;
}

function contar(n: number, singular: string, pluralForm: string): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/**
 * Qué parte del uso actual de un cliente no cabe en un plan. Vacío = cabe.
 * Se comprueba al cambiar de plan: bajar a un plan menor que lo que ya se usa
 * dejaría al cliente «por encima» de su límite sin que nadie lo decidiera.
 */
export function planExcess(clientId: string, plan: Plan): string[] {
  const usage = getClientUsage(clientId);
  const excess: string[] = [];
  // El dominio que se deja en un cambio de dominio no cuenta: solo sigue para
  // recibir mientras dura el cambio.
  const domains = dominiosQueCuentan(clientId, usage.domains);
  if (domains > plan.maxDomains) {
    excess.push(
      `el cliente tiene ${contar(domains, 'dominio', 'dominios')} y el plan permite ${plan.maxDomains}`,
    );
  }
  if (usage.mailboxes > plan.maxMailboxes) {
    excess.push(
      `el cliente tiene ${contar(usage.mailboxes, 'buzón', 'buzones')} y el plan permite ${plan.maxMailboxes}`,
    );
  }
  if (usage.aliases > plan.maxAliases) {
    excess.push(`el cliente tiene ${usage.aliases} alias y el plan permite ${plan.maxAliases}`);
  }
  // La ocupación real (no la cuota asignada) es lo que no se puede recortar
  // sin que el buzón deje de recibir correo.
  const overQuota = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM mailboxes m JOIN domains d ON d.id = m.domain_id
         WHERE d.client_id = ? AND m.used_bytes > ?`,
      )
      .get(clientId, plan.mailboxQuotaMb * 1024 * 1024) as { c: number }
  ).c;
  if (overQuota > 0) {
    excess.push(
      `${contar(overQuota, 'buzón ocupa', 'buzones ocupan')} más de la cuota por buzón del plan (${formatMbText(plan.mailboxQuotaMb)})`,
    );
  }
  return excess;
}

/**
 * Dominios del cliente que cuentan para el plan: todos menos el origen de cada
 * cambio de dominio abierto. getClientUsage sigue dando el total real.
 */
function dominiosQueCuentan(clientId: string, total: number): number {
  return Math.max(0, total - dominiosExentos(clientId).length);
}

/**
 * Ejecuta tareas asíncronas con un máximo de `limit` a la vez. Exportada para
 * el reinicio de la puesta en marcha, que también recorre todos los buzones
 * de un cliente en el motor.
 */
export async function runLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await task(item);
    }
  });
  await Promise.all(workers);
}

export interface SuspensionResult {
  /** Buzones cuyo estado se ha aplicado en el motor. */
  updated: number;
  /** Buzones suspendidos individualmente o que ya no están: se quedan como están. */
  skipped: number;
  failed: { email: string; error: string }[];
}

/**
 * Lleva la suspensión (o la reactivación) de un cliente a sus buzones en el
 * motor. Sin esto, suspender un cliente solo bloqueaba el panel y la API: sus
 * buzones seguían recibiendo y enviando correo.
 *
 * El estado propio de cada buzón (mailboxes.status) NO se toca: un buzón que
 * ya estaba suspendido individualmente sigue suspendido al reactivar el
 * cliente, y el efectivo es «suspendido si lo está el buzón o su cliente».
 * Es idempotente: repetir la operación reintenta los buzones que fallaron.
 */
export async function applyClientSuspension(clientId: string): Promise<SuspensionResult> {
  // También en fila con las altas del cliente: un buzón que ya se estaba
  // creando tiene que entrar en la conciliación. Se respeta el orden habitual
  // de los cerrojos (cliente, usuario del buzón, estado del buzón).
  return withLock(clientLockKey(clientId), async () => {
    const result: SuspensionResult = { updated: 0, skipped: 0, failed: [] };
    const pending = db.prepare('SELECT suspension_pending FROM clients WHERE id = ?').get(clientId) as
      | { suspension_pending: string | null }
      | undefined;
    if (!pending) return result;
    const rows = db
      .prepare(
        `SELECT m.id, m.local_part, d.domain FROM mailboxes m
         JOIN domains d ON d.id = m.domain_id WHERE d.client_id = ?`,
      )
      .all(clientId) as { id: string; local_part: string; domain: string }[];

    // Varias a la vez, pero pocas: el motor es un único servidor compartido.
    await runLimited(rows, 5, async (row) => {
      const email = `${row.local_part}@${row.domain}`;
      try {
        const updated = await withLock(buzonLockKey(row.id), () =>
          withLock(mailboxStateLockKey(row.id), async () => {
            // El estado efectivo se lee aquí, nunca de la lista inicial ni
            // del cuerpo de una petición anterior.
            const actual = db.prepare(
              `SELECT m.status, c.suspended FROM mailboxes m
               JOIN domains d ON d.id = m.domain_id JOIN clients c ON c.id = d.client_id
               WHERE m.id = ? AND c.id = ?`,
            ).get(row.id, clientId) as { status: 'active' | 'suspended'; suspended: number } | undefined;
            if (!actual || actual.status === 'suspended') return false;
            await getEngine().updateMailbox(loginParaMotor(row.id), { suspended: actual.suspended === 1 });
            return true;
          }),
        );
        if (updated) result.updated += 1;
        else result.skipped += 1;
      } catch (err) {
        result.failed.push({ email, error: (err as Error).message });
      }
    });
    // Si entró otro cambio mientras hablábamos con el motor, queda su revisión
    // pendiente: terminar esta no da por conciliada una operación más reciente.
    if (result.failed.length === 0 && pending.suspension_pending !== null) {
      db.prepare('UPDATE clients SET suspension_pending = NULL WHERE id = ? AND suspension_pending = ?')
        .run(clientId, pending.suspension_pending);
    }
    return result;
  });
}

/** El vigilante retoma la revisión pendiente incluso si el panel se reinició.
 * Si el motor no responde, se conserva para la próxima comprobación. */
export async function reintentarSuspensionesClientes(): Promise<void> {
  if (mantenimientoActivo() || !engineConfigured()) return;
  const pendientes = db.prepare(
    'SELECT id FROM clients WHERE suspension_pending IS NOT NULL ORDER BY id',
  ).all() as { id: string }[];
  if (pendientes.length === 0) return;
  if (!(await getEngine().ping()).ok) return;
  for (const { id } of pendientes) {
    if (mantenimientoActivo()) return;
    await applyClientSuspension(id);
  }
}

/* ------------------------------- Validación ------------------------------- */

function entero(nombre: string, min: number, max: number) {
  const Nombre = nombre.charAt(0).toUpperCase() + nombre.slice(1);
  return z
    .number({
      required_error: `Indica ${nombre}.`,
      invalid_type_error: `${Nombre} debe ser un número.`,
    })
    .int(`${Nombre} debe ser un número entero.`)
    .min(min, `${Nombre} debe ser como mínimo ${min}.`)
    .max(max, `${Nombre} no puede superar ${max}.`);
}

const planFields = {
  name: z
    .string({ required_error: 'Indica el nombre del plan.' })
    .trim()
    .min(2, 'El nombre del plan debe tener al menos 2 caracteres.')
    .max(60, 'El nombre del plan no puede superar los 60 caracteres.'),
  maxDomains: entero('el máximo de dominios', 1, 1000),
  maxMailboxes: entero('el máximo de buzones', 1, 100000),
  maxAliases: entero('el máximo de alias', 0, 100000),
  mailboxQuotaMb: entero('la cuota por buzón (en MB)', 64, 1048576),
  apiDailyLimit: entero('el límite diario de envíos por API', 0, 10000000),
  apiPerMinuteLimit: entero('el límite de envíos por minuto', 1, 100000),
  smtpDailyLimit: entero('el límite diario de envíos por buzón', 1, MAX_TOPE_ENVIO),
  notes: z.string().max(500, 'Las notas no pueden superar los 500 caracteres.'),
};

const planCreateSchema = z.object({
  ...planFields,
  // Opcional: las integraciones que ya creaban planes no lo envían.
  smtpDailyLimit: planFields.smtpDailyLimit.optional().default(ENVIOS_POR_BUZON_POR_DEFECTO),
  notes: planFields.notes.optional().default(''),
});
const planPatchSchema = z.object(planFields).partial();

const emailSchema = (message: string) =>
  z.string({ required_error: message }).trim().toLowerCase().max(254, message).email(message);

const contactEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'El correo de contacto no es válido.')
  .refine((v) => v === '' || z.string().email().safeParse(v).success, 'El correo de contacto no es válido.');

const clientFields = {
  name: z
    .string({ required_error: 'Indica el nombre del cliente.' })
    .trim()
    .min(2, 'El nombre del cliente debe tener al menos 2 caracteres.')
    .max(80, 'El nombre del cliente no puede superar los 80 caracteres.'),
  contactEmail: contactEmailSchema,
  planId: z.string({ required_error: 'Selecciona un plan.' }).min(1, 'Selecciona un plan.'),
  notes: z.string().max(1000, 'Las notas no pueden superar los 1000 caracteres.'),
};

const passwordSchema = z
  .string()
  .min(10, 'La contraseña debe tener al menos 10 caracteres.')
  .max(200, 'La contraseña no puede superar los 200 caracteres.');

const userFields = {
  email: emailSchema('El correo del usuario no es válido.'),
  name: z
    .string({ required_error: 'Indica el nombre del usuario.' })
    .trim()
    .min(2, 'El nombre del usuario debe tener al menos 2 caracteres.')
    .max(80, 'El nombre del usuario no puede superar los 80 caracteres.'),
  // Sin contraseña se genera una y se devuelve una sola vez.
  password: passwordSchema.optional(),
};

const clientCreateSchema = z.object({
  ...clientFields,
  contactEmail: contactEmailSchema.optional().default(''),
  notes: clientFields.notes.optional().default(''),
  /** Primer usuario de acceso al panel, en la misma operación. */
  user: z.object(userFields).optional(),
});

/** La capacidad contratada tiene la misma validación en el alta integrada y en sus cambios. */
export const buzonesContratadosSchema = z
  .number({ invalid_type_error: 'El número de buzones contratados no es válido.' })
  .int('El número de buzones contratados debe ser entero.')
  .min(0, 'El número de buzones contratados no puede ser negativo.')
  .max(100000, 'El número de buzones contratados no puede superar 100000.')
  .nullable();

const clientPatchSchema = z
  .object({
    ...clientFields,
    suspended: z.boolean({ invalid_type_error: 'Estado no válido.' }),
    buzonesContratados: buzonesContratadosSchema,
    receptionClosed: z.boolean({ invalid_type_error: 'Estado no válido.' }),
  })
  .partial();

const clientUserSchema = z.object(userFields);

const userPatchSchema = z.object({
  name: userFields.name.optional(),
  password: passwordSchema.optional(),
  /** true = generar una contraseña nueva y devolverla una sola vez. */
  generatePassword: z.boolean().optional(),
  disabled: z.boolean().optional(),
});

export function assertUserEmailFree(email: string): void {
  const existing = db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
  if (existing) throw conflict('Ya existe un usuario con ese correo.', 'user_exists');
}

function assertPlanNameFree(name: string, exceptId?: string): void {
  const taken = db
    .prepare('SELECT 1 FROM plans WHERE lower(name) = lower(?) AND id != ?')
    .get(name, exceptId ?? '');
  if (taken) throw conflict(`Ya existe un plan llamado «${name}».`, 'plan_exists');
}

interface ClientUserView {
  id: string;
  email: string;
  name: string;
  disabled: boolean;
  lastLoginAt: number | null;
}

function listClientUsers(clientId: string): ClientUserView[] {
  const rows = db
    .prepare(
      'SELECT id, email, name, disabled, last_login_at FROM users WHERE client_id = ? ORDER BY created_at',
    )
    .all(clientId) as { id: string; email: string; name: string; disabled: number; last_login_at: number | null }[];
  return rows.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    disabled: u.disabled === 1,
    lastLoginAt: u.last_login_at,
  }));
}

/* --------------------------------- Rutas ---------------------------------- */

export function registerClientRoutes(app: FastifyInstance): void {
  /* Planes */
  app.get('/api/plans', async (req) => {
    requireAdmin(req);
    // clientCount permite al editor de planes explicar por qué uno no se
    // puede eliminar sin una consulta por plan.
    const counts = new Map(
      (
        db.prepare('SELECT plan_id, COUNT(*) AS c FROM clients GROUP BY plan_id').all() as {
          plan_id: string;
          c: number;
        }[]
      ).map((r) => [r.plan_id, r.c]),
    );
    return { plans: listPlans().map((plan) => ({ ...plan, clientCount: counts.get(plan.id) ?? 0 })) };
  });

  app.post('/api/plans', async (req) => {
    requireAdmin(req);
    const body = planCreateSchema.parse(req.body);
    assertPlanNameFree(body.name);
    const id = randomId('plan');
    db.prepare(
      `INSERT INTO plans (id, name, max_domains, max_mailboxes, max_aliases, mailbox_quota_mb,
         api_daily_limit, api_per_minute_limit, smtp_daily_limit, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, body.name, body.maxDomains, body.maxMailboxes, body.maxAliases,
      body.mailboxQuotaMb, body.apiDailyLimit, body.apiPerMinuteLimit, body.smtpDailyLimit, body.notes, now(),
    );
    audit(req, 'plan.created', { id, name: body.name });
    return { plan: { ...getPlan(id), clientCount: 0 } };
  });

  app.patch('/api/plans/:id', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const current = getPlan(id);
    // Se admite un cambio parcial: lo no enviado conserva su valor.
    const next = { ...current, ...planPatchSchema.parse(req.body ?? {}) };
    if (next.name !== current.name) assertPlanNameFree(next.name, id);
    db.prepare(
      `UPDATE plans SET name = ?, max_domains = ?, max_mailboxes = ?, max_aliases = ?,
         mailbox_quota_mb = ?, api_daily_limit = ?, api_per_minute_limit = ?, smtp_daily_limit = ?, notes = ?
       WHERE id = ?`,
    ).run(
      next.name, next.maxDomains, next.maxMailboxes, next.maxAliases,
      next.mailboxQuotaMb, next.apiDailyLimit, next.apiPerMinuteLimit, next.smtpDailyLimit, next.notes, id,
    );
    audit(req, 'plan.updated', { id, name: next.name });
    // El tope de sus buzones en el motor sale de estos dos valores.
    if (next.smtpDailyLimit !== current.smtpDailyLimit || next.apiDailyLimit !== current.apiDailyLimit) {
      programarLimiteEnvio();
    }
    return { plan: { ...getPlan(id), clientCount: clientCountOfPlan(id) } };
  });

  app.delete('/api/plans/:id', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const plan = getPlan(id);
    const inUse = clientCountOfPlan(id);
    if (inUse > 0) {
      throw conflict(
        `No es posible eliminar el plan «${plan.name}»: ${inUse === 1 ? '1 cliente usa este plan' : `${inUse} clientes usan este plan`}. Asígnales otro plan antes de eliminarlo.`,
        'plan_in_use',
      );
    }
    const total = (db.prepare('SELECT COUNT(*) AS c FROM plans').get() as { c: number }).c;
    if (total <= 1) {
      // Sin planes no se podría dar de alta ningún cliente (tampoco desde
      // las integraciones, que usan el primero disponible).
      throw conflict('No es posible eliminar el único plan de la instancia.', 'last_plan');
    }
    db.prepare('DELETE FROM plans WHERE id = ?').run(id);
    audit(req, 'plan.deleted', { id, name: plan.name });
    return { ok: true };
  });

  /* Clientes */
  app.get('/api/clients', async (req) => {
    requireAdmin(req);
    return {
      clients: listClients().map((client) => ({
        ...client,
        plan: planDe(client),
        usage: getClientUsage(client.id),
      })),
    };
  });

  app.post('/api/clients', async (req) => {
    requireAdmin(req);
    const body = clientCreateSchema.parse(req.body);
    getPlan(body.planId);
    // Se comprueba ANTES de crear el cliente: el alta guiada no debe dejar
    // un cliente a medias si el correo del usuario ya está en uso.
    if (body.user) assertUserEmailFree(body.user.email);

    const id = randomId('cli');
    const userPassword = body.user ? body.user.password || generateMailboxPassword() : null;

    // El correo web con el que nace (Bulwark, si el servidor de correo está
    // listo) se decide antes de guardarlo y puede esperar al motor: el slug y
    // el correo del usuario se vuelven a mirar dentro de la transacción.
    // Importación diferida: correoweb.ts carga engineops, que acaba cargando
    // este módulo (y portal.ts, que necesita llaves.ts ya cargado).
    const { altaConCorreoWeb, anotarAltaCorreoWeb } = await import('./correoweb');
    const alta = await altaConCorreoWeb((webmail) =>
      db.transaction(() => {
        if (body.user) assertUserEmailFree(body.user.email);
        let slug = slugify(body.name) || id;
        const slugTaken = db.prepare('SELECT 1 FROM clients WHERE slug = ?').get(slug);
        if (slugTaken) slug = `${slug}-${id.slice(-4)}`;
        db.prepare(
          `INSERT INTO clients (id, name, slug, contact_email, plan_id, notes, created_at, webmail_motor)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, body.name, slug, body.contactEmail, body.planId, body.notes, now(), webmail);
        return body.user && userPassword
          ? createUser({
              email: body.user.email,
              name: body.user.name,
              password: userPassword,
              role: 'client',
              clientId: id,
            })
          : null;
      })(),
    );
    const created = alta.resultado;

    audit(req, 'client.created', { id, name: body.name, webmail: alta.motor }, id);
    anotarAltaCorreoWeb(req, id, body.name, alta);
    if (created) audit(req, 'client.user_created', { clientId: id, email: created.email });
    return {
      client: { ...getClient(id), plan: getPlan(body.planId), usage: getClientUsage(id) },
      user: created ? { id: created.id, email: created.email, name: created.name } : undefined,
      // Solo si se generó: la que eligió el administrador ya la conoce.
      password: created && !body.user?.password ? userPassword : undefined,
    };
  });

  app.get('/api/clients/:id', async (req) => {
    const { id } = req.params as { id: string };
    const user = requireClientAccess(req, id);
    const client = getClient(id);
    const plan = planDe(client);
    const usage = getClientUsage(id);
    const users = listClientUsers(id);
    // Sus usuarios acceden solo con la cuenta Nubimio: la ficha no ofrece
    // entonces contraseñas ni enlaces de bienvenida, que responderían 409.
    const cuentaNubimioObligatoria = clienteExigeCuentaNubimio(id);
    // La forma histórica anida plan/uso/usuarios en `client`; el contrato de
    // integraciones los espera también en la raíz. Se sirven ambas.
    return {
      client: { ...clientForViewer(client, user.role === 'admin'), cuentaNubimioObligatoria, plan, usage, users },
      plan,
      usage,
      users,
    };
  });

  /**
   * Guardar el texto de los envíos es para las cuentas propias de quien da el
   * servicio: en la de un tercero sería leer su correo. Lo cambia una persona
   * desde el panel, nunca un token. Al desactivarlo se borra lo guardado.
   */
  app.put('/api/clients/:id/guardar-envios', async (req) => {
    requirePanelAdmin(req);
    const { id } = req.params as { id: string };
    getClient(id);
    const { activo } = z.object({ activo: z.boolean() }).strict().parse(req.body ?? {});
    db.transaction(() => {
      db.prepare('UPDATE clients SET guardar_envios = ? WHERE id = ?').run(activo ? 1 : 0, id);
      if (!activo) db.prepare('UPDATE messages SET body = NULL WHERE client_id = ?').run(id);
    })();
    audit(req, 'client.guardar_envios', { activo }, id);
    return { ok: true, activo };
  });

  app.patch('/api/clients/:id', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const current = getClient(id);
    const body = clientPatchSchema.parse(req.body ?? {});
    // La suspensión se lleva a los buzones del motor DESPUÉS de guardarla:
    // durante el mantenimiento del motor el cliente quedaría suspendido solo
    // en el panel, con sus buzones entrando en el motor.
    if (body.suspended !== undefined || body.receptionClosed !== undefined) exigirSinMantenimiento();
    // Un cliente activo siempre recibe su correo: al reactivarlo, la recepción se abre con él.
    const suspendido = body.suspended ?? current.suspended;
    if (body.receptionClosed && !suspendido) {
      throw conflict('El cliente está activo. Suspéndelo antes de cerrar la recepción de su correo.', 'client_active');
    }
    const cerrar = suspendido && (body.receptionClosed ?? current.receptionClosedAt !== null);
    const cerradaAt = cerrar ? (current.receptionClosedAt ?? now()) : null;

    if (body.planId && body.planId !== current.planId) {
      const nextPlan = getPlan(body.planId);
      const excess = planExcess(id, nextPlan);
      if (excess.length > 0) {
        throw conflict(
          `No es posible asignar el plan «${nextPlan.name}»: ${excess.join('; ')}. Reduce el uso o elige un plan con más capacidad.`,
          'plan_below_usage',
        );
      }
    }

    db.prepare(
      `UPDATE clients SET name = ?, contact_email = ?, plan_id = ?, notes = ?, suspended = ?,
         buzones_contratados = ?, recepcion_cerrada_at = ?,
         suspension_pending = COALESCE(?, suspension_pending)
       WHERE id = ?`,
    ).run(
      body.name ?? current.name,
      body.contactEmail ?? current.contactEmail,
      body.planId ?? current.planId,
      body.notes ?? current.notes,
      suspendido ? 1 : 0,
      body.buzonesContratados === undefined ? current.buzonesContratados : body.buzonesContratados,
      cerradaAt,
      // La intención y su tarea de conciliación nacen en la misma escritura;
      // incluso un reinicio después de guardarla permite retomar la operación.
      body.suspended === undefined ? null : randomId('susp'),
      id,
    );

    // Como la suspensión, se aplica aunque el valor no cambie: repetir la petición reintenta.
    let reception: ReceptionResult | undefined;
    if (body.receptionClosed !== undefined || cerradaAt !== current.receptionClosedAt) {
      reception = await sincronizarRecepcionCerrada();
      if ((cerradaAt === null) !== (current.receptionClosedAt === null)) {
        audit(req, cerradaAt === null ? 'client.reception_opened' : 'client.reception_closed', {
          id,
          name: current.name,
          applied: reception.applied,
        }, id);
      }
    }

    // La suspensión se aplica también a los buzones en el motor. Se hace
    // aunque el valor no cambie: así, repetir la petición reintenta los
    // buzones que hubieran fallado la primera vez.
    let suspension: SuspensionResult | undefined;
    if (body.suspended !== undefined) {
      // Antes de hablar con el motor: que este falle no conserva las
      // contraseñas del proveedor anterior de sus buzones.
      if (body.suspended) cancelarTrasladosSuspendidos();
      suspension = await applyClientSuspension(id);
      if (body.suspended !== current.suspended) {
        audit(req, body.suspended ? 'client.suspended' : 'client.resumed', {
          id,
          name: current.name,
          mailboxes: suspension.updated,
          failed: suspension.failed.map((f) => f.email),
        }, id);
      }
    }

    const changed = (['name', 'contactEmail', 'planId', 'notes'] as const).filter(
      (key) => body[key] !== undefined && body[key] !== current[key],
    );
    // Con otro plan, sus buzones pasan a tener otro tope de envío en el motor.
    if (changed.includes('planId')) programarLimiteEnvio();
    if (changed.length > 0) {
      audit(req, 'client.updated', {
        id,
        fields: changed,
        ...(changed.includes('planId') ? { planFrom: current.planId, planTo: body.planId } : {}),
      }, id);
    }
    if (body.buzonesContratados !== undefined && body.buzonesContratados !== current.buzonesContratados) {
      audit(req, 'client.contracted_mailboxes', {
        id,
        ...(body.buzonesContratados === null ? { limite: 'Límite del plan' } : { contratados: body.buzonesContratados }),
      }, id);
    }

    const updated = getClient(id);
    return {
      client: { ...updated, plan: planDe(updated), usage: getClientUsage(id) },
      suspension,
      reception,
    };
  });

  app.delete('/api/clients/:id', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const client = getClient(id);
    const usage = getClientUsage(id);
    if (usage.domains > 0) {
      throw conflict(
        'No es posible eliminar un cliente con dominios. Elimina antes sus dominios (y con ellos sus buzones) para no dejar cuentas huérfanas en el motor.',
        'client_has_domains',
      );
    }
    db.prepare('DELETE FROM clients WHERE id = ?').run(id);
    (await import('./correoweb')).olvidarAvisoAltaCorreoWeb(id);
    audit(req, 'client.deleted', { id, name: client.name });
    return { ok: true };
  });

  /* Usuarios de un cliente (acceso al panel) */
  app.post('/api/clients/:id/users', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    getClient(id);
    const body = clientUserSchema.parse(req.body);
    // Un usuario creado aquí nace con una contraseña local, y la de este
    // cliente no abre el panel: sus usuarios se crean al acceder con la cuenta.
    if (clienteExigeCuentaNubimio(id)) {
      throw sinAccesoLocal(
        `Este cliente accede con su cuenta ${nombreCuentaNubimio()}. Sus personas se gestionan en Skyway.`,
      );
    }
    assertUserEmailFree(body.email);
    const password = body.password || generateMailboxPassword();
    const user = createUser({ email: body.email, name: body.name, password, role: 'client', clientId: id });
    audit(req, 'client.user_created', { clientId: id, email: user.email });
    return { user, password: body.password ? undefined : password };
  });

  app.patch('/api/clients/:id/users/:userId', async (req) => {
    requireAdmin(req);
    const { id, userId } = req.params as { id: string; userId: string };
    getClient(id);
    const body = userPatchSchema.parse(req.body ?? {});
    const row = db
      .prepare('SELECT id, email FROM users WHERE id = ? AND client_id = ?')
      .get(userId, id) as { id: string; email: string } | undefined;
    if (!row) throw notFound('Usuario no encontrado.');

    // Una contraseña local nueva no le serviría para acceder: no se cambia
    // ni se genera. El nombre y la habilitación se siguen gestionando aquí.
    if ((body.password || body.generatePassword) && clienteExigeCuentaNubimio(id)) {
      throw sinAccesoLocal(
        `Este usuario accede con su cuenta ${nombreCuentaNubimio()}. La contraseña se recupera en Skyway.`,
      );
    }
    const newPassword = body.password || (body.generatePassword ? generateMailboxPassword() : null);
    let llavesRetiradas = 0;
    if (newPassword) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId);
      // Una contraseña restablecida cierra las sesiones abiertas con la anterior.
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      // Y deja sin efecto los enlaces para elegir otra que siguieran pendientes.
      db.prepare(
        'UPDATE panel_password_resets SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
      ).run(now(), userId);
      // Y retira sus llaves de acceso: quien conocía la contraseña anterior
      // pudo registrarse una y seguiría entrando con ella.
      llavesRetiradas = retirarLlaves('panel', userId);
    }
    if (body.name !== undefined) {
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run(body.name, userId);
    }
    if (body.disabled !== undefined) {
      db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(body.disabled ? 1 : 0, userId);
      if (body.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
    audit(req, 'client.user_updated', {
      clientId: id,
      userId,
      email: row.email,
      passwordReset: Boolean(newPassword),
      disabled: body.disabled,
      ...(newPassword ? { llavesRetiradas } : {}),
    });
    return {
      ok: true,
      password: body.generatePassword && !body.password ? (newPassword ?? undefined) : undefined,
    };
  });

  /*
   * Llaves de acceso de un usuario del panel de un cliente: la administración
   * y el propio cliente pueden ver dónde funcionan y retirarlas, una o todas.
   * Registrarlas solo lo hace el usuario con su sesión.
   */
  function usuarioDelClienteConLlaves(req: FastifyRequest): { id: string; userId: string; email: string } {
    const { id, userId } = req.params as { id: string; userId: string };
    requireClientAccess(req, id);
    const row = db
      .prepare(`SELECT email FROM users WHERE id = ? AND client_id = ? AND role = 'client'`)
      .get(userId, id) as { email: string } | undefined;
    if (!row) throw notFound('Usuario no encontrado.');
    return { id, userId, email: row.email };
  }

  app.get('/api/clients/:id/users/:userId/llaves', async (req, reply) => {
    const { userId } = usuarioDelClienteConLlaves(req);
    reply.header('Cache-Control', 'no-store');
    return { llaves: listarLlaves('panel', userId) };
  });

  app.delete('/api/clients/:id/users/:userId/llaves/:llaveId', async (req) => {
    const { id, userId, email } = usuarioDelClienteConLlaves(req);
    const { llaveId } = req.params as { llaveId: string };
    const llave = borrarLlave('panel', userId, llaveId);
    audit(
      req,
      'client.user_passkey_removed',
      { clientId: id, userId, email, llave: llave.id, nombre: llave.nombre, host: llave.host },
      id,
    );
    return { ok: true };
  });

  app.delete('/api/clients/:id/users/:userId/llaves', async (req) => {
    const { id, userId, email } = usuarioDelClienteConLlaves(req);
    const retiradas = retirarLlaves('panel', userId);
    audit(req, 'client.user_passkeys_removed', { clientId: id, userId, email, retiradas }, id);
    return { ok: true, retiradas };
  });

  app.delete('/api/clients/:id/users/:userId', async (req) => {
    requireAdmin(req);
    const { id, userId } = req.params as { id: string; userId: string };
    getClient(id);
    const row = db
      .prepare('SELECT email FROM users WHERE id = ? AND client_id = ?')
      .get(userId, id) as { email: string } | undefined;
    if (!row) throw notFound('Usuario no encontrado.');
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    audit(req, 'client.user_deleted', { clientId: id, userId, email: row.email });
    return { ok: true };
  });
}

/** Por qué no caben más buzones que los contratados: ninguno, todos creados o más de los que se pagan. */
function limiteDeContratados(contratados: number, creados: number): string {
  if (contratados === 0) return 'No hay ningún buzón contratado.';
  if (creados > contratados) return `Hay ${contar(creados, 'buzón', 'buzones')} y ${contratados} ${contratados === 1 ? 'contratado' : 'contratados'}.`;
  return contratados === 1 ? 'El buzón contratado ya está creado.' : `Los ${contratados} buzones contratados ya están creados.`;
}

/**
 * Comprueba que el cliente puede crear `adding` recursos más según su plan y,
 * si los paga por unidades, según los buzones que tiene contratados.
 * Las altas masivas lo comprueban para el lote entero ANTES de crear nada.
 */
export function assertWithinLimit(
  clientId: string,
  resource: 'domains' | 'mailboxes' | 'aliases',
  adding = 1,
  viewerIsAdmin = false,
): void {
  assertClientActive(clientId, viewerIsAdmin);
  const client = getClient(clientId);
  const plan = planDe(client);
  const usage = getClientUsage(clientId);
  const limits: Record<typeof resource, { used: number; max: number; label: string }> = {
    // El origen de un cambio de dominio abierto no cuenta: así cabe el dominio nuevo.
    domains: { used: dominiosQueCuentan(clientId, usage.domains), max: plan.maxDomains, label: 'dominios' },
    mailboxes: { used: usage.mailboxes, max: plan.maxMailboxes, label: 'buzones' },
    aliases: { used: usage.aliases, max: plan.maxAliases, label: 'alias' },
  };
  const limit = limits[resource];
  if (limit.used + adding > limit.max) {
    const remaining = Math.max(0, limit.max - limit.used);
    if (resource === 'mailboxes' && limit.max < getPlan(client.planId).maxMailboxes) {
      throw badRequest(
        adding === 1
          ? `${limiteDeContratados(limit.max, limit.used)} ${
              viewerIsAdmin ? 'Para cambiar el número, ajusta las cuotas del cliente en Skyway.' : 'Solicita a tu proveedor una ampliación.'
            }`
          : `Hay ${contar(limit.max, 'buzón contratado', 'buzones contratados')} y ${limit.used} en uso. ${
              remaining === 0 ? `No es posible crear ${adding} más.` : `Solo se ${remaining === 1 ? 'puede' : 'pueden'} crear ${remaining} más.`
            } No se ha creado ninguno.`,
        'plan_limit_reached',
      );
    }
    throw badRequest(
      adding === 1
        ? // El administrador no tiene a quién pedir la ampliación: la hace él.
          `Se ha alcanzado el máximo de ${limit.label} del plan «${plan.name}» (${limit.max}). ${
            viewerIsAdmin ? 'Amplía el plan del cliente en su ficha.' : 'Solicita a tu proveedor una ampliación del plan.'
          }`
        : `El plan «${plan.name}» permite ${limit.max} ${limit.label} y ya hay ${limit.used}: no es posible crear ${adding} más (quedan ${remaining}). No se ha creado ninguno.`,
      'plan_limit_reached',
    );
  }
}
