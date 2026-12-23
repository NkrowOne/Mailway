/**
 * Filtro de correo no deseado del motor: lo que Mailway añade al filtro que
 * Stalwart trae de serie, igual en las dos series (0.15 por claves, 0.16 por
 * objetos JMAP). Cada driver lo traduce a su formato.
 *
 * Por qué hace falta (comprobado con contenedores reales, diciembre de 2026):
 * - Stalwart 0.15 descarga sus reglas de
 *   `releases/latest/download/spam-filter.toml`, que ya no existe: la última
 *   versión publicada (v3) solo es para 0.16 y no trae ese fichero. Un 0.15
 *   instalado después de abril de 2026 (todos los de Mailway) no tiene ni una
 *   regla: todo el correo llega con «score=0.00» a la bandeja de entrada. La
 *   v2.0.5 es la última compatible con 0.15 y se fija aquí.
 * - Con las reglas de serie, un phishing que suplanta a un banco español en
 *   el nombre visible («CaixaBank <lauren@web.sendat.com>», «Confirmar mis
 *   datos») se queda en 4,1 puntos, por debajo del umbral de 5: llega a la
 *   bandeja de entrada. Stalwart no detecta la suplantación de marcas en el
 *   nombre visible; las dos reglas de Mailway lo cubren.
 * - Algunas listas de bloqueo de serie cuentan como «listado» cualquier
 *   respuesta (`!is_empty(ip)`), también las de bloqueo que dan a quien
 *   pregunta desde un resolutor público. Se desactivan y se sustituyen por
 *   versiones que solo aceptan el código de listado (127.0.0.2): si el motor
 *   acaba preguntando a un resolutor de respaldo, no hay falsos positivos.
 *
 * Los umbrales (5 puntos = correo no deseado, que el motor mueve a «Junk
 * Mail») y el clasificador estadístico son los de Stalwart. El clasificador
 * aprende de lo que cada titular mueve a esa carpeta o saca de ella (también
 * con los botones del webmail): las dos series guardan una muestra por cada
 * movimiento (comprobado con 0.16.27 real y en el código de 0.15.5) y
 * entrenan el modelo cada 12 horas en cuanto hay 100 de cada clase.
 *
 * Con la misma política van el remitente propio y la limpieza de Spam (al
 * final de este fichero): no son reglas del filtro, pero el vigilante los
 * aplica y los repara igual.
 */

/** Regla, lista de bloqueo y etiqueta de Mailway: todas empiezan así. */
export const PREFIJO_MAILWAY = 'MAILWAY_';

/** Última versión de las reglas de Stalwart que admite la serie 0.15. */
export const VERSION_REGLAS_015 = '2.0.5';
export const URL_REGLAS_015 = `https://github.com/stalwartlabs/spam-filter/releases/download/v${VERSION_REGLAS_015}/spam-filter.toml`;

/** Expresión de Stalwart: condiciones en orden (la primera que se cumple decide) y valor si ninguna. */
export interface ExpresionMotor {
  si: [condicion: string, valor: string][];
  sino: string;
}

export type AmbitoLista = 'ip' | 'domain' | 'email' | 'url';

export interface ReglaAntispam {
  id: string;
  /** Orden entre las reglas del motor (de menor a mayor): las de Mailway, al final. */
  prioridad: number;
  condicion: ExpresionMotor;
}

export interface ListaDeBloqueo {
  id: string;
  /** Lista de serie a la que sustituye: se desactiva (y sigue desactivada tras actualizar las reglas). */
  sustituye: string;
  ambito: AmbitoLista;
  zona: ExpresionMotor;
  etiqueta: ExpresionMotor;
}

/**
 * Marcas que más se suplantan en España, en el nombre visible del remitente.
 * Solo palabras que no son nombres de persona ni palabras corrientes: las que
 * sí lo son (Santander, Sabadell, ING, Correos, Hacienda) solo cuentan si son
 * todo el nombre visible («Santander», «Correos España»), nunca dentro de
 * «Ana Santander». Sin Microsoft, Apple ni Google: avisan desde demasiados
 * dominios propios y desde los del cliente (los avisos de Exchange firman
 * «Microsoft Outlook»).
 */
export const MARCAS_SUPLANTADAS = String.raw`(?i)\b(caixa\s*bank|la\s*caixa|imagin\s*bank|bbva|bankinter|kutxa\s*bank|ibercaja|unicaja|abanca|openbank|cajamar|banco\s+(de\s+)?santander|banc(o)?\s+sabadell|ing\s+direct|bizum|pay\s*pal|netflix|amazon|agencia\s+tributaria|aeat|seguridad\s+social|dgt|correos\s+express|dhl)\b|^\W*(santander|sabadell|ing|correos|hacienda)(\W+(espa[ñn]a|online|express|seguridad|clientes|soporte|avisos|notificaciones))?\W*$`;

/**
 * Dominios desde los que esas marcas escriben de verdad (y sus subdominios).
 * Con el dominio de primer nivel explícito: «caixabank\.[a-z]+» aceptaría
 * caixabank.xyz, que puede registrar cualquiera.
 */
export const DOMINIOS_DE_LAS_MARCAS = String.raw`(?i)(^|\.)(caixabank\.(com|es|net)|lacaixa\.(com|es)|imaginbank\.com|imagin\.com|bbva\.(com|es|net)|bankinter\.(com|es)|kutxabank\.(com|es)|ibercaja\.(com|es)|unicaja(banco)?\.(com|es)|abanca\.(com|es)|openbank\.(com|es)|(grupocooperativo)?cajamar\.(com|es)|(banco|grupo)?santander(consumer)?\.(com|es)|(banco|banc)?sabadell\.(com|es)|ing\.(com|es)|ingdirect\.es|bizum\.es|paypal\.(com|es)|netflix\.(com|es)|amazon\.(com|es|de|fr|it|co\.uk)|amazonaws\.com|primevideo\.com|agenciatributaria\.(gob\.)?es|aeat\.es|seg-social\.(gob\.)?es|dgt\.(gob\.)?es|correos\.(com|es)|correosexpress\.com|dhl\.(com|es|de))\.?$`;

/**
 * Frases con las que el phishing en español pide actuar ya: confirmar datos,
 * cuenta o tarjeta bloqueadas, acceso no autorizado, un plazo de horas.
 */
export const GANCHOS_PHISHING = String.raw`(?i)\b(confirm(a|ar|e|en)|verifi(ca|car|que|quen)|actuali(za|zar|ce|cen)|valid(a|ar|e|en))\s+(sus|tus|mis|los|las|su|tu)\s+(datos|identidad|cuenta|credenciales|informaci[oó]n)\b|\b(su|tu)\s+(cuenta|tarjeta|acceso|banca\s+(online|digital|electr[oó]nica))\s+(ha\s+sido|ser[aá]|est[aá]|queda|quedar[aá])\s+(temporalmente\s+)?(bloquead|suspendid|limitad|desactivad|restringid|cancelad)|\bacceso\s+no\s+autorizado\b|\b(actividad|movimientos?|operaci[oó]n|inicio\s+de\s+sesi[oó]n)\s+(inusual|sospechos)|\b(desbloquear|reactivar|restablecer)\s+(su|tu)\s+(cuenta|tarjeta|acceso)\b|\ben\s+(un\s+plazo\s+(m[aá]ximo\s+)?de|las\s+pr[oó]ximas)\s+(24|48|72)\s+horas\b`;

/** Puntuación de las etiquetas de Mailway (el umbral del motor es 5). */
export const PUNTUACIONES_MAILWAY: Record<string, number> = {
  // Por sí sola manda al correo no deseado: el nombre visible dice ser el
  // banco y el dominio no es suyo. La firma del banco (DMARC) no hace falta
  // mirarla: si el dominio fuera suyo, la regla no salta.
  MAILWAY_SUPLANTA_MARCA: 6,
  // Por sí sola no basta (un aviso de seguridad legítimo puede usar esas
  // frases); suma a lo demás. Solo sin DMARC válido: los avisos de verdad
  // llegan firmados por su dominio.
  MAILWAY_GANCHO_PHISHING: 2,
};

export const REGLAS_MAILWAY: ReglaAntispam[] = [
  {
    id: 'MAILWAY_SUPLANTA_MARCA',
    prioridad: 5000,
    condicion: {
      si: [
        [
          `matches('${MARCAS_SUPLANTADAS}', from.name) && !matches('${DOMINIOS_DE_LAS_MARCAS}', from.domain)`,
          `'MAILWAY_SUPLANTA_MARCA'`,
        ],
      ],
      sino: 'false',
    },
  },
  {
    id: 'MAILWAY_GANCHO_PHISHING',
    prioridad: 5001,
    condicion: {
      si: [
        [
          `!$DMARC_POLICY_ALLOW && (matches('${GANCHOS_PHISHING}', subject) || matches('${GANCHOS_PHISHING}', body.text))`,
          `'MAILWAY_GANCHO_PHISHING'`,
        ],
      ],
      sino: 'false',
    },
  },
];

/** Una lista de IP que solo cuenta el código de listado 127.0.0.2. */
function listaIpEstricta(id: string, sustituye: string, zona: string, etiqueta: string, soloConexion = true): ListaDeBloqueo {
  return {
    id,
    sustituye,
    ambito: 'ip',
    zona: soloConexion ? { si: [["location == 'tcp'", zona]], sino: 'false' } : { si: [], sino: zona },
    etiqueta: { si: [["ip == '127.0.0.2'", `'${etiqueta}'`]], sino: 'false' },
  };
}

/**
 * Listas de bloqueo de serie que cuentan cualquier respuesta como listado
 * (en las reglas de las dos series): Spam Eating Monkey, SpamCop, Barracuda
 * y blocklist.de. Todas responden 127.0.0.2 cuando la IP está listada.
 */
export const LISTAS_ESTRICTAS: ListaDeBloqueo[] = [
  {
    id: 'MAILWAY_RBL_SEM_IP',
    sustituye: 'STWT_RBL_SEM_IP',
    ambito: 'ip',
    zona: {
      si: [
        ["location == 'tcp' && is_v4", "ip_reverse + '.bl.spameatingmonkey.net'"],
        ["location == 'tcp' && is_v6", "ip_reverse + '.bl.ipv6.spameatingmonkey.net'"],
      ],
      sino: 'false',
    },
    etiqueta: { si: [["ip == '127.0.0.2'", "'RBL_SEM'"]], sino: 'false' },
  },
  listaIpEstricta('MAILWAY_RBL_SPAMCOP_IP', 'STWT_RBL_SPAMCOP_IP', "ip_reverse + '.bl.spamcop.net'", 'RBL_SPAMCOP'),
  listaIpEstricta(
    'MAILWAY_RBL_BARRACUDA_IP',
    'STWT_RBL_BARRACUDA_IP',
    "ip_reverse + '.b.barracudacentral.org'",
    'RBL_BARRACUDA',
  ),
  {
    id: 'MAILWAY_RBL_BLOCKLISTDE_IP',
    sustituye: 'STWT_RBL_BLOCKLISTDE_IP',
    ambito: 'ip',
    zona: { si: [], sino: "ip_reverse + '.bl.blocklist.de'" },
    etiqueta: {
      si: [
        ["ip == '127.0.0.2' && location == 'tcp'", "'RBL_BLOCKLISTDE'"],
        ["ip == '127.0.0.2'", "'RECEIVED_BLOCKLISTDE'"],
      ],
      sino: 'false',
    },
  },
];

/** Fuera de 127.0.0.0/24 no es una respuesta de la lista (un resolutor que inventa respuestas). */
const FUERA_DE_LA_LISTA = 'octets[0] != 127 || octets[1] != 0 || octets[2] != 0';

/**
 * Solo 0.15 (reglas v2.0.5): SURBL y URIBL no comprueban que la respuesta sea
 * 127.0.0.x, así que una respuesta inventada (un resolutor que redirige los
 * NXDOMAIN) contaría como listado. En las reglas de 0.16 ya lo comprueban.
 */
export const LISTAS_ESTRICTAS_015: ListaDeBloqueo[] = [
  {
    id: 'MAILWAY_SURBL_DOMAIN',
    sustituye: 'STWT_SURBL_DOMAIN',
    ambito: 'domain',
    zona: { si: [], sino: "value + '.multi.surbl.org'" },
    etiqueta: {
      si: [
        [FUERA_DE_LA_LISTA, 'false'],
        ['octets[3] == 1', "'SURBL_BLOCKED'"],
        ['octets[3] == 128', "'CRACKED_SURBL'"],
        ['octets[3] == 64', "'ABUSE_SURBL'"],
        ['octets[3] == 32', "'CT_SURBL'"],
        ['octets[3] == 16', "'MW_SURBL_MULTI'"],
        ['octets[3] == 8', "'PH_SURBL_MULTI'"],
        ['octets[3] == 4', "'DM_SURBL'"],
      ],
      sino: 'false',
    },
  },
  {
    id: 'MAILWAY_URIBL_DOMAIN',
    sustituye: 'STWT_URIBL_DOMAIN',
    ambito: 'domain',
    zona: { si: [], sino: "value + '.multi.uribl.com'" },
    etiqueta: {
      si: [
        [FUERA_DE_LA_LISTA, 'false'],
        ['octets[3] == 1', "'URIBL_BLOCKED'"],
        ['octets[3] == 2', "'URIBL_BLACK'"],
        ['octets[3] == 4', "'URIBL_GREY'"],
        ['octets[3] == 8', "'URIBL_RED'"],
      ],
      sino: 'false',
    },
  },
];

/* ------------------------------ Stalwart 0.15 ------------------------------ */

function indice(n: number): string {
  return String(n).padStart(4, '0');
}

/** Bloque «if/then/else» de 0.15 bajo `base` (o el valor directo si no hay condiciones). */
export function bloque015(base: string, e: ExpresionMotor): Record<string, string> {
  if (e.si.length === 0) return { [base]: e.sino };
  const out: Record<string, string> = {};
  e.si.forEach(([condicion, valor], i) => {
    out[`${base}.${indice(i)}.if`] = condicion;
    out[`${base}.${indice(i)}.then`] = valor;
  });
  out[`${base}.${indice(e.si.length)}.else`] = e.sino;
  return out;
}

/** Prefijos de las claves de 0.15 que son de Mailway (se vacían antes de escribirlas). */
export const PREFIJOS_MAILWAY_015 = [
  'spam-filter.rule.mailway_',
  'spam-filter.dnsbl.server.mailway_',
  'spam-filter.list.scores.MAILWAY_',
] as const;

/** Claves `enable` de las listas de serie que Mailway desactiva en 0.15. */
export function clavesDesactivadas015(): string[] {
  return [...LISTAS_ESTRICTAS, ...LISTAS_ESTRICTAS_015].map(
    (l) => `spam-filter.dnsbl.server.${l.sustituye.toLowerCase()}.enable`,
  );
}

/**
 * Lo que Mailway escribe en 0.15 (clave → valor): sus reglas, sus listas de
 * bloqueo, sus puntuaciones, las listas de serie desactivadas y la dirección
 * de las reglas compatibles. Los identificadores van en minúsculas, como los
 * guarda Stalwart al importar sus reglas; las etiquetas, en mayúsculas.
 */
export function ajustesAntispam015(): Record<string, string> {
  const out: Record<string, string> = { 'spam-filter.resource': URL_REGLAS_015 };
  for (const r of REGLAS_MAILWAY) {
    const base = `spam-filter.rule.${r.id.toLowerCase()}`;
    out[`${base}.enable`] = 'true';
    out[`${base}.priority`] = String(r.prioridad);
    out[`${base}.scope`] = 'any';
    Object.assign(out, bloque015(`${base}.condition`, r.condicion));
  }
  for (const l of [...LISTAS_ESTRICTAS, ...LISTAS_ESTRICTAS_015]) {
    const base = `spam-filter.dnsbl.server.${l.id.toLowerCase()}`;
    out[`${base}.enable`] = 'true';
    out[`${base}.scope`] = l.ambito;
    Object.assign(out, bloque015(`${base}.zone`, l.zona));
    Object.assign(out, bloque015(`${base}.tag`, l.etiqueta));
  }
  for (const [etiqueta, puntos] of Object.entries(PUNTUACIONES_MAILWAY)) {
    out[`spam-filter.list.scores.${etiqueta}`] = puntos.toFixed(1);
  }
  for (const clave of clavesDesactivadas015()) out[clave] = 'false';
  return out;
}

/** ¿Es una clave de 0.15 que gestiona Mailway? (para comparar lo leído con lo deseado). */
export function esClaveAntispam015(clave: string): boolean {
  return (
    clave === 'spam-filter.resource' ||
    PREFIJOS_MAILWAY_015.some((p) => clave.startsWith(p)) ||
    clavesDesactivadas015().includes(clave)
  );
}

/* ------------------------------ Stalwart 0.16 ------------------------------ */

/** Expresión en el formato de los objetos de 0.16: `{ match: { "0": { if, then } }, else }`. */
export function expresion016(e: ExpresionMotor): { match: Record<string, { if: string; then: string }>; else: string } {
  const match: Record<string, { if: string; then: string }> = {};
  e.si.forEach(([condicion, valor], i) => {
    match[String(i)] = { if: condicion, then: valor };
  });
  return { match, else: e.sino };
}

const TIPO_016: Record<AmbitoLista, string> = { ip: 'Ip', domain: 'Domain', email: 'Email', url: 'Url' };

export const DESCRIPCION_016 = 'Mailway (gestión automática; no modificar)';

/** `x:SpamRule` de Mailway en 0.16 (sin id). */
export function reglas016(): Record<string, unknown>[] {
  return REGLAS_MAILWAY.map((r) => ({
    '@type': 'Any',
    name: r.id,
    description: DESCRIPCION_016,
    enable: true,
    priority: r.prioridad,
    condition: expresion016(r.condicion),
  }));
}

/** `x:SpamDnsblServer` de Mailway en 0.16 (sin id). */
export function listas016(): Record<string, unknown>[] {
  return LISTAS_ESTRICTAS.map((l) => ({
    '@type': TIPO_016[l.ambito],
    name: l.id,
    description: DESCRIPCION_016,
    enable: true,
    zone: expresion016(l.zona),
    tag: expresion016(l.etiqueta),
  }));
}

/** Nombres de las listas de serie que Mailway desactiva en 0.16. */
export function listasDesactivadas016(): { nombre: string; tipo: string }[] {
  return LISTAS_ESTRICTAS.map((l) => ({ nombre: l.sustituye, tipo: TIPO_016[l.ambito] }));
}

/** Cada cuánto se piden las reglas nuevas a Stalwart 0.16 (0.15 ya no tiene versiones nuevas). */
export const FRECUENCIA_REGLAS_MS = 7 * 24 * 60 * 60 * 1000;

/* -------------------- Remitente propio y limpieza de Spam ------------------- */

/**
 * Remitente propio. Stalwart exige de serie (must-match-sender, en las dos
 * series) que MAIL FROM sea una dirección del buzón que inicia sesión, pero
 * no mira la cabecera From: un titular podía enviar con su MAIL FROM y
 * «From: beto@otro-cliente.es», y el mensaje salía firmado con el DKIM de su
 * dominio y llegaba con «X-Spam-Status: No» (comprobado con 0.15.5 y 0.16.27
 * reales, por SMTP y por JMAP, el envío del correo web). Este guion de Sieve
 * del sistema corre en la fase DATA de las sesiones autenticadas (también los
 * envíos por JMAP pasan por ella) y exige una sola dirección en From, que sea
 * la de MAIL FROM, y lo mismo en Sender si lo hay. Con `address :all :is`
 * basta que coincida una dirección de la lista: por eso se cuentan antes
 * (dos autores o dos cabeceras From pasarían). El nombre visible no se
 * vigila: «"beto@otro.es" <ana@suyo.es>» sale, con la dirección de quien lo
 * envía.
 *
 * Lo que sigue saliendo: los envíos del panel (API, formularios, «Configura
 * tu correo»), que usan la dirección del buzón en From y en MAIL FROM, y el
 * correo que genera el propio motor (respuestas automáticas, redirecciones de
 * Sieve, listas), que no pasa por una sesión autenticada. Lo que deja de
 * salir: «Redirigir» de un cliente de correo, que conserva el From original.
 */
export const GUION_REMITENTE_ID = 'mailway-remitente';

export const GUION_REMITENTE = [
  'require ["variables", "envelope", "reject", "relational", "comparator-i;ascii-numeric"];',
  '',
  '# Mailway: un envío autenticado solo sale con la dirección de MAIL FROM (que',
  '# el motor ya exige que sea del buzón) como remitente en From y en Sender.',
  'if not string :is "${env.authenticated_as}" "" {',
  '    if anyof (',
  '        not header :count "eq" :comparator "i;ascii-numeric" "from" "1",',
  '        not address :count "eq" :comparator "i;ascii-numeric" "from" "1",',
  '        not address :all :comparator "i;unicode-casemap" :is "from" "${envelope.from}",',
  '        header :count "gt" :comparator "i;ascii-numeric" "sender" "1",',
  '        allof (',
  '            exists "sender",',
  '            anyof (',
  '                not address :count "eq" :comparator "i;ascii-numeric" "sender" "1",',
  '                not address :all :comparator "i;unicode-casemap" :is "sender" "${envelope.from}"',
  '            )',
  '        )',
  '    ) {',
  '        reject "550 5.7.1 El remitente (From) tiene que ser tu propia direccion de correo.";',
  '        stop;',
  '    }',
  '}',
].join('\n');

/** Texto con el que el motor rechaza el envío (el webmail lo reconoce y lo traduce). */
export const RECHAZO_REMITENTE = 'El remitente (From) tiene que ser tu propia direccion de correo.';

/** Qué guion corre en la fase DATA: el de Mailway en las sesiones autenticadas; ninguno en las demás. */
export const SELECTOR_REMITENTE: ExpresionMotor = {
  si: [['!is_empty(authenticated_as)', `'${GUION_REMITENTE_ID}'`]],
  sino: 'false',
};

/**
 * Días que pasa un mensaje en Spam (y en la Papelera) antes de que el motor
 * lo borre. Es lo que traen las dos series de serie; Mailway lo fija para que
 * el aviso del webmail («se eliminan a los 30 días») diga la verdad. Cuenta
 * desde que el mensaje entra en la carpeta.
 */
export const DIAS_SPAM = 30;
const DIA_MS = 24 * 60 * 60 * 1000;

/** 0.15: prefijos que se vacían antes de escribir el remitente propio (no quedan condiciones de otra versión). */
export const PREFIJOS_REMITENTE_015 = [
  'session.data.script',
  `sieve.trusted.scripts.${GUION_REMITENTE_ID}`,
  'session.auth.must-match-sender',
] as const;

/** 0.15: claves del remitente propio (clave → valor). */
export function ajustesRemitente015(): Record<string, string> {
  return {
    [`sieve.trusted.scripts.${GUION_REMITENTE_ID}.contents`]: GUION_REMITENTE,
    ...bloque015('session.data.script', SELECTOR_REMITENTE),
    'session.auth.must-match-sender': 'true',
  };
}

/** 0.15: ¿es una clave del remitente propio? */
export function esClaveRemitente015(clave: string): boolean {
  return PREFIJOS_REMITENTE_015.some((p) => clave === p || clave.startsWith(`${p}.`));
}

/** 0.15: clave del borrado de Spam y Papelera (sin ella, 30 días). */
export const CLAVE_RETENCION_015 = 'email.auto-expunge';
export const VALOR_RETENCION_015 = `${DIAS_SPAM}d`;

/** Días de una duración de Stalwart («30d», «720h»); null si está desactivado o no se entiende. */
export function diasDeDuracion015(valor: string | undefined): number | null {
  if (valor === undefined) return DIAS_SPAM;
  const m = /^\s*(\d+)\s*(ms|s|m|h|d|w)?\s*$/i.exec(valor);
  if (!m) return null;
  const unidad: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: DIA_MS, w: 7 * DIA_MS };
  const dias = (Number(m[1]) * unidad[(m[2] ?? 'ms').toLowerCase()]!) / DIA_MS;
  return dias > 0 ? dias : null;
}

/** 0.16: `x:SieveSystemScript` del remitente propio (sin id). */
export function guionRemitente016(): Record<string, unknown> {
  return {
    name: GUION_REMITENTE_ID,
    description: DESCRIPCION_016,
    isActive: true,
    contents: GUION_REMITENTE,
  };
}

/** 0.16: retención de Spam y Papelera en milisegundos (`x:DataRetention.expungeTrashAfter`). */
export const RETENCION_016_MS = DIAS_SPAM * DIA_MS;

/** 0.16: días de `expungeTrashAfter`; null si está desactivado. */
export function diasDeRetencion016(ms: unknown): number | null {
  return typeof ms === 'number' && ms > 0 ? ms / DIA_MS : null;
}
