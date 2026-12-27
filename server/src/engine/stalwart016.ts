import net from 'node:net';
import { HttpError, upstream } from '../core/errors';
import { isValidHostname, normalizeHostname } from '../core/hostnames';
import { motorNoAdmite, RutaDeGestionAusente } from './errores';
import {
  CAPACIDAD_ENVIO,
  CAPACIDAD_STALWART,
  ClienteJmap,
  errorDeObjeto,
  ErrorDeObjetoJmap,
  ofreceGestion,
  type Argumentos,
  type ErrorDeConjunto,
  type LlamadaJmap,
  type RespuestasJmap,
} from './jmap';
import {
  bloqueosQueSobran,
  PERIODOS_BLOQUEO,
  periodosPorCorregir,
  type AjustesBloqueo,
  type AutoBansResult,
  type BloqueoIp,
} from './bloqueos';
import { analizarZonaBind } from './zonabind';
import {
  DIAS_SPAM,
  diasDeRetencion016,
  expresion016,
  GUION_REMITENTE_ID,
  guionRemitente016,
  listas016,
  listasDesactivadas016,
  PREFIJO_MAILWAY,
  PUNTUACIONES_MAILWAY,
  reglas016,
  RETENCION_016_MS,
  SELECTOR_REMITENTE,
} from './antispam';
import { cambioInformes016, informesRetenidos016, type AjustesInformes016 } from './informes';
import {
  BUSQUEDA_ENVIO,
  busquedaEnvio016,
  DESCRIPCION_LIMITADOR_016,
  limitadoresEnvio016,
  type SendLimitsInput,
  type SendLimitsResult,
} from './limiteenvio';
import {
  esSelectorNuestro016,
  GUION_CERRADO_ID,
  guionCerrado016,
  selectorCerrado016,
  type ClosedDomain,
} from './recepcioncerrada';
import { cambiosDeAviso, PROPIEDADES_AVISO, type AvisoMotor, type TrafficHookInput, type TrafficHookResult } from './trafico';
import {
  fusionarDirecciones,
  type AcmeInput,
  type AntispamResult,
  type CreatedAppPassword,
  type CreateMailboxInput,
  type EngineAcmeStatus,
  type EngineAntispamStatus,
  type EngineApi,
  type EngineDirectory,
  type EngineDnsRecord,
  type EngineHealth,
  type EngineSerie,
  type EngineIdentity,
  type EnginePrincipal,
  type EngineReloadResult,
  type EngineSettings,
  type EngineSettingsStatus,
  type MailboxCredentials,
  type MailEngine,
  type QueueSummary,
  type RecommendedInput,
  type ClosedDomainsResult,
  type RemoteDomainsResult,
  type SettingsStatusInput,
  type UpdateMailboxPatch,
} from './types';

/**
 * Driver para Stalwart 0.16 y 1.x (gestión por JMAP en `/jmap`, objetos `x:`).
 *
 * Las dos series hablan la misma API (la capacidad `urn:stalwart:jmap` y los
 * mismos objetos) salvo cuatro nombres que 1.x cambió; el driver averigua la
 * serie (`SerieJmap`) y usa los de cada una (ver DIALECTOS). Un mismo driver
 * y no dos: el 99 % es común y así el panel no distingue entre ellas (la API
 * sigue siendo `jmap016`, ver EngineApi en types.ts).
 *
 * Todo lo que asume está comprobado contra Stalwart v0.16.25, v0.16.27 y
 * v1.3.1 en ejecución (server/test/motor016-real.test.ts) y en su código
 * fuente:
 * - Autenticación Basic con el administrador de recuperación
 *   (`STALWART_RECOVERY_ADMIN=admin:<clave>`), que vale también fuera del modo
 *   de recuperación y tiene todos los permisos, incluido `impersonate`.
 * - Los nombres de cuenta y de lista son la parte local; el dominio va aparte
 *   (`domainId`). Las direcciones completas solo existen al leer
 *   (`emailAddress`). Las demás direcciones van en `aliases` (parte local y
 *   `domainId`). `name`, `domainId` y `aliases` se pueden cambiar en una sola
 *   actualización, que conserva el id (y con él el correo y las
 *   credenciales); el índice único de direcciones solo choca con OTRO objeto.
 * - Se entra con cualquier dirección de la cuenta: la autenticación busca la
 *   cuenta por la dirección (también sus alias) y solo exige el permiso
 *   `authenticateWithAlias` si la parte local no coincide con el nombre. Un
 *   cambio de dominio conserva la parte local, así que el usuario viejo sigue
 *   entrando mientras su dirección sea un alias de la cuenta
 *   (crates/common/src/auth/authentication.rs, v0.16.25).
 * - Los destinos de una lista son direcciones (no ids): al quitar una
 *   dirección de un buzón, las listas que la tenían pasan a la nueva.
 * - Un hash `$6$` se guarda tal cual como contraseña principal: el motor no lo
 *   vuelve a cifrar ni le pasa el control de fortaleza.
 * - Las contraseñas de aplicación las genera el motor (`app_…`) y solo se ven
 *   en el alta. El administrador puede crearlas para otra cuenta con
 *   `accountId` (la documentación dice que no; el código y el servidor, que sí).
 * - Las consultas paginadas solo son coherentes ordenando por id ascendente:
 *   con el orden por defecto (descendente) Stalwart corta las páginas sobre
 *   la lista ascendente y las ordena después, así que se solapan.
 * - Los ajustes (`SystemSettings`, `Http`, `AllowedIp`…) se aplican con la
 *   acción `ReloadSettings`; los puertos nuevos, solo al reiniciar.
 * - `Security.authBanPeriod` y los otros tres periodos (engine/bloqueos.ts)
 *   son duraciones en milisegundos (null, el valor inicial, bloquea para
 *   siempre); con ellas, cada `BlockedIp` que crea el motor lleva su
 *   `expiresAt`. Eliminar un `BlockedIp` no lo levanta hasta
 *   `ReloadBlockedIps`: con `ReloadSettings` el motor sigue rechazando la IP.
 * - `Http.usePermissiveCors` abre CORS a cualquier origen, sin credenciales
 *   de cookie.
 */

/** Página de consultas y lecturas: `getMaxResults` por defecto de Stalwart. */
const TAM_PAGINA = 500;
/** Objetos por petición al escribir muchos de golpe (aplicarConjunto). */
const TAM_LOTE_CONJUNTO = 200;
/** Etiquetas del filtro que se leen por petición: dos llamadas cada una, de las 16 que admite el motor. */
const ETIQUETAS_POR_PETICION = 8;
/** Mensajes de la cola cuya fecha de alta se mira para la antigüedad. */
const MUESTRA_COLA = 500;
/**
 * Esperas del driver (milisegundos). Las pruebas las acortan; el panel usa
 * siempre estas.
 */
export interface TiemposDriver {
  /** Espera máxima a que la tarea DKIM del motor cree las claves. */
  esperaDkim: number;
  /** Margen para la tarea DKIM que programó el alta del dominio antes de pedir otra. */
  esperaTareaEnCurso: number;
  intervaloDkim: number;
  /** Espera máxima a que el motor limpie el correo eliminado (purgeDeletedData). */
  esperaPurga: number;
  intervaloPurga: number;
  /** Límite de la recarga de la configuración (ver recargar()). */
  esperaRecarga: number;
  /** Límite de cada petición al motor. */
  limitePeticion: number;
  /** Espera antes de repetir tras un 429 sin Retry-After. */
  esperaTrasLimite: number;
}

const TIEMPOS: TiemposDriver = {
  esperaDkim: 6_000,
  esperaTareaEnCurso: 3_000,
  intervaloDkim: 300,
  esperaPurga: 10 * 60_000,
  intervaloPurga: 1_000,
  esperaRecarga: 90_000,
  limitePeticion: 15_000,
  esperaTrasLimite: 1_000,
};

/** Límite de contraseñas de aplicación si el panel aún no ha pedido otro. */
const MAX_APP_PASSWORDS_POR_DEFECTO = 100;

/* ------------------------------ Series (dialectos) ------------------------------ */

/** Serie del motor con gestión por JMAP. */
export type SerieJmap = '0.16' | '1';

/**
 * Lo que cambió de nombre de 0.16 a 1.x en los objetos que usa Mailway
 * (comprobado con 1.3.1; en el otro nombre, un /set responde `invalidPatch` y
 * un /get lo omite sin error):
 * - `NetworkListener.tlsImplicit` → `implicitTls`;
 * - el interruptor de cada alias de una cuenta o lista, `enabled` → `enable`;
 * - `Http.useXForwarded` (booleano) → `Http.clientIpSource` (`peer`,
 *   `xForwardedFor` o `forwarded`) más `Http.forwardedHops`.
 * El cuarto, `Bootstrap.serverHostname` → `defaultHostname`, solo lo usa el
 * arranque inicial del instalador: el panel nunca habla con un motor en modo
 * de puesta en marcha.
 */
export const DIALECTOS: Record<SerieJmap, { tlsImplicito: 'tlsImplicit' | 'implicitTls'; aliasActivo: 'enabled' | 'enable' }> = {
  '0.16': { tlsImplicito: 'tlsImplicit', aliasActivo: 'enabled' },
  '1': { tlsImplicito: 'implicitTls', aliasActivo: 'enable' },
};

/**
 * Lo que pide Mailway para la IP real en 1.x: la de X-Forwarded-For contando
 * un salto desde la derecha. La pasarela del motor (deploy/motor/pasarela)
 * deja en la cabecera SOLO la IP real y quita `Forwarded`, así que el único
 * salto es el que vale. Con `forwarded` el motor buscaría la cabecera que la
 * pasarela quita y tomaría la IP de la pasarela: el bloqueo automático
 * acabaría con la de Traefik.
 */
const IP_REAL_1 = { clientIpSource: 'xForwardedFor', forwardedHops: 1 } as const;

/**
 * Los metadatos de carpetas, mensajes, calendarios y contactos (solo 1.x), sin
 * lo que un buzón podría guardar por JMAP o en sus anotaciones privadas de
 * IMAP. El motor no los cuenta en la cuota (comprobado con 1.3.1: 51 MB en un
 * buzón de 3 MB) y Bulwark, si están abiertos, guarda ahí las plantillas del
 * titular con un tope de 8 KB por plantilla. Cerrados, las guarda en sus
 * propios ajustes: 2 MB entre todas por buzón, y ese tope lo pone su servidor.
 */
const METADATOS_CERRADOS = { vendorNamespaces: false, privateMetadata: false, dataTypes: {} } as const;

/** Propiedades de `x:Http` que distinguen la serie (un /get omite la que no existe). */
const PROPIEDADES_SERIE_HTTP = ['useXForwarded', 'clientIpSource'];

/**
 * Serie según lo leído de `x:Http`: 1.x devuelve siempre `clientIpSource` (y
 * nunca `useXForwarded`); 0.16, `useXForwarded`. null si no trae ninguna
 * (entonces se pregunta por un objeto que solo existe en 1.x).
 */
export function serieDeHttp(http: { useXForwarded?: unknown; clientIpSource?: unknown } | undefined): SerieJmap | null {
  if (!http) return null;
  if ('clientIpSource' in http) return '1';
  if ('useXForwarded' in http) return '0.16';
  return null;
}

/** ¿El motor toma la IP real de X-Forwarded-For como la necesita Mailway? */
function ipRealPorCabecera(http: AjustesHttp, serie: SerieJmap): boolean {
  if (serie === '0.16') return http.useXForwarded === true;
  return http.clientIpSource === IP_REAL_1.clientIpSource && (http.forwardedHops ?? 1) === IP_REAL_1.forwardedHops;
}

/** ¿Está activo un alias de una cuenta o lista? Se lee con los nombres de las dos series. */
function aliasActivo(alias: AliasJmap): boolean {
  return (alias.enable ?? alias.enabled) !== false;
}

/**
 * Avisos de una recarga. 1.x los devuelve en el objeto creado (`warnings`,
 * texto → true); 0.16 no da ninguno.
 */
function avisosDeRecarga(creado: Record<string, unknown> | null | undefined): string[] {
  const avisos = creado?.warnings;
  if (!avisos) return [];
  if (Array.isArray(avisos)) return avisos.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)));
  if (typeof avisos === 'object') {
    return Object.entries(avisos as Record<string, unknown>).map(([texto, valor]) =>
      valor === true || valor === null ? texto : `${texto}: ${typeof valor === 'string' ? valor : JSON.stringify(valor)}`,
    );
  }
  return [String(avisos)];
}

const DESCRIPCION_DOMINIO = 'Dominio gestionado por Mailway';
const DESCRIPCION_RESERVADO = 'Dominio reservado del servidor de correo (Mailway)';
const DESCRIPCION_ALIAS = 'Alias gestionado por Mailway';
const MOTIVO_RED_DE_CONFIANZA = 'Red de confianza de Mailway (webmail): exenta del bloqueo automático';

/** Algoritmos DKIM que el motor genera por defecto (y que firmaba 0.15). */
const ALGORITMOS_DKIM = ['Dkim1Ed25519Sha256', 'Dkim1RsaSha256'];

/**
 * Permisos de autoservicio que se quitan al rol de usuario por defecto. El
 * gestor de cuentas de Stalwart (`/account`) y su API dejarían a cada titular
 * cambiar su contraseña o crearse contraseñas de aplicación y claves de API
 * sin pasar por Mailway: el hash local dejaría de coincidir y las
 * contraseñas creadas fuera ocuparían el cupo del buzón. El administrador las
 * sigue creando en nombre del buzón: el permiso se mira en quien llama.
 */
const PERMISOS_AUTOSERVICIO = [
  'sysAccountPasswordUpdate',
  'sysAppPasswordCreate',
  'sysAppPasswordUpdate',
  'sysAppPasswordDestroy',
  'sysApiKeyCreate',
  'sysApiKeyUpdate',
  'sysApiKeyDestroy',
];

/** Escucha de envío en el 587 con STARTTLS (no TLS implícito), como en 0.15. */
const NOMBRE_ESCUCHA_587 = 'submission';

function escucha587(serie: SerieJmap, nombre: string): Argumentos {
  return {
    name: nombre,
    protocol: 'smtp',
    bind: { '[::]:587': true },
    useTls: true,
    [DIALECTOS[serie].tlsImplicito]: false,
  };
}

/**
 * Cambios guardados que solo se aplican al reiniciar el contenedor del motor:
 * clave estable (la que se guarda) → aviso para el administrador.
 */
const AVISOS_REINICIO: Record<string, string> = {
  // Sin punto final: quien lo muestra los une con «; » y cierra la frase.
  submission587: 'Puerto 587 (envío con STARTTLS): se abre al reiniciar el contenedor del motor',
};

/** Un cambio que espera a un reinicio del motor. */
export interface AvisoReinicio {
  /** Marca de arranque del motor al guardarlo; null si no se pudo leer. */
  marca: string | null;
  /** Cuándo se guardó (ms). */
  guardadoEn: number;
}

/**
 * Dónde se recuerdan los cambios que esperan a un reinicio del motor (clave
 * de AVISOS_REINICIO → aviso). El panel usa su base de datos
 * (engine/reinicios.ts): así el aviso sobrevive a un reinicio del panel y lo
 * ve aunque lo haya dejado la herramienta de migración, que es otro proceso.
 * Sin almacén, en memoria.
 */
export interface AlmacenReinicios {
  leer(): Record<string, AvisoReinicio>;
  guardar(pendientes: Record<string, AvisoReinicio>): void;
}

export function almacenReiniciosEnMemoria(): AlmacenReinicios {
  let guardados: Record<string, AvisoReinicio> = {};
  return {
    leer: () => ({ ...guardados }),
    guardar: (pendientes) => {
      guardados = { ...pendientes };
    },
  };
}

/* ------------------------------ Tipos de JMAP ------------------------------ */

interface ConIds {
  ids?: string[];
}
interface ConLista<T> {
  list?: T[];
  notFound?: string[];
}
interface ResultadoSet {
  created?: Record<string, { id?: string; [clave: string]: unknown } | null>;
  notCreated?: Record<string, ErrorDeConjunto>;
  updated?: Record<string, unknown>;
  notUpdated?: Record<string, ErrorDeConjunto>;
  destroyed?: string[];
  notDestroyed?: Record<string, ErrorDeConjunto>;
}
interface Credencial {
  '@type'?: string;
  credentialId?: string;
}
interface AliasJmap {
  /** 0.16 (en 1.x, `enable`). */
  enabled?: boolean;
  /** 1.x (en 0.16, `enabled`). */
  enable?: boolean;
  name?: string;
  domainId?: string;
  description?: string | null;
}
interface CuentaJmap {
  id: string;
  '@type'?: string;
  emailAddress?: string;
  usedDiskQuota?: number;
  credentials?: Record<string, Credencial>;
  aliases?: Record<string, AliasJmap>;
}
interface DominioJmap {
  id: string;
  name?: string;
  dnsZoneFile?: string;
  dkimManagement?: { '@type'?: string; algorithms?: Record<string, boolean> };
  certificateManagement?: { '@type'?: string; acmeProviderId?: string };
  dnsManagement?: { '@type'?: string; dnsServerId?: string; origin?: string | null };
}
interface ListaJmap {
  id: string;
  name?: string;
  domainId?: string;
  emailAddress?: string;
  aliases?: Record<string, AliasJmap>;
  recipients?: Record<string, boolean>;
}

/** Cuenta o lista leída para el cambio de dominio. */
interface PrincipalJmap {
  objeto: 'Account' | 'MailingList';
  id: string;
  /** '@type' de la cuenta (User, Group…) o 'MailingList'. */
  clase: string;
  /** Dirección principal (nombre@dominio): el «nombre» del contrato. */
  direccion: string;
  /** La principal y después las de sus alias activos, sin repetir. */
  direcciones: string[];
  /** Alias desactivados: se conservan tal cual al reescribir los demás. */
  desactivados: AliasJmap[];
}
interface FirmaDkim {
  id: string;
  '@type'?: string;
  stage?: string;
}
interface AjustesSistema {
  defaultHostname?: string | null;
  defaultDomainId?: string | null;
  defaultCertificateId?: string | null;
  services?: Record<string, { hostname?: string | null; cleartext?: boolean }>;
}
interface AjustesHttp {
  /** 0.16. */
  useXForwarded?: boolean;
  /** 1.x: `peer`, `xForwardedFor` o `forwarded`. */
  clientIpSource?: string;
  /** 1.x: saltos de la cabecera, contando desde la derecha. */
  forwardedHops?: number;
  redirectRoot?: string | null;
  usePermissiveCors?: boolean;
}
interface AjustesAutenticacion {
  defaultUserRoleIds?: Record<string, boolean>;
  maxAppPasswords?: number;
}
interface Escucha {
  id: string;
  name?: string;
  protocol?: string;
  bind?: Record<string, boolean>;
  useTls?: boolean;
  /** 0.16 (en 1.x, `implicitTls`). */
  tlsImplicit?: boolean;
  /** 1.x. */
  implicitTls?: boolean;
}
interface Trazador {
  id: string;
  '@type'?: string;
  enable?: boolean;
}
interface Rol {
  id: string;
  disabledPermissions?: Record<string, boolean>;
}
interface ProveedorAcme {
  id: string;
  directory?: string;
  challengeType?: string;
  contact?: Record<string, boolean>;
}

/* ------------------------------- Utilidades -------------------------------- */

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizarDominio(dominio: string): string {
  return dominio.trim().toLowerCase().replace(/\.$/, '');
}

function partirDireccion(email: string): { email: string; local: string; dominio: string } {
  const limpio = email.trim().toLowerCase();
  const arroba = limpio.lastIndexOf('@');
  if (arroba <= 0 || arroba === limpio.length - 1) {
    throw new HttpError(400, `La dirección «${email}» no es válida.`, 'invalid_email');
  }
  return { email: limpio, local: limpio.slice(0, arroba), dominio: normalizarDominio(limpio.slice(arroba + 1)) };
}

function esNoEncontrado(err: unknown): boolean {
  return err instanceof HttpError && err.code === 'engine_not_found';
}

function esDuplicado(err: unknown): err is ErrorDeObjetoJmap {
  return err instanceof ErrorDeObjetoJmap && err.tipo === 'primaryKeyViolation';
}

/** Id del objeto creado con la clave `clave`, o el error traducido. */
function idCreado(res: ResultadoSet, clave: string, que: string): string {
  const creado = res.created?.[clave];
  if (creado && typeof creado.id === 'string') return creado.id;
  throw errorDeObjeto(res.notCreated?.[clave] ?? { type: 'desconocido' }, que);
}

function comprobarActualizado(res: ResultadoSet, id: string, que: string): void {
  const error = res.notUpdated?.[id];
  if (error) throw errorDeObjeto(error, que);
}

/** Borrado idempotente: «no existe» es éxito; cualquier otro error, no. */
function comprobarBorrado(res: ResultadoSet, id: string, que: string): void {
  const error = res.notDestroyed?.[id];
  if (!error || error.type === 'notFound') return;
  throw errorDeObjeto(error, que);
}

/* ------------------------------ Redes (CIDR) ------------------------------- */

interface Red {
  familia: 4 | 6;
  base: bigint;
  prefijo: number;
}

function ipv4ABig(ip: string): bigint {
  return ip.split('.').reduce((acc, octeto) => (acc << 8n) | BigInt(Number(octeto) & 0xff), 0n);
}

function ipv6ABig(ip: string): bigint {
  let texto = ip;
  const cuadrupla = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(texto);
  if (cuadrupla) {
    const v4 = ipv4ABig(cuadrupla[2]!);
    texto = `${cuadrupla[1]}${((v4 >> 16n) & 0xffffn).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const [cabeza = '', cola] = texto.split('::');
  const delante = cabeza ? cabeza.split(':') : [];
  const detras = cola !== undefined ? (cola ? cola.split(':') : []) : null;
  const grupos =
    detras === null
      ? delante
      : [...delante, ...Array<string>(Math.max(0, 8 - delante.length - detras.length)).fill('0'), ...detras];
  return grupos.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}

function mascara(bits: number, prefijo: number): bigint {
  const todo = (1n << BigInt(bits)) - 1n;
  return prefijo === 0 ? 0n : todo ^ ((1n << BigInt(bits - prefijo)) - 1n);
}

/** «10.203.53.0/24», «fd00::/64» o una IP suelta; null si no es una red. */
export function analizarRed(valor: string): Red | null {
  const [direccionCruda = '', prefijoTexto, sobra] = valor.trim().split('/');
  if (sobra !== undefined) return null;
  const direccion = direccionCruda.replace(/^\[(.*)\]$/, '$1');
  const familia = net.isIP(direccion);
  if (familia !== 4 && familia !== 6) return null;
  const bits = familia === 4 ? 32 : 128;
  if (prefijoTexto !== undefined && !/^\d{1,3}$/.test(prefijoTexto)) return null;
  const prefijo = prefijoTexto === undefined ? bits : Number(prefijoTexto);
  if (prefijo > bits) return null;
  const numero = familia === 4 ? ipv4ABig(direccion) : ipv6ABig(direccion);
  return { familia, base: numero & mascara(bits, prefijo), prefijo };
}

/** ¿La red `a` contiene entera a la red `b`? */
function cubre(a: Red, b: Red): boolean {
  if (a.familia !== b.familia || a.prefijo > b.prefijo) return false;
  return (b.base & mascara(a.familia === 4 ? 32 : 128, a.prefijo)) === a.base;
}

/* ---------------------------- Correo no deseado ---------------------------- */

/** Entrada de una búsqueda en memoria del motor (`x:MemoryLookupKeyValue`). */
interface EntradaBusqueda {
  id: string;
  namespace?: string;
  key?: string;
  value?: string;
}
/** Altas (por clave), cambios (por id) y bajas (ids) de un tipo de objeto. */
interface CambiosDeConjunto {
  create: Record<string, unknown>;
  update: Record<string, unknown>;
  destroy: string[];
}
interface ObjetoSpam {
  id: string;
  name?: string;
  enable?: boolean;
  [propiedad: string]: unknown;
}
interface EtiquetaSpam {
  id: string;
  '@type'?: string;
  tag?: string;
  score?: number;
}
interface LeidoAntispam {
  activo: boolean;
  umbral: number | null;
  /** Reglas de Stalwart (las que no son de Mailway). */
  reglasDeSerie: number;
  reglasMailway: ObjetoSpam[];
  listas: ObjetoSpam[];
  etiquetas: EtiquetaSpam[];
  /** `x:SieveSystemScript` del remitente propio, si existe. */
  guionRemitente: ObjetoSpam | null;
  /** Expresión que elige el guion de la fase DATA (`x:MtaStageData.script`). */
  selectorDatos: unknown;
  /** `x:MtaStageAuth.mustMatchSender`. */
  mismoRemitente: unknown;
  /** `x:DataRetention.expungeTrashAfter` (ms o null). */
  retencion: unknown;
  /** `x:ReportSettings`: qué hace el motor con los informes que llegan a postmaster@. */
  informes: AjustesInformes016 | null;
}

/** must-match-sender activo para todas las sesiones (la expresión de serie). */
const SIEMPRE = { match: {}, else: 'true' };

/** JSON con las claves ordenadas: compara objetos sin depender del orden de sus propiedades. */
function canonico(valor: unknown): string {
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(',')}]`;
  if (valor && typeof valor === 'object') {
    return `{${Object.keys(valor as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico((valor as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(valor ?? null);
}

/** ¿El objeto del motor tiene ya todas las propiedades deseadas (salvo el tipo)? */
function coincide(actual: ObjetoSpam, deseado: Record<string, unknown>): boolean {
  return Object.entries(deseado).every(([k, v]) => k === '@type' || canonico(actual[k]) === canonico(v));
}

/**
 * Lo deseado para un `update`: sin el tipo (no cambia) ni el nombre, que en
 * 0.16 es de solo lectura (con él, el motor rechaza el cambio entero:
 * «invalidPatch: Cannot modify read-only property»; comprobado con 0.16.27).
 */
function paraActualizar(deseado: Record<string, unknown>): Record<string, unknown> {
  const { '@type': _tipo, name: _nombre, ...resto } = deseado;
  return resto;
}

/* --------------------------------- Driver ---------------------------------- */

export class Stalwart016Engine implements MailEngine {
  readonly kind = 'stalwart' as const;

  private readonly jmap: ClienteJmap;
  /** Nombre del dominio → id en el motor. */
  private readonly dominios = new Map<string, string>();
  /** Dirección del buzón → id de su cuenta. */
  private readonly cuentas = new Map<string, string>();
  /** Dirección del alias → id de su lista. */
  private readonly listas = new Map<string, string>();
  /**
   * Cambios guardados que esperan a un reinicio del contenedor, con la marca
   * de arranque del motor cuando se guardaron: cuando la marca cambia, el
   * motor ya ha arrancado de nuevo y el aviso sobra.
   */
  private readonly reinicios: AlmacenReinicios;
  /** Lo último que pidió el panel para el límite de contraseñas de aplicación. */
  private maxAppPasswordsPedido: number | null = null;
  /** Lo último que pidió el panel para el CORS (el estado lo compara si no se le dice otra cosa). */
  private corsPedido: boolean | null = null;
  /**
   * Serie del motor (0.16 o 1.x), la última vez que se vio. Se vuelve a mirar
   * en cada ping (el vigilante, cada minuto) y cada vez que se leen los
   * ajustes: un motor migrado de 0.16 a 1.x con el panel en marcha sigue
   * siendo `jmap016`, así que el detector no cambia de driver y es este el
   * que tiene que notarlo.
   */
  private serieConocida: SerieJmap | null = null;

  private readonly tiempos: TiemposDriver;

  constructor(
    private settings: EngineSettings,
    opciones: { tiempos?: Partial<TiemposDriver>; reinicios?: AlmacenReinicios } = {},
  ) {
    this.tiempos = { ...TIEMPOS, ...opciones.tiempos };
    this.reinicios = opciones.reinicios ?? almacenReiniciosEnMemoria();
    this.jmap = new ClienteJmap({
      url: settings.url,
      usuario: settings.adminUser,
      clave: settings.adminPassword,
      timeoutMs: this.tiempos.limitePeticion,
      esperaTrasLimiteMs: this.tiempos.esperaTrasLimite,
    });
  }

  /* ------------------------------ Transporte ------------------------------- */

  private peticion(llamadas: LlamadaJmap[]): Promise<RespuestasJmap> {
    return this.jmap.peticion(llamadas);
  }

  /** Una sola llamada; devuelve sus argumentos de respuesta. */
  private async uno<T = Argumentos>(metodo: string, argumentos: Argumentos): Promise<T> {
    const respuestas = await this.peticion([[metodo, argumentos, 'c']]);
    return respuestas.de<T>('c');
  }

  private async lista<T>(objeto: string, argumentos: Argumentos): Promise<T[]> {
    const res = await this.uno<ConLista<T>>(`x:${objeto}/get`, argumentos);
    return res.list ?? [];
  }

  /**
   * Todos los objetos de un tipo (con un filtro opcional), por páginas de
   * 500 ordenadas por id ascendente: el único orden en que las páginas de
   * Stalwart 0.16 no se solapan.
   */
  private async listarTodos<T>(objeto: string, propiedades: string[], filtro?: Argumentos): Promise<T[]> {
    const todos: T[] = [];
    for (let posicion = 0; ; posicion += TAM_PAGINA) {
      const res = await this.peticion([
        [
          `x:${objeto}/query`,
          {
            ...(filtro ? { filter: filtro } : {}),
            sort: [{ property: 'id', isAscending: true }],
            position: posicion,
            limit: TAM_PAGINA,
          },
          'q',
        ],
        [
          `x:${objeto}/get`,
          { '#ids': { resultOf: 'q', name: `x:${objeto}/query`, path: '/ids' }, properties: propiedades },
          'g',
        ],
      ]);
      const ids = res.de<ConIds>('q').ids ?? [];
      todos.push(...(res.de<ConLista<T>>('g').list ?? []));
      if (ids.length < TAM_PAGINA) return todos;
    }
  }

  /* ------------------------------ Búsquedas -------------------------------- */

  private async buscarDominio(nombre: string, usarCache = true): Promise<string | null> {
    if (usarCache) {
      const enCache = this.dominios.get(nombre);
      if (enCache) return enCache;
    }
    const res = await this.uno<ConIds>('x:Domain/query', { filter: { name: nombre } });
    const id = res.ids?.[0] ?? null;
    if (id) this.dominios.set(nombre, id);
    else this.dominios.delete(nombre);
    return id;
  }

  private olvidarDominio(nombre: string): void {
    this.dominios.delete(nombre);
    for (const cache of [this.cuentas, this.listas]) {
      for (const email of cache.keys()) if (email.endsWith(`@${nombre}`)) cache.delete(email);
    }
  }

  private async dominioObligatorio(nombre: string): Promise<string> {
    const id = await this.buscarDominio(nombre);
    if (!id) {
      throw new ErrorDeObjetoJmap(
        502,
        `El dominio ${nombre} no existe en el servidor de correo.`,
        'engine_not_found',
        'notFound',
        { type: 'notFound' },
      );
    }
    return id;
  }

  /**
   * Id de la cuenta de un buzón. El nombre de la cuenta es la parte local y
   * se busca junto con el dominio (los dos campos están indexados y la
   * comparación es exacta). Si el id del dominio venía de la caché y no
   * aparece nada, se vuelve a preguntar por el dominio: puede haberse borrado
   * y creado de nuevo con otro id.
   */
  private async buscarCuenta(email: string, usarCache = true): Promise<string | null> {
    const { email: direccion, local, dominio } = partirDireccion(email);
    if (usarCache) {
      const enCache = this.cuentas.get(direccion);
      if (enCache) return enCache;
    }
    const dominioEnCache = this.dominios.has(dominio);
    let dominioId = await this.buscarDominio(dominio);
    for (let intento = 0; intento < 2 && dominioId; intento++) {
      const res = await this.uno<ConIds>('x:Account/query', { filter: { name: local, domainId: dominioId } });
      const id = res.ids?.[0];
      if (id) {
        this.cuentas.set(direccion, id);
        return id;
      }
      if (!dominioEnCache || intento > 0) break;
      const antes: string = dominioId;
      dominioId = await this.buscarDominio(dominio, false);
      if (dominioId === antes) break;
    }
    this.cuentas.delete(direccion);
    return null;
  }

  private async cuentaObligatoria(email: string): Promise<string> {
    const id = await this.buscarCuenta(email);
    if (!id) {
      throw new ErrorDeObjetoJmap(
        502,
        `El buzón ${email.trim().toLowerCase()} no existe en el servidor de correo.`,
        'engine_not_found',
        'notFound',
        { type: 'notFound' },
      );
    }
    return id;
  }

  /**
   * Ejecuta una operación sobre la cuenta de un buzón. Si el id venía de la
   * caché y el motor ya no lo conoce, se busca de nuevo y se repite una vez.
   */
  private async sobreCuenta<T>(email: string, operacion: (id: string) => Promise<T>): Promise<T> {
    const direccion = email.trim().toLowerCase();
    const enCache = this.cuentas.has(direccion);
    const id = await this.cuentaObligatoria(direccion);
    try {
      return await operacion(id);
    } catch (err) {
      if (!enCache || !esNoEncontrado(err)) throw err;
      this.cuentas.delete(direccion);
      const nuevo = await this.cuentaObligatoria(direccion);
      if (nuevo === id) throw err;
      return operacion(nuevo);
    }
  }

  /**
   * Id de la lista de un alias. `MailingList/query` solo filtra por texto: se
   * busca por la parte local y se confirma la dirección completa. Con
   * `exhaustiva`, si el texto no la encuentra se repasan todas las listas: un
   * borrado no puede dar por desaparecido un alias que sigue recibiendo correo.
   */
  private async buscarLista(email: string, exhaustiva: boolean): Promise<string | null> {
    const { email: direccion, local } = partirDireccion(email);
    const enCache = this.listas.get(direccion);
    if (enCache) return enCache;
    const res = await this.peticion([
      ['x:MailingList/query', { filter: { text: local } }, 'q'],
      [
        'x:MailingList/get',
        { '#ids': { resultOf: 'q', name: 'x:MailingList/query', path: '/ids' }, properties: ['emailAddress'] },
        'g',
      ],
    ]);
    let encontrada = (res.de<ConLista<ListaJmap>>('g').list ?? []).find(
      (l) => l.emailAddress?.toLowerCase() === direccion,
    );
    if (!encontrada && exhaustiva) {
      encontrada = (await this.listarTodos<ListaJmap>('MailingList', ['emailAddress'])).find(
        (l) => l.emailAddress?.toLowerCase() === direccion,
      );
    }
    if (!encontrada) return null;
    this.listas.set(direccion, encontrada.id);
    return encontrada.id;
  }

  /* ------------------------------- Series ---------------------------------- */

  /**
   * Anota la serie de lo leído de `x:Http` (con PROPIEDADES_SERIE_HTTP).
   * Si no la dice, pregunta por `x:Exchange`, que solo existe en 1.x (en 0.16
   * es un método desconocido).
   */
  private async anotarSerie(http: AjustesHttp | undefined): Promise<SerieJmap> {
    let serie = serieDeHttp(http);
    if (!serie) {
      try {
        const res = await this.peticion([['x:Exchange/get', { ids: ['singleton'], properties: ['enable'] }, 'e']]);
        res.de('e');
        serie = '1';
      } catch (err) {
        // Sin conexión o sin credenciales no se sabe nada: que lo diga quien llamó.
        if (!(err instanceof RutaDeGestionAusente)) throw err;
        serie = '0.16';
      }
    }
    this.serieConocida = serie;
    return serie;
  }

  /**
   * Serie del motor: la conocida o, si aún no se sabe (o `releer`),
   * preguntándola. Lo que escribe nombres que cambian entre series la relee:
   * un motor migrado de 0.16 a 1.x con el panel en marcha rechazaría los
   * nombres de antes hasta el siguiente ping.
   */
  private async serie(releer = false): Promise<SerieJmap> {
    if (this.serieConocida && !releer) return this.serieConocida;
    const [http] = await this.lista<AjustesHttp>('Http', { ids: ['singleton'], properties: PROPIEDADES_SERIE_HTTP });
    return this.anotarSerie(http);
  }

  /* ------------------------------- Contrato -------------------------------- */

  async detectApi(): Promise<EngineApi> {
    return 'jmap016';
  }

  async detectSerie(): Promise<EngineSerie> {
    return this.serie();
  }

  async ping(): Promise<EngineHealth> {
    try {
      const sesion = await this.jmap.sesion();
      if (!ofreceGestion(sesion)) {
        // Stalwart 0.15 también sirve /jmap/session, pero sin la gestión.
        throw new RutaDeGestionAusente(
          `El servidor de correo responde en ${this.jmap.base}, pero sin la API de gestión de Stalwart 0.16 o 1.x (${CAPACIDAD_STALWART}).`,
        );
      }
      // La sesión la da cualquier cuenta; los ajustes, solo la administración.
      // De paso, la serie: el motor puede haberse migrado de 0.16 a 1.x.
      const res = await this.peticion([
        ['x:SystemSettings/get', { ids: ['singleton'], properties: ['defaultHostname'] }, 's'],
        ['x:Http/get', { ids: ['singleton'], properties: PROPIEDADES_SERIE_HTTP }, 'h'],
      ]);
      res.de('s');
      const serie = await this.anotarSerie(res.de<ConLista<AjustesHttp>>('h').list?.[0]);
      return { ok: true, api: 'jmap016', serie };
    } catch (err) {
      // Otra versión del motor no es «caído»: el detector debe enterarse.
      if (err instanceof RutaDeGestionAusente) throw err;
      return {
        ok: false,
        api: 'jmap016',
        ...(this.serieConocida ? { serie: this.serieConocida } : {}),
        detail: (err as Error).message,
      };
    }
  }

  async createDomain(domain: string): Promise<void> {
    const nombre = normalizarDominio(domain);
    const res = await this.uno<ResultadoSet>('x:Domain/set', {
      create: {
        d: {
          name: nombre,
          description: DESCRIPCION_DOMINIO,
          // DKIM automático: el motor crea las claves (Ed25519 y RSA) en una
          // tarea, sin rotación mientras el DNS sea manual.
          dkimManagement: { '@type': 'Automatic' },
          dnsManagement: { '@type': 'Manual' },
          certificateManagement: { '@type': 'Manual' },
          subAddressing: { '@type': 'Enabled' },
        },
      },
    });
    try {
      this.dominios.set(nombre, idCreado(res, 'd', `el dominio ${nombre}`));
    } catch (err) {
      if (!esDuplicado(err)) throw err;
      // Un dominio que ya existe en el motor (huérfano de un borrado
      // interrumpido, o migrado desde 0.15) se adopta: el panel es la fuente
      // de verdad. Solo si existe CON ESE NOMBRE: un alias de otro dominio
      // también choca y ese no es suyo.
      if (!(await this.buscarDominio(nombre, false))) {
        throw upstream(
          `El servidor de correo no puede dar de alta ${nombre}: ese nombre ya lo usa otro dominio como alias.`,
          'engine_exists',
        );
      }
    }
  }

  async setCatchAll(domain: string, address: string | null): Promise<void> {
    const nombre = normalizarDominio(domain);
    const id = await this.dominioObligatorio(nombre);
    const res = await this.uno<ResultadoSet>('x:Domain/set', { update: { [id]: { catchAllAddress: address } } });
    comprobarActualizado(res, id, `el dominio ${nombre}`);
  }

  async deleteDomain(domain: string): Promise<void> {
    const nombre = normalizarDominio(domain);
    const que = `el dominio ${nombre}`;
    for (let intento = 0; intento < 3; intento++) {
      const id = await this.buscarDominio(nombre, intento === 0);
      if (!id) {
        this.olvidarDominio(nombre);
        return;
      }
      const res = await this.uno<ResultadoSet>('x:Domain/set', { destroy: [id] });
      const error = res.notDestroyed?.[id];
      if (!error) {
        this.olvidarDominio(nombre);
        return;
      }
      if (error.type === 'notFound') {
        // Id de la caché ya obsoleto: se vuelve a buscar por el nombre.
        this.olvidarDominio(nombre);
        continue;
      }
      const enlazados = error.linkedObjects ?? [];
      if (
        error.type === 'objectIsLinked' &&
        enlazados.length > 0 &&
        enlazados.every((e) => e.object === 'DkimSignature')
      ) {
        // Las firmas DKIM son del dominio y se van con él. Solo se borran
        // cuando son lo ÚNICO que lo retiene: si quedan buzones o alias, el
        // dominio sigue en uso y conserva sus claves (y su DNS sigue valiendo).
        const borrado = await this.uno<ResultadoSet>('x:DkimSignature/set', {
          destroy: enlazados.map((e) => e.id),
        });
        for (const e of enlazados) comprobarBorrado(borrado, e.id, `la firma DKIM ${e.id} de ${nombre}`);
        continue;
      }
      throw errorDeObjeto(error, que);
    }
    throw upstream(`El servidor de correo no ha terminado de eliminar ${que}. Vuelve a intentarlo.`, 'engine_error');
  }

  async ensureDkim(domain: string, _selector: string): Promise<void> {
    // El selector lo pone el motor (`v1-rsa-AAAAMMDD`…), como en 0.15: los
    // registros salen de getDnsRecords, que ya lleva el que usa de verdad.
    const nombre = normalizarDominio(domain);
    const id = await this.dominioObligatorio(nombre);
    const estado = await this.estadoDkim(id, nombre);
    if (estado.faltan.length === 0) return;

    if (estado.manual) {
      // Pasar a automático programa la tarea DKIM, que crea solo los
      // algoritmos que faltan (las claves que ya hay se conservan).
      const res = await this.uno<ResultadoSet>('x:Domain/set', {
        update: { [id]: { dkimManagement: { '@type': 'Automatic' } } },
      });
      comprobarActualizado(res, id, `el dominio ${nombre}`);
      await this.esperarDkim(id, nombre, this.tiempos.esperaDkim);
      return;
    }

    // En automático, el alta del dominio ya programó la tarea: justo después
    // de createDomain las claves aún no están. Se le da un margen antes de
    // programar otra, para no tener dos tareas creando las mismas claves.
    if (await this.esperarDkim(id, nombre, this.tiempos.esperaTareaEnCurso)) return;
    const res = await this.uno<ResultadoSet>('x:Task/set', {
      create: {
        t: {
          '@type': 'DkimManagement',
          domainId: id,
          status: { '@type': 'Pending', due: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') },
        },
      },
    });
    idCreado(res, 't', `la tarea DKIM de ${nombre}`);
    await this.esperarDkim(id, nombre, this.tiempos.esperaDkim);
  }

  /**
   * La generación es asíncrona (una tarea del motor). Se espera un poco para
   * que la ficha del dominio ya muestre los registros DKIM, pero sin fallar si
   * tarda más: la tarea sigue y los registros aparecerán al volver a mirar.
   * true si ya están todas las claves.
   */
  private async esperarDkim(id: string, nombre: string, ms: number): Promise<boolean> {
    const limite = Date.now() + ms;
    while (Date.now() < limite) {
      await esperar(this.tiempos.intervaloDkim);
      if ((await this.estadoDkim(id, nombre)).faltan.length === 0) return true;
    }
    return false;
  }

  private async estadoDkim(dominioId: string, nombre: string): Promise<{ manual: boolean; faltan: string[] }> {
    const res = await this.peticion([
      ['x:Domain/get', { ids: [dominioId], properties: ['dkimManagement'] }, 'd'],
      ['x:DkimSignature/query', { filter: { domainId: dominioId } }, 'q'],
      [
        'x:DkimSignature/get',
        { '#ids': { resultOf: 'q', name: 'x:DkimSignature/query', path: '/ids' }, properties: ['@type', 'stage'] },
        'g',
      ],
    ]);
    const dominio = res.de<ConLista<DominioJmap>>('d').list?.[0];
    if (!dominio) {
      this.olvidarDominio(nombre);
      throw errorDeObjeto({ type: 'notFound' }, `el dominio ${nombre}`);
    }
    const gestion = dominio.dkimManagement;
    const manual = gestion?.['@type'] !== 'Automatic';
    const esperados =
      !manual && gestion?.algorithms
        ? Object.entries(gestion.algorithms)
            .filter(([, si]) => si)
            .map(([algoritmo]) => algoritmo)
        : ALGORITMOS_DKIM;
    const presentes = new Set(
      (res.de<ConLista<FirmaDkim>>('g').list ?? []).filter((f) => f.stage !== 'retired').map((f) => f['@type']),
    );
    return { manual, faltan: esperados.filter((a) => !presentes.has(a)) };
  }

  async getDnsRecords(domain: string): Promise<EngineDnsRecord[]> {
    const nombre = normalizarDominio(domain);
    return analizarZonaBind(await this.zonaDeDominio(nombre));
  }

  private async zonaDeDominio(nombre: string): Promise<string> {
    for (let intento = 0; intento < 2; intento++) {
      const id = await this.dominioObligatorio(nombre);
      const res = await this.uno<ConLista<DominioJmap>>('x:Domain/get', { ids: [id], properties: ['dnsZoneFile'] });
      const zona = res.list?.[0]?.dnsZoneFile;
      if (typeof zona === 'string') return zona;
      // Id obsoleto en la caché: el dominio se ha vuelto a crear.
      this.olvidarDominio(nombre);
    }
    throw errorDeObjeto({ type: 'notFound' }, `el dominio ${nombre}`);
  }

  /**
   * El fichero de zona se calcula con la configuración CARGADA del motor
   * (`core.network.server_name`), no con la guardada: el destino de su MX es
   * el nombre que usa de verdad. Se mira en el dominio por defecto, que con
   * los ajustes recomendados es el reservado del servidor.
   */
  async getRunningHostname(): Promise<string | null> {
    const [ajustes] = await this.lista<AjustesSistema>('SystemSettings', {
      ids: ['singleton'],
      properties: ['defaultDomainId'],
    });
    let id = ajustes?.defaultDomainId ?? null;
    if (!id) {
      const res = await this.uno<ConIds>('x:Domain/query', {
        sort: [{ property: 'id', isAscending: true }],
        limit: 1,
      });
      id = res.ids?.[0] ?? null;
    }
    if (!id) return null;
    const [dominio] = await this.lista<DominioJmap>('Domain', { ids: [id], properties: ['dnsZoneFile'] });
    if (typeof dominio?.dnsZoneFile !== 'string') return null;
    const mx = analizarZonaBind(dominio.dnsZoneFile)
      .filter((r) => r.type === 'MX')
      .map((r) => {
        const partes = r.content.trim().split(/\s+/);
        return { prioridad: Number(partes[0]), destino: partes[partes.length - 1] ?? '' };
      })
      .sort((a, b) => a.prioridad - b.prioridad)[0];
    return normalizeHostname(mx?.destino ?? '') || null;
  }

  async createMailbox(input: CreateMailboxInput): Promise<void> {
    const { email, local, dominio } = partirDireccion(input.email);
    const dominioId = await this.dominioObligatorio(dominio);
    const estado = {
      description: input.displayName?.trim() || null,
      credentials: { '0': { '@type': 'Password', secret: input.passwordHash } },
      // Sin cuota = sin límite (el motor trata la ausencia como 0, ilimitado).
      quotas: input.quotaBytes && input.quotaBytes > 0 ? { maxDiskQuota: input.quotaBytes } : {},
      roles: { '@type': 'User' },
      permissions: { '@type': 'Inherit' },
      aliases: {},
    };
    const res = await this.uno<ResultadoSet>('x:Account/set', {
      create: {
        a: {
          '@type': 'User',
          name: local,
          domainId: dominioId,
          ...estado,
          encryptionAtRest: { '@type': 'Disabled' },
          memberGroupIds: {},
        },
      },
    });
    try {
      this.cuentas.set(email, idCreado(res, 'a', `el buzón ${email}`));
      return;
    } catch (err) {
      if (!esDuplicado(err)) throw err;
      const existente = err.objeto;
      if (existente?.object !== 'Account') {
        // La dirección es de un alias (o de otra cosa): no es un buzón huérfano.
        throw upstream(
          `El servidor de correo no puede crear el buzón ${email}: la dirección ya la usa un alias.`,
          'engine_exists',
        );
      }
      // Solo se adopta un huérfano limpio: la cuenta se llama así y no tiene
      // otras direcciones. Tras un cambio de dominio, la cuenta de un buzón
      // que aún entra con su usuario viejo tiene esta dirección como alias;
      // adoptarla al dar de alta otra vez la dirección entregaría a otra
      // persona el buzón con todo su correo.
      const [cuenta] = await this.lista<CuentaJmap>('Account', {
        ids: [existente.id],
        properties: ['emailAddress', 'aliases'],
      });
      const otras = Object.values(cuenta?.aliases ?? {}).length > 0;
      if (cuenta?.emailAddress?.toLowerCase() !== email || otras) {
        throw upstream(
          'El servidor de correo ya tiene un usuario con ese nombre y otras direcciones: no se adopta.',
          'engine_exists',
        );
      }
      // Buzón huérfano en el motor (existía allí pero no en el panel): se
      // adopta y se deja exactamente como lo pide el panel. Sustituir la lista
      // de credenciales entera deja solo la contraseña nueva: las contraseñas
      // de aplicación antiguas desaparecen. También se reactiva.
      const actualizado = await this.uno<ResultadoSet>('x:Account/set', { update: { [existente.id]: estado } });
      comprobarActualizado(actualizado, existente.id, `el buzón ${email}`);
      this.cuentas.set(email, existente.id);
    }
  }

  async setMailboxPassword(email: string, passwordHash: string): Promise<void> {
    await this.sobreCuenta(email, async (id) => {
      const [cuenta] = await this.lista<CuentaJmap>('Account', { ids: [id], properties: ['credentials'] });
      if (!cuenta) throw errorDeObjeto({ type: 'notFound' }, `el buzón ${email}`);
      const credenciales = Object.entries(cuenta.credentials ?? {});
      const principal = credenciales.find(([, c]) => c['@type'] === 'Password');
      // Solo se toca el secreto de la credencial principal: conserva su id y
      // las contraseñas de aplicación siguen valiendo. Si no tuviera (cuenta
      // creada fuera del panel), se añade al final de la lista.
      const cambio = principal
        ? { [`credentials/${principal[0]}/secret`]: passwordHash }
        : { [`credentials/${credenciales.length}`]: { '@type': 'Password', secret: passwordHash } };
      const res = await this.uno<ResultadoSet>('x:Account/set', { update: { [id]: cambio } });
      comprobarActualizado(res, id, `el buzón ${email}`);
    });
  }

  async updateMailbox(email: string, patch: UpdateMailboxPatch): Promise<void> {
    const cambio: Argumentos = {};
    if (patch.displayName !== undefined) cambio.description = patch.displayName.trim() || null;
    if (patch.quotaBytes !== undefined) {
      cambio['quotas/maxDiskQuota'] = patch.quotaBytes > 0 ? patch.quotaBytes : null;
    }
    if (patch.suspended !== undefined) {
      // Suspender = quitar el permiso de autenticarse, como hace el SCIM del
      // propio Stalwart con active=false: no entra por IMAP, SMTP ni webmail
      // y el correo le sigue llegando. En 0.16 no hay un permiso aparte para
      // OAuth (0.15 tenía authenticate-oauth): Server::authenticate exige
      // `authenticate` con cualquier credencial, también un token OAuth, una
      // clave de API o una contraseña de aplicación (crates/common/src/auth/
      // authentication.rs, v0.16.25).
      cambio.permissions = patch.suspended
        ? { '@type': 'Merge', enabledPermissions: {}, disabledPermissions: { authenticate: true } }
        : { '@type': 'Inherit' };
    }
    if (Object.keys(cambio).length === 0) return;
    await this.sobreCuenta(email, async (id) => {
      const res = await this.uno<ResultadoSet>('x:Account/set', { update: { [id]: cambio } });
      comprobarActualizado(res, id, `el buzón ${email}`);
    });
  }

  async deleteMailbox(email: string): Promise<void> {
    const direccion = email.trim().toLowerCase();
    for (let intento = 0; intento < 2; intento++) {
      const id = await this.buscarCuenta(direccion, intento === 0);
      if (!id) return;
      const res = await this.uno<ResultadoSet>('x:Account/set', { destroy: [id] });
      this.cuentas.delete(direccion);
      if (res.notDestroyed?.[id]?.type === 'notFound') continue;
      comprobarBorrado(res, id, `el buzón ${direccion}`);
      return;
    }
  }

  async upsertAlias(alias: string, destinations: string[], externalDestinations: string[] = []): Promise<void> {
    const { email, local, dominio } = partirDireccion(alias);
    // En 0.16 una lista no distingue destinos internos y externos (ni comprueba
    // que existan): el panel ya valida los internos antes de llegar aquí.
    const recipients: Record<string, boolean> = {};
    for (const destino of [...destinations, ...externalDestinations]) {
      const limpio = destino.trim().toLowerCase();
      if (limpio) recipients[limpio] = true;
    }
    const que = `el alias ${email}`;

    // Si ya existe, se sustituyen los destinos con UNA sola actualización: el
    // alias nunca desaparece del motor (borrar y recrear lo dejaba fuera si el
    // alta fallaba, y el correo rebotaba).
    for (let intento = 0; intento < 2; intento++) {
      const id = await this.buscarLista(email, false);
      if (!id) break;
      const res = await this.uno<ResultadoSet>('x:MailingList/set', { update: { [id]: { recipients } } });
      if (res.notUpdated?.[id]?.type === 'notFound') {
        this.listas.delete(email);
        continue;
      }
      comprobarActualizado(res, id, que);
      return;
    }

    const dominioId = await this.dominioObligatorio(dominio);
    const res = await this.uno<ResultadoSet>('x:MailingList/set', {
      create: { l: { name: local, domainId: dominioId, description: DESCRIPCION_ALIAS, recipients } },
    });
    try {
      this.listas.set(email, idCreado(res, 'l', que));
    } catch (err) {
      if (!esDuplicado(err)) throw err;
      const existente = err.objeto;
      if (existente?.object !== 'MailingList') {
        throw upstream(`El servidor de correo no puede crear ${que}: la dirección ya es un buzón.`, 'engine_exists');
      }
      // La búsqueda por texto no la encontró (u otra petición la creó a la
      // vez): el propio duplicado dice cuál es, y se actualiza esa.
      const actualizado = await this.uno<ResultadoSet>('x:MailingList/set', {
        update: { [existente.id]: { recipients } },
      });
      comprobarActualizado(actualizado, existente.id, que);
      this.listas.set(email, existente.id);
    }
  }

  async deleteAlias(alias: string): Promise<void> {
    const { email } = partirDireccion(alias);
    for (let intento = 0; intento < 2; intento++) {
      const id = await this.buscarLista(email, true);
      if (!id) return;
      const res = await this.uno<ResultadoSet>('x:MailingList/set', { destroy: [id] });
      this.listas.delete(email);
      if (res.notDestroyed?.[id]?.type === 'notFound') continue;
      comprobarBorrado(res, id, `el alias ${email}`);
      return;
    }
  }

  /** 0.16 devuelve los secretos enmascarados («****»): no hay nada que capturar. */
  async readMailboxCredentials(_email: string): Promise<MailboxCredentials | null> {
    return null;
  }

  async listDirectory(): Promise<EngineDirectory> {
    const dominios = await this.listarTodos<DominioJmap>('Domain', ['name']);
    const cuentas = await this.listarTodos<CuentaJmap>('Account', ['@type', 'emailAddress']);
    const listas = await this.listarTodos<ListaJmap>('MailingList', ['emailAddress']);
    const unicos = (valores: (string | undefined)[]) =>
      [...new Set(valores.filter((v): v is string => !!v).map((v) => v.toLowerCase()))].sort();
    return {
      domains: unicos(dominios.map((d) => d.name)),
      // Los grupos también son cuentas, pero no son buzones.
      accounts: unicos(cuentas.filter((c) => c['@type'] !== 'Group').map((c) => c.emailAddress)),
      lists: unicos(listas.map((l) => l.emailAddress)),
    };
  }

  async getMailboxUsage(): Promise<Map<string, number>> {
    const uso = new Map<string, number>();
    const cuentas = await this.listarTodos<CuentaJmap>('Account', ['@type', 'emailAddress', 'usedDiskQuota']);
    for (const cuenta of cuentas) {
      if (cuenta['@type'] === 'Group' || !cuenta.emailAddress) continue;
      uso.set(cuenta.emailAddress.toLowerCase(), typeof cuenta.usedDiskQuota === 'number' ? cuenta.usedDiskQuota : 0);
    }
    return uso;
  }

  /* ------------------------------- Ajustes --------------------------------- */

  /** Lo que mira Mailway del motor, en una sola petición (más las redes). */
  private async leerAjustes(): Promise<{
    serie: SerieJmap;
    sistema: AjustesSistema;
    http: AjustesHttp;
    autenticacion: AjustesAutenticacion;
    seguridad: AjustesBloqueo;
    escuchas: Escucha[];
    trazadores: Trazador[];
    roles: Rol[];
    redes: string[];
  }> {
    const res = await this.peticion([
      ['x:SystemSettings/get', { ids: ['singleton'] }, 's'],
      [
        'x:Http/get',
        {
          ids: ['singleton'],
          properties: [...PROPIEDADES_SERIE_HTTP, 'forwardedHops', 'redirectRoot', 'usePermissiveCors'],
        },
        'h',
      ],
      ['x:Authentication/get', { ids: ['singleton'], properties: ['defaultUserRoleIds', 'maxAppPasswords'] }, 'a'],
      ['x:Security/get', { ids: ['singleton'], properties: [...PERIODOS_BLOQUEO] }, 'g'],
      // Con el nombre de cada serie: el que no existe se omite.
      [
        'x:NetworkListener/get',
        { ids: null, properties: ['name', 'protocol', 'bind', 'useTls', 'tlsImplicit', 'implicitTls'] },
        'l',
      ],
      ['x:Tracer/get', { ids: null, properties: ['@type', 'enable'] }, 't'],
      ['x:Role/get', { ids: null, properties: ['disabledPermissions'] }, 'r'],
    ]);
    const http = res.de<ConLista<AjustesHttp>>('h').list?.[0] ?? {};
    const serie = await this.anotarSerie(http);
    const redes = await this.listarTodos<{ address?: string }>('AllowedIp', ['address']);
    return {
      serie,
      sistema: res.de<ConLista<AjustesSistema>>('s').list?.[0] ?? {},
      http,
      autenticacion: res.de<ConLista<AjustesAutenticacion>>('a').list?.[0] ?? {},
      seguridad: res.de<ConLista<AjustesBloqueo>>('g').list?.[0] ?? {},
      escuchas: res.de<ConLista<Escucha>>('l').list ?? [],
      trazadores: res.de<ConLista<Trazador>>('t').list ?? [],
      roles: res.de<ConLista<Rol>>('r').list ?? [],
      redes: redes.map((r) => r.address ?? '').filter(Boolean),
    };
  }

  /** ¿Admite el motor metadatos propios de un programa? La 0.16 no los tiene. */
  private async metadatosAbiertos(serie: SerieJmap): Promise<boolean> {
    if (serie !== '1') return false;
    const res = await this.uno<ConLista<{ vendorNamespaces?: boolean; privateMetadata?: boolean; dataTypes?: Record<string, boolean> }>>(
      'x:Metadata/get',
      { ids: ['singleton'], properties: Object.keys(METADATOS_CERRADOS) },
    );
    const m = res.list?.[0];
    return !!m && (m.vendorNamespaces !== false || m.privateMetadata !== false || Object.values(m.dataTypes ?? {}).some(Boolean));
  }

  /** ¿Hay una escucha SMTP en el 587 con STARTTLS? */
  private static tiene587(escuchas: Escucha[]): boolean {
    return escuchas.some(
      (e) =>
        e.protocol === 'smtp' &&
        (e.implicitTls ?? e.tlsImplicit) !== true &&
        Object.entries(e.bind ?? {}).some(([direccion, si]) => si && /:587$/.test(direccion)),
    );
  }

  /** Roles que reciben por defecto las cuentas de usuario. */
  private static rolesDeUsuario(autenticacion: AjustesAutenticacion, roles: Rol[]): Rol[] {
    const ids = Object.entries(autenticacion.defaultUserRoleIds ?? {})
      .filter(([, si]) => si)
      .map(([id]) => id);
    return roles.filter((r) => ids.includes(r.id));
  }

  private static autoservicioBloqueado(http: AjustesHttp, roles: Rol[]): boolean {
    return (
      http.redirectRoot === null &&
      roles.length > 0 &&
      roles.every((r) => PERMISOS_AUTOSERVICIO.every((p) => r.disabledPermissions?.[p] === true))
    );
  }

  /**
   * Marca del arranque en curso del motor y cuándo arrancó. En un nodo único,
   * `lastRenewal` del nodo se fija al arrancar (comprobado: cambia con cada
   * `docker restart` y no se renueva después), así que sirve para saber si el
   * motor ha reiniciado desde que se guardó un cambio que lo exige. null si no
   * se puede leer.
   */
  private async arranqueDelMotor(): Promise<{ marca: string | null; arrancadoEn: number | null }> {
    try {
      const nodos = await this.lista<{ nodeId?: number; lastRenewal?: string }>('ClusterNode', { ids: null });
      if (nodos.length === 0) return { marca: null, arrancadoEn: null };
      const marca = nodos
        .map((n) => `${n.nodeId ?? '?'}@${n.lastRenewal ?? '?'}`)
        .sort()
        .join(',');
      const tiempos = nodos.map((n) => Date.parse(n.lastRenewal ?? '')).filter((t) => Number.isFinite(t));
      return { marca, arrancadoEn: tiempos.length > 0 ? Math.max(...tiempos) : null };
    } catch {
      return { marca: null, arrancadoEn: null };
    }
  }

  private async marcaDeArranque(): Promise<string | null> {
    return (await this.arranqueDelMotor()).marca;
  }

  private async pendientesActuales(): Promise<string[]> {
    const pendientes = this.reinicios.leer();
    const claves = Object.keys(pendientes);
    if (claves.length === 0) return [];
    const { marca, arrancadoEn } = await this.arranqueDelMotor();
    for (const clave of claves) {
      const aviso = pendientes[clave]!;
      const reiniciado =
        aviso.marca !== null && marca !== null
          ? marca !== aviso.marca
          : // Sin la marca de entonces (o de ahora), basta con que el motor haya
            // arrancado después de guardarlo: si no, el aviso no se iría nunca.
            arrancadoEn !== null && arrancadoEn > aviso.guardadoEn;
      // Ya ha reiniciado desde que se guardó, o es un aviso que esta versión
      // del panel ya no conoce.
      if (!AVISOS_REINICIO[clave] || reiniciado) delete pendientes[clave];
    }
    if (Object.keys(pendientes).length !== claves.length) this.reinicios.guardar(pendientes);
    return Object.keys(pendientes).map((clave) => AVISOS_REINICIO[clave]!);
  }

  private anotarReinicio(clave: string, marca: string | null): void {
    this.reinicios.guardar({ ...this.reinicios.leer(), [clave]: { marca, guardadoEn: Date.now() } });
  }

  private olvidarReinicio(clave: string): void {
    const pendientes = this.reinicios.leer();
    if (!(clave in pendientes)) return;
    delete pendientes[clave];
    this.reinicios.guardar(pendientes);
  }

  async applyRecommended(input: RecommendedInput): Promise<EngineReloadResult> {
    const hostname = normalizeHostname(input.hostname);
    if (!isValidHostname(hostname)) {
      // Sería el dominio por defecto del motor y el destino de todos los MX.
      throw new HttpError(400, `El nombre del servidor de correo «${input.hostname}» no es válido.`, 'invalid_hostname');
    }
    const errors: string[] = [];
    const warnings: string[] = [];
    this.maxAppPasswordsPedido = input.maxAppPasswords;
    this.corsPedido = input.permissiveCors;

    // Cada ajuste por separado: si uno falla (una red mal escrita), el resto
    // se aplica igual y el fallo vuelve en `errors`. Un fallo de conexión o
    // de credenciales sí corta: no se puede aplicar nada.
    const intentar = async (tarea: () => Promise<void>): Promise<void> => {
      try {
        await tarea();
      } catch (err) {
        if (!(err instanceof ErrorDeObjetoJmap)) throw err;
        errors.push(err.message);
      }
    };

    const ajustes = await this.leerAjustes();

    // 1. Dominio reservado del servidor como dominio por defecto. El motor
    //    exige uno; si fuera el de un cliente, ese dominio ya no se podría
    //    borrar (los ajustes lo enlazan). Además da un fichero de zona estable
    //    del que leer el nombre en ejecución.
    let reservadoId = await this.buscarDominio(hostname, false);
    if (!reservadoId) {
      await intentar(async () => {
        const res = await this.uno<ResultadoSet>('x:Domain/set', {
          create: {
            r: {
              name: hostname,
              description: DESCRIPCION_RESERVADO,
              // Nadie envía correo con este dominio: sin claves DKIM que rotar.
              dkimManagement: { '@type': 'Manual' },
              dnsManagement: { '@type': 'Manual' },
              certificateManagement: { '@type': 'Manual' },
            },
          },
        });
        try {
          reservadoId = idCreado(res, 'r', `el dominio reservado ${hostname}`);
        } catch (err) {
          if (!esDuplicado(err)) throw err;
          reservadoId = await this.buscarDominio(hostname, false);
          if (!reservadoId) throw err;
        }
        this.dominios.set(hostname, reservadoId);
      });
    }

    // 2. Nombre del servidor, dominio por defecto y anuncio del 587 (los SRV
    //    `_submission._tcp` y la autoconfiguración del propio motor).
    const sistema: Argumentos = {};
    if (ajustes.sistema.defaultHostname !== hostname) sistema.defaultHostname = hostname;
    if (reservadoId && ajustes.sistema.defaultDomainId !== reservadoId) sistema.defaultDomainId = reservadoId;
    if (ajustes.sistema.services?.smtp?.cleartext !== true) sistema['services/smtp/cleartext'] = true;

    // 3. IP real detrás de Traefik, sin la redirección de la raíz al
    //    autoservicio del motor y CORS permisivo solo mientras algún cliente
    //    use el correo web nuevo (que habla JMAP con el motor desde otro
    //    origen). Es global (Access-Control-Allow-Origin: *, sin credenciales
    //    de cookie): no se deja abierto sin necesidad.
    const http: Argumentos = {};
    if (!ipRealPorCabecera(ajustes.http, ajustes.serie)) {
      if (ajustes.serie === '0.16') http.useXForwarded = true;
      else Object.assign(http, IP_REAL_1);
    }
    if (ajustes.http.redirectRoot !== null) http.redirectRoot = null;
    if ((ajustes.http.usePermissiveCors === true) !== input.permissiveCors) {
      http.usePermissiveCors = input.permissiveCors;
    }

    // 4. Contraseñas de aplicación: el motor admite 5 por buzón por defecto y
    //    Mailway usa una por dispositivo, por clave de API y por formulario.
    const autenticacion: Argumentos = {};
    if ((ajustes.autenticacion.maxAppPasswords ?? 0) < input.maxAppPasswords) {
      autenticacion.maxAppPasswords = input.maxAppPasswords;
    }

    // 5. Los bloqueos automáticos de IPs caducan (engine/bloqueos.ts). Los que
    //    ya hubiera sin fecha de fin los retira syncAutoBans().
    const seguridad: Argumentos = { ...periodosPorCorregir(ajustes.seguridad) };

    const llamadas: [LlamadaJmap, string][] = [];
    if (Object.keys(sistema).length) {
      llamadas.push([['x:SystemSettings/set', { update: { singleton: sistema } }, 's'], 'los ajustes del sistema']);
    }
    if (Object.keys(http).length) {
      llamadas.push([['x:Http/set', { update: { singleton: http } }, 'h'], 'los ajustes HTTP']);
    }
    if (Object.keys(autenticacion).length) {
      llamadas.push([
        ['x:Authentication/set', { update: { singleton: autenticacion } }, 'a'],
        'los ajustes de autenticación',
      ]);
    }
    if (Object.keys(seguridad).length) {
      llamadas.push([['x:Security/set', { update: { singleton: seguridad } }, 'g'], 'los ajustes de seguridad']);
    }

    //    Con Bulwark, los metadatos del motor, cerrados (METADATOS_CERRADOS).
    if (input.permissiveCors && (await this.metadatosAbiertos(ajustes.serie))) {
      llamadas.push([['x:Metadata/set', { update: { singleton: METADATOS_CERRADOS } }, 'm'], 'los metadatos de los buzones']);
    }

    // 6. Redes exentas del bloqueo automático (solo las que falten: una red
    //    más amplia ya dada de alta también vale).
    const existentes = ajustes.redes.map(analizarRed).filter((r): r is Red => r !== null);
    const nuevas: Record<string, Argumentos> = {};
    for (const [i, red] of input.trustedNetworks.entries()) {
      const analizada = analizarRed(red);
      if (!analizada) {
        errors.push(`La red «${red}» no es válida: debe ser una IP o una red en notación CIDR.`);
        continue;
      }
      if (existentes.some((e) => cubre(e, analizada))) continue;
      existentes.push(analizada);
      nuevas[`ip${i}`] = { address: red.trim(), reason: MOTIVO_RED_DE_CONFIANZA };
    }
    if (Object.keys(nuevas).length) {
      llamadas.push([['x:AllowedIp/set', { create: nuevas }, 'i'], 'las redes de confianza']);
    }

    // 7. Envío por el 587 con STARTTLS: el motor (desde 0.16) ya no lo crea
    //    por defecto y lo usan los programas de correo, Skyway y la API de
    //    envío.
    const crear587 = !Stalwart016Engine.tiene587(ajustes.escuchas);
    if (crear587) {
      const nombreLibre = ajustes.escuchas.some((e) => e.name === NOMBRE_ESCUCHA_587)
        ? 'mailway-submission'
        : NOMBRE_ESCUCHA_587;
      llamadas.push([
        ['x:NetworkListener/set', { create: { e: escucha587(ajustes.serie, nombreLibre) } }, 'e'],
        'la escucha del puerto 587',
      ]);
    }

    // 8. Registro de eventos por la salida estándar (`docker logs`). El de
    //    ficheros por defecto escribe en /var/log/stalwart, que la imagen no
    //    crea: sin esto el motor no deja rastro de nada. Sin búfer, para que
    //    cada evento salga en el momento y no se pierda si el motor se cae.
    if (!ajustes.trazadores.some((t) => t['@type'] === 'Stdout' && t.enable !== false)) {
      llamadas.push([
        [
          'x:Tracer/set',
          { create: { t: { '@type': 'Stdout', level: 'info', ansi: false, buffered: false, enable: true } } },
          't',
        ],
        'el registro de eventos',
      ]);
    }

    // 9. Autoservicio del motor bloqueado en los roles de usuario por defecto.
    for (const rol of Stalwart016Engine.rolesDeUsuario(ajustes.autenticacion, ajustes.roles)) {
      const cambio: Argumentos = {};
      for (const permiso of PERMISOS_AUTOSERVICIO) {
        if (rol.disabledPermissions?.[permiso] !== true) cambio[`disabledPermissions/${permiso}`] = true;
      }
      if (Object.keys(cambio).length) {
        llamadas.push([['x:Role/set', { update: { [rol.id]: cambio } }, `r${rol.id}`], 'el rol de usuario']);
      }
    }

    const marca = crear587 ? await this.marcaDeArranque() : null;
    let creado587 = false;
    if (llamadas.length > 0) {
      const res = await this.peticion(llamadas.map(([llamada]) => llamada));
      for (const [[, argumentos, id], que] of llamadas) {
        await intentar(async () => {
          const r = res.de<ResultadoSet>(id);
          for (const clave of Object.keys((argumentos.update as Argumentos | undefined) ?? {})) {
            comprobarActualizado(r, clave, que);
          }
          for (const clave of Object.keys((argumentos.create as Argumentos | undefined) ?? {})) {
            try {
              idCreado(r, clave, que);
            } catch (err) {
              // Ya existía (otra petición lo creó a la vez): es lo que se quería.
              if (!esDuplicado(err)) throw err;
            }
          }
          if (id === 'e') creado587 = true;
        });
      }
    }
    if (creado587) {
      // Los sockets solo se abren al arrancar: la recarga analiza la escucha
      // nueva pero no la pone a escuchar (comprobado en 0.16.25).
      this.anotarReinicio('submission587', marca);
    }

    const recarga = await this.recargar();
    errors.push(...recarga.errors);
    warnings.push(...recarga.warnings);
    return { errors, warnings, restartRequired: await this.pendientesActuales() };
  }

  /**
   * `ReloadSettings`: aplica lo guardado. Devuelve los errores y los avisos
   * de la recarga (los avisos solo los da 1.x: un resolutor sin DNSSEC, IPv6
   * no disponible en una escucha…; no impiden aplicar nada).
   * Rehace toda la configuración, incluida la comprobación de DNSSEC del
   * resolutor (una consulta DNSKEY a la raíz por TCP): con un DNS lento o sin
   * salida a Internet tarda lo que tarde en agotarse esa consulta (unos 15 s
   * medidos), así que tiene un límite propio más largo.
   */
  private async recargar(): Promise<{ errors: string[]; warnings: string[] }> {
    const respuestas = await this.jmap.peticion(
      [['x:Action/set', { create: { r: { '@type': 'ReloadSettings' } } }, 'c']],
      { timeoutMs: this.tiempos.esperaRecarga },
    );
    const res = respuestas.de<ResultadoSet>('c');
    const creada = res.created?.r;
    if (creada) return { errors: [], warnings: avisosDeRecarga(creada) };
    return {
      errors: [errorDeObjeto(res.notCreated?.r ?? { type: 'desconocido' }, 'la recarga de la configuración').message],
      warnings: [],
    };
  }

  async getSettingsStatus(input: SettingsStatusInput): Promise<EngineSettingsStatus> {
    const ajustes = await this.leerAjustes();
    const sistema = ajustes.sistema;
    const hostname = sistema.defaultHostname ? normalizeHostname(sistema.defaultHostname) : null;
    const res = await this.peticion([
      ['x:Domain/get', { ids: sistema.defaultDomainId ? [sistema.defaultDomainId] : [], properties: ['name'] }, 'd'],
      [
        'x:Certificate/get',
        { ids: sistema.defaultCertificateId ? [sistema.defaultCertificateId] : [], properties: ['certificate'] },
        'c',
      ],
      ['x:AcmeProvider/get', { ids: null, properties: ['directory', 'challengeType', 'contact'] }, 'p'],
    ]);
    const dominioPorDefecto = res.de<ConLista<DominioJmap>>('d').list?.[0]?.name ?? null;
    const certificado = res.de<ConLista<{ certificate?: { '@type'?: string } }>>('c').list?.[0];
    const proveedores = res.de<ConLista<ProveedorAcme>>('p').list ?? [];

    const tiene587 = Stalwart016Engine.tiene587(ajustes.escuchas);
    const extra: Record<string, boolean> = {
      submission587: tiene587 && sistema.services?.smtp?.cleartext === true,
      maxAppPasswords:
        (ajustes.autenticacion.maxAppPasswords ?? 0) >= (this.maxAppPasswordsPedido ?? MAX_APP_PASSWORDS_POR_DEFECTO),
      selfServiceBlocked: Stalwart016Engine.autoservicioBloqueado(
        ajustes.http,
        Stalwart016Engine.rolesDeUsuario(ajustes.autenticacion, ajustes.roles),
      ),
      defaultDomain: !!hostname && !!dominioPorDefecto && normalizarDominio(dominioPorDefecto) === hostname,
      logToStdout: ajustes.trazadores.some((t) => t['@type'] === 'Stdout' && t.enable !== false),
      authBanExpiry: Object.keys(periodosPorCorregir(ajustes.seguridad)).length === 0,
    };
    // El CORS solo cuenta cuando hace falta (algún cliente usa el correo web
    // nuevo) o cuando está abierto sin hacer falta (hay que cerrarlo). Cerrado
    // y sin nadie que lo necesite, no hay nada que enseñar.
    const corsDeseado = input.permissiveCors ?? this.corsPedido ?? false;
    const corsAbierto = ajustes.http.usePermissiveCors === true;
    if (corsDeseado || corsAbierto) extra.permissiveCors = corsAbierto === corsDeseado;
    if (corsDeseado && ajustes.serie === '1') extra.mailboxMetadata = !(await this.metadatosAbiertos(ajustes.serie));

    const permitidas = ajustes.redes.map(analizarRed).filter((r): r is Red => r !== null);
    const trustedNetworks = input.trustedNetworks.filter((red) => {
      const analizada = analizarRed(red);
      return !!analizada && permitidas.some((p) => cubre(p, analizada));
    });

    // Si alguien ha quitado la escucha, ya no hay reinicio que esperar por ella.
    if (!tiene587) this.olvidarReinicio('submission587');

    return {
      api: 'jmap016',
      serie: ajustes.serie,
      hostname,
      forwardedHeaders: ipRealPorCabecera(ajustes.http, ajustes.serie),
      trustedNetworks,
      acme: proveedores[0] ? await this.describirAcme(proveedores[0]) : null,
      certificateFiles: certificado?.certificate?.['@type'] === 'File',
      extra,
      restartRequired: await this.pendientesActuales(),
    };
  }

  /**
   * ACME del propio motor, si alguien lo ha configurado (Mailway no lo hace
   * en 0.16). Se describe para que Ajustes no lo oculte.
   */
  private async describirAcme(proveedor: ProveedorAcme): Promise<EngineAcmeStatus> {
    const retos: Record<string, string> = {
      Dns01: 'dns-01',
      DnsPersist01: 'dns-persist-01',
      Http01: 'http-01',
      TlsAlpn01: 'tls-alpn-01',
    };
    const dominios = await this.listarTodos<DominioJmap>('Domain', ['name', 'certificateManagement', 'dnsManagement']);
    const dominio = dominios.find((d) => d.certificateManagement?.acmeProviderId === proveedor.id);
    let dnsProveedor: string | null = null;
    const dnsServerId = dominio?.dnsManagement?.dnsServerId;
    if (dnsServerId) {
      const [servidor] = await this.lista<{ '@type'?: string }>('DnsServer', {
        ids: [dnsServerId],
        properties: ['@type'],
      });
      dnsProveedor = servidor?.['@type']?.toLowerCase() ?? null;
    }
    return {
      directory: proveedor.directory ?? null,
      challenge: proveedor.challengeType ? (retos[proveedor.challengeType] ?? proveedor.challengeType) : null,
      provider: dnsProveedor,
      contact: Object.keys(proveedor.contact ?? {})[0] ?? null,
      domain: dominio?.name ?? null,
      zone: dominio?.dnsManagement?.origin ?? dominio?.name ?? null,
    };
  }

  async configureAcme(_input: AcmeInput): Promise<EngineReloadResult> {
    throw motorNoAdmite(
      'Desde Stalwart 0.16 el certificado del servidor de correo lo obtiene Traefik y lo entrega al motor el extractor de certificados: Mailway ya no configura el ACME propio del motor. Revisa que el nombre del servidor apunte a esta máquina y que Traefik tenga el certificado.',
    );
  }

  /** Desde 0.16 el certificado lo pone el extractor de Traefik: no hay ACME propio. */
  async getAcmeToken(): Promise<string | null> {
    return null;
  }

  async reloadCertificates(): Promise<void> {
    const res = await this.uno<ResultadoSet>('x:Action/set', {
      create: { r: { '@type': 'ReloadTlsCertificates' } },
    });
    if (res.created?.r) return;
    throw errorDeObjeto(res.notCreated?.r ?? { type: 'desconocido' }, 'la recarga de los certificados');
  }

  async addAppPassword(email: string, label: string, _proposedSecret: string): Promise<CreatedAppPassword> {
    // En 0.16 el secreto lo genera el motor (app_…) y solo lo devuelve aquí.
    // La propuesta de Mailway no se puede imponer: se devuelve la del motor.
    return this.sobreCuenta(email, async (cuentaId) => {
      const res = await this.uno<ResultadoSet>('x:AppPassword/set', {
        accountId: cuentaId,
        create: {
          k: {
            description: label.trim() || 'Mailway',
            permissions: { '@type': 'Inherit' },
            allowedIps: {},
          },
        },
      });
      const creada = res.created?.k;
      if (creada && typeof creada.id === 'string' && typeof creada.secret === 'string') {
        return { secret: creada.secret, ref: `${cuentaId}:${creada.id}` };
      }
      const error = res.notCreated?.k ?? { type: 'desconocido' };
      if (error.type === 'overQuota') {
        throw upstream(
          `El servidor de correo no admite más contraseñas de aplicación en el buzón ${email}${error.description ? ` (${error.description})` : ''}. Revoca alguna que ya no se use; la administración puede subir el límite con los ajustes recomendados del servidor de correo.`,
          'engine_error',
        );
      }
      throw errorDeObjeto(error, `el buzón ${email}`);
    });
  }

  async removeAppPassword(email: string, ref: string): Promise<void> {
    // La referencia es «cuenta:credencial». Una que no tiene esa forma viene
    // de 0.15 (el secreto guardado): esas contraseñas no pasaron la migración
    // y no queda nada que retirar en el motor.
    const partes = /^([a-z0-9]+):([a-z0-9]+)$/i.exec(ref.trim());
    if (!partes) return;
    const cuentaRef = partes[1]!;
    const credencialId = partes[2]!;
    const cuentaId = await this.buscarCuenta(email);
    // Buzón borrado, o referencia de una cuenta anterior con la misma
    // dirección: nunca se retira una credencial de otra cuenta.
    if (!cuentaId || cuentaId !== cuentaRef) return;
    const res = await this.uno<ResultadoSet>('x:AppPassword/set', { accountId: cuentaId, destroy: [credencialId] });
    const error = res.notDestroyed?.[credencialId];
    if (!error || error.type === 'notFound') return;
    if (error.type === 'forbidden') {
      // El id ya no es de una contraseña de aplicación (el motor reutiliza
      // los ids libres: tras adoptar un buzón, puede ser la principal). Si no
      // hay ninguna con ese id, la que se quería retirar ya no existe.
      const comprobacion = await this.uno<ConLista<{ id: string }>>('x:AppPassword/get', {
        accountId: cuentaId,
        ids: [credencialId],
        properties: ['id'],
      });
      if ((comprobacion.list ?? []).length === 0) return;
    }
    throw errorDeObjeto(error, `la contraseña de aplicación del buzón ${email}`);
  }

  /**
   * `purgeBlob` elimina el contenido de los mensajes que ya no son de ninguna
   * cuenta y `purgeData`, lo caducado. El motor quita la tarea de su lista al
   * completarla y la deja en `Retry` o `Failed` si falla (comprobado con 1.3.1:
   * sin `purgeBlob`, `--export` conserva el correo de la cuenta borrada).
   */
  async purgeDeletedData(): Promise<void> {
    if ((await this.serie(true)) !== '1') {
      throw motorNoAdmite('El borrado completo del correo eliminado necesita Stalwart 1.x.');
    }
    const que = 'la limpieza del correo eliminado';
    const limite = Date.now() + this.tiempos.esperaPurga;
    // De una en una y en este orden: así la segunda ve lo que ha dejado la primera.
    for (const maintenanceType of ['purgeData', 'purgeBlob']) {
      const res = await this.uno<ResultadoSet>('x:Task/set', {
        create: {
          p: {
            '@type': 'StoreMaintenance',
            maintenanceType,
            status: { '@type': 'Pending', due: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') },
          },
        },
      });
      const id = idCreado(res, 'p', que);
      for (;;) {
        const [tarea] = await this.lista<{ status?: { '@type'?: string } }>('Task', { ids: [id], properties: ['status'] });
        if (!tarea) break;
        const estado = tarea.status?.['@type'];
        if (estado !== undefined && estado !== 'Pending') throw upstream(`El servidor de correo no ha completado ${que}.`, 'engine_error');
        if (Date.now() >= limite) throw upstream(`El servidor de correo no ha terminado a tiempo ${que}.`, 'engine_error');
        await new Promise((r) => setTimeout(r, this.tiempos.intervaloPurga));
      }
    }
  }

  async getQueueSummary(): Promise<QueueSummary> {
    // La cola solo se puede ordenar por el próximo intento (`due`), no por la
    // fecha de alta. Se cuenta entera (calculateTotal) y se mira la fecha de
    // alta de los primeros 500 por próximo intento: con colas mayores la
    // antigüedad es aproximada, y el aviso de la cola ya salta por el número.
    const res = await this.peticion([
      [
        'x:QueuedMessage/query',
        { calculateTotal: true, sort: [{ property: 'due', isAscending: true }], limit: MUESTRA_COLA },
        'q',
      ],
      [
        'x:QueuedMessage/get',
        { '#ids': { resultOf: 'q', name: 'x:QueuedMessage/query', path: '/ids' }, properties: ['createdAt'] },
        'g',
      ],
    ]);
    const consulta = res.de<ConIds & { total?: number }>('q');
    const mensajes = res.de<ConLista<{ createdAt?: string }>>('g').list ?? [];
    const pending = typeof consulta.total === 'number' ? consulta.total : (consulta.ids ?? []).length;
    if (pending === 0) return { pending: 0, oldestSeconds: null };
    const altas = mensajes.map((m) => Date.parse(m.createdAt ?? '')).filter((t) => Number.isFinite(t));
    if (altas.length === 0) return { pending, oldestSeconds: null };
    return { pending, oldestSeconds: Math.max(0, Math.round((Date.now() - Math.min(...altas)) / 1000)) };
  }

  /* --------------------------- Correo no deseado ---------------------------- */

  private async leerAntispam(): Promise<LeidoAntispam> {
    const etiquetas = Object.keys(PUNTUACIONES_MAILWAY);
    const res = await this.peticion([
      ['x:SpamSettings/get', { ids: ['singleton'], properties: ['enable', 'scoreSpam'] }, 's'],
      ['x:SpamDnsblServer/get', { ids: null }, 'd'],
      ['x:SieveSystemScript/query', { filter: { name: GUION_REMITENTE_ID } }, 'gq'],
      [
        'x:SieveSystemScript/get',
        { '#ids': { resultOf: 'gq', name: 'x:SieveSystemScript/query', path: '/ids' } },
        'gg',
      ],
      ['x:MtaStageData/get', { ids: ['singleton'], properties: ['script'] }, 'md'],
      ['x:MtaStageAuth/get', { ids: ['singleton'], properties: ['mustMatchSender'] }, 'ma'],
      ['x:DataRetention/get', { ids: ['singleton'], properties: ['expungeTrashAfter'] }, 'dr'],
      [
        'x:ReportSettings/get',
        { ids: ['singleton'], properties: ['inboundReportAddresses', 'inboundReportForwarding'] },
        'rs',
      ],
    ]);
    // Dos llamadas por etiqueta, en sus propias peticiones: el motor admite 16
    // por petición (`maxCallsInRequest`) y rechaza entera la que se pasa.
    const leidas: EtiquetaSpam[] = [];
    for (let i = 0; i < etiquetas.length; i += ETIQUETAS_POR_PETICION) {
      const lote = etiquetas.slice(i, i + ETIQUETAS_POR_PETICION);
      const r = await this.peticion(
        lote.flatMap((tag, n): LlamadaJmap[] => [
          ['x:SpamTag/query', { filter: { tag } }, `tq${n}`],
          ['x:SpamTag/get', { '#ids': { resultOf: `tq${n}`, name: 'x:SpamTag/query', path: '/ids' } }, `tg${n}`],
        ]),
      );
      lote.forEach((_t, n) => leidas.push(...(r.de<ConLista<EtiquetaSpam>>(`tg${n}`).list ?? [])));
    }
    const nombres = await this.listarTodos<ObjetoSpam>('SpamRule', ['name']);
    const propias = nombres.filter((r) => r.name?.startsWith(PREFIJO_MAILWAY)).map((r) => r.id);
    const ajustes = res.de<ConLista<{ enable?: boolean; scoreSpam?: number }>>('s').list?.[0] ?? {};
    return {
      activo: ajustes.enable !== false,
      umbral: typeof ajustes.scoreSpam === 'number' ? ajustes.scoreSpam : null,
      reglasDeSerie: nombres.length - propias.length,
      reglasMailway: propias.length > 0 ? await this.lista<ObjetoSpam>('SpamRule', { ids: propias }) : [],
      listas: res.de<ConLista<ObjetoSpam>>('d').list ?? [],
      etiquetas: leidas,
      guionRemitente: res.de<ConLista<ObjetoSpam>>('gg').list?.find((g) => g.name === GUION_REMITENTE_ID) ?? null,
      selectorDatos: res.de<ConLista<{ script?: unknown }>>('md').list?.[0]?.script ?? null,
      mismoRemitente: res.de<ConLista<{ mustMatchSender?: unknown }>>('ma').list?.[0]?.mustMatchSender ?? null,
      retencion: res.de<ConLista<{ expungeTrashAfter?: unknown }>>('dr').list?.[0]?.expungeTrashAfter ?? null,
      informes: res.de<ConLista<AjustesInformes016>>('rs').list?.[0] ?? null,
    };
  }

  /** ¿Está el guion del remitente propio como lo escribe Mailway (el contenido, sin espacios al final)? */
  private static guionRemitenteBien(leido: LeidoAntispam): boolean {
    const g = leido.guionRemitente;
    const deseado = guionRemitente016();
    return (
      g !== null &&
      g.isActive === true &&
      g.description === deseado.description &&
      typeof g.contents === 'string' &&
      g.contents.trimEnd() === String(deseado.contents).trimEnd()
    );
  }

  private static selectorBien(leido: LeidoAntispam): boolean {
    return canonico(leido.selectorDatos) === canonico(expresion016(SELECTOR_REMITENTE));
  }

  private static mismoRemitenteBien(leido: LeidoAntispam): boolean {
    return canonico(leido.mismoRemitente) === canonico(SIEMPRE);
  }

  /** ¿Están las listas de serie que se sustituyen desactivadas (o creadas ya desactivadas)? */
  private static listasDeSerieDesactivadas(leido: LeidoAntispam): boolean {
    return listasDesactivadas016().every(({ nombre }) =>
      leido.listas.some((l) => l.name === nombre && l.enable === false),
    );
  }

  async getAntispamStatus(): Promise<EngineAntispamStatus> {
    const leido = await this.leerAntispam();
    const reglasBien = reglas016().every((d) => leido.reglasMailway.some((r) => r.name === d.name && coincide(r, d)));
    const etiquetasBien = Object.entries(PUNTUACIONES_MAILWAY).every(([tag, score]) =>
      leido.etiquetas.some((t) => t.tag === tag && t['@type'] === 'Score' && t.score === score),
    );
    const listasBien = listas016().every((d) => leido.listas.some((l) => l.name === d.name && coincide(l, d)));
    return {
      enabled: leido.activo,
      rules: { loaded: leido.reglasDeSerie > 0, version: null, count: leido.reglasDeSerie },
      mailwayRules: reglasBien && etiquetasBien,
      strictDnsbl: listasBien && Stalwart016Engine.listasDeSerieDesactivadas(leido),
      spamThreshold: leido.umbral,
      senderGuard:
        Stalwart016Engine.guionRemitenteBien(leido) &&
        Stalwart016Engine.selectorBien(leido) &&
        Stalwart016Engine.mismoRemitenteBien(leido),
      junkRetentionDays: diasDeRetencion016(leido.retencion),
      reportsHeld: informesRetenidos016(leido.informes),
    };
  }

  /**
   * Crea o corrige las reglas, listas y etiquetas de Mailway y desactiva las
   * listas de serie que sustituyen. Si una de esas aún no existe (las reglas
   * de Stalwart no se han descargado), se crea ya desactivada con su nombre:
   * al descargarlas, Stalwart actualiza su contenido y conserva el `enable`
   * local, así que nunca llegan a estar activas. Las reglas de Stalwart las
   * descarga el propio motor con su tarea de mantenimiento (y el panel la
   * pide cada semana: el motor solo la lanza en su primer arranque).
   */
  async applyAntispam(opts: { updateRules?: boolean } = {}): Promise<AntispamResult> {
    const leido = await this.leerAntispam();
    const errors: string[] = [];
    const warnings: string[] = [];

    const reglas = { create: {} as Record<string, unknown>, update: {} as Record<string, unknown> };
    reglas016().forEach((d, i) => {
      const actual = leido.reglasMailway.find((r) => r.name === d.name);
      if (!actual) reglas.create[`r${i}`] = d;
      else if (!coincide(actual, d)) reglas.update[actual.id] = paraActualizar(d);
    });
    const listas = { create: {} as Record<string, unknown>, update: {} as Record<string, unknown> };
    listas016().forEach((d, i) => {
      const actual = leido.listas.find((l) => l.name === d.name);
      if (!actual) listas.create[`l${i}`] = d;
      else if (!coincide(actual, d)) listas.update[actual.id] = paraActualizar(d);
    });
    listasDesactivadas016().forEach(({ nombre, tipo }, i) => {
      const actual = leido.listas.find((l) => l.name === nombre);
      if (!actual) {
        listas.create[`s${i}`] = {
          '@type': tipo,
          name: nombre,
          enable: false,
          zone: { match: {}, else: 'false' },
          tag: { match: {}, else: 'false' },
        };
      } else if (actual.enable !== false) {
        listas.update[actual.id] = { enable: false };
      }
    });
    const etiquetas = { create: {} as Record<string, unknown>, update: {} as Record<string, unknown> };
    Object.entries(PUNTUACIONES_MAILWAY).forEach(([tag, score], i) => {
      const actual = leido.etiquetas.find((t) => t.tag === tag);
      if (!actual) etiquetas.create[`t${i}`] = { '@type': 'Score', tag, score };
      else if (actual['@type'] !== 'Score' || actual.score !== score) etiquetas.update[actual.id] = { '@type': 'Score', score };
    });

    const llamadas: LlamadaJmap[] = [];
    const vacio = (c: { create: object; update: object }) =>
      Object.keys(c.create).length === 0 && Object.keys(c.update).length === 0;
    if (!vacio(reglas)) llamadas.push(['x:SpamRule/set', reglas, 'r']);
    if (!vacio(listas)) llamadas.push(['x:SpamDnsblServer/set', listas, 'l']);
    if (!vacio(etiquetas)) llamadas.push(['x:SpamTag/set', etiquetas, 't']);

    let changed = false;
    if (llamadas.length > 0) {
      const res = await this.peticion(llamadas);
      for (const [, cambios, id] of llamadas) {
        const r = res.de<ResultadoSet>(id);
        const c = cambios as { create: Record<string, { name?: string; tag?: string }>; update: Record<string, unknown> };
        for (const [clave, objeto] of Object.entries(c.create)) {
          try {
            idCreado(r, clave, `${objeto.name ?? objeto.tag} en el filtro de correo no deseado`);
            changed = true;
          } catch (err) {
            if (!(err instanceof ErrorDeObjetoJmap)) throw err;
            errors.push(err.message);
          }
        }
        for (const idObjeto of Object.keys(c.update)) {
          try {
            comprobarActualizado(r, idObjeto, 'un elemento del filtro de correo no deseado');
            changed = true;
          } catch (err) {
            if (!(err instanceof ErrorDeObjetoJmap)) throw err;
            errors.push(err.message);
          }
        }
      }
    }
    if (await this.aplicarRemitente(leido, errors)) changed = true;
    if (changed) {
      const recarga = await this.recargar();
      errors.push(...recarga.errors);
      warnings.push(...recarga.warnings);
    }

    let rulesRequested = false;
    if (opts.updateRules || leido.reglasDeSerie === 0) {
      rulesRequested = true;
      try {
        const res = await this.uno<ResultadoSet>('x:Task/set', {
          create: { u: { '@type': 'SpamFilterMaintenance', maintenanceType: 'updateRules' } },
        });
        idCreado(res, 'u', 'la tarea que descarga las reglas del filtro de correo no deseado');
      } catch (err) {
        // Lo de Mailway ya está aplicado: que la descarga no se pueda pedir
        // (un 0.16 sin la tarea, el motor ocupado) no lo deshace; se repite.
        warnings.push((err as Error).message);
      }
    }
    return { changed, rulesRequested, errors, warnings };
  }

  /* ---------------------------- Límite de envío ----------------------------- */

  /**
   * Límite de envío por buzón (engine/limiteenvio.ts): las entradas de la
   * búsqueda `mailway-envio` (`x:MemoryLookupKeyValue`, dominio → tope) y un
   * `x:MtaInboundThrottle` por cada tope, que se reconocen por su
   * descripción. Solo se escribe lo que difiere; lo de Mailway que sobra se
   * borra y los limitadores de serie de Stalwart no se tocan.
   *
   * Los limitadores se aplican con `ReloadSettings`, pero las búsquedas en
   * memoria necesitan su propia acción, `ReloadLookupStores` (comprobado con
   * 0.16.27: sin ella el motor sigue con las entradas de antes).
   */
  async applySendLimits(input: SendLimitsInput, opts: { reload?: boolean } = {}): Promise<SendLimitsResult> {
    const errors: string[] = [];

    const entradasDeseadas = busquedaEnvio016(input);
    const entradas = await this.listarTodos<EntradaBusqueda>('MemoryLookupKeyValue', ['namespace', 'key', 'value'], {
      namespace: BUSQUEDA_ENVIO,
    });
    const busqueda: CambiosDeConjunto = { create: {}, update: {}, destroy: [] };
    const vistas = new Set<string>();
    for (const entrada of entradas) {
      // El filtro lo aplica el motor; si un día lo ignorase, aquí no se toca
      // la búsqueda de nadie más.
      if (entrada.namespace !== BUSQUEDA_ENVIO) continue;
      const valor = typeof entrada.key === 'string' ? entradasDeseadas.get(entrada.key) : undefined;
      if (valor === undefined || vistas.has(entrada.key!)) {
        busqueda.destroy.push(entrada.id);
        continue;
      }
      vistas.add(entrada.key!);
      if (entrada.value !== valor) busqueda.update[entrada.id] = { value: valor };
    }
    let n = 0;
    for (const [dominio, valor] of entradasDeseadas) {
      if (!vistas.has(dominio)) busqueda.create[`b${n++}`] = { namespace: BUSQUEDA_ENVIO, key: dominio, value: valor };
    }

    const limitadoresDeseados = limitadoresEnvio016(input);
    const actuales = await this.listarTodos<ObjetoSpam & { description?: string }>('MtaInboundThrottle', [
      'description',
      'enable',
      'key',
      'match',
      'rate',
    ]);
    const limitadores: CambiosDeConjunto = { create: {}, update: {}, destroy: [] };
    const vistos = new Set<string>();
    for (const actual of actuales) {
      const descripcion = actual.description;
      if (typeof descripcion !== 'string' || !descripcion.startsWith(DESCRIPCION_LIMITADOR_016)) continue;
      const deseado = limitadoresDeseados.get(descripcion);
      if (!deseado || vistos.has(descripcion)) {
        limitadores.destroy.push(actual.id);
        continue;
      }
      vistos.add(descripcion);
      if (!coincide(actual, { ...deseado })) limitadores.update[actual.id] = { ...deseado };
    }
    n = 0;
    for (const [descripcion, deseado] of limitadoresDeseados) {
      if (!vistos.has(descripcion)) limitadores.create[`l${n++}`] = { ...deseado };
    }

    // Primero los limitadores nuevos y la búsqueda; lo que sobra, al final.
    const cambioLimitadores = await this.aplicarConjunto(
      'MtaInboundThrottle',
      limitadores,
      'un limitador del envío por buzón',
      errors,
    );
    const cambioBusqueda = await this.aplicarConjunto(
      'MemoryLookupKeyValue',
      busqueda,
      'un dominio del límite de envío por buzón',
      errors,
    );
    const changed = cambioLimitadores || cambioBusqueda;
    if (cambioBusqueda || opts.reload) {
      const res = await this.uno<ResultadoSet>('x:Action/set', { create: { r: { '@type': 'ReloadLookupStores' } } });
      if (!res.created?.r) {
        errors.push(errorDeObjeto(res.notCreated?.r ?? { type: 'desconocido' }, 'la recarga de las búsquedas').message);
      }
    }
    const warnings: string[] = [];
    if (changed || opts.reload) {
      const recarga = await this.recargar();
      errors.push(...recarga.errors);
      warnings.push(...recarga.warnings);
    }
    return { changed, errors, warnings };
  }

  /** Bloqueos automáticos de IPs (engine/bloqueos.ts): que caduquen, también los que ya había. */
  async syncAutoBans(opts: { reload?: boolean } = {}): Promise<AutoBansResult> {
    const errors: string[] = [];
    // Primero la duración: un bloqueo que se cree entretanto ya nace con fecha de fin.
    const [seguridad] = await this.lista<AjustesBloqueo>('Security', { ids: ['singleton'], properties: [...PERIODOS_BLOQUEO] });
    const update = { singleton: periodosPorCorregir(seguridad ?? {}) };
    const corregir = Object.keys(update.singleton).length > 0;
    if (corregir) await this.aplicarConjunto('Security', { create: {}, update, destroy: [] }, 'la duración de los bloqueos', errors);
    if (corregir || opts.reload) errors.push(...(await this.recargar()).errors);
    // Sin la duración en marcha, un bloqueo retirado podría volver sin fecha de fin.
    if (errors.length > 0) return { supported: true, changed: corregir, lifted: 0, errors };

    const { sinFin, caducados } = bloqueosQueSobran(
      await this.listarTodos<BloqueoIp>('BlockedIp', ['reason', 'expiresAt']),
      Date.now(),
    );
    await this.aplicarConjunto('BlockedIp', { create: {}, update: {}, destroy: [...sinFin, ...caducados] }, 'un bloqueo automático', errors);
    if (sinFin.length > 0 || opts.reload) {
      const res = await this.uno<ResultadoSet>('x:Action/set', { create: { r: { '@type': 'ReloadBlockedIps' } } });
      if (!res.created?.r) {
        errors.push(errorDeObjeto(res.notCreated?.r ?? { type: 'desconocido' }, 'la recarga de los bloqueos').message);
      }
    }
    return { supported: true, changed: corregir || sinFin.length > 0, lifted: errors.length > 0 ? 0 : sinFin.length, errors };
  }

  /** Aviso de tráfico (engine/trafico.ts) y registros en fichero apagados. */
  async applyTrafficHook(input: TrafficHookInput): Promise<TrafficHookResult> {
    const errors: string[] = [];
    const res = await this.peticion([
      ['x:WebHook/get', { ids: null, properties: ['id', ...PROPIEDADES_AVISO] }, 'w'],
      ['x:Tracer/get', { ids: null, properties: ['id', '@type', 'enable'] }, 't'],
    ]);
    const cambios = cambiosDeAviso(res.de<ConLista<AvisoMotor>>('w').list ?? [], input);
    let changed = await this.aplicarConjunto('WebHook', cambios, 'el aviso de tráfico', errors);
    const activos = (res.de<ConLista<Trazador & { id: string }>>('t').list ?? []).filter((t) => t.enable !== false);
    const ficheros = activos.filter((t) => t['@type'] === 'Log');
    if (ficheros.length > 0 && activos.some((t) => t['@type'] === 'Stdout')) {
      const apagar = { create: {}, update: Object.fromEntries(ficheros.map((t) => [t.id, { enable: false }])), destroy: [] };
      changed = (await this.aplicarConjunto('Tracer', apagar, 'el registro en fichero', errors)) || changed;
    }
    if (changed || input.force) errors.push(...(await this.recargar()).errors);
    return { supported: true, changed, errors };
  }

  /**
   * Altas, cambios y bajas de un tipo de objeto, por lotes (una búsqueda con
   * un dominio por entrada puede tener miles). Los rechazos del motor van a
   * `errors` y lo demás se aplica; devuelve si ha escrito algo.
   */
  private async aplicarConjunto(
    objeto: string,
    cambios: CambiosDeConjunto,
    que: string,
    errors: string[],
  ): Promise<boolean> {
    type Operacion = ['create' | 'update', string, unknown] | ['destroy', string];
    const operaciones: Operacion[] = [
      ...Object.entries(cambios.create).map(([clave, valor]): Operacion => ['create', clave, valor]),
      ...Object.entries(cambios.update).map(([id, valor]): Operacion => ['update', id, valor]),
      ...cambios.destroy.map((id): Operacion => ['destroy', id]),
    ];
    let cambiado = false;
    for (let i = 0; i < operaciones.length; i += TAM_LOTE_CONJUNTO) {
      const lote = operaciones.slice(i, i + TAM_LOTE_CONJUNTO);
      const argumentos = { create: {} as Record<string, unknown>, update: {} as Record<string, unknown>, destroy: [] as string[] };
      for (const op of lote) {
        if (op[0] === 'destroy') argumentos.destroy.push(op[1]);
        else argumentos[op[0]][op[1]] = op[2];
      }
      const res = await this.uno<ResultadoSet>(`x:${objeto}/set`, argumentos);
      for (const op of lote) {
        try {
          if (op[0] === 'create') idCreado(res, op[1], que);
          else if (op[0] === 'update') comprobarActualizado(res, op[1], que);
          else comprobarBorrado(res, op[1], que);
          cambiado = true;
        } catch (err) {
          if (!(err instanceof ErrorDeObjetoJmap)) throw err;
          errors.push(err.message);
        }
      }
    }
    return cambiado;
  }

  /**
   * Remitente propio, borrado de Spam a los 30 días y retención de los
   * informes automáticos que llegan a postmaster@ (engine/informes.ts). El
   * guion va primero y el selector de la fase DATA solo se escribe si el guion
   * está bien: nunca apunta a un guion que no existe. Devuelve si ha escrito
   * algo; los rechazos del motor van a `errors`.
   */
  private async aplicarRemitente(leido: LeidoAntispam, errors: string[]): Promise<boolean> {
    let changed = false;
    let guionBien = Stalwart016Engine.guionRemitenteBien(leido);
    if (!guionBien) {
      const deseado = guionRemitente016();
      const actual = leido.guionRemitente;
      try {
        if (!actual) {
          idCreado(
            await this.uno<ResultadoSet>('x:SieveSystemScript/set', { create: { g: deseado } }),
            'g',
            'el guion del remitente propio',
          );
        } else {
          comprobarActualizado(
            await this.uno<ResultadoSet>('x:SieveSystemScript/set', { update: { [actual.id]: paraActualizar(deseado) } }),
            actual.id,
            'el guion del remitente propio',
          );
        }
        guionBien = true;
        changed = true;
      } catch (err) {
        if (!(err instanceof ErrorDeObjetoJmap)) throw err;
        errors.push(err.message);
      }
    }

    const llamadas: LlamadaJmap[] = [];
    if (guionBien && !Stalwart016Engine.selectorBien(leido)) {
      llamadas.push([
        'x:MtaStageData/set',
        { update: { singleton: { script: expresion016(SELECTOR_REMITENTE) } } },
        'md',
      ]);
    }
    if (!Stalwart016Engine.mismoRemitenteBien(leido)) {
      llamadas.push(['x:MtaStageAuth/set', { update: { singleton: { mustMatchSender: SIEMPRE } } }, 'ma']);
    }
    if (diasDeRetencion016(leido.retencion) !== DIAS_SPAM) {
      llamadas.push(['x:DataRetention/set', { update: { singleton: { expungeTrashAfter: RETENCION_016_MS } } }, 'dr']);
    }
    const informes = cambioInformes016(leido.informes);
    if (informes) llamadas.push(['x:ReportSettings/set', { update: { singleton: informes } }, 'rs']);
    if (llamadas.length === 0) return changed;
    const res = await this.peticion(llamadas);
    const que: Record<string, string> = {
      md: 'el guion de la fase DATA del servidor de correo',
      ma: 'la comprobación del remitente al enviar',
      dr: 'la eliminación automática de Spam y Papelera',
      rs: 'la retención de los informes automáticos que llegan a postmaster@',
    };
    for (const [, , id] of llamadas) {
      try {
        comprobarActualizado(res.de<ResultadoSet>(id), 'singleton', que[id]!);
        changed = true;
      } catch (err) {
        if (!(err instanceof ErrorDeObjetoJmap)) throw err;
        errors.push(err.message);
      }
    }
    return changed;
  }

  /* --------------------------- Recepción externa ---------------------------- */

  /**
   * Las reglas de entrega de los dominios con el correo en otro proveedor
   * (engine/recepcion.ts) son expresiones de Stalwart 0.15. En 0.16 la
   * entrega se configura con otros objetos y no se ha comprobado aún contra
   * un motor real: no se toca nada y el panel avisa (modules/recepcion.ts).
   */
  async syncRemoteDomains(_domains: string[], _opts: { reload?: boolean } = {}): Promise<RemoteDomainsResult> {
    return { changed: false, customized: false, unsupported: true, errors: [], warnings: [] };
  }

  /**
   * Dominios que ya no reciben correo (engine/recepcioncerrada.ts): el guion
   * que rechaza, su selector en la fase RCPT y, en 1.x, el dominio
   * desactivado, para que lo que se envía desde aquí salga por su MX. Al
   * cerrar, el rechazo se aplica antes de desactivar, y al abrir, al revés:
   * nunca responde «Relay not allowed», que bloquea la IP de quien envía. En
   * 0.16 desactivar un dominio no cambia nada.
   */
  async syncClosedDomains(
    domains: ClosedDomain[],
    opts: { reopen?: string[]; reload?: boolean } = {},
  ): Promise<ClosedDomainsResult> {
    const conInterruptor = (await this.serie(true)) === '1';
    const res = await this.peticion([
      ['x:MtaStageRcpt/get', { ids: ['singleton'], properties: ['script'] }, 'mr'],
      ['x:SieveSystemScript/query', { filter: { name: GUION_CERRADO_ID } }, 'gq'],
      ['x:SieveSystemScript/get', { '#ids': { resultOf: 'gq', name: 'x:SieveSystemScript/query', path: '/ids' } }, 'gg'],
    ]);
    const selector = res.de<ConLista<{ script?: unknown }>>('mr').list?.[0]?.script ?? null;
    let changed = conInterruptor ? await this.activarDominios(opts.reopen ?? [], true) : false;
    if (!esSelectorNuestro016(selector)) return { changed, customized: true, errors: [], warnings: [] };

    let recargar = opts.reload === true;
    if (domains.length > 0) {
      const deseado = guionCerrado016();
      const actual = res.de<ConLista<ObjetoSpam>>('gg').list?.find((g) => g.name === GUION_CERRADO_ID);
      if (!actual) {
        idCreado(await this.uno<ResultadoSet>('x:SieveSystemScript/set', { create: { g: deseado } }), 'g', 'el guion de los dominios sin recepción');
        recargar = true;
      } else if (!coincide(actual, deseado)) {
        const que = 'el guion de los dominios sin recepción';
        comprobarActualizado(
          await this.uno<ResultadoSet>('x:SieveSystemScript/set', { update: { [actual.id]: paraActualizar(deseado) } }),
          actual.id,
          que,
        );
        recargar = true;
      }
    }
    const script = selectorCerrado016(domains);
    if (canonico(selector) !== canonico(script) && (selector !== null || domains.length > 0)) {
      comprobarActualizado(
        await this.uno<ResultadoSet>('x:MtaStageRcpt/set', { update: { singleton: { script } } }),
        'singleton',
        'los dominios sin recepción',
      );
      recargar = true;
    }
    const recarga = recargar ? await this.recargar() : { errors: [], warnings: [] };
    // Con la recarga fallida el rechazo no está en marcha: el dominio sigue como estaba y se repite.
    if (conInterruptor && recarga.errors.length === 0) {
      changed = (await this.activarDominios(domains.map((d) => d.domain), false)) || changed;
    }
    return { changed: changed || recargar, customized: false, ...recarga };
  }

  /** Activa o desactiva dominios enteros (`x:Domain.enable`, 1.x). Devuelve si ha cambiado alguno. */
  private async activarDominios(dominios: string[], activo: boolean): Promise<boolean> {
    let cambiado = false;
    for (const nombre of dominios.map(normalizarDominio)) {
      const id = await this.buscarDominio(nombre, false);
      if (!id) continue; // eliminado del motor
      const [leido] = await this.lista<{ id: string; enable?: boolean }>('Domain', { ids: [id], properties: ['enable'] });
      if (!leido || (leido.enable !== false) === activo) continue;
      comprobarActualizado(
        await this.uno<ResultadoSet>('x:Domain/set', { update: { [id]: { enable: activo } } }),
        id,
        `el dominio ${nombre}`,
      );
      cambiado = true;
    }
    return cambiado;
  }

  /* ----------------------------- Cambio de dominio ---------------------------- */

  /** Nombre de un dominio por su id (la caché primero). null si ya no existe. */
  private async nombreDeDominio(id: string): Promise<string | null> {
    for (const [nombre, enCache] of this.dominios) if (enCache === id) return nombre;
    const [dominio] = await this.lista<DominioJmap>('Domain', { ids: [id], properties: ['name'] });
    if (!dominio?.name) return null;
    const nombre = normalizarDominio(dominio.name);
    this.dominios.set(nombre, id);
    return nombre;
  }

  /** Direcciones de los alias activos y los desactivados, tal cual. */
  private async leerAlias(
    aliases: Record<string, AliasJmap> | undefined,
  ): Promise<{ direcciones: string[]; desactivados: AliasJmap[] }> {
    const direcciones: string[] = [];
    const desactivados: AliasJmap[] = [];
    // Las listas de JMAP llegan como objeto con índices («0», «1»…): en orden.
    const entradas = Object.entries(aliases ?? {}).sort(([a], [b]) => Number(a) - Number(b));
    for (const [, alias] of entradas) {
      if (!aliasActivo(alias)) {
        // Tal cual llegó: con el nombre de su serie vuelve a escribirse.
        desactivados.push(alias);
        continue;
      }
      if (!alias.name || !alias.domainId) continue;
      const dominio = await this.nombreDeDominio(alias.domainId);
      if (dominio) direcciones.push(`${alias.name.toLowerCase()}@${dominio}`);
    }
    return { direcciones, desactivados };
  }

  /**
   * Cuenta o lista cuya dirección PRINCIPAL es `nombre` (como el nombre de un
   * principal en 0.15: una dirección que solo es alias no cuenta).
   */
  private async principalPorNombre(nombre: string): Promise<PrincipalJmap | null> {
    const { email } = partirDireccion(nombre);
    for (let intento = 0; intento < 2; intento++) {
      const cuentaId = await this.buscarCuenta(email, intento === 0);
      if (!cuentaId) break;
      const [cuenta] = await this.lista<CuentaJmap>('Account', {
        ids: [cuentaId],
        properties: ['@type', 'emailAddress', 'aliases'],
      });
      if (!cuenta || cuenta.emailAddress?.toLowerCase() !== email) {
        // Id de la caché obsoleto (borrada o renombrada fuera de aquí).
        this.cuentas.delete(email);
        continue;
      }
      const { direcciones, desactivados } = await this.leerAlias(cuenta.aliases);
      return {
        objeto: 'Account',
        id: cuentaId,
        clase: cuenta['@type'] ?? 'User',
        direccion: email,
        direcciones: [...new Set([email, ...direcciones])],
        desactivados,
      };
    }
    for (let intento = 0; intento < 2; intento++) {
      const listaId = await this.buscarLista(email, true);
      if (!listaId) return null;
      const [lista] = await this.lista<ListaJmap>('MailingList', {
        ids: [listaId],
        properties: ['emailAddress', 'aliases'],
      });
      if (!lista || lista.emailAddress?.toLowerCase() !== email) {
        this.listas.delete(email);
        continue;
      }
      const { direcciones, desactivados } = await this.leerAlias(lista.aliases);
      return {
        objeto: 'MailingList',
        id: listaId,
        clase: 'MailingList',
        direccion: email,
        direcciones: [...new Set([email, ...direcciones])],
        desactivados,
      };
    }
    return null;
  }

  private static vista(p: PrincipalJmap): EnginePrincipal {
    const type = p.objeto === 'MailingList' ? 'list' : p.clase === 'Group' ? 'group' : 'individual';
    return { id: p.id, type, name: p.direccion, emails: [...p.direcciones] };
  }

  async getPrincipal(name: string): Promise<EnginePrincipal | null> {
    const p = await this.principalPorNombre(name);
    return p ? Stalwart016Engine.vista(p) : null;
  }

  /**
   * `aliases` completos para estas direcciones (sin la principal) más los
   * alias desactivados que ya tenía. Cada dominio tiene que existir en el
   * motor: si no, engine_not_found, como en 0.15.
   */
  private async aliasPara(direcciones: string[], desactivados: AliasJmap[]): Promise<Record<string, AliasJmap>> {
    const aliases: Record<string, AliasJmap> = {};
    // Solo en los cambios de dominio: se relee la serie (una lectura más).
    const activo = DIALECTOS[await this.serie(true)].aliasActivo;
    let n = 0;
    for (const direccion of direcciones) {
      const { local, dominio } = partirDireccion(direccion);
      const domainId = await this.dominioObligatorio(dominio);
      aliases[String(n++)] = { [activo]: true, name: local, domainId };
    }
    for (const alias of desactivados) aliases[String(n++)] = alias;
    return aliases;
  }

  /** Escribe en la cuenta o lista y traduce el error (un duplicado es engine_exists). */
  private async actualizarPrincipal(p: PrincipalJmap, cambio: Argumentos): Promise<void> {
    const res = await this.uno<ResultadoSet>(`x:${p.objeto}/set`, { update: { [p.id]: cambio } });
    const que = p.objeto === 'Account' ? `el buzón ${p.direccion}` : `el alias ${p.direccion}`;
    comprobarActualizado(res, p.id, que);
  }

  /**
   * Las listas que tenían como destino alguna de las direcciones `quitadas`
   * pasan a `nueva`. En 0.15 los miembros van por id y no hace falta; en 0.16
   * son direcciones, y una que ya no existe rebotaría (o, sin su dominio en
   * el motor, saldría hacia su MX).
   */
  private async redirigirDestinos(quitadas: string[], nueva: string): Promise<void> {
    const viejas = new Set(quitadas.map((d) => d.trim().toLowerCase()));
    if (viejas.size === 0) return;
    const listas = await this.listarTodos<ListaJmap>('MailingList', ['recipients']);
    for (const lista of listas) {
      const destinos = Object.entries(lista.recipients ?? {})
        .filter(([, si]) => si)
        .map(([d]) => d.toLowerCase());
      if (!destinos.some((d) => viejas.has(d))) continue;
      const recipients: Record<string, boolean> = {};
      for (const destino of destinos) recipients[viejas.has(destino) ? nueva : destino] = true;
      const res = await this.uno<ResultadoSet>('x:MailingList/set', { update: { [lista.id]: { recipients } } });
      comprobarActualizado(res, lista.id, `el alias ${lista.id}`);
    }
  }

  async setAddresses(name: string, ops: { add?: string[]; remove?: string[]; primary?: string }): Promise<string[]> {
    const p = await this.principalPorNombre(name);
    if (!p) throw errorDeObjeto({ type: 'notFound' }, `«${name.trim().toLowerCase()}»`);
    const fusion = fusionarDirecciones(p.direcciones, ops);
    // La principal es el nombre de la cuenta: no se quita ni se mueve aquí.
    if (!fusion.includes(p.direccion)) {
      throw upstream(
        `El servidor de correo no puede retirar ${p.direccion}: es el nombre de esa cuenta. Cambia antes su nombre.`,
        'engine_error',
      );
    }
    const final = [p.direccion, ...fusion.filter((d) => d !== p.direccion)];
    const iguales = final.length === p.direcciones.length && final.every((d, i) => d === p.direcciones[i]);
    if (iguales) return final;
    await this.actualizarPrincipal(p, { aliases: await this.aliasPara(final.slice(1), p.desactivados) });
    await this.redirigirDestinos(
      p.direcciones.filter((d) => !final.includes(d)),
      p.direccion,
    );
    return final;
  }

  async renamePrincipal(from: string, to: string, opts: { expectEmail: string; emails?: string[] }): Promise<void> {
    const destino = partirDireccion(to);
    const p = await this.principalPorNombre(from);
    if (!p) {
      // Un reintento de un renombrado que ya se hizo: no hay nada que hacer.
      const otro = await this.principalPorNombre(destino.email);
      if (!otro) throw errorDeObjeto({ type: 'notFound' }, `«${from.trim().toLowerCase()}»`);
      if (otro.direcciones.includes(opts.expectEmail.trim().toLowerCase())) return;
      throw upstream(`El servidor de correo ya tiene otro buzón o alias con el nombre «${to}».`, 'engine_exists');
    }
    // Sin direcciones, se conservan todas (la principal anterior pasa a ser
    // un alias, así que sus dispositivos siguen entrando con ella).
    const lista = opts.emails ? fusionarDirecciones(opts.emails, {}) : p.direcciones;
    const final = [destino.email, ...lista.filter((d) => d !== destino.email)];
    const dominioId = await this.dominioObligatorio(destino.dominio);
    // Nombre, dominio y alias en UNA actualización: el motor la aplica entera
    // o no aplica nada, y el id (correo, credenciales) no cambia.
    await this.actualizarPrincipal(p, {
      name: destino.local,
      domainId: dominioId,
      aliases: await this.aliasPara(final.slice(1), p.desactivados),
    });
    const cache = p.objeto === 'Account' ? this.cuentas : this.listas;
    cache.delete(p.direccion);
    cache.set(destino.email, p.id);
    await this.redirigirDestinos(
      p.direcciones.filter((d) => !final.includes(d)),
      destino.email,
    );
  }

  /**
   * En 0.16 cada cambio de una cuenta o lista invalida la caché de
   * direcciones del motor (también la de «no existe»): no hay nada que
   * recargar.
   */
  async reloadDirectory(): Promise<void> {}

  async removeDkim(domain: string): Promise<string[]> {
    const nombre = normalizarDominio(domain);
    const id = await this.buscarDominio(nombre, false);
    if (!id) return [];
    // En manual: con la gestión automática, la tarea DKIM del motor volvería
    // a crear las claves que se borran.
    const manual = await this.uno<ResultadoSet>('x:Domain/set', {
      update: { [id]: { dkimManagement: { '@type': 'Manual' } } },
    });
    comprobarActualizado(manual, id, `el dominio ${nombre}`);
    const consulta = await this.uno<ConIds>('x:DkimSignature/query', { filter: { domainId: id } });
    const ids = [...(consulta.ids ?? [])].sort();
    if (ids.length === 0) return [];
    const res = await this.uno<ResultadoSet>('x:DkimSignature/set', { destroy: ids });
    for (const firma of ids) comprobarBorrado(res, firma, `la firma DKIM ${firma} de ${nombre}`);
    return ids;
  }

  /* ------------------------- Identidades de envío -------------------------- */

  /**
   * Id de la cuenta, preguntado siempre al motor: con un id viejo de la caché
   * (cuenta borrada y creada de nuevo) `Identity/*` no responde «no existe»
   * sino `serverUnavailable`, y no habría forma de distinguirlo de un fallo.
   */
  private async cuentaSinCache(login: string): Promise<string> {
    const id = await this.buscarCuenta(login, false);
    if (!id) {
      throw errorDeObjeto({ type: 'notFound' }, `el buzón ${login.trim().toLowerCase()}`);
    }
    return id;
  }

  /**
   * `Identity/get` con la credencial de administración sobre la cuenta del
   * buzón: el id de la cuenta JMAP es el de `x:Account`, y el administrador
   * de recuperación puede leer y escribir las identidades de cualquier
   * cuenta (comprobado con Stalwart 0.16.27; un usuario corriente recibe
   * `forbidden`). Si la cuenta no tiene ninguna, el motor las crea al leerlas:
   * una por dirección, con la descripción o, sin ella, con la dirección.
   */
  async getIdentities(login: string): Promise<EngineIdentity[] | null> {
    const cuentaId = await this.cuentaSinCache(login);
    const res = await this.jmap.peticion(
      [['Identity/get', { accountId: cuentaId, properties: ['id', 'name', 'email'] }, 'c']],
      { capacidades: [CAPACIDAD_ENVIO] },
    );
    const lista = res.de<ConLista<{ id?: unknown; name?: unknown; email?: unknown }>>('c').list ?? [];
    return lista
      .filter((i) => typeof i.id === 'string' && typeof i.email === 'string')
      .map((i) => ({ id: i.id as string, name: typeof i.name === 'string' ? i.name : '', email: i.email as string }));
  }

  async setIdentityName(login: string, identityId: string, name: string): Promise<void> {
    const cuentaId = await this.cuentaSinCache(login);
    const res = await this.jmap.peticion(
      [['Identity/set', { accountId: cuentaId, update: { [identityId]: { name } } }, 'c']],
      { capacidades: [CAPACIDAD_ENVIO] },
    );
    comprobarActualizado(res.de<ResultadoSet>('c'), identityId, `la identidad de envío de ${login.trim().toLowerCase()}`);
  }
}
