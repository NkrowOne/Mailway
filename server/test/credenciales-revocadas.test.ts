import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { getEngine } from '../src/engine';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/**
 * Limpiar las listas de credenciales: solo se elimina lo revocado, los envíos
 * no se pierden y regenerar una clave corta la anterior.
 */

let ctx: TestContext;
let clientId: string;
let mailboxId: string;
let email: string;

before(async () => {
  ctx = await adminContext();
  ({ clientId } = await createClient(ctx));
  const { domainId } = await createDomain(ctx, clientId);
  ({ mailboxId, email } = await createMailbox(ctx, domainId, 'noreply'));
});

function pedir(method: 'POST' | 'DELETE' | 'GET', url: string, payload?: Record<string, unknown>) {
  return ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, payload });
}

async function crearClave() {
  const res = await pedir('POST', '/api/apikeys', { clientId, name: 'Pruebas', senderMailboxId: mailboxId, dailyLimit: 40 });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as { key: string; info: { id: string; prefix: string } };
}

function enviar(key: string) {
  return ctx.app.inject({
    method: 'POST',
    url: '/v1/send',
    headers: { authorization: `Bearer ${key}` },
    payload: { to: 'destino@ejemplo.com', subject: 'Prueba', text: 'Hola' },
  });
}

const enMotor = async () => (await getEngine().readMailboxCredentials(email))!.appPasswords.length;

const anotada = (accion: string, id: string) =>
  db.prepare('SELECT user_id, client_id, detail FROM audit_log WHERE action = ? AND detail LIKE ?').get(accion, `%${id}%`) as
    | { user_id: string | null; client_id: string | null; detail: string }
    | undefined;

test('una clave activa no se elimina; revocada, sí, y sus envíos se conservan', async () => {
  const { key, info } = await crearClave();
  assert.equal((await enviar(key)).statusCode, 200);
  const activa = await pedir('DELETE', `/api/apikeys/${info.id}/revocada`);
  assert.equal(activa.statusCode, 409);
  assert.equal(activa.json().code, 'credential_not_revoked');

  assert.equal((await pedir('DELETE', `/api/apikeys/${info.id}`)).statusCode, 200);
  const envios = () => (db.prepare('SELECT COUNT(*) AS c FROM messages WHERE client_id = ?').get(clientId) as { c: number }).c;
  const antes = envios();
  assert.equal((await pedir('DELETE', `/api/apikeys/${info.id}/revocada`)).statusCode, 200);
  assert.equal(envios(), antes, 'el historial de envíos no se pierde');
  const { keys } = (await pedir('GET', '/api/apikeys')).json() as { keys: { id: string }[] };
  assert.ok(!keys.some((k) => k.id === info.id));
  const fila = anotada('apikey.deleted', info.id);
  assert.ok(fila?.user_id, 'queda quién la eliminó');
  assert.equal(fila.client_id, clientId);
  assert.ok(fila.detail.includes(info.prefix));
  assert.equal((await enviar(key)).statusCode, 401);
});

test('si al revocar falló el motor, la clave no se elimina hasta retirar su credencial', async () => {
  const { info } = await crearClave();
  const motor = getEngine();
  const original = motor.removeAppPassword.bind(motor);
  const conCredencial = await enMotor();
  motor.removeAppPassword = async () => {
    throw new Error('sin respuesta');
  };
  try {
    assert.equal((await pedir('DELETE', `/api/apikeys/${info.id}`)).statusCode, 200);
    assert.notEqual((await pedir('DELETE', `/api/apikeys/${info.id}/revocada`)).statusCode, 200);
    assert.ok(db.prepare('SELECT 1 FROM api_keys WHERE id = ?').get(info.id));
  } finally {
    motor.removeAppPassword = original;
  }
  assert.equal((await pedir('DELETE', `/api/apikeys/${info.id}/revocada`)).statusCode, 200);
  assert.equal(await enMotor(), conCredencial - 1);
});

test('regenerar corta la clave anterior y conserva nombre, buzón, límite e historial', async () => {
  const { key, info } = await crearClave();
  assert.equal((await enviar(key)).statusCode, 200);
  const credenciales = await enMotor();
  const res = await pedir('POST', `/api/apikeys/${info.id}/regenerar`);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  const nueva = res.json() as { key: string; info: Record<string, unknown>; snippets: unknown[] };
  assert.notEqual(nueva.key, key);
  assert.ok(nueva.snippets.length > 0);
  assert.deepEqual(
    [nueva.info.id, nueva.info.name, nueva.info.senderMailboxId, nueva.info.dailyLimit, nueva.info.revokedAt],
    [info.id, 'Pruebas', mailboxId, 40, null],
  );
  assert.equal(await enMotor(), credenciales, 'una credencial SMTP por clave: la anterior se retira');
  assert.equal((await enviar(key)).statusCode, 401);
  assert.equal((await enviar(nueva.key)).statusCode, 200);
  const envios = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE api_key_id = ?').get(info.id) as { c: number };
  assert.equal(envios.c, 2);
  const detalle = anotada('apikey.regenerated', info.id)!.detail;
  assert.ok(detalle.includes(info.prefix) && !detalle.includes(nueva.key));
});

test('una clave revocada se puede regenerar y vuelve a funcionar', async () => {
  const { key, info } = await crearClave();
  await pedir('DELETE', `/api/apikeys/${info.id}`);
  const res = await pedir('POST', `/api/apikeys/${info.id}/regenerar`);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal((await enviar(key)).statusCode, 401);
  assert.equal((await enviar((res.json() as { key: string }).key)).statusCode, 200);
});

test('si el motor falla al regenerar, la clave de siempre sigue funcionando', async () => {
  const { key, info } = await crearClave();
  const credenciales = await enMotor();
  const motor = getEngine();
  const original = motor.removeAppPassword.bind(motor);
  let primera = true;
  motor.removeAppPassword = async (login, ref) => {
    if (primera) {
      primera = false;
      throw new Error('sin respuesta');
    }
    await original(login, ref);
  };
  try {
    assert.notEqual((await pedir('POST', `/api/apikeys/${info.id}/regenerar`)).statusCode, 200);
  } finally {
    motor.removeAppPassword = original;
  }
  assert.equal(await enMotor(), credenciales, 'no queda una credencial de más');
  assert.equal((await enviar(key)).statusCode, 200);
});

test('otro cliente no puede eliminar ni regenerar una clave ajena', async () => {
  const { info } = await crearClave();
  await pedir('DELETE', `/api/apikeys/${info.id}`);
  const cookie = (await createClient(ctx, { withUser: true })).userCookie!;
  for (const [method, ruta] of [['DELETE', 'revocada'], ['POST', 'regenerar']] as const) {
    const res = await ctx.app.inject({ method, url: `/api/apikeys/${info.id}/${ruta}`, headers: { cookie } });
    assert.ok([403, 404].includes(res.statusCode), `${ruta}: ${res.statusCode}`);
  }
  assert.ok(db.prepare('SELECT 1 FROM api_keys WHERE id = ?').get(info.id));
});

test('un token solo se elimina revocado, y uno ajeno no existe para un cliente', async () => {
  const { info } = (await pedir('POST', '/api/tokens', { name: 'Script' })).json() as { info: { id: string } };
  assert.equal((await pedir('DELETE', `/api/tokens/${info.id}/revocado`)).json().code, 'credential_not_revoked');
  await pedir('DELETE', `/api/tokens/${info.id}`);
  const cookie = (await createClient(ctx, { withUser: true })).userCookie!;
  const ajeno = await ctx.app.inject({ method: 'DELETE', url: `/api/tokens/${info.id}/revocado`, headers: { cookie } });
  assert.equal(ajeno.statusCode, 404);
  assert.equal((await pedir('DELETE', `/api/tokens/${info.id}/revocado`)).statusCode, 200);
  assert.ok(!db.prepare('SELECT 1 FROM management_tokens WHERE id = ?').get(info.id));
  assert.ok(anotada('token.deleted', info.id));
});

test('una contraseña de aplicación solo se elimina revocada', async () => {
  const base = `/api/mailboxes/${mailboxId}/app-passwords`;
  const { appPassword } = (await pedir('POST', base, { name: 'Móvil' })).json() as { appPassword: { id: string } };
  assert.equal((await pedir('DELETE', `${base}/${appPassword.id}/revocada`)).statusCode, 409);
  await pedir('DELETE', `${base}/${appPassword.id}`);
  assert.equal((await pedir('DELETE', `${base}/${appPassword.id}/revocada`)).statusCode, 200);
  assert.ok(!db.prepare('SELECT 1 FROM app_passwords WHERE id = ?').get(appPassword.id));
  assert.ok(anotada('mailbox.app_password_deleted', appPassword.id));
});
