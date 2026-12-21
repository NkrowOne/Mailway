import crypto from 'node:crypto';
import { z } from 'zod';
import { tipoDeImagen } from '../core/imagenes';

/*
 * Datos del traspaso de Roundcube a Bulwark (traspasoroundcube.ts):
 * lo que devuelve el exportador del webmail (deploy/roundcube/traspaso), su
 * conversión a los objetos JMAP que lee Bulwark (ContactCard de RFC 9553 e
 * Identity de RFC 8621) y la limpieza de las firmas HTML.
 *
 * Sin estado ni E/S: todo se puede probar sin motor ni webmail. Lo que llega
 * del exportador se vuelve a validar aquí aunque lo haya escrito Mailway: es
 * texto que escribieron los usuarios y acaba en el correo web de cada uno.
 */

/* --------------------------- Respuestas del exportador --------------------------- */

// El exportador recorta a 500 caracteres; zod cuenta unidades UTF-16 (un emoji son dos).
const corto = z.string().max(1000);
const tipado = z.object({ tipo: z.string().max(40), valor: corto });

export const contactoExportadoSchema = z.object({
  id: z.number().int().positive(),
  nombre: corto.optional(),
  nombrePila: corto.optional(),
  segundoNombre: corto.optional(),
  apellidos: corto.optional(),
  prefijo: corto.optional(),
  sufijo: corto.optional(),
  apodo: corto.optional(),
  organizacion: corto.optional(),
  departamento: corto.optional(),
  cargo: corto.optional(),
  correos: z.array(tipado).max(20).optional(),
  telefonos: z.array(tipado).max(20).optional(),
  webs: z.array(tipado).max(20).optional(),
  mensajeria: z.array(tipado).max(20).optional(),
  direcciones: z
    .array(
      z.object({
        tipo: z.string().max(40),
        calle: corto.optional(),
        localidad: corto.optional(),
        region: corto.optional(),
        cp: corto.optional(),
        pais: corto.optional(),
      }),
    )
    .max(20)
    .optional(),
  cumpleanos: z.string().max(20).optional(),
  aniversario: z.string().max(20).optional(),
  notas: z.string().max(20_000).optional(),
  // 256 KB en base64 (el tope del exportador) y algo de margen.
  foto: z.object({ tipo: z.string().max(20), datos: z.string().max(360_000) }).optional(),
  fotoOmitida: z.boolean().optional(),
});
export type ContactoExportado = z.infer<typeof contactoExportadoSchema>;

const direccionSchema = z.object({ nombre: corto, correo: z.string().max(320) });

export const identidadExportadaSchema = z.object({
  id: z.number().int().positive(),
  fila: z.number().int().positive(),
  predeterminada: z.boolean(),
  nombre: corto,
  organizacion: corto,
  correo: z.string().max(320),
  responderA: z.array(direccionSchema).max(20),
  cco: z.array(direccionSchema).max(20),
  firma: z.string().max(64 * 1024),
  firmaHtml: z.boolean(),
});
export type IdentidadExportada = z.infer<typeof identidadExportadaSchema>;

const idsSchema = z.number().int().nonnegative();

export const resumenExportadoSchema = z.object({
  filas: z
    .array(
      z.object({
        fila: z.number().int().positive(),
        usuario: z.string().max(320),
        creado: z.number().int().nonnegative(),
        contactos: z.number().int().nonnegative(),
        /** Con `desde`: el id más alto de lo que no ha cambiado desde entonces (ya existía). */
        previos: z.object({ contactos: idsSchema, grupos: idsSchema, identidades: idsSchema }).optional(),
      }),
    )
    .max(10),
  identidades: z.array(identidadExportadaSchema).max(100),
  grupos: z
    .array(
      z.object({
        id: z.number().int().positive(),
        fila: z.number().int().positive(),
        nombre: corto,
        miembros: z.array(z.number().int().positive()).max(5000),
      }),
    )
    .max(500),
  /**
   * Hora de la base de Roundcube (segundos UTC) antes de leer: el `desde` de
   * la vez siguiente, con el mismo reloj que su columna `changed`. Un
   * exportador anterior no la manda.
   */
  ahora: z.number().int().nonnegative().optional(),
});
export type ResumenExportado = z.infer<typeof resumenExportadoSchema>;

export const paginaExportadaSchema = z.object({
  contactos: z.array(contactoExportadoSchema).max(200),
  siguiente: z.number().int().positive().nullable(),
});

/* ------------------------------- Utilidades ---------------------------------- */

const CORREO_RE = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

/** Dirección de correo válida en minúsculas, o null. */
export function correoValido(valor: string): string | null {
  const correo = valor.trim().toLowerCase();
  return correo.length <= 254 && CORREO_RE.test(correo) ? correo : null;
}

/** Texto de una línea: sin caracteres de control, espacios juntados y recortado (en caracteres). */
function linea(valor: string | undefined, maximo = 200): string {
  if (!valor) return '';
  return [...valor.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, maximo).join('').trim();
}

/** Texto de varias líneas: sin caracteres de control salvo el salto de línea y el tabulador. */
function parrafo(valor: string): string {
  return valor
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, '')
    .trim();
}

export function bytesUtf8(valor: string): number {
  return Buffer.byteLength(valor, 'utf8');
}

/** Recorta a `maximo` bytes de UTF-8 sin partir un carácter. */
export function recortarBytes(valor: string, maximo: number): { valor: string; recortado: boolean } {
  if (bytesUtf8(valor) <= maximo) return { valor, recortado: false };
  let salida = '';
  let bytes = 0;
  for (const caracter of valor) {
    const b = bytesUtf8(caracter);
    if (bytes + b > maximo) break;
    salida += caracter;
    bytes += b;
  }
  return { valor: salida, recortado: true };
}

/* ---------------------------------- Contactos --------------------------------- */

/**
 * UID de la tarjeta de un contacto o un grupo traspasado: siempre el mismo
 * para el mismo elemento de Roundcube en el mismo buzón. Repetir el traspaso
 * no duplica nada: el motor no admite dos tarjetas con el mismo UID en una
 * cuenta, y antes de crear se miran los que ya hay. Formato UUID (versión 8,
 * la de los construidos a medida, RFC 9562), que es lo que esperan Bulwark y
 * los clientes CardDAV.
 */
export function uidTraspaso(mailboxId: string, fila: number, tipo: 'contacto' | 'grupo', id: number): string {
  const h = crypto.createHash('sha256').update(`mailway-roundcube\u0000${mailboxId}\u0000${fila}\u0000${tipo}\u0000${id}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x80;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `urn:uuid:${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** Contextos de JSContact según el tipo de Roundcube (home, work…). */
function contextos(tipo: string): Record<string, true> | undefined {
  if (tipo.startsWith('home')) return { private: true };
  if (tipo.startsWith('work')) return { work: true };
  return undefined;
}

/** Características de un teléfono según su tipo de Roundcube. */
function caracteristicas(tipo: string): Record<string, true> {
  if (tipo === 'mobile' || tipo === 'iphone' || tipo === 'cell') return { mobile: true };
  if (tipo.endsWith('fax')) return { fax: true };
  if (tipo === 'pager') return { pager: true };
  if (tipo === 'video') return { video: true };
  return { voice: true };
}

/** Enlace web con esquema http(s); sin esquema, https. Nada de javascript:, data: ni otros. */
function enlace(valor: string): string | null {
  const texto = linea(valor, 500);
  if (!texto || /[\s"'<>`\\]/.test(texto)) return null;
  const conEsquema = /^[a-z][a-z0-9+.-]*:/i.test(texto) ? texto : `https://${texto}`;
  try {
    const url = new URL(conEsquema);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password || !url.hostname.includes('.')) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Fecha parcial de JSContact desde AAAA-MM-DD o --MM-DD. */
function fechaParcial(valor: string | undefined): Record<string, unknown> | null {
  if (!valor) return null;
  const completa = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  const sinAno = /^--(\d{2})-(\d{2})$/.exec(valor);
  const [ano, mes, dia] = completa
    ? [Number(completa[1]), Number(completa[2]), Number(completa[3])]
    : sinAno
      ? [null, Number(sinAno[1]), Number(sinAno[2])]
      : [null, 0, 0];
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  return { '@type': 'PartialDate', ...(ano ? { year: ano } : {}), month: mes, day: dia };
}

/** La foto como data: si el contenido es de verdad PNG, JPEG o WebP y no pasa de 256 KB. */
function foto(f: ContactoExportado['foto']): { kind: 'photo'; uri: string; mediaType: string } | null {
  if (!f || !/^[A-Za-z0-9+/]+={0,2}$/.test(f.datos)) return null;
  const datos = Buffer.from(f.datos, 'base64');
  const tipo = tipoDeImagen(datos);
  if (!tipo || datos.length > 256 * 1024) return null;
  return { kind: 'photo', uri: `data:${tipo};base64,${datos.toString('base64')}`, mediaType: tipo };
}

/** Nombre completo con el que se ve el contacto. */
function nombreCompleto(c: ContactoExportado): string {
  const directo = linea(c.nombre);
  if (directo) return directo;
  const partes = [c.prefijo, c.nombrePila, c.segundoNombre, c.apellidos, c.sufijo].map((p) => linea(p)).filter(Boolean);
  if (partes.length) return partes.join(' ');
  return linea(c.apodo) || linea(c.organizacion) || '';
}

/**
 * Clave para no repetir un contacto que ya está: nombre, correos y
 * teléfonos (solo sus cifras), sin mayúsculas. Dos «Juan» con teléfonos
 * distintos son dos contactos; el mismo contacto en la fila de antes y en la
 * de después de un cambio de dominio, o uno que el titular ya creó igual en
 * Bulwark, es uno.
 */
export function claveContenido(nombre: string, correos: string[], telefonos: string[] = []): string | null {
  const n = nombre.trim().toLowerCase().replace(/\s+/g, ' ');
  const c = [...new Set(correos.map((x) => x.trim().toLowerCase()).filter(Boolean))].sort();
  const t = [...new Set(telefonos.map((x) => x.replace(/[^\d+]/g, '')).filter(Boolean))].sort();
  if (!n && c.length === 0 && t.length === 0) return null;
  return `${n}\u0000${c.join(',')}\u0000${t.join(',')}`;
}

/** Clave de contenido de una tarjeta del motor (las que ya tiene el buzón). */
export function claveDeTarjeta(tarjeta: {
  name?: { full?: unknown } | null;
  emails?: Record<string, { address?: unknown } | null> | null;
  phones?: Record<string, { number?: unknown } | null> | null;
}): string | null {
  const nombre = typeof tarjeta.name?.full === 'string' ? tarjeta.name.full : '';
  const correos = Object.values(tarjeta.emails ?? {})
    .map((e) => (typeof e?.address === 'string' ? e.address : ''))
    .filter(Boolean);
  const telefonos = Object.values(tarjeta.phones ?? {})
    .map((p) => (typeof p?.number === 'string' ? p.number : ''))
    .filter(Boolean);
  return claveContenido(nombre, correos, telefonos);
}

export interface TarjetaTraspaso {
  uid: string;
  clave: string | null;
  /** Para ContactCard/set (create). */
  datos: Record<string, unknown>;
  /** Tenía una foto que no se ha podido copiar. */
  fotoOmitida: boolean;
}

/**
 * La tarjeta JSContact (RFC 9553) de un contacto de Roundcube, tal como la
 * crea Bulwark: `full` para el nombre que se ve (y el FN de vCard para los
 * clientes CardDAV), los componentes, correos, teléfonos, direcciones con
 * `components`, etc. Null si no queda nada que se pueda mostrar.
 */
export function tarjetaDeContacto(c: ContactoExportado, uid: string, libreta: string): TarjetaTraspaso | null {
  const tarjeta: Record<string, unknown> = {
    '@type': 'Card',
    version: '1.0',
    uid,
    kind: 'individual',
    addressBookIds: { [libreta]: true },
  };
  const full = nombreCompleto(c);
  const componentes = (
    [
      ['title', c.prefijo],
      ['given', c.nombrePila],
      ['given2', c.segundoNombre],
      ['surname', c.apellidos],
      ['credential', c.sufijo],
    ] as const
  )
    .map(([kind, valor]) => ({ kind, value: linea(valor) }))
    .filter((p) => p.value);
  if (full || componentes.length) {
    tarjeta.name = { ...(componentes.length ? { components: componentes, isOrdered: true } : {}), ...(full ? { full } : {}) };
  }
  const apodo = linea(c.apodo);
  if (apodo) tarjeta.nicknames = { n1: { name: apodo } };
  const organizacion = linea(c.organizacion);
  const departamento = linea(c.departamento);
  if (organizacion || departamento) {
    tarjeta.organizations = {
      o1: { ...(organizacion ? { name: organizacion } : {}), ...(departamento ? { units: [{ name: departamento }] } : {}) },
    };
  }
  const cargo = linea(c.cargo);
  if (cargo) tarjeta.titles = { t1: { name: cargo, kind: 'title' } };

  const correos: string[] = [];
  const emails: Record<string, unknown> = {};
  for (const e of c.correos ?? []) {
    const correo = correoValido(e.valor);
    if (!correo || correos.includes(correo)) continue;
    correos.push(correo);
    const ctx = contextos(e.tipo);
    emails[`e${correos.length}`] = { '@type': 'EmailAddress', address: correo, ...(ctx ? { contexts: ctx } : {}) };
  }
  if (correos.length) tarjeta.emails = emails;

  const phones: Record<string, unknown> = {};
  const numeros: string[] = [];
  for (const t of c.telefonos ?? []) {
    const numero = linea(t.valor, 100);
    if (!numero) continue;
    numeros.push(numero);
    const ctx = contextos(t.tipo);
    phones[`p${Object.keys(phones).length + 1}`] = { number: numero, features: caracteristicas(t.tipo), ...(ctx ? { contexts: ctx } : {}) };
  }
  if (Object.keys(phones).length) tarjeta.phones = phones;

  const addresses: Record<string, unknown> = {};
  for (const d of c.direcciones ?? []) {
    const componentes = (
      [
        ['name', d.calle],
        ['locality', d.localidad],
        ['region', d.region],
        ['postcode', d.cp],
        ['country', d.pais],
      ] as const
    )
      .map(([kind, valor]) => ({ kind, value: linea(valor) }))
      .filter((p) => p.value);
    if (!componentes.length) continue;
    const ctx = contextos(d.tipo);
    addresses[`a${Object.keys(addresses).length + 1}`] = {
      components: componentes,
      isOrdered: true,
      defaultSeparator: ', ',
      ...(ctx ? { contexts: ctx } : {}),
    };
  }
  if (Object.keys(addresses).length) tarjeta.addresses = addresses;

  const links: Record<string, unknown> = {};
  for (const w of c.webs ?? []) {
    const uri = enlace(w.valor);
    if (uri) links[`l${Object.keys(links).length + 1}`] = { uri };
  }
  if (Object.keys(links).length) tarjeta.links = links;

  const servicios: Record<string, unknown> = {};
  for (const m of c.mensajeria ?? []) {
    const usuario = linea(m.valor);
    if (usuario) servicios[`s${Object.keys(servicios).length + 1}`] = { service: linea(m.tipo, 20) || 'other', user: usuario };
  }
  if (Object.keys(servicios).length) tarjeta.onlineServices = servicios;

  const aniversarios: Record<string, unknown> = {};
  const nacimiento = fechaParcial(c.cumpleanos);
  if (nacimiento) aniversarios.b1 = { kind: 'birth', date: nacimiento };
  const boda = fechaParcial(c.aniversario);
  if (boda) aniversarios.w1 = { kind: 'wedding', date: boda };
  if (Object.keys(aniversarios).length) tarjeta.anniversaries = aniversarios;

  const notas = c.notas ? parrafo(c.notas) : '';
  if (notas) tarjeta.notes = { n1: { note: notas } };

  const imagen = foto(c.foto);
  if (imagen) tarjeta.media = { m1: imagen };

  if (!full && correos.length === 0 && Object.keys(phones).length === 0) return null;
  return {
    uid,
    clave: claveContenido(full, correos, numeros),
    datos: tarjeta,
    fotoOmitida: Boolean(c.fotoOmitida || (c.foto && !imagen)),
  };
}

/** Tarjeta de un grupo de contactos, con los UID de sus miembros (como los crea Bulwark). */
export function tarjetaDeGrupo(nombre: string, uid: string, miembros: string[], libreta: string): Record<string, unknown> | null {
  const full = linea(nombre);
  if (!full) return null;
  return {
    '@type': 'Card',
    version: '1.0',
    uid,
    kind: 'group',
    addressBookIds: { [libreta]: true },
    name: { components: [{ kind: 'given', value: full }], isOrdered: true, full },
    ...(miembros.length ? { members: Object.fromEntries(miembros.map((m) => [m, true])) } : {}),
  };
}

/* ---------------------------------- Firmas ------------------------------------ */

/** Tope de Stalwart 0.16 para cada firma (y el del formulario de Bulwark): 2047 bytes. */
export const MAX_BYTES_FIRMA = 2047;

/**
 * Entidades con nombre que se entienden; las demás se dejan como texto. Las
 * de los acentos y signos del español y las tipográficas que escribe el
 * editor de Roundcube (TinyMCE).
 */
const ENTIDADES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™',
  euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', deg: '°', plusmn: '±', times: '×',
  divide: '÷', middot: '·', bull: '•', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', Aacute: 'Á', Eacute: 'É', Iacute: 'Í',
  Oacute: 'Ó', Uacute: 'Ú', ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü', agrave: 'à', egrave: 'è',
  ograve: 'ò', Agrave: 'À', Egrave: 'È', Ograve: 'Ò', ccedil: 'ç', Ccedil: 'Ç', ouml: 'ö', auml: 'ä',
  Ouml: 'Ö', Auml: 'Ä', szlig: 'ß', shy: '\u00ad', zwnj: '\u200c', zwj: '\u200d', thinsp: '\u2009',
  ensp: '\u2002', emsp: '\u2003',
};

/** Decodifica las referencias de carácter; las que no se entienden se quedan tal cual (como texto). */
function decodificar(valor: string): string {
  return valor.replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (todo, ref: string) => {
    if (ref.startsWith('#')) {
      const codigo = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(codigo) || codigo <= 0 || codigo > 0x10ffff || (codigo >= 0xd800 && codigo <= 0xdfff)) return '\ufffd';
      return String.fromCodePoint(codigo);
    }
    return ENTIDADES[ref] ?? todo;
  });
}

function escaparTexto(valor: string): string {
  return valor.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escaparAtributo(valor: string): string {
  return escaparTexto(valor).replace(/"/g, '&quot;');
}

type Ficha =
  | { tipo: 'texto'; valor: string }
  | { tipo: 'abre'; nombre: string; atributos: [string, string][] }
  | { tipo: 'cierra'; nombre: string };

/** Elementos que se descartan con todo su contenido (código, estilos, objetos, otro espacio de nombres). */
const DESCARTADOS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'noembed', 'noframes',
  'template', 'textarea', 'title', 'xmp', 'plaintext', 'svg', 'math', 'head', 'select', 'video', 'audio', 'canvas',
  'form', 'button', 'option',
]);

/**
 * Fichas de un HTML: texto (ya decodificado), etiquetas de apertura (con los
 * atributos decodificados) y de cierre. Los comentarios, las declaraciones y
 * los elementos de DESCARTADOS desaparecen. No pretende ser el analizador
 * de un navegador: la salida se reconstruye desde cero con lo permitido y
 * todo escapado, así que una entrada rara solo puede perder formato.
 */
function* fichas(html: string): Generator<Ficha> {
  let i = 0;
  const n = html.length;
  while (i < n) {
    const menor = html.indexOf('<', i);
    if (menor === -1) {
      yield { tipo: 'texto', valor: decodificar(html.slice(i)) };
      return;
    }
    if (menor > i) yield { tipo: 'texto', valor: decodificar(html.slice(i, menor)) };
    i = menor;
    if (html.startsWith('<!--', i)) {
      const fin = html.indexOf('-->', i + 4);
      i = fin === -1 ? n : fin + 3;
      continue;
    }
    const siguiente = html[i + 1] ?? '';
    if (siguiente === '!' || siguiente === '?') {
      const fin = html.indexOf('>', i);
      i = fin === -1 ? n : fin + 1;
      continue;
    }
    const etiqueta = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(html.slice(i, i + 64));
    if (!etiqueta) {
      // Un «<» suelto es texto.
      yield { tipo: 'texto', valor: '<' };
      i += 1;
      continue;
    }
    const cierre = etiqueta[1] === '/';
    const nombre = etiqueta[2]!.toLowerCase();
    let j = i + etiqueta[0].length;
    const atributos: [string, string][] = [];
    const ATRIBUTO = /\s*([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?|\s*\/(?!>)/y;
    for (;;) {
      while (j < n && /\s/.test(html[j]!)) j++;
      if (j >= n) break;
      if (html[j] === '>') break;
      if (html.startsWith('/>', j)) {
        j += 1;
        continue;
      }
      ATRIBUTO.lastIndex = j;
      const m = ATRIBUTO.exec(html);
      if (!m || m[0].length === 0) {
        j += 1;
        continue;
      }
      if (m[1]) atributos.push([m[1].toLowerCase(), decodificar(m[2] ?? m[3] ?? m[4] ?? '')]);
      j = ATRIBUTO.lastIndex;
    }
    if (j >= n) return; // Etiqueta sin cerrar al final: se descarta lo que queda.
    i = j + 1;
    if (cierre) {
      yield { tipo: 'cierra', nombre };
      continue;
    }
    if (DESCARTADOS.has(nombre)) {
      const fin = new RegExp(`</${nombre}\\s*>`, 'ig');
      fin.lastIndex = i;
      const m = fin.exec(html);
      i = m ? fin.lastIndex : n;
      continue;
    }
    yield { tipo: 'abre', nombre, atributos };
  }
}

/**
 * Etiquetas que se conservan y con qué nombre: las de la firma de Bulwark
 * (SIGNATURE_SANITIZE_CONFIG, lib/email-sanitization.ts) y, convertidas a la
 * más parecida de esas, las que genera el editor de Roundcube.
 */
const ETIQUETAS: Record<string, string> = {
  p: 'p', br: 'br', b: 'b', strong: 'strong', i: 'i', em: 'em', u: 'u', a: 'a', span: 'span', div: 'div',
  img: 'img', table: 'table', thead: 'thead', tbody: 'tbody', tfoot: 'tfoot', tr: 'tr', td: 'td', th: 'th',
  font: 'span', small: 'span', big: 'span', s: 'span', strike: 'span', del: 'span', ins: 'u', sub: 'span',
  sup: 'span', code: 'span', tt: 'span', cite: 'i', h1: 'div', h2: 'div', h3: 'div', h4: 'div', h5: 'div',
  h6: 'div', ul: 'div', ol: 'div', li: 'div', blockquote: 'div', pre: 'div', center: 'div', address: 'div',
  hr: 'br', caption: 'div', section: 'div', article: 'div', header: 'div', footer: 'div', label: 'span',
};
const VACIAS = new Set(['br', 'img']);

const NUMERO_RE = /^\d{1,4}%?$/;
const ALINEACION = new Set(['left', 'right', 'center', 'justify']);
const ALINEACION_V = new Set(['top', 'middle', 'bottom', 'baseline']);
const COLOR_RE = /^#?[0-9a-zA-Z]{1,20}$/;
const FUENTE_RE = /^[a-zA-Z0-9 ,'-]{1,100}$/;

/** Propiedades CSS que no se copian: sacan la firma de su sitio o cargan cosas. */
const CSS_PROHIBIDAS = new Set(['position', 'behavior', 'behaviour', '-moz-binding', 'content', 'z-index', 'cursor']);
const CSS_VALOR_PROHIBIDO = /url\s*\(|expression|javascript:|vbscript:|@import|[\\<>]|\/\*|image-set|attr\s*\(/i;

/** Estilo en línea con solo declaraciones inofensivas; vacío si no queda ninguna. */
function estilo(valor: string): string {
  if (valor.length > 2000) return '';
  const salida: string[] = [];
  for (const declaracion of valor.split(';')) {
    const dos = declaracion.indexOf(':');
    if (dos === -1) continue;
    const propiedad = declaracion.slice(0, dos).trim().toLowerCase();
    const contenido = declaracion.slice(dos + 1).trim().replace(/\s+/g, ' ');
    if (!/^-?[a-z][a-z-]{0,39}$/.test(propiedad) || CSS_PROHIBIDAS.has(propiedad)) continue;
    if (!contenido || contenido.length > 200 || CSS_VALOR_PROHIBIDO.test(contenido) || /[\u0000-\u001f\u007f]/.test(contenido)) continue;
    salida.push(`${propiedad}: ${contenido}`);
  }
  return salida.join('; ');
}

/** Enlace de la firma: web, correo o teléfono. */
function hrefPermitido(valor: string): string | null {
  const url = valor.trim();
  if (!url || url.length > 1000 || /[\s\u0000-\u001f\u007f"'<>`\\]/.test(url)) return null;
  return /^(https?:\/\/|mailto:|tel:)/i.test(url) ? url : null;
}

/** Imagen de la firma: como Bulwark, https o una imagen incrustada de mapa de bits. */
function srcPermitido(valor: string, incrustadas: boolean): string | null {
  const src = valor.trim();
  if (/^https:\/\/[^\s"'<>`\\]+$/i.test(src) && src.length <= 1000) return src;
  if (incrustadas && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(src)) return src;
  return null;
}

function atributosPermitidos(origen: string, destino: string, atributos: [string, string][], incrustadas: boolean): [string, string][] | null {
  const salida: [string, string][] = [];
  const estilos: string[] = [];
  for (const [nombre, valor] of atributos) {
    if (nombre === 'style') {
      const limpio = estilo(valor);
      if (limpio) estilos.push(limpio);
    } else if (nombre === 'title' || (nombre === 'alt' && destino === 'img')) {
      const texto = linea(valor, 200);
      if (texto) salida.push([nombre, texto]);
    } else if (nombre === 'href' && destino === 'a') {
      const href = hrefPermitido(valor);
      if (href) salida.push(['href', href]);
    } else if (nombre === 'src' && destino === 'img') {
      const src = srcPermitido(valor, incrustadas);
      if (!src) return null; // Como Bulwark: una imagen que no se puede mostrar se quita entera.
      salida.push(['src', src]);
    } else if (['width', 'height'].includes(nombre) && ['img', 'table', 'td', 'th'].includes(destino)) {
      if (NUMERO_RE.test(valor.trim())) salida.push([nombre, valor.trim()]);
    } else if (['border', 'cellpadding', 'cellspacing'].includes(nombre) && destino === 'table') {
      if (NUMERO_RE.test(valor.trim())) salida.push([nombre, valor.trim()]);
    } else if (['colspan', 'rowspan'].includes(nombre) && (destino === 'td' || destino === 'th')) {
      if (/^\d{1,3}$/.test(valor.trim())) salida.push([nombre, valor.trim()]);
    } else if (nombre === 'align' && ['p', 'div', 'table', 'tr', 'td', 'th', 'img'].includes(destino)) {
      if (ALINEACION.has(valor.trim().toLowerCase())) salida.push(['align', valor.trim().toLowerCase()]);
    } else if (nombre === 'valign' && ['tr', 'td', 'th'].includes(destino)) {
      if (ALINEACION_V.has(valor.trim().toLowerCase())) salida.push(['valign', valor.trim().toLowerCase()]);
    } else if (nombre === 'bgcolor' && ['table', 'tr', 'td', 'th'].includes(destino)) {
      if (COLOR_RE.test(valor.trim())) salida.push(['bgcolor', valor.trim()]);
    } else if (origen === 'font' && nombre === 'color' && COLOR_RE.test(valor.trim())) {
      estilos.push(`color: ${valor.trim()}`);
    } else if (origen === 'font' && nombre === 'face' && FUENTE_RE.test(valor.trim())) {
      estilos.push(`font-family: ${valor.trim()}`);
    }
  }
  if (destino === 'img' && !salida.some(([n]) => n === 'src')) return null;
  if (estilos.length) salida.push(['style', estilos.join('; ')]);
  return salida;
}

/**
 * Firma HTML lista para el motor: solo las etiquetas y atributos que admite
 * la firma de Bulwark, enlaces web, de correo o de teléfono, imágenes https o
 * incrustadas (sin `incrustadas`, solo https), estilos sin url() ni
 * expresiones y todo el texto escapado. Se reconstruye desde cero: nada de la
 * entrada pasa tal cual. Bulwark la vuelve a limpiar al mostrarla y al enviar.
 */
export function sanearFirmaHtml(html: string, opciones: { incrustadas?: boolean } = {}): string {
  const incrustadas = opciones.incrustadas ?? true;
  const pila: string[] = [];
  let salida = '';
  for (const ficha of fichas(html)) {
    if (ficha.tipo === 'texto') {
      salida += escaparTexto(ficha.valor);
      continue;
    }
    const destino = ETIQUETAS[ficha.nombre];
    if (!destino) continue;
    if (ficha.tipo === 'cierra') {
      if (VACIAS.has(destino)) continue;
      const posicion = pila.lastIndexOf(destino);
      if (posicion === -1) continue;
      while (pila.length > posicion) salida += `</${pila.pop()}>`;
      continue;
    }
    const atributos = atributosPermitidos(ficha.nombre, destino, ficha.atributos, incrustadas);
    if (!atributos) continue;
    if (!VACIAS.has(destino) && pila.length >= 40) continue;
    salida += `<${destino}${atributos.map(([n, v]) => ` ${n}="${escaparAtributo(v)}"`).join('')}>`;
    if (!VACIAS.has(destino)) pila.push(destino);
  }
  while (pila.length) salida += `</${pila.pop()}>`;
  // Una firma que solo tiene etiquetas vacías no es una firma.
  return (textoDeFirmaHtml(salida) || /<img /.test(salida)) ? salida.trim() : '';
}

const BLOQUES = new Set(['p', 'div', 'tr', 'li', 'ul', 'ol', 'table', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'center', 'address']);

/** Texto de una firma HTML para `textSignature`: los párrafos y saltos como líneas. */
export function textoDeFirmaHtml(html: string): string {
  let salida = '';
  for (const ficha of fichas(html)) {
    if (ficha.tipo === 'texto') salida += ficha.valor.replace(/\s+/g, ' ');
    else if (ficha.nombre === 'br' || ficha.nombre === 'hr') salida += '\n';
    else if (ficha.tipo === 'cierra' && BLOQUES.has(ficha.nombre)) salida += '\n';
    else if (ficha.tipo === 'abre' && BLOQUES.has(ficha.nombre) && salida && !salida.endsWith('\n')) salida += '\n';
    else if (ficha.tipo === 'cierra' && (ficha.nombre === 'td' || ficha.nombre === 'th')) salida += ' ';
  }
  return parrafo(
    salida
      .replace(/\u00a0/g, ' ')
      .split('\n')
      .map((l) => l.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n'),
  );
}

export interface FirmasMotor {
  textSignature: string;
  htmlSignature: string;
  /** No cabía entera en el motor: se ha quitado algo (las imágenes incrustadas, el formato o el final del texto). */
  recortada: boolean;
}

/**
 * Las firmas de una identidad de Roundcube para el motor. Una firma HTML va
 * limpia en `htmlSignature` y en texto en `textSignature` (la que usan los
 * clientes sin HTML). Si la HTML no cabe en los 2047 bytes del motor, se
 * prueba sin las imágenes incrustadas y, si aun así no cabe, queda solo la de
 * texto (Bulwark usa la de texto cuando no hay HTML).
 */
export function firmasParaMotor(firma: string, html: boolean): FirmasMotor {
  if (!html) {
    const texto = recortarBytes(parrafo(firma), MAX_BYTES_FIRMA);
    return { textSignature: texto.valor, htmlSignature: '', recortada: texto.recortado };
  }
  let limpia = sanearFirmaHtml(firma);
  let recortada = false;
  if (bytesUtf8(limpia) > MAX_BYTES_FIRMA) {
    limpia = sanearFirmaHtml(firma, { incrustadas: false });
    recortada = true;
  }
  if (bytesUtf8(limpia) > MAX_BYTES_FIRMA) limpia = '';
  const texto = recortarBytes(textoDeFirmaHtml(limpia || sanearFirmaHtml(firma)), MAX_BYTES_FIRMA);
  return { textSignature: texto.valor, htmlSignature: limpia, recortada: recortada || texto.recortado };
}

/* -------------------------------- Identidades --------------------------------- */

export interface DireccionJmap {
  name: string | null;
  email: string;
}

/** Identidad de Roundcube preparada para el motor. */
export interface IdentidadNueva {
  name: string;
  email: string;
  replyTo: DireccionJmap[] | null;
  bcc: DireccionJmap[] | null;
  textSignature: string;
  htmlSignature: string;
  recortada: boolean;
  /** Identidades de Roundcube que representa («fila:id»): dos iguales van juntas. */
  origenes: string[];
}

/** Identidad que ya tiene el buzón en el motor. */
export interface IdentidadMotor {
  id: string;
  name: string;
  email: string;
  replyTo: DireccionJmap[] | null;
  bcc: DireccionJmap[] | null;
  textSignature: string;
  htmlSignature: string;
}

function direccionesJmap(lista: { nombre: string; correo: string }[]): DireccionJmap[] | null {
  const salida: DireccionJmap[] = [];
  for (const d of lista) {
    const correo = correoValido(d.correo);
    if (!correo || salida.some((s) => s.email === correo) || salida.length >= 10) continue;
    const nombre = linea(d.nombre, 128);
    salida.push({ name: nombre || null, email: correo });
  }
  return salida.length ? salida : null;
}

/**
 * Las identidades de Roundcube que se pueden llevar al motor: solo con una
 * dirección de la cuenta (el motor tampoco admite otras: «E-mail address not
 * configured for this account»). Como mailway_cuentas tras un cambio de
 * dominio, si ninguna usa la dirección vigente, la primera que use una
 * anterior del buzón (`otras`) pasa a la vigente. Las repetidas (dos filas
 * del mismo buzón con la misma identidad) van una vez.
 */
export function identidadesParaMotor(
  exportadas: IdentidadExportada[],
  opciones: { direcciones: string[]; email: string; otras: string[] },
): { identidades: IdentidadNueva[]; omitidas: number } {
  const propias = new Set(opciones.direcciones.map((d) => d.toLowerCase()));
  const vigente = opciones.email.toLowerCase();
  const otras = new Set(opciones.otras.map((d) => d.toLowerCase()));
  const correos = exportadas.map((i) => i.correo.trim().toLowerCase());
  if (!correos.includes(vigente)) {
    const anterior = correos.findIndex((c) => otras.has(c));
    if (anterior !== -1) correos[anterior] = vigente;
  }
  const identidades: IdentidadNueva[] = [];
  let omitidas = 0;
  exportadas.forEach((i, indice) => {
    const email = correoValido(correos[indice]!);
    if (!email || !propias.has(email)) {
      omitidas += 1;
      return;
    }
    const firmas = firmasParaMotor(i.firma, i.firmaHtml);
    const nueva: IdentidadNueva = {
      name: linea(i.nombre, 128),
      email,
      replyTo: direccionesJmap(i.responderA),
      bcc: direccionesJmap(i.cco),
      textSignature: firmas.textSignature,
      htmlSignature: firmas.htmlSignature,
      recortada: firmas.recortada,
      origenes: [`${i.fila}:${i.id}`],
    };
    const igual = identidades.find((x) => mismaIdentidad(x, nueva));
    if (igual) igual.origenes.push(...nueva.origenes);
    else identidades.push(nueva);
  });
  return { identidades, omitidas };
}

function mismasDirecciones(a: DireccionJmap[] | null, b: DireccionJmap[] | null): boolean {
  const x = (a ?? []).map((d) => d.email.toLowerCase()).sort();
  const y = (b ?? []).map((d) => d.email.toLowerCase()).sort();
  return x.length === y.length && x.every((d, i) => d === y[i]);
}

function mismaIdentidad(a: IdentidadNueva, b: IdentidadNueva): boolean {
  return (
    a.email === b.email &&
    a.name === b.name &&
    a.textSignature === b.textSignature &&
    a.htmlSignature === b.htmlSignature &&
    mismasDirecciones(a.replyTo, b.replyTo) &&
    mismasDirecciones(a.bcc, b.bcc)
  );
}

/**
 * ¿Ya tiene el motor lo que trae esta identidad? Lo que viene vacío no
 * cuenta: una identidad de Roundcube sin firma no crea otra junto a la que el
 * titular ya tiene con firma.
 */
function cubierta(e: IdentidadMotor, n: IdentidadNueva): boolean {
  return (
    e.email.toLowerCase() === n.email &&
    (n.name === '' || e.name === n.name) &&
    (n.textSignature === '' || e.textSignature === n.textSignature) &&
    (n.htmlSignature === '' || e.htmlSignature === n.htmlSignature) &&
    (n.replyTo === null || mismasDirecciones(e.replyTo, n.replyTo)) &&
    (n.bcc === null || mismasDirecciones(e.bcc, n.bcc))
  );
}

/** La que crea Stalwart por cada dirección: sin firmas, sin «responder a» ni CCO. */
function sinTocar(e: IdentidadMotor): boolean {
  return !e.textSignature && !e.htmlSignature && !e.replyTo?.length && !e.bcc?.length;
}

export interface CambiosIdentidad {
  name?: string;
  replyTo?: DireccionJmap[] | null;
  bcc?: DireccionJmap[] | null;
  textSignature?: string;
  htmlSignature?: string;
}

export interface PlanIdentidades {
  crear: IdentidadNueva[];
  actualizar: { id: string; cambios: CambiosIdentidad }[];
  /** Las que el motor ya tenía (o no traían nada nuevo). */
  iguales: number;
  /** La identidad del motor que representa a cada una que ya tenía o se completa (no las que se crean). */
  asignadas: { nueva: IdentidadNueva; id: string }[];
}

/**
 * Qué hacer en el motor con cada identidad de Roundcube, sin repetir nada al
 * volver a ejecutarlo:
 * 1. Si una del motor ya la cubre (la de una ejecución anterior o la que el
 *    titular ya configuró), nada.
 * 2. Si hay una de esa dirección sin tocar (la que crea Stalwart), se completa
 *    con el nombre, las firmas, «responder a» y CCO de Roundcube.
 * 3. Si no, se crea otra con esa dirección.
 * Cada identidad del motor se usa como mucho para una de Roundcube.
 */
export function planIdentidades(existentes: IdentidadMotor[], nuevas: IdentidadNueva[]): PlanIdentidades {
  const estado = existentes.map((e) => ({ ...e }));
  const usadas = new Set<string>();
  const plan: PlanIdentidades = { crear: [], actualizar: [], iguales: 0, asignadas: [] };
  for (const n of nuevas) {
    const igual = estado.find((e) => !usadas.has(e.id) && cubierta(e, n)) ?? estado.find((e) => cubierta(e, n));
    if (igual) {
      usadas.add(igual.id);
      plan.iguales += 1;
      plan.asignadas.push({ nueva: n, id: igual.id });
      continue;
    }
    const libre = estado.find((e) => !usadas.has(e.id) && e.email.toLowerCase() === n.email && sinTocar(e));
    if (libre) {
      const cambios: CambiosIdentidad = {};
      if (n.name) cambios.name = n.name;
      if (n.replyTo) cambios.replyTo = n.replyTo;
      if (n.bcc) cambios.bcc = n.bcc;
      if (n.textSignature) cambios.textSignature = n.textSignature;
      if (n.htmlSignature) cambios.htmlSignature = n.htmlSignature;
      Object.assign(libre, cambios);
      usadas.add(libre.id);
      plan.actualizar.push({ id: libre.id, cambios });
      plan.asignadas.push({ nueva: n, id: libre.id });
      continue;
    }
    plan.crear.push(n);
  }
  return plan;
}

/**
 * Lo que hay que cambiar en una identidad del motor para que diga lo mismo
 * que la de Roundcube (que se cambió después de copiarla), o null si ya lo
 * dice. Las firmas, «responder a» y CCO se sustituyen también cuando en
 * Roundcube han quedado vacíos: la identidad es la que se copió y nadie la ha
 * tocado en Bulwark. El nombre vacío no: al copiarla tampoco se
 * quitó el que ya tenía la identidad del motor.
 */
export function cambiosDeIdentidad(e: IdentidadMotor, n: IdentidadNueva): CambiosIdentidad | null {
  const cambios: CambiosIdentidad = {};
  if (n.name && e.name !== n.name) cambios.name = n.name;
  if (e.textSignature !== n.textSignature) cambios.textSignature = n.textSignature;
  if (e.htmlSignature !== n.htmlSignature) cambios.htmlSignature = n.htmlSignature;
  if (direccionesDistintas(e.replyTo, n.replyTo)) cambios.replyTo = n.replyTo;
  if (direccionesDistintas(e.bcc, n.bcc)) cambios.bcc = n.bcc;
  return Object.keys(cambios).length ? cambios : null;
}

/** Listas de direcciones distintas (direcciones o nombres), sin importar el orden. */
function direccionesDistintas(a: DireccionJmap[] | null, b: DireccionJmap[] | null): boolean {
  const texto = (l: DireccionJmap[] | null) =>
    (l ?? []).map((d) => `${d.email.toLowerCase()}\u0000${d.name ?? ''}`).sort().join('\u0001');
  return texto(a) !== texto(b);
}

/* ------------------------- Copia de lo cambiado después ------------------------- */

/**
 * Propiedades de una tarjeta de contacto que escribe el traspaso: las que se
 * comparan y se sustituyen al copiar un contacto que cambió en Roundcube.
 * `uid`, `kind` y `addressBookIds` no se tocan.
 */
const PROPIEDADES_CONTACTO = [
  'name',
  'nicknames',
  'organizations',
  'titles',
  'emails',
  'phones',
  'addresses',
  'links',
  'onlineServices',
  'anniversaries',
  'notes',
  'media',
] as const;

/** Valor normalizado para comparar: sin claves vacías y con las claves en orden. */
function normalizado(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(normalizado);
  if (valor && typeof valor === 'object') {
    const salida: Record<string, unknown> = {};
    for (const clave of Object.keys(valor).sort()) {
      const v = (valor as Record<string, unknown>)[clave];
      if (v !== undefined && v !== null) salida[clave] = normalizado(v);
    }
    return salida;
  }
  return valor;
}

/**
 * Una foto de una tarjeta del motor guardada como blob (Stalwart 1.x guarda
 * así el `data:` que escribe el traspaso y devuelve su `blobId`), con su
 * contenido como `data:`, igual que la escribe tarjetaDeContacto. Sin esto,
 * cada copia vería la foto distinta y la volvería a escribir. Si el contenido
 * no es PNG, JPEG o WebP de hasta 256 KB (una foto que no puso el traspaso),
 * la entrada queda como estaba.
 */
export function fotoDeBlobComoDatos(entrada: Record<string, unknown>, contenido: Buffer): Record<string, unknown> {
  const tipo = tipoDeImagen(contenido);
  if (!tipo || contenido.length > 256 * 1024) return entrada;
  const { blobId: _blob, ...resto } = entrada;
  return { ...resto, uri: `data:${tipo};base64,${contenido.toString('base64')}`, mediaType: tipo };
}

/**
 * Lo que se compara de cada foto: lo que escribe el traspaso (`kind`, `uri` y
 * `mediaType`). Lo que añada el motor al guardarla (su tamaño, por ejemplo) no
 * es un cambio del contacto.
 */
function mediaParaComparar(valor: unknown): unknown {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return valor;
  const salida: Record<string, unknown> = {};
  for (const [clave, entrada] of Object.entries(valor as Record<string, unknown>)) {
    if (!entrada || typeof entrada !== 'object') {
      salida[clave] = entrada;
      continue;
    }
    const { kind, uri, blobId, mediaType } = entrada as Record<string, unknown>;
    salida[clave] = { kind, uri, blobId, mediaType };
  }
  return salida;
}

/**
 * Parche de ContactCard/set para que una tarjeta del motor diga lo mismo que
 * `datos` (una tarjeta de tarjetaDeContacto), o null si ya lo dice. Lo que el
 * contacto ya no tiene se quita (null).
 */
export function parcheDeContacto(actual: Record<string, unknown>, datos: Record<string, unknown>): Record<string, unknown> | null {
  const parche: Record<string, unknown> = {};
  for (const propiedad of PROPIEDADES_CONTACTO) {
    const nuevo = datos[propiedad] ?? null;
    const comparable = (v: unknown) => normalizado(propiedad === 'media' ? mediaParaComparar(v) : v);
    if (JSON.stringify(comparable(actual[propiedad] ?? null)) !== JSON.stringify(comparable(nuevo))) {
      parche[propiedad] = nuevo;
    }
  }
  return Object.keys(parche).length ? parche : null;
}

/** Ids más altos de Roundcube ya vistos de una fila: contactos, grupos e identidades. */
export interface IdsVistos {
  c: number;
  g: number;
  i: number;
}

const idsVistosSchema = z.object({ c: idsSchema, g: idsSchema, i: idsSchema });

/** Tarjetas cambiadas en el motor que se recuerdan como mucho; con más, ya no se actualiza ninguna. */
export const MAX_TARJETAS_CAMBIADAS = 50_000;

/**
 * Lo que el traspaso de un buzón recuerda entre copias (columna
 * `seguimiento` de roundcube_traspasos):
 * - `vistos`: por fila de Roundcube, el id más alto ya copiado (o mirado) de
 *   cada tipo. Los ids de Roundcube solo crecen: lo que falta en el motor con
 *   un id menor o igual ya se copió (o se descartó) y el titular lo borró en
 *   Bulwark; nunca se vuelve a crear.
 * - `tarjetas` e `identidades`: el estado JMAP de cada tipo tras la última
 *   escritura del traspaso (o la última lectura sin escribir). Lo que el
 *   motor dice que cambió desde entonces lo cambió el titular (o un cliente
 *   suyo) y no se pisa.
 * - `cambiadas`: ids de las tarjetas del motor que el titular ha cambiado
 *   desde que existen (o de las que no se sabe: las que ya estaban cuando el
 *   motor no podía decir qué cambió). Nunca se sustituyen.
 * - `sinActualizar`: hay demasiadas para recordarlas; ya no se sustituye
 *   ninguna tarjeta (solo se crean las nuevas).
 * - `identidadesMotor`: la identidad del motor de cada una de Roundcube
 *   («fila:id» → id), las únicas que se sustituyen. La que el titular cambia
 *   sale de aquí.
 */
export const seguimientoSchema = z.object({
  vistos: z.record(z.string().regex(/^\d{1,12}$/), idsVistosSchema),
  tarjetas: z.string().max(200).optional(),
  identidades: z.string().max(200).optional(),
  cambiadas: z.array(z.string().max(200)).max(MAX_TARJETAS_CAMBIADAS).optional(),
  sinActualizar: z.boolean().optional(),
  identidadesMotor: z.record(z.string().max(40), z.string().max(200)).optional(),
});
export type Seguimiento = z.infer<typeof seguimientoSchema>;

/** El seguimiento guardado, o null si no hay (copia de una versión anterior) o no se entiende. */
export function leerSeguimiento(texto: string | null): Seguimiento | null {
  if (!texto) return null;
  try {
    const r = seguimientoSchema.safeParse(JSON.parse(texto));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export function idVisto(seg: Seguimiento, fila: number, tipo: keyof IdsVistos): number {
  return seg.vistos[String(fila)]?.[tipo] ?? 0;
}

/** Anota que se ha visto (copiado o mirado) el elemento `id` de esa fila. */
export function verId(seg: Seguimiento, fila: number, tipo: keyof IdsVistos, id: number): void {
  const actual = (seg.vistos[String(fila)] ??= { c: 0, g: 0, i: 0 });
  actual[tipo] = Math.max(actual[tipo], id);
}
