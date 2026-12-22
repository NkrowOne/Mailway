import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { config } from '../src/config';
import { paginaConSesion } from '../src/core/sesioninicial';
import { markSetupComplete } from '../src/modules/settings';
import { adminContext, createClient, type TestContext } from './helpers';

/*
 * La página del panel lleva dentro la sesión de quien la pide, para que la
 * primera vista no espere a preguntarla (`core/sesioninicial.ts`).
 */

const INDICE = '<!doctype html><html><head><title>Panel</title></head><body><div id="root"></div></body></html>';
const BLOQUE = /<script type="application\/json" id="sesion-inicial">(.*?)<\/script>/;
let app: FastifyInstance;
let ctx: TestContext;

before(async () => {
  const web = fs.mkdtempSync(path.join(config.dataDir, 'web-sesion-'));
  fs.writeFileSync(path.join(web, 'index.html'), INDICE);
  ctx = await adminContext();
  // Con la puesta en marcha terminada, el estado completo solo lo ve la administración.
  markSetupComplete();
  app = await buildApp({ logger: false, serveWeb: true, webDist: web });
});

after(async () => {
  await app.close();
});

const json = async (url: string, cookie: string) => (await app.inject({ url, headers: { cookie } })).json();

test('con sesión lleva lo mismo que /api/setup/status y /api/auth/me, sin guardarse ni comprimirse', async () => {
  const cliente = await createClient(ctx, { name: 'Cliente de la página', withUser: true });
  for (const cookie of [ctx.adminCookie, cliente.userCookie!]) {
    const esperado = { setup: await json('/api/setup/status', cookie), me: await json('/api/auth/me', cookie) };
    for (const url of ['/', '/?x=1', '/buzones', '/clientes/cli_1/buzones']) {
      const r = await app.inject({ url, headers: { cookie, 'accept-encoding': 'br, gzip' } });
      assert.equal(r.statusCode, 200, url);
      assert.match(String(r.headers['content-type']), /^text\/html/, url);
      assert.equal(r.headers['cache-control'], 'no-store', url);
      assert.equal(r.headers['content-encoding'], undefined, url);
      assert.deepEqual(JSON.parse(BLOQUE.exec(r.body)?.[1] ?? 'null'), esperado, url);
      assert.equal(r.body.replace(BLOQUE, ''), INDICE, url);
      assert.ok(!r.body.includes(cookie.split('=')[1]!), `${url}: sin la sesión`);
    }
  }
  // Al cliente no le llega lo que solo ve la administración.
  const deCliente = await app.inject({ url: '/', headers: { cookie: cliente.userCookie! } });
  assert.ok(!deCliente.body.includes('publicIp') && !deCliente.body.includes('engineDefaults'));
});

test('sin sesión, con una que no vale o con un token sale la página de siempre', async () => {
  const nombre = ctx.adminCookie.split('=')[0]!;
  for (const headers of [{}, { cookie: `${nombre}=otra` }, { authorization: 'Bearer mwt_falso', cookie: ctx.adminCookie }]) {
    for (const url of ['/', '/buzones']) {
      const r = await app.inject({ url, headers });
      assert.equal(r.statusCode, 200, url);
      assert.equal(r.body, INDICE, url);
    }
  }
});

test('el portal del titular y los enlaces de un solo uso no la llevan', async () => {
  for (const url of ['/mi-buzon', '/mi-buzon/correo-web', '/conectar/abc', '/bienvenida/abc', '/restablecer/abc', '/acceso', '/acceso/abc']) {
    const r = await app.inject({ url, headers: { cookie: ctx.adminCookie } });
    assert.equal(r.body, INDICE, url);
  }
});

test('un nombre no puede cerrar el bloque ni alterar la página', () => {
  const datos = { me: { user: { id: 'u', name: "</script><script>alert(1)</script> $& $'" } } };
  const pagina = paginaConSesion(INDICE, datos);
  assert.ok(!pagina.includes('<script>alert'));
  assert.deepEqual(JSON.parse(BLOQUE.exec(pagina)![1]!), datos);
  assert.equal(paginaConSesion('sin cabecera', datos), 'sin cabecera');
});
