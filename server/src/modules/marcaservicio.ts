import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, now } from '../core/db';
import { notFound } from '../core/errors';
import { MAX_IMAGEN_MARCA_BYTES, decodificarImagenMarca, programarSincronizacionBulwark, type ImagenMarca } from './correoweb';
import { audit } from './audit';
import { requireAdmin } from './auth';
import { getInstanceSettings } from './settings';

/*
 * Logotipo del servicio: el de la empresa que da el correo (la que administra
 * esta instalación), no el de cada cliente. Lo llevan los avisos que el
 * servicio da a todos los titulares por igual, como la bienvenida del correo
 * web nuevo («Hemos cambiado tu bandeja de correo»), pinte la marca que pinte
 * el webmail de cada cliente.
 *
 * También es el logotipo de Bulwark para los clientes que no han subido el
 * suyo (calcularEstadoDeseado en correoweb.ts).
 *
 * Dos versiones: para fondo claro y, opcional, para fondo oscuro. Mismas
 * reglas que las imágenes de marca de los clientes (PNG, JPEG o WebP
 * comprobados por su contenido, nunca SVG).
 */

export const HUECOS_LOGO_SERVICIO = ['logoClaro', 'logoOscuro'] as const;
export type HuecoLogoServicio = (typeof HUECOS_LOGO_SERVICIO)[number];

const RUTA = '/api/settings/marca-servicio';

function urlLogo(hueco: HuecoLogoServicio, actualizada: number): string {
  return `${RUTA}/imagenes/${hueco}?v=${actualizada}`;
}

interface FilaLogo {
  hueco: HuecoLogoServicio;
  mime: ImagenMarca['tipo'];
  ancho: number;
  alto: number;
  bytes: number;
  updated_at: number;
}

export interface MarcaServicio {
  /** Nombre de la instancia (Ajustes → Identidad del servidor). */
  nombre: string;
  imagenes: Record<HuecoLogoServicio, ImagenMarca | null>;
}

export function marcaServicio(): MarcaServicio {
  const imagenes: Record<HuecoLogoServicio, ImagenMarca | null> = { logoClaro: null, logoOscuro: null };
  const filas = db
    .prepare('SELECT hueco, mime, ancho, alto, length(data) AS bytes, updated_at FROM servicio_marca_imagenes')
    .all() as FilaLogo[];
  for (const f of filas) {
    imagenes[f.hueco] = {
      tipo: f.mime,
      bytes: f.bytes,
      ancho: f.ancho,
      alto: f.alto,
      actualizada: f.updated_at,
      url: urlLogo(f.hueco, f.updated_at),
    };
  }
  return { nombre: getInstanceSettings().brandName, imagenes };
}

/**
 * El logotipo como data URL, para quien no puede pedirlo al panel (el script
 * de la bienvenida vive en el dominio del webmail de cada cliente). Solo se
 * manda cuando de verdad se va a mostrar.
 */
export function logoServicioComoDataUrl(hueco: HuecoLogoServicio): string | null {
  const fila = db.prepare('SELECT mime, data FROM servicio_marca_imagenes WHERE hueco = ?').get(hueco) as
    | { mime: string; data: Buffer }
    | undefined;
  return fila ? `data:${fila.mime};base64,${fila.data.toString('base64')}` : null;
}

function huecoDe(valor: string): HuecoLogoServicio {
  if (!(HUECOS_LOGO_SERVICIO as readonly string[]).includes(valor)) {
    throw notFound('Ese logotipo no existe. Los logotipos del servicio son logoClaro y logoOscuro.', 'brand_slot_not_found');
  }
  return valor as HuecoLogoServicio;
}

const imagenSchema = z.object({
  // Holgado a propósito: el tamaño real se comprueba al decodificar.
  imagen: z
    .string({ error: (issue) => issue.code === 'invalid_type' ? (issue.input === undefined ? 'Falta la imagen.' : 'La imagen debe ir como data URL en base64.') : undefined })
    .max(2 * Math.ceil((MAX_IMAGEN_MARCA_BYTES * 4) / 3) + 100, 'La imagen ocupa demasiado: el máximo es de 512 KB.'),
});

export function registerMarcaServicioRoutes(app: FastifyInstance): void {
  app.get(RUTA, async (req) => {
    requireAdmin(req);
    return marcaServicio();
  });

  app.put(`${RUTA}/imagenes/:hueco`, async (req) => {
    requireAdmin(req);
    const hueco = huecoDe((req.params as { hueco: string }).hueco);
    const { imagen } = imagenSchema.parse(req.body ?? {});
    const decodificada = decodificarImagenMarca(imagen);
    const anterior = db.prepare('SELECT updated_at FROM servicio_marca_imagenes WHERE hueco = ?').get(hueco) as
      | { updated_at: number }
      | undefined;
    // Estrictamente creciente: va en la URL de la vista previa.
    const t = Math.max(now(), (anterior?.updated_at ?? 0) + 1);
    const sha256 = crypto.createHash('sha256').update(decodificada.datos).digest('hex');
    db.prepare(
      `INSERT INTO servicio_marca_imagenes (hueco, mime, data, sha256, ancho, alto, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(hueco) DO UPDATE SET mime = excluded.mime, data = excluded.data, sha256 = excluded.sha256,
         ancho = excluded.ancho, alto = excluded.alto, updated_at = excluded.updated_at`,
    ).run(hueco, decodificada.tipo, decodificada.datos, sha256, decodificada.ancho, decodificada.alto, t);
    audit(req, 'settings.service_logo_updated', {
      slot: hueco,
      type: decodificada.tipo,
      width: decodificada.ancho,
      height: decodificada.alto,
    });
    // Bulwark lo muestra a los clientes sin logotipo propio (correoweb.ts):
    // en segundo plano, como cualquier cambio de marca.
    programarSincronizacionBulwark();
    return { imagen: marcaServicio().imagenes[hueco] };
  });

  app.delete(`${RUTA}/imagenes/:hueco`, async (req) => {
    requireAdmin(req);
    const hueco = huecoDe((req.params as { hueco: string }).hueco);
    const borradas = db.prepare('DELETE FROM servicio_marca_imagenes WHERE hueco = ?').run(hueco).changes;
    if (borradas > 0) {
      audit(req, 'settings.service_logo_removed', { slot: hueco });
      programarSincronizacionBulwark();
    }
    return { ok: true };
  });

  app.get(`${RUTA}/imagenes/:hueco`, async (req, reply) => {
    requireAdmin(req);
    const hueco = huecoDe((req.params as { hueco: string }).hueco);
    const fila = db.prepare('SELECT mime, data FROM servicio_marca_imagenes WHERE hueco = ?').get(hueco) as
      | { mime: string; data: Buffer }
      | undefined;
    if (!fila) throw notFound('El servicio no tiene ese logotipo.', 'brand_image_not_found');
    // Mismas cabeceras que las imágenes de marca de los clientes.
    return reply
      .header('Content-Type', fila.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'")
      .header('Content-Disposition', 'inline')
      .header('Cache-Control', 'private, max-age=300')
      .send(fila.data);
  });
}
