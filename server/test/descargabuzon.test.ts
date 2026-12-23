import { after, test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { mensajeEnMbox } from '../src/core/mbox';
import { nombreSeguro, sinRepetir } from '../src/core/zip';
import type { CarpetaBuzon, LectorBuzon } from '../src/engine/lectorbuzon';
import { NOMBRES_TEMPORALES } from '../src/modules/apppasswords';
import { fuente, LIMITES, retirarClavesDeDescarga } from '../src/modules/descargabuzon';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * «Descargar mi correo»: solo el titular, con su contraseña otra vez, y sin
 * dejar rastro: ni ficheros ni contraseñas temporales, también si se corta.
 */

let ctx: TestContext;
let puerto = 0;
let ipSeq = 0;
/** Las contraseñas con las que se ha abierto un buzón. */
let abiertas: string[] = [];
const estado = { recibido: new Date(Date.UTC(2026, 4, 3, 7, 8, 9)), leido: true, respondido: false, destacado: false };

function lector(carpetas: (CarpetaBuzon & { textos: () => AsyncIterable<string | null> | Iterable<string | null> })[]): LectorBuzon {
  return {
    carpetas: async () => carpetas,
    async *mensajes(id) {
      for await (const texto of carpetas.find((c) => c.id === id)!.textos()) {
        yield texto === null ? null : { estado, datos: (async function* () { yield Buffer.from(texto); })() };
      }
    },
  };
}
function usar(l: LectorBuzon): void {
  fuente.abrir = async (_usuario, clave) => {
    abiertas.push(clave);
    return l;
  };
}
/** Un buzón que no se acaba nunca. */
const sinFin = () =>
  lector([{ id: 'a', ruta: ['Bandeja de entrada'], mensajes: 9, textos: function* () { for (;;) yield `Subject: x\r\n\r\n${Math.random().toString(36).repeat(5000)}\r\n`; } }]);

before(async () => {
  ctx = await adminContext();
  await ctx.app.listen({ host: '127.0.0.1', port: 0 });
  puerto = (ctx.app.server.address() as AddressInfo).port;
  LIMITES.revisionMs = 30;
});
after(async () => {
  ctx.app.server.closeAllConnections();
  await ctx.app.close();
});
beforeEach(() => {
  desactivarMantenimiento();
  abiertas = [];
  usar(lector([{ id: 'a', ruta: ['Bandeja de entrada'], mensajes: 1, textos: () => ['Subject: Hola\r\n\r\nUno\r\n'] }]));
});

async function titular() {
  const client = await createClient(ctx, { withUser: true });
  const { domainId } = await createDomain(ctx, client.clientId);
  const buzon = await createMailbox(ctx, domainId);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: buzon.email, password: buzon.password },
    remoteAddress: `10.46.0.${(ipSeq += 1)}`,
  });
  assert.equal(res.statusCode, 200, res.body);
  return { ...client, ...buzon, cookie: cookieFrom(res) };
}
type Titular = Awaited<ReturnType<typeof titular>>;

function pedir(b: Titular, password = b.password, cookie = b.cookie) {
  return ctx.app.inject({ method: 'POST', url: '/api/portal/descarga', headers: { cookie }, payload: { password } });
}
async function codigoDe(b: Titular): Promise<string> {
  const res = await pedir(b);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  return (res.json() as { codigo: string }).codigo;
}
function abrir(b: Titular, codigo: string, cookie = b.cookie): Promise<http.IncomingMessage> {
  return new Promise((listo, falla) => {
    http
      .request(
        { port: puerto, method: 'POST', path: '/api/portal/descarga/fichero', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } },
        listo,
      )
      .on('error', falla)
      .end(new URLSearchParams({ codigo }).toString());
  });
}
async function leer(res: http.IncomingMessage): Promise<Buffer> {
  const trozos: Buffer[] = [];
  for await (const t of res) trozos.push(t as Buffer);
  return Buffer.concat(trozos);
}
const temporales = (b: Titular) =>
  (db.prepare('SELECT COUNT(*) AS n FROM app_passwords WHERE mailbox_id = ? AND name = ?').get(b.mailboxId, NOMBRES_TEMPORALES.descarga) as { n: number }).n;
async function hasta(ok: () => boolean, que: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(que);
}
async function ultima(b: Titular) {
  const res = await ctx.app.inject({ url: '/api/portal/descarga', headers: { cookie: b.cookie } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as { enCurso: boolean; ultima: { messages: number; complete: boolean } | null };
}
/** Lo abre un programa ajeno, como el del titular. */
function abrirZip(zip: Buffer): Record<string, string> {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  try {
    fs.writeFileSync(path.join(carpeta, 'a.zip'), zip);
    const guion =
      'import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({n:z.read(n).decode("utf-8") for n in z.namelist()}))';
    return JSON.parse(execFileSync('python3', ['-I', '-c', guion, path.join(carpeta, 'a.zip')], { encoding: 'utf8' }));
  } finally {
    fs.rmSync(carpeta, { recursive: true });
  }
}

test('un MBOX por carpeta, con el recuento al final, y nada queda después', async () => {
  usar(
    lector([
      { id: 'a', ruta: ['Bandeja de entrada'], mensajes: 2, textos: () => ['Subject: Uno\r\n\r\nFrom aquí\r\n>From allí\r\nfin', 'Subject: Dos\r\n\r\nñ\r\n'] },
      { id: 'b', ruta: ['Clientes', '../../etc/passwd'], mensajes: 3, textos: () => [null, 'Subject: Tres\r\n\r\n\r\n', null] },
      { id: 'c', ruta: ['BANDEJA de entrada'], mensajes: 1, textos: () => ['Subject: Cuatro\r\n\r\n\r\n'] },
      { id: 'd', ruta: ['Vacía'], mensajes: 0, textos: () => [] },
    ]),
  );
  const b = await titular();
  const antes = fs.readdirSync(config.dataDir, { recursive: true }).length;
  const res = await abrir(b, await codigoDe(b));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(String(res.headers['content-disposition']), /^attachment; filename="correo-[a-z0-9.-]+\.zip"$/i);
  const ficheros = abrirZip(await leer(res));
  assert.deepEqual(Object.keys(ficheros), [
    'Bandeja de entrada.mbox',
    'Clientes - etc passwd.mbox',
    'BANDEJA de entrada (2).mbox',
    'LEEME.txt',
  ]);
  assert.equal(
    ficheros['Bandeja de entrada.mbox'],
    ['Subject: Uno\n\n>From aquí\n>>From allí\nfin\n\n', 'Subject: Dos\n\nñ\n\n']
      .map((m) => `From - Sun May  3 07:08:09 2026\nStatus: RO\nX-Status: \nX-Mozilla-Status: 0001\n${m}`)
      .join(''),
  );
  assert.match(ficheros['LEEME.txt']!, /Bandeja de entrada\.mbox: 2\r\nClientes - etc passwd\.mbox: 1 \(y 2 que ya no estaban en el buzón al leerlos\)\r\n[^]*Total: 4 \(y 2 que ya no estaban en el buzón al leerlos\)\r\n$/);

  await hasta(() => temporales(b) === 0, 'la contraseña temporal sigue');
  assert.deepEqual((await ultima(b)).ultima, { ...(await ultima(b)).ultima, messages: 4, skipped: 2, complete: true });
  assert.equal(fs.readdirSync(config.dataDir, { recursive: true }).length, antes, 'ha quedado un fichero');
  const actividad = db.prepare("SELECT detail FROM audit_log WHERE action = 'portal.correo_descargado' ORDER BY id DESC").get() as { detail: string };
  assert.deepEqual(Object.keys(JSON.parse(actividad.detail)).sort(), ['completa', 'email', 'mailboxId', 'mensajes', 'omitidos']);
});

test('exige la contraseña del titular, y ni la administración ni el cliente pueden pedirla', async () => {
  const b = await titular();
  const mala = await pedir(b, 'otra-contrasena');
  assert.equal(mala.statusCode, 400);
  assert.equal(mala.json().code, 'bad_current_password');
  for (const cookie of ['', ctx.adminCookie]) assert.equal((await pedir(b, b.password, cookie)).statusCode, 401);
  assert.deepEqual(abiertas, []);
  assert.equal(temporales(b), 0);
  // Los fallos cuentan en el mismo límite que el acceso.
  let res = mala;
  for (let i = 0; i < 6; i++) res = await pedir(b, 'otra-contrasena');
  assert.equal(res.statusCode, 429);
});

test('el código vale una vez, solo en su sesión, y caduca', async () => {
  const b = await titular();
  const otro = await titular();
  const codigo = await codigoDe(b);
  assert.equal((await abrir(otro, codigo)).statusCode, 404);
  const buena = await abrir(b, codigo);
  assert.equal(buena.statusCode, 200);
  await leer(buena);
  assert.equal((await abrir(b, codigo)).statusCode, 404);

  await hasta(() => temporales(b) === 0, 'la contraseña temporal sigue');
  const espera = LIMITES.esperaInicioMs;
  LIMITES.esperaInicioMs = 30;
  try {
    const sinUsar = await codigoDe(b);
    await hasta(() => temporales(b) === 0, 'sin usar el código, la contraseña temporal sigue');
    assert.equal((await abrir(b, sinUsar)).statusCode, 404);
  } finally {
    LIMITES.esperaInicioMs = espera;
  }
});

test('un corte del navegador a mitad revoca la contraseña temporal y consta como incompleta', async () => {
  usar(sinFin());
  const b = await titular();
  const res = await abrir(b, await codigoDe(b));
  await new Promise((r) => res.once('data', r));
  assert.equal(temporales(b), 1);
  res.destroy();
  await hasta(() => temporales(b) === 0, 'la contraseña temporal sigue');
  const fin = await ultima(b);
  assert.equal(fin.enCurso, false);
  assert.equal(fin.ultima!.complete, false);
});

for (const [nombre, provocar] of [
  ['suspender el buzón', (b: Titular) => ctx.app.inject({ method: 'PATCH', url: `/api/mailboxes/${b.mailboxId}`, headers: { cookie: ctx.adminCookie }, payload: { status: 'suspended' } })],
  ['cerrar la sesión', (b: Titular) => ctx.app.inject({ method: 'POST', url: '/api/portal/logout', headers: { cookie: b.cookie } })],
  ['el mantenimiento del motor', async () => activarMantenimiento(60, 'copia')],
] as [string, (b: Titular) => Promise<unknown>][]) {
  test(`${nombre} detiene la descarga, y el ZIP no se puede abrir`, async () => {
    usar(sinFin());
    const b = await titular();
    const res = await abrir(b, await codigoDe(b));
    await new Promise((r) => res.once('data', r));
    await provocar(b);
    await assert.rejects(leer(res), /aborted/);
    desactivarMantenimiento();
    await hasta(() => {
      void retirarClavesDeDescarga();
      return temporales(b) === 0;
    }, 'la contraseña temporal sigue');
  });
}

test('un fallo del motor a mitad no deja un ZIP que parezca completo', async () => {
  usar(lector([{ id: 'a', ruta: ['X'], mensajes: 2, textos: function* () { yield 'Subject: Uno\r\n\r\n'; throw new Error('motor'); } }]));
  const b = await titular();
  await assert.rejects(abrir(b, await codigoDe(b)).then(async (res) => {
    const zip = await leer(res);
    // Si el fallo llega antes de enviar nada, la respuesta es un error, no un ZIP.
    assert.equal(res.statusCode, 500);
    assert.ok(!zip.includes('PK'));
    throw new Error('sin ZIP');
  }));
  assert.equal((await ultima(b)).ultima!.complete, false);
});

test('una descarga por buzón, dos en el servidor y cinco al día; ninguna en mantenimiento', async () => {
  const [a, b, c] = [await titular(), await titular(), await titular()];
  const primero = await codigoDe(a);
  assert.equal((await pedir(a)).json().code, 'descarga_en_curso');
  const segundo = await codigoDe(b);
  assert.equal((await pedir(c)).json().code, 'descarga_ocupada');
  await leer(await abrir(a, primero));
  await leer(await abrir(b, segundo));
  await hasta(() => temporales(a) + temporales(b) === 0, 'siguen ocupadas');
  activarMantenimiento(60, 'copia');
  assert.equal((await pedir(c)).statusCode, 503);
  desactivarMantenimiento();
  for (let i = 0; i < 3; i++) {
    await leer(await abrir(a, await codigoDe(a)));
    await hasta(() => temporales(a) === 0, 'sigue ocupada');
  }
  assert.equal((await pedir(a)).json().code, 'descarga_limite');
});

test('un buzón grande no se junta en memoria, y sus carpetas se parten', { timeout: 120_000 }, async () => {
  const mensaje = `Subject: x\r\n\r\n${'línea de un correo cualquiera\r\n'.repeat(35_000)}`; // 1 MB
  const total = 400;
  usar(lector([{ id: 'a', ruta: ['Archivo'], mensajes: total, textos: function* () { for (let i = 0; i < total; i++) yield mensaje; } }]));
  const limite = LIMITES.bytesPorFichero;
  LIMITES.bytesPorFichero = 150 * 1024 * 1024;
  try {
    const b = await titular();
    const res = await abrir(b, await codigoDe(b));
    let pico = 0;
    let final = Buffer.alloc(0);
    const base = process.memoryUsage().rss;
    for await (const t of res) {
      final = Buffer.concat([final, t as Buffer]).subarray(-4096);
      pico = Math.max(pico, process.memoryUsage().rss - base);
    }
    assert.ok(final.includes('Archivo (parte 3).mbox'), 'no se ha partido');
    assert.ok(pico < 200 * 1024 * 1024, `la memoria ha crecido ${Math.round(pico / 1024 / 1024)} MB`);
  } finally {
    LIMITES.bytesPorFichero = limite;
  }
});

test('las temporales de una descarga que ya no existe se retiran, y su nombre está reservado', async () => {
  const b = await titular();
  const crear = (name: string) =>
    ctx.app.inject({ method: 'POST', url: '/api/portal/app-passwords', headers: { cookie: b.cookie }, payload: { name } });
  for (const nombre of Object.values(NOMBRES_TEMPORALES)) {
    assert.equal((await crear(nombre.toUpperCase())).json().code, 'app_password_name_reserved');
  }
  assert.equal((await crear('Móvil')).statusCode, 200);
  // Como si el panel se hubiera reiniciado a mitad: la fila está, la descarga no.
  db.prepare('UPDATE app_passwords SET name = ? WHERE mailbox_id = ?').run(NOMBRES_TEMPORALES.descarga, b.mailboxId);
  await retirarClavesDeDescarga();
  assert.equal(temporales(b), 0);
});

test('MBOX: un «From » partido entre dos trozos también se protege', async () => {
  const trozos: Buffer[] = [];
  const datos = (async function* () { for (const t of ['a\r\nFr', 'om b\r', '\nFrom c']) yield Buffer.from(t); })();
  for await (const t of mensajeEnMbox(estado, datos)) trozos.push(t);
  assert.ok(Buffer.concat(trozos).toString().endsWith('\na\n>From b\n>From c\n\n'));
});

test('nombres de fichero: sin rutas, controles, reservados ni repetidos', () => {
  assert.equal(nombreSeguro('../..\\C:\u0000\u202eTXT.'), 'C TXT');
  assert.equal(nombreSeguro('..'), 'Carpeta');
  assert.equal(nombreSeguro('con'), 'con_');
  assert.equal(nombreSeguro('Año 2024 📁'), 'Año 2024 📁');
  const libre = sinRepetir();
  assert.deepEqual([libre('A'), libre('a'), libre('A')], ['A', 'a (2)', 'A (3)']);
});
