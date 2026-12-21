import type { FastifyRequest } from 'fastify';

/**
 * Registro de peticiones sin secretos.
 *
 * Fastify anota la URL de cada petición («incoming request», «request
 * completed»), y algunas rutas llevan un token de un solo uso en la propia
 * ruta: el acceso de un solo uso (`/acceso/<token>`, `/api/sso/<token>/redeem`),
 * el enlace de bienvenida, el de restablecer la contraseña y el de
 * configuración. Quien lee los registros del contenedor no debe poder entrar
 * con ellos mientras siguen valiendo, así que se sustituyen antes de escribir.
 */

const RUTAS_CON_TOKEN =
  /^(\/(?:api\/sso|api\/invite|api\/password-reset|api\/public\/setup|acceso|bienvenida|restablecer|conectar)\/)[^/?#]+/;

/** La URL tal cual, salvo el token de las rutas que lo llevan. */
export function urlSinSecretos(url: string): string {
  return url.replace(RUTAS_CON_TOKEN, '$1[oculto]');
}

/** Opciones del registro de Fastify: las de siempre, con la URL sin secretos. */
export function opcionesRegistro(level: string, stream?: { write(linea: string): void }) {
  return {
    level,
    ...(stream ? { stream } : {}),
    serializers: {
      // Los mismos campos que el serializador por defecto de Fastify.
      req(req: FastifyRequest) {
        return {
          method: req.method,
          url: urlSinSecretos(req.url),
          host: req.host,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort,
        };
      },
    },
  };
}
