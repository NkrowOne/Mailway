import type { Alert } from './api';

/** La pantalla donde se arregla un aviso y el texto de su botón. */
interface Destino {
  to: string;
  texto: string;
}

const AJUSTES: Destino = { to: '/ajustes', texto: 'Abrir Ajustes' };
const SERVIDOR_DE_CORREO: Destino = { to: '/ajustes/servidor-de-correo', texto: 'Abrir Servidor de correo' };
const CORREO_WEB: Destino = { to: '/ajustes/correo-web', texto: 'Abrir Correo web' };
const ENTREGABILIDAD: Destino = { to: '/entregabilidad', texto: 'Abrir Entregabilidad' };
const CONEXIONES: Destino = { to: '/conexiones', texto: 'Abrir Conexiones' };
const BUZONES: Destino = { to: '/buzones', texto: 'Abrir Buzones' };

/** Por el tipo del aviso (el `type` de fireAlert en el servidor). null: se arregla en el servidor, sin pantalla. */
export const DESTINOS: Record<string, Destino | null> = {
  engine_down: SERVIDOR_DE_CORREO,
  engine_tls: SERVIDOR_DE_CORREO,
  engine_hostname: SERVIDOR_DE_CORREO,
  engine_antispam: SERVIDOR_DE_CORREO,
  engine_send_limit: SERVIDOR_DE_CORREO,
  engine_auto_bans: SERVIDOR_DE_CORREO,
  // El CORS se abre con los ajustes recomendados, que están en esa pestaña.
  bulwark_cors: SERVIDOR_DE_CORREO,
  borrado_real: null,
  bulwark_marca: CORREO_WEB,
  bulwark_salud: CORREO_WEB,
  roundcube_traspaso: CORREO_WEB,
  webmail_down: CORREO_WEB,
  traffic_log: { to: '/ajustes/datos-de-trafico', texto: 'Abrir Datos de tráfico' },
  public_ip_mismatch: AJUSTES,
  instance_env_mismatch: AJUSTES,
  dnsbl_listed: ENTREGABILIDAD,
  queue_backed_up: ENTREGABILIDAD,
  queue_stale: ENTREGABILIDAD,
  smtp_port_blocked: ENTREGABILIDAD,
  token_expired: CONEXIONES,
  token_expiring: CONEXIONES,
  bulwark_alta: { to: '/clientes', texto: 'Abrir Clientes' },
  engine_recepcion: { to: '/dominios', texto: 'Abrir Dominios' },
  engine_suspension: SERVIDOR_DE_CORREO,
  engine_app_passwords_invalidated: BUZONES,
  engine_password_copy_missing: BUZONES,
  send_redirected: { to: '/api-envio', texto: 'Abrir API de envío' },
};

/** Los avisos de un cliente, en la pestaña de su ficha. */
export const EN_LA_FICHA: Record<string, Destino> = {
  domain_dns_broken: { to: 'dominios', texto: 'Abrir los dominios del cliente' },
  cambio_dominio: { to: 'dominios', texto: 'Abrir los dominios del cliente' },
  whitelabel_broken: { to: 'marca-blanca', texto: 'Abrir el correo web del cliente' },
  whitelabel_stuck: { to: 'marca-blanca', texto: 'Abrir el correo web del cliente' },
  roundcube_traspaso: { to: 'marca-blanca', texto: 'Abrir el correo web del cliente' },
  buzon_usuario: { to: 'buzones', texto: 'Abrir los buzones del cliente' },
  send_failing: { to: 'api-envio', texto: 'Abrir la API de envío del cliente' },
  form_failing: { to: 'formularios', texto: 'Abrir los formularios del cliente' },
};

/**
 * A dónde lleva el botón de un aviso, o null si no tiene pantalla (también los de `mailway update` y
 * los reinicios, que explican qué hacer en el servidor).
 */
export function destinoDeAviso({ type, clientId }: Pick<Alert, 'type' | 'clientId'>): Destino | null {
  const ficha = EN_LA_FICHA[type];
  if (clientId && ficha) return { ...ficha, to: `/clientes/${encodeURIComponent(clientId)}/${ficha.to}` };
  return DESTINOS[type] ?? null;
}
