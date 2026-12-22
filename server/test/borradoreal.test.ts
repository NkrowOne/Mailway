import fs from 'node:fs';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { db, now } from '../src/core/db';
import { getEngine } from '../src/engine';
import type { DemoEngine } from '../src/engine/demo';
import type { EngineSerie } from '../src/engine/types';
import { alertaAbierta } from '../src/modules/alerts';
import { anotarBorrado, compactarBaseUnaVez, limpiarBases, type BorradoReal } from '../src/modules/borradoreal';
import { anotarBorradosAnteriores } from '../src/modules/borradowebmail';
import { prepararReconstruccion, registrarReconstruccion } from '../src/modules/reconstruccion';
import { ejecutarMotor } from '../src/tools/motor';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Borrado real: qué se anota al borrar un buzón, cuándo toca rehacer el almacén
 * del motor y qué ve Skyway. El almacén en sí se prueba con el motor real en
 * deploy/prueba-almacen.py.
 */

const DIA = 24 * 60 * 60 * 1000;
let ctx: TestContext;
let crudo: DemoEngine & Record<string, unknown>;
let limpiezas = 0;

before(async () => {
  ctx = await adminContext();
  crudo = getEngine({ saltarMantenimiento: true }) as DemoEngine & Record<string, unknown>;
});

beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'borrado_real%'").run();
  limpiezas = 0;
  crudo.detectSerie = async (): Promise<EngineSerie> => '1';
  crudo.purgeDeletedData = async () => {
    limpiezas += 1;
  };
});

const como = (method: 'GET' | 'DELETE', url: string) => ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie } });
const publicado = async () => (await como('GET', '/api/integrations/info')).json() as { features: Record<string, unknown>; borradoReal: BorradoReal };

async function orden(...argv: string[]): Promise<{ codigo: number; json: Record<string, unknown> }> {
  const salida: string[] = [];
  const codigo = await ejecutarMotor(argv, { out: (l) => salida.push(l), err: () => undefined });
  return { codigo, json: JSON.parse(salida[0]!) as Record<string, unknown> };
}

test('borrar un buzón deja pendiente el borrado real hasta que se rehace el almacén', async () => {
  const { clientId } = await createClient(ctx, { name: 'Borrado' });
  const { domainId } = await createDomain(ctx, clientId);
  const { mailboxId } = await createMailbox(ctx, domainId, 'ana');
  assert.equal((await prepararReconstruccion(0)).necesario, false, 'sin nada borrado no se toca el motor');

  assert.equal((await como('DELETE', `/api/mailboxes/${mailboxId}`)).statusCode, 200);
  const antes = await publicado();
  assert.equal(antes.features.borradoReal, true);
  assert.equal(antes.borradoReal.correo.pendiente, true);
  assert.equal(antes.borradoReal.correo.inicioAt, null);

  const t = now() + 1;
  const p = await prepararReconstruccion(2, t);
  assert.deepEqual([p.necesario, p.inicio, limpiezas], [true, t, 1]);
  assert.equal((await publicado()).borradoReal.correo.pendiente, true, 'preparar no lo da por hecho');

  registrarReconstruccion('bien', t, t + 1000);
  assert.deepEqual((await publicado()).borradoReal.correo, { pendiente: false, inicioAt: t, terminadoAt: t + 1000, motoresAnteriores: 2 });
});

test('lo borrado mientras se rehace el almacén espera a la siguiente vez', async () => {
  const t = now();
  anotarBorrado(t - 10);
  const { inicio } = await prepararReconstruccion(0, t);
  anotarBorrado(t + 5);
  registrarReconstruccion('bien', inicio!, t + 1000);
  assert.equal((await publicado()).borradoReal.correo.pendiente, true);
});

test('como mucho una vez por semana, y otra vez a la noche siguiente si falla', async () => {
  const t = now();
  anotarBorrado(t - 10);
  registrarReconstruccion('bien', t);
  anotarBorrado(t + DIA);
  assert.equal((await prepararReconstruccion(0, t + 2 * DIA)).necesario, false);
  // La copia no sale siempre a la misma hora exacta: unos minutos antes también vale.
  assert.equal((await prepararReconstruccion(0, t + 7 * DIA - 60_000)).necesario, true);
  registrarReconstruccion('mal', t + 7 * DIA);
  assert.equal(alertaAbierta('borrado_real'), true);
  assert.equal((await publicado()).borradoReal.correo.inicioAt, t, 'un fallo no cuenta como borrado');
  assert.equal((await prepararReconstruccion(0, t + 8 * DIA)).necesario, true);
  registrarReconstruccion('sin-cerrar', t + 8 * DIA);
  assert.equal(alertaAbierta('borrado_real:sin-cerrar'), true);
  registrarReconstruccion('bien', t + 8 * DIA);
  assert.equal(alertaAbierta('borrado_real:sin-cerrar'), false);
  assert.equal(alertaAbierta('borrado_real'), false);
});

test('sin Stalwart 1.x no se rehace, y si el motor no limpia, la orden falla', async () => {
  anotarBorrado();
  crudo.detectSerie = async (): Promise<EngineSerie> => '0.16';
  assert.equal((await prepararReconstruccion(0)).necesario, false);
  crudo.detectSerie = async (): Promise<EngineSerie> => '1';
  crudo.purgeDeletedData = async () => {
    throw new Error('sin respuesta');
  };
  const r = await orden('almacen', 'preparar');
  assert.deepEqual([r.codigo, r.json.ok], [1, false]);
});

test('órdenes de la terminal: valida las opciones y anota el resultado', async () => {
  for (const mal of [['almacen'], ['almacen', 'preparar', '--otra'], ['almacen', 'resultado', 'bien'], ['almacen', 'resultado', 'regular', '--inicio', '1'], ['almacen', 'resultado', 'bien', '--inicio', 'x']]) {
    assert.equal((await orden(...mal)).codigo, 2, mal.join(' '));
  }
  anotarBorrado();
  const p = await orden('almacen', 'preparar', '--motores-anteriores', '1');
  assert.deepEqual([p.codigo, p.json.necesario], [0, true]);
  const fin = await orden('almacen', 'resultado', 'bien', '--inicio', String(p.json.inicio));
  assert.equal(fin.codigo, 0);
  assert.equal((await publicado()).borradoReal.correo.inicioAt, p.json.inicio);
});

test('lo borrado en la base del panel desaparece de sus ficheros', async () => {
  const marca = 'marca-de-prueba-que-no-debe-quedar';
  const enFicheros = () => [config.dbPath, `${config.dbPath}-wal`].some((f) => fs.existsSync(f) && fs.readFileSync(f).includes(marca));
  const poner = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)');
  for (let i = 0; i < 200; i++) poner.run(`prueba-${i}`, `${marca} ${i}`.repeat(20));
  assert.equal(enFicheros(), true);
  db.prepare("DELETE FROM settings WHERE key LIKE 'prueba-%'").run();
  assert.equal(enFicheros(), true, 'el registro de escritura aún lo guarda');
  compactarBaseUnaVez();
  assert.equal(limpiarBases(), true);
  assert.equal(enFicheros(), false);
  assert.ok((await publicado()).borradoReal.bases.limpiasAt);
});

test('al actualizar se compacta la base una sola vez y lo ya borrado queda pendiente en el motor', async () => {
  // Con la base ocupada no puede: el panel arranca igual y no da nada por limpio.
  db.exec('BEGIN');
  assert.equal(compactarBaseUnaVez(), 'fallo');
  db.exec('COMMIT');
  assert.equal(limpiarBases(), false);
  assert.equal((await publicado()).borradoReal.bases.limpiasAt, null);
  assert.equal(compactarBaseUnaVez(), 'hecha');
  assert.equal(compactarBaseUnaVez(), 'ya');
  assert.equal((await publicado()).borradoReal.correo.pendiente, true);
});

test('al borrar un buzón, sus nombres esperan a que el correo web quede limpio', async () => {
  db.prepare('DELETE FROM webmail_borrados').run();
  const { clientId } = await createClient(ctx, { name: 'Webmail' });
  const { domainId, domain } = await createDomain(ctx, clientId);
  const { mailboxId } = await createMailbox(ctx, domainId, 'eva');
  await createMailbox(ctx, domainId, 'leo');
  db.prepare('UPDATE mailboxes SET login_anterior = ? WHERE id = ?').run('eva@anterior.test', mailboxId);
  assert.equal((await publicado()).borradoReal.webmail.pendiente, false);

  assert.equal((await como('DELETE', `/api/mailboxes/${mailboxId}`)).statusCode, 200);
  // La dirección se da a otra persona antes de limpiar el correo web.
  await createMailbox(ctx, domainId, 'eva');
  const lista = await orden('almacen', 'webmail');
  assert.equal(lista.codigo, 0);
  assert.deepEqual(
    (lista.json.borrados as { nombre: string; reutilizado: boolean }[]).map((b) => [b.nombre, b.reutilizado]),
    [['eva@anterior.test', false], [`eva@${domain}`, true]],
  );
  assert.deepEqual((await publicado()).borradoReal.webmail, { pendiente: true, limpioAt: null });

  assert.equal((await orden('almacen', 'webmail-limpio')).codigo, 2);
  assert.equal((await orden('almacen', 'webmail-limpio', '--inicio', String(lista.json.inicio))).codigo, 0);
  assert.deepEqual((await publicado()).borradoReal.webmail, { pendiente: false, limpioAt: lista.json.inicio });
  assert.deepEqual((await orden('almacen', 'webmail')).json.borrados, []);
});

test('al eliminar un dominio se anotan sus buzones, y al actualizar, los que se borraron antes', async () => {
  db.prepare('DELETE FROM webmail_borrados').run();
  const { clientId } = await createClient(ctx, { name: 'Antiguos' });
  const { domainId, domain } = await createDomain(ctx, clientId);
  await createMailbox(ctx, domainId, 'uno');
  const vivo = await createDomain(ctx, (await createClient(ctx, { name: 'Otro' })).clientId);
  await createMailbox(ctx, vivo.domainId, 'dos');
  assert.equal((await como('DELETE', `/api/domains/${domainId}?confirm=${domain}`)).statusCode, 200);
  const nombres = () => (db.prepare('SELECT nombre FROM webmail_borrados').all() as { nombre: string }[]).map((f) => f.nombre);
  assert.deepEqual(nombres(), [`uno@${domain}`]);

  db.prepare('DELETE FROM webmail_borrados').run();
  anotarBorradosAnteriores();
  assert.ok(nombres().includes(`uno@${domain}`), 'sale de la Actividad');
  assert.ok(!nombres().includes(`dos@${vivo.domain}`), 'un buzón que existe no se toca');
});
