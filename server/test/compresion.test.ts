import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { config } from '../src/config';

/*
 * Compresión del panel: el texto (HTML, JS, JSON…) sale comprimido si el
 * cliente lo acepta; lo pequeño, lo binario y lo que pide un cliente sin
 * compresión salen tal cual.
 */

const JS = `console.log(${JSON.stringify('x'.repeat(4000))});\n`;
const INDICE = `<!doctype html><title>Panel</title>${'<p>Mailway</p>'.repeat(200)}`;
let app: FastifyInstance;

before(async () => {
  const web = fs.mkdtempSync(path.join(config.dataDir, 'web-compresion-'));
  fs.mkdirSync(path.join(web, 'assets'));
  fs.writeFileSync(path.join(web, 'index.html'), INDICE);
  fs.writeFileSync(path.join(web, 'assets', 'app-1234.js'), JS);
  fs.writeFileSync(path.join(web, 'foto.png'), Buffer.alloc(4000, 7));
  app = await buildApp({ logger: false, serveWeb: true, webDist: web });
});

after(async () => {
  await app.close();
});

test('el JS y el HTML del panel salen con brotli y se descomprimen igual', async () => {
  const js = await app.inject({ url: '/assets/app-1234.js', headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(js.headers['content-encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(js.rawPayload).toString(), JS);
  const html = await app.inject({ url: '/', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(html.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(html.rawPayload).toString(), INDICE);
});

test('sin accept-encoding, pequeño o de otro tipo sale sin comprimir', async () => {
  const sin = await app.inject({ url: '/assets/app-1234.js' });
  assert.equal(sin.headers['content-encoding'], undefined);
  assert.equal(sin.body, JS);
  // Una respuesta JSON pequeña (los ficheros se sirven en flujo y no se mide su tamaño).
  const pequeno = await app.inject({ url: '/api/no-existe', headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(pequeno.statusCode, 404);
  assert.equal(pequeno.headers['content-encoding'], undefined);
  const bin = await app.inject({ url: '/foto.png', headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(bin.headers['content-encoding'], undefined);
});
