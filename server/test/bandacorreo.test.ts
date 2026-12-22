/**
 * Cabecera de los correos en una imagen opaca: Gmail en modo oscuro invierte
 * los fondos pero no las imágenes, y un logotipo blanco transparente dejaba de
 * leerse. La cabecera no puede depender del color que ponga el programa.
 */
import zlib from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANDA, bandaCorreo } from '../src/core/bandacorreo';
import { componerCorreoMarca, logoPorDefecto, resolverMarcaCorreo } from '../src/modules/plantillacorreo';

const LOGO = logoPorDefecto()!.datos;

const FIRMA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TINTA = [0x13, 0x19, 0x28];

function trozo(tipo: string, datos: Buffer): Buffer {
  const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
  const largo = Buffer.alloc(4);
  largo.writeUInt32BE(datos.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(cuerpo));
  return Buffer.concat([largo, cuerpo, crc]);
}

/** PNG con las filas ya montadas (cada una con su byte de filtro). */
function png(ancho: number, alto: number, bits: number, color: number, filas: number[][], extra: Buffer[] = [], entrelazado = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr.set([bits, color, 0, 0, entrelazado], 8);
  return Buffer.concat([FIRMA, trozo('IHDR', ihdr), ...extra, trozo('IDAT', zlib.deflateSync(Buffer.from(filas.flat()))), trozo('IEND', Buffer.alloc(0))]);
}

/** Lector de lo que escribe `bandaCorreo`: RGB de 8 bits, sin filtros. */
function leer(banda: Buffer): { ancho: number; alto: number; color: number; pixel: (x: number, y: number) => number[] } {
  const largo = banda.readUInt32BE(33);
  const datos = zlib.inflateSync(banda.subarray(41, 41 + largo));
  const ancho = banda.readUInt32BE(16);
  return {
    ancho,
    alto: banda.readUInt32BE(20),
    color: banda[25]!,
    pixel: (x, y) => [...datos.subarray(y * (ancho * 3 + 1) + 1 + x * 3, y * (ancho * 3 + 1) + 4 + x * 3)],
  };
}

/** Primer píxel del logotipo en la cabecera, según su alto. */
const origen = (alto: number) => [58, Math.round((BANDA.alto - alto) / 2)] as const;

test('banda: el logotipo de Nubimio: imagen sin canal alfa, con la tinta dentro y las letras en blanco', () => {
  const b = leer(bandaCorreo(LOGO)!);
  assert.deepEqual([b.ancho, b.alto], [BANDA.ancho, BANDA.alto]);
  assert.equal(b.color, 2);
  for (const [x, y] of [[0, 0], [BANDA.ancho - 1, BANDA.alto - 1], [57, 72]] as const) assert.deepEqual(b.pixel(x, y), TINTA);
  let blancos = 0;
  let cian = 0;
  for (let y = 44; y < 100; y++) {
    for (let x = 58; x < 322; x++) {
      const p = b.pixel(x, y);
      if (p.every((v) => v > 250)) blancos++;
      if (p[0]! < 40 && p[1]! > 150 && p[2]! > 180) cian++;
    }
  }
  assert.ok(blancos > 1000);
  assert.ok(cian > 50);
});

test('banda: mezcla la transparencia con la tinta y entiende los filtros', () => {
  const b = leer(bandaCorreo(png(2, 2, 8, 6, [[1, 255, 255, 255, 255, 0, 0, 0, 1], [2, 0, 0, 0, 0, 0, 0, 0, 0]]))!);
  const [x, y] = origen(2);
  assert.deepEqual(b.pixel(x, y), [255, 255, 255]);
  // Segundo píxel: 255 + 1 da alfa 0, así que es tinta. La segunda fila repite la primera.
  assert.deepEqual(b.pixel(x + 1, y), TINTA);
  assert.deepEqual(b.pixel(x, y + 1), [255, 255, 255]);
});

test('banda: paleta con transparencia, gris de 1 bit y 16 bits por canal', () => {
  const [x, y] = origen(1);
  const paleta = [trozo('PLTE', Buffer.from([255, 0, 0, 0, 255, 0])), trozo('tRNS', Buffer.from([255, 0]))];
  const p = leer(bandaCorreo(png(2, 1, 8, 3, [[0, 0, 1]], paleta))!);
  assert.deepEqual(p.pixel(x, y), [255, 0, 0]);
  assert.deepEqual(p.pixel(x + 1, y), TINTA);
  const g = leer(bandaCorreo(png(2, 1, 1, 0, [[0, 0b10000000]]))!);
  assert.deepEqual(g.pixel(x, y), [255, 255, 255]);
  assert.deepEqual(g.pixel(x + 1, y), [0, 0, 0]);
  const d = leer(bandaCorreo(png(1, 1, 16, 2, [[0, 255, 255, 0, 0, 255, 255]]))!);
  assert.deepEqual(d.pixel(x, y), [255, 0, 255]);
});

test('banda: un logotipo grande se reduce hasta caber', () => {
  const b = leer(bandaCorreo(png(1000, 100, 8, 0, Array.from({ length: 100 }, () => [0, ...Array<number>(1000).fill(255)])))!);
  const [x, y] = origen(32);
  assert.deepEqual(b.pixel(x, y), [255, 255, 255]);
  assert.deepEqual(b.pixel(x + 319, y + 31), [255, 255, 255]);
  assert.deepEqual(b.pixel(x + 320, y), TINTA);
  assert.deepEqual(b.pixel(x, y - 1), TINTA);
});

test('banda: dañado, entrelazado o enorme: null, sin lanzar', () => {
  assert.equal(bandaCorreo(Buffer.from('GIF89a')), null);
  assert.equal(bandaCorreo(LOGO.subarray(0, 200)), null);
  assert.equal(bandaCorreo(png(1, 1, 8, 0, [[0, 255]], [], 1)), null);
  assert.equal(bandaCorreo(png(4000, 4000, 8, 0, [[0]])), null);
});

test('banda: en el correo no queda ningún texto encima de la imagen de cabecera', () => {
  const contenido = { preencabezado: '', etiqueta: 'Acceso', titulo: 'Título', parrafos: ['Texto'], pie: [] };
  const { html, attachments } = componerCorreoMarca(contenido, resolverMarcaCorreo('', null));
  const celda = /<td[^>]*><img src="cid:[^>]*>(.*?)<\/td>/.exec(html);
  assert.equal(celda?.[1], '');
  assert.ok(html.indexOf('>Acceso</p><h1') > celda!.index);
  assert.equal(attachments[0]!.content[25], 2, 'RGB, sin canal alfa');
  // Un JPEG ya es opaco: va suelto.
  const jpeg = componerCorreoMarca(contenido, { nombre: 'Acme', logo: { datos: Buffer.from('x'), tipo: 'image/jpeg', ancho: 264, alto: 56 } });
  assert.ok(jpeg.html.includes('width="132" height="28" alt="Acme"'));
});
