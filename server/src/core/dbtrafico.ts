import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config';

/**
 * Almacén de los datos de tráfico (Ley 25/2007), en su propio fichero y no en
 * `mailway.db`: la ley los quiere separados de lo demás (arts. 8 y 9), y así
 * ninguna consulta, exportación o baja del panel los alcanza por descuido. Vive
 * en la carpeta de datos, que ya va entera en las copias.
 *
 * Solo lo importa `modules/trafico.ts`.
 */
const ruta = path.join(config.dataDir, 'trafico.db');

export const dbTrafico: Database.Database = new Database(ruta);
fs.chmodSync(ruta, 0o600);

dbTrafico.pragma('journal_mode = WAL');
// El motor no repite un aviso confirmado: al confirmarlo tiene que estar en el disco.
dbTrafico.pragma('synchronous = FULL');
dbTrafico.pragma('busy_timeout = 5000');
// Lo borrado al cumplir su plazo se sobrescribe: no queda en páginas libres.
dbTrafico.pragma('secure_delete = ON');

dbTrafico.exec(`
  CREATE TABLE IF NOT EXISTS conexiones (
    id INTEGER PRIMARY KEY,
    usuario TEXT NOT NULL,
    ip TEXT NOT NULL,
    protocolo TEXT NOT NULL,
    inicio INTEGER NOT NULL,
    fin INTEGER NOT NULL,
    veces INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_conexiones_usuario ON conexiones(usuario, fin);
  CREATE INDEX IF NOT EXISTS idx_conexiones_ip ON conexiones(ip, fin);
  CREATE INDEX IF NOT EXISTS idx_conexiones_fin ON conexiones(fin);

  CREATE TABLE IF NOT EXISTS envios (
    id TEXT PRIMARY KEY,
    usuario TEXT NOT NULL,
    remitente TEXT NOT NULL,
    destinatarios TEXT NOT NULL,
    ip TEXT NOT NULL,
    fecha INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_envios_usuario ON envios(usuario, fecha);
  CREATE INDEX IF NOT EXISTS idx_envios_remitente ON envios(remitente, fecha);
  CREATE INDEX IF NOT EXISTS idx_envios_ip ON envios(ip, fecha);
  CREATE INDEX IF NOT EXISTS idx_envios_fecha ON envios(fecha);

  -- Conexiones del motor aún abiertas: dicen de quién es el envío y la
  -- desconexión que llegan después, también si el panel se reinicia entre medias.
  CREATE TABLE IF NOT EXISTS abiertas (
    conexion_motor TEXT PRIMARY KEY,
    conexion_id INTEGER NOT NULL,
    usuario TEXT NOT NULL,
    desde INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_abiertas_desde ON abiertas(desde);

  -- Sucesos ya anotados: el motor repite un aviso si no le llega la respuesta.
  CREATE TABLE IF NOT EXISTS vistos (id TEXT PRIMARY KEY, fecha INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_vistos_fecha ON vistos(fecha);

  -- Quién ha sacado datos, cuándo y con qué autorización.
  CREATE TABLE IF NOT EXISTS entregas (
    id INTEGER PRIMARY KEY,
    fecha INTEGER NOT NULL,
    persona TEXT NOT NULL,
    ip TEXT NOT NULL,
    autoridad TEXT NOT NULL,
    referencia TEXT NOT NULL,
    criterio TEXT NOT NULL,
    filas INTEGER NOT NULL
  );
`);
