import type { Veredicto } from '../ui/kit';
import { formatDay } from './format';

/*
  Tipos y utilidades de los tokens de gestión (Conexiones) y del registro de
  actividad. Viven aquí y no en lib/api.ts para no tocar un fichero común.
*/

/* --------------------------- Tokens de gestión ---------------------------- */

export type EstadoToken = 'active' | 'expired' | 'revoked';

export interface TokenGestion {
  id: string;
  name: string;
  /** Prefijo visible: el token es `mwt_<prefix>_<secreto>`. */
  prefix: string;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
  lastUsedIp: string;
  revokedAt: number | null;
  status: EstadoToken;
  userId: string;
  ownerEmail: string;
  ownerName: string;
  ownerRole: 'admin' | 'client';
  ownerClientId: string | null;
  ownerClientName: string | null;
  /** El token con el que se hizo la petición (solo al usar la API con un token). */
  current: boolean;
}

export interface TokenCreado {
  /** El token completo: la API lo devuelve una sola vez. */
  token: string;
  info: TokenGestion;
}

/** Opciones de caducidad del formulario; null = sin caducidad. */
export const CADUCIDADES: { valor: string; dias: number | null; texto: string }[] = [
  { valor: '30', dias: 30, texto: '30 días' },
  { valor: '90', dias: 90, texto: '90 días' },
  { valor: '365', dias: 365, texto: '365 días' },
  { valor: 'nunca', dias: null, texto: 'Sin caducidad' },
];

/** Con menos margen que este, la caducidad se señala para renovar a tiempo. */
const AVISO_CADUCIDAD_MS = 14 * 24 * 3600_000;

/** Veredicto y texto del estado de un token, para la tabla reglada. */
export function veredictoToken(
  token: TokenGestion,
  ahora: number,
): { veredicto: Veredicto; texto: string } {
  if (token.status === 'revoked') return { veredicto: 'sin-dato', texto: 'Revocado' };
  // Ya no cuenta, como el revocado; antes de caducar se avisa con «Caduca pronto».
  if (token.status === 'expired') return { veredicto: 'sin-dato', texto: 'Caducado' };
  if (token.expiresAt !== null && token.expiresAt - ahora <= AVISO_CADUCIDAD_MS) {
    return { veredicto: 'vigilar', texto: 'Caduca pronto' };
  }
  return { veredicto: 'normal', texto: 'Activo' };
}

/** Forma visible de un token sin revelar su secreto. */
export function tokenEnmascarado(prefix: string): string {
  return `mwt_${prefix}_••••`;
}

/* ---------------------------- Registro de actividad ----------------------- */

export interface ActorAnotacion {
  name: string;
  /** Null cuando quien consulta es un cliente y actuó la administración. */
  email: string | null;
  role: 'admin' | 'client';
}

export interface AnotacionActividad {
  id: number;
  userId: string | null;
  clientId: string | null;
  action: string;
  /** Nombre legible de la acción; null si la anotó otra versión de Mailway. */
  label: string | null;
  detail: Record<string, unknown>;
  ip: string;
  createdAt: number;
  actor: ActorAnotacion | null;
  clientName: string | null;
}

export interface PaginaActividad {
  entries: AnotacionActividad[];
  /** Id desde el que pedir la página siguiente, o null si no hay más. */
  nextBefore: number | null;
}

/** Nombre del token con el que se hizo la acción (detalle `via: 'token:<nombre>'`). */
export function tokenDeAnotacion(detail: Record<string, unknown>): string | null {
  const via = detail.via;
  if (typeof via !== 'string' || !via.startsWith('token:')) return null;
  return via.slice('token:'.length) || null;
}

/**
 * Autor legible de una anotación. Las acciones del titular del buzón («Mi
 * buzón», webmail) no tienen usuario de panel: no las hizo el «Sistema», sino
 * la persona que usa el buzón.
 */
export function autorAnotacion(anotacion: {
  action: string;
  detail: Record<string, unknown>;
  actor?: { name: string; email: string | null; role: string } | null;
}): {
  texto: string;
  correo: string | null;
  titular: string | null;
} {
  const { actor, action, detail } = anotacion;
  if (actor) {
    if (actor.email) return { texto: actor.email, correo: actor.email, titular: actor.name };
    return {
      texto: actor.role === 'admin' ? 'Administración del servicio' : actor.name,
      correo: null,
      titular: null,
    };
  }
  const delTitular =
    action.startsWith('portal.') || action.startsWith('webmail.') || detail.via === 'portal';
  return { texto: delTitular ? 'Titular del buzón' : 'Sistema', correo: null, titular: null };
}

/** Claves internas del detalle que no aportan nada a quien lee el registro. */
// «code»: el código de error interno de un fallo (client.webmail_fallback).
// «motivo»: el de un acceso rechazado (auth.login_rechazado), que ya dice el rótulo de la acción.
const CLAVES_OCULTAS = new Set(['id', 'via', 'planFrom', 'planTo', 'replaceConflicts', 'trustedNetworks', 'code', 'motivo']);

/** Identificadores internos («mbx_73296258819c51d3», «cli_…»): nunca se enseñan. */
const ID_INTERNO = /^[a-z]{2,6}_[0-9a-f]{8,}$/i;

function esClaveOculta(clave: string): boolean {
  // clientId, mailboxId, linkId, appPasswordId, whitelabelDomainId…
  return CLAVES_OCULTAS.has(clave) || /Id$/.test(clave);
}

/** Rótulo antepuesto a algunos valores de texto para que se entiendan fuera de contexto. */
const ROTULOS_DETALLE: Record<string, string> = {
  sender: 'remite',
  externalRef: 'referencia',
  previous: 'antes',
  prefix: 'prefijo',
  owner: 'propietario',
  nivel: 'nivel',
  kind: 'tipo',
  expiresAt: 'caduca',
  status: 'estado',
  zone: 'zona',
  contact: 'contacto',
  url: 'dirección',
  hostname: 'nombre',
  displayName: 'nombre visible',
  de: 'de',
  a: 'a',
};

/** Recuentos: el número va con su unidad («2 destinos», «1 fallido»). */
const RECUENTOS: Record<string, [string, string]> = {
  destinations: ['destino', 'destinos'],
  external: ['externo', 'externos'],
  count: ['creado', 'creados'],
  failed: ['fallido', 'fallidos'],
  mailboxes: ['buzón', 'buzones'],
  contratados: ['buzón contratado', 'buzones contratados'],
  applied: ['registro aplicado', 'registros aplicados'],
  errors: ['error', 'errores'],
  zones: ['zona', 'zonas'],
  checked: ['nombre comprobado', 'nombres comprobados'],
  ok: ['apunta aquí', 'apuntan aquí'],
  pending: ['sin DNS', 'sin DNS'],
  unknown: ['sin comprobar', 'sin comprobar'],
  aliasesUpdated: ['alias actualizado', 'alias actualizados'],
  aliasesDeleted: ['alias eliminado', 'alias eliminados'],
  removed: ['elemento eliminado', 'elementos eliminados'],
  apiKeys: ['clave de API afectada', 'claves de API afectadas'],
  webmails: ['webmail con su marca', 'webmail con su marca'],
  imagenesSubidas: ['imagen subida', 'imágenes subidas'],
  imagenesRetiradas: ['imagen retirada', 'imágenes retiradas'],
  descartados: ['cliente con la marca de la instancia', 'clientes con la marca de la instancia'],
  contactos: ['contacto', 'contactos'],
  contactosActualizados: ['contacto actualizado', 'contactos actualizados'],
  grupos: ['grupo', 'grupos'],
  gruposActualizados: ['grupo actualizado', 'grupos actualizados'],
  omitidos: ['contacto ya existente', 'contactos ya existentes'],
  sesionesCerradas: ['sesión cerrada', 'sesiones cerradas'],
  fotosOmitidas: ['foto sin copiar', 'fotos sin copiar'],
  identidades: ['identidad', 'identidades'],
  identidadesActualizadas: ['identidad actualizada', 'identidades actualizadas'],
  identidadesOmitidas: ['identidad sin copiar', 'identidades sin copiar'],
  firmasRecortadas: ['firma recortada', 'firmas recortadas'],
};

/** Recuentos que solo informan cuando no son cero (un «0 errores» sobra). */
const SOLO_SI_HAY = new Set([
  'external',
  'failed',
  'errors',
  'aliasesUpdated',
  'aliasesDeleted',
  'unknown',
  'pending',
  'apiKeys',
  'imagenesSubidas',
  'imagenesRetiradas',
  'descartados',
  'omitidos',
  'fotosOmitidas',
  'identidadesOmitidas',
  'firmasRecortadas',
  'contactosActualizados',
  'gruposActualizados',
  'identidadesActualizadas',
]);

/** Valores sí/no con significado propio: se nombran solo cuando aportan algo. */
const BOOLEANOS: Record<string, [string | null, string | null]> = {
  hasPassword: ['con contraseña', 'sin contraseña'],
  generated: ['contraseña generada', 'contraseña indicada'],
  passwordReset: ['contraseña restablecida', null],
  disabled: ['deshabilitado', 'habilitado'],
  recommendedApplied: ['ajustes recomendados aplicados', null],
  ownershipVerified: ['propiedad comprobada', null],
  permissiveCors: ['CORS para Bulwark', 'sin CORS para Bulwark'],
  corsApplied: ['CORS del motor abierto', null],
  marcaCambiada: ['marca cambiada', null],
  politicaCambiada: ['política cambiada', null],
  cambiosRoundcube: ['cambios posteriores en Roundcube', null],
  exigirClientes: ['exigida', 'no exigida'],
  enVigor: [null, 'sin aplicar: la cuenta no está conectada'],
};

/** Listas de valores cuyo significado depende de la clave. */
const LISTAS: Record<string, string> = {
  failed: 'con error',
  removed: 'eliminados',
  zones: 'zonas',
  configured: 'canales',
  failures: 'sin entregar',
  fields: 'cambios',
  emails: '',
  destinations: '',
};

const CAMPOS_CLIENTE: Record<string, string> = {
  name: 'nombre',
  contactEmail: 'correo de contacto',
  planId: 'plan',
  notes: 'notas',
  // Marca del correo web
  nombre: 'nombre',
  nombreCorto: 'nombre corto',
  empresa: 'empresa',
  privacidadUrl: 'política de privacidad',
  avisoLegalUrl: 'aviso legal',
};

/** Correo web de un cliente y huecos de imagen de su marca, por su código. */
const CORREO_WEB: Record<string, string> = {
  roundcube: 'Roundcube',
  bulwark: 'Bulwark',
  logoClaro: 'logotipo',
  logoOscuro: 'logotipo para el modo oscuro',
  favicon: 'icono de la pestaña',
  icono: 'icono de la aplicación',
};

const ESTADOS: Record<string, string> = {
  active: 'activo',
  pending_dns: 'pendiente de DNS',
  issuing: 'emitiendo certificado',
  error: 'error',
  suspended: 'suspendido',
};

const TIPOS: Record<string, string> = {
  webmail: 'webmail',
  panel: 'panel',
  stalwart: 'Stalwart',
  demo: 'demostración',
};

const CANALES: Record<string, string> = { webhook: 'webhook', discord: 'Discord', telegram: 'Telegram' };

/** Horas de validez de un enlace, en días cuando son exactos («7 días»). */
function validez(horas: number): string {
  if (horas % 24 === 0) {
    const dias = horas / 24;
    return `validez ${dias} ${dias === 1 ? 'día' : 'días'}`;
  }
  return `validez ${horas} ${horas === 1 ? 'hora' : 'horas'}`;
}

function recuento(n: number, [uno, varios]: [string, string]): string {
  return `${n} ${n === 1 ? uno : varios}`;
}

/**
 * Detalle legible de una anotación: los valores útiles (dirección, dominio,
 * nombre…) en el orden en que se anotaron, sin ids internos ni estructuras, y
 * cada número con su unidad para que se entienda fuera de contexto.
 */
export function detalleAnotacion(detail: Record<string, unknown>): string[] {
  const partes: string[] = [];
  for (const [clave, valor] of Object.entries(detail)) {
    if (esClaveOculta(clave) || valor === null || valor === undefined || valor === '') continue;
    let texto: string | null = null;
    if (typeof valor === 'boolean') {
      const [si, no] = BOOLEANOS[clave] ?? [null, null];
      texto = valor ? si : no;
    } else if (typeof valor === 'number') {
      if (clave === 'expiresAt') texto = `caduca ${formatDay(valor)}`;
      else if (clave === 'ttlHours') texto = validez(valor);
      else if (clave === 'quotaMb') texto = `cuota ${valor >= 1024 ? `${Math.round((valor / 1024) * 10) / 10} GB` : `${valor} MB`}`;
      else if (RECUENTOS[clave]) texto = SOLO_SI_HAY.has(clave) && valor === 0 ? null : recuento(valor, RECUENTOS[clave]);
      // Un número sin unidad conocida no se entiende fuera de contexto.
      else texto = null;
    } else if (typeof valor === 'string') {
      if (ID_INTERNO.test(valor)) continue;
      if (clave === 'status') texto = ESTADOS[valor] ?? valor;
      else if (clave === 'kind') texto = TIPOS[valor] ?? valor;
      else if (clave === 'webmail' || clave === 'image') texto = CORREO_WEB[valor] ?? valor;
      else if (clave === 'previous' && CORREO_WEB[valor]) texto = CORREO_WEB[valor]!;
      else if (clave === 'type' && valor.startsWith('image/')) texto = valor.slice('image/'.length).toUpperCase();
      else if (clave === 'scope') texto = valor === 'instance' ? 'instancia' : null;
      else texto = valor;
      // La referencia que pone Skyway es un identificador interno: basta con decir que está vinculado.
      if (clave === 'externalRef' && valor.startsWith('skyway:')) {
        partes.push('vinculado con Skyway');
        continue;
      }
      const rotulo = ROTULOS_DETALLE[clave];
      if (texto && rotulo && clave !== 'expiresAt') texto = `${rotulo} ${texto}`;
    } else if (Array.isArray(valor)) {
      const simples = valor
        .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
        .map((v) => String(v))
        .filter((v) => !ID_INTERNO.test(v))
        .map((v) => (clave === 'fields' ? (CAMPOS_CLIENTE[v] ?? v) : clave === 'configured' ? (CANALES[v] ?? v) : v));
      if (simples.length) {
        const rotulo = LISTAS[clave];
        texto = rotulo ? `${rotulo}: ${simples.join(', ')}` : simples.join(', ');
      } else if (clave === 'configured') {
        texto = 'sin canales';
      }
    }
    if (!texto || texto.length > 160) continue;
    partes.push(texto);
  }
  return partes;
}
