/**
 * Las plantillas de correo de partida del correo web. Bulwark ya trae las
 * plantillas (botón «Plantillas» del redactor, «Guardar como plantilla» y el
 * aviso al enviar con campos `{{…}}` sin rellenar): aquí solo está el texto
 * que Mailway le entrega en `organisation.templates.library` de su política.
 *
 * El diseño es deliberadamente sobrio: párrafos y una tabla con estilos en
 * línea, que es lo que conserva el redactor y lo que se ve igual en Gmail,
 * Outlook y el móvil. No fija el color del texto ni del fondo, para que el
 * modo oscuro de cada programa haga lo suyo.
 *
 * Cada campo lleva de partida su nombre entre corchetes. Sin él, «Insertar
 * con valores» deja vacío lo que no se escribe y nada avisa al enviar; con él
 * queda «[Importe]», que Bulwark detecta. Los corchetes, con una sola palabra
 * en mayúscula inicial: es lo que reconoce. Van solo en el cuerpo (el
 * selector enseña el asunto tal cual), así que todo campo del asunto tiene que
 * estar también en el cuerpo.
 *
 * Módulo sin dependencias: lo importa bulwark.ts.
 */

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
}

/** Tope de Bulwark para el nombre de la cabecera: más largo no cabe en un móvil. */
const MAX_MEMBRETE = 80;
const ACENTO = '#007e9c';
const RAYA = '#c9d3e3';
/** Sin ella, Outlook para Windows pone Times New Roman. Va en cada párrafo: es lo que conserva el redactor. */
const LETRA = 'font-family: Arial, Helvetica, sans-serif';

function escapar(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * La cabecera es texto, no una imagen: llega sin «Mostrar imágenes». Las
 * llaves se quitan del nombre para que no se tomen por un campo.
 */
function cabecera(membrete: MembretePlantillas | undefined): string {
  const nombre = membrete?.nombre.replace(/[{}]/g, '').trim().slice(0, MAX_MEMBRETE);
  if (!nombre) return '';
  const cursor = membrete?.cursor ? `<span style="color: ${ACENTO}">_</span>` : '';
  return `<p style="${LETRA}; border-bottom: 2px solid ${ACENTO}; padding-bottom: 8px; margin-bottom: 20px; font-size: 20px"><strong>${escapar(nombre)}${cursor}</strong></p>`;
}

const p = (texto: string): string => `<p style="${LETRA}">${texto}</p>`;

function datos(filas: [string, string][]): string {
  const celda = `border: 1px solid ${RAYA}; padding: 8px 12px; text-align: left; ${LETRA}`;
  const cuerpo = filas
    .map(([etiqueta, valor]) => `<tr><td style="${celda}">${p(etiqueta)}</td><td style="${celda}">${p(`<strong>${valor}</strong>`)}</td></tr>`)
    .join('');
  return `<table style="border-collapse: collapse"><tbody>${cuerpo}</tbody></table>`;
}

const SALUDO = p('Hola, {{nombre:[Nombre]}}:');
const DESPEDIDA = p('Un saludo,<br>{{sender_name}}');

const PLANTILLAS: { id: string; name: string; category: string; subject: string; cuerpo: string[] }[] = [
  {
    id: 'mailway-presupuesto',
    name: 'Envío de presupuesto',
    category: 'Ventas',
    subject: 'Presupuesto {{numero}}: {{concepto}}',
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
    cuerpo: [
      p('Te escribo sobre {{tema:[Tema]}}. ¿Has podido revisarlo?'),
      p('Si necesitas más información o prefieres hablar por teléfono, indícame cuándo te resulta conveniente.'),
    ],
  },
  {
    id: 'mailway-consulta',
    name: 'Respuesta a una consulta',
    category: 'Clientes',
    subject: 'Tu consulta sobre {{tema}}',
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
  const inicio = cabecera(membrete) + SALUDO;
  return PLANTILLAS.map(({ id, name, category, subject, cuerpo }) => ({
    id,
    name,
    category,
    subject,
    isHTML: true,
    body: inicio + cuerpo.join('') + DESPEDIDA,
  }));
}
