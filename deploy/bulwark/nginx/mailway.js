/*
 * Pasarela de Bulwark (njs): cada webmail solo para los buzones de su cliente,
 * la identidad para la bienvenida de Bulwark, si se ofrece Roundcube (en
 * /roundcube/) y varias cuentas en el mismo navegador (ver «Varias cuentas»).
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
 *
 * Acceso único: en la dirección general (MAILWAY_WEBMAIL_HOST) hay una sola
 * pantalla, /acceso, que lleva a cada titular al correo web de su cliente,
 * Bulwark o Roundcube (ver «Acceso único», más abajo).
 *
 * Llave de acceso: /_mailway/llave lleva al «Mi buzón» del cliente para usar
 * la llave y, a la vuelta, abre la sesión de Bulwark con una contraseña de
 * aplicación temporal (ver su sección, más abajo).
 */

const crypto = require('crypto');

const PANEL = (process.env.MAILWAY_PANEL_INTERNAL_URL || '').trim().replace(/\/+$/, '');
const TOKEN = (process.env.MAILWAY_WEBMAIL_TOKEN || '').trim();
// Solo «0» lo retira: sin la variable, o con cualquier otro valor, se ofrece.
const DISENO_ANTERIOR = (process.env.MAILWAY_DISENO_ANTERIOR || '').trim() !== '0';

// La dirección general del correo web, la del acceso único. Sin ella (una
// instalación sin actualizar), ningún nombre lo es y todo sigue como antes.
const HOST_GENERAL = (process.env.MAILWAY_WEBMAIL_HOST || '').trim().toLowerCase().replace(/\.+$/, '');
const PANEL_PUBLICO = (process.env.MAILWAY_PANEL_URL || '').trim().replace(/\/+$/, '');

// Cookies de Roundcube, para el acceso único y la llave. Van aquí arriba, y no
// en su sección: njs no ve desde una función una constante declarada más abajo.
const COOKIE_DISENO = 'mw_diseno';
const DISENO_ROUNDCUBE = `${COOKIE_DISENO}=anterior; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`;
const DISENO_BORRADO = `${COOKIE_DISENO}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
/**
 * Las cookies de una sesión anterior de Roundcube, también las de cuando la
 * dirección general era solo suya (ruta /): Roundcube no acepta un acceso
 * nuevo encima de una sesión abierta.
 */
const ROUNDCUBE_BORRADAS = ['/', '/roundcube/'].reduce((lista, ruta) => lista.concat([
  `roundcube_sessid=; Path=${ruta}; Max-Age=0; Secure; HttpOnly`,
  `roundcube_sessauth=; Path=${ruta}; Max-Age=0; Secure; HttpOnly`,
]), []);
/** Zona horaria del navegador (America/Argentina/Buenos_Aires…). */
const ZONA_RE = /^[A-Za-z0-9/_+-]{1,64}$/;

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

function esGeneral(r) {
  return HOST_GENERAL !== '' && hostDe(r) === HOST_GENERAL;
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

  // Otra web no puede meter ni quitar una cuenta en el navegador de nadie.
  if (metodo !== 'GET' && !esDeAqui(r, cuerpo)) {
    responderJson(r, 403, { error: 'Forbidden' });
    return;
  }
  // La ranura de la cuenta en este navegador, con el tope de cuentas aquí y
  // no solo en el botón de Bulwark.
  const ranura = ranuraDe(r, cuerpo);
  if (ranura === null) {
    responderJson(r, 403, { error: 'Forbidden' });
    return;
  }

  // Con el navegador lleno, «añadir otra cuenta» se rechaza ya al comprobar la
  // contraseña: verify no dice ranura, y Bulwark enseñaría la sexta cuenta
  // hasta recargar aunque su sesión no llegue a guardarse.
  if (ruta === RUTA_VERIFY && metodo === 'POST' && !accesoNormal(r) && cuentasAbiertas(r) >= TOPE_CUENTAS) {
    responderJson(r, 200, { result: 'unauthorized' }, { 'X-Mailway-Acceso': 'tope' });
    return;
  }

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

  // Se da por buena una cuenta que no se sabe de quién es: no se puede
  // comprobar de qué cliente es, así que no pasa.
  if (!usuario && aceptada && metodo !== 'DELETE') {
    denegar(r, ruta, metodo, false);
    return;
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
  // Un acceso normal empieza de cero: las cuentas que dejara otra persona en
  // este navegador no se quedan. Solo «añadir otra cuenta» las conserva.
  if (aceptada && metodo === 'POST' && ruta !== RUTA_VERIFY && accesoNormal(r)) {
    otrasCuentasBorradas(r, ranura).forEach((cookie) => propias.push(cookie));
    await retirarSesionLlave(r, propias);
  }
  if (ruta === RUTA_SESION && metodo === 'DELETE') {
    propias.push(COOKIE_BORRADA);
  }
  // Con la llave se entra siempre en la primera ranura: su contraseña
  // temporal deja de valer al salir de esa cuenta o de todas, no de otra.
  if (ruta === RUTA_SESION && metodo === 'DELETE' && ranura <= 0) {
    await retirarSesionLlave(r, propias);
  }
  copiar(r, respuesta, propias);
}

/* ------------------------------ Varias cuentas ------------------------------ */

/*
 * Bulwark deja tener varios buzones en el mismo navegador (acceso en modo
 * «añadir otra cuenta», /login?mode=add-account). Cada uno ocupa una ranura,
 * con sus propias cookies cifradas (jmap_session, jmap_session_1…), y pasa por
 * la misma comprobación de arriba: en un webmail de marca, todos son de ese
 * cliente.
 */

/** Buzones a la vez en un navegador. */
const TOPE_CUENTAS = 5;

/** Las ranuras ocupadas de este navegador, según sus cookies. */
function cuentasAbiertas(r) {
  const ranuras = {};
  const cookies = String(r.headersIn.Cookie || '').match(/\bjmap_(?:session|stalwart_ctx)(?:_\d+)?=[^;\s]/g) || [];
  cookies.forEach((cookie) => {
    ranuras[(cookie.match(/_(\d+)=/) || ['', '0'])[1]] = true;
  });
  return Object.keys(ranuras).length;
}

/** Una petición que cambia algo: solo desde el propio webmail y, con cuerpo, en JSON. */
function esDeAqui(r, cuerpo) {
  return r.headersIn.Origin === `https://${hostDe(r)}` &&
    (cuerpo === '' || /^application\/json\b/i.test(r.headersIn['Content-Type'] || ''));
}

/**
 * La ranura que nombra la petición, en la consulta o en el cuerpo: 0 si no
 * dice ninguna, -1 si son todas (?all=true) y null si no es válida, está
 * repetida, no coinciden o pasa del tope.
 */
function ranuraDe(r, cuerpo) {
  const dichas = [];
  let todas = false;
  String(r.variables.args || '').split('&').forEach((par) => {
    const igual = par.indexOf('=');
    const nombre = decodificarConsulta(igual === -1 ? par : par.slice(0, igual)).toLowerCase();
    const valor = igual === -1 ? '' : decodificarConsulta(par.slice(igual + 1));
    if (nombre === 'slot') dichas.push(valor);
    if (nombre === 'all' && valor === 'true') todas = true;
  });
  const datos = json(cuerpo);
  if (datos && datos.slot !== undefined) dichas.push(String(datos.slot));
  if (dichas.length === 0) return todas ? -1 : 0;
  if (dichas.length > 2 || dichas.some((d) => d !== dichas[0]) || !/^\d$/.test(dichas[0])) return null;
  return Number(dichas[0]) < TOPE_CUENTAS ? Number(dichas[0]) : null;
}

/**
 * ¿Viene de la pantalla de acceso normal, y no de «añadir otra cuenta» ni del
 * correo ya abierto (que renueva sus cookies por las mismas rutas)? Lo dice
 * Referer, que en el mismo sitio lleva la consulta. Sin él, se trata como un
 * acceso normal: borrar de más solo obliga a añadir la cuenta otra vez.
 */
function accesoNormal(r) {
  const m = String(r.headersIn.Referer || '').match(/^https:\/\/[^/?#]+([^?#]*)(?:\?([^#]*))?/);
  if (!m) return true;
  return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?login\/?$/i.test(m[1]) && !pideAgregarCuenta(m[2] || '');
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

/* ------------------------------ Llave de acceso ----------------------------- */

/*
 * «Usar llave de acceso» en la pantalla de acceso de Bulwark, como el
 * complemento mailway_llave de Roundcube. Bulwark no sabe nada de WebAuthn:
 * la llave se comprueba en «Mi buzón» del panel, que conoce las llaves del
 * titular.
 *
 * GET /_mailway/llave[?recordar=1]
 *   Pregunta al panel si este nombre es un webmail Bulwark de un cliente
 *   (GET /api/webmail/llave/portal?host=…&webmail=bulwark), genera un estado
 *   aleatorio, lo guarda en la cookie __Host-mw_llave (con «Recordarme») y
 *   lleva al navegador a ${portal}/mi-buzon/correo-web?destino=…&estado=…
 *   &webmail=bulwark, donde el titular usa su llave.
 * GET /_mailway/llave?codigo=…&estado=…
 *   La vuelta del panel. Si el estado coincide con el de la cookie, canjea
 *   el código (POST /api/webmail/llave, ligado a este nombre) por el usuario
 *   del motor y una contraseña de aplicación temporal (12 horas; 7 días con
 *   «Recordarme») y abre con ellos la sesión de Bulwark por su camino normal
 *   (POST /api/auth/session, que la comprueba contra el motor y pone sus
 *   cookies). Después, a la bandeja: Bulwark recupera la sesión de su cookie.
 * GET /_mailway/llave?disponible=1
 *   {"disponible":true|false}: si la pantalla de acceso ofrece el botón.
 *
 * El estado protege contra el «login CSRF»: sin él, quien consiguiera un
 * código con SU llave podría mandar el enlace a otra persona y hacerla entrar
 * en su buzón. Lo genera la pasarela para cada navegador y viaja en la URL
 * del panel; un código conseguido en otro navegador nunca coincide. La
 * cookie es __Host- (solo este nombre, sin Domain: otro subdominio no puede
 * ponerla) y Lax (vuelve con la redirección del panel, nunca con un POST de
 * otro sitio). Con cualquier fallo, la pantalla de acceso con un aviso
 * (/login?mwllave=error) y la contraseña temporal retirada.
 *
 * Al cerrar la sesión (DELETE /api/auth/session, ver acceso), la cookie
 * firmada mw_llave_sesion dice qué contraseña temporal retirar
 * (POST /api/webmail/llave/salir).
 */

const COOKIE_LLAVE = '__Host-mw_llave';
const VIDA_LLAVE = 600;
const ESTADO_RE = /^[A-Za-z0-9_-]{16,64}$/;
const CODIGO_RE = /^[A-Za-z0-9_-]{43}$/;
const COOKIE_SESION_LLAVE = 'mw_llave_sesion';
const SESION_LLAVE_RE = /^[A-Za-z0-9_-]{1,80}$/;
const LLAVE_BORRADA = `${COOKIE_LLAVE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
const SESION_LLAVE_BORRADA = `${COOKIE_SESION_LLAVE}=; Path=/api/auth/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`;

/** GET al panel; null si no está configurado o no contesta 200 con JSON. */
async function consultarPanel(ruta) {
  if (!PANEL || !TOKEN) return null;
  try {
    const respuesta = await ngx.fetch(PANEL + ruta, {
      headers: { 'Accept': 'application/json', 'X-Mailway-Token': TOKEN },
    });
    if (respuesta.status !== 200) {
      if (respuesta.status !== 404) ngx.log(ngx.WARN, `mailway: el panel ha respondido ${respuesta.status} a ${ruta.split('?')[0]}`);
      return null;
    }
    return await respuesta.json();
  } catch (e) {
    ngx.log(ngx.WARN, `mailway: el panel no responde en ${ruta.split('?')[0]}: ${e.message}`);
    return null;
  }
}

/** Origen https del «Mi buzón» que da el panel para este webmail, o null. */
async function portalDeLlave(r) {
  const datos = await consultarPanel(`/api/webmail/llave/portal?host=${encodeURIComponent(hostDe(r))}&webmail=bulwark`);
  const portal = datos && typeof datos.portal === 'string' ? datos.portal.replace(/\/+$/, '') : '';
  return /^https:\/\/[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$/.test(portal) ? portal : null;
}

function aleatorio(bytes) {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return Buffer.from(b).toString('base64url');
}

function galleta(r, nombre) {
  const cabecera = String(r.headersIn.Cookie || '');
  const partes = cabecera.split(/;\s*/);
  for (let i = 0; i < partes.length; i++) {
    if (partes[i].indexOf(nombre + '=') === 0) return partes[i].slice(nombre.length + 1);
  }
  return null;
}

/** A la pantalla de acceso; con un aviso si algo ha fallado. */
function alAcceso(r, error, cookies) {
  r.headersOut['Set-Cookie'] = cookies;
  r.headersOut['Cache-Control'] = 'no-store';
  r.headersOut['Referrer-Policy'] = 'no-referrer';
  // El aviso va a /login: Bulwark lleva la raíz al acceso sin la consulta.
  const conAviso = esGeneral(r) ? '/acceso?aviso=llave' : '/login?mwllave=error';
  r.return(302, error ? conAviso : '/');
}

/** La cookie que dice qué contraseña temporal retirar al salir (firmada, ligada a este nombre). */
function cookieSesionLlave(r, sesion, caduca) {
  const valor = [sesion, caduca, firma(hostDe(r), 'llave:' + sesion, caduca)].join('.');
  const vida = Math.max(0, caduca - Math.floor(Date.now() / 1000));
  return `${COOKIE_SESION_LLAVE}=${valor}; Path=/api/auth/; Max-Age=${vida}; Secure; HttpOnly; SameSite=Strict`;
}

/** Retira la contraseña temporal de la llave de este navegador, si la hay, y su cookie. */
async function retirarSesionLlave(r, propias) {
  const sesion = sesionLlaveDeCookie(r);
  if (sesion) await preguntarPanel('/api/webmail/llave/salir', { sesion });
  if (galleta(r, COOKIE_SESION_LLAVE) !== null) propias.push(SESION_LLAVE_BORRADA);
}

function sesionLlaveDeCookie(r) {
  const valor = galleta(r, COOKIE_SESION_LLAVE);
  const m = valor && valor.match(/^([A-Za-z0-9_-]{1,80})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/);
  if (!m || !TOKEN) return null;
  return iguales(m[3], firma(hostDe(r), 'llave:' + m[1], Number(m[2]))) ? m[1] : null;
}

/** El servidor de correo que usa Bulwark: el de su configuración pública. */
async function servidorDeBulwark(r) {
  try {
    const config = await r.subrequest('/_mw_bulwark_config', { method: 'GET' });
    const datos = config.status === 200 ? json(config.responseText) : null;
    return datos ? texto(datos.jmapServerUrl) : null;
  } catch (e) {
    return null;
  }
}

/** Abre la sesión de Bulwark por su camino normal; null si no se ha podido consultar. */
async function abrirSesionBulwark(r, servidor, usuario, contrasena, recordar) {
  if (!servidor) return null;
  try {
    return await r.subrequest('/_mw_bulwark_sesion', {
      method: 'POST',
      body: JSON.stringify({ serverUrl: servidor, username: usuario, password: contrasena, remember: recordar }),
    });
  } catch (e) {
    r.error(`mailway: no se ha podido abrir la sesión de Bulwark: ${e.message}`);
    return null;
  }
}

function cookiesDe(respuesta) {
  const cookies = respuesta.headersOut['Set-Cookie'] || [];
  return Array.isArray(cookies) ? cookies : [cookies];
}

async function llave(r) {
  if (r.method !== 'GET' && r.method !== 'HEAD') {
    responderJson(r, 405, { error: 'Method not allowed' });
    return;
  }
  const args = r.args;

  if (args.disponible === '1') {
    responderJson(r, 200, { disponible: Boolean(await portalDeLlave(r)) });
    return;
  }

  // Ida: estado nuevo y al panel.
  if (args.codigo === undefined && args.estado === undefined) {
    const portal = await portalDeLlave(r);
    if (!portal) {
      alAcceso(r, true, [LLAVE_BORRADA]);
      return;
    }
    const estado = aleatorio(24);
    const recordar = args.recordar === '1' ? '1' : '0';
    // La zona horaria solo la usa Roundcube, tras el acceso único.
    const zona = esGeneral(r) && typeof args.zona === 'string' && ZONA_RE.test(args.zona)
      ? '.' + Buffer.from(args.zona).toString('base64url')
      : '';
    r.headersOut['Set-Cookie'] = [`${COOKIE_LLAVE}=${estado}.${recordar}${zona}; Path=/; Max-Age=${VIDA_LLAVE}; Secure; HttpOnly; SameSite=Lax`];
    r.headersOut['Cache-Control'] = 'no-store';
    r.headersOut['Referrer-Policy'] = 'no-referrer';
    r.return(302, `${portal}/mi-buzon/correo-web?destino=${encodeURIComponent(hostDe(r))}&estado=${estado}&webmail=bulwark`);
    return;
  }

  // Vuelta: el estado de este navegador, el código y la sesión de Bulwark.
  const codigo = typeof args.codigo === 'string' ? args.codigo : '';
  const estado = typeof args.estado === 'string' ? args.estado : '';
  const guardada = (galleta(r, COOKIE_LLAVE) || '').match(/^([A-Za-z0-9_-]{16,64})\.([01])(?:\.[A-Za-z0-9_-]{1,90})?$/);
  if (!CODIGO_RE.test(codigo) || !ESTADO_RE.test(estado) || !guardada || !iguales(estado, guardada[1])) {
    r.warn(`mailway: vuelta de la llave de acceso sin el estado de este navegador en ${hostDe(r)}`);
    alAcceso(r, true, [LLAVE_BORRADA]);
    return;
  }
  // Acceso único y titular con Roundcube (lo dice el panel en la vuelta): el
  // código lo canjea su complemento mailway_llave, que vuelve a comprobar el
  // estado con la misma cookie.
  if (esGeneral(r) && args.correo === 'roundcube') {
    // Lo que quedase en el navegador de otra persona, fuera, como con la contraseña.
    r.headersOut['Set-Cookie'] = [DISENO_ROUNDCUBE].concat(ROUNDCUBE_BORRADAS, sesionesBulwarkBorradas(r));
    r.headersOut['Cache-Control'] = 'no-store';
    r.headersOut['Referrer-Policy'] = 'no-referrer';
    r.return(302, `/roundcube/?_task=login&_action=plugin.mailway_llave&_codigo=${codigo}&_estado=${estado}`);
    return;
  }
  const recordar = guardada[2] === '1';
  const canje = await preguntarPanel('/api/webmail/llave', recordar
    ? { codigo, host: hostDe(r), recordar: true }
    : { codigo, host: hostDe(r) });
  const usuario = canje && texto(canje.usuario);
  const sesion = canje && typeof canje.sesion === 'string' && SESION_LLAVE_RE.test(canje.sesion) ? canje.sesion : null;
  if (!usuario || !canje || typeof canje.contrasena !== 'string' || canje.contrasena === '') {
    alAcceso(r, true, [LLAVE_BORRADA]);
    return;
  }
  const retirar = () => (sesion ? preguntarPanel('/api/webmail/llave/salir', { sesion }) : null);

  const respuesta = await abrirSesionBulwark(r, await servidorDeBulwark(r), usuario, canje.contrasena, recordar);
  if (!respuesta || respuesta.status !== 200) {
    r.warn(`mailway: Bulwark no ha abierto la sesión de la llave de acceso en ${hostDe(r)} (${respuesta ? respuesta.status : 'sin respuesta'})`);
    await retirar();
    alAcceso(r, true, [LLAVE_BORRADA]);
    return;
  }

  let cookies = cookiesDe(respuesta).concat([LLAVE_BORRADA]);
  // La llave es siempre un acceso normal: las cuentas de quien usó antes este
  // navegador no se quedan, en ningún webmail. En el acceso único, tampoco Roundcube.
  cookies = cookies.concat(otrasCuentasBorradas(r));
  if (esGeneral(r)) cookies = cookies.concat([DISENO_BORRADO], ROUNDCUBE_BORRADAS);
  if (TOKEN) cookies.push(cookieIdentidad(r, usuario));
  const expira = Math.floor(Number(canje.expira) / 1000);
  if (sesion && TOKEN && expira > Date.now() / 1000) cookies.push(cookieSesionLlave(r, sesion, expira));
  alAcceso(r, false, cookies);
}

/* ------------------------------- Acceso único ------------------------------- */

/*
 * La dirección general del correo web (MAILWAY_WEBMAIL_HOST) es la misma para
 * todos: una pantalla, /acceso, y detrás el correo web de cada titular, el que
 * tiene su cliente. Los dos se sirven en ese mismo nombre: Bulwark en la raíz
 * y Roundcube en /roundcube/. Los webmail.<dominio> de los clientes no cambian.
 *
 * POST /_mailway/acceso {usuario, contrasena, recordar}
 *   1. Pide al panel el usuario del motor y el correo web de esa dirección
 *      (POST /api/webmail/destino). Se pregunta siempre y el panel contesta
 *      lo mismo exista o no el buzón («roundcube» si no existe).
 *   2. Comprueba la contraseña, siempre por el mismo camino: Bulwark
 *      (/api/auth/verify), con sus límites y los de esta pasarela.
 *   3. Solo si es buena se dice el correo web. Con Bulwark, además, se abre su
 *      sesión; con Roundcube, la pantalla envía su formulario de siempre.
 *   Si no lo es: 401, sin más, y nunca antes de ESPERA_RECHAZO. Ni la
 *   respuesta ni lo que tarda dicen si el buzón existe o qué correo web usa.
 *   Si no se puede comprobar (Bulwark o el panel no responden), Roundcube, que
 *   vale para todos los buzones y comprueba él la contraseña.
 *
 * La contraseña no se registra, no se guarda y no llega al panel.
 */

/** Lo que tarda como mínimo un «no»: más que cualquier comprobación normal del motor. */
const ESPERA_RECHAZO = 1000;

/** Lo que dice el panel de esa dirección; sin respuesta clara, Roundcube y lo tecleado. */
async function destinoDe(usuario) {
  const datos = await preguntarPanel('/api/webmail/destino', { user: usuario });
  return {
    usuario: (datos && texto(datos.usuario)) || usuario,
    correoWeb: datos && datos.correoWeb === 'bulwark' ? 'bulwark' : 'roundcube',
  };
}

/** «ok», «mal», «limite» o null si no se ha podido comprobar. */
async function comprobarContrasena(r, servidor, usuario, contrasena) {
  if (!servidor) return null;
  try {
    const respuesta = await r.subrequest('/_mw_bulwark' + RUTA_VERIFY, {
      method: 'POST',
      body: JSON.stringify({ serverUrl: servidor, username: usuario, password: contrasena }),
    });
    if (respuesta.status === 429) return 'limite';
    const resultado = respuesta.status === 200 ? (json(respuesta.responseText) || {}).result : null;
    if (resultado === 'ok') return 'ok';
    return resultado === 'unauthorized' ? 'mal' : null;
  } catch (e) {
    r.error(`mailway: no se ha podido comprobar el acceso con Bulwark: ${e.message}`);
    return null;
  }
}

/** Las cookies de Bulwark de las demás cuentas de este navegador (todas menos la ranura dada, 0 si no se dice). */
function otrasCuentasBorradas(r, salvo) {
  const sufijo = salvo > 0 ? `_${salvo}` : '';
  const nombres = String(r.headersIn.Cookie || '').match(/\bjmap_(?:session|stalwart_ctx)(?:_\d+)?(?==)/g) || [];
  return nombres.filter((nombre) => nombre !== `jmap_session${sufijo}` && nombre !== `jmap_stalwart_ctx${sufijo}`).map((nombre) => `${nombre}=; Path=/; Max-Age=0; Secure; HttpOnly`);
}

/** Todas las de Bulwark, también la principal: el titular que accede ahora usa Roundcube. */
function sesionesBulwarkBorradas(r) {
  return ['jmap_session', 'jmap_stalwart_ctx'].map((nombre) => `${nombre}=; Path=/; Max-Age=0; Secure; HttpOnly`)
    .concat(otrasCuentasBorradas(r), [COOKIE_BORRADA, SESION_LLAVE_BORRADA]);
}

async function entrar(r) {
  if (!esGeneral(r)) {
    responderJson(r, 404, { error: 'Not found' });
    return;
  }
  if (r.method !== 'POST') {
    responderJson(r, 405, { error: 'Method not allowed' });
    return;
  }
  // Solo desde la propia pantalla: otra web no puede abrir aquí una sesión.
  if (r.headersIn.Origin !== `https://${hostDe(r)}` || !/^application\/json\b/i.test(r.headersIn['Content-Type'] || '')) {
    responderJson(r, 403, { error: 'Forbidden' });
    return;
  }
  const inicio = Date.now();
  const datos = json(r.requestText) || {};
  const usuario = texto(typeof datos.usuario === 'string' ? datos.usuario.trim().toLowerCase() : null);
  const contrasena = typeof datos.contrasena === 'string' && datos.contrasena.length <= 1024 ? datos.contrasena : '';
  const recordar = datos.recordar === true;
  if (!usuario || contrasena === '') {
    responderJson(r, 400, { error: 'datos' });
    return;
  }

  const destino = await destinoDe(usuario);
  const servidor = await servidorDeBulwark(r);
  const resultado = await comprobarContrasena(r, servidor, destino.usuario, contrasena);
  if (resultado === 'mal' || resultado === 'limite') {
    const falta = ESPERA_RECHAZO - (Date.now() - inicio);
    if (falta > 0) await new Promise((seguir) => setTimeout(seguir, falta));
    responderJson(r, resultado === 'mal' ? 401 : 429, { error: resultado === 'mal' ? 'credenciales' : 'limite' });
    return;
  }

  if (resultado === 'ok' && destino.correoWeb === 'bulwark') {
    const respuesta = await abrirSesionBulwark(r, servidor, destino.usuario, contrasena, recordar);
    if (respuesta && respuesta.status === 200) {
      const cookies = cookiesDe(respuesta).concat([DISENO_BORRADO], ROUNDCUBE_BORRADAS, otrasCuentasBorradas(r));
      if (TOKEN) cookies.push(cookieIdentidad(r, destino.usuario));
      responderJson(r, 200, { correoWeb: 'bulwark' }, { 'Set-Cookie': cookies });
      return;
    }
    r.warn(`mailway: Bulwark no ha abierto la sesión del acceso único (${respuesta ? respuesta.status : 'sin respuesta'}); se usa Roundcube`);
  }
  responderJson(r, 200, { correoWeb: 'roundcube' }, { 'Set-Cookie': [DISENO_ROUNDCUBE].concat(ROUNDCUBE_BORRADAS) });
}

/** $mw_general (js_set): «1» en la dirección general del correo web, «0» en las demás. */
function general(r) {
  return esGeneral(r) ? '1' : '0';
}

/**
 * $mw_raiz_general (js_set): adónde lleva la raíz de la dirección general;
 * vacío si se queda en Bulwark (hay una sesión suya) o si no es ese nombre.
 */
function raizGeneral(r) {
  if (!esGeneral(r)) return '';
  const consulta = String(r.variables.args || '');
  // Direcciones de cuando este nombre era solo Roundcube (marcadores, y la
  // vuelta de «Mi buzón» tras añadir una llave).
  if (/(?:^|&)_(?:task|action|mwllave_alta)=/.test(consulta)) return '/roundcube/?' + consulta;
  if (galleta(r, COOKIE_DISENO) === 'anterior') return '/roundcube/';
  if (/(?:^|;\s*)jmap_session(?:_\d+)?=[^;]/.test(String(r.headersIn.Cookie || ''))) return '';
  // Una sesión de Roundcube abierta antes del acceso único.
  const sesion = galleta(r, 'roundcube_sessauth');
  return sesion && sesion !== '-del-' ? '/roundcube/' : '/acceso';
}

/** «Mi buzón» de la instancia, desde la pantalla del acceso único. */
function miBuzon(r) {
  r.headersOut['Cache-Control'] = 'no-store';
  r.return(302, /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(PANEL_PUBLICO) ? PANEL_PUBLICO + '/mi-buzon' : '/');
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

/* ----------------------- «Añadir otra cuenta» ----------------------- */

/** Como decodifica URLSearchParams: «+» es un espacio y cada %XX, su byte. */
function decodificarConsulta(texto) {
  return texto.replace(/\+/g, ' ').replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * ¿Pide la consulta el acceso de Bulwark en modo «añadir otra cuenta»
 * (?mode=add-account)? Se lee como la lee Bulwark (URLSearchParams): por «&»,
 * con el nombre y el valor decodificados.
 */
function pideAgregarCuenta(consulta) {
  return consulta.split('&').some((par) => {
    const igual = par.indexOf('=');
    if (igual === -1) return false;
    const nombre = decodificarConsulta(par.slice(0, igual)).toLowerCase();
    const valor = decodificarConsulta(par.slice(igual + 1)).trim().toLowerCase();
    return nombre === 'mode' && valor === 'add-account';
  });
}

/**
 * $mw_agregar_cuenta_consulta (js_set): «1» si se añade otra cuenta a una
 * sesión de Bulwark ya abierta. Sin sesión, la dirección general enseña su
 * acceso único, como siempre.
 */
function agregarCuenta(r) {
  return pideAgregarCuenta(String(r.variables.args || '')) &&
    /(?:^|;\s*)jmap_(?:session|stalwart_ctx)(?:_\d+)?=[^;]/.test(String(r.headersIn.Cookie || '')) ? '1' : '0';
}

export default { acceso, bienvenida, llave, entrar, miBuzon, general, raizGeneral, disenoAnterior, agregarCuenta };
