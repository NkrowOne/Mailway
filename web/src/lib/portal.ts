import { ApiError } from './api';

/*
  Tipos y utilidades del portal del titular del buzón (enlace de
  configuración y «Mi buzón») y del componente ConectarBuzon del panel.
*/

export interface PuntoConexion {
  host: string;
  port: number;
  security: string;
}

/** Forma de GET /api/mailboxes/:id/connection (los campos opcionales son ampliaciones). */
export interface DatosConexion {
  email: string;
  username: string;
  imap: PuntoConexion;
  smtp: PuntoConexion;
  smtpAlt: PuntoConexion;
  webmailUrl: string;
  autoconfig?: { thunderbird?: string; outlook?: string; appleProfileUrl?: string };
  portalUrl?: string;
}

/** GET /api/public/setup/:token */
export interface SetupPublico {
  email: string;
  /**
   * Usuario con el que entran los dispositivos. Tras un cambio de dominio es
   * el de la dirección anterior hasta que el titular lo actualiza.
   */
  login: string;
  /** El usuario aún es el de la dirección anterior: se ofrece «Actualizar y continuar». */
  loginPending: boolean;
  /**
   * Una aplicación de Skyway envía con este buzón: el titular no puede
   * actualizar el usuario. No está en el contrato de §3.14 (sí en «Mi
   * buzón»); sin el campo, la página lo descubre al pulsar, por el 409
   * `mailbox_used_by_app`.
   */
  usadoPorApp?: boolean;
  displayName: string;
  brandName: string;
  connection: DatosConexion;
  password?: string;
  hasPassword: boolean;
  expiresAt: number;
  portalUrl: string;
  appleProfileUrl: string;
  thunderbirdAndroidQr: string;
  /** Foto del titular (/api/public/setup/<token>/photo?v=…), o null si no tiene. */
  photoUrl: string | null;
}

/** GET /api/portal/me */
export interface PortalMe {
  email: string;
  /** Usuario con el que entran los dispositivos (el anterior hasta actualizarlo). */
  login: string;
  /** Pendiente de actualizar dispositivos tras un cambio de dominio. */
  loginPending: boolean;
  /**
   * Una aplicación de Skyway envía con este buzón: el titular no puede
   * actualizar el usuario (lo hace Skyway para que la aplicación no deje de enviar).
   */
  usadoPorApp: boolean;
  displayName: string;
  domain: string;
  quotaMb: number;
  usedBytes: number | null;
  usageCheckedAt: number | null;
  brandName: string;
  connection: DatosConexion;
  webmailUrl: string;
  appleProfileUrl: string;
  thunderbirdAndroidQr: string;
  /** Foto del titular (/api/portal/photo?v=…), o null si no tiene. */
  photoUrl: string | null;
  /** Contraseñas de aplicación sin revocar que dejaron de funcionar al actualizar el servidor de correo. */
  invalidatedAppPasswords: number;
  /** Su webmail es Bulwark: tras cambiar la contraseña hay que cerrarlo y volver a entrar. */
  newWebmail?: boolean;
  /** Se ofrece traer el correo de otro proveedor (hay contenedor de traslado). */
  traslado?: boolean;
}

export type EstadoTraslado = 'pendiente' | 'en_curso' | 'copiado' | 'fallo' | 'terminado' | 'cancelado' | 'caducado';
export type FalloTraslado = 'credenciales' | 'conexion' | 'certificado' | 'espacio' | 'otro';

/** GET /api/portal/traslado: el último traslado del buzón. La contraseña no se devuelve nunca. */
export interface Traslado {
  id: string;
  status: EstadoTraslado;
  /** null en uno cerrado: se eliminan con la contraseña. */
  server: string | null;
  username: string | null;
  sourceMessages: number | null;
  copiedMessages: number;
  failedMessages: number;
  passes: number;
  failure: FalloTraslado | null;
  requestedAt: number;
  lastPassAt: number | null;
  closedAt: number | null;
  /** Cuándo se elimina la contraseña, como máximo. */
  expiresAt: number | null;
}

/** GET /api/portal/descarga: la descarga del buzón en marcha y la última. */
export interface EstadoDescarga {
  enCurso: boolean;
  /** `skipped`: los que ya no estaban en el buzón al ir a leerlos. */
  ultima: { at: number; messages: number; skipped: number; complete: boolean } | null;
}

export interface ContrasenaAplicacion {
  id: string;
  mailboxId: string;
  email: string;
  name: string;
  createdAt: number;
  revokedAt: number | null;
  /** Dejó de funcionar con la actualización del servidor de correo; null si sigue valiendo. */
  invalidatedAt: number | null;
}

/** Explicación común (panel y «Mi buzón») de una contraseña de aplicación invalidada. */
export const TEXTO_INVALIDADA = 'Dejó de funcionar con la actualización del servidor de correo. Es necesario crear una nueva.';
/** POST /api/portal/login-update y POST /api/public/setup/:token/login-update. */
export interface RespuestaActualizarUsuario {
  ok: true;
  /** El usuario vigente: la dirección del buzón. */
  login: string;
}

/** Fila de GET /api/mailboxes/:id/setup-links */
export interface EnlaceConfiguracion {
  id: string;
  createdAt: number;
  expiresAt: number;
  lastOpenedAt: number | null;
  revokedAt: number | null;
  hasPassword: boolean;
  /** La administración puede volver a verlo y enviarlo mientras siga activo. */
  recoverable: boolean;
}

/** Respuesta de POST /api/mailboxes/:id/setup-links: la URL solo existe aquí. */
export interface EnlaceCreado {
  id: string;
  url: string;
  expiresAt: number;
  hasPassword: boolean;
}

/* ------------------------------ Dispositivo -------------------------------- */

export type Dispositivo = 'iphone' | 'mac' | 'android' | 'outlook' | 'thunderbird' | 'otros';

/**
 * Método más probable según el navegador desde el que se abre la página.
 * Solo decide qué guía va primero: todas siguen disponibles, porque es habitual
 * abrir el enlace en el ordenador para configurar el móvil.
 */
export function detectarDispositivo(): Dispositivo {
  if (typeof navigator === 'undefined') return 'otros';
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iphone';
  // iPadOS se presenta como un Mac de escritorio; lo delata la pantalla táctil.
  if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return 'iphone';
  if (/Android/i.test(ua)) return 'android';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  if (/Windows/i.test(ua)) return 'outlook';
  if (/Linux|X11|CrOS/i.test(ua)) return 'thunderbird';
  return 'otros';
}

/** El QR solo sirve si se ve en otra pantalla: en el propio móvil no se puede escanear. */
export function esDispositivoMovil(): boolean {
  const d = detectarDispositivo();
  return d === 'iphone' || d === 'android';
}

/* ------------------------------- Utilidades -------------------------------- */

export function mensajeError(err: unknown, porDefecto: string): string {
  return err instanceof ApiError ? err.message : porDefecto;
}

/**
 * El servidor no deja actualizar el usuario porque una aplicación de Skyway
 * envía con el buzón (409 `mailbox_used_by_app`). Su mensaje habla a quien
 * administra el correo («revoca sus contraseñas de aplicación…»): al titular
 * se le muestra `TEXTO_USADO_POR_APP`.
 */
export function esUsadoPorApp(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'mailbox_used_by_app';
}

/** Lo que ve el titular cuando una aplicación envía con su buzón (§3.15). */
export const TEXTO_USADO_POR_APP =
  'Este buzón lo usa una aplicación para enviar. Solicita a quien gestiona la web que lo actualice desde Skyway.';

/**
 * Copia al portapapeles con alternativa: la API moderna solo funciona en
 * contexto seguro (HTTPS), y un panel recién instalado puede estar en HTTP.
 * Devuelve si se copió de verdad, para no afirmar «Copiado» en falso.
 */
export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(texto);
      return true;
    }
  } catch {
    // Sin permiso: se intenta el método clásico.
  }
  try {
    const area = document.createElement('textarea');
    area.value = texto;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Descarga un fichero de una ruta autenticada con fetch + blob: un enlace
 * <a download> directo guardaría el JSON del error si la sesión ha caducado.
 */
export async function descargarFichero(url: string, nombrePorDefecto: string): Promise<void> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    let mensaje = `El servidor ha respondido con un error (${res.status}). Vuelve a intentarlo.`;
    let code = 'error';
    try {
      const data = (await res.json()) as { error?: string; code?: string };
      if (data.error) mensaje = data.error;
      if (data.code) code = data.code;
    } catch {
      // respuesta sin JSON
    }
    throw new ApiError(res.status, mensaje, code);
  }
  const blob = await res.blob();
  const disposicion = res.headers.get('content-disposition') || '';
  const nombre = /filename="?([^";]+)"?/i.exec(disposicion)?.[1] || nombrePorDefecto;
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** Tamaño legible en español (coma decimal). */
export function formatoBytes(bytes: number): string {
  const unidades = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let valor = bytes;
  let i = 0;
  while (valor >= 1024 && i < unidades.length - 1) {
    valor /= 1024;
    i += 1;
  }
  const texto = i === 0 ? String(valor) : valor.toLocaleString('es-ES', { maximumFractionDigits: 1 });
  return `${texto} ${unidades[i]}`;
}

/** Fecha y hora larga para textos dirigidos al titular («30 de septiembre a las 10:15»). */
export function fechaLarga(ts: number): string {
  const fecha = new Date(ts);
  const dia = fecha.toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
  const hora = fecha.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return `${dia} a las ${hora}`;
}

/**
 * Mensaje preparado para enviar el enlace desde el programa de correo de
 * quien administra. El destinatario queda en blanco a propósito: el titular
 * aún no tiene el buzón configurado, así que suele enviarse a otra dirección.
 */
export function mailtoEnlace(opts: { email: string; url: string; expiresAt: number; hasPassword: boolean }): string {
  const asunto = `Configuración de tu correo ${opts.email}`;
  const lineas = [
    'Buenos días:',
    '',
    `Ya tienes disponible tu buzón de correo ${opts.email}.`,
    '',
    'Para configurarlo en el móvil o en el ordenador, abre el siguiente enlace y sigue las instrucciones para tu dispositivo:',
    '',
    opts.url,
    '',
    `El enlace es válido hasta el ${fechaLarga(opts.expiresAt)}.`,
  ];
  if (opts.hasPassword) {
    lineas.push(
      'El enlace incluye la contraseña del buzón: no lo reenvíes a otras personas.',
    );
  }
  lineas.push('', 'Un saludo.');
  return `mailto:?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(lineas.join('\n'))}`;
}
