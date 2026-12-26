import crypto from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { claveIp } from '../core/claveip';
import { decryptSecret, encryptSecret, hashToken, randomId } from '../core/crypto';
import { db, now } from '../core/db';
import { HttpError, badRequest, conflict, notFound, tooMany, unauthorized } from '../core/errors';
import { getEngine } from '../engine';
import { audit } from './audit';
import { createSession, requireSession, type AuthedUser } from './auth';
import { esDeOtroMotor } from './credenciales';
import {
  anotarAccesoRechazado,
  cuentaNubimioRequerida,
  exigeCuentaNubimio,
  nombreCuentaNubimio,
  sinAccesoLocal,
} from './cuentaobligatoria';
import { loginParaMotor } from './direcciones';
import { exigirSinMantenimiento } from './mantenimiento';
import { getInstanceSettings, panelHostsAnteriores } from './settings';
import { bulwarkEnServicio, motorCorreoWebEnServicio, type MotorCorreoWeb } from './webmailmotor';
import { tokenWebmailValido } from './webmailtoken';
import proveedores from './llaves-proveedores.json';

/**
 * Llaves de acceso (passkeys, WebAuthn): entrar sin contraseña con lo que el
 * usuario ya usa para guardar sus claves (Proton Pass, 1Password, Bitwarden,
 * el llavero de iCloud, el gestor de Google, Windows Hello o una llave física).
 *
 * Dos tipos de propietario, con tablas separadas para que cada una borre sus
 * llaves con su fila (ON DELETE CASCADE): los usuarios del panel
 * (user_passkeys) y los titulares de los buzones en «Mi buzón»
 * (mailbox_passkeys). La contraseña sigue valiendo: la llave es otra forma de
 * entrar, no la sustituye.
 *
 * Una llave queda ligada al nombre desde el que se registra (el RP ID de
 * WebAuthn es el host de la petición): una registrada en panel.cliente.es no
 * sirve en el panel de la instancia ni al revés. Por eso cada llave guarda su
 * host y la interfaz lo enseña. Solo se aceptan los nombres del panel (el de
 * la instancia y los de marca blanca activos): en cualquier otro, el
 * navegador ligaría la llave a un nombre que mañana puede no ser nuestro.
 *
 * Se exige verificación del usuario (PIN, huella o cara): sin ella, quien
 * tuviera el dispositivo un momento entraría sin saber nada.
 *
 * Webmail (Roundcube y Bulwark): entran en el motor con usuario y contraseña,
 * y una llave no es una contraseña. Tras comprobar la llave en «Mi buzón», el
 * panel crea en el motor una contraseña de aplicación temporal solo para esa
 * sesión del webmail y la entrega UNA vez, a cambio de un código de un solo
 * uso, al complemento mailway_llave de Roundcube o a la pasarela de Bulwark
 * (deploy/bulwark/nginx/mailway.js), de servidor a servidor y con el secreto
 * compartido. Caduca a las 12 horas (7 días si el titular marcó «Recordarme»
 * en la pantalla de acceso), al salir del webmail, al cambiar la contraseña
 * del buzón o al borrar la llave.
 *
 * Alta desde el webmail: quien ya está dentro de Roundcube añade una llave
 * sin volver a escribir su contraseña (ver «Alta de una llave desde el
 * webmail», más abajo).
 */

export type Propietario = 'panel' | 'buzon';

const TABLA: Record<Propietario, string> = { panel: 'user_passkeys', buzon: 'mailbox_passkeys' };
const COLUMNA: Record<Propietario, string> = { panel: 'user_id', buzon: 'mailbox_id' };

/** Más llaves por persona no aportan nada y cada una es una puerta más. */
export const MAX_LLAVES = 10;
const DESAFIO_MS = 5 * 60_000;
/** Lo que tarda el navegador en volver al webmail con el código. */
const CODIGO_WEBMAIL_MS = 2 * 60_000;
/** Vida máxima de una sesión del webmail abierta con llave. */
export const SESION_WEBMAIL_MS = 12 * 3600_000;
/** Vida de una sesión del webmail abierta con llave y «Recordarme»: la elige el titular en la pantalla de acceso del webmail. */
export const SESION_WEBMAIL_RECORDAR_MS = 7 * 24 * 3600_000;
/** Sesiones del webmail con llave abiertas a la vez por buzón; al pasar, se cierra la más antigua. */
const MAX_SESIONES_WEBMAIL = 10;
/** Fallos de comprobación de llaves por IP en la ventana (los dos tipos juntos). */
const MAX_FALLOS_IP = 20;
const VENTANA_FALLOS_MS = 10 * 60_000;
/** Las filas ya retiradas del motor se guardan un mes, para la actividad, y luego se borran. */
const RETENCION_SESIONES_MS = 30 * 24 * 3600_000;

const CODIGO_RE = /^[A-Za-z0-9_-]{43}$/;
/** Estado que el webmail genera antes de mandar al titular a «Mi buzón». */
export const ESTADO_RE = /^[A-Za-z0-9_-]{16,64}$/;

/* --------------------------------- Tipos ---------------------------------- */

export interface Llave {
  id: string;
  nombre: string;
  proveedor: string | null;
  host: string;
  creadaEn: number;
  ultimoUso: number | null;
  sincronizada: boolean;
}

interface FilaLlave {
  id: string;
  owner_id: string;
  credential_id: string;
  rp_id: string;
  public_key: Buffer;
  counter: number;
  transports: string | null;
  aaguid: string | null;
  backed_up: number;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

function seleccionLlaves(tipo: Propietario): string {
  return `SELECT id, ${COLUMNA[tipo]} AS owner_id, credential_id, rp_id, public_key, counter, transports,
                 aaguid, backed_up, name, created_at, last_used_at
          FROM ${TABLA[tipo]}`;
}

/** Nombre del gestor por su AAGUID (lista de passkeydeveloper/passkey-authenticator-aaguids). */
export function proveedorDeAaguid(aaguid: string | null | undefined): string | null {
  if (!aaguid) return null;
  return (proveedores as Record<string, string>)[aaguid.toLowerCase()] ?? null;
}

function aLlave(fila: FilaLlave): Llave {
  return {
    id: fila.id,
    nombre: fila.name,
    proveedor: proveedorDeAaguid(fila.aaguid),
    host: fila.rp_id,
    creadaEn: fila.created_at,
    ultimoUso: fila.last_used_at,
    sincronizada: fila.backed_up === 1,
  };
}

function transportesDe(fila: FilaLlave): string[] | undefined {
  if (!fila.transports) return undefined;
  try {
    const lista = JSON.parse(fila.transports) as unknown;
    return Array.isArray(lista) ? lista.filter((t): t is string => typeof t === 'string') : undefined;
  } catch {
    return undefined;
  }
}

/* -------------------------------- Errores --------------------------------- */

function llaveNoValida(): HttpError {
  return unauthorized('No se ha podido comprobar la llave de acceso. Se puede volver a intentar.', 'passkey_invalid');
}

function llaveDesconocida(tipo: Propietario, deLaOtra: boolean): HttpError {
  // En el mismo nombre conviven las llaves del panel y las de «Mi buzón»: el
  // gestor las ofrece todas y es fácil elegir la que no es.
  if (deLaOtra) {
    return unauthorized(
      tipo === 'panel'
        ? 'Esa llave es la de «Mi buzón». Para el panel de gestión, elige la llave de tu usuario del panel.'
        : 'Esa llave es la del panel de gestión. Para «Mi buzón», elige la llave de tu buzón.',
      'passkey_unknown',
    );
  }
  return unauthorized(
    tipo === 'panel'
      ? 'Esta llave de acceso no está registrada aquí. Accede con tu contraseña y añádela desde tu cuenta.'
      : 'Esta llave de acceso no está registrada aquí. Accede con tu contraseña y añádela desde «Mi buzón».',
    'passkey_unknown',
  );
}

function limiteDeLlaves(): HttpError {
  return conflict(
    `Se ha alcanzado el máximo de ${MAX_LLAVES} llaves de acceso. Para añadir otra, hay que eliminar una que ya no se use.`,
    'passkey_limit',
  );
}

function desafioCaducado(): HttpError {
  return badRequest('La comprobación ha caducado o ya se ha usado. Se puede volver a intentar.', 'passkey_challenge');
}

/* ---------------------------- Nombre y origen ------------------------------ */

function hostDe(url: string): string {
  try {
    return url ? new URL(url).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * Para qué se pide el origen: registrar una llave (solo en los nombres
 * actuales del panel) o acceder con ella, que también vale en los nombres
 * anteriores del panel. Una llave queda ligada al nombre en el que se
 * registró; tras cambiar el panel de nombre, las de antes siguen sirviendo
 * en el anterior mientras este lleve al panel, y las nuevas se registran ya
 * en el actual.
 */
export type UsoWebauthn = 'alta' | 'acceso';

/** Nombres del panel en los que se pueden registrar (o, con 'acceso', usar) llaves. */
function hostsDelPanel(uso: UsoWebauthn): Set<string> {
  const hosts = new Set<string>();
  const instancia = hostDe(getInstanceSettings().panelUrl);
  if (instancia) hosts.add(instancia);
  if (uso === 'acceso') for (const h of panelHostsAnteriores()) hosts.add(h);
  const filas = db
    .prepare("SELECT hostname FROM client_domains WHERE kind = 'panel' AND status = 'active'")
    .all() as { hostname: string }[];
  for (const f of filas) hosts.add(f.hostname.toLowerCase());
  return hosts;
}

const LOCALES = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface OrigenWebauthn {
  rpId: string;
  origin: string;
}

/**
 * RP ID y origen esperados para esta petición. El navegador firma su origen
 * de verdad (clientDataJSON) y solo ofrece las llaves de ese nombre, así que
 * un Host manipulado solo haría fallar la comprobación; la lista de nombres
 * evita registrar llaves en uno que no es del panel.
 */
export function origenWebauthn(req: FastifyRequest, uso: UsoWebauthn = 'alta'): OrigenWebauthn {
  const rpId = (req.hostname || '').toLowerCase();
  const permitidos = hostsDelPanel(uso);
  const local = LOCALES.has(rpId) && !config.isProduction;
  // Sin URL del panel configurada (instalación a medio hacer), el nombre por
  // el que se entra es el único que hay.
  const sinConfigurar = !getInstanceSettings().panelUrl;
  if (!rpId || (!permitidos.has(rpId) && !local && !sinConfigurar)) {
    const instancia = getInstanceSettings().panelUrl;
    throw badRequest(
      instancia
        ? `Las llaves de acceso solo funcionan al acceder desde la dirección del panel (${instancia}).`
        : 'Las llaves de acceso no están disponibles en esta dirección.',
      'passkey_host',
    );
  }
  // WebAuthn solo existe en contextos seguros: https, o http en localhost.
  if (req.protocol !== 'https' && !local) {
    throw badRequest('Las llaves de acceso necesitan una conexión segura (https).', 'passkey_host');
  }
  // URL quita el puerto por defecto, como hace el navegador con su origen.
  return { rpId, origin: new URL(`${req.protocol}://${req.host}`).origin };
}

/**
 * Si en el nombre por el que llega la petición se pueden registrar llaves
 * (los mismos criterios que origenWebauthn). La interfaz solo ofrece añadir
 * una donde va a funcionar.
 */
export function altaPosibleAqui(req: FastifyRequest): boolean {
  try {
    origenWebauthn(req);
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------- Desafíos -------------------------------- */

type Proposito = 'panel-acceso' | 'panel-registro' | 'buzon-acceso' | 'buzon-registro';

function guardarDesafio(proposito: Proposito, sujeto: string | null, origen: OrigenWebauthn, desafio: string): string {
  const t = now();
  db.prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?').run(t);
  const id = randomId('dsf');
  db.prepare(
    `INSERT INTO webauthn_challenges (id, challenge, purpose, subject, rp_id, origin, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, desafio, proposito, sujeto, origen.rpId, origen.origin, t + DESAFIO_MS);
  return id;
}

/**
 * Lee y borra el desafío (un solo uso, también si la comprobación falla). Debe
 * ser del mismo propósito, del mismo nombre y, para registrar, de la misma
 * persona que lo pidió.
 */
function consumirDesafio(id: string, proposito: Proposito, origen: OrigenWebauthn, sujeto: string | null): string {
  const fila = db
    .prepare('SELECT challenge, purpose, subject, rp_id, origin, expires_at FROM webauthn_challenges WHERE id = ?')
    .get(id) as
    | { challenge: string; purpose: string; subject: string | null; rp_id: string; origin: string; expires_at: number }
    | undefined;
  if (fila) db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(id);
  if (
    !fila ||
    fila.expires_at <= now() ||
    fila.purpose !== proposito ||
    fila.rp_id !== origen.rpId ||
    fila.origin !== origen.origin ||
    fila.subject !== sujeto
  ) {
    throw desafioCaducado();
  }
  return fila.challenge;
}

/* ------------------------------ Límite de fallos -------------------------- */

function claveFallos(req: FastifyRequest): string {
  return `llave:${claveIp(req.ip || '')}`;
}

/**
 * Comparte la tabla de intentos del inicio de sesión, con su propia clave y
 * ventana. Exportada para el alta desde el webmail (portal.ts), donde cuentan
 * los códigos que no valen.
 */
export function comprobarLimiteLlaves(req: FastifyRequest): void {
  const desde = now() - VENTANA_FALLOS_MS;
  db.prepare("DELETE FROM login_attempts WHERE ip LIKE 'llave:%' AND attempted_at < ?").run(desde);
  const fallos = (
    db
      .prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND attempted_at >= ?')
      .get(claveFallos(req), desde) as { c: number }
  ).c;
  if (fallos >= MAX_FALLOS_IP) {
    throw tooMany('Se han producido demasiados intentos de acceso. Es necesario esperar unos minutos antes de volver a intentarlo.');
  }
}

export function registrarFalloLlave(req: FastifyRequest): void {
  db.prepare('INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)').run(claveFallos(req), now());
}

/* -------------------------------- Registro -------------------------------- */

export interface Persona {
  id: string;
  /** Lo que el gestor enseña al elegir la llave: la dirección de correo. */
  nombreUsuario: string;
  nombreVisible: string;
}

export const respuestaSchema = z.object({ id: z.string().min(1).max(1024) }).passthrough();

export const registroSchema = z.object({
  desafio: z.string().min(1).max(64),
  respuesta: respuestaSchema,
  nombre: z.string().trim().max(60, 'El nombre no puede superar los 60 caracteres.').optional(),
});

export const accesoSchema = z.object({
  desafio: z.string().min(1).max(64),
  respuesta: respuestaSchema,
});

export const nombreLlaveSchema = z.object({
  nombre: z
    .string()
    .trim()
    .min(1, 'La llave de acceso necesita un nombre.')
    .max(60, 'El nombre no puede superar los 60 caracteres.'),
});

function llavesDe(tipo: Propietario, ownerId: string): FilaLlave[] {
  return db
    .prepare(`${seleccionLlaves(tipo)} WHERE ${COLUMNA[tipo]} = ? ORDER BY created_at ASC`)
    .all(ownerId) as FilaLlave[];
}

export async function opcionesRegistro(
  tipo: Propietario,
  persona: Persona,
  req: FastifyRequest,
): Promise<{ desafio: string; opciones: unknown }> {
  const origen = origenWebauthn(req);
  const existentes = llavesDe(tipo, persona.id);
  if (existentes.length >= MAX_LLAVES) throw limiteDeLlaves();
  const opciones = await generateRegistrationOptions({
    rpName: getInstanceSettings().brandName || 'Mailway',
    rpID: origen.rpId,
    userName: persona.nombreUsuario,
    userDisplayName: persona.nombreVisible || persona.nombreUsuario,
    // El id de usuario es opaco para el gestor; con el de la fila, volver a
    // registrar en el mismo gestor sustituye la llave en vez de duplicarla.
    userID: new TextEncoder().encode(persona.id),
    attestationType: 'none',
    // Las del mismo nombre: el gestor avisa en lugar de crear una segunda.
    excludeCredentials: existentes
      .filter((l) => l.rp_id === origen.rpId)
      .map((l) => ({ id: l.credential_id, transports: transportesDe(l) })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    timeout: DESAFIO_MS,
  });
  const desafio = guardarDesafio(tipo === 'panel' ? 'panel-registro' : 'buzon-registro', persona.id, origen, opciones.challenge);
  return { desafio, opciones };
}

export async function registrarLlave(
  tipo: Propietario,
  ownerId: string,
  cuerpo: z.infer<typeof registroSchema>,
  req: FastifyRequest,
): Promise<Llave> {
  const origen = origenWebauthn(req);
  const esperado = consumirDesafio(cuerpo.desafio, tipo === 'panel' ? 'panel-registro' : 'buzon-registro', origen, ownerId);
  let verificado: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verificado = await verifyRegistrationResponse({
      response: cuerpo.respuesta as unknown as RegistrationResponseJSON,
      expectedChallenge: esperado,
      expectedOrigin: origen.origin,
      expectedRPID: origen.rpId,
      requireUserVerification: true,
    });
  } catch {
    throw llaveNoValida();
  }
  if (!verificado.verified) throw llaveNoValida();
  const info = verificado.registrationInfo;
  if (llavesDe(tipo, ownerId).length >= MAX_LLAVES) {
    throw limiteDeLlaves();
  }
  const ya = db
    .prepare('SELECT 1 FROM user_passkeys WHERE rp_id = ? AND credential_id = ? UNION ALL SELECT 1 FROM mailbox_passkeys WHERE rp_id = ? AND credential_id = ?')
    .get(origen.rpId, info.credential.id, origen.rpId, info.credential.id);
  if (ya) throw conflict('Esta llave de acceso ya está añadida.', 'passkey_exists');
  const proveedor = proveedorDeAaguid(info.aaguid);
  const nombre = cuerpo.nombre || proveedor || 'Llave de acceso';
  const id = randomId('psk');
  db.prepare(
    `INSERT INTO ${TABLA[tipo]} (id, ${COLUMNA[tipo]}, credential_id, rp_id, public_key, counter, transports,
                                 aaguid, backed_up, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    ownerId,
    info.credential.id,
    origen.rpId,
    Buffer.from(info.credential.publicKey),
    info.credential.counter,
    info.credential.transports ? JSON.stringify(info.credential.transports) : null,
    info.aaguid,
    info.credentialBackedUp ? 1 : 0,
    nombre,
    now(),
  );
  return aLlave(db.prepare(`${seleccionLlaves(tipo)} WHERE id = ?`).get(id) as FilaLlave);
}

/* --------------------------------- Acceso --------------------------------- */

export async function opcionesAcceso(tipo: Propietario, req: FastifyRequest): Promise<{ desafio: string; opciones: unknown }> {
  const origen = origenWebauthn(req, 'acceso');
  comprobarLimiteLlaves(req);
  // Sin lista de llaves: el gestor ofrece las suyas de este nombre (llaves
  // «descubribles») y no se revela qué cuentas existen.
  const opciones = await generateAuthenticationOptions({
    rpID: origen.rpId,
    userVerification: 'required',
    timeout: DESAFIO_MS,
  });
  const desafio = guardarDesafio(tipo === 'panel' ? 'panel-acceso' : 'buzon-acceso', null, origen, opciones.challenge);
  return { desafio, opciones };
}

/** Comprueba la llave y devuelve su propietario. Cada fallo cuenta para el límite por IP. */
export async function comprobarAcceso(
  tipo: Propietario,
  cuerpo: z.infer<typeof accesoSchema>,
  req: FastifyRequest,
): Promise<{ ownerId: string; llaveId: string }> {
  const origen = origenWebauthn(req, 'acceso');
  comprobarLimiteLlaves(req);
  const esperado = consumirDesafio(cuerpo.desafio, tipo === 'panel' ? 'panel-acceso' : 'buzon-acceso', origen, null);
  const fila = db
    .prepare(`${seleccionLlaves(tipo)} WHERE rp_id = ? AND credential_id = ?`)
    .get(origen.rpId, cuerpo.respuesta.id) as FilaLlave | undefined;
  if (!fila) {
    registrarFalloLlave(req);
    const otra = tipo === 'panel' ? 'buzon' : 'panel';
    const deLaOtra = db
      .prepare(`SELECT 1 FROM ${TABLA[otra]} WHERE rp_id = ? AND credential_id = ?`)
      .get(origen.rpId, cuerpo.respuesta.id);
    throw llaveDesconocida(tipo, Boolean(deLaOtra));
  }
  let verificado: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verificado = await verifyAuthenticationResponse({
      response: cuerpo.respuesta as unknown as AuthenticationResponseJSON,
      expectedChallenge: esperado,
      expectedOrigin: origen.origin,
      expectedRPID: origen.rpId,
      credential: {
        id: fila.credential_id,
        publicKey: new Uint8Array(fila.public_key),
        counter: fila.counter,
        transports: transportesDe(fila) as never,
      },
      requireUserVerification: true,
    });
  } catch {
    registrarFalloLlave(req);
    throw llaveNoValida();
  }
  if (!verificado.verified) {
    registrarFalloLlave(req);
    throw llaveNoValida();
  }
  db.prepare(`UPDATE ${TABLA[tipo]} SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?`).run(
    verificado.authenticationInfo.newCounter,
    verificado.authenticationInfo.credentialBackedUp ? 1 : 0,
    now(),
    fila.id,
  );
  return { ownerId: fila.owner_id, llaveId: fila.id };
}

/* -------------------------------- Gestión --------------------------------- */

export function listarLlaves(tipo: Propietario, ownerId: string): Llave[] {
  return llavesDe(tipo, ownerId).map(aLlave);
}

function llaveDe(tipo: Propietario, ownerId: string, id: string): FilaLlave {
  const fila = db
    .prepare(`${seleccionLlaves(tipo)} WHERE id = ? AND ${COLUMNA[tipo]} = ?`)
    .get(id, ownerId) as FilaLlave | undefined;
  if (!fila) throw notFound('Llave de acceso no encontrada.');
  return fila;
}

export function renombrarLlave(tipo: Propietario, ownerId: string, id: string, nombre: string): Llave {
  llaveDe(tipo, ownerId, id);
  db.prepare(`UPDATE ${TABLA[tipo]} SET name = ? WHERE id = ?`).run(nombre, id);
  return aLlave(llaveDe(tipo, ownerId, id));
}

export function borrarLlave(tipo: Propietario, ownerId: string, id: string): Llave {
  const fila = llaveDe(tipo, ownerId, id);
  // Lo que se abrió con ella deja de valer con ella.
  if (tipo === 'buzon') retirarSesionesWebmail(ownerId, { llaveId: id });
  db.prepare(`DELETE FROM ${TABLA[tipo]} WHERE id = ?`).run(id);
  return aLlave(fila);
}

/**
 * Retira todas las llaves de un usuario del panel o de un buzón. Lo llaman
 * los restablecimientos que hace otra persona o un enlace (la administración,
 * el cliente, el enlace para restablecer, la invitación aceptada por un
 * usuario que ya existía, el reinicio de un buzón): quien robó la contraseña
 * pudo registrarse una llave, y la llave sobrevivía al cambio de contraseña.
 * El titular que cambia su propia contraseña con sesión decide si las cierra.
 *
 * Con un buzón, también se cierran las sesiones del webmail abiertas con
 * llave y los enlaces para añadir una desde el webmail. Devuelve cuántas
 * llaves se han retirado.
 */
export function retirarLlaves(tipo: Propietario, ownerId: string): number {
  if (tipo === 'buzon') {
    retirarSesionesWebmail(ownerId);
    anularAltasWebmail(ownerId);
  }
  return db.prepare(`DELETE FROM ${TABLA[tipo]} WHERE ${COLUMNA[tipo]} = ?`).run(ownerId).changes;
}

/* ----------------------------- Webmail con llave --------------------------- */

interface BuzonWebmail {
  id: string;
  clientId: string;
  domain: string;
  email: string;
  activo: boolean;
}

function buzonWebmail(mailboxId: string): BuzonWebmail | null {
  const fila = db
    .prepare(
      `SELECT m.id, m.local_part, m.status, d.domain, d.client_id, c.suspended
       FROM mailboxes m JOIN domains d ON d.id = m.domain_id JOIN clients c ON c.id = d.client_id
       WHERE m.id = ?`,
    )
    .get(mailboxId) as
    | { id: string; local_part: string; status: string; domain: string; client_id: string; suspended: number }
    | undefined;
  if (!fila) return null;
  return {
    id: fila.id,
    clientId: fila.client_id,
    domain: fila.domain,
    email: `${fila.local_part}@${fila.domain}`,
    activo: fila.status !== 'suspended' && fila.suspended !== 1,
  };
}

/** Panel de marca blanca activo del cliente, o el de la instancia. */
function portalDelCliente(clientId: string | null): string | null {
  if (clientId) {
    const fila = db
      .prepare(
        `SELECT hostname FROM client_domains
         WHERE client_id = ? AND kind = 'panel' AND status = 'active'
         ORDER BY is_primary DESC, activated_at ASC, created_at ASC LIMIT 1`,
      )
      .get(clientId) as { hostname: string } | undefined;
    if (fila) return `https://${fila.hostname.toLowerCase()}`;
  }
  const instancia = getInstanceSettings().panelUrl.replace(/\/+$/, '');
  return instancia || null;
}

/** Webmail propios activos de un cliente (sus nombres de tipo «webmail»), vaya cada uno a Roundcube o a Bulwark. */
function webmailsPropiosDelCliente(clientId: string): string[] {
  return (
    db
      .prepare("SELECT hostname FROM client_domains WHERE client_id = ? AND kind = 'webmail' AND status = 'active'")
      .all(clientId) as { hostname: string }[]
  ).map((f) => f.hostname.toLowerCase());
}

/**
 * Webmail propios de un cliente que sirve ahora `correoWeb`: todos los suyos
 * si es el que usa de verdad (motorCorreoWebEnServicio, lo mismo que decide
 * adónde los manda Traefik) y ninguno si no. Así Roundcube dentro de Bulwark
 * (en /roundcube/ del mismo nombre) no ofrece la llave: su vuelta sería la de
 * Bulwark.
 */
function webmailsDelCliente(clientId: string, correoWeb: MotorCorreoWeb): string[] {
  return motorCorreoWebEnServicio(clientId) === correoWeb ? webmailsPropiosDelCliente(clientId) : [];
}

/**
 * «Mi buzón» al que el webmail de este nombre manda a entrar con llave, o
 * null si el nombre no es un webmail de `correoWeb` de esta instancia. El de
 * un cliente lleva a su panel de marca blanca (si lo tiene); el general, al de
 * la instancia. El general es Roundcube y, con Bulwark en servicio, también el
 * acceso único de la pasarela, que pregunta con «bulwark»: a cuál va cada
 * titular se decide al volver (abrirSesionWebmail).
 */
export function portalParaWebmail(host: string, correoWeb: MotorCorreoWeb = 'roundcube'): string | null {
  const nombre = host.trim().toLowerCase();
  if (!nombre) return null;
  const fila = db
    .prepare("SELECT client_id FROM client_domains WHERE hostname = ? AND kind = 'webmail' AND status = 'active'")
    .get(nombre) as { client_id: string } | undefined;
  if (fila) return webmailsDelCliente(fila.client_id, correoWeb).includes(nombre) ? portalDelCliente(fila.client_id) : null;
  if (nombre === hostDe(getInstanceSettings().webmailUrl) && (correoWeb === 'roundcube' || bulwarkEnServicio())) {
    return portalDelCliente(null);
  }
  return null;
}

/**
 * Webmail de `correoWeb` por los que puede entrar el titular: los de su
 * cliente y el general (con «bulwark», si está en servicio: es el acceso
 * único). Nunca los de otro cliente.
 */
function webmailsDelTitular(buzon: BuzonWebmail, correoWeb: MotorCorreoWeb = 'roundcube'): Set<string> {
  const hosts = new Set(webmailsDelCliente(buzon.clientId, correoWeb));
  const general = hostDe(getInstanceSettings().webmailUrl);
  if (general && (correoWeb === 'roundcube' || bulwarkEnServicio())) hosts.add(general);
  return hosts;
}

/** ¿Es `host` un webmail propio del cliente servido ahora por Bulwark? */
function esWebmailBulwark(clientId: string, host: string): boolean {
  return webmailsDelCliente(clientId, 'bulwark').includes(host.toLowerCase());
}

/**
 * Origen de «Mi buzón» desde el que su webmail ofrece entrar con llave (las
 * llaves registradas en otro nombre no sirven allí), o null si el titular no
 * tiene webmail. Con webmail propios, Roundcube o Bulwark, el «Mi buzón» de
 * su cliente; si no, el de la instancia (el webmail general).
 */
export function portalCorreoWebDe(mailboxId: string): string | null {
  const buzon = buzonWebmail(mailboxId);
  if (!buzon) return null;
  if (webmailsPropiosDelCliente(buzon.clientId).length > 0) return portalDelCliente(buzon.clientId);
  return getInstanceSettings().webmailUrl ? portalDelCliente(null) : null;
}

/**
 * Abre una sesión del webmail para el titular que acaba de comprobar su llave:
 * crea la contraseña de aplicación temporal en el motor y devuelve la URL de
 * vuelta al webmail con el código de un solo uso. Null si ese webmail no es
 * suyo o no es de `correoWeb` (el titular entra igualmente en «Mi buzón»).
 */
export async function abrirSesionWebmail(
  mailboxId: string,
  llaveId: string,
  destino: string,
  estado: string,
  correoWeb: MotorCorreoWeb = 'roundcube',
): Promise<string | null> {
  const host = destino.trim().toLowerCase();
  const buzon = buzonWebmail(mailboxId);
  // El estado vuelve en la URL: solo el formato que genera el webmail.
  if (!ESTADO_RE.test(estado)) return null;
  if (!buzon || !buzon.activo || !webmailsDelTitular(buzon, correoWeb).has(host)) return null;
  exigirSinMantenimiento();
  // Las más antiguas por encima del máximo se cierran: cada una es una
  // contraseña viva en el motor.
  const abiertas = db
    .prepare(
      `SELECT id FROM webmail_passkey_sessions
       WHERE mailbox_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`,
    )
    .all(mailboxId, now()) as { id: string }[];
  for (const s of abiertas.slice(MAX_SESIONES_WEBMAIL - 1)) {
    db.prepare('UPDATE webmail_passkey_sessions SET revoked_at = ? WHERE id = ?').run(now(), s.id);
  }
  const engine = getEngine();
  const login = loginParaMotor(mailboxId);
  const etiqueta = `mw-webmail-llave-${crypto.randomBytes(4).toString('hex')}`;
  const { secret, ref } = await engine.addAppPassword(login, etiqueta, crypto.randomBytes(24).toString('base64url'));
  const api = await engine.detectApi().catch(() => null);
  const codigo = crypto.randomBytes(32).toString('base64url');
  const t = now();
  const id = randomId('wml');
  try {
    db.prepare(
      `INSERT INTO webmail_passkey_sessions (id, mailbox_id, passkey_id, code_hash, code_expires_at, login,
                                             engine_ref, engine_api, secret_enc, secret_hash, webmail_host,
                                             created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      mailboxId,
      llaveId,
      hashToken(codigo),
      t + CODIGO_WEBMAIL_MS,
      login,
      ref,
      api,
      encryptSecret(secret),
      // El secreto se borra al canjearlo; el hash queda para reconocerlo (ver
      // esContrasenaDeSesionWebmail).
      hashToken(secret),
      host,
      t,
      t + SESION_WEBMAIL_MS,
    );
  } catch (err) {
    await engine.removeAppPassword(login, ref).catch(() => undefined);
    throw err;
  }
  void retirarSesionesWebmailPendientes().catch(() => undefined);
  // El estado vuelve tal cual: el webmail lo guardó antes de mandar aquí al
  // titular y solo canjea el código si coincide (sin él, un enlace preparado
  // por otro haría entrar a la víctima en el buzón de quien lo preparó).
  // Código y estado son base64url: codificarlos no los cambia.
  const c = encodeURIComponent(codigo);
  const e = encodeURIComponent(estado);
  if (correoWeb === 'bulwark') {
    // La pasarela de Bulwark (deploy/bulwark/nginx/mailway.js) atiende esta
    // ruta delante de Bulwark: comprueba el estado y canjea el código.
    // Por el acceso único también llega el titular con Roundcube: la pasarela
    // lo lleva a /roundcube/, donde lo canjea su complemento.
    const roundcube = motorCorreoWebEnServicio(buzon.clientId) === 'bulwark' ? '' : '&correo=roundcube';
    return `https://${host}/_mailway/llave?codigo=${c}&estado=${e}${roundcube}`;
  }
  return `https://${host}/?_task=login&_action=plugin.mailway_llave&_codigo=${c}&_estado=${e}`;
}

interface FilaSesionWebmail {
  id: string;
  mailbox_id: string;
  login: string;
  engine_ref: string;
  engine_api: string | null;
  secret_enc: string | null;
  code_expires_at: number | null;
  expires_at: number;
  exchanged_at: number | null;
  revoked_at: number | null;
  webmail_host: string;
}

function codigoNoValido(): HttpError {
  return new HttpError(404, 'El código para acceder a tu correo no es válido o ha caducado. Vuelve a intentarlo.', 'passkey_code_invalid');
}

/**
 * Entrega (una vez) el usuario y la contraseña temporal a cambio del código.
 * Con `host` (la pasarela de Bulwark lo manda; Roundcube, no), el código solo
 * vale en el webmail para el que se abrió la sesión: en otro es como si no
 * existiera, y sigue sin gastar.
 */
export function canjearCodigo(
  codigo: string,
  recordar = false,
  host?: string,
): { usuario: string; contrasena: string; sesion: string; expira: number; mailboxId: string; webmailHost: string } {
  if (!CODIGO_RE.test(codigo)) throw codigoNoValido();
  const fila = db
    .prepare('SELECT * FROM webmail_passkey_sessions WHERE code_hash = ?')
    .get(hashToken(codigo)) as FilaSesionWebmail | undefined;
  if (!fila || fila.exchanged_at || fila.revoked_at || !fila.secret_enc || (fila.code_expires_at ?? 0) <= now()) {
    throw codigoNoValido();
  }
  // Antes de gastarlo: un código que llega por otro nombre no se consume, así
  // que quien lo intercepte y lo pruebe allí no deja al titular sin entrar.
  if (host !== undefined && host.trim().toLowerCase() !== fila.webmail_host.toLowerCase()) throw codigoNoValido();
  const buzon = buzonWebmail(fila.mailbox_id);
  if (!buzon?.activo) throw codigoNoValido();
  // El secreto sale una sola vez y se borra: la base no guarda una contraseña
  // del buzón recuperable más tiempo del imprescindible.
  // «Recordarme» alarga la vida solo aquí: el código es de un solo uso y va
  // ligado al estado del navegador en el webmail, así que solo ese webmail
  // puede pedirlo.
  const t = now();
  const expira = recordar ? t + SESION_WEBMAIL_RECORDAR_MS : fila.expires_at;
  db.prepare('UPDATE webmail_passkey_sessions SET exchanged_at = ?, expires_at = ?, secret_enc = NULL, code_hash = NULL WHERE id = ?').run(
    t,
    expira,
    fila.id,
  );
  return {
    usuario: fila.login,
    contrasena: decryptSecret(fila.secret_enc),
    sesion: fila.id,
    expira,
    mailboxId: fila.mailbox_id,
    webmailHost: fila.webmail_host,
  };
}

/**
 * Marca para retirar las sesiones del webmail abiertas con llave de un buzón
 * (todas, o las de una llave) y las retira del motor en segundo plano. Lo
 * llaman el cambio de contraseña, el borrado de una llave y la salida.
 */
export function retirarSesionesWebmail(mailboxId: string, opciones: { llaveId?: string; sesionId?: string } = {}): void {
  const condiciones = ['mailbox_id = ?', 'revoked_at IS NULL'];
  const valores: unknown[] = [mailboxId];
  if (opciones.llaveId) {
    condiciones.push('passkey_id = ?');
    valores.push(opciones.llaveId);
  }
  if (opciones.sesionId) {
    condiciones.push('id = ?');
    valores.push(opciones.sesionId);
  }
  const r = db
    .prepare(`UPDATE webmail_passkey_sessions SET revoked_at = ?, secret_enc = NULL, code_hash = NULL WHERE ${condiciones.join(' AND ')}`)
    .run(now(), ...valores);
  if (r.changes > 0) void retirarSesionesWebmailPendientes().catch(() => undefined);
}

let retirando: Promise<void> | null = null;

/**
 * Quita del motor las contraseñas temporales que ya no deben valer: las
 * cerradas, las caducadas y las de un código que nadie canjeó. Lo llama el
 * vigilante en cada vuelta (reintenta lo que falló con el motor caído) y las
 * acciones que cierran sesiones. Nunca dos a la vez.
 */
export function retirarSesionesWebmailPendientes(): Promise<void> {
  if (retirando) return retirando;
  retirando = (async () => {
    const t = now();
    // Un buzón (o su cliente) suspendido no entra: lo que tuviera abierto con
    // llave se cierra y no vuelve a valer si se reactiva.
    db.prepare(
      `UPDATE webmail_passkey_sessions SET revoked_at = ?, secret_enc = NULL, code_hash = NULL
       WHERE revoked_at IS NULL AND mailbox_id IN (
         SELECT m.id FROM mailboxes m JOIN domains d ON d.id = m.domain_id JOIN clients c ON c.id = d.client_id
         WHERE m.status = 'suspended' OR c.suspended = 1)`,
    ).run(t);
    // Lo mismo con los códigos para añadir una llave desde el webmail.
    purgarAltasWebmail();
    const filas = db
      .prepare(
        `SELECT * FROM webmail_passkey_sessions
         WHERE engine_removed_at IS NULL
           AND (revoked_at IS NOT NULL OR expires_at <= ? OR (exchanged_at IS NULL AND code_expires_at <= ?))`,
      )
      .all(t, t) as FilaSesionWebmail[];
    if (filas.length > 0) {
      const engine = getEngine();
      const actual = await engine.detectApi();
      for (const fila of filas) {
        // Creada con otra versión del motor: allí ya no existe.
        if (!esDeOtroMotor(fila.engine_api, actual)) {
          let login: string;
          try {
            login = loginParaMotor(fila.mailbox_id);
          } catch {
            // Buzón a medio cambiar de usuario: la siguiente vuelta.
            continue;
          }
          try {
            await engine.removeAppPassword(login, fila.engine_ref);
          } catch (err) {
            // Ya no estaba (buzón recreado, motor reinstalado): retirada igual.
            if (!(err instanceof HttpError && err.code === 'engine_not_found')) continue;
          }
        }
        db.prepare(
          'UPDATE webmail_passkey_sessions SET engine_removed_at = ?, revoked_at = COALESCE(revoked_at, ?), secret_enc = NULL, code_hash = NULL WHERE id = ?',
        ).run(now(), now(), fila.id);
      }
    }
    db.prepare('DELETE FROM webmail_passkey_sessions WHERE engine_removed_at IS NOT NULL AND engine_removed_at < ?').run(
      t - RETENCION_SESIONES_MS,
    );
  })().finally(() => {
    retirando = null;
  });
  return retirando;
}

/* ------------------ Alta de una llave desde el webmail -------------------- */

/*
 * Quien ya está dentro de Roundcube (entró con su contraseña) añade una llave
 * sin volver a escribirla: Roundcube presenta al panel la contraseña de la
 * sesión, que se comprueba en local y con el límite de fallos por buzón de
 * /api/webmail/password (las rutas están en portal.ts, junto a ese límite), y
 * recibe un enlace a «Mi buzón» con un código de un solo uso en el fragmento
 * (#): no llega a los registros de Traefik ni a ningún Referer.
 *
 * El código es la credencial de esa página (no hay sesión de «Mi buzón»): se
 * guarda solo su hash, vale 10 minutos y para una sola llave, y solo en el
 * «Mi buzón» donde ese webmail busca las llaves al entrar (una llave queda
 * ligada al nombre en el que se registra). Deja de valer si el buzón se
 * suspende (también al reactivarlo) o se borra, o si cambia su contraseña.
 */

/** Lo que tiene el titular para ir de su correo a «Mi buzón» y añadir la llave. */
const ALTA_WEBMAIL_MS = 10 * 60_000;

export interface AltaWebmail {
  id: string;
  mailboxId: string;
  /** Webmail desde el que se pidió: allí vuelve el titular al terminar. */
  webmailHost: string;
  /** Nombre de «Mi buzón» en el que vale el código (y se registra la llave). */
  portalHost: string;
}

/**
 * Origen https de «Mi buzón» donde el titular añade, desde el webmail `host`,
 * una llave que le sirva para entrar en ese mismo webmail, o null si desde ahí
 * no se puede: buzón inexistente o suspendido, titular de un cliente con
 * Bulwark (allí «Llaves de acceso» lleva a «Mi buzón», que tiene su acceso),
 * un nombre que no es uno de sus webmail Roundcube (los de su cliente o el
 * general, como en abrirSesionWebmail) o un «Mi buzón» sin https, donde
 * WebAuthn no funciona.
 */
export function portalAltaDesdeWebmail(mailboxId: string, host: string): string | null {
  const buzon = buzonWebmail(mailboxId);
  if (!buzon?.activo || motorCorreoWebEnServicio(buzon.clientId) === 'bulwark') return null;
  const nombre = host.trim().toLowerCase();
  if (!webmailsDelTitular(buzon).has(nombre)) return null;
  // El «Mi buzón» al que ese webmail manda a entrar con llave: el del cliente
  // desde su webmail propio y el de la instancia desde el general.
  const portal = portalParaWebmail(nombre);
  return portal && portal.startsWith('https://') && hostDe(portal) ? portal : null;
}

/** ¿Tiene ya el buzón alguna llave registrada en el nombre de ese «Mi buzón»? */
export function tieneLlaveEnPortal(mailboxId: string, portal: string): boolean {
  return Boolean(
    db.prepare('SELECT 1 FROM mailbox_passkeys WHERE mailbox_id = ? AND rp_id = ? LIMIT 1').get(mailboxId, hostDe(portal)),
  );
}

/** 409 passkey_limit si el buzón ya tiene el máximo de llaves: el enlace no serviría. */
export function exigirHuecoParaLlave(mailboxId: string): void {
  if (llavesDe('buzon', mailboxId).length >= MAX_LLAVES) throw limiteDeLlaves();
}

/**
 * Limpieza oportunista: los códigos caducados y los de buzones suspendidos
 * (así no vuelven a valer si se reactiva el buzón antes de que caduquen).
 */
function purgarAltasWebmail(): void {
  db.prepare(
    `DELETE FROM webmail_passkey_enrolments
     WHERE expires_at <= ? OR mailbox_id IN (
       SELECT m.id FROM mailboxes m JOIN domains d ON d.id = m.domain_id JOIN clients c ON c.id = d.client_id
       WHERE m.status = 'suspended' OR c.suspended = 1)`,
  ).run(now());
}

/** Crea el código y devuelve la URL de «Mi buzón» que lo lleva en el fragmento. */
export function crearAltaWebmail(mailboxId: string, webmailHost: string, portal: string): string {
  purgarAltasWebmail();
  const codigo = crypto.randomBytes(32).toString('base64url');
  const t = now();
  db.prepare(
    `INSERT INTO webmail_passkey_enrolments (id, mailbox_id, code_hash, webmail_host, portal_host, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomId('alw'), mailboxId, hashToken(codigo), webmailHost, hostDe(portal), t, t + ALTA_WEBMAIL_MS);
  return `${portal}/mi-buzon/anadir-llave#codigo=${codigo}`;
}

/** El alta de este código si sigue pendiente (sin usar ni caducar y con el buzón activo), o null. */
export function altaWebmailPendiente(codigo: string): AltaWebmail | null {
  if (!CODIGO_RE.test(codigo)) return null;
  purgarAltasWebmail();
  const fila = db
    .prepare(
      `SELECT id, mailbox_id, webmail_host, portal_host FROM webmail_passkey_enrolments
       WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`,
    )
    .get(hashToken(codigo), now()) as
    | { id: string; mailbox_id: string; webmail_host: string; portal_host: string }
    | undefined;
  if (!fila) return null;
  return { id: fila.id, mailboxId: fila.mailbox_id, webmailHost: fila.webmail_host, portalHost: fila.portal_host };
}

/** Gasta el código (una sola llave por código). */
export function marcarAltaWebmailUsada(id: string): void {
  db.prepare('UPDATE webmail_passkey_enrolments SET used_at = ? WHERE id = ? AND used_at IS NULL').run(now(), id);
}

/** Anula los códigos pendientes del buzón: los pidió alguien con la contraseña anterior. */
export function anularAltasWebmail(mailboxId: string): void {
  db.prepare('DELETE FROM webmail_passkey_enrolments WHERE mailbox_id = ?').run(mailboxId);
}

/**
 * ¿Es la contraseña temporal de una sesión del webmail abierta con llave?
 * Roundcube la presenta como la de la sesión; no es la principal, pero
 * tampoco un fallo: el titular no la conoce ni la ha tecleado.
 */
export function esContrasenaDeSesionWebmail(mailboxId: string, password: string): boolean {
  return Boolean(
    db
      .prepare('SELECT 1 FROM webmail_passkey_sessions WHERE mailbox_id = ? AND secret_hash = ? LIMIT 1')
      .get(mailboxId, hashToken(password)),
  );
}

/* --------------------------------- Rutas ---------------------------------- */

interface FilaUsuario {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'client';
  client_id: string | null;
  disabled: number;
}

function aUsuario(fila: FilaUsuario): AuthedUser {
  return { id: fila.id, email: fila.email, name: fila.name, role: fila.role, clientId: fila.client_id };
}

const codigoSchema = z.object({
  codigo: z.string().min(1).max(128),
  recordar: z.boolean().optional(),
  /** Nombre del webmail que canjea (la pasarela de Bulwark): debe ser aquel para el que se abrió la sesión. */
  host: z.string().max(253).optional(),
});
/** Qué webmail pregunta: sin `webmail`, Roundcube (complemento mailway_llave); con `bulwark`, su pasarela. */
const portalWebmailSchema = z.object({
  host: z.string().min(1).max(253),
  webmail: z.enum(['roundcube', 'bulwark']).optional(),
});
const salirSchema = z.object({ sesion: z.string().min(1).max(64) });

/** Rutas /api/webmail/*: el secreto compartido con Roundcube y la pasarela de Bulwark (X-Mailway-Token). */
export function exigirTokenWebmail(req: FastifyRequest): void {
  // Sin secreto compartido las rutas no existen, como las demás del webmail.
  if (!config.webmailToken) throw notFound('Ruta no encontrada.');
  if (!tokenWebmailValido(req.headers['x-mailway-token'])) {
    throw unauthorized('El token del webmail no es válido.', 'webmail_token_invalid');
  }
}

/**
 * Rutas del panel (usuarios del panel) y del webmail (Roundcube y Bulwark).
 * Las de «Mi buzón» están en portal.ts, junto a su sesión, y también las del
 * alta desde Roundcube, que comprueban la contraseña del buzón con su límite
 * de fallos.
 */
export function registerLlavesRoutes(app: FastifyInstance): void {
  /* --------------------------- Panel: entrar ----------------------------- */

  app.post('/api/auth/llave/opciones', async (req) => {
    z.object({}).parse(req.body ?? {});
    return opcionesAcceso('panel', req);
  });

  app.post('/api/auth/llave/entrar', async (req, reply) => {
    const cuerpo = accesoSchema.parse(req.body);
    const { ownerId, llaveId } = await comprobarAcceso('panel', cuerpo, req);
    const fila = db.prepare('SELECT * FROM users WHERE id = ?').get(ownerId) as FilaUsuario | undefined;
    if (!fila || fila.disabled) {
      registrarFalloLlave(req);
      throw llaveNoValida();
    }
    // La llave es buena, pero a este usuario se le exige su cuenta Nubimio: una llave registrada antes no es un atajo.
    if (exigeCuentaNubimio(aUsuario(fila))) {
      anotarAccesoRechazado(req.ip || '', aUsuario(fila), 'llave');
      throw cuentaNubimioRequerida();
    }
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), fila.id);
    createSession(req, reply, fila.id);
    req.user = aUsuario(fila);
    req.authVia = { kind: 'session' };
    audit(req, 'auth.login', { email: fila.email, via: 'llave', llave: llaveId });
    return { user: aUsuario(fila) };
  });

  /* -------------------------- Panel: gestionar --------------------------- */

  /**
   * Quien accede solo con su cuenta Nubimio no añade llaves aquí: no abrirían
   * el panel. Las que tuviera de antes se pueden ver, renombrar y eliminar.
   */
  function exigirAccesoLocal(user: AuthedUser): void {
    if (exigeCuentaNubimio(user)) {
      throw sinAccesoLocal(
        `Accedes a este panel con tu cuenta ${nombreCuentaNubimio()}. Las llaves de acceso se gestionan en la cuenta, no en este panel.`,
      );
    }
  }

  app.get('/api/auth/llaves', async (req, reply) => {
    // Con un token no: quien lo robara podría añadirse una llave y entrar.
    const user = requireSession(req);
    reply.header('Cache-Control', 'no-store');
    return {
      llaves: listarLlaves('panel', user.id),
      hostActual: (req.hostname || '').toLowerCase(),
      altaAqui: altaPosibleAqui(req) && !exigeCuentaNubimio(user),
    };
  });

  app.post('/api/auth/llaves/opciones', async (req) => {
    const user = requireSession(req);
    exigirAccesoLocal(user);
    z.object({}).parse(req.body ?? {});
    return opcionesRegistro('panel', { id: user.id, nombreUsuario: user.email, nombreVisible: user.name }, req);
  });

  app.post('/api/auth/llaves', async (req) => {
    const user = requireSession(req);
    exigirAccesoLocal(user);
    const cuerpo = registroSchema.parse(req.body);
    const llave = await registrarLlave('panel', user.id, cuerpo, req);
    audit(req, 'auth.passkey_added', { llave: llave.id, nombre: llave.nombre, host: llave.host }, user.clientId);
    return { llave };
  });

  app.patch('/api/auth/llaves/:id', async (req) => {
    const user = requireSession(req);
    const { id } = req.params as { id: string };
    const { nombre } = nombreLlaveSchema.parse(req.body);
    return { llave: renombrarLlave('panel', user.id, id, nombre) };
  });

  app.delete('/api/auth/llaves/:id', async (req) => {
    const user = requireSession(req);
    const { id } = req.params as { id: string };
    const llave = borrarLlave('panel', user.id, id);
    audit(req, 'auth.passkey_removed', { llave: llave.id, nombre: llave.nombre, host: llave.host }, user.clientId);
    return { ok: true };
  });

  /* --------------- Webmail (Roundcube y Bulwark, servidor) --------------- */

  app.get('/api/webmail/llave/portal', async (req, reply) => {
    exigirTokenWebmail(req);
    const { host, webmail } = portalWebmailSchema.parse(req.query);
    const portal = portalParaWebmail(host, webmail ?? 'roundcube');
    if (!portal) throw notFound('Este webmail no admite llaves de acceso.');
    reply.header('Cache-Control', 'no-store');
    return { portal };
  });

  app.post('/api/webmail/llave', async (req, reply) => {
    exigirTokenWebmail(req);
    const { codigo, recordar, host } = codigoSchema.parse(req.body ?? {});
    const { mailboxId, webmailHost, ...datos } = canjearCodigo(codigo, recordar === true, host);
    const buzon = buzonWebmail(mailboxId);
    if (buzon) {
      const detalle = {
        email: buzon.email,
        ...(recordar ? { recordar: true } : {}),
        ...(esWebmailBulwark(buzon.clientId, webmailHost) ? { webmail: 'bulwark' } : {}),
      };
      db.prepare(
        `INSERT INTO audit_log (user_id, client_id, action, detail, ip, created_at) VALUES (NULL, ?, ?, ?, ?, ?)`,
      ).run(buzon.clientId, 'webmail.login_passkey', JSON.stringify(detalle), req.ip || '', now());
    }
    reply.header('Cache-Control', 'no-store');
    return datos;
  });

  app.post('/api/webmail/llave/salir', async (req) => {
    exigirTokenWebmail(req);
    const { sesion } = salirSchema.parse(req.body ?? {});
    const fila = db.prepare('SELECT mailbox_id FROM webmail_passkey_sessions WHERE id = ?').get(sesion) as
      | { mailbox_id: string }
      | undefined;
    if (fila) retirarSesionesWebmail(fila.mailbox_id, { sesionId: sesion });
    return { ok: true };
  });
}
