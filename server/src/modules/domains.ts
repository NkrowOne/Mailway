import { domainToASCII, domainToUnicode } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { db, now } from '../core/db';
import { clientLockKey, withLock } from '../core/locks';
import { randomId } from '../core/crypto';
import { badRequest, conflict, HttpError, isUniqueViolation, notFound } from '../core/errors';
import { esProveedorDeCorreo } from '../core/proveedorescorreo';
import { getEngine } from '../engine';
import type { EngineDnsRecord } from '../engine/types';
import { olvidarEnAvisos, resolveAlert } from './alerts';
import { anotarBuzonEnWebmail } from './borradowebmail';
import { audit } from './audit';
import { refreshAutoconfigForDomain } from './autoconfig';
import { esIntegracionDeAdministracion, requireAdmin, requireAuth, requireClientAccess, type AuthedUser } from './auth';
import { assertWithinLimit } from './clients';
import { aplicarDnsDominio, moverReservaDominio, permiteInstancia, pideSoloCliente, reservaDeDominio } from './cloudflare';
import { checkDomainDns, type DomainDnsReport } from './deliverability';
import { errorDePruebaPrevia, pruebaPrevia } from './propiedadprevia';
import { borrarRemitenteConfiguracion } from './remitente';
import { forgetTransport } from './transactional';
import {
  categoriaDe,
  destinosMx,
  esObligatorio,
  evaluarConflicto,
  exigirMxPublico,
  generarZona,
  mxInternos,
  nombreFichero,
  registroPropiedad,
  registrosDelDominio,
  type NivelZona,
} from './zonefile';
import { lookupA, lookupAaaa, lookupMx, lookupTxt, lookupTxtRecien, type MxRecord } from '../core/dns';
import { canonicalIpv6 } from '../core/hostnames';
import { exigirSinMantenimiento } from './mantenimiento';
import { programarLimiteEnvio } from './limiteenvio';
import { sincronizarRecepcionExterna } from './recepcion';
import { sincronizarRecepcionCerrada } from './recepcioncerrada';
import { dominiosPropiosDe, eliminarDominioPropio } from './whitelabel';
import { cambioAbiertoDeDominio, loginParaMotor, nombreEnMotor } from './direcciones';
import { getInstanceSettings } from './settings';

/** Registro TXT que demuestra la propiedad del dominio sin tocar el MX. */
export interface OwnershipRecord {
  type: 'TXT';
  name: string;
  content: string;
}

export interface DomainRecord {
  id: string;
  clientId: string;
  /** Nombre en ASCII (punycode para los dominios con «ñ» o acentos). */
  domain: string;
  /** El mismo nombre en Unicode, para mostrarlo. Igual a `domain` si no es IDN. */
  domainUnicode: string;
  status: 'pending_dns' | 'active' | 'error';
  dkimSelector: string;
  dnsStatus: Partial<DomainDnsReport>;
  lastCheckedAt: number | null;
  verifiedAt: number | null;
  createdAt: number;
  /** Cuenta y zona de Cloudflare donde vive su DNS, si Mailway lo gestiona. */
  cloudflare: { accountId: string; zoneId: string } | null;
  /** Última vez que Mailway aplicó su DNS en Cloudflare. */
  dnsAppliedAt: number | null;
  /**
   * Cuándo quedó probado que el dominio es de su cliente (MX a este
   * servidor o TXT de verificación). null = pendiente: no se pueden crear
   * buzones ni alias. Una vez fijado no se borra.
   */
  ownershipVerifiedAt: number | null;
  /** Buzón que recibe el correo de las direcciones que no existen (null: se rechaza). */
  recogidaMailboxId: string | null;
  /** TXT que prueba la propiedad sin cambiar el MX. */
  ownershipRecord: OwnershipRecord;
  /**
   * El MX público apunta a otro servidor (última medición definitiva): el
   * correo del dominio se recibe en otro proveedor y lo que se envía desde
   * aquí a sus direcciones sale por ese MX (modules/recepcion.ts).
   */
  recepcionExterna: boolean;
  /**
   * Cambio de dominio abierto en el que participa (dominio.es → dominio2.es),
   * o null. `pareja` es el otro dominio del cambio; `cuentaEnPlan` es false
   * para el origen: mientras dura el cambio no cuenta en el plan.
   */
  migracion: MigracionDominio | null;
}

export interface MigracionDominio {
  id: string;
  rol: 'origen' | 'destino';
  estado: string;
  pareja: string;
  cuentaEnPlan: boolean;
}

/** Papel del dominio en su cambio de dominio abierto, para la ficha, la lista y el resumen. */
function migracionDe(domainId: string): MigracionDominio | null {
  const cambio = cambioAbiertoDeDominio(domainId);
  if (!cambio) return null;
  return {
    id: cambio.id,
    rol: cambio.rol,
    estado: cambio.estado,
    pareja: cambio.rol === 'origen' ? cambio.toDomain : cambio.fromDomain,
    cuentaEnPlan: cambio.rol !== 'origen',
  };
}

interface DomainRow {
  id: string;
  client_id: string;
  domain: string;
  status: 'pending_dns' | 'active' | 'error';
  dkim_selector: string;
  dns_status_json: string;
  last_checked_at: number | null;
  verified_at: number | null;
  recogida_mailbox_id: string | null;
  created_at: number;
  cloudflare_account_id: string | null;
  cloudflare_zone_id: string | null;
  dns_applied_at: number | null;
  owner_verified_at: number | null;
  /** Cliente del que es el valor del TXT de verificación; NULL = el valor anterior, sin cliente. */
  propiedad_ref: string | null;
  recepcion_externa: number;
}

function toDomain(row: DomainRow): DomainRecord {
  let dnsStatus: Partial<DomainDnsReport> = {};
  try {
    dnsStatus = JSON.parse(row.dns_status_json);
  } catch {
    // estado corrupto: se recalculará en la próxima verificación
  }
  return {
    id: row.id,
    clientId: row.client_id,
    domain: row.domain,
    domainUnicode: domainToUnicode(row.domain) || row.domain,
    status: row.status,
    dkimSelector: row.dkim_selector,
    dnsStatus,
    lastCheckedAt: row.last_checked_at,
    verifiedAt: row.verified_at,
    createdAt: row.created_at,
    cloudflare:
      row.cloudflare_account_id && row.cloudflare_zone_id
        ? { accountId: row.cloudflare_account_id, zoneId: row.cloudflare_zone_id }
        : null,
    dnsAppliedAt: row.dns_applied_at ?? null,
    ownershipVerifiedAt: row.owner_verified_at ?? null,
    recogidaMailboxId: row.recogida_mailbox_id ?? null,
    ownershipRecord: ownershipRecord(row.domain, row.propiedad_ref),
    recepcionExterna: row.recepcion_externa === 1,
    migracion: migracionDe(row.id),
  };
}

/* -------------------------- Propiedad del dominio ------------------------- */

/**
 * Registro TXT que demuestra la propiedad sin tocar el MX (útil para
 * preparar los buzones antes de migrar el correo de otro proveedor).
 */
export function ownershipRecord(domain: string, ref: string | null = null): OwnershipRecord {
  const r = registroPropiedad(domain, ref);
  return { type: 'TXT', name: r.name, content: r.content };
}

function sinPuntoFinal(valor: string): string {
  return valor.trim().replace(/\.$/, '').toLowerCase();
}

/** Quita comillas y espacios de un TXT para comparar solo su texto. */
function textoTxt(valor: string): string {
  return valor.replace(/"\s*"/g, '').replace(/["\s]/g, '').toLowerCase();
}

/**
 * ¿Demuestra el DNS público que el dominio es de quien lo dio de alta?
 * - Sí, si algún MX apunta a este servidor (cualquier prioridad: controlar
 *   el MX es controlar el dominio).
 * - Sí, si el TXT de verificación contiene el token.
 * - null si alguna de las dos consultas no se pudo hacer y la otra no lo
 *   prueba: un corte de red no es un «no».
 * Función pura para poder probar la regla sin red.
 */
export function evaluarPropiedad(input: {
  mx: MxRecord[] | null;
  txt: string[] | null;
  /** Nombres de este servidor de correo (el de Ajustes y el MX que propone el motor). */
  hosts: string[];
  /** Contenido esperado del TXT (`mailway-verificacion=…`). */
  esperado: string;
}): boolean | null {
  const hosts = new Set(input.hosts.map(sinPuntoFinal).filter(Boolean));
  if (input.mx?.some((r) => hosts.has(sinPuntoFinal(r.exchange)))) return true;
  const esperado = textoTxt(input.esperado);
  if (esperado && input.txt?.some((t) => textoTxt(t).includes(esperado))) return true;
  if (input.mx === null || input.txt === null) return null;
  return false;
}

/**
 * Nombres de este servidor de correo: el de Ajustes y el destino MX que
 * propone el motor. Se descartan los que caen dentro del propio dominio
 * (mail.<dominio>): quien controla el dominio controla ese nombre, así que
 * apuntar el MX ahí no demuestra nada.
 */
function hostsDelServidor(domain: string, records: EngineDnsRecord[]): string[] {
  const deAjustes = getInstanceSettings().mailHostname;
  const delMotor = records
    .filter((r) => r.type.toUpperCase() === 'MX')
    .map((r) => r.content.trim().split(/\s+/).slice(-1)[0] || '');
  const dominio = sinPuntoFinal(domain);
  return [deAjustes, ...delMotor]
    .map(sinPuntoFinal)
    .filter((h) => h && h !== dominio && !h.endsWith(`.${dominio}`));
}

/** Webmail de marca que se están preparando en segundo plano (ver marcarPropiedadComprobada). */
const webmailsEnPreparacion = new Set<Promise<unknown>>();

/**
 * Espera a que terminen los webmail de marca que se preparan en segundo plano.
 * Para las pruebas: sin esto, uno que acaba tarde (con la máquina cargada)
 * se cruza con lo que la prueba hace después.
 */
export async function esperarWebmailsEnPreparacion(): Promise<void> {
  await Promise.allSettled([...webmailsEnPreparacion]);
}

/**
 * Deja constancia de que la propiedad quedó probada. Nunca se borra: un MX
 * que se mueve después (migración, avería) no convierte el dominio en ajeno.
 */
export function marcarPropiedadComprobada(domainId: string): void {
  const r = db
    .prepare('UPDATE domains SET owner_verified_at = ? WHERE id = ? AND owner_verified_at IS NULL')
    .run(now(), domainId);
  // Recién comprobada: su webmail de marca (webmail.<dominio>) se prepara
  // solo, sin esperar a que nadie lo pida. En segundo plano: no retrasa la
  // respuesta y un fallo de Cloudflare no estropea la comprobación (el
  // vigilante lo reintenta). Importación diferida para no crear un ciclo.
  if (r.changes > 0) {
    const tarea: Promise<unknown> = import('./whitelabel')
      .then((m) => m.asegurarWebmailDeDominio(domainId))
      .catch(() => undefined)
      .finally(() => webmailsEnPreparacion.delete(tarea));
    webmailsEnPreparacion.add(tarea);
  }
}

/**
 * Sin propiedad comprobada no se crean buzones ni alias: si no, un cliente
 * podría dar de alta un dominio ajeno (gmail.com) y recibir su correo. Se
 * aplica a todos, también a la administración y a los tokens (Skyway trabaja
 * con un token de administrador en nombre de sus proyectos).
 */
export function assertDomainOwnership(domainId: string): void {
  const row = db.prepare('SELECT domain, owner_verified_at FROM domains WHERE id = ?').get(domainId) as
    | { domain: string; owner_verified_at: number | null }
    | undefined;
  if (!row) throw notFound('Dominio no encontrado.');
  if (row.owner_verified_at) return;
  throw conflict(
    `Antes de crear buzones o alias en ${domainToUnicode(row.domain) || row.domain} es necesario comprobar que el dominio es tuyo: apunta el registro MX a este servidor o añade el registro TXT de verificación que se indica en la ficha del dominio y pulsa «Verificar» en esa misma ficha.`,
    'domain_ownership_pending',
  );
}

/**
 * Asegura el dominio en el motor justo antes de su primer buzón o alias (el
 * alta ya lo crea, pero un borrado interrumpido o una versión anterior pueden
 * haberlo dejado sin él): Stalwart rechaza un buzón cuyo dominio no existe
 * como principal. Quien la llama ya ha exigido la propiedad
 * (assertDomainOwnership). Es idempotente: el driver adopta un dominio que ya
 * exista.
 */
export async function asegurarDominioEnMotor(domain: string): Promise<void> {
  await getEngine().createDomain(domain);
}

export function getDomain(id: string): DomainRecord {
  const row = db.prepare('SELECT * FROM domains WHERE id = ?').get(id) as DomainRow | undefined;
  if (!row) throw notFound('Dominio no encontrado.');
  return toDomain(row);
}

export function listDomains(clientId?: string): DomainRecord[] {
  const rows = clientId
    ? (db
        .prepare('SELECT * FROM domains WHERE client_id = ? ORDER BY created_at DESC')
        .all(clientId) as DomainRow[])
    : (db.prepare('SELECT * FROM domains ORDER BY created_at DESC').all() as DomainRow[]);
  return rows.map(toDomain);
}

/**
 * Etiquetas de 1 a 63 caracteres y un dominio de primer nivel alfabético o
 * internacionalizado (xn--…), ya en ASCII.
 */
const DOMAIN_RE =
  /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * Normaliza lo que escribe el usuario: admite la URL completa (quita el
 * esquema, la ruta y el punto final) y dominios con «ñ» o acentos, que se
 * guardan en punycode porque el DNS y el motor de correo solo trabajan en
 * ASCII. NO quita «www.»: el correo en un subdominio es legítimo, así que
 * el alta lo pregunta (sinWwwSugerido y el código «domain_www»).
 */
export function normalizeDomain(input: string): string {
  const limpio = input
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
  const ascii = limpio ? domainToASCII(limpio) : '';
  if (!ascii || !DOMAIN_RE.test(ascii)) {
    throw badRequest(
      'El dominio no es válido. Introdúcelo sin «http://» ni rutas, por ejemplo: miempresa.com',
    );
  }
  return ascii;
}

/**
 * Dominio sin «www.» si lo que queda es un dominio válido: quien pega la URL
 * de la web (https://www.empresa.com/contacto) casi siempre quiere el correo
 * en empresa.com, no direcciones como ana@www.empresa.com. null si no empieza
 * por «www.» o si quitarlo no deja un dominio (www.es).
 */
export function sinWwwSugerido(domain: string): string | null {
  if (!domain.startsWith('www.')) return null;
  const resto = domain.slice(4);
  return DOMAIN_RE.test(resto) ? resto : null;
}

/**
 * Comprueba la propiedad de un dominio que aún no la tiene probada: el MX
 * (cualquier prioridad) y el TXT de verificación. Solo se consulta mientras
 * esté pendiente, así que los dominios ya probados no pagan estas consultas.
 */
async function comprobarPropiedad(
  domain: DomainRecord,
  records: EngineDnsRecord[],
  mx: MxRecord[] | null,
): Promise<boolean | null> {
  const txt = await lookupTxtRecien(domain.ownershipRecord.name, domain.domain);
  return evaluarPropiedad({
    mx,
    txt,
    hosts: hostsDelServidor(domain.domain, records),
    esperado: domain.ownershipRecord.content,
  });
}

/** Un dominio de Gmail, Outlook… nunca se da de alta (ver `core/proveedorescorreo.ts`). 400 domain_public_provider. */
export function assertNoEsProveedor(domain: string): void {
  if (!esProveedorDeCorreo(domain)) return;
  throw badRequest(
    `${domain} es un servicio de correo público y no se puede dar de alta. Introduce un dominio propio, por ejemplo: miempresa.com`,
    'domain_public_provider',
  );
}

/**
 * La prueba de propiedad de un dominio que todavía no está dado de alta. Quien
 * integra (Skyway) la pide antes de crearlo: así un dominio escrito por error
 * nunca llega al motor. Es el mismo TXT que tendrá después, o un MX que ya
 * apunte a este servidor. `verified: null` = el DNS no ha contestado.
 *
 * Con `clientId`, el TXT es el de ese cliente y es lo único que vale: el MX o
 * el TXT que dejó publicados quien se fue no demuestran nada para otro.
 */
export async function propiedadSinAlta(
  domain: string,
  clientId: string | null = null,
): Promise<{ domain: string; record: OwnershipRecord; verified: boolean | null }> {
  assertNoEsProveedor(domain);
  const record = ownershipRecord(domain, clientId);
  const [mx, txt] = await Promise.all([clientId ? [] : lookupMx(domain), lookupTxtRecien(record.name, domain)]);
  return { domain, record, verified: evaluarPropiedad({ mx, txt, hosts: hostsDelServidor(domain, []), esperado: record.content }) };
}

/**
 * ¿Recibe el dominio su correo en otro servidor? Sí si tiene MX y ninguno es
 * de este servidor (el nombre de Ajustes o el destino MX que propone el
 * motor). Un dominio sin MX no recibe en ningún otro sitio: se trata como
 * propio. null si no se pudo consultar: un corte de red no cambia nada.
 * Función pura para poder probar la regla sin red.
 */
export function evaluarRecepcionExterna(mx: MxRecord[] | null, propios: string[]): boolean | null {
  if (mx === null) return null;
  if (mx.length === 0) return false;
  const nuestros = new Set(propios.map(sinPuntoFinal).filter(Boolean));
  return !mx.some((r) => nuestros.has(sinPuntoFinal(r.exchange)));
}

/**
 * Confirma por IP lo que los nombres dan como recepción externa: un MX con
 * nombre propio (mx.cliente.es) cuyo A apunta a este servidor, o el nombre
 * anterior del servidor tras cambiarlo en Ajustes, también llevan el correo
 * aquí. Tratarlos como otro proveedor sacaría por MX el correo local (que
 * volvería a entrar desde Internet) y dejaría de validar los destinatarios
 * del dominio en las sesiones autenticadas.
 *
 * false si algún MX resuelve a la IP pública; true si todos se han podido
 * consultar y ninguno lo hace; null si alguno no se pudo consultar (como en
 * el resto de la medición, un corte de red no cambia nada). Sin IP pública
 * configurada, no hay con qué comparar y vale lo que dicen los nombres.
 */
export async function confirmarRecepcionExterna(mx: MxRecord[], publicIp: string): Promise<boolean | null> {
  const ip = publicIp.trim();
  if (!ip) return true;
  const v6 = ip.includes(':') ? canonicalIpv6(ip) : null;
  const destinos = [...new Set(mx.map((r) => sinPuntoFinal(r.exchange)).filter(Boolean))].slice(0, 10);
  let dudoso = false;
  for (const destino of destinos) {
    const direcciones = v6 ? await lookupAaaa(destino) : await lookupA(destino);
    if (direcciones === null) {
      dudoso = true;
      continue;
    }
    if (direcciones.some((d) => (v6 ? canonicalIpv6(d) === v6 : d.trim() === ip))) return false;
  }
  return dudoso ? null : true;
}

export interface MedicionDominio {
  domain: DomainRecord;
  /**
   * Resultado de la comprobación de la propiedad en esta medición: true o
   * false, null si el DNS no se pudo consultar y undefined si no hacía falta
   * (ya estaba comprobada).
   */
  propiedad: boolean | null | undefined;
}

/**
 * Lanza la verificación DNS y persiste el resultado y el estado del dominio.
 * La usan la ficha («Comprobar el DNS ahora»), el vigilante y Cloudflare, así
 * que es también donde se prueba la propiedad del dominio y se mide dónde
 * recibe su correo.
 */
export async function medirDominio(domainId: string): Promise<MedicionDominio> {
  const domain = getDomain(domainId);
  const engine = getEngine();
  const records = await engine.getDnsRecords(domain.domain);
  const mx = await lookupMx(domain.domain);
  const report = await checkDomainDns(domain.domain, records, { mx });
  let propiedad: boolean | null | undefined;
  if (domain.ownershipVerifiedAt === null) {
    propiedad = await comprobarPropiedad(domain, records, mx).catch(() => null);
    if (propiedad === true) marcarPropiedadComprobada(domainId);
  }
  const ajustes = getInstanceSettings();
  let externa = evaluarRecepcionExterna(mx, [ajustes.mailHostname, ...destinosMx(domain.domain, records)]);
  if (externa === true && mx) externa = await confirmarRecepcionExterna(mx, ajustes.publicIp).catch(() => null);

  // Un check 'unknown' significa "no se pudo consultar el DNS" (fallo de red),
  // que es distinto de "el registro no existe" ('missing'/'mismatch'). Solo se
  // degrada el estado si hay un fallo DEFINITIVO; un corte de red temporal no
  // debe marcar como "sin configurar" un dominio que ya estaba verificado.
  const definitiveFailure = (report.checks ?? []).some(
    (c) => c.required && (c.status === 'missing' || c.status === 'mismatch'),
  );
  const newStatus = report.allRequiredOk
    ? 'active'
    : definitiveFailure
      ? 'pending_dns'
      : domain.status; // sin datos concluyentes: se conserva el estado previo

  db.prepare(
    `UPDATE domains SET dns_status_json = ?, last_checked_at = ?, status = ?,
       verified_at = COALESCE(verified_at, ?),
       recepcion_externa = COALESCE(?, recepcion_externa)
     WHERE id = ?`,
  ).run(
    JSON.stringify(report),
    now(),
    newStatus,
    report.allRequiredOk ? now() : null,
    externa === null ? null : externa ? 1 : 0,
    domainId,
  );
  if (newStatus === 'active') {
    // Con el dominio en marcha, sus hosts autoconfig./autodiscover./mta-sts.
    // pueden publicarse ya en Traefik sin esperar a la vuelta horaria del
    // vigilante. En segundo plano: la verificación no espera a este DNS.
    void refreshAutoconfigForDomain(domainId).catch(() => undefined);
  }
  if (externa !== null && externa !== domain.recepcionExterna) {
    // El correo del dominio ha cambiado de servidor (traslado, baja): el
    // motor debe entregar ya donde dice el MX. En segundo plano y sin lanzar.
    void sincronizarRecepcionExterna().catch(() => undefined);
    // De si el MX está aquí depende también qué se rechaza en un dominio sin recepción.
    void sincronizarRecepcionCerrada().catch(() => undefined);
  }
  return { domain: getDomain(domainId), propiedad };
}

export async function refreshDomainDns(domainId: string): Promise<DomainRecord> {
  return (await medirDominio(domainId)).domain;
}

function requireDomainAccess(req: Parameters<typeof requireAuth>[0], domainId: string): {
  user: AuthedUser;
  domain: DomainRecord;
} {
  const domain = getDomain(domainId);
  const user = requireClientAccess(req, domain.clientId);
  return { user, domain };
}

/**
 * ¿Se dio de baja este dominio en un cambio de dominio de OTRO cliente? Tras
 * la baja, su TXT de verificación y quizá su MX siguen en el DNS de su antiguo
 * dueño y bastarían para «probar» la propiedad: queda reservado a ese cliente.
 */
function dadoDeBajaPorOtroCliente(domain: string, clientId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM domain_migrations
         WHERE from_domain = ? AND estado = 'dado_de_baja' AND client_id <> ? LIMIT 1`,
      )
      .get(domain, clientId),
  );
}

/**
 * Comprueba si el dominio está reservado para otro cliente: su DNS lo escribió
 * el administrador con la cuenta de Cloudflare de la instancia, o lo dio de
 * baja otro cliente en un cambio de dominio. El administrador (no en nombre de
 * un cliente) puede darlo de alta igualmente. 409 domain_reserved.
 */
export function assertDominioNoReservado(domain: string, clientId: string, comoAdministrador: boolean): void {
  if (comoAdministrador) return;
  const reserva = reservaDeDominio(domain);
  if (reserva && reserva.client_id !== clientId) {
    throw conflict(
      'Este dominio está reservado: su DNS lo configuró el administrador de la plataforma con su cuenta de Cloudflare. Solicita al administrador que lo dé de alta.',
      'domain_reserved',
    );
  }
  if (dadoDeBajaPorOtroCliente(domain, clientId)) {
    throw conflict(
      'Este dominio perteneció a otro cliente de la plataforma. Solicita al administrador que lo dé de alta.',
      'domain_reserved',
    );
  }
}

/** Lo que impide un alta sin mirar el DNS: el servicio de correo público, el plan, que ya exista y las reservas. */
export function assertAltaPosible(input: {
  clientId: string;
  domain: string;
  comoAdministrador: boolean;
  esAdministrador: boolean;
}): void {
  const { clientId, domain } = input;
  // A todos, también a la administración: el motor pasaría a tratarlo como local.
  assertNoEsProveedor(domain);
  assertWithinLimit(clientId, 'domains', 1, input.esAdministrador);
  const existing = db.prepare('SELECT 1 FROM domains WHERE domain = ?').get(domain);
  if (existing) throw conflict('Ese dominio ya está dado de alta en esta instancia.', 'domain_exists');
  // Si el administrador escribió el DNS de este dominio con una cuenta de
  // Cloudflare de la instancia, sus registros (MX, TXT de verificación)
  // siguen en la zona del operador aunque el dominio se haya borrado, y
  // probarían la propiedad al instante: solo ese cliente o el
  // administrador (no en nombre de un cliente) pueden volver a darlo de alta.
  // Lo mismo con un dominio que otro cliente dio de baja en un cambio de dominio.
  assertDominioNoReservado(domain, clientId, input.comoAdministrador);
}

/**
 * Alta de un dominio de correo con todas sus comprobaciones (plan, existencia
 * y reservas), su DKIM y la reserva de Cloudflare. Quien la llama ya tiene el
 * cerrojo 'altas:dominios': entre comprobar que el dominio no existe y
 * guardarlo hay llamadas al motor. La usan el alta de dominios y la creación
 * de un cambio de dominio (el dominio nuevo). Devuelve el id del dominio.
 */
export async function altaDeDominioSinCerrojo(input: {
  clientId: string;
  domain: string;
  /** Administrador que no actúa en nombre de un cliente (sin `soloCliente=1`): salta las reservas. */
  comoAdministrador: boolean;
  /** Quien pide es administrador (solo cambia el texto del límite del plan). */
  esAdministrador: boolean;
  /**
   * El cliente ha demostrado que es suyo (`pruebaPrevia`, antes de tomar el
   * cerrojo porque pregunta al DNS). Sin ello solo da de alta la administración.
   */
  propiedadComprobada: boolean;
  /** Cliente del TXT de verificación; null = el valor sin cliente que ya pidió una integración. */
  refPropiedad: string | null;
  /** Fallo del DKIM, que no impide el alta (se puede regenerar desde la ficha). */
  avisar?: (err: unknown) => void;
}): Promise<string> {
  const { clientId, domain } = input;
  assertAltaPosible(input);
  // Falla cerrado: un camino nuevo que olvide la prueba no crea nada.
  if (!input.comoAdministrador && !input.propiedadComprobada && config.propiedadAntesDelAlta) {
    throw conflict('Antes de dar de alta el dominio es necesario comprobar que es tuyo.', 'domain_ownership_required');
  }
  const reserva = reservaDeDominio(domain);

  // El dominio se crea en el motor al darlo de alta, como en la 1.4: con
  // Stalwart 0.16 las claves DKIM y el fichero de zona (los registros que hay
  // que publicar, con los que también se comprueba la propiedad) solo existen
  // con el dominio creado. La rama del cambio de dominio lo dejaba para el
  // primer buzón o alias, que solo funciona con la 0.15 (ver PLAN.md,
  // límites conocidos). El motor adopta un dominio que ya existiera allí
  // (p. ej. huérfano de un borrado interrumpido): el panel es la fuente de
  // verdad.
  const engine = getEngine();
  await engine.createDomain(domain);
  try {
    await engine.ensureDkim(domain, 'mail');
  } catch (err) {
    // El dominio queda creado; el DKIM se puede regenerar desde la ficha.
    input.avisar?.(err);
  }

  const nuevoId = randomId('dom');
  try {
    db.prepare(
      `INSERT INTO domains (id, client_id, domain, dkim_selector, propiedad_ref, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(nuevoId, clientId, domain, 'mail', input.refPropiedad, now());
  } catch (err) {
    // Si el dominio ya existe en la base (otra alta lo guardó entre la
    // comprobación y el INSERT), el dominio del motor es el de esa alta:
    // borrarlo dejaría sin correo un dominio que el panel muestra activo.
    if (isUniqueViolation(err)) {
      throw conflict('Ese dominio ya está dado de alta en esta instancia.', 'domain_exists');
    }
    // Cualquier otro fallo (p. ej. el cliente se borró en paralelo): se
    // deshace el dominio en el motor para no dejarlo huérfano.
    await engine.deleteDomain(domain).catch(() => undefined);
    throw err;
  }
  // El administrador decide a quién sirven esos registros: la reserva pasa al cliente nuevo.
  if (reserva && reserva.client_id !== clientId) moverReservaDominio(domain, clientId);
  if (input.propiedadComprobada) marcarPropiedadComprobada(nuevoId);
  // Sus buzones reciben en el motor el tope de envío del plan del cliente.
  programarLimiteEnvio();
  return nuevoId;
}

/** Resultado de configurar el DNS en Cloudflare al dar de alta el dominio. */
interface ResultadoAutoDns {
  applied: { action: string; type: string; name: string }[];
  errors: { type: string; name: string; error: string }[];
  skipped: { type: string; name: string; reason: string }[];
}

/** El cliente para el que se da de alta, con el acceso de quien lo pide ya comprobado. */
function clienteDelAlta(req: Parameters<typeof requireAuth>[0], user: AuthedUser, pedido: string | undefined): string {
  const clientId = user.role === 'admin' ? pedido || '' : user.clientId!;
  if (!clientId) throw badRequest('Indica a qué cliente pertenece el dominio.');
  requireClientAccess(req, clientId);
  return clientId;
}

/** Lo escrito, normalizado. 409 domain_www si empieza por «www.» y no se ha confirmado. */
function dominioDelAlta(texto: string, confirmWww: boolean): string {
  const domain = normalizeDomain(texto);
  // No se quita en silencio: el correo en un subdominio es legítimo. Se
  // pregunta antes de gastar la plaza del plan y de crear el DNS bajo www.
  const sugerido = sinWwwSugerido(domain);
  if (sugerido && !confirmWww) {
    const visible = domainToUnicode(domain) || domain;
    const sugeridoVisible = domainToUnicode(sugerido) || sugerido;
    throw conflict(
      `«${visible}» empieza por «www.», que suele ser el nombre de la web. ¿Querías decir ${sugeridoVisible}? Con ${visible}, las direcciones serían como nombre@${visible} y todos sus registros DNS quedarían bajo www. Si es correcto, confirma el dominio.`,
      'domain_www',
    );
  }
  return domain;
}

/**
 * Quita la recogida de todos los dominios que apunten a un buzón que se va a
 * eliminar. No basta con mirar su dominio actual: tras un cambio de dominio
 * puede apuntarle también el anterior, y el siguiente buzón con esa dirección
 * heredaría todo ese correo.
 */
export async function quitarRecogidaDe(mailboxId: string): Promise<void> {
  const filas = db.prepare('SELECT id, domain FROM domains WHERE recogida_mailbox_id = ?').all(mailboxId) as {
    id: string;
    domain: string;
  }[];
  for (const fila of filas) {
    await getEngine().setCatchAll(fila.domain, null);
    db.prepare('UPDATE domains SET recogida_mailbox_id = NULL WHERE id = ?').run(fila.id);
  }
}

export function registerDomainRoutes(app: FastifyInstance): void {
  app.get('/api/domains', async (req) => {
    const user = requireAuth(req);
    if (user.role === 'admin') {
      const { clientId } = req.query as { clientId?: string };
      return { domains: listDomains(clientId) };
    }
    return { domains: listDomains(user.clientId!) };
  });

  app.post('/api/domains', async (req) => {
    const user = requireAuth(req);
    const body = z
      .object({
        domain: z.string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Introduce el dominio.' : undefined) : undefined }).min(3, 'Introduce el dominio.'),
        clientId: z.string().optional(),
        autoDns: z
          .boolean({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? undefined : 'El campo «autoDns» debe ser verdadero o falso.') : undefined })
          .optional(),
        /** true = el correo va de verdad en www.<dominio> (ya se avisó). */
        confirmWww: z
          .boolean({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? undefined : 'El campo «confirmWww» debe ser verdadero o falso.') : undefined })
          .optional(),
        /** Integración: el TXT que ya ha enseñado es el de este cliente (propiedad con `clientId`). */
        propiedadPorCliente: z
          .boolean({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? undefined : 'El campo «propiedadPorCliente» debe ser verdadero o falso.') : undefined })
          .optional(),
      })
      .parse(req.body);

    const clientId = clienteDelAlta(req, user, body.clientId);
    const domain = dominioDelAlta(body.domain, body.confirmWww === true);
    const alta = {
      clientId,
      domain,
      comoAdministrador: user.role === 'admin' && !pideSoloCliente(req.query),
      esAdministrador: user.role === 'admin',
    };
    // Fuera del cerrojo: pregunta al DNS (y a Cloudflare), y las altas de los
    // demás no tienen que esperar. Antes, lo que se sabe sin salir de aquí.
    assertAltaPosible(alta);
    const prueba = await pruebaPrevia({ ...alta, escribir: body.autoDns === true });
    const falta = errorDePruebaPrevia(domain, prueba);
    if (falta) throw falta;
    // Todas las altas de dominio van en fila: entre comprobar que el dominio
    // no existe y guardarlo hay llamadas al motor, y dos altas simultáneas
    // del mismo dominio (de clientes distintos) acabarían con una borrando
    // en el motor el dominio que la otra acababa de crear.
    const id = await withLock('altas:dominios', () =>
      altaDeDominioSinCerrojo({
        ...alta,
        propiedadComprobada: prueba.estado === 'comprobada',
        // Skyway pudo enseñar ya el TXT sin cliente (GET /api/integrations/propiedad
        // sin `clientId`): ese dominio lo conserva.
        refPropiedad:
          esIntegracionDeAdministracion(req) && alta.comoAdministrador && !body.propiedadPorCliente ? null : clientId,
        avisar: (err) => req.log.warn({ err, domain }, 'No se ha podido generar el DKIM al crear el dominio'),
      }),
    );
    audit(req, 'domain.created', { id, domain, clientId }, clientId);

    // DNS automático: si una cuenta de Cloudflare accesible contiene la zona,
    // se aplican los registros sin reemplazar nada que ya exista. Un fallo
    // aquí no deshace el alta: el dominio existe y el DNS se puede aplicar
    // después desde su ficha. `?soloCliente=1` limita las cuentas a las del
    // cliente, como en la ficha (lo envía Skyway para usuarios que no son
    // administradores).
    let cloudflare: ResultadoAutoDns | null = null;
    let cloudflareReason: string | undefined;
    if (body.autoDns) {
      try {
        // Solo crear: el alta no modifica nada de lo que ya hay en la zona (ni
        // el SPF, ni un proxy, ni un registro con el comentario de Mailway);
        // eso queda para «Aplicar» en la ficha, tras revisar el plan.
        const r = await aplicarDnsDominio(id, {
          replaceConflicts: false,
          includeRecommended: true,
          permitirInstancia: permiteInstancia(user, req.query),
          soloCrear: true,
        });
        if ('unavailable' in r) {
          cloudflareReason = r.unavailable;
        } else {
          cloudflare = { applied: r.applied, errors: r.errors, skipped: r.skipped };
          audit(
            req,
            'cloudflare.dns_applied',
            {
              domainId: id,
              domain,
              zone: r.zone.name,
              applied: r.applied.length,
              errors: r.errors.length,
              replaceConflicts: false,
            },
            clientId,
          );
        }
      } catch (err) {
        cloudflare = {
          applied: [],
          errors: [
            {
              type: '',
              name: domain,
              error:
                err instanceof HttpError
                  ? err.message
                  : 'No se ha podido aplicar el DNS en Cloudflare. Vuelve a intentarlo desde la ficha del dominio.',
            },
          ],
          skipped: [],
        };
      }
    }

    // Primera verificación inmediata para pintar el asistente con datos reales
    // (si se aplicó en Cloudflare, ya se midió al aplicar).
    const fresh =
      cloudflare && cloudflare.applied.length > 0
        ? getDomain(id)
        : await refreshDomainDns(id).catch(() => getDomain(id));
    return {
      domain: fresh,
      cloudflare,
      ...(cloudflareReason ? { cloudflareReason } : {}),
    };
  });

  /**
   * Antes del alta: si hay que demostrar que el dominio es de este cliente y
   * con qué TXT. No crea nada ni consulta el DNS público, para que nadie
   * recuerde un «no existe» de un registro que aún no se ha podido añadir. Con
   * `autoDns=1`, no hace falta si el alta puede crearlo en su Cloudflare.
   */
  app.get('/api/domains/propiedad', async (req) => {
    const user = requireAuth(req);
    const q = z
      .object({
        domain: z.string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Introduce el dominio.' : undefined) : undefined }).min(3, 'Introduce el dominio.').max(300),
        clientId: z.string().max(64).optional(),
        autoDns: z.string().max(5).optional(),
        confirmWww: z.string().max(5).optional(),
      })
      .parse(req.query ?? {});
    const clientId = clienteDelAlta(req, user, q.clientId);
    const domain = dominioDelAlta(q.domain, q.confirmWww === '1');
    const alta = {
      clientId,
      domain,
      comoAdministrador: user.role === 'admin' && !pideSoloCliente(req.query),
      esAdministrador: user.role === 'admin',
    };
    assertAltaPosible(alta);
    const prueba = await pruebaPrevia({ ...alta, escribir: false, sinDns: true });
    return {
      domain,
      domainUnicode: domainToUnicode(domain) || domain,
      necesaria: 'registro' in prueba && !(prueba.estado === 'se_puede' && q.autoDns === '1'),
      record: ownershipRecord(domain, clientId),
    };
  });

  app.get('/api/domains/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { domain } = requireDomainAccess(req, id);
    return { domain };
  });

  /**
   * Registros DNS que hay que crear (tabla para copiar y pegar, o para que
   * una integración los cree). Pasan por la misma selección que la
   * comprobación y Cloudflare: sin SRV de puertos cerrados, sin TLSA ni CAA,
   * sin los de Stalwart 0.16 que Mailway no enruta y sin nombres de otras
   * zonas; al final va el TXT de verificación de la propiedad (categoría
   * «verificacion»).
   */
  app.get('/api/domains/:id/dns', async (req) => {
    const { id } = req.params as { id: string };
    const { domain } = requireDomainAccess(req, id);
    const engine = getEngine();
    const delMotor = await engine.getDnsRecords(domain.domain);
    const records = registrosDelDominio(domain.domain, delMotor, domain.ownershipRecord).map(
      (r) => ({ ...r, required: esObligatorio(r), category: categoriaDe(r) }),
    );
    // Una integración que muestre la tabla debe poder avisar igual que la
    // ficha: con un MX interno, el fichero de zona y Cloudflare responden 409.
    return { records, mxInternos: mxInternos(domain.domain, delMotor) };
  });

  /**
   * ¿Este dominio ya recibe correo en otro proveedor? Se consulta antes de
   * ofrecer la descarga: importar sobre un dominio en uso rompe su correo.
   */
  app.get('/api/domains/:id/conflicto', async (req) => {
    const { id } = req.params as { id: string };
    const { domain } = requireDomainAccess(req, id);
    const [mx, txt, dmarc, mtaSts, delMotor] = await Promise.all([
      lookupMx(domain.domain),
      lookupTxt(domain.domain),
      lookupTxt(`_dmarc.${domain.domain}`),
      // Una política MTA-STS del proveedor anterior puede retener el correo
      // durante días tras el cambio de MX: se avisa antes de hacerlo.
      lookupTxt(`_mta-sts.${domain.domain}`),
      // Sin respuesta del motor se compara solo con el nombre de Ajustes: un
      // motor caído no puede dejar sin aviso a quien va a importar la zona.
      getEngine()
        .getDnsRecords(domain.domain)
        .catch(() => null),
    ]);
    return evaluarConflicto({
      mx,
      txt,
      dmarc,
      mailHostname: getInstanceSettings().mailHostname,
      mxEsperados: delMotor ? destinosMx(domain.domain, delMotor) : null,
      mtaSts,
      domain: domain.domain,
    });
  });

  /**
   * Fichero de zona BIND listo para importar en Cloudflare y equivalentes.
   * Evita el copiado a mano, que es donde se cuelan los DKIM truncados.
   */
  app.get('/api/domains/:id/zonefile', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { domain } = requireDomainAccess(req, id);
    const { nivel } = req.query as { nivel?: string };
    const elegido: NivelZona =
      nivel === 'obligatorios' || nivel === 'recomendados' || nivel === 'completo'
        ? nivel
        : 'recomendados';

    const engine = getEngine();
    const records = await engine.getDnsRecords(domain.domain);
    exigirMxPublico(domain.domain, records);
    const zona = generarZona({ domain: domain.domain, records, propiedad: domain.ownershipRecord, nivel: elegido });

    audit(req, 'domain.zonefile_downloaded', { id, domain: domain.domain, nivel: elegido }, domain.clientId);
    reply
      .type('text/plain; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename="${nombreFichero(domain.domain, elegido)}"`,
      );
    return zona;
  });

  /**
   * Verificación en vivo: consulta el DNS público y actualiza el estado.
   * Con `?auto=1` (sondeo de la web tras aplicar el DNS) no se audita cada
   * vuelta: serían veinte entradas idénticas en la actividad.
   */
  app.post('/api/domains/:id/verify', async (req) => {
    const { id } = req.params as { id: string };
    const { domain: antes } = requireDomainAccess(req, id);
    const { domain, propiedad } = await medirDominio(id);
    const auto = (req.query as { auto?: string }).auto === '1';
    const propiedadNueva = antes.ownershipVerifiedAt === null && domain.ownershipVerifiedAt !== null;
    if (!auto || domain.status !== antes.status || propiedadNueva) {
      audit(
        req,
        'domain.verified',
        { id, status: domain.status, ...(propiedadNueva ? { ownershipVerified: true } : {}) },
        domain.clientId,
      );
    }
    // La ficha distingue «el TXT no está» (false) de «no se pudo consultar
    // el DNS» (null): no son el mismo aviso.
    return { domain, ownershipCheck: propiedad ?? null };
  });

  /**
   * Recogida: el correo a direcciones que no existen en el dominio llega a un
   * buzón suyo (`null`: se rechaza). Solo la administración: trae también el
   * correo no deseado y el de quien escriba mal una dirección.
   */
  app.put('/api/domains/:id/recogida', async (req) => {
    const { id } = req.params as { id: string };
    requireAdmin(req);
    const { domain } = requireDomainAccess(req, id);
    const { mailboxId } = z.object({ mailboxId: z.string().min(1).max(64).nullable() }).parse(req.body);
    assertDomainOwnership(id);
    let direccion: string | null = null;
    if (mailboxId) {
      const fila = db
        .prepare('SELECT local_part FROM mailboxes WHERE id = ? AND domain_id = ?')
        .get(mailboxId, id) as { local_part: string } | undefined;
      if (!fila) throw notFound('Ese buzón no es de este dominio.', 'mailbox_not_found');
      direccion = `${fila.local_part}@${domain.domain}`;
    }
    exigirSinMantenimiento();
    await getEngine().setCatchAll(domain.domain, direccion);
    db.prepare('UPDATE domains SET recogida_mailbox_id = ? WHERE id = ?').run(mailboxId, id);
    audit(req, 'domain.catch_all', { id, domain: domain.domain, address: direccion }, domain.clientId);
    return { domain: getDomain(id) };
  });

  /** Regenera las claves DKIM en el motor (si se borraron o rotan). */
  app.post('/api/domains/:id/dkim', async (req) => {
    const { id } = req.params as { id: string };
    const { domain } = requireDomainAccess(req, id);
    const engine = getEngine();
    await engine.ensureDkim(domain.domain, domain.dkimSelector);
    audit(req, 'domain.dkim_regenerated', { id, domain: domain.domain }, domain.clientId);
    return { ok: true };
  });

  /**
   * Borrado completo: buzones, alias y dominio, en el motor y en Mailway.
   *
   * Orden: primero los alias de OTROS dominios que reenvían a buzones de
   * este (en el motor, los miembros de una lista deben existir), después los
   * alias propios, luego los buzones y, al final, el dominio. Cada elemento
   * se borra primero en el motor y, si se consigue, en la base de datos; así,
   * si el motor falla a mitad, el panel refleja exactamente lo que queda y un
   * segundo intento completa el trabajo.
   *
   * Las claves de API cuyo remitente es un buzón del dominio dejan de
   * funcionar con él (se eliminan en cascada): se cuentan en la
   * confirmación, en la respuesta y en la auditoría para que no desaparezcan
   * en silencio.
   */
  app.delete('/api/domains/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { domain } = requireDomainAccess(req, id);
    // Un dominio en un cambio abierto (origen o destino) se gestiona desde el
    // asistente: borrarlo aquí dejaría el cambio sin uno de sus dos dominios y
    // sin forma de volver ni de terminar.
    const cambio = cambioAbiertoDeDominio(id);
    if (cambio) {
      const visible = domainToUnicode(domain.domain) || domain.domain;
      throw conflict(
        `${visible} está en un cambio de dominio. Gestiónalo desde el asistente.`,
        'domain_migrating',
      );
    }
    const mailboxCount = (
      db.prepare('SELECT COUNT(*) AS c FROM mailboxes WHERE domain_id = ?').get(id) as { c: number }
    ).c;
    const apiKeys = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM api_keys k JOIN mailboxes m ON m.id = k.sender_mailbox_id
           WHERE m.domain_id = ? AND k.revoked_at IS NULL`,
        )
        .get(id) as { c: number }
    ).c;
    // Su webmail y su panel de marca blanca (webmail.<dominio>) se van con él:
    // si no, los datos de conexión seguirían enlazándolos, se serviría la
    // marca del cliente en un nombre que ya no es suyo y otro cliente no
    // podría dar de alta ese nombre.
    const propios = dominiosPropiosDe(id);
    const confirm = (req.query as { confirm?: string }).confirm === domain.domain;
    if ((mailboxCount > 0 || propios.length > 0) && !confirm) {
      const partes: string[] = [];
      if (mailboxCount > 0) {
        const buzones = mailboxCount === 1 ? '1 buzón con su correo' : `${mailboxCount} buzones con su correo`;
        const claves =
          apiKeys === 0
            ? ''
            : apiKeys === 1
              ? ' y 1 clave de API que envía desde sus buzones (dejará de funcionar)'
              : ` y ${apiKeys} claves de API que envían desde sus buzones (dejarán de funcionar)`;
        partes.push(`${buzones}${claves}`);
      }
      if (propios.length > 0) {
        partes.push(
          `${propios.length === 1 ? 'la dirección web propia' : 'las direcciones web propias'} ${propios.map((p) => p.hostname).join(', ')} (${propios.length === 1 ? 'dejará' : 'dejarán'} de publicarse)`,
        );
      }
      throw conflict(
        `Este dominio tiene ${partes.join('; además, ')}. Para eliminarlo todo definitivamente, confirma escribiendo el nombre del dominio.`,
        'needs_confirmation',
      );
    }
    // Cada elemento falla por separado (y se informa como borrado a medias):
    // durante el mantenimiento del motor fallarían todos, mejor un 503 claro.
    exigirSinMantenimiento();
    const engine = getEngine();
    const fallidos: string[] = [];

    const externos = await retirarReenviosAlDominio(id, domain.domain, (err, email) =>
      req.log.warn({ err, email }, 'No se ha podido actualizar en el motor un alias que reenviaba al dominio'),
    );
    fallidos.push(...externos.fallidos);

    const aliases = db
      .prepare('SELECT id, local_part FROM aliases WHERE domain_id = ?')
      .all(id) as { id: string; local_part: string }[];
    for (const alias of aliases) {
      const email = `${alias.local_part}@${domain.domain}`;
      try {
        await engine.deleteAlias(email);
        db.prepare('DELETE FROM aliases WHERE id = ?').run(alias.id);
      } catch (err) {
        req.log.warn({ err, email }, 'No se ha podido eliminar el alias en el motor');
        fallidos.push(email);
      }
    }

    // Si un alias de otro dominio no se pudo actualizar, los buzones a los
    // que reenvía se conservan: borrarlos dejaría la lista del motor con un
    // miembro inexistente. El reintento lo completa.
    const mailboxes = externos.fallidos.length > 0
      ? []
      : (db.prepare('SELECT id, local_part FROM mailboxes WHERE domain_id = ?').all(id) as {
          id: string;
          local_part: string;
        }[]);
    for (const mailbox of mailboxes) {
      const email = `${mailbox.local_part}@${domain.domain}`;
      try {
        // Con su usuario del motor, que tras un cambio de dominio puede no ser
        // su dirección. Con un cambio de usuario a medias responde 409 y el
        // buzón queda para el reintento, cuando se sepa con qué nombre está.
        const login = loginParaMotor(mailbox.id);
        // Antes de eliminarlo: si el borrado queda a medias, el dominio sigue
        // existiendo y su recogida no puede apuntar a un buzón eliminado.
        await quitarRecogidaDe(mailbox.id);
        await engine.deleteMailbox(login);
        anotarBuzonEnWebmail(mailbox.id);
        db.prepare('DELETE FROM mailboxes WHERE id = ?').run(mailbox.id);
      } catch (err) {
        req.log.warn({ err, email }, 'No se ha podido eliminar el buzón en el motor');
        fallidos.push(email);
      }
    }

    if (fallidos.length > 0) {
      const fallidosPropios = fallidos.length - externos.fallidos.length;
      audit(
        req,
        'domain.delete_partial',
        {
          id,
          domain: domain.domain,
          removed: mailboxes.length + aliases.length - fallidosPropios,
          failed: fallidos,
          aliasesUpdated: externos.actualizados,
          aliasesDeleted: externos.eliminados,
        },
        domain.clientId,
      );
      throw new HttpError(
        502,
        `No se han podido modificar en el servidor de correo: ${fallidos.join(', ')}. El resto se ha completado. Vuelve a intentarlo para terminar la eliminación del dominio.`,
        'partial_delete',
      );
    }

    // La cuenta oculta configuration@ (correos de configuración) va antes que
    // el dominio del motor. Si no se puede borrar, no se detiene el borrado:
    // queda huérfana sin que nadie conozca su contraseña y, si el dominio
    // vuelve a darse de alta, se adopta con una nueva.
    if (!(await borrarRemitenteConfiguracion(domain))) {
      req.log.warn({ domain: domain.domain }, 'No se ha podido eliminar en el motor la cuenta remitente de configuración');
    }
    forgetTransport(`config:${id}`);

    await engine.deleteDomain(domain.domain);
    db.prepare('DELETE FROM domains WHERE id = ?').run(id);
    programarLimiteEnvio();
    for (const propio of propios) {
      eliminarDominioPropio(propio.id);
      audit(req, 'whitelabel.domain_deleted', { id: propio.id, hostname: propio.hostname, withMailDomain: domain.domain }, domain.clientId);
    }
    // Sin el dominio en el motor, su regla de entrega por MX ya no sirve.
    if (domain.recepcionExterna) void sincronizarRecepcionExterna().catch(() => undefined);
    void sincronizarRecepcionCerrada().catch(() => undefined);
    // El vigilante ya no volverá a mirar este dominio: su alerta quedaría
    // abierta para siempre en el panel del administrador y del cliente.
    resolveAlert(`domain_dns:${id}`);
    olvidarEnAvisos(domain.domain);
    audit(
      req,
      'domain.deleted',
      {
        id,
        domain: domain.domain,
        mailboxes: mailboxCount,
        apiKeys,
        aliasesUpdated: externos.actualizados,
        aliasesDeleted: externos.eliminados,
        ...(propios.length > 0 ? { whitelabelDeleted: propios.map((p) => p.hostname) } : {}),
      },
      domain.clientId,
    );
    return {
      ok: true,
      apiKeysRevoked: apiKeys,
      whitelabelDeleted: propios.map((p) => p.hostname),
      aliasesUpdated: externos.actualizados,
      aliasesDeleted: externos.eliminados,
    };
  });
}

/* ------------------- Alias de otros dominios al borrar ------------------- */

interface AliasAjeno {
  id: string;
  local_part: string;
  destinations_json: string;
  domain: string;
}

/** Destinos guardados de un alias (columna destinations_json). */
export function destinosDe(json: string): string[] {
  try {
    const valor = JSON.parse(json) as unknown;
    return Array.isArray(valor) ? valor.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** true si la dirección es un buzón de esta instancia (destino interno de un alias). */
export function esBuzonDeLaInstancia(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM mailboxes m JOIN domains d ON d.id = m.domain_id
         WHERE d.domain = ? AND m.local_part = ?`,
      )
      .get(email.slice(at + 1).toLowerCase(), email.slice(0, at).toLowerCase()),
  );
}

/**
 * Quita de los alias de OTROS dominios (de cualquier cliente: versiones
 * anteriores admitían destinos de otros clientes) los destinos que son
 * buzones del dominio que se borra. Un alias que se queda sin destinos
 * no entrega a nadie y se elimina. Mismo criterio que el borrado de un
 * buzón suelto; cada alias se guarda en la base justo después de cambiarlo
 * en el motor para que ambos coincidan aunque algo falle a mitad.
 *
 * Solo los buzones, no cualquier dirección del dominio: una dirección que no
 * es un buzón de aquí es un reenvío externo y sigue siendo válida sin el
 * dominio. Si no, quien diera de alta gmail.com (sin poder probar la
 * propiedad) y lo borrara después dejaría sin esos destinos los alias de
 * todos los demás clientes.
 */
async function retirarReenviosAlDominio(
  domainId: string,
  domain: string,
  onError: (err: unknown, email: string) => void,
): Promise<{ actualizados: string[]; eliminados: string[]; fallidos: string[] }> {
  const engine = getEngine();
  const sufijo = `@${domain.toLowerCase()}`;
  const candidatos = db
    .prepare(
      `SELECT a.id, a.local_part, a.destinations_json, d.domain
       FROM aliases a JOIN domains d ON d.id = a.domain_id
       WHERE a.domain_id != ? AND lower(a.destinations_json) LIKE ?`,
    )
    .all(domainId, `%${sufijo}"%`) as AliasAjeno[];
  const buzones = new Set(
    (db.prepare('SELECT local_part FROM mailboxes WHERE domain_id = ?').all(domainId) as { local_part: string }[]).map(
      (m) => `${m.local_part.toLowerCase()}${sufijo}`,
    ),
  );
  const actualizados: string[] = [];
  const eliminados: string[] = [];
  const fallidos: string[] = [];
  if (buzones.size === 0) return { actualizados, eliminados, fallidos };
  // Cada alias se relee justo antes de usarlo y otra vez antes de guardarlo,
  // como al borrar un buzón: pasar o volver de un cambio de dominio reescriben
  // los destinos de toda la instancia mientras aquí se espera al motor, y
  // guardar la lista leída al principio devolvería direcciones que ya no son
  // las vigentes.
  const leerDestinos = (aliasId: string): string[] | null => {
    const fila = db.prepare('SELECT destinations_json FROM aliases WHERE id = ?').get(aliasId) as
      | { destinations_json: string }
      | undefined;
    return fila ? destinosDe(fila.destinations_json) : null;
  };
  const sinLosDelDominio = (destinos: string[]) => destinos.filter((d) => !buzones.has(d.toLowerCase()));
  for (const alias of candidatos) {
    const destinos = leerDestinos(alias.id);
    if (!destinos) continue;
    const restantes = sinLosDelDominio(destinos);
    if (restantes.length === destinos.length) continue;
    const email = `${alias.local_part}@${alias.domain}`;
    try {
      if (restantes.length === 0) {
        await engine.deleteAlias(email);
        db.prepare('DELETE FROM aliases WHERE id = ?').run(alias.id);
        eliminados.push(email);
      } else {
        const internos = restantes.filter(esBuzonDeLaInstancia);
        const externos = restantes.filter((d) => !internos.includes(d));
        // Los miembros de una lista van por nombre del motor, no por dirección.
        await engine.upsertAlias(email, internos.map(nombreEnMotor), externos);
        const actuales = leerDestinos(alias.id);
        if (actuales) {
          db.prepare('UPDATE aliases SET destinations_json = ? WHERE id = ?').run(
            JSON.stringify(sinLosDelDominio(actuales)),
            alias.id,
          );
        }
        actualizados.push(email);
      }
    } catch (err) {
      onError(err, email);
      fallidos.push(email);
    }
  }
  return { actualizados, eliminados, fallidos };
}
