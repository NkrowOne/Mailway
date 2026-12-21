/**
 * Pinta todos los correos propios del servicio con datos de ejemplo, para que
 * Diseño los revise sin enviar nada: un .html (con el logotipo en línea, como
 * data URI, solo aquí) y un .txt (la versión de texto plano) por correo.
 *
 *   npm run capturas-correos -w server -- <carpeta de salida>
 *
 * No envía correo ni toca la base de datos de desarrollo: usa una carpeta de
 * datos temporal. Las capturas a 600 y 390 px, en claro y en oscuro, se hacen
 * después con un navegador sobre los .html.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function main(): Promise<void> {
  const salida = process.argv[2];
  if (!salida) {
    console.error('Indica la carpeta de salida: npm run capturas-correos -w server -- <carpeta>');
    process.exit(1);
  }
  // Antes de cargar los módulos: abren la base de datos al importarse.
  process.env.MAILWAY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mailway-correos-'));
  process.env.MAILWAY_DEMO = '1';
  process.env.MAILWAY_WATCHDOG_DISABLED = '1';

  const { componerCorreoConfiguracion } = await import('../src/modules/envioconfiguracion');
  const { componerCorreoRestablecimiento } = await import('../src/modules/restablecimientos');
  const { componerAvisoInvalidadas } = await import('../src/modules/cambiomotor');
  const { htmlConLogoEnLinea } = await import('../src/modules/plantillacorreo');

  const caduca = Date.UTC(2026, 11, 28, 9, 30);
  const configuracion = {
    email: 'ana.perez@talleresruiz.es',
    displayName: 'Ana Pérez',
    url: 'https://panel.ejemplo.test/conectar/Xk2p9QvR7sLm',
    expiresAt: caduca,
    hasPassword: true,
    clientName: 'Talleres Ruiz S.L.',
    senderName: 'Marta Ruiz',
    brandName: 'Nubimio',
  };
  const aviso = {
    email: 'ana.perez@talleresruiz.es',
    domain: 'talleresruiz.es',
    contrasenas: [
      { nombre: 'iPhone de Ana', creadaEn: Date.UTC(2026, 2, 3, 10) },
      { nombre: 'Outlook del portátil', creadaEn: Date.UTC(2026, 5, 18, 10) },
    ],
    urlMiBuzon: 'https://panel.ejemplo.test/mi-buzon',
  };

  const correos = {
    configuracion: componerCorreoConfiguracion(configuracion),
    'configuracion-sin-contrasena': componerCorreoConfiguracion({ ...configuracion, hasPassword: false, senderName: null }),
    // Marca blanca sin logotipo propio: el nombre del servicio en texto.
    'configuracion-marca-blanca': componerCorreoConfiguracion({ ...configuracion, brandName: 'Acme Hosting' }),
    restablecer: componerCorreoRestablecimiento({
      email: 'marta@talleresruiz.es',
      name: 'Marta Ruiz',
      url: 'https://panel.ejemplo.test/restablecer/Qw8rT5yU1iOp',
      expiresAt: caduca,
      clientName: 'Talleres Ruiz S.L.',
      brandName: 'Nubimio',
    }),
    'aviso-contrasenas': componerAvisoInvalidadas(aviso),
    'aviso-contrasenas-sin-panel': componerAvisoInvalidadas({ ...aviso, urlMiBuzon: '' }),
  };

  fs.mkdirSync(salida, { recursive: true });
  for (const [tipo, correo] of Object.entries(correos)) {
    fs.writeFileSync(path.join(salida, `${tipo}.html`), htmlConLogoEnLinea(correo));
    fs.writeFileSync(path.join(salida, `${tipo}.txt`), `Asunto: ${correo.subject}\n\n${correo.text}`);
  }
  console.log(`${Object.keys(correos).length} correos en ${path.resolve(salida)}`);
}

void main();
