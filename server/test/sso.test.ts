import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { db } from '../src/core/db';
import { opcionesRegistro, urlSinSecretos } from '../src/core/registro';
import { MAX_SSO_POR_HORA, SSO_VIDA_MS } from '../src/modules/sso';
import { adminContext, cookieFrom, createClient, type TestContext } from './helpers';

/*
 * Acceso de un solo uso al panel de un cliente (§5 del contrato con Skyway):
 * la administración (o Skyway con su token) pide un acceso para un correo, y
 * el navegador lo canjea una sola vez en /acceso/<token>.
 */

let ctx: TestContext;
let tokenAdmin: string;

before(async () => {
  ctx = await adminContext();
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/tokens',
    headers: { cookie: ctx.adminCookie },
    payload: { name: 'Skyway' },
  });
  assert.equal(res.statusCode, 200, res.body);
  tokenAdmin = (res.json() as { token: string }).token;
});

let ipSeq = 0;
const nuevaIp = () => `10.88.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

function emitir(clientId: string, payload: Record<string, unknown>, headers: Record<string, string> = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/integrations/clients/${clientId}/sso`,
    headers: Object.keys(headers).length ? headers : { authorization: `Bearer ${tokenAdmin}` },
    payload,
  });
}

function canjear(token: string, ip = nuevaIp()) {
  return ctx.app.inject({ method: 'POST', url: `/api/sso/${token}/redeem`, payload: {}, remoteAddress: ip });
}

function tokenDe(url: string): string {
  const match = /\/acceso\/([A-Za-z0-9_-]+)$/.exec(url);
  assert.ok(match, `la URL debe acabar en /acceso/<token>: ${url}`);
  return match[1]!;
}

test('sso: crea el usuario, emite el acceso y el canje abre la sesión del panel', async () => {
  const { clientId } = await createClient(ctx, { name: 'SSO Uno' });
  const res = await emitir(clientId, { email: 'Ana@SSO-uno.test', name: 'Ana Pérez' });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  const datos = res.json() as { url: string; expiresAt: number; user: { id: string; email: string; created: boolean } };
  assert.equal(datos.user.email, 'ana@sso-uno.test');
  assert.equal(datos.user.created, true);
  assert.ok(datos.expiresAt > Date.now() && datos.expiresAt <= Date.now() + SSO_VIDA_MS);
  const token = tokenDe(datos.url);
  assert.equal(Buffer.from(token, 'base64url').length, 32);

  // En la base solo el hash; en la Actividad, ni el token ni la contraseña.
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS c FROM sso_accesos WHERE token_hash = ?').get(token) as { c: number }).c,
    0,
  );
  const usuario = db.prepare('SELECT role, client_id, name FROM users WHERE id = ?').get(datos.user.id) as {
    role: string;
    client_id: string;
    name: string;
  };
  assert.deepEqual(usuario, { role: 'client', client_id: clientId, name: 'Ana Pérez' });
  const actividad = db
    .prepare(`SELECT action, detail, client_id FROM audit_log WHERE client_id = ? ORDER BY id`)
    .all(clientId) as { action: string; detail: string; client_id: string }[];
  const emision = actividad.find((a) => a.action === 'client.sso_issued');
  assert.ok(emision, 'la emisión queda en la Actividad del cliente');
  assert.ok(actividad.every((a) => !a.detail.includes(token)));
  assert.ok(actividad.some((a) => a.action === 'client.user_created'));

  // Repetir con el mismo correo no crea otro usuario.
  const otra = await emitir(clientId, { email: 'ana@sso-uno.test' });
  assert.equal(otra.statusCode, 200, otra.body);
  assert.equal((otra.json() as typeof datos).user.created, false);
  assert.equal((otra.json() as typeof datos).user.id, datos.user.id);

  const canje = await canjear(token);
  assert.equal(canje.statusCode, 200, canje.body);
  assert.deepEqual(canje.json(), { ok: true, redirect: '/' });
  assert.equal(canje.headers['cache-control'], 'no-store');
  const cookie = cookieFrom(canje);
  const yo = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
  assert.equal((yo.json() as { user: { email: string; clientId: string } }).user.email, 'ana@sso-uno.test');
  assert.equal((yo.json() as { user: { clientId: string } }).user.clientId, clientId);
  const login = db
    .prepare(`SELECT detail, client_id FROM audit_log WHERE action = 'auth.login' ORDER BY id DESC LIMIT 1`)
    .get() as { detail: string; client_id: string };
  assert.equal(login.client_id, clientId);
  assert.equal(JSON.parse(login.detail).via, 'sso');
  assert.ok(!login.detail.includes(token));

  // Un solo uso: el segundo canje recibe el mismo error que uno inexistente.
  const repetido = await canjear(token);
  assert.equal(repetido.statusCode, 404);
  assert.equal(repetido.json().code, 'sso_invalid');
  const inventado = await canjear('A'.repeat(43));
  assert.equal(inventado.statusCode, 404);
  assert.deepEqual(inventado.json(), repetido.json());
});

test('sso: dos canjes a la vez, solo uno abre sesión', async () => {
  const { clientId } = await createClient(ctx, { name: 'SSO Carrera' });
  const res = await emitir(clientId, { email: 'carrera@sso.test' });
  const token = tokenDe(res.json().url);
  const [a, b] = await Promise.all([canjear(token), canjear(token)]);
  const codigos = [a.statusCode, b.statusCode].sort();
  assert.deepEqual(codigos, [200, 404]);
});

test('sso: el acceso caduca a los 120 segundos', async () => {
  const { clientId } = await createClient(ctx, { name: 'SSO Caducado' });
  const res = await emitir(clientId, { email: 'caducado@sso.test' });
  const token = tokenDe(res.json().url);
  db.prepare('UPDATE sso_accesos SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1, res.json().user.id);
  const canje = await canjear(token);
  assert.equal(canje.statusCode, 404);
  assert.equal(canje.json().code, 'sso_invalid');
  assert.equal(canje.headers['set-cookie'], undefined);
});

test('sso: nunca con el correo de la administración ni con el de otro cliente', async () => {
  const a = await createClient(ctx, { name: 'SSO A', withUser: true });
  const b = await createClient(ctx, { name: 'SSO B' });

  const admin = await emitir(b.clientId, { email: 'ADMIN@mailway.test' });
  assert.equal(admin.statusCode, 409, admin.body);
  assert.equal(admin.json().code, 'email_in_use');

  const deOtro = await emitir(b.clientId, { email: a.userEmail!.toUpperCase() });
  assert.equal(deOtro.statusCode, 409, deOtro.body);
  assert.equal(deOtro.json().code, 'email_in_use');
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM sso_accesos WHERE client_id = ?').get(b.clientId) as { c: number }).c, 0);

  // Y un cliente que no existe: 404.
  const inexistente = await emitir('cli_no_existe', { email: 'x@sso.test' });
  assert.equal(inexistente.statusCode, 404);
});

test('sso: usuario deshabilitado al emitir y al canjear', async () => {
  const { clientId } = await createClient(ctx, { name: 'SSO Deshabilitado' });
  const res = await emitir(clientId, { email: 'baja@sso.test' });
  const token = tokenDe(res.json().url);
  db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(res.json().user.id);

  const canje = await canjear(token);
  assert.equal(canje.statusCode, 404);
  assert.equal(canje.json().code, 'sso_invalid');

  const otra = await emitir(clientId, { email: 'baja@sso.test' });
  assert.equal(otra.statusCode, 409);
  assert.equal(otra.json().code, 'user_disabled');
});

test('sso: como mucho 30 accesos por usuario y hora', async () => {
  const { clientId } = await createClient(ctx, { name: 'SSO Tope' });
  for (let i = 0; i < MAX_SSO_POR_HORA; i += 1) {
    const res = await emitir(clientId, { email: 'tope@sso.test' });
    assert.equal(res.statusCode, 200, res.body);
  }
  const pasado = await emitir(clientId, { email: 'tope@sso.test' });
  assert.equal(pasado.statusCode, 429);
  assert.equal(pasado.json().code, 'rate_limited');
  // Otro usuario del mismo cliente tiene su propio tope.
  assert.equal((await emitir(clientId, { email: 'otro-tope@sso.test' })).statusCode, 200);
});

test('sso: un usuario de cliente no puede emitir accesos, ni para su propio cliente', async () => {
  const { clientId, userCookie, userEmail } = await createClient(ctx, { name: 'SSO Cliente', withUser: true });
  const res = await emitir(clientId, { email: userEmail! }, { cookie: userCookie! });
  assert.equal(res.statusCode, 403);
  const sinNada = await ctx.app.inject({
    method: 'POST',
    url: `/api/integrations/clients/${clientId}/sso`,
    payload: { email: userEmail },
  });
  assert.equal(sinNada.statusCode, 401);
});

test('sso: el canje pasa por la protección CSRF y la información lo anuncia', async () => {
  const { clientId } = await createClient(ctx, { name: 'SSO CSRF' });
  const res = await emitir(clientId, { email: 'csrf@sso.test' });
  const token = tokenDe(res.json().url);
  const ajeno = await ctx.app.inject({
    method: 'POST',
    url: `/api/sso/${token}/redeem`,
    headers: { 'sec-fetch-site': 'cross-site' },
    payload: {},
  });
  assert.equal(ajeno.statusCode, 403);
  assert.equal(ajeno.json().code, 'cross_site_request');
  // El rechazo no lo ha gastado.
  assert.equal((await canjear(token)).statusCode, 200);

  const info = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/info',
    headers: { authorization: `Bearer ${tokenAdmin}` },
  });
  assert.equal(info.json().features.sso, true);
});

test('sso: el token no llega a los registros de peticiones', async () => {
  assert.equal(urlSinSecretos('/api/sso/abcDEF_-123/redeem'), '/api/sso/[oculto]/redeem');
  assert.equal(urlSinSecretos('/acceso/abcDEF_-123'), '/acceso/[oculto]');
  assert.equal(urlSinSecretos('/api/invite/abc/accept'), '/api/invite/[oculto]/accept');
  assert.equal(urlSinSecretos('/api/clients/cli_1'), '/api/clients/cli_1');

  const lineas: string[] = [];
  const stream = new Writable({
    write(trozo, _codificacion, listo) {
      lineas.push(String(trozo));
      listo();
    },
  });
  const app = Fastify({ logger: opcionesRegistro('info', stream) });
  app.post('/api/sso/:token/redeem', async () => ({ ok: true }));
  const token = 'Zx'.repeat(21) + 'Q';
  await app.inject({ method: 'POST', url: `/api/sso/${token}/redeem`, payload: {} });
  await app.close();
  const registro = lineas.join('');
  assert.ok(registro.includes('/api/sso/[oculto]/redeem'), registro);
  assert.ok(!registro.includes(token));
});
