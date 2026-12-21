/**
 * Plazos de conservación (RGPD art. 5.1.e; encargo RGPD 3 de Nubimio).
 *
 * Una sola tabla con lo que Mailway guarda con fecha y cuánto tiempo. La
 * purga la hace el vigilante una vez al día. Los plazos los fija Legal
 * (`docs/legal/tratamientos.md` del repositorio de Nubimio):
 *
 * - Registros de actividad y de seguridad (`audit_log`, accesos de un solo
 *   uso): 12 meses, interés legítimo en la seguridad. Con una incidencia
 *   abierta (alerta crítica sin resolver), la actividad no se borra.
 * - Envíos por la API (`messages`: remitente, destinatarios, asunto, fecha y
 *   hora; nunca el cuerpo): 12 meses exactos, contados
 *   por meses del calendario (Ley 25/2007, art. 5). Se entregan solo con
 *   orden judicial: ninguna ruta nueva los expone.
 * - Contadores diarios de la API (`api_usage`): 12 meses.
 *
 * Lo que caduca antes por su cuenta (sesiones, intentos de acceso, enlaces)
 * ya lo limpia su módulo. El correo de los buzones no está aquí: lo decide el
 * cliente (contrato de encargo).
 */
import { db, now } from '../core/db';
import { getSetting, setSetting } from './settings';

export interface Plazo {
  id: string;
  tabla: string;
  /** Columna con la fecha (milisegundos) o, en `api_usage`, el día «AAAA-MM-DD». */
  columna: string;
  tipo: 'ms' | 'dia';
  meses: number;
  motivo: string;
}

export const PLAZOS: readonly Plazo[] = [
  { id: 'actividad', tabla: 'audit_log', columna: 'created_at', tipo: 'ms', meses: 12, motivo: 'Registro de actividad y de seguridad (RGPD art. 6.1.f)' },
  { id: 'trafico_api', tabla: 'messages', columna: 'created_at', tipo: 'ms', meses: 12, motivo: 'Datos de tráfico de los envíos por la API, sin contenido (Ley 25/2007, art. 5)' },
  { id: 'uso_api', tabla: 'api_usage', columna: 'day', tipo: 'dia', meses: 12, motivo: 'Contadores diarios de la API' },
  { id: 'accesos_cliente', tabla: 'sso_accesos', columna: 'created_at', tipo: 'ms', meses: 12, motivo: 'Accesos de un solo uso al panel de un cliente' },
  { id: 'accesos_cuenta', tabla: 'cuenta_accesos', columna: 'created_at', tipo: 'ms', meses: 12, motivo: 'Accesos de un solo uso con la cuenta Nubimio' },
];

/** El mismo instante `meses` meses antes, por el calendario (UTC). El 31 pasa al último día del mes. */
export function haceMeses(ahora: number, meses: number): Date {
  const d = new Date(ahora);
  const dia = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - meses);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dia, ultimo));
  return d;
}

/**
 * Con una alerta crítica abierta (una incidencia en curso), el registro de
 * actividad se conserva desde 30 días antes de que empezara: puede hacer falta
 * para investigarla. Solo afecta a `audit_log`.
 */
const MARGEN_INCIDENCIA_MS = 30 * 86_400_000;

function corteDeActividad(corte: number): number {
  const abierta = db.prepare("SELECT MIN(created_at) AS desde FROM alerts WHERE severity = 'critical' AND resolved_at IS NULL").get() as { desde: number | null };
  return abierta.desde == null ? corte : Math.min(corte, abierta.desde - MARGEN_INCIDENCIA_MS);
}

/**
 * Borra lo que ha pasado su plazo. Devuelve cuántas filas se han borrado de
 * cada uno. Solo toca las tablas del panel: nunca los registros del motor.
 */
export function purgarPlazos(ahora = now()): Record<string, number> {
  const borradas: Record<string, number> = {};
  for (const p of PLAZOS) {
    const corte = haceMeses(ahora, p.meses);
    const ms = p.tabla === 'audit_log' ? corteDeActividad(corte.getTime()) : corte.getTime();
    const valor = p.tipo === 'dia' ? corte.toISOString().slice(0, 10) : ms;
    // Tabla y columna salen de la lista fija de arriba, nunca de una petición.
    borradas[p.id] = db.prepare(`DELETE FROM ${p.tabla} WHERE ${p.columna} < ?`).run(valor).changes;
  }
  return borradas;
}

const CLAVE_ULTIMA = 'plazos.ultima_purga';
const DIA_MS = 86_400_000;

/** Una vez al día como mucho (el vigilante pasa cada pocos minutos). */
export function purgarPlazosSiToca(ahora = now()): Record<string, number> | null {
  const ultima = Number(getSetting(CLAVE_ULTIMA) ?? 0);
  if (Number.isFinite(ultima) && ahora - ultima < DIA_MS) return null;
  const r = purgarPlazos(ahora);
  setSetting(CLAVE_ULTIMA, String(ahora));
  return r;
}
