import http from 'node:http';
import https from 'node:https';
import type { z } from 'zod';
import { config } from '../config';
import { db, now } from '../core/db';
import { HttpError } from '../core/errors';
import { buzonLockKey, withLock } from '../core/locks';
import { getEngine } from '../engine';
import type { EngineSettings } from '../engine/types';
import { fireAlert, resolveAlert } from './alerts';
import { auditSystem } from './audit';
import { datosWebmail, loginParaMotor, resolverBuzon } from './direcciones';
import { mantenimientoActivo } from './mantenimiento';
import { getEngineSettings } from './settings';
import {
  cambiosDeIdentidad,
  claveDeTarjeta,
  fotoDeBlobComoDatos,
  identidadesParaMotor,
  idVisto,
  leerSeguimiento,
  MAX_TARJETAS_CAMBIADAS,
  paginaExportadaSchema,
  parcheDeContacto,
  planIdentidades,
  resumenExportadoSchema,
  tarjetaDeContacto,
  tarjetaDeGrupo,
  uidTraspaso,
  verId,
  type CambiosIdentidad,
  type IdentidadMotor,
  type IdentidadNueva,
  type IdsVistos,
  type ResumenExportado,
  type Seguimiento,
} from './traspasodatos';
import { motorCorreoWebDe } from './webmailmotor';

/*
 * Traspaso de Roundcube a Bulwark.
 *
 * Cuando un cliente pasa a Bulwark, sus buzones pierden lo que solo vivía en
 * la base de Roundcube: la libreta de direcciones, los grupos, las
 * identidades y las firmas. Bulwark los lee del motor por JMAP (ContactCard,
 * Identity), así que se copian ahí, una vez por buzón y en segundo plano:
 *
 * 1. `programarTraspasoRoundcube(clientId)` anota los buzones del cliente
 *    (tabla roundcube_traspasos, migración 025) y despierta al trabajador.
 *    Nunca lanza ni espera: no bloquea la ruta que lo llama.
 * 2. El trabajador, de uno en uno, pide al exportador del webmail
 *    (deploy/roundcube/traspaso, un sitio interno del contenedor de Roundcube
 *    en el puerto 8081 que no publica Traefik) los datos de las filas de
 *    `users` de ESE buzón: su usuario del motor, su dirección y las
 *    anteriores de un cambio de dominio, cada una con el periodo en que fue
 *    suya. Así una fila de otra persona que tuvo la misma dirección (otro
 *    buzón, otro cliente) nunca entra.
 * 3. Escribe en la cuenta del buzón con la administración del motor y el
 *    `accountId` de la cuenta (Stalwart 0.16 permite a su administrador
 *    actuar sobre cualquier cuenta): sin contraseñas del titular ni de
 *    aplicación. Las tarjetas llevan un UID fijo por elemento de Roundcube y
 *    se crean solo si no están: repetirlo no duplica nada.
 *
 * Los fallos del exportador o del motor que afectan a todos (no responde,
 * token distinto, mantenimiento) pausan el trabajo sin gastar intentos de
 * ningún buzón; los de un buzón se reintentan con esperas crecientes y, tras
 * MAX_INTENTOS, quedan como «fallido» con un aviso al cliente.
 *
 * Copia de lo cambiado después. El titular puede seguir usando Roundcube
 * (Roundcube dentro de Bulwark, en /roundcube/ de su webmail) o su cliente volver a él
 * un tiempo. Lo que crea o cambia allí se copia también:
 * - La ruta de acceso del webmail anota en `anterior_at` cuándo entró en
 *   Roundcube un buzón de un cliente con Bulwark (`anotarDisenoAnterior`);
 *   volver de Roundcube lo anota para todos los buzones ya copiados.
 * - Durante 30 días desde el último acceso, el trabajador (lo reanuda el
 *   vigilante) pide al exportador, como mucho una vez por hora y buzón, solo
 *   lo cambiado desde la última copia (`desde`, en el reloj de Roundcube).
 * - Lo nuevo se crea con su UID fijo; lo que ya está en el motor se
 *   sustituye solo si nadie lo ha cambiado allí desde la última escritura
 *   del traspaso (el estado JMAP guardado y sus «changes»); lo que el
 *   titular borró en Bulwark no se vuelve a crear (los ids de
 *   Roundcube solo crecen: `vistos`). Ver `seguimientoSchema`.
 * - Los borrados en Roundcube no se copian, y los grupos solo suman
 *   miembros: Roundcube no deja rastro de un miembro quitado.
 * Sin intentos ni avisos: lo que falla se mira otra vez en una hora.
 */

/* --------------------------------- Ajustes ---------------------------------- */

/** Esperas entre intentos de un mismo buzón. */
const ESPERAS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 3_600_000, 24 * 3_600_000];
const MAX_INTENTOS = 8;
/** Pausas cuando falla algo que afecta a todos (exportador o motor). */
const PAUSAS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
/** Fallos generales seguidos antes de avisar: uno solo puede ser un reinicio. */
const FALLOS_PARA_AVISAR = 3;
/** Espera de un buzón con el usuario del motor cambiando (no gasta intento). */
const ESPERA_USUARIO_CAMBIANDO_MS = 5 * 60_000;
/** Margen alrededor del periodo de cada usuario (relojes y orden de las escrituras). */
const MARGEN_MS = 60_000;
const ESPERA_EXPORTADOR_MS = 30_000;
const ESPERA_MOTOR_MS = 60_000;
/** Respuesta del exportador como mucho (100 firmas de 64 KB caben de sobra). */
const TOPE_RESPUESTA = 24 * 1024 * 1024;
/** Contactos por página y por escritura; bytes por escritura (Stalwart admite 10 MB). */
const POR_PAGINA = 200;
const POR_ESCRITURA = 50;
const BYTES_POR_ESCRITURA = 4 * 1024 * 1024;
/** Hasta 10 usuarios por petición (el tope del exportador). */
const MAX_USUARIOS = 10;
/** Tras el último acceso a Roundcube dentro de Bulwark, días en que se sigue mirando qué cambia en Roundcube. */
const DIAS_DISENO_ANTERIOR = 30;
/** Cada cuánto se mira, como mucho, lo cambiado en Roundcube de un buzón. */
const CADA_INCREMENTAL_MS = 3_600_000;
/** Espera de un buzón cuyo motor ha cambiado mientras se escribía (no gasta nada). */
const ESPERA_ESTADO_MS = 5 * 60_000;

const ALERTA_EXPORTADOR = 'roundcube_traspaso:exportador';
const TIPO_ALERTA = 'roundcube_traspaso';
const alertaCliente = (clientId: string) => `roundcube_traspaso:${clientId}`;

/* --------------------------------- Errores ---------------------------------- */

/** Afecta a todos los buzones: se pausa el trabajo sin gastar intentos. */
class ErrorGeneral extends Error {
  constructor(
    message: string,
    readonly codigo: string,
    readonly avisar: boolean,
  ) {
    super(message);
  }
}

/** Solo de este buzón: gasta un intento. */
class ErrorDelBuzon extends Error {
  constructor(
    message: string,
    readonly codigo: string,
  ) {
    super(message);
  }
}

/** Este buzón tiene que esperar (sin gastar intento). */
class EsperaDelBuzon extends Error {
  constructor(
    message: string,
    readonly ms: number,
  ) {
    super(message);
  }
}

/**
 * Alguien (el titular desde Bulwark o un cliente suyo) ha
 * cambiado los contactos del buzón entre la lectura y la escritura: no se
 * escribe nada encima; se vuelve a mirar más tarde.
 */
export class EstadoCambiado extends EsperaDelBuzon {
  constructor() {
    super('Los contactos del buzón han cambiado mientras se copiaban: se reintentará más tarde.', ESPERA_ESTADO_MS);
  }
}

/* ------------------------------- Exportador --------------------------------- */

interface Ventana {
  usuario: string;
  desde: number;
  hasta: number | null;
}

/**
 * POST al exportador. Siempre con Host «mailway-webmail»: el exportador lo
 * exige (lo que no llega por la red interna con ese nombre no pasa), también
 * cuando la URL es otra (pruebas, un nombre de contenedor distinto).
 */
function pedirExportador(cuerpo: Record<string, unknown>): Promise<unknown> {
  const token = config.webmailToken;
  if (!token) {
    throw new ErrorGeneral(
      'El panel no tiene MAILWAY_WEBMAIL_TOKEN: sin él no puede leer los datos de Roundcube.',
      'sin_token',
      true,
    );
  }
  const base = config.roundcubeTraspasoUrl.replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(`${base}/exportar.php`);
  } catch {
    throw new ErrorGeneral(`MAILWAY_ROUNDCUBE_TRASPASO_URL no es una URL válida (${base}).`, 'exportador_url', true);
  }
  const datos = Buffer.from(JSON.stringify(cuerpo));
  const modulo = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let demasiado = false;
    const req = modulo.request(
      url,
      {
        method: 'POST',
        headers: {
          host: 'mailway-webmail',
          'content-type': 'application/json',
          'content-length': datos.length,
          accept: 'application/json',
          'x-mailway-token': token,
        },
        timeout: ESPERA_EXPORTADOR_MS,
      },
      (res) => {
        const trozos: Buffer[] = [];
        let total = 0;
        res.on('data', (trozo: Buffer) => {
          total += trozo.length;
          if (total > TOPE_RESPUESTA) {
            demasiado = true;
            res.destroy();
            return;
          }
          trozos.push(trozo);
        });
        res.on('error', () => undefined);
        res.on('close', () => {
          if (demasiado) {
            reject(new ErrorDelBuzon('La respuesta del exportador de Roundcube es demasiado grande.', 'exportador_respuesta'));
            return;
          }
          if (!res.complete) {
            reject(new ErrorGeneral('El exportador de Roundcube ha interrumpido la respuesta.', 'exportador_inalcanzable', true));
            return;
          }
          let json: unknown = null;
          try {
            json = JSON.parse(Buffer.concat(trozos).toString('utf8'));
          } catch {
            // Sin JSON: lo dice el estado.
          }
          const codigo = (json as { error?: unknown } | null)?.error;
          const estado = res.statusCode ?? 0;
          if (estado === 200 && json && typeof json === 'object') resolve(json);
          else if (estado === 404 && codigo === 'fila_no_encontrada') {
            // La fila ha cambiado entre el resumen y la página (un traslado de mailway_cuentas).
            reject(new ErrorDelBuzon('La fila de Roundcube del buzón ha cambiado mientras se copiaba.', 'exportador_fila'));
          } else if (estado === 404 || estado === 401 || estado === 403 || estado === 405) {
            reject(errorDeAcceso(estado, typeof codigo === 'string' ? codigo : ''));
          } else {
            reject(new ErrorDelBuzon(`El exportador de Roundcube ha respondido ${estado}${typeof codigo === 'string' ? ` (${codigo})` : ''}.`, 'exportador_error'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`sin respuesta en ${ESPERA_EXPORTADOR_MS / 1000} s`)));
    req.on('error', (err) => {
      if (demasiado) return;
      reject(
        new ErrorGeneral(
          `No se puede conectar con el exportador de Roundcube (${base}): ${err.message}`,
          'exportador_inalcanzable',
          true,
        ),
      );
    });
    req.end(datos);
  });
}

function errorDeAcceso(estado: number, codigo: string): ErrorGeneral {
  if (estado === 401) {
    return new ErrorGeneral(
      'El exportador de Roundcube rechaza el token: MAILWAY_WEBMAIL_TOKEN no es el mismo en el panel y en el webmail.',
      'exportador_token',
      true,
    );
  }
  if (estado === 404) {
    return new ErrorGeneral(
      codigo === 'no_disponible'
        ? 'El webmail no tiene MAILWAY_WEBMAIL_TOKEN: su exportador está desactivado.'
        : 'El webmail no tiene el exportador del traspaso (deploy/roundcube/traspaso): es necesario recrear su contenedor con el compose actual.',
      'exportador_no_disponible',
      true,
    );
  }
  return new ErrorGeneral(
    `El exportador de Roundcube rechaza la petición (HTTP ${estado}): debe recibirla directamente por la red interna, sin proxy.`,
    'exportador_acceso',
    true,
  );
}

/* ---------------------------------- Destino ---------------------------------- */

export interface TarjetaExistente {
  /** Id JMAP de la tarjeta en el motor. */
  id: string;
  uid: string;
  kind: string;
  clave: string | null;
  nombre: string;
  /** UID de sus miembros (los grupos). */
  miembros: string[];
}

export type ResultadoTarjeta = { ok: true } | { ok: false; duplicada: boolean; motivo: string };

/** Una escritura de tarjetas y el estado JMAP en que deja la cuenta (null si el motor no lo dice). */
export interface EscrituraTarjetas {
  resultados: ResultadoTarjeta[];
  estado: string | null;
}

/** Lo que ha cambiado en la cuenta desde un estado JMAP (creado, cambiado o borrado) y el estado de ahora. */
export interface CambiosMotor {
  ids: Set<string>;
  estado: string;
}

export interface EscrituraIdentidades {
  hechas: number;
  rechazadas: string[];
  /** Id de cada identidad creada, en el orden de `crear` (null si el motor la rechazó). */
  creadas: (string | null)[];
  /** Ids de las identidades actualizadas. */
  actualizadas: Set<string>;
  estado: string | null;
}

/**
 * La cuenta del buzón en el motor, donde se escriben los datos. Con
 * `siEstado`, una escritura de tarjetas solo se hace si la cuenta sigue en
 * ese estado JMAP; si no, lanza EstadoCambiado sin escribir nada.
 */
export interface CuentaDestino {
  /** Direcciones de la cuenta (las únicas que admite una identidad). */
  direcciones: string[];
  libreta(): Promise<string>;
  /** Todas las tarjetas y el estado JMAP de cuando se empezaron a leer. */
  tarjetas(): Promise<{ lista: TarjetaExistente[]; estado: string | null }>;
  /** Las tarjetas completas de esos ids (las que no están, no salen). */
  leerTarjetas(ids: string[]): Promise<Record<string, unknown>[]>;
  crearTarjetas(tarjetas: Record<string, unknown>[], siEstado?: string): Promise<EscrituraTarjetas>;
  actualizarTarjetas(cambios: { id: string; parche: Record<string, unknown> }[], siEstado?: string): Promise<EscrituraTarjetas>;
  /** Lo que cambió desde ese estado, o null si el motor ya no puede saberlo (estado antiguo o desconocido). */
  cambiosTarjetas(desde: string): Promise<CambiosMotor | null>;
  identidades(): Promise<{ lista: IdentidadMotor[]; estado: string | null }>;
  cambiosIdentidades(desde: string): Promise<CambiosMotor | null>;
  aplicarIdentidades(crear: IdentidadNueva[], actualizar: { id: string; cambios: CambiosIdentidad }[]): Promise<EscrituraIdentidades>;
}

export interface DestinoTraspaso {
  /** La cuenta de este usuario del motor, o null si no existe. */
  cuenta(login: string): Promise<CuentaDestino | null>;
}

const USING_CONTACTOS = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:contacts'];
const USING_IDENTIDADES = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:submission', 'urn:ietf:params:jmap:mail'];

type Respuesta = [string, Record<string, unknown>, string];

/**
 * JMAP sobre la cuenta del buzón con la administración del motor. Cliente
 * propio y mínimo (POST /jmap con el accountId de la cuenta): el del driver
 * solo pide las capacidades de gestión.
 */
class CuentaJmap implements CuentaDestino {
  constructor(
    private readonly ajustes: EngineSettings,
    private readonly cuentaId: string,
    readonly direcciones: string[],
  ) {}

  /**
   * Una petición JMAP. Un error de método lanza ErrorDelBuzon, salvo los de
   * `tolerar`, que se devuelven como `{ '@error': tipo }`, y stateMismatch
   * (una escritura con ifInState), que lanza EstadoCambiado.
   */
  private async llamar(
    using: string[],
    llamadas: [string, Record<string, unknown>, string][],
    tolerar: string[] = [],
  ): Promise<Map<string, Record<string, unknown>>> {
    const cuerpo = JSON.stringify({ using, methodCalls: llamadas });
    const base = this.ajustes.url.replace(/\/+$/, '');
    const enviar = () =>
      fetch(`${base}/jmap`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${this.ajustes.adminUser}:${this.ajustes.adminPassword}`).toString('base64')}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: cuerpo,
        signal: AbortSignal.timeout(ESPERA_MOTOR_MS),
      });
    let res: Response;
    let texto: string;
    try {
      res = await enviar();
      if (res.status === 429) {
        await res.text().catch(() => '');
        const pedida = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, Number.isFinite(pedida) && pedida > 0 ? Math.min(pedida * 1000, 10_000) : 2_000));
        res = await enviar();
      }
      texto = await res.text();
    } catch (err) {
      throw new ErrorGeneral(`No se puede conectar con el servidor de correo (${base}): ${(err as Error).message}`, 'motor_inalcanzable', false);
    }
    if (res.status === 401) {
      throw new ErrorGeneral('El servidor de correo rechaza las credenciales de administración del panel.', 'motor_credenciales', false);
    }
    if (res.status === 429 || res.status >= 500) {
      throw new ErrorGeneral(`El servidor de correo ha respondido ${res.status}.`, 'motor_ocupado', false);
    }
    let json: { methodResponses?: Respuesta[] } | null = null;
    try {
      json = JSON.parse(texto);
    } catch {
      // Lo dice el estado.
    }
    if (!res.ok || !Array.isArray(json?.methodResponses)) {
      throw new ErrorDelBuzon(`El servidor de correo ha respondido ${res.status}: ${texto.slice(0, 200)}`, 'motor_error');
    }
    const salida = new Map<string, Record<string, unknown>>();
    for (const [metodo, args, id] of json.methodResponses) {
      if (metodo === 'error') {
        const tipo = String(args.type ?? 'desconocido');
        if (tolerar.includes(tipo)) {
          salida.set(id, { '@error': tipo });
          continue;
        }
        if (tipo === 'stateMismatch') throw new EstadoCambiado();
        const llamada = llamadas.find((l) => l[2] === id)?.[0] ?? id;
        throw new ErrorDelBuzon(
          `${llamada}: ${tipo}${args.description ? ` (${String(args.description)})` : ''}`,
          tipo === 'accountNotFound' ? 'motor_sin_cuenta' : 'motor_error',
        );
      }
      salida.set(id, args);
    }
    return salida;
  }

  async libreta(): Promise<string> {
    const r = await this.llamar(USING_CONTACTOS, [['AddressBook/get', { accountId: this.cuentaId }, 'a']]);
    const lista = (r.get('a')?.list ?? []) as { id: string; isDefault?: boolean }[];
    const elegida = lista.find((l) => l.isDefault) ?? lista[0];
    if (elegida) return elegida.id;
    // Stalwart crea la predeterminada al leerlas; por si otra versión no lo hace.
    const c = await this.llamar(USING_CONTACTOS, [
      ['AddressBook/set', { accountId: this.cuentaId, create: { l: { name: 'Contactos' } } }, 's'],
    ]);
    const creada = (c.get('s')?.created as Record<string, { id: string }> | undefined)?.l?.id;
    if (!creada) throw new ErrorDelBuzon('El servidor de correo no ha creado la libreta de direcciones.', 'motor_error');
    return creada;
  }

  async tarjetas(): Promise<{ lista: TarjetaExistente[]; estado: string | null }> {
    const lista: TarjetaExistente[] = [];
    let estado: string | null = null;
    let posicion = 0;
    for (let vuelta = 0; vuelta < 400; vuelta++) {
      const r = await this.llamar(USING_CONTACTOS, [
        ['ContactCard/query', { accountId: this.cuentaId, position: posicion, limit: 500, calculateTotal: true }, 'q'],
        [
          'ContactCard/get',
          {
            accountId: this.cuentaId,
            '#ids': { resultOf: 'q', name: 'ContactCard/query', path: '/ids' },
            properties: ['uid', 'kind', 'name', 'emails', 'phones', 'members'],
          },
          'g',
        ],
      ]);
      const ids = (r.get('q')?.ids ?? []) as string[];
      const total = Number(r.get('q')?.total ?? 0);
      // El de la primera página: lo que cambie después se verá como cambiado.
      const leido = r.get('g')?.state;
      if (estado === null && typeof leido === 'string') estado = leido;
      for (const t of (r.get('g')?.list ?? []) as Record<string, any>[]) lista.push(tarjetaExistente(t));
      posicion += ids.length;
      if (ids.length === 0 || posicion >= total) break;
    }
    return { lista, estado };
  }

  async leerTarjetas(ids: string[]): Promise<Record<string, unknown>[]> {
    const salida: Record<string, unknown>[] = [];
    for (let i = 0; i < ids.length; i += POR_ESCRITURA) {
      const r = await this.llamar(USING_CONTACTOS, [
        ['ContactCard/get', { accountId: this.cuentaId, ids: ids.slice(i, i + POR_ESCRITURA) }, 'g'],
      ]);
      salida.push(...((r.get('g')?.list ?? []) as Record<string, unknown>[]));
    }
    // Stalwart 1.x devuelve las fotos como blob: se comparan por su contenido.
    for (const tarjeta of salida) {
      const media = tarjeta.media;
      if (!media || typeof media !== 'object') continue;
      for (const [clave, entrada] of Object.entries(media as Record<string, Record<string, unknown>>)) {
        if (!entrada || typeof entrada.blobId !== 'string' || typeof entrada.uri === 'string') continue;
        const contenido = await this.descargarFoto(entrada.blobId);
        if (contenido) (media as Record<string, unknown>)[clave] = fotoDeBlobComoDatos(entrada, contenido);
      }
    }
    return salida;
  }

  /**
   * El contenido de una foto guardada como blob, o null si no se puede bajar o
   * pasa de 256 KB (no es una que haya puesto el traspaso). Ruta de descarga de
   * Stalwart (`/jmap/download/{cuenta}/{blob}/{nombre}`) sobre la dirección
   * interna del motor: la de la sesión JMAP lleva el nombre público.
   */
  private async descargarFoto(blobId: string): Promise<Buffer | null> {
    const base = this.ajustes.url.replace(/\/+$/, '');
    const ruta = `/jmap/download/${encodeURIComponent(this.cuentaId)}/${encodeURIComponent(blobId)}/foto`;
    try {
      const res = await fetch(`${base}${ruta}`, {
        headers: {
          authorization: `Basic ${Buffer.from(`${this.ajustes.adminUser}:${this.ajustes.adminPassword}`).toString('base64')}`,
        },
        signal: AbortSignal.timeout(ESPERA_MOTOR_MS),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const datos = Buffer.from(await res.arrayBuffer());
      return datos.length > 256 * 1024 ? null : datos;
    } catch {
      return null;
    }
  }

  async crearTarjetas(tarjetas: Record<string, unknown>[], siEstado?: string): Promise<EscrituraTarjetas> {
    const create = Object.fromEntries(tarjetas.map((t, i) => [`t${i}`, t]));
    const r = await this.llamar(USING_CONTACTOS, [
      ['ContactCard/set', { accountId: this.cuentaId, ...(siEstado ? { ifInState: siEstado } : {}), create }, 's'],
    ]);
    const res = r.get('s') ?? {};
    const creadas = (res.created ?? {}) as Record<string, unknown>;
    const rechazadas = (res.notCreated ?? {}) as Record<string, { type?: string; description?: string }>;
    const resultados = tarjetas.map((_, i) => {
      if (`t${i}` in creadas) return { ok: true } as const;
      const e = rechazadas[`t${i}`];
      const motivo = `${e?.type ?? 'desconocido'}${e?.description ? `: ${e.description}` : ''}`;
      // Stalwart: «Contact with UID … already exists».
      return { ok: false, duplicada: /already exists/i.test(e?.description ?? ''), motivo } as const;
    });
    return { resultados, estado: typeof res.newState === 'string' ? res.newState : null };
  }

  async actualizarTarjetas(
    cambios: { id: string; parche: Record<string, unknown> }[],
    siEstado?: string,
  ): Promise<EscrituraTarjetas> {
    const update = Object.fromEntries(cambios.map((c) => [c.id, c.parche]));
    const r = await this.llamar(USING_CONTACTOS, [
      ['ContactCard/set', { accountId: this.cuentaId, ...(siEstado ? { ifInState: siEstado } : {}), update }, 's'],
    ]);
    const res = r.get('s') ?? {};
    const hechas = (res.updated ?? {}) as Record<string, unknown>;
    const rechazadas = (res.notUpdated ?? {}) as Record<string, { type?: string; description?: string }>;
    const resultados = cambios.map((c) => {
      if (c.id in hechas) return { ok: true } as const;
      const e = rechazadas[c.id];
      return { ok: false, duplicada: false, motivo: `${e?.type ?? 'desconocido'}${e?.description ? `: ${e.description}` : ''}` } as const;
    });
    return { resultados, estado: typeof res.newState === 'string' ? res.newState : null };
  }

  /** Lo que devuelve el método «changes» de JMAP desde `desde`, página a página; null si el motor no puede calcularlo. */
  private async cambios(metodo: string, using: string[], desde: string): Promise<CambiosMotor | null> {
    const ids = new Set<string>();
    let estado = desde;
    for (let vuelta = 0; vuelta < 100; vuelta++) {
      const r = await this.llamar(
        using,
        [[metodo, { accountId: this.cuentaId, sinceState: estado, maxChanges: 5000 }, 'c']],
        // Un estado que ya no está en su registro, o que no entiende.
        ['cannotCalculateChanges', 'invalidArguments'],
      );
      const res = r.get('c') ?? {};
      if ('@error' in res || typeof res.newState !== 'string') return null;
      for (const lista of [res.created, res.updated, res.destroyed]) {
        for (const id of Array.isArray(lista) ? lista : []) ids.add(String(id));
      }
      estado = res.newState;
      if (res.hasMoreChanges !== true) return { ids, estado };
    }
    return null;
  }

  cambiosTarjetas(desde: string): Promise<CambiosMotor | null> {
    return this.cambios('ContactCard/changes', USING_CONTACTOS, desde);
  }

  cambiosIdentidades(desde: string): Promise<CambiosMotor | null> {
    return this.cambios('Identity/changes', USING_IDENTIDADES, desde);
  }

  async identidades(): Promise<{ lista: IdentidadMotor[]; estado: string | null }> {
    const r = await this.llamar(USING_IDENTIDADES, [['Identity/get', { accountId: this.cuentaId }, 'i']]);
    const lista = ((r.get('i')?.list ?? []) as Record<string, any>[]).map((i) => ({
      id: String(i.id),
      name: typeof i.name === 'string' ? i.name : '',
      email: typeof i.email === 'string' ? i.email.toLowerCase() : '',
      replyTo: Array.isArray(i.replyTo) ? i.replyTo : null,
      bcc: Array.isArray(i.bcc) ? i.bcc : null,
      textSignature: typeof i.textSignature === 'string' ? i.textSignature : '',
      htmlSignature: typeof i.htmlSignature === 'string' ? i.htmlSignature : '',
    }));
    const estado = r.get('i')?.state;
    return { lista, estado: typeof estado === 'string' ? estado : null };
  }

  /**
   * Stalwart 0.16 no aplica ifInState a Identity/set (escribe igual), así que
   * las identidades no se encadenan: entre leer los cambios y escribir hay
   * unos milisegundos en que un cambio del titular no se vería.
   */
  async aplicarIdentidades(
    crear: IdentidadNueva[],
    actualizar: { id: string; cambios: CambiosIdentidad }[],
  ): Promise<EscrituraIdentidades> {
    if (!crear.length && !actualizar.length) {
      return { hechas: 0, rechazadas: [], creadas: [], actualizadas: new Set(), estado: null };
    }
    const create = Object.fromEntries(
      crear.map((n, i) => [
        `i${i}`,
        {
          name: n.name,
          email: n.email,
          replyTo: n.replyTo,
          bcc: n.bcc,
          textSignature: n.textSignature,
          htmlSignature: n.htmlSignature,
        },
      ]),
    );
    const update = Object.fromEntries(actualizar.map((a) => [a.id, a.cambios]));
    const r = await this.llamar(USING_IDENTIDADES, [
      ['Identity/set', { accountId: this.cuentaId, ...(crear.length ? { create } : {}), ...(actualizar.length ? { update } : {}) }, 's'],
    ]);
    const res = r.get('s') ?? {};
    const motivos = [
      ...Object.values((res.notCreated ?? {}) as Record<string, { type?: string; description?: string }>),
      ...Object.values((res.notUpdated ?? {}) as Record<string, { type?: string; description?: string }>),
    ].map((e) => `${e.type ?? 'desconocido'}${e.description ? `: ${e.description}` : ''}`);
    const creadas = (res.created ?? {}) as Record<string, { id?: unknown }>;
    const actualizadas = new Set(Object.keys((res.updated ?? {}) as Record<string, unknown>));
    return {
      hechas: Object.keys(creadas).length + actualizadas.size,
      rechazadas: motivos,
      creadas: crear.map((_, i) => (creadas[`i${i}`]?.id !== undefined ? String(creadas[`i${i}`]!.id) : null)),
      actualizadas,
      estado: typeof res.newState === 'string' ? res.newState : null,
    };
  }
}

/** Lo que interesa de una tarjeta del motor para decidir qué copiar. */
function tarjetaExistente(t: Record<string, any>): TarjetaExistente {
  const miembros = t.members && typeof t.members === 'object' ? Object.keys(t.members).filter((m) => t.members[m]) : [];
  return {
    id: String(t.id),
    uid: typeof t.uid === 'string' ? t.uid : '',
    kind: typeof t.kind === 'string' ? t.kind : 'individual',
    clave: claveDeTarjeta(t),
    nombre: typeof t.name?.full === 'string' ? t.name.full : '',
    miembros,
  };
}

class DestinoJmap implements DestinoTraspaso {
  constructor(private readonly ajustes: EngineSettings) {}

  async cuenta(login: string): Promise<CuentaDestino | null> {
    let principal;
    try {
      principal = await getEngine().getPrincipal(login);
    } catch (err) {
      throw errorDelMotor(err);
    }
    if (!principal || principal.type !== 'individual') return null;
    return new CuentaJmap(
      this.ajustes,
      String(principal.id),
      principal.emails.map((e) => e.toLowerCase()),
    );
  }
}

/** Una cuenta del destino en memoria, con sus estados JMAP y el registro de lo que cambia. */
interface CuentaMemoria {
  direcciones: string[];
  libreta: string;
  tarjetas: Record<string, any>[];
  identidades: IdentidadMotor[];
  estados: { tarjetas: number; identidades: number };
  /** Qué id cambió al pasar a cada estado. */
  registro: { tarjetas: { estado: number; id: string }[]; identidades: { estado: number; id: string }[] };
  /** Desde este estado (o uno anterior) el motor ya no puede decir qué cambió; -1, desde cualquiera. */
  olvidado: { tarjetas: number; identidades: number };
}

type TipoMemoria = 'tarjetas' | 'identidades';

/**
 * Destino en memoria: el del motor de demostración (que no tiene JMAP) y el
 * de las pruebas, que leen lo escrito, simulan fallos con `fallo` y cambian
 * la cuenta como lo haría el titular con `comoTitular`. Lleva estados y
 * registro de cambios como Stalwart: ifInState en las tarjetas y los métodos
 * «changes».
 */
export class DestinoMemoria implements DestinoTraspaso {
  readonly cuentas = new Map<string, CuentaMemoria>();
  /** Si devuelve un error, la operación lo lanza (pruebas). */
  fallo: ((operacion: string) => Error | null) | null = null;
  private siguiente = 1;

  private comprobar(operacion: string): void {
    const e = this.fallo?.(operacion);
    if (e) throw e;
  }

  /** La cuenta en memoria de una dirección (pruebas). */
  de(direccion: string): CuentaMemoria | null {
    for (const c of this.cuentas.values()) if (c.direcciones.includes(direccion.toLowerCase())) return c;
    return null;
  }

  vaciar(): void {
    this.cuentas.clear();
    this.fallo = null;
  }

  private anotar(cuenta: CuentaMemoria, tipo: TipoMemoria, id: string): void {
    cuenta.estados[tipo]++;
    cuenta.registro[tipo].push({ estado: cuenta.estados[tipo], id });
  }

  private cambios(cuenta: CuentaMemoria, tipo: TipoMemoria, desde: string): CambiosMotor | null {
    const n = Number(desde);
    if (!/^\d+$/.test(desde) || n <= cuenta.olvidado[tipo] || n > cuenta.estados[tipo]) return null;
    const ids = new Set(cuenta.registro[tipo].filter((r) => r.estado > n).map((r) => r.id));
    return { ids, estado: String(cuenta.estados[tipo]) };
  }

  private exigirEstado(cuenta: CuentaMemoria, siEstado: string | undefined): void {
    if (siEstado !== undefined && siEstado !== String(cuenta.estados.tarjetas)) throw new EstadoCambiado();
  }

  /**
   * Lo que haría el titular en Bulwark (o un cliente suyo) con
   * esa cuenta (pruebas): cambia los estados como cualquier escritura.
   */
  comoTitular(direccion: string) {
    const cuenta = this.de(direccion);
    if (!cuenta) throw new Error(`No hay cuenta en memoria para ${direccion}.`);
    const tarjeta = (uid: string) => {
      const t = cuenta.tarjetas.find((x) => x.uid === uid);
      if (!t) throw new Error(`No hay tarjeta ${uid}.`);
      return t;
    };
    return {
      cambiarTarjeta: (uid: string, cambios: Record<string, unknown>) => {
        const t = tarjeta(uid);
        Object.assign(t, structuredClone(cambios));
        this.anotar(cuenta, 'tarjetas', t.id);
      },
      borrarTarjeta: (uid: string) => {
        const t = tarjeta(uid);
        cuenta.tarjetas.splice(cuenta.tarjetas.indexOf(t), 1);
        this.anotar(cuenta, 'tarjetas', t.id);
      },
      cambiarIdentidad: (id: string, cambios: Partial<IdentidadMotor>) => {
        const i = cuenta.identidades.find((x) => x.id === id);
        if (!i) throw new Error(`No hay identidad ${id}.`);
        Object.assign(i, cambios);
        this.anotar(cuenta, 'identidades', id);
      },
      borrarIdentidad: (id: string) => {
        cuenta.identidades = cuenta.identidades.filter((x) => x.id !== id);
        this.anotar(cuenta, 'identidades', id);
      },
      /** El motor ya no puede decir qué ha cambiado antes de ahora (su registro se ha recortado). */
      olvidarCambios: () => {
        cuenta.olvidado = { tarjetas: cuenta.estados.tarjetas, identidades: cuenta.estados.identidades };
      },
    };
  }

  async cuenta(login: string): Promise<CuentaDestino | null> {
    this.comprobar('cuenta');
    const principal = await getEngine().getPrincipal(login);
    if (!principal || principal.type !== 'individual') return null;
    const id = String(principal.id);
    let datos = this.cuentas.get(id);
    if (!datos) {
      const direcciones = principal.emails.map((e) => e.toLowerCase());
      datos = {
        direcciones,
        libreta: 'libreta-1',
        tarjetas: [],
        // Como Stalwart: una identidad sin firmas por cada dirección.
        identidades: direcciones.map((email) => ({
          id: `id-${this.siguiente++}`,
          name: '',
          email,
          replyTo: null,
          bcc: null,
          textSignature: '',
          htmlSignature: '',
        })),
        estados: { tarjetas: 0, identidades: 0 },
        registro: { tarjetas: [], identidades: [] },
        olvidado: { tarjetas: -1, identidades: -1 },
      };
      this.cuentas.set(id, datos);
    }
    const cuenta = datos;
    const yo = this;
    return {
      direcciones: [...cuenta.direcciones],
      async libreta() {
        yo.comprobar('libreta');
        return cuenta.libreta;
      },
      async tarjetas() {
        yo.comprobar('tarjetas');
        return { lista: cuenta.tarjetas.map((t) => tarjetaExistente(t)), estado: String(cuenta.estados.tarjetas) };
      },
      async leerTarjetas(ids) {
        yo.comprobar('leerTarjetas');
        return cuenta.tarjetas.filter((t) => ids.includes(t.id)).map((t) => structuredClone(t));
      },
      async crearTarjetas(tarjetas, siEstado) {
        yo.comprobar('crearTarjetas');
        yo.exigirEstado(cuenta, siEstado);
        const resultados = tarjetas.map((t) => {
          if (cuenta.tarjetas.some((x) => x.uid === t.uid)) {
            return { ok: false, duplicada: true, motivo: 'invalidProperties: already exists' } as const;
          }
          const id = `c-${yo.siguiente++}`;
          cuenta.tarjetas.push({ ...structuredClone(t), id });
          yo.anotar(cuenta, 'tarjetas', id);
          return { ok: true } as const;
        });
        return { resultados, estado: String(cuenta.estados.tarjetas) };
      },
      async actualizarTarjetas(cambios, siEstado) {
        yo.comprobar('actualizarTarjetas');
        yo.exigirEstado(cuenta, siEstado);
        const resultados = cambios.map((c) => {
          const t = cuenta.tarjetas.find((x) => x.id === c.id);
          if (!t) return { ok: false, duplicada: false, motivo: 'notFound' } as const;
          for (const [propiedad, valor] of Object.entries(c.parche)) {
            if (valor === null) delete t[propiedad];
            else t[propiedad] = structuredClone(valor);
          }
          yo.anotar(cuenta, 'tarjetas', t.id);
          return { ok: true } as const;
        });
        return { resultados, estado: String(cuenta.estados.tarjetas) };
      },
      async cambiosTarjetas(desde) {
        yo.comprobar('cambiosTarjetas');
        return yo.cambios(cuenta, 'tarjetas', desde);
      },
      async identidades() {
        yo.comprobar('identidades');
        return { lista: cuenta.identidades.map((i) => ({ ...i })), estado: String(cuenta.estados.identidades) };
      },
      async cambiosIdentidades(desde) {
        yo.comprobar('cambiosIdentidades');
        return yo.cambios(cuenta, 'identidades', desde);
      },
      async aplicarIdentidades(crear, actualizar) {
        yo.comprobar('aplicarIdentidades');
        const rechazadas: string[] = [];
        const creadas: (string | null)[] = [];
        const actualizadas = new Set<string>();
        for (const n of crear) {
          if (!cuenta.direcciones.includes(n.email)) {
            rechazadas.push('invalidProperties: E-mail address not configured for this account.');
            creadas.push(null);
            continue;
          }
          const id = `id-${yo.siguiente++}`;
          cuenta.identidades.push({
            id,
            name: n.name,
            email: n.email,
            replyTo: n.replyTo,
            bcc: n.bcc,
            textSignature: n.textSignature,
            htmlSignature: n.htmlSignature,
          });
          yo.anotar(cuenta, 'identidades', id);
          creadas.push(id);
        }
        for (const a of actualizar) {
          const i = cuenta.identidades.find((x) => x.id === a.id);
          if (!i) {
            rechazadas.push('notFound');
            continue;
          }
          Object.assign(i, a.cambios);
          yo.anotar(cuenta, 'identidades', i.id);
          actualizadas.add(i.id);
        }
        return {
          hechas: creadas.filter(Boolean).length + actualizadas.size,
          rechazadas,
          creadas,
          actualizadas,
          estado: String(cuenta.estados.identidades),
        };
      },
    };
  }
}

/** El destino del motor de demostración y de las pruebas. */
export const destinoMemoriaTraspaso = new DestinoMemoria();

async function abrirDestino(): Promise<DestinoTraspaso> {
  const ajustes = getEngineSettings();
  if (!ajustes) throw new ErrorGeneral('No hay servidor de correo configurado.', 'motor_sin_configurar', false);
  if (ajustes.kind === 'demo') return destinoMemoriaTraspaso;
  let api;
  try {
    api = await getEngine().detectApi();
  } catch (err) {
    throw errorDelMotor(err);
  }
  if (api !== 'jmap016') {
    // Bulwark solo está en servicio con Stalwart 0.16: se espera a que lo esté.
    throw new ErrorGeneral('El servidor de correo no es Stalwart 0.16 ni 1.x.', 'motor_sin_jmap', false);
  }
  return new DestinoJmap(ajustes);
}

function errorDelMotor(err: unknown): Error {
  if (err instanceof ErrorGeneral || err instanceof ErrorDelBuzon) return err;
  if (err instanceof HttpError && (err.code === 'engine_unreachable' || err.code === 'engine_auth_failed' || err.status === 503)) {
    return new ErrorGeneral(err.message, 'motor_inalcanzable', false);
  }
  return new ErrorDelBuzon((err as Error).message ?? String(err), 'motor_error');
}

/* ------------------------------- Ventanas ----------------------------------- */

interface BuzonTraspaso {
  id: string;
  created_at: number;
  local_part: string;
  domain: string;
  client_id: string;
}

function leerBuzon(mailboxId: string): BuzonTraspaso | null {
  return (
    (db
      .prepare(
        `SELECT m.id, m.created_at, m.local_part, d.domain, d.client_id
         FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE m.id = ?`,
      )
      .get(mailboxId) as BuzonTraspaso | undefined) ?? null
  );
}

/**
 * Usuarios de Roundcube de este buzón y el periodo en que cada uno fue suyo:
 * - desde el alta del buzón, del dominio (un dominio que se borró y se volvió
 *   a dar de alta es otro) y, si llegó a esa dirección con un cambio de
 *   dominio, desde ese cambio;
 * - hasta la baja del dominio si ya no existe (después pudo darlo de alta
 *   otro cliente).
 * Fuera: un usuario que hoy es de otro buzón, el de un dominio que ahora es
 * de otro cliente y el de un dominio desaparecido sin un cambio de este buzón
 * que lo diera de baja (no se sabe de quién fue).
 */
export function ventanasDeBuzon(mailboxId: string): Ventana[] {
  const buzon = leerBuzon(mailboxId);
  if (!buzon) return [];
  const datos = datosWebmail(mailboxId);
  const candidatos = [...new Set([datos.login, datos.email, ...datos.anteriores].map((c) => c.trim().toLowerCase()))];
  const salida: Ventana[] = [];
  for (const usuario of candidatos) {
    if (salida.length >= MAX_USUARIOS) break;
    const arroba = usuario.lastIndexOf('@');
    if (arroba <= 0 || /[\s#]/.test(usuario)) continue;
    const dominio = usuario.slice(arroba + 1);
    const resuelto = resolverBuzon(usuario);
    if (resuelto && resuelto.mailboxId !== mailboxId) continue;
    let desde = buzon.created_at;
    let hasta: number | null = null;
    const llegada = db
      .prepare(
        `SELECT MAX(dm.created_at) AS t FROM domain_migrations dm
         JOIN domain_migration_items i ON i.migration_id = dm.id AND i.tipo = 'buzon' AND i.item_id = ?
         WHERE dm.to_domain = ? AND dm.estado <> 'cancelada'`,
      )
      .get(mailboxId, dominio) as { t: number | null };
    if (llegada.t) desde = Math.max(desde, llegada.t);
    const dom = db.prepare('SELECT client_id, created_at FROM domains WHERE domain = ?').get(dominio) as
      | { client_id: string; created_at: number }
      | undefined;
    if (dom) {
      if (dom.client_id !== buzon.client_id) continue;
      desde = Math.max(desde, dom.created_at);
    } else {
      const baja = db
        .prepare(
          `SELECT MAX(dm.terminado_at) AS t FROM domain_migrations dm
           JOIN domain_migration_items i ON i.migration_id = dm.id AND i.tipo = 'buzon' AND i.item_id = ?
           WHERE dm.from_domain = ? AND dm.client_id = ? AND dm.estado = 'dado_de_baja'`,
        )
        .get(mailboxId, dominio, buzon.client_id) as { t: number | null };
      if (!baja.t) continue;
      hasta = baja.t;
    }
    salida.push({
      usuario,
      desde: Math.max(0, Math.floor((desde - MARGEN_MS) / 1000)),
      hasta: hasta === null ? null : Math.ceil((hasta + MARGEN_MS) / 1000),
    });
  }
  return salida;
}

/* --------------------------------- Copia ------------------------------------ */

/** Lo que devuelve el exportador, con la forma esperada (si no, falla este buzón). */
function validar<T>(esquema: z.ZodType<T>, datos: unknown): T {
  const r = esquema.safeParse(datos);
  if (!r.success) {
    const problema = r.error.issues[0];
    throw new ErrorDelBuzon(
      `El exportador de Roundcube ha devuelto datos inesperados${problema ? ` (${problema.path.join('.')}: ${problema.message})` : ''}.`,
      'exportador_respuesta',
    );
  }
  return r.data;
}

interface Copiado {
  contactos: number;
  contactosActualizados: number;
  grupos: number;
  gruposActualizados: number;
  omitidos: number;
  fotosOmitidas: number;
}

/**
 * Copia en el motor los contactos y grupos que trae `resumen` (todos en la
 * primera copia; con `desde`, solo los cambiados después en Roundcube):
 * - Lo nuevo (id mayor que el último visto de su fila) se crea con su UID
 *   fijo, salvo que el motor ya tenga uno igual (mismo nombre y correos o
 *   teléfonos, o un grupo con ese nombre).
 * - Lo que ya está en el motor con ese UID se sustituye por lo de Roundcube
 *   solo si nadie lo ha cambiado allí desde la última escritura del
 *   traspaso (`cambiadas`): Bulwark manda.
 * - Lo ya visto que falta en el motor lo borró el titular: no se resucita.
 * - Los grupos suman miembros, nunca los quitan: Roundcube no deja rastro de
 *   un miembro quitado.
 * Las escrituras van encadenadas por el estado JMAP (ifInState): si alguien
 * cambia los contactos en medio, se para (EstadoCambiado) y se sigue más
 * tarde. `seg` se actualiza según avanza (lo que se guarda si algo falla);
 * los ids vistos solo al terminar.
 */
async function copiarContactos(
  cuenta: CuentaDestino,
  mailboxId: string,
  usuarios: Ventana[],
  resumen: ResumenExportado,
  seg: Seguimiento,
  desde: number,
): Promise<Copiado> {
  const resultado: Copiado = { contactos: 0, contactosActualizados: 0, grupos: 0, gruposActualizados: 0, omitidos: 0, fotosOmitidas: 0 };
  const hayContactos = resumen.filas.some((f) => f.contactos > 0);
  if (!hayContactos && resumen.grupos.length === 0) return resultado;

  const libreta = await cuenta.libreta();
  const { lista: existentes, estado: leido } = await cuenta.tarjetas();
  const porUid = new Map(existentes.map((t) => [t.uid, t]));
  const porClave = new Map<string, string>();
  for (const t of existentes) if (t.kind !== 'group' && t.clave) porClave.set(t.clave, t.uid);
  const gruposPorNombre = new Set(existentes.filter((t) => t.kind === 'group').map((t) => t.nombre.trim().toLowerCase()));

  // Lo que el titular ha cambiado desde la última escritura del traspaso. Si
  // el motor no puede decirlo, todo lo que hay ahora cuenta como cambiado.
  const ids = new Set(existentes.map((t) => t.id));
  const cambiadas = new Set((seg.cambiadas ?? []).filter((id) => ids.has(id)));
  let estado = leido;
  const cambios = seg.tarjetas ? await cuenta.cambiosTarjetas(seg.tarjetas) : null;
  if (cambios) {
    for (const id of cambios.ids) cambiadas.add(id);
    estado = cambios.estado;
  } else {
    for (const id of ids) cambiadas.add(id);
  }
  if (cambiadas.size > MAX_TARJETAS_CAMBIADAS) {
    seg.sinActualizar = true;
    cambiadas.clear();
  }
  seg.cambiadas = [...cambiadas];
  seg.tarjetas = estado ?? undefined;
  const actualizable = (t: TarjetaExistente) => !seg.sinActualizar && !cambiadas.has(t.id);

  /** Cada escritura, encadenada a la anterior; sin estado conocido, sin encadenar (y sin estado al final). */
  const escribir = async (operacion: (siEstado?: string) => Promise<EscrituraTarjetas>): Promise<ResultadoTarjeta[]> => {
    const r = await operacion(estado ?? undefined);
    if (estado !== null) estado = r.estado;
    seg.tarjetas = estado ?? undefined;
    return r.resultados;
  };

  const vistos: [number, keyof IdsVistos, number][] = [];
  /** contact_id de Roundcube (por fila) → UID de su tarjeta en el motor. */
  const uidDe = new Map<string, string>();
  const creadas = new Set<string>();
  const enMotor = (uid: string) => porUid.has(uid) || creadas.has(uid);

  let lote: Record<string, unknown>[] = [];
  let bytes = 0;
  const crearLote = async () => {
    if (!lote.length) return;
    const tarjetas = lote;
    lote = [];
    bytes = 0;
    const res = await escribir((siEstado) => cuenta.crearTarjetas(tarjetas, siEstado));
    for (let i = 0; i < tarjetas.length; i++) {
      const r = res[i]!;
      if (r.ok) resultado.contactos++;
      else if (!r.duplicada) {
        // Una tarjeta que el motor no admite (con foto, se prueba sin ella).
        const t = tarjetas[i]!;
        if (t.media) {
          const { media: _foto, ...sinFoto } = t;
          const otra = (await escribir((siEstado) => cuenta.crearTarjetas([sinFoto], siEstado)))[0]!;
          if (otra.ok) {
            resultado.contactos++;
            resultado.fotosOmitidas++;
            continue;
          }
        }
        resultado.omitidos++;
        creadas.delete(String(t.uid));
      }
    }
  };

  /** Contactos que ya están en el motor y quizá haya que sustituir. */
  let porSustituir: { id: string; datos: Record<string, unknown>; fotoOmitida: boolean }[] = [];
  const sustituir = async () => {
    if (!porSustituir.length) return;
    const pendientes = porSustituir;
    porSustituir = [];
    const actuales = new Map((await cuenta.leerTarjetas(pendientes.map((p) => p.id))).map((t) => [String(t.id), t]));
    const cambiosLote: { id: string; parche: Record<string, unknown>; fotoOmitida: boolean }[] = [];
    for (const p of pendientes) {
      const actual = actuales.get(p.id);
      if (!actual) continue;
      const parche = parcheDeContacto(actual, p.datos);
      // Una foto que ahora no se puede copiar no quita la que ya tenía.
      if (parche && p.fotoOmitida) delete parche.media;
      if (parche && Object.keys(parche).length) cambiosLote.push({ id: p.id, parche, fotoOmitida: p.fotoOmitida });
    }
    let parte: typeof cambiosLote = [];
    let tam = 0;
    const enviar = async () => {
      if (!parte.length) return;
      const envio = parte;
      parte = [];
      tam = 0;
      const res = await escribir((siEstado) => cuenta.actualizarTarjetas(envio, siEstado));
      for (let i = 0; i < envio.length; i++) {
        const c = envio[i]!;
        if (res[i]!.ok) {
          resultado.contactosActualizados++;
          if (c.fotoOmitida) resultado.fotosOmitidas++;
          continue;
        }
        if (c.parche.media) {
          const { media: _foto, ...sinFoto } = c.parche;
          const otra = (await escribir((siEstado) => cuenta.actualizarTarjetas([{ id: c.id, parche: sinFoto }], siEstado)))[0]!;
          if (otra.ok) {
            resultado.contactosActualizados++;
            resultado.fotosOmitidas++;
            continue;
          }
        }
        resultado.omitidos++;
      }
    };
    for (const c of cambiosLote) {
      const t = JSON.stringify(c.parche).length;
      if (parte.length >= POR_ESCRITURA || (parte.length > 0 && tam + t > BYTES_POR_ESCRITURA)) await enviar();
      parte.push(c);
      tam += t;
    }
    await enviar();
  };

  for (const fila of resumen.filas) {
    if (fila.contactos === 0) continue;
    let despuesDe = 0;
    for (let vuelta = 0; vuelta < 10_000; vuelta++) {
      const pagina = validar(
        paginaExportadaSchema,
        await pedirExportador({
          que: 'contactos',
          usuarios,
          fila: fila.fila,
          despuesDe,
          limite: POR_PAGINA,
          ...(desde > 0 ? { desde } : {}),
        }),
      );
      for (const contacto of pagina.contactos) {
        vistos.push([fila.fila, 'c', contacto.id]);
        const uid = uidTraspaso(mailboxId, fila.fila, 'contacto', contacto.id);
        const clave = `${fila.fila}:${contacto.id}`;
        const existente = porUid.get(uid);
        if (existente || creadas.has(uid)) {
          uidDe.set(clave, uid);
          if (existente && existente.kind !== 'group' && actualizable(existente)) {
            const tarjeta = tarjetaDeContacto(contacto, uid, libreta);
            if (tarjeta) porSustituir.push({ id: existente.id, datos: tarjeta.datos, fotoOmitida: tarjeta.fotoOmitida });
          }
          continue;
        }
        // Ya copiado (o descartado) y borrado después en Bulwark.
        if (contacto.id <= idVisto(seg, fila.fila, 'c')) continue;
        const tarjeta = tarjetaDeContacto(contacto, uid, libreta);
        if (!tarjeta) continue;
        const igual = tarjeta.clave ? porClave.get(tarjeta.clave) : undefined;
        if (igual) {
          uidDe.set(clave, igual);
          continue;
        }
        if (tarjeta.fotoOmitida) resultado.fotosOmitidas++;
        if (tarjeta.clave) porClave.set(tarjeta.clave, uid);
        creadas.add(uid);
        uidDe.set(clave, uid);
        const tam = JSON.stringify(tarjeta.datos).length;
        if (lote.length >= POR_ESCRITURA || (lote.length > 0 && bytes + tam > BYTES_POR_ESCRITURA)) await crearLote();
        lote.push(tarjeta.datos);
        bytes += tam;
      }
      if (porSustituir.length >= POR_ESCRITURA) await sustituir();
      if (pagina.siguiente === null) break;
      despuesDe = pagina.siguiente;
    }
  }
  await crearLote();
  await sustituir();

  const grupos: Record<string, unknown>[] = [];
  const gruposCambiados: { id: string; parche: Record<string, unknown> }[] = [];
  for (const g of resumen.grupos) {
    vistos.push([g.fila, 'g', g.id]);
    const uid = uidTraspaso(mailboxId, g.fila, 'grupo', g.id);
    const nombre = g.nombre.trim().toLowerCase();
    // Solo miembros con tarjeta en el motor: la copiada (ahora o antes) o la igual que ya estaba.
    const miembros = g.miembros
      .map((m) => uidDe.get(`${g.fila}:${m}`) ?? uidTraspaso(mailboxId, g.fila, 'contacto', m))
      .filter((u) => enMotor(u));
    const existente = porUid.get(uid);
    if (existente) {
      if (existente.kind !== 'group' || !actualizable(existente)) continue;
      const todos = [...new Set([...existente.miembros, ...miembros])];
      const tarjeta = tarjetaDeGrupo(g.nombre, uid, todos, libreta);
      if (!tarjeta) continue;
      const parche: Record<string, unknown> = {};
      if ((tarjeta.name as { full: string }).full !== existente.nombre) parche.name = tarjeta.name;
      if (todos.length !== existente.miembros.length) parche.members = tarjeta.members;
      if (Object.keys(parche).length) gruposCambiados.push({ id: existente.id, parche });
      continue;
    }
    if (g.id <= idVisto(seg, g.fila, 'g') || gruposPorNombre.has(nombre)) continue;
    const tarjeta = tarjetaDeGrupo(g.nombre, uid, [...new Set(miembros)], libreta);
    if (!tarjeta) continue;
    gruposPorNombre.add(nombre);
    grupos.push(tarjeta);
  }
  for (let i = 0; i < grupos.length; i += POR_ESCRITURA) {
    const parte = grupos.slice(i, i + POR_ESCRITURA);
    const res = await escribir((siEstado) => cuenta.crearTarjetas(parte, siEstado));
    resultado.grupos += res.filter((r) => r.ok).length;
    resultado.omitidos += res.filter((r) => !r.ok && !r.duplicada).length;
  }
  for (let i = 0; i < gruposCambiados.length; i += POR_ESCRITURA) {
    const parte = gruposCambiados.slice(i, i + POR_ESCRITURA);
    const res = await escribir((siEstado) => cuenta.actualizarTarjetas(parte, siEstado));
    resultado.gruposActualizados += res.filter((r) => r.ok).length;
    resultado.omitidos += res.filter((r) => !r.ok).length;
  }
  for (const [fila, tipo, id] of vistos) verId(seg, fila, tipo, id);
  return resultado;
}

interface IdentidadesCopiadas {
  identidades: number;
  identidadesActualizadas: number;
  omitidas: number;
  recortadas: number;
}

/**
 * Copia en el motor las identidades que trae `resumen`. Con `seg` (todas las
 * copias salvo la parte que queda de una hecha por una versión anterior):
 * - La que ya se copió y nadie ha cambiado en Bulwark
 *   (`identidadesMotor`) se sustituye por lo de Roundcube; la que el titular
 *   cambió o borró allí, no (ni se vuelve a crear).
 * - La nueva se crea o completa la que crea el motor, como en la primera
 *   copia (planIdentidades), sin repetir una que ya tenga igual.
 * Stalwart no admite ifInState en Identity/set: entre leer los cambios y
 * escribir hay un instante en que un cambio del titular no se vería.
 */
async function copiarIdentidades(
  cuenta: CuentaDestino,
  mailboxId: string,
  resumen: ResumenExportado,
  seg: Seguimiento | null,
  otras: string[],
): Promise<IdentidadesCopiadas> {
  const resultado: IdentidadesCopiadas = { identidades: 0, identidadesActualizadas: 0, omitidas: 0, recortadas: 0 };
  if (!resumen.identidades.length) return resultado;
  const datos = datosWebmail(mailboxId);
  const { identidades, omitidas } = identidadesParaMotor(resumen.identidades, {
    direcciones: cuenta.direcciones,
    email: datos.email,
    otras,
  });
  resultado.omitidas = omitidas;
  const verTodas = () => {
    if (seg) for (const i of resumen.identidades) verId(seg, i.fila, 'i', i.id);
  };
  if (!identidades.length) {
    verTodas();
    return resultado;
  }

  const { lista, estado: leido } = await cuenta.identidades();
  const porId = new Map(lista.map((e) => [e.id, e]));
  // Las del motor que se copiaron y nadie ha cambiado; si el motor no puede
  // decir qué cambió, ninguna.
  const mapa = new Map<string, string>();
  let estado = leido;
  if (seg) {
    const cambios = seg.identidades ? await cuenta.cambiosIdentidades(seg.identidades) : null;
    if (cambios) {
      estado = cambios.estado;
      for (const [origen, id] of Object.entries(seg.identidadesMotor ?? {})) {
        if (porId.has(id) && !cambios.ids.has(id)) mapa.set(origen, id);
      }
    }
  }

  const sustituir: { id: string; cambios: CambiosIdentidad; nueva: IdentidadNueva }[] = [];
  const nuevas: IdentidadNueva[] = [];
  for (const n of identidades) {
    const copiada = n.origenes.map((o) => mapa.get(o)).find((id) => id !== undefined);
    if (copiada) {
      const e = porId.get(copiada)!;
      // La dirección de una identidad no se cambia: la que ahora usa otra se queda como está.
      if (e.email !== n.email) continue;
      const cambios = cambiosDeIdentidad(e, n);
      if (cambios) sustituir.push({ id: copiada, cambios, nueva: n });
      continue;
    }
    // Ya vista y no copiada (o borrada después en Bulwark): no se crea.
    if (seg && n.origenes.every((o) => numeroDeOrigen(o).id <= idVisto(seg, numeroDeOrigen(o).fila, 'i'))) continue;
    nuevas.push(n);
  }
  // Las que se van a sustituir no sirven para cubrir ni completar otra.
  const ocupadas = new Set(sustituir.map((s) => s.id));
  const plan = planIdentidades(
    lista.filter((e) => !ocupadas.has(e.id)),
    nuevas,
  );
  const res = await cuenta.aplicarIdentidades(plan.crear, [...plan.actualizar, ...sustituir.map(({ id, cambios }) => ({ id, cambios }))]);
  resultado.omitidas += res.rechazadas.length;
  resultado.recortadas = [...nuevas, ...sustituir.map((s) => s.nueva)].filter((i) => i.recortada).length;
  const completadas = new Set(plan.actualizar.map((a) => a.id));
  resultado.identidades = res.creadas.filter(Boolean).length + [...completadas].filter((id) => res.actualizadas.has(id)).length;
  resultado.identidadesActualizadas = sustituir.filter((s) => res.actualizadas.has(s.id)).length;

  if (seg) {
    const asignar = (n: IdentidadNueva, id: string) => {
      for (const o of n.origenes) mapa.set(o, id);
    };
    plan.crear.forEach((n, i) => {
      const id = res.creadas[i];
      if (id) asignar(n, id);
    });
    for (const a of plan.asignadas) {
      // La completada, y la que ya era exactamente igual: no la que el
      // titular tenía con más datos (sustituirla le quitaría lo suyo).
      if (completadas.has(a.id) ? res.actualizadas.has(a.id) : cambiosDeIdentidad(porId.get(a.id)!, a.nueva) === null) {
        asignar(a.nueva, a.id);
      }
    }
    for (const s of sustituir) if (res.actualizadas.has(s.id)) asignar(s.nueva, s.id);
    seg.identidadesMotor = Object.fromEntries(mapa);
    const tras = res.estado ?? (plan.crear.length || plan.actualizar.length || sustituir.length ? null : estado);
    seg.identidades = tras ?? undefined;
    verTodas();
  }
  return resultado;
}

/** «fila:id» de una identidad de Roundcube. */
function numeroDeOrigen(origen: string): { fila: number; id: number } {
  const [fila, id] = origen.split(':');
  return { fila: Number(fila), id: Number(id) };
}

/* -------------------------------- Trabajador -------------------------------- */

interface FilaTraspaso {
  mailbox_id: string;
  client_id: string;
  estado: string;
  intentos: number;
  contactos: number;
  grupos: number;
  identidades: number;
  contactos_at: number | null;
  identidades_at: number | null;
  roundcube_desde: number | null;
  seguimiento: string | null;
}

const COLUMNAS_FILA = `mailbox_id, client_id, estado, intentos, contactos, grupos, identidades, contactos_at, identidades_at,
  roundcube_desde, seguimiento`;

function exigirMotorLibre(): void {
  if (mantenimientoActivo()) {
    throw new ErrorGeneral('El servidor de correo está en mantenimiento.', 'motor_mantenimiento', false);
  }
}

/**
 * La cuenta del buzón en el motor y sus usuarios de Roundcube, o null si el
 * buzón ya no existe. El usuario del motor se lee dentro del cerrojo del
 * buzón, con la fila releída; la cuenta se identifica después por su id, que
 * no cambia al renombrarla (actualizar dispositivos), así que el resto va
 * fuera.
 */
async function prepararBuzon(id: string): Promise<{ cuenta: CuentaDestino; usuarios: Ventana[] } | null> {
  exigirMotorLibre();
  const destino = await abrirDestino();
  const preparado = await withLock(buzonLockKey(id), async () => {
    if (!leerBuzon(id)) return null;
    let login: string;
    try {
      login = loginParaMotor(id);
    } catch (err) {
      if (err instanceof HttpError && err.code === 'mailbox_login_updating') {
        throw new EsperaDelBuzon(err.message, ESPERA_USUARIO_CAMBIANDO_MS);
      }
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
    const cuenta = await destino.cuenta(login);
    return { cuenta, usuarios: ventanasDeBuzon(id) };
  });
  if (!preparado) return null;
  if (!preparado.cuenta) throw new ErrorDelBuzon('El buzón no existe en el servidor de correo.', 'motor_sin_cuenta');
  return { cuenta: preparado.cuenta, usuarios: preparado.usuarios };
}

function guardarSeguimiento(mailboxId: string, seg: Seguimiento): void {
  db.prepare('UPDATE roundcube_traspasos SET seguimiento = ?, updated_at = ? WHERE mailbox_id = ?').run(
    JSON.stringify(seg),
    now(),
    mailboxId,
  );
}

/** Desde cuándo (segundos del reloj de Roundcube) mirar lo cambiado: el primero de los momentos copiados. */
function anotarDesde(mailboxId: string, ahora: number | undefined): void {
  if (ahora === undefined) return;
  db.prepare(
    'UPDATE roundcube_traspasos SET roundcube_desde = MIN(COALESCE(roundcube_desde, ?), ?) WHERE mailbox_id = ?',
  ).run(ahora, ahora, mailboxId);
}

/** Con un recuento distinto de cero (la actividad no lleva ceros de lo que no pasa). */
function conDatos(detalle: Record<string, number>, otros: Record<string, number>): void {
  for (const [clave, n] of Object.entries(otros)) if (n) detalle[clave] = n;
}

type Resultado = { estado: 'hecho' | 'sin_datos'; detalle: Record<string, number> } | { estado: 'borrado' };

/** La primera copia de un buzón (o lo que le queda de ella). */
async function traspasarBuzon(fila: FilaTraspaso): Promise<Resultado> {
  const id = fila.mailbox_id;
  const preparado = await prepararBuzon(id);
  if (!preparado) return { estado: 'borrado' };
  const { cuenta, usuarios } = preparado;
  if (usuarios.length === 0) return { estado: 'sin_datos', detalle: {} };

  const resumen = validar(resumenExportadoSchema, await pedirExportador({ que: 'resumen', usuarios }));
  exportadorResponde();
  if (resumen.filas.length === 0) {
    anotarDesde(id, resumen.ahora);
    return { estado: 'sin_datos', detalle: {} };
  }

  // Sin seguimiento y con los contactos ya copiados: los copió una versión
  // anterior. Lo que queda (las identidades) se copia como entonces.
  const seg = leerSeguimiento(fila.seguimiento) ?? (fila.contactos_at === null ? { vistos: {} } : null);
  const detalle: Record<string, number> = {};
  if (fila.contactos_at === null && seg) {
    exigirMotorLibre();
    let r: Copiado;
    try {
      r = await copiarContactos(cuenta, id, usuarios, resumen, seg, 0);
    } catch (err) {
      // Lo escrito hasta el fallo queda como del traspaso (sin los ids vistos).
      guardarSeguimiento(id, seg);
      throw err;
    }
    db.prepare(
      `UPDATE roundcube_traspasos SET contactos = ?, grupos = ?, contactos_at = ?, seguimiento = ?, updated_at = ?
       WHERE mailbox_id = ?`,
    ).run(r.contactos, r.grupos, now(), JSON.stringify(seg), now(), id);
    anotarDesde(id, resumen.ahora);
    detalle.contactos = r.contactos;
    detalle.grupos = r.grupos;
    detalle.omitidos = r.omitidos;
    detalle.fotosOmitidas = r.fotosOmitidas;
    conDatos(detalle, { contactosActualizados: r.contactosActualizados, gruposActualizados: r.gruposActualizados });
  }
  if (fila.identidades_at === null) {
    exigirMotorLibre();
    const r = await copiarIdentidades(cuenta, id, resumen, seg, datosWebmail(id).otrasDirecciones);
    db.prepare(
      'UPDATE roundcube_traspasos SET identidades = ?, identidades_at = ?, seguimiento = COALESCE(?, seguimiento), updated_at = ? WHERE mailbox_id = ?',
    ).run(r.identidades, now(), seg ? JSON.stringify(seg) : null, now(), id);
    if (seg) anotarDesde(id, resumen.ahora);
    detalle.identidades = r.identidades;
    detalle.identidadesOmitidas = r.omitidas;
    detalle.firmasRecortadas = r.recortadas;
    conDatos(detalle, { identidadesActualizadas: r.identidadesActualizadas });
  }
  return { estado: 'hecho', detalle };
}

/**
 * Copia de lo cambiado después: lo que el titular ha creado o cambiado en
 * Roundcube desde la última copia (Roundcube dentro de Bulwark, o el tiempo en que su
 * cliente volvió a Roundcube). `detalle` se va llenando con lo copiado, para
 * la actividad aunque algo falle a medias. Devuelve si el buzón ya no existe
 * y cuánto se ha creado (para los totales).
 */
async function importarCambiosBuzon(
  fila: FilaTraspaso,
  detalle: Record<string, number>,
): Promise<'borrado' | { contactos: number; grupos: number; identidades: number }> {
  const id = fila.mailbox_id;
  const preparado = await prepararBuzon(id);
  if (!preparado) return 'borrado';
  const { cuenta, usuarios } = preparado;
  const creado = { contactos: 0, grupos: 0, identidades: 0 };
  if (usuarios.length === 0) return creado;

  // Una copia de una versión anterior: sin seguimiento, desde que terminó.
  const legado = fila.seguimiento === null && (fila.contactos_at !== null || fila.identidades_at !== null);
  const desde = legado
    ? Math.floor(Math.min(fila.contactos_at ?? Infinity, fila.identidades_at ?? Infinity) / 1000)
    : (fila.roundcube_desde ?? 0);
  const resumen = validar(
    resumenExportadoSchema,
    await pedirExportador({ que: 'resumen', usuarios, ...(desde > 0 ? { desde } : {}) }),
  );
  exportadorResponde();
  if (resumen.ahora === undefined || (legado && resumen.filas.some((f) => !f.previos))) {
    // Un exportador de antes de esta versión (el webmail sin recrear): no sabe filtrar.
    throw new EsperaDelBuzon('El exportador de Roundcube no admite aún la copia de los cambios: recrea el webmail.', CADA_INCREMENTAL_MS);
  }
  const ahora = resumen.ahora;

  let seg = leerSeguimiento(fila.seguimiento);
  if (!seg) {
    // Lo que ya existía cuando terminó la copia anterior (y no se ha cambiado
    // desde) cuenta como visto: si falta en el motor, el titular lo borró.
    seg = { vistos: {} };
    if (legado) {
      for (const f of resumen.filas) {
        seg.vistos[String(f.fila)] = { c: f.previos!.contactos, g: f.previos!.grupos, i: f.previos!.identidades };
      }
    }
  }
  const guardar = () => {
    db.prepare(
      'UPDATE roundcube_traspasos SET seguimiento = ?, roundcube_desde = COALESCE(roundcube_desde, ?), updated_at = ? WHERE mailbox_id = ?',
    ).run(JSON.stringify(seg), desde > 0 ? desde : null, now(), id);
  };

  exigirMotorLibre();
  try {
    const r = await copiarContactos(cuenta, id, usuarios, resumen, seg, desde);
    conDatos(detalle, {
      contactos: r.contactos,
      contactosActualizados: r.contactosActualizados,
      grupos: r.grupos,
      gruposActualizados: r.gruposActualizados,
      omitidos: r.omitidos,
      fotosOmitidas: r.fotosOmitidas,
    });
    creado.contactos = r.contactos;
    creado.grupos = r.grupos;
  } finally {
    guardar();
  }
  exigirMotorLibre();
  try {
    // Sin las direcciones anteriores: mailway_cuentas ya pasa la identidad a
    // la dirección vigente al acceder, y aquí solo vienen las cambiadas.
    const r = await copiarIdentidades(cuenta, id, resumen, seg, []);
    conDatos(detalle, {
      identidades: r.identidades,
      identidadesActualizadas: r.identidadesActualizadas,
      identidadesOmitidas: r.omitidas,
      firmasRecortadas: r.recortadas,
    });
    creado.identidades = r.identidades;
  } finally {
    guardar();
  }
  // Todo copiado: la próxima vez, solo lo cambiado desde este resumen.
  db.prepare('UPDATE roundcube_traspasos SET roundcube_desde = ? WHERE mailbox_id = ?').run(ahora, id);
  return creado;
}

let trabajando: Promise<void> | null = null;
let otraVuelta = false;
let temporizador: NodeJS.Timeout | null = null;
const pausa = { hasta: 0, fallos: 0 };

function exportadorResponde(): void {
  if (pausa.fallos > 0) {
    pausa.fallos = 0;
    pausa.hasta = 0;
  }
  resolveAlert(ALERTA_EXPORTADOR, { notify: true, what: 'copia de los datos de Roundcube' });
}

function pausar(err: ErrorGeneral): void {
  pausa.fallos++;
  const espera = err.codigo === 'motor_mantenimiento' ? PAUSAS_MS[0]! : PAUSAS_MS[Math.min(pausa.fallos, PAUSAS_MS.length) - 1]!;
  pausa.hasta = Date.now() + espera;
  if (err.avisar && pausa.fallos >= FALLOS_PARA_AVISAR) {
    fireAlert({
      severity: 'warning',
      type: TIPO_ALERTA,
      dedupeKey: ALERTA_EXPORTADOR,
      title: 'No se pueden copiar los datos de Roundcube a Bulwark',
      message: `Los contactos, las identidades y las firmas de los buzones que pasan a Bulwark se copian desde Roundcube, y en este momento no es posible: ${err.message}`,
      remedy:
        'Los datos siguen en Roundcube y se copiarán automáticamente cuando sea posible. Comprueba que el panel y el webmail tienen el mismo MAILWAY_WEBMAIL_TOKEN y recrea el webmail con el compose actual (docker compose -f deploy/docker-compose.mail.yml up -d mailway-webmail): su exportador escucha en el puerto 8081 de la red interna.',
    });
  }
}

function siguientePendiente(): FilaTraspaso | null {
  return (
    (db
      .prepare(
        `SELECT ${COLUMNAS_FILA}
         FROM roundcube_traspasos WHERE estado = 'pendiente' AND siguiente_intento <= ?
         ORDER BY siguiente_intento, created_at, mailbox_id LIMIT 1`,
      )
      .get(Date.now()) as FilaTraspaso | undefined) ?? null
  );
}

/** Un buzón ya copiado que ha usado Roundcube hace poco y al que le toca mirar qué ha cambiado. */
function siguienteConCambios(): FilaTraspaso | null {
  const t = Date.now();
  return (
    (db
      .prepare(
        `SELECT ${COLUMNAS_FILA}
         FROM roundcube_traspasos
         WHERE estado IN ('hecho', 'sin_datos') AND anterior_at >= ? AND siguiente_intento <= ?
         ORDER BY siguiente_intento, mailbox_id LIMIT 1`,
      )
      .get(t - DIAS_DISENO_ANTERIOR * 86_400_000, t) as FilaTraspaso | undefined) ?? null
  );
}

function clienteDe(mailboxId: string): string | null {
  return leerBuzon(mailboxId)?.client_id ?? null;
}

function direccionDe(mailboxId: string): string | null {
  const buzon = leerBuzon(mailboxId);
  return buzon ? `${buzon.local_part}@${buzon.domain}` : null;
}

async function procesar(fila: FilaTraspaso): Promise<'seguir' | 'parar'> {
  return fila.estado === 'pendiente' ? procesarCopia(fila) : procesarCambios(fila);
}

async function procesarCopia(fila: FilaTraspaso): Promise<'seguir' | 'parar'> {
  const id = fila.mailbox_id;
  const clientId = clienteDe(id);
  if (!clientId || motorCorreoWebDe(clientId) !== 'bulwark') {
    // Volvió a Roundcube (o el buzón ya no existe): si vuelve a Bulwark se anota otra vez.
    db.prepare("DELETE FROM roundcube_traspasos WHERE mailbox_id = ? AND estado = 'pendiente'").run(id);
    return 'seguir';
  }
  try {
    const r = await traspasarBuzon(fila);
    if (r.estado === 'borrado') {
      db.prepare('DELETE FROM roundcube_traspasos WHERE mailbox_id = ?').run(id);
      return 'seguir';
    }
    // Lo cambiado después en Roundcube se mira, como pronto, dentro de una hora.
    db.prepare(
      `UPDATE roundcube_traspasos SET estado = ?, ultimo_error = NULL, siguiente_intento = ?, updated_at = ?
       WHERE mailbox_id = ?`,
    ).run(r.estado, Date.now() + CADA_INCREMENTAL_MS, now(), id);
    const d = r.detalle;
    const copiado =
      (d.contactos ?? 0) + (d.grupos ?? 0) + (d.identidades ?? 0) + (d.contactosActualizados ?? 0) +
      (d.gruposActualizados ?? 0) + (d.identidadesActualizadas ?? 0);
    if (copiado > 0) auditSystem('mailbox.roundcube_copied', { email: direccionDe(id), ...d }, clientId);
    return 'seguir';
  } catch (err) {
    if (err instanceof ErrorGeneral) {
      pausar(err);
      return 'parar';
    }
    if (err instanceof EsperaDelBuzon) {
      db.prepare('UPDATE roundcube_traspasos SET siguiente_intento = ?, ultimo_error = ?, updated_at = ? WHERE mailbox_id = ?').run(
        Date.now() + err.ms,
        err.message.slice(0, 500),
        now(),
        id,
      );
      return 'seguir';
    }
    const mensaje = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const intentos = fila.intentos + 1;
    if (intentos >= MAX_INTENTOS) {
      db.prepare(
        `UPDATE roundcube_traspasos SET estado = 'fallido', intentos = ?, ultimo_error = ?, updated_at = ? WHERE mailbox_id = ?`,
      ).run(intentos, mensaje, now(), id);
      fireAlert({
        severity: 'warning',
        type: TIPO_ALERTA,
        clientId,
        dedupeKey: alertaCliente(clientId),
        title: 'No se han podido copiar algunos datos de Roundcube',
        message: `Tras ${intentos} intentos no se han podido copiar a Bulwark los contactos, las identidades o las firmas de ${direccionDe(id) ?? 'un buzón'}. Último error: ${mensaje}`,
        remedy:
          'Los datos siguen en Roundcube. Para volver a intentarlo con los buzones que fallaron, elige otra vez Bulwark para este cliente: los datos ya copiados no se duplican.',
      });
    } else {
      db.prepare(
        `UPDATE roundcube_traspasos SET intentos = ?, siguiente_intento = ?, ultimo_error = ?, updated_at = ? WHERE mailbox_id = ?`,
      ).run(intentos, Date.now() + ESPERAS_MS[Math.min(intentos, ESPERAS_MS.length) - 1]!, mensaje, now(), id);
    }
    return 'seguir';
  }
}

/**
 * Lo cambiado después en Roundcube de un buzón ya copiado. Sin intentos ni
 * avisos: un fallo queda en ultimo_error y se vuelve a mirar en una hora; lo
 * que no se copie hoy sigue en Roundcube. Solo deja actividad si ha copiado
 * algo.
 */
async function procesarCambios(fila: FilaTraspaso): Promise<'seguir' | 'parar'> {
  const id = fila.mailbox_id;
  const clientId = clienteDe(id);
  if (!clientId) {
    db.prepare('DELETE FROM roundcube_traspasos WHERE mailbox_id = ?').run(id);
    return 'seguir';
  }
  const despues = (ms: number, error: string | null) =>
    db
      .prepare('UPDATE roundcube_traspasos SET siguiente_intento = ?, ultimo_error = ?, updated_at = ? WHERE mailbox_id = ?')
      .run(Date.now() + ms, error === null ? null : error.slice(0, 500), now(), id);
  // Con Roundcube como correo web no hay nada que llevar a Bulwark (si vuelve, se mira lo de este tiempo).
  if (motorCorreoWebDe(clientId) !== 'bulwark') {
    despues(CADA_INCREMENTAL_MS, null);
    return 'seguir';
  }
  const detalle: Record<string, number> = {};
  try {
    const r = await importarCambiosBuzon(fila, detalle);
    if (r === 'borrado') {
      db.prepare('DELETE FROM roundcube_traspasos WHERE mailbox_id = ?').run(id);
      return 'seguir';
    }
    db.prepare(
      `UPDATE roundcube_traspasos
       SET estado = CASE WHEN ? > 0 THEN 'hecho' ELSE estado END,
           contactos = contactos + ?, grupos = grupos + ?, identidades = identidades + ?,
           ultimo_error = NULL, siguiente_intento = ?, updated_at = ?
       WHERE mailbox_id = ?`,
    ).run(
      r.contactos + r.grupos + r.identidades,
      r.contactos,
      r.grupos,
      r.identidades,
      Date.now() + CADA_INCREMENTAL_MS,
      now(),
      id,
    );
    return 'seguir';
  } catch (err) {
    if (err instanceof ErrorGeneral) {
      pausar(err);
      return 'parar';
    }
    if (err instanceof EsperaDelBuzon) despues(err.ms, err.message);
    else despues(CADA_INCREMENTAL_MS, err instanceof Error ? err.message : String(err));
    return 'seguir';
  } finally {
    const copiado =
      (detalle.contactos ?? 0) + (detalle.contactosActualizados ?? 0) + (detalle.grupos ?? 0) + (detalle.gruposActualizados ?? 0) +
      (detalle.identidades ?? 0) + (detalle.identidadesActualizadas ?? 0);
    if (copiado > 0) {
      try {
        auditSystem('mailbox.roundcube_copied', { email: direccionDe(id), cambiosRoundcube: true, ...detalle }, clientId);
      } catch {
        // La actividad no para el trabajo.
      }
    }
  }
}

async function ciclo(): Promise<void> {
  for (;;) {
    if (Date.now() < pausa.hasta) return;
    // Primero las primeras copias; después, lo cambiado en los buzones que usan Roundcube.
    const fila = siguientePendiente() ?? siguienteConCambios();
    if (!fila) return;
    if ((await procesar(fila)) === 'parar') return;
  }
}

function programarSiguiente(): void {
  if (temporizador) clearTimeout(temporizador);
  temporizador = null;
  // Solo las primeras copias: lo cambiado después lo reanuda el vigilante.
  const fila = db
    .prepare("SELECT MIN(siguiente_intento) AS t FROM roundcube_traspasos WHERE estado = 'pendiente'")
    .get() as { t: number | null };
  if (fila.t === null) return;
  const cuando = Math.max(fila.t, pausa.hasta);
  // Un tope para no depender de un temporizador de días; el vigilante también lo reanuda.
  const espera = Math.min(Math.max(cuando - Date.now(), 1_000), 6 * 3_600_000);
  temporizador = setTimeout(() => {
    temporizador = null;
    despertar();
  }, espera);
  temporizador.unref();
}

function despertar(): void {
  if (trabajando) {
    otraVuelta = true;
    return;
  }
  if (temporizador) clearTimeout(temporizador);
  temporizador = null;
  trabajando = (async () => {
    // Al siguiente turno: la ruta que lo programó termina antes.
    await new Promise((r) => setImmediate(r));
    await ciclo();
  })()
    .catch((err) => {
      // Nunca llega a ninguna ruta; queda en el registro.
      console.error('traspaso de Roundcube:', err instanceof Error ? err.message : err);
    })
    .finally(() => {
      trabajando = null;
      if (otraVuelta) {
        otraVuelta = false;
        despertar();
      } else {
        try {
          programarSiguiente();
        } catch {
          // Sin base (cierre): nada que programar.
        }
      }
    });
}

/* ------------------------------- Lo que se usa ------------------------------- */

/**
 * Copia en segundo plano los contactos, grupos, identidades y firmas de
 * Roundcube de cada buzón del cliente al motor, donde los lee el correo web
 * nuevo. Llamar justo después de pasar el cliente a Bulwark. No lanza ni
 * espera; solo hace algo si el cliente tiene elegido Bulwark. Una vez por
 * buzón: lo ya copiado no se repite (ni se resucita lo que el titular borró
 * después); los que fallaron o no tenían datos se vuelven a intentar. Si el
 * cliente vuelve de Roundcube, lo que sus titulares crearon o cambiaron allí
 * desde la copia se copia también (como tras usar Roundcube dentro de Bulwark).
 */
export function programarTraspasoRoundcube(clientId: string): void {
  try {
    if (motorCorreoWebDe(clientId) !== 'bulwark') return;
    const t = now();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO roundcube_traspasos (mailbox_id, client_id, created_at, updated_at)
         SELECT m.id, d.client_id, ?, ? FROM mailboxes m JOIN domains d ON d.id = m.domain_id
         WHERE d.client_id = ?
         ON CONFLICT(mailbox_id) DO NOTHING`,
      ).run(t, t, clientId);
      db.prepare(
        `UPDATE roundcube_traspasos
         SET estado = 'pendiente', intentos = 0, siguiente_intento = 0, ultimo_error = NULL, updated_at = ?
         WHERE client_id = ? AND estado IN ('fallido', 'sin_datos')`,
      ).run(t, clientId);
      // Volvió de Roundcube después de la última copia (bulwark_desde es
      // cuándo pasó a Bulwark): a mirar lo cambiado en ese tiempo.
      // Sin adelantar la próxima vuelta: como pronto, una hora tras la copia.
      db.prepare(
        `UPDATE roundcube_traspasos SET anterior_at = ?
         WHERE client_id = ? AND estado = 'hecho'
           AND (SELECT bulwark_desde FROM clients WHERE id = ?) >
               COALESCE(roundcube_desde * 1000, contactos_at, identidades_at, 0)`,
      ).run(t, clientId, clientId);
    })();
    resolveAlert(alertaCliente(clientId));
  } catch (err) {
    console.error('traspaso de Roundcube:', err instanceof Error ? err.message : err);
    return;
  }
  despertar();
}

/**
 * Reanuda lo pendiente (al arrancar y desde el vigilante): las primeras
 * copias y lo cambiado en Roundcube de los buzones a los que les toca. Sin
 * nada que hacer no hace nada; durante una pausa, espera a que termine.
 */
export function reanudarTraspasosRoundcube(): void {
  try {
    if (Date.now() < pausa.hasta) return;
    if (!siguientePendiente() && !siguienteConCambios()) return;
  } catch {
    return;
  }
  despertar();
}

/**
 * El titular ha accedido a Roundcube (dentro de Bulwark) de un buzón cuyo
 * cliente usa Bulwark: desde ahora y durante 30 días, lo que
 * cree o cambie allí se copia también, como mucho una vez por hora. Lo llama
 * la ruta de acceso del webmail, así que solo anota (sin motor ni
 * exportador) y nunca lanza: el acceso no depende de esto.
 */
export function anotarDisenoAnterior(usuario: string): void {
  try {
    const buzon = resolverBuzon(usuario.trim().toLowerCase());
    if (!buzon || motorCorreoWebDe(buzon.clientId) !== 'bulwark') return;
    const t = now();
    // Sin fila (el buzón no pasó por la primera copia): nace sin datos y su
    // primera vuelta lo mira todo.
    db.prepare(
      `INSERT INTO roundcube_traspasos (mailbox_id, client_id, estado, anterior_at, created_at, updated_at)
       VALUES (?, ?, 'sin_datos', ?, ?, ?)
       ON CONFLICT(mailbox_id) DO UPDATE SET anterior_at = excluded.anterior_at`,
    ).run(buzon.mailboxId, buzon.clientId, t, t, t);
  } catch (err) {
    console.error('traspaso de Roundcube:', err instanceof Error ? err.message : err);
  }
}

export interface EstadoTraspasoRoundcube {
  pendientes: number;
  hechos: number;
  sinDatos: number;
  fallidos: number;
  contactos: number;
  grupos: number;
  identidades: number;
}

/** Resumen del traspaso de un cliente (para el panel). */
export function estadoTraspasoRoundcube(clientId: string): EstadoTraspasoRoundcube {
  const fila = db
    .prepare(
      `SELECT
         SUM(estado = 'pendiente') AS pendientes, SUM(estado = 'hecho') AS hechos,
         SUM(estado = 'sin_datos') AS sinDatos, SUM(estado = 'fallido') AS fallidos,
         SUM(contactos) AS contactos, SUM(grupos) AS grupos, SUM(identidades) AS identidades
       FROM roundcube_traspasos WHERE client_id = ?`,
    )
    .get(clientId) as Record<keyof EstadoTraspasoRoundcube, number | null>;
  return {
    pendientes: fila.pendientes ?? 0,
    hechos: fila.hechos ?? 0,
    sinDatos: fila.sinDatos ?? 0,
    fallidos: fila.fallidos ?? 0,
    contactos: fila.contactos ?? 0,
    grupos: fila.grupos ?? 0,
    identidades: fila.identidades ?? 0,
  };
}

/** Espera a que el trabajador termine lo que tiene a mano (pruebas y herramientas). */
export async function esperarTraspasosRoundcube(): Promise<void> {
  while (trabajando) await trabajando;
}

/** Olvida la pausa (y, salvo `soloPausa`, los fallos seguidos) y el temporizador (pruebas). */
export function reiniciarTraspasosParaPruebas(opciones: { soloPausa?: boolean } = {}): void {
  pausa.hasta = 0;
  if (!opciones.soloPausa) pausa.fallos = 0;
  if (temporizador) clearTimeout(temporizador);
  temporizador = null;
}
