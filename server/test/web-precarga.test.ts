// El panel adelanta el código de la vista de un enlace al señalarlo y solo repite las lecturas que
// pueden salir bien la segunda vez.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, reintentarLectura } from '../../web/src/lib/api';
import { rutaDelEnlace } from '../../web/src/lib/precarga';

const enlace = (href: string, mas: { target?: string; download?: boolean } = {}) => ({
  href,
  target: mas.target ?? '',
  hasAttribute: (n: string) => n === 'download' && !!mas.download,
});

test('solo adelanta la vista de un enlace que se abre en este panel', () => {
  const o = 'https://correo.test';
  assert.equal(rutaDelEnlace(enlace(`${o}/buzones?orden=-fecha#x`), o), '/buzones');
  assert.equal(rutaDelEnlace(enlace('https://otra.test/buzones'), o), null);
  assert.equal(rutaDelEnlace(enlace(`${o}/buzones`, { target: '_blank' }), o), null);
  assert.equal(rutaDelEnlace(enlace(`${o}/a.zip`, { download: true }), o), null);
  assert.equal(rutaDelEnlace(enlace('mailto:a@b.test'), o), null);
});

test('una lectura se repite una vez si falla la conexión o el servidor; nunca con un 4xx', () => {
  assert.equal(reintentarLectura(0, new Error('sin conexión')), true);
  assert.equal(reintentarLectura(0, new ApiError(503, 'x', 'x')), true);
  assert.equal(reintentarLectura(1, new ApiError(503, 'x', 'x')), false);
  for (const estado of [400, 403, 404, 429]) assert.equal(reintentarLectura(0, new ApiError(estado, 'x', 'x')), false);
});
