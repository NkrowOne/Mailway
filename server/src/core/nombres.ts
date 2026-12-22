import { z } from 'zod';

/*
 * Nombres que escribe una persona y que acaban en el motor de correo y en la
 * cabecera From: el nombre visible de un buzón y el de una contraseña de
 * aplicación.
 *
 * Un nombre largo que otro programa ha recortado por la mitad de un emoji
 * llega con medio carácter. Es un texto de JavaScript válido, pero no es
 * Unicode: el motor rechaza la petición entera y el buzón no se crea. Se quita
 * aquí, sin devolver un error, porque quien da el alta no puede arreglarlo.
 */

const MEDIO_CARACTER = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Sin medios caracteres, sin saltos de línea ni caracteres de control, y sin la unión de un emoji cortado al final. */
export function limpiarNombre(texto: string): string {
  return texto
    .replace(MEDIO_CARACTER, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim()
    .replace(/\u200d+$/, '');
}

/** Limpia el nombre antes de pasarle las comprobaciones de `esquema`. */
export function nombreLimpio<T extends z.ZodTypeAny>(esquema: T) {
  return z.preprocess((valor) => (typeof valor === 'string' ? limpiarNombre(valor) : valor), esquema);
}
