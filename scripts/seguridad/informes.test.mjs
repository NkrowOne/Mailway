import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { combinarNpm, leerNpm, leerImagen, inventario, comprobarCobertura, entornoNpm, resumen, sarif } from './informes.mjs';

const npm = (vulnerabilities = {}) => ({ auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: { total: Object.keys(vulnerabilities).length } } });
const aviso = (source, severity = 'high') => ({ source, severity, title: 'texto que no se debe registrar' });
const dep = (via, nodes = ['node_modules/ejemplo'], fixAvailable = false) => ({ via, nodes, fixAvailable, range: '<2.0.0' });
const vulnerabilidad = (id = 'CVE-PRUEBA-001', severity = 'HIGH', fix = '') => ({ VulnerabilityID: id, Severity: severity, PkgName: 'paquete-inventado', InstalledVersion: '1.0.0', FixedVersion: fix });
const trivy = (...resultados) => ({ SchemaVersion: 2, Results: resultados.map((Vulnerabilities, i) => ({ Target: `test-${i}`, Vulnerabilities })) });

test('npm deduplica las rutas, las metavulnerabilidades y los dos ámbitos', () => {
  const full = npm({
    ejemplo: dep([aviso(100), aviso(100)], ['node_modules/ejemplo', 'web/node_modules/ejemplo'], { version: '2.0.0', isSemVerMajor: true }),
    padre: dep(['ejemplo']),
    herramienta: dep([aviso(200)], ['node_modules/herramienta']),
  });
  const runtime = npm({ ejemplo: dep([aviso(100)], ['server/node_modules/ejemplo']) });
  const items = combinarNpm(full, 1, runtime, 1);
  assert.equal(items.length, 2);
  assert.deepEqual(items.find((f) => f.package === 'ejemplo').paths, ['node_modules/ejemplo', 'server/node_modules/ejemplo', 'web/node_modules/ejemplo']);
  assert.equal(items.find((f) => f.package === 'ejemplo').majorFix, true);
  assert.equal(items.find((f) => f.package === 'ejemplo').scope, 'runtime');
  const r = resumen(items);
  assert.equal(r.counts.HIGH, 2);
  assert.equal(r.revision, 1);
  assert.equal(r.conCorreccion, 1);
});

test('npm no convierte una ejecución o un informe roto en cero avisos', () => {
  assert.deepEqual(leerNpm(npm(), 0, 'runtime'), []);
  assert.throws(() => leerNpm(npm(), 1, 'runtime'));
  assert.throws(() => leerNpm({ ...npm(), error: { code: 'red' } }, 1, 'runtime'));
  assert.throws(() => leerNpm(npm(), 2, 'runtime'));
  assert.throws(() => leerNpm({ ...npm(), auditReportVersion: 99 }, 0, 'runtime'));
  assert.throws(() => leerNpm(npm({ ejemplo: dep(['desconocido']) }), 1, 'runtime'));
});

test('un crítico de compilación o un aviso no clasificado también requieren revisión', () => {
  const items = leerNpm(npm({ a: dep([aviso(1, 'critical')]), b: dep([aviso(2, 'otro')]) }), 1, 'toolchain');
  assert.equal(resumen(items).revision, 2);
});

test('Trivy deduplica ubicaciones pero conserva el componente que debe corregirse', () => {
  const informe = trivy([vulnerabilidad('CVE-PRUEBA-001', 'HIGH')], [vulnerabilidad('CVE-PRUEBA-001', 'CRITICAL', '1.2.0')]);
  const panel = leerImagen(informe, 'panel', 'Dockerfile');
  const otra = leerImagen(informe, 'otro', 'deploy/docker-compose.mail.yml');
  assert.equal(panel.length, 1);
  assert.equal(panel[0].severity, 'CRITICAL');
  assert.equal(panel[0].fixAvailable, true);
  assert.equal(otra[0].component, 'otro');
  assert.equal(resumen([...panel, ...otra]).revision, 2);
  assert.deepEqual(leerImagen(trivy(null), 'panel', 'Dockerfile'), []);
  assert.throws(() => leerImagen({ SchemaVersion: 2, Results: [] }, 'panel', 'Dockerfile'));
  assert.throws(() => leerImagen(trivy([{ Severity: 'LOW' }]), 'panel', 'Dockerfile'));
  assert.throws(() => leerImagen(informe, '../ruta', 'Dockerfile'));
});

test('inventario cubre ambas topologías, los tres motores y base sin duplicar imágenes',()=>{
  const keys=['deploy/docker-compose.mail.yml','deploy/docker-compose.standalone.yml','deploy/motor/stalwart-0.15/compose.yml','deploy/motor/stalwart-0.16/compose.yml','deploy/motor/stalwart-1/compose.yml'];
  const files=Object.fromEntries(keys.map(p=>[p,'services:\n  motor:\n    image: nginx:1.2.3\n']));
  const found=inventario(files,'FROM node:22.24.0-alpine\n');
  assert.equal(found.length,2);
  assert.throws(()=>inventario({...files,[keys[0]]:'services:\n  motor:\n    image: ${NO}\n'},'FROM node:22.24.0-alpine\n'));
  const filas=found.map(x=>[x.component,x.location,'raw.json']);filas.push(['panel','Dockerfile','panel.json']);
  comprobarCobertura(found,filas);
  assert.throws(()=>comprobarCobertura(found,filas.slice(1)));
  assert.equal(entornoNpm('/tmp/a').GH_TOKEN,undefined);
});

test('SARIF conserva una huella estable por aviso/componente, no por versión ni ruta', () => {
  const a = leerNpm(npm({ ejemplo: dep([aviso(100)]) }), 1, 'runtime');
  const b = leerNpm(npm({ ejemplo: dep([aviso(100)], ['server/node_modules/ejemplo'], true) }), 1, 'runtime');
  const r1 = sarif(a, 'npm-audit', '{\n  "node_modules/ejemplo": {}\n}');
  const r2 = sarif(b, 'npm-audit', '{\n\n  "server/node_modules/ejemplo": {}\n}');
  const [x, y] = [r1.runs[0].results[0], r2.runs[0].results[0]];
  assert.equal(x.ruleId, y.ruleId);
  assert.deepEqual(x.partialFingerprints, y.partialFingerprints);
  assert.equal(x.locations[0].physicalLocation.region.startLine, 2);
  assert.equal(y.locations[0].physicalLocation.region.startLine, 3);
  assert.equal(r1.version, '2.1.0');
  assert.equal(r1.runs[0].tool.driver.rules.length, 1);
});

test('la CLI informa solo cifras, deja el detalle en SARIF y no publica entradas malformadas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skyway-seguridad-'));
  try {
    const raw = join(dir, 'raw.json'), manifest = join(dir, 'lista.tsv'), expected=join(dir,'inventario.tsv'), out = join(dir, 'informe.sarif');
    writeFileSync(raw, JSON.stringify(trivy([vulnerabilidad('CVE-FICTICIO-007', 'HIGH', '2.0.0')])));
    writeFileSync(expected,'base-node\tDockerfile\tnode:22.24.0-alpine\n');
    writeFileSync(manifest, `base-node\tDockerfile\t${raw}\npanel\tDockerfile\t${raw}\n`);
    const args = ['scripts/seguridad/informes.mjs', 'imagenes', expected, manifest, out];
    const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.ok(existsSync(out));
    assert.match(r.stdout, /Avisos únicos/);
    assert.doesNotMatch(r.stdout + r.stderr, /CVE-FICTICIO|paquete-inventado|test-0/);
    writeFileSync(raw, '{ "privado": "secreto-ficticio" }');
    rmSync(out);
    const fallo = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(fallo.status, 1);
    assert.doesNotMatch(fallo.stdout + fallo.stderr, /secreto-ficticio/);
    assert.equal(existsSync(out), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
