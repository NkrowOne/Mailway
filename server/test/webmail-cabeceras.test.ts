import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const leer = (fichero: string) => fs.readFileSync(path.resolve(__dirname, '../../deploy', fichero), 'utf8');

// El webmail general y los de marca con Roundcube salen por Traefik sin pasar por el panel
// ni por la pasarela de Bulwark, que ponen sus propias cabeceras: aquí las pone Apache.
// Las respuestas, con la imagen real, las comprueba deploy/prueba-stack.py.
for (const fichero of ['docker-compose.mail.yml', 'docker-compose.standalone.yml']) {
  test(`${fichero}: el webmail monta las cabeceras de Apache, que valen también para los de marca`, () => {
    const texto = leer(fichero);
    assert.ok(
      texto.includes('\n      - ./roundcube/cabeceras.conf:/etc/apache2/conf-enabled/mailway-cabeceras.conf:ro\n'),
    );
    // Una etiqueta de Traefik solo valdría para el webmail general.
    assert.ok(!/headers\.(sts|customResponseHeaders)/i.test(texto));
  });
}

test('un cambio en las cabeceras cambia la huella que recrea el webmail al actualizar', () => {
  assert.match(leer('instalar.sh'), /^MAILWAY_ROUNDCUBE_CONFIG_HASH=.*roundcube\/cabeceras\.conf/m);
  for (const fichero of ['docker-compose.mail.yml', 'docker-compose.standalone.yml']) {
    assert.ok(leer(fichero).includes('- mailway.roundcube-config=${MAILWAY_ROUNDCUBE_CONFIG_HASH:-}\n'), fichero);
  }
});
