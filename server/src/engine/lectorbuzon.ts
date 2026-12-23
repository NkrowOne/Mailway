import { upstream } from '../core/errors';
import type { EstadoMensaje } from '../core/mbox';

/**
 * Lee el correo de un buzón por JMAP (RFC 8621), igual en Stalwart 0.15, 0.16
 * y 1.x. Entra con las credenciales del buzón, no con las de administración:
 * solo puede ver el suyo. Aparte del driver del motor, que nunca lee correo.
 *
 * Los mensajes pequeños se piden por lotes: el motor limita las peticiones por
 * minuto y de uno en uno un buzón normal tardaría horas. Los grandes, uno a
 * uno y según se van enviando. En memoria hay como mucho un lote.
 */

export interface CarpetaBuzon {
  id: string;
  /** Nombre con el de sus carpetas superiores, de fuera adentro. */
  ruta: string[];
  mensajes: number;
}

export interface MensajeBuzon {
  estado: EstadoMensaje;
  datos: AsyncIterable<Buffer>;
}

export interface LectorBuzon {
  carpetas(): Promise<CarpetaBuzon[]>;
  /**
   * `null`, uno que ya no estaba en el buzón al leerlo. Si falta por cualquier
   * otro motivo, falla: quien se marcha confía en que la copia está entera.
   */
  mensajes(carpetaId: string): AsyncIterable<MensajeBuzon | null>;
}

const CORE = 'urn:ietf:params:jmap:core';
const CORREO = 'urn:ietf:params:jmap:mail';
const BLOB = 'urn:ietf:params:jmap:blob';

const POR_CONSULTA = 1_000;
const POR_LECTURA = 100;
const MAX_LOTE_BYTES = 4 * 1024 * 1024;
const MAX_EN_LOTE_BYTES = 512 * 1024;
const ESPERA_MS = 60_000;
const REINTENTOS = 8;
/** Veces que se reúne la lista de una carpeta que cambia mientras se pagina, o que no sale entera. */
const INTENTOS_LISTA = 10;
/** Lo que tarda el motor en terminar de indexar lo que acaba de llegar, con margen. */
const ESPERA_LISTA_MS = 500;

/** Los nombres con los que las muestra el correo web, sea cual sea el del motor. */
const NOMBRE_POR_USO: Record<string, string> = {
  inbox: 'Bandeja de entrada',
  drafts: 'Borradores',
  sent: 'Enviados',
  trash: 'Papelera',
  junk: 'Correo no deseado',
  archive: 'Archivo',
};

interface CarpetaJmap {
  id: string;
  name: string;
  parentId: string | null;
  role: string | null;
  totalEmails: number;
}

interface CorreoJmap {
  id: string;
  blobId: string;
  size: number;
  receivedAt: string;
  keywords?: Record<string, boolean>;
}

/** El mensaje nunca lleva lo que responde el motor: podría incluir correo. */
const fallo = () => upstream('El servidor de correo no ha entregado los mensajes.', 'engine_error');

async function* deUnaVez(datos: Buffer): AsyncGenerator<Buffer> {
  yield datos;
}

function estadoDe(c: CorreoJmap): EstadoMensaje {
  const recibido = new Date(c.receivedAt);
  return {
    recibido: Number.isNaN(recibido.getTime()) ? new Date(0) : recibido,
    leido: c.keywords?.$seen === true,
    respondido: c.keywords?.$answered === true,
    destacado: c.keywords?.$flagged === true,
  };
}

export class LectorJmap implements LectorBuzon {
  private cuenta = '';
  private conCorreo: string[] = [];
  private ids: Map<string, string[]> | null = null;

  constructor(
    private readonly base: string,
    private readonly usuario: string,
    private readonly clave: string,
    private readonly senal: AbortSignal,
  ) {}

  private async pedir(ruta: string, cuerpo?: unknown): Promise<Response> {
    for (let intento = 0; ; intento++) {
      let res: Response;
      // El plazo es para empezar a responder: un mensaje grande puede tardar más en llegar.
      const plazo = new AbortController();
      const reloj = setTimeout(() => plazo.abort(), ESPERA_MS);
      try {
        res = await fetch(`${this.base.replace(/\/+$/, '')}${ruta}`, {
          method: cuerpo === undefined ? 'GET' : 'POST',
          headers: {
            authorization: `Basic ${Buffer.from(`${this.usuario}:${this.clave}`).toString('base64')}`,
            ...(cuerpo === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
          signal: AbortSignal.any([this.senal, plazo.signal]),
        });
      } catch {
        this.senal.throwIfAborted();
        throw upstream('No se ha podido conectar con el servidor de correo.', 'engine_unreachable');
      } finally {
        clearTimeout(reloj);
      }
      if ((res.status !== 429 && res.status !== 503) || intento >= REINTENTOS) return res;
      await res.body?.cancel().catch(() => undefined);
      const pedida = Number(res.headers.get('retry-after')) * 1000;
      const espera = pedida > 0 ? Math.min(pedida, 60_000) : 10_000;
      await new Promise((listo) => setTimeout(listo, espera));
      this.senal.throwIfAborted();
    }
  }

  private async llamar<T>(metodo: string, argumentos: Record<string, unknown>, capacidad = CORREO): Promise<T> {
    const res = await this.pedir('/jmap', {
      using: [CORE, capacidad],
      methodCalls: [[metodo, { accountId: this.cuenta, ...argumentos }, 'a']],
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw fallo();
    }
    const respuesta = ((await res.json()) as { methodResponses?: [string, unknown, string][] }).methodResponses?.[0];
    if (!respuesta || respuesta[0] !== metodo) throw fallo();
    return respuesta[1] as T;
  }

  async iniciar(): Promise<void> {
    const res = await this.pedir('/jmap/session');
    const sesion = res.ok ? ((await res.json()) as { primaryAccounts?: Record<string, string> }) : null;
    const cuenta = sesion?.primaryAccounts?.[CORREO];
    if (!cuenta) throw fallo();
    this.cuenta = cuenta;
  }

  async carpetas(): Promise<CarpetaBuzon[]> {
    const { list } = await this.llamar<{ list: CarpetaJmap[] }>('Mailbox/get', {
      ids: null,
      properties: ['id', 'name', 'parentId', 'role', 'totalEmails'],
    });
    const porId = new Map(list.map((c) => [c.id, c]));
    const ruta = (c: CarpetaJmap): string[] => {
      const nombres: string[] = [];
      let actual: CarpetaJmap | undefined = c;
      // El tope corta un ciclo entre carpetas, que no debería existir.
      while (actual && nombres.length < 20) {
        nombres.unshift((actual.role && NOMBRE_POR_USO[actual.role]) || actual.name);
        actual = actual.parentId ? porId.get(actual.parentId) : undefined;
      }
      return nombres;
    };
    this.conCorreo = list.filter((c) => c.totalEmails > 0).map((c) => c.id);
    this.ids = null;
    return list.map((c) => ({ id: c.id, ruta: ruta(c), mensajes: c.totalEmails }));
  }

  /**
   * Las páginas van por posición: si se elimina o se mueve un mensaje entre
   * dos, el siguiente se salta. Cuando el estado cambia, se empieza de nuevo.
   *
   * No se pide ningún orden: el de Stalwart 0.16 varía entre una página y la
   * siguiente mientras indexa lo recién llegado, sin cambiar el estado, y unos
   * mensajes salían dos veces y otros ninguna. Sea cual sea el motor, la lista
   * solo vale si tiene tantos mensajes distintos como dice la consulta.
   */
  private async idsDe(carpetaId: string): Promise<string[]> {
    for (let intento = 0; intento < INTENTOS_LISTA; intento++) {
      const ids = new Set<string>();
      let estado: string | null = null;
      for (let posicion = 0; ; ) {
        const pagina: { ids: string[]; queryState: string; total?: number } = await this.llamar('Email/query', {
          filter: { inMailbox: carpetaId },
          position: posicion,
          limit: POR_CONSULTA,
          calculateTotal: true,
        });
        estado ??= pagina.queryState;
        if (pagina.queryState !== estado) break;
        if (pagina.ids.length === 0) {
          if (ids.size === pagina.total) return [...ids];
          await new Promise((listo) => setTimeout(listo, ESPERA_LISTA_MS));
          this.senal.throwIfAborted();
          break;
        }
        for (const id of pagina.ids) ids.add(id);
        posicion += pagina.ids.length;
      }
    }
    throw fallo();
  }

  /**
   * La lista de todas las carpetas, antes de leer la primera: la descarga puede
   * durar horas y un mensaje que pase de una carpeta sin leer a otra ya leída
   * no saldría en ninguna. Con su identificador se lee aunque se haya movido.
   */
  private async reunirIds(): Promise<Map<string, string[]>> {
    const ids = new Map<string, string[]>();
    for (const id of this.conCorreo) ids.set(id, await this.idsDe(id));
    return ids;
  }

  async *mensajes(carpetaId: string): AsyncGenerator<MensajeBuzon | null> {
    this.ids ??= await this.reunirIds();
    const ids = this.ids.get(carpetaId) ?? [];
    for (let i = 0; i < ids.length; i += POR_LECTURA) {
      const pedidos = ids.slice(i, i + POR_LECTURA);
      const { list, notFound } = await this.llamar<{ list: CorreoJmap[]; notFound?: string[] }>('Email/get', {
        ids: pedidos,
        properties: ['id', 'blobId', 'size', 'receivedAt', 'keywords'],
      });
      const porId = new Map(list.map((c) => [c.id, c]));
      const correos: CorreoJmap[] = [];
      for (const id of pedidos) {
        const correo = porId.get(id);
        if (correo) correos.push(correo);
        else if (notFound?.includes(id)) yield null;
        else throw fallo();
      }
      let lote: CorreoJmap[] = [];
      let bytes = 0;
      for (const correo of correos) {
        const grande = correo.size > MAX_EN_LOTE_BYTES;
        if (lote.length > 0 && (grande || bytes + correo.size > MAX_LOTE_BYTES)) {
          yield* this.leerLote(lote);
          lote = [];
          bytes = 0;
        }
        if (grande) {
          yield* this.leerGrande(correo);
        } else {
          lote.push(correo);
          bytes += correo.size;
        }
      }
      if (lote.length > 0) yield* this.leerLote(lote);
    }
  }

  private async *leerLote(correos: CorreoJmap[]): AsyncGenerator<MensajeBuzon | null> {
    const { list, notFound } = await this.llamar<{
      list: { id: string; 'data:asBase64'?: string | null; isTruncated?: boolean }[];
      notFound?: string[];
    }>(
      'Blob/get',
      { ids: correos.map((c) => c.blobId), properties: ['data:asBase64'] },
      BLOB,
    );
    const porBlob = new Map(list.map((b) => [b.id, b]));
    for (const correo of correos) {
      const blob = porBlob.get(correo.blobId);
      if (!blob && notFound?.includes(correo.blobId)) {
        yield null;
        continue;
      }
      const datos = blob?.['data:asBase64'];
      if (typeof datos !== 'string' || blob?.isTruncated) throw fallo();
      yield { estado: estadoDe(correo), datos: deUnaVez(Buffer.from(datos, 'base64')) };
    }
  }

  private async *leerGrande(correo: CorreoJmap): AsyncGenerator<MensajeBuzon | null> {
    const res = await this.pedir(
      `/jmap/download/${encodeURIComponent(this.cuenta)}/${encodeURIComponent(correo.blobId)}/mensaje.eml`,
    );
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      yield null;
      return;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      throw fallo();
    }
    const cuerpo = res.body;
    yield {
      estado: estadoDe(correo),
      datos: (async function* () {
        for await (const trozo of cuerpo) yield Buffer.from(trozo);
      })(),
    };
  }
}

/** Con el motor de demostración no hay correo: un buzón de ejemplo. */
export const lectorDeDemostracion: LectorBuzon = {
  carpetas: async () => [{ id: 'demo', ruta: ['Bandeja de entrada'], mensajes: 1 }],
  async *mensajes() {
    yield {
      estado: { recibido: new Date(Date.UTC(2026, 0, 1)), leido: true, respondido: false, destacado: false },
      datos: deUnaVez(
        Buffer.from('From: demo@mailway.test\r\nSubject: Mensaje de ejemplo\r\n\r\nMotor de demostración.\r\n'),
      ),
    };
  },
};
