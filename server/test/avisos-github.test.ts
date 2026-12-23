import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { dispatch, getChannels, tituloIncidencia } from '../src/core/notify';
import { adminContext } from './helpers';

// Canal de avisos «GitHub»: cada aviso crítico o de atención abre un encargo a
// Programación con su arreglo. La API de GitHub es un fetch simulado; la clave
// se guarda cifrada y nunca sale por la API.

const CLAVE = 'github_pat_secreto_de_prueba';
const fetchReal = globalThis.fetch;
let abiertas: { number: number; title: string }[] = [];
let estado = 200;
/** Lo que GitHub dice del repositorio. */
let repositorio: Record<string, unknown> = {};
const llamadas: { metodo: string; url: string; cuerpo: any; auth: string | null }[] = [];

beforeEach(() => {
  llamadas.length = 0;
  abiertas = [];
  estado = 200;
  repositorio = { private: true };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const metodo = init?.method ?? 'GET';
    llamadas.push({
      metodo,
      url: String(url),
      cuerpo: init?.body ? JSON.parse(String(init.body)) : null,
      auth: new Headers(init?.headers).get('authorization'),
    });
    if (estado !== 200) return new Response('{"message":"Bad credentials"}', { status: estado });
    if (/\/repos\/[^/]+\/[^/]+$/.test(String(url))) return new Response(JSON.stringify(repositorio));
    return new Response(JSON.stringify(metodo === 'GET' ? abiertas : { number: 99 }), { status: metodo === 'GET' ? 200 : 201 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = fetchReal;
});

async function configurar() {
  const ctx = await adminContext();
  const put = (payload: Record<string, unknown>) =>
    ctx.app.inject({
      method: 'PUT',
      url: '/api/notify/channels',
      headers: { cookie: ctx.adminCookie },
      payload: { webhookUrl: '', discordUrl: '', telegramToken: '', telegramChat: '', ...payload },
    });
  const leer = () => ctx.app.inject({ method: 'GET', url: '/api/notify/channels', headers: { cookie: ctx.adminCookie } });
  return { ctx, put, leer };
}

test('guarda el repositorio y la clave cifrada; la clave nunca se devuelve', async () => {
  const { put, leer } = await configurar();
  assert.equal((await put({ githubRepo: 'https://github.com/a/b' })).statusCode, 400);
  assert.equal((await put({ githubRepo: 'NkrowOne/Nubimio', githubToken: CLAVE })).statusCode, 200);
  const r = await leer();
  assert.equal(r.json().channels.githubRepo, 'NkrowOne/Nubimio');
  assert.equal(r.json().channels.hasGithubToken, true);
  assert.ok(!r.body.includes(CLAVE));
  assert.ok(r.json().configured.includes('github'));
  // En la base de datos va cifrada.
  const fila = db.prepare("SELECT value FROM settings WHERE key = 'notify'").get() as { value: string };
  assert.ok(!fila.value.includes(CLAVE));
  assert.match(getChannels().githubToken, /^v1:/);

  // Vacía conserva la guardada; clearGithubToken la borra.
  assert.equal((await put({ githubRepo: 'NkrowOne/Nubimio' })).statusCode, 200);
  assert.equal((await leer()).json().channels.hasGithubToken, true);
  assert.equal((await put({ githubRepo: 'NkrowOne/Nubimio', clearGithubToken: true })).statusCode, 200);
  assert.equal((await leer()).json().channels.hasGithubToken, false);
});

const aviso = {
  severity: 'critical' as const,
  title: 'Hay correo retenido en la cola de salida desde hace más de una hora',
  message: 'Hay 3 mensajes retenidos.',
  remedy: 'Revisa la salud del servidor en Entregabilidad.',
  client: 'Cliente de prueba',
};

test('abre una incidencia con el arreglo; si ya hay una abierta, comenta; información no abre nada', async () => {
  const { put } = await configurar();
  await put({ githubRepo: 'NkrowOne/Nubimio', githubToken: CLAVE });
  llamadas.length = 0;

  assert.deepEqual(await dispatch(aviso), []);
  const alta = llamadas.find((l) => l.metodo === 'POST')!;
  assert.equal(alta.url, 'https://api.github.com/repos/NkrowOne/Nubimio/issues');
  assert.equal(alta.auth, `Bearer ${CLAVE}`);
  assert.deepEqual(alta.cuerpo.labels, ['mailway', 'incidencia']);
  assert.match(alta.cuerpo.body, /\*\*Arreglo propuesto:\*\* Revisa la salud/);
  assert.equal(alta.cuerpo.title, '[Mailway] Hay correo retenido en la cola de salida desde hace más de una hora (Cliente de prueba)');

  llamadas.length = 0;
  abiertas = [{ number: 12, title: tituloIncidencia(aviso) }];
  await dispatch(aviso);
  const posts = llamadas.filter((l) => l.metodo === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.url, 'https://api.github.com/repos/NkrowOne/Nubimio/issues/12/comments');

  llamadas.length = 0;
  await dispatch({ severity: 'info', title: 'Resuelto', message: 'Ya funciona.' });
  assert.equal(llamadas.length, 0);
});

test('el aviso de prueba solo lee las incidencias y un error sale como fallo del canal', async () => {
  const { ctx, put } = await configurar();
  await put({ githubRepo: 'NkrowOne/Nubimio', githubToken: CLAVE });
  llamadas.length = 0;
  const prueba = await ctx.app.inject({ method: 'POST', url: '/api/notify/test', headers: { cookie: ctx.adminCookie } });
  assert.equal(prueba.json().ok, true);
  assert.deepEqual(llamadas.map((l) => l.metodo), ['GET', 'GET']);

  estado = 401;
  assert.deepEqual(await dispatch(aviso), ['github']);
});

test('en un repositorio que no es privado no escribe nada, y la prueba lo dice', async () => {
  const { ctx, put } = await configurar();
  await put({ githubRepo: 'NkrowOne/Mailway', githubToken: CLAVE });
  for (const dice of [{ private: false }, {}]) {
    repositorio = dice;
    llamadas.length = 0;
    assert.deepEqual(await dispatch(aviso), ['github']);
    const prueba = await ctx.app.inject({ method: 'POST', url: '/api/notify/test', headers: { cookie: ctx.adminCookie } });
    assert.equal(prueba.json().ok, false);
    assert.deepEqual(llamadas.filter((l) => l.metodo !== 'GET'), []);
  }
});
