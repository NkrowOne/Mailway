import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { config } from '../src/config';
import { CSP_PANEL } from '../src/core/cabeceras';

/* Cabeceras de seguridad del panel: en la web, en la API, en los errores, y sin pisar las de una ruta. */

let app: FastifyInstance;

before(async () => {
  const web = fs.mkdtempSync(path.join(config.dataDir, 'cab-'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><div id="root"></div>');
  app = await buildApp({ logger: false, serveWeb: true, webDist: web });
  // Una ruta con su propia política, como las fotos y la página de los formularios.
  app.get('/prueba-propia', async (_req, reply) => {
    reply.header('Content-Security-Policy', "default-src 'none'").header('Referrer-Policy', 'no-referrer');
    return 'ok';
  });
});

after(async () => {
  await app.close();
});

for (const [nombre, url, estado] of [
  ['la portada', '/', 200],
  ['una página del panel', '/buzones', 200],
  ['la API', '/api/health', 200],
  ['la API sin sesión', '/api/clients', 401],
  ['una ruta que no existe', '/api/no-existe', 404],
] as const) {
  test(`cabeceras de seguridad en ${nombre}`, async () => {
    const r = await app.inject({ method: 'GET', url });
    assert.equal(r.statusCode, estado, r.body);
    assert.equal(r.headers['content-security-policy'], CSP_PANEL);
    assert.match(CSP_PANEL, /frame-ancestors 'none'/);
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'same-origin');
    assert.equal(r.headers['strict-transport-security'], undefined, 'por HTTP no se fija HSTS');
  });
}

test('una ruta con su propia política la conserva', async () => {
  const r = await app.inject({ method: 'GET', url: '/prueba-propia' });
  assert.equal(r.headers['content-security-policy'], "default-src 'none'");
  assert.equal(r.headers['x-frame-options'], undefined);
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('HSTS solo sobre HTTPS y sin alcanzar a los subdominios', async () => {
  const r = await app.inject({ method: 'GET', url: '/', headers: { 'x-forwarded-proto': 'https' }, remoteAddress: '172.18.0.2' });
  assert.equal(r.headers['strict-transport-security'], 'max-age=15552000');
});
