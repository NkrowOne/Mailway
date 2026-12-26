/**
 * Cabecera de los correos en una imagen opaca y logotipo del pie: Gmail en modo oscuro invierte
 * los fondos pero no las imágenes, y un logotipo blanco transparente dejaba de
 * leerse. La cabecera no puede depender del color que ponga el programa.
 */
import zlib from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALTO_CABECERA, ANCHO_CABECERA, CID_CABECERA, CID_LOGO_PIE, dibujoDeTipo, piezasCorreo } from '../src/core/bandacorreo';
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

const piezas = (logo: Buffer, tipo = 'Factura', nombre = 'Nubimio') => piezasCorreo(logo, nombre, tipo);
const imagen = (logo: Buffer, cid: string, tipo?: string, nombre?: string) => leer(piezas(logo, tipo, nombre)!.imagenes.find((i) => i.cid === cid)!.content);
const cabecera = (logo: Buffer, tipo?: string, nombre?: string) => imagen(logo, CID_CABECERA, tipo, nombre);
/** Dónde empieza el logotipo en la cabecera, en píxeles de la imagen. */
const BORDE = 80;
/** Cuántos píxeles de una zona cumplen algo. */
function contar(im: ReturnType<typeof leer>, [x0, y0, x1, y1]: [number, number, number, number], si: (p: number[]) => boolean): number {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (si(im.pixel(x, y))) n++;
  return n;
}
const esCian = (p: number[]) => p[0]! < 40 && p[1]! > 150 && p[2]! > 180;

test('cabecera de los correos: una imagen sin canal alfa, con la tinta dentro, el logotipo en blanco y el dibujo con un solo cursor', () => {
  const b = cabecera(LOGO);
  assert.deepEqual([b.ancho, b.alto, b.color], [2 * ANCHO_CABECERA, 2 * ALTO_CABECERA, 2]);
  for (const [x, y] of [[0, 0], [0, b.alto - 1]] as const) assert.deepEqual(b.pixel(x, y), TINTA);
  const izquierda: [number, number, number, number] = [0, 0, 480, b.alto];
  const derecha: [number, number, number, number] = [480, 0, b.ancho, b.alto];
  assert.ok(contar(b, izquierda, (p) => p.every((v) => v > 250)) > 1000);
  assert.ok(contar(b, izquierda, esCian) > 50);
  assert.ok(contar(b, derecha, esCian) > 50);
  // Bulwark impone `height:auto`: con sus medidas de verdad, la imagen se encoge entera y no se deforma.
  const { cabecera: html } = piezas(LOGO)!;
  assert.ok(html.includes(`width="${ANCHO_CABECERA}" height="${ALTO_CABECERA}" alt="Nubimio · Factura"`));
  assert.ok(html.includes('width:100%;max-width:600px;height:auto;'));
  assert.ok(html.includes('background-image:linear-gradient(#131928,#131928);'));
});

test('cabecera de los correos: el tipo de comunicación va pintado y como texto alternativo; si no cabe o no hay letra, solo en el texto', () => {
  const zona: [number, number, number, number] = [BORDE, 200, 480, 2 * ALTO_CABECERA];
  const clara = (p: number[]) => p[0]! > 120;
  assert.ok(contar(cabecera(LOGO), zona, clara) > 200);
  for (const tipo of ['Un tipo de comunicación demasiado largo', 'Счёт']) {
    assert.equal(contar(cabecera(LOGO, tipo), zona, clara), 0);
    assert.ok(piezas(LOGO, tipo)!.cabecera.includes(`alt="Nubimio · ${tipo}"`));
  }
  assert.ok(piezas(LOGO, 'Factura', '"><b>')!.cabecera.includes('alt="&quot;&gt;&lt;b&gt; · Factura"'));
});

test('cabecera de los correos: cada tipo tiene su dibujo; uno desconocido, la carta', () => {
  assert.deepEqual(['Factura', ' pago ', 'Renovación', 'Acceso al panel', 'Dominio', 'Aviso interno', 'Otro'].map(dibujoDeTipo), ['pago', 'pago', 'calendario', 'acceso', 'dominio', 'panel', 'correo']);
  const de = (tipo: string) => piezas(LOGO, tipo)!.imagenes[0]!.content;
  assert.equal(de('Factura').equals(de('Renovación')), false);
  // Componerla tarda: la segunda vez sale la misma.
  assert.equal(de('Factura'), de('Factura'));
});

test('cabecera de los correos: con otra marca, el dibujo va sin el cian de Nubimio', () => {
  const blanco = png(2, 1, 8, 6, [[0, 255, 255, 255, 255, 255, 255, 255, 0]]);
  for (const tipo of ['Factura', 'Dominio', 'Aviso interno']) {
    assert.equal(contar(cabecera(blanco, tipo, 'Acme'), [0, 0, 2 * ANCHO_CABECERA, 2 * ALTO_CABECERA], esCian), 0);
  }
});

test('cabecera de los correos: logotipo del pie: transparente y en un tono que se lee sobre blanco y sobre el fondo oscuro de Gmail', () => {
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
  assert.equal(piezas(png(2, 1, 8, 0, [[0, 255, 255]]))!.logoPie, null);
});

/** Un logotipo de dos zonas, ampliado: su primer píxel a la izquierda y el último a la derecha. */
const extremos = (logo: Buffer) => {
  const c = cabecera(logo);
  return [c.pixel(BORDE, BORDE), c.pixel(BORDE + 299, BORDE)];
};

test('cabecera de los correos: mezcla la transparencia con la tinta y entiende los filtros', () => {
  const logo = png(8, 2, 8, 6, [
    [1, 255, 255, 255, 255, ...Array<number>(24).fill(0), 0, 0, 0, 1],
    [2, ...Array<number>(32).fill(0)],
  ]);
  // Último píxel: 255 + 1 da alfa 0, así que no está. La segunda fila repite la primera.
  const c = cabecera(logo);
  assert.deepEqual(c.pixel(BORDE, BORDE), [255, 255, 255]);
  assert.deepEqual(c.pixel(BORDE, BORDE + 80), [255, 255, 255]);
  assert.deepEqual(c.pixel(BORDE, BORDE - 1), TINTA);
  assert.deepEqual(c.pixel(BORDE - 1, BORDE), TINTA);
});

test('cabecera de los correos: paleta con transparencia, gris de 1 bit y 16 bits por canal', () => {
  const paleta = [trozo('PLTE', Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255])), trozo('tRNS', Buffer.from([255, 0, 255]))];
  const indices = [0, ...Array<number>(6).fill(1), 2];
  assert.deepEqual(extremos(png(8, 1, 8, 3, [[0, ...indices]], paleta)), [[255, 0, 0], [0, 0, 255]]);
  assert.deepEqual(cabecera(png(8, 1, 8, 3, [[0, ...indices]], paleta)).pixel(BORDE + 150, BORDE), TINTA);
  assert.deepEqual(extremos(png(8, 1, 1, 0, [[0, 0b11110000]])), [[255, 255, 255], [0, 0, 0]]);
  const morado = Array.from({ length: 8 }, () => [255, 255, 0, 0, 255, 255]).flat();
  assert.deepEqual(extremos(png(8, 1, 16, 2, [[0, ...morado]])), [[255, 0, 255], [255, 0, 255]]);
});

test('cabecera de los correos: el logotipo se encaja en su hueco: 150 px de ancho y 44 de alto como mucho, sin sus bordes transparentes', () => {
  const lleno = (ancho: number, alto: number) => cabecera(png(ancho, alto, 8, 0, Array.from({ length: alto }, () => [0, ...Array<number>(ancho).fill(255)])));
  const ancho = lleno(1000, 100);
  assert.deepEqual([ancho.pixel(BORDE + 299, BORDE + 29), ancho.pixel(BORDE + 300, BORDE), ancho.pixel(BORDE, BORDE + 30)], [[255, 255, 255], TINTA, TINTA]);
  const cuadrado = lleno(400, 400);
  assert.deepEqual([cuadrado.pixel(BORDE + 87, BORDE + 87), cuadrado.pixel(BORDE + 88, BORDE), cuadrado.pixel(BORDE, BORDE + 88)], [[255, 255, 255], TINTA, TINTA]);
  const conMargen = Array.from({ length: 40 }, () => [0, ...Array.from({ length: 400 }, (_, x) => (x < 100 ? [0, 0, 0, 0] : [255, 255, 255, 255])).flat()]);
  assert.deepEqual(cabecera(png(400, 40, 8, 6, conMargen)).pixel(BORDE, BORDE), [255, 255, 255]);
});

test('cabecera de los correos: dañado, entrelazado o enorme: null, sin lanzar', () => {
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
  assert.equal(attachments.length, 2);
  assert.deepEqual(usadas(html), attachments.map((a) => a.cid).sort());
  // Solo firma con logotipo la marca del servicio; el cliente, con su nombre.
  assert.match(html, /Enviado por Acme\.<br>Ofrecido por <img src="cid:logo-pie@correo"[^>]* alt="Nubimio"/);
  const sinPie = componerCorreoMarca({ ...contenido, pie: ['Enviado por Acme.'] }, resolverMarcaCorreo('', null));
  assert.deepEqual(usadas(sinPie.html), sinPie.attachments.map((a) => a.cid).sort());
  assert.equal(sinPie.attachments.length, 1);
  // Un JPEG ya es opaco: va suelto, con el tipo de comunicación en texto.
  const jpeg = componerCorreoMarca(contenido, { nombre: 'Acme', logo: { datos: Buffer.from('x'), tipo: 'image/jpeg', ancho: 264, alto: 56 } });
  assert.ok(jpeg.html.includes('width="132" height="28" alt="Acme"'));
  assert.ok(jpeg.html.includes('>Acceso</td>'));
  assert.equal(jpeg.attachments.length, 1);
});
