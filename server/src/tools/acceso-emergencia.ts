/**
 * Acceso de emergencia de la administración, desde la terminal del servidor
 * (dentro del contenedor del panel, con `docker exec`; en el servidor, la
 * orden es `mailway acceso <correo>`):
 *
 *   node server/dist/tools/acceso-emergencia.js <correo del administrador>
 *
 * Imprime un enlace de un solo uso, válido diez minutos, que abre una sesión
 * local de dos horas. Es la vía cuando Skyway no responde (la administración
 * accede con su cuenta Nubimio y su contraseña de este panel ya no lo abre) y
 * para lo reservado a la sesión local: tokens de gestión, conexión con el
 * motor. Quien llega aquí ya es root en el servidor: no se le concede nada
 * que no tuviera. Queda anotado en la Actividad, sin el enlace.
 */
// Antes que cualquier otro módulo: deja de ser root antes de abrir la base.
import './usuario-del-panel';
import { HttpError } from '../core/errors';
import { publicBaseUrl } from '../modules/connection';
import { EMERGENCIA_VIDA_MS, emitirAccesoDeEmergencia } from '../modules/cuentanubimio';

const USO = 'Uso: node server/dist/tools/acceso-emergencia.js <correo del administrador>';

/** El enlace de acceso para ese administrador. */
export function enlaceDeEmergencia(correo: string): { url: string; email: string } {
  // Antes de emitirlo: sin la dirección del panel no hay enlace que dar.
  const base = publicBaseUrl();
  if (!base) throw new HttpError(409, 'Falta la URL pública del panel de Mailway (Ajustes).', 'panel_url_missing');
  const { token, email } = emitirAccesoDeEmergencia(correo.trim().toLowerCase());
  return { url: `${base}/acceso/${token}`, email };
}

function main(): number {
  const [correo, ...resto] = process.argv.slice(2);
  if (!correo || correo.startsWith('-') || resto.length > 0) {
    process.stderr.write(`${USO}\n`);
    return 1;
  }
  try {
    const { url, email } = enlaceDeEmergencia(correo);
    process.stdout.write(
      `Acceso de emergencia para ${email}:\n\n  ${url}\n\nSolo sirve una vez y caduca en ${EMERGENCIA_VIDA_MS / 60_000} minutos. No lo compartas.\n`,
    );
    return 0;
  } catch (err) {
    process.stderr.write(
      `${err instanceof HttpError ? err.message : `No se ha podido emitir el acceso: ${(err as Error)?.message || String(err)}`}\n`,
    );
    return 1;
  }
}

if (require.main === module) process.exitCode = main();
