// Una sola escala para lo que se rellena y lo que se pulsa (web/src/medidas.css), la misma que en la web
// de Nubimio y en Skyway. Falla si una pantalla pone un alto propio a una casilla o a un botón.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../web/src');
const ficheros = readdirSync(WEB, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
const ALTO = /(?<![\w-])(?:[\w-]+:)*!?(?:min-)?h-(?:7|8|9|10|11|12|\[[\d.]+(?:px|rem)\])(?![\w-])/;

test('ninguna casilla ni botón del kit pone un alto propio', () => {
  const fallos: string[] = [];
  for (const f of ficheros) {
    const codigo = readFileSync(path.join(WEB, f), 'utf8');
    const piezas = [
      ...codigo.matchAll(/<(?:Button|Input|Select)\b(?:=>|[^>])*>/g),
      ...codigo.matchAll(/(?:estiloBoton|claseEnlaceBoton)\([^)]*\)/g),
      // Las clases de una casilla escrita a mano: las que llevan la letra de los campos.
      ...codigo.matchAll(/["'`][^"'`]*\btext-campo\b[^"'`]*["'`]/g),
    ];
    for (const [pieza] of piezas) {
      const alto = pieza.match(ALTO);
      if (alto) fallos.push(`${f}: ${alto[0]} en ${pieza.slice(0, 80)}`);
    }
  }
  assert.ok(ficheros.length > 50);
  assert.deepEqual(fallos, []);
});

test('las medidas son las de la web de Nubimio y las de Skyway', () => {
  const [dedo, raton] = readFileSync(path.join(WEB, 'medidas.css'), 'utf8').split('@media');
  for (const m of ['--tactil: 2.75rem;', '--letra-campo: 1rem;', '--relleno-campo: 0.875rem;', '--radio-campo: 0.625rem;', '--radio-ficha: 0.75rem;', 'font-size: clamp(100%, 55% + 0.375vw, 115%);', '--alto-fila: 3rem;']) assert.ok(dedo!.includes(m), m);
  for (const m of ['--tactil: 2.5rem;', '--letra-campo: 0.9375rem;', '--alto-mini: 2rem;']) assert.ok(raton!.includes(m), m);
});

test('todo mide en rem: una clase en píxeles no crecería con la pantalla', () => {
  const PX = /(?<![\w-])(?:text|leading|h|w|min-h|min-w|max-h|max-w|p|px|py|pl|pr|pt|pb|m|mx|my|ml|mr|mt|mb|gap|gap-x|gap-y|size|grid-cols|top|left|right|bottom)-\[[^\]]*(?<![\d.])(?:[4-9]|\d{2,})(?:\.\d+)?px[^\]]*\]/g;
  assert.deepEqual(ficheros.flatMap((f) => (readFileSync(path.join(WEB, f), 'utf8').match(PX) ?? []).map((c) => `${f}: ${c}`)), []);
});
