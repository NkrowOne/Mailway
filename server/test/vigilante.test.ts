import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { alertaAbierta, listAlerts } from '../src/modules/alerts';
import { getDomain } from '../src/modules/domains';
import { setInstanceSettings } from '../src/modules/settings';
import { checkWebmail, reviewDomainDns, reviewWhitelabelDomain } from '../src/modules/watchdog';
import { getClientDomain } from '../src/modules/whitelabel';
import { instalarDnsFalso } from './dns-falso';
import { adminContext, createClient, createDomain, marcarDnsActivo, type TestContext } from './helpers';

/*
 * Vigilante del webmail: una página de error no acredita que el webmail esté
 * en marcha. Solo una respuesta 2xx o una redirección (la del inicio de
 * sesión) lo hacen; un 404 o un 403 son la página de error de Traefik o de
 * otra aplicación servida en ese nombre.
 */

const WEBMAIL = 'https://webmail.mailway.test';

let ctx: TestContext;

before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ webmailUrl: WEBMAIL, publicIp: '203.0.113.10', mailHostname: 'mail.proveedor.test' });
});

function avisoWebmail() {
  return listAlerts({}).find((a) => a.type === 'webmail_down') ?? null;
}

test('el webmail solo está bien con HTTP 2xx o 3xx', async (t) => {
  const fetchFalso = t.mock.method(globalThis, 'fetch');
  const responder = (status: number) =>
    fetchFalso.mock.mockImplementation(async () => new Response(null, { status }));

  for (const status of [404, 403, 401, 500, 502, 503]) {
    responder(200);
    await checkWebmail();
    assert.equal(avisoWebmail(), null, 'con 200 no hay aviso abierto');
    responder(status);
    await checkWebmail();
    const aviso = avisoWebmail();
    assert.ok(aviso, `HTTP ${status} abre el aviso`);
    assert.match(aviso.message, new RegExp(`HTTP ${status}`));
  }

  for (const status of [200, 204, 301, 302, 303, 307]) {
    responder(status);
    await checkWebmail();
    assert.equal(avisoWebmail(), null, `HTTP ${status} es un webmail que atiende`);
  }

  fetchFalso.mock.mockImplementation(async () => {
    throw new Error('connect ECONNREFUSED');
  });
  await checkWebmail();
  assert.match(avisoWebmail()?.message ?? '', /No hay respuesta desde https:\/\/webmail\.mailway\.test/);
});

test('el remedio del webmail caído vale en las dos instalaciones y desde cualquier carpeta', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 502 }));
  await checkWebmail();
  const aviso = avisoWebmail();
  assert.ok(aviso);
  // docker-compose.mail.yml exige la red de Skyway: en la instalación autónoma
  // fallaba, y la ruta relativa dependía de la carpeta actual.
  assert.doesNotMatch(aviso.remedy, /docker-compose\.mail\.yml/);
  assert.match(aviso.remedy, /docker logs mailway-webmail/);
  assert.match(aviso.remedy, /en la carpeta de Mailway/);
  assert.match(aviso.remedy, /deploy\/instalar\.sh --comprobar/);
  assert.match(aviso.remedy, /deploy\/instalar\.sh --actualizar/);
});

test('los nombres de un cliente suspendido no abren avisos, y al reactivarlo el dominio vuelve a avisar', async (t) => {
  const { clientId } = await createClient(ctx, { name: 'Se marcha' });
  const { domainId } = await createDomain(ctx, clientId, 'se-marcha.test');
  marcarDnsActivo(domainId);
  db.prepare(
    `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
     VALUES ('cdm_marcha', ?, 'webmail.se-marcha.test', 'webmail', 'active', 1, 1)`,
  ).run(clientId);
  const suspender = async (suspended: boolean) => {
    const r = await ctx.app.inject({ method: 'PATCH', url: `/api/clients/${clientId}`, headers: { cookie: ctx.adminCookie }, payload: { suspended } });
    assert.equal(r.statusCode, 200, r.body);
  };
  const correo = `domain_dns:${domainId}`;
  const webmail = 'whitelabel:cdm_marcha';
  const medir = async () => {
    await reviewDomainDns(getDomain(domainId));
    await reviewWhitelabelDomain(getClientDomain('cdm_marcha'));
  };

  // Su DNS ya apunta a otro proveedor.
  const otro = [{ priority: 10, exchange: 'mx.otro-proveedor.test' }];
  instalarDnsFalso(t, { mx: { 'se-marcha.test': otro }, a: { 'webmail.se-marcha.test': ['198.51.100.9'] } });

  // El webmail tiene un margen: no se da por caído en la primera medición.
  for (let i = 0; i < 3; i++) await medir();
  assert.equal(alertaAbierta(correo), true, 'activo: el dominio avisa');
  assert.equal(alertaAbierta(webmail), true, 'activo: el webmail avisa');

  await suspender(true);
  await medir();
  assert.equal(alertaAbierta(correo), false, 'suspendido: se cierra');
  assert.equal(alertaAbierta(webmail), false, 'suspendido: se cierra');
  await medir();
  assert.equal(alertaAbierta(correo), false, 'suspendido: no se abre otra');

  await suspender(false);
  await medir();
  assert.equal(alertaAbierta(correo), true, 'reactivado: vuelve a avisar');
});
