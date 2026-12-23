import { db, now } from '../core/db';
import { guardarBorradoReal } from './borradoreal';
import { datosWebmail } from './direcciones';

/**
 * Borrado real en el correo web: Roundcube y Bulwark guardan de cada persona
 * sus contactos, firmas y preferencias, y no se enteran de que su buzón ya no
 * existe. El panel no llega a sus volúmenes: anota aquí con qué nombres se
 * accedía al buzón y `deploy/copias.sh almacen preparar` elimina sus datos cada
 * noche. Una vez eliminados, el nombre también desaparece de aquí.
 */

/** Anota los nombres de un buzón que se va a eliminar. Antes de borrar su fila: después no se conocen. */
export function anotarBuzonEnWebmail(mailboxId: string, t = now()): void {
  const d = datosWebmail(mailboxId);
  anotar([d.login, d.email, ...d.anteriores], t);
}

function anotar(nombres: Iterable<string>, t: number): void {
  const poner = db.prepare(
    'INSERT INTO webmail_borrados (nombre, borrado_at) VALUES (?, ?) ON CONFLICT(nombre) DO UPDATE SET borrado_at = excluded.borrado_at',
  );
  db.transaction(() => {
    for (const nombre of new Set([...nombres].map((n) => n.toLowerCase()))) poner.run(nombre, t);
  })();
}

/** Todos los nombres, actuales y anteriores, de los buzones que existen. */
function nombresVivos(): Set<string> {
  const vivos = new Set<string>();
  for (const { id } of db.prepare('SELECT id FROM mailboxes').all() as { id: string }[]) {
    const d = datosWebmail(id);
    for (const nombre of [d.login, d.email, ...d.anteriores, ...d.otrasDirecciones]) vivos.add(nombre.toLowerCase());
  }
  return vivos;
}

/**
 * Buzones eliminados antes de que existiera este registro: sus direcciones
 * salen de la Actividad. Solo las que hoy no son de nadie.
 */
export function anotarBorradosAnteriores(t = now()): number {
  const vivos = nombresVivos();
  const nombres = (
    db
      .prepare(
        `SELECT DISTINCT lower(json_extract(detail, '$.email')) AS email FROM audit_log
         WHERE action LIKE 'mailbox.%' AND json_valid(detail) AND json_type(detail, '$.email') = 'text'`,
      )
      .all() as { email: string }[]
  )
    .map((f) => f.email)
    .filter((e) => /^[^\s@]+@[^\s@]+$/.test(e) && !vivos.has(e));
  anotar(nombres, t);
  return nombres.length;
}

export interface BorradoWebmail {
  nombre: string;
  /** Cuándo se eliminó el buzón, en milisegundos. */
  borradoAt: number;
  /** Otro buzón usa hoy ese nombre: solo se elimina lo que ya existía entonces. */
  reutilizado: boolean;
}

/** Lo que hay que eliminar en el correo web. `inicio` va de vuelta en `registrarWebmail`. */
export function pendientesWebmail(t = now()): { inicio: number; borrados: BorradoWebmail[] } {
  const filas = db.prepare('SELECT nombre, borrado_at FROM webmail_borrados WHERE borrado_at <= ? ORDER BY nombre').all(t) as {
    nombre: string;
    borrado_at: number;
  }[];
  const vivos = filas.length > 0 ? nombresVivos() : new Set<string>();
  return { inicio: t, borrados: filas.map((f) => ({ nombre: f.nombre, borradoAt: f.borrado_at, reutilizado: vivos.has(f.nombre) })) };
}

/** El correo web ya no tiene nada de lo eliminado hasta `inicio`. */
export function registrarWebmail(inicio: number): void {
  db.transaction(() => {
    db.prepare('DELETE FROM webmail_borrados WHERE borrado_at <= ?').run(inicio);
    guardarBorradoReal({ webmailAt: inicio });
  })();
}
