/** Cliente HTTP del panel: errores en español listos para mostrar. */

// Solo el tipo: los del cambio de dominio viven en su módulo (lib/cambioDominio.ts).
import type { MigracionDominio } from './cambioDominio';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Una lectura se repite una vez si no ha llegado o el servidor ha fallado. Con un 4xx (no existe, sin
 * permiso, no válido) repetirla da lo mismo y retrasa un segundo el aviso de error.
 */
export const reintentarLectura = (fallos: number, error: Error): boolean =>
  fallos < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // respuesta no JSON
  }
  if (!res.ok) {
    const err = data as { error?: string; code?: string } | null;
    throw new ApiError(
      res.status,
      err?.error || `No se ha podido completar la operación (error ${res.status}). Vuelve a intentarlo.`,
      err?.code || 'error',
    );
  }
  return data as T;
}

/**
 * Credenciales rechazadas. El panel y «Mi buzón» muestran el mismo texto, sea
 * cual sea la redacción de cada ruta del servidor.
 */
export function esCredencialIncorrecta(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'bad_credentials';
}

export const TEXTO_CREDENCIALES_INCORRECTAS = 'El correo electrónico o la contraseña no son correctos.';

/**
 * La credencial era correcta, pero quien administra un cliente gestionado
 * desde Skyway accede con su cuenta Nubimio: no es un error de credenciales y
 * la pantalla enseña el botón de la cuenta, no un aviso genérico.
 */
export function esCuentaNubimioRequerida(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'nubimio_account_required';
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body),
  patch: <T>(url: string, body?: unknown) => request<T>('PATCH', url, body),
  put: <T>(url: string, body?: unknown) => request<T>('PUT', url, body),
  delete: <T>(url: string) => request<T>('DELETE', url),
};

/* ------------------------------- Tipos ----------------------------------- */

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'client';
  clientId: string | null;
  /** Su contraseña la fija MAILWAY_ADMIN_PASSWORD en el entorno del panel (solo en /api/auth/me). */
  passwordFromEnv?: boolean;
  /**
   * Accede con su cuenta Nubimio y no tiene contraseña ni llaves de acceso
   * propias en este panel (solo en /api/auth/me).
   */
  cuentaNubimioObligatoria?: boolean;
}

/**
 * Con qué se ha entrado (GET /api/auth/me). `delegada`: la administración ha
 * accedido con su cuenta Nubimio; lo reservado a la sesión local (tokens,
 * contraseña, llaves de acceso, conexión con el motor) no se ofrece.
 */
export interface ViaAcceso {
  kind: 'session' | 'token';
  origen?: 'local' | 'nubimio';
  delegada?: boolean;
}

export interface Yo {
  user: User | null;
  via?: ViaAcceso;
}

/** Sesión del panel abierta aquí, con contraseña o llave: la única que gestiona el acceso. */
export function esSesionLocal(yo: Yo | undefined): boolean {
  return yo?.via?.kind !== 'token' && !yo?.via?.delegada;
}

/** La cuenta que identifica (el panel de Skyway): su dirección y su nombre. */
export interface CuentaNubimio {
  url: string;
  nombre: string;
  /**
   * Quien administra un cliente gestionado desde Skyway accede solo con la
   * cuenta: la pantalla de acceso la pone delante y pliega el acceso local.
   */
  exigeClientes?: boolean;
  /** `false`: nadie accede ya con una contraseña de este panel, y no se ofrece. */
  accesoLocal?: boolean;
}

/** Donde la cuenta abre este panel: la página que pide el acceso de un solo uso. */
export function enlaceCuentaNubimio(cuenta: CuentaNubimio): string {
  // El servidor ya la guarda reducida a un origen https; se comprueba otra vez
  // aquí porque el navegador sale de esta aplicación con ella.
  let origen = '';
  try {
    const url = new URL(cuenta.url);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) origen = url.origin;
  } catch {
    // Sin una dirección válida, el enlace se queda en esta aplicación.
  }
  return origen ? `${origen}/cuenta/mailway` : '/login';
}

export interface Plan {
  id: string;
  name: string;
  maxDomains: number;
  maxMailboxes: number;
  maxAliases: number;
  mailboxQuotaMb: number;
  apiDailyLimit: number;
  apiPerMinuteLimit: number;
  /** Destinatarios al día de cada buzón por SMTP y correo web. */
  smtpDailyLimit: number;
  notes: string;
  /** Clientes que usan el plan (solo en GET /api/plans). */
  clientCount?: number;
}

export interface ClientUsage {
  domains: number;
  mailboxes: number;
  aliases: number;
  apiKeys: number;
  messagesLast30d: number;
}

export interface Client {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
  planId: string;
  suspended: boolean;
  /** Desde cuándo sus buzones rechazan el correo que llega; null, lo reciben. */
  receptionClosedAt?: number | null;
  notes: string;
  createdAt: number;
  /** Referencia en un sistema externo; «skyway:…» si lo gestiona Skyway. */
  externalRef: string | null;
  /**
   * Sus personas acceden con la cuenta Nubimio y se gestionan en Skyway: aquí
   * no se crean usuarios, contraseñas ni enlaces de bienvenida (solo en GET /api/clients/:id).
   */
  cuentaNubimioObligatoria?: boolean;
  /** Correo web de sus webmail propios: Bulwark o Roundcube. Servidores anteriores no lo envían. */
  webmailMotor?: 'roundcube' | 'bulwark';
  /** Buzones que paga, si se cobran por unidades; `plan.maxMailboxes` ya lo aplica. Null: manda el plan. */
  buzonesContratados?: number | null;
  plan?: Plan;
  usage?: ClientUsage;
  users?: { id: string; email: string; name: string; disabled: boolean; lastLoginAt: number | null }[];
}

export type CheckStatus = 'ok' | 'missing' | 'mismatch' | 'unknown';

export interface DnsCheck {
  id: string;
  label: string;
  type: string;
  name: string;
  expected: string;
  found: string | null;
  status: CheckStatus;
  required: boolean;
  help: string;
  /** El motor no ha generado este registro obligatorio: no hay valor que copiar. */
  engineMissing?: boolean;
  /**
   * Valor con el que sustituir el registro que ya existe (el SPF actual con
   * lo que le falta): pegar `expected` en su lugar borraría sus include.
   */
  suggested?: string;
}

export interface DomainRecord {
  id: string;
  clientId: string;
  domain: string;
  status: 'pending_dns' | 'active' | 'error';
  dkimSelector: string;
  dnsStatus: {
    checks?: DnsCheck[];
    requiredTotal?: number;
    requiredOk?: number;
    allRequiredOk?: boolean;
    checkedAt?: number;
  };
  lastCheckedAt: number | null;
  verifiedAt: number | null;
  /** Nombre legible si es un dominio internacional (se guarda en punycode). */
  domainUnicode?: string;
  /** Zona de Cloudflare donde Mailway gestiona su DNS, si la hay. */
  cloudflare?: { accountId: string; zoneId: string } | null;
  dnsAppliedAt?: number | null;
  /**
   * Cuándo se comprobó que el cliente controla el dominio (registro TXT).
   * null = pendiente: el servidor rechaza buzones y alias con 409
   * `domain_ownership_pending`. Sin el campo (servidor anterior), se da por
   * comprobada.
   */
  ownershipVerifiedAt?: number | null;
  /** Registro TXT que demuestra la propiedad del dominio. */
  ownershipRecord?: { type: 'TXT'; name: string; content: string };
  /** El MX público apunta a otro servidor: el correo del dominio se recibe en otro proveedor. */
  recepcionExterna?: boolean;
  /**
   * Cambio de dominio abierto en el que participa (como dominio anterior o
   * como el que lo sustituye). null = ninguno. Sin el campo (servidor
   * anterior), se trata como null.
   */
  migracion?: MigracionDominio | null;
  createdAt: number;
}

export interface Mailbox {
  id: string;
  domainId: string;
  domain: string;
  localPart: string;
  email: string;
  displayName: string;
  quotaMb: number;
  status: 'active' | 'suspended';
  createdAt: number;
  /** Bytes ocupados según el motor; null = sin dato. */
  usedBytes: number | null;
  usageCheckedAt?: number | null;
  /** Cuándo se subió la foto del titular; null = sin foto. Va en la URL (?v=) para invalidar la caché. */
  photoUpdatedAt: number | null;
  /**
   * Cuándo demostró su titular que tiene acceso (terminó el enlace de
   * configuración, instaló el perfil, entró en «Mi buzón» o en el webmail) o
   * se marcó a mano como configurado; null = sin configurar.
   */
  configuredAt: number | null;
  /** Entrega de la configuración: último enlace, última apertura y último correo enviado. */
  setup: EntregaConfiguracion;
  /**
   * Usuario con el que entran los dispositivos. Coincide con `email` salvo
   * tras un cambio de dominio, hasta que se actualiza («Actualizar ahora»).
   */
  login: string;
  /** El usuario sigue siendo el de la dirección anterior: «Pendiente de actualizar dispositivos». */
  loginPending: boolean;
  clientId?: string;
  clientName?: string;
}

export interface EntregaConfiguracion {
  lastLinkAt: number | null;
  lastOpenedAt: number | null;
  lastEmail: { to: string; at: number; status: 'sent' | 'failed' } | null;
}

export interface Alias {
  id: string;
  domainId: string;
  localPart: string;
  email: string;
  /** Todos los destinos, en minúsculas (internos y externos). */
  destinations: string[];
  /** Los destinos que no son buzones de esta instancia (reenvío externo). */
  externalDestinations?: string[];
  domain?: string;
  clientId?: string;
  clientName?: string;
  createdAt: number;
}

export interface ApiKeyInfo {
  id: string;
  clientId: string;
  name: string;
  prefix: string;
  senderMailboxId: string;
  senderEmail: string;
  dailyLimit: number | null;
  lastUsedAt: number | null;
  revokedAt: number | null;
  createdAt: number;
  usedToday: number;
}

/**
 * Bloque listo para copiar que acompaña a una credencial recién creada
 * (POST /api/apikeys, POST …/app-passwords). Solo llega en esa respuesta.
 */
export interface BloqueVariables {
  id: 'env' | 'node' | 'laravel' | 'django';
  label: string;
  language: 'dotenv' | 'javascript' | 'php' | 'python';
  filename: string;
  content: string;
}

/** Formulario de contacto para webs estáticas (GET /api/forms). */
export interface FormInfo {
  id: string;
  clientId: string;
  name: string;
  /** Clave pública (mwf_…): va en el HTML de la web. */
  publicKey: string;
  recipientMailboxId: string;
  recipientEmail: string;
  allowedOrigins: string[];
  subject: string;
  /** Solo la clave de sitio; el secreto nunca llega al navegador. */
  turnstile: { siteKey: string } | null;
  enabled: boolean;
  submissionsCount: number;
  lastSubmissionAt: number | null;
  createdAt: number;
  updatedAt: number;
  endpoint: string;
  embedHtml: string;
}

export interface Message {
  /** Hay copia del texto (`GET /api/messages/:id`). */
  hasText?: boolean;
  id: string;
  clientId: string;
  apiKeyId: string | null;
  /** Formulario del que salió el mensaje, si no vino de la API. */
  formId?: string | null;
  /** Origen del envío; se conserva aunque el formulario se elimine después. */
  source?: 'api' | 'form';
  from: string;
  to: string[];
  subject: string;
  status: 'sent' | 'failed';
  error: string;
  messageId: string;
  sizeBytes: number;
  createdAt: number;
}

export interface EngineDnsRecord {
  type: string;
  name: string;
  content: string;
}

export interface Recommendation {
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
}

export interface ServerHealth {
  mailHostname: string;
  publicIp: string;
  hostnameResolves: boolean | null;
  hostnameIps: string[];
  /** AAAA del nombre del servidor: null = no se pudo consultar; [] = solo IPv4. */
  hostnameIpv6?: string[] | null;
  /** Las IPv6 del nombre son de este servidor (su inverso apunta a él); null = sin dato. */
  ipv6Ok?: boolean | null;
  ptr: string[] | null;
  ptrOk: boolean | null;
  dnsbl: { zone: string; label: string; status: 'clean' | 'listed' | 'inconclusive'; detail: string }[];
  score: number;
  recommendations: Recommendation[];
  checkedAt: number;
}

/**
 * GET /api/setup/status. Con la instalación terminada y sin sesión, el
 * servidor solo devuelve `setupComplete`, `hasAdmin`, `requiresSetupToken`, la
 * marca y la cuenta Nubimio: el resto de campos es opcional y cada vista debe
 * tolerar que falte.
 */
export interface SetupStatus {
  setupComplete: boolean;
  hasAdmin: boolean;
  /** El instalador fijó un token que exige el alta del administrador. */
  requiresSetupToken?: boolean;
  /** Hay un motor definido en el entorno que se puede conectar con un clic. */
  engineFromEnv?: boolean;
  engineConfigured?: boolean;
  /** Motor conectado: el asistente solo exige el nombre del servidor con Stalwart. */
  engineKind?: 'stalwart' | 'demo' | null;
  /** La identidad del servidor ya se guardó (el asistente sigue en la comprobación). */
  instanceSaved?: boolean;
  /** Instancia de demostración (MAILWAY_DEMO=1); también llega a los clientes con sesión. */
  demoMode?: boolean;
  engineDefaults?: {
    url: string;
    adminUser: string;
    hasPassword: boolean;
    smtpHost: string;
    smtpPort: number;
  };
  instance: Partial<InstanceSettings> & { brandName: string };
  /** Conectado a una cuenta Nubimio: la pantalla de acceso ofrece entrar con ella. */
  cuentaNubimio?: CuentaNubimio | null;
}

export interface InstanceSettings {
  brandName: string;
  mailHostname: string;
  publicIp: string;
  webmailUrl: string;
  systemFrom: string;
  panelUrl: string;
}

/** GET /api/settings/public-ip: IP de salida frente a la de Ajustes. */
export interface EstadoIpPublica {
  /** '' si no se ha podido detectar. */
  detectada: string;
  guardada: string;
  mailHostname: string;
  /** Registro A del nombre del servidor de correo (null: sin dato). */
  registroA: string[] | null;
  /** La misma regla que el aviso del vigilante: el nombre ya no apunta a la IP guardada. */
  proponer: boolean;
}

export interface AdminDashboard {
  totals: {
    clients: number;
    domains: number;
    domainsActive: number;
    mailboxes: number;
    apiKeys: number;
  };
  messages: { last24h: number; failed24h: number; last30d: number };
  /** Salud del motor y API de gestión detectada (rest015, jmap016 o demo). */
  engine: { ok: boolean; api?: 'rest015' | 'jmap016' | 'demo'; serie?: '0.15' | '0.16' | '1' | 'demo'; detail?: string };
  queue: { pending: number; oldestSeconds: number | null };
  instance: InstanceSettings;
  /** Bulwark, si está configurado; null o ausente si no. */
  bulwark?: ResumenCorreoWebNuevo | null;
}

/** Estado de Bulwark para el panel de control (GET /api/dashboard/admin). */
export interface ResumenCorreoWebNuevo {
  disponible: boolean;
  motivo: string | null;
  /** Disponible y con Stalwart 0.16: los webmail de sus clientes van a Bulwark. */
  enServicio: boolean;
  salud: { ok: boolean; detalle: string | null };
  clientes: number;
  sincronizacion: SincronizacionCorreoWeb;
}

export interface SincronizacionCorreoWeb {
  pendiente: boolean;
  aplicadaEn: number | null;
  error: { mensaje: string; codigo: string } | null;
  reintentarDesde: number | null;
  clavesFijadas: string[];
}

export interface ClientDashboard {
  client: { id: string; name: string; suspended: boolean; buzonesContratados?: number | null };
  plan: Plan;
  usage: ClientUsage;
  domains: DomainRecord[];
  messages: { last7d: number; failed7d: number };
  onboarding: {
    hasDomain: boolean;
    hasActiveDomain: boolean;
    hasMailbox: boolean;
    hasApiKey: boolean;
    hasSentMessage: boolean;
    /** Algún dominio tiene la propiedad comprobada: ya admite buzones y alias. */
    ownershipVerified: boolean;
    /** Buzones del cliente (los mismos que `usage.mailboxes`). */
    mailboxes: number;
  };
  /** Herramientas técnicas que ya usa: el menú pliega las demás. */
  usa: { api: boolean; formularios: boolean; conexiones: boolean };
  webmailUrl: string;
}

/**
 * Enlace de configuración creado junto con su buzón en un alta masiva
 * (POST /api/mailboxes/bulk con `setupLinks`). Lleva la contraseña dentro y
 * su URL solo existe en esa respuesta.
 */
export interface EnlaceAltaMasiva {
  id: string;
  url: string;
  expiresAt: number;
  hasPassword: boolean;
}

/** Línea de resultado del alta masiva con su enlace de configuración, si se pidió. */
export type ConEnlace<T> = T & { setupLink?: EnlaceAltaMasiva };

export interface AuditEntry {
  id: number;
  userId: string | null;
  clientId: string | null;
  action: string;
  /** Nombre legible de la acción; null si la anotó otra versión de Mailway. */
  label: string | null;
  detail: Record<string, unknown>;
  ip: string;
  createdAt: number;
  /** Autor legible (el correo solo lo ve la administración). */
  actor?: { name: string; email: string | null; role: string };
  clientName?: string | null;
}

export type WhitelabelStatus = 'pending_dns' | 'issuing' | 'active' | 'error';

export interface ClientDomain {
  isPrimary: boolean;
  id: string;
  clientId: string;
  hostname: string;
  kind: 'webmail' | 'panel';
  status: WhitelabelStatus;
  detail: string;
  lastCheckedAt: number | null;
  activatedAt: number | null;
  createdAt: number;
  /** Lo dio de alta el webmail automático (no una persona). */
  automatico: boolean;
}

export interface DnsInstruction {
  type: 'A' | 'CNAME';
  name: string;
  value: string;
  recommended: boolean;
  help: string;
}

export interface WhitelabelSetup {
  lastPollAt: number | null;
  token: string;
  certResolver: string;
  webmailBackend: string;
  panelBackend: string;
  panelDomainsAvailable: boolean;
  publishedDomains: number;
}

export interface Alert {
  id: number;
  severity: 'critical' | 'warning' | 'info';
  type: string;
  clientId: string | null;
  title: string;
  message: string;
  remedy: string;
  createdAt: number;
  resolvedAt: number | null;
}

export interface NotifyChannelsView {
  webhookUrl: string;
  discordUrl: string;
  telegramChat: string;
  hasTelegramToken: boolean;
  githubRepo: string;
  hasGithubToken: boolean;
}

export interface ConnectionInfo {
  email: string;
  username: string;
  imap: { host: string; port: number; security: string };
  smtp: { host: string; port: number; security: string };
  smtpAlt: { host: string; port: number; security: string };
  webmailUrl: string;
  /** Direcciones de autoconfiguración y perfil de Apple (ruta autenticada). */
  autoconfig?: { thunderbird: string; outlook: string; appleProfileUrl: string };
  /** «Mi buzón» del titular. */
  portalUrl?: string;
}
