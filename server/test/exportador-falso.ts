import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ContactoExportado, IdentidadExportada } from '../src/modules/traspasodatos';

/*
 * Exportador de Roundcube falso (deploy/roundcube/traspaso) para las pruebas
 * del traspaso: las mismas comprobaciones de acceso (Host, token, POST) y la
 * misma forma de responder, sobre filas en memoria. El de verdad se prueba con
 * la imagen de Roundcube (deploy/roundcube/pruebas/traspaso.php).
 */

/**
 * `cambio`: segundos UTC de su último cambio (la columna `changed`; en un
 * grupo, también un miembro añadido). Sin él, 0: de antes de cualquier copia.
 */
type ConCambio<T> = T & { cambio?: number };

export interface FilaFalsa {
  fila: number;
  usuario: string;
  /** Segundos UTC, como users.created. */
  creado: number;
  contactos: ConCambio<ContactoExportado>[];
  identidades?: ConCambio<Omit<IdentidadExportada, 'fila'>>[];
  grupos?: ConCambio<{ id: number; nombre: string; miembros: number[] }>[];
}

interface Ventana {
  usuario: string;
  desde: number;
  hasta: number | null;
}

export interface ExportadorFalso {
  url: string;
  filas: FilaFalsa[];
  /** Peticiones recibidas (el cuerpo ya leído). */
  peticiones: { que: string; usuarios: Ventana[]; fila?: number; desde?: number }[];
  /** Si se fija, responde con ese estado y ese cuerpo a todo. */
  forzar: { estado: number; cuerpo: unknown } | null;
  /** Corta la conexión sin responder. */
  cortar: boolean;
  cerrar(): Promise<void>;
}

export async function arrancarExportadorFalso(token: string): Promise<ExportadorFalso> {
  const estado: Omit<ExportadorFalso, 'url' | 'cerrar'> = { filas: [], peticiones: [], forzar: null, cortar: false };

  const responder = (res: http.ServerResponse, codigo: number, cuerpo: unknown) => {
    res.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(cuerpo));
  };

  const filasDe = (usuarios: Ventana[]) => {
    const salida: FilaFalsa[] = [];
    for (const v of usuarios) {
      const f = estado.filas.find(
        (x) => x.usuario === v.usuario && x.creado >= v.desde && (v.hasta === null || x.creado <= v.hasta),
      );
      if (f) salida.push(f);
    }
    return salida;
  };

  const servidor = http.createServer((req, res) => {
    if (estado.cortar) {
      req.socket.destroy();
      return;
    }
    const trozos: Buffer[] = [];
    req.on('data', (t: Buffer) => trozos.push(t));
    req.on('end', () => {
      if (estado.forzar) return responder(res, estado.forzar.estado, estado.forzar.cuerpo);
      if (req.headers['x-forwarded-for'] || req.headers.host !== 'mailway-webmail') return responder(res, 403, { error: 'prohibido' });
      if (req.method !== 'POST' || req.url !== '/exportar.php') return responder(res, 405, { error: 'metodo' });
      if (req.headers['x-mailway-token'] !== token) return responder(res, 401, { error: 'no_autorizado' });
      const datos = JSON.parse(Buffer.concat(trozos).toString('utf8')) as {
        que: string;
        usuarios: Ventana[];
        fila?: number;
        despuesDe?: number;
        limite?: number;
        desde?: number;
      };
      estado.peticiones.push({ que: datos.que, usuarios: datos.usuarios, fila: datos.fila, desde: datos.desde });
      const filas = filasDe(datos.usuarios);
      const desde = datos.desde;
      // Como el de verdad: con `desde`, solo lo cambiado desde entonces.
      const cambiado = (e: { cambio?: number }) => desde === undefined || (e.cambio ?? 0) >= desde;
      const sinCambio = <T extends { cambio?: number }>({ cambio: _cambio, ...resto }: T) => resto;
      const previo = (lista: { id: number; cambio?: number }[]) =>
        Math.max(0, ...lista.filter((e) => (e.cambio ?? 0) < desde!).map((e) => e.id));
      if (datos.que === 'resumen') {
        return responder(res, 200, {
          filas: filas.map((f) => ({
            fila: f.fila,
            usuario: f.usuario,
            creado: f.creado,
            contactos: f.contactos.filter(cambiado).length,
            ...(desde !== undefined
              ? { previos: { contactos: previo(f.contactos), grupos: previo(f.grupos ?? []), identidades: previo(f.identidades ?? []) } }
              : {}),
          })),
          identidades: filas.flatMap((f) => (f.identidades ?? []).filter(cambiado).map((i) => ({ ...sinCambio(i), fila: f.fila }))),
          grupos: filas.flatMap((f) => (f.grupos ?? []).filter(cambiado).map((g) => ({ ...sinCambio(g), fila: f.fila }))),
          ahora: Math.floor(Date.now() / 1000),
        });
      }
      const fila = filas.find((f) => f.fila === datos.fila);
      if (!fila) return responder(res, 404, { error: 'fila_no_encontrada' });
      const limite = datos.limite ?? 200;
      const resto = fila.contactos
        .filter((c) => c.id > (datos.despuesDe ?? 0) && cambiado(c))
        .sort((a, b) => a.id - b.id)
        .map((c) => sinCambio(c));
      const pagina = resto.slice(0, limite);
      return responder(res, 200, {
        contactos: pagina,
        siguiente: resto.length > limite ? pagina[pagina.length - 1]!.id : null,
      });
    });
  });
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  const { port } = servidor.address() as AddressInfo;
  return Object.assign(estado, {
    url: `http://127.0.0.1:${port}`,
    cerrar: () =>
      new Promise<void>((resolve) => {
        servidor.closeAllConnections();
        servidor.close(() => resolve());
      }),
  });
}
