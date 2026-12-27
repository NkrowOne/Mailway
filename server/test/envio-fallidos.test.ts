import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';

let ctx: TestContext;
let clave: string;
let clientId: string;

before(async () => {
  ctx = await adminContext();
  ({ clientId } = await createClient(ctx));
  const { domainId } = await createDomain(ctx, clientId);
  const { mailboxId } = await createMailbox(ctx, domainId, 'noreply');
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/apikeys',
    headers: { cookie: ctx.adminCookie },
    payload: { clientId, name: 'Web', senderMailboxId: mailboxId },
  });
  clave = res.json().key;
});

const abiertas = (tipo: string) =>
  db.prepare('SELECT client_id, message FROM alerts WHERE type = ? AND resolved_at IS NULL').all(tipo) as {
    client_id: string | null;
    message: string;
  }[];
const consultar = () => ctx.app.inject({ method: 'GET', url: '/v1/send' });
const enviar = (payload: object) =>
  ctx.app.inject({ method: 'POST', url: '/v1/send', headers: { authorization: `Bearer ${clave}` }, payload });

test('un envío que llega como GET responde 405 con el motivo', async () => {
  const res = await consultar();
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST');
  assert.equal(res.json().code, 'method_not_allowed');
});

test('una consulta suelta no avisa; a la tercera se abre un solo aviso', async () => {
  await consultar();
  assert.equal(abiertas('send_redirected').length, 0);
  await consultar();
  assert.equal(abiertas('send_redirected').length, 1);
  await consultar();
  assert.equal(abiertas('send_redirected').length, 1);
});

test('cinco fallos seguidos de una clave avisan, y un envío correcto cierra el aviso', async () => {
  const bueno = { to: 'persona@ejemplo.es', subject: 'Cita', text: 'Hola' };
  for (let i = 0; i < 4; i++) assert.equal((await enviar({})).statusCode, 400);
  assert.equal((await enviar(bueno)).statusCode, 200);
  for (let i = 0; i < 4; i++) await enviar({});
  assert.equal(abiertas('send_failing').length, 0, 'el envío correcto pone la cuenta a cero');
  await enviar({});
  const [aviso] = abiertas('send_failing');
  assert.equal(aviso?.client_id, clientId);
  assert.match(aviso!.message, /5 envíos seguidos/);
  assert.equal((await enviar(bueno)).statusCode, 200);
  assert.equal(abiertas('send_failing').length, 0);
});

test('«from» distinto del buzón de la clave no envía nada, ni siquiera sin contenido', async () => {
  const enviados = () => (db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent'").get() as { n: number }).n;
  const antes = enviados();
  const otro = { to: 'persona@ejemplo.es', subject: 'Cita', from: 'otro@ejemplo.es' };
  for (const payload of [otro, { ...otro, text: 'Hola' }]) {
    const res = await enviar(payload);
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().code, 'sender_mismatch');
  }
  assert.equal(enviados(), antes);
  const { email } = db.prepare("SELECT from_address AS email FROM messages WHERE status = 'sent' LIMIT 1").get() as { email: string };
  assert.equal((await enviar({ ...otro, from: email.toUpperCase(), text: 'Hola' })).statusCode, 200);
  assert.equal(enviados(), antes + 1);
});
