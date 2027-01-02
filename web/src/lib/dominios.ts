import { api, ApiError } from './api';
import type { RegistroPropiedad } from './cloudflare';
import type { Veredicto } from '../ui/kit';

/*
  Complementos de las lecturas de dominio de lib/cloudflare.ts
  (`lecturaDominio`, `propiedadPendiente`) para las vistas de buzones, alias y
  clientes.
*/

/** Fuera de rango primero; después, vigilar y sin dato y, al final, lo que está activo. */
export const pesoVeredicto: Record<Veredicto, number> = { fuera: 0, vigilar: 1, curso: 2, 'sin-dato': 3, normal: 4 };

export const TEXTO_PROPIEDAD_PENDIENTE = 'Pendiente de comprobar la propiedad';

/** Error del servidor al crear un buzón o un alias en un dominio sin propiedad comprobada. */
export function esPropiedadPendiente(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'domain_ownership_pending';
}

/**
 * GET /api/domains/propiedad: si para dar de alta el dominio hay que demostrar
 * antes que es del cliente, y con qué TXT. No crea nada.
 */
export interface PruebaPrevia {
  domain: string;
  domainUnicode: string;
  necesaria: boolean;
  record: RegistroPropiedad;
}

export function pedirPruebaPrevia(
  domain: string,
  opciones: { clientId?: string; autoDns?: boolean; confirmWww?: boolean } = {},
): Promise<PruebaPrevia> {
  const q = new URLSearchParams({ domain });
  if (opciones.clientId) q.set('clientId', opciones.clientId);
  if (opciones.autoDns) q.set('autoDns', '1');
  if (opciones.confirmWww) q.set('confirmWww', '1');
  return api.get<PruebaPrevia>(`/api/domains/propiedad?${q}`);
}

/**
 * Lo que se dice al comprobar y no encontrar el TXT, o null si el fallo es
 * otro. El registro ya está a la vista: el mensaje del servidor lo repetiría.
 */
export function mensajeFaltaPropiedad(err: unknown): string | null {
  return err instanceof ApiError ? textoFaltaPropiedad(err.code) : null;
}

export function textoFaltaPropiedad(code: string | undefined): string | null {
  if (code === 'domain_ownership_required') {
    return 'Todavía no se encuentra el registro. Comprueba el nombre y el valor. Si acabas de añadirlo, puede tardar unos minutos o, en algunos proveedores, varias horas.';
  }
  if (code === 'domain_ownership_unchecked') {
    return 'No se ha podido consultar el DNS del dominio. Vuelve a intentarlo en unos minutos.';
  }
  return null;
}

/** GET /api/domains/:id/conflicto: correo en otro proveedor y MX internos del motor. */
export interface ConflictoDominio {
  hayOtroProveedor: boolean;
  mxActuales: string[];
  aviso: string | null;
  /** Destinos MX internos que propone el motor (vacío si no hay o si el motor no respondió). */
  mxInternos?: string[];
  /** Explicación de `mxInternos`; con ella no se puede exportar la zona ni aplicar en Cloudflare. */
  avisoServidor?: string | null;
  /** Qué hacer con la política MTA-STS del proveedor actual antes de cambiar el MX. */
  avisoMtaSts?: string | null;
}

/**
 * Dominio sin «www.» para sugerirlo en el alta: quien pega la URL de la web
 * casi siempre quiere el correo en empresa.com, no en www.empresa.com. Admite
 * lo mismo que el servidor (URL completa, mayúsculas, punto final). null si
 * no empieza por «www.» o si quitarlo no deja un dominio (www.es).
 */
export function sugerenciaSinWww(texto: string): string | null {
  const limpio = texto
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
  if (!limpio.startsWith('www.')) return null;
  const resto = limpio.slice(4);
  return /^[^.\s]+(\.[^.\s]+)+$/.test(resto) ? resto : null;
}
