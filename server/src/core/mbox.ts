/**
 * Un mensaje en formato MBOX (variante «mboxrd»), el que importan Thunderbird,
 * Apple Mail y los demás. Una línea «From » separa los mensajes, así que las
 * del propio mensaje que empiecen igual se protegen con «>»: sin eso, un
 * correo podría partirse en dos al importarlo, o hacer pasar una parte suya
 * por otro mensaje.
 */

export interface EstadoMensaje {
  recibido: Date;
  leido: boolean;
  respondido: boolean;
  destacado: boolean;
}

const DIAS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MESES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function separador(d: Date): string {
  const dos = (n: number) => String(n).padStart(2, '0');
  const hora = `${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}:${dos(d.getUTCSeconds())}`;
  return `From - ${DIAS[d.getUTCDay()]} ${MESES[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')} ${hora} ${d.getUTCFullYear()}\n`;
}

/** Leído, respondido y destacado, en las cabeceras que entienden los programas de correo. */
function cabecerasDeEstado(e: EstadoMensaje): string {
  const mozilla = (e.leido ? 1 : 0) | (e.respondido ? 2 : 0) | (e.destacado ? 4 : 0);
  return (
    `Status: ${e.leido ? 'RO' : 'O'}\n` +
    `X-Status: ${e.respondido ? 'A' : ''}${e.destacado ? 'F' : ''}\n` +
    `X-Mozilla-Status: ${mozilla.toString(16).padStart(4, '0')}\n`
  );
}

/** Líneas completas: fines de línea de Unix y «From » protegido. */
function proteger(lineas: Buffer): Buffer {
  return Buffer.from(
    lineas.toString('latin1').replace(/\r\n/g, '\n').replace(/(^|\n)(>*From )/g, '$1>$2'),
    'latin1',
  );
}

export async function* mensajeEnMbox(estado: EstadoMensaje, datos: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  yield Buffer.from(separador(estado.recibido) + cabecerasDeEstado(estado), 'latin1');
  // Se envía por líneas enteras: un «From » partido entre dos trozos no se vería.
  let pendiente: Buffer[] = [];
  let acabaEnSalto = false;
  for await (const trozo of datos) {
    const corte = trozo.lastIndexOf(0x0a) + 1;
    if (corte === 0) {
      pendiente.push(trozo);
      continue;
    }
    yield proteger(Buffer.concat([...pendiente, trozo.subarray(0, corte)]));
    pendiente = corte < trozo.length ? [trozo.subarray(corte)] : [];
    acabaEnSalto = true;
  }
  const resto = Buffer.concat(pendiente);
  if (resto.length > 0) {
    yield proteger(resto);
    acabaEnSalto = false;
  }
  // Una línea en blanco separa cada mensaje del siguiente.
  yield Buffer.from(acabaEnSalto ? '\n' : '\n\n', 'latin1');
}
