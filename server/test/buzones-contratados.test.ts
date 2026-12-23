/**
 * Buzones contratados por unidades: el límite del cliente es lo que paga
 * (lo pone Skyway con sus cuotas), sin pasar del máximo de su plan.
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';

let ctx: TestContext;

before(async () => {
  ctx = await adminContext();
});

type Metodo = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const con = (cookie: string) => (method: Metodo, url: string, payload?: unknown) =>
  ctx.app.inject({ method, url, headers: { cookie }, payload: payload as object });
const admin = (method: Metodo, url: string, payload?: unknown) => con(ctx.adminCookie)(method, url, payload);

/** Cliente con usuario del panel, dominio propio y un plan de `maximo` buzones. */
async function preparar(maximo: number) {
  const plan = await admin('POST', '/api/plans', {
    name: `Plan de ${maximo} ${Date.now()}-${Math.random()}`,
    maxDomains: 2,
    maxMailboxes: maximo,
    maxAliases: 5,
    mailboxQuotaMb: 1024,
    apiDailyLimit: 10,
    apiPerMinuteLimit: 5,
  });
  const cliente = await createClient(ctx, { withUser: true });
  const planId = plan.json().plan.id as string;
  assert.equal((await admin('PATCH', `/api/clients/${cliente.clientId}`, { planId })).statusCode, 200);
  const { domainId } = await createDomain(ctx, cliente.clientId);
  return { id: cliente.clientId, planId, domainId, cliente: con(cliente.userCookie!) };
}

const contratar = (id: string, buzonesContratados: unknown) => admin('PATCH', `/api/clients/${id}`, { buzonesContratados });

test('el límite es lo contratado en todas las vías, y el del plan si es menor', async () => {
  const c = await preparar(5);
  const r = await contratar(c.id, 2);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().client.buzonesContratados, 2);
  assert.equal(r.json().client.plan.maxMailboxes, 2);

  await createMailbox(ctx, c.domainId, 'uno');
  assert.equal((await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'dos' })).statusCode, 200);

  // El propio cliente, la administración (y con ella Skyway) y el alta masiva.
  const tercero = await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'tres' });
  assert.equal(tercero.statusCode, 400);
  assert.deepEqual(tercero.json(), {
    error: 'Los 2 buzones contratados ya están creados. Solicita a tu proveedor una ampliación.',
    code: 'plan_limit_reached',
  });
  const deAdmin = await admin('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'tres' });
  assert.equal(deAdmin.json().code, 'plan_limit_reached');
  assert.match(deAdmin.json().error, /Para cambiar el número, ajusta las cuotas del cliente en Skyway\.$/);
  const lote = { domainId: c.domainId, entries: [{ localPart: 'tres' }, { localPart: 'cuatro' }] };
  const ensayo = await c.cliente('POST', '/api/mailboxes/bulk', { ...lote, dryRun: true });
  assert.deepEqual(ensayo.json().capacity, { used: 2, max: 2, remaining: 0 });
  assert.equal(ensayo.json().exceedsPlan, true);
  const masiva = await c.cliente('POST', '/api/mailboxes/bulk', lote);
  assert.equal(masiva.statusCode, 400);
  assert.equal(masiva.json().error, 'Hay 2 buzones contratados y 2 en uso. No es posible crear 2 más. No se ha creado ninguno.');
  await contratar(c.id, 3);
  assert.equal(
    (await c.cliente('POST', '/api/mailboxes/bulk', lote)).json().error,
    'Hay 3 buzones contratados y 2 en uso. Solo se puede crear 1 más. No se ha creado ninguno.',
  );

  // Con más contratados que el plan, manda el plan y su mensaje.
  assert.equal((await contratar(c.id, 50)).json().client.plan.maxMailboxes, 5);
  for (const nombre of ['tres', 'cuatro', 'cinco']) await createMailbox(ctx, c.domainId, nombre);
  const sexto = await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'seis' });
  assert.match(sexto.json().error, /^Se ha alcanzado el máximo de buzones del plan /);
});

test('todo lo que enseña el plan de un cliente da el límite que se le aplica', async () => {
  const c = await preparar(5);
  await contratar(c.id, 3);
  const max = {
    lista: (await admin('GET', '/api/clients')).json().clients.find((x: { id: string }) => x.id === c.id).plan.maxMailboxes,
    ficha: (await admin('GET', `/api/clients/${c.id}`)).json().plan.maxMailboxes,
    fichaDelCliente: (await c.cliente('GET', `/api/clients/${c.id}`)).json().client.plan.maxMailboxes,
    inicio: (await c.cliente('GET', '/api/dashboard/client')).json().plan.maxMailboxes,
    resumen: (await admin('GET', `/api/integrations/clients/${c.id}/summary`)).json().plan.maxMailboxes,
  };
  assert.deepEqual(max, { lista: 3, ficha: 3, fichaDelCliente: 3, inicio: 3, resumen: 3 });
  assert.equal((await admin('GET', `/api/integrations/clients/${c.id}/summary`)).json().client.buzonesContratados, 3);
  assert.equal((await c.cliente('GET', '/api/dashboard/client')).json().client.buzonesContratados, 3);
  // El plan del catálogo no cambia.
  const plan = (await admin('GET', '/api/plans')).json().plans.find((p: { id: string }) => p.id === c.planId);
  assert.equal(plan.maxMailboxes, 5);
  // Y quien integra sabe que puede enviarlo.
  assert.equal((await admin('GET', '/api/integrations/info')).json().features.buzonesContratados, true);
});

test('contratar menos de los que hay no borra ni suspende ninguno: solo impide crear más', async () => {
  const c = await preparar(5);
  const buzones = [];
  for (const nombre of ['ana', 'berta', 'carlos']) buzones.push(await createMailbox(ctx, c.domainId, nombre));
  assert.equal((await contratar(c.id, 1)).statusCode, 200);

  const lista = (await admin('GET', `/api/mailboxes?clientId=${c.id}`)).json().mailboxes as { status: string }[];
  assert.deepEqual(lista.map((m) => m.status), ['active', 'active', 'active']);
  const otro = await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'diana' });
  assert.equal(otro.json().error, 'Hay 3 buzones y 1 contratado. Solicita a tu proveedor una ampliación.');

  // Al quedar dentro de lo contratado, uno se puede cambiar por otro.
  await contratar(c.id, 3);
  assert.equal((await c.cliente('DELETE', `/api/mailboxes/${buzones[0]!.mailboxId}`)).statusCode, 200);
  assert.equal((await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'diana' })).statusCode, 200);

  // Sin buzones contratados por unidades vuelve a mandar el plan.
  assert.equal((await contratar(c.id, null)).json().client.plan.maxMailboxes, 5);
  assert.equal((await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'elena' })).statusCode, 200);
});

test('solo lo cambia la administración, con un número válido, y queda en la Actividad', async () => {
  const c = await preparar(5);
  assert.equal((await c.cliente('PATCH', `/api/clients/${c.id}`, { buzonesContratados: 5 })).statusCode, 403);
  for (const malo of [-1, 1.5, '3', 100001]) assert.equal((await contratar(c.id, malo)).statusCode, 400, String(malo));
  assert.equal((await admin('GET', `/api/clients/${c.id}`)).json().client.buzonesContratados, null);

  await contratar(c.id, 0);
  const sinNinguno = await c.cliente('POST', '/api/mailboxes', { domainId: c.domainId, localPart: 'uno' });
  assert.equal(sinNinguno.json().error, 'No hay ningún buzón contratado. Solicita a tu proveedor una ampliación.');
  // Cambiar otro dato no toca el número, y repetir el mismo no deja otra anotación.
  await admin('PATCH', `/api/clients/${c.id}`, { notes: 'Nota' });
  await contratar(c.id, 0);
  assert.equal((await admin('GET', `/api/clients/${c.id}`)).json().client.buzonesContratados, 0);
  const anotaciones = (await admin('GET', `/api/audit?clientId=${c.id}`)).json().entries as { action: string; detail: object; label: string }[];
  const propias = anotaciones.filter((a) => a.action === 'client.contracted_mailboxes');
  assert.equal(propias.length, 1);
  assert.equal(propias[0]!.label, 'Buzones contratados actualizados');
});
