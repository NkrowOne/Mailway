import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/*
 * Un correo, un dominio o un nombre de empresa sin espacios no puede salirse de su
 * tarjeta ni aplastar las demás columnas. Esto se vio a 390, 768 y 1024 px con datos
 * largos; aquí se vigilan las causas, que se leen en el código de la web.
 */
const SRC = path.join(__dirname, '../../web/src');

test('la hoja de estilos parte las palabras que no caben', () => {
  const css = readFileSync(path.join(SRC, 'styles.css'), 'utf8');
  const body = /\n  body \{([\s\S]*?)\n  \}/.exec(css)?.[1] ?? '';
  assert.match(body, /overflow-wrap: break-word;/);
});

test('las tablas con más de 400 px de columnas fijas solo se forman desde 1280 px', () => {
  // Entre 640 y 1280 px el menú lateral y las columnas dejan la primera con 15 px: un correo por letra.
  for (const f of ['pages/Buzones.tsx', 'components/conexiones/HojaTokens.tsx']) {
    const cabecera = /regla-cabecera hidden[^"]*/.exec(readFileSync(path.join(SRC, f), 'utf8'))?.[0] ?? '';
    assert.match(cabecera, / xl:flex$/, f);
  }
});
