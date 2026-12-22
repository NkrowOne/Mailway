import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// Sin tope, Docker deja crecer los registros sin límite: el del motor anota cada
// conexión, también los intentos de acceso ajenos, con direcciones e IP.
for (const fichero of ['docker-compose.mail.yml', 'docker-compose.standalone.yml']) {
  test(`${fichero}: todos los servicios limitan el tamaño de sus registros`, () => {
    const texto = fs.readFileSync(path.resolve(__dirname, '../../deploy', fichero), 'utf8');
    const [cabecera, resto] = texto.split(/^services:\n/m);
    const servicios = resto!
      .split(/^\S/m)[0]!
      .split(/^(?= {2}[a-z][\w-]*:\s*$)/m)
      .filter((b) => /^ {2}[a-z]/.test(b));
    assert.ok(servicios.length >= 9, `solo se han leído ${servicios.length} servicios`);
    for (const s of servicios) {
      const nombre = s.split('\n')[0]!.trim();
      assert.match(s, /^ {4}logging: \*registros(-motor)?$|^ {4}logging:\n {6}driver: json-file\n {6}options: \{ max-size: \d+m, max-file: '\d+' \}$/m, nombre);
    }
    for (const ancla of ['registros', 'registros-motor']) {
      assert.match(cabecera!, new RegExp(`&${ancla}\\n  driver: json-file\\n  options: \\{ max-size: \\d+m, max-file: '\\d+' \\}`));
    }
  });
}
