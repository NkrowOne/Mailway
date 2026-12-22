import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { exigeCuentaNubimio } from '../src/modules/cuentaobligatoria';
import { Autenticador } from './autenticador';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * La cuenta Nubimio como único acceso de quien administra un cliente: con la
 * cuenta conectada, el usuario del panel de un cliente enlazado a Skyway no
 * accede por ninguna vía local (contraseña, llave de acceso, enlace de
 * bienvenida ni restablecimiento). Los titulares de buzón y los clientes sin
 * enlazar no cambian; la administración, desde que accede con la cuenta
 * (`cuenta-nubimio.test.ts`).
 */

const ADMIN = 'admin@mailway.test';
const CLAVE_ADMIN = 'clave-admin-segura';
const CLAVE_CLIENTE = 'clave-cliente-segura';
const CODIGO = 'nubimio_account_required';
const URL_CUENTA = 'https://skyway.nubimio.test';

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
const conAdmin = () => ({ cookie: ctx.adminCookie });
let ipSeq = 0;
const nuevaIp = () => `10.66.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;
let refSeq = 0;

/* -------------------------------- Ayudas ---------------------------------- */

async function conectar(url = URL_CUENTA): Promise<void> {
  const res = await ctx.app.inject({ method: 'PUT', url: '/api/integrations/cuenta-nubimio', headers: conToken(), payload: { url } });
  assert.equal(res.statusCode, 200, res.body);
}

function exigir(valor: unknown, headers: Record<string, string> = conAdmin()) {
  return ctx.app.inject({
    method: 'PUT',
    url: '/api/integrations/cuenta-nubimio/clientes',
    headers,
    payload: valor === undefined ? {} : { exigir: valor },
  });
}

/** Deja la instancia como cada prueba la necesita: conectada o no, con la regla activa o no. */
async function preparar(estado: { conectada: boolean; exigir: boolean }): Promise<void> {
  await conectar(estado.conectada ? URL_CUENTA : '');
  const res = await exigir(estado.exigir);
  assert.equal(res.statusCode, 200, res.body);
}

/** Enlaza el cliente a Skyway, como hace su integración con el token. */
async function enlazar(clientId: string): Promise<void> {
  const res = await ctx.app.inject({
    method: 'PUT',
    url: `/api/integrations/clients/${clientId}/link`,
    headers: conToken(),
    payload: { externalRef: `skyway:project:obligatoria-${++refSeq}` },
  });
  assert.equal(res.statusCode, 200, res.body);
}

function login(email: string, password: string) {
  return ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, remoteAddress: nuevaIp() });
}

function me(cookie: string) {
  return ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
}

async function sesionViva(cookie: string): Promise<boolean> {
  return (await me(cookie)).json().user !== null;
}

function usuarioDe(email: string): { id: string; password_hash: string; client_id: string } {
  return db.prepare('SELECT id, password_hash, client_id FROM users WHERE email = ?').get(email) as {
    id: string;
    password_hash: string;
    client_id: string;
  };
}

function sesionesDe(userId: string): { origen: string }[] {
  return db.prepare('SELECT origen FROM sessions WHERE user_id = ?').all(userId) as { origen: string }[];
}

function ultimoRechazo(): { email: string; via: string; motivo: string } {
  const fila = db
    .prepare("SELECT detail FROM audit_log WHERE action = 'auth.login_rechazado' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string } | undefined;
  assert.ok(fila, 'el intento rechazado debe quedar anotado');
  return JSON.parse(fila.detail);
}

/** Rechazo de una vía local de acceso: 403 con el código y sin cookie de sesión. */
function esRechazo(res: { statusCode: number; body: string; headers: Record<string, unknown>; json: () => any }): void {
  assert.equal(res.statusCode, 403, res.body);
  assert.equal(res.json().code, CODIGO);
  assert.equal(res.json().error, 'Accede con tu cuenta Nubimio.');
  assert.equal(res.headers['set-cookie'], undefined, 'no debe abrir sesión');
}

/** Rechazo de una operación de gestión que ya no tiene sentido: 409 con el código. */
function noProcede(res: { statusCode: number; body: string; json: () => any }, texto: RegExp): void {
  assert.equal(res.statusCode, 409, res.body);
  assert.equal(res.json().code, CODIGO);
  assert.match(res.json().error, texto);
}

function invitar(clientId: string, email: string) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/clients/${clientId}/invites`,
    headers: conAdmin(),
    payload: { email, name: 'Persona de contacto' },
  });
}

function tokenDeEnlace(url: string, ruta: 'bienvenida' | 'restablecer' | 'acceso'): string {
  const match = new RegExp(`/${ruta}/([A-Za-z0-9_-]+)$`).exec(url);
  assert.ok(match, `la URL debe acabar en /${ruta}/<token>: ${url}`);
  return match[1]!;
}

function pedirRestablecimiento(clientId: string, userId: string) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/clients/${clientId}/users/${userId}/password-reset`,
    headers: conAdmin(),
    payload: {},
  });
}

/** El acceso de un solo uso que pide Skyway, canjeado: la cookie de la sesión abierta con la cuenta. */
async function accesoConCuenta(clientId: string, email: string): Promise<string> {
  const emitido = await ctx.app.inject({
    method: 'POST',
    url: `/api/integrations/clients/${clientId}/sso`,
    headers: conToken(),
    payload: { email },
  });
  assert.equal(emitido.statusCode, 200, emitido.body);
  const canje = await ctx.app.inject({
    method: 'POST',
    url: `/api/sso/${tokenDeEnlace(emitido.json().url, 'acceso')}/redeem`,
    payload: {},
    remoteAddress: nuevaIp(),
  });
  assert.equal(canje.statusCode, 200, canje.body);
  return cookieFrom(canje);
}

async function registrarLlave(cookie: string, aut: Autenticador) {
  const op = await ctx.app.inject({ method: 'POST', url: '/api/auth/llaves/opciones', headers: { cookie }, payload: {} });
  if (op.statusCode !== 200) return op;
  const { desafio, opciones } = op.json();
  return ctx.app.inject({
    method: 'POST',
    url: '/api/auth/llaves',
    headers: { cookie },
    payload: { desafio, respuesta: aut.registro(opciones) },
  });
}

async function entrarConLlave(aut: Autenticador) {
  const ip = nuevaIp();
  const op = await ctx.app.inject({ method: 'POST', url: '/api/auth/llave/opciones', payload: {}, remoteAddress: ip });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  return ctx.app.inject({
    method: 'POST',
    url: '/api/auth/llave/entrar',
    payload: { desafio, respuesta: aut.acceso(opciones) },
    remoteAddress: ip,
  });
}

async function info(): Promise<{ features: Record<string, unknown> }> {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/integrations/info', headers: conToken() });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

async function estadoPublico(): Promise<{ cuentaNubimio: unknown }> {
  return (await ctx.app.inject({ method: 'GET', url: '/api/setup/status' })).json();
}

/* ------------------------------ El ajuste --------------------------------- */

test('por defecto está activo: al conectar la cuenta, la regla entra en vigor y se anuncia', async () => {
  // Sin conectar: el ajuste ya dice que sí, pero no hay cuenta que exigir.
  let cuenta = await ctx.app.inject({ method: 'GET', url: '/api/integrations/cuenta-nubimio', headers: conToken() });
  assert.deepEqual(cuenta.json(), { url: '', nombre: 'Nubimio', adminSso: true, exigirClientes: true });
  assert.equal((await info()).features.cuentaNubimioObligatoria, false);
  assert.equal((await estadoPublico()).cuentaNubimio, null);

  await conectar();
  cuenta = await ctx.app.inject({ method: 'GET', url: '/api/integrations/cuenta-nubimio', headers: conToken() });
  assert.deepEqual(cuenta.json(), { url: URL_CUENTA, nombre: 'Nubimio', adminSso: true, exigirClientes: true });
  assert.equal((await info()).features.cuentaNubimioObligatoria, true);
  // La pantalla de acceso, sin sesión, sabe que tiene que ordenar sus tres accesos.
  assert.deepEqual((await estadoPublico()).cuentaNubimio, { url: URL_CUENTA, nombre: 'Nubimio', exigeClientes: true, accesoLocal: true });
});

test('a quién se le exige: solo al usuario de un cliente enlazado, con la cuenta conectada y el ajuste activo', async () => {
  await preparar({ conectada: true, exigir: true });
  const enlazado = await createClient(ctx, { name: 'Regla Enlazado', withUser: true });
  await enlazar(enlazado.clientId);
  const suelto = await createClient(ctx, { name: 'Regla Suelto', withUser: true });
  const deEnlazado = { id: 'usr_x', role: 'client' as const, clientId: enlazado.clientId };

  assert.equal(exigeCuentaNubimio(deEnlazado), true);
  assert.equal(exigeCuentaNubimio({ id: 'usr_x', role: 'client', clientId: suelto.clientId }), false);
  // A la administración, no mientras no haya accedido con la cuenta.
  assert.equal(exigeCuentaNubimio({ id: 'usr_x', role: 'admin', clientId: null }), false);
  assert.equal(exigeCuentaNubimio({ id: 'usr_x', role: 'admin', clientId: enlazado.clientId }), false);
  assert.equal(exigeCuentaNubimio({ id: 'usr_x', role: 'client', clientId: null }), false);
  assert.equal(exigeCuentaNubimio({ id: 'usr_x', role: 'client', clientId: 'cli_no_existe' }), false);

  await preparar({ conectada: true, exigir: false });
  assert.equal(exigeCuentaNubimio(deEnlazado), false);
  await preparar({ conectada: false, exigir: true });
  assert.equal(exigeCuentaNubimio(deEnlazado), false);

  // La ficha del cliente lo dice, para no ofrecer contraseñas ni enlaces.
  await preparar({ conectada: true, exigir: true });
  const ficha = (id: string) => ctx.app.inject({ method: 'GET', url: `/api/clients/${id}`, headers: conAdmin() });
  assert.equal((await ficha(enlazado.clientId)).json().client.cuentaNubimioObligatoria, true);
  assert.equal((await ficha(suelto.clientId)).json().client.cuentaNubimioObligatoria, false);
});

/* --------------------------- Contraseña y llave --------------------------- */

test('cliente enlazado: la contraseña correcta no abre sesión (403) y la incorrecta responde como siempre (401)', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail } = await createClient(ctx, { name: 'Clave Enlazado', withUser: true });
  const email = userEmail!;
  await enlazar(clientId);
  const usuario = usuarioDe(email);
  const intentosDe = () =>
    (db.prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ?').get(`email:${email}`) as { c: number }).c;

  const buena = await login(email, CLAVE_CLIENTE);
  esRechazo(buena);
  assert.equal(sesionesDe(usuario.id).length, 0, 'ni una sesión para ese usuario');
  assert.deepEqual(ultimoRechazo(), { email, via: 'contrasena', motivo: 'cuenta-nubimio' });
  // No es un fallo de credenciales: no gasta intentos.
  assert.equal(intentosDe(), 0);

  // Quien no sabe la contraseña no se entera de nada: la misma respuesta que
  // un correo que no existe y que un cliente sin enlazar.
  const mala = await login(email, 'no-es-la-clave');
  assert.equal(mala.statusCode, 401, mala.body);
  assert.equal(mala.headers['set-cookie'], undefined);
  const inexistente = await login('nadie@cliente.test', 'no-es-la-clave');
  assert.deepEqual(mala.json(), inexistente.json());
  assert.deepEqual(mala.json(), { error: 'El correo electrónico o la contraseña no son correctos.', code: 'bad_credentials' });
  assert.equal(intentosDe(), 1, 'el fallo cuenta para el límite como siempre');
  const suelto = await createClient(ctx, { name: 'Clave Suelto', withUser: true });
  assert.deepEqual((await login(suelto.userEmail!, 'no-es-la-clave')).json(), mala.json());
});

test('cliente enlazado: su llave de acceso tampoco abre sesión, y con la cuenta no gestiona contraseña ni llaves locales', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail, userCookie } = await createClient(ctx, { name: 'Llave Enlazado', withUser: true });
  const email = userEmail!;
  // La llave es de antes de enlazarlo, cuando el acceso local era el suyo.
  const aut = new Autenticador();
  const registrada = await registrarLlave(userCookie!, aut);
  assert.equal(registrada.statusCode, 200, registrada.body);
  assert.equal((await entrarConLlave(aut)).statusCode, 200);

  await enlazar(clientId);
  const usuario = usuarioDe(email);
  assert.equal(sesionesDe(usuario.id).length, 0, 'enlazarlo cierra sus sesiones locales');

  const conLlave = await entrarConLlave(aut);
  esRechazo(conLlave);
  assert.equal(sesionesDe(usuario.id).length, 0);
  assert.deepEqual(ultimoRechazo(), { email, via: 'llave', motivo: 'cuenta-nubimio' });

  // Con la sesión abierta con la cuenta: es suya y no es delegada, pero una
  // contraseña o una llave locales ya no le servirían para acceder.
  const cookie = await accesoConCuenta(clientId, email);
  const yo = (await me(cookie)).json();
  assert.deepEqual(yo.via, { kind: 'session', origen: 'nubimio', delegada: false });
  assert.equal(yo.user.cuentaNubimioObligatoria, true);

  const clave = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/password',
    headers: { cookie },
    payload: { currentPassword: CLAVE_CLIENTE, newPassword: 'otra-clave-bien-larga' },
  });
  noProcede(clave, /Accedes a este panel con tu cuenta Nubimio/);
  assert.equal(usuarioDe(email).password_hash, usuario.password_hash, 'la contraseña no cambia');

  const otra = await registrarLlave(cookie, new Autenticador());
  noProcede(otra, /llaves de acceso/);
  const alta = await ctx.app.inject({ method: 'POST', url: '/api/auth/llaves', headers: { cookie }, payload: { desafio: 'x', respuesta: {} } });
  noProcede(alta, /llaves de acceso/);
  // Las que tenía se ven y se pueden eliminar; la lista no ofrece añadir otra.
  const lista = await ctx.app.inject({ method: 'GET', url: '/api/auth/llaves', headers: { cookie } });
  assert.equal(lista.statusCode, 200, lista.body);
  assert.equal(lista.json().llaves.length, 1);
  assert.equal(lista.json().altaAqui, false);
  const borrada = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/auth/llaves/${lista.json().llaves[0].id}`,
    headers: { cookie },
  });
  assert.equal(borrada.statusCode, 200, borrada.body);
});

/* ----------------------- Bienvenida y restablecimiento --------------------- */

test('enlace de bienvenida: no se crea para un cliente enlazado (409) y uno emitido antes no abre nada (403)', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail } = await createClient(ctx, { name: 'Bienvenida Enlazado', withUser: true });
  const existente = userEmail!;
  const nuevo = `nueva-${Date.now()}@bienvenida.test`;
  // Emitidos antes de enlazarlo: uno para quien ya tiene usuario y otro para alguien nuevo.
  const paraExistente = await invitar(clientId, existente);
  assert.equal(paraExistente.statusCode, 200, paraExistente.body);
  const paraNuevo = await invitar(clientId, nuevo);
  assert.equal(paraNuevo.statusCode, 200, paraNuevo.body);
  const tokenExistente = tokenDeEnlace(paraExistente.json().invite.url, 'bienvenida');
  const tokenNuevo = tokenDeEnlace(paraNuevo.json().invite.url, 'bienvenida');

  await enlazar(clientId);
  const antes = usuarioDe(existente);

  noProcede(await invitar(clientId, `otra-${Date.now()}@bienvenida.test`), /No necesita un enlace de bienvenida/);
  // Tampoco se vuelve a enviar el que estaba pendiente.
  const reenvio = await ctx.app.inject({
    method: 'GET',
    url: `/api/clients/${clientId}/invites/${paraNuevo.json().invite.id}/url`,
    headers: conAdmin(),
  });
  noProcede(reenvio, /No necesita un enlace de bienvenida/);

  for (const token of [tokenExistente, tokenNuevo]) {
    esRechazo(await ctx.app.inject({ method: 'GET', url: `/api/invite/${token}`, remoteAddress: nuevaIp() }));
    const aceptar = await ctx.app.inject({
      method: 'POST',
      url: `/api/invite/${token}/accept`,
      payload: { name: 'Persona Nueva', password: 'una-clave-nueva-larga' },
      remoteAddress: nuevaIp(),
    });
    esRechazo(aceptar);
  }
  assert.deepEqual(ultimoRechazo(), { email: nuevo, via: 'bienvenida', motivo: 'cuenta-nubimio' });
  // Ni contraseña nueva, ni sesión, ni usuario nuevo, ni enlace gastado.
  assert.equal(usuarioDe(existente).password_hash, antes.password_hash);
  assert.equal(sesionesDe(antes.id).length, 0);
  assert.equal(db.prepare('SELECT 1 FROM users WHERE email = ?').get(nuevo), undefined);
  const aceptadas = db
    .prepare('SELECT COUNT(*) AS c FROM client_invites WHERE client_id = ? AND accepted_at IS NOT NULL')
    .get(clientId) as { c: number };
  assert.equal(aceptadas.c, 0);
});

test('restablecimiento y gestión de usuarios: sin contraseñas locales para un cliente enlazado', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail } = await createClient(ctx, { name: 'Restablecer Enlazado', withUser: true });
  const email = userEmail!;
  await createDomain(ctx, clientId);
  const antes = usuarioDe(email);
  // Emitido antes de enlazarlo.
  const emitido = await pedirRestablecimiento(clientId, antes.id);
  assert.equal(emitido.statusCode, 200, emitido.body);
  const token = tokenDeEnlace(emitido.json().reset.url, 'restablecer');

  await enlazar(clientId);

  noProcede(await pedirRestablecimiento(clientId, antes.id), /La contraseña se recupera en Skyway/);
  esRechazo(await ctx.app.inject({ method: 'GET', url: `/api/password-reset/${token}`, remoteAddress: nuevaIp() }));
  const usar = await ctx.app.inject({
    method: 'POST',
    url: `/api/password-reset/${token}`,
    payload: { password: 'una-clave-nueva-larga' },
    remoteAddress: nuevaIp(),
  });
  esRechazo(usar);
  assert.deepEqual(ultimoRechazo(), { email, via: 'restablecimiento', motivo: 'cuenta-nubimio' });
  assert.equal(usuarioDe(email).password_hash, antes.password_hash, 'la contraseña no cambia');
  assert.equal(sesionesDe(antes.id).length, 0);
  const fila = db.prepare('SELECT used_at FROM panel_password_resets WHERE user_id = ?').get(antes.id) as { used_at: number | null };
  assert.equal(fila.used_at, null, 'el enlace no se gasta');

  // La administración tampoco le pone ni le genera una contraseña…
  const cambiar = (payload: Record<string, unknown>) =>
    ctx.app.inject({ method: 'PATCH', url: `/api/clients/${clientId}/users/${antes.id}`, headers: conAdmin(), payload });
  noProcede(await cambiar({ generatePassword: true }), /La contraseña se recupera en Skyway/);
  noProcede(await cambiar({ password: 'una-clave-nueva-larga' }), /La contraseña se recupera en Skyway/);
  // …ni junto a otro cambio: la petición entera se rechaza.
  noProcede(await cambiar({ name: 'No Debe Cambiar', password: 'una-clave-nueva-larga' }), /Skyway/);
  assert.equal(usuarioDe(email).password_hash, antes.password_hash);
  assert.notEqual((db.prepare('SELECT name FROM users WHERE id = ?').get(antes.id) as { name: string }).name, 'No Debe Cambiar');
  // …pero el nombre y la habilitación se siguen gestionando aquí.
  assert.equal((await cambiar({ name: 'Nombre Nuevo' })).statusCode, 200);
  assert.equal((await cambiar({ disabled: true })).statusCode, 200);
  assert.equal((await cambiar({ disabled: false })).statusCode, 200);
  assert.equal((db.prepare('SELECT name FROM users WHERE id = ?').get(antes.id) as { name: string }).name, 'Nombre Nuevo');

  // Tampoco se crea un usuario con contraseña: nacería con una que no abre nada.
  const alta = await ctx.app.inject({
    method: 'POST',
    url: `/api/clients/${clientId}/users`,
    headers: conAdmin(),
    payload: { email: `alta-${Date.now()}@restablecer.test`, name: 'Alta Local' },
  });
  noProcede(alta, /Sus personas se gestionan en Skyway/);
});

/* ------------------------- A quién no se le exige -------------------------- */

test('cliente sin enlazar: conserva todas sus vías locales', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail, userCookie } = await createClient(ctx, { name: 'Suelto Completo', withUser: true });
  const email = userEmail!;
  await createDomain(ctx, clientId);
  const usuario = usuarioDe(email);

  const entrada = await login(email, CLAVE_CLIENTE);
  assert.equal(entrada.statusCode, 200, entrada.body);
  assert.ok(cookieFrom(entrada));
  assert.equal((await me(userCookie!)).json().user.cuentaNubimioObligatoria, false);

  // Llave de acceso: registrarla y acceder con ella.
  const aut = new Autenticador();
  assert.equal((await registrarLlave(userCookie!, aut)).statusCode, 200);
  const conLlave = await entrarConLlave(aut);
  assert.equal(conLlave.statusCode, 200, conLlave.body);

  // Enlace de bienvenida para una persona nueva: crea su acceso y abre sesión.
  const nuevo = `nueva-${Date.now()}@suelto.test`;
  const invitacion = await invitar(clientId, nuevo);
  assert.equal(invitacion.statusCode, 200, invitacion.body);
  const aceptada = await ctx.app.inject({
    method: 'POST',
    url: `/api/invite/${tokenDeEnlace(invitacion.json().invite.url, 'bienvenida')}/accept`,
    payload: { name: 'Persona Nueva', password: 'una-clave-nueva-larga' },
    remoteAddress: nuevaIp(),
  });
  assert.equal(aceptada.statusCode, 200, aceptada.body);
  assert.ok(await sesionViva(cookieFrom(aceptada)));

  // Cambio de contraseña propio y restablecimiento por enlace.
  const cambio = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/password',
    headers: { cookie: userCookie! },
    payload: { currentPassword: CLAVE_CLIENTE, newPassword: 'clave-cambiada-larga' },
  });
  assert.equal(cambio.statusCode, 200, cambio.body);
  const emitido = await pedirRestablecimiento(clientId, usuario.id);
  assert.equal(emitido.statusCode, 200, emitido.body);
  const usado = await ctx.app.inject({
    method: 'POST',
    url: `/api/password-reset/${tokenDeEnlace(emitido.json().reset.url, 'restablecer')}`,
    payload: { password: 'clave-restablecida-larga' },
    remoteAddress: nuevaIp(),
  });
  assert.equal(usado.statusCode, 200, usado.body);
  assert.equal((await login(email, 'clave-restablecida-larga')).statusCode, 200);

  // Y la administración le sigue generando una contraseña o creando usuarios.
  const generada = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${clientId}/users/${usuario.id}`,
    headers: conAdmin(),
    payload: { generatePassword: true },
  });
  assert.equal(generada.statusCode, 200, generada.body);
  assert.ok(generada.json().password);
});

test('la administración que aún no ha accedido con la cuenta conserva su acceso local: contraseña, llave y lo reservado a su sesión', async () => {
  await preparar({ conectada: true, exigir: true });
  const entrada = await login(ADMIN, CLAVE_ADMIN);
  assert.equal(entrada.statusCode, 200, entrada.body);
  const cookie = cookieFrom(entrada);
  const yo = (await me(cookie)).json();
  assert.equal(yo.user.role, 'admin');
  assert.equal(yo.user.cuentaNubimioObligatoria, false);
  assert.deepEqual(yo.via, { kind: 'session', origen: 'local', delegada: false });

  const aut = new Autenticador();
  const registrada = await registrarLlave(cookie, aut);
  assert.equal(registrada.statusCode, 200, registrada.body);
  const conLlave = await entrarConLlave(aut);
  assert.equal(conLlave.statusCode, 200, conLlave.body);
  assert.equal(conLlave.json().user.email, ADMIN);
  await ctx.app.inject({ method: 'DELETE', url: `/api/auth/llaves/${registrada.json().llave.id}`, headers: { cookie } });
});

test('el titular de un buzón accede a «Mi buzón» con su dirección y su contraseña, también en un cliente enlazado', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId } = await createClient(ctx, { name: 'Titular Enlazado' });
  const { domainId } = await createDomain(ctx, clientId);
  const buzon = await createMailbox(ctx, domainId, 'ana');
  await enlazar(clientId);

  const entrada = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: buzon.email, password: buzon.password },
    remoteAddress: nuevaIp(),
  });
  assert.equal(entrada.statusCode, 200, entrada.body);
  const cookie = cookieFrom(entrada);
  assert.ok(cookie);
  const miBuzon = await ctx.app.inject({ method: 'GET', url: '/api/portal/me', headers: { cookie } });
  assert.equal(miBuzon.statusCode, 200, miBuzon.body);
});

test('el acceso de un solo uso que pide Skyway sigue abriendo sesión: es la vía de un cliente enlazado', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail } = await createClient(ctx, { name: 'Acceso Enlazado', withUser: true });
  await enlazar(clientId);
  esRechazo(await login(userEmail!, CLAVE_CLIENTE));

  // Para quien ya tenía usuario y para quien llega por primera vez.
  for (const email of [userEmail!, `nueva-${Date.now()}@acceso.test`]) {
    const cookie = await accesoConCuenta(clientId, email);
    const yo = (await me(cookie)).json();
    assert.equal(yo.user.email, email);
    assert.equal(yo.user.clientId, clientId);
    assert.deepEqual(yo.via, { kind: 'session', origen: 'nubimio', delegada: false });
    // Y con ella gestiona lo suyo.
    const ficha = await ctx.app.inject({ method: 'GET', url: `/api/clients/${clientId}`, headers: { cookie } });
    assert.equal(ficha.statusCode, 200, ficha.body);
  }
});

/* ------------------------- Activar y desactivar ---------------------------- */

test('el ajuste solo lo cambia la sesión local de la administración; desactivado, todo vuelve a funcionar', async () => {
  await preparar({ conectada: true, exigir: true });
  const { clientId, userEmail } = await createClient(ctx, { name: 'Ajuste Enlazado', withUser: true });
  const email = userEmail!;
  await createDomain(ctx, clientId);
  const usuario = usuarioDe(email);
  const restablecimiento = await pedirRestablecimiento(clientId, usuario.id);
  const tokenRestablecer = tokenDeEnlace(restablecimiento.json().reset.url, 'restablecer');
  await enlazar(clientId);
  esRechazo(await login(email, CLAVE_CLIENTE));

  // Ni el token de gestión (Skyway)…
  const conElToken = await exigir(false, conToken());
  assert.equal(conElToken.statusCode, 403, conElToken.body);
  assert.equal(conElToken.json().code, 'session_required');
  // …ni la sesión delegada de la administración que entra con la cuenta…
  const acceso = await ctx.app.inject({
    method: 'POST',
    url: '/api/integrations/cuenta-nubimio/acceso',
    headers: conToken(),
    payload: { email: ADMIN },
  });
  assert.equal(acceso.statusCode, 200, acceso.body);
  const canje = await ctx.app.inject({
    method: 'POST',
    url: `/api/sso/${tokenDeEnlace(acceso.json().url, 'acceso')}/redeem`,
    payload: {},
    remoteAddress: nuevaIp(),
  });
  const delegada = await exigir(false, { cookie: cookieFrom(canje) });
  assert.equal(delegada.statusCode, 403, delegada.body);
  assert.equal(delegada.json().code, 'local_session_required');
  // (Ese acceso retira el local de la administración: aquí se le devuelve.)
  db.prepare('UPDATE users SET cuenta_at = NULL WHERE email = ?').run(ADMIN);
  ctx.adminCookie = cookieFrom(await login(ADMIN, CLAVE_ADMIN));
  // …ni un cliente, ni nadie sin sesión.
  const delCliente = await exigir(false, { cookie: await accesoConCuenta(clientId, email) });
  assert.equal(delCliente.statusCode, 403, delCliente.body);
  assert.equal((await exigir(false, {})).statusCode, 401);
  // Y reconfigurar la conexión con el token no lo toca.
  const reconfigurada = await ctx.app.inject({
    method: 'PUT',
    url: '/api/integrations/cuenta-nubimio',
    headers: conToken(),
    payload: { url: URL_CUENTA, exigirClientes: false },
  });
  assert.equal(reconfigurada.json().exigirClientes, true);
  assert.equal(exigeCuentaNubimio({ id: 'usr_x', role: 'client', clientId }), true);

  // El cuerpo se valida.
  for (const mal of [undefined, 'no', 1, null]) {
    const res = await exigir(mal);
    assert.equal(res.statusCode, 400, `${String(mal)}: ${res.body}`);
  }

  const apagado = await exigir(false);
  assert.equal(apagado.statusCode, 200, apagado.body);
  assert.deepEqual(apagado.json(), { url: URL_CUENTA, nombre: 'Nubimio', adminSso: true, exigirClientes: false });
  const anotado = db
    .prepare("SELECT detail FROM audit_log WHERE action = 'cuenta_nubimio.clientes' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.deepEqual(JSON.parse(anotado.detail), { exigirClientes: false, enVigor: false });
  assert.equal((await info()).features.cuentaNubimioObligatoria, false);
  assert.deepEqual((await estadoPublico()).cuentaNubimio, { url: URL_CUENTA, nombre: 'Nubimio', exigeClientes: false, accesoLocal: true });

  // Con la regla apagada, las vías locales del cliente enlazado vuelven.
  const entrada = await login(email, CLAVE_CLIENTE);
  assert.equal(entrada.statusCode, 200, entrada.body);
  const cookie = cookieFrom(entrada);
  assert.equal((await me(cookie)).json().user.cuentaNubimioObligatoria, false);
  assert.equal((await invitar(clientId, `nueva-${Date.now()}@ajuste.test`)).statusCode, 200);
  assert.equal((await registrarLlave(cookie, new Autenticador())).statusCode, 200);
  // También el enlace que se emitió antes y seguía pendiente.
  const usado = await ctx.app.inject({
    method: 'POST',
    url: `/api/password-reset/${tokenRestablecer}`,
    payload: { password: 'clave-restablecida-larga' },
    remoteAddress: nuevaIp(),
  });
  assert.equal(usado.statusCode, 200, usado.body);
  assert.equal((await login(email, 'clave-restablecida-larga')).statusCode, 200);
  assert.equal((await pedirRestablecimiento(clientId, usuario.id)).statusCode, 200);
});

test('al activarlo se cierran las sesiones locales de los usuarios afectados, no las abiertas con la cuenta ni las de los demás', async () => {
  await preparar({ conectada: true, exigir: false });
  const enlazado = await createClient(ctx, { name: 'Cierre Enlazado', withUser: true });
  await enlazar(enlazado.clientId);
  const suelto = await createClient(ctx, { name: 'Cierre Suelto', withUser: true });
  // Con la regla apagada, el usuario del cliente enlazado tiene las dos: local y con la cuenta.
  const local = cookieFrom(await login(enlazado.userEmail!, CLAVE_CLIENTE));
  const conCuenta = await accesoConCuenta(enlazado.clientId, enlazado.userEmail!);
  const admin = cookieFrom(await login(ADMIN, CLAVE_ADMIN));
  for (const cookie of [local, conCuenta, suelto.userCookie!, admin]) assert.ok(await sesionViva(cookie));
  const usuario = usuarioDe(enlazado.userEmail!);
  // Todas las sesiones locales de usuarios de clientes enlazados (también las
  // que dejaron abiertas las pruebas anteriores con la regla apagada).
  const locales = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM sessions s JOIN users u ON u.id = s.user_id JOIN clients c ON c.id = u.client_id
         WHERE s.origen = 'local' AND c.external_ref IS NOT NULL`,
      )
      .get() as { c: number }
  ).c;
  assert.ok(sesionesDe(usuario.id).filter((s) => s.origen === 'local').length >= 1);

  const activado = await exigir(true);
  assert.equal(activado.statusCode, 200, activado.body);
  assert.equal(activado.json().exigirClientes, true);

  assert.equal(await sesionViva(local), false, 'la sesión local del usuario afectado se cierra');
  assert.deepEqual(sesionesDe(usuario.id), [{ origen: 'nubimio' }]);
  assert.ok(await sesionViva(conCuenta), 'la abierta con la cuenta sigue');
  assert.ok(await sesionViva(suelto.userCookie!), 'la de un cliente sin enlazar sigue');
  assert.ok(await sesionViva(admin), 'la de la administración sigue');
  assert.ok(await sesionViva(ctx.adminCookie));
  const anotado = db
    .prepare("SELECT detail FROM audit_log WHERE action = 'cuenta_nubimio.clientes' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.deepEqual(JSON.parse(anotado.detail), { exigirClientes: true, enVigor: true, sesionesCerradas: locales });

  // Repetirlo no cierra nada más ni se vuelve a anotar.
  const anotaciones = () =>
    (db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'cuenta_nubimio.clientes'").get() as { c: number }).c;
  const antes = anotaciones();
  assert.equal((await exigir(true)).statusCode, 200);
  assert.equal(anotaciones(), antes);
  assert.ok(await sesionViva(conCuenta));
});

test('la regla empieza a aplicarse también al conectar la cuenta y al enlazar un cliente: sus sesiones locales se cierran', async () => {
  // Sin la cuenta conectada el ajuste está guardado, pero no se aplica a nadie.
  await preparar({ conectada: false, exigir: true });
  const yaEnlazado = await createClient(ctx, { name: 'Conectar Enlazado', withUser: true });
  await enlazar(yaEnlazado.clientId);
  assert.ok(await sesionViva(yaEnlazado.userCookie!));
  assert.equal((await login(yaEnlazado.userEmail!, CLAVE_CLIENTE)).statusCode, 200);
  const porEnlazar = await createClient(ctx, { name: 'Conectar Suelto', withUser: true });

  await conectar();
  assert.equal(await sesionViva(yaEnlazado.userCookie!), false, 'al conectar, fuera la sesión local del enlazado');
  assert.ok(await sesionViva(porEnlazar.userCookie!), 'la del que sigue sin enlazar no se toca');
  esRechazo(await login(yaEnlazado.userEmail!, CLAVE_CLIENTE));

  await enlazar(porEnlazar.clientId);
  assert.equal(await sesionViva(porEnlazar.userCookie!), false, 'al enlazarlo, fuera su sesión local');
  esRechazo(await login(porEnlazar.userEmail!, CLAVE_CLIENTE));

  // Desconectada la cuenta, nadie podría acceder con ella: las vías locales vuelven.
  await conectar('');
  assert.equal((await login(yaEnlazado.userEmail!, CLAVE_CLIENTE)).statusCode, 200);
  assert.equal((await info()).features.cuentaNubimioObligatoria, false);
  assert.equal((await estadoPublico()).cuentaNubimio, null);
});
