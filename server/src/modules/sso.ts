import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { claveIp } from '../core/claveip';
import { db, now } from '../core/db';
import { hashToken, randomId } from '../core/crypto';
import { HttpError, conflict, tooMany } from '../core/errors';
import { clientLockKey, withLock } from '../core/locks';
import { audit } from './audit';
import { createSession, createUser, requireAdmin } from './auth';
import { getClient } from './clients';
import { canjearAccesoDeAdministracion } from './cuentanubimio';
import { cuentaNubimioObligatoria } from './cuentaobligatoria';
import { baseDelCliente, crearLimitador } from './invitaciones';

/**
 * Acceso de un solo uso al panel de un cliente (SSO).
 *
 * El cliente pulsa «Abrir mi correo» en el Área de clientes de Nubimio;
 * Skyway, con su token de gestión de administración, pide aquí un acceso para
 * el correo de esa persona y lleva el navegador a `/acceso/<token>`. La
 * página canjea el token con un POST (nunca al abrirla: los analizadores de
 * enlaces del correo y las vistas previas harían un GET y lo gastarían) y
 * entra en el panel con una sesión normal.
 *
 * - El token son 32 bytes aleatorios; en la base solo está su hash.
 * - Un solo uso, consumido con un único UPDATE condicional: de dos canjes a
 *   la vez, solo uno encuentra la fila sin usar.
 * - Caduca a los 120 s: el navegador llega en un instante, y un enlace que se
 *   queda en un historial o en un registro deja de servir enseguida.
 * - Como mucho 30 por usuario y hora: un token de gestión filtrado no puede
 *   convertirse en una fuente ilimitada de sesiones.
 * - Nunca para la administración ni para el usuario de otro cliente. La
 *   administración entra con la cuenta Nubimio por su propio camino
 *   (`cuentanubimio.ts`), con una sesión delegada.
 *
 * El usuario del panel se crea si no existe (con una contraseña aleatoria que
 * nadie conoce: entra por aquí, con una llave de acceso o restableciéndola).
 *
 * Con la cuenta Nubimio conectada, esta es la única vía de quien administra
 * un cliente enlazado a Skyway (`cuentaobligatoria.ts`): las locales le
 * responden `nubimio_account_required`. Este acceso no cambia.
 */

/** Vida del acceso: lo que tarda el navegador en llegar desde el Área de clientes. */
export const SSO_VIDA_MS = 120_000;
/** Accesos por usuario en una hora. */
export const MAX_SSO_POR_HORA = 30;
const VENTANA_MS = 3600_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const ssoSchema = z.object({
  email: z
    .string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica el correo del usuario.' : undefined) : undefined })
    .trim()
    .toLowerCase()
    .email('El correo del usuario no es válido.')
    .max(254, 'El correo del usuario no es válido.'),
  name: z.string().trim().max(80, 'El nombre no puede superar los 80 caracteres.').optional(),
});

function accesoNoValido(): HttpError {
  return new HttpError(
    404,
    // Con la cuenta exigida, a quien llega por aquí no se le ofrece una contraseña que no le abriría el panel.
    cuentaNubimioObligatoria()
      ? 'Este enlace de acceso no es válido o ha caducado. Vuelve a abrir el correo desde tu área de clientes o desde tu cuenta.'
      : 'Este enlace de acceso no es válido o ha caducado. Vuelve a abrir el correo desde tu área de clientes o accede con tu contraseña.',
    'sso_invalid',
  );
}

interface FilaUsuario {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'client';
  client_id: string | null;
  disabled: number;
}

/**
 * El usuario del panel de este cliente con ese correo, creado si no existe.
 * Síncrono y dentro de una transacción: la comprobación del correo y el alta
 * no pueden cruzarse con otra petición.
 */
function asegurarUsuario(clientId: string, email: string, nombre: string | undefined): { fila: FilaUsuario; creado: boolean } {
  // Sin distinguir mayúsculas: una cuenta guardada con otras no debe pasar
  // por libre (y acabar con dos usuarios para la misma persona).
  const filas = db
    .prepare('SELECT id, email, name, role, client_id, disabled FROM users WHERE lower(email) = lower(?)')
    .all(email) as FilaUsuario[];
  if (filas.length > 0) {
    const [fila] = filas;
    if (filas.length !== 1 || !fila || fila.role !== 'client' || fila.client_id !== clientId) {
      throw conflict(
        'Ese correo ya lo usa la administración u otro cliente. Usa otro correo para el acceso al panel de este cliente.',
        'email_in_use',
      );
    }
    if (fila.disabled) {
      throw conflict(
        'El acceso al panel de este usuario está deshabilitado. Habilítalo en Mailway antes de abrirle el correo.',
        'user_disabled',
      );
    }
    return { fila, creado: false };
  }
  // Contraseña que no se devuelve ni se anota: quien entra por aquí no la
  // necesita, y si algún día quiere una, la administración le envía el
  // enlace para elegirla.
  const user = createUser({
    email,
    name: nombre && nombre.length >= 2 ? nombre : email.slice(0, email.indexOf('@')) || email,
    password: crypto.randomBytes(32).toString('base64url'),
    role: 'client',
    clientId,
  });
  return {
    fila: { id: user.id, email: user.email, name: user.name, role: 'client', client_id: clientId, disabled: 0 },
    creado: true,
  };
}

export function registerSsoRoutes(app: FastifyInstance): void {
  const limite = crearLimitador(60, 60_000);
  function limitar(req: FastifyRequest): void {
    if (!limite(claveIp(req.ip || ''))) {
      throw tooMany('Se han realizado demasiadas peticiones. Espera un minuto y vuelve a intentarlo.');
    }
  }

  /* ---------------------------- Administración ---------------------------- */

  app.post('/api/integrations/clients/:id/sso', async (req, reply) => {
    const admin = requireAdmin(req);
    const { id } = req.params as { id: string };
    getClient(id);
    const body = ssoSchema.parse(req.body ?? {});
    // En el cerrojo de las altas del cliente, como el resto de lo que crea
    // algo en él; dentro, todo síncrono en una transacción.
    const emitido = await withLock(clientLockKey(id), async () =>
      db.transaction(() => {
        const t = now();
        // Fuera lo que ya no cuenta para el tope ni sirve para entrar.
        db.prepare('DELETE FROM sso_accesos WHERE created_at < ?').run(t - VENTANA_MS);
        const { fila, creado } = asegurarUsuario(id, body.email, body.name);
        const recientes = (
          db
            .prepare('SELECT COUNT(*) AS c FROM sso_accesos WHERE user_id = ? AND created_at >= ?')
            .get(fila.id, t - VENTANA_MS) as { c: number }
        ).c;
        if (recientes >= MAX_SSO_POR_HORA) {
          throw tooMany(
            `Ya se han emitido ${MAX_SSO_POR_HORA} accesos para este usuario en la última hora. Vuelve a intentarlo más tarde.`,
            'rate_limited',
          );
        }
        const token = crypto.randomBytes(32).toString('base64url');
        const accesoId = randomId('sso');
        const expiresAt = t + SSO_VIDA_MS;
        db.prepare(
          `INSERT INTO sso_accesos (id, user_id, client_id, token_hash, created_by, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(accesoId, fila.id, id, hashToken(token), admin.id, t, expiresAt);
        return { token, accesoId, expiresAt, fila, creado };
      })(),
    );

    if (emitido.creado) {
      audit(req, 'client.user_created', { clientId: id, email: emitido.fila.email, via: 'sso' }, id);
    }
    // Sin el token: la Actividad la lee el cliente.
    audit(
      req,
      'client.sso_issued',
      { clientId: id, userId: emitido.fila.id, email: emitido.fila.email, accesoId: emitido.accesoId, created: emitido.creado },
      id,
    );
    reply.header('Cache-Control', 'no-store');
    return {
      url: `${baseDelCliente(req, id)}/acceso/${emitido.token}`,
      expiresAt: emitido.expiresAt,
      user: { id: emitido.fila.id, email: emitido.fila.email, created: emitido.creado },
    };
  });

  /* ------------------------------- Público -------------------------------- */

  // Fuera de /api/public/ a propósito: canjear abre una sesión del panel, así
  // que pasa por la protección CSRF de siempre (solo desde el propio panel),
  // como el enlace de bienvenida y el de restablecer la contraseña.
  app.post('/api/sso/:token/redeem', async (req, reply) => {
    limitar(req);
    reply.header('Cache-Control', 'no-store');
    const { token } = req.params as { token: string };
    if (!TOKEN_RE.test(token)) throw accesoNoValido();
    const t = now();
    // Comprobar y gastar en un solo paso: de dos canjes a la vez, el segundo
    // ya no encuentra la fila sin usar. Inexistente, usado y caducado dan el
    // mismo error.
    const acceso = db
      .prepare(
        `UPDATE sso_accesos SET used_at = ?
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
         RETURNING id, user_id, client_id`,
      )
      .get(t, hashToken(token), t) as { id: string; user_id: string; client_id: string } | undefined;
    if (!acceso) {
      // No es de un cliente: puede ser el de la administración (la cuenta
      // Nubimio, `cuentanubimio.ts`), que se canjea en esta misma página.
      if (canjearAccesoDeAdministracion(req, reply, token)) return { ok: true, redirect: '/' };
      throw accesoNoValido();
    }

    // Las mismas comprobaciones que el inicio de sesión con contraseña, y que
    // el usuario siga siendo de ese cliente: pudo deshabilitarse, borrarse o
    // cambiar de cliente en los segundos desde la emisión.
    const fila = db
      .prepare('SELECT id, email, name, role, client_id, disabled FROM users WHERE id = ?')
      .get(acceso.user_id) as FilaUsuario | undefined;
    if (!fila || fila.disabled || fila.role !== 'client' || fila.client_id !== acceso.client_id) {
      throw accesoNoValido();
    }

    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(t, fila.id);
    // Con su origen: al cerrar la sesión en Skyway se cierran también estas.
    createSession(req, reply, fila.id, 'nubimio');
    req.user = { id: fila.id, email: fila.email, name: fila.name, role: fila.role, clientId: fila.client_id };
    req.authVia = { kind: 'session', origen: 'nubimio' };
    audit(req, 'auth.login', { email: fila.email, via: 'sso', accesoId: acceso.id }, acceso.client_id);
    return { ok: true, redirect: '/' };
  });
}
