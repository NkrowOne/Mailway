import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ContactoExportado, IdentidadExportada } from '../src/modules/traspasodatos';

/*
 * Exportador de Roundcube falso (deploy/roundcube/traspaso) para las pruebas
 * del traspaso: las mismas comprobaciones de acceso (Host, token, POST) y la
 * misma forma de responder, sobre filas en memoria. El de verdad se prueba con
 * la imagen de Roundcube (deploy/roundcube/pruebas/traspaso.php).
 */

export interface FilaFalsa {
  fila: number;
  usuario: string;
  /** Segundos UTC, como users.created. */
  creado: number;
  contactos: ContactoExportado[];
  identidades?: Omit<IdentidadExportada, 'fila'>[];
  grupos?: { id: number; nombre: string; miembros: number[] }[];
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
  peticiones: { que: string; usuarios: Ventana[]; fila?: number }[];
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
      };
      estado.peticiones.push({ que: datos.que, usuarios: datos.usuarios, fila: datos.fila });
      const filas = filasDe(datos.usuarios);
      if (datos.que === 'resumen') {
        return responder(res, 200, {
          filas: filas.map((f) => ({ fila: f.fila, usuario: f.usuario, creado: f.creado, contactos: f.contactos.length })),
          identidades: filas.flatMap((f) => (f.identidades ?? []).map((i) => ({ ...i, fila: f.fila }))),
          grupos: filas.flatMap((f) => (f.grupos ?? []).map((g) => ({ ...g, fila: f.fila }))),
        });
      }
      const fila = filas.find((f) => f.fila === datos.fila);
      if (!fila) return responder(res, 404, { error: 'fila_no_encontrada' });
      const limite = datos.limite ?? 200;
      const resto = fila.contactos.filter((c) => c.id > (datos.despuesDe ?? 0)).sort((a, b) => a.id - b.id);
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
