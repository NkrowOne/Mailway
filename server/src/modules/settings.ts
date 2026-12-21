import { db, now } from '../core/db';
import { decryptSecret, encryptSecret } from '../core/crypto';
import { badRequest } from '../core/errors';
import { normalizeHostname } from '../core/hostnames';
import { config } from '../config';
import type { EngineSettings } from '../engine/types';

const getStmt = db.prepare('SELECT value FROM settings WHERE key = ?');
const setStmt = db.prepare(
  `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
   ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
);

export function getSetting(key: string): string | null {
  const row = getStmt.get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  setStmt.run(key, value, now());
}

export function deleteSetting(key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

export function getJsonSetting<T>(key: string): T | null {
  const raw = getSetting(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function setJsonSetting(key: string, value: unknown): void {
  setSetting(key, JSON.stringify(value));
}

/* ------------------------- Ajustes de la instancia ------------------------ */

export interface InstanceSettings {
  /** Nombre visible de la instancia (marca blanca). */
  brandName: string;
  /** FQDN del servidor de correo, p. ej. mail.miempresa.com */
  mailHostname: string;
  /** IP pública del servidor (para SPF, PTR y checks de listas negras). */
  publicIp: string;
  /** URL del webmail (Roundcube/SnappyMail), si está desplegado. */
  webmailUrl: string;
  /** Dirección desde la que el panel envía avisos (opcional). */
  systemFrom: string;
  /** URL pública de este panel, p. ej. https://panel.miempresa.com */
  panelUrl: string;
}

/**
 * Normaliza la URL pública del panel: esquema y host en minúsculas, sin barra
 * final. Con ella se construyen los enlaces que reciben los titulares (perfil
 * de Apple, «Mi buzón», enlaces de configuración): una barra de más o unas
 * credenciales incrustadas producirían enlaces rotos o que filtran datos.
 * Sin esquema se asume https, que es como se publica siempre tras Traefik.
 */
export function normalizePanelUrl(input: string): string {
  const raw = input.trim();
  if (!raw) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw badRequest(
      'La URL del panel no es válida. Ejemplo: https://panel.tuempresa.com',
      'invalid_panel_url',
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw badRequest('La URL del panel debe empezar por https://', 'invalid_panel_url');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw badRequest(
      'La URL del panel no puede incluir usuario, contraseña, parámetros ni fragmentos.',
      'invalid_panel_url',
    );
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;
}

/** Igual que normalizePanelUrl, pero sin lanzar: para valores heredados del entorno. */
function panelUrlOrEmpty(input: string): string {
  try {
    return normalizePanelUrl(input);
  } catch {
    return '';
  }
}

export function getInstanceSettings(): InstanceSettings {
  const stored = getJsonSetting<Partial<InstanceSettings>>('instance') || {};
  return {
    brandName: stored.brandName || 'Mailway',
    mailHostname: stored.mailHostname || config.mailHostnameDefault,
    publicIp: stored.publicIp || config.publicIpDefault,
    webmailUrl: stored.webmailUrl || config.webmailUrlDefault,
    systemFrom: stored.systemFrom || '',
    panelUrl: panelUrlOrEmpty(stored.panelUrl || config.panelUrlDefault),
  };
}

export function setInstanceSettings(patch: Partial<InstanceSettings>): InstanceSettings {
  const clean: Partial<InstanceSettings> = { ...patch };
  if (clean.panelUrl !== undefined) clean.panelUrl = normalizePanelUrl(clean.panelUrl);
  // El nombre del servidor se compara con CNAME y MX leídos del DNS, que
  // llegan en minúsculas y a veces con punto final.
  if (clean.mailHostname !== undefined) clean.mailHostname = normalizeHostname(clean.mailHostname);
  const previa = getInstanceSettings();
  const merged = { ...previa, ...clean };
  setJsonSetting('instance', merged);
  anotarPanelAnterior(previa.panelUrl, merged.panelUrl);
  return merged;
}

/* ------------------------ Nombres anteriores del panel --------------------- */

/** Ajuste con los nombres por los que se servía antes el panel (el último, primero). */
const PANEL_HOSTS_ANTERIORES = 'panel_hosts_anteriores';
/** Bastan los de los últimos cambios: cada uno solo sirve mientras siga respondiendo. */
const MAX_PANEL_HOSTS_ANTERIORES = 5;

function hostDeUrl(url: string): string {
  try {
    return url ? new URL(url).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * Cuando el panel cambia de nombre (Ajustes o el instalador), el anterior se
 * guarda: una llave de acceso queda ligada al nombre en el que se registró y,
 * mientras ese nombre siga llevando al panel (Skyway conserva sus dominios),
 * se sigue pudiendo acceder con ella allí (llaves.ts). Si se vuelve a un
 * nombre anterior, deja de contar como anterior.
 */
function anotarPanelAnterior(antes: string, despues: string): void {
  const viejo = hostDeUrl(antes);
  const nuevo = hostDeUrl(despues);
  const lista = panelHostsAnteriores().filter((h) => h !== nuevo && h !== viejo);
  if (viejo && viejo !== nuevo) lista.unshift(viejo);
  const recortada = lista.slice(0, MAX_PANEL_HOSTS_ANTERIORES);
  if (JSON.stringify(recortada) !== JSON.stringify(panelHostsAnteriores())) {
    setJsonSetting(PANEL_HOSTS_ANTERIORES, recortada);
  }
}

/** Nombres anteriores del panel, en minúsculas y sin el actual. */
export function panelHostsAnteriores(): string[] {
  const guardados = getJsonSetting<unknown>(PANEL_HOSTS_ANTERIORES);
  if (!Array.isArray(guardados)) return [];
  return guardados.filter((h): h is string => typeof h === 'string' && h.length > 0).map((h) => h.toLowerCase());
}

/* -------------------------- Ajustes del motor ----------------------------- */

interface StoredEngineSettings extends Omit<EngineSettings, 'adminPassword'> {
  adminPasswordEnc: string;
}

export function getEngineSettings(): EngineSettings | null {
  if (config.demoMode) {
    return {
      kind: 'demo',
      url: '',
      adminUser: '',
      adminPassword: '',
      smtpHost: '',
      smtpPort: 587,
      smtpSecure: false,
    };
  }
  const stored = getJsonSetting<StoredEngineSettings>('engine');
  if (!stored) return null;
  return {
    kind: stored.kind,
    url: stored.url,
    adminUser: stored.adminUser,
    adminPassword: stored.adminPasswordEnc ? decryptSecret(stored.adminPasswordEnc) : '',
    smtpHost: stored.smtpHost,
    smtpPort: stored.smtpPort,
    smtpSecure: stored.smtpSecure,
  };
}

export function setEngineSettings(settings: EngineSettings): void {
  const stored: StoredEngineSettings = {
    kind: settings.kind,
    url: settings.url,
    adminUser: settings.adminUser,
    adminPasswordEnc: settings.adminPassword ? encryptSecret(settings.adminPassword) : '',
    smtpHost: settings.smtpHost,
    smtpPort: settings.smtpPort,
    smtpSecure: settings.smtpSecure,
  };
  setJsonSetting('engine', stored);
}

/** true cuando el asistente de primera puesta en marcha ya se completó. */
export function isSetupComplete(): boolean {
  return getSetting('setup_complete') === '1';
}

export function markSetupComplete(): void {
  setSetting('setup_complete', '1');
}
