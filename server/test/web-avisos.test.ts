// Cada aviso del panel lleva un botón a la pantalla donde se arregla (web/src/lib/avisos.ts). Aquí se
// comprueba que ningún tipo de aviso se queda sin decidir la suya y que todas las direcciones existen.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DESTINOS, EN_LA_FICHA, destinoDeAviso } from '../../web/src/lib/avisos';
import { SECCIONES_AJUSTES } from '../../web/src/lib/ajustes';

const modulos = new URL('../src/modules/', import.meta.url);

/** Los tipos que abre el panel: el `type` de cada fireAlert, también cuando es una constante de su fichero. */
function tiposDelServidor(): Map<string, { fichero: string; conCliente: boolean }> {
  const tipos = new Map<string, { fichero: string; conCliente: boolean }>();
  for (const fichero of readdirSync(modulos).filter((f) => f.endsWith('.ts'))) {
    const codigo = readFileSync(new URL(fichero, modulos), 'utf8');
    for (const [aviso, valor] of codigo.matchAll(/fireAlert\(\{[\s\S]*?\btype: ('[^']+'|[A-Z0-9_]+),[\s\S]*?\n\s*\}\);/g)) {
      const tipo = valor!.startsWith("'") ? valor!.slice(1, -1) : codigo.match(new RegExp(`const ${valor} = '([^']+)'`))?.[1];
      assert.ok(tipo, `${fichero}: no se ha encontrado el valor de ${valor}`);
      tipos.set(tipo, { fichero, conCliente: /\bclientId\b/.test(aviso) || tipos.get(tipo)?.conCliente === true });
    }
  }
  return tipos;
}

test('cada tipo de aviso del servidor tiene su pantalla, o consta que no la tiene', () => {
  const tipos = tiposDelServidor();
  assert.ok(tipos.size > 25, `solo se han leído ${tipos.size} tipos de aviso`);
  for (const [tipo, { fichero, conCliente }] of tipos) {
    assert.ok(tipo in DESTINOS || tipo in EN_LA_FICHA, `${tipo} (${fichero}) no está en web/src/lib/avisos.ts`);
    if (tipo in EN_LA_FICHA) assert.ok(conCliente, `${tipo} (${fichero}) se abre sin cliente: necesita una pantalla general`);
  }
  for (const tipo of [...Object.keys(DESTINOS), ...Object.keys(EN_LA_FICHA)]) assert.ok(tipos.has(tipo), `${tipo} ya no lo abre el servidor`);
});

test('las pantallas existen y el aviso de un cliente abre su ficha', () => {
  const app = readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  const rutas = new Set([...[...app.matchAll(/<Route path="(\/[^"]*)"/g)].map((r) => r[1]), ...SECCIONES_AJUSTES.map((s) => s.to)]);
  for (const destino of Object.values(DESTINOS)) if (destino) assert.ok(rutas.has(destino.to), destino.to);

  const ficha = readFileSync(new URL('../../web/src/pages/admin/ClienteDetalle.tsx', import.meta.url), 'utf8');
  for (const { to } of Object.values(EN_LA_FICHA)) assert.ok(ficha.includes(`rutaCliente(id, '${to}')`), to);

  assert.equal(destinoDeAviso({ type: 'domain_dns_broken', clientId: 'cli_1' })?.to, '/clientes/cli_1/dominios');
  assert.equal(destinoDeAviso({ type: 'engine_down', clientId: null })?.to, '/ajustes/servidor-de-correo');
  assert.equal(destinoDeAviso({ type: 'roundcube_traspaso', clientId: null })?.to, '/ajustes/correo-web');
  assert.equal(destinoDeAviso({ type: 'actualizacion', clientId: null }), null);
});
