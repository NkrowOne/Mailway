import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, now } from '../core/db';
import { hashToken, randomId } from '../core/crypto';
import { HttpError, badRequest, conflict, forbidden, notFound, tooMany } from '../core/errors';
import { audit, auditSystem } from './audit';
import { createSession, requireAdmin, requireAdminSession, sesionActual } from './auth';
import { publicBaseUrl } from './connection';
import {
  CLAVE_CUENTA_NUBIMIO as CLAVE,
  anotarAccesoConCuenta,
  cerrarSesionesLocalesDeAdministracion,
  cerrarSesionesLocalesExigidas,
  cuentaNubimioObligatoria,
  getCuentaNubimio,
  hayAccesoLocal,
  type CuentaNubimio,
} from './cuentaobligatoria';
import { setJsonSetting } from './settings';

/**
 * Cuenta Nubimio: una sola cuenta para Skyway y Mailway.
 *
 * Skyway es quien identifica a las personas (contraseña o llave de acceso,
 * allí) y Mailway confía en él para abrirles el panel, sin una segunda
 * contraseña:
 *
 * - Los **clientes** entran con el acceso de un solo uso de `sso.ts`, que ya
 *   existía para el Área de clientes. Con la cuenta conectada es su única
 *   vía: a quien administra un cliente enlazado a Skyway se le exige la
 *   cuenta (`exigirClientes`, la regla de `cuentaobligatoria.ts`) y las vías
 *   locales le responden `nubimio_account_required`.
 * - La **administración** entra con el de este módulo: Skyway, con su token
 *   de gestión, pide un acceso para el correo de un administrador que ya
 *   exista aquí (nunca se crea uno) y el navegador lo canjea en
 *   `/acceso/<token>`, como el de un cliente: 32 bytes aleatorios, solo su
 *   hash en la base, un uso, 120 s y 30 por usuario y hora.
 *
 * La sesión de administración que se abre así es **delegada**: puede lo mismo
 * que el token de gestión que la pidió y nada más. Lo reservado a la sesión
 * local (crear tokens, cambiar la contraseña, las llaves de acceso, la
 * conexión con el motor) sigue pidiendo una sesión local (`requireSession`
 * responde `403 local_session_required`). Desde que un administrador accede
 * con la cuenta, su contraseña y sus llaves de aquí dejan de abrir el panel
 * (`cuentaobligatoria.ts`), y la sesión local la abre un acceso de emergencia
 * que se emite en la terminal del servidor (`tools/acceso-emergencia.ts`). Así, abrir el
 * panel desde Skyway no le da a Skyway nada que su token no tuviera ya.
 *
 * Quién decide qué:
 * - Adónde lleva el botón «Acceder con tu cuenta…» (la URL de Skyway y su
 *   nombre) lo guarda Skyway con su token: es él quien sabe dónde está.
 * - Que la administración pueda entrar así lo decide Mailway, y solo con una
 *   sesión local de administración: un token no puede concedérselo a sí
 *   mismo ni volver a encenderlo si se apaga.
 * - Que a los clientes se les exija la cuenta también lo decide Mailway con
 *   una sesión local: quien tuviera el token no puede dejar a los clientes
 *   sin su acceso local, ni devolvérselo.
 */

/** Vida del acceso: lo que tarda el navegador en llegar desde Skyway. */
export const CUENTA_VIDA_MS = 120_000;
/** Accesos por administrador en una hora. */
export const MAX_CUENTA_POR_HORA = 30;
/** Vida del acceso de emergencia: lo que se tarda en copiarlo de la terminal al navegador. */
export const EMERGENCIA_VIDA_MS = 600_000;
const VENTANA_MS = 3600_000;

// La configuración y la regla de a quién se le exige la cuenta están en
// `cuentaobligatoria.ts`, que no depende de otros módulos; aquí, las rutas.
export { getCuentaNubimio, type CuentaNubimio };

/**
 * Lo que ve la pantalla de acceso, sin sesión: adónde lleva el botón y si a
 * quien administra un cliente se le exige la cuenta (la pantalla ordena
 * entonces sus accesos), y si queda alguien que acceda con una contraseña de
 * este panel. `null` si no hay cuenta conectada.
 */
export function cuentaNubimioPublica(): { url: string; nombre: string; exigeClientes: boolean; accesoLocal: boolean } | null {
  const c = getCuentaNubimio();
  return c.url ? { url: c.url, nombre: c.nombre, exigeClientes: c.exigirClientes, accesoLocal: hayAccesoLocal() } : null;
}

/**
 * El origen público de Skyway, sin ruta: el botón de acceso lleva ahí a las
 * personas a identificarse, así que solo vale https (o http en la propia
 * máquina, para desarrollo) y nunca con usuario, parámetros ni fragmentos.
 */
export function normalizarUrlCuenta(entrada: string): string {
  const raw = entrada.trim();
  if (!raw) return '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('La URL de Skyway no es válida. Ejemplo: https://skyway.tuempresa.com', 'invalid_account_url');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw badRequest('La URL de Skyway debe empezar por https://', 'invalid_account_url');
  }
  // Un puerto distinto del de https solo tiene sentido en local: en producción
  // Skyway publica su panel detrás de Traefik, en el 443.
  if (url.port && !local) {
    throw badRequest('La URL de Skyway no puede llevar un puerto: usa la dirección pública del panel.', 'invalid_account_url');
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw badRequest(
      'La URL de Skyway no puede incluir usuario, contraseña, ruta, parámetros ni fragmentos.',
      'invalid_account_url',
    );
  }
  return url.origin;
}

const configSchema = z.object({
  url: z.string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica la URL de Skyway.' : undefined) : undefined }).max(300, 'La URL de Skyway es demasiado larga.'),
  nombre: z
    .string()
    .trim()
    .min(1, 'Indica el nombre de la cuenta.')
    .max(40, 'El nombre de la cuenta no puede superar los 40 caracteres.')
    // Va dentro del texto de un botón: sin saltos ni caracteres de control.
    .regex(/^[^\u0000-\u001f\u007f<>]+$/, 'El nombre de la cuenta contiene caracteres no válidos.')
    .optional(),
});

const adminSchema = z.object({ adminSso: z.boolean({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica si se permite el acceso.' : undefined) : undefined }) });

const clientesSchema = z.object({
  exigir: z.boolean({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica si se exige la cuenta a los clientes.' : 'Indica si se exige la cuenta a los clientes.') : undefined }),
});

const correoSchema = z.object({
  email: z
    .string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica el correo del usuario.' : undefined) : undefined })
    .trim()
    .toLowerCase()
    .email('El correo del usuario no es válido.')
    .max(254, 'El correo del usuario no es válido.'),
});

interface FilaAdmin {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'client';
  client_id: string | null;
  disabled: number;
}

/** El administrador de Mailway con ese correo. Nunca se crea: tiene que existir ya. */
function administradorCon(email: string): FilaAdmin {
  const filas = db
    .prepare('SELECT id, email, name, role, client_id, disabled FROM users WHERE lower(email) = lower(?)')
    .all(email) as FilaAdmin[];
  const [fila] = filas;
  if (filas.length !== 1 || !fila || fila.role !== 'admin' || fila.disabled) {
    throw notFound(
      'No hay ningún administrador de Mailway con ese correo. Para acceder con la cuenta, el correo tiene que ser el mismo en los dos paneles.',
      'admin_not_found',
    );
  }
  return fila;
}

/** Solo un token de gestión de administración (Skyway): un navegador no pide accesos para otros. */
function exigirTokenDeAdministracion(req: FastifyRequest): { id: string } {
  const admin = requireAdmin(req);
  if (req.authVia?.kind !== 'token') {
    throw forbidden('Esta operación está reservada al token de gestión de la integración.', 'token_required');
  }
  return admin;
}

/**
 * Emite un acceso de emergencia para un administrador: abre una sesión local,
 * con Skyway caído o para lo que una sesión delegada no puede hacer. Lo pide
 * solo la herramienta de la terminal del servidor, nunca una ruta: ni un token
 * de gestión ni una sesión pueden conseguir así una sesión local. Uno nuevo
 * anula el anterior sin usar.
 */
export function emitirAccesoDeEmergencia(email: string): { token: string; expiresAt: number; email: string } {
  return db.transaction(() => {
    const t = now();
    const fila = administradorCon(email);
    db.prepare('DELETE FROM cuenta_accesos WHERE user_id = ? AND emergencia = 1').run(fila.id);
    const token = crypto.randomBytes(32).toString('base64url');
    const accesoId = randomId('cta');
    const expiresAt = t + EMERGENCIA_VIDA_MS;
    db.prepare(
      `INSERT INTO cuenta_accesos (id, user_id, token_hash, created_by, created_at, expires_at, emergencia)
       VALUES (?, ?, ?, NULL, ?, ?, 1)`,
    ).run(accesoId, fila.id, hashToken(token), t, expiresAt);
    auditSystem('cuenta_nubimio.emergencia_emitida', { userId: fila.id, email: fila.email, accesoId, origen: 'terminal' });
    return { token, expiresAt, email: fila.email };
  })();
}

/**
 * Canjea un acceso de la administración. Devuelve `false` si el token no es
 * de esta tabla (o ya no sirve): quien llama responde entonces con el mismo
 * error que para cualquier acceso no válido.
 */
export function canjearAccesoDeAdministracion(req: FastifyRequest, reply: FastifyReply, token: string): boolean {
  const t = now();
  // Comprobar y gastar en un solo paso, como el acceso de un cliente.
  const acceso = db
    .prepare(
      `UPDATE cuenta_accesos SET used_at = ?
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
       RETURNING id, user_id, emergencia`,
    )
    .get(t, hashToken(token), t) as { id: string; user_id: string; emergencia: number } | undefined;
  if (!acceso) return false;
  // Pudo apagarse, o el usuario deshabilitarse o dejar de ser administrador,
  // en los segundos desde la emisión. El de emergencia no depende de la cuenta.
  const emergencia = acceso.emergencia === 1;
  if (!emergencia && !getCuentaNubimio().adminSso) return false;
  const fila = db
    .prepare('SELECT id, email, name, role, client_id, disabled FROM users WHERE id = ?')
    .get(acceso.user_id) as FilaAdmin | undefined;
  if (!fila || fila.disabled || fila.role !== 'admin') return false;

  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(t, fila.id);
  // Antes de abrir la nueva: la primera vez se cierran las sesiones locales.
  if (!emergencia) anotarAccesoConCuenta(fila.id);
  createSession(req, reply, fila.id, emergencia ? 'emergencia' : 'nubimio');
  req.user = { id: fila.id, email: fila.email, name: fila.name, role: 'admin', clientId: null };
  req.authVia = { kind: 'session', origen: emergencia ? 'local' : 'nubimio' };
  audit(req, 'auth.login', { email: fila.email, via: emergencia ? 'emergencia' : 'cuenta-nubimio', accesoId: acceso.id });
  return true;
}

export function registerCuentaNubimioRoutes(app: FastifyInstance): void {
  /* ------------------------------ Configuración --------------------------- */

  app.get('/api/integrations/cuenta-nubimio', async (req) => {
    requireAdmin(req);
    return getCuentaNubimio();
  });

  // Adónde lleva el botón de acceso: lo guarda Skyway con su token al
  // conectarse (o la administración desde el panel). Con la URL vacía, se
  // desconecta y el botón desaparece.
  app.put('/api/integrations/cuenta-nubimio', async (req) => {
    requireAdmin(req);
    const body = configSchema.parse(req.body ?? {});
    const actual = getCuentaNubimio();
    const siguiente: CuentaNubimio = {
      url: normalizarUrlCuenta(body.url),
      nombre: body.nombre ?? actual.nombre,
      adminSso: actual.adminSso,
      exigirClientes: actual.exigirClientes,
    };
    if (siguiente.url !== actual.url || siguiente.nombre !== actual.nombre) {
      setJsonSetting(CLAVE, siguiente);
      // Al conectarla, la regla empieza a aplicarse (si no se ha apagado): las
      // sesiones locales de quienes pasan a acceder con la cuenta se cierran.
      const cerradas =
        !actual.url && siguiente.url
          ? cerrarSesionesLocalesExigidas() + cerrarSesionesLocalesDeAdministracion(sesionActual(req))
          : 0;
      audit(req, 'cuenta_nubimio.configurada', {
        url: siguiente.url,
        nombre: siguiente.nombre,
        ...(cerradas ? { sesionesCerradas: cerradas } : {}),
      });
    }
    return siguiente;
  });

  // Que la administración entre con la cuenta lo decide Mailway con una
  // sesión local: ni un token ni una sesión delegada pueden concedérselo.
  app.put('/api/integrations/cuenta-nubimio/administracion', async (req) => {
    requireAdminSession(req);
    const body = adminSchema.parse(req.body ?? {});
    const actual = getCuentaNubimio();
    if (body.adminSso !== actual.adminSso) {
      setJsonSetting(CLAVE, { ...actual, adminSso: body.adminSso });
      let cerradas = 0;
      if (!body.adminSso) {
        // Al apagarlo, fuera las sesiones delegadas abiertas y los accesos sin canjear.
        cerradas = db
          .prepare(
            "DELETE FROM sessions WHERE origen = 'nubimio' AND user_id IN (SELECT id FROM users WHERE role = 'admin')",
          )
          .run().changes;
        db.prepare('DELETE FROM cuenta_accesos WHERE used_at IS NULL AND emergencia = 0').run();
      } else {
        // Al encenderlo, fuera las locales de quienes ya acceden con la cuenta, menos la de quien lo enciende.
        cerradas = cerrarSesionesLocalesDeAdministracion(sesionActual(req));
      }
      audit(req, 'cuenta_nubimio.administracion', { adminSso: body.adminSso, ...(cerradas ? { sesionesCerradas: cerradas } : {}) });
    }
    return getCuentaNubimio();
  });

  // Que a quien administra un cliente se le exija la cuenta lo decide también
  // Mailway con una sesión local: con el token, quien lo tuviera podría
  // devolver a los clientes una contraseña local que ya no se vigila, o
  // dejarlos sin ella.
  app.put('/api/integrations/cuenta-nubimio/clientes', async (req) => {
    requireAdminSession(req);
    const body = clientesSchema.parse(req.body ?? {});
    const actual = getCuentaNubimio();
    if (body.exigir !== actual.exigirClientes) {
      setJsonSetting(CLAVE, { ...actual, exigirClientes: body.exigir });
      // Al activarlo, fuera las sesiones locales de quienes pasan a acceder
      // con la cuenta; las abiertas con ella siguen. Al desactivarlo no hay
      // nada que cerrar.
      const cerradas = body.exigir ? cerrarSesionesLocalesExigidas() : 0;
      audit(req, 'cuenta_nubimio.clientes', {
        exigirClientes: body.exigir,
        // Sin la cuenta conectada el ajuste queda guardado, pero aún no se aplica.
        enVigor: cuentaNubimioObligatoria(),
        ...(cerradas ? { sesionesCerradas: cerradas } : {}),
      });
    }
    return getCuentaNubimio();
  });

  /* ------------------------- Acceso de la administración ------------------ */

  app.post('/api/integrations/cuenta-nubimio/acceso', async (req, reply) => {
    const pide = exigirTokenDeAdministracion(req);
    const body = correoSchema.parse(req.body ?? {});
    if (!getCuentaNubimio().adminSso) {
      throw conflict(
        'El acceso de la administración con la cuenta está desactivado en Mailway (Conexiones → Cuenta Nubimio).',
        'admin_sso_disabled',
      );
    }
    const emitido = db.transaction(() => {
      const t = now();
      // Fuera lo que ya no cuenta para el tope ni sirve para entrar.
      db.prepare('DELETE FROM cuenta_accesos WHERE emergencia = 0 AND created_at < ?').run(t - VENTANA_MS);
      const fila = administradorCon(body.email);
      const recientes = (
        db
          .prepare('SELECT COUNT(*) AS c FROM cuenta_accesos WHERE user_id = ? AND emergencia = 0 AND created_at >= ?')
          .get(fila.id, t - VENTANA_MS) as { c: number }
      ).c;
      if (recientes >= MAX_CUENTA_POR_HORA) {
        throw tooMany(
          `Ya se han emitido ${MAX_CUENTA_POR_HORA} accesos para este usuario en la última hora. Vuelve a intentarlo más tarde.`,
          'rate_limited',
        );
      }
      const token = crypto.randomBytes(32).toString('base64url');
      const accesoId = randomId('cta');
      const expiresAt = t + CUENTA_VIDA_MS;
      db.prepare(
        `INSERT INTO cuenta_accesos (id, user_id, token_hash, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(accesoId, fila.id, hashToken(token), pide.id, t, expiresAt);
      return { token, accesoId, expiresAt, fila };
    })();
    // Sin el token: la Actividad no guarda nada con lo que se pueda entrar.
    audit(req, 'cuenta_nubimio.acceso_emitido', {
      userId: emitido.fila.id,
      email: emitido.fila.email,
      accesoId: emitido.accesoId,
    });
    const base = publicBaseUrl(req);
    if (!base) throw new HttpError(409, 'Falta la URL pública del panel de Mailway (Ajustes).', 'panel_url_missing');
    reply.header('Cache-Control', 'no-store');
    return {
      url: `${base}/acceso/${emitido.token}`,
      expiresAt: emitido.expiresAt,
      user: { id: emitido.fila.id, email: emitido.fila.email },
    };
  });

  // Cierre de sesión encadenado: al salir de Skyway, se cierran aquí las
  // sesiones que esa persona abrió con la cuenta (las locales, no).
  app.post('/api/integrations/cuenta-nubimio/salida', async (req) => {
    exigirTokenDeAdministracion(req);
    const body = correoSchema.parse(req.body ?? {});
    const { cerradas, accesos } = db.transaction(() => {
      const t = now();
      const cerradas = db
        .prepare("DELETE FROM sessions WHERE origen = 'nubimio' AND user_id IN (SELECT id FROM users WHERE lower(email) = lower(?))")
        .run(body.email).changes;
      const clientes = db.prepare(
        'UPDATE sso_accesos SET used_at = ? WHERE used_at IS NULL AND expires_at > ? AND user_id IN (SELECT id FROM users WHERE lower(email) = lower(?))',
      ).run(t, t, body.email).changes;
      const administracion = db.prepare(
        'UPDATE cuenta_accesos SET used_at = ? WHERE used_at IS NULL AND expires_at > ? AND emergencia = 0 AND user_id IN (SELECT id FROM users WHERE lower(email) = lower(?))',
      ).run(t, t, body.email).changes;
      return { cerradas, accesos: clientes + administracion };
    })();
    if (cerradas > 0 || accesos > 0) audit(req, 'cuenta_nubimio.salida', { email: body.email, sesionesCerradas: cerradas, accesosCerrados: accesos });
    return { ok: true, closed: cerradas };
  });
}
