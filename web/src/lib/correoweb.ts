import type { SincronizacionCorreoWeb } from './api';

/*
  Correo web de cada cliente: el correo web nuevo (Bulwark, el principal) o
  Roundcube (la alternativa), y la marca de cada cliente para el nuevo. Tipos
  de GET /api/clients/:id/webmail y textos que comparten la ficha del
  cliente, «Marca blanca» y el resumen.
*/

export type MotorCorreoWeb = 'roundcube' | 'bulwark';

/** En el orden en que se ofrecen: el principal primero. */
export const MOTORES_CORREO_WEB: readonly MotorCorreoWeb[] = ['bulwark', 'roundcube'];

export const HUECOS_IMAGEN = ['logoClaro', 'logoOscuro', 'favicon', 'icono'] as const;
export type HuecoImagen = (typeof HUECOS_IMAGEN)[number];

export interface ImagenMarca {
  tipo: 'image/png' | 'image/jpeg' | 'image/webp';
  bytes: number;
  ancho: number;
  alto: number;
  actualizada: number;
  /** Para la vista previa (con la sesión del panel); cambia con cada versión. */
  url: string;
}

export interface MarcaCorreoWeb {
  nombre: string;
  nombreCorto: string;
  empresa: string;
  privacidadUrl: string;
  avisoLegalUrl: string;
  /** Color del tema de la aplicación instalada (#rgb o #rrggbb, en minúsculas); vacío: el del correo web. */
  colorTema: string;
  /** Color de fondo al abrir la aplicación instalada; vacío: el del correo web. */
  colorFondo: string;
  nombrePorDefecto: string;
  actualizada: number | null;
  imagenes: Record<HuecoImagen, ImagenMarca | null>;
}

export interface EstadoCorreoWeb {
  /** Lo elegido. */
  motor: MotorCorreoWeb;
  /** Lo que se sirve de verdad (Bulwark solo si está disponible y el motor es 0.16). */
  enServicio: MotorCorreoWeb;
  webmails: { hostname: string; status: 'pending_dns' | 'issuing' | 'active' | 'error' }[];
  marca: MarcaCorreoWeb;
  /** Solo para la administración. */
  bulwark?: {
    configurado: boolean;
    disponible: boolean;
    motivo: string | null;
    api: 'rest015' | 'jmap016' | 'demo' | null;
    /** null: no se ha podido averiguar la versión del motor. */
    motor016: boolean | null;
  };
  sincronizacion?: SincronizacionCorreoWeb | null;
}

export const NOMBRE_MOTOR: Record<MotorCorreoWeb, string> = {
  roundcube: 'Roundcube',
  bulwark: 'Correo web nuevo',
};

/** Su papel, junto al nombre en las listas: «Correo web nuevo · principal». */
export const PAPEL_MOTOR: Record<MotorCorreoWeb, string> = {
  bulwark: 'principal',
  roundcube: 'alternativa',
};

/** Lo que es cada uno, en una frase: lo comparten la ficha del cliente y Ajustes. */
export const DESCRIPCION_MOTOR: Record<MotorCorreoWeb, string> = {
  roundcube: 'El correo web de siempre, en español, con cambio de contraseña, filtros y aviso de ausencia.',
  bulwark:
    'Interfaz actual con calendario y contactos, aplicación instalable y la marca del cliente. Necesita Stalwart 0.16.',
};

/* ------------------------- Ajustes de la instancia ------------------------- */

/** Ancla de la tarjeta «Correo web nuevo» en Ajustes (enlazada desde la ficha del cliente). */
export const ANCLA_AJUSTES_CORREO_WEB = 'correo-web-nuevo';
export const RUTA_AJUSTES_CORREO_WEB = `/ajustes#${ANCLA_AJUSTES_CORREO_WEB}`;

/** Lo que vale para toda la instancia: Bulwark tiene una sola política, no una por dominio. */
export interface AjustesCorreoWeb {
  /** Con el que empiezan los clientes nuevos: el nuevo (lo predeterminado), si está en servicio; si no, Roundcube. */
  paraNuevos: MotorCorreoWeb;
  /** Calendario y tareas. */
  calendario: boolean;
  contactos: boolean;
  /** Archivos del servidor: ocupan el espacio del buzón. */
  archivos: boolean;
  /** Relé propio de las notificaciones (https://); vacío: el que aloja Bulwark. */
  relePush: string;
}

/** GET y PUT /api/settings/correo-web (y POST …/todos, con `cambiados`). */
export interface EstadoCorreoWebGeneral {
  estado: {
    /** Instalado y bien configurado en el entorno del panel. */
    disponible: boolean;
    /** Por qué no está disponible. */
    motivo: string | null;
    /** Disponible y con Stalwart 0.16: los clientes que lo eligen lo reciben. */
    enServicio: boolean;
    /** Disponible pero sin servir: por qué. */
    motivoServicio: string | null;
  };
  ajustes: AjustesCorreoWeb;
  clientes: { total: number; conBulwark: number };
}

/** Dirección https:// sin usuario ni contraseña (la misma regla que el servidor). */
export function esHttps(valor: string): boolean {
  try {
    const url = new URL(valor);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * Color como lo guarda el servidor: sin espacios, en minúsculas y con «#»
 * (se añade si se ha escrito solo el número). Vacío sigue vacío.
 */
export function normalizarColor(valor: string): string {
  const v = valor.trim().toLowerCase();
  return /^(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(v) ? `#${v}` : v;
}

/** #rgb o #rrggbb (o vacío): el formato que acepta el correo web nuevo. */
export function esColor(valor: string): boolean {
  return valor === '' || /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(valor);
}

/** Tamaño máximo de cada imagen (el mismo que comprueba el servidor). */
export const MAX_IMAGEN_BYTES = 512 * 1024;
export const TIPOS_IMAGEN = ['image/png', 'image/jpeg', 'image/webp'];

export const IMAGENES: Record<HuecoImagen, { titulo: string; ayuda: string; fondoOscuro?: boolean }> = {
  logoClaro: {
    titulo: 'Logotipo',
    ayuda: 'En la pantalla de acceso y en la barra del correo web. Preferiblemente apaisado y con fondo transparente.',
  },
  logoOscuro: {
    titulo: 'Logotipo para el modo oscuro',
    ayuda: 'Opcional. Sin él, en el modo oscuro se usa el logotipo normal.',
    fondoOscuro: true,
  },
  favicon: {
    titulo: 'Icono de la pestaña',
    ayuda: 'El que muestra el navegador junto al título. Cuadrado, de 32 × 32 píxeles o más.',
  },
  icono: {
    titulo: 'Icono de la aplicación',
    ayuda: 'Al instalar el correo web en el móvil o el ordenador. Cuadrado, de 512 × 512 píxeles. Sin él, se usa el de la pestaña.',
  },
};

/**
 * Por qué no se puede elegir el correo web nuevo (para la administración), o
 * null si se puede. Volver a Roundcube siempre se puede.
 */
export function motivoSinBulwark(estado: EstadoCorreoWeb): string | null {
  const b = estado.bulwark;
  if (!b) return null;
  if (!b.disponible) return b.motivo ?? 'El correo web nuevo no está instalado en este servidor.';
  if (b.api === 'demo') return 'No funciona con el motor de demostración.';
  if (b.motor016 === false) {
    return 'El servidor de correo es una versión anterior a Stalwart 0.16. Se podrá elegir tras actualizarlo.';
  }
  if (b.motor016 === null) {
    return 'No se ha podido comprobar la versión del servidor de correo. Vuelve a intentarlo cuando responda.';
  }
  return null;
}

/** Elegido pero servido con Roundcube: por qué (para la administración). */
export function motivoSinServicio(estado: EstadoCorreoWeb): string {
  const b = estado.bulwark;
  if (b && !b.disponible) return b.motivo ?? 'El correo web nuevo no está disponible en este servidor.';
  if (b && b.api === 'demo') return 'El motor de demostración no lo admite.';
  if (b && b.motor016 === false) return 'El servidor de correo no es Stalwart 0.16.';
  return 'El correo web nuevo no está disponible ahora mismo.';
}

/** Resumen corto de deploy/bulwark/README.md («Frente a Roundcube»). */
export const SE_GANA = [
  'Interfaz actual, con hilos, plantillas y envío programado.',
  'Calendario y contactos del servidor, compartidos con el móvil y el ordenador.',
  'Aplicación instalable y notificaciones inmediatas.',
  'La marca del cliente en su webmail: nombre, logotipos e iconos.',
];

export const SE_PIERDE = [
  'El cierre de la sesión por inactividad y el aviso claro de contraseña cambiada.',
  'El cambio de contraseña dentro del correo web: se hace en «Mi buzón».',
  'Las libretas, identidades y firmas de Roundcube, que no se trasladan automáticamente.',
  'El español por defecto en navegadores configurados en otro idioma.',
];

/** Datos de una imagen para su vista previa: «PNG · 512 × 512 · 24 KB». */
export function resumenImagen(imagen: ImagenMarca): string {
  const tipo = imagen.tipo.slice('image/'.length).toUpperCase();
  const kb = Math.max(1, Math.round(imagen.bytes / 1024));
  return `${tipo} · ${imagen.ancho} × ${imagen.alto} · ${kb} KB`;
}
