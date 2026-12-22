import { pipeline, Readable } from 'node:stream';
import { constants, crc32, createDeflateRaw } from 'node:zlib';

/**
 * ZIP que se genera mientras se envía: nada pasa por el disco ni se junta en
 * memoria. El tamaño y la suma de cada fichero van detrás de sus datos, porque
 * no se conocen al empezar. El índice va al final: un ZIP cortado no lo tiene
 * y ningún programa lo abre como si estuviera completo.
 *
 * Cada fichero tiene que ocupar menos de 4 GB (lo exige quien llama): sus
 * tamaños van en 32 bits, que leen todos los programas. El ZIP entero sí puede
 * pasar de ahí; las posiciones y el índice usan entonces ZIP64.
 */

export interface EntradaZip {
  nombre: string;
  datos: AsyncIterable<Buffer>;
}

const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
/** Nombres en UTF-8 (bit 11) y tamaños detrás de los datos (bit 3). */
const MARCAS = 0x0808;
const DEFLATE = 8;

function fechaDos(d: Date): { hora: number; dia: number } {
  return {
    hora: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    dia: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

interface Escrita {
  nombre: Buffer;
  crc: number;
  comprimido: number;
  tamano: number;
  posicion: number;
}

export async function* crearZip(
  entradas: AsyncIterable<EntradaZip> | Iterable<EntradaZip>,
  fecha: Date = new Date(),
): AsyncGenerator<Buffer> {
  const { hora, dia } = fechaDos(fecha);
  const escritas: Escrita[] = [];
  let posicion = 0;

  for await (const entrada of entradas) {
    const escrita: Escrita = { nombre: Buffer.from(entrada.nombre, 'utf8'), crc: 0, comprimido: 0, tamano: 0, posicion };
    const cabecera = Buffer.alloc(30);
    cabecera.writeUInt32LE(0x04034b50, 0);
    cabecera.writeUInt16LE(20, 4);
    cabecera.writeUInt16LE(MARCAS, 6);
    cabecera.writeUInt16LE(DEFLATE, 8);
    cabecera.writeUInt16LE(hora, 10);
    cabecera.writeUInt16LE(dia, 12);
    cabecera.writeUInt16LE(escrita.nombre.length, 26);
    posicion += cabecera.length + escrita.nombre.length;
    yield Buffer.concat([cabecera, escrita.nombre]);

    const medir = async function* (): AsyncGenerator<Buffer> {
      for await (const trozo of entrada.datos) {
        escrita.crc = crc32(trozo, escrita.crc);
        escrita.tamano += trozo.length;
        if (escrita.tamano >= MAX_32) throw new Error('Un fichero del ZIP pasa de 4 GB.');
        yield trozo;
      }
    };
    const compresor = createDeflateRaw({ level: constants.Z_BEST_SPEED });
    // Un fallo al leer destruye el compresor, y el bucle de abajo lo lanza.
    pipeline(Readable.from(medir()), compresor, () => undefined);
    for await (const trozo of compresor as AsyncIterable<Buffer>) {
      escrita.comprimido += trozo.length;
      yield trozo;
    }

    const detras = Buffer.alloc(16);
    detras.writeUInt32LE(0x08074b50, 0);
    detras.writeUInt32LE(escrita.crc, 4);
    detras.writeUInt32LE(escrita.comprimido, 8);
    detras.writeUInt32LE(escrita.tamano, 12);
    posicion += escrita.comprimido + detras.length;
    escritas.push(escrita);
    yield detras;
  }

  const inicioIndice = posicion;
  for (const e of escritas) {
    const lejos = e.posicion >= MAX_32;
    const ficha = Buffer.alloc(46);
    ficha.writeUInt32LE(0x02014b50, 0);
    ficha.writeUInt16LE(lejos ? 45 : 20, 4);
    ficha.writeUInt16LE(lejos ? 45 : 20, 6);
    ficha.writeUInt16LE(MARCAS, 8);
    ficha.writeUInt16LE(DEFLATE, 10);
    ficha.writeUInt16LE(hora, 12);
    ficha.writeUInt16LE(dia, 14);
    ficha.writeUInt32LE(e.crc, 16);
    ficha.writeUInt32LE(e.comprimido, 20);
    ficha.writeUInt32LE(e.tamano, 24);
    ficha.writeUInt16LE(e.nombre.length, 28);
    ficha.writeUInt16LE(lejos ? 12 : 0, 30);
    ficha.writeUInt32LE(lejos ? MAX_32 : e.posicion, 42);
    const extra = Buffer.alloc(lejos ? 12 : 0);
    if (lejos) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(e.posicion), 4);
    }
    const linea = Buffer.concat([ficha, e.nombre, extra]);
    posicion += linea.length;
    yield linea;
  }
  yield finalDelZip(escritas.length, inicioIndice, posicion - inicioIndice);
}

function finalDelZip(cuantas: number, inicio: number, tamano: number): Buffer {
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(Math.min(cuantas, MAX_16), 8);
  fin.writeUInt16LE(Math.min(cuantas, MAX_16), 10);
  fin.writeUInt32LE(Math.min(tamano, MAX_32), 12);
  fin.writeUInt32LE(Math.min(inicio, MAX_32), 16);
  if (cuantas < MAX_16 && inicio < MAX_32) return fin;

  const fin64 = Buffer.alloc(56 + 20);
  fin64.writeUInt32LE(0x06064b50, 0);
  fin64.writeBigUInt64LE(44n, 4);
  fin64.writeUInt16LE(45, 12);
  fin64.writeUInt16LE(45, 14);
  fin64.writeBigUInt64LE(BigInt(cuantas), 24);
  fin64.writeBigUInt64LE(BigInt(cuantas), 32);
  fin64.writeBigUInt64LE(BigInt(tamano), 40);
  fin64.writeBigUInt64LE(BigInt(inicio), 48);
  fin64.writeUInt32LE(0x07064b50, 56);
  fin64.writeBigUInt64LE(BigInt(inicio + tamano), 64);
  fin64.writeUInt32LE(1, 72);
  return Buffer.concat([fin64, fin]);
}

/** Lo que Windows, macOS o un ZIP no admiten en un nombre, y los controles. */
// eslint-disable-next-line no-control-regex
const NO_ADMITIDOS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff<>:"/\\|?*]/g;
const RESERVADOS = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Un nombre de fichero suelto: sin rutas, sin «..», sin controles y de largo razonable. */
export function nombreSeguro(texto: string, porDefecto = 'Carpeta'): string {
  const limpio = Array.from(texto.normalize('NFC').replace(NO_ADMITIDOS, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, 80)
    .join('')
    .replace(/^[. ]+|[. ]+$/g, '');
  if (!limpio) return porDefecto;
  return RESERVADOS.test(limpio) ? `${limpio}_` : limpio;
}

/** Reparte nombres sin repetir ninguno, tampoco si solo cambian las mayúsculas. */
export function sinRepetir(): (nombre: string) => string {
  const usados = new Set<string>();
  return (nombre) => {
    let libre = nombre;
    for (let n = 2; usados.has(libre.toLowerCase()); n++) libre = `${nombre} (${n})`;
    usados.add(libre.toLowerCase());
    return libre;
  };
}
