import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { dominiosCerrados, sincronizarRecepcionCerrada } from '../src/modules/recepcioncerrada';
import { setInstanceSettings } from '../src/modules/settings';
import { instalarDnsFalso } from './dns-falso';
import { adminContext, createClient, createDomain, createMailbox, motorAcepta, motorDemo, type TestContext } from './helpers';

/*
 * Un cliente suspendido no entra en sus buzones, pero sigue recibiendo su
 * correo. Al cerrar la recepción, cada mensaje se rechaza. Aquí, las rutas y
 * lo que se repite si el motor falla; las reglas de cada serie del motor, en
 * stalwart.test.ts y motor016-unidad.test.ts, y el rechazo de verdad, en
 * panel-motor-real.test.ts.
 */

let ctx: TestContext;
before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ mailHostname: 'mail.servidor.test' });
});

const pedir = (method: 'GET' | 'PATCH' | 'DELETE' | 'POST', url: string, payload?: Record<string, unknown>) =>
  ctx.app.inject({ method, url, payload, headers: { cookie: ctx.adminCookie } });
const cambiar = (id: string, cambios: Record<string, unknown>) => pedir('PATCH', `/api/clients/${id}`, cambios);
const cerrados = () => motorDemo().closedDomains.map((d) => d.domain);
const alertas = () =>
  db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE dedupe_key = 'engine_recepcion_cerrada' AND resolved_at IS NULL").get() as { n: number };

async function clienteSuspendido(dominio: string) {
  const { clientId } = await createClient(ctx);
  const { domainId } = await createDomain(ctx, clientId, dominio);
  const buzon = await createMailbox(ctx, domainId, 'ana');
  assert.equal((await cambiar(clientId, { suspended: true })).statusCode, 200);
  return { clientId, domainId, buzon };
}

test('cerrar la recepción: solo con el cliente suspendido, y repetir la petición no cambia la fecha', async () => {
  const { clientId, buzon } = await clienteSuspendido('cierre-t1.es');
  assert.ok(!cerrados().includes('cierre-t1.es'), 'suspender no cierra la recepción');

  const r = await cambiar(clientId, { receptionClosed: true });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().reception, { applied: true, error: null });
  const desde = r.json().client.receptionClosedAt as number;
  assert.ok(Math.abs(Date.now() - desde) < 60_000);
  assert.deepEqual(motorDemo().closedDomains.find((d) => d.domain === 'cierre-t1.es'), { domain: 'cierre-t1.es', external: false });

  const otra = await cambiar(clientId, { receptionClosed: true });
  assert.equal(otra.json().client.receptionClosedAt, desde);
  assert.equal(otra.json().reception.applied, true, 'repetir la petición dice cómo está el motor');

  const resumen = await pedir('GET', `/api/integrations/clients/${clientId}/summary`);
  assert.equal(resumen.json().client.receptionClosedAt, desde);

  // Una sola entrada en la actividad, aunque se haya pedido dos veces.
  const anotadas = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'client.reception_closed' AND client_id = ?").get(clientId) as { n: number };
  assert.equal(anotadas.n, 1);

  // Otro cambio de la ficha no la abre.
  await cambiar(clientId, { notes: 'Nota' });
  assert.ok(cerrados().includes('cierre-t1.es'));

  // Al reactivar el cliente, la recepción se abre sin pedirlo.
  const reactivado = await cambiar(clientId, { suspended: false });
  assert.equal(reactivado.json().client.receptionClosedAt, null);
  assert.equal(reactivado.json().reception.applied, true);
  assert.ok(!cerrados().includes('cierre-t1.es'));
  assert.equal(await motorAcepta(buzon.email, buzon.password), true);
});

test('un cliente activo siempre recibe su correo', async () => {
  const { clientId } = await createClient(ctx);
  await createDomain(ctx, clientId, 'activo-t1.es');
  for (const cuerpo of [{ receptionClosed: true }, { receptionClosed: true, suspended: false }]) {
    const r = await cambiar(clientId, cuerpo);
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().code, 'client_active');
  }
  assert.ok(!cerrados().includes('activo-t1.es'));
  // Las dos cosas en la misma petición sí valen.
  assert.equal((await cambiar(clientId, { suspended: true, receptionClosed: true })).statusCode, 200);
  assert.ok(cerrados().includes('activo-t1.es'));
  assert.equal((await cambiar(clientId, { receptionClosed: false })).json().client.suspended, true);
  assert.ok(!cerrados().includes('activo-t1.es'), 'suspendido, pero vuelve a recibir');
});

test('si el motor falla, queda guardado, se avisa y el vigilante lo repite', async () => {
  const { clientId } = await clienteSuspendido('corte-t1.es');
  motorDemo().fallarProxima('syncClosedDomains');
  const r = await cambiar(clientId, { receptionClosed: true });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().reception.applied, false);
  assert.ok(r.json().reception.error);
  assert.ok(r.json().client.receptionClosedAt);
  assert.equal(alertas().n, 1);

  assert.deepEqual(await sincronizarRecepcionCerrada(), { applied: true, error: null });
  assert.ok(cerrados().includes('corte-t1.es'));
  assert.equal(alertas().n, 0, 'el aviso se cierra al aplicarse');

  // Y al revés: reactivado con el motor caído, se abre en el siguiente repaso.
  motorDemo().fallarProxima('syncClosedDomains');
  assert.equal((await cambiar(clientId, { suspended: false })).json().reception.applied, false);
  assert.ok(cerrados().includes('corte-t1.es'));
  await sincronizarRecepcionCerrada();
  assert.ok(!cerrados().includes('corte-t1.es'));
});

test('un MX en otro proveedor y un dominio eliminado cambian lo que se rechaza', async (t) => {
  const { clientId, domainId } = await clienteSuspendido('mudanza-t1.es');
  await cambiar(clientId, { receptionClosed: true });
  instalarDnsFalso(t, { mx: { 'mudanza-t1.es': [{ priority: 1, exchange: 'mx.otro.test' }] } });
  assert.equal((await pedir('POST', `/api/domains/${domainId}/verify`)).statusCode, 200);
  await sincronizarRecepcionCerrada();
  assert.deepEqual(motorDemo().closedDomains.find((d) => d.domain === 'mudanza-t1.es'), { domain: 'mudanza-t1.es', external: true });

  const borrado = await pedir('DELETE', `/api/domains/${domainId}?confirm=mudanza-t1.es`);
  assert.equal(borrado.statusCode, 200, borrado.body);
  await sincronizarRecepcionCerrada();
  assert.ok(!cerrados().includes('mudanza-t1.es'));
  assert.ok(!dominiosCerrados().some((d) => d.domain === 'mudanza-t1.es'));
});

test('sin sesión de administración no se puede cerrar', async () => {
  const { clientId } = await clienteSuspendido('ajeno-t1.es');
  const r = await ctx.app.inject({ method: 'PATCH', url: `/api/clients/${clientId}`, payload: { receptionClosed: true } });
  assert.equal(r.statusCode, 401);
  assert.ok(!cerrados().includes('ajeno-t1.es'));
});
