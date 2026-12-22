import { db, now } from '../core/db';
import { getJsonSetting, setJsonSetting } from './settings';

/**
 * Borrado real: que lo eliminado deje de estar en los ficheros del servicio.
 *
 * Borrar un buzón lo quita del motor al momento, pero su almacén (RocksDB)
 * conserva los mensajes en sus ficheros sin fecha de caducidad. Solo
 * desaparecen al exportar el almacén y volver a crearlo, con el motor parado:
 * lo hace la copia externa de cada noche, que ya lo para
 * (`deploy/copias.sh almacen`). Aquí se anota cuándo se borró algo, si toca
 * rehacerlo y el resultado (`reconstruccion.ts`). Skyway lo lee en
 * `GET /api/integrations/info` y no envía un certificado de supresión hasta
 * que consta.
 *
 * Las bases del panel sobrescriben lo borrado (`secure_delete`); aquí se vacía
 * además su registro de escritura (WAL), que guarda páginas anteriores.
 */

const CLAVE = 'borrado_real';
const CLAVE_COMPACTADA = 'borrado_real_compactada';

export interface EstadoBorradoReal {
  /** Último borrado de un buzón o un dominio en el motor. */
  ultimoBorradoAt?: number;
  /** Última reconstrucción terminada bien: cuándo empezó su limpieza y cuándo acabó. */
  inicioAt?: number;
  terminadaAt?: number;
  /** Volúmenes de motores anteriores que siguen en el servidor: también guardan correo antiguo. */
  motoresAnteriores?: number;
  /** Último vaciado completo del registro de escritura de las bases del panel. */
  basesAt?: number;
  /** El correo web no guarda nada de los buzones eliminados hasta este momento. */
  webmailAt?: number;
}

export const leerBorradoReal = (): EstadoBorradoReal => getJsonSetting<EstadoBorradoReal>(CLAVE) ?? {};
export const guardarBorradoReal = (cambio: EstadoBorradoReal): void => setJsonSetting(CLAVE, { ...leerBorradoReal(), ...cambio });

/** Se ha borrado (o se va a borrar) un buzón o un dominio en el motor. */
export function anotarBorrado(t = now()): void {
  guardarBorradoReal({ ultimoBorradoAt: t });
}

/** ¿Queda algo borrado que la última reconstrucción no alcanzó? */
export function hayBorradoPendiente(e: EstadoBorradoReal): boolean {
  return e.ultimoBorradoAt !== undefined && e.ultimoBorradoAt >= (e.inicioAt ?? 0);
}

export interface BorradoReal {
  correo: { pendiente: boolean; inicioAt: number | null; terminadoAt: number | null; motoresAnteriores: number | null };
  bases: { limpiasAt: number | null };
  webmail: { pendiente: boolean; limpioAt: number | null };
}

/** Lo que publica `GET /api/integrations/info`: solo fechas y cuentas, sin nombres. */
export function borradoReal(): BorradoReal {
  const e = leerBorradoReal();
  return {
    correo: {
      pendiente: hayBorradoPendiente(e),
      inicioAt: e.inicioAt ?? null,
      terminadoAt: e.terminadaAt ?? null,
      motoresAnteriores: e.motoresAnteriores ?? null,
    },
    bases: { limpiasAt: e.basesAt ?? null },
    webmail: {
      pendiente: db.prepare('SELECT 1 FROM webmail_borrados LIMIT 1').get() !== undefined,
      limpioAt: e.webmailAt ?? null,
    },
  };
}

const compactada = (): boolean => getJsonSetting<boolean>(CLAVE_COMPACTADA) === true;

/** Vacía el registro de escritura de la base del panel. false si alguien la estaba leyendo o falta compactarla: se repite después. */
export function limpiarBases(t = now()): boolean {
  const [r] = db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[];
  if (r?.busy !== 0 || !compactada()) return false;
  guardarBorradoReal({ basesAt: t });
  return true;
}

/**
 * Lo borrado antes de activar `secure_delete` sigue en páginas libres: se
 * compacta la base una sola vez, al arrancar y antes de atender peticiones.
 * Los buzones borrados hasta entonces tampoco constan: se anota un borrado para
 * que la primera reconstrucción del almacén los alcance. Si falla (disco lleno,
 * base ocupada), el panel arranca igual, `limpiasAt` no se publica y se repite
 * en el siguiente arranque.
 */
export function compactarBaseUnaVez(): 'ya' | 'hecha' | 'fallo' {
  if (compactada()) return 'ya';
  try {
    db.exec('VACUUM');
  } catch {
    return 'fallo';
  }
  setJsonSetting(CLAVE_COMPACTADA, true);
  anotarBorrado();
  limpiarBases();
  return 'hecha';
}
