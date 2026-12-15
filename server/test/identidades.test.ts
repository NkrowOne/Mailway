import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import {
  decidirIdentidad,
  esperarIdentidades,
  limpiarNombreIdentidad,
  programarIdentidadBuzon,
  programarIdentidadesBulwark,
  sincronizarIdentidad,
} from '../src/modules/identidades';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import {
  adminContext,
  cookieFrom,
  createClient,
  createDomain,
  createMailbox,
  motorDemo,
  type TestContext,
} from './helpers';

/*
 * Nombre del remitente del correo web nuevo: la identidad de envío JMAP de
 * Stalwart 0.16 sigue al nombre visible del panel con la regla de
 * mailway_perfil (se respeta lo que el titular escribió en el correo web).
 * El motor de demostración simula las identidades de 0.16 solo con
 * `identidadesJmap`; sin ella, como 0.15, no hay nada que hacer.
 */

let ctx: TestContext;
let ip = 0;

before(async () => {
  ctx = await adminContext();
});

beforeEach(() => {
  motorDemo().identidadesJmap = true;
});

after(() => {
  motorDemo().identidadesJmap = false;
});

async function buzon(clientId?: string) {
  const cliente = clientId ? { clientId } : await createClient(ctx);
  const { domainId } = await createDomain(ctx, cliente.clientId);
  const b = await createMailbox(ctx, domainId);
  return { ...b, clientId: cliente.clientId, domainId };
}

/** Identidades tal como las ve Bulwark (las crea si aún no hay, como el motor). */
async function identidades(email: string) {
  return (await motorDemo().getIdentities(email)) ?? [];
}

function anotado(mailboxId: string): string | null {
  return (db.prepare('SELECT identidad_nombre FROM mailboxes WHERE id = ?').get(mailboxId) as { identidad_nombre: string | null })
    .identidad_nombre;
}

async function sesionPortal(email: string, password: string): Promise<string> {
  ip += 1;
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email, password },
    remoteAddress: `10.41.0.${ip}`,
  });
  assert.equal(res.statusCode, 200, res.body);
  return cookieFrom(res);
}

async function nombreEnPortal(cookie: string, displayName: string): Promise<void> {
  const res = await ctx.app.inject({ method: 'PATCH', url: '/api/portal/profile', headers: { cookie }, payload: { displayName } });
  assert.equal(res.statusCode, 200, res.body);
  await esperarIdentidades();
}

test('regla de mailway_perfil: vacía o del panel se cambia; la del titular se respeta', () => {
  const i = (name: string) => ({ id: 'b', name, email: 'ana@ejemplo.test' });
  assert.equal(decidirIdentidad(i('Ana'), 'Ana', []), 'igual');
  assert.equal(decidirIdentidad(i(''), 'Ana', []), 'poner');
  // Sin descripción, Stalwart nombra la identidad con la dirección.
  assert.equal(decidirIdentidad(i('ana@ejemplo.test'), 'Ana', []), 'poner');
  assert.equal(decidirIdentidad(i('ANA@Ejemplo.test'), 'Ana', []), 'poner');
  assert.equal(decidirIdentidad(i('ana@ejemplo.test'), '', []), 'igual');
  // La de otra dirección del buzón lleva la principal (o el usuario del motor).
  assert.equal(decidirIdentidad(i('ana@anterior.test'), 'Ana', [], ['ana@anterior.test']), 'poner');
  assert.equal(decidirIdentidad(i('ana@otro.test'), 'Ana', [], ['ana@anterior.test']), 'respetar');
  assert.equal(decidirIdentidad(i('Ana Vieja'), 'Ana', ['Ana Vieja']), 'poner');
  assert.equal(decidirIdentidad(i('Ana (Ventas)'), 'Ana', ['Ana Vieja']), 'respetar');
  // Un nombre del panel también se puede quitar, como en Roundcube.
  assert.equal(decidirIdentidad(i('Ana Vieja'), '', ['Ana Vieja']), 'poner');

  assert.equal(limpiarNombreIdentidad('  Ana\r\nBcc: x@y.test\t '), 'Ana Bcc: x@y.test');
  assert.equal([...limpiarNombreIdentidad('ñ'.repeat(90))].length, 80);
});

test('sin identidades en el motor (0.15 o demostración) no se hace nada', async () => {
  const b = await buzon();
  motorDemo().identidadesJmap = false;
  const cookie = await sesionPortal(b.email, b.password);
  await nombreEnPortal(cookie, 'Ana García');
  assert.deepEqual(await sincronizarIdentidad(b.mailboxId), { estado: 'sin-identidades', cambiadas: 0, respetadas: 0 });
  assert.equal(anotado(b.mailboxId), null);
});

test('«Mi buzón»: el nombre nuevo llega a la identidad creada sin nombre', async () => {
  const b = await buzon();
  // Bulwark la lee antes de que haya nombre: el motor la crea con la dirección.
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    [b.email],
  );
  const cookie = await sesionPortal(b.email, b.password);
  await nombreEnPortal(cookie, 'Ana García');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Ana García'],
  );
  assert.equal(anotado(b.mailboxId), 'Ana García');

  // Y los siguientes cambios del panel también llegan.
  await nombreEnPortal(cookie, 'Ana García López');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Ana García López'],
  );
  assert.equal(anotado(b.mailboxId), 'Ana García López');
});

test('ficha del buzón: el nombre visible que cambia la administración llega a la identidad', async () => {
  const b = await buzon();
  await identidades(b.email);
  const res = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/mailboxes/${b.mailboxId}`,
    headers: { cookie: ctx.adminCookie },
    payload: { displayName: 'Luis Pérez' },
  });
  assert.equal(res.statusCode, 200, res.body);
  await esperarIdentidades();
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Luis Pérez'],
  );
  assert.equal(anotado(b.mailboxId), 'Luis Pérez');
});

test('la identidad creada con el nombre anterior del panel sigue al cambio', async () => {
  const b = await buzon();
  const cookie = await sesionPortal(b.email, b.password);
  // El nombre cambia sin identidades todavía (nadie ha entrado en el correo web).
  motorDemo().identidadesJmap = false;
  await nombreEnPortal(cookie, 'Beto');
  motorDemo().identidadesJmap = true;
  // Al entrar en Bulwark el motor la crea con la descripción de entonces.
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Beto'],
  );
  assert.equal(anotado(b.mailboxId), null);
  await nombreEnPortal(cookie, 'Beto Ruiz');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Beto Ruiz'],
  );
});

test('el nombre que el titular escribió en el correo web se respeta', async () => {
  const b = await buzon();
  const cookie = await sesionPortal(b.email, b.password);
  await nombreEnPortal(cookie, 'Carla');
  motorDemo().editarIdentidad(b.email, b.email, 'Carla (Administración)');
  await nombreEnPortal(cookie, 'Carla Pérez');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Carla (Administración)'],
  );
  // Lo anotado sigue siendo lo último que puso el panel.
  assert.equal(anotado(b.mailboxId), 'Carla');

  // Si vuelve a dejar el del panel, los cambios siguientes llegan otra vez.
  motorDemo().editarIdentidad(b.email, b.email, 'Carla Pérez');
  programarIdentidadBuzon(b.mailboxId);
  await esperarIdentidades();
  assert.equal(anotado(b.mailboxId), 'Carla Pérez');
  await nombreEnPortal(cookie, 'Carla Pérez Gil');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Carla Pérez Gil'],
  );
});

test('un fallo del motor no afecta a la ruta y se arregla en la siguiente ocasión', async () => {
  const b = await buzon();
  await identidades(b.email);
  const cookie = await sesionPortal(b.email, b.password);
  motorDemo().fallarProxima('setIdentityName', b.email);
  await nombreEnPortal(cookie, 'Dani');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    [b.email],
  );
  assert.equal(anotado(b.mailboxId), null);
  // Siguiente acceso al correo web (o paso a Bulwark): se completa.
  programarIdentidadBuzon(b.mailboxId);
  await esperarIdentidades();
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Dani'],
  );
  assert.equal(anotado(b.mailboxId), 'Dani');
});

test('con el motor en mantenimiento no se toca nada', async () => {
  const b = await buzon();
  db.prepare('UPDATE mailboxes SET display_name = ? WHERE id = ?').run('Eva', b.mailboxId);
  activarMantenimiento(5);
  try {
    assert.equal((await sincronizarIdentidad(b.mailboxId)).estado, 'omitida');
  } finally {
    desactivarMantenimiento();
  }
  assert.equal(motorDemo().identidadesDe(b.email), null);
  assert.equal((await sincronizarIdentidad(b.mailboxId)).estado, 'hecha');
  assert.deepEqual(
    (await identidades(b.email)).map((i) => i.name),
    ['Eva'],
  );
});

test('paso al correo web nuevo: todos los buzones del cliente y solo los suyos', async () => {
  const a = await buzon();
  const b = await createMailbox(ctx, a.domainId);
  const c = await createMailbox(ctx, a.domainId);
  const otro = await buzon();
  for (const x of [a, b, c, otro]) await identidades(x.email);
  // Nombres puestos antes de que el panel cuidara las identidades (sin
  // sincronizar): las de la dirección se ponen al día.
  for (const [x, nombre] of [
    [a, 'Fran'],
    [b, 'Gema'],
    [c, 'Hugo'],
    [otro, 'Otro Cliente'],
  ] as const) {
    db.prepare('UPDATE mailboxes SET display_name = ? WHERE id = ?').run(nombre, x.mailboxId);
  }
  motorDemo().editarIdentidad(c.email, c.email, 'Hugo a mano');

  programarIdentidadesBulwark(a.clientId);
  await esperarIdentidades();
  assert.deepEqual((await identidades(a.email)).map((i) => i.name), ['Fran']);
  assert.deepEqual((await identidades(b.email)).map((i) => i.name), ['Gema']);
  assert.deepEqual((await identidades(c.email)).map((i) => i.name), ['Hugo a mano']);
  assert.deepEqual((await identidades(otro.email)).map((i) => i.name), [otro.email]);
  assert.equal(anotado(otro.mailboxId), null);
});

test('varios cambios seguidos se juntan y cuentan todos los nombres anteriores', async () => {
  const b = await buzon();
  db.prepare('UPDATE mailboxes SET display_name = ? WHERE id = ?').run('Uno', b.mailboxId);
  await identidades(b.email);
  // Cambios del panel sin esperar: la fila va por delante de la identidad.
  db.prepare('UPDATE mailboxes SET display_name = ? WHERE id = ?').run('Tres', b.mailboxId);
  programarIdentidadBuzon(b.mailboxId, { anterior: 'Uno' });
  programarIdentidadBuzon(b.mailboxId, { anterior: 'Dos' });
  await esperarIdentidades();
  assert.deepEqual((await identidades(b.email)).map((i) => i.name), ['Tres']);
});

test('cambio de dominio: las identidades de la dirección vigente y del usuario anterior', async () => {
  const cliente = await createClient(ctx);
  const plan = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${cliente.clientId}`,
    headers: { cookie: ctx.adminCookie },
    payload: { planId: 'plan_agencia' },
  });
  assert.equal(plan.statusCode, 200, plan.body);
  const viejo = await createDomain(ctx, cliente.clientId);
  const nuevo = await createDomain(ctx, cliente.clientId);
  const b = await createMailbox(ctx, viejo.domainId, 'iris');
  const nueva = `iris@${nuevo.domain}`;
  // «Pasar»: en el motor entra aún con el usuario anterior y tiene las dos
  // direcciones; en la base el buzón ya vive en el dominio nuevo.
  await motorDemo().setAddresses(b.email, { add: [nueva] });
  db.prepare('UPDATE mailboxes SET domain_id = ?, usuario_motor = ?, display_name = ? WHERE id = ?').run(
    nuevo.domainId,
    b.email,
    'Iris',
    b.mailboxId,
  );
  assert.deepEqual(
    (await identidades(b.email)).map((i) => [i.email, i.name]),
    [
      [b.email, b.email],
      [nueva, b.email],
    ],
  );
  assert.deepEqual(await sincronizarIdentidad(b.mailboxId), { estado: 'hecha', cambiadas: 2, respetadas: 0 });
  assert.deepEqual(
    (await identidades(b.email)).map((i) => [i.email, i.name]),
    [
      [b.email, 'Iris'],
      [nueva, 'Iris'],
    ],
  );
});
