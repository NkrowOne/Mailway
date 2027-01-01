import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Se ejecuta el envoltorio real de la pasarela con fetch/DOM falsos, sin
// servidor de correo, datos personales, navegador ni credenciales.
const fuente = readFileSync(new URL('../../deploy/bulwark/nginx/bienvenida/bienvenida.js', import.meta.url), 'utf8');
function entre(desde: string, hasta: string): string {
  const a = fuente.indexOf(desde), b = fuente.indexOf(hasta, a);
  assert.ok(a >= 0 && b > a, `${desde} … ${hasta}`);
  return fuente.slice(a, b);
}
const envoltorio = entre('  function urlDe(', '  /** La cabecera Authorization') +
  entre("  if (typeof fetchOriginal === 'function')", '  // Las subidas de adjuntos');

type Aviso = [string, string, string?];
function navegador() {
  const avisos: Aviso[] = [];
  const res = new Response('rechazado', { status: 413 });
  let respuesta = Promise.resolve(res);
  const llamadas: unknown[][] = [];
  const contexto = {
    URL, location: { href: 'https://webmail.test/es/mail', origin: 'https://webmail.test' },
    window: {} as { fetch: typeof fetch },
    fetchOriginal: (...args: unknown[]) => { llamadas.push(args); return respuesta; },
    ajena: (url: string) => new URL(url, 'https://webmail.test').origin !== 'https://webmail.test',
    autorizacionDe: () => null,
    cerrando: false,
    enAcceso: () => false,
    mostrarAviso: (...aviso: Aviso) => avisos.push(aviso),
    mostrarAvisoAcceso: () => assert.fail('aviso de acceso inesperado'),
  };
  runInNewContext(envoltorio, contexto);
  return { contexto, avisos, llamadas, res, responder: (r: Response) => { respuesta = Promise.resolve(r); },
    get respuesta() { return respuesta; } };
}

test('413 en POST de ajustes: avisa, no lee los cuerpos y devuelve la misma respuesta', async () => {
  const n = navegador();
  let cuerpoLeido = false;
  const opciones = { method: 'post', get body() { cuerpoLeido = true; throw new Error('No leer el cuerpo'); } };
  const salida = n.contexto.window.fetch('/api/settings', opciones);
  assert.equal(salida, n.respuesta, 'no sustituye la promesa');
  assert.equal(await salida, n.res);
  assert.equal(await n.res.text(), 'rechazado', 'no consume el cuerpo de respuesta');
  assert.equal(cuerpoLeido, false);
  assert.equal(n.llamadas.length, 1, 'no repite la petición');
  assert.match(n.avisos[0]?.[0] ?? '', /no se han guardado/);
  assert.match(n.avisos[0]?.[1] ?? '', /2 MB/);
  assert.equal(n.avisos[0]?.[2], 'Ajustes del correo');
});

test('el aviso no cruza entre buzones ni confunde otras respuestas', async () => {
  const a = navegador(), b = navegador();
  a.responder(new Response('{"ok":true}', { status: 200 }));
  await a.contexto.window.fetch(new Request('https://webmail.test/api/settings', { method: 'POST' }));
  await b.contexto.window.fetch(new Request('https://webmail.test/api/settings', { method: 'POST' }));
  assert.equal(a.avisos.length, 0);
  assert.equal(b.avisos.length, 1);
  for (const [url, method] of [
    ['/api/settings', 'GET'], ['/api/settings', 'DELETE'], ['/api/settings/otro', 'POST'],
    ['/api/otro', 'POST'], ['https://otro.test/api/settings', 'POST'],
  ]) await b.contexto.window.fetch(url!, { method });
  b.responder(new Response(null, { status: 403 }));
  await b.contexto.window.fetch('/api/settings', { method: 'POST' });
  assert.equal(b.avisos.length, 1, 'ni otras rutas ni permisos provocan el aviso de tamaño');
  const redirigida = new Response(null, { status: 413 });
  Object.defineProperty(redirigida, 'redirected', { value: true });
  b.responder(redirigida);
  await b.contexto.window.fetch('/api/settings', { method: 'POST' });
  assert.equal(b.avisos.length, 1, 'no atribuye una respuesta tras redirección al guardado original');
  b.responder(new Response(null, { status: 413 }));
  b.contexto.cerrando = true;
  await b.contexto.window.fetch('/api/settings', { method: 'POST' });
  b.contexto.cerrando = false;
  b.contexto.enAcceso = () => true;
  await b.contexto.window.fetch('/api/settings', { method: 'POST' });
  assert.equal(b.avisos.length, 1, 'no aparece al volver al acceso');
});

test('la tarjeta de error tiene texto, región accesible y cierre, sin suponer acceso denegado', () => {
  interface Nodo { etiqueta: string; atributos: Record<string, string>; hijos: Nodo[]; appendChild: (n: Nodo) => void; addEventListener: () => void }
  const el = (etiqueta: string, atributos: Record<string, string>, hijos: Nodo[] = []): Nodo => ({ etiqueta, atributos, hijos, appendChild(n) { hijos.push(n); }, addEventListener() {} });
  const sombra = el('sombra', {});
  let cerrar: (() => void) | null = null;
  const contexto = {
    raizSombra: () => sombra, avisoAbierto: null, cerrarAviso: () => { sombra.hijos.length = 0; },
    colocarAviso: () => {}, ICONO_AVISO: '',
    el, botonCerrar: (texto: string, fn: () => void) => { cerrar = fn; return el('button', { texto }); },
    setTimeout: () => 0, window: { addEventListener() {} },
  };
  runInNewContext(entre('  function mostrarAviso(titulo, texto, seccion)', '  function mostrarAvisoAcceso()') +
    "\nmostrarAviso('Algunos ajustes no se han guardado', 'Texto', 'Ajustes del correo');", contexto);
  assert.equal(sombra.hijos.length, 1);
  const tarjeta = sombra.hijos[0]!;
  assert.equal(tarjeta.atributos.role, 'alert');
  assert.equal(tarjeta.hijos[0]?.hijos[0]?.hijos[0]?.atributos.texto, 'Ajustes del correo');
  assert.equal(tarjeta.hijos[1]?.hijos[0]?.atributos.texto, 'Algunos ajustes no se han guardado');
  assert.equal(tarjeta.hijos[1]?.hijos[1]?.atributos.texto, 'Texto');
  assert.ok(cerrar);
  (cerrar as () => void)();
  assert.equal(sombra.hijos.length, 0);
});
