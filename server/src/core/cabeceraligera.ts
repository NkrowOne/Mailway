/**
 * La cabecera de los correos (`bandacorreo.ts`) en su versión más ligera: un
 * PNG con 16 colores como mucho, en lugar de color real.
 *
 * Va dentro de las plantillas de correo de Bulwark. Cuando un titular copia una
 * a las suyas, Bulwark la guarda en su cuenta solo si pesa menos de 8 KB; si no,
 * se queda en ese navegador. En un correo que envía el servidor no hace falta:
 * allí la imagen va aparte y manda la fidelidad.
 *
 * Los dibujos son planos, así que casi todo el peso está en los bordes. Se
 * conservan el tamaño, los colores planos y los tonos intermedios del
 * logotipo, que es donde un borde peor se nota.
 */

import zlib from 'node:zlib';
import { ANCHO_CABECERA } from './bandacorreo';
import { ANCHO_DIBUJO } from './dibujoscorreo';

type Color = readonly [number, number, number];

const FIRMA = 8;
const MAX_COLORES = 16;
/** Donde acaba el logotipo y empieza el tipo de comunicación, en partes del alto (de 40 a 84 px, de 176). */
const FIN_LOGO = 0.51;
/** Un color plano ocupa al menos esta parte de su zona; menos es un borde. */
const PLANO = 0.0008;
/** Tonos entre el fondo y el logotipo; los segundos, si con los primeros no caben los colores. */
const TONOS_LOGO = [3, 2];
/** En el dibujo, un borde solo toma un color plano que esté a esta distancia, en píxeles. */
const CERCA = 2;
/** Diferencia media por canal que se admite en los píxeles del logotipo: un degradado o una fotografía la superan. */
const MAX_DIFERENCIA = 6;

const distancia = (a: Color, b: Color): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const igual = (a: Color, b: Color): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

interface Zona {
  x: number;
  y: number;
  ancho: number;
  alto: number;
}

function trozo(tipo: string, datos: Buffer): Buffer {
  const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
  const largo = Buffer.alloc(4);
  largo.writeUInt32BE(datos.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(cuerpo));
  return Buffer.concat([largo, cuerpo, crc]);
}

/** Lee solo lo que escribe `bandacorreo.ts`: color real de 8 bits y filas sin filtro. Null si es otra cosa. */
function leer(png: Buffer): { ancho: number; alto: number; filas: Buffer } | null {
  const [ancho, alto] = [png.readUInt32BE(FIRMA + 8), png.readUInt32BE(FIRMA + 12)];
  if (png[FIRMA + 16] !== 8 || png[FIRMA + 17] !== 2) return null;
  const idat: Buffer[] = [];
  for (let i = FIRMA; i < png.length; ) {
    const largo = png.readUInt32BE(i);
    if (png.toString('latin1', i + 4, i + 8) === 'IDAT') idat.push(png.subarray(i + 8, i + 8 + largo));
    i += largo + 12;
  }
  const filas = zlib.inflateSync(Buffer.concat(idat));
  for (let y = 0; y < alto; y++) if (filas[y * (ancho * 3 + 1)] !== 0) return null;
  return { ancho, alto, filas };
}

/**
 * Comprime de varias formas y se queda con la que menos ocupa. Una fila igual
 * que la de encima puede ir con el filtro «arriba», que la deja en ceros.
 */
function comprimir(filas: Buffer[]): Buffer {
  const vacia = Buffer.alloc(filas[0]!.length);
  const sinFiltro = Buffer.concat(filas.flatMap((f) => [Buffer.from([0]), f]));
  const repetidas = Buffer.concat(filas.flatMap((f, y) => (y > 0 && f.equals(filas[y - 1]!) ? [Buffer.from([2]), vacia] : [Buffer.from([0]), f])));
  let mejor: Buffer | null = null;
  for (const datos of [sinFiltro, repetidas]) {
    for (const memLevel of [8, 9]) {
      const salida = zlib.deflateSync(datos, { level: 9, memLevel });
      if (!mejor || salida.length < mejor.length) mejor = salida;
    }
  }
  return mejor!;
}

/**
 * La misma cabecera con 16 colores como mucho. Null si el logotipo no se puede
 * llevar a tan pocos colores sin que se note, como uno con un degradado.
 */
export function cabeceraLigera(png: Buffer): Buffer | null {
  const im = leer(png);
  if (!im) return null;
  const { ancho, alto, filas } = im;
  const en = (x: number, y: number): number => y * (ancho * 3 + 1) + 1 + x * 3;
  const color = (o: number): Color => [filas[o]!, filas[o + 1]!, filas[o + 2]!];
  const fondo = color(en(0, 0));

  const inicioDibujo = Math.round(ancho * (1 - ANCHO_DIBUJO / ANCHO_CABECERA));
  const finLogo = Math.round(alto * FIN_LOGO);
  const zonaDibujo: Zona = { x: inicioDibujo, y: 0, ancho: ancho - inicioDibujo, alto };
  const zonaLogo: Zona = { x: 0, y: 0, ancho: inicioDibujo, alto: finLogo };
  const zonaTipo: Zona = { x: 0, y: finLogo, ancho: inicioDibujo, alto: alto - finLogo };

  /** Los colores planos de una zona, sin el fondo y del que más ocupa al que menos. */
  const planos = (z: Zona): Color[] => {
    const cuenta = new Map<number, number>();
    for (let y = z.y; y < z.y + z.alto; y++) {
      for (let x = z.x; x < z.x + z.ancho; x++) {
        const clave = filas.readUIntBE(en(x, y), 3);
        cuenta.set(clave, (cuenta.get(clave) ?? 0) + 1);
      }
    }
    return [...cuenta]
      .filter(([, n]) => n >= z.ancho * z.alto * PLANO)
      .sort((a, b) => b[1] - a[1])
      .map(([c]): Color => [c >> 16, (c >> 8) & 255, c & 255])
      .filter((c) => !igual(c, fondo));
  };
  const tonos = (hasta: Color, n: number): Color[] =>
    Array.from({ length: n - 1 }, (_, i): Color => {
      const k = (i + 1) / n;
      return [0, 1, 2].map((c) => Math.round(fondo[c]! + (hasta[c]! - fondo[c]!) * k)) as unknown as Color;
    });

  const delDibujo = planos(zonaDibujo);
  const delLogo = planos(zonaLogo);
  const delTipo = planos(zonaTipo).slice(0, 1);
  if (!delLogo.length) return null;

  for (const n of TONOS_LOGO) {
    const paleta: Color[] = [];
    const indices = (colores: Color[]): number[] =>
      colores.map((c) => {
        const i = paleta.findIndex((p) => igual(p, c));
        return i >= 0 ? i : paleta.push(c) - 1;
      });
    const zonas: [Zona, number[]][] = [
      [zonaDibujo, indices([fondo, ...delDibujo])],
      [zonaTipo, indices([fondo, ...delTipo, ...delTipo.flatMap((c) => tonos(c, 2))])],
      [zonaLogo, indices([fondo, ...delLogo, ...tonos(delLogo[0]!, n)])],
    ];
    if (paleta.length > MAX_COLORES) continue;

    const indice = new Uint8Array(ancho * alto);
    let diferencia = 0;
    let pintados = 0;
    for (const [z, usables] of zonas) {
      const dentro = (x: number, y: number): boolean => x >= z.x && x < z.x + z.ancho && y >= z.y && y < z.y + z.alto;
      const plano = (o: number): number => usables.find((i) => igual(paleta[i]!, color(o))) ?? -1;
      /** Los colores planos que hay alrededor: sin esto, el borde entre blanco y tinta pasaría por el gris de otra pieza. */
      const cercanos = (x: number, y: number): number[] => {
        const hay = new Set<number>();
        for (let j = y - CERCA; j <= y + CERCA; j++) for (let i = x - CERCA; i <= x + CERCA; i++) if (dentro(i, j)) hay.add(plano(en(i, j)));
        hay.delete(-1);
        return hay.size ? [...hay] : usables;
      };
      for (let y = z.y; y < z.y + z.alto; y++) {
        for (let x = z.x; x < z.x + z.ancho; x++) {
          const o = en(x, y);
          let elegido = plano(o);
          if (elegido < 0) {
            const c = color(o);
            let menor = Infinity;
            for (const i of z === zonaDibujo ? cercanos(x, y) : usables) {
              const d = distancia(paleta[i]!, c);
              if (d < menor) [menor, elegido] = [d, i];
            }
            if (z === zonaLogo) diferencia += Math.sqrt(menor / 3);
          }
          indice[y * ancho + x] = elegido;
          if (z === zonaLogo && elegido !== 0) pintados++;
        }
      }
    }
    if (diferencia / Math.max(1, pintados) > MAX_DIFERENCIA) return null;

    const salida = Array.from({ length: alto }, (_, y) => {
      const fila = Buffer.alloc(ancho / 2);
      for (let x = 0; x < ancho; x++) fila[x >> 1]! |= indice[y * ancho + x]! << (x % 2 ? 0 : 4);
      return fila;
    });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(ancho, 0);
    ihdr.writeUInt32BE(alto, 4);
    ihdr[8] = 4;
    ihdr[9] = 3;
    return Buffer.concat([
      png.subarray(0, FIRMA),
      trozo('IHDR', ihdr),
      trozo('PLTE', Buffer.from(paleta.flat())),
      trozo('IDAT', comprimir(salida)),
      trozo('IEND', Buffer.alloc(0)),
    ]);
  }
  return null;
}
