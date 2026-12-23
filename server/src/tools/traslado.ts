/**
 * Cuántos traslados de correo hay abiertos, desde la terminal del servidor.
 *
 *   docker exec -u node <panel> node server/dist/tools/traslado.js
 *
 * Lo pregunta el instalador en «mailway traslado status» y antes de «mailway
 * traslado off»: al desactivarlo se cierran, y quien lo haya pedido se quedaría
 * a medias sin que nadie se lo diga.
 *
 * Imprime UNA línea JSON con cifras y nada más: ni direcciones, ni servidores.
 */
// Antes que cualquier otro módulo: deja de ser root antes de abrir la base.
import './usuario-del-panel';
import { contarTrasladosAbiertos } from '../modules/traslado';

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify({ ok: true, ...contarTrasladosAbiertos() })}\n`);
  } catch (err) {
    process.stderr.write(`${(err as Error)?.message || String(err)}\n`);
    process.stdout.write('{"ok":false}\n');
    process.exitCode = 1;
  }
}
