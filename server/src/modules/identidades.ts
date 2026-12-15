import { db } from '../core/db';
import { buzonLockKey, withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import type { EngineIdentity } from '../engine/types';
import { loginParaMotor } from './direcciones';
import { mantenimientoActivo } from './mantenimiento';

/*
 * Nombre del remitente en el correo web nuevo (Bulwark) con Stalwart 0.16.
 *
 * Bulwark firma con la identidad de envío JMAP del buzón, y Stalwart la crea
 * una sola vez (la primera vez que alguien la lee) con la descripción de la
 * cuenta, que es el nombre visible del panel; cambiar después el nombre en el
 * panel no la cambia. Este módulo la pone al día con la misma regla que
 * mailway_perfil aplica a la identidad de Roundcube en cada acceso: se cambia
 * si está vacía (para Stalwart, con la propia dirección) o si sigue teniendo
 * un nombre que puso el panel; uno que el titular escribió en el correo web
 * se respeta. El último nombre que puso el panel se guarda en
 * `mailboxes.identidad_nombre` (la preferencia mailway_nombre de Roundcube).
 *
 * Todo va en segundo plano y en fila (ninguna ruta lo espera): un fallo solo
 * deja el nombre como estaba hasta la siguiente ocasión (otro cambio de
 * nombre, el paso del cliente al correo web nuevo o el siguiente acceso).
 * Con Stalwart 0.15 y con el motor de demostración no hay identidades y no
 * se hace nada.
 */

/** Como mailway_perfil: el nombre va a la cabecera From, sin saltos ni caracteres de control. */
export function limpiarNombreIdentidad(nombre: string): string {
  return [...nombre.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, 80).join('');
}

export type DecisionIdentidad = 'igual' | 'poner' | 'respetar';

/**
 * Qué hacer con una identidad para que lleve `nombre`. `delPanel` son los
 * nombres que puso el panel (el último anotado y, tras un cambio, el
 * anterior: el que Stalwart copió de la descripción al crearla).
 * `direcciones`: las del buzón (su dirección y su usuario del motor).
 */
export function decidirIdentidad(
  identidad: EngineIdentity,
  nombre: string,
  delPanel: string[],
  direcciones: string[] = [],
): DecisionIdentidad {
  const actual = identidad.name;
  if (actual === nombre) return 'igual';
  // Sin descripción, Stalwart nombra cada identidad con la dirección
  // principal de la cuenta (también las de las demás direcciones): para el
  // panel es una identidad sin nombre, como la vacía de Roundcube.
  const comoDireccion = new Set([identidad.email, ...direcciones].map((d) => d.trim().toLowerCase()));
  const vacia = actual.trim() === '' || comoDireccion.has(actual.trim().toLowerCase());
  if (vacia) return nombre === '' ? 'igual' : 'poner';
  return delPanel.includes(actual) ? 'poner' : 'respetar';
}

export interface ResultadoIdentidad {
  /** `sin-identidades`: el motor no las tiene (0.15, demostración); `omitida`: no se ha podido mirar ahora. */
  estado: 'hecha' | 'sin-identidades' | 'omitida';
  cambiadas: number;
  respetadas: number;
}

interface FilaBuzonIdentidad {
  local_part: string;
  domain: string;
  display_name: string;
  identidad_nombre: string | null;
}

/**
 * Pone el nombre visible del panel en las identidades del buzón (las de su
 * dirección y, durante un cambio de dominio, las de su usuario del motor; las
 * de otras direcciones no se tocan). `anteriores`: nombres visibles que tuvo
 * el buzón justo antes de cambiarlo, que cuentan como puestos por el panel.
 * Va en buzon:<id> y relee la fila dentro, como todo lo que habla con el
 * motor con el usuario de un buzón.
 */
export async function sincronizarIdentidad(mailboxId: string, anteriores: string[] = []): Promise<ResultadoIdentidad> {
  const omitida: ResultadoIdentidad = { estado: 'omitida', cambiadas: 0, respetadas: 0 };
  if (!engineConfigured() || mantenimientoActivo()) return omitida;
  return withLock(buzonLockKey(mailboxId), async () => {
    const fila = db
      .prepare(
        `SELECT m.local_part, m.display_name, m.identidad_nombre, d.domain
         FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE m.id = ?`,
      )
      .get(mailboxId) as FilaBuzonIdentidad | undefined;
    if (!fila) return omitida;
    let login: string;
    try {
      login = loginParaMotor(mailboxId);
    } catch {
      // Cambio de usuario a medias: no se sabe aún con qué nombre está la cuenta.
      return omitida;
    }
    const engine = getEngine();
    const identidades = await engine.getIdentities(login);
    if (identidades === null) return { estado: 'sin-identidades', cambiadas: 0, respetadas: 0 };

    const nombre = limpiarNombreIdentidad(fila.display_name);
    const propias = new Set([`${fila.local_part}@${fila.domain}`, login].map((d) => d.toLowerCase()));
    const delPanel = [
      ...new Set(
        [fila.identidad_nombre, ...anteriores]
          .filter((n): n is string => n !== null)
          .map(limpiarNombreIdentidad),
      ),
    ];
    let cambiadas = 0;
    let respetadas = 0;
    let conNombre = 0;
    for (const identidad of identidades) {
      if (!propias.has(identidad.email.trim().toLowerCase())) continue;
      const decision = decidirIdentidad(identidad, nombre, delPanel, [...propias]);
      if (decision === 'respetar') {
        respetadas += 1;
        continue;
      }
      if (decision === 'poner') {
        await engine.setIdentityName(login, identidad.id, nombre);
        cambiadas += 1;
      }
      conNombre += 1;
    }
    // Se anota solo si alguna identidad lleva ya el nombre: es «el último que
    // puso el panel». Si el titular las cambió todas, lo anotado sigue siendo
    // el anterior y su nombre se respeta también en los próximos cambios.
    if (conNombre > 0 && fila.identidad_nombre !== nombre) {
      db.prepare('UPDATE mailboxes SET identidad_nombre = ? WHERE id = ?').run(nombre, mailboxId);
    }
    return { estado: 'hecha', cambiadas, respetadas };
  });
}

/* ----------------------------- Segundo plano ------------------------------ */

/** Buzones en fila, con los nombres anteriores que se han ido juntando. */
const pendientes = new Map<string, Set<string>>();
const enCurso = new Set<Promise<void>>();
/** Una sincronización detrás de otra: un cliente con cientos de buzones no satura el motor. */
let cola: Promise<void> = Promise.resolve();

/**
 * Programa la puesta al día de las identidades de un buzón sin esperarla.
 * `anterior`: el nombre visible que tenía antes de un cambio. Varias llamadas
 * para el mismo buzón antes de que le toque se juntan en una.
 *
 * La llaman el cambio de nombre visible (perfil.ts y el PATCH del buzón) y,
 * como el `login_after` de mailway_perfil, cada acceso al correo web nuevo.
 */
export function programarIdentidadBuzon(mailboxId: string, opciones: { anterior?: string } = {}): void {
  const ya = pendientes.get(mailboxId);
  if (ya) {
    if (opciones.anterior !== undefined) ya.add(opciones.anterior);
    return;
  }
  pendientes.set(mailboxId, new Set(opciones.anterior !== undefined ? [opciones.anterior] : []));
  const tarea = cola
    .then(async () => {
      const anteriores = [...(pendientes.get(mailboxId) ?? [])];
      pendientes.delete(mailboxId);
      await sincronizarIdentidad(mailboxId, anteriores);
    })
    .catch(() => {
      // Nunca afecta a quien la programó: la siguiente ocasión lo intenta de nuevo.
    });
  cola = tarea;
  enCurso.add(tarea);
  void tarea.finally(() => enCurso.delete(tarea));
}

/**
 * Programa la puesta al día de todos los buzones del cliente, sin esperarla.
 * La llama el paso del cliente al correo web nuevo (correoweb.ts): los
 * buzones creados sin nombre tienen la identidad con la dirección, y los que
 * cambiaron de nombre antes de existir esto, la de entonces.
 */
export function programarIdentidadesBulwark(clientId: string): void {
  const filas = db
    .prepare(
      `SELECT m.id FROM mailboxes m JOIN domains d ON d.id = m.domain_id
       WHERE d.client_id = ? ORDER BY m.created_at, m.id`,
    )
    .all(clientId) as { id: string }[];
  for (const { id } of filas) programarIdentidadBuzon(id);
}

/** Espera a que terminen las sincronizaciones en segundo plano (pruebas y herramientas). */
export async function esperarIdentidades(): Promise<void> {
  while (enCurso.size > 0) await Promise.allSettled([...enCurso]);
}
