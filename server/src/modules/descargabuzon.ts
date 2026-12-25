import { finished, Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hashToken, newSessionToken } from '../core/crypto';
import { db, now } from '../core/db';
import { badRequest, conflict, notFound, tooMany } from '../core/errors';
import { mensajeEnMbox } from '../core/mbox';
import { crearZip, nombreSeguro, sinRepetir, type EntradaZip } from '../core/zip';
import { lectorDeDemostracion, LectorJmap, type CarpetaBuzon, type LectorBuzon } from '../engine/lectorbuzon';
import { crearTemporal, retirarTemporales } from './apppasswords';
import { loginParaMotor } from './direcciones';
import { exigirSinMantenimiento, mantenimientoActivo } from './mantenimiento';
import { auditTitular, comprobarContrasenaPrincipal, crearLimitador, sesionBuzon } from './portal';
import { getEngineSettings } from './settings';

/**
 * «Descargar mi correo», en «Mi buzón»: un ZIP con un fichero MBOX por carpeta,
 * para quien se lleva su correo a otro servicio (docs/SEGURIDAD.md, 12 quater).
 *
 * No se guarda en ningún sitio: se genera mientras se descarga, al ritmo de
 * quien lo recibe. El buzón se lee con una contraseña de aplicación temporal,
 * que se revoca al acabar, por la vía que sea.
 *
 * Son dos pasos. El primero comprueba la contraseña del titular y deja todo
 * listo, así que un error se puede mostrar en la página; el segundo es un
 * formulario que el navegador descarga como cualquier fichero, sin juntarlo
 * antes en memoria. Los une un código de un solo uso, atado a la sesión.
 */

/** Las pruebas acortan los tiempos. */
export const LIMITES = {
  /** En todo el servidor: cada una lee del motor sin parar. */
  aLaVez: 2,
  alDia: 5,
  /** Para usar el código tras escribir la contraseña. */
  esperaInicioMs: 60_000,
  duracionMs: 4 * 3_600_000,
  /** Sin que el navegador reciba nada. */
  sinAvanceMs: 3 * 60_000,
  revisionMs: 5_000,
  /** De cada MBOX: el ZIP exige menos de 4 GB por fichero. */
  bytesPorFichero: 2 * 1024 ** 3,
};

interface Descarga {
  mailboxId: string;
  sesion: string;
  codigo: string | null;
  corte: AbortController;
  lector: LectorBuzon | null;
  carpetas: CarpetaBuzon[];
  mensajes: number;
  /** Los que ya no estaban en el buzón al ir a leerlos. */
  omitidos: number;
  /** Se ha generado entero, incluido el índice del ZIP. */
  generada: boolean;
  caducidad: NodeJS.Timeout | null;
}

/** Una por buzón, desde que se acepta la contraseña hasta que se revoca la temporal. */
const activas = new Map<string, Descarga>();

/** Elimina las contraseñas temporales sin descarga en marcha. El vigilante la llama por si el panel se reinició a mitad. */
export function retirarClavesDeDescarga(): Promise<void> {
  return retirarTemporales('descarga', (mailboxId) => activas.has(mailboxId));
}

async function soltar(d: Descarga): Promise<void> {
  if (activas.get(d.mailboxId) !== d) return;
  if (d.caducidad) clearTimeout(d.caducidad);
  d.corte.abort();
  activas.delete(d.mailboxId);
  await retirarClavesDeDescarga();
}

/** Cómo se abre el buzón; las pruebas ponen el suyo. */
export const fuente = {
  async abrir(usuario: string, clave: string, senal: AbortSignal): Promise<LectorBuzon> {
    const motor = getEngineSettings();
    if (!motor || motor.kind === 'demo') return lectorDeDemostracion;
    const lector = new LectorJmap(motor.url, usuario, clave, senal);
    await lector.iniciar();
    return lector;
  },
};

async function preparar(mailboxId: string, sesion: string): Promise<{ codigo: string; mensajes: number }> {
  if (activas.has(mailboxId)) {
    throw conflict('Ya hay una descarga de este buzón en marcha. Espera a que termine.', 'descarga_en_curso');
  }
  if (activas.size >= LIMITES.aLaVez) {
    throw tooMany('Hay otras descargas en marcha. Vuelve a intentarlo dentro de unos minutos.', 'descarga_ocupada');
  }
  const d: Descarga = {
    mailboxId,
    sesion,
    codigo: null,
    corte: new AbortController(),
    lector: null,
    carpetas: [],
    mensajes: 0,
    omitidos: 0,
    generada: false,
    caducidad: null,
  };
  activas.set(mailboxId, d);
  try {
    const usuario = loginParaMotor(mailboxId);
    const temporal = await crearTemporal(mailboxId, 'descarga');
    d.lector = await fuente.abrir(usuario, temporal, d.corte.signal);
    d.carpetas = (await d.lector.carpetas()).filter((c) => c.mensajes > 0);
  } catch (err) {
    await soltar(d);
    throw err;
  }
  const codigo = newSessionToken();
  d.codigo = codigo.hash;
  d.caducidad = setTimeout(() => void soltar(d), LIMITES.esperaInicioMs);
  d.caducidad.unref();
  return { codigo: codigo.token, mensajes: d.carpetas.reduce((n, c) => n + c.mensajes, 0) };
}

const LEEME = `Copia de tu correo

Cada fichero .mbox es una carpeta de tu buzón. Puedes abrirlos con Thunderbird
(con un complemento de importación), con Apple Mail (Archivo, Importar buzones)
o entregarlos a tu nuevo proveedor.

Esta copia contiene todos tus mensajes sin cifrar. Guárdala en un lugar seguro.

Mensajes de cada fichero:
`;

const cifras = (mensajes: number, omitidos: number) =>
  omitidos === 0 ? `${mensajes}` : `${mensajes} (y ${omitidos} que ya no ${omitidos === 1 ? 'estaba' : 'estaban'} en el buzón al leerlos)`;

async function* ficheros(d: Descarga): AsyncGenerator<EntradaZip> {
  const libre = sinRepetir();
  const recuento: string[] = [];
  for (const carpeta of d.carpetas) {
    const nombre = carpeta.ruta.map((parte) => nombreSeguro(parte)).join(' - ').slice(0, 160).trim();
    const mensajes = d.lector!.mensajes(carpeta.id)[Symbol.asyncIterator]();
    try {
      for (let parte = 1, quedan = true; quedan; parte++) {
        const fichero = `${libre(parte === 1 ? nombre : `${nombre} (parte ${parte})`)}.mbox`;
        const antes = { mensajes: d.mensajes, omitidos: d.omitidos };
        const datos = async function* (): AsyncGenerator<Buffer> {
          for (let bytes = 0; bytes < LIMITES.bytesPorFichero; ) {
            const siguiente = await mensajes.next();
            if (siguiente.done) {
              quedan = false;
              return;
            }
            if (!siguiente.value) {
              d.omitidos += 1;
              continue;
            }
            for await (const trozo of mensajeEnMbox(siguiente.value.estado, siguiente.value.datos)) {
              bytes += trozo.length;
              yield trozo;
            }
            d.mensajes += 1;
          }
        };
        yield { nombre: fichero, datos: datos() };
        recuento.push(`${fichero}: ${cifras(d.mensajes - antes.mensajes, d.omitidos - antes.omitidos)}`);
      }
    } finally {
      await mensajes.return?.();
    }
  }
  // El último: si falta, la descarga no está completa.
  const texto = `${LEEME}${recuento.join('\n')}\n\nTotal: ${cifras(d.mensajes, d.omitidos)}\n`;
  yield { nombre: 'LEEME.txt', datos: Readable.from([Buffer.from(texto.replace(/\n/g, '\r\n'))]) };
}

/** Corta la descarga si deja de poder hacerse: sesión cerrada, buzón suspendido, motor en mantenimiento, sin avance o demasiado larga. */
function vigilar(req: FastifyRequest, d: Descarga, zip: Readable, avance: () => number): NodeJS.Timeout {
  const inicio = now();
  const reloj = setInterval(() => {
    let sigue = !mantenimientoActivo() && now() - inicio < LIMITES.duracionMs && now() - avance() < LIMITES.sinAvanceMs;
    try {
      sigue &&= sesionBuzon(req).titular.id === d.mailboxId;
    } catch {
      sigue = false;
    }
    if (sigue) return;
    clearInterval(reloj);
    d.corte.abort();
    zip.destroy(new Error('Descarga detenida.'));
  }, LIMITES.revisionMs);
  reloj.unref();
  return reloj;
}

const pedirSchema = z.object({
  password: z.string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Introduce tu contraseña.' : undefined) : undefined }).min(1, 'Introduce tu contraseña.').max(256),
});
const ficheroSchema = z.object({ codigo: z.string().min(1).max(200) });

interface UltimaDescarga {
  at: number;
  messages: number;
  skipped: number;
  complete: boolean;
}

function ultimaDescarga(clientId: string, mailboxId: string): UltimaDescarga | null {
  const fila = db
    .prepare(
      `SELECT detail, created_at FROM audit_log
       WHERE action = 'portal.correo_descargado' AND client_id = ? AND json_extract(detail, '$.mailboxId') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(clientId, mailboxId) as { detail: string; created_at: number } | undefined;
  if (!fila) return null;
  const { mensajes, omitidos, completa } = JSON.parse(fila.detail) as { mensajes: number; omitidos: number; completa: boolean };
  return { at: fila.created_at, messages: mensajes, skipped: omitidos, complete: completa };
}

export function registerDescargaBuzonRoutes(app: FastifyInstance): void {
  const alDia = crearLimitador(LIMITES.alDia, 24 * 3_600_000);

  app.get('/api/portal/descarga', async (req, reply) => {
    const { titular } = sesionBuzon(req);
    reply.header('Cache-Control', 'no-store');
    return { enCurso: activas.has(titular.id), ultima: ultimaDescarga(titular.clientId, titular.id) };
  });

  app.post('/api/portal/descarga', async (req, reply) => {
    const { titular, tokenHash } = sesionBuzon(req);
    const { password } = pedirSchema.parse(req.body ?? {});
    exigirSinMantenimiento();
    // La sesión sola no basta: quien encuentre un navegador abierto no se
    // lleva el buzón entero. Los fallos cuentan en el límite del acceso.
    await comprobarContrasenaPrincipal(titular, password, req.ip || '', () =>
      badRequest('La contraseña no es correcta.', 'bad_current_password'),
    );
    if (!alDia(titular.id)) {
      throw tooMany(`Solo se admiten ${LIMITES.alDia} descargas al día. Vuelve a intentarlo mañana.`, 'descarga_limite');
    }
    reply.header('Cache-Control', 'no-store');
    return preparar(titular.id, tokenHash);
  });

  // Ámbito propio: es la única ruta de «Mi buzón» que recibe un formulario.
  void app.register(async (ambito) => {
    ambito.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 1024 },
      (_req, cuerpo, hecho) => hecho(null, Object.fromEntries(new URLSearchParams(String(cuerpo)))),
    );
    ambito.post('/api/portal/descarga/fichero', async (req, reply) => {
      const { titular, tokenHash } = sesionBuzon(req);
      const { codigo } = ficheroSchema.parse(req.body ?? {});
      const d = activas.get(titular.id);
      if (!d?.codigo || d.codigo !== hashToken(codigo) || d.sesion !== tokenHash) {
        throw notFound('Esta descarga ya no está disponible. Solicítala de nuevo en «Mi buzón».', 'descarga_no_encontrada');
      }
      d.codigo = null;
      if (d.caducidad) clearTimeout(d.caducidad);

      let avance = now();
      const zip = Readable.from(
        (async function* () {
          for await (const trozo of crearZip(ficheros(d))) {
            avance = now();
            yield trozo;
          }
          d.generada = true;
        })(),
        { objectMode: false },
      );
      const reloj = vigilar(req, d, zip, () => avance);
      finished(reply.raw, (err) => {
        clearInterval(reloj);
        zip.destroy();
        auditTitular(req, titular.clientId, 'portal.correo_descargado', {
          email: titular.email,
          mailboxId: titular.id,
          mensajes: d.mensajes,
          omitidos: d.omitidos,
          completa: d.generada && !err,
        });
        void soltar(d);
      });
      const dia = new Date().toISOString().slice(0, 10);
      reply
        .header('Cache-Control', 'no-store')
        .header('Content-Type', 'application/zip')
        .header('Content-Disposition', `attachment; filename="correo-${titular.email.replace(/[^a-z0-9.-]+/gi, '-')}-${dia}.zip"`);
      return reply.send(zip);
    });
  });
}

