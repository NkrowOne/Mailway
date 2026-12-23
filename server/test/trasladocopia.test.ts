import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext as Prueba } from 'node:test';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import { ESPERA_REINTENTO_MS, MAX_INTERRUPCIONES, revisarCopiasDeTraslado, SIN_SENAL_MS } from '../src/modules/trasladocopia';
import { NOMBRES_TEMPORALES } from '../src/modules/apppasswords';
import { MAX_INTENTOS_AL_DIA } from '../src/modules/trasladorutas';
import { instalarDnsFalso } from './dns-falso';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Lo que pide el contenedor que copia el correo de otro proveedor: recoge un
 * traslado con un turno, da señal y entrega el resultado. Un traslado
 * cancelado, vencido o con otro turno no cambia aunque el contenedor llegue
 * tarde.
 */

const DIA = 86_400_000;
const TOKEN = 'secreto-del-contenedor-0123456789abcdef';
const ORIGEN = 'imap.anterior.example';
const CLAVE = 'clave-del-proveedor-anterior';

let ctx: TestContext;
let ipSeq = 0;

before(async () => {
  ctx = await adminContext();
  config.trasladoToken = TOKEN;
});

beforeEach(async () => {
  desactivarMantenimiento();
  db.prepare('DELETE FROM traslados_correo').run();
  await revisarCopiasDeTraslado();
});

function dns(t: Prueba, a: Record<string, string[]> = { [ORIGEN]: ['93.184.216.34'] }): void {
  instalarDnsFalso(t, { a, aaaa: {} });
}

async function titular() {
  const client = await createClient(ctx, { withUser: true });
  const { domainId } = await createDomain(ctx, client.clientId);
  const buzon = await createMailbox(ctx, domainId);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: buzon.email, password: buzon.password },
    remoteAddress: `10.45.0.${(ipSeq += 1)}`,
  });
  assert.equal(res.statusCode, 200, res.body);
  return { ...client, ...buzon, cookie: cookieFrom(res) };
}
type Titular = Awaited<ReturnType<typeof titular>>;

function portal(b: Titular, ruta = '', payload?: object) {
  return ctx.app.inject({ method: 'POST', url: `/api/portal/traslado${ruta}`, headers: { cookie: b.cookie }, payload });
}
async function pedir(b: Titular) {
  const res = await portal(b, '', { servidor: ORIGEN, usuario: 'ana@anterior.example', clave: CLAVE });
  assert.equal(res.statusCode, 200, res.body);
}

function interno(ruta: string, payload: object = {}, headers: Record<string, string> = { 'x-mailway-token': TOKEN }) {
  return ctx.app.inject({ method: 'POST', url: `/api/interno/traslado/${ruta}`, headers, payload });
}
interface Encargo {
  turno: string;
  origen: { host: string; ip: string; usuario: string; clave: string };
  destino: { usuario: string; clave: string };
}
async function tomar(): Promise<Encargo | null> {
  const res = await interno('turno');
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  return (res.json() as { encargo: Encargo | null }).encargo;
}
async function progreso(turno: string, copiados = 1): Promise<boolean> {
  const res = await interno('progreso', { turno, origen: 10, copiados });
  assert.equal(res.statusCode, 200, res.body);
  return (res.json() as { seguir: boolean }).seguir;
}
async function resultado(turno: string, valor: string): Promise<boolean> {
  const res = await interno('resultado', { turno, origen: 10, copiados: 9, sinCopiar: 1, resultado: valor });
  assert.equal(res.statusCode, 200, res.body);
  return (res.json() as { anotado: boolean }).anotado;
}

interface Fila {
  estado: string;
  fallo: string | null;
  turno: string | null;
  clave_cifrada: string | null;
  mensajes_origen: number | null;
  mensajes_copiados: number;
  mensajes_sin_copiar: number;
  pasadas: number;
  interrupciones: number;
}
function fila(b: Titular): Fila {
  return db
    .prepare('SELECT * FROM traslados_correo WHERE mailbox_id = ? ORDER BY rowid DESC LIMIT 1')
    .get(b.mailboxId) as Fila;
}
function temporales(b: Titular): number {
  return (
    db
      .prepare('SELECT COUNT(*) AS c FROM app_passwords WHERE mailbox_id = ? AND name = ?')
      .get(b.mailboxId, NOMBRES_TEMPORALES.traslado) as { c: number }
  ).c;
}
function envejecer(b: Titular, ms: number): void {
  db.prepare('UPDATE traslados_correo SET latido_at = latido_at - ? WHERE mailbox_id = ?').run(ms, b.mailboxId);
}

test('solo el contenedor, con su secreto y por la red interna', async () => {
  for (const ruta of ['turno', 'progreso', 'resultado']) {
    assert.equal((await interno(ruta, {}, {})).statusCode, 401);
    assert.equal((await interno(ruta, {}, { 'x-mailway-token': `${TOKEN}x` })).statusCode, 401);
    assert.equal((await interno(ruta, {}, { cookie: ctx.adminCookie })).statusCode, 401);
    // Traefik añade X-Forwarded-For a todo lo que llega de Internet.
    assert.equal((await interno(ruta, {}, { 'x-mailway-token': TOKEN, 'x-forwarded-for': '10.0.0.1' })).statusCode, 404);
  }
  config.trasladoToken = '';
  try {
    assert.equal((await interno('turno')).statusCode, 404);
  } finally {
    config.trasladoToken = TOKEN;
  }
});

test('la copia completa anota las cifras y elimina la contraseña temporal', async (t) => {
  dns(t);
  const b = await titular();
  assert.equal(await tomar(), null);
  await pedir(b);
  const encargo = (await tomar())!;
  assert.deepEqual(encargo.origen, { host: ORIGEN, ip: '93.184.216.34', usuario: 'ana@anterior.example', clave: CLAVE });
  assert.equal(encargo.destino.usuario, b.email);
  assert.notEqual(encargo.destino.clave, b.password);
  assert.equal(temporales(b), 1);
  // Uno cada vez.
  assert.equal(await tomar(), null);

  assert.equal(await progreso(encargo.turno, 4), true);
  assert.deepEqual([fila(b).mensajes_origen, fila(b).mensajes_copiados], [10, 4]);

  assert.equal(await resultado(encargo.turno, 'copiado'), true);
  const f = fila(b);
  assert.deepEqual(
    [f.estado, f.fallo, f.turno, f.mensajes_copiados, f.mensajes_sin_copiar, f.pasadas],
    ['copiado', null, null, 9, 1, 1],
  );
  assert.equal(temporales(b), 0);
  assert.equal((await portal(b, '/repetir')).statusCode, 200);
  assert.ok(await tomar());
});

test('el servidor se vuelve a comprobar antes de cada copia', async (t) => {
  const b = await titular();
  const zona: Record<string, string[]> = { [ORIGEN]: ['93.184.216.34'] };
  dns(t, zona);
  await pedir(b);
  // Entre la solicitud y la copia, el nombre pasa a apuntar a la red interna.
  zona[ORIGEN] = ['10.203.53.10'];
  assert.equal(await tomar(), null);
  assert.deepEqual([fila(b).estado, fila(b).fallo], ['fallo', 'conexion']);
  assert.equal(temporales(b), 0);

  zona[ORIGEN] = ['93.184.216.35'];
  await portal(b, '/repetir');
  assert.equal((await tomar())!.origen.ip, '93.184.216.35');
});

for (const [nombre, cerrar, estado] of [
  ['cancelado', (b: Titular) => portal(b, '/cancelar'), 'cancelado'],
  [
    'vencido',
    async (b: Titular) => {
      db.prepare('UPDATE traslados_correo SET creado_at = creado_at - ? WHERE mailbox_id = ?').run(31 * DIA, b.mailboxId);
    },
    'caducado',
  ],
  [
    'de un buzón suspendido',
    (b: Titular) =>
      ctx.app.inject({
        method: 'PATCH',
        url: `/api/mailboxes/${b.mailboxId}`,
        headers: { cookie: ctx.adminCookie },
        payload: { status: 'suspended' },
      }),
    'cancelado',
  ],
] as const) {
  test(`un traslado ${nombre} detiene la copia y no admite su resultado`, async (t) => {
    dns(t);
    const b = await titular();
    await pedir(b);
    const { turno } = (await tomar())!;
    await cerrar(b);
    assert.equal(await progreso(turno, 7), false);
    assert.equal(await resultado(turno, 'copiado'), false);
    const f = fila(b);
    assert.deepEqual([f.estado, f.clave_cifrada, f.turno, f.mensajes_copiados, f.pasadas], [estado, null, null, 0, 0]);
    assert.equal(temporales(b), 0);
  });
}

test('sin señal vuelve a la cola y, a la tercera, falla; el turno anterior deja de valer', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  let anterior = '';
  for (let i = 1; i <= MAX_INTERRUPCIONES; i += 1) {
    const { turno } = (await tomar())!;
    if (anterior) assert.equal(await progreso(anterior), false);
    anterior = turno;
    envejecer(b, SIN_SENAL_MS + 1000);
    await revisarCopiasDeTraslado();
    assert.equal(fila(b).interrupciones, i);
    assert.equal(temporales(b), 0);
    if (i < MAX_INTERRUPCIONES) {
      assert.equal(fila(b).estado, 'pendiente');
      // No se vuelve a empezar al momento.
      assert.equal(await tomar(), null);
      envejecer(b, ESPERA_REINTENTO_MS + 1000);
    }
  }
  assert.deepEqual([fila(b).estado, fila(b).fallo], ['fallo', 'otro']);
  assert.equal(await resultado(anterior, 'copiado'), false);
  await portal(b, '/repetir');
  assert.equal(fila(b).interrupciones, 0);
  assert.ok(await tomar());
});

test('con el motor en mantenimiento no se empieza y la que está en curso se devuelve', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  const { turno } = (await tomar())!;
  activarMantenimiento(5, 'Copia de seguridad');
  assert.equal(await progreso(turno), false);
  assert.deepEqual([fila(b).estado, fila(b).interrupciones], ['pendiente', 0]);
  assert.equal(await tomar(), null);
  desactivarMantenimiento();
  assert.ok(await tomar());
  assert.equal(temporales(b), 1);
});

test('los datos del contenedor se validan y el motivo del fallo sale de una lista cerrada', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  const { turno } = (await tomar())!;
  const bueno = { turno, origen: 1, copiados: 1, sinCopiar: 0, resultado: 'credenciales' };
  for (const malo of [
    { resultado: `NO LOGIN ana ${CLAVE}` },
    { copiados: -1 },
    { copiados: 1.5 },
    { origen: '12' },
    { carpeta: 'Facturas' },
  ]) {
    assert.equal((await interno('resultado', { ...bueno, ...malo })).statusCode, 400);
  }
  assert.equal(fila(b).estado, 'en_curso');
  assert.equal((await interno('resultado', bueno)).statusCode, 200);
  assert.deepEqual([fila(b).estado, fila(b).fallo], ['fallo', 'credenciales']);
});

test('los servidores no válidos también cuentan para el tope diario del buzón', async (t) => {
  dns(t, {});
  const b = await titular();
  const probar = () => portal(b, '', { servidor: 'no-existe.example', usuario: 'ana', clave: 'x' });
  for (let i = 0; i < MAX_INTENTOS_AL_DIA; i += 1) assert.equal((await probar()).statusCode, 400);
  const res = await probar();
  assert.equal(res.statusCode, 429);
  assert.equal((res.json() as { code: string }).code, 'traslado_limite');
});
