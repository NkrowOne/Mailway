import net from 'node:net';
import { lookupA, lookupAaaa } from './dns';
import { badRequest, upstream } from './errors';
import { canonicalIpv6, isInternalHost, isValidHostname, normalizeHostname } from './hostnames';

/**
 * Servidor de correo que escribe el titular para traer su correo anterior.
 * El dato lo pone una persona de fuera y el servidor se conecta a él: sin
 * estas comprobaciones, serviría para llegar a la red interna (el motor, el
 * panel, los contenedores de otros clientes). Solo se admite un nombre
 * público, se resuelve una vez y la conexión va a la dirección comprobada, no
 * al nombre: un DNS que cambia entre la comprobación y la conexión no la
 * desvía.
 */

/** Único puerto admitido: IMAP con TLS desde el principio. */
export const PUERTO_IMAP = 993;

/**
 * Todo lo que no es una dirección pública de Internet (registros de IANA de
 * direcciones de uso especial). En una lista de rechazo, una dirección que
 * falte abre la red interna: se completa aquí, nunca en quien la usa.
 */
const NO_PUBLICAS = new net.BlockList();
for (const [red, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  NO_PUBLICAS.addSubnet(red, bits, 'ipv4');
}
/**
 * En IPv6 se hace al revés: solo 2000::/3 es Internet, y de ahí se excluyen
 * las que llevan una IPv4 dentro (6to4, Teredo) o son de documentación.
 */
const PUBLICAS_V6 = new net.BlockList();
PUBLICAS_V6.addSubnet('2000::', 3, 'ipv6');
const NO_PUBLICAS_V6 = new net.BlockList();
for (const [red, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  NO_PUBLICAS_V6.addSubnet(red, bits, 'ipv6');
}

/** ¿Es una dirección pública de Internet y ninguna de las del propio servidor? */
export function direccionPublica(ip: string, propias: string[] = []): boolean {
  if (net.isIPv4(ip)) return !NO_PUBLICAS.check(ip, 'ipv4') && !propias.includes(ip);
  const v6 = canonicalIpv6(ip);
  if (!v6) return false;
  if (!PUBLICAS_V6.check(v6, 'ipv6') || NO_PUBLICAS_V6.check(v6, 'ipv6')) return false;
  return !propias.some((p) => canonicalIpv6(p) === v6);
}

/**
 * Proveedores que no admiten el acceso por IMAP con contraseña o no se han
 * comprobado: no se ofrece el traslado desde ellos hasta tener su acceso propio.
 */
const PROVEEDORES_SIN_TRASLADO: { nombre: string; dominios: string[] }[] = [
  { nombre: 'Google', dominios: ['gmail.com', 'googlemail.com', 'google.com'] },
  { nombre: 'Microsoft', dominios: ['office365.com', 'outlook.com', 'office.com', 'hotmail.com', 'live.com'] },
];

export function proveedorSinTraslado(host: string): string | null {
  const h = normalizeHostname(host);
  return (
    PROVEEDORES_SIN_TRASLADO.find((p) => p.dominios.some((d) => h === d || h.endsWith(`.${d}`)))?.nombre ?? null
  );
}

/**
 * Un solo mensaje para un nombre que no existe y para uno que apunta a una
 * dirección no admitida: la respuesta no sirve para explorar la red interna.
 */
function servidorNoAdmitido() {
  return badRequest(
    'No se ha encontrado ese servidor de correo en Internet. Comprueba el nombre en la ayuda de tu proveedor anterior.',
    'traslado_servidor_no_valido',
  );
}

/**
 * Comprueba el nombre y devuelve la dirección a la que hay que conectar. Con
 * que una sola de sus direcciones no sea pública, se rechaza el nombre.
 */
export async function resolverServidorImap(
  servidor: string,
  propias: string[],
): Promise<{ host: string; ip: string }> {
  const host = normalizeHostname(servidor);
  if (!isValidHostname(host) || isInternalHost(host)) throw servidorNoAdmitido();
  const proveedor = proveedorSinTraslado(host);
  if (proveedor) {
    throw badRequest(
      `El traslado automático desde ${proveedor} todavía no está disponible. Consulta las alternativas con quien administra tu correo.`,
      'traslado_proveedor_no_admitido',
    );
  }
  const [v4, v6] = await Promise.all([lookupA(host), lookupAaaa(host)]);
  const ips = [...(v4 ?? []), ...(v6 ?? [])];
  if (ips.length === 0) {
    if (v4 === null || v6 === null) {
      throw upstream('No se ha podido comprobar el servidor de correo. Vuelve a intentarlo.', 'traslado_dns');
    }
    throw servidorNoAdmitido();
  }
  if (!ips.every((ip) => direccionPublica(ip, propias))) throw servidorNoAdmitido();
  // La IPv4 primero: es la que tienen todos los servidores donde se instala Mailway.
  return { host, ip: ips[0]! };
}
