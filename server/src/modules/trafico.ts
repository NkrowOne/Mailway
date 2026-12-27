import crypto from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { decryptSecret, encryptSecret } from '../core/crypto';
import { now } from '../core/db';
import { dbTrafico as db } from '../core/dbtrafico';
import { badRequest } from '../core/errors';
import { withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import { ultimaSerieDelMotor } from '../engine/apiconocida';
import { RUTA_AVISO_TRAFICO, type TrafficHookResult } from '../engine/trafico';
import { fireAlert, resolveAlert } from './alerts';
import { audit } from './audit';
import { requireAdminSession } from './auth';
import { mantenimientoActivo } from './mantenimiento';
import { haceMeses } from './plazos';
import { getJsonSetting, getSetting, setJsonSetting, setSetting } from './settings';

/**
 * Datos de tráfico del correo (Ley 25/2007; criterio de Legal en
 * `docs/legal/telecomunicaciones.md` del repositorio de Nubimio).
 *
 * Qué se guarda: usuario del buzón, IP y horas de cada conexión, y remitente,
 * destinatarios, IP y hora de cada envío. Nunca el asunto ni el contenido: el
 * motor ni siquiera los manda (engine/trafico.ts).
 *
 * Cómo llega: el motor avisa a `POST /api/motor/trafico`, firmado, y repite un
 * día entero lo que no se le confirma. No depende del registro del contenedor,
 * que rota y se recorta a los 90 días.
 *
 * Cuánto: 12 meses y se borra. Dar de baja un buzón o un cliente no lo borra
 * antes. Quién lo ve: solo la administración con su sesión del panel (ni un
 * token de gestión ni una sesión delegada), con la referencia de la
 * autorización judicial, y queda apuntado. Ninguna ruta de integraciones lo
 * expone: Skyway nunca lo recibe.
 */

const MESES = 12;
/** Constancia de lo entregado: lo que puede prescribir una reclamación por ello. */
const MESES_ENTREGAS = 60;
/**
 * Los programas de correo abren y cierran conexiones sin parar (Roundcube, una
 * por clic). Las del mismo usuario, IP y protocolo con menos de esto entre una
 * y otra son una sola fila, con su primera y su última hora.
 */
const PAUSA_MS = 15 * 60_000;
const DIA_MS = 86_400_000;
/**
 * Ninguna fila dura más de esto (Legal): un móvil que consulta cada 10 minutos
 * dejaría una sola durante meses, sin la fecha real de cada conexión y con su
 * primera hora guardada más de 12 meses, porque la purga mira `fin`.
 */
const FILA_MAX_MS = DIA_MS;
/** Una conexión que el motor nunca cerró (se cayó) deja de esperarse. */
const ABIERTA_MAX_MS = 30 * DIA_MS;
/** El motor repite durante un día: con dos basta para reconocer una repetición. */
const VISTOS_MS = 2 * DIA_MS;
/** Más filas en una entrega piden acotar las fechas. */
const MAX_FILAS = 50_000;

const CLAVE_ESTADO = 'trafico.aviso';
const CLAVE_SECRETO = 'trafico.firma';
const CLAVE_ULTIMO = 'trafico.ultimo_suceso';
const CLAVE_ESPERADO = 'trafico.esperado_desde';
const CLAVE_PURGA = 'trafico.ultima_purga';
const ALERTA = 'traffic_log';

/* -------------------------------- Anotar --------------------------------- */

const sqlUltimaConexion = db.prepare(
  `SELECT id FROM conexiones WHERE usuario = ? AND ip = ? AND protocolo = ? AND fin >= ? AND inicio <= ? AND inicio >= ? AND fin <= ?
   ORDER BY fin DESC LIMIT 1`,
);
const sqlSigueConexion = db.prepare('UPDATE conexiones SET fin = MAX(fin, ?), inicio = MIN(inicio, ?), veces = veces + 1 WHERE id = ?');
const sqlNuevaConexion = db.prepare('INSERT INTO conexiones (usuario, ip, protocolo, inicio, fin) VALUES (?, ?, ?, ?, ?)');

/** Anota una conexión de un usuario ya comprobado. Devuelve su fila. */
export function anotarConexion(usuario: string, ip: string, protocolo: string, cuando = now()): number {
  const quien = usuario.trim().toLowerCase();
  const previa = sqlUltimaConexion.get(
    quien, ip, protocolo, cuando - PAUSA_MS, cuando + PAUSA_MS, cuando - FILA_MAX_MS, cuando + FILA_MAX_MS,
  ) as { id: number } | undefined;
  if (previa) {
    sqlSigueConexion.run(cuando, cuando, previa.id);
    return previa.id;
  }
  return Number(sqlNuevaConexion.run(quien, ip, protocolo, cuando, cuando).lastInsertRowid);
}

const sqlConexion = db.prepare('SELECT usuario, ip, protocolo, inicio FROM conexiones WHERE id = ?');
const sqlSegmento = db.prepare('SELECT id FROM conexiones WHERE usuario = ? AND ip = ? AND protocolo = ? AND inicio = ? AND fin >= ?');
const sqlNuevoSegmento = db.prepare('INSERT INTO conexiones (usuario, ip, protocolo, inicio, fin, veces) VALUES (?, ?, ?, ?, ?, 0)');

/**
 * Cierra una conexión. Si estuvo abierta más de un día (un programa conectado
 * toda la semana), cada día es una fila: las que siguen llevan `veces` a 0,
 * porque no son una conexión nueva.
 */
function cerrarConexion(id: number, cuando: number): void {
  const fila = sqlConexion.get(id) as { usuario: string; ip: string; protocolo: string; inicio: number } | undefined;
  if (!fila) return; // ya purgada
  const { usuario, ip, protocolo } = fila;
  let { inicio } = fila;
  let actual = id;
  while (cuando - inicio > FILA_MAX_MS) {
    const corte = inicio + FILA_MAX_MS;
    sqlFin.run(corte, actual);
    // Varias conexiones de la misma fila que se cierran después comparten los días que siguen.
    const segmento = sqlSegmento.get(usuario, ip, protocolo, corte, corte) as { id: number } | undefined;
    actual = segmento?.id ?? Number(sqlNuevoSegmento.run(usuario, ip, protocolo, corte, corte).lastInsertRowid);
    inicio = corte;
  }
  sqlFin.run(cuando, actual);
}

const POR_PUERTO: Record<number, string> = {
  25: 'smtp', 465: 'smtp', 587: 'smtp', 143: 'imap', 993: 'imap', 110: 'pop3', 995: 'pop3', 4190: 'sieve',
};

const sucesoSchema = z.object({
  id: z.string().min(1).max(64),
  createdAt: z.string().max(40),
  type: z.string().max(80),
  data: z
    .object({
      spanId: z.string().max(32).optional(),
      queueId: z.string().max(32).optional(),
      accountName: z.string().max(320).optional(),
      from: z.string().max(320).optional(),
      to: z.array(z.string().max(320)).max(10_000).optional(),
      remoteIp: z.string().max(64).optional(),
      localPort: z.number().optional(),
    })
    .default({}),
});
type Suceso = z.infer<typeof sucesoSchema>;

const sqlVisto = db.prepare('INSERT OR IGNORE INTO vistos (id, fecha) VALUES (?, ?)');
const sqlAbrir = db.prepare('INSERT OR REPLACE INTO abiertas (conexion_motor, conexion_id, usuario, desde) VALUES (?, ?, ?, ?)');
const sqlAbierta = db.prepare('SELECT conexion_id, usuario FROM abiertas WHERE conexion_motor = ?');
const sqlCerrar = db.prepare('DELETE FROM abiertas WHERE conexion_motor = ?');
const sqlFin = db.prepare('UPDATE conexiones SET fin = MAX(fin, ?) WHERE id = ?');
const sqlEnvio = db.prepare(
  'INSERT OR IGNORE INTO envios (id, usuario, remitente, destinatarios, ip, fecha) VALUES (?, ?, ?, ?, ?, ?)',
);

function anotarSuceso(s: Suceso, recibido: number): void {
  // Un reloj del motor adelantado no debe alargar el plazo.
  const cuando = Math.min(Date.parse(s.createdAt) || recibido, recibido);
  const { spanId, remoteIp = '' } = s.data;
  if (sqlVisto.run(`${s.type}:${s.id}:${spanId ?? ''}`, recibido).changes === 0) return;

  if (s.type === 'auth.success') {
    const usuario = s.data.accountName ?? '';
    // El administrador del motor («admin», sin dominio) es el propio panel.
    if (!usuario.includes('@')) return;
    const protocolo = POR_PUERTO[s.data.localPort ?? 0] ?? 'web';
    const fila = anotarConexion(usuario, remoteIp, protocolo, cuando);
    // La web no avisa de sus desconexiones: su fin es la última actividad.
    if (spanId && protocolo !== 'web') sqlAbrir.run(spanId, fila, usuario.toLowerCase(), cuando);
    return;
  }
  const abierta = spanId ? (sqlAbierta.get(spanId) as { conexion_id: number; usuario: string } | undefined) : undefined;
  if (s.type === 'queue.authenticated-message-queued') {
    const remitente = (s.data.from ?? '').toLowerCase();
    const destinatarios = (s.data.to ?? []).map((d) => d.toLowerCase());
    sqlEnvio.run(
      s.data.queueId ? `${s.data.queueId}:${cuando}` : `${s.id}:${spanId ?? ''}`,
      abierta?.usuario ?? remitente,
      remitente,
      JSON.stringify(destinatarios),
      remoteIp,
      cuando,
    );
    return;
  }
  if (s.type.endsWith('.connection-end') && abierta) {
    cerrarConexion(abierta.conexion_id, cuando);
    sqlCerrar.run(spanId);
  }
}

/**
 * Los identificadores del motor son enteros de 64 bits y `JSON.parse` los
 * redondea: dos conexiones podrían confundirse. Se leen como texto. Dentro de
 * una cadena las comillas van escapadas, así que ahí la expresión no coincide.
 */
function leerAviso(cuerpo: string): unknown {
  return JSON.parse(cuerpo.replace(/"(spanId|queueId)":(\d+)/g, '"$1":"$2"'));
}

/** Anota los sucesos de un aviso ya comprobado, todos o ninguno. */
export function anotarAviso(cuerpo: string, recibido = now()): number {
  const aviso = z.object({ events: z.array(z.unknown()).max(20_000) }).parse(leerAviso(cuerpo));
  let anotados = 0;
  db.transaction(() => {
    for (const crudo of aviso.events) {
      // Uno que no se entienda no hace que el motor repita los demás sin fin.
      const suceso = sucesoSchema.safeParse(crudo);
      if (!suceso.success) continue;
      anotarSuceso(suceso.data, recibido);
      anotados += 1;
    }
  })();
  if (anotados > 0) setSetting(CLAVE_ULTIMO, String(recibido));
  return anotados;
}

/**
 * El panel sabe que un buzón acaba de usar el motor (correo web, API): si el
 * motor no lo cuenta, el registro no funciona (ver `vigilarTrafico`).
 */
export function anotarUsoConocido(usuario: string, ip: string | undefined, protocolo: 'webmail' | 'api'): void {
  try {
    // El motor ve la IP interna del correo web o del panel: la de la persona, aquí.
    if (ip && isIP(ip)) anotarConexion(usuario, ip, protocolo);
    const ultimo = Number(getSetting(CLAVE_ULTIMO) ?? 0);
    const esperado = Number(getSetting(CLAVE_ESPERADO) ?? 0);
    if (esperado <= ultimo) setSetting(CLAVE_ESPERADO, String(now()));
  } catch {
    // Nunca impide enviar ni acceder: lo que falle aquí lo dirá el vigilante.
  }
}

/* --------------------------------- Purga ---------------------------------- */

export function purgarTrafico(ahora = now()): { conexiones: number; envios: number } {
  const corte = haceMeses(ahora, MESES).getTime();
  const borrar = (tabla: string, columna: string, antes: number) =>
    db.prepare(`DELETE FROM ${tabla} WHERE ${columna} < ?`).run(antes).changes;
  return db.transaction(() => {
    borrar('vistos', 'fecha', ahora - VISTOS_MS);
    borrar('abiertas', 'desde', ahora - ABIERTA_MAX_MS);
    borrar('entregas', 'fecha', haceMeses(ahora, MESES_ENTREGAS).getTime());
    return { conexiones: borrar('conexiones', 'fin', corte), envios: borrar('envios', 'fecha', corte) };
  })();
}

/* ---------------------------- Aviso en el motor ---------------------------- */

interface EstadoAviso {
  comprobadoEn: number;
  /** Motor y dirección para los que quedó puesto; null si no quedó. */
  huella: string | null;
  compatible: boolean;
  errores: string[];
}

export function secretoDeFirma(): string {
  const guardado = getSetting(CLAVE_SECRETO);
  if (guardado) return decryptSecret(guardado);
  const nuevo = crypto.randomBytes(32).toString('hex');
  setSetting(CLAVE_SECRETO, encryptSecret(nuevo));
  return nuevo;
}

const urlDeAviso = () => {
  const base = config.traefik.panelBackend.replace(/\/+$/, '');
  return base ? base + RUTA_AVISO_TRAFICO : '';
};
const huella = (url: string) => JSON.stringify([ultimaSerieDelMotor(), url]);

export function avisoAlDia(): boolean {
  const estado = getJsonSetting<EstadoAviso>(CLAVE_ESTADO);
  return Boolean(estado && estado.errores.length === 0 && estado.huella === huella(urlDeAviso()));
}

function alertar(detalle: string): void {
  fireAlert({
    severity: 'critical',
    type: 'traffic_log',
    dedupeKey: ALERTA,
    title: 'No se están guardando los datos de tráfico del correo',
    message: `La ley obliga a conservar 12 meses quién se conecta y quién envía, sin el contenido. ${detalle}`,
    remedy:
      'El motor guarda un día los avisos que no puede entregar. Comprueba que llega al panel por la red interna (MAILWAY_PANEL_BACKEND_URL) y revisa su registro; Mailway lo reintenta automáticamente.',
  });
}

/** Deja puesto el aviso en el motor. null si no hay motor o está en mantenimiento. */
export async function aplicarAvisoTrafico(): Promise<TrafficHookResult | null> {
  if (!engineConfigured() || mantenimientoActivo()) return null;
  return withLock('motor:trafico', async () => {
    const url = urlDeAviso();
    const guardar = (e: Omit<EstadoAviso, 'comprobadoEn'>) => setJsonSetting(CLAVE_ESTADO, { comprobadoEn: now(), ...e } satisfies EstadoAviso);
    if (!url) {
      const error = 'Falta MAILWAY_PANEL_BACKEND_URL, la dirección a la que el motor envía estos datos.';
      guardar({ huella: null, compatible: true, errores: [error] });
      alertar(error);
      return { supported: true, changed: false, errors: [error] };
    }
    try {
      // Si la vez anterior no quedó bien (o es otro motor), se escribe entero:
      // la clave de la firma no se puede leer para compararla.
      const res = await getEngine().applyTrafficHook({ url, secret: secretoDeFirma(), force: !avisoAlDia() });
      const bien = res.errors.length === 0;
      guardar({ huella: bien ? huella(url) : null, compatible: res.supported, errores: res.errors });
      if (!bien) alertar(`Detalle: ${res.errors.slice(0, 3).join(' · ')}`);
      return res;
    } catch (err) {
      guardar({ huella: null, compatible: true, errores: [err instanceof Error ? err.message : String(err)] });
      throw err;
    }
  });
}

const intento = { aviso: 0 };

/** Para el vigilante: pone el aviso, comprueba que llegan y purga una vez al día. */
export async function vigilarTrafico(ahora = now()): Promise<void> {
  if (ahora - Number(getSetting(CLAVE_PURGA) ?? 0) >= DIA_MS) {
    purgarTrafico(ahora);
    setSetting(CLAVE_PURGA, String(ahora));
  }
  if (!engineConfigured() || mantenimientoActivo()) return;
  if (ahora - intento.aviso >= (avisoAlDia() ? 60 : 2) * 60_000) {
    intento.aviso = ahora;
    await aplicarAvisoTrafico();
  }
  const estado = getJsonSetting<EstadoAviso>(CLAVE_ESTADO);
  if (!avisoAlDia() || !estado?.compatible) return;
  // Un buzón ha usado el motor hace más de 10 minutos y desde entonces no ha
  // llegado ningún aviso: está puesto, pero no llega.
  const esperado = Number(getSetting(CLAVE_ESPERADO) ?? 0);
  const ultimo = Number(getSetting(CLAVE_ULTIMO) ?? 0);
  if (esperado > ultimo && ahora - esperado > 10 * 60_000) alertar('El motor tiene el aviso puesto, pero no llega al panel.');
  else resolveAlert(ALERTA, { notify: true, what: 'datos de tráfico del correo' });
}

/* ---------------------------------- Rutas ---------------------------------- */

/** Un HMAC-SHA256 en base64: 44 caracteres. */
const firmaPosible = (firma: unknown): firma is string => typeof firma === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(firma);

function firmaValida(cuerpo: Buffer, firma: unknown): boolean {
  if (!firmaPosible(firma)) return false;
  const esperada = crypto.createHmac('sha256', secretoDeFirma()).update(cuerpo).digest();
  const recibida = Buffer.from(firma, 'base64');
  return recibida.length === esperada.length && crypto.timingSafeEqual(recibida, esperada);
}

const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
const entregaSchema = z.object({
  usuario: z.string().trim().toLowerCase().email('Indica la dirección completa del buzón.').max(320).optional(),
  ip: z.string().trim().refine((v) => isIP(v) !== 0, 'La IP no es válida.').optional(),
  desde: z.string().regex(DIA_RE, 'Indica la fecha inicial.'),
  hasta: z.string().regex(DIA_RE, 'Indica la fecha final.'),
  autoridad: z.string().trim().min(3, 'Indica la autoridad solicitante.').max(200),
  referencia: z.string().trim().min(3, 'Indica la referencia de la autorización judicial.').max(200),
});

export function registerTraficoRoutes(app: FastifyInstance): void {
  // Antes de atender a nadie: una copia restaurada trae datos que ya se habían
  // borrado, y no pueden volver a estar a la vista ni un día (Legal).
  app.addHook('onReady', async () => {
    purgarTrafico();
  });

  // Ámbito propio: la firma se comprueba sobre los bytes tal como llegan.
  void app.register(async (ambito) => {
    ambito.removeContentTypeParser('application/json');
    // La ruta se alcanza desde internet por el dominio del panel, y el cuerpo
    // puede ser grande: lo que no viene del motor se rechaza antes de leerlo. El
    // motor llama por la red interna; Traefik añade siempre X-Forwarded-For.
    ambito.addHook('onRequest', async (req, reply) => {
      const deFuera = req.headers['x-forwarded-for'] !== undefined;
      if (deFuera || !firmaPosible(req.headers['x-signature'])) {
        // Sin leer el resto: la conexión se cierra.
        return reply
          .status(deFuera ? 404 : 401)
          .header('connection', 'close')
          .send(deFuera ? { error: 'No existe.', code: 'not_found' } : { error: 'La firma no es válida.', code: 'invalid_signature' });
      }
    });
    ambito.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, cuerpo, hecho) => hecho(null, cuerpo));
    ambito.post(RUTA_AVISO_TRAFICO, { bodyLimit: 20 * 1024 * 1024, logLevel: 'warn' }, async (req, reply) => {
      const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!firmaValida(cuerpo, req.headers['x-signature'])) {
        reply.status(401);
        return { error: 'La firma no es válida.', code: 'invalid_signature' };
      }
      return { ok: true, anotados: anotarAviso(cuerpo.toString('utf8')) };
    });
  });

  /** Estado para Ajustes: sin datos de nadie, solo si funciona y qué se ha entregado. */
  app.get('/api/trafico', async (req, reply) => {
    requireAdminSession(req);
    reply.header('Cache-Control', 'no-store');
    const estado = getJsonSetting<EstadoAviso>(CLAVE_ESTADO);
    const cuenta = (tabla: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get() as { n: number }).n;
    return {
      activo: avisoAlDia() && estado?.compatible === true,
      compatible: estado?.compatible ?? true,
      errores: estado?.errores ?? [],
      ultimoSuceso: Number(getSetting(CLAVE_ULTIMO) ?? 0) || null,
      conexiones: cuenta('conexiones'),
      envios: cuenta('envios'),
      meses: MESES,
      entregas: db
        .prepare('SELECT id, fecha, persona, autoridad, referencia, filas FROM entregas ORDER BY id DESC LIMIT 50')
        .all(),
    };
  });

  /**
   * Entrega con autorización judicial (Ley 25/2007, arts. 6 y 7): un buzón o
   * una IP y unas fechas, solo lo imprescindible. Queda apuntada con su
   * referencia. En la actividad general va sin decir de quién: la lee también
   * un token de gestión, y al cliente no se le avisa.
   */
  app.post('/api/trafico/entregas', async (req, reply) => {
    const persona = requireAdminSession(req);
    const body = entregaSchema.parse(req.body ?? {});
    if (Boolean(body.usuario) === Boolean(body.ip)) throw badRequest('Indica un buzón o una IP, solo uno de los dos.');
    const desde = Date.parse(`${body.desde}T00:00:00Z`);
    const hasta = Date.parse(`${body.hasta}T00:00:00Z`) + DIA_MS;
    if (!(desde < hasta)) throw badRequest('Las fechas no son válidas: la final no puede ser anterior a la inicial.');

    const quien = body.usuario ?? body.ip!;
    const [deConexion, deEnvio] = body.usuario ? ['usuario = @quien', '(usuario = @quien OR remitente = @quien)'] : ['ip = @quien', 'ip = @quien'];
    const datos = { quien, desde, hasta, tope: MAX_FILAS + 1 };
    const conexiones = db
      .prepare(`SELECT usuario, ip, protocolo, inicio, fin, veces FROM conexiones WHERE ${deConexion} AND fin >= @desde AND inicio < @hasta ORDER BY inicio LIMIT @tope`)
      .all(datos) as { usuario: string; ip: string; protocolo: string; inicio: number; fin: number; veces: number }[];
    const envios = db
      .prepare(`SELECT usuario, remitente, destinatarios, ip, fecha FROM envios WHERE ${deEnvio} AND fecha >= @desde AND fecha < @hasta ORDER BY fecha LIMIT @tope`)
      .all(datos) as { usuario: string; remitente: string; destinatarios: string; ip: string; fecha: number }[];
    if (conexiones.length + envios.length > MAX_FILAS) {
      throw badRequest('Hay demasiados datos para una sola entrega: acota las fechas.', 'too_many_rows');
    }

    const filas = conexiones.length + envios.length;
    db.prepare('INSERT INTO entregas (fecha, persona, ip, autoridad, referencia, criterio, filas) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      now(),
      persona.email,
      req.ip || '',
      body.autoridad,
      body.referencia,
      JSON.stringify({ usuario: body.usuario, ip: body.ip, desde: body.desde, hasta: body.hasta }),
      filas,
    );
    audit(req, 'traffic.delivered', { rows: filas }, null);

    const iso = (ms: number) => new Date(ms).toISOString();
    reply.header('Cache-Control', 'no-store');
    return {
      generado: iso(now()),
      autoridad: body.autoridad,
      referencia: body.referencia,
      criterio: { usuario: body.usuario ?? null, ip: body.ip ?? null, desde: body.desde, hasta: body.hasta, zona: 'UTC' },
      nota: 'Cada conexión agrupa las del mismo usuario, IP y protocolo con menos de 15 minutos entre una y otra («veces»), hasta 24 horas por fila; con «veces» a 0, sigue abierta la de la fila anterior.',
      conexiones: conexiones.map((c) => ({ ...c, inicio: iso(c.inicio), fin: iso(c.fin) })),
      envios: envios.map((e) => ({ ...e, destinatarios: JSON.parse(e.destinatarios) as string[], fecha: iso(e.fecha) })),
    };
  });
}
