import type { AccionRegistro } from '../core/acciones';
import { db, now } from '../core/db';
import { HttpError } from '../core/errors';
import { getJsonSetting } from './settings';

/**
 * La cuenta Nubimio como único acceso de quien administra un cliente y de la
 * administración de la instancia.
 *
 * Con la cuenta conectada, quien administra el correo de un negocio (un
 * usuario del panel de un cliente enlazado a Skyway) accede con su cuenta
 * Nubimio, la misma con la que accede a Skyway, y no con otra contraseña
 * guardada en Mailway. Este módulo guarda la configuración de la cuenta y la
 * única función que decide a quién se le exige (`exigeCuentaNubimio`): todas
 * las vías locales (contraseña, llave de acceso, enlace de bienvenida,
 * restablecimiento) le preguntan a ella, para que ninguna quede como atajo.
 *
 * A la administración de la instancia se le exige desde que ha accedido una
 * vez con la cuenta (`users.cuenta_at`): hasta entonces conserva su acceso
 * local, para que conectar la cuenta no deje a nadie fuera. Con Skyway caído,
 * o para lo reservado a la sesión local, la vía es un acceso de emergencia
 * emitido desde la terminal del servidor (`tools/acceso-emergencia.ts`):
 * quien llega ahí ya controla la instancia, y no hay contraseña que robar.
 *
 * No se le exige nunca:
 * - a los titulares de buzón: «Mi buzón» va con su dirección y su contraseña
 *   y no depende de Skyway;
 * - a los clientes sin enlazar a Skyway (creados manualmente en Mailway):
 *   Skyway no los conoce y se quedarían sin ninguna vía.
 *
 * Sin dependencias de otros módulos (solo los ajustes): lo importan `auth`,
 * `llaves`, `invitaciones`, `restablecimientos`, `clients`, `integrations` y
 * `setup` sin cerrar un ciclo de carga. Las rutas están en `cuentanubimio.ts`.
 */

export const CLAVE_CUENTA_NUBIMIO = 'cuentaNubimio';

/** Código estable de todas las respuestas de esta regla (403 al acceder, 409 al gestionar). */
export const CODIGO_CUENTA_REQUERIDA = 'nubimio_account_required';

export interface CuentaNubimio {
  /** Origen público de Skyway (https://skyway.ejemplo.com), o vacío si no está conectada. */
  url: string;
  /** Nombre con el que se ofrece: «Accede con tu cuenta <nombre>». */
  nombre: string;
  /** La administración puede acceder con la cuenta (sesión delegada). */
  adminSso: boolean;
  /** Quien administra un cliente enlazado a Skyway accede solo con la cuenta. */
  exigirClientes: boolean;
}

export function getCuentaNubimio(): CuentaNubimio {
  const g = getJsonSetting<Partial<CuentaNubimio>>(CLAVE_CUENTA_NUBIMIO);
  return {
    url: typeof g?.url === 'string' ? g.url : '',
    nombre: typeof g?.nombre === 'string' && g.nombre.trim() ? g.nombre.trim() : 'Nubimio',
    // Activo salvo que la administración lo apague: la sesión que abre no
    // puede más que el token de gestión que Skyway ya tiene.
    adminSso: g?.adminSso !== false,
    // Activo salvo que la administración lo apague: una sola contraseña que
    // guardar y comprobar, la de Skyway.
    exigirClientes: g?.exigirClientes !== false,
  };
}

/** La regla está en vigor: hay cuenta conectada y la administración no la ha apagado. */
export function cuentaNubimioObligatoria(): boolean {
  const cuenta = getCuentaNubimio();
  return Boolean(cuenta.url) && cuenta.exigirClientes;
}

/**
 * ¿Accede este cliente solo con la cuenta Nubimio? Sí, cuando la regla está en
 * vigor y el cliente está enlazado a Skyway (`external_ref`, que solo se
 * escribe por la API de integraciones). Sirve también antes de que exista el
 * usuario: un enlace de bienvenida se pide para un cliente, no para alguien.
 */
export function clienteExigeCuentaNubimio(clientId: string | null | undefined): boolean {
  if (!clientId || !cuentaNubimioObligatoria()) return false;
  const fila = db.prepare('SELECT external_ref FROM clients WHERE id = ?').get(clientId) as
    | { external_ref: string | null }
    | undefined;
  return Boolean(fila?.external_ref);
}

/**
 * La administración puede acceder con la cuenta: hay una conectada y no se ha
 * apagado. Apagarlo (con una sesión local) devuelve las vías locales.
 */
function administracionConCuenta(): boolean {
  const cuenta = getCuentaNubimio();
  return Boolean(cuenta.url) && cuenta.adminSso;
}

/** ¿Se le exige a este administrador? Solo si ya ha accedido con ella alguna vez. */
function administradorExigeCuentaNubimio(id: string): boolean {
  if (!administracionConCuenta()) return false;
  const fila = db.prepare("SELECT cuenta_at FROM users WHERE id = ? AND role = 'admin'").get(id) as
    | { cuenta_at: number | null }
    | undefined;
  return Boolean(fila?.cuenta_at);
}

/**
 * ¿Tiene que acceder este usuario del panel con su cuenta Nubimio? La única
 * comprobación de la regla: de la administración, quien ya ha accedido con
 * ella; de los clientes, solo los enlazados a Skyway.
 */
export function exigeCuentaNubimio(usuario: { id: string; role: 'admin' | 'client'; clientId: string | null }): boolean {
  return usuario.role === 'admin' ? administradorExigeCuentaNubimio(usuario.id) : clienteExigeCuentaNubimio(usuario.clientId);
}

/**
 * ¿Queda alguien que acceda con una contraseña o una llave de este panel? Si
 * no, la pantalla de acceso no enseña ese formulario.
 */
export function hayAccesoLocal(): boolean {
  const usuarios = db.prepare('SELECT id, role, client_id FROM users WHERE disabled = 0').all() as {
    id: string;
    role: 'admin' | 'client';
    client_id: string | null;
  }[];
  return usuarios.some((u) => !exigeCuentaNubimio({ id: u.id, role: u.role, clientId: u.client_id }));
}

/**
 * Anota que este administrador ha accedido con la cuenta. La primera vez, la
 * regla empieza a aplicársele y sus sesiones locales se cierran.
 */
export function anotarAccesoConCuenta(userId: string): void {
  db.prepare('UPDATE users SET cuenta_at = ? WHERE id = ?').run(now(), userId);
  cerrarSesionesLocalesDeAdministracion();
}

/**
 * Cierra las sesiones locales de los administradores a los que se les exige
 * la cuenta. Las de emergencia (`origen = 'emergencia'`) no se tocan. `salvo`
 * es el hash de la sesión que hace el cambio, si lo hace una.
 */
export function cerrarSesionesLocalesDeAdministracion(salvo?: string): number {
  if (!administracionConCuenta()) return 0;
  return db
    .prepare(
      `DELETE FROM sessions
       WHERE origen = 'local' AND token_hash <> ?
         AND user_id IN (SELECT id FROM users WHERE role = 'admin' AND cuenta_at IS NOT NULL)`,
    )
    .run(salvo ?? '').changes;
}

/** El nombre con el que se ofrece la cuenta, para los mensajes («tu cuenta Nubimio»). */
export function nombreCuentaNubimio(): string {
  return getCuentaNubimio().nombre;
}

/**
 * 403 de las vías locales de acceso. Solo se responde a quien ya ha demostrado
 * algo (la contraseña correcta, su llave, un enlace emitido para él): a quien
 * no sabe la contraseña no se le dice qué correos existen.
 */
export function cuentaNubimioRequerida(): HttpError {
  return new HttpError(403, `Accede con tu cuenta ${nombreCuentaNubimio()}.`, CODIGO_CUENTA_REQUERIDA);
}

/** 409 de lo que ya no tiene sentido gestionar aquí (una contraseña o una llave locales, un enlace). */
export function sinAccesoLocal(mensaje: string): HttpError {
  return new HttpError(409, mensaje, CODIGO_CUENTA_REQUERIDA);
}

/**
 * Anota un acceso local rechazado por la regla. No pasa por `audit()`: esa
 * toma el actor de la sesión de la petición, y aquí no se abre ninguna. `id`
 * es `null` cuando el usuario aún no existe (un enlace de bienvenida).
 */
export function anotarAccesoRechazado(
  ip: string,
  usuario: { id: string | null; email: string; clientId: string | null },
  via: 'contrasena' | 'llave' | 'bienvenida' | 'restablecimiento',
): void {
  db.prepare(
    `INSERT INTO audit_log (user_id, client_id, action, detail, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    usuario.id,
    usuario.clientId,
    'auth.login_rechazado' satisfies AccionRegistro,
    JSON.stringify({ email: usuario.email, via, motivo: 'cuenta-nubimio' }),
    ip,
    now(),
  );
}

/** ¿Es el rechazo de esta regla? Para anotarlo donde la comprobación va dentro de una transacción. */
export function esCuentaNubimioRequerida(err: unknown): boolean {
  return err instanceof HttpError && err.code === CODIGO_CUENTA_REQUERIDA;
}

/**
 * Cierra las sesiones locales de los usuarios a los que la regla se aplica
 * (todos, o los de un cliente). Las abiertas con la cuenta (`origen =
 * 'nubimio'`) no se tocan: son la vía buena. Se llama cuando la regla empieza
 * a aplicarse: al activarla, al conectar la cuenta y al enlazar un cliente.
 */
export function cerrarSesionesLocalesExigidas(clientId?: string): number {
  if (!cuentaNubimioObligatoria()) return 0;
  return db
    .prepare(
      `DELETE FROM sessions
       WHERE origen = 'local'
         AND user_id IN (
           SELECT u.id FROM users u
           JOIN clients c ON c.id = u.client_id
           WHERE u.role = 'client' AND c.external_ref IS NOT NULL AND c.external_ref <> ''
             AND (? IS NULL OR c.id = ?)
         )`,
    )
    .run(clientId ?? null, clientId ?? null).changes;
}
