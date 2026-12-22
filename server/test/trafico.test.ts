import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/app';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { dbTrafico } from '../src/core/dbtrafico';
import { avisoDeseado, cambiosDeAviso, RUTA_AVISO_TRAFICO, SUCESOS_TRAFICO } from '../src/engine/trafico';
import { listAlerts } from '../src/modules/alerts';
import { setSetting } from '../src/modules/settings';
import {
  anotarConexion,
  anotarUsoConocido,
  aplicarAvisoTrafico,
  avisoAlDia,
  purgarTrafico,
  secretoDeFirma,
  vigilarTrafico,
} from '../src/modules/trafico';
import { adminContext, createClient, motorDemo, type TestContext } from './helpers';

/*
 * Datos de tráfico (Ley 25/2007). Los avisos de estas pruebas tienen la forma
 * de los que mandan Stalwart 0.16.27 y 1.3.1 (comprobado con los dos).
 */

let ctx: TestContext;
let backend: string;
before(async () => {
  ctx = await adminContext();
  backend = config.traefik.panelBackend;
  config.traefik.panelBackend = 'http://mailway-panel:4100';
});
after(() => {
  config.traefik.panelBackend = backend;
});
beforeEach(() => {
  for (const t of ['conexiones', 'envios', 'abiertas', 'vistos', 'entregas']) dbTrafico.exec(`DELETE FROM ${t}`);
});

const T0 = Date.now() - 3_600_000;
const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const seg = (ms: number) => Date.parse(iso(ms));
let n = 0;
function suceso(type: string, ms: number, data: Record<string, unknown>): string {
  n += 1;
  // Los identificadores van como números de 64 bits, igual que en el motor.
  const { spanId, ...resto } = data;
  const cuerpo = JSON.stringify({ id: `17979${n}`, createdAt: iso(ms), type, data: resto });
  return spanId ? cuerpo.replace('"data":{', `"data":{"spanId":${String(spanId)},`) : cuerpo;
}
const acceso = (span: string, ms: number, usuario = 'ana@trafico.test', ip = '203.0.113.7', localPort = 993) =>
  suceso('auth.success', ms, { spanId: span, accountName: usuario, accountId: 2, listenerId: 'imaps', localPort, remoteIp: ip, remotePort: 4000 });

async function avisar(sucesos: string[], firma?: string) {
  const cuerpo = `{"events":[${sucesos.join(',')}]}`;
  return ctx.app.inject({
    method: 'POST',
    url: RUTA_AVISO_TRAFICO,
    headers: {
      'content-type': 'application/json',
      'x-signature': firma ?? crypto.createHmac('sha256', secretoDeFirma()).update(cuerpo).digest('base64'),
    },
    payload: cuerpo,
  });
}
const conexiones = () => dbTrafico.prepare('SELECT usuario, ip, protocolo, inicio, fin, veces FROM conexiones ORDER BY id').all() as Record<string, unknown>[];
const envios = () => dbTrafico.prepare('SELECT * FROM envios').all() as Record<string, unknown>[];
const PEDIDO = { usuario: 'ana@trafico.test', desde: iso(T0).slice(0, 10), hasta: iso(Date.now()).slice(0, 10), autoridad: 'Juzgado 1', referencia: 'DP 12/2027' };
const pedir = (payload: Record<string, unknown>, headers: Record<string, string> = { cookie: ctx.adminCookie }) =>
  ctx.app.inject({ method: 'POST', url: '/api/trafico/entregas', headers, payload });

describe('lo que llega del motor', () => {
  test('sin firma válida no se anota nada', async () => {
    for (const firma of ['', 'xx', crypto.createHmac('sha256', 'otra').update('{}').digest('base64')]) {
      const res = await avisar([acceso('1', T0)], firma);
      assert.equal(res.statusCode, 401);
      assert.equal(res.json().code, 'invalid_signature');
    }
    assert.equal(conexiones().length, 0);
  });

  test('lo que no viene del motor se rechaza sin leer el cuerpo', async () => {
    const app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    // Anuncia 19 MB y no los manda: si el servidor esperase el cuerpo, no contestaría.
    const responde = (cabeceras: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          { port, host: '127.0.0.1', method: 'POST', path: RUTA_AVISO_TRAFICO, timeout: 2000, headers: { 'content-type': 'application/json', 'content-length': '19000000', ...cabeceras } },
          (res) => {
            resolve(res.statusCode!);
            req.destroy();
          },
        );
        req.on('timeout', () => req.destroy(new Error('esperaba el cuerpo')));
        req.on('error', reject);
        req.write('{');
      });
    const firma = crypto.createHmac('sha256', secretoDeFirma()).update('{').digest('base64');
    assert.equal(await responde({}), 401);
    assert.equal(await responde({ 'x-signature': 'x' }), 401);
    assert.equal(await responde({ 'x-signature': firma, 'x-forwarded-for': '203.0.113.9' }), 404);
    await assert.rejects(responde({ 'x-signature': firma }), /esperaba el cuerpo/, 'al motor sí se le lee');
    await app.close();
  });

  test('conexión, envío y desconexión, con dos conexiones cuyo número JSON confundiría', async () => {
    // 2^53 no los distingue: como números serían la misma conexión.
    const a = '347334163625411072';
    const b = '347334163625411073';
    const res = await avisar([
      acceso(a, T0, 'Ana@trafico.test', '203.0.113.7', 465),
      acceso(b, T0 + 1000, 'luis@trafico.test', '203.0.113.8'),
      suceso('queue.authenticated-message-queued', T0 + 5000, {
        spanId: a, queueId: 9, from: 'info@trafico.test', to: ['Fuera@example.com', 'luis@trafico.test'], size: 80, remoteIp: '203.0.113.7',
      }),
      suceso('smtp.connection-end', T0 + 9000, { spanId: a, elapsed: 9000, remoteIp: '203.0.113.7' }),
    ]);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(conexiones(), [
      { usuario: 'ana@trafico.test', ip: '203.0.113.7', protocolo: 'smtp', inicio: seg(T0), fin: seg(T0 + 9000), veces: 1 },
      { usuario: 'luis@trafico.test', ip: '203.0.113.8', protocolo: 'imap', inicio: seg(T0 + 1000), fin: seg(T0 + 1000), veces: 1 },
    ]);
    const [envio] = envios();
    assert.equal(envio!.usuario, 'ana@trafico.test', 'quien se autenticó, aunque el remitente sea un alias');
    assert.equal(envio!.remitente, 'info@trafico.test');
    assert.deepEqual(JSON.parse(String(envio!.destinatarios)), ['fuera@example.com', 'luis@trafico.test']);
  });

  test('un aviso repetido no duplica, y el administrador del motor no cuenta', async () => {
    const sucesos = [acceso('5', T0), acceso('6', T0, 'admin'), suceso('queue.authenticated-message-queued', T0, { spanId: '5', queueId: 1, from: 'ana@trafico.test', to: ['x@example.com'] })];
    await avisar(sucesos);
    await avisar(sucesos);
    assert.equal(conexiones().length, 1);
    assert.equal(conexiones()[0]!.veces, 1);
    assert.equal(envios().length, 1);
  });

  test('un suceso que no se entiende no bloquea los demás; el asunto nunca se guarda', async () => {
    const raro = JSON.stringify({ id: 7, type: 'auth.success' });
    const conAsunto = suceso('queue.authenticated-message-queued', T0, { spanId: '8', queueId: 2, from: 'ana@trafico.test', to: ['x@example.com'], subject: 'SECRETO' });
    assert.equal((await avisar([raro, conAsunto])).json().anotados, 1);
    assert.doesNotMatch(JSON.stringify([envios(), conexiones()]), /SECRETO/);
  });

  test('las conexiones seguidas del mismo sitio son una fila; tras una pausa, otra', () => {
    const min = 60_000;
    for (const m of [0, 5, 10, 24]) anotarConexion('ana@trafico.test', '203.0.113.7', 'imap', T0 + m * min);
    anotarConexion('ana@trafico.test', '203.0.113.9', 'imap', T0 + 24 * min);
    anotarConexion('ana@trafico.test', '203.0.113.7', 'imap', T0 + 45 * min);
    assert.deepEqual(conexiones().map((c) => [c.ip, c.veces, (Number(c.fin) - T0) / min]), [
      ['203.0.113.7', 4, 24],
      ['203.0.113.9', 1, 24],
      ['203.0.113.7', 1, 45],
    ]);
  });
});

describe('ninguna fila dura más de 24 horas', () => {
  const HORA = 3_600_000;
  const filas = () => conexiones().map((c) => [(Number(c.inicio) - T1) / HORA, (Number(c.fin) - T1) / HORA, c.veces]);
  const T1 = seg(T0 - 80 * HORA);

  test('un móvil que consulta cada 10 minutos abre una fila cada día', () => {
    for (let m = 0; m <= 50 * 60; m += 10) anotarConexion('ana@trafico.test', '203.0.113.7', 'imap', T1 + m * 60_000);
    const todas = conexiones();
    assert.equal(todas.length, 3);
    assert.ok(todas.every((c) => Number(c.fin) - Number(c.inicio) <= 24 * HORA));
    assert.equal(todas.reduce((s, c) => s + Number(c.veces), 0), 301, 'no se pierde ninguna');
    // Los avisos del motor pueden llegar desordenados: hacia atrás tampoco crece.
    anotarConexion('luis@trafico.test', '203.0.113.7', 'imap', T1);
    for (let m = 1; m <= 24 * 6; m += 1) anotarConexion('luis@trafico.test', '203.0.113.7', 'imap', T1 + m * 600_000);
    anotarConexion('luis@trafico.test', '203.0.113.7', 'imap', T1 - 600_000);
    assert.ok(conexiones().every((c) => Number(c.fin) - Number(c.inicio) <= 24 * HORA));
  });

  test('una conexión abierta varios días se parte por días, y dos juntas no los repiten', async () => {
    await avisar([acceso('501', T1), acceso('502', T1 + 60_000)]);
    assert.deepEqual(filas().map((f) => f[2]), [2]);
    await avisar([suceso('imap.connection-end', T1 + 50 * HORA, { spanId: '501', remoteIp: '203.0.113.7' })]);
    await avisar([suceso('imap.connection-end', T1 + 60 * HORA, { spanId: '502', remoteIp: '203.0.113.7' })]);
    assert.deepEqual(filas(), [[0, 24, 2], [24, 48, 0], [48, 60, 0]]);
  });
});

describe('plazo', () => {
  test('al arrancar se purga antes de atender: una copia restaurada no devuelve lo vencido', async () => {
    anotarConexion('restaurado@trafico.test', '203.0.113.1', 'imap', Date.now() - 370 * 86_400_000);
    anotarConexion('reciente@trafico.test', '203.0.113.1', 'imap', T0);
    const app = await buildApp();
    assert.equal(conexiones().length, 2);
    await app.ready();
    assert.deepEqual(conexiones().map((c) => c.usuario), ['reciente@trafico.test']);
    await app.close();
  });

  test('12 meses exactos, y la baja del cliente no lo borra antes', async () => {
    const ahora = Date.parse('2027-12-22T10:00:00Z');
    anotarConexion('viejo@trafico.test', '203.0.113.1', 'imap', Date.parse('2026-12-22T09:59:59Z'));
    anotarConexion('justo@trafico.test', '203.0.113.1', 'imap', Date.parse('2026-12-22T10:00:00Z'));
    const envio = dbTrafico.prepare("INSERT INTO envios VALUES (?, 'a@b.test', 'a@b.test', '[]', '', ?)");
    envio.run('viejo', Date.parse('2026-12-22T09:59:59Z'));
    envio.run('justo', Date.parse('2026-12-22T10:00:00Z'));
    const { clientId } = await createClient(ctx);
    assert.equal((await ctx.app.inject({ method: 'DELETE', url: `/api/clients/${clientId}`, headers: { cookie: ctx.adminCookie } })).statusCode, 200);
    assert.equal(conexiones().length, 2);
    assert.deepEqual(purgarTrafico(ahora), { conexiones: 1, envios: 1 });
    assert.deepEqual(conexiones().map((c) => c.usuario), ['justo@trafico.test']);
    assert.deepEqual(envios().map((e) => e.id), ['justo']);
  });
});

describe('entrega con autorización judicial', () => {
  test('solo con la sesión del panel: ni un token de gestión ni un cliente', async () => {
    const token = await ctx.app.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: ctx.adminCookie }, payload: { name: 'Skyway' } });
    const secreto = (token.json() as { secret?: string; token?: string }).secret ?? token.json().token;
    assert.match(String(secreto), /^mwt_/);
    const { userCookie } = await createClient(ctx, { withUser: true });
    for (const headers of [{ authorization: `Bearer ${secreto}` }, { cookie: userCookie! }]) {
      assert.equal((await pedir(PEDIDO, headers)).statusCode, 403);
      assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/trafico', headers })).statusCode, 403);
    }
    assert.equal((await pedir(PEDIDO, {})).statusCode, 401);
  });

  test('exige referencia, autoridad y un solo criterio', async () => {
    for (const mal of [{ referencia: '' }, { autoridad: '' }, { usuario: undefined }, { ip: '203.0.113.7' }, { desde: '2027-02-01', hasta: '2027-01-01' }]) {
      assert.equal((await pedir({ ...PEDIDO, ...mal })).statusCode, 400, JSON.stringify(mal));
    }
  });

  test('entrega lo pedido y nada más, y queda apuntada sin decir de quién en la actividad', async () => {
    anotarConexion('ana@trafico.test', '203.0.113.7', 'imap', T0);
    anotarConexion('luis@trafico.test', '203.0.113.8', 'imap', T0);
    const res = await pedir(PEDIDO);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(res.json().conexiones.map((c: { usuario: string }) => c.usuario), ['ana@trafico.test']);

    const [entrega] = dbTrafico.prepare('SELECT autoridad, referencia, filas, criterio FROM entregas').all() as Record<string, unknown>[];
    assert.equal(entrega!.referencia, 'DP 12/2027');
    assert.match(String(entrega!.criterio), /ana@trafico\.test/);
    const auditado = db.prepare("SELECT detail, client_id FROM audit_log WHERE action = 'traffic.delivered' ORDER BY id DESC").get() as { detail: string; client_id: string | null };
    assert.doesNotMatch(auditado.detail, /ana@|DP 12|Juzgado/);
    assert.equal(auditado.client_id, null);
    const estado = await ctx.app.inject({ method: 'GET', url: '/api/trafico', headers: { cookie: ctx.adminCookie } });
    assert.doesNotMatch(estado.body, /ana@trafico/);
  });
});

describe('el aviso en el motor', () => {
  test('se crea, se corrige y se deja uno solo, sin tocar los que no son de Mailway', () => {
    const entrada = { url: `http://panel:4100${RUTA_AVISO_TRAFICO}`, secret: 's' };
    const bien = { id: 'a', ...avisoDeseado(entrada) };
    const ajeno = { id: 'z', url: 'https://otro.example/x' };
    assert.deepEqual(Object.keys(cambiosDeAviso([ajeno], entrada).create), ['t']);
    assert.deepEqual(cambiosDeAviso([ajeno, bien], entrada), { create: {}, update: {}, destroy: [] });
    assert.deepEqual(cambiosDeAviso([bien, { ...bien, id: 'b' }, ajeno], entrada).destroy, ['b']);
    for (const mal of [{ enable: false }, { events: { 'auth.success': true } }, { level: 'info' }, { url: `http://viejo:4100${RUTA_AVISO_TRAFICO}` }]) {
      const cambios = cambiosDeAviso([{ ...bien, ...mal }], entrada);
      assert.deepEqual([Object.keys(cambios.create), cambios.destroy], [['t'], ['a']], JSON.stringify(mal));
    }
    assert.deepEqual(cambiosDeAviso([bien], { ...entrada, force: true }).destroy, ['a']);
    assert.ok(SUCESOS_TRAFICO.every((s) => !/raw|content|ingest|body/.test(s)));
  });

  test('si falla se repite entero; si el motor no avisa de un uso conocido, salta la alerta', async () => {
    motorDemo().fallarProxima('applyTrafficHook');
    await assert.rejects(aplicarAvisoTrafico());
    assert.equal(avisoAlDia(), false);
    await aplicarAvisoTrafico();
    assert.equal(avisoAlDia(), true);
    assert.equal(motorDemo().avisoTrafico?.force, true);
    assert.equal(motorDemo().avisoTrafico?.url, `http://mailway-panel:4100${RUTA_AVISO_TRAFICO}`);

    const abiertas = () => listAlerts({ onlyOpen: true } as never).filter((a) => a.type === 'traffic_log' && !a.resolvedAt);
    setSetting('trafico.ultimo_suceso', '0');
    setSetting('trafico.esperado_desde', '0');
    anotarUsoConocido('ana@trafico.test', '203.0.113.7', 'webmail');
    assert.equal(conexiones()[0]!.protocolo, 'webmail');
    await vigilarTrafico();
    assert.equal(abiertas().length, 0, 'aún puede estar en camino');
    await vigilarTrafico(Date.now() + 11 * 60_000);
    assert.equal(abiertas().length, 1);
    await avisar([acceso('77', Date.now())]);
    await vigilarTrafico(Date.now() + 12 * 60_000);
    assert.equal(abiertas().length, 0);
  });
});
