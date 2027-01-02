/**
 * Las plantillas de correo de partida del correo web. Bulwark ya trae las
 * plantillas (botón «Plantillas» del redactor, «Guardar como plantilla» y el
 * aviso al enviar con campos `{{…}}` sin rellenar): aquí solo está el texto
 * que Mailway le entrega en `organisation.templates.library` de su política.
 *
 * La cabecera es la misma imagen que la de los correos automáticos
 * (core/bandacorreo.ts): el logotipo, el tipo de correo y su dibujo. El resto
 * son un título, párrafos y filas de datos con estilos en línea: el redactor
 * no conserva la tarjeta ni el pie de esos correos. No se fija el color del
 * texto ni del fondo, para que el modo oscuro de cada programa haga lo suyo.
 *
 * La imagen va dentro de la plantilla (`data:`). Bulwark la sube al aplicarla
 * y la envía incrustada en el mensaje (`cid:`), sin servidores externos.
 *
 * Cada campo lleva de partida su nombre entre corchetes. Sin él, «Insertar
 * con valores» deja vacío lo que no se escribe y nada avisa al enviar; con él
 * queda «[Importe]», que Bulwark detecta. Los corchetes, con una sola palabra
 * en mayúscula inicial: es lo que reconoce. Van solo en el cuerpo (el
 * selector enseña el asunto tal cual), así que todo campo del asunto tiene que
 * estar también en el cuerpo.
 *
 * Sin la base de datos ni el motor: lo importa bulwark.ts.
 */
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { ANCHO_CABECERA, piezasCorreo } from '../core/bandacorreo';
import { cabeceraLigera } from '../core/cabeceraligera';

export interface PlantillaCorreo {
  id: string;
  name: string;
  subject: string;
  body: string;
  isHTML: boolean;
  category: string;
}

/** El negocio que firma la cabecera. */
export interface MembretePlantillas {
  nombre: string;
  /** La marca de quien da el servicio lleva su cursor «_». */
  cursor?: boolean;
  /** Su logotipo para fondo oscuro, en PNG. Sin él, la cabecera lleva el nombre en texto. */
  logo?: Buffer | null;
}

/** Tope de Bulwark para el nombre de la cabecera: más largo no cabe en un móvil. */
const MAX_MEMBRETE = 80;
const ACENTO = '#007e9c';
/** El fondo de la cabecera de los correos automáticos. */
const TINTA = '#131928';
const RAYA = '#c9d3e3';
/** Tope del cuerpo de una plantilla en Bulwark (64 KiB): lo que pasa, lo corta. Se deja sitio para el texto. */
const MAX_IMAGEN = 56 * 1024;
/** Sin ella, Outlook para Windows pone Times New Roman. Va en cada párrafo: es lo que conserva el redactor. */
const LETRA = 'font-family: Arial, sans-serif';

function escapar(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Anota en el PNG que va al doble de resolución (192 ppp). Bulwark quita el
 * atributo `width` y Outlook para Windows no mira el estilo: sin esto, tomaría
 * los 1200 píxeles de la imagen como su ancho.
 */
function alDoble(png: Buffer): Buffer {
  const FIN_IHDR = 33;
  const cuerpo = Buffer.alloc(13);
  cuerpo.write('pHYs', 0, 'latin1');
  cuerpo.writeUInt32BE(7559, 4);
  cuerpo.writeUInt32BE(7559, 8);
  cuerpo[12] = 1;
  const trozo = Buffer.alloc(21);
  trozo.writeUInt32BE(9, 0);
  cuerpo.copy(trozo, 4);
  trozo.writeUInt32BE(zlib.crc32(cuerpo), 17);
  return Buffer.concat([png.subarray(0, FIN_IHDR), trozo, png.subarray(FIN_IHDR)]);
}

/**
 * Las cabeceras ya compuestas: el vigilante calcula la política cada minuto y
 * pintar una tarda unos 30 ms. La cadena vacía es un logotipo que no sirve.
 */
const cabeceras = new Map<string, string>();
const MAX_CABECERAS = 400;

/** La imagen de la cabecera; null si el logotipo no se puede leer o no cabe. */
function imagenCabecera(logo: Buffer, nombre: string, tipo: string): string | null {
  const clave = `${createHash('sha256').update(logo).digest('hex')}:${nombre}:${tipo}`;
  let src = cabeceras.get(clave);
  if (src === undefined) {
    const png = piezasCorreo(logo, nombre, tipo)?.imagenes[0]?.content;
    src = png ? `data:image/png;base64,${alDoble(cabeceraLigera(png) ?? png).toString('base64')}` : '';
    if (src.length > MAX_IMAGEN) src = '';
    if (cabeceras.size >= MAX_CABECERAS) cabeceras.clear();
    cabeceras.set(clave, src);
  }
  return src || null;
}

/**
 * La cabecera: la imagen de los correos automáticos o, sin logotipo, el nombre
 * en texto. Las llaves se quitan del nombre para que no se tomen por un campo.
 */
function cabecera(membrete: MembretePlantillas | undefined, tipo: string): string {
  const nombre = membrete?.nombre.replace(/[{}]/g, '').trim().slice(0, MAX_MEMBRETE);
  if (!nombre) return '';
  const imagen = membrete?.logo ? imagenCabecera(membrete.logo, nombre, tipo) : null;
  if (imagen) {
    // Sin las llaves ni los corchetes, que el aviso al enviar tomaría por un dato sin rellenar.
    const alternativo = escapar([nombre, tipo].filter(Boolean).join(' · ').replace(/[[\]]/g, ''));
    // Con la tinta detrás, el modo oscuro de Bulwark no invierte la imagen; el degradado liso, porque aclara
    // un fondo de color y no un degradado. El texto blanco es para el alternativo y para lo que se escriba ahí.
    return (
      `<p style="${LETRA}; background-color: ${TINTA}; background-image: linear-gradient(${TINTA}, ${TINTA}); color: #ffffff; max-width: ${ANCHO_CABECERA}px">` +
      `<img src="${imagen}" alt="${alternativo}" width="${ANCHO_CABECERA}" style="display: block; width: 100%; max-width: ${ANCHO_CABECERA}px; height: auto"></p>`
    );
  }
  const cursor = membrete?.cursor ? `<span style="color: ${ACENTO}">_</span>` : '';
  return `<p style="${LETRA}; border-bottom: 2px solid ${ACENTO}; padding-bottom: 8px; margin-bottom: 20px; font-size: 20px"><strong>${escapar(nombre)}${cursor}</strong></p>`;
}

const titulo = (texto: string): string => `<h1 style="${LETRA}; font-size: 26px; line-height: 1.2; font-weight: 700; margin: 20px 0 16px">${texto}</h1>`;
const p = (texto: string): string => `<p style="${LETRA}">${texto}</p>`;

function datos(filas: [string, string][]): string {
  const celda = `border: 0; border-top: 1px solid ${RAYA}; padding: 11px 0`;
  const cuerpo = filas
    .map(([etiqueta, valor]) => `<tr><td style="${celda}; text-align: left">${p(etiqueta)}</td><td style="${celda}; text-align: right">${p(`<strong>${valor}</strong>`)}</td></tr>`)
    .join('');
  return `<table style="border-collapse: collapse; width: 100%; max-width: ${ANCHO_CABECERA}px"><tbody>${cuerpo}</tbody></table>`;
}

const SALUDO = p('Hola, {{nombre:[Nombre]}}:');
const DESPEDIDA = p('Un saludo,<br>{{sender_name}}');

/** `tipo` va en la cabecera y elige su dibujo (`dibujoDeTipo`). */
const PLANTILLAS: { id: string; name: string; category: string; subject: string; tipo: string; titulo: string; cuerpo: string[] }[] = [
  {
    // La que vale para todo: sin tipo, título ni asunto. El texto se escribe en
    // el propio mensaje, no en la ventana de campos, y su hueco avisa igual al enviar.
    id: 'mailway-general',
    name: 'Correo general',
    category: 'General',
    subject: '',
    tipo: '',
    titulo: '',
    cuerpo: [p('[Mensaje]')],
  },
  {
    id: 'mailway-presupuesto',
    name: 'Envío de presupuesto',
    category: 'Ventas',
    subject: 'Presupuesto {{numero}}: {{concepto}}',
    tipo: 'Presupuesto',
    titulo: 'Tu presupuesto',
    cuerpo: [
      p('Gracias por tu interés. Te envío adjunto el presupuesto de {{concepto:[Concepto]}}.'),
      datos([['Presupuesto', '{{numero:[Número]}}'], ['Importe', '{{importe:[Importe]}}'], ['Válido hasta', '{{fecha_limite:[Fecha]}}']]),
      p('Si tienes alguna duda o quieres cambiar algo, responde a este correo.'),
    ],
  },
  {
    id: 'mailway-seguimiento',
    name: 'Seguimiento',
    category: 'Ventas',
    subject: 'Seguimiento: {{tema}}',
    tipo: 'Seguimiento',
    titulo: '¿Has podido revisarlo?',
    cuerpo: [
      p('Te escribo sobre {{tema:[Tema]}}.'),
      p('Si necesitas más información o prefieres hablar por teléfono, indícame cuándo te resulta conveniente.'),
    ],
  },
  {
    id: 'mailway-consulta',
    name: 'Respuesta a una consulta',
    category: 'Clientes',
    subject: 'Tu consulta sobre {{tema}}',
    tipo: 'Respuesta',
    titulo: 'Respuesta a tu consulta',
    cuerpo: [
      p('Gracias por tu consulta sobre {{tema:[Tema]}}.'),
      p('{{respuesta:[Respuesta]}}'),
      p('Si necesitas algo más, responde a este correo.'),
    ],
  },
  {
    id: 'mailway-bienvenida',
    name: 'Bienvenida',
    category: 'Clientes',
    subject: 'Te damos la bienvenida',
    tipo: 'Bienvenida',
    titulo: 'Te damos la bienvenida',
    cuerpo: [
      p('Gracias por confiar en nosotros.'),
      p('El siguiente paso es {{siguiente_paso:[Paso]}}.'),
      p('Si tienes cualquier duda, responde a este correo.'),
    ],
  },
  {
    id: 'mailway-factura',
    name: 'Envío de factura',
    category: 'Cobros',
    subject: 'Factura {{numero}}',
    tipo: 'Factura',
    titulo: 'Tu factura',
    cuerpo: [
      p('Te envío adjunta la factura de {{concepto:[Concepto]}}.'),
      datos([['Factura', '{{numero:[Número]}}'], ['Importe', '{{importe:[Importe]}}'], ['Vencimiento', '{{vencimiento:[Fecha]}}']]),
      p('Gracias.'),
    ],
  },
  {
    id: 'mailway-recordatorio',
    name: 'Recordatorio de pago',
    category: 'Cobros',
    subject: 'Recordatorio: factura {{numero}} pendiente',
    tipo: 'Pago',
    titulo: 'Factura pendiente de pago',
    cuerpo: [
      p('Según nuestros datos, esta factura se encuentra pendiente de pago:'),
      datos([['Factura', '{{numero:[Número]}}'], ['Importe', '{{importe:[Importe]}}'], ['Vencimiento', '{{vencimiento:[Fecha]}}']]),
      p('Si ya has realizado el pago, no tengas en cuenta este mensaje. Si necesitas una copia, responde a este correo.'),
    ],
  },
];

/**
 * Las plantillas, con el nombre del negocio en la cabecera o sin ella. Los
 * identificadores son siempre los mismos: las de un negocio sustituyen en sus
 * dominios a las de todos, en lugar de sumarse.
 */
export function plantillasDePartida(membrete?: MembretePlantillas): PlantillaCorreo[] {
  return PLANTILLAS.map(({ id, name, category, subject, tipo, titulo: encabezado, cuerpo }) => ({
    id,
    name,
    category,
    subject,
    isHTML: true,
    body: cabecera(membrete, tipo) + (encabezado && titulo(encabezado)) + SALUDO + cuerpo.join('') + DESPEDIDA,
  }));
}
