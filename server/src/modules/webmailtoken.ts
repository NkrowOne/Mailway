import { config } from '../config';
import { mismoSecreto } from '../core/crypto';

/**
 * Secreto compartido entre Roundcube y el panel (cabecera X-Mailway-Token).
 * Lo usan las rutas /api/webmail/* del portal y las de las llaves de acceso.
 */
export function tokenWebmailValido(recibido: unknown): boolean {
  return mismoSecreto(recibido, config.webmailToken);
}
