// Cada vista del panel adelanta la descarga de su código (web/src/App.tsx, PRECARGAS). Sin eso
// espera un viaje más al servidor antes de pedir sus datos. Aquí se comprueba que ninguna falta,
// que cada dirección adelanta la suya y que el portal del titular no baja el panel.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const app = readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
const perezosas = new Map([...app.matchAll(/const (\w+) = lazy\(\(\) => import\('([^']+)'\)\)/g)].map((x) => [x[1], x[2]]));
const marco = app.slice(app.indexOf('<AppShell user'));
const rutas = [...marco.matchAll(/<Route path="(\/[^"]*)" element=\{<(\w+)/g)]
  .filter((x) => x[1] !== '/' && x[2] !== 'Navigate')
  .map((x) => ({ ruta: x[1]!, modulo: perezosas.get(x[2]!) }));
const precargas = [...app.matchAll(/^ {2}\[\/(.+)\/, \(\) => import\('([^']+)'\)\],$/gm)].map((x) => ({ patron: new RegExp(x[1]!), modulo: x[2] }));
const precargaDe = (direccion: string) => precargas.find((p) => p.patron.test(direccion))?.modulo;

test('cada vista del panel adelanta su propio código', () => {
  assert.ok(rutas.length > 15, `solo se han leído ${rutas.length} rutas`);
  for (const { ruta, modulo } of rutas) {
    assert.ok(modulo, `sin módulo para ${ruta}`);
    assert.equal(precargaDe(ruta.replace(/:\w+/g, 'abc_123').replace('/*', '')), modulo, ruta);
  }
});

test('el portal del titular, los enlaces y el acceso no bajan el panel', () => {
  for (const direccion of ['/conectar/abc', '/mi-buzon', '/bienvenida/abc', '/restablecer/abc', '/acceso', '/login', '/setup']) {
    assert.equal(precargaDe(direccion), undefined, direccion);
  }
});
