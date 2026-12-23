import { config } from '../config';

/**
 * Nombre de una cookie de sesión. En producción lleva el prefijo `__Host-`: el
 * navegador solo la acepta con `Secure`, `Path=/` y sin `Domain`, así que otra
 * web del mismo dominio (la de un cliente en un subdominio, por ejemplo) no
 * puede escribir una con ese nombre ni colar su propia sesión.
 *
 * En desarrollo no hay HTTPS y el navegador la rechazaría: va sin prefijo.
 */
export function nombreCookie(nombre: string, produccion = config.isProduction): string {
  return produccion ? `__Host-${nombre}` : nombre;
}
