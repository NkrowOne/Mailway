/**
 * Limpieza de credenciales: eliminar de las listas las que ya están revocadas
 * (claves de API, tokens de gestión y contraseñas de aplicación) y regenerar
 * una clave de API.
 *
 * Revocar y eliminar son dos pasos a propósito. Revocar corta el acceso;
 * eliminar solo quita una fila que ya no abre nada, y nunca se admite con una
 * credencial activa. Lo que hay que conservar no depende de esa fila: los
 * envíos (`messages`) se quedan, sin el enlace a la clave, y quién la eliminó,
 * con su nombre y prefijo, queda en la actividad.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { db, now } from '../core/db';
import { generateMailboxPassword, newApiKey } from '../core/crypto';
import { conflict, notFound } from '../core/errors';
import { buzonLockKey, withLock } from '../core/locks';
import { getEngine } from '../engine';
import { audit } from './audit';
import { requireAuth, requireClientAccess } from './auth';
import { assertClientActive } from './clients';
import { bloquesClaveApi, publicBaseUrl } from './connection';
import { esDeOtroMotor } from './credenciales';
import { loginParaMotor } from './direcciones';
import { exigirSinMantenimiento } from './mantenimiento';
import { getMailbox, requireMailboxAccess } from './mailboxes';
import { auditTitular, sesionBuzon } from './portal';
import {
  type ApiKeyRow,
  apiKeyInfo,
  cifrarCredencialSmtp,
  exigirRemitenteActivo,
  forgetApiKey,
  parseSmtpCredentials,
} from './transactional';

function sinRevocar(que: string) {
  return conflict(`Solo se puede eliminar ${que}. Es necesario revocarla antes.`, 'credential_not_revoked');
}

/** La fila de la clave, si quien pregunta puede verla. */
function claveAccesible(req: FastifyRequest, id: string): ApiKeyRow {
  const row = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as ApiKeyRow | undefined;
  if (!row) throw notFound('Clave no encontrada.');
  requireClientAccess(req, row.client_id);
  return row;
}

/**
 * Retira del motor la credencial SMTP de una clave. En las ya revocadas suele
 * no quedar nada (el motor lo da por bueno), pero si aquella vez falló, la
 * fila es lo único que dice cuál es: por eso un fallo aquí impide seguir.
 */
async function retirarCredencialSmtp(row: ApiKeyRow): Promise<void> {
  const { stored } = parseSmtpCredentials(row.smtp_password_enc);
  if (!stored) return;
  const engine = getEngine();
  if (esDeOtroMotor(row.smtp_engine_api, await engine.detectApi())) return;
  await engine.removeAppPassword(loginParaMotor(row.sender_mailbox_id), stored);
}

/** Elimina una contraseña de aplicación revocada; revocarla ya la retiró del motor. */
function eliminarContrasenaRevocada(mailboxId: string, appId: string): string {
  const row = db
    .prepare('SELECT name, revoked_at FROM app_passwords WHERE id = ? AND mailbox_id = ?')
    .get(appId, mailboxId) as { name: string; revoked_at: number | null } | undefined;
  if (!row) throw notFound('Contraseña de aplicación no encontrada.');
  if (!row.revoked_at) throw sinRevocar('una contraseña de aplicación revocada');
  db.prepare('DELETE FROM app_passwords WHERE id = ? AND revoked_at IS NOT NULL').run(appId);
  return row.name;
}

export function registerCredencialesRevocadasRoutes(app: FastifyInstance): void {
  /*
   * Regenerar: la misma clave (cliente, buzón, límite e historial) con un
   * secreto nuevo. El anterior deja de valer en el acto. Sirve también para
   * una revocada, que vuelve a estar activa. Al ser la misma fila, no deja
   * otra revocada en la lista.
   */
  app.post('/api/apikeys/:id/regenerar', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = requireAuth(req);
    const { sender_mailbox_id: buzonId } = claveAccesible(req, id);
    return withLock(buzonLockKey(buzonId), async () => {
      const row = claveAccesible(req, id);
      exigirSinMantenimiento();
      assertClientActive(row.client_id, user.role === 'admin');
      const mailbox = getMailbox(row.sender_mailbox_id);
      exigirRemitenteActivo(mailbox);

      const engine = getEngine();
      const login = loginParaMotor(mailbox.id);
      const { key, prefix, hash } = newApiKey();
      const smtp = await engine.addAppPassword(login, `mailway-${prefix}`, generateMailboxPassword(24));
      try {
        const api = await engine.detectApi().catch(() => null);
        // La anterior se retira antes de perder su referencia: si el motor no
        // responde, no se cambia nada y se puede repetir.
        await retirarCredencialSmtp(row);
        // Con la huella anterior: una revocación que llegue entretanto gana.
        const { changes } = db
          .prepare(
            `UPDATE api_keys SET prefix = ?, key_hash = ?, smtp_password_enc = ?, smtp_engine_api = ?,
               smtp_invalidated_at = NULL, revoked_at = NULL, last_used_at = NULL, created_at = ?
             WHERE id = ? AND key_hash = ? AND revoked_at IS ?`,
          )
          .run(prefix, hash, cifrarCredencialSmtp(smtp.secret, smtp.ref), api, now(), id, row.key_hash, row.revoked_at);
        if (changes === 0) {
          throw conflict('La clave ha cambiado mientras se regeneraba. Vuelve a intentarlo.', 'key_changed');
        }
      } catch (err) {
        await engine.removeAppPassword(login, smtp.ref).catch((fallo: unknown) => {
          req.log.error({ err: fallo, mailbox: mailbox.email }, 'No se pudo retirar la credencial de una clave sin regenerar');
        });
        throw err;
      }
      forgetApiKey(id);
      audit(
        req,
        'apikey.regenerated',
        { id, name: row.name, prefix, previousPrefix: row.prefix, wasRevoked: row.revoked_at !== null },
        row.client_id,
      );
      reply.header('Cache-Control', 'no-store');
      return {
        key,
        info: apiKeyInfo(id),
        snippets: bloquesClaveApi({ apiUrl: publicBaseUrl(req), key, from: mailbox.email, name: row.name }),
      };
    });
  });

  app.delete('/api/apikeys/:id/revocada', async (req) => {
    const { id } = req.params as { id: string };
    const { sender_mailbox_id: buzonId } = claveAccesible(req, id);
    return withLock(buzonLockKey(buzonId), async () => {
      const row = claveAccesible(req, id);
      if (!row.revoked_at) throw sinRevocar('una clave revocada');
      exigirSinMantenimiento();
      await retirarCredencialSmtp(row);
      db.prepare('DELETE FROM api_keys WHERE id = ? AND revoked_at IS NOT NULL').run(id);
      forgetApiKey(id);
      audit(
        req,
        'apikey.deleted',
        { id, name: row.name, prefix: row.prefix, revokedAt: row.revoked_at, lastUsedAt: row.last_used_at },
        row.client_id,
      );
      return { ok: true };
    });
  });

  app.delete('/api/tokens/:id/revocado', async (req) => {
    const user = requireAuth(req);
    const { id } = req.params as { id: string };
    const row = db
      .prepare(
        `SELECT t.user_id, t.name, t.prefix, t.revoked_at, t.last_used_at, u.email, u.client_id
         FROM management_tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ?`,
      )
      .get(id) as
      | {
          user_id: string;
          name: string;
          prefix: string;
          revoked_at: number | null;
          last_used_at: number | null;
          email: string;
          client_id: string | null;
        }
      | undefined;
    // Un token ajeno responde igual que si no existiera, como al revocarlo.
    if (!row || (row.user_id !== user.id && user.role !== 'admin')) {
      throw notFound('Token de gestión no encontrado.', 'token_not_found');
    }
    if (!row.revoked_at) {
      throw conflict('Solo se puede eliminar un token revocado. Revócalo antes.', 'credential_not_revoked');
    }
    db.prepare('DELETE FROM management_tokens WHERE id = ? AND revoked_at IS NOT NULL').run(id);
    audit(
      req,
      'token.deleted',
      {
        id,
        name: row.name,
        prefix: row.prefix,
        revokedAt: row.revoked_at,
        lastUsedAt: row.last_used_at,
        ...(row.user_id !== user.id ? { owner: row.email } : {}),
      },
      row.client_id,
    );
    return { ok: true };
  });

  app.delete('/api/mailboxes/:id/app-passwords/:appId/revocada', async (req) => {
    const { id, appId } = req.params as { id: string; appId: string };
    const { mailbox, domain } = requireMailboxAccess(req, id);
    const name = eliminarContrasenaRevocada(id, appId);
    audit(
      req,
      'mailbox.app_password_deleted',
      { mailboxId: id, email: mailbox.email, appPasswordId: appId, name },
      domain.clientId,
    );
    return { ok: true };
  });

  app.delete('/api/portal/app-passwords/:appId/revocada', async (req) => {
    const { titular } = sesionBuzon(req);
    const { appId } = req.params as { appId: string };
    const name = eliminarContrasenaRevocada(titular.id, appId);
    auditTitular(req, titular.clientId, 'mailbox.app_password_deleted', {
      email: titular.email,
      id: appId,
      name,
      via: 'portal',
    });
    return { ok: true };
  });
}
