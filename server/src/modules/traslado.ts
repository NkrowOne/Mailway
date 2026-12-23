import { config } from '../config';
import { encryptSecret, randomId } from '../core/crypto';
import { db, now } from '../core/db';
import { conflict, isUniqueViolation, notFound, tooMany } from '../core/errors';

/**
 * Traslado del correo de otro proveedor: su fila, sus estados y sus plazos.
 * Diseño y condiciones en docs/SEGURIDAD.md, «Traslado del correo anterior».
 *
 * La contraseña del proveedor anterior la escribe el titular y se guarda
 * cifrada. Se elimina, junto con el servidor y el usuario, en cuanto el
 * traslado se cierra: al terminarlo, al cancelarlo, al suspender el buzón o su
 * cliente (al eliminarlo, con su fila) o al vencer el plazo. Todas las vías
 * pasan por `cerrar`, y la propia tabla impide guardar esos datos en uno
 * cerrado.
 *
 * Este módulo solo depende de la base: lo usan los buzones, los clientes y el
 * vigilante. Las rutas del titular están en trasladorutas.ts y lo que hace el
 * contenedor que copia, en trasladocopia.ts.
 */

const DIA = 86_400_000;
/** Como máximo desde que el titular entrega la contraseña. */
export const DIAS_DESDE_ENTREGA = 30;
/** Como máximo desde la última copia. Se aplica el plazo que venza antes. */
export const DIAS_DESDE_COPIA = 7;
/** Traslados que puede pedir un buzón en 24 horas. */
export const MAX_AL_DIA = 10;

const ABIERTOS = "('pendiente', 'en_curso', 'copiado', 'fallo')";

export type EstadoTraslado =
  | 'pendiente'
  | 'en_curso'
  | 'copiado'
  | 'fallo'
  | 'terminado'
  | 'cancelado'
  | 'caducado';

/**
 * Motivos de un fallo. Son una lista cerrada: el texto que devuelve el
 * servidor de origen nunca se guarda ni se muestra, porque puede repetir la
 * orden que ha recibido, con su contraseña.
 */
export type FalloTraslado = 'credenciales' | 'conexion' | 'certificado' | 'espacio' | 'otro';

export interface FilaTraslado {
  id: string;
  mailbox_id: string;
  estado: EstadoTraslado;
  servidor: string | null;
  usuario: string | null;
  clave_cifrada: string | null;
  mensajes_origen: number | null;
  mensajes_copiados: number;
  mensajes_sin_copiar: number;
  pasadas: number;
  fallo: FalloTraslado | null;
  creado_at: number;
  ultima_pasada_at: number | null;
  cerrado_at: number | null;
  turno: string | null;
  latido_at: number | null;
  interrupciones: number;
}

/** Lo que ven la administración, el cliente y Skyway: el estado y las cifras. */
export interface CifrasTraslado {
  status: EstadoTraslado;
  sourceMessages: number | null;
  copiedMessages: number;
  failedMessages: number;
  passes: number;
  requestedAt: number;
  lastPassAt: number | null;
  closedAt: number | null;
}

/** Lo que ve el titular: además, de dónde viene, el motivo del fallo y el plazo. Nunca la contraseña. */
export interface TrasladoTitular extends CifrasTraslado {
  id: string;
  server: string | null;
  username: string | null;
  failure: FalloTraslado | null;
  /** Cuándo se elimina la contraseña si no se termina antes; null si está cerrado. */
  expiresAt: number | null;
}

export function trasladoDisponible(): boolean {
  return config.trasladoToken.length >= 32;
}

function venceAt(fila: FilaTraslado): number {
  const porEntrega = fila.creado_at + DIAS_DESDE_ENTREGA * DIA;
  return fila.ultima_pasada_at === null
    ? porEntrega
    : Math.min(porEntrega, fila.ultima_pasada_at + DIAS_DESDE_COPIA * DIA);
}

function ultimaFila(mailboxId: string): FilaTraslado | null {
  return (
    (db
      .prepare('SELECT * FROM traslados_correo WHERE mailbox_id = ? ORDER BY creado_at DESC, rowid DESC LIMIT 1')
      .get(mailboxId) as FilaTraslado | undefined) ?? null
  );
}

function filaAbierta(mailboxId: string): FilaTraslado {
  revisarTraslados();
  const fila = db
    .prepare(`SELECT * FROM traslados_correo WHERE mailbox_id = ? AND estado IN ${ABIERTOS}`)
    .get(mailboxId) as FilaTraslado | undefined;
  if (!fila) throw notFound('No hay ningún traslado en curso.', 'traslado_no_encontrado');
  return fila;
}

function aCifras(fila: FilaTraslado): CifrasTraslado {
  return {
    status: fila.estado,
    sourceMessages: fila.mensajes_origen,
    copiedMessages: fila.mensajes_copiados,
    failedMessages: fila.mensajes_sin_copiar,
    passes: fila.pasadas,
    requestedAt: fila.creado_at,
    lastPassAt: fila.ultima_pasada_at,
    closedAt: fila.cerrado_at,
  };
}

/** El último traslado del buzón, solo con cifras (panel y API de gestión). */
export function cifrasDeTraslado(mailboxId: string): CifrasTraslado | null {
  revisarTraslados();
  const fila = ultimaFila(mailboxId);
  return fila ? aCifras(fila) : null;
}

/** El último traslado del buzón, para su titular. */
export function trasladoDelTitular(mailboxId: string): TrasladoTitular | null {
  revisarTraslados();
  const fila = ultimaFila(mailboxId);
  if (!fila) return null;
  return {
    ...aCifras(fila),
    id: fila.id,
    server: fila.servidor,
    username: fila.usuario,
    failure: fila.fallo,
    expiresAt: fila.cerrado_at === null ? venceAt(fila) : null,
  };
}

/** Cierra un traslado y elimina la contraseña, el servidor y el usuario. No hace nada si ya estaba cerrado. */
function cerrar(id: string, estado: 'terminado' | 'cancelado' | 'caducado'): boolean {
  return (
    db
      .prepare(
        `UPDATE traslados_correo
         SET estado = ?, servidor = NULL, usuario = NULL, clave_cifrada = NULL, turno = NULL, cerrado_at = ?
         WHERE id = ? AND estado IN ${ABIERTOS}`,
      )
      .run(estado, now(), id).changes > 0
  );
}

/**
 * Guarda la petición del titular. Si la anterior falló, la sustituye: así se
 * corrige una contraseña o un servidor sin cancelar antes.
 */
export function crearTraslado(
  mailboxId: string,
  datos: { servidor: string; usuario: string; clave: string },
): TrasladoTitular {
  revisarTraslados();
  const crear = db.transaction(() => {
    const recientes = db
      .prepare('SELECT COUNT(*) AS c FROM traslados_correo WHERE mailbox_id = ? AND creado_at > ?')
      .get(mailboxId, now() - DIA) as { c: number };
    if (recientes.c >= MAX_AL_DIA) {
      throw tooMany('Se han solicitado demasiados traslados hoy. Vuelve a intentarlo mañana.', 'traslado_limite');
    }
    const anterior = ultimaFila(mailboxId);
    if (anterior?.estado === 'fallo') cerrar(anterior.id, 'cancelado');
    db.prepare(
      `INSERT INTO traslados_correo (id, mailbox_id, estado, servidor, usuario, clave_cifrada, creado_at)
       VALUES (?, ?, 'pendiente', ?, ?, ?, ?)`,
    ).run(randomId('tras'), mailboxId, datos.servidor, datos.usuario, encryptSecret(datos.clave), now());
  });
  try {
    crear();
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict('Ya hay un traslado en curso. Termínalo o cancélalo antes de solicitar otro.', 'traslado_en_curso');
    }
    throw err;
  }
  return trasladoDelTitular(mailboxId)!;
}

/** Otra copia con los mismos datos: trae lo que haya llegado después de la anterior. */
export function repetirTraslado(mailboxId: string): TrasladoTitular {
  const fila = filaAbierta(mailboxId);
  const cambiada = db
    .prepare(
      "UPDATE traslados_correo SET estado = 'pendiente', fallo = NULL, interrupciones = 0 WHERE id = ? AND estado IN ('copiado', 'fallo')",
    )
    .run(fila.id).changes;
  if (cambiada === 0) {
    throw conflict('La copia ya está solicitada. Espera a que termine.', 'traslado_en_curso');
  }
  return trasladoDelTitular(mailboxId)!;
}

/** El titular confirma que tiene todo su correo. */
export function terminarTraslado(mailboxId: string): TrasladoTitular {
  const fila = filaAbierta(mailboxId);
  if (fila.estado !== 'copiado') {
    throw conflict('El traslado se puede terminar cuando acabe la copia.', 'traslado_sin_copiar');
  }
  cerrar(fila.id, 'terminado');
  return trasladoDelTitular(mailboxId)!;
}

export function cancelarTraslado(mailboxId: string): TrasladoTitular {
  cerrar(filaAbierta(mailboxId).id, 'cancelado');
  return trasladoDelTitular(mailboxId)!;
}

/** Cancela los de los buzones suspendidos y los de los clientes suspendidos. */
export function cancelarTrasladosSuspendidos(): number {
  const filas = db
    .prepare(
      `SELECT t.id FROM traslados_correo t
       JOIN mailboxes m ON m.id = t.mailbox_id
       JOIN domains d ON d.id = m.domain_id
       JOIN clients c ON c.id = d.client_id
       WHERE t.estado IN ${ABIERTOS} AND (m.status = 'suspended' OR c.suspended = 1)`,
    )
    .all() as { id: string }[];
  return filas.filter((f) => cerrar(f.id, 'cancelado')).length;
}

/**
 * Cierra los que han vencido y los de buzones suspendidos por otra vía. Lo
 * llama el vigilante en cada vuelta y, antes de leer o de cambiar un traslado,
 * este módulo: una contraseña vencida no se utiliza aunque el vigilante esté
 * detenido.
 */
export function revisarTraslados(ahora = now()): number {
  const abiertos = filasAbiertas();
  const vencidos = abiertos.filter((f) => ahora >= venceAt(f) && cerrar(f.id, 'caducado')).length;
  return vencidos + cancelarTrasladosSuspendidos();
}

/**
 * Con el traslado desactivado, los cierra todos: nadie va a copiar, «Mi buzón»
 * ya no enseña la sección y el titular no podría cancelar el suyo, así que la
 * contraseña de su proveedor se quedaría guardada hasta que venciera el plazo.
 * Solo la llama el vigilante: la petición de un titular no toca lo de otro.
 */
export function cerrarTrasladosSinServicio(): number {
  if (trasladoDisponible()) return 0;
  return filasAbiertas().filter((f) => cerrar(f.id, f.estado === 'copiado' ? 'terminado' : 'cancelado')).length;
}

function filasAbiertas(): FilaTraslado[] {
  return db.prepare(`SELECT * FROM traslados_correo WHERE estado IN ${ABIERTOS}`).all() as FilaTraslado[];
}

/**
 * Cuántos traslados siguen abiertos y en qué estado, sin decir de quién: lo
 * pregunta «mailway traslado off» antes de desactivarlo (tools/traslado.ts).
 */
export function contarTrasladosAbiertos(): { abiertos: number; porEstado: Record<string, number> } {
  revisarTraslados();
  const porEstado: Record<string, number> = {};
  const filas = filasAbiertas();
  for (const { estado } of filas) porEstado[estado] = (porEstado[estado] ?? 0) + 1;
  return { abiertos: filas.length, porEstado };
}
