import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// El webmail general sale por Traefik sin pasar por el panel ni por la pasarela de
// Bulwark, que ponen sus propias cabeceras: aquí las ponen las etiquetas.
for (const fichero of ['docker-compose.mail.yml', 'docker-compose.standalone.yml']) {
  test(`${fichero}: el webmail general lleva HSTS y no dice la versión de PHP`, () => {
    const texto = fs.readFileSync(path.resolve(__dirname, '../../deploy', fichero), 'utf8');
    for (const etiqueta of [
      'traefik.http.middlewares.mailway-webmail-cabeceras.headers.stsSeconds=31536000',
      'traefik.http.middlewares.mailway-webmail-cabeceras.headers.customResponseHeaders.X-Powered-By=',
      'traefik.http.routers.mailway-webmail-secure.middlewares=mailway-webmail-cabeceras',
    ]) {
      assert.ok(texto.includes(`\n      - ${etiqueta}\n`), etiqueta);
    }
  });
}
