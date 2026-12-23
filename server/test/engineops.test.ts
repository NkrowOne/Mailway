import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { encryptSecret } from '../src/core/crypto';
import { db, now } from '../src/core/db';
import { getEngine } from '../src/engine';
import { anotarSerieDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import { listAlerts } from '../src/modules/alerts';
import type { AcmeInput } from '../src/engine/types';
import { MAX_ACTIVE_APP_PASSWORDS } from '../src/modules/apppasswords';
import {
  checkEngineTls,
  evaluateTlsAlerts,
  MAX_CONTRASENAS_APLICACION_MOTOR,
  recommendedInput,
  trustedEngineNetworks,
  type EngineTlsStatus,
} from '../src/modules/engineops';
import { MAX_FORMULARIOS_POR_CLIENTE } from '../src/modules/forms';
import { deleteSetting, setInstanceSettings } from '../src/modules/settings';
import { AJUSTES_CORREO_WEB_POR_DEFECTO, guardarAjustesCorreoWeb } from '../src/modules/webmailmotor';
import { adminContext, createClient, type TestContext } from './helpers';

/*
 * Operaciones del servidor de correo contra el motor de demostración, que
 * guarda en memoria lo que se le aplica: así se comprueba qué le llega al
 * motor sin un Stalwart real ni red.
 */

const HOST = 'mail.mailway.test';
const CF_TOKEN = 'cf-token-de-prueba-que-no-debe-salir';

let ctx: TestContext;
let clientCookie = '';
let clientId = '';

before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ mailHostname: HOST });
  const client = await createClient(ctx, { withUser: true });
  clientCookie = client.userCookie!;
  clientId = client.clientId;
});

after(() => {
  mock.restoreAll();
});

function insertCloudflareAccount(id: string, owner: string | null): void {
  db.prepare(
    `INSERT INTO cloudflare_accounts (id, client_id, label, token_enc, token_hint, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, owner, `Cuenta ${id}`, encryptSecret(CF_TOKEN), CF_TOKEN.slice(-4), now());
}

/** Cloudflare simulado: solo la zona mailway.test es visible para el token. */
function mockCloudflare(visibleZone: string | null) {
  const calls: { url: string; authorization: string | null }[] = [];
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    calls.push({ url: url.href, authorization: headers.get('authorization') });
    const name = url.searchParams.get('name');
    const result = visibleZone && name === visibleZone ? [{ id: 'zona-1', name: visibleZone, status: 'active' }] : [];
    return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return calls;
}

test('las operaciones del motor son solo para administradores', async () => {
  const routes: { method: 'GET' | 'POST'; url: string; payload?: object }[] = [
    { method: 'GET', url: '/api/engine/status' },
    { method: 'POST', url: '/api/engine/recommended' },
    { method: 'POST', url: '/api/engine/acme', payload: { cloudflareAccountId: 'x', email: 'a@b.es' } },
    { method: 'POST', url: '/api/engine/reload-certificate' },
  ];
  for (const route of routes) {
    const anon = await ctx.app.inject({ method: route.method, url: route.url, payload: route.payload });
    assert.equal(anon.statusCode, 401, `${route.url} sin sesión`);
    const cliente = await ctx.app.inject({
      method: route.method,
      url: route.url,
      payload: route.payload,
      headers: { cookie: clientCookie },
    });
    assert.equal(cliente.statusCode, 403, `${route.url} con usuario de cliente`);
  }
});

test('aplicar los ajustes recomendados los escribe en el motor', async () => {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/engine/recommended',
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { applied: string[]; hostname: string; errors: string[]; restartRequired: string[] };
  assert.equal(body.hostname, HOST);
  assert.deepEqual(body.errors, []);
  assert.deepEqual(body.restartRequired, []);
  assert.ok(body.applied.includes('Red exenta del bloqueo automático: 10.203.53.0/24'), body.applied.join(' | '));

  const stored = await getEngine().getSettingsStatus({ trustedNetworks: ['10.203.53.0/24'] });
  assert.equal(stored.hostname, HOST);
  assert.equal(stored.forwardedHeaders, true);
  assert.deepEqual(stored.trustedNetworks, ['10.203.53.0/24']);

  const audited = db
    .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'engine.recommended_applied'")
    .get() as { c: number };
  assert.equal(audited.c, 1);
});

test('el rango exento se puede cambiar por entorno y descarta valores no válidos', () => {
  const previous = process.env.MAILWAY_ENGINE_TRUSTED_NETWORK;
  process.env.MAILWAY_ENGINE_TRUSTED_NETWORK = '10.9.8.0/24, no-es-una-red, fd00:5e::/64';
  try {
    assert.deepEqual(trustedEngineNetworks(), ['10.9.8.0/24', 'fd00:5e::/64']);
    assert.deepEqual(recommendedInput(HOST).trustedNetworks, ['10.9.8.0/24', 'fd00:5e::/64']);
    process.env.MAILWAY_ENGINE_TRUSTED_NETWORK = '';
    assert.deepEqual(recommendedInput(HOST).trustedNetworks, []);
  } finally {
    if (previous === undefined) delete process.env.MAILWAY_ENGINE_TRUSTED_NETWORK;
    else process.env.MAILWAY_ENGINE_TRUSTED_NETWORK = previous;
  }
});

test('el estado refleja lo aplicado y no mide TLS en demostración', async () => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/engine/status', headers: { cookie: ctx.adminCookie } });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as {
    engine: { kind: string; error: string | null };
    api: string | null;
    serie: string | null;
    engineName: string | null;
    hostname: Record<string, unknown>;
    recommendedApplied: boolean;
    tls: EngineTlsStatus;
    acme: { configured: boolean };
  };
  assert.equal(body.engine.kind, 'demo');
  assert.equal(body.engine.error, null);
  // La versión que se enseña: la API y la serie (0.16 y 1.x son la misma API).
  assert.equal(body.api, 'demo');
  assert.equal(body.serie, 'demo');
  assert.equal(body.engineName, 'Demostración');
  assert.deepEqual(body.hostname, {
    configured: HOST,
    expected: HOST,
    ok: true,
    running: HOST,
    runningOk: true,
    runningError: null,
  });
  assert.equal(body.recommendedApplied, true);
  assert.equal(body.tls.ok, false);
  assert.match(body.tls.error ?? '', /demostración/);
  assert.equal(body.acme.configured, false);
});

test('sin nombre del servidor, los ajustes recomendados se rechazan', async () => {
  setInstanceSettings({ mailHostname: '' });
  try {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/engine/recommended',
      headers: { cookie: ctx.adminCookie },
    });
    assert.equal(res.statusCode, 400);
    assert.equal((res.json() as { code: string }).code, 'mail_hostname_missing');
  } finally {
    setInstanceSettings({ mailHostname: HOST });
  }
});

test('el límite de contraseñas de aplicación del motor cubre las del panel, los formularios y claves de API', () => {
  assert.equal(recommendedInput(HOST).maxAppPasswords, MAX_CONTRASENAS_APLICACION_MOTOR);
  // 25 de dispositivos y Skyway + una por formulario (máximo por cliente) y
  // sitio de sobra para las claves de API que usan el mismo buzón.
  assert.ok(MAX_CONTRASENAS_APLICACION_MOTOR >= MAX_ACTIVE_APP_PASSWORDS + MAX_FORMULARIOS_POR_CLIENTE + 50);
});

test('el CORS del motor sigue a Bulwark: con Bulwark disponible, si los clientes nuevos nacen con él o alguno lo usa', () => {
  const original = { ...config.bulwark };
  try {
    config.bulwark.url = 'http://mailway-bulwark:3000';
    config.bulwark.adminPassword = 'clave';
    config.bulwark.backendUrl = 'http://mailway-bulwark-gw:8080';
    // Lo predeterminado: Roundcube para los nuevos y sin clientes que lo usen, cerrado.
    assert.equal(recommendedInput(HOST).permissiveCors, false, 'con Roundcube para los nuevos y sin clientes que lo usen, cerrado');
    guardarAjustesCorreoWeb({ ...AJUSTES_CORREO_WEB_POR_DEFECTO, paraNuevos: 'bulwark' });
    assert.equal(recommendedInput(HOST).permissiveCors, true, 'con Bulwark para los nuevos, el próximo cliente nace con él');
    guardarAjustesCorreoWeb({ ...AJUSTES_CORREO_WEB_POR_DEFECTO, paraNuevos: 'roundcube' });
    assert.equal(recommendedInput(HOST).permissiveCors, false);
    db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(clientId);
    assert.equal(recommendedInput(HOST).permissiveCors, true);
    // Quien lo aplica justo antes de guardar la elección lo fija a mano.
    assert.equal(recommendedInput(HOST, { permissiveCors: false }).permissiveCors, false);
    config.bulwark.backendUrl = '';
    assert.equal(recommendedInput(HOST).permissiveCors, false, 'sin Bulwark disponible no hace falta');
  } finally {
    Object.assign(config.bulwark, original);
    deleteSetting('correo_web_general');
    db.prepare(`UPDATE clients SET webmail_motor = 'roundcube' WHERE id = ?`).run(clientId);
  }
});

test('las comprobaciones nuevas del motor 0.16 tienen nombre legible', async () => {
  const { etiquetaComprobacion } = await import('../src/modules/engineops');
  assert.equal(etiquetaComprobacion('authBanExpiry'), 'Caducidad de los bloqueos automáticos de direcciones IP');
  assert.equal(etiquetaComprobacion('permissiveCors'), 'CORS del motor para Bulwark');
});

test('emitir el certificado con Cloudflare configura el ACME del motor', async () => {
  insertCloudflareAccount('cf-instancia', null);
  const calls = mockCloudflare('mailway.test');
  const engine = getEngine();
  const original = engine.configureAcme.bind(engine);
  const recibidos: AcmeInput[] = [];
  engine.configureAcme = async (input) => {
    recibidos.push(input);
    return original(input);
  };
  try {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/engine/acme',
      headers: { cookie: ctx.adminCookie },
      payload: { cloudflareAccountId: 'cf-instancia', email: 'postmaster@mailway.test' },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(!res.body.includes(CF_TOKEN), 'el token de Cloudflare no vuelve al navegador');
    const body = res.json() as { acme: { zone: string; provider: string } };
    assert.equal(body.acme.zone, 'mailway.test');
    assert.equal(body.acme.provider, 'cloudflare');

    // Se buscó la zona del más largo al más corto, con el token de la cuenta.
    assert.ok(calls.length >= 2);
    assert.ok(calls.every((c) => c.authorization === `Bearer ${CF_TOKEN}`));
    assert.match(calls[0]!.url, /name=mail\.mailway\.test/);
  } finally {
    mock.restoreAll();
    engine.configureAcme = original;
  }

  // Al motor le llega la operación completa, con el token para el reto DNS-01.
  assert.deepEqual(recibidos, [
    {
      directory: 'https://acme-v02.api.letsencrypt.org/directory',
      token: CF_TOKEN,
      contact: 'postmaster@mailway.test',
      hostname: HOST,
      zone: 'mailway.test',
    },
  ]);

  const audit = db
    .prepare("SELECT detail FROM audit_log WHERE action = 'engine.acme_configured'")
    .all() as { detail: string }[];
  assert.equal(audit.length, 1);
  assert.ok(!audit[0]!.detail.includes(CF_TOKEN), 'la auditoría no guarda el token');

  const status = await ctx.app.inject({ method: 'GET', url: '/api/engine/status', headers: { cookie: ctx.adminCookie } });
  assert.ok(!status.body.includes(CF_TOKEN));
  const acme = (status.json() as { acme: { configured: boolean; provider: string; accountId: string } }).acme;
  assert.equal(acme.configured, true);
  assert.equal(acme.provider, 'cloudflare');
  assert.equal(acme.accountId, 'cf-instancia');
});

test('el certificado de la plataforma no usa cuentas de clientes ni zonas ajenas', async () => {
  insertCloudflareAccount('cf-de-cliente', clientId);
  const deCliente = await ctx.app.inject({
    method: 'POST',
    url: '/api/engine/acme',
    headers: { cookie: ctx.adminCookie },
    payload: { cloudflareAccountId: 'cf-de-cliente', email: 'postmaster@mailway.test' },
  });
  assert.equal(deCliente.statusCode, 400);
  assert.equal((deCliente.json() as { code: string }).code, 'cloudflare_account_not_instance');

  const inexistente = await ctx.app.inject({
    method: 'POST',
    url: '/api/engine/acme',
    headers: { cookie: ctx.adminCookie },
    payload: { cloudflareAccountId: 'no-existe', email: 'postmaster@mailway.test' },
  });
  assert.equal(inexistente.statusCode, 404);

  insertCloudflareAccount('cf-otra-zona', null);
  mockCloudflare('otra-empresa.test');
  try {
    const sinZona = await ctx.app.inject({
      method: 'POST',
      url: '/api/engine/acme',
      headers: { cookie: ctx.adminCookie },
      payload: { cloudflareAccountId: 'cf-otra-zona', email: 'postmaster@mailway.test' },
    });
    assert.equal(sinZona.statusCode, 400);
    assert.equal((sinZona.json() as { code: string }).code, 'cloudflare_zone_not_found');
    assert.ok(!sinZona.body.includes(CF_TOKEN));
  } finally {
    mock.restoreAll();
  }
});

test('recargar el certificado responde en demostración sin medir TLS', async () => {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/engine/reload-certificate',
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { ok: boolean; tls: EngineTlsStatus };
  assert.equal(body.ok, true);
  assert.match(body.tls.error ?? '', /demostración/);
});

test('checkEngineTls no lanza en demostración ni sin motor configurado', async () => {
  await checkEngineTls();
  config.demoMode = false;
  try {
    await checkEngineTls();
  } finally {
    config.demoMode = true;
  }
});

function tlsStatus(patch: Partial<EngineTlsStatus>): EngineTlsStatus {
  return {
    host: HOST,
    port: 993,
    ok: true,
    issuer: "Let's Encrypt",
    subject: HOST,
    validFrom: null,
    validTo: null,
    daysLeft: 60,
    selfSigned: false,
    hostnameMatches: true,
    authorizationError: null,
    via: 'publico',
    ...patch,
  };
}

function openTlsAlerts(): string[] {
  return listAlerts({})
    .filter((a) => a.type === 'engine_tls')
    .map((a) => a.severity);
}

test('los avisos del certificado siguen su estado', () => {
  db.prepare('DELETE FROM alerts').run();

  evaluateTlsAlerts(tlsStatus({ ok: false, selfSigned: true, issuer: HOST, authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), HOST);
  assert.deepEqual(openTlsAlerts(), ['critical'], 'autofirmado: crítico');

  evaluateTlsAlerts(tlsStatus({ daysLeft: 15 }), HOST);
  assert.deepEqual(openTlsAlerts(), ['warning'], 'a 15 días: aviso, y el crítico se cierra');

  // Un fallo de conexión no cambia nada: de eso ya avisa el vigilante del motor.
  evaluateTlsAlerts(tlsStatus({ ok: false, daysLeft: null, error: 'ECONNREFUSED' }), HOST);
  assert.deepEqual(openTlsAlerts(), ['warning']);

  evaluateTlsAlerts(tlsStatus({ daysLeft: 3 }), HOST);
  assert.deepEqual(openTlsAlerts(), ['critical'], 'a 3 días: crítico');

  evaluateTlsAlerts(tlsStatus({ daysLeft: 80 }), HOST);
  assert.deepEqual(openTlsAlerts(), [], 'renovado: todo cerrado');
});

/* ------------- La cuenta de Cloudflare que usa el ACME (MW-OP-09) ---------- */

test('se reconoce la cuenta cuyo token usa el motor para renovar, aunque la configurara el instalador', async () => {
  // Como el instalador: el token va directo al motor y no queda engine_acme.
  db.prepare("DELETE FROM settings WHERE key = 'engine_acme'").run();
  insertCloudflareAccount('cf-instalador', null);
  db.prepare(
    `INSERT INTO cloudflare_accounts (id, client_id, label, token_enc, token_hint, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run('cf-otra', null, 'Otra cuenta', encryptSecret('otro-token-distinto'), 'into', now());
  await getEngine().configureAcme({
    directory: 'https://acme-v02.api.letsencrypt.org/directory',
    token: CF_TOKEN,
    contact: 'postmaster@proveedor.test',
    hostname: 'mail.proveedor.test',
    zone: 'proveedor.test',
  });

  const uso = async (id: string) => {
    const res = await ctx.app.inject({ method: 'GET', url: `/api/engine/acme/accounts/${id}`, headers: { cookie: ctx.adminCookie } });
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(!res.body.includes(CF_TOKEN), 'el token nunca sale');
    return (res.json() as { inUse: boolean | null }).inUse;
  };
  // La primera cuenta con ese token (la de la instancia de la prueba anterior o la del instalador).
  const deLaInstancia = db.prepare("SELECT id FROM cloudflare_accounts WHERE client_id IS NULL AND id IN ('cf-instancia','cf-instalador') ORDER BY rowid LIMIT 1").get() as { id: string };
  assert.equal(await uso(deLaInstancia.id), true, 'el diálogo de eliminarla no debe recomendar revocar el token');
  assert.equal(await uso('cf-otra'), false);

  const status = await ctx.app.inject({ method: 'GET', url: '/api/engine/status', headers: { cookie: ctx.adminCookie } });
  assert.ok(!status.body.includes(CF_TOKEN));
  assert.equal((status.json() as { acme: { accountId: string | null } }).acme.accountId, deLaInstancia.id);

  const deCliente = await ctx.app.inject({ method: 'GET', url: '/api/engine/acme/accounts/cf-otra', headers: { cookie: clientCookie } });
  assert.equal(deCliente.statusCode, 403, 'solo la administración');
});

test('sin respuesta del motor, la serie que se enseña es la última conocida si cuadra con la API', async () => {
  const crudo = getEngine({ saltarMantenimiento: true }) as unknown as Record<string, unknown>;
  crudo.getSettingsStatus = async () => {
    throw new Error('El motor no responde');
  };
  crudo.detectApi = async () => 'jmap016';
  const estado = async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/engine/status', headers: { cookie: ctx.adminCookie } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json() as { api: string | null; serie: string | null; engineName: string | null; engine: { error: string | null } };
  };
  try {
    anotarSerieDelMotor('1');
    let body = await estado();
    assert.match(body.engine.error ?? '', /no responde/);
    assert.equal(body.api, 'jmap016');
    assert.equal(body.serie, '1');
    assert.equal(body.engineName, 'Stalwart 1.x (JMAP)');

    // Una anotada antes de migrar desde 0.15 no vale para jmap016: no se sabe cuál.
    anotarSerieDelMotor('0.15');
    body = await estado();
    assert.equal(body.serie, null);
    assert.equal(body.engineName, 'Stalwart 0.16 o 1.x (JMAP)');
  } finally {
    delete crudo.getSettingsStatus;
    delete crudo.detectApi;
    olvidarApiDelMotorParaPruebas();
  }
});
