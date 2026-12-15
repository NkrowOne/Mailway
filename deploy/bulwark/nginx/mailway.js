/*
 * Pasarela de Bulwark (njs): cada webmail solo para los buzones de su cliente,
 * la identidad para la bienvenida de Bulwark, si se ofrece Roundcube (en
 * /roundcube/) y si una petición abre el acceso en modo «añadir otra cuenta»
 * (cerrado: una sesión, un buzón).
 *
 * Cada webmail propio de un cliente (webmail.<dominio>…) es de esa empresa:
 * solo acceden sus buzones. Bulwark no sabe nada de clientes, así que lo
 * comprueba esta pasarela preguntando al panel (POST /api/webmail/acceso, con
 * el secreto compartido del webmail) en las rutas con las que Bulwark
 * comprueba el acceso y guarda la sesión:
 *
 *   POST /api/auth/verify            comprobación previa del formulario de
 *                                    acceso: si dice «unauthorized», el
 *                                    navegador no sigue (stores/auth-store.ts,
 *                                    precheckCredentials). Es la que corta.
 *   POST /api/auth/stalwart-context  contexto del servidor tras entrar.
 *   POST|GET|PUT /api/auth/session   «recordarme» y su restauración: una
 *                                    sesión de antes de este cambio también
 *                                    queda fuera.
 *
 * La petición va primero a Bulwark (subpetición a /_mw_bulwark/…) y solo
 * después se pregunta al panel: quien no conoce la contraseña recibe la misma
 * respuesta, y en el mismo tiempo, se trate de un buzón de otro cliente o de
 * cualquier otra cosa. A quien sí la conoce se le dice por qué no entra
 * (cabecera X-Mailway-Acceso, que lee bienvenida.js para mostrar un aviso).
 *
 * Si el panel no responde, o faltan MAILWAY_PANEL_INTERNAL_URL y
 * MAILWAY_WEBMAIL_TOKEN, se deja pasar: el correo web nunca depende del panel
 * para funcionar (como el complemento mailway_acceso de Roundcube).
 *
 * Bienvenida: cuando Bulwark da por buena una credencial, la pasarela pone
 * una cookie propia, firmada con una clave derivada del secreto del webmail,
 * con el usuario y el nombre del webmail. /_mailway/bienvenida (lo que pide
 * bienvenida.js) solo responde por ese usuario: nadie puede preguntar por
 * otra dirección ni averiguar cuáles existen. Con la bienvenida o sin ella,
 * lleva el «Mi buzón» de su cliente, que el script enlaza en Configuración
 * («Cambiar contraseña»).
 */

const crypto = require('crypto');

const PANEL = (process.env.MAILWAY_PANEL_INTERNAL_URL || '').trim().replace(/\/+$/, '');
const TOKEN = (process.env.MAILWAY_WEBMAIL_TOKEN || '').trim();
// Solo «0» lo retira: sin la variable, o con cualquier otro valor, se ofrece.
const DISENO_ANTERIOR = (process.env.MAILWAY_DISENO_ANTERIOR || '').trim() !== '0';

const RUTA_VERIFY = '/api/auth/verify';
const RUTA_CONTEXTO = '/api/auth/stalwart-context';
const RUTA_SESION = '/api/auth/session';

const COOKIE = 'mw_bienvenida';
/** Lo que dura la identidad de la bienvenida: la de «recordarme» de Bulwark es más larga, pero basta con un mes. */
const VIDA_COOKIE = 30 * 24 * 3600;

/** Cabeceras de la respuesta de Bulwark que no se copian: las pone nginx o las trata esto aparte. */
const SIN_COPIAR = {
  'content-length': 1,
  'connection': 1,
  'keep-alive': 1,
  'transfer-encoding': 1,
  'set-cookie': 1,
  'content-encoding': 1,
};

function hostDe(r) {
  // $host: en minúsculas y sin puerto (de la línea de la petición o de Host).
  return String(r.variables.host || '').toLowerCase().replace(/\.+$/, '');
}

function json(texto) {
  if (typeof texto !== 'string' || texto === '') return null;
  try {
    const valor = JSON.parse(texto);
    return valor && typeof valor === 'object' ? valor : null;
  } catch (e) {
    return null;
  }
}

function texto(valor) {
  return typeof valor === 'string' && valor !== '' && valor.length <= 320 ? valor : null;
}

/** Pregunta al panel; null si no está configurado o no contesta algo claro. */
async function preguntarPanel(ruta, datos) {
  if (!PANEL || !TOKEN) return null;
  try {
    const respuesta = await ngx.fetch(PANEL + ruta, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Mailway-Token': TOKEN,
      },
      body: JSON.stringify(datos),
    });
    if (respuesta.status !== 200) {
      ngx.log(ngx.WARN, `mailway: el panel ha respondido ${respuesta.status} a ${ruta}` +
        (respuesta.status === 401 ? ' (revisa MAILWAY_WEBMAIL_TOKEN)' : ''));
      return null;
    }
    return await respuesta.json();
  } catch (e) {
    ngx.log(ngx.WARN, `mailway: el panel no responde en ${ruta}: ${e.message}`);
    return null;
  }
}

/* ------------------------------ Cookie firmada ------------------------------ */

function clave() {
  // Derivada: el secreto del webmail nunca firma nada directamente.
  return crypto.createHash('sha256').update('mailway-bienvenida\n' + TOKEN).digest();
}

function firma(host, usuario, caduca) {
  return crypto.createHmac('sha256', clave()).update(`${host}\n${usuario}\n${caduca}`).digest('base64url');
}

function iguales(a, b) {
  // Comparación sin atajos: se comparan los HMAC de las dos firmas.
  const k = clave();
  return crypto.createHmac('sha256', k).update(a).digest('base64url') ===
    crypto.createHmac('sha256', k).update(b).digest('base64url');
}

function cookieIdentidad(r, usuario) {
  const caduca = Math.floor(Date.now() / 1000) + VIDA_COOKIE;
  const valor = [Buffer.from(usuario).toString('base64url'), caduca, firma(hostDe(r), usuario, caduca)].join('.');
  // Solo la ven las rutas de la bienvenida; Strict: nunca viaja desde otro sitio.
  return `${COOKIE}=${valor}; Path=/_mailway/; Max-Age=${VIDA_COOKIE}; Secure; HttpOnly; SameSite=Strict`;
}

const COOKIE_BORRADA = `${COOKIE}=; Path=/_mailway/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`;

/** Usuario de la cookie de la bienvenida, si es válida, de este webmail y no ha caducado. */
function usuarioDeCookie(r) {
  const cabecera = String(r.headersIn.Cookie || '');
  const m = cabecera.match(/(?:^|;\s*)mw_bienvenida=([A-Za-z0-9_-]{1,700})\.(\d{1,12})\.([A-Za-z0-9_-]{43})(?:;|$)/);
  if (!m || !TOKEN) return null;
  const caduca = Number(m[2]);
  if (!(caduca > Date.now() / 1000)) return null;
  let usuario;
  try {
    usuario = Buffer.from(m[1], 'base64url').toString();
  } catch (e) {
    return null;
  }
  if (!texto(usuario) || !iguales(m[3], firma(hostDe(r), usuario, caduca))) return null;
  return usuario;
}

/* ------------------------------ Acceso al buzón ----------------------------- */

function responderJson(r, estado, cuerpo, cabeceras) {
  r.headersOut['Content-Type'] = 'application/json';
  r.headersOut['Cache-Control'] = 'no-store';
  for (const nombre in cabeceras || {}) r.headersOut[nombre] = cabeceras[nombre];
  r.return(estado, JSON.stringify(cuerpo));
}

/** La respuesta de Bulwark tal cual, con las cookies que añada la pasarela. */
function copiar(r, respuesta, cookiesPropias) {
  const fuera = respuesta.headersOut;
  for (const nombre in fuera) {
    if (SIN_COPIAR[nombre.toLowerCase()]) continue;
    r.headersOut[nombre] = fuera[nombre];
  }
  let cookies = fuera['Set-Cookie'] || [];
  if (!Array.isArray(cookies)) cookies = [cookies];
  cookies = cookies.concat(cookiesPropias);
  if (cookies.length > 0) r.headersOut['Set-Cookie'] = cookies;
  r.return(respuesta.status, respuesta.responseText || '');
}

/** Lo que recibe un buzón de otro cliente, sin ninguna cookie de Bulwark. */
function denegar(r, ruta, metodo, conContrasenaBuena) {
  r.warn(`mailway: acceso de un buzón de otro cliente denegado en ${hostDe(r)} (${metodo} ${ruta})`);
  if (ruta === RUTA_VERIFY) {
    // Lo mismo que una contraseña equivocada: el navegador se queda en el
    // formulario. Solo quien ha demostrado conocer la contraseña sabe el motivo.
    responderJson(r, 200, { result: 'unauthorized' }, conContrasenaBuena ? { 'X-Mailway-Acceso': 'otro-cliente' } : {});
  } else if (ruta === RUTA_SESION && (metodo === 'GET' || metodo === 'PUT')) {
    // Una sesión recordada de antes: Bulwark la da por inválida y vuelve al acceso.
    responderJson(r, 401, { error: 'Invalid session' });
  } else {
    responderJson(r, 403, { error: 'Forbidden' });
  }
}

async function acceso(r) {
  const ruta = r.uri.toLowerCase();
  const metodo = r.method;
  const cuerpo = typeof r.requestText === 'string' ? r.requestText : '';

  const opciones = { method: metodo };
  if (r.variables.args) opciones.args = r.variables.args;
  if (cuerpo !== '') opciones.body = cuerpo;

  let respuesta;
  try {
    respuesta = await r.subrequest('/_mw_bulwark' + r.uri, opciones);
  } catch (e) {
    r.error(`mailway: no se ha podido consultar a Bulwark (${ruta}): ${e.message}`);
    responderJson(r, 502, { error: 'Bad gateway' });
    return;
  }

  // ¿De quién se trata? En el cuerpo de lo que se envía, o en la sesión
  // recordada que devuelve Bulwark.
  let usuario = null;
  if (metodo === 'POST') {
    const datos = json(cuerpo);
    usuario = texto(datos && datos.username);
  } else if (ruta === RUTA_SESION && (metodo === 'GET' || metodo === 'PUT')) {
    const datos = json(respuesta.responseText);
    usuario = texto(datos && datos.username);
  }

  // ¿Ha comprobado Bulwark la credencial contra el motor y la da por buena?
  // ¿O ya la ha rechazado? (verify: «inconclusive» no es ninguna de las dos).
  let aceptada;
  let rechazada;
  if (ruta === RUTA_VERIFY) {
    const resultado = respuesta.status === 200 ? (json(respuesta.responseText) || {}).result : null;
    aceptada = resultado === 'ok';
    rechazada = resultado === 'unauthorized';
  } else {
    aceptada = respuesta.status === 200;
    rechazada = !aceptada;
  }

  if (usuario && !rechazada && metodo !== 'DELETE') {
    const permiso = await preguntarPanel('/api/webmail/acceso', { host: hostDe(r), user: usuario });
    if (permiso && permiso.permitido === false) {
      denegar(r, ruta, metodo, aceptada);
      return;
    }
  }

  const propias = [];
  if (aceptada && usuario && TOKEN) propias.push(cookieIdentidad(r, usuario));
  if (ruta === RUTA_SESION && metodo === 'DELETE') propias.push(COOKIE_BORRADA);
  copiar(r, respuesta, propias);
}

/* -------------------------------- Bienvenida -------------------------------- */

/*
 * GET  /_mailway/bienvenida        ¿Se muestra? Con la marca del servicio y,
 *                                  se muestre o no, «Mi buzón» (miBuzonUrl).
 * GET  /_mailway/bienvenida?repaso=1  La guía otra vez, a petición del titular.
 * POST /_mailway/bienvenida        El titular la ha cerrado: no se vuelve a mostrar.
 * Sin cookie válida (o sin panel), «no se muestra»: nunca un error a la vista.
 */

/** Lo que llega al navegador: la respuesta del panel si se muestra; si no, solo su «Mi buzón». */
function respuestaBienvenida(datos) {
  if (datos && datos.mostrar === true) return datos;
  const miBuzon = datos && typeof datos.miBuzonUrl === 'string' && /^https:\/\/[^\s"'<>]{1,2000}$/.test(datos.miBuzonUrl)
    ? datos.miBuzonUrl
    : null;
  return miBuzon ? { mostrar: false, miBuzonUrl: miBuzon } : { mostrar: false };
}

async function bienvenida(r) {
  const usuario = usuarioDeCookie(r);
  if (r.method === 'POST') {
    // Solo desde el propio webmail (la cookie es Strict; esto lo remata).
    const origen = r.headersIn.Origin;
    if (origen && origen !== `https://${hostDe(r)}` && origen !== `http://${hostDe(r)}`) {
      responderJson(r, 403, { error: 'Forbidden' });
      return;
    }
    if (usuario) await preguntarPanel('/api/webmail/bienvenida/vista', { host: hostDe(r), user: usuario });
    r.headersOut['Cache-Control'] = 'no-store';
    r.return(204);
    return;
  }
  if (r.method !== 'GET' && r.method !== 'HEAD') {
    responderJson(r, 405, { error: 'Method not allowed' });
    return;
  }
  // ?repaso=1: la guía a petición del titular (Configuración → «Guía de la bandeja»).
  const consulta = { host: hostDe(r), user: usuario };
  if (r.args.repaso === '1') consulta.repaso = true;
  const datos = usuario ? await preguntarPanel('/api/webmail/bienvenida', consulta) : null;
  responderJson(r, 200, respuestaBienvenida(datos));
}

/* -------------------------------- Roundcube --------------------------------- */

/**
 * $mw_diseno_anterior (js_set): «1» si se ofrece Roundcube en /roundcube/,
 * «0» si se ha retirado (MAILWAY_DISENO_ANTERIOR=0; los nombres internos son
 * los de siempre). Lo usan las rutas de nginx.conf y la etiqueta del script
 * de cada página de Bulwark, que con «0» no enlaza con él.
 */
function disenoAnterior() {
  return DISENO_ANTERIOR ? '1' : '0';
}

/* ------------------------- Una sesión, un buzón ----------------------------- */

/** Como decodifica URLSearchParams: «+» es un espacio y cada %XX, su byte. */
function decodificarConsulta(texto) {
  return texto.replace(/\+/g, ' ').replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * $mw_agregar_cuenta_consulta (js_set): «1» si la cadena de consulta pide el
 * acceso de Bulwark en modo «añadir otra cuenta» (?mode=add-account), el que
 * deja entrar con un segundo buzón en la misma sesión del navegador; «0» si
 * no. Cada webmail de marca es de una empresa y cada sesión, de un buzón.
 *
 * Se lee como la lee Bulwark (URLSearchParams en la página de acceso): por
 * «&», con el nombre y el valor decodificados, así que «mod%65=add%2Daccount»
 * cuenta igual. Cualquier «mode» con ese valor, también en mayúsculas,
 * aunque Bulwark solo mire el primero y lo compare tal cual: cerrar de más
 * aquí no quita nada. nginx.conf solo lo pregunta en la ruta del acceso.
 */
function agregarCuenta(r) {
  const consulta = String(r.variables.args || '');
  if (consulta === '') return '0';
  const pide = consulta.split('&').some((par) => {
    const igual = par.indexOf('=');
    if (igual === -1) return false;
    const nombre = decodificarConsulta(par.slice(0, igual)).toLowerCase();
    const valor = decodificarConsulta(par.slice(igual + 1)).trim().toLowerCase();
    return nombre === 'mode' && valor === 'add-account';
  });
  return pide ? '1' : '0';
}

export default { acceso, bienvenida, disenoAnterior, agregarCuenta };
