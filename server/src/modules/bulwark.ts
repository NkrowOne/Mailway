import crypto from 'node:crypto';
import { HttpError, badRequest } from '../core/errors';
import { plantillasDePartida, type MembretePlantillas, type PlantillaCorreo } from './plantillascorreo';

/*
 * Bulwark (JMAP, que cada cliente usa en lugar de
 * Roundcube): la marca por dominio que Mailway le aplica, su política y el
 * cliente de su API de administración.
 *
 * Este módulo no toca la base de datos ni la configuración del panel: recibe
 * los datos ya leídos y devuelve exactamente lo que Bulwark 1.22 espera. Así
 * lo pueden usar el vigilante, las rutas y el ensayo con contenedores reales
 * (deploy/bulwark/prueba.sh) sin arrancar el panel.
 *
 * Contrato comprobado en el código de Bulwark 1.13.0, 1.17.2 y 1.22.2 y
 * contra su contenedor:
 * - POST /api/admin/auth {password} → cookie admin_session (Max-Age 3600).
 *   Cada intento cuenta para su límite (5 por IP y 50 en total cada 15
 *   minutos), también los correctos: la sesión se reutiliza mientras dure.
 *   Desde la 1.21, un acceso correcto deja además la cookie admin_device
 *   (180 días): los intentos que la llevan cuentan solo para ese
 *   dispositivo (5 cada 15 minutos), no para el presupuesto que comparten
 *   todos, así que nadie más puede agotárselo al panel.
 * - GET /api/admin/config → { clave: { value, source } }.
 * - PATCH /api/admin/config {domainBranding: […]} sustituye la lista entera;
 *   si Bulwark descarta alguna entrada, responde 400 y no guarda nada. Desde
 *   la 1.21, cada entrada admite una paleta de colores (`palette`).
 * - GET /api/admin/policy (con la sesión, la política completa, con
 *   `scopes: []` aunque no haya ninguno) y PUT /api/admin/policy con la
 *   política entera (sin If-Match la sustituye, como antes). Bulwark completa
 *   al guardar los interruptores y themePolicy con sus valores por defecto.
 * - POST /api/admin/branding (multipart: file, slot y host) guarda la imagen
 *   en <ADMIN_CONFIG_DIR>/branding (el volumen de administración) como
 *   domain__<host>__<slot><ext>, con la extensión del tipo declarado, borra
 *   las demás versiones de ese host y hueco y, de paso, añade {host, slot:
 *   url} a domainBranding. Desde la 1.20 esa url lleva `?v=<versión>`.
 *   GET /api/admin/branding/<fichero> la sirve sin sesión (con nosniff y CSP
 *   sandbox; la pasarela deja leerla) y DELETE /api/admin/branding {slot,
 *   host} la retira (sin host retiraría la de la instancia: nunca se llama
 *   así).
 * - Sin cabeceras Origin ni Sec-Fetch-Site, una llamada de servidor a
 *   servidor pasa su comprobación de mismo origen.
 * La API de administración no está documentada para automatizarla: cada
 * versión nueva de Bulwark pasa por el ensayo antes de fijarse.
 */

/* ------------------------------ Marca por host ------------------------------ */

/**
 * Campos de texto de la marca que Bulwark admite por nombre
 * (lib/admin/domain-branding.ts, BRANDING_OVERRIDE_KEYS). Mailway solo
 * rellena algunos, pero los lee todos: la entrada de cada webmail es suya
 * entera y lo que se haya puesto a mano en Bulwark se retira.
 */
export const CAMPOS_MARCA_BULWARK = [
  'appName',
  'appShortName',
  'appDescription',
  'faviconUrl',
  'pwaIconUrl',
  'notificationBadgeUrl',
  'pwaScreenshotMobileUrl',
  'pwaScreenshotDesktopUrl',
  'pwaThemeColor',
  'pwaBackgroundColor',
  'appLogoLightUrl',
  'appLogoDarkUrl',
  'loginLogoLightUrl',
  'loginLogoDarkUrl',
  'loginCompanyName',
  'loginImprintUrl',
  'loginPrivacyPolicyUrl',
  'loginWebsiteUrl',
  'loginUsernamePlaceholder',
  'loginForgotPasswordUrl',
  'loginLayout',
  'loginBackgroundLightUrl',
  'loginBackgroundDarkUrl',
  'loginBackgroundDim',
  'loginBackgroundBlur',
  'accessibilityStatementUrl',
  'accessibilityFeedbackUrl',
  'helpUrl',
  'easyReadUrl',
  'signLanguageUrl',
] as const;

export type CampoMarcaBulwark = (typeof CAMPOS_MARCA_BULWARK)[number];

/**
 * Colores que la paleta de un nombre puede fijar (BRAND_PALETTE_TOKENS de
 * Bulwark 1.21+): el principal (botones, no leídos) y el acento (selección y
 * resaltados), cada uno con el color del texto que va encima. El aspecto de
 * Bulwark los lee en lugar de su azul; un tema instalado o elegido por el
 * usuario sigue ganando en lo que fije.
 */
export const TOKENS_PALETA_BULWARK = ['primary', 'primary-foreground', 'accent', 'accent-foreground'] as const;
export type TokenPaletaBulwark = (typeof TOKENS_PALETA_BULWARK)[number];
export type ColoresPaletaBulwark = Partial<Record<TokenPaletaBulwark, string>>;
/** La paleta de un nombre, en claro y en oscuro (`palette` de domainBranding). */
export interface PaletaBulwark {
  light?: ColoresPaletaBulwark;
  dark?: ColoresPaletaBulwark;
}

/**
 * La paleta de Nubimio, la empresa que da el correo (la misma que la capa de
 * Roundcube, deploy/roundcube/mailway_theme/mailway.css), en Bulwark, sin
 * complementos ni temas: la paleta por nombre que Bulwark admite. En claro,
 * la tinta (#131928) con texto blanco en los botones y la selección en el
 * pozo (#e9eaf0) con texto en tinta. En oscuro, Bulwark usa el mismo color
 * para los botones y para textos y no leídos sobre su fondo casi negro: el
 * papel (#f4f4f7) con texto en tinta es el que mantiene el contraste AA en los
 * dos usos; el acento, la noche (#242c41) con texto en papel. El cian de su
 * marca no va aquí: es solo el cursor del logotipo y, sobre claro, no llega
 * al contraste de un texto. Bulwark no expone el anillo de foco ni la
 * selección del modo oscuro: esos siguen siendo los suyos. Un cliente con
 * colores propios (colorTema, colorFondo) los conserva.
 */
export const PALETA_MAILWAY: Readonly<Required<PaletaBulwark>> = Object.freeze({
  light: Object.freeze({
    primary: '#131928',
    'primary-foreground': '#ffffff',
    accent: '#e9eaf0',
    'accent-foreground': '#131928',
  }),
  dark: Object.freeze({
    primary: '#f4f4f7',
    'primary-foreground': '#131928',
    accent: '#242c41',
    'accent-foreground': '#f4f4f7',
  }),
});

/** Una entrada de domainBranding tal como la guarda Bulwark. */
export type EntradaMarcaBulwark = { host: string; palette?: PaletaBulwark } & Partial<Record<CampoMarcaBulwark, string>>;

/** Webmail activo de un cliente que usa Bulwark, con la marca que debe mostrar. */
export interface WebmailConMarca {
  /** Nombre del webmail, p. ej. webmail.cliente.com (ya activo en Traefik). */
  host: string;
  /** Nombre con el que se presenta el correo web (título, pantalla de acceso). */
  nombre: string;
  /** Nombre corto de la aplicación instalada (PWA). */
  nombreCorto?: string;
  descripcion?: string;
  /** Empresa que firma la pantalla de acceso. */
  empresa?: string;
  /** Logotipo para fondo claro; también sirve para el oscuro si falta ese. */
  logoClaroUrl?: string;
  logoOscuroUrl?: string;
  faviconUrl?: string;
  /** Icono de la aplicación instalada; sin él, Bulwark usa el favicon. */
  iconoUrl?: string;
  colorTema?: string;
  colorFondo?: string;
  /** «Mi buzón» del cliente: el enlace del pie de la pantalla de acceso. */
  miBuzonUrl?: string;
  privacidadUrl?: string;
  avisoLegalUrl?: string;
  /** Colores de botones y selección (PALETA_MAILWAY); sin ella, el azul de Bulwark. */
  paleta?: PaletaBulwark;
}

/** El mismo criterio que whitelabel.ts para los dominios propios. */
const NOMBRE_HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
/** El de Bulwark (admite comodín a la izquierda): lo que guarda y lo que descarta. */
const HOST_BULWARK_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
/**
 * Rutas propias de Bulwark desde las que puede servir una imagen en el mismo
 * origen que cada webmail: la carpeta de marca montada y los recursos subidos
 * por su API de administración (la pasarela deja leer esos).
 */
const RUTA_RECURSO_RE = /^\/(?:branding|api\/admin\/branding)\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;
const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
/** Lo que Bulwark guarda en una paleta (#rgb, #rgba, #rrggbb o #rrggbbaa): va dentro de un <style>. */
const COLOR_PALETA_BULWARK_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const MAX_URL = 2048;

function normalizarHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '');
}

function invalida(host: string, detalle: string): HttpError {
  return badRequest(`La marca de ${host || '(sin nombre)'} para Bulwark no es válida: ${detalle}`, 'bulwark_marca_invalida');
}

function texto(valor: string | undefined, max: number, host: string, que: string, obligatorio = false): string | undefined {
  const limpio = (valor ?? '').trim();
  if (!limpio) {
    if (obligatorio) throw invalida(host, `falta ${que}.`);
    return undefined;
  }
  if (CONTROL_RE.test(limpio)) throw invalida(host, `${que} contiene caracteres de control.`);
  if (limpio.length > max) throw invalida(host, `${que} supera ${max} caracteres.`);
  return limpio;
}

/** Dirección https absoluta, sin credenciales: lo único que se enlaza desde el acceso. */
function urlHttps(valor: string | undefined, host: string, que: string): string | undefined {
  const limpio = (valor ?? '').trim();
  if (!limpio) return undefined;
  if (limpio.length > MAX_URL) throw invalida(host, `${que} es demasiado larga.`);
  let url: URL;
  try {
    url = new URL(limpio);
  } catch {
    throw invalida(host, `${que} no es una dirección válida.`);
  }
  if (url.protocol !== 'https:' || !url.hostname) throw invalida(host, `${que} debe empezar por https://.`);
  if (url.username || url.password) throw invalida(host, `${que} no puede llevar usuario ni contraseña.`);
  return url.href;
}

/**
 * Imagen de marca: https absoluta o una ruta de Bulwark del mismo origen.
 * Bulwark guarda las cadenas tal cual, así que la validación es de Mailway:
 * nada de javascript:, data: ni rutas que salgan de las carpetas de marca.
 */
function urlRecurso(valor: string | undefined, host: string, que: string): string | undefined {
  const limpio = (valor ?? '').trim();
  if (!limpio) return undefined;
  if (limpio.startsWith('/') && !limpio.startsWith('//')) {
    if (limpio.length > MAX_URL || !RUTA_RECURSO_RE.test(limpio) || limpio.split('/').some((s) => s === '..' || s === '.')) {
      throw invalida(host, `${que} debe ser https:// o una ruta de /branding/ o /api/admin/branding/.`);
    }
    return limpio;
  }
  return urlHttps(limpio, host, que);
}

function color(valor: string | undefined, host: string, que: string): string | undefined {
  const limpio = (valor ?? '').trim();
  if (!limpio) return undefined;
  if (!COLOR_RE.test(limpio)) throw invalida(host, `${que} debe ser un color #rgb o #rrggbb.`);
  return limpio.toLowerCase();
}

function ordenarPorHost<T extends { host: string }>(lista: T[]): T[] {
  return lista.sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
}

/**
 * Una paleta con los modos y los colores en un orden fijo y sin vacíos (la
 * misma paleta, el mismo JSON), o undefined si no fija ningún color. `leer`
 * decide qué se hace con cada valor: validar lo que se va a enviar o leer lo
 * guardado como Bulwark.
 */
function paletaCanonica(
  valor: unknown,
  leer: (modo: keyof PaletaBulwark, token: TokenPaletaBulwark, color: unknown) => string | undefined,
): PaletaBulwark | undefined {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return undefined;
  const paleta: PaletaBulwark = {};
  for (const modo of ['light', 'dark'] as const) {
    const colores = (valor as Record<string, unknown>)[modo];
    if (!colores || typeof colores !== 'object' || Array.isArray(colores)) continue;
    const salida: ColoresPaletaBulwark = {};
    for (const token of TOKENS_PALETA_BULWARK) {
      const color = leer(modo, token, (colores as Record<string, unknown>)[token]);
      if (color) salida[token] = color;
    }
    if (Object.keys(salida).length > 0) paleta[modo] = salida;
  }
  return Object.keys(paleta).length > 0 ? paleta : undefined;
}

/** Claves en el orden fijo de CAMPOS_MARCA_BULWARK y la paleta al final: la misma entrada, el mismo JSON. */
function entradaCanonica(
  host: string,
  campos: Partial<Record<CampoMarcaBulwark, string | undefined>>,
  paleta?: PaletaBulwark,
): EntradaMarcaBulwark {
  const entrada: EntradaMarcaBulwark = { host };
  for (const campo of CAMPOS_MARCA_BULWARK) {
    const valor = campos[campo];
    if (typeof valor === 'string' && valor.length > 0) entrada[campo] = valor;
  }
  if (paleta) entrada.palette = paleta;
  return entrada;
}

/**
 * La lista domainBranding de Bulwark a partir de los webmail de los clientes,
 * ordenada por nombre. Lanza `bulwark_marca_invalida` (400) ante cualquier
 * dato que Bulwark descartaría o que no debe llegar a una página pública:
 * mejor no sincronizar que publicar una marca a medias.
 */
export function marcaPorHostBulwark(webmails: readonly WebmailConMarca[]): EntradaMarcaBulwark[] {
  const vistos = new Set<string>();
  const salida: EntradaMarcaBulwark[] = [];
  for (const webmail of webmails) {
    const host = normalizarHost(webmail.host ?? '');
    // Solo nombres exactos: un comodín (*.dominio) alcanzaría nombres de
    // otros clientes servidos por el mismo Bulwark.
    if (!NOMBRE_HOST_RE.test(host)) throw invalida(host, 'el nombre del webmail no es un dominio válido.');
    if (vistos.has(host)) throw invalida(host, 'el nombre aparece dos veces.');
    vistos.add(host);

    const logoClaro = urlRecurso(webmail.logoClaroUrl, host, 'el logotipo claro');
    // Sin logotipo oscuro, el claro: en modo oscuro se vería el de la
    // instancia, que en un webmail de marca blanca es peor que un contraste flojo.
    const logoOscuro = urlRecurso(webmail.logoOscuroUrl, host, 'el logotipo oscuro') ?? logoClaro;
    // Bulwark escribe la paleta dentro de un <style>: solo colores #rgb o
    // #rrggbb, como los demás de la marca, y solo sus modos y sus colores
    // (Bulwark descartaría el resto sin avisar).
    if (webmail.paleta !== undefined) {
      const paletaRecibida: unknown = webmail.paleta;
      if (!paletaRecibida || typeof paletaRecibida !== 'object' || Array.isArray(paletaRecibida)) {
        throw invalida(host, 'la paleta no es válida.');
      }
      for (const [modo, colores] of Object.entries(paletaRecibida)) {
        if (modo !== 'light' && modo !== 'dark') throw invalida(host, `la paleta no tiene el modo «${modo}».`);
        if (colores === undefined) continue;
        if (!colores || typeof colores !== 'object' || Array.isArray(colores)) {
          throw invalida(host, 'la paleta no es válida.');
        }
        const desconocido = Object.keys(colores).find((t) => !(TOKENS_PALETA_BULWARK as readonly string[]).includes(t));
        if (desconocido) throw invalida(host, `la paleta no tiene el color «${desconocido}».`);
      }
    }
    const paleta = paletaCanonica(webmail.paleta, (modo, token, valor) => {
      const que = `el color ${token} del modo ${modo === 'light' ? 'claro' : 'oscuro'}`;
      if (valor !== undefined && typeof valor !== 'string') throw invalida(host, `${que} debe ser un color #rgb o #rrggbb.`);
      return color(valor, host, que);
    });
    salida.push(
      entradaCanonica(host, {
        appName: texto(webmail.nombre, 60, host, 'el nombre del correo web', true),
        appShortName: texto(webmail.nombreCorto, 30, host, 'el nombre corto'),
        appDescription: texto(webmail.descripcion, 200, host, 'la descripción'),
        faviconUrl: urlRecurso(webmail.faviconUrl, host, 'el favicon'),
        pwaIconUrl: urlRecurso(webmail.iconoUrl, host, 'el icono'),
        pwaThemeColor: color(webmail.colorTema, host, 'el color del tema'),
        pwaBackgroundColor: color(webmail.colorFondo, host, 'el color de fondo'),
        appLogoLightUrl: logoClaro,
        appLogoDarkUrl: logoOscuro,
        loginLogoLightUrl: logoClaro,
        loginLogoDarkUrl: logoOscuro,
        loginCompanyName: texto(webmail.empresa, 80, host, 'la empresa'),
        loginImprintUrl: urlHttps(webmail.avisoLegalUrl, host, 'el aviso legal'),
        loginPrivacyPolicyUrl: urlHttps(webmail.privacidadUrl, host, 'la política de privacidad'),
        loginWebsiteUrl: urlHttps(webmail.miBuzonUrl, host, 'el enlace a «Mi buzón»'),
      }, paleta),
    );
  }
  return ordenarPorHost(salida);
}

/**
 * Lo que Bulwark guarda a partir de un valor de domainBranding (la misma
 * lectura que su parseDomainBranding): entradas sin nombre válido o
 * repetidas fuera, solo los campos conocidos y no vacíos, y de la paleta
 * solo los colores hexadecimales, en minúsculas. Ordenada por nombre para
 * comparar: el orden no cambia qué marca recibe cada host.
 */
export function normalizarMarcaBulwark(valor: unknown): EntradaMarcaBulwark[] {
  let lista = valor;
  if (typeof lista === 'string') {
    try {
      lista = JSON.parse(lista);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(lista)) return [];
  const vistos = new Set<string>();
  const salida: EntradaMarcaBulwark[] = [];
  for (const item of lista) {
    if (!item || typeof item !== 'object') continue;
    const registro = item as Record<string, unknown>;
    const host = normalizarHost(typeof registro.host === 'string' ? registro.host : '');
    if (!host || !HOST_BULWARK_RE.test(host) || vistos.has(host)) continue;
    vistos.add(host);
    const campos: Partial<Record<CampoMarcaBulwark, string>> = {};
    for (const campo of CAMPOS_MARCA_BULWARK) {
      const v = registro[campo];
      if (typeof v === 'string') campos[campo] = v;
    }
    const paleta = paletaCanonica(registro.palette, (_modo, _token, valor) =>
      typeof valor === 'string' && COLOR_PALETA_BULWARK_RE.test(valor.trim()) ? valor.trim().toLowerCase() : undefined,
    );
    salida.push(entradaCanonica(host, campos, paleta));
  }
  return ordenarPorHost(salida);
}

/* --------------------------------- Política --------------------------------- */

/** App fija de la barra lateral (AdminSidebarApp de Bulwark). */
export interface AppLateralBulwark {
  id: string;
  name: string;
  url: string;
  icon: string;
  openMode: 'tab' | 'inline';
  showOnMobile: boolean;
}

/** La política de Bulwark (SettingsPolicy) que se envía entera con PUT. */
export interface PoliticaBulwark {
  restrictions: Record<string, unknown>;
  features: Record<string, boolean>;
  defaults: Record<string, unknown>;
  themePolicy: {
    disabledBuiltinThemes: string[];
    disabledThemes: string[];
    defaultThemeId: string | null;
    defaultColorMode: 'light' | 'dark' | 'system' | null;
    lockColorMode: boolean;
  };
  forceEnabledPlugins: string[];
  approvedPlugins: string[];
  forceEnabledThemes: string[];
  pushRelays: { label: string; url: string }[];
  pushRelayUrl: string;
  pushRelayUrlLocked: boolean;
  defaultSidebarApps: AppLateralBulwark[];
  /** Directorio, sugerencias y uso compartido solo con cuentas de los dominios propios (1.21.2+). */
  directorySameDomainOnly: boolean;
  /** Nombres de cuenta (lo de antes de la @) que no aparecen en esas listas (1.21.2+). */
  directoryHiddenLocalparts: string[];
  /** De la organización, solo las secciones que fija Mailway (Bulwark completa el resto). */
  organisation: {
    session: { idleMinutes: number; maxHours: number; warnSeconds: number };
    templates: { library: PlantillaCorreo[] };
  };
  /** Por dominio: las plantillas con el nombre de cada negocio. Cada buzón solo recibe el suyo. */
  scopes: AmbitoBulwark[];
}

/** Un ámbito de la política de Bulwark (lib/admin/policy-scopes.ts). */
export interface AmbitoBulwark {
  id: string;
  label: string;
  match: { domains: string[] };
  policy: {
    // Vacíos: Bulwark los añade al guardar y la comparación con lo guardado es exacta.
    features: Record<string, never>;
    restrictions: Record<string, never>;
    defaults: Record<string, never>;
    organisation: { templates: { library: PlantillaCorreo[] } };
  };
}

/** Un negocio con sus dominios, para firmar sus plantillas. */
export interface NegocioBulwark extends MembretePlantillas {
  id: string;
  dominios: string[];
}

/** Topes de Bulwark: ámbitos en una política y forma de su identificador. */
const MAX_AMBITOS = 200;
/**
 * Negocios con su logotipo en las plantillas. Cada uno son unos 140 KB y la
 * política se guarda y se envía entera; los demás llevan el nombre en texto.
 */
const MAX_CON_LOGOTIPO = 40;
const ID_AMBITO_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function ambitosDePlantillas(negocios: readonly NegocioBulwark[]): AmbitoBulwark[] {
  // Primero, la marca de quien da el servicio.
  const conLogotipo = new Set(
    negocios
      .filter((n) => n.logo && n.dominios.length > 0)
      .sort((a, b) => Number(b.cursor ?? false) - Number(a.cursor ?? false))
      .slice(0, MAX_CON_LOGOTIPO),
  );
  return negocios
    .filter((n) => n.dominios.length > 0 && n.nombre.trim())
    .map((n) => ({ negocio: n, id: `negocio-${n.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 64) }))
    .filter(({ id }) => ID_AMBITO_RE.test(id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_AMBITOS)
    .map(({ negocio, id }) => ({
      id,
      label: negocio.nombre.trim().slice(0, 80),
      match: { domains: [...negocio.dominios].sort() },
      policy: { features: {}, restrictions: {}, defaults: {}, organisation: { templates: { library: plantillasDePartida(conLogotipo.has(negocio) ? negocio : { ...negocio, logo: null }) } } },
    }));
}

/**
 * Horas que dura como mucho una sesión de Bulwark: 7 días, como el
 * «Recordarme durante 7 días» de Roundcube (Bulwark ofrece 30 días).
 */
export const HORAS_SESION_BULWARK = 7 * 24;

export interface OpcionesPoliticaBulwark {
  /**
   * «Mi buzón» del panel de la instancia: app fija en la barra lateral (en
   * Mountain View, en el menú «Apps»), que se abre en otra pestaña. La política es de toda la instancia, no por
   * cliente: el enlace por cliente es el de la pantalla de acceso.
   */
  miBuzonUrl?: string;
  /** Calendario y tareas (CalDAV/JMAP del motor). Por defecto, sí. */
  calendario?: boolean;
  /** Contactos del servidor (CardDAV/JMAP). Por defecto, sí. */
  contactos?: boolean;
  /** Archivos del motor (FileNode/WebDAV): ocupan la cuota del buzón. Por defecto, no. */
  archivos?: boolean;
  /**
   * Relé de notificaciones push propio (https). Sin él, quien active las
   * notificaciones del navegador las recibe a través del relé alojado de
   * Bulwark (ver deploy/bulwark/README.md).
   */
  relePush?: string;
  /** Negocios cuyas plantillas de correo llevan su nombre en la cabecera. */
  negocios?: readonly NegocioBulwark[];
}

export const ID_APP_MI_BUZON = 'admin-app-mi-buzon';

/**
 * Cuentas que Bulwark no enseña en el directorio ni en las sugerencias: la
 * del remitente de las configuraciones (REMITENTE_CONFIGURACION de
 * remitente.ts, configuration@<dominio>), que existe en el motor pero no es
 * de nadie. Va escrita aquí porque este módulo no importa nada del panel; una
 * prueba exige que coincida.
 */
export const CUENTAS_OCULTAS_BULWARK: readonly string[] = Object.freeze(['configuration']);

/**
 * El diseño con el que empieza quien no ha elegido otro (Configuración →
 * Apariencia de Bulwark, `interfaceLayout`): «Mountain View», la bandeja a lo
 * ancho y la conversación en su lugar, como Gmail.
 */
export const DISENO_DE_PARTIDA_BULWARK = 'mountain-view';

/**
 * Etiquetas de color de partida (`defaults.emailKeywords` de Bulwark 1.17+):
 * las de Bulwark (DEFAULT_KEYWORDS, mismos `id` y `color`) con el nombre en
 * español.
 */
export const ETIQUETAS_DE_PARTIDA_BULWARK: readonly { id: string; label: string; color: string }[] = Object.freeze([
  { id: 'red', label: 'Rojo', color: 'red' },
  { id: 'orange', label: 'Naranja', color: 'orange' },
  { id: 'yellow', label: 'Amarillo', color: 'yellow' },
  { id: 'green', label: 'Verde', color: 'green' },
  { id: 'blue', label: 'Azul', color: 'blue' },
  { id: 'purple', label: 'Morado', color: 'purple' },
  { id: 'pink', label: 'Rosa', color: 'pink' },
]);

/**
 * La política de Mailway para Bulwark. Todos los interruptores van
 * explícitos para que un valor por defecto que cambie en una versión nueva
 * de Bulwark no cambie lo que ven los usuarios sin que nadie lo decida.
 */
export function politicaBulwark(opciones: OpcionesPoliticaBulwark = {}): PoliticaBulwark {
  const calendario = opciones.calendario ?? true;
  const miBuzon = urlHttps(opciones.miBuzonUrl, 'la política', 'el enlace a «Mi buzón»');
  const rele = urlHttps(opciones.relePush, 'la política', 'el relé de notificaciones');
  return {
    // Con candado: Bulwark lo aplica en cada carga, también sobre lo que
    // el usuario hubiera elegido o importado.
    restrictions: {
      // Imágenes y contenido remotos (píxeles de seguimiento): se pregunta
      // en cada mensaje; nadie puede dejarlos cargar siempre.
      externalContentPolicy: { locked: true, value: 'ask' },
      // Al responder, solo las identidades propias: con «domain», Bulwark
      // pondría en el remitente un alias del dominio, que en el motor es una
      // lista y no una identidad del buzón.
      replyIdentityMatch: { locked: true, value: 'exact' },
      // La pasarela corta /api/favicon: el interruptor no haría nada.
      senderFavicons: { locked: true, value: false },
    },
    features: {
      // Complementos: código de terceros en el origen del correo web.
      pluginsEnabled: false,
      pluginsUploadEnabled: false,
      requirePluginApproval: true,
      themesEnabled: true,
      // Temas que sube cada usuario (CSS propio): superficie sin beneficio claro.
      userThemesEnabled: false,
      // Apps que añade cada usuario a la barra lateral: amplían frame-src de
      // la CSP con orígenes arbitrarios. Las fijas de la política siguen.
      sidebarAppsEnabled: false,
      settingsExportEnabled: true,
      customKeywordsEnabled: true,
      templatesEnabled: true,
      calendarEnabled: calendario,
      calendarTasksEnabled: calendario,
      // S/MIME y PGP son complementos desde Bulwark 1.7.6 (este interruptor
      // ya no hace nada) y los complementos van apagados.
      smimeEnabled: false,
      externalContentEnabled: true,
      debugModeEnabled: false,
      folderIconsEnabled: true,
      hoverActionsConfigEnabled: true,
      tabTitleSubjectEnabled: true,
      filesEnabled: opciones.archivos ?? false,
      contactsEnabled: opciones.contactos ?? true,
      allMailViewEnabled: false,
      crossUnreadViewEnabled: false,
      crossStarredViewEnabled: false,
      crossAllViewEnabled: false,
      unifiedCrossAccountEnabled: false,
      // Copia cifrada de la lista de cuentas en el servidor de Bulwark (1.14) y,
      // con la segunda, también las contraseñas de los buzones: no.
      accountArchiveEnabled: false,
      accountArchivePasswordsEnabled: false,
      // Remitente libre en el redactor (1.15): el motor sigue exigiendo que la
      // dirección sea del buzón o de sus alias. Como hasta ahora, sí.
      customFromEnabled: true,
      archiveActionEnabled: true,
      // Etiquetas por encima de los buzones compartidos en la barra lateral
      // (1.17.2): solo cambia el orden. Como en Bulwark, no.
      tagsAboveSharedEnabled: false,
      // Tarjetas de reservas, envíos y pedidos a partir del marcado
      // schema.org del propio mensaje (1.19.1): se leen en el navegador, sin
      // pedir nada fuera. Como en Bulwark, sí.
      structuredMailEnabled: true,
      // Imágenes remotas pedidas por el servidor de Bulwark (1.22): saldría
      // a cualquier dirección en nombre de cada buzón. Con el contenido
      // remoto a petición (candado de arriba), quien lo pide lo ve desde su
      // navegador. Como en Bulwark, no (la pasarela también lo corta).
      remoteContentProxyEnabled: false,
    },
    // Valores de partida (Bulwark 1.16+): solo para lo que el usuario no ha
    // elegido; puede cambiarlos.
    defaults: {
      // Los favicons de los remitentes los pide el servidor de Bulwark a
      // cada dominio que escribe (también los corta la pasarela).
      senderFavicons: false,
      // La firma al final de lo que se escribe, encima de la cita.
      signaturePosition: 'above_quote',
      // «Deshacer envío» durante 10 s: el motor retiene el mensaje
      // (FUTURERELEASE) y cancelarlo no deja rastro fuera.
      sendDelaySeconds: 10,
      // «Mountain View» de partida; cada titular puede volver al diseño de
      // Bulwark en Configuración → Apariencia, y entonces cuenta su elección.
      interfaceLayout: DISENO_DE_PARTIDA_BULWARK,
      // Las siete etiquetas de color con las que empieza cada buzón, en
      // español (Bulwark las trae en inglés aunque la interfaz no lo esté).
      // Los mismos identificadores y colores que las suyas: quien ya las
      // usaba no pierde nada, y quien las cambió conserva las suyas.
      emailKeywords: ETIQUETAS_DE_PARTIDA_BULWARK.map((e) => ({ ...e })),
    },
    themePolicy: {
      disabledBuiltinThemes: [],
      disabledThemes: [],
      defaultThemeId: null,
      defaultColorMode: null,
      lockColorMode: false,
    },
    forceEnabledPlugins: [],
    approvedPlugins: [],
    forceEnabledThemes: [],
    pushRelays: [],
    pushRelayUrl: rele ? rele.replace(/\/+$/, '') : '',
    pushRelayUrlLocked: Boolean(rele),
    defaultSidebarApps: miBuzon
      ? [
          {
            id: ID_APP_MI_BUZON,
            name: 'Mi buzón',
            url: miBuzon,
            icon: 'tabler:user-circle',
            // El panel no se deja enmarcar: en una pestaña propia.
            openMode: 'tab',
            showOnMobile: true,
          },
        ]
      : [],
    // Un Bulwark para todos los clientes: el directorio, las sugerencias de
    // destinatarios, el uso compartido y la disponibilidad solo enseñan
    // cuentas de los dominios del propio buzón (y de sus alias), nunca las
    // de otro cliente. Solo cambia lo que muestra Bulwark, no lo que el
    // motor responde a quien pregunta por JMAP.
    directorySameDomainOnly: true,
    directoryHiddenLocalparts: [...CUENTAS_OCULTAS_BULWARK],
    // «Recordarme» dura 7 días como mucho, igual que en Roundcube; el tope
    // también acota la sesión sin recordar, que acaba con el navegador. La
    // inactividad queda en 0: el script de Mailway en la pasarela ya cierra
    // la sesión no recordada a los 30 minutos sin actividad, como el
    // session_lifetime de Roundcube.
    organisation: {
      session: { idleMinutes: 0, maxHours: HORAS_SESION_BULWARK, warnSeconds: 60 },
      // Las plantillas de partida, de solo lectura («Duplicar» para cambiarlas).
      templates: { library: plantillasDePartida() },
    },
    scopes: ambitosDePlantillas(opciones.negocios ?? []),
  };
}

/** JSON con las claves de los objetos ordenadas: misma estructura, misma cadena. */
function jsonCanonico(valor: unknown): string {
  if (Array.isArray(valor)) return `[${valor.map(jsonCanonico).join(',')}]`;
  if (valor && typeof valor === 'object') {
    const claves = Object.keys(valor as Record<string, unknown>)
      .filter((k) => (valor as Record<string, unknown>)[k] !== undefined)
      .sort();
    return `{${claves.map((k) => `${JSON.stringify(k)}:${jsonCanonico((valor as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(valor ?? null);
}

/**
 * ¿La política guardada en Bulwark es ya la deseada? Se compara todo lo que
 * Mailway fija; de los interruptores y de la política de temas, solo las
 * claves que Mailway conoce (y lo mismo de la sesión de `organisation`):
 * Bulwark los completa con sus valores por defecto al guardar, y las claves
 * que traiga una versión nueva harían que cada sincronización volviera a
 * escribir la política.
 */
export function politicaCoincide(guardada: unknown, deseada: PoliticaBulwark): boolean {
  if (!guardada || typeof guardada !== 'object') return false;
  const g = guardada as Record<string, unknown>;
  const conocidas = (objeto: unknown, deseado: Record<string, unknown>): boolean => {
    const o = (objeto && typeof objeto === 'object' ? objeto : {}) as Record<string, unknown>;
    return Object.entries(deseado).every(([clave, valor]) => jsonCanonico(o[clave] ?? null) === jsonCanonico(valor));
  };
  if (!conocidas(g.features, deseada.features)) return false;
  if (!conocidas(g.themePolicy, deseada.themePolicy)) return false;
  // Bulwark completa `organisation` con todas sus secciones: solo cuentan las
  // que fija Mailway (la sesión, con sus tres campos, y las plantillas).
  const org = (g.organisation && typeof g.organisation === 'object' ? g.organisation : {}) as Record<string, unknown>;
  if (!conocidas(org.session, deseada.organisation.session)) return false;
  if (!conocidas(org.templates, deseada.organisation.templates)) return false;
  const { features: _features, themePolicy: _themePolicy, organisation: _organisation, ...resto } = deseada;
  for (const [clave, valor] of Object.entries(resto)) {
    if (jsonCanonico(g[clave] ?? null) !== jsonCanonico(valor)) return false;
  }
  return true;
}

/* ---------------------------------- Huella ----------------------------------- */

export interface EstadoDeseadoBulwark {
  marca: EntradaMarcaBulwark[];
  politica: PoliticaBulwark;
}

/**
 * Huella estable de lo que se quiere tener en Bulwark (sha256 en hex). No
 * depende del orden de los webmail ni de las claves: si coincide con la de la
 * última sincronización correcta, no hace falta ni iniciar sesión.
 */
export function huellaBulwark(estado: EstadoDeseadoBulwark): string {
  const canonico = jsonCanonico({ marca: normalizarMarcaBulwark(estado.marca), politica: estado.politica });
  return crypto.createHash('sha256').update(canonico).digest('hex');
}

/**
 * Cada cuánto se compara con Bulwark aunque la huella no haya cambiado: si
 * su volumen se pierde o alguien toca la configuración a mano, la marca se
 * repone sola. Cada comparación cuesta un inicio de sesión como mucho.
 */
export const REVISION_BULWARK_MS = 6 * 60 * 60 * 1000;

export function necesitaSincronizarBulwark(opciones: {
  huellaActual: string;
  huellaAplicada: string | null;
  aplicadaEn: number | null;
  ahora?: number;
  revisionMs?: number;
}): boolean {
  if (!opciones.huellaAplicada || opciones.huellaAplicada !== opciones.huellaActual) return true;
  if (opciones.aplicadaEn === null) return true;
  const ahora = opciones.ahora ?? Date.now();
  return ahora - opciones.aplicadaEn >= (opciones.revisionMs ?? REVISION_BULWARK_MS);
}

/* ----------------------------- Recursos de marca ----------------------------- */

/**
 * Huecos de domainBranding con imagen subida por el panel. Los logotipos de
 * la pantalla de acceso usan los mismos ficheros que los de la aplicación
 * (marcaPorHostBulwark): no hace falta subirlos dos veces.
 */
export const HUECOS_RECURSO_BULWARK = ['faviconUrl', 'pwaIconUrl', 'appLogoLightUrl', 'appLogoDarkUrl'] as const;
export type HuecoRecursoBulwark = (typeof HUECOS_RECURSO_BULWARK)[number];

/** Solo mapas de bits: un SVG sería código en el origen del correo web. */
export type TipoRecursoBulwark = 'image/png' | 'image/jpeg' | 'image/webp';

/** La extensión que pone Bulwark según el tipo declarado de la subida. */
const EXTENSION_RECURSO: Record<TipoRecursoBulwark, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

const NOMBRE_RECURSO_RE = /^domain__(mw-[0-9a-f]{32})__(faviconUrl|pwaIconUrl|appLogoLightUrl|appLogoDarkUrl)\.(?:png|jpg|webp)$/;

/**
 * Imagen de marca que el panel sube a Bulwark (POST /api/admin/branding).
 * Bulwark la guarda como domain__<host>__<hueco><ext>; el «host» de la subida
 * no es un webmail, sino una sola etiqueta sacada del sha256 de la imagen
 * (mw-<32 hex>), que no puede coincidir con un nombre de verdad. Así el nombre
 * del fichero depende del contenido: cada versión tiene su dirección, el
 * navegador (que guarda la imagen una hora) y Bulwark (que guarda en memoria
 * el icono de la aplicación por dirección) no se quedan con la anterior, y la
 * misma imagen en varios webmail se sube una sola vez.
 */
export interface RecursoMarcaBulwark {
  /** Fichero en Bulwark. */
  nombre: string;
  /** Dirección relativa que se pone en domainBranding (/api/admin/branding/<nombre>). */
  ruta: string;
  host: string;
  hueco: HuecoRecursoBulwark;
  tipo: TipoRecursoBulwark;
  sha256: string;
  datos: Buffer;
}

function sha256Hex(datos: Buffer): string {
  return crypto.createHash('sha256').update(datos).digest('hex');
}

/**
 * Nombre, ruta y host de subida de una imagen a partir de su sha256: sirve
 * para calcular la marca deseada sin leer los bytes.
 */
export function nombreRecursoBulwark(
  sha256: string,
  tipo: TipoRecursoBulwark,
  hueco: HuecoRecursoBulwark,
): Pick<RecursoMarcaBulwark, 'nombre' | 'ruta' | 'host'> {
  if (!/^[0-9a-f]{64}$/.test(sha256) || !EXTENSION_RECURSO[tipo] || !HUECOS_RECURSO_BULWARK.includes(hueco)) {
    throw badRequest('La imagen de marca no es válida para Bulwark.', 'bulwark_marca_invalida');
  }
  const host = `mw-${sha256.slice(0, 32)}`;
  const nombre = `domain__${host}__${hueco}${EXTENSION_RECURSO[tipo]}`;
  return { nombre, ruta: `/api/admin/branding/${nombre}`, host };
}

export function recursoMarcaBulwark(datos: Buffer, tipo: TipoRecursoBulwark, hueco: HuecoRecursoBulwark): RecursoMarcaBulwark {
  const sha256 = sha256Hex(datos);
  return { ...nombreRecursoBulwark(sha256, tipo, hueco), hueco, tipo, sha256, datos };
}

/** Host y hueco con que se subió un fichero del panel, o null si no es uno suyo. */
export function analizarNombreRecursoBulwark(nombre: string): { host: string; hueco: HuecoRecursoBulwark } | null {
  const m = NOMBRE_RECURSO_RE.exec(nombre);
  return m ? { host: m[1]!, hueco: m[2] as HuecoRecursoBulwark } : null;
}

/**
 * Si la dirección que Bulwark devuelve al subir una imagen es la del fichero
 * esperado. Desde la 1.20 lleva detrás `?v=<versión>` (un resumen de los
 * bytes, para que el navegador no se quede con la anterior); Mailway pone en
 * domainBranding la dirección sin versión, porque el nombre ya cambia con el
 * contenido. Cualquier otro nombre significa que Bulwark los forma de otra
 * manera y domainBranding apuntaría a nada.
 */
export function rutaSubidaCoincide(url: unknown, ruta: string): boolean {
  if (typeof url !== 'string') return false;
  if (url === ruta) return true;
  const prefijo = `${ruta}?v=`;
  return url.startsWith(prefijo) && /^[A-Za-z0-9_-]{1,64}$/.test(url.slice(prefijo.length));
}

/* ------------------------- Cliente de administración ------------------------- */

/** Error de Bulwark con el código estable del panel; `reintentarEnS` si limita. */
export class ErrorBulwark extends HttpError {
  reintentarEnS?: number;

  constructor(message: string, code: string, reintentarEnS?: number) {
    super(502, message, code);
    this.reintentarEnS = reintentarEnS;
  }
}

export interface OpcionesClienteBulwark {
  /** Dirección interna de Bulwark (http://mailway-bulwark:3000), nunca la pasarela. */
  url: string;
  /** ADMIN_PASSWORD de Bulwark. No aparece en errores ni registros. */
  contrasena: string;
  /** Tiempo máximo de cada petición. */
  tiempoMaximoMs?: number;
  /** Para las pruebas. */
  fetch?: typeof fetch;
}

const COOKIE_ADMIN = 'admin_session';
/**
 * Cookie de dispositivo de administración (Bulwark 1.21+): quien la presenta
 * al iniciar sesión tiene sus propios cinco intentos cada 15 minutos y no
 * gasta del cupo que comparten todos los demás (50), que cualquiera puede
 * agotar. Solo sirve para eso; se guarda en memoria y se envía al iniciar
 * sesión.
 */
const COOKIE_DISPOSITIVO = 'admin_device';
/** ADMIN_SESSION_TTL por defecto de Bulwark, si la cookie no dice otra cosa. */
const DURACION_SESION_S = 3600;
/** Se renueva antes de que caduque: una petición no debe empezar con la sesión agotándose. */
const MARGEN_SESION_MS = 60_000;

interface Respuesta {
  status: number;
  datos: unknown;
  cabeceras: Headers;
}

function textoError(datos: unknown): string {
  const error = datos && typeof datos === 'object' ? (datos as { error?: unknown }).error : undefined;
  return typeof error === 'string' && error ? error.slice(0, 200) : '';
}

function codigoRed(err: unknown): string {
  let actual: unknown = err;
  for (let i = 0; i < 4 && actual && typeof actual === 'object'; i++) {
    const code = (actual as { code?: unknown }).code;
    if (typeof code === 'string' && code) return code;
    actual = (actual as { cause?: unknown }).cause;
  }
  return 'error de red';
}

/**
 * Cliente de la API de administración de Bulwark. Inicia sesión con la
 * contraseña de administración, reutiliza la cookie mientras dura (cada
 * inicio cuenta para el límite de Bulwark) y aplica marca y política solo si
 * difieren de lo guardado: llamarlo dos veces seguidas no escribe nada.
 */
export class ClienteAdminBulwark {
  private readonly base: string;
  private readonly contrasena: string;
  private readonly tiempoMaximoMs: number;
  private readonly fetchImpl: typeof fetch;
  private cookie: string | null = null;
  private caducaEn = 0;
  private dispositivo: string | null = null;
  private iniciando: Promise<string> | null = null;

  constructor(opciones: OpcionesClienteBulwark) {
    let url: URL;
    try {
      url = new URL(opciones.url);
    } catch {
      throw badRequest('La dirección interna de Bulwark no es válida.', 'bulwark_configuracion');
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      throw badRequest('La dirección interna de Bulwark debe ser http(s):// y sin credenciales.', 'bulwark_configuracion');
    }
    if (!opciones.contrasena) {
      throw badRequest('Falta la contraseña de administración de Bulwark.', 'bulwark_configuracion');
    }
    this.base = url.origin + url.pathname.replace(/\/+$/, '');
    this.contrasena = opciones.contrasena;
    this.tiempoMaximoMs = opciones.tiempoMaximoMs ?? 10_000;
    this.fetchImpl = opciones.fetch ?? fetch;
  }

  /** Estado de /api/health (no necesita sesión). */
  async salud(): Promise<string> {
    const r = await this.peticion('GET', '/api/health');
    const estado = r.datos && typeof r.datos === 'object' ? (r.datos as { status?: unknown }).status : undefined;
    if (r.status !== 200 || typeof estado !== 'string') {
      throw new ErrorBulwark(`Bulwark ha respondido ${r.status} a la comprobación de salud.`, 'bulwark_error');
    }
    return estado;
  }

  /** La marca por dominio guardada en Bulwark, normalizada. */
  async leerMarca(): Promise<EntradaMarcaBulwark[]> {
    const config = await this.leerConfiguracion();
    return normalizarMarcaBulwark(config.domainBranding?.value);
  }

  /**
   * Deja domainBranding como `entradas` si no lo está ya. Devuelve además las
   * claves que alguien fijó en config.json de Bulwark: tapan las variables
   * de entorno del compose y conviene saberlo.
   */
  async aplicarMarca(entradas: EntradaMarcaBulwark[]): Promise<{ cambiada: boolean; clavesFijadas: string[] }> {
    const deseada = normalizarMarcaBulwark(entradas);
    if (deseada.length !== entradas.length) {
      throw badRequest('La marca para Bulwark tiene entradas que Bulwark descartaría.', 'bulwark_marca_invalida');
    }
    const config = await this.leerConfiguracion();
    const clavesFijadas = Object.entries(config)
      .filter(([clave, v]) => v?.source === 'admin' && clave !== 'domainBranding')
      .map(([clave]) => clave)
      .sort();
    const guardada = normalizarMarcaBulwark(config.domainBranding?.value);
    if (jsonCanonico(guardada) === jsonCanonico(deseada)) return { cambiada: false, clavesFijadas };
    const r = await this.conSesion('PATCH', '/api/admin/config', { domainBranding: deseada });
    this.exigirOk(r, 'la marca por dominio');
    return { cambiada: true, clavesFijadas };
  }

  /** La política completa guardada en Bulwark (con la sesión de administración). */
  async leerPolitica(): Promise<unknown> {
    const r = await this.conSesion('GET', '/api/admin/policy');
    this.exigirOk(r, 'la lectura de la política');
    if (r.cabeceras.get('x-bulwark-policy-scope') === 'public') {
      // Sin la sesión, Bulwark responde la parte pública (sin las apps de la
      // barra lateral): compararla daría siempre «distinta».
      throw new ErrorBulwark('Bulwark ha devuelto la política pública en lugar de la completa.', 'bulwark_error');
    }
    return r.datos;
  }

  /**
   * Bytes de una imagen subida por el panel, por la lectura pública de
   * Bulwark (sin sesión), o null si no existe.
   */
  async leerRecurso(nombre: string): Promise<Buffer | null> {
    if (!analizarNombreRecursoBulwark(nombre)) {
      throw badRequest(`«${nombre}» no es una imagen de marca del panel.`, 'bulwark_marca_invalida');
    }
    const r = await this.peticion('GET', `/api/admin/branding/${nombre}`, undefined, undefined, true);
    if (r.status === 404) return null;
    if (r.status !== 200 || !Buffer.isBuffer(r.datos)) {
      throw new ErrorBulwark(`Bulwark ha respondido ${r.status} al leer la imagen ${nombre}.`, 'bulwark_error');
    }
    return r.datos;
  }

  /** Sube una imagen de marca (sustituye la que hubiera con el mismo nombre). */
  async subirRecurso(recurso: RecursoMarcaBulwark): Promise<void> {
    const formulario = new FormData();
    formulario.append('file', new Blob([recurso.datos], { type: recurso.tipo }), recurso.nombre);
    formulario.append('slot', recurso.hueco);
    formulario.append('host', recurso.host);
    const r = await this.conSesion('POST', '/api/admin/branding', formulario);
    this.exigirOk(r, `la imagen ${recurso.nombre}`);
    const url = r.datos && typeof r.datos === 'object' ? (r.datos as { url?: unknown }).url : undefined;
    if (!rutaSubidaCoincide(url, recurso.ruta)) {
      // Otra forma de nombrar los ficheros: domainBranding apuntaría a nada.
      throw new ErrorBulwark(
        `Bulwark ha guardado la imagen con otro nombre (${typeof url === 'string' ? url.slice(0, 200) : 'sin nombre'}): esta versión de Bulwark no es compatible con el panel.`,
        'bulwark_error',
      );
    }
  }

  /**
   * Retira una imagen subida por el panel. Siempre con su host: sin él,
   * Bulwark retiraría la marca de la instancia de ese hueco.
   */
  async retirarRecurso(nombre: string): Promise<void> {
    const partes = analizarNombreRecursoBulwark(nombre);
    if (!partes) return;
    const r = await this.conSesion('DELETE', '/api/admin/branding', { slot: partes.hueco, host: partes.host });
    this.exigirOk(r, `la retirada de la imagen ${nombre}`);
  }

  async aplicarPolitica(politica: PoliticaBulwark): Promise<{ cambiada: boolean }> {
    if (politicaCoincide(await this.leerPolitica(), politica)) return { cambiada: false };
    const r = await this.conSesion('PUT', '/api/admin/policy', politica);
    this.exigirOk(r, 'la política');
    return { cambiada: true };
  }

  private async leerConfiguracion(): Promise<Record<string, { value?: unknown; source?: string } | undefined>> {
    const r = await this.conSesion('GET', '/api/admin/config');
    this.exigirOk(r, 'la lectura de la configuración');
    if (!r.datos || typeof r.datos !== 'object' || Array.isArray(r.datos)) {
      throw new ErrorBulwark('Bulwark ha devuelto una configuración con un formato inesperado.', 'bulwark_error');
    }
    return r.datos as Record<string, { value?: unknown; source?: string } | undefined>;
  }

  private exigirOk(r: Respuesta, que: string): void {
    if (r.status >= 200 && r.status < 300) return;
    const detalle = textoError(r.datos);
    if (r.status === 400) {
      throw new ErrorBulwark(`Bulwark ha rechazado ${que}${detalle ? `: ${detalle}` : '.'}`, 'bulwark_rechazo');
    }
    if (r.status === 403) throw this.errorOrigen();
    throw new ErrorBulwark(`Bulwark ha respondido ${r.status} a ${que}${detalle ? `: ${detalle}` : '.'}`, 'bulwark_error');
  }

  private errorOrigen(): ErrorBulwark {
    return new ErrorBulwark(
      'Bulwark ha rechazado la petición en su comprobación de origen. El panel debe llamarlo directamente por la red interna, sin pasar por la pasarela.',
      'bulwark_origen',
    );
  }

  /** Hace la petición con la sesión; si Bulwark la da por caducada, inicia otra una sola vez. */
  private async conSesion(metodo: string, ruta: string, cuerpo?: unknown): Promise<Respuesta> {
    const cookie = await this.sesion();
    const r = await this.peticion(metodo, ruta, cuerpo, cookie);
    if (r.status !== 401) return r;
    // Caducada o firmada con otro SESSION_SECRET (contenedor recreado).
    this.olvidarSesion(cookie);
    const nueva = await this.sesion();
    const reintento = await this.peticion(metodo, ruta, cuerpo, nueva);
    if (reintento.status === 401) {
      this.olvidarSesion(nueva);
      throw new ErrorBulwark('Bulwark no acepta la sesión de administración recién iniciada.', 'bulwark_error');
    }
    return reintento;
  }

  private olvidarSesion(cookie: string): void {
    if (this.cookie === cookie) {
      this.cookie = null;
      this.caducaEn = 0;
    }
  }

  private async sesion(): Promise<string> {
    if (this.cookie && Date.now() < this.caducaEn) return this.cookie;
    // Una sola sesión aunque lleguen varias peticiones a la vez: cada intento
    // gasta uno de los cinco inicios que Bulwark admite cada 15 minutos.
    if (!this.iniciando) {
      this.iniciando = this.iniciarSesion().finally(() => {
        this.iniciando = null;
      });
    }
    return this.iniciando;
  }

  private async iniciarSesion(): Promise<string> {
    const r = await this.peticion('POST', '/api/admin/auth', { password: this.contrasena }, this.dispositivo ?? undefined);
    // Bulwark la renueva en cada acceso correcto; una que ya no acepta
    // (SESSION_SECRET nuevo) solo hace que cuente en el cupo compartido.
    const dispositivo = this.extraerCookie(r.cabeceras, COOKIE_DISPOSITIVO);
    if (dispositivo) this.dispositivo = dispositivo.valor;
    if (r.status === 401) {
      throw new ErrorBulwark(
        'Bulwark ha rechazado la contraseña de administración. Solo lee ADMIN_PASSWORD en su primer arranque y después usa la que guardó en admin.json: revisa BULWARK_ADMIN_PASSWORD en deploy/.env o vuelve a generar admin.json (deploy/bulwark/README.md).',
        'bulwark_credenciales',
      );
    }
    if (r.status === 404) {
      throw new ErrorBulwark(
        'La administración de Bulwark está desactivada: falta ADMIN_PASSWORD en su contenedor.',
        'bulwark_admin_desactivado',
      );
    }
    if (r.status === 429) {
      const segundos = Number.parseInt(r.cabeceras.get('retry-after') ?? '', 10);
      const espera = Number.isFinite(segundos) && segundos > 0 ? segundos : undefined;
      throw new ErrorBulwark(
        `Bulwark limita los inicios de sesión de administración${espera ? `: vuelve a intentarlo dentro de ${espera} s` : ''}.`,
        'bulwark_limite',
        espera,
      );
    }
    if (r.status === 403) throw this.errorOrigen();
    if (r.status !== 200) {
      const detalle = textoError(r.datos);
      throw new ErrorBulwark(
        `Bulwark ha respondido ${r.status} al iniciar la sesión de administración${detalle ? `: ${detalle}` : '.'}`,
        'bulwark_error',
      );
    }
    const cookie = this.extraerCookie(r.cabeceras, COOKIE_ADMIN);
    if (!cookie) {
      throw new ErrorBulwark('Bulwark no ha devuelto la cookie de la sesión de administración.', 'bulwark_error');
    }
    this.cookie = cookie.valor;
    this.caducaEn = Date.now() + cookie.duracionS * 1000 - MARGEN_SESION_MS;
    return cookie.valor;
  }

  private extraerCookie(cabeceras: Headers, nombreCookie: string): { valor: string; duracionS: number } | null {
    for (const linea of cabeceras.getSetCookie()) {
      const [par, ...atributos] = linea.split(';');
      const igual = par?.indexOf('=') ?? -1;
      if (!par || igual < 0 || par.slice(0, igual).trim() !== nombreCookie) continue;
      const valor = par.slice(igual + 1).trim();
      if (!valor) continue;
      let duracionS = DURACION_SESION_S;
      for (const atributo of atributos) {
        const [nombre, v] = atributo.split('=');
        if (nombre?.trim().toLowerCase() === 'max-age') {
          const n = Number.parseInt(v ?? '', 10);
          if (Number.isFinite(n) && n > 0) duracionS = n;
        }
      }
      return { valor: `${nombreCookie}=${valor}`, duracionS };
    }
    return null;
  }

  /**
   * Una petición a Bulwark. El cuerpo va en JSON, salvo un FormData (la
   * subida de imágenes), que lleva su propio tipo. Con `binario`, la
   * respuesta 200 se devuelve en bytes (las imágenes subidas).
   */
  private async peticion(
    metodo: string,
    ruta: string,
    cuerpo?: unknown,
    cookie?: string,
    binario = false,
  ): Promise<Respuesta> {
    // Sin Origin ni Sec-Fetch-Site: así Bulwark la trata como de servidor a
    // servidor (su CSRF solo rechaza navegadores de otro origen).
    const formulario = cuerpo instanceof FormData;
    const cabeceras: Record<string, string> = { accept: binario ? '*/*' : 'application/json' };
    if (cuerpo !== undefined && !formulario) cabeceras['content-type'] = 'application/json';
    if (cookie) cabeceras.cookie = cookie;
    const errorDeRed = (err: unknown): ErrorBulwark => {
      const nombre = (err as { name?: unknown } | null)?.name;
      if (nombre === 'TimeoutError' || nombre === 'AbortError') {
        return new ErrorBulwark(
          `Bulwark no ha respondido en ${Math.ceil(this.tiempoMaximoMs / 1000)} s (${this.base}).`,
          'bulwark_inaccesible',
        );
      }
      return new ErrorBulwark(`No se ha podido conectar con Bulwark en ${this.base} (${codigoRed(err)}).`, 'bulwark_inaccesible');
    };
    let respuesta: Response;
    try {
      respuesta = await this.fetchImpl(this.base + ruta, {
        method: metodo,
        headers: cabeceras,
        body: cuerpo === undefined ? undefined : formulario ? (cuerpo as FormData) : JSON.stringify(cuerpo),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.tiempoMaximoMs),
      });
    } catch (err) {
      throw errorDeRed(err);
    }
    if (binario && respuesta.status === 200) {
      try {
        return { status: respuesta.status, datos: Buffer.from(await respuesta.arrayBuffer()), cabeceras: respuesta.headers };
      } catch (err) {
        // Cortada a medias (tiempo agotado leyendo el cuerpo): no es una imagen.
        throw errorDeRed(err);
      }
    }
    let datos: unknown = null;
    try {
      const textoRespuesta = await respuesta.text();
      datos = textoRespuesta ? JSON.parse(textoRespuesta) : null;
    } catch {
      // Respuesta que no es JSON (una página de error de un proxy): cuenta el estado.
      datos = null;
    }
    return { status: respuesta.status, datos, cabeceras: respuesta.headers };
  }
}

/**
 * Deja en Bulwark las imágenes de marca que hacen falta: compara cada una con
 * la que sirve Bulwark (sha256 de los bytes) y sube solo las que faltan o
 * difieren. La lectura es pública y no gasta inicios de sesión; cada subida
 * añade de paso una entrada a domainBranding que la marca deseada retira
 * después (sincronizarBulwark), así que se llama antes que ella.
 */
export async function asegurarRecursosBulwark(
  cliente: ClienteAdminBulwark,
  recursos: readonly RecursoMarcaBulwark[],
  /** Se llama tras cada subida, también si una posterior falla (para poder retirarla después). */
  alSubir?: (nombre: string) => void,
): Promise<{ subidos: string[] }> {
  const subidos: string[] = [];
  const vistos = new Set<string>();
  for (const recurso of recursos) {
    if (vistos.has(recurso.nombre)) continue;
    vistos.add(recurso.nombre);
    const actual = await cliente.leerRecurso(recurso.nombre);
    if (actual && sha256Hex(actual) === recurso.sha256) continue;
    await cliente.subirRecurso(recurso);
    subidos.push(recurso.nombre);
    alSubir?.(recurso.nombre);
  }
  return { subidos };
}

export interface ResultadoSincronizacionBulwark {
  huella: string;
  marcaCambiada: boolean;
  politicaCambiada: boolean;
  /** Claves fijadas en config.json de Bulwark que tapan su entorno. */
  clavesFijadas: string[];
}

/** Aplica marca y política (solo lo que difiera) y devuelve la huella aplicada. */
export async function sincronizarBulwark(
  cliente: ClienteAdminBulwark,
  deseado: EstadoDeseadoBulwark,
): Promise<ResultadoSincronizacionBulwark> {
  const marca = await cliente.aplicarMarca(deseado.marca);
  const politica = await cliente.aplicarPolitica(deseado.politica);
  return {
    huella: huellaBulwark(deseado),
    marcaCambiada: marca.cambiada,
    politicaCambiada: politica.cambiada,
    clavesFijadas: marca.clavesFijadas,
  };
}
