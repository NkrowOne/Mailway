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
  claveDeTarjeta,
  identidadesParaMotor,
  paginaExportadaSchema,
  planIdentidades,
  resumenExportadoSchema,
  tarjetaDeContacto,
  tarjetaDeGrupo,
  uidTraspaso,
  type CambiosIdentidad,
  type IdentidadMotor,
  type IdentidadNueva,
  type ResumenExportado,
} from './traspasodatos';
import { motorCorreoWebDe } from './webmailmotor';

/*
 * Traspaso de Roundcube al correo web nuevo (Bulwark).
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
            reject(new ErrorGeneral('El exportador de Roundcube ha cortado la respuesta.', 'exportador_inalcanzable', true));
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
        : 'El webmail no tiene el exportador del traspaso (deploy/roundcube/traspaso): hay que recrear su contenedor con el compose actual.',
      'exportador_no_disponible',
      true,
    );
  }
  return new ErrorGeneral(
    `El exportador de Roundcube rechaza la petición (HTTP ${estado}): tiene que llegarle directamente por la red interna, sin proxy.`,
    'exportador_acceso',
    true,
  );
}

/* ---------------------------------- Destino ---------------------------------- */

export interface TarjetaExistente {
  uid: string;
  kind: string;
  clave: string | null;
  nombre: string;
}

export type ResultadoTarjeta = { ok: true } | { ok: false; duplicada: boolean; motivo: string };

/** La cuenta del buzón en el motor, donde se escriben los datos. */
export interface CuentaDestino {
  /** Direcciones de la cuenta (las únicas que admite una identidad). */
  direcciones: string[];
  libreta(): Promise<string>;
  tarjetas(): Promise<TarjetaExistente[]>;
  crearTarjetas(tarjetas: Record<string, unknown>[]): Promise<ResultadoTarjeta[]>;
  identidades(): Promise<IdentidadMotor[]>;
  aplicarIdentidades(crear: IdentidadNueva[], actualizar: { id: string; cambios: CambiosIdentidad }[]): Promise<{ hechas: number; rechazadas: string[] }>;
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

  private async llamar(using: string[], llamadas: [string, Record<string, unknown>, string][]): Promise<Map<string, Record<string, unknown>>> {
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

  async tarjetas(): Promise<TarjetaExistente[]> {
    const salida: TarjetaExistente[] = [];
    let posicion = 0;
    for (let vuelta = 0; vuelta < 400; vuelta++) {
      const r = await this.llamar(USING_CONTACTOS, [
        ['ContactCard/query', { accountId: this.cuentaId, position: posicion, limit: 500, calculateTotal: true }, 'q'],
        [
          'ContactCard/get',
          {
            accountId: this.cuentaId,
            '#ids': { resultOf: 'q', name: 'ContactCard/query', path: '/ids' },
            properties: ['uid', 'kind', 'name', 'emails', 'phones'],
          },
          'g',
        ],
      ]);
      const ids = (r.get('q')?.ids ?? []) as string[];
      const total = Number(r.get('q')?.total ?? 0);
      for (const t of (r.get('g')?.list ?? []) as Record<string, any>[]) {
        salida.push({
          uid: typeof t.uid === 'string' ? t.uid : '',
          kind: typeof t.kind === 'string' ? t.kind : 'individual',
          clave: claveDeTarjeta(t),
          nombre: typeof t.name?.full === 'string' ? t.name.full : '',
        });
      }
      posicion += ids.length;
      if (ids.length === 0 || posicion >= total) break;
    }
    return salida;
  }

  async crearTarjetas(tarjetas: Record<string, unknown>[]): Promise<ResultadoTarjeta[]> {
    const create = Object.fromEntries(tarjetas.map((t, i) => [`t${i}`, t]));
    const r = await this.llamar(USING_CONTACTOS, [['ContactCard/set', { accountId: this.cuentaId, create }, 's']]);
    const res = r.get('s') ?? {};
    const creadas = (res.created ?? {}) as Record<string, unknown>;
    const rechazadas = (res.notCreated ?? {}) as Record<string, { type?: string; description?: string }>;
    return tarjetas.map((_, i) => {
      if (`t${i}` in creadas) return { ok: true } as const;
      const e = rechazadas[`t${i}`];
      const motivo = `${e?.type ?? 'desconocido'}${e?.description ? `: ${e.description}` : ''}`;
      // Stalwart: «Contact with UID … already exists».
      return { ok: false, duplicada: /already exists/i.test(e?.description ?? ''), motivo } as const;
    });
  }

  async identidades(): Promise<IdentidadMotor[]> {
    const r = await this.llamar(USING_IDENTIDADES, [['Identity/get', { accountId: this.cuentaId }, 'i']]);
    return ((r.get('i')?.list ?? []) as Record<string, any>[]).map((i) => ({
      id: String(i.id),
      name: typeof i.name === 'string' ? i.name : '',
      email: typeof i.email === 'string' ? i.email.toLowerCase() : '',
      replyTo: Array.isArray(i.replyTo) ? i.replyTo : null,
      bcc: Array.isArray(i.bcc) ? i.bcc : null,
      textSignature: typeof i.textSignature === 'string' ? i.textSignature : '',
      htmlSignature: typeof i.htmlSignature === 'string' ? i.htmlSignature : '',
    }));
  }

  async aplicarIdentidades(
    crear: IdentidadNueva[],
    actualizar: { id: string; cambios: CambiosIdentidad }[],
  ): Promise<{ hechas: number; rechazadas: string[] }> {
    if (!crear.length && !actualizar.length) return { hechas: 0, rechazadas: [] };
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
    const hechas = Object.keys(res.created ?? {}).length + Object.keys(res.updated ?? {}).length;
    return { hechas, rechazadas: motivos };
  }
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

/**
 * Destino en memoria: el del motor de demostración (que no tiene JMAP) y el
 * de las pruebas, que leen lo escrito y simulan fallos con `fallo`.
 */
export class DestinoMemoria implements DestinoTraspaso {
  readonly cuentas = new Map<
    string,
    { direcciones: string[]; libreta: string; tarjetas: Record<string, any>[]; identidades: IdentidadMotor[] }
  >();
  /** Si devuelve un error, la operación lo lanza (pruebas). */
  fallo: ((operacion: string) => Error | null) | null = null;
  private siguiente = 1;

  private comprobar(operacion: string): void {
    const e = this.fallo?.(operacion);
    if (e) throw e;
  }

  /** La cuenta en memoria de una dirección (pruebas). */
  de(direccion: string) {
    for (const c of this.cuentas.values()) if (c.direcciones.includes(direccion.toLowerCase())) return c;
    return null;
  }

  vaciar(): void {
    this.cuentas.clear();
    this.fallo = null;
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
        return cuenta.tarjetas.map((t) => ({
          uid: t.uid,
          kind: t.kind ?? 'individual',
          clave: claveDeTarjeta(t),
          nombre: t.name?.full ?? '',
        }));
      },
      async crearTarjetas(tarjetas) {
        yo.comprobar('crearTarjetas');
        return tarjetas.map((t) => {
          if (cuenta.tarjetas.some((x) => x.uid === t.uid)) {
            return { ok: false, duplicada: true, motivo: 'invalidProperties: already exists' } as const;
          }
          cuenta.tarjetas.push(structuredClone(t));
          return { ok: true } as const;
        });
      },
      async identidades() {
        yo.comprobar('identidades');
        return cuenta.identidades.map((i) => ({ ...i }));
      },
      async aplicarIdentidades(crear, actualizar) {
        yo.comprobar('aplicarIdentidades');
        const rechazadas: string[] = [];
        let hechas = 0;
        for (const n of crear) {
          if (!cuenta.direcciones.includes(n.email)) {
            rechazadas.push('invalidProperties: E-mail address not configured for this account.');
            continue;
          }
          cuenta.identidades.push({
            id: `id-${yo.siguiente++}`,
            name: n.name,
            email: n.email,
            replyTo: n.replyTo,
            bcc: n.bcc,
            textSignature: n.textSignature,
            htmlSignature: n.htmlSignature,
          });
          hechas++;
        }
        for (const a of actualizar) {
          const i = cuenta.identidades.find((x) => x.id === a.id);
          if (!i) {
            rechazadas.push('notFound');
            continue;
          }
          Object.assign(i, a.cambios);
          hechas++;
        }
        return { hechas, rechazadas };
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
    throw new ErrorGeneral('El servidor de correo no es Stalwart 0.16.', 'motor_sin_jmap', false);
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
  grupos: number;
  omitidos: number;
  fotosOmitidas: number;
}

async function copiarContactos(
  cuenta: CuentaDestino,
  mailboxId: string,
  usuarios: Ventana[],
  resumen: ResumenExportado,
): Promise<Copiado> {
  const resultado: Copiado = { contactos: 0, grupos: 0, omitidos: 0, fotosOmitidas: 0 };
  const hayContactos = resumen.filas.some((f) => f.contactos > 0);
  if (!hayContactos && resumen.grupos.length === 0) return resultado;

  const libreta = await cuenta.libreta();
  const existentes = await cuenta.tarjetas();
  const uids = new Set(existentes.map((t) => t.uid));
  const porClave = new Map<string, string>();
  for (const t of existentes) if (t.kind !== 'group' && t.clave) porClave.set(t.clave, t.uid);
  const gruposPorNombre = new Set(existentes.filter((t) => t.kind === 'group').map((t) => t.nombre.trim().toLowerCase()));
  /** contact_id de Roundcube (por fila) → UID de su tarjeta en el motor. */
  const uidDe = new Map<string, string>();

  let lote: Record<string, unknown>[] = [];
  let bytes = 0;
  const escribir = async () => {
    if (!lote.length) return;
    const tarjetas = lote;
    lote = [];
    bytes = 0;
    const res = await cuenta.crearTarjetas(tarjetas);
    for (let i = 0; i < tarjetas.length; i++) {
      const r = res[i]!;
      if (r.ok) resultado.contactos++;
      else if (!r.duplicada) {
        // Una tarjeta que el motor no admite (con foto, se prueba sin ella).
        const t = tarjetas[i]!;
        if (t.media) {
          const { media: _foto, ...sinFoto } = t;
          const otra = (await cuenta.crearTarjetas([sinFoto]))[0]!;
          if (otra.ok) {
            resultado.contactos++;
            resultado.fotosOmitidas++;
            continue;
          }
        }
        resultado.omitidos++;
        uids.delete(String(t.uid));
      }
    }
  };

  for (const fila of resumen.filas) {
    if (fila.contactos === 0) continue;
    let despuesDe = 0;
    for (let vuelta = 0; vuelta < 10_000; vuelta++) {
      const pagina = validar(
        paginaExportadaSchema,
        await pedirExportador({ que: 'contactos', usuarios, fila: fila.fila, despuesDe, limite: POR_PAGINA }),
      );
      for (const contacto of pagina.contactos) {
        const uid = uidTraspaso(mailboxId, fila.fila, 'contacto', contacto.id);
        const clave = `${fila.fila}:${contacto.id}`;
        if (uids.has(uid)) {
          uidDe.set(clave, uid);
          continue;
        }
        const tarjeta = tarjetaDeContacto(contacto, uid, libreta);
        if (!tarjeta) continue;
        const igual = tarjeta.clave ? porClave.get(tarjeta.clave) : undefined;
        if (igual) {
          uidDe.set(clave, igual);
          continue;
        }
        if (tarjeta.fotoOmitida) resultado.fotosOmitidas++;
        if (tarjeta.clave) porClave.set(tarjeta.clave, uid);
        uids.add(uid);
        uidDe.set(clave, uid);
        const tam = JSON.stringify(tarjeta.datos).length;
        if (lote.length >= POR_ESCRITURA || (lote.length > 0 && bytes + tam > BYTES_POR_ESCRITURA)) await escribir();
        lote.push(tarjeta.datos);
        bytes += tam;
      }
      if (pagina.siguiente === null) break;
      despuesDe = pagina.siguiente;
    }
  }
  await escribir();

  const grupos: Record<string, unknown>[] = [];
  for (const g of resumen.grupos) {
    const uid = uidTraspaso(mailboxId, g.fila, 'grupo', g.id);
    const nombre = g.nombre.trim().toLowerCase();
    if (uids.has(uid) || gruposPorNombre.has(nombre)) continue;
    // Solo miembros con tarjeta en el motor (la copiada o la igual que ya estaba).
    const miembros = [
      ...new Set(g.miembros.map((m) => uidDe.get(`${g.fila}:${m}`)).filter((u): u is string => u !== undefined && uids.has(u))),
    ];
    const tarjeta = tarjetaDeGrupo(g.nombre, uid, miembros, libreta);
    if (!tarjeta) continue;
    gruposPorNombre.add(nombre);
    grupos.push(tarjeta);
  }
  for (let i = 0; i < grupos.length; i += POR_ESCRITURA) {
    const parte = grupos.slice(i, i + POR_ESCRITURA);
    const res = await cuenta.crearTarjetas(parte);
    resultado.grupos += res.filter((r) => r.ok).length;
    resultado.omitidos += res.filter((r) => !r.ok && !r.duplicada).length;
  }
  return resultado;
}

async function copiarIdentidades(
  cuenta: CuentaDestino,
  mailboxId: string,
  resumen: ResumenExportado,
): Promise<{ identidades: number; omitidas: number; recortadas: number }> {
  if (!resumen.identidades.length) return { identidades: 0, omitidas: 0, recortadas: 0 };
  const datos = datosWebmail(mailboxId);
  const { identidades, omitidas } = identidadesParaMotor(resumen.identidades, {
    direcciones: cuenta.direcciones,
    email: datos.email,
    otras: datos.otrasDirecciones,
  });
  if (!identidades.length) return { identidades: 0, omitidas, recortadas: 0 };
  const plan = planIdentidades(await cuenta.identidades(), identidades);
  const res = await cuenta.aplicarIdentidades(plan.crear, plan.actualizar);
  return {
    identidades: res.hechas,
    omitidas: omitidas + res.rechazadas.length,
    recortadas: identidades.filter((i) => i.recortada).length,
  };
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
}

function exigirMotorLibre(): void {
  if (mantenimientoActivo()) {
    throw new ErrorGeneral('El servidor de correo está en mantenimiento.', 'motor_mantenimiento', false);
  }
}

type Resultado = { estado: 'hecho' | 'sin_datos'; detalle: Record<string, number> } | { estado: 'borrado' };

async function traspasarBuzon(fila: FilaTraspaso): Promise<Resultado> {
  const id = fila.mailbox_id;
  exigirMotorLibre();
  const destino = await abrirDestino();
  // El usuario del motor se lee dentro del cerrojo del buzón, con la fila
  // releída; la cuenta se identifica después por su id, que no cambia al
  // renombrarla (actualizar dispositivos), así que el resto va fuera.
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
  if (!preparado) return { estado: 'borrado' };
  const { cuenta, usuarios } = preparado;
  if (!cuenta) throw new ErrorDelBuzon('El buzón no existe en el servidor de correo.', 'motor_sin_cuenta');
  if (usuarios.length === 0) return { estado: 'sin_datos', detalle: {} };

  const resumen = validar(resumenExportadoSchema, await pedirExportador({ que: 'resumen', usuarios }));
  exportadorResponde();
  if (resumen.filas.length === 0) return { estado: 'sin_datos', detalle: {} };

  const detalle: Record<string, number> = {};
  if (fila.contactos_at === null) {
    exigirMotorLibre();
    const r = await copiarContactos(cuenta, id, usuarios, resumen);
    db.prepare(
      'UPDATE roundcube_traspasos SET contactos = ?, grupos = ?, contactos_at = ?, updated_at = ? WHERE mailbox_id = ?',
    ).run(r.contactos, r.grupos, now(), now(), id);
    Object.assign(detalle, r);
  }
  if (fila.identidades_at === null) {
    exigirMotorLibre();
    const r = await copiarIdentidades(cuenta, id, resumen);
    db.prepare('UPDATE roundcube_traspasos SET identidades = ?, identidades_at = ?, updated_at = ? WHERE mailbox_id = ?').run(
      r.identidades,
      now(),
      now(),
      id,
    );
    detalle.identidades = r.identidades;
    detalle.identidadesOmitidas = r.omitidas;
    detalle.firmasRecortadas = r.recortadas;
  }
  return { estado: 'hecho', detalle };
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
      title: 'No se pueden copiar los datos de Roundcube al correo web nuevo',
      message: `Los contactos, las identidades y las firmas de los buzones que pasan al correo web nuevo se copian desde Roundcube, y ahora no se puede: ${err.message}`,
      remedy:
        'Los datos siguen en Roundcube y se copiarán solos cuando se pueda. Comprueba que el panel y el webmail tienen el mismo MAILWAY_WEBMAIL_TOKEN y recrea el webmail con el compose actual (docker compose -f deploy/docker-compose.mail.yml up -d mailway-webmail): su exportador escucha en el puerto 8081 de la red interna.',
    });
  }
}

function siguientePendiente(): FilaTraspaso | null {
  return (
    (db
      .prepare(
        `SELECT mailbox_id, client_id, estado, intentos, contactos, grupos, identidades, contactos_at, identidades_at
         FROM roundcube_traspasos WHERE estado = 'pendiente' AND siguiente_intento <= ?
         ORDER BY siguiente_intento, created_at, mailbox_id LIMIT 1`,
      )
      .get(Date.now()) as FilaTraspaso | undefined) ?? null
  );
}

function clienteDe(mailboxId: string): string | null {
  return leerBuzon(mailboxId)?.client_id ?? null;
}

async function procesar(fila: FilaTraspaso): Promise<'seguir' | 'parar'> {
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
    db.prepare(
      `UPDATE roundcube_traspasos SET estado = ?, ultimo_error = NULL, siguiente_intento = 0, updated_at = ?
       WHERE mailbox_id = ?`,
    ).run(r.estado, now(), id);
    const copiado = (r.detalle.contactos ?? 0) + (r.detalle.grupos ?? 0) + (r.detalle.identidades ?? 0);
    if (copiado > 0) {
      const buzon = leerBuzon(id);
      auditSystem(
        'mailbox.roundcube_copied',
        { email: buzon ? `${buzon.local_part}@${buzon.domain}` : null, ...r.detalle },
        clientId,
      );
    }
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
      const buzon = leerBuzon(id);
      fireAlert({
        severity: 'warning',
        type: TIPO_ALERTA,
        clientId,
        dedupeKey: alertaCliente(clientId),
        title: 'No se han podido copiar algunos datos de Roundcube',
        message: `Tras ${intentos} intentos no se han podido copiar al correo web nuevo los contactos, las identidades o las firmas de ${buzon ? `${buzon.local_part}@${buzon.domain}` : 'un buzón'}. Último error: ${mensaje}`,
        remedy:
          'Los datos siguen en Roundcube. Para volver a intentarlo con los buzones que fallaron, elige otra vez el correo web nuevo para este cliente: lo ya copiado no se duplica.',
      });
    } else {
      db.prepare(
        `UPDATE roundcube_traspasos SET intentos = ?, siguiente_intento = ?, ultimo_error = ?, updated_at = ? WHERE mailbox_id = ?`,
      ).run(intentos, Date.now() + ESPERAS_MS[Math.min(intentos, ESPERAS_MS.length) - 1]!, mensaje, now(), id);
    }
    return 'seguir';
  }
}

async function ciclo(): Promise<void> {
  for (;;) {
    if (Date.now() < pausa.hasta) return;
    const fila = siguientePendiente();
    if (!fila) return;
    if ((await procesar(fila)) === 'parar') return;
  }
}

function programarSiguiente(): void {
  if (temporizador) clearTimeout(temporizador);
  temporizador = null;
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
 * después); los que fallaron o no tenían datos se vuelven a intentar.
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
    })();
    resolveAlert(alertaCliente(clientId));
  } catch (err) {
    console.error('traspaso de Roundcube:', err instanceof Error ? err.message : err);
    return;
  }
  despertar();
}

/**
 * Reanuda lo pendiente (al arrancar y desde el vigilante). Sin pendientes no
 * hace nada; durante una pausa, espera a que termine.
 */
export function reanudarTraspasosRoundcube(): void {
  try {
    const hay = db
      .prepare("SELECT 1 FROM roundcube_traspasos WHERE estado = 'pendiente' AND siguiente_intento <= ? LIMIT 1")
      .get(Date.now());
    if (!hay || Date.now() < pausa.hasta) return;
  } catch {
    return;
  }
  despertar();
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
