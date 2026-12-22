/**
 * El número de versión (`scripts/version.mjs`): igual en todos los sitios, y un
 * PR que lo cambia no lleva nada más. Se prueba en un repositorio temporal con
 * los ficheros reales.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FICHEROS = ['package.json', 'package-lock.json', 'server/package.json', 'web/package.json', 'server/src/config.ts', 'docs/PLAN.md', 'deploy/instalar.sh'];
let repo: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@ejemplo.test', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
const version = (...args: string[]) => {
  const r = spawnSync(process.execPath, ['scripts/version.mjs', ...args], { cwd: repo, encoding: 'utf8' });
  return { bien: r.status === 0, texto: r.stdout + r.stderr };
};
const cambiar = (fichero: string, cambio: (t: string) => string) => {
  const ruta = path.join(repo, fichero);
  fs.writeFileSync(ruta, cambio(fs.readFileSync(ruta, 'utf8')));
};
const guardar = () => {
  git('add', '-A');
  git('commit', '-qm', 'Cambio');
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'version-'));
  for (const f of ['scripts/version.mjs', ...FICHEROS]) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.copyFileSync(path.join(RAIZ, f), path.join(repo, f));
  }
  git('init', '-q', '-b', 'main');
  guardar();
  git('switch', '-qc', 'rama');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

test('la del repositorio es la misma en todos los sitios', () => {
  const r = spawnSync(process.execPath, [path.join(RAIZ, 'scripts/version.mjs'), 'comprobar'], { encoding: 'utf8' });
  assert.ok(r.status === 0, r.stderr);
});

test('un cambio normal, sin tocarla, pasa', () => {
  fs.writeFileSync(path.join(repo, 'nuevo.ts'), '');
  guardar();
  assert.ok(version('comprobar', '--base', 'main').bien);
});

test('cambiarla sola pasa, y siempre sube', () => {
  assert.ok(version('poner', 'siguiente').bien);
  guardar();
  const r = version('comprobar', '--base', 'main');
  assert.ok(r.bien, r.texto);
  assert.ok(!version('poner', '0.0.1').bien);
});

test('cambiarla junto con otro fichero no pasa', () => {
  version('poner', 'parche');
  fs.writeFileSync(path.join(repo, 'nuevo.ts'), '');
  guardar();
  const r = version('comprobar', '--base', 'main');
  assert.ok(!r.bien);
  assert.ok(r.texto.includes('nuevo.ts'), r.texto);
});

test('tampoco si el otro cambio va en uno de sus ficheros', () => {
  version('poner', 'parche');
  cambiar('server/src/config.ts', (t) => `${t}// otra cosa\n`);
  guardar();
  assert.ok(!version('comprobar', '--base', 'main').bien);
});

test('un sitio sin cambiar se detecta', () => {
  cambiar('web/package.json', (t) => t.replace(/"version": "[^"]+"/, '"version": "99.0.0"'));
  const r = version('comprobar');
  assert.ok(!r.bien);
  assert.ok(r.texto.includes('web/package.json'), r.texto);
});
