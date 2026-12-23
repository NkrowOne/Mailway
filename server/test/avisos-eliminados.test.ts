import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { db, now } from '../src/core/db';
import { fireAlert, olvidarEnAvisos, resolveAlert } from '../src/modules/alerts';
import { sincronizarRecepcionExterna } from '../src/modules/recepcion';
import { adminContext, createClient, createDomain, createMailbox, motorDemo, type TestContext } from './helpers';

/*
 * Los avisos del servidor nombran dominios y buzones de varios clientes, así
 * que no se borran con ninguno: al eliminar uno, su nombre desaparece de ellos.
 */

let ctx: TestContext;
before(async () => {
  ctx = await adminContext();
});

let n = 0;
/** Un aviso del servidor, abierto o resuelto. */
function aviso(message: string, resuelto = false): number {
  const dedupeKey = `prueba:${(n += 1)}`;
  fireAlert({ severity: 'warning', type: 'prueba', title: 'Aviso de prueba', message, dedupeKey, quiet: true });
  const { id } = db.prepare('SELECT id FROM alerts WHERE dedupe_key = ?').get(dedupeKey) as { id: number };
  if (resuelto) resolveAlert(dedupeKey);
  return id;
}
const texto = (id: number) => (db.prepare('SELECT message FROM alerts WHERE id = ?').get(id) as { message: string } | undefined)?.message;
const eliminar = (url: string) => ctx.app.inject({ method: 'DELETE', url, headers: { cookie: ctx.adminCookie } });

test('en un aviso abierto se quita solo ese dominio, con sus direcciones y subdominios', () => {
  const id = aviso('Dominios: uno.es, mi-uno.es, uno.es.net, webmail.uno.es, dos.es. Buzones: ana.lopez+x@uno.es, ana@dos.es (UNO.ES).');
  olvidarEnAvisos('uno.es');
  assert.equal(texto(id), 'Dominios: (eliminado), mi-uno.es, uno.es.net, (eliminado), dos.es. Buzones: (eliminado), ana@dos.es ((eliminado)).');
});

test('un aviso resuelto que lo nombra se borra; el que nombra a otro parecido, no', () => {
  const suyo = aviso('Dominios: tres.es, cuatro.es.', true);
  const ajeno = aviso('Dominios: mi-tres.es.', true);
  olvidarEnAvisos('tres.es');
  assert.deepEqual([texto(suyo), texto(ajeno)], [undefined, 'Dominios: mi-tres.es.']);
});

test('un dominio con eñe se quita también como lo ve la administración', () => {
  const id = aviso('Dominios: peñalba.es, xn--pealba-xwa.es, dos.es.');
  olvidarEnAvisos('xn--pealba-xwa.es');
  assert.equal(texto(id), 'Dominios: (eliminado), (eliminado), dos.es.');
});

test('al eliminar un buzón y después su dominio, los avisos dejan de nombrarlos', async () => {
  const { clientId } = await createClient(ctx);
  const { domainId } = await createDomain(ctx, clientId, 'baja-avisos.es');
  const { mailboxId } = await createMailbox(ctx, domainId, 'ana');
  const id = aviso('Buzones: ana@baja-avisos.es, juana@baja-avisos.es, luis@otro-avisos.es.');
  assert.equal((await eliminar(`/api/mailboxes/${mailboxId}`)).statusCode, 200);
  assert.equal(texto(id), 'Buzones: (eliminado), juana@baja-avisos.es, luis@otro-avisos.es.');
  assert.equal((await eliminar(`/api/domains/${domainId}`)).statusCode, 200);
  assert.equal(texto(id), 'Buzones: (eliminado), (eliminado), luis@otro-avisos.es.');
});

test('el aviso de los dominios que reciben fuera enumera los de ahora, sin repetir el envío ni contar a un cliente suspendido', async (t) => {
  const motor = motorDemo();
  t.mock.method(motor, 'syncRemoteDomains', async () => ({ unsupported: true, changed: false, customized: false, errors: [] }));
  const abiertos = () => db.prepare("SELECT id, message FROM alerts WHERE dedupe_key = 'engine_recepcion_sin_soporte' AND resolved_at IS NULL").all() as { id: number; message: string }[];
  const fuera: { clientId: string; domainId: string; domain: string }[] = [];
  for (const domain of ['fuera-a.es', 'fuera-b.es']) {
    const { clientId } = await createClient(ctx);
    const { domainId } = await createDomain(ctx, clientId, domain);
    db.prepare('UPDATE domains SET recepcion_externa = 1 WHERE id = ?').run(domainId);
    fuera.push({ clientId, domainId, domain });
  }
  await sincronizarRecepcionExterna();
  const [primero] = abiertos();
  assert.match(primero!.message, /^Dominios: fuera-a\.es, fuera-b\.es\./);

  // Uno se va: Skyway suspende al cliente. El aviso sigue siendo el mismo, sin él.
  db.prepare('UPDATE clients SET suspended = 1 WHERE id = ?').run(fuera[0]!.clientId);
  await sincronizarRecepcionExterna();
  assert.deepEqual(abiertos().map((a) => a.id), [primero!.id]);
  assert.match(abiertos()[0]!.message, /^Dominios: fuera-b\.es\./);

  // Eliminado el otro, el aviso se cierra y no queda su nombre en ninguno.
  assert.equal((await eliminar(`/api/domains/${fuera[1]!.domainId}`)).statusCode, 200);
  await sincronizarRecepcionExterna();
  assert.deepEqual(abiertos(), []);
  const { quedan } = db.prepare("SELECT COUNT(*) AS quedan FROM alerts WHERE message LIKE '%fuera-b.es%' AND created_at <= ?").get(now()) as { quedan: number };
  assert.equal(quedan, 0);
});
