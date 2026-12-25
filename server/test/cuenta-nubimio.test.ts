import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { CUENTA_VIDA_MS, EMERGENCIA_VIDA_MS, MAX_CUENTA_POR_HORA, emitirAccesoDeEmergencia } from '../src/modules/cuentanubimio';
import { enlaceDeEmergencia } from '../src/tools/acceso-emergencia';
import { ErrorRestablecer, restablecerContrasena } from '../src/tools/reset-password';
import { adminContext, cookieFrom, createClient, type TestContext } from './helpers';

/*
 * Cuenta Nubimio: Skyway identifica y Mailway abre el panel. La administración
 * entra con un acceso de un solo uso que pide Skyway con su token, y la sesión
 * que se abre es delegada: puede lo mismo que ese token, nunca lo reservado a
 * la sesión local.
 */

const ADMIN = 'admin@mailway.test';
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

const conToken = () => ({ authorization: `Bearer ${tokenAdmin}` });
let ipSeq = 0;
const nuevaIp = () => `10.77.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

function pedirAcceso(email: string, headers: Record<string, string> = conToken()) {
  return ctx.app.inject({ method: 'POST', url: '/api/integrations/cuenta-nubimio/acceso', headers, payload: { email } });
}
function canjear(token: string) {
  return ctx.app.inject({ method: 'POST', url: `/api/sso/${token}/redeem`, payload: {}, remoteAddress: nuevaIp() });
}
function tokenDe(url: string): string {
  const match = /\/acceso\/([A-Za-z0-9_-]{43})$/.exec(url);
  assert.ok(match, `la URL debe acabar en /acceso/<token>: ${url}`);
  return match[1]!;
}
/** Pide un acceso para la administración y lo canjea: la cookie de la sesión delegada. */
async function sesionDelegada(): Promise<string> {
  const res = await pedirAcceso(ADMIN);
  assert.equal(res.statusCode, 200, res.body);
  const canje = await canjear(tokenDe(res.json().url));
  assert.equal(canje.statusCode, 200, canje.body);
  // Con el primer acceso se cierra la sesión local de `adminContext`: los
  // ayudantes que la usan siguen con una de emergencia.
  ctx.adminCookie = await sesionDeEmergencia();
  return cookieFrom(canje);
}
/** Una sesión local abierta desde la terminal del servidor, con un acceso de emergencia. */
async function sesionDeEmergencia(): Promise<string> {
  const canje = await canjear(emitirAccesoDeEmergencia(ADMIN).token);
  assert.equal(canje.statusCode, 200, canje.body);
  return cookieFrom(canje);
}
const me = async (cookie: string) => (await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json();
const entrarConContrasena = () =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN, password: 'clave-admin-segura' }, remoteAddress: nuevaIp() });
function limpiarTope(): void {
  db.prepare('DELETE FROM cuenta_accesos').run();
}

test('configuración: por defecto sin conectar; Skyway guarda su URL con el token y la pantalla de acceso la ve', async () => {
  let res = await ctx.app.inject({ method: 'GET', url: '/api/integrations/cuenta-nubimio', headers: conToken() });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { url: '', nombre: 'Nubimio', adminSso: true, exigirClientes: true });
  let estado = await ctx.app.inject({ method: 'GET', url: '/api/setup/status' });
  assert.equal(estado.json().cuentaNubimio, null);

  res = await ctx.app.inject({
    method: 'PUT',
    url: '/api/integrations/cuenta-nubimio',
    headers: conToken(),
    payload: { url: 'https://Skyway.Nubimio.test/', nombre: 'Nubimio' },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { url: 'https://skyway.nubimio.test', nombre: 'Nubimio', adminSso: true, exigirClientes: true });
  // Sin sesión, solo lo que usa la pantalla de acceso (adónde lleva el botón y
  // si a los clientes se les exige la cuenta): ni si la administración puede entrar así.
  estado = await ctx.app.inject({ method: 'GET', url: '/api/setup/status' });
  assert.deepEqual(estado.json().cuentaNubimio, { url: 'https://skyway.nubimio.test', nombre: 'Nubimio', exigeClientes: true, accesoLocal: true });
  const anotado = db.prepare("SELECT detail FROM audit_log WHERE action = 'cuenta_nubimio.configurada' ORDER BY rowid DESC LIMIT 1").get() as { detail: string };
  assert.equal(JSON.parse(anotado.detail).url, 'https://skyway.nubimio.test');

  // Solo https (o la propia máquina), y solo el origen.
  for (const url of ['http://skyway.nubimio.test', 'https://u:p@skyway.nubimio.test', 'https://skyway.nubimio.test/ruta', 'https://skyway.nubimio.test/?a=1', 'https://skyway.nubimio.test:8443', 'javascript:alert(1)', 'no es una url']) {
    const mal = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url } });
    assert.equal(mal.statusCode, 400, `${url}: ${mal.body}`);
    assert.equal(mal.json().code, 'invalid_account_url');
  }
  const local = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url: 'http://127.0.0.1:4001' } });
  assert.equal(local.statusCode, 200, local.body);
  const nombreMalo = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url: 'https://skyway.nubimio.test', nombre: '<b>Nubimio</b>' } });
  assert.equal(nombreMalo.statusCode, 400, nombreMalo.body);

  // Un cliente no la configura ni la lee.
  const cliente = await createClient(ctx, { name: 'Cuenta Cliente', withUser: true });
  const ajena = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: { cookie: cliente.userCookie! }, payload: { url: 'https://otro.test' } });
  assert.equal(ajena.statusCode, 403, ajena.body);
  const leida = await ctx.app.inject({ method: 'GET', url: '/api/integrations/cuenta-nubimio', headers: { cookie: cliente.userCookie! } });
  assert.equal(leida.statusCode, 403, leida.body);

  await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url: 'https://skyway.nubimio.test' } });
});

test('antes del primer acceso con la cuenta, la administración conserva su contraseña', async () => {
  const entrada = await entrarConContrasena();
  assert.equal(entrada.statusCode, 200, entrada.body);
  assert.equal((await me(cookieFrom(entrada))).user.cuentaNubimioObligatoria, false);
});

test('acceso de la administración: un uso, solo el hash en la base y una sesión delegada', async () => {
  limpiarTope();
  const res = await pedirAcceso('ADMIN@Mailway.test');
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  const datos = res.json() as { url: string; expiresAt: number; user: { id: string; email: string } };
  assert.equal(datos.user.email, ADMIN);
  assert.ok(datos.expiresAt > Date.now() && datos.expiresAt <= Date.now() + CUENTA_VIDA_MS);
  const token = tokenDe(datos.url);
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM cuenta_accesos WHERE token_hash = ?').get(token) as { c: number }).c, 0);
  const emitido = db.prepare("SELECT detail FROM audit_log WHERE action = 'cuenta_nubimio.acceso_emitido' ORDER BY rowid DESC LIMIT 1").get() as { detail: string };
  assert.ok(!emitido.detail.includes(token));
  assert.equal(JSON.parse(emitido.detail).via, 'token:Skyway');

  const canje = await canjear(token);
  assert.equal(canje.statusCode, 200, canje.body);
  assert.deepEqual(canje.json(), { ok: true, redirect: '/' });
  const cookie = cookieFrom(canje);
  assert.ok(cookie);
  const login = db.prepare("SELECT detail FROM audit_log WHERE action = 'auth.login' ORDER BY rowid DESC LIMIT 1").get() as { detail: string };
  assert.equal(JSON.parse(login.detail).via, 'cuenta-nubimio');
  assert.ok(!login.detail.includes(token));

  const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
  assert.equal(me.json().user.role, 'admin');
  assert.deepEqual(me.json().via, { kind: 'session', origen: 'nubimio', delegada: true });

  // Un solo uso, con el mismo error que un enlace inexistente.
  const repetido = await canjear(token);
  assert.equal(repetido.statusCode, 404);
  assert.equal(repetido.json().code, 'sso_invalid');
});

test('sesión delegada: gestiona como el token, pero no lo reservado a la sesión local', async () => {
  limpiarTope();
  const cookie = await sesionDelegada();
  const delegada = { cookie };

  // Lo de administración que también puede el token.
  const clientes = await ctx.app.inject({ method: 'GET', url: '/api/clients', headers: delegada });
  assert.equal(clientes.statusCode, 200, clientes.body);
  const planes = await ctx.app.inject({ method: 'GET', url: '/api/plans', headers: delegada });
  const alta = await ctx.app.inject({ method: 'POST', url: '/api/clients', headers: delegada, payload: { name: 'Alta delegada', planId: planes.json().plans[0].id } });
  assert.equal(alta.statusCode, 200, alta.body);
  // Lo que hace queda anotado con su origen.
  const anotado = db.prepare("SELECT detail FROM audit_log WHERE action = 'client.created' ORDER BY rowid DESC LIMIT 1").get() as { detail: string } | undefined;
  if (anotado) assert.equal(JSON.parse(anotado.detail).via, 'cuenta-nubimio');

  // Lo reservado a la sesión local: tokens, contraseña, llaves y este mismo interruptor.
  const reservado: [string, string, Record<string, unknown>][] = [
    ['POST', '/api/tokens', { name: 'Otro' }],
    ['POST', '/api/auth/password', { currentPassword: 'x', newPassword: 'una-clave-nueva-larga' }],
    ['PUT', '/api/integrations/cuenta-nubimio/administracion', { adminSso: true }],
  ];
  for (const [method, url, payload] of reservado) {
    const r = await ctx.app.inject({ method: method as 'POST', url, headers: delegada, payload });
    assert.equal(r.statusCode, 403, `${method} ${url}: ${r.body}`);
    assert.equal(r.json().code, 'local_session_required', `${method} ${url}`);
  }
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM management_tokens WHERE name = 'Otro'").get() as { c: number }).c, 0);
  // Tampoco pide accesos para nadie: eso es del token.
  const otro = await pedirAcceso(ADMIN, delegada);
  assert.equal(otro.statusCode, 403, otro.body);
  assert.equal(otro.json().code, 'token_required');

  // Lo reservado se hace con un acceso de emergencia, que abre una sesión local.
  const emergencia = await sesionDeEmergencia();
  assert.deepEqual((await me(emergencia)).via, { kind: 'session', origen: 'local', delegada: false });
  const tokenLocal = await ctx.app.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: emergencia }, payload: { name: 'Local' } });
  assert.equal(tokenLocal.statusCode, 200, tokenLocal.body);
});

test('tras acceder con la cuenta, la contraseña de la administración deja de abrir el panel y sus sesiones locales se cierran', async () => {
  limpiarTope();
  db.prepare('UPDATE users SET cuenta_at = NULL WHERE email = ?').run(ADMIN);
  const antes = await entrarConContrasena();
  assert.equal(antes.statusCode, 200, antes.body);
  const local = cookieFrom(antes);
  const emergencia = await sesionDeEmergencia();

  const delegada = await sesionDelegada();
  assert.equal((await me(local)).user, null);
  assert.equal((await me(emergencia)).via.origen, 'local', 'La de emergencia no se cierra.');
  assert.equal((await me(delegada)).user.cuentaNubimioObligatoria, true);

  const despues = await entrarConContrasena();
  assert.equal(despues.statusCode, 403, despues.body);
  assert.equal(despues.json().code, 'nubimio_account_required');
  assert.equal(despues.headers['set-cookie'], undefined);
  const rechazo = db.prepare("SELECT detail FROM audit_log WHERE action = 'auth.login_rechazado' ORDER BY rowid DESC LIMIT 1").get() as { detail: string };
  assert.equal(JSON.parse(rechazo.detail).email, ADMIN);
  // Con una contraseña incorrecta, la respuesta de siempre.
  const mala = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN, password: 'no-es-esta' }, remoteAddress: nuevaIp() });
  assert.equal(mala.statusCode, 401);
  assert.equal(mala.json().code, 'bad_credentials');

  // Tampoco vale la contraseña que fija el entorno del panel.
  const { password_hash: hash } = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(ADMIN) as { password_hash: string };
  process.env.MAILWAY_ADMIN_PASSWORD = 'clave-del-entorno-larga';
  process.env.MAILWAY_ADMIN_EMAIL = ADMIN;
  try {
    const entorno = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN, password: 'clave-del-entorno-larga' }, remoteAddress: nuevaIp() });
    assert.equal(entorno.statusCode, 403, entorno.body);
  } finally {
    delete process.env.MAILWAY_ADMIN_PASSWORD;
    delete process.env.MAILWAY_ADMIN_EMAIL;
    db.prepare('UPDATE users SET password_hash = ? WHERE email = ?').run(hash, ADMIN);
  }

  // Ni con una sesión de emergencia se crean contraseñas o llaves que no servirían.
  const cambio = await ctx.app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie: emergencia }, payload: { currentPassword: 'x', newPassword: 'una-clave-nueva-larga' } });
  assert.equal(cambio.json().code, 'nubimio_account_required');
  const llave = await ctx.app.inject({ method: 'POST', url: '/api/auth/llaves/opciones', headers: { cookie: emergencia }, payload: {} });
  assert.equal(llave.json().code, 'nubimio_account_required');
  assert.throws(() => restablecerContrasena(ADMIN, 'otra-clave-bien-larga', false), ErrorRestablecer);
});

test('la pantalla de acceso solo ofrece la contraseña si queda alguien que la use', async () => {
  limpiarTope();
  await sesionDelegada();
  const publico = async () => (await ctx.app.inject({ method: 'GET', url: '/api/setup/status' })).json().cuentaNubimio.accesoLocal;
  assert.equal(await publico(), true, 'Hay un usuario de un cliente sin vincular.');
  db.prepare("UPDATE users SET disabled = 1 WHERE role = 'client'").run();
  assert.equal(await publico(), false);
  db.prepare("UPDATE users SET disabled = 0 WHERE role = 'client'").run();
});

test('acceso de emergencia: un uso, diez minutos, dos horas de sesión y solo para un administrador', async () => {
  limpiarTope();
  const { setJsonSetting, getJsonSetting } = await import('../src/modules/settings');
  const instancia = getJsonSetting<Record<string, unknown>>('instance') ?? {};
  setJsonSetting('instance', { ...instancia, panelUrl: 'https://mailway.nubimio.test' });
  const { url, email } = enlaceDeEmergencia(' ADMIN@mailway.test ');
  setJsonSetting('instance', instancia);
  assert.equal(email, ADMIN);
  assert.ok(url.startsWith('https://mailway.nubimio.test/acceso/'));
  const token = tokenDe(url);
  const fila = db.prepare('SELECT token_hash, created_at, expires_at, emergencia FROM cuenta_accesos').get() as Record<string, number | string>;
  assert.notEqual(fila.token_hash, token);
  assert.equal(Number(fila.expires_at) - Number(fila.created_at), EMERGENCIA_VIDA_MS);
  const emitido = db.prepare("SELECT detail FROM audit_log WHERE action = 'cuenta_nubimio.emergencia_emitida' ORDER BY rowid DESC LIMIT 1").get() as { detail: string };
  assert.ok(!emitido.detail.includes(token));

  const canje = await canjear(token);
  assert.equal(canje.statusCode, 200, canje.body);
  const sesion = db.prepare("SELECT created_at, expires_at FROM sessions WHERE origen = 'emergencia' ORDER BY rowid DESC LIMIT 1").get() as { created_at: number; expires_at: number };
  assert.equal(sesion.expires_at - sesion.created_at, 2 * 3600_000);
  assert.equal((await canjear(token)).statusCode, 404);

  // Uno nuevo anula el anterior; caducado, no abre nada.
  const primero = emitirAccesoDeEmergencia(ADMIN).token;
  const segundo = emitirAccesoDeEmergencia(ADMIN).token;
  assert.equal((await canjear(primero)).statusCode, 404);
  db.prepare('UPDATE cuenta_accesos SET expires_at = ?').run(Date.now() - 1);
  assert.equal((await canjear(segundo)).statusCode, 404);

  assert.throws(() => emitirAccesoDeEmergencia('nadie@mailway.test'), /No hay ningún administrador/);
  const cliente = await createClient(ctx, { name: 'Emergencia Cliente', withUser: true });
  assert.throws(() => emitirAccesoDeEmergencia(cliente.userEmail!), /No hay ningún administrador/);
});

test('acceso: caduca a los 120 s y dos canjes a la vez abren una sola sesión', async () => {
  limpiarTope();
  const caducado = await pedirAcceso(ADMIN);
  db.prepare('UPDATE cuenta_accesos SET expires_at = ?').run(Date.now() - 1);
  const canje = await canjear(tokenDe(caducado.json().url));
  assert.equal(canje.statusCode, 404);
  assert.equal(canje.json().code, 'sso_invalid');
  assert.equal(canje.headers['set-cookie'], undefined);

  const res = await pedirAcceso(ADMIN);
  const token = tokenDe(res.json().url);
  const [a, b] = await Promise.all([canjear(token), canjear(token)]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 404]);
});

test('acceso: solo para un administrador que ya existe; nunca se crea ni vale el correo de un cliente', async () => {
  limpiarTope();
  const cliente = await createClient(ctx, { name: 'Cuenta Otro', withUser: true });
  const antes = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  for (const email of ['nadie@mailway.test', cliente.userEmail!]) {
    const res = await pedirAcceso(email);
    assert.equal(res.statusCode, 404, `${email}: ${res.body}`);
    assert.equal(res.json().code, 'admin_not_found');
  }
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, antes);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM cuenta_accesos').get() as { c: number }).c, 0);

  // Deshabilitado entre la emisión y el canje: el enlace ya no abre nada.
  const res = await pedirAcceso(ADMIN);
  db.prepare('UPDATE users SET disabled = 1 WHERE email = ?').run(ADMIN);
  try {
    const canje = await canjear(tokenDe(res.json().url));
    assert.equal(canje.statusCode, 404);
    assert.equal(canje.headers['set-cookie'], undefined);
    const otro = await pedirAcceso(ADMIN);
    assert.equal(otro.statusCode, 401, otro.body); // el token es de ese mismo administrador
  } finally {
    db.prepare('UPDATE users SET disabled = 0 WHERE email = ?').run(ADMIN);
  }
});

test('acceso: lo pide un token de administración, no un navegador ni un cliente', async () => {
  limpiarTope();
  const conSesion = await pedirAcceso(ADMIN, { cookie: await sesionDeEmergencia() });
  limpiarTope();
  assert.equal(conSesion.statusCode, 403, conSesion.body);
  assert.equal(conSesion.json().code, 'token_required');
  const cliente = await createClient(ctx, { name: 'Cuenta Tres', withUser: true });
  const delCliente = await pedirAcceso(ADMIN, { cookie: cliente.userCookie! });
  assert.equal(delCliente.statusCode, 403, delCliente.body);
  const sinNada = await pedirAcceso(ADMIN, {});
  assert.equal(sinNada.statusCode, 401, sinNada.body);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM cuenta_accesos').get() as { c: number }).c, 0);
});

test(`acceso: como mucho ${MAX_CUENTA_POR_HORA} por administrador y hora`, async () => {
  limpiarTope();
  for (let i = 0; i < MAX_CUENTA_POR_HORA; i += 1) {
    const res = await pedirAcceso(ADMIN);
    assert.equal(res.statusCode, 200, `${i}: ${res.body}`);
  }
  const de_mas = await pedirAcceso(ADMIN);
  assert.equal(de_mas.statusCode, 429, de_mas.body);
  assert.equal(de_mas.json().code, 'rate_limited');
  // Pasada la hora, vuelve a haber.
  db.prepare('UPDATE cuenta_accesos SET created_at = created_at - ?').run(3600_001);
  const despues = await pedirAcceso(ADMIN);
  assert.equal(despues.statusCode, 200, despues.body);
});

test('apagarlo es cosa de la sesión local: cierra las sesiones delegadas y un token no lo vuelve a encender', async () => {
  limpiarTope();
  const cookie = await sesionDelegada();
  const local = await sesionDeEmergencia();
  const pendiente = await pedirAcceso(ADMIN);
  const cambiar = (headers: Record<string, string>, adminSso: boolean) =>
    ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio/administracion', headers, payload: { adminSso } });

  const apagado = await cambiar({ cookie: local }, false);
  assert.equal(apagado.statusCode, 200, apagado.body);
  assert.equal(apagado.json().adminSso, false);
  // La sesión delegada deja de valer; la local sigue.
  assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user, null);
  assert.ok((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: local } })).json().user);
  // El acceso que estaba sin canjear ya no abre nada, y no se emiten más.
  assert.equal((await canjear(tokenDe(pendiente.json().url))).statusCode, 404);
  const negado = await pedirAcceso(ADMIN);
  assert.equal(negado.statusCode, 409, negado.body);
  assert.equal(negado.json().code, 'admin_sso_disabled');
  // El botón de la pantalla de acceso sigue: los clientes entran igual.
  assert.ok((await ctx.app.inject({ method: 'GET', url: '/api/setup/status' })).json().cuentaNubimio);

  // Ni el token ni reconfigurar la URL lo encienden.
  const conElToken = await cambiar(conToken(), true);
  assert.equal(conElToken.statusCode, 403, conElToken.body);
  assert.equal(conElToken.json().code, 'session_required');
  const reconfigurada = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url: 'https://skyway.nubimio.test', adminSso: true } });
  assert.equal(reconfigurada.json().adminSso, false);

  // Apagado, la contraseña vuelve a valer; al encenderlo, esa sesión se cierra y la de quien lo enciende sigue.
  const conContrasena = await entrarConContrasena();
  assert.equal(conContrasena.statusCode, 200, conContrasena.body);
  const encendido = await cambiar({ cookie: local }, true);
  assert.equal(encendido.json().adminSso, true);
  assert.equal((await me(cookieFrom(conContrasena))).user, null);
  assert.ok((await me(local)).user);
  assert.equal((await pedirAcceso(ADMIN)).statusCode, 200);
});

test('salida encadenada: al salir de Skyway se cierran las sesiones abiertas con la cuenta, no las locales', async () => {
  limpiarTope();
  const delegada = await sesionDelegada();
  const local = await sesionDeEmergencia();
  // Un cliente que entró con el acceso de un solo uso del Área de clientes.
  const { clientId } = await createClient(ctx, { name: 'Cuenta Salida' });
  const acceso = await ctx.app.inject({ method: 'POST', url: `/api/integrations/clients/${clientId}/sso`, headers: conToken(), payload: { email: 'ana@salida.test' } });
  assert.equal(acceso.statusCode, 200, acceso.body);
  const canje = await canjear(tokenDe(acceso.json().url));
  const delCliente = cookieFrom(canje);
  const pendienteCliente = await ctx.app.inject({ method: 'POST', url: `/api/integrations/clients/${clientId}/sso`, headers: conToken(), payload: { email: 'ana@salida.test' } });
  assert.equal(pendienteCliente.statusCode, 200);
  const pendienteAdmin = await pedirAcceso(ADMIN);
  assert.equal(pendienteAdmin.statusCode, 200);
  const emergenciaPendiente = emitirAccesoDeEmergencia(ADMIN).token;
  const { clientId: otroClienteId } = await createClient(ctx, { name: 'Otra Cuenta Salida' });
  const otroPendiente = await ctx.app.inject({ method: 'POST', url: `/api/integrations/clients/${otroClienteId}/sso`, headers: conToken(), payload: { email: 'otro@salida.test' } });
  assert.equal(otroPendiente.statusCode, 200);
  const meCliente = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: delCliente } });
  // La del cliente lleva su origen, pero no es delegada: conserva todo lo suyo.
  assert.deepEqual(meCliente.json().via, { kind: 'session', origen: 'nubimio', delegada: false });
  const suClave = await ctx.app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie: delCliente }, payload: { currentPassword: 'no-es-esta', newPassword: 'una-clave-nueva-larga' } });
  assert.equal(suClave.statusCode, 400, suClave.body);
  assert.equal(suClave.json().code, 'bad_current_password');

  const salir = (email: string, headers: Record<string, string> = conToken()) =>
    ctx.app.inject({ method: 'POST', url: '/api/integrations/cuenta-nubimio/salida', headers, payload: { email } });
  assert.equal((await salir(ADMIN, { cookie: local })).statusCode, 403);
  let res = await salir('Ana@Salida.test');
  assert.deepEqual(res.json(), { ok: true, closed: 1 });
  assert.equal((await canjear(tokenDe(pendienteCliente.json().url))).statusCode, 404);
  assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: delCliente } })).json().user, null);
  // La de la administración sigue hasta que sale ella.
  assert.ok((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: delegada } })).json().user);
  res = await salir(ADMIN);
  assert.equal(res.json().closed, 1);
  assert.equal((await canjear(tokenDe(pendienteAdmin.json().url))).statusCode, 404);
  // El acceso de emergencia pendiente conserva su propia autorización.
  assert.equal((await canjear(emergenciaPendiente)).statusCode, 200);
  assert.deepEqual((await salir(ADMIN)).json(), { ok: true, closed: 0 });
  const nuevo = await pedirAcceso(ADMIN);
  assert.equal(nuevo.statusCode, 200);
  assert.equal((await canjear(tokenDe(nuevo.json().url))).statusCode, 200);
  assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: delegada } })).json().user, null);
  assert.ok((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: local } })).json().user);
  // Repetirlo, o un correo que no existe, no es un error.
  assert.deepEqual((await salir('nadie@mailway.test')).json(), { ok: true, closed: 0 });
  assert.equal((await canjear(tokenDe(otroPendiente.json().url))).statusCode, 200);
});

test('desconectar: con la URL vacía desaparece el botón de la pantalla de acceso', async () => {
  const res = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url: '' } });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().url, '');
  assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/setup/status' })).json().cuentaNubimio, null);
});
