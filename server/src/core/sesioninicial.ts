/**
 * Sesión incluida en la propia página del panel.
 *
 * Al abrir cualquier vista, la web esperaba a `/api/setup/status` y `/api/auth/me` antes de pedir los
 * datos: un viaje entero al servidor en el que solo se veía «Preparando tu panel…». El servidor ya
 * sabe quién pide la página, así que se lo dice en ella.
 *
 * Son las mismas respuestas de esas dos rutas, para la misma persona: nunca la sesión ni un secreto.
 * Van en un bloque de datos (`application/json`), que el navegador no ejecuta. La página sale con
 * `no-store` y sin comprimir (ver el comentario de la compresión en `app.ts`). Sin sesión, la página
 * es el fichero de siempre y la web pregunta.
 */
export const ID_SESION_INICIAL = 'sesion-inicial';

/** El portal del titular y los enlaces de un solo uso (`esRutaPortal` y `esRutaBienvenida` en web/src/App.tsx). */
const FUERA_DEL_PANEL = /^\/(?:conectar|mi-buzon|bienvenida|restablecer|acceso)(?:\/|$)/;

export function admiteSesionInicial(url: string): boolean {
  return !FUERA_DEL_PANEL.test(url.split('?')[0] ?? '');
}

/** La página con los datos dentro. `<` va escapado: ningún nombre puede cerrar el bloque. */
export function paginaConSesion(html: string, datos: object): string {
  const corte = html.indexOf('</head>');
  if (corte < 0) return html;
  const json = JSON.stringify(datos).replaceAll('<', '\\u003c');
  return `${html.slice(0, corte)}<script type="application/json" id="${ID_SESION_INICIAL}">${json}</script>${html.slice(corte)}`;
}
