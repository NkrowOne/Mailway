import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { decryptSecret, mismoSecreto, randomId } from '../core/crypto';
import { db, now } from '../core/db';
import { HttpError, notFound, unauthorized } from '../core/errors';
import { withLock } from '../core/locks';
import { resolverServidorImap } from '../core/servidorimap';
import { createAppPassword, revokeAppPassword } from './apppasswords';
import { loginParaMotor } from './direcciones';
import { mantenimientoActivo } from './mantenimiento';
import { revisarTraslados, trasladoDisponible, type FalloTraslado, type FilaTraslado } from './traslado';
import { direccionesPropias } from './trasladorutas';

/**
 * Lo que pide el contenedor que copia el correo de otro proveedor
 * (`mailway-traslado`, deploy/traslado): recoge un traslado, dice cómo va y
 * entrega el resultado. El panel nunca se conecta al servidor de origen.
 *
 * Cada copia lleva un turno aleatorio. Todo lo que envía el contenedor se
 * aplica solo si el traslado sigue en curso y con ese turno: uno cancelado,
 * vencido o recogido otra vez no cambia aunque llegue tarde el resultado de la
 * copia anterior.
 *
 * Al buzón de destino se entra con una contraseña de aplicación temporal. El
 * titular la ve en su lista mientras dura la copia y se elimina al acabar, por
 * la vía que sea.
 */

/** Sin señal durante este tiempo, el contenedor se da por detenido. Avisa cada 15 segundos. */
export const SIN_SENAL_MS = 3 * 60_000;
/** Veces seguidas que una copia puede quedarse a medias antes de darla por fallida. */
export const MAX_INTERRUPCIONES = 3;
/** Espera antes de volver a empezar una que se ha quedado a medias. */
export const ESPERA_REINTENTO_MS = 5 * 60_000;

/** Identifica las temporales en app_passwords: con este nombre se eliminan al dejar de hacer falta. */
export const NOMBRE_CLAVE_TEMPORAL = 'Traslado del correo (temporal)';

export interface EncargoDeCopia {
  turno: string;
  origen: { host: string; ip: string; usuario: string; clave: string };
  destino: { usuario: string; clave: string };
}

/** Devuelve a la cola el traslado, o lo da por fallido si ya se ha quedado a medias demasiadas veces. */
function interrumpir(turno: string): void {
  db.prepare(
    `UPDATE traslados_correo
     SET estado = CASE WHEN interrupciones + 1 >= ? THEN 'fallo' ELSE 'pendiente' END,
         fallo = CASE WHEN interrupciones + 1 >= ? THEN 'otro' ELSE NULL END,
         interrupciones = interrupciones + 1, turno = NULL, latido_at = ?
     WHERE turno = ? AND estado = 'en_curso'`,
  ).run(MAX_INTERRUPCIONES, MAX_INTERRUPCIONES, now(), turno);
}

/** El motor se para a propósito (actualización o copia de seguridad): no cuenta como interrupción. */
function devolver(turno: string): void {
  db.prepare("UPDATE traslados_correo SET estado = 'pendiente', turno = NULL WHERE turno = ? AND estado = 'en_curso'").run(
    turno,
  );
}

function fallar(turno: string, fallo: FalloTraslado): void {
  db.prepare(
    "UPDATE traslados_correo SET estado = 'fallo', fallo = ?, turno = NULL WHERE turno = ? AND estado = 'en_curso'",
  ).run(fallo, turno);
}

/**
 * Elimina las contraseñas temporales de los buzones sin una copia en curso.
 * Si el motor no responde, se quedan para la vuelta siguiente del vigilante.
 */
async function eliminarClavesTemporales(): Promise<void> {
  const filas = db
    .prepare(
      `SELECT id, mailbox_id FROM app_passwords
       WHERE name = ? AND NOT EXISTS (
         SELECT 1 FROM traslados_correo t WHERE t.mailbox_id = app_passwords.mailbox_id AND t.estado = 'en_curso')`,
    )
    .all(NOMBRE_CLAVE_TEMPORAL) as { id: string; mailbox_id: string }[];
  for (const fila of filas) {
    try {
      await revokeAppPassword(fila.mailbox_id, fila.id);
      db.prepare('DELETE FROM app_passwords WHERE id = ?').run(fila.id);
    } catch {
      // Se vuelve a intentar: la fila es la única referencia para retirarla del motor.
    }
  }
}

/** Vencidos, copias sin señal y contraseñas temporales que sobran. Lo llaman el vigilante y el contenedor al pedir trabajo. */
export async function revisarCopiasDeTraslado(): Promise<void> {
  revisarTraslados();
  const sinSenal = db
    .prepare("SELECT turno FROM traslados_correo WHERE estado = 'en_curso' AND COALESCE(latido_at, 0) < ?")
    .all(now() - SIN_SENAL_MS) as { turno: string }[];
  for (const { turno } of sinSenal) interrumpir(turno);
  await eliminarClavesTemporales();
}

/**
 * Prepara la copia de un traslado ya reservado con su turno. El servidor se
 * resuelve y se comprueba aquí, justo antes de conectar, y no al solicitarlo:
 * su DNS puede haber cambiado desde entonces.
 */
async function prepararEncargo(fila: FilaTraslado, turno: string): Promise<EncargoDeCopia | null> {
  let origen: { host: string; ip: string };
  try {
    origen = await resolverServidorImap(fila.servidor!, await direccionesPropias());
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    fallar(turno, 'conexion');
    return null;
  }
  try {
    const clave = decryptSecret(fila.clave_cifrada!);
    const destino = loginParaMotor(fila.mailbox_id);
    const temporal = await createAppPassword(fila.mailbox_id, NOMBRE_CLAVE_TEMPORAL, null, true);
    // Cancelado mientras se preparaba: no se entrega ninguna contraseña.
    const sigue = db.prepare("SELECT 1 FROM traslados_correo WHERE turno = ? AND estado = 'en_curso'").get(turno);
    if (!sigue) {
      await eliminarClavesTemporales();
      return null;
    }
    return {
      turno,
      origen: { ...origen, usuario: fila.usuario!, clave },
      destino: { usuario: destino, clave: temporal.password },
    };
  } catch (err) {
    // Motor sin respuesta o usuario del buzón a medio cambiar: se vuelve a
    // intentar más tarde. El mensaje no se guarda ni se registra.
    interrumpir(turno);
    if (!(err instanceof HttpError)) throw err;
    return null;
  }
}

/** El siguiente traslado para el contenedor, o null. Uno cada vez: copiar varios a la vez cargaría el motor. */
export function tomarCopia(): Promise<EncargoDeCopia | null> {
  return withLock('traslado:turno', async () => {
    if (mantenimientoActivo()) return null;
    await revisarCopiasDeTraslado();
    if (db.prepare("SELECT 1 FROM traslados_correo WHERE estado = 'en_curso'").get()) return null;
    const fila = db
      .prepare(
        `SELECT * FROM traslados_correo
         WHERE estado = 'pendiente' AND (interrupciones = 0 OR latido_at < ?)
         ORDER BY COALESCE(ultima_pasada_at, creado_at) LIMIT 1`,
      )
      .get(now() - ESPERA_REINTENTO_MS) as FilaTraslado | undefined;
    if (!fila) return null;
    const turno = randomId('turno');
    const reservado = db
      .prepare(
        "UPDATE traslados_correo SET estado = 'en_curso', fallo = NULL, turno = ?, latido_at = ? WHERE id = ? AND estado = 'pendiente'",
      )
      .run(turno, now(), fila.id).changes;
    return reservado > 0 ? prepararEncargo(fila, turno) : null;
  });
}

const cifra = z.number().int().min(0).max(100_000_000);
const progresoSchema = z
  .object({ turno: z.string().min(1).max(100), origen: cifra.nullable(), copiados: cifra })
  .strict();
const resultadoSchema = progresoSchema
  .extend({
    sinCopiar: cifra,
    resultado: z.enum(['copiado', 'interrumpido', 'credenciales', 'conexion', 'certificado', 'espacio', 'otro']),
  })
  .strict();

function anotarCifras(turno: string, origen: number | null, copiados: number): boolean {
  return (
    db
      .prepare(
        `UPDATE traslados_correo SET latido_at = ?, mensajes_origen = COALESCE(?, mensajes_origen), mensajes_copiados = ?
         WHERE turno = ? AND estado = 'en_curso'`,
      )
      .run(now(), origen, copiados, turno).changes > 0
  );
}

/** Señal del contenedor durante la copia. `false`: tiene que detenerla. */
export function anotarProgreso(datos: z.infer<typeof progresoSchema>): boolean {
  revisarTraslados();
  if (mantenimientoActivo()) devolver(datos.turno);
  return anotarCifras(datos.turno, datos.origen, datos.copiados);
}

export async function anotarResultado(datos: z.infer<typeof resultadoSchema>): Promise<boolean> {
  revisarTraslados();
  const { turno, resultado } = datos;
  const vigente = anotarCifras(turno, datos.origen, datos.copiados);
  if (vigente) {
    db.prepare('UPDATE traslados_correo SET mensajes_sin_copiar = ? WHERE turno = ?').run(datos.sinCopiar, turno);
    if (resultado === 'copiado') {
      db.prepare(
        `UPDATE traslados_correo SET estado = 'copiado', fallo = NULL, turno = NULL, interrupciones = 0,
         pasadas = pasadas + 1, ultima_pasada_at = ? WHERE turno = ? AND estado = 'en_curso'`,
      ).run(now(), turno);
    } else if (resultado === 'interrumpido') {
      interrumpir(turno);
    } else {
      fallar(turno, resultado);
    }
  }
  await eliminarClavesTemporales();
  return vigente;
}

/**
 * Solo el contenedor, con su secreto y por la red interna. Traefik añade
 * X-Forwarded-For a todo lo que llega de Internet: por ahí estas rutas no
 * existen, aunque alguien tenga el secreto.
 */
function exigirContenedor(req: FastifyRequest): void {
  if (!trasladoDisponible() || req.headers['x-forwarded-for'] !== undefined) {
    throw notFound('Ruta no encontrada.');
  }
  if (!mismoSecreto(req.headers['x-mailway-token'], config.trasladoToken)) throw unauthorized();
}

export function registerTrasladoCopiaRoutes(app: FastifyInstance): void {
  app.post('/api/interno/traslado/turno', async (req, reply) => {
    exigirContenedor(req);
    // Lleva las dos contraseñas: no se guarda en ninguna caché ni se registra.
    reply.header('Cache-Control', 'no-store');
    return { encargo: await tomarCopia() };
  });

  app.post('/api/interno/traslado/progreso', async (req) => {
    exigirContenedor(req);
    return { seguir: anotarProgreso(progresoSchema.parse(req.body)) };
  });

  app.post('/api/interno/traslado/resultado', async (req) => {
    exigirContenedor(req);
    return { anotado: await anotarResultado(resultadoSchema.parse(req.body)) };
  });
}
