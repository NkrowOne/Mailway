import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { db } from '../src/core/db';
import { Autenticador, ORIGEN } from './autenticador';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Las llaves de acceso no sobreviven a un restablecimiento hecho por otra
 * persona o por enlace: quien robó una contraseña pudo registrarse una, y
 * con ella seguía entrando después de que la víctima o la administración
 * restablecieran la contraseña. Quien cambia su propia contraseña con sesión
 * elige si las cierra.
 */

let ctx: TestContext;

before(async () => {
  ctx = await adminContext();
});

let ipSeq = 0;
const nuevaIp = () => `10.66.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

async function registrar(base: string, cookie: string, aut: Autenticador): Promise<string> {
  const op = await ctx.app.inject({ method: 'POST', url: `${base}/llaves/opciones`, headers: { cookie }, payload: {} });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  const res = await ctx.app.inject({
    method: 'POST',
    url: `${base}/llaves`,
    headers: { cookie },
    payload: { desafio, respuesta: aut.registro(opciones) },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().llave.id as string;
}

async function entrar(base: string, aut: Autenticador) {
  const ip = nuevaIp();
  const op = await ctx.app.inject({ method: 'POST', url: `${base}/llave/opciones`, payload: {}, remoteAddress: ip });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  return ctx.app.inject({
    method: 'POST',
    url: `${base}/llave/entrar`,
    payload: { desafio, respuesta: aut.acceso(opciones, ORIGEN) },
    remoteAddress: ip,
  });
}

/* ----------------------------- Usuarios del panel ------------------------- */

async function usuarioConLlave(nombre: string) {
  const cliente = await createClient(ctx, { name: `Llaves ${nombre}`, withUser: true });
  const fila = db.prepare('SELECT id FROM users WHERE email = ?').get(cliente.userEmail) as { id: string };
  const aut = new Autenticador();
  const llaveId = await registrar('/api/auth', cliente.userCookie!, aut);
  assert.equal((await entrar('/api/auth', aut)).statusCode, 200, 'la llave funciona antes del restablecimiento');
  return { ...cliente, userId: fila.id, aut, llaveId };
}

test('panel: restablecer la contraseña desde la administración retira las llaves', async () => {
  const u = await usuarioConLlave('patch');
  const res = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${u.clientId}/users/${u.userId}`,
    headers: { cookie: ctx.adminCookie },
    payload: { password: 'otra-clave-del-panel-1' },
  });
  assert.equal(res.statusCode, 200, res.body);
  const despues = await entrar('/api/auth', u.aut);
  assert.equal(despues.statusCode, 401);
  assert.equal(despues.json().code, 'passkey_unknown');
});

test('panel: cambiar solo el nombre no toca las llaves', async () => {
  const u = await usuarioConLlave('nombre');
  const res = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${u.clientId}/users/${u.userId}`,
    headers: { cookie: ctx.adminCookie },
    payload: { name: 'Nombre nuevo' },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 200);
});

test('panel: el enlace para restablecer la contraseña retira las llaves', async () => {
  const u = await usuarioConLlave('enlace');
  const envio = await ctx.app.inject({
    method: 'POST',
    url: `/api/clients/${u.clientId}/users/${u.userId}/password-reset`,
    headers: { cookie: ctx.adminCookie },
    payload: {},
  });
  assert.equal(envio.statusCode, 200, envio.body);
  const token = /\/restablecer\/([A-Za-z0-9_-]+)$/.exec(envio.json().reset.url)![1]!;
  const uso = await ctx.app.inject({
    method: 'POST',
    url: `/api/password-reset/${token}`,
    payload: { password: 'elegida-por-el-enlace-1' },
    remoteAddress: nuevaIp(),
  });
  assert.equal(uso.statusCode, 200, uso.body);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 401);
});

test('panel: la invitación aceptada por un usuario que ya existía retira las llaves', async () => {
  const u = await usuarioConLlave('invitacion');
  const inv = await ctx.app.inject({
    method: 'POST',
    url: `/api/clients/${u.clientId}/invites`,
    headers: { cookie: ctx.adminCookie },
    payload: { email: u.userEmail },
  });
  assert.equal(inv.statusCode, 200, inv.body);
  assert.equal(inv.json().invite.existingUser, true);
  const token = /\/bienvenida\/([A-Za-z0-9_-]+)$/.exec(inv.json().invite.url)![1]!;
  const acepta = await ctx.app.inject({
    method: 'POST',
    url: `/api/invite/${token}/accept`,
    payload: { password: 'elegida-en-la-bienvenida-1' },
    remoteAddress: nuevaIp(),
  });
  assert.equal(acepta.statusCode, 200, acepta.body);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 401);
});

test('panel: el propio usuario elige si cierra sus llaves al cambiar la contraseña', async () => {
  const u = await usuarioConLlave('propio');
  const sinCerrar = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/password',
    headers: { cookie: u.userCookie! },
    payload: { currentPassword: 'clave-cliente-segura', newPassword: 'clave-cliente-nueva-1' },
  });
  assert.equal(sinCerrar.statusCode, 200, sinCerrar.body);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 200, 'sin pedirlo, la llave sigue');

  const cerrando = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/password',
    headers: { cookie: u.userCookie! },
    payload: { currentPassword: 'clave-cliente-nueva-1', newPassword: 'clave-cliente-nueva-2', cerrarLlaves: true },
  });
  assert.equal(cerrando.statusCode, 200, cerrando.body);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 401);
});

test('panel: la administración y el propio cliente ven y retiran las llaves de un usuario', async () => {
  const u = await usuarioConLlave('gestion');
  const otro = await createClient(ctx, { name: 'Llaves ajeno', withUser: true });
  const base = `/api/clients/${u.clientId}/users/${u.userId}/llaves`;

  const lista = await ctx.app.inject({ method: 'GET', url: base, headers: { cookie: ctx.adminCookie } });
  assert.equal(lista.statusCode, 200, lista.body);
  assert.equal(lista.json().llaves.length, 1);
  assert.equal(lista.json().llaves[0].id, u.llaveId);
  assert.equal(lista.headers['cache-control'], 'no-store');

  const ajeno = await ctx.app.inject({ method: 'GET', url: base, headers: { cookie: otro.userCookie! } });
  assert.equal(ajeno.statusCode, 403);
  const ajenoBorra = await ctx.app.inject({ method: 'DELETE', url: `${base}/${u.llaveId}`, headers: { cookie: otro.userCookie! } });
  assert.equal(ajenoBorra.statusCode, 403);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 200);

  const propio = await ctx.app.inject({ method: 'DELETE', url: `${base}/${u.llaveId}`, headers: { cookie: u.userCookie! } });
  assert.equal(propio.statusCode, 200, propio.body);
  assert.equal((await entrar('/api/auth', u.aut)).statusCode, 401);

  // Retirar todas, desde la administración.
  const aut2 = new Autenticador();
  await registrar('/api/auth', u.userCookie!, aut2);
  const todas = await ctx.app.inject({ method: 'DELETE', url: base, headers: { cookie: ctx.adminCookie } });
  assert.equal(todas.statusCode, 200, todas.body);
  assert.equal(todas.json().retiradas, 1);
  assert.equal((await entrar('/api/auth', aut2)).statusCode, 401);
  const accion = db
    .prepare(`SELECT client_id FROM audit_log WHERE action = 'client.user_passkeys_removed' ORDER BY id DESC LIMIT 1`)
    .get() as { client_id: string };
  assert.equal(accion.client_id, u.clientId);

  // Nunca las de la administración por esta ruta.
  const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get() as { id: string };
  const deAdmin = await ctx.app.inject({
    method: 'GET',
    url: `/api/clients/${u.clientId}/users/${admin.id}/llaves`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(deAdmin.statusCode, 404);
});

/* ---------------------------------- Buzones -------------------------------- */

async function buzonConLlave(nombre: string) {
  const cliente = await createClient(ctx, { name: `Buzón llaves ${nombre}`, withUser: true });
  const dominio = await createDomain(ctx, cliente.clientId, `${nombre}.llaves-reset.test`);
  const buzon = await createMailbox(ctx, dominio.domainId, 'ana');
  const login = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: buzon.email, password: buzon.password },
    remoteAddress: nuevaIp(),
  });
  assert.equal(login.statusCode, 200, login.body);
  const portalCookie = cookieFrom(login);
  const aut = new Autenticador();
  const llaveId = await registrar('/api/portal', portalCookie, aut);
  assert.equal((await entrar('/api/portal', aut)).statusCode, 200, 'la llave funciona antes del restablecimiento');
  return { cliente, dominio, buzon, portalCookie, aut, llaveId };
}

test('buzón: restablecer la contraseña desde el panel retira las llaves', async () => {
  const b = await buzonConLlave('password');
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/mailboxes/${b.buzon.mailboxId}/password`,
    headers: { cookie: b.cliente.userCookie! },
    payload: {},
  });
  assert.equal(res.statusCode, 200, res.body);
  const despues = await entrar('/api/portal', b.aut);
  assert.equal(despues.statusCode, 401);
});

test('buzón: reiniciar el buzón o la puesta en marcha del cliente retira las llaves', async () => {
  const b = await buzonConLlave('reinicio');
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/mailboxes/${b.buzon.mailboxId}/setup-reset`,
    headers: { cookie: ctx.adminCookie },
    payload: {},
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().passkeysRemoved, 1);
  assert.equal((await entrar('/api/portal', b.aut)).statusCode, 401);

  const c = await buzonConLlave('puesta');
  const todo = await ctx.app.inject({
    method: 'POST',
    url: `/api/clients/${c.cliente.clientId}/onboarding-reset`,
    headers: { cookie: ctx.adminCookie },
    payload: {},
  });
  assert.equal(todo.statusCode, 200, todo.body);
  assert.equal(todo.json().reset, 1);
  assert.equal((await entrar('/api/portal', c.aut)).statusCode, 401);
});

test('buzón: el titular elige si cierra sus llaves al cambiar la contraseña', async () => {
  const b = await buzonConLlave('titular');
  const sinCerrar = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/password',
    headers: { cookie: b.portalCookie },
    payload: { current: b.buzon.password, next: 'nueva-del-titular-1' },
  });
  assert.equal(sinCerrar.statusCode, 200, sinCerrar.body);
  assert.equal((await entrar('/api/portal', b.aut)).statusCode, 200, 'sin pedirlo, la llave sigue');

  const cerrando = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/password',
    headers: { cookie: b.portalCookie },
    payload: { current: 'nueva-del-titular-1', next: 'nueva-del-titular-2', cerrarLlaves: true },
  });
  assert.equal(cerrando.statusCode, 200, cerrando.body);
  assert.equal((await entrar('/api/portal', b.aut)).statusCode, 401);
  // La sesión con la que cambió la contraseña sigue abierta.
  const yo = await ctx.app.inject({ method: 'GET', url: '/api/portal/me', headers: { cookie: b.portalCookie } });
  assert.equal(yo.statusCode, 200);
});

test('buzón: la administración y el cliente dueño ven y retiran sus llaves', async () => {
  const b = await buzonConLlave('gestion');
  const otro = await createClient(ctx, { name: 'Buzón llaves ajeno', withUser: true });
  const base = `/api/mailboxes/${b.buzon.mailboxId}/llaves`;

  const lista = await ctx.app.inject({ method: 'GET', url: base, headers: { cookie: b.cliente.userCookie! } });
  assert.equal(lista.statusCode, 200, lista.body);
  assert.deepEqual(
    lista.json().llaves.map((l: { id: string }) => l.id),
    [b.llaveId],
  );
  const ajeno = await ctx.app.inject({ method: 'DELETE', url: `${base}/${b.llaveId}`, headers: { cookie: otro.userCookie! } });
  assert.equal(ajeno.statusCode, 403);

  const borra = await ctx.app.inject({ method: 'DELETE', url: `${base}/${b.llaveId}`, headers: { cookie: ctx.adminCookie } });
  assert.equal(borra.statusCode, 200, borra.body);
  assert.equal((await entrar('/api/portal', b.aut)).statusCode, 401);
  const accion = db
    .prepare(`SELECT client_id FROM audit_log WHERE action = 'mailbox.passkey_removed' ORDER BY id DESC LIMIT 1`)
    .get() as { client_id: string };
  assert.equal(accion.client_id, b.cliente.clientId);

  const aut2 = new Autenticador();
  await registrar('/api/portal', b.portalCookie, aut2);
  const todas = await ctx.app.inject({ method: 'DELETE', url: base, headers: { cookie: b.cliente.userCookie! } });
  assert.equal(todas.statusCode, 200, todas.body);
  assert.equal(todas.json().retiradas, 1);
  assert.equal((await entrar('/api/portal', aut2)).statusCode, 401);
});
