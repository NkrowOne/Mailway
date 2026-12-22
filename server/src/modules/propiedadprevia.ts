import { domainToUnicode } from 'node:url';
import { config } from '../config';
import { db } from '../core/db';
import { lookupTxtRecien } from '../core/dns';
import { conflict, type HttpError } from '../core/errors';
import type { EngineDnsRecord } from '../engine/types';
import { probarPropiedadEnCloudflare } from './cloudflare';
import { registroPropiedad } from './zonefile';

/**
 * Propiedad de un dominio ANTES de darlo de alta, para quien no es la
 * administración.
 *
 * El motor trata como local todo dominio que existe en él, aunque nadie haya
 * demostrado que es suyo: con solo dar de alta el dominio de otra empresa, un
 * cliente dejaba sin salir el correo que le enviaran los demás clientes del
 * servidor. Exigirla solo antes del primer buzón llega tarde.
 *
 * Aquí el MX no vale como prueba: quien se fue pudo dejarlo apuntando a este
 * servidor. Valen el TXT de verificación de ese cliente, una zona activa en
 * su propia cuenta de Cloudflare y un dominio suyo, ya comprobado, del que
 * este cuelgue.
 */
export type PruebaPrevia =
  /** Se puede dar de alta y queda comprobado. */
  | { estado: 'comprobada' }
  /** No se le pide a quien actúa (la administración, la demostración). */
  | { estado: 'no_se_exige' }
  /**
   * `se_puede`: falta, pero con `escribir` se crearía en la cuenta de
   * Cloudflare del cliente (lo mira el plan de un cambio de dominio).
   */
  | { estado: 'falta' | 'sin_respuesta' | 'se_puede'; registro: EngineDnsRecord };

/** Un dominio comprobado del mismo cliente del que cuelga este (`empresa.com` para `ventas.empresa.com`). */
function cuelgaDeUnoComprobado(clientId: string, domain: string): boolean {
  const propios = db
    .prepare('SELECT domain FROM domains WHERE client_id = ? AND owner_verified_at IS NOT NULL')
    .all(clientId) as { domain: string }[];
  return propios.some((p) => domain.endsWith(`.${p.domain}`));
}

export async function pruebaPrevia(input: {
  clientId: string;
  domain: string;
  /** Administrador que no actúa en nombre de un cliente (sin `soloCliente=1`). */
  comoAdministrador: boolean;
  /** Crear el TXT en la cuenta de Cloudflare del cliente si falta (pidió el DNS automático). */
  escribir: boolean;
  /** No preguntar al DNS público: solo se quiere saber si hará falta el TXT. */
  sinDns?: boolean;
}): Promise<PruebaPrevia> {
  if (input.comoAdministrador || !config.propiedadAntesDelAlta) return { estado: 'no_se_exige' };
  const { clientId, domain } = input;
  if (cuelgaDeUnoComprobado(clientId, domain)) return { estado: 'comprobada' };
  const registro = registroPropiedad(domain, clientId);
  const enCloudflare = await probarPropiedadEnCloudflare({ clientId, domain, registro, escribir: input.escribir });
  if (enCloudflare === 'comprobada') return { estado: 'comprobada' };
  const txt = input.sinDns ? [] : await lookupTxtRecien(registro.name, domain);
  if (txt?.some((t) => t.replace(/["\s]/g, '').toLowerCase() === registro.content)) return { estado: 'comprobada' };
  if (enCloudflare === 'se_puede') return { estado: 'se_puede', registro };
  return { estado: txt === null ? 'sin_respuesta' : 'falta', registro };
}

/**
 * El 409 que impide el alta, con el registro que falta escrito entero: quien
 * integra (Skyway) enseña el mensaje tal cual. null si se puede dar de alta.
 */
export function errorDePruebaPrevia(domain: string, prueba: PruebaPrevia): HttpError | null {
  if (!('registro' in prueba)) return null;
  const visible = domainToUnicode(domain) || domain;
  const registro = `registro TXT, nombre «${prueba.registro.name}», valor «${prueba.registro.content}»`;
  if (prueba.estado === 'sin_respuesta') {
    return conflict(
      `No se ha podido consultar el DNS de ${visible} para comprobar que es tuyo. Vuelve a intentarlo en unos minutos. Tiene que estar publicado este ${registro}.`,
      'domain_ownership_unchecked',
    );
  }
  return conflict(
    `Antes de dar de alta ${visible} es necesario comprobar que es tuyo. Añade en su DNS este ${registro}, y vuelve a intentarlo. El correo y la web actuales seguirán funcionando igual. Si acabas de añadirlo, puede tardar unos minutos.`,
    'domain_ownership_required',
  );
}
