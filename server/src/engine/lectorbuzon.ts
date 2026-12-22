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
  /** Los que se eliminan o se mueven mientras se lee no salen. */
  mensajes(carpetaId: string): AsyncIterable<MensajeBuzon>;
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
    return list.map((c) => ({ id: c.id, ruta: ruta(c), mensajes: c.totalEmails }));
  }

  private async idsDe(carpetaId: string): Promise<string[]> {
    const ids = new Set<string>();
    for (let posicion = 0; ; ) {
      const pagina = await this.llamar<{ ids: string[] }>('Email/query', {
        filter: { inMailbox: carpetaId },
        sort: [{ property: 'receivedAt', isAscending: true }],
        position: posicion,
        limit: POR_CONSULTA,
      });
      if (pagina.ids.length === 0) return [...ids];
      for (const id of pagina.ids) ids.add(id);
      posicion += pagina.ids.length;
    }
  }

  async *mensajes(carpetaId: string): AsyncGenerator<MensajeBuzon> {
    const ids = await this.idsDe(carpetaId);
    for (let i = 0; i < ids.length; i += POR_LECTURA) {
      const pedidos = ids.slice(i, i + POR_LECTURA);
      const { list } = await this.llamar<{ list: CorreoJmap[] }>('Email/get', {
        ids: pedidos,
        properties: ['id', 'blobId', 'size', 'receivedAt', 'keywords'],
      });
      const porId = new Map(list.map((c) => [c.id, c]));
      const correos = pedidos.flatMap((id) => porId.get(id) ?? []);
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

  private async *leerLote(correos: CorreoJmap[]): AsyncGenerator<MensajeBuzon> {
    const { list } = await this.llamar<{ list: { id: string; 'data:asBase64'?: string }[] }>(
      'Blob/get',
      { ids: correos.map((c) => c.blobId), properties: ['data:asBase64'] },
      BLOB,
    );
    const porBlob = new Map(list.map((b) => [b.id, b['data:asBase64']]));
    for (const correo of correos) {
      const datos = porBlob.get(correo.blobId);
      if (datos === undefined) continue;
      yield { estado: estadoDe(correo), datos: deUnaVez(Buffer.from(datos, 'base64')) };
    }
  }

  private async *leerGrande(correo: CorreoJmap): AsyncGenerator<MensajeBuzon> {
    const res = await this.pedir(
      `/jmap/download/${encodeURIComponent(this.cuenta)}/${encodeURIComponent(correo.blobId)}/mensaje.eml`,
    );
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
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
