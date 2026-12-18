import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { adminContext, createClient, createDomain, createMailbox, motorAcepta, type TestContext } from './helpers';

/*
 * Lo que Skyway (y, a través de él, el Área de clientes de Nubimio) hace con
 * el token de gestión de administración, sin sesión del panel: cambiar el
 * plan de un cliente, suspender y reactivar un buzón, leer la actividad de
 * un cliente y crear una clave de envío para un buzón suyo. Documentado en
 * docs/INTEGRACIONES.md, «Gestión desde Skyway y el Área de clientes de
 * Nubimio». Las cuatro funcionan desde antes de esa sección, así que no hay
 * una marca nueva en `features` de /api/integrations/info.
 */

let ctx: TestContext;
let token: string;

const conToken = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
  ctx.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

before(async () => {
  ctx = await adminContext();
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/tokens',
    headers: { cookie: ctx.adminCookie },
    payload: { name: 'Skyway' },
  });
  assert.equal(res.statusCode, 200, res.body);
  token = (res.json() as { token: string }).token;
});

test('token de administración: cambia el plan de un cliente y queda en su actividad', async () => {
  const { clientId, planId } = await createClient(ctx, { name: 'Plan desde Skyway' });
  const plan = await conToken('POST', '/api/plans', {
    name: 'Plan Skyway grande',
    maxDomains: 5,
    maxMailboxes: 50,
    maxAliases: 50,
    mailboxQuotaMb: 2048,
    apiDailyLimit: 500,
    apiPerMinuteLimit: 20,
  });
  assert.equal(plan.statusCode, 200, plan.body);
  const nuevo = (plan.json() as { plan: { id: string } }).plan.id;
  assert.notEqual(nuevo, planId);

  const res = await conToken('PATCH', `/api/clients/${clientId}`, { planId: nuevo });
  assert.equal(res.statusCode, 200, res.body);
  const ficha = await conToken('GET', `/api/clients/${clientId}`);
  assert.equal(ficha.json().plan.id, nuevo);

  const actividad = await conToken('GET', `/api/audit?clientId=${clientId}`);
  assert.equal(actividad.statusCode, 200, actividad.body);
  const entradas = actividad.json().entries as { action: string; clientId?: string | null }[];
  assert.ok(entradas.length > 0, 'la actividad del cliente no está vacía');
  assert.ok(entradas.some((e) => e.action === 'client.updated'), JSON.stringify(entradas.map((e) => e.action)));
  // Solo la de ese cliente.
  const otro = await createClient(ctx, { name: 'Otro cliente' });
  const deOtro = await conToken('GET', `/api/audit?clientId=${otro.clientId}`);
  assert.ok(
    !(deOtro.json().entries as { action: string }[]).some((e) => e.action === 'client.updated'),
    'la actividad de un cliente no trae la de otro',
  );
});

test('token de administración: suspende y reactiva un buzón', async () => {
  const { clientId } = await createClient(ctx, { name: 'Buzones desde Skyway' });
  const { domainId } = await createDomain(ctx, clientId, 'skyway-buzones.test');
  const buzon = await createMailbox(ctx, domainId, 'ana');

  const suspender = await conToken('PATCH', `/api/mailboxes/${buzon.mailboxId}`, { status: 'suspended' });
  assert.equal(suspender.statusCode, 200, suspender.body);
  assert.equal(suspender.json().mailbox.status, 'suspended');
  assert.equal(await motorAcepta(buzon.email, buzon.password), false);

  const reactivar = await conToken('PATCH', `/api/mailboxes/${buzon.mailboxId}`, { status: 'active' });
  assert.equal(reactivar.statusCode, 200, reactivar.body);
  assert.equal(reactivar.json().mailbox.status, 'active');
  assert.equal(await motorAcepta(buzon.email, buzon.password), true);

  const actividad = await conToken('GET', `/api/audit?clientId=${clientId}`);
  const acciones = (actividad.json().entries as { action: string }[]).map((e) => e.action);
  assert.ok(acciones.includes('mailbox.updated'), JSON.stringify(acciones));
});

test('token de administración: crea una clave de envío para un buzón del cliente', async () => {
  const { clientId } = await createClient(ctx, { name: 'Claves desde Skyway' });
  const { domainId } = await createDomain(ctx, clientId, 'skyway-claves.test');
  const buzon = await createMailbox(ctx, domainId, 'avisos');

  const res = await conToken('POST', '/api/apikeys', { clientId, name: 'Web', senderMailboxId: buzon.mailboxId });
  assert.equal(res.statusCode, 200, res.body);
  const cuerpo = res.json() as { key: string; info: { id: string; senderMailboxId?: string } };
  assert.match(cuerpo.key, /^mw_[0-9a-f]{8}_/);

  // El buzón remitente tiene que ser de ese cliente, también para la administración.
  const otro = await createClient(ctx, { name: 'Ajeno' });
  const ajena = await conToken('POST', '/api/apikeys', {
    clientId: otro.clientId,
    name: 'Web',
    senderMailboxId: buzon.mailboxId,
  });
  assert.equal(ajena.statusCode, 400, ajena.body);
});
