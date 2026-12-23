import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { TestContext as Prueba } from 'node:test';
import { config } from '../src/config';
import { decryptSecret } from '../src/core/crypto';
import { db } from '../src/core/db';
import { direccionPublica, proveedorSinTraslado } from '../src/core/servidorimap';
import {
  contarTrasladosAbiertos,
  DIAS_DESDE_COPIA,
  DIAS_DESDE_ENTREGA,
  MAX_AL_DIA,
  revisarTraslados,
} from '../src/modules/traslado';
import { revisarCopiasDeTraslado } from '../src/modules/trasladocopia';
import { instalarDnsFalso } from './dns-falso';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Traslado del correo de otro proveedor: la contraseña la escribe el titular,
 * se guarda cifrada y desaparece al cerrarse por cualquier vía; al panel solo
 * salen el estado y las cifras.
 */

const DIA = 86_400_000;
const CLAVE = ' clave-del-proveedor-anterior ';
const ORIGEN = 'imap.anterior.example';

let ctx: TestContext;
let ipSeq = 0;

before(async () => {
  ctx = await adminContext();
  config.trasladoToken = 'x'.repeat(32);
});

function dns(t: Prueba, a: Record<string, string[]> = {}, aaaa: Record<string, string[]> = {}): void {
  instalarDnsFalso(t, { a: { [ORIGEN]: ['93.184.216.34'], ...a }, aaaa });
}

async function titular() {
  const client = await createClient(ctx, { withUser: true });
  const { domainId } = await createDomain(ctx, client.clientId);
  const buzon = await createMailbox(ctx, domainId);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: buzon.email, password: buzon.password },
    remoteAddress: `10.44.0.${(ipSeq += 1)}`,
  });
  assert.equal(res.statusCode, 200, res.body);
  return { ...client, ...buzon, domainId, cookie: cookieFrom(res) };
}
type Titular = Awaited<ReturnType<typeof titular>>;

function pedir(b: Titular, datos: Record<string, unknown> = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/portal/traslado',
    headers: { cookie: b.cookie },
    payload: { servidor: ORIGEN, usuario: 'ana@anterior.example', clave: CLAVE, ...datos },
  });
}

function accion(b: Titular, ruta: string) {
  return ctx.app.inject({ method: 'POST', url: `/api/portal/traslado/${ruta}`, headers: { cookie: b.cookie } });
}

async function ver(b: Titular) {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/portal/traslado', headers: { cookie: b.cookie } });
  assert.equal(res.statusCode, 200, res.body);
  return (res.json() as { traslado: Record<string, unknown> | null }).traslado;
}

interface Fila {
  id: string;
  estado: string;
  servidor: string | null;
  usuario: string | null;
  clave_cifrada: string | null;
}
function fila(mailboxId: string): Fila {
  return db
    .prepare('SELECT * FROM traslados_correo WHERE mailbox_id = ? ORDER BY rowid DESC LIMIT 1')
    .get(mailboxId) as Fila;
}

function comprobarVaciada(mailboxId: string, estado: string): void {
  const f = fila(mailboxId);
  assert.equal(f.estado, estado);
  assert.deepEqual([f.servidor, f.usuario, f.clave_cifrada], [null, null, null]);
}

function poner(mailboxId: string, estado: string, extra: Record<string, number> = {}): void {
  db.prepare('UPDATE traslados_correo SET estado = ?, ultima_pasada_at = ?, creado_at = COALESCE(?, creado_at) WHERE id = ?').run(
    estado,
    extra.copia ?? null,
    extra.creado ?? null,
    fila(mailboxId).id,
  );
}

test('la petición guarda la contraseña cifrada y no la devuelve ni la registra', async (t) => {
  dns(t);
  const b = await titular();
  assert.equal(await ver(b), null);
  const res = await pedir(b, { servidor: ' IMAP.Anterior.example. ' });
  assert.equal(res.statusCode, 200, res.body);
  assert.ok(!res.body.includes(CLAVE.trim()));
  const f = fila(b.mailboxId);
  assert.equal(f.servidor, ORIGEN);
  assert.ok(!f.clave_cifrada!.includes(CLAVE.trim()));
  // Con sus espacios: pueden formar parte de la contraseña.
  assert.equal(decryptSecret(f.clave_cifrada!), CLAVE);

  const visto = (await ver(b))!;
  assert.equal(visto.status, 'pendiente');
  assert.equal(visto.username, 'ana@anterior.example');
  assert.ok(!JSON.stringify(visto).includes(CLAVE.trim()));

  const registro = db.prepare("SELECT detail FROM audit_log WHERE action = 'portal.traslado_solicitado' ORDER BY id DESC LIMIT 1").get() as { detail: string };
  assert.deepEqual(JSON.parse(registro.detail), { email: b.email });
});

test('la administración y el cliente ven solo el estado y las cifras', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  for (const cookie of [ctx.adminCookie, b.userCookie!]) {
    const res = await ctx.app.inject({ method: 'GET', url: `/api/mailboxes/${b.mailboxId}/traslado`, headers: { cookie } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(Object.keys((res.json() as { traslado: object }).traslado).sort(), [
      'closedAt', 'copiedMessages', 'failedMessages', 'lastPassAt', 'passes', 'requestedAt', 'sourceMessages', 'status',
    ]);
    assert.ok(!res.body.includes('anterior.example'));
  }
  const otro = await titular();
  const ajeno = await ctx.app.inject({ method: 'GET', url: `/api/mailboxes/${b.mailboxId}/traslado`, headers: { cookie: otro.userCookie! } });
  assert.ok(ajeno.statusCode === 403 || ajeno.statusCode === 404);
});

test('se declara a quien integra mientras hay contenedor', async () => {
  const info = (await ctx.app.inject({ method: 'GET', url: '/api/integrations/info', headers: { cookie: ctx.adminCookie } })).json() as {
    features: { traslado: boolean };
  };
  assert.equal(info.features.traslado, true);
});

test('solo la sesión del titular puede pedirlo', async (t) => {
  dns(t);
  const payload = { servidor: ORIGEN, usuario: 'ana', clave: 'x' };
  for (const headers of [{}, { cookie: ctx.adminCookie }]) {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/portal/traslado', headers, payload });
    assert.equal(res.statusCode, 401);
  }
});

test('cancelar y terminar eliminan la contraseña, el servidor y el usuario', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  // Sin copiar todavía no se puede terminar.
  assert.equal((await accion(b, 'terminar')).json().code, 'traslado_sin_copiar');
  assert.equal((await accion(b, 'cancelar')).statusCode, 200);
  comprobarVaciada(b.mailboxId, 'cancelado');
  assert.equal((await accion(b, 'cancelar')).json().code, 'traslado_no_encontrado');

  await pedir(b);
  poner(b.mailboxId, 'copiado', { copia: Date.now() });
  assert.equal((await accion(b, 'terminar')).statusCode, 200);
  comprobarVaciada(b.mailboxId, 'terminado');
});

test('uno abierto por buzón; tras un fallo, la petición nueva sustituye a la anterior', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  assert.equal((await pedir(b)).json().code, 'traslado_en_curso');
  assert.equal((await accion(b, 'repetir')).json().code, 'traslado_en_curso');

  const primera = fila(b.mailboxId).id;
  poner(b.mailboxId, 'fallo');
  assert.equal((await pedir(b, { usuario: 'otra' })).statusCode, 200);
  const anterior = db.prepare('SELECT * FROM traslados_correo WHERE id = ?').get(primera) as Fila;
  assert.equal(anterior.estado, 'cancelado');
  assert.equal(anterior.clave_cifrada, null);

  poner(b.mailboxId, 'copiado', { copia: Date.now() });
  assert.equal((await accion(b, 'repetir')).statusCode, 200);
  assert.equal(fila(b.mailboxId).estado, 'pendiente');
});

test('suspender el buzón o su cliente, o eliminar el buzón, elimina la contraseña', async (t) => {
  dns(t);
  const suspendido = await titular();
  await pedir(suspendido);
  const patch = (url: string, payload: object) =>
    ctx.app.inject({ method: 'PATCH', url, headers: { cookie: ctx.adminCookie }, payload });
  const r1 = await patch(`/api/mailboxes/${suspendido.mailboxId}`, { status: 'suspended' });
  assert.equal(r1.statusCode, 200, r1.body);
  comprobarVaciada(suspendido.mailboxId, 'cancelado');

  const deCliente = await titular();
  await pedir(deCliente);
  const r2 = await patch(`/api/clients/${deCliente.clientId}`, { suspended: true });
  assert.equal(r2.statusCode, 200, r2.body);
  comprobarVaciada(deCliente.mailboxId, 'cancelado');

  const eliminado = await titular();
  await pedir(eliminado);
  const r3 = await ctx.app.inject({ method: 'DELETE', url: `/api/mailboxes/${eliminado.mailboxId}`, headers: { cookie: ctx.adminCookie } });
  assert.equal(r3.statusCode, 200, r3.body);
  assert.equal(fila(eliminado.mailboxId), undefined);
});

test('vence a los 7 días de la última copia o a los 30 de la entrega, lo que llegue antes', async (t) => {
  dns(t);
  const b = await titular();
  const ahora = Date.now();

  await pedir(b);
  poner(b.mailboxId, 'copiado', { copia: ahora - DIAS_DESDE_COPIA * DIA + 60_000 });
  revisarTraslados(ahora);
  assert.equal(fila(b.mailboxId).estado, 'copiado');
  poner(b.mailboxId, 'copiado', { copia: ahora - DIAS_DESDE_COPIA * DIA });
  revisarTraslados(ahora);
  comprobarVaciada(b.mailboxId, 'caducado');

  await pedir(b);
  // Copiado hace un momento, pero la contraseña lleva 30 días guardada. Lo ve
  // la propia lectura, sin esperar al vigilante.
  poner(b.mailboxId, 'copiado', { copia: ahora, creado: ahora - DIAS_DESDE_ENTREGA * DIA });
  assert.equal((await accion(b, 'repetir')).json().code, 'traslado_no_encontrado');
  comprobarVaciada(b.mailboxId, 'caducado');
});

test('la tabla no admite datos de acceso en un traslado cerrado', async (t) => {
  dns(t);
  const b = await titular();
  await pedir(b);
  assert.throws(
    () => db.prepare("UPDATE traslados_correo SET estado = 'terminado', cerrado_at = 1 WHERE id = ?").run(fila(b.mailboxId).id),
    /CHECK/,
  );
});

test('rechaza servidores que no son públicos, con la misma respuesta que uno inexistente', async (t) => {
  dns(
    t,
    {
      'interno.example': ['172.18.0.5'],
      'mixto.example': ['93.184.216.34', '10.0.0.1'],
      'propio.example': ['93.184.216.99'],
      'v6mixto.example': ['93.184.216.34'],
    },
    { 'v6interno.example': ['fd00::1'], 'v6mixto.example': ['::ffff:10.0.0.1'] },
  );
  const previa = config.publicIpDefault;
  config.publicIpDefault = '93.184.216.99';
  t.after(() => {
    config.publicIpDefault = previa;
  });
  const b = await titular();
  const respuestas = new Set<string>();
  for (const servidor of [
    'interno.example', 'mixto.example', 'propio.example', 'v6interno.example', 'v6mixto.example', 'no-existe.example',
    'mailway-stalwart', 'localhost', '127.0.0.1', '93.184.216.34', '[::1]', 'motor.internal', 'imap.anterior.example:143', '-oProxy',
  ]) {
    const res = await pedir(b, { servidor });
    assert.equal(res.statusCode, 400, servidor);
    respuestas.add(res.body);
  }
  assert.equal(respuestas.size, 1);
  assert.equal(fila(b.mailboxId), undefined);
});

test('direcciones públicas: ni privadas, ni de Docker, ni con una IPv4 dentro', () => {
  for (const ip of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.17.0.1', '172.31.255.255', '192.168.1.1',
    '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fc00::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:a00:1::', '2001:0:1::', '2001:db8::1', 'texto', '',
  ]) {
    assert.equal(direccionPublica(ip), false, ip);
  }
  assert.equal(direccionPublica('93.184.216.34'), true);
  assert.equal(direccionPublica('172.32.0.1'), true);
  assert.equal(direccionPublica('2a00:1450:4003::1'), true);
  assert.equal(direccionPublica('2A00:1450:4003:0::1', ['2a00:1450:4003::1']), false);
});

test('no se ofrece desde Google ni Microsoft', async (t) => {
  dns(t);
  assert.equal(proveedorSinTraslado('imap.gmail.com'), 'Google');
  assert.equal(proveedorSinTraslado('outlook.office365.com'), 'Microsoft');
  assert.equal(proveedorSinTraslado('nogmail.com'), null);
  const b = await titular();
  assert.equal((await pedir(b, { servidor: 'imap.gmail.com' })).json().code, 'traslado_proveedor_no_admitido');
});

test('rechaza usuario y contraseña con saltos de línea', async (t) => {
  dns(t);
  const b = await titular();
  assert.equal((await pedir(b, { clave: 'uno\ndos' })).statusCode, 400);
  assert.equal((await pedir(b, { usuario: 'uno\r\ndos' })).statusCode, 400);
});

test('hay un máximo de peticiones al día', async (t) => {
  dns(t);
  const b = await titular();
  for (let i = 0; i < MAX_AL_DIA; i += 1) {
    assert.equal((await pedir(b)).statusCode, 200);
    await accion(b, 'cancelar');
  }
  assert.equal((await pedir(b)).statusCode, 429);
});

test('al desactivarlo se cierran los abiertos y no queda ninguna contraseña guardada', async (t) => {
  dns(t);
  const [pendiente, copiando, copiado, fallido] = [await titular(), await titular(), await titular(), await titular()];
  for (const b of [pendiente, copiando, copiado, fallido]) await pedir(b);
  poner(copiando.mailboxId, 'en_curso');
  poner(copiado.mailboxId, 'copiado', { copia: Date.now() });
  poner(fallido.mailboxId, 'fallo');
  revisarTraslados();
  assert.notEqual(fila(pendiente.mailboxId).clave_cifrada, null, 'activado, no se cierra nada');

  config.trasladoToken = '';
  t.after(() => {
    config.trasladoToken = 'x'.repeat(32);
  });
  const me = await ctx.app.inject({ method: 'GET', url: '/api/portal/me', headers: { cookie: pendiente.cookie } });
  assert.equal(me.json().traslado, false, '«Mi buzón» deja de enseñarlo: el titular ya no puede cancelar');
  assert.equal((await pedir(pendiente)).json().code, 'traslado_no_disponible');
  assert.notEqual(fila(copiado.mailboxId).clave_cifrada, null, 'la petición de un titular no cierra el de otro');
  await revisarCopiasDeTraslado(); // la vuelta del vigilante
  comprobarVaciada(pendiente.mailboxId, 'cancelado');
  comprobarVaciada(copiando.mailboxId, 'cancelado');
  comprobarVaciada(fallido.mailboxId, 'cancelado');
  comprobarVaciada(copiado.mailboxId, 'terminado');
});

test('la terminal del servidor sabe cuántos hay abiertos, sin decir de quién', async (t) => {
  dns(t);
  const antes = contarTrasladosAbiertos().abiertos;
  const b = await titular();
  await pedir(b);
  poner(b.mailboxId, 'copiado', { copia: Date.now() });
  const salida = execFileSync(process.execPath, ['--import', 'tsx', 'src/tools/traslado.ts'], {
    encoding: 'utf8',
    env: { ...process.env, MAILWAY_TRASLADO_TOKEN: config.trasladoToken },
  });
  assert.deepEqual(JSON.parse(salida), { ok: true, ...contarTrasladosAbiertos() });
  assert.equal(contarTrasladosAbiertos().abiertos, antes + 1);
  assert.ok(!salida.includes('@') && !salida.includes(ORIGEN), salida);

  await accion(b, 'terminar');
  assert.equal(contarTrasladosAbiertos().abiertos, antes);
});
