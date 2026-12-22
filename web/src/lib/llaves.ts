import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { api, ApiError } from './api';

/*
  Llaves de acceso (passkeys) del panel y de «Mi buzón». Las dos áreas
  comparten la forma de las rutas y solo cambia la base: `/api/auth` para los
  usuarios del panel y `/api/portal` para el titular del buzón.

  Cada operación son dos pasos con el servidor: pedir las opciones (llevan un
  desafío de un solo uso) y devolver lo que firma el gestor de contraseñas o
  el dispositivo con ese desafío.
*/

export type BaseLlaves = '/api/auth' | '/api/portal';

/** Máximo de llaves por cuenta: el servidor rechaza la undécima (409 `passkey_limit`). */
export const MAX_LLAVES = 10;

export interface Llave {
  id: string;
  /** «Proton Pass», «iPhone de Ana»…; editable (1–60 caracteres). */
  nombre: string;
  /** Gestor deducido por el servidor; null si no se reconoce. */
  proveedor: string | null;
  /** Nombre (host) en el que funciona: una llave solo sirve donde se registró. */
  host: string;
  creadaEn: number;
  ultimoUso: number | null;
  /** El gestor la sincroniza entre dispositivos (copia de seguridad). */
  sincronizada: boolean;
}

/** GET {base}/llaves */
export interface ListaLlaves {
  llaves: Llave[];
  hostActual: string;
  /** Se pueden añadir llaves en este nombre (panel o «Mi buzón» por https). */
  altaAqui?: boolean;
  /**
   * Solo en «Mi buzón»: origen (`https://panel.cliente.es`) desde el que el
   * webmail ofrece entrar con llave; null si el titular no tiene un webmail
   * que lo admita.
   */
  portalCorreoWeb?: string | null;
}

interface OpcionesRegistro {
  desafio: string;
  opciones: PublicKeyCredentialCreationOptionsJSON;
}

interface OpcionesAcceso {
  desafio: string;
  opciones: PublicKeyCredentialRequestOptionsJSON;
}

/**
 * El navegador sabe usar llaves de acceso. Fuera de un contexto seguro
 * (un panel recién instalado servido por HTTP) la API no existe o falla.
 */
export function llavesDisponibles(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof window.PublicKeyCredential === 'function'
  );
}

/** Por qué no se ofrecen las llaves en este navegador, en una frase. */
export function motivoSinLlaves(): string {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'Las llaves de acceso solo funcionan con una conexión segura (HTTPS).';
  }
  return 'Este navegador no admite llaves de acceso. Es necesario uno actualizado para añadirlas o usarlas.';
}

/**
 * Textos de las llaves según a quién se habla: al usuario del panel, de tú;
 * al titular del buzón en «Mi buzón», de usted (docs/ESTILO-TEXTOS.md).
 */
export function textosLlaves(base: BaseLlaves) {
  if (base === '/api/portal') {
    return {
      explicacion:
        'Acceda con la huella, la cara o el PIN de su dispositivo, sin escribir la contraseña. Cada llave funciona solo en la dirección desde la que se añade',
      limite: `Ha alcanzado el máximo de ${MAX_LLAVES} llaves de acceso. Elimine una para añadir otra.`,
      trasEliminar:
        'Si sigue guardada en su gestor de contraseñas, elimínela también allí para que no se la vuelva a ofrecer.',
      errorEliminar: 'No se ha podido eliminar la llave de acceso. Vuelva a intentarlo.',
      errorCargar: 'No se han podido cargar las llaves de acceso. Compruebe la conexión.',
      errorNombre: 'No se ha podido cambiar el nombre. Vuelva a intentarlo.',
      avisoTitulo: 'Acceda sin contraseña',
      avisoTexto: 'Añada una llave de acceso y acceda con la huella, la cara o el PIN de su dispositivo.',
    };
  }
  return {
    explicacion:
      'Accede con la huella, la cara o el PIN de tu dispositivo, sin escribir la contraseña. Cada llave funciona solo en la dirección desde la que se añade',
    limite: `Has alcanzado el máximo de ${MAX_LLAVES} llaves de acceso. Elimina una para añadir otra.`,
    trasEliminar:
      'Si sigue guardada en tu gestor de contraseñas, elimínala también allí para que no te la vuelva a ofrecer.',
    errorEliminar: 'No se ha podido eliminar la llave de acceso. Vuelve a intentarlo.',
    errorCargar: 'No se han podido cargar las llaves de acceso. Comprueba la conexión.',
    errorNombre: 'No se ha podido cambiar el nombre. Vuelve a intentarlo.',
    avisoTitulo: 'Accede sin contraseña',
    avisoTexto: 'Añade una llave de acceso y accede con la huella, la cara o el PIN de tu dispositivo.',
  };
}

export const TEXTO_LLAVE_CANCELADA = 'Se ha cancelado la solicitud de la llave de acceso o ha caducado. Se puede volver a intentar.';

/**
 * Texto para cualquier fallo de una operación con llave. Los errores del
 * servidor llegan ya en español y se muestran tal cual; los del navegador
 * (que vienen en inglés y con nombres técnicos) se traducen por su tipo.
 */
export function mensajeErrorLlave(err: unknown, operacion: 'registrar' | 'entrar'): string {
  if (err instanceof ApiError) return err.message;
  const nombre = err instanceof Error ? err.name : '';
  // NotAllowedError: la persona cerró el diálogo, no eligió ninguna llave o
  // se agotó el tiempo; el navegador no distingue entre los tres casos.
  if (nombre === 'NotAllowedError' || nombre === 'AbortError') return TEXTO_LLAVE_CANCELADA;
  if (nombre === 'InvalidStateError' && operacion === 'registrar') return 'Esta llave de acceso ya está añadida.';
  if (nombre === 'SecurityError') return 'Esta dirección no admite llaves de acceso.';
  if (nombre === 'NotSupportedError' || nombre === 'ConstraintError') {
    return 'Este dispositivo o gestor de contraseñas no admite este tipo de llave de acceso.';
  }
  return operacion === 'registrar'
    ? 'No se ha podido añadir la llave de acceso. Puede tratarse de un problema de conexión.'
    : 'No se ha podido acceder con la llave de acceso. Puede tratarse de un problema de conexión.';
}

/**
 * Registra una llave nueva para la sesión abierta. Sin nombre, el servidor la
 * llama como el gestor en el que se guarde.
 */
export async function registrarLlave(base: BaseLlaves, nombre?: string): Promise<Llave> {
  const { desafio, opciones } = await api.post<OpcionesRegistro>(`${base}/llaves/opciones`, {});
  const respuesta = await startRegistration({ optionsJSON: opciones });
  const limpio = nombre?.trim();
  const { llave } = await api.post<{ llave: Llave }>(`${base}/llaves`, {
    desafio,
    respuesta,
    ...(limpio ? { nombre: limpio } : {}),
  });
  return llave;
}

/**
 * Entra con una llave «descubrible»: no hace falta indicar la cuenta, la
 * elige la persona en su gestor. Devuelve la respuesta de `{base}/llave/entrar`.
 */
export async function entrarConLlave<T>(base: BaseLlaves, extra: Record<string, unknown> = {}): Promise<T> {
  const { desafio, opciones } = await api.post<OpcionesAcceso>(`${base}/llave/opciones`, {});
  const respuesta = await startAuthentication({ optionsJSON: opciones });
  return api.post<T>(`${base}/llave/entrar`, { desafio, respuesta, ...extra });
}

export function renombrarLlave(base: BaseLlaves, id: string, nombre: string): Promise<{ llave: Llave }> {
  return api.patch<{ llave: Llave }>(`${base}/llaves/${encodeURIComponent(id)}`, { nombre: nombre.trim() });
}

export function eliminarLlave(base: BaseLlaves, id: string): Promise<{ ok: true }> {
  return api.delete<{ ok: true }>(`${base}/llaves/${encodeURIComponent(id)}`);
}

/** Clave de react-query de la lista de llaves de cada área. */
export function claveLlaves(base: BaseLlaves): readonly [string, BaseLlaves] {
  return ['llaves', base] as const;
}

/**
 * Nombre de host razonable para usarlo en un enlace (`https://<host>/`):
 * etiquetas de letras, cifras y guiones separadas por puntos, con al menos un
 * punto. Lo que llega por la URL no debe poder convertirse en otra cosa
 * (`evil.com/@`, `javascript:`…). Devuelve el nombre en minúsculas o null.
 */
export function hostValido(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const host = valor.trim().toLowerCase().replace(/\.$/, '');
  if (host.length < 3 || host.length > 253) return null;
  const etiquetas = host.split('.');
  if (etiquetas.length < 2) return null;
  const etiquetaValida = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!etiquetas.every((e) => etiquetaValida.test(e))) return null;
  // El dominio de primer nivel nunca es solo numérico (descarta IP sueltas).
  if (/^\d+$/.test(etiquetas[etiquetas.length - 1] ?? '')) return null;
  return host;
}

/**
 * `estado` del viaje al webmail: lo genera el webmail antes de enviar aquí al
 * titular y lo comprueba al volver, para que nadie pueda preparar un enlace
 * que haga entrar a otra persona en un buzón ajeno. base64url de 16 a 64
 * caracteres; cualquier otra cosa se descarta.
 */
export function estadoValido(valor: string | null | undefined): string | null {
  return valor && /^[A-Za-z0-9_-]{16,64}$/.test(valor) ? valor : null;
}

/**
 * Lee un origen que llega del servidor (`https://panel.cliente.es`) para
 * enlazarlo: solo http(s), y devuelve el origen normalizado y su host. null si
 * no se puede leer.
 */
export function leerOrigen(origen: string | null | undefined): { origen: string; host: string } | null {
  if (!origen) return null;
  try {
    const url = new URL(origen);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return { origen: url.origin, host: url.host.toLowerCase() };
  } catch {
    return null;
  }
}

/* ----------------------- Alta desde el correo web ------------------------- */

/*
  El webmail (Roundcube) no puede crear la llave: las de «Mi buzón» están
  ligadas a la dirección del portal. Comprueba la contraseña de la sesión y
  manda al titular a /mi-buzon/anadir-llave#codigo=… con un código de un solo
  uso que hace de credencial (sin sesión de «Mi buzón»). Va en el fragmento
  para que no llegue a los registros ni al Referer.
*/

/**
 * Código del enlace del webmail: 32 bytes en base64url, 43 caracteres.
 * Cualquier otra cosa se descarta sin enviarla.
 */
export function codigoAltaValido(valor: string | null | undefined): string | null {
  return valor && /^[A-Za-z0-9_-]{43}$/.test(valor) ? valor : null;
}

/** POST /api/portal/llave/alta/datos */
export interface DatosAltaCorreoWeb {
  /** Dirección del buzón para el que se añade la llave. */
  email: string;
  /** Vuelta al webmail (`https://…/?_task=mail&_mwllave_alta=1`). */
  webmail: string;
}

/** POST /api/portal/llave/alta */
export interface AltaCorreoWeb {
  llave: Llave;
  webmail: string;
}

/** Para quién es el código y adónde se vuelve. 404 `passkey_enrol_invalid` si ya no vale. */
export function datosAltaCorreoWeb(codigo: string): Promise<DatosAltaCorreoWeb> {
  return api.post<DatosAltaCorreoWeb>('/api/portal/llave/alta/datos', { codigo });
}

/** Opciones de registro (con su desafío) para el buzón del código. */
export function opcionesAltaCorreoWeb(codigo: string): Promise<OpcionesRegistro> {
  return api.post<OpcionesRegistro>('/api/portal/llave/alta/opciones', { codigo });
}

/** Guarda la llave firmada; el código queda usado. */
export function completarAltaCorreoWeb(
  codigo: string,
  desafio: string,
  respuesta: RegistrationResponseJSON,
  nombre?: string,
): Promise<AltaCorreoWeb> {
  const limpio = nombre?.trim();
  return api.post<AltaCorreoWeb>('/api/portal/llave/alta', {
    codigo,
    desafio,
    respuesta,
    ...(limpio ? { nombre: limpio } : {}),
  });
}

/**
 * Alta completa con el código: opciones, diálogo del navegador y guardado.
 * Cada intento pide un desafío nuevo; el código sigue valiendo hasta que se
 * usa o caduca, así que tras cancelar el diálogo se puede repetir.
 */
export async function registrarLlaveCorreoWeb(codigo: string): Promise<AltaCorreoWeb> {
  const { desafio, opciones } = await opcionesAltaCorreoWeb(codigo);
  const respuesta = await startRegistration({ optionsJSON: opciones });
  return completarAltaCorreoWeb(codigo, desafio, respuesta);
}

/**
 * Dirección del webmail que llega del servidor, para enlazarla: solo https,
 * sin credenciales ni puerto y con un nombre de host válido. null si no.
 */
export function enlaceWebmailSeguro(valor: string | null | undefined): string | null {
  if (!valor) return null;
  try {
    const url = new URL(valor);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!hostValido(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * La misma vuelta al webmail sin la marca de «llave añadida»: para volver
 * sin haberla añadido (cancelar, enlace caducado), el webmail no debe
 * anunciar que se ha añadido.
 */
export function sinMarcaDeAlta(enlace: string): string {
  const url = new URL(enlace);
  url.searchParams.delete('_mwllave_alta');
  return url.href;
}
