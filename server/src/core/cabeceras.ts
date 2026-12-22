import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Cabeceras de seguridad de las respuestas del panel.
 *
 * Una web de otro subdominio de la casa cuenta como «el mismo sitio» para la
 * cookie de sesión (SameSite=Lax): sin `frame-ancestors` podría enseñar el
 * panel en un marco con la sesión abierta. Ninguna pieza propia lo enmarca
 * (Roundcube y Bulwark enlazan a él; sus marcos son de sus propias páginas).
 *
 * `style-src 'unsafe-inline'`: React escribe estilos en línea. `blob:` y
 * `data:` en `img-src`: la foto que se recorta en el navegador antes de subirla.
 */
export const CSP_PANEL = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
].join('; ');

/** Seis meses. Sin `includeSubDomains`: el panel también se sirve en dominios de clientes, y sus otros nombres no son nuestros. */
const HSTS = 'max-age=15552000';

/**
 * Gancho `onSend`: solo pone lo que la ruta no haya puesto. Las fotos, las
 * imágenes de marca y la página de resultado de los formularios traen su
 * propia política, y se respeta entera.
 */
export async function cabecerasSeguridad(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!reply.hasHeader('Content-Security-Policy')) {
    reply.header('Content-Security-Policy', CSP_PANEL);
    // Para los navegadores que no conocen `frame-ancestors`.
    if (!reply.hasHeader('X-Frame-Options')) reply.header('X-Frame-Options', 'DENY');
  }
  if (!reply.hasHeader('X-Content-Type-Options')) reply.header('X-Content-Type-Options', 'nosniff');
  // Los enlaces de configuración y de bienvenida llevan su token en la ruta: no
  // debe salir hacia otras webs. `no-referrer` dejaría sin Origin a los formularios.
  if (!reply.hasHeader('Referrer-Policy')) reply.header('Referrer-Policy', 'same-origin');
  // Solo sobre HTTPS: por HTTP (un túnel, una instalación local) no debe fijarse.
  if (req.protocol === 'https' && !reply.hasHeader('Strict-Transport-Security')) reply.header('Strict-Transport-Security', HSTS);
}
