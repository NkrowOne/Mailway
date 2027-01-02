import fs from 'node:fs';
import path from 'node:path';
import { CID_LOGO, piezasCorreo } from '../core/bandacorreo';
import { db } from '../core/db';
import { getInstanceSettings } from './settings';

/*
 * Plantilla única de los correos propios del servicio: el de configuración,
 * el de restablecer la contraseña del panel y el aviso tras cambiar el motor.
 * La misma estructura que los correos de Skyway (renderBrandMail) para que
 * todo lo que recibe la gente de Nubimio se vea igual: preencabezado oculto,
 * cabecera ilustrada con el logotipo y el tipo de correo, título, la frase que
 * explica el botón, el botón, el resto del texto, resumen con los datos, notas y
 * pie fuera de la tarjeta. Un cambio de aspecto va en las dos plantillas.
 *
 * Los programas de correo no leen variables CSS ni hojas externas: los
 * colores van en línea y el bloque <style> solo añade el móvil y el modo
 * oscuro (Apple Mail y otros). Gmail cambia los colores en modo oscuro, pero
 * no las imágenes: la cabecera es una imagen con su fondo dentro
 * (core/bandacorreo.ts). Componer no toca la base de datos: la marca
 * la lee quien envía con marcaCorreoDelServicio().
 */

/** Alto del logotipo suelto (el que no se puede componer en la cabecera); el ancho sale de su proporción. */
const ALTO_LOGO = 28;
/** Ancho máximo de un logotipo muy apaisado. */
const ANCHO_MAX_LOGO = 200;

export interface LogoCorreo {
  datos: Buffer;
  tipo: 'image/png' | 'image/jpeg';
  /** Píxeles reales de la imagen (se pinta a 28 px de alto: a 2x, 56). */
  ancho: number;
  alto: number;
}

export interface MarcaCorreo {
  /** Texto alternativo del logotipo o, sin logotipo, la marca en texto. */
  nombre: string;
  logo: LogoCorreo | null;
}

/** Un trozo de párrafo; en negrita lo importante (la dirección del buzón). */
export type Trozo = string | { negrita: string };
export type Parrafo = string | Trozo[];

export interface FilaResumen {
  etiqueta: string;
  valor: string;
}

export interface ContenidoCorreo {
  /** La frase que se ve en la bandeja de entrada junto al asunto. */
  preencabezado: string;
  /** Tipo de correo: va en la cabecera y elige su dibujo. */
  etiqueta: string;
  titulo: string;
  parrafos: Parrafo[];
  resumen?: FilaResumen[];
  boton?: { texto: string; url: string };
  /** Al final, la dirección del botón en texto (solo los correos de acceso). */
  enlaceEnTexto?: boolean;
  /** Notas en gris, después del botón. */
  notas?: string[];
  /** Líneas del pie; la primera, en negrita si `pieDestacado`. */
  pie: string[];
  pieDestacado?: boolean;
}

export interface CorreoCompuesto {
  html: string;
  text: string;
  /** Adjuntos en línea (la cabecera y el logotipo del pie) en el formato de nodemailer. */
  attachments: { filename: string; content: Buffer; contentType: string; cid: string; contentDisposition: 'inline' }[];
}

export function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Solo enlaces http(s) bien formados; cualquier otra cosa no se enlaza. */
export function urlSegura(url: string): string | null {
  const limpia = url.trim();
  if (!/^https?:\/\//i.test(limpia)) return null;
  try {
    const u = new URL(limpia);
    return u.protocol === 'https:' || u.protocol === 'http:' ? limpia : null;
  } catch {
    return null;
  }
}

/* ------------------------- Saludo y fechas -------------------------------- */

/**
 * Saludo de todos los correos propios: «Hola, Ana:» o, sin nombre,
 * «Hola:». Del nombre solo la primera palabra y en una línea: lo
 * escribe la gente y puede traer saltos.
 */
export function saludoCorreo(nombre?: string | null): string {
  const primero = (nombre ?? '').replace(/\s+/g, ' ').trim().split(' ')[0] ?? '';
  return primero ? `Hola, ${primero}:` : 'Hola:';
}

const FORMATO_FECHA_CORREO = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/Madrid',
});
const FORMATO_HORA_CORREO = new Intl.DateTimeFormat('es-ES', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Europe/Madrid',
});

/** La fecha de todos los correos: «31 de diciembre de 2026», en hora de España. */
export function fechaCorreo(t: number): string {
  return FORMATO_FECHA_CORREO.format(t);
}

/**
 * La misma fecha con la hora, para lo que caduca en horas (los enlaces):
 * «31 de diciembre de 2026 a las 10:30».
 */
export function fechaHoraCorreo(t: number): string {
  return `${fechaCorreo(t)} a las ${FORMATO_HORA_CORREO.format(t)}`;
}

/* ------------------------------ Logotipo ---------------------------------- */

let logoNubimio: LogoCorreo | null | undefined;

/**
 * Logotipo de Nubimio en blanco (528×112), el de serie. Va en
 * server/assets/correo: desde src/modules y desde dist/modules la ruta es la
 * misma. Si falta el fichero, la cabecera lleva la marca en texto.
 */
export function logoPorDefecto(): LogoCorreo | null {
  if (logoNubimio !== undefined) return logoNubimio;
  try {
    const datos = fs.readFileSync(path.resolve(__dirname, '../../assets/correo/logo-blanco.png'));
    logoNubimio = { datos, tipo: 'image/png', ancho: datos.readUInt32BE(16), alto: datos.readUInt32BE(20) };
  } catch {
    logoNubimio = null;
  }
  return logoNubimio;
}

/** Nombres con los que la instancia no tiene marca propia: la de serie es la de Nubimio. */
const SIN_MARCA_PROPIA = new Set(['', 'mailway', 'nubimio']);

/**
 * Qué lleva la cabecera. La cabecera es de tinta, así que solo sirve un
 * logotipo para fondo oscuro:
 * - el del servicio para fondo oscuro (Ajustes → Marca del servicio), si es
 *   PNG o JPEG (WebP no lo muestran todos los programas de correo);
 * - si no lo hay y la instancia no tiene otro nombre, el de Nubimio;
 * - si tiene otro nombre (marca blanca), ese nombre en texto: el logotipo de
 *   Nubimio no firma el correo de otra empresa, y el logotipo para fondo
 *   claro desaparecería sobre la tinta.
 */
export function resolverMarcaCorreo(
  nombreServicio: string,
  logoOscuro: { datos: Buffer; tipo: string; ancho: number; alto: number } | null,
): MarcaCorreo {
  const nombre = nombreServicio.replace(/\s+/g, ' ').trim();
  if (logoOscuro && (logoOscuro.tipo === 'image/png' || logoOscuro.tipo === 'image/jpeg') && logoOscuro.alto > 0) {
    return { nombre: SIN_MARCA_PROPIA.has(nombre.toLowerCase()) ? 'Nubimio' : nombre, logo: { ...logoOscuro, tipo: logoOscuro.tipo } };
  }
  if (SIN_MARCA_PROPIA.has(nombre.toLowerCase())) return { nombre: 'Nubimio', logo: logoPorDefecto() };
  return { nombre, logo: null };
}

/**
 * La marca del servicio tal como está ahora: su nombre (Ajustes → Identidad
 * del servidor) y su logotipo para fondo oscuro (marcaservicio.ts). Se lee
 * aquí directamente para no cargar marcaservicio y el correo web al enviar.
 */
export function marcaCorreoDelServicio(): MarcaCorreo {
  const fila = db
    .prepare("SELECT mime, data, ancho, alto FROM servicio_marca_imagenes WHERE hueco = 'logoOscuro'")
    .get() as { mime: string; data: Buffer; ancho: number; alto: number } | undefined;
  return resolverMarcaCorreo(
    getInstanceSettings().brandName,
    fila ? { datos: fila.data, tipo: fila.mime, ancho: fila.ancho, alto: fila.alto } : null,
  );
}

function tamanoLogo(logo: LogoCorreo): { ancho: number; alto: number } {
  let alto = ALTO_LOGO;
  let ancho = Math.round((logo.ancho / logo.alto) * alto);
  if (ancho > ANCHO_MAX_LOGO) {
    ancho = ANCHO_MAX_LOGO;
    alto = Math.max(1, Math.round((logo.alto / logo.ancho) * ancho));
  }
  return { ancho: Math.max(1, ancho), alto };
}

/* ------------------------------- Estilos ---------------------------------- */

const FUENTE = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

/**
 * El botón: el cian del cursor en el tono que admite texto blanco (4,7 a 1).
 * No es tinta a propósito: los modos oscuros que no leen nuestros estilos
 * (Gmail en Android, el correo web Bulwark) dejan un botón en tinta, o en blanco,
 * casi del color de su fondo. Este se distingue del blanco y de cualquier fondo
 * oscuro (3,5 a 1 o más), y ninguno lo cambia. El mismo que en Skyway (brandmail.ts).
 */
const BOTON = '#007e9c';

/** Un buzón, un dominio o un valor más largo que una fecha («15 de diciembre de 2026») no cabe junto a su etiqueta en un móvil: la etiqueta va encima. El mismo criterio que en Skyway. */
const valorLargo = (valor: string): boolean => /@|\.[a-z]{2}/.test(valor) || valor.length > 23;

// `.fecha`: por debajo de 361 px no hay sitio para la fecha entera y la caja se saldría.
const ESTILOS = `h1{text-wrap:balance}
@media (min-width:361px){ .fecha{white-space:nowrap} }
@media (max-width:620px){ .caja{border-radius:0!important} .exterior-td{padding:0 0 12px!important} .pad{padding-left:6.667%!important;padding-right:6.667%!important} .btn{width:100%!important} .btn a{display:block!important;text-align:center;padding-left:12px!important;padding-right:12px!important} h1{font-size:26px!important} }
@media (max-width:480px){ .apila,.apila tbody,.apila tr,.apila td{display:block!important;width:auto!important} .apila .lbl{padding:11px 0 0!important} .apila .val{padding:1px 0 11px!important;border-top:0!important;text-align:left!important} }
@media (prefers-color-scheme:dark){ body,.exterior{background:#0b0f19!important} .caja{background:#161b28!important} .txt,h1,.val,a.val,strong{color:#eef1f6!important} .lbl,.sub{color:#a7aebe!important} .linea{border-color:#2d364b!important} }`;

function trozos(parrafo: Parrafo): string {
  const lista = typeof parrafo === 'string' ? [parrafo] : parrafo;
  return lista.map((t) => (typeof t === 'string' ? escaparHtml(t) : `<strong>${escaparHtml(t.negrita)}</strong>`)).join('');
}

function textoPlano(parrafo: Parrafo): string {
  const lista = typeof parrafo === 'string' ? [parrafo] : parrafo;
  return lista.map((t) => (typeof t === 'string' ? t : t.negrita)).join('');
}

/* ------------------------------- Plantilla -------------------------------- */

export function componerCorreoMarca(contenido: ContenidoCorreo, marca: MarcaCorreo): CorreoCompuesto {
  const e = escaparHtml;
  const url = contenido.boton ? urlSegura(contenido.boton.url) : null;
  // El cursor cian es de la marca de Nubimio: una marca blanca va solo con su nombre.
  const esNubimio = marca.nombre.trim().toLowerCase() === 'nubimio';
  // Solo lo que existe: ni filas del resumen sin valor ni líneas del pie vacías.
  const resumenLleno = (contenido.resumen ?? [])
    .map((f) => ({ etiqueta: f.etiqueta.trim(), valor: f.valor.trim() }))
    .filter((f) => f.etiqueta && f.valor);
  const lineasPie = contenido.pie.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // La primera línea va destacada solo si es la que se pidió destacar.
  const pieDestacado = Boolean(contenido.pieDestacado && contenido.pie[0]?.trim());
  const notasLlenas = (contenido.notas ?? []).map((n) => n.trim()).filter(Boolean);

  // Firma el equipo, nunca una persona. Solo con la marca de Nubimio: una marca
  // blanca se identifica en su pie («Enviado por…») y no lleva despedida.
  const firma = esNubimio ? ['Un saludo,', 'El equipo de Nubimio'] : [];
  const firmaHtml = firma.length
    ? `<p class="txt" style="margin:26px 0 0;font-size:16px;line-height:1.6;color:#131928;">${firma.map(e).join('<br>')}</p>`
    : '';

  // Un JPEG ya es opaco: se lee sobre cualquier fondo y va suelto, como un PNG que no se pueda leer.
  const etiquetaTipo = contenido.etiqueta.replace(/\s+/g, ' ').trim();
  const piezas = marca.logo?.tipo === 'image/png' ? piezasCorreo(marca.logo.datos, marca.nombre, etiquetaTipo) : null;
  const cabeceraMarca = marca.logo
    ? (() => {
        const { ancho, alto } = tamanoLogo(marca.logo);
        return `<img src="cid:${CID_LOGO}" width="${ancho}" height="${alto}" alt="${e(marca.nombre)}" style="display:block;border:0;">`;
      })()
    : `<span style="font-size:20px;line-height:28px;font-weight:700;letter-spacing:-.01em;color:#ffffff;">${e(marca.nombre)}${esNubimio ? '<span style="color:#0bb5d8;">_</span>' : ''}</span>`;

  // El botón va detrás de la frase que lo explica, no al final: es lo que se busca al abrir el correo.
  // Un saludo («Hola, Ana:») no se separa de la frase que lo sigue.
  let corte = 0;
  while (corte < contenido.parrafos.length && /:$/.test(textoPlano(contenido.parrafos[corte]!).trim())) corte++;
  const conBoton = Boolean(url && contenido.boton);
  const pintar = (lista: Parrafo[]): string =>
    lista.map((p) => `<p class="txt" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#131928;word-break:break-word;">${trozos(p)}</p>`).join('');
  const entrada = pintar(conBoton ? contenido.parrafos.slice(0, corte + 1) : contenido.parrafos);
  const despues = conBoton ? pintar(contenido.parrafos.slice(corte + 1)) : '';

  // Una fecha no se parte en el móvil («3 de marzo de / 2026»). Con espacios duros la
  // partiría word-break, necesario para las direcciones largas.
  const valorHtml = (valor: string): string =>
    e(valor).replace(/\d{1,2} de [a-z]+ de \d{4}/g, '<span class="fecha">$&</span>');
  const filas = resumenLleno
    .map(
      (f) =>
        `<tr><td class="lbl linea" style="padding:11px 16px 11px 0;border-top:1px solid #dcdfe6;font-size:14px;line-height:1.5;color:#4b5264;vertical-align:top;">${e(f.etiqueta)}</td><td align="right" class="val linea" style="padding:11px 0;border-top:1px solid #dcdfe6;font-size:14px;line-height:1.5;font-weight:600;color:#131928;font-variant-numeric:tabular-nums;vertical-align:top;word-break:break-word;">${valorHtml(f.valor)}</td></tr>`,
    )
    .join('');
  const resumen = filas
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"${resumenLleno.some((f) => valorLargo(f.valor)) ? ' class="apila"' : ''} style="margin:24px 0 4px;border-collapse:collapse;">${filas}</table>`
    : '';

  const boton =
    url && contenido.boton
      ? `<table role="presentation" cellspacing="0" cellpadding="0" class="btn" style="margin:26px 0 28px;"><tr><td align="center" bgcolor="${BOTON}" style="background:${BOTON};border-radius:999px;mso-padding-alt:18px 36px;"><a href="${e(url)}" style="display:inline-block;padding:18px 36px;font-size:17px;line-height:22px;font-weight:700;color:#ffffff;text-decoration:none;">${e(contenido.boton.texto)}</a></td></tr></table>`
      : '';
  const enlaceEnTexto =
    url && contenido.enlaceEnTexto
      ? `<p class="sub linea" style="margin:28px 0 0;padding-top:18px;border-top:1px solid #dcdfe6;font-size:13px;line-height:1.55;color:#4b5264;">Si el botón no funciona, copia esta dirección en el navegador:<br><a href="${e(url)}" class="sub" style="color:#4b5264;word-break:break-all;">${e(url)}</a></p>`
      : '';
  const notas = notasLlenas
    .map((n) => `<p class="sub" style="margin:18px 0 0;font-size:14px;line-height:1.55;color:#4b5264;word-break:break-word;">${e(n)}</p>`)
    .join('');

  // «Ofrecido por Nubimio.»: la marca del servicio firma con su logotipo; un cliente, con su nombre.
  const conLogotipo = (linea: string): string | null => {
    const firma = /^(Enviado|Ofrecido) por (.+)\.$/.exec(linea);
    return piezas?.logoPie && firma?.[2] === marca.nombre ? `${firma[1]} por ${piezas.logoPie}` : null;
  };
  const pie = lineasPie
    .map((linea, i) => conLogotipo(linea) ?? (i === 0 && pieDestacado ? `<strong class="val" style="color:#131928;">${e(linea)}</strong>` : e(linea)))
    .join('<br>');
  const pieHtml = pie
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;"><tr><td class="pad sub" style="word-break:break-word;padding:24px 40px 8px;font-size:13px;line-height:1.7;color:#4b5264;">${pie}</td></tr></table>`
    : '';

  const filaCabecera =
    piezas?.cabecera ??
    `<tr><td class="pad" bgcolor="#131928" style="background:#131928;background-image:linear-gradient(#131928,#131928);padding:28px 40px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="vertical-align:middle;">${cabeceraMarca}</td>${
      etiquetaTipo
        ? `<td align="right" style="vertical-align:middle;font-size:15px;font-weight:600;color:#a7aebe;">${e(etiquetaTipo)}</td>`
        : ''
    }</tr></table></td></tr>`;
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${e(contenido.titulo)}</title>
<style>
${ESTILOS}
</style></head>
<body style="margin:0;padding:0;background:#e9eaf0;${FUENTE}color:#131928;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${e(contenido.preencabezado)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" class="exterior" style="background:#e9eaf0;"><tr><td align="center" class="exterior-td" style="padding:32px 12px;${FUENTE}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" class="caja" style="max-width:600px;background:#ffffff;border-radius:20px;overflow:hidden;">
${filaCabecera}
<tr><td class="pad" style="padding:38px 40px 40px;">
<h1 style="margin:0 0 16px;font-size:30px;line-height:1.2;font-weight:700;letter-spacing:-.02em;color:#131928;word-break:break-word;">${e(contenido.titulo)}</h1>
${entrada}
${boton}
${despues}
${resumen}
${notas}${firmaHtml}${enlaceEnTexto}
</td></tr>
</table>
${pieHtml}
</td></tr></table></body></html>
`;

  // Texto plano: el asunto ya lleva el título; se empieza por el saludo.
  const bloques: string[] = contenido.parrafos.map(textoPlano);
  if (resumenLleno.length) bloques.push(resumenLleno.map((f) => `${f.etiqueta}: ${f.valor}`).join('\n'));
  if (url && contenido.boton) bloques.push(`${contenido.boton.texto}:\n${url}`);
  bloques.push(...notasLlenas);
  if (firma.length) bloques.push(firma.join('\n'));
  bloques.push(...lineasPie);
  const text = `${bloques.filter((b) => b.trim()).join('\n\n')}\n`;

  const enLinea = { contentDisposition: 'inline' } as const;
  const attachments: CorreoCompuesto['attachments'] = piezas
    ? piezas.imagenes
        // El logotipo del pie, solo si alguna línea lo lleva.
        .filter((i) => pieHtml.includes(i.cid) || filaCabecera.includes(i.cid))
        .map((i) => ({ ...i, contentType: 'image/png', ...enLinea }))
    : marca.logo
      ? [{ cid: CID_LOGO, filename: marca.logo.tipo === 'image/png' ? 'logo.png' : 'logo.jpg', content: marca.logo.datos, contentType: marca.logo.tipo, ...enLinea }]
      : [];

  return { html, text, attachments };
}

/** Para ver el correo fuera de un programa de correo: las imágenes como data URI. */
export function htmlConLogoEnLinea(correo: CorreoCompuesto): string {
  return correo.attachments.reduce(
    (html, a) => html.replaceAll(`cid:${a.cid}`, `data:${a.contentType};base64,${a.content.toString('base64')}`),
    correo.html,
  );
}
