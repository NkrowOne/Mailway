import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { LectorJmap } from '../src/engine/lectorbuzon';

/*
 * Quien se marcha confía en que la copia de su correo está entera: un mensaje
 * que falta se cuenta si el motor dice que ya no existe y, si no, es un fallo.
 */

type Args = Record<string, unknown> & { ids: string[]; position: number; limit: number; filter: { inMailbox: string } };

const GRANDE = 600 * 1024;
let servidor: http.Server;
let base = '';
/** Carpeta → sus mensajes, como los ve el motor en cada momento. */
let buzon: Record<string, string[]> = {};
let grandes = new Set<string>();
let eliminados = new Set<string>();
let estado = 1;
/** Cambia la respuesta de un método, o el buzón justo antes o después de darla. */
let alResponder: (metodo: string, args: Args, respuesta: Record<string, unknown>) => void = () => undefined;

const existe = (id: string) => !eliminados.has(id);
const metodos: Record<string, (a: Args) => Record<string, unknown>> = {
  'Mailbox/get': () => ({
    list: Object.entries(buzon).map(([id, m]) => ({ id, name: id, parentId: null, role: null, totalEmails: m.length })),
  }),
  'Email/query': (a) => ({
    queryState: String(estado),
    total: buzon[a.filter.inMailbox]!.length,
    ids: buzon[a.filter.inMailbox]!.slice(a.position, a.position + Math.min(a.limit, 2)),
  }),
  'Email/get': (a) => ({
    list: a.ids.filter(existe).map((id) => ({
      id,
      blobId: `b-${id}`,
      size: grandes.has(id) ? GRANDE : 10,
      receivedAt: '2026-05-03T07:08:09Z',
    })),
    notFound: a.ids.filter((id) => !existe(id)),
  }),
  'Blob/get': (a) => ({
    list: a.ids.filter((b) => existe(b.slice(2))).map((id) => ({ id, 'data:asBase64': Buffer.from(id.slice(2)).toString('base64') })),
    notFound: a.ids.filter((b) => !existe(b.slice(2))),
  }),
};

before(async () => {
  servidor = http.createServer(async (req, res) => {
    if (req.url === '/jmap/session') {
      return res.end(JSON.stringify({ primaryAccounts: { 'urn:ietf:params:jmap:mail': 'c' } }));
    }
    if (req.url!.startsWith('/jmap/download/')) {
      const id = req.url!.split('/')[4]!.slice(2);
      if (!existe(id)) res.statusCode = 404;
      return res.end(id);
    }
    let cuerpo = '';
    for await (const t of req) cuerpo += t;
    const [metodo, args] = (JSON.parse(cuerpo) as { methodCalls: [string, Args, string][] }).methodCalls[0]!;
    const respuesta = metodos[metodo]!(args);
    alResponder(metodo, args, respuesta);
    res.end(JSON.stringify({ methodResponses: [[metodo, respuesta, 'a']] }));
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
after(() => {
  servidor.closeAllConnections();
  servidor.close();
});
beforeEach(() => {
  buzon = { A: ['1', '2', '3', '4', '5'] };
  grandes = new Set();
  eliminados = new Set();
  estado = 1;
  alResponder = () => undefined;
});

async function leerTodo(): Promise<Record<string, (string | null)[]>> {
  const lector = new LectorJmap(base, 'ana@example.com', 'temporal', new AbortController().signal);
  await lector.iniciar();
  const salida: Record<string, (string | null)[]> = {};
  for (const carpeta of await lector.carpetas()) {
    const leidos: (string | null)[] = (salida[carpeta.id] = []);
    for await (const m of lector.mensajes(carpeta.id)) {
      if (!m) {
        leidos.push(null);
        continue;
      }
      const trozos: Buffer[] = [];
      for await (const t of m.datos) trozos.push(t);
      leidos.push(Buffer.concat(trozos).toString());
    }
  }
  return salida;
}

test('lee todos los mensajes, los grandes aparte', async () => {
  grandes.add('3');
  assert.deepEqual(await leerTodo(), { A: ['1', '2', '3', '4', '5'] });
});

test('uno eliminado antes de leerlo se cuenta, sea cual sea la petición que lo descubre', async () => {
  // Al pedir sus datos.
  let consultas = 0;
  alResponder = (metodo, args) => {
    if (metodo === 'Email/query' && args.position === 0 && consultas++ === 0) eliminados.add('2');
  };
  assert.equal((await leerTodo()).A!.filter((x) => x === null).length, 1);

  // Entre sus datos y su contenido, en un lote y de uno en uno.
  for (const grande of [false, true]) {
    eliminados = new Set();
    grandes = new Set(grande ? ['4'] : []);
    alResponder = (metodo) => void (metodo === 'Email/get' && eliminados.add('4'));
    assert.deepEqual(await leerTodo(), { A: ['1', '2', '3', null, '5'] });
  }
});

test('uno que falta sin que el motor diga que ya no existe hace fallar la lectura', async () => {
  for (const [metodo, romper] of [
    ['Email/get', (r: Record<string, unknown>) => (r.list = (r.list as unknown[]).slice(1))],
    ['Blob/get', (r: Record<string, unknown>) => (r.list = (r.list as unknown[]).slice(1))],
    ['Blob/get', (r: Record<string, unknown>) => ((r.list as Record<string, unknown>[])[0]!['data:asBase64'] = null)],
    ['Blob/get', (r: Record<string, unknown>) => ((r.list as Record<string, unknown>[])[0]!.isTruncated = true)],
  ] as [string, (r: Record<string, unknown>) => unknown][]) {
    alResponder = (m, _a, respuesta) => void (m === metodo && romper(respuesta));
    await assert.rejects(leerTodo(), /no ha entregado los mensajes/);
  }
});

test('un cambio entre dos páginas no deja fuera a otro mensaje', async () => {
  let hecho = false;
  alResponder = (metodo, args) => {
    // Tras la primera página se mueve el «1»: el «3» pasa a la posición ya leída.
    if (metodo !== 'Email/query' || args.position !== 0 || hecho) return;
    hecho = true;
    buzon = { A: ['2', '3', '4', '5'] };
    estado += 1;
  };
  assert.deepEqual(await leerTodo(), { A: ['2', '3', '4', '5'] });
});

test('una carpeta que no deja de cambiar es un fallo, no una lista a medias', async () => {
  let consultas = 0;
  alResponder = (metodo) => {
    if (metodo !== 'Email/query') return;
    consultas += 1;
    estado += 1;
  };
  await assert.rejects(leerTodo(), /no ha entregado los mensajes/);
  assert.ok(consultas <= 20, `${consultas} consultas`);
});

test('uno que pasa a una carpeta ya leída durante la descarga no se pierde', async () => {
  buzon = { A: ['1'], B: ['2', '3'] };
  alResponder = (metodo, args) => {
    if (metodo === 'Email/get' && args.ids.includes('1')) buzon = { A: ['1', '2'], B: ['3'] };
  };
  assert.deepEqual(await leerTodo(), { A: ['1'], B: ['2', '3'] });
});

test('una lista con mensajes repetidos y otros sin salir se reúne de nuevo', async () => {
  // Lo que hace Stalwart 0.16 mientras indexa: la segunda página repite el «2» y se salta el «3», con el mismo estado.
  let veces = 1;
  alResponder = (metodo, args, respuesta) => {
    if (metodo === 'Email/query' && args.position === 2 && veces-- > 0) respuesta.ids = ['2', '4'];
  };
  assert.deepEqual(await leerTodo(), { A: ['1', '2', '3', '4', '5'] });
});

test('una lista que nunca sale entera hace fallar la lectura', async () => {
  for (const romper of [
    (r: Record<string, unknown>) => (r.ids = ['2', '4']),
    (r: Record<string, unknown>) => (r.ids = []),
  ]) {
    alResponder = (metodo, args, respuesta) => void (metodo === 'Email/query' && args.position === 2 && romper(respuesta));
    await assert.rejects(leerTodo(), /no ha entregado los mensajes/);
  }
});
