/**
 * La copia del texto de un envío, para que la administración vea qué han mandado
 * sus propias aplicaciones. Lo que abre una cuenta no se guarda: claves, códigos,
 * contraseñas y la parte secreta de los enlaces. Se borra a los 30 días, como el
 * asunto (`plazos.ts`). Mismas reglas que `copiacorreo.ts` de Skyway.
 */
const MAX_COPIA = 20_000;

const CLAVES = /(?<![\p{L}\d])(?:sky_|ska_|skl_|skg_|skc_|ske_|skp_|skw_|skai_|mwt_|mw_|sk-|sk_|pk_|rk_|whsec_|ghp_|github_pat_|re_|AKIA)[\w.-]{4,}/gu;

const esSecreto = (s: string): boolean =>
  /^[0-9a-f]{16,}$/i.test(s) || (s.length >= 16 && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) || (s.length >= 32 && !s.includes('-'));

function taparEnlace(url: string): string {
  const final = /[.,;:)»]+$/.exec(url)?.[0] ?? '';
  const limpia = url.slice(0, url.length - final.length);
  const corte = limpia.search(/[?#]/);
  const base = corte < 0 ? limpia : limpia.slice(0, corte);
  const [esquema, resto = ''] = base.split('://');
  const tramos = resto.split('/').map((t, i) => (i === 0 ? t.replace(/^[^@]*@/, '') : esSecreto(t) ? '[oculto]' : t));
  return `${esquema}://${tramos.join('/')}${corte < 0 ? '' : `${limpia[corte]}[oculto]`}${final}`;
}

/** Un envío sin parte de texto: el HTML sin etiquetas, con la dirección de cada enlace. */
const deHtml = (html: string): string =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*?href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 $1 ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();

export function copiaDeCorreo(texto: string | undefined, html?: string): string {
  return (texto || deHtml((html ?? '').slice(0, 200_000)))
    .replace(CLAVES, '[oculto]')
    .replace(/\b[a-z][a-z\d+.-]{1,20}:\/\/[^\s<>"«]+/gi, taparEnlace)
    .replace(/^([^\n:]{0,60}?(?<!\p{L})(?:c[oó]digo|contrase[ñn]a|clave|pin)(?!\p{L})(?![ \t]+de[ \t]+cliente)[^\n:]{0,40}:[ \t]*)(?![a-z]+:\/\/)\S.*$/gimu, '$1[oculto]')
    .replace(/((?<!\p{L})(?:contrase[ñn]a|clave)[ \t]+es[ \t]+)\S+/giu, '$1[oculto]')
    .replace(/((?<!\p{L})(?:c[oó]digo|pin)(?!\p{L})(?![ \t]+de[ \t]+cliente)[^\n.]{0,60}?)(?<![\d\p{L}])\d{4,8}(?![\d\p{L}])/giu, '$1[oculto]')
    .slice(0, MAX_COPIA);
}
