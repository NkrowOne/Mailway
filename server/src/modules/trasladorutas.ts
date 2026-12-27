import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccionRegistro } from '../core/acciones';
import { lookupA, lookupAaaa } from '../core/dns';
import { notFound, tooMany } from '../core/errors';
import { resolverServidorImap } from '../core/servidorimap';
import { auditTitular, buzonDelPanel, crearLimitador, sesionBuzon } from './portal';
import { getInstanceSettings } from './settings';
import {
  cancelarTraslado,
  cifrasDeTraslado,
  crearTraslado,
  repetirTraslado,
  terminarTraslado,
  trasladoDelTitular,
  trasladoDisponible,
  type TrasladoTitular,
} from './traslado';

/**
 * «Importar el correo anterior», en «Mi buzón». Solo con la sesión del titular:
 * ni la administración ni un token de gestión pueden pedirlo, cambiarlo ni ver
 * de qué servidor viene. Al panel solo salen el estado y las cifras.
 */

/** Sin caracteres de control: el contenedor recibe usuario y contraseña en una línea cada uno. */
const SIN_CONTROL = /^[^\u0000-\u001f\u007f]*$/;

const trasladoSchema = z.object({
  servidor: z
    .string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica el servidor de tu correo anterior.' : undefined) : undefined })
    .trim()
    .min(1, 'Indica el servidor de tu correo anterior.')
    .max(253, 'El nombre del servidor no es válido.'),
  usuario: z
    .string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Indica el usuario de tu correo anterior.' : undefined) : undefined })
    .trim()
    .min(1, 'Indica el usuario de tu correo anterior.')
    .max(320, 'El usuario no puede superar los 320 caracteres.')
    .regex(SIN_CONTROL, 'El usuario contiene caracteres no válidos.'),
  // Sin recortar: un espacio puede formar parte de la contraseña.
  clave: z
    .string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Introduce la contraseña de aplicación de tu correo anterior.' : undefined) : undefined })
    .min(1, 'Introduce la contraseña de aplicación de tu correo anterior.')
    .max(256, 'La contraseña no puede superar los 256 caracteres.')
    .regex(SIN_CONTROL, 'La contraseña contiene caracteres no válidos.'),
});

function exigirDisponible(): void {
  if (!trasladoDisponible()) {
    throw notFound('El traslado del correo anterior no está disponible.', 'traslado_no_disponible');
  }
}

/** Direcciones del propio servidor: traer el correo de él mismo no tiene sentido y abriría su red. */
export async function direccionesPropias(): Promise<string[]> {
  const { publicIp, mailHostname } = getInstanceSettings();
  const [v4, v6] = mailHostname
    ? await Promise.all([lookupA(mailHostname), lookupAaaa(mailHostname)])
    : [null, null];
  return [publicIp, ...(v4 ?? []), ...(v6 ?? [])].filter(Boolean);
}

/** Peticiones que puede hacer un buzón en 24 horas, también las que se rechazan por su servidor. */
export const MAX_INTENTOS_AL_DIA = 30;

export function registerTrasladoRoutes(app: FastifyInstance): void {
  // MAX_AL_DIA cuenta los traslados guardados. Sin este tope, los nombres que
  // se rechazan se podrían probar sin límite y cada uno es una consulta de DNS.
  const intentos = crearLimitador(MAX_INTENTOS_AL_DIA, 24 * 3_600_000);

  app.get('/api/portal/traslado', async (req, reply) => {
    const { titular } = sesionBuzon(req);
    exigirDisponible();
    reply.header('Cache-Control', 'no-store');
    return { traslado: trasladoDelTitular(titular.id) };
  });

  app.post('/api/portal/traslado', async (req) => {
    const { titular } = sesionBuzon(req);
    exigirDisponible();
    const body = trasladoSchema.parse(req.body ?? {});
    if (!intentos(titular.id)) {
      throw tooMany('Se han solicitado demasiados traslados hoy. Vuelve a intentarlo mañana.', 'traslado_limite');
    }
    const { host } = await resolverServidorImap(body.servidor, await direccionesPropias());
    const traslado = crearTraslado(titular.id, { servidor: host, usuario: body.usuario, clave: body.clave });
    // Sin el servidor ni el usuario: la actividad la ve quien administra el correo.
    auditTitular(req, titular.clientId, 'portal.traslado_solicitado', { email: titular.email });
    return { traslado };
  });

  const accion = (
    ruta: 'repetir' | 'terminar' | 'cancelar',
    aplicar: (mailboxId: string) => TrasladoTitular,
    registro: AccionRegistro,
  ) =>
    app.post(`/api/portal/traslado/${ruta}`, async (req) => {
      const { titular } = sesionBuzon(req);
      // Cancelar y terminar eliminan la contraseña: también con el contenedor retirado.
      if (ruta === 'repetir') exigirDisponible();
      const traslado = aplicar(titular.id);
      auditTitular(req, titular.clientId, registro, { email: titular.email });
      return { traslado };
    });
  accion('repetir', repetirTraslado, 'portal.traslado_repetido');
  accion('terminar', terminarTraslado, 'portal.traslado_terminado');
  accion('cancelar', cancelarTraslado, 'portal.traslado_cancelado');

  /** Estado y cifras para el panel y la API de gestión. */
  app.get('/api/mailboxes/:id/traslado', async (req) => {
    const { id } = req.params as { id: string };
    const titular = buzonDelPanel(req, id);
    return { traslado: cifrasDeTraslado(titular.id) };
  });
}
