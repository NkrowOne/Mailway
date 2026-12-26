/**
 * La copia del texto de un envío, para que la administración vea qué han mandado
 * sus propias aplicaciones. Lo que abre una cuenta no se guarda: claves, códigos,
 * contraseñas y la parte secreta de los enlaces. Se borra a los 30 días, como el
 * asunto (`plazos.ts`). Mismas reglas que `copiacorreo.ts` de Skyway.
 */
const MAX_COPIA = 20_000;
/** Se recorta antes de buscar nada: ninguna expresión recorre una entrada de megas. */
const MAX_ENTRADA = 40_000;

/**
 * Cuentas de quien da el servicio (`MAILWAY_CLIENTES_PROPIOS`, ids separados por
 * comas). Solo de ellas se guarda y se lee el texto: en la de un tercero sería
 * leer su correo. Sin la variable, de ninguna.
 */
export const esCuentaPropia = (clientId: string): boolean =>
  (process.env.MAILWAY_CLIENTES_PROPIOS ?? '').split(',').some((id) => id.trim() !== '' && id.trim() === clientId);

/**
 * Un correo que habla de códigos o contraseñas puede escribirlos de demasiadas
 * formas para taparlas todas: de ese no queda texto. El código de cliente no abre nada.
 */
const HABLA_DE_SECRETOS =
  /(?<!\p{L})(?:c[oó]digos?(?![ \t]+(?:de[ \t]+cliente|postal))|contrase[ñn]as?|claves?|passwords?|passcode|pwd|pass|pins?|otp|tokens?|codes?|credenciales)(?!\p{L})/iu;
export const SIN_COPIA = 'Sin copia del texto: este correo habla de códigos o contraseñas.';

const CLAVES = /(?<![\p{L}\d])(?:sky_|ska_|skl_|skg_|skc_|ske_|skp_|skw_|skai_|mwt_|mw_|sk-|sk_|pk_|rk_|whsec_|ghp_|github_pat_|re_|AKIA)[\w.-]{4,}/gu;

const esSecreto = (s: string): boolean =>
  /^[0-9a-f]{16,}$/i.test(s) || (s.length >= 16 && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) || (s.length >= 32 && !s.includes('-'));

function taparEnlace(url: string): string {
  const final = /(?<![.,;:)»])[.,;:)»]+$/.exec(url)?.[0] ?? '';
  const limpia = url.slice(0, url.length - final.length);
  const corte = limpia.search(/[?#]/);
  const base = corte < 0 ? limpia : limpia.slice(0, corte);
  const [esquema, resto = ''] = base.split('://');
  const partes = resto.split('/');
  const tramos = partes.map((t, i) => (i === 0 ? t.slice(t.lastIndexOf('@') + 1) : t && (esSecreto(t) || /^(?:presupuesto|dominio|conectar)$/.test(partes[i - 1]!)) ? '[oculto]' : t));
  return `${esquema}://${tramos.join('/')}${corte < 0 ? '' : `${limpia[corte]}[oculto]`}${final}`;
}

/**
 * Un envío sin parte de texto: el HTML sin etiquetas y con la dirección de cada
 * enlace, en una sola pasada (ninguna expresión vuelve atrás sobre la entrada).
 */
function deHtml(html: string): string {
  return html
    .replace(/<[^<>]*>?/g, (etiqueta) => {
      const href = /^<a\s[^<>]{0,2000}?href=["']([^"'<>]{1,2000})["']/i.exec(etiqueta.slice(0, 4100))?.[1];
      if (href) return ` ${href} `;
      return /^<\/?(?:br|p|div|tr|li|h\d)\b/i.test(etiqueta) ? '\n' : /^<\/?t[dh]\b/i.test(etiqueta) ? ' ' : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l, n, todas) => l !== '' || todas[n - 1] !== '')
    .join('\n')
    .trim();
}

export function copiaDeCorreo(texto: string | undefined, html?: string): string {
  // El CSS y los guiones se quitan por trozos, sin expresión que abarque el documento.
  const sinCabeza = (h: string) => h.split(/<\/(?:style|script|head)>/i).map((t) => t.split(/<(?:style|script|head)[\s>]/i)[0]).join('');
  const plano = texto ? texto.slice(0, MAX_ENTRADA) : deHtml(sinCabeza((html ?? '').slice(0, MAX_ENTRADA * 3))).slice(0, MAX_ENTRADA);
  if (HABLA_DE_SECRETOS.test(plano)) return SIN_COPIA;
  return plano
    .replace(CLAVES, '[oculto]')
    .replace(/(?<![a-z\d+.-])[a-z][a-z\d+.-]{1,20}:\/\/[^\s<>"«]+/gi, taparEnlace)
    .slice(0, MAX_COPIA);
}
