import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, test } from 'node:test';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { anotarApiDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import { retirarSesionesWebmailPendientes } from '../src/modules/llaves';
import { panelHostsAnteriores, setInstanceSettings, setJsonSetting } from '../src/modules/settings';
import { Autenticador, ORIGEN } from './autenticador';
import {
  adminContext,
  cookieFrom,
  createClient,
  createDomain,
  createMailbox,
  motorAcepta,
  motorDemo,
  setDomainOwnership,
} from './helpers';

/*
 * Llaves de acceso (passkeys) de punta a punta con un autenticador por
 * programa (test/autenticador.ts), así que las rutas pasan por la
 * verificación real de @simplewebauthn/server.
 */

after(() => {
  setInstanceSettings({ panelUrl: '', webmailUrl: '' });
});

/* -------------------------------- Ayudas ---------------------------------- */

let ipSeq = 0;
const nuevaIp = () => `10.77.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

type App = Awaited<ReturnType<typeof adminContext>>['app'];

async function registrarEn(app: App, base: string, cookie: string, aut: Autenticador, nombre?: string) {
  const op = await app.inject({ method: 'POST', url: `${base}/llaves/opciones`, headers: { cookie }, payload: {} });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  const res = await app.inject({
    method: 'POST',
    url: `${base}/llaves`,
    headers: { cookie },
    payload: { desafio, respuesta: aut.registro(opciones), ...(nombre ? { nombre } : {}) },
  });
  return res;
}

async function entrarCon(
  app: App,
  base: string,
  aut: Autenticador,
  extra: Record<string, unknown> = {},
  origen = ORIGEN,
) {
  const ip = nuevaIp();
  const op = await app.inject({ method: 'POST', url: `${base}/llave/opciones`, payload: {}, remoteAddress: ip });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  return app.inject({
    method: 'POST',
    url: `${base}/llave/entrar`,
    payload: { desafio, respuesta: aut.acceso(opciones, origen), ...extra },
    remoteAddress: ip,
  });
}

async function entrarEnMiBuzon(app: App, email: string, password: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email, password },
    remoteAddress: nuevaIp(),
  });
  assert.equal(res.statusCode, 200, res.body);
  return cookieFrom(res);
}

async function buzonDePrueba(nombre: string) {
  const ctx = await adminContext();
  const cliente = await createClient(ctx, { name: `Llaves ${nombre}` });
  const dominio = await createDomain(ctx, cliente.clientId, `${nombre}.llaves.test`);
  setDomainOwnership(dominio.domainId, true);
  const buzon = await createMailbox(ctx, dominio.domainId, 'ana');
  return { ctx, cliente, dominio, buzon };
}

/* ---------------------------- Usuarios del panel --------------------------- */

test('panel: registrar una llave, entrar con ella, renombrarla y borrarla', async () => {
  const { app, adminCookie } = await adminContext();
  const aut = new Autenticador();

  const reg = await registrarEn(app, '/api/auth', adminCookie, aut);
  assert.equal(reg.statusCode, 200, reg.body);
  const { llave } = reg.json();
  // Sin nombre, se llama como el gestor (por su AAGUID).
  assert.equal(llave.nombre, 'Proton Pass');
  assert.equal(llave.proveedor, 'Proton Pass');
  assert.equal(llave.host, 'localhost');
  assert.equal(llave.sincronizada, true);

  const lista = await app.inject({ method: 'GET', url: '/api/auth/llaves', headers: { cookie: adminCookie } });
  assert.equal(lista.statusCode, 200, lista.body);
  assert.equal(lista.json().llaves.length, 1);
  assert.equal(lista.json().hostActual, 'localhost');
  assert.equal(lista.json().altaAqui, true);

  // Entrar sin contraseña: deja una sesión del panel que vale como cualquier otra.
  const entrada = await entrarCon(app, '/api/auth', aut);
  assert.equal(entrada.statusCode, 200, entrada.body);
  assert.equal(entrada.json().user.email, 'admin@mailway.test');
  const cookie = cookieFrom(entrada);
  const yo = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
  assert.equal(yo.json().user.email, 'admin@mailway.test');
  const fila = db
    .prepare("SELECT detail FROM audit_log WHERE action = 'auth.login' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.equal(JSON.parse(fila.detail).via, 'llave');
  // El contador de la llave se guarda (detecta clones).
  const contador = db.prepare('SELECT counter, last_used_at FROM user_passkeys WHERE id = ?').get(llave.id) as {
    counter: number;
    last_used_at: number;
  };
  assert.equal(contador.counter, 1);
  assert.ok(contador.last_used_at > 0);

  const renombrada = await app.inject({
    method: 'PATCH',
    url: `/api/auth/llaves/${llave.id}`,
    headers: { cookie: adminCookie },
    payload: { nombre: 'Proton Pass del portátil' },
  });
  assert.equal(renombrada.json().llave.nombre, 'Proton Pass del portátil');

  const borrada = await app.inject({ method: 'DELETE', url: `/api/auth/llaves/${llave.id}`, headers: { cookie: adminCookie } });
  assert.equal(borrada.statusCode, 200, borrada.body);
  const despues = await entrarCon(app, '/api/auth', aut);
  assert.equal(despues.statusCode, 401);
  assert.equal(despues.json().code, 'passkey_unknown');
});

test('panel: el desafío es de un solo uso y la firma debe ser del origen y con verificación', async () => {
  const { app, adminCookie } = await adminContext();
  const aut = new Autenticador();
  assert.equal((await registrarEn(app, '/api/auth', adminCookie, aut, 'Llave de pruebas')).statusCode, 200);

  const ip = nuevaIp();
  const op = await app.inject({ method: 'POST', url: '/api/auth/llave/opciones', payload: {}, remoteAddress: ip });
  const { desafio, opciones } = op.json();
  // Otro origen (una web que imita al panel): la firma no vale.
  const ajena = await app.inject({
    method: 'POST',
    url: '/api/auth/llave/entrar',
    payload: { desafio, respuesta: aut.acceso(opciones, 'https://panel-falso.example') },
    remoteAddress: ip,
  });
  assert.equal(ajena.statusCode, 401);
  assert.equal(ajena.json().code, 'passkey_invalid');
  // El mismo desafío ya no sirve, aunque la respuesta sea buena.
  const repetida = await app.inject({
    method: 'POST',
    url: '/api/auth/llave/entrar',
    payload: { desafio, respuesta: aut.acceso(opciones) },
    remoteAddress: ip,
  });
  assert.equal(repetida.statusCode, 400);
  assert.equal(repetida.json().code, 'passkey_challenge');

  // Sin verificación del usuario (sin PIN ni huella): no entra.
  const op2 = await app.inject({ method: 'POST', url: '/api/auth/llave/opciones', payload: {}, remoteAddress: ip });
  const sinUv = await app.inject({
    method: 'POST',
    url: '/api/auth/llave/entrar',
    payload: { desafio: op2.json().desafio, respuesta: aut.acceso(op2.json().opciones, ORIGEN, 0x01) },
    remoteAddress: ip,
  });
  assert.equal(sinUv.statusCode, 401);
  assert.equal(sinUv.json().code, 'passkey_invalid');
});

test('panel: la misma llave no se registra dos veces y hay un máximo por persona', async () => {
  const { app, adminCookie } = await adminContext();
  const aut = new Autenticador();
  assert.equal((await registrarEn(app, '/api/auth', adminCookie, aut)).statusCode, 200);
  const otra = await registrarEn(app, '/api/auth', adminCookie, aut);
  assert.equal(otra.statusCode, 409);
  assert.equal(otra.json().code, 'passkey_exists');

  const yo = db.prepare("SELECT id FROM users WHERE email = 'admin@mailway.test'").get() as { id: string };
  const ya = (db.prepare('SELECT COUNT(*) AS c FROM user_passkeys WHERE user_id = ?').get(yo.id) as { c: number }).c;
  for (let i = ya; i < 10; i++) {
    assert.equal((await registrarEn(app, '/api/auth', adminCookie, new Autenticador())).statusCode, 200);
  }
  const once = await app.inject({ method: 'POST', url: '/api/auth/llaves/opciones', headers: { cookie: adminCookie }, payload: {} });
  assert.equal(once.statusCode, 409);
  assert.equal(once.json().code, 'passkey_limit');
  db.prepare('DELETE FROM user_passkeys WHERE user_id = ?').run(yo.id);
});

test('panel: sin sesión no se gestionan llaves y solo en los nombres del panel', async () => {
  const { app, adminCookie } = await adminContext();
  const sin = await app.inject({ method: 'GET', url: '/api/auth/llaves' });
  assert.equal(sin.statusCode, 401);

  setInstanceSettings({ panelUrl: 'https://panel.mailway.test' });
  try {
    const otro = await app.inject({
      method: 'POST',
      url: '/api/auth/llave/opciones',
      payload: {},
      headers: { host: 'otro-nombre.example' },
      remoteAddress: nuevaIp(),
    });
    assert.equal(otro.statusCode, 400);
    assert.equal(otro.json().code, 'passkey_host');
    // La lista lo dice, para que la interfaz no ofrezca añadir una llave ahí.
    const listaOtro = await app.inject({
      method: 'GET',
      url: '/api/auth/llaves',
      headers: { cookie: adminCookie, host: 'otro-nombre.example' },
    });
    assert.equal(listaOtro.statusCode, 200, listaOtro.body);
    assert.equal(listaOtro.json().altaAqui, false);
    // El nombre del panel por http (sin TLS): WebAuthn no funcionaría.
    const sinTls = await app.inject({
      method: 'POST',
      url: '/api/auth/llave/opciones',
      payload: {},
      headers: { host: 'panel.mailway.test' },
      remoteAddress: nuevaIp(),
    });
    assert.equal(sinTls.statusCode, 400);
    assert.equal(sinTls.json().code, 'passkey_host');
  } finally {
    setInstanceSettings({ panelUrl: '' });
  }
});

test('panel: tras cambiar el panel de nombre, las llaves del anterior siguen valiendo allí y las nuevas van al actual', async () => {
  const { app, adminCookie } = await adminContext();
  const ANTERIOR = 'panel.mailway.test';
  const NUEVO = 'mailway.nubimio.test';
  const https = (host: string, extra: Record<string, string> = {}) => ({ host, 'x-forwarded-proto': 'https', ...extra });
  const pedir = (url: string, host: string, payload: object, extra: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, headers: https(host, extra), payload, remoteAddress: nuevaIp() });
  const acceder = async (aut: Autenticador, host: string) => {
    const ip = nuevaIp();
    const op = await app.inject({ method: 'POST', url: '/api/auth/llave/opciones', headers: https(host), payload: {}, remoteAddress: ip });
    if (op.statusCode !== 200) return op;
    const { desafio, opciones } = op.json();
    return app.inject({
      method: 'POST',
      url: '/api/auth/llave/entrar',
      headers: https(host),
      payload: { desafio, respuesta: aut.acceso(opciones, `https://${host}`) },
      remoteAddress: ip,
    });
  };

  setInstanceSettings({ panelUrl: `https://${ANTERIOR}` });
  try {
    const aut = new Autenticador();
    const op = await pedir('/api/auth/llaves/opciones', ANTERIOR, {}, { cookie: adminCookie });
    assert.equal(op.statusCode, 200, op.body);
    const { desafio, opciones } = op.json();
    const reg = await pedir(
      '/api/auth/llaves',
      ANTERIOR,
      { desafio, respuesta: aut.registro(opciones, `https://${ANTERIOR}`) },
      { cookie: adminCookie },
    );
    assert.equal(reg.statusCode, 200, reg.body);
    assert.equal((await acceder(aut, ANTERIOR)).statusCode, 200);

    // El instalador (o Ajustes) pasa el panel a otro dominio.
    setInstanceSettings({ panelUrl: `https://${NUEVO}` });
    assert.deepEqual(panelHostsAnteriores(), [ANTERIOR]);

    // En el nombre anterior, mientras siga llevando al panel, se accede con ella...
    const enAnterior = await acceder(aut, ANTERIOR);
    assert.equal(enAnterior.statusCode, 200, enAnterior.body);
    // ...pero ya no se registran llaves allí: quedarían ligadas a un nombre en retirada.
    const altaAnterior = await pedir('/api/auth/llaves/opciones', ANTERIOR, {}, { cookie: adminCookie });
    assert.equal(altaAnterior.statusCode, 400);
    assert.equal(altaAnterior.json().code, 'passkey_host');
    const lista = await app.inject({ method: 'GET', url: '/api/auth/llaves', headers: https(ANTERIOR, { cookie: adminCookie }) });
    assert.equal(lista.json().altaAqui, false);
    // En el nombre nuevo, la llave del anterior no existe (WebAuthn la liga a su nombre).
    const enNuevo = await acceder(aut, NUEVO);
    assert.equal(enNuevo.statusCode, 401, enNuevo.body);
    // Un nombre cualquiera sigue fuera.
    assert.equal((await acceder(aut, 'otro-nombre.example')).json().code, 'passkey_host');

    // Volver al nombre anterior lo saca de la lista de anteriores.
    setInstanceSettings({ panelUrl: `https://${ANTERIOR}` });
    assert.deepEqual(panelHostsAnteriores(), [NUEVO]);
  } finally {
    setInstanceSettings({ panelUrl: '' });
    setJsonSetting('panel_hosts_anteriores', []);
  }
});

/* -------------------------------- «Mi buzón» ------------------------------- */

test('Mi buzón: el titular añade una llave y entra con ella', async () => {
  const { ctx, buzon } = await buzonDePrueba('mibuzon');
  const cookie = await entrarEnMiBuzon(ctx.app, buzon.email, buzon.password);
  const aut = new Autenticador();
  const reg = await registrarEn(ctx.app, '/api/portal', cookie, aut, 'iPhone de Ana');
  assert.equal(reg.statusCode, 200, reg.body);
  assert.equal(reg.json().llave.nombre, 'iPhone de Ana');

  const lista = await ctx.app.inject({ method: 'GET', url: '/api/portal/llaves', headers: { cookie } });
  assert.equal(lista.json().llaves.length, 1);

  const entrada = await entrarCon(ctx.app, '/api/portal', aut);
  assert.equal(entrada.statusCode, 200, entrada.body);
  assert.equal(entrada.json().email, buzon.email);
  assert.equal(entrada.json().webmailUrl, undefined);
  const yo = await ctx.app.inject({ method: 'GET', url: '/api/portal/me', headers: { cookie: cookieFrom(entrada) } });
  assert.equal(yo.statusCode, 200, yo.body);
  assert.equal(yo.json().email, buzon.email);

  // La llave de un titular no abre el panel (tablas y propósitos distintos).
  const enPanel = await entrarCon(ctx.app, '/api/auth', aut);
  assert.equal(enPanel.statusCode, 401);
  assert.equal(enPanel.json().code, 'passkey_unknown');
  // Y dice cuál hay que elegir: en el mismo nombre el gestor ofrece las dos.
  assert.match(enPanel.json().error, /«Mi buzón»/);
});

test('webmail: la llave abre Roundcube con una contraseña temporal que se canjea una vez', async () => {
  const { ctx, buzon } = await buzonDePrueba('webmail');
  setInstanceSettings({ webmailUrl: 'https://webmail.mailway.test', panelUrl: '' });
  const anterior = config.webmailToken;
  config.webmailToken = 'secreto-webmail-llaves';
  try {
    const cookie = await entrarEnMiBuzon(ctx.app, buzon.email, buzon.password);
    const aut = new Autenticador();
    assert.equal((await registrarEn(ctx.app, '/api/portal', cookie, aut)).statusCode, 200);

    // Sin el estado del webmail no hay sesión del webmail.
    const sinEstado = await entrarCon(ctx.app, '/api/portal', aut, { webmail: 'webmail.mailway.test' });
    assert.equal(sinEstado.statusCode, 400);
    assert.equal(sinEstado.json().code, 'passkey_state');

    const estado = crypto.randomBytes(24).toString('base64url');
    // Un webmail que no es suyo: entra en «Mi buzón», pero sin enlace al webmail.
    const ajeno = await entrarCon(ctx.app, '/api/portal', aut, { webmail: 'webmail.otro.example', estado });
    assert.equal(ajeno.statusCode, 200, ajeno.body);
    assert.equal(ajeno.json().webmailUrl, undefined);

    const entrada = await entrarCon(ctx.app, '/api/portal', aut, { webmail: 'webmail.mailway.test', estado });
    assert.equal(entrada.statusCode, 200, entrada.body);
    const url = new URL(entrada.json().webmailUrl);
    assert.equal(url.host, 'webmail.mailway.test');
    assert.equal(url.searchParams.get('_action'), 'plugin.mailway_llave');
    assert.equal(url.searchParams.get('_estado'), estado);
    const codigo = url.searchParams.get('_codigo')!;

    // Sin el secreto compartido del webmail, el código no se canjea.
    const sinToken = await ctx.app.inject({ method: 'POST', url: '/api/webmail/llave', payload: { codigo } });
    assert.equal(sinToken.statusCode, 401);

    const canje = await ctx.app.inject({
      method: 'POST',
      url: '/api/webmail/llave',
      headers: { 'x-mailway-token': 'secreto-webmail-llaves' },
      payload: { codigo },
    });
    assert.equal(canje.statusCode, 200, canje.body);
    const datos = canje.json() as { usuario: string; contrasena: string; sesion: string; expira: number };
    assert.equal(datos.usuario, buzon.email);
    assert.ok(datos.expira > Date.now() && datos.expira <= Date.now() + 12 * 3600_000);
    // El motor la acepta: Roundcube entra con ella en IMAP.
    assert.equal(await motorAcepta(buzon.email, datos.contrasena), true);
    // No se guarda recuperable ni sale en las contraseñas de aplicación del titular.
    const fila = db.prepare('SELECT secret_enc, code_hash FROM webmail_passkey_sessions WHERE id = ?').get(datos.sesion) as {
      secret_enc: string | null;
      code_hash: string | null;
    };
    assert.equal(fila.secret_enc, null);
    assert.equal(fila.code_hash, null);
    const apps = await ctx.app.inject({ method: 'GET', url: '/api/portal/app-passwords', headers: { cookie } });
    assert.equal(apps.json().appPasswords.length, 0);

    // Un solo uso.
    const otraVez = await ctx.app.inject({
      method: 'POST',
      url: '/api/webmail/llave',
      headers: { 'x-mailway-token': 'secreto-webmail-llaves' },
      payload: { codigo },
    });
    assert.equal(otraVez.statusCode, 404);
    assert.equal(otraVez.json().code, 'passkey_code_invalid');

    // Salir del webmail la retira del motor.
    const salir = await ctx.app.inject({
      method: 'POST',
      url: '/api/webmail/llave/salir',
      headers: { 'x-mailway-token': 'secreto-webmail-llaves' },
      payload: { sesion: datos.sesion },
    });
    assert.equal(salir.statusCode, 200, salir.body);
    await retirarSesionesWebmailPendientes();
    assert.equal(await motorAcepta(buzon.email, datos.contrasena), false);
  } finally {
    config.webmailToken = anterior;
    setInstanceSettings({ webmailUrl: '' });
  }
});

test('webmail: «Recordarme» alarga la sesión a 7 días solo al canjear; sin él son 12 horas', async () => {
  const { ctx, buzon } = await buzonDePrueba('recordar');
  setInstanceSettings({ webmailUrl: 'https://webmail.mailway.test', panelUrl: '' });
  const anterior = config.webmailToken;
  config.webmailToken = 'secreto-webmail-llaves';
  const cabeceras = { 'x-mailway-token': 'secreto-webmail-llaves' };
  try {
    const cookie = await entrarEnMiBuzon(ctx.app, buzon.email, buzon.password);
    const aut = new Autenticador();
    await registrarEn(ctx.app, '/api/portal', cookie, aut);
    const nuevoCodigo = async () => {
      const estado = crypto.randomBytes(24).toString('base64url');
      const entrada = await entrarCon(ctx.app, '/api/portal', aut, { webmail: 'webmail.mailway.test', estado });
      assert.equal(entrada.statusCode, 200, entrada.body);
      return new URL(entrada.json().webmailUrl).searchParams.get('_codigo')!;
    };
    const canjear = (payload: unknown) =>
      ctx.app.inject({ method: 'POST', url: '/api/webmail/llave', headers: cabeceras, payload: payload as object });

    // a) Con «Recordarme»: 7 días desde el canje, y la fila guarda lo mismo.
    const c1 = await nuevoCodigo();
    const r1 = await canjear({ codigo: c1, recordar: true });
    assert.equal(r1.statusCode, 200, r1.body);
    const d1 = r1.json() as { sesion: string; expira: number };
    const siete = 7 * 24 * 3600_000;
    assert.ok(Math.abs(d1.expira - (Date.now() + siete)) < 10_000, `expira ${d1.expira}`);
    const f1 = db.prepare('SELECT expires_at FROM webmail_passkey_sessions WHERE id = ?').get(d1.sesion) as { expires_at: number };
    assert.equal(f1.expires_at, d1.expira);

    // b) Sin «Recordarme»: 12 horas.
    const c2 = await nuevoCodigo();
    const r2 = await canjear({ codigo: c2 });
    assert.equal(r2.statusCode, 200, r2.body);
    const d2 = r2.json() as { sesion: string; expira: number };
    assert.ok(Math.abs(d2.expira - (Date.now() + 12 * 3600_000)) < 10_000, `expira ${d2.expira}`);
    const f2 = db.prepare('SELECT expires_at FROM webmail_passkey_sessions WHERE id = ?').get(d2.sesion) as { expires_at: number };
    assert.equal(f2.expires_at, d2.expira);

    // c) Un tipo incorrecto se rechaza antes de canjear: el código sigue valiendo.
    const c3 = await nuevoCodigo();
    const mal = await canjear({ codigo: c3, recordar: 'si' });
    assert.equal(mal.statusCode, 400, mal.body);
    const bien = await canjear({ codigo: c3 });
    assert.equal(bien.statusCode, 200, bien.body);
  } finally {
    config.webmailToken = anterior;
    setInstanceSettings({ webmailUrl: '' });
  }
});

test('webmail: cambiar la contraseña, borrar la llave o caducar cierra las sesiones abiertas con llave', async () => {
  const { ctx, buzon } = await buzonDePrueba('cierre');
  setInstanceSettings({ webmailUrl: 'https://webmail.mailway.test', panelUrl: '' });
  const anterior = config.webmailToken;
  config.webmailToken = 'secreto-webmail-llaves';
  const canjear = async (aut: Autenticador) => {
    const estado = crypto.randomBytes(24).toString('base64url');
    const entrada = await entrarCon(ctx.app, '/api/portal', aut, { webmail: 'webmail.mailway.test', estado });
    assert.equal(entrada.statusCode, 200, entrada.body);
    const codigo = new URL(entrada.json().webmailUrl).searchParams.get('_codigo');
    const canje = await ctx.app.inject({
      method: 'POST',
      url: '/api/webmail/llave',
      headers: { 'x-mailway-token': 'secreto-webmail-llaves' },
      payload: { codigo },
    });
    assert.equal(canje.statusCode, 200, canje.body);
    return canje.json() as { contrasena: string; sesion: string };
  };
  try {
    let cookie = await entrarEnMiBuzon(ctx.app, buzon.email, buzon.password);
    const aut = new Autenticador();
    const reg = await registrarEn(ctx.app, '/api/portal', cookie, aut);
    const llaveId = reg.json().llave.id as string;

    // 1) Cambio de contraseña.
    const primera = await canjear(aut);
    assert.equal(await motorAcepta(buzon.email, primera.contrasena), true);
    const cambio = await ctx.app.inject({
      method: 'POST',
      url: '/api/portal/password',
      headers: { cookie },
      payload: { current: buzon.password, next: 'otra-clave-del-buzon-larga' },
    });
    assert.equal(cambio.statusCode, 200, cambio.body);
    await retirarSesionesWebmailPendientes();
    assert.equal(await motorAcepta(buzon.email, primera.contrasena), false);
    cookie = await entrarEnMiBuzon(ctx.app, buzon.email, 'otra-clave-del-buzon-larga');

    // 2) Caducidad (12 h): el vigilante la retira.
    const segunda = await canjear(aut);
    db.prepare('UPDATE webmail_passkey_sessions SET expires_at = ? WHERE id = ?').run(Date.now() - 1, segunda.sesion);
    await retirarSesionesWebmailPendientes();
    assert.equal(await motorAcepta(buzon.email, segunda.contrasena), false);

    // 3) Suspender el buzón.
    const suspendida = await canjear(aut);
    db.prepare("UPDATE mailboxes SET status = 'suspended' WHERE id = ?").run(buzon.mailboxId);
    await retirarSesionesWebmailPendientes();
    db.prepare("UPDATE mailboxes SET status = 'active' WHERE id = ?").run(buzon.mailboxId);
    assert.equal(await motorAcepta(buzon.email, suspendida.contrasena), false);

    // 4) Borrar la llave.
    const tercera = await canjear(aut);
    const borrada = await ctx.app.inject({ method: 'DELETE', url: `/api/portal/llaves/${llaveId}`, headers: { cookie } });
    assert.equal(borrada.statusCode, 200, borrada.body);
    await retirarSesionesWebmailPendientes();
    assert.equal(await motorAcepta(buzon.email, tercera.contrasena), false);
  } finally {
    config.webmailToken = anterior;
    setInstanceSettings({ webmailUrl: '' });
  }
});

test('webmail: Roundcube pregunta a qué «Mi buzón» mandar al titular', async () => {
  const { ctx } = await buzonDePrueba('portal');
  const anterior = config.webmailToken;
  config.webmailToken = 'secreto-webmail-llaves';
  setInstanceSettings({ webmailUrl: 'https://webmail.mailway.test', panelUrl: 'https://panel.mailway.test' });
  const pedir = (host: string, token = 'secreto-webmail-llaves') =>
    ctx.app.inject({
      method: 'GET',
      url: `/api/webmail/llave/portal?host=${encodeURIComponent(host)}`,
      headers: { 'x-mailway-token': token },
    });
  try {
    const general = await pedir('webmail.mailway.test');
    assert.equal(general.statusCode, 200, general.body);
    assert.equal(general.json().portal, 'https://panel.mailway.test');
    assert.equal((await pedir('webmail.desconocido.example')).statusCode, 404);
    assert.equal((await pedir('webmail.mailway.test', 'otro')).statusCode, 401);
  } finally {
    config.webmailToken = anterior;
    setInstanceSettings({ webmailUrl: '', panelUrl: '' });
  }
});

/* ------------------------------- Bulwark ---------------------------------- */

/*
 * Bulwark también ofrece «Usar llave de acceso»: su pasarela
 * (deploy/bulwark/nginx/mailway.js) pregunta el «Mi buzón» con
 * webmail=bulwark, el titular vuelve a /_mailway/llave del mismo nombre con el
 * código y el estado, y la pasarela lo canjea diciendo su nombre (`host`).
 * Roundcube sigue igual: sin el parámetro, un webmail de Bulwark no es suyo.
 */

const TOKEN_WEBMAIL = 'secreto-webmail-llaves';
const GENERAL = 'webmail.mailway.test';

/** Nombre propio activo (webmail o panel de marca blanca) de un cliente. */
function nombrePropio(clientId: string, hostname: string, kind: 'webmail' | 'panel'): void {
  db.prepare(
    `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`,
  ).run(`cdm_${crypto.randomBytes(6).toString('hex')}`, clientId, hostname, kind, Date.now(), Date.now());
}

/**
 * Bulwark en servicio para estos clientes mientras dura `fn`: configurado y
 * con un motor que parece Stalwart 0.16, también cuando el panel le pregunta
 * la versión al abrir la sesión del webmail.
 */
async function conBulwark(clientes: string[], fn: () => Promise<void>): Promise<void> {
  const bulwarkOriginal = { ...config.bulwark };
  const tokenOriginal = config.webmailToken;
  const motor = motorDemo();
  config.bulwark.url = 'http://bulwark.prueba:3000';
  config.bulwark.adminPassword = 'clave-de-bulwark';
  config.bulwark.backendUrl = 'http://mailway-bulwark-gw:8080';
  config.webmailToken = TOKEN_WEBMAIL;
  motor.detectApi = async () => 'jmap016';
  anotarApiDelMotor('jmap016');
  setInstanceSettings({ webmailUrl: `https://${GENERAL}`, panelUrl: 'https://panel.mailway.test' });
  const elegir = db.prepare('UPDATE clients SET webmail_motor = ? WHERE id = ?');
  for (const id of clientes) elegir.run('bulwark', id);
  try {
    await fn();
  } finally {
    for (const id of clientes) elegir.run('roundcube', id);
    Reflect.deleteProperty(motor, 'detectApi');
    Object.assign(config.bulwark, bulwarkOriginal);
    config.webmailToken = tokenOriginal;
    olvidarApiDelMotorParaPruebas();
    setInstanceSettings({ webmailUrl: '', panelUrl: '' });
  }
}

/** Lo que pregunta el webmail (Roundcube o la pasarela de Bulwark) con el secreto compartido. */
function webmailPide(app: App, metodo: 'GET' | 'POST', url: string, payload?: object, token: string | null = TOKEN_WEBMAIL) {
  return app.inject({
    method: metodo,
    url,
    headers: token === null ? {} : { 'x-mailway-token': token },
    ...(payload ? { payload } : {}),
  });
}

test('webmail: la pasarela de Bulwark pregunta su «Mi buzón» con webmail=bulwark; Roundcube, como siempre', async () => {
  const { ctx, cliente, dominio } = await buzonDePrueba('bulwark-portal');
  const propio = `webmail.${dominio.domain}`;
  nombrePropio(cliente.clientId, propio, 'webmail');
  nombrePropio(cliente.clientId, `panel.${dominio.domain}`, 'panel');
  // Otra empresa que sigue con Roundcube, con su webmail propio.
  const otra = await buzonDePrueba('roundcube-portal');
  const deRoundcube = `webmail.${otra.dominio.domain}`;
  nombrePropio(otra.cliente.clientId, deRoundcube, 'webmail');

  const portal = (host: string, webmail?: string, token?: string | null) =>
    webmailPide(
      ctx.app,
      'GET',
      `/api/webmail/llave/portal?host=${encodeURIComponent(host)}${webmail === undefined ? '' : `&webmail=${webmail}`}`,
      undefined,
      token,
    );

  await conBulwark([cliente.clientId], async () => {
    const bulwark = await portal(propio, 'bulwark');
    assert.equal(bulwark.statusCode, 200, bulwark.body);
    assert.deepEqual(bulwark.json(), { portal: `https://panel.${dominio.domain}` });
    assert.equal(bulwark.headers['cache-control'], 'no-store');
    assert.equal((await portal(propio.toUpperCase(), 'bulwark')).statusCode, 200);

    // Sin el parámetro (o con roundcube) es la pregunta de Roundcube: dentro
    // de Bulwark (/roundcube/) no debe ofrecer el botón.
    for (const webmail of [undefined, 'roundcube']) {
      const res = await portal(propio, webmail);
      assert.equal(res.statusCode, 404, `${webmail}: ${res.body}`);
    }
    // El webmail de una empresa con Roundcube no es de Bulwark, y sigue igual para Roundcube.
    assert.equal((await portal(deRoundcube, 'bulwark')).statusCode, 404);
    assert.equal((await portal(deRoundcube)).json().portal, 'https://panel.mailway.test');
    // La dirección general es de los dos: el acceso único lleva a cada titular al suyo.
    assert.equal((await portal(GENERAL, 'bulwark')).json().portal, 'https://panel.mailway.test');
    assert.equal((await portal(GENERAL)).json().portal, 'https://panel.mailway.test');
    assert.equal((await portal('webmail.desconocido.example', 'bulwark')).statusCode, 404);

    // Un valor desconocido se rechaza; sin el secreto, nada.
    assert.equal((await portal(propio, 'otro')).statusCode, 400);
    const sinToken = await portal(propio, 'bulwark', 'otro');
    assert.equal(sinToken.statusCode, 401);
    assert.equal(sinToken.json().code, 'webmail_token_invalid');

    // Si Bulwark deja de estar en servicio, ese nombre vuelve a Roundcube.
    anotarApiDelMotor('rest015');
    try {
      assert.equal((await portal(propio, 'bulwark')).statusCode, 404);
      assert.equal((await portal(propio)).json().portal, `https://panel.${dominio.domain}`);
      // Y sin Bulwark no hay acceso único: la general, solo de Roundcube.
      assert.equal((await portal(GENERAL, 'bulwark')).statusCode, 404);
    } finally {
      anotarApiDelMotor('jmap016');
    }
  });
});

test('webmail: con la llave en la dirección general, cada titular vuelve a su correo web', async () => {
  const conBulwarkElegido = await buzonDePrueba('unico-bulwark');
  const conRoundcube = await buzonDePrueba('unico-roundcube');
  await conBulwark([conBulwarkElegido.cliente.clientId], async () => {
    for (const [caso, esperado] of [
      [conBulwarkElegido, null],
      [conRoundcube, 'roundcube'],
    ] as const) {
      const { ctx, buzon } = caso;
      const cookie = await entrarEnMiBuzon(ctx.app, buzon.email, buzon.password);
      const aut = new Autenticador();
      assert.equal((await registrarEn(ctx.app, '/api/portal', cookie, aut)).statusCode, 200);
      const estado = crypto.randomBytes(24).toString('base64url');
      const res = await entrarCon(ctx.app, '/api/portal', aut, { webmail: GENERAL, estado, correoWeb: 'bulwark' });
      assert.equal(res.statusCode, 200, res.body);
      const url = new URL(res.json().webmailUrl as string);
      assert.equal(`${url.origin}${url.pathname}`, `https://${GENERAL}/_mailway/llave`);
      assert.equal(url.searchParams.get('estado'), estado);
      assert.equal(url.searchParams.get('correo'), esperado);

      const canje = await webmailPide(ctx.app, 'POST', '/api/webmail/llave', { codigo: url.searchParams.get('codigo'), host: GENERAL });
      assert.equal(canje.statusCode, 200, canje.body);
      assert.equal(canje.json().usuario, buzon.email);
    }
  });
});

test('webmail: la llave abre Bulwark por su pasarela, y el código solo se canjea en su nombre', async () => {
  const { ctx, cliente, dominio, buzon } = await buzonDePrueba('bulwark-entrar');
  const propio = `webmail.${dominio.domain}`;
  nombrePropio(cliente.clientId, propio, 'webmail');
  nombrePropio(cliente.clientId, `panel.${dominio.domain}`, 'panel');
  // Otra empresa con Bulwark: su webmail no es del titular.
  const otra = await buzonDePrueba('bulwark-ajeno');
  const ajeno = `webmail.${otra.dominio.domain}`;
  nombrePropio(otra.cliente.clientId, ajeno, 'webmail');
  // Y otra con Roundcube.
  const conRoundcube = await buzonDePrueba('roundcube-ajeno');
  const deRoundcube = `webmail.${conRoundcube.dominio.domain}`;
  nombrePropio(conRoundcube.cliente.clientId, deRoundcube, 'webmail');

  await conBulwark([cliente.clientId, otra.cliente.clientId], async () => {
    const cookie = await entrarEnMiBuzon(ctx.app, buzon.email, buzon.password);
    const aut = new Autenticador();
    assert.equal((await registrarEn(ctx.app, '/api/portal', cookie, aut)).statusCode, 200);

    // «Mi buzón» dice en qué nombre sirven las llaves para su webmail (antes, nada con Bulwark).
    const lista = await ctx.app.inject({ method: 'GET', url: '/api/portal/llaves', headers: { cookie } });
    assert.equal(lista.statusCode, 200, lista.body);
    assert.equal(lista.json().portalCorreoWeb, `https://panel.${dominio.domain}`);

    const estado = crypto.randomBytes(24).toString('base64url');
    const entrar = (extra: Record<string, unknown>) => entrarCon(ctx.app, '/api/portal', aut, extra);

    // Sin el estado no hay sesión del webmail, tampoco con Bulwark.
    const sinEstado = await entrar({ webmail: propio, correoWeb: 'bulwark' });
    assert.equal(sinEstado.statusCode, 400, sinEstado.body);
    assert.equal(sinEstado.json().code, 'passkey_state');
    const tipoMalo = await entrar({ webmail: propio, estado, correoWeb: 'otro' });
    assert.equal(tipoMalo.statusCode, 400, tipoMalo.body);

    // Nombres que no son un Bulwark suyo: entra en «Mi buzón», sin vuelta al webmail.
    for (const [webmail, correoWeb] of [
      [ajeno, 'bulwark'],
      [deRoundcube, 'bulwark'],
      // El suyo, pero como Roundcube: Roundcube dentro de Bulwark no abre sesión.
      [propio, undefined],
      [propio, 'roundcube'],
    ] as const) {
      const res = await entrar({ webmail, estado, ...(correoWeb ? { correoWeb } : {}) });
      assert.equal(res.statusCode, 200, `${webmail} ${correoWeb}: ${res.body}`);
      assert.equal(res.json().webmailUrl, undefined, `${webmail} ${correoWeb}`);
    }
    const abiertas = db.prepare('SELECT COUNT(*) AS c FROM webmail_passkey_sessions WHERE mailbox_id = ?');
    assert.equal((abiertas.get(buzon.mailboxId) as { c: number }).c, 0);

    // Su webmail de Bulwark: vuelve a /_mailway/llave de ese nombre con el código y el estado.
    const nuevoCodigo = async () => {
      const res = await entrar({ webmail: propio, estado, correoWeb: 'bulwark' });
      assert.equal(res.statusCode, 200, res.body);
      const url = new URL(res.json().webmailUrl as string);
      assert.equal(url.origin, `https://${propio}`);
      assert.equal(url.pathname, '/_mailway/llave');
      assert.deepEqual([...url.searchParams.keys()], ['codigo', 'estado']);
      assert.equal(url.searchParams.get('estado'), estado);
      const codigo = url.searchParams.get('codigo')!;
      assert.match(codigo, /^[A-Za-z0-9_-]{43}$/);
      return codigo;
    };
    const canjear = (payload: object) => webmailPide(ctx.app, 'POST', '/api/webmail/llave', payload);
    const ultimoRegistro = () =>
      db
        .prepare("SELECT client_id, detail FROM audit_log WHERE action = 'webmail.login_passkey' ORDER BY id DESC LIMIT 1")
        .get() as { client_id: string; detail: string } | undefined;

    // a) Canjeado desde otro nombre: como un código que no vale, y sin gastarlo.
    const codigo = await nuevoCodigo();
    for (const host of [ajeno, deRoundcube, GENERAL, '']) {
      const res = await canjear({ codigo, host });
      assert.equal(res.statusCode, 404, `${host}: ${res.body}`);
      assert.equal(res.json().code, 'passkey_code_invalid');
    }
    const fila = db.prepare('SELECT webmail_host, exchanged_at, secret_enc FROM webmail_passkey_sessions WHERE mailbox_id = ?').get(
      buzon.mailboxId,
    ) as { webmail_host: string; exchanged_at: number | null; secret_enc: string | null };
    assert.equal(fila.webmail_host, propio);
    assert.equal(fila.exchanged_at, null);
    assert.ok(fila.secret_enc);

    // b) En su nombre (sin distinguir mayúsculas): las credenciales, una vez.
    const canje = await canjear({ codigo, host: propio.toUpperCase() });
    assert.equal(canje.statusCode, 200, canje.body);
    assert.equal(canje.headers['cache-control'], 'no-store');
    const datos = canje.json() as { usuario: string; contrasena: string; sesion: string; expira: number };
    assert.deepEqual(Object.keys(datos).sort(), ['contrasena', 'expira', 'sesion', 'usuario']);
    assert.equal(datos.usuario, buzon.email);
    assert.ok(datos.expira > Date.now() && datos.expira <= Date.now() + 12 * 3600_000);
    assert.equal(await motorAcepta(buzon.email, datos.contrasena), true);
    const registro = ultimoRegistro();
    assert.equal(registro?.client_id, cliente.clientId);
    assert.deepEqual(JSON.parse(registro!.detail), { email: buzon.email, webmail: 'bulwark' });
    const otraVez = await canjear({ codigo, host: propio });
    assert.equal(otraVez.statusCode, 404);
    assert.equal(otraVez.json().code, 'passkey_code_invalid');

    // c) Con «Recordarme»: 7 días, también con Bulwark.
    const recordado = await canjear({ codigo: await nuevoCodigo(), host: propio, recordar: true });
    assert.equal(recordado.statusCode, 200, recordado.body);
    assert.ok(Math.abs(recordado.json().expira - (Date.now() + 7 * 24 * 3600_000)) < 10_000);
    assert.deepEqual(JSON.parse(ultimoRegistro()!.detail), { email: buzon.email, recordar: true, webmail: 'bulwark' });

    // d) Sin `host` (lo que manda Roundcube), como siempre: no se comprueba el nombre.
    const sinHost = await canjear({ codigo: await nuevoCodigo() });
    assert.equal(sinHost.statusCode, 200, sinHost.body);

    // e) Una sesión de Roundcube (la dirección general) con `host`: el mismo
    // vínculo; la Actividad no la anota como Bulwark.
    const vueltaRoundcube = await entrar({ webmail: GENERAL, estado });
    assert.equal(vueltaRoundcube.statusCode, 200, vueltaRoundcube.body);
    const codigoRoundcube = new URL(vueltaRoundcube.json().webmailUrl as string).searchParams.get('_codigo')!;
    assert.equal((await canjear({ codigo: codigoRoundcube, host: propio })).statusCode, 404);
    assert.equal((await canjear({ codigo: codigoRoundcube, host: GENERAL })).statusCode, 200);
    assert.deepEqual(JSON.parse(ultimoRegistro()!.detail), { email: buzon.email });
  });
});
