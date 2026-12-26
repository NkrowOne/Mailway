/**
 * Cabecera de los correos en imágenes opacas y logotipo del pie: Gmail en modo oscuro invierte
 * los fondos pero no las imágenes, y un logotipo blanco transparente dejaba de
 * leerse. La cabecera no puede depender del color que ponga el programa.
 */
import zlib from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALTO_CABECERA, CID_FONDO, CID_LOGO, CID_LOGO_PIE, CID_TIPO, piezasCorreo } from '../src/core/bandacorreo';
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

/** Lector de lo que escribe `piezasCorreo`: 8 bits por canal, sin filtros. */
function leer(imagen: Buffer): { ancho: number; alto: number; color: number; pixel: (x: number, y: number) => number[] } {
  const largo = imagen.readUInt32BE(33);
  const datos = zlib.inflateSync(imagen.subarray(41, 41 + largo));
  const ancho = imagen.readUInt32BE(16);
  const color = imagen[25]!;
  const n = color === 6 ? 4 : 3;
  return {
    ancho,
    alto: imagen.readUInt32BE(20),
    color,
    pixel: (x, y) => [...datos.subarray(y * (ancho * n + 1) + 1 + x * n, y * (ancho * n + 1) + 1 + (x + 1) * n)],
  };
}

const piezas = (logo: Buffer, ancho = 132, tipo = 'Factura') => piezasCorreo(logo, ancho, 'Nubimio', tipo);
const imagen = (logo: Buffer, cid: string, ancho?: number, tipo?: string) => leer(piezas(logo, ancho, tipo)!.imagenes.find((i) => i.cid === cid)!.content);
/** El logotipo en la cabecera, pintado a un píxel por punto. */
const cabecera = (logo: Buffer) => imagen(logo, CID_LOGO, logo.readUInt32BE(16));

test('correo de marca: cabecera: imágenes sin canal alfa, con la tinta dentro y el logotipo en blanco', () => {
  const b = imagen(LOGO, CID_LOGO);
  assert.deepEqual([b.ancho, b.alto, b.color], [264, 2 * ALTO_CABECERA, 2]);
  for (const [x, y] of [[0, 0], [263, 159]] as const) assert.deepEqual(b.pixel(x, y), TINTA);
  let blancos = 0;
  let cian = 0;
  for (let y = 0; y < b.alto; y++) {
    for (let x = 0; x < b.ancho; x++) {
      const p = b.pixel(x, y);
      if (p.every((v) => v > 250)) blancos++;
      if (p[0]! < 40 && p[1]! > 150 && p[2]! > 180) cian++;
    }
  }
  assert.ok(blancos > 1000);
  assert.ok(cian > 50);
  const f = imagen(LOGO, CID_FONDO);
  assert.deepEqual([f.color, f.pixel(0, 0), f.pixel(1, 1)], [2, TINTA, TINTA]);
  // Bulwark impone `height:auto`: un relleno cuadrado daba un bloque de 600 px de alto.
  assert.deepEqual([f.ancho, f.alto], [1200, ALTO_CABECERA]);
  // Y `max-width:100%`: sin un máximo en px, la celda del logotipo se encogía a cero.
  assert.ok(piezas(LOGO)!.cabecera.includes('width:132px;max-width:132px;'));
  assert.ok(piezas(LOGO)!.cabecera.includes('background-image:linear-gradient(#131928,#131928);'));
});

test('correo de marca: el tipo de comunicación va pintado y como texto alternativo; si no cabe o no hay letra, fuera de la imagen', () => {
  const t = imagen(LOGO, CID_TIPO);
  assert.deepEqual([t.color, t.alto], [2, 3 * ALTO_CABECERA]);
  let claros = 0;
  for (let y = 0; y < t.alto; y++) for (let x = 0; x < t.ancho; x++) if (t.pixel(x, y)[0]! > 150) claros++;
  assert.ok(claros > 500);
  assert.ok(piezas(LOGO)!.cabecera.includes('alt="Factura"'));
  for (const tipo of ['Un tipo de comunicación demasiado largo', 'Счёт']) {
    const p = piezas(LOGO, 132, tipo)!;
    assert.equal(p.tipoEnCabecera, false);
    assert.ok(!p.cabecera.includes(CID_TIPO));
    assert.ok(!p.imagenes.map((i) => i.cid).includes(CID_TIPO));
  }
  assert.ok(piezasCorreo(LOGO, 132, '"><b>', 'Factura')!.cabecera.includes('alt="&quot;&gt;&lt;b&gt;"'));
});

test('correo de marca: logotipo del pie: transparente y en un tono que se lee sobre blanco y sobre el fondo oscuro de Gmail', () => {
  const p = imagen(LOGO, CID_LOGO_PIE);
  assert.equal(p.color, 6);
  const luz = (c: number[]) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  let transparentes = 0;
  let letra: number[] = [];
  for (let y = 0; y < p.alto; y++) {
    for (let x = 0; x < p.ancho; x++) {
      const c = p.pixel(x, y);
      if (c[3] === 0) transparentes++;
      else if (c[3] === 255 && c[0]! > 60) letra = c.slice(0, 3);
    }
  }
  assert.ok(transparentes > 500);
  assert.ok(1.05 / (luz(letra) + 0.05) > 3.5);
  assert.ok((luz(letra) + 0.05) / (luz([0x20, 0x21, 0x24]) + 0.05) > 3.5);
  // Un logotipo con su propio fondo no se puede separar: el pie lleva el nombre en texto.
  assert.equal(piezas(png(1, 1, 8, 0, [[0, 255]]))!.logoPie, null);
});

test('correo de marca: mezcla la transparencia con la tinta y entiende los filtros', () => {
  const b = cabecera(png(2, 2, 8, 6, [[1, 255, 255, 255, 255, 0, 0, 0, 1], [2, 0, 0, 0, 0, 0, 0, 0, 0]]));
  assert.deepEqual(b.pixel(0, 39), [255, 255, 255]);
  // Segundo píxel: 255 + 1 da alfa 0, así que es tinta. La segunda fila repite la primera.
  assert.deepEqual(b.pixel(1, 39), TINTA);
  assert.deepEqual(b.pixel(0, 40), [255, 255, 255]);
  assert.deepEqual(b.pixel(0, 38), TINTA);
});

test('correo de marca: paleta con transparencia, gris de 1 bit y 16 bits por canal', () => {
  const paleta = [trozo('PLTE', Buffer.from([255, 0, 0, 0, 255, 0])), trozo('tRNS', Buffer.from([255, 0]))];
  const p = cabecera(png(2, 1, 8, 3, [[0, 0, 1]], paleta));
  assert.deepEqual(p.pixel(0, 40), [255, 0, 0]);
  assert.deepEqual(p.pixel(1, 40), TINTA);
  const g = cabecera(png(2, 1, 1, 0, [[0, 0b10000000]]));
  assert.deepEqual(g.pixel(0, 40), [255, 255, 255]);
  assert.deepEqual(g.pixel(1, 40), [0, 0, 0]);
  assert.deepEqual(cabecera(png(1, 1, 16, 2, [[0, 255, 255, 0, 0, 255, 255]])).pixel(0, 40), [255, 0, 255]);
});

test('correo de marca: un logotipo grande se reduce a tres píxeles por punto', () => {
  const b = imagen(png(1000, 100, 8, 0, Array.from({ length: 100 }, () => [0, ...Array<number>(1000).fill(255)])), CID_LOGO, 100);
  assert.deepEqual([b.ancho, b.alto], [300, 240]);
  assert.deepEqual(b.pixel(299, 105), [255, 255, 255]);
  assert.deepEqual(b.pixel(0, 134), [255, 255, 255]);
  assert.deepEqual(b.pixel(0, 104), TINTA);
});

test('correo de marca: dañado, entrelazado o enorme: null, sin lanzar', () => {
  assert.equal(piezas(Buffer.from('GIF89a')), null);
  assert.equal(piezas(LOGO.subarray(0, 200)), null);
  assert.equal(piezas(png(1, 1, 8, 0, [[0, 255]], [], 1)), null);
  assert.equal(piezas(png(4000, 4000, 8, 0, [[0]])), null);
});

test('correo de marca: la cabecera no lleva texto y cada imagen que se usa va adjunta', () => {
  const contenido = { preencabezado: '', etiqueta: 'Acceso', titulo: 'Título', parrafos: ['Texto'], pie: ['Enviado por Acme.', 'Ofrecido por Nubimio.'] };
  const usadas = (html: string) => [...new Set([...html.matchAll(/cid:([^"]+)"/g)].map((m) => m[1]))].sort();
  const { html, attachments } = componerCorreoMarca(contenido, resolverMarcaCorreo('', null));
  const fila = html.slice(html.indexOf('<tr><td bgcolor'), html.indexOf('<h1'));
  assert.equal(fila.replace(/<[^>]+>/g, '').trim(), '');
  assert.equal(attachments.length, 4);
  assert.deepEqual(usadas(html), attachments.map((a) => a.cid).sort());
  // Solo firma con logotipo la marca del servicio; el cliente, con su nombre.
  assert.match(html, /Enviado por Acme\.<br>Ofrecido por <img src="cid:logo-pie@correo"[^>]* alt="Nubimio"/);
  const sinPie = componerCorreoMarca({ ...contenido, pie: ['Enviado por Acme.'] }, resolverMarcaCorreo('', null));
  assert.deepEqual(usadas(sinPie.html), sinPie.attachments.map((a) => a.cid).sort());
  assert.equal(sinPie.attachments.length, 3);
  // Un JPEG ya es opaco: va suelto, con el tipo de comunicación en texto.
  const jpeg = componerCorreoMarca(contenido, { nombre: 'Acme', logo: { datos: Buffer.from('x'), tipo: 'image/jpeg', ancho: 264, alto: 56 } });
  assert.ok(jpeg.html.includes('width="132" height="28" alt="Acme"'));
  assert.ok(jpeg.html.includes('>Acceso</td>'));
  assert.equal(jpeg.attachments.length, 1);
});
