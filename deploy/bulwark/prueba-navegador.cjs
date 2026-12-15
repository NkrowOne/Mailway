// Parte del ensayo de Bulwark (deploy/bulwark/prueba.sh) con un Chromium real
// (Playwright): acceso en la pantalla del cliente, bandeja de entrada por JMAP
// directo al motor (CORS y CSP de verdad), «Mi buzón» en la barra lateral,
// sin pestaña Seguridad y sin peticiones a terceros. La bienvenida del correo
// web nuevo (bienvenida.js, con el doble del panel de prueba.sh): abajo a la
// derecha con el logotipo del servicio, cada paso resaltando lo suyo sin
// taparlo, Atrás/Siguiente/Empezar, teclado, Esc y ×, la vista anotada una
// vez, el banner de Bulwark oculto mientras tanto, tema oscuro, movimiento
// reducido y móvil; y el aviso cuando un buzón de otro cliente intenta
// acceder. Lo que el script añade a Bulwark para no perder lo de Roundcube:
// «Cambiar contraseña» en Configuración (el «Mi buzón» que da el panel), el
// español cuando el navegador pide un idioma que Bulwark no tiene, el cierre
// por inactividad de la sesión sin «Recordarme» (con el reloj de Playwright:
// 30 minutos sin esperarlos, compartido entre pestañas) y, al cambiar la
// contraseña con pestañas abiertas, el cierre de la sesión con el aviso de
// Roundcube y como mucho dos 401 del motor por navegador. Con
// MWB_PESTANA_SEGUNDOS se mira además ese tiempo, tras el cierre, que no
// llegue ningún 401 más. El diseño anterior (Roundcube en /anterior/): desde
// «Usar el diseño anterior» del acceso y «Volver al diseño anterior» de
// Configuración (escritorio y móvil), su aviso con «cambiar ahora al nuevo»,
// la bandeja, la raíz que lo recuerda, cerrar el aviso y, con el diseño
// anterior retirado, ningún enlace a él.
//
// La lanza prueba.sh, que pasa por el entorno:
//   MWB_PLAYWRIGHT          módulo de Playwright (por defecto, «playwright»)
//   MWB_PUERTO_TRAEFIK      puerto local de Traefik (127.0.0.1)
//   MWB_PUERTO_MOTOR        puerto local de la API del motor
//   MWB_PUERTO_PANEL        puerto local del doble del panel (su /_ensayo/*)
//   MWB_ADMIN_MOTOR         contraseña del administrador de recuperación del motor
//   MWB_BUZON, MWB_CLAVE    buzón de prueba y su contraseña
//   MWB_CUENTA_ID           id de la cuenta en el motor (para cambiar la contraseña)
//   MWB_ASUNTO              asunto del mensaje que hay en su bandeja
//   MWB_PESTANA_SEGUNDOS    segundos que se sigue mirando tras el cierre (por defecto, 20)
//   MWB_BUZON_ANTERIOR, MWB_CLAVE_ANTERIOR, MWB_ASUNTO_ANTERIOR
//                           buzón con el que se accede al diseño anterior, su
//                           contraseña y el asunto del mensaje de su bandeja
//   MWB_CAPTURAS            carpeta para las capturas del diseño anterior (opcional)
//
// Salida como la del ensayo: «ok - …», «FALLO - …» e «info - …»; código 1 si
// alguna comprobación falla.

'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const { chromium } = require(process.env.MWB_PLAYWRIGHT || 'playwright');

const PUERTO = process.env.MWB_PUERTO_TRAEFIK;
const WEBMAIL = 'https://webmail.cliente.test';
const WEBMAIL_OTRO = 'https://webmail.otro.test';
// Una pasarela con el diseño anterior retirado (MAILWAY_DISENO_ANTERIOR=0).
const RETIRADO = 'https://correo.retirado.test';
const PANEL = `http://127.0.0.1:${process.env.MWB_PUERTO_PANEL}`;
const PROPIOS = new Set(['webmail.cliente.test', 'webmail.otro.test', 'mail.mwb.test', 'correo.retirado.test']);
const PESTANA_MS = Math.max(20, Number(process.env.MWB_PESTANA_SEGUNDOS || 0)) * 1000;
const MI_BUZON = 'https://panel.cliente.test/mi-buzon';
const AVISO_CLAVE = 'Tu contraseña ya no es válida (puede que haya cambiado) y la sesión se ha cerrado. Vuelve a acceder.';
const AVISO_INACTIVIDAD = 'Tu sesión ha caducado por inactividad. Vuelve a acceder.';
const MOVIL = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DISENO_ANTERIOR = '/_mailway/diseno-anterior';
const AVISO_DISENO = 'Este buzón se actualizará en breve al nuevo diseño. Puedes usar esta versión mientras tanto o cambiar ahora al nuevo.';

// Lo que debe resaltar cada paso de la bienvenida: grupos de selectores (de
// cada grupo, el primero que se vea; el paso resalta la unión de todos).
const PASOS = ['Escribe un mensaje', 'Busca en tu correo', 'Organiza tus mensajes', 'Calendario y contactos', 'Personaliza tu correo'];
const ZONAS_ESCRITORIO = [
  [['[data-tour="compose-button"]']],
  [['[data-tour="search-input"]']],
  [['[data-tour="sidebar"]']],
  [['[data-tour="nav-calendar"]'], ['[data-tour="nav-contacts"]']],
  [['[data-tour="nav-settings"]']],
];
const ZONAS_MOVIL = [
  [['[data-tour="compose-button"]']],
  [['[data-mobile-mail-search]']],
  [['[data-sidebar-toggle]']],
  [['nav[data-mobile-navigation] a[href$="/calendar"]'], ['nav[data-mobile-navigation] a[href$="/contacts"]']],
  [['nav[data-mobile-navigation] a[href$="/settings"]']],
];

let fallos = 0;
const ok = (texto) => console.log(`ok - ${texto}`);
const fallo = (texto, detalle) => {
  console.log(`FALLO - ${texto}`);
  if (detalle) console.log(`        ${detalle}`);
  fallos++;
};
const comprobar = (texto, condicion, detalle) => (condicion ? ok(texto) : fallo(texto, detalle));

async function jmapAdmin(cuerpo) {
  const r = await fetch(`http://127.0.0.1:${process.env.MWB_PUERTO_MOTOR}/jmap`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Basic ${Buffer.from(`admin:${process.env.MWB_ADMIN_MOTOR}`).toString('base64')}`,
    },
    body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], methodCalls: cuerpo }),
  });
  return r.json();
}

/** Lo que el doble del panel ha visto, o lo que se le pide (/_ensayo/*). */
async function panel(ruta, opciones) {
  const r = await fetch(`${PANEL}/_ensayo/${ruta}`, opciones);
  return r.json();
}

let claveActual = process.env.MWB_CLAVE;

/** Captura de pantalla en MWB_CAPTURAS, si se pide. */
async function captura(pagina, nombre) {
  if (!process.env.MWB_CAPTURAS) return;
  await pagina.screenshot({ path: path.join(process.env.MWB_CAPTURAS, `${nombre}.png`) });
  console.log(`info - captura ${path.join(process.env.MWB_CAPTURAS, `${nombre}.png`)}`);
}

/**
 * Lo que pide un contexto a un webmail desde ahora: las respuestas con error
 * y las rutas fuera de /anterior/ (salvo las de la pasarela para cambiar de
 * diseño). Para mirar el diseño anterior desde que se entra en él.
 */
function vigilarAnterior(contexto) {
  const visto = { fallidas: [], fuera: [], activo: true };
  const enAnterior = (ruta) => /^\/anterior\//.test(ruta);
  contexto.on('response', (r) => {
    if (!visto.activo) return;
    const url = new URL(r.url());
    if (!/^webmail\./.test(url.hostname)) return;
    let desde = '';
    try {
      desde = new URL(r.request().headers().referer || '').pathname;
    } catch {
      desde = '';
    }
    // Solo lo de Roundcube: sus rutas y lo que piden sus páginas.
    if (!enAnterior(url.pathname) && !enAnterior(desde)) return;
    const ruta = `${url.pathname}${url.search}`;
    if (r.status() >= 400) visto.fallidas.push(`${r.status()} ${ruta}`);
    if (!enAnterior(url.pathname)) visto.fuera.push(ruta);
  });
  return visto;
}

/** El aviso del diseño anterior en Roundcube: su texto, su enlace y si cabe en la pantalla. */
function avisoDiseno(pagina) {
  return pagina.evaluate(() => {
    const aviso = document.getElementById('mailway-diseno');
    if (!aviso) return null;
    const r = aviso.getBoundingClientRect();
    const enlace = aviso.querySelector('a');
    const cerrar = document.getElementById('mailway-diseno-cerrar');
    return {
      texto: aviso.innerText.replace(/\s+/g, ' ').trim(),
      rol: aviso.getAttribute('role'),
      enlace: enlace && { texto: enlace.textContent.trim(), ruta: new URL(enlace.href).pathname, destino: enlace.getAttribute('target') },
      cerrar: cerrar && cerrar.getAttribute('aria-label'),
      visible: r.width > 0 && r.height > 0,
      cabe: r.left >= 0 && r.right <= innerWidth + 0.5,
      desborda: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** Accede a Roundcube con el buzón del diseño anterior y espera su bandeja. */
async function accederAnterior(pagina) {
  await pagina.locator('#rcmloginuser').waitFor({ timeout: 15000 });
  await pagina.fill('#rcmloginuser', process.env.MWB_BUZON_ANTERIOR);
  await pagina.fill('#rcmloginpwd', process.env.MWB_CLAVE_ANTERIOR);
  await pagina.click('#rcmloginsubmit');
  await pagina.waitForURL(/\/anterior\/\?_task=mail/, { timeout: 30000 }).catch(() => {});
  return pagina.getByText(process.env.MWB_ASUNTO_ANTERIOR).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
}

async function acceder(pagina, webmail, opciones = {}) {
  await pagina.goto(`${webmail}/`, { waitUntil: 'networkidle' });
  await pagina.fill('#username', process.env.MWB_BUZON);
  await pagina.fill('#password', claveActual);
  if (opciones.recordar) await pagina.locator('label', { hasText: 'Recordarme' }).click();
  await pagina.click('button[type="submit"]');
}

/**
 * Lo que queda de la sesión en el navegador: la cuenta en el estado de
 * Bulwark o en su registro, y el correo y los contactos guardados. La
 * pantalla de acceso vuelve a escribir su estado vacío ({"state":{}}).
 */
function restosDeSesion(pagina) {
  return pagina.evaluate(() => {
    const json = (clave) => {
      try {
        return JSON.parse(localStorage.getItem(clave) || 'null') || {};
      } catch {
        return { roto: true };
      }
    };
    const restos = [];
    const auth = json('auth-storage');
    if (auth.roto || (auth.state && (auth.state.username || auth.state.isAuthenticated))) restos.push('auth-storage');
    const registro = json('account-registry');
    if (registro.roto || (registro.state && Array.isArray(registro.state.accounts) && registro.state.accounts.length > 0)) restos.push('account-registry');
    for (const clave of ['email-snapshot', 'identity-storage', 'contact-storage', 'calendar-storage']) {
      if (localStorage.getItem(clave) !== null) restos.push(clave);
    }
    return restos;
  });
}

/** El aviso del script en la pantalla de acceso (sesión cerrada u otra empresa): su texto, o null. */
async function avisoEnAcceso(pagina, timeout) {
  const aviso = pagina.locator('#mailway-bienvenida .aviso[role="alert"]');
  const sale = await aviso.waitFor({ timeout }).then(() => true, () => false);
  return sale ? (await aviso.innerText()).replace(/\s+/g, ' ').trim() : null;
}

async function bandejaVisible(pagina) {
  await pagina.waitForURL(/\/mail/, { timeout: 30000 }).catch(() => {});
  return pagina
    .getByText(process.env.MWB_ASUNTO)
    .first()
    .waitFor({ timeout: 30000 })
    .then(() => true, () => false);
}

/**
 * Espera a que no quede ningún trozo del código de Bulwark cargándose (las
 * etiquetas que webpack añade con data-webpack y quita al terminar). Con el
 * reloj de Playwright, adelantar el tiempo con uno a medias vence su espera
 * de 120 s y Bulwark lo da por fallido.
 */
async function sinCargasPendientes(...paginas) {
  for (const pagina of paginas) {
    for (let i = 0; i < 100; i++) {
      if ((await pagina.evaluate(() => document.querySelectorAll('script[data-webpack]').length)) === 0) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/** La tarjeta de la bienvenida (Playwright atraviesa el Shadow DOM abierto). */
const tarjetaDe = (pagina) => pagina.locator('#mailway-bienvenida .tarjeta:not(.aviso)');

async function esperarTarjeta(pagina) {
  return tarjetaDe(pagina)
    .and(pagina.locator('.abierta'))
    .waitFor({ timeout: 20000 })
    .then(() => true, () => false);
}

/**
 * Un bloque de Nubimio (`mailway-nubimio-acceso` o `mailway-nubimio-ajustes`):
 * dónde está, su logotipo y sus enlaces, o null si no aparece en 5 s.
 */
async function bloqueNubimio(pagina, id) {
  const sale = await pagina.locator(`#${id} .bloque`).waitFor({ timeout: 5000 }).then(() => true, () => false);
  if (!sale) return null;
  return pagina.evaluate((id) => {
    const sombra = document.getElementById(id).shadowRoot;
    const svg = sombra.querySelector('svg.nubimio');
    const caja = (n) => {
      const r = n.getBoundingClientRect();
      return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), alto: Math.round(r.height) };
    };
    return {
      texto: sombra.querySelector('.bloque').innerText.replace(/\s+/g, ' ').trim(),
      enlaces: [...sombra.querySelectorAll('a,button')].map((n) => ({
        texto: n.innerText.trim(),
        href: n.getAttribute('href'),
        nueva: n.getAttribute('target') === '_blank' ? n.getAttribute('rel') : null,
      })),
      logo: svg && { etiqueta: svg.getAttribute('aria-label'), color: getComputedStyle(svg).color, ...caja(svg) },
      caja: caja(document.getElementById(id)),
      ancho: innerWidth,
      desborda: document.documentElement.scrollWidth > innerWidth,
      oscuro: document.documentElement.classList.contains('dark'),
    };
  }, id);
}

/** Banner de bienvenida propio de Bulwark (su icono de bombilla). */
const bannerDe = (pagina) => pagina.locator('[role="complementary"]', { has: pagina.locator('.tabler-icon-bulb') });

/**
 * Dónde están la tarjeta, el anillo y lo que debería resaltar el paso, y qué
 * tiene el foco (dentro del Shadow DOM).
 */
function geometria(pagina, grupos) {
  return pagina.evaluate((grupos) => {
    const sombra = document.getElementById('mailway-bienvenida').shadowRoot;
    const caja = (n) => {
      const r = n.getBoundingClientRect();
      return { l: r.left, t: r.top, r: r.right, b: r.bottom };
    };
    const seVe = (n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    let zona = null;
    let falta = null;
    for (const grupo of grupos || []) {
      const nodo = grupo.map((s) => [...document.querySelectorAll(s)].find(seVe)).find(Boolean);
      if (!nodo) {
        falta = grupo.join(' | ');
        continue;
      }
      const r = caja(nodo);
      zona = zona ? { l: Math.min(zona.l, r.l), t: Math.min(zona.t, r.t), r: Math.max(zona.r, r.r), b: Math.max(zona.b, r.b) } : r;
    }
    const tarjeta = sombra.querySelector('.tarjeta:not(.aviso)');
    const foco = sombra.querySelector('.foco.activo');
    const barra = document.querySelector('nav[data-mobile-navigation]');
    const activo = document.activeElement && document.activeElement.id === 'mailway-bienvenida' ? sombra.activeElement : null;
    return {
      titulo: sombra.querySelector('h2').textContent,
      tarjeta: caja(tarjeta),
      foco: foco && caja(foco),
      zona,
      falta,
      barra: barra && seVe(barra) ? caja(barra) : null,
      enFoco: activo ? activo.textContent : null,
      ancho: document.documentElement.clientWidth,
      alto: innerHeight,
    };
  }, grupos);
}

const solapan = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
// El anillo rodea lo resaltado (recortado a la pantalla, de la que no se sale).
const envuelve = (f, z, ancho, alto) => {
  const v = { l: Math.max(z.l, 2), t: Math.max(z.t, 2), r: Math.min(z.r, ancho - 2), b: Math.min(z.b, alto - 2) };
  return f.l <= v.l && f.t <= v.t && f.r >= v.r && f.b >= v.b && f.l > v.l - 10 && f.r < v.r + 10 &&
    f.l >= 0 && f.t >= 0 && f.r <= ancho && f.b <= alto;
};

/** Recorre los pasos con «Siguiente» comprobando qué resalta cada uno. */
async function recorrerPasos(pagina, zonas, donde) {
  const problemas = [];
  for (let i = 0; i < PASOS.length; i++) {
    await pagina.waitForTimeout(450);
    const g = await geometria(pagina, zonas[i]);
    if (g.titulo !== PASOS[i]) problemas.push(`paso ${i + 1}: «${g.titulo}» en vez de «${PASOS[i]}»`);
    if (!g.zona) problemas.push(`paso ${i + 1}: no se ve ${g.falta}`);
    else if (!g.foco || !envuelve(g.foco, g.zona, g.ancho, g.alto)) problemas.push(`paso ${i + 1}: el anillo ${JSON.stringify(g.foco)} no rodea ${JSON.stringify(g.zona)}`);
    else if (solapan(g.tarjeta, g.zona)) problemas.push(`paso ${i + 1}: la tarjeta tapa lo que resalta`);
    if (g.barra && g.tarjeta.b > g.barra.t) problemas.push(`paso ${i + 1}: la tarjeta tapa la barra inferior`);
    if (g.tarjeta.l < 0 || g.tarjeta.r > g.ancho || g.tarjeta.t < 0 || g.tarjeta.b > g.alto) problemas.push(`paso ${i + 1}: la tarjeta se sale de la pantalla`);
    if (i < PASOS.length - 1) await tarjetaDe(pagina).getByRole('button', { name: 'Siguiente', exact: true }).click();
  }
  comprobar(`${donde}: cada paso resalta lo suyo, sin taparlo y sin salirse de la pantalla`, problemas.length === 0, problemas.join('; '));
}

(async () => {
  await panel('reiniciar', { method: 'POST' });
  // Los nombres de la prueba van a Traefik en 127.0.0.1, sin proxy: el
  // navegador conserva el nombre (SNI, Host y Origin) y solo cambia el destino.
  const navegador = await chromium.launch({
    args: [
      '--no-proxy-server',
      `--host-resolver-rules=MAP webmail.cliente.test 127.0.0.1:${PUERTO}, MAP webmail.otro.test 127.0.0.1:${PUERTO}, ` +
        `MAP mail.mwb.test 127.0.0.1:${PUERTO}, MAP correo.retirado.test 127.0.0.1:${PUERTO}`,
    ],
  });
  const ajenos = new Set();
  const csp = [];
  const errores = [];
  const hidratacion = [];
  const motor = [];
  const vistas = [];
  // La CA del ensayo no está en el almacén del navegador.
  const nuevoContexto = async (opciones) => {
    const c = await navegador.newContext({ ignoreHTTPSErrors: true, locale: 'es-ES', ...opciones });
    c.on('request', (r) => {
      const host = new URL(r.url()).hostname;
      if (!PROPIOS.has(host)) ajenos.add(host);
    });
    c.on('page', (p) => {
      p.on('console', (m) => {
        if (/Content Security Policy|Refused to (connect|load|frame|execute|apply)/i.test(m.text())) csp.push(m.text().slice(0, 200));
        if (m.type() === 'error' && /_mailway|bienvenida/i.test(`${m.text()} ${m.location().url}`)) errores.push(m.text().slice(0, 200));
      });
      // React #418 es de Bulwark 1.17.2: con el navegador lento, su pantalla
      // de acceso no coincide con la que pintó el servidor y React la rehace
      // (pasa igual sin la pasarela ni el script, con la CPU frenada). Se
      // informa sin fallar; cualquier otro error falla.
      p.on('pageerror', (e) => {
        const texto = `${`${e.message}`.slice(0, 200)} (en ${p.url()})`;
        (/Minified React error #418\b/.test(e.message) ? hidratacion : errores).push(texto);
      });
      p.on('response', (r) => {
        const url = new URL(r.url());
        if (url.hostname === 'mail.mwb.test') motor.push({ t: Date.now(), estado: r.status(), ruta: `${r.request().method()} ${url.pathname}`, contexto: c });
        if (url.pathname === '/_mailway/bienvenida' && r.request().method() === 'POST') vistas.push(r.status());
      });
    });
    return c;
  };

  // Un logotipo propio del servicio para la parte del tema oscuro: «Nubimio»
  // dibujado con el canvas de Chromium, un PNG de verdad (sin versión oscura).
  const lienzo = await (await nuevoContexto()).newPage();
  const logo = await lienzo.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 344;
    c.height = 88;
    const g = c.getContext('2d');
    g.fillStyle = '#0f766e';
    g.beginPath();
    g.roundRect(4, 4, 80, 80, 20);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(34, 50, 14, 0, Math.PI * 2);
    g.arc(50, 40, 18, 0, Math.PI * 2);
    g.arc(62, 52, 12, 0, Math.PI * 2);
    g.fill();
    g.fillRect(34, 50, 28, 14);
    g.fillStyle = '#0f172a';
    g.font = '700 54px Inter, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
    g.textBaseline = 'middle';
    g.fillText('Nubimio', 100, 47);
    return c.toDataURL('image/png');
  });
  // Primero sin logotipo propio: la bienvenida lleva el de Nubimio (vector).
  await panel('logo', { method: 'PUT', body: JSON.stringify({ claro: null, oscuro: null }) });

  const contexto = await nuevoContexto();
  const pagina = await contexto.newPage();

  await pagina.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  comprobar('el navegador llega a la pantalla de acceso en español', /\/es\/login$/.test(pagina.url()), pagina.url());
  comprobar('con el nombre del cliente en el título', (await pagina.title()) === 'Correo de Cliente', await pagina.title());
  const acceso = await bloqueNubimio(pagina, 'mailway-nubimio-acceso');
  const formulario = await pagina.locator('#password').evaluate((n) => n.closest('form').getBoundingClientRect().bottom);
  comprobar('acceso: «Correo gestionado por» y el logotipo de Nubimio, bajo el formulario; debajo, «Usar el diseño anterior»',
    Boolean(acceso && acceso.texto === 'Correo gestionado por Usar el diseño anterior' && acceso.logo && acceso.logo.etiqueta === 'Nubimio' &&
      acceso.logo.color === 'rgb(19, 25, 40)' && acceso.logo.alto === 11 && acceso.caja.t > formulario),
    JSON.stringify(acceso));
  comprobar('acceso: enlaza con nubimio.com en otra pestaña, sin opener, y con el diseño anterior en la misma',
    Boolean(acceso && acceso.enlaces.length === 2 && acceso.enlaces[0].href === 'https://www.nubimio.com' &&
      acceso.enlaces[0].nueva === 'noopener noreferrer' && acceso.enlaces[1].texto === 'Usar el diseño anterior' &&
      acceso.enlaces[1].href === DISENO_ANTERIOR && acceso.enlaces[1].nueva === null), JSON.stringify(acceso && acceso.enlaces));
  const lineasAcceso = await pagina.evaluate(() => {
    const [nubimio, anterior] = document.getElementById('mailway-nubimio-acceso').shadowRoot.querySelectorAll('a');
    const [a, b] = [nubimio.getBoundingClientRect(), anterior.getBoundingClientRect()];
    return { debajo: b.top >= a.bottom, centrados: Math.abs((a.left + a.right) / 2 - (b.left + b.right) / 2) <= 1, letra: getComputedStyle(anterior).fontSize };
  });
  comprobar('acceso: «Usar el diseño anterior», pequeño y centrado bajo la línea de Nubimio',
    lineasAcceso.debajo && lineasAcceso.centrados && lineasAcceso.letra === '12px', JSON.stringify(lineasAcceso));
  await captura(pagina, 'bulwark-acceso-escritorio');

  const recordarme = pagina.locator('label', { hasText: 'Recordarme' }).locator('input[type="checkbox"]');
  comprobar('«Recordarme» a la vista y sin marcar (la sesión acaba al cerrar el navegador)',
    (await recordarme.count()) === 1 && !(await recordarme.isChecked()));

  await pagina.fill('#username', process.env.MWB_BUZON);
  await pagina.fill('#password', process.env.MWB_CLAVE);
  await pagina.click('button[type="submit"]');
  const visto = await bandejaVisible(pagina);
  comprobar('acceso con el buzón y bandeja de entrada visible en el navegador', visto, pagina.url());
  comprobar(
    'el navegador habla JMAP directamente con el motor',
    motor.some((m) => m.estado === 200 && m.ruta === 'POST /jmap/'),
    JSON.stringify(motor.slice(-5)),
  );

  // La política de Mailway, ya aplicada en el navegador (Bulwark 1.16+).
  await pagina.waitForTimeout(1500);
  const ajustesBulwark = await pagina.evaluate(() => {
    const e = JSON.parse(localStorage.getItem('settings-storage') || '{}').state || {};
    return [e.externalContentPolicy, e.replyIdentityMatch, e.senderFavicons, e.signaturePosition, e.sendDelaySeconds].map(String).join(' ');
  });
  comprobar('la política llega al navegador: contenido remoto a petición, respuestas con las identidades propias, ' +
    'sin favicons, firma encima de la cita y 10 s para deshacer el envío', ajustesBulwark === 'ask exact false above_quote 10', ajustesBulwark);

  // ------------------------------------------------ Bienvenida (escritorio)
  comprobar('aparece la bienvenida del correo web nuevo', await esperarTarjeta(pagina));
  let g = await geometria(pagina, []);
  comprobar('abajo a la derecha', g.ancho - g.tarjeta.r <= 24 && g.alto - g.tarjeta.b <= 24, JSON.stringify(g.tarjeta));
  comprobar('con su título', g.titulo === 'Hemos cambiado tu bandeja de correo', g.titulo);
  const nubimio = await tarjetaDe(pagina).locator('.marca svg.nubimio').evaluate((svg) => {
    const r = svg.getBoundingClientRect();
    const cursor = svg.querySelector('.nubimio-cursor');
    return {
      etiqueta: svg.getAttribute('aria-label'),
      letras: getComputedStyle(svg).color,
      cursor: cursor && cursor.getAttribute('fill'),
      alto: Math.round(r.height),
      ancho: Math.round(r.width),
    };
  }).catch(() => null);
  comprobar('sin logotipo propio, firmada con el de Nubimio (vector, su tinta y su cursor cian)',
    Boolean(nubimio && nubimio.etiqueta === 'Nubimio' && nubimio.letras === 'rgb(19, 25, 40)' && nubimio.cursor === '#0bb5d8' &&
      nubimio.alto === 22 && nubimio.ancho > 90), JSON.stringify(nubimio));
  comprobar('el foco va a su botón principal', g.enFoco === 'Ver lo básico', String(g.enFoco));
  const banner = await bannerDe(pagina).count();
  if (banner > 0) comprobar('el banner de bienvenida de Bulwark no se ve mientras tanto', !(await bannerDe(pagina).first().isVisible()));
  else console.log('info - Bulwark no ha mostrado su banner de bienvenida (nada que ocultar)');

  // Con el ratón y con el teclado: «Ver lo básico» (clic), Atrás, flechas e Intro.
  await tarjetaDe(pagina).getByRole('button', { name: 'Ver lo básico' }).click();
  await pagina.keyboard.press('Enter');
  g = await geometria(pagina, []);
  comprobar('Intro en el botón con el foco avanza un paso', g.titulo === PASOS[1] && g.enFoco === 'Siguiente', `${g.titulo} / ${g.enFoco}`);
  await tarjetaDe(pagina).getByRole('button', { name: 'Atrás' }).click();
  g = await geometria(pagina, []);
  comprobar('«Atrás» vuelve al paso anterior', g.titulo === PASOS[0], g.titulo);
  await pagina.keyboard.press('ArrowLeft');
  await pagina.keyboard.press('ArrowRight');
  g = await geometria(pagina, []);
  comprobar('las flechas también recorren los pasos', g.titulo === PASOS[0], g.titulo);
  await recorrerPasos(pagina, ZONAS_ESCRITORIO, 'escritorio');
  const empezar = tarjetaDe(pagina).getByRole('button', { name: 'Empezar' });
  comprobar('el último paso termina con «Empezar» y ofrece el recorrido de Bulwark si sigue ahí',
    (await empezar.count()) === 1 && (banner === 0 || (await tarjetaDe(pagina).getByRole('button', { name: 'Ver el recorrido guiado' }).count()) === 1));
  await empezar.click();
  const cerrada = await tarjetaDe(pagina).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
  comprobar('«Empezar» la cierra', cerrada);
  await pagina.waitForTimeout(1000);
  comprobar('y avisa al panel una vez (204)', vistas.join(',') === '204', vistas.join(','));
  comprobar('el panel la anota para ese buzón y ese webmail', (await panel('estado')).vistas.join() === `webmail.cliente.test ${process.env.MWB_BUZON}`);
  if (banner > 0) comprobar('el banner de Bulwark queda cerrado, no reaparece', (await bannerDe(pagina).count()) === 0 || !(await bannerDe(pagina).first().isVisible()));
  // Sin «Recordarme», la sesión vive en la pestaña: tras recargar puede tocar
  // volver a acceder (la bandeja mantiene abierta su conexión de avisos, así
  // que no se espera a que la red quede quieta).
  await pagina.reload({ waitUntil: 'load' });
  await pagina.locator('#password').or(pagina.getByText(process.env.MWB_ASUNTO)).first().waitFor({ timeout: 30000 }).catch(() => {});
  if (await pagina.locator('#password').count()) await acceder(pagina, WEBMAIL);
  await bandejaVisible(pagina);
  await pagina.waitForTimeout(4000);
  comprobar('al recargar no vuelve a salir', (await tarjetaDe(pagina).count()) === 0);
  const miBuzon = await pagina.locator('[title="Mi buzón"], [aria-label="Mi buzón"], a[href^="https://panel.mwb.test/mi-buzon"]').count();
  comprobar('«Mi buzón» en la barra lateral', miBuzon > 0);
  const galleta = (await contexto.cookies()).find((c) => c.name === 'jmap_stalwart_ctx');
  comprobar('cookie de sesión de Bulwark Secure y HttpOnly', Boolean(galleta && galleta.secure && galleta.httpOnly));

  // Dentro de la aplicación: una carga completa perdería la sesión, que sin
  // «Recordarme» vive en la memoria de la pestaña.
  await pagina.locator('[data-tour="nav-settings"]').first().click();
  await pagina.getByText('Apariencia', { exact: true }).first().waitFor({ timeout: 15000 }).catch(() => {});
  const seguridad = await pagina.getByText('Seguridad', { exact: true }).count();
  const apariencia = await pagina.getByText('Apariencia', { exact: true }).count();
  comprobar('en Ajustes no está la pestaña Seguridad (contraseña y 2FA van por «Mi buzón»)', apariencia > 0 && seguridad === 0,
    `Apariencia ${apariencia}, Seguridad ${seguridad}`);

  // ------------------------------------------- Nubimio en Configuración
  const ajustes = await bloqueNubimio(pagina, 'mailway-nubimio-ajustes');
  const acercaDe = await pagina.locator('[data-testid="settings-about"]').first().evaluate((n) => Math.round(n.getBoundingClientRect().bottom)).catch(() => null);
  comprobar('Configuración: el bloque de Nubimio va justo después de «Acerca de»',
    Boolean(ajustes && acercaDe !== null && ajustes.caja.t >= acercaDe && ajustes.caja.t - acercaDe <= 2 && ajustes.logo &&
      ajustes.logo.etiqueta === 'Nubimio' && ajustes.logo.alto === 13),
    JSON.stringify({ ajustes, acercaDe }));
  const enlacesAjustes = ajustes ? ajustes.enlaces.map((e) => `${e.texto}=${e.href || ''}=${e.nueva || ''}`).join(' | ') : '';
  comprobar('Configuración: el logotipo lleva a nubimio.com; debajo, la guía, «Cambiar contraseña» (su «Mi buzón», en otra pestaña), ' +
    'el soporte y «Volver al diseño anterior» (en la misma)',
    Boolean(ajustes && ajustes.texto === 'Guía de la bandeja Cambiar contraseña Soporte Volver al diseño anterior') &&
      enlacesAjustes === `=https://www.nubimio.com=noopener noreferrer | Guía de la bandeja== | Cambiar contraseña=${MI_BUZON}=noopener | ` +
        `Soporte=mailto:hola@nubimio.com= | Volver al diseño anterior=${DISENO_ANTERIOR}=`,
    `${ajustes && ajustes.texto} / ${enlacesAjustes}`);
  const enColumna = await pagina.evaluate(() => {
    const anfitrion = document.getElementById('mailway-nubimio-ajustes');
    const bloque = anfitrion.getBoundingClientRect();
    const cajas = [...anfitrion.shadowRoot.querySelectorAll('.enlaces > *')].map((n) => n.getBoundingClientRect());
    return cajas.length === 4 && cajas.every((c, i) => c.left >= bloque.left && c.right <= bloque.right && c.bottom <= bloque.bottom &&
      (i === 0 || c.top >= cajas[i - 1].bottom - 1) && Math.round(c.left) === Math.round(cajas[0].left));
  }).catch(() => false);
  comprobar('Configuración: la guía, «Cambiar contraseña», el soporte y el diseño anterior, uno debajo de otro y dentro del bloque', enColumna);
  await captura(pagina, 'bulwark-ajustes-escritorio');
  const llamadasAntes = (await panel('estado')).llamadas.length;
  await pagina.locator('#mailway-nubimio-ajustes').getByRole('button', { name: 'Guía de la bandeja' }).click();
  const guia = await esperarTarjeta(pagina);
  g = guia ? await geometria(pagina, []) : { titulo: null };
  comprobar('«Guía de la bandeja» vuelve a la bandeja, sin recargar ni perder la sesión, y abre la guía',
    guia && g.titulo === 'Guía de la bandeja' && !/\/settings/.test(pagina.url()) && (await pagina.locator('#password').count()) === 0,
    `${g.titulo} / ${pagina.url()}`);
  const pedidas = (await panel('estado')).llamadas.slice(llamadasAntes).filter((l) => l.ruta === '/api/webmail/bienvenida');
  comprobar('la guía se pide al panel como repaso (aunque la bienvenida ya se viera)',
    pedidas.length === 1 && pedidas[0].repaso === true, JSON.stringify(pedidas));
  if (guia) {
    await tarjetaDe(pagina).getByRole('button', { name: 'Empezar la guía' }).click();
    g = await geometria(pagina, []);
    comprobar('la guía recorre los mismos pasos', g.titulo === PASOS[0], g.titulo);
    await tarjetaDe(pagina).getByRole('button', { name: 'Cerrar la guía' }).click();
    comprobar('× cierra la guía', await tarjetaDe(pagina).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false));
    await pagina.waitForTimeout(800);
    comprobar('cerrar la guía no la anota otra vez en el panel', vistas.join(',') === '204', vistas.join(','));
  }

  // --------------------------- Bienvenida: tema oscuro, Esc, menos movimiento
  await panel('reiniciar', { method: 'POST' });
  vistas.length = 0;
  // Con un logotipo propio del servicio (PNG, sin versión oscura).
  await panel('logo', { method: 'PUT', body: JSON.stringify({ claro: logo, oscuro: null }) });
  const oscuro = await (await nuevoContexto({ colorScheme: 'dark', reducedMotion: 'reduce' })).newPage();
  await oscuro.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  const accesoOscuro = await bloqueNubimio(oscuro, 'mailway-nubimio-acceso');
  comprobar('tema oscuro: el logotipo de Nubimio del acceso pasa a su versión clara',
    Boolean(accesoOscuro && (accesoOscuro.oscuro ? accesoOscuro.logo.color === 'rgb(244, 244, 247)' : accesoOscuro.logo.color === 'rgb(19, 25, 40)')),
    JSON.stringify(accesoOscuro));
  await acceder(oscuro, WEBMAIL);
  await bandejaVisible(oscuro);
  comprobar('tema oscuro: aparece la bienvenida', await esperarTarjeta(oscuro));
  const tema = await oscuro.evaluate(() => {
    const sombra = document.getElementById('mailway-bienvenida').shadowRoot;
    const tarjeta = sombra.querySelector('.tarjeta');
    const placa = sombra.querySelector('.placa');
    const luz = (color) => {
      const [r, g, b] = color.match(/\d+(\.\d+)?/g).map(Number);
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    return {
      oscuro: document.documentElement.classList.contains('dark'),
      fondo: luz(getComputedStyle(tarjeta).backgroundColor),
      placa: placa ? getComputedStyle(placa).backgroundColor : null,
      conImagen: Boolean(placa && placa.querySelector('img')),
      transicion: getComputedStyle(tarjeta).transitionDuration,
    };
  });
  comprobar('tema oscuro: la tarjeta sigue el tema de Bulwark', tema.oscuro && tema.fondo < 0.3, JSON.stringify(tema));
  comprobar('tema oscuro: el logotipo sin versión oscura va sobre una placa clara',
    tema.conImagen && tema.placa === 'rgb(255, 255, 255)', JSON.stringify(tema));
  comprobar('con «reducir movimiento», sin animaciones', tema.transicion.split(',').every((d) => parseFloat(d) === 0), tema.transicion);
  await oscuro.keyboard.press('Escape');
  comprobar('Esc la cierra', await tarjetaDe(oscuro).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false));
  await oscuro.waitForTimeout(800);
  comprobar('y también avisa al panel', vistas.join(',') === '204', vistas.join(','));
  comprobar('Esc no se lo lleva Bulwark (sigue en la bandeja)', /\/mail/.test(oscuro.url()), oscuro.url());

  // ------------------------------------------------- Bienvenida (móvil, ×)
  await panel('reiniciar', { method: 'POST' });
  vistas.length = 0;
  const movil = await (await nuevoContexto(MOVIL)).newPage();
  await movil.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  const accesoMovil = await bloqueNubimio(movil, 'mailway-nubimio-acceso');
  comprobar('móvil: la línea de Nubimio del acceso y «Usar el diseño anterior» caben, sin desplazamiento horizontal',
    Boolean(accesoMovil && accesoMovil.caja.l >= 0 && accesoMovil.caja.r <= accesoMovil.ancho && !accesoMovil.desborda &&
      accesoMovil.enlaces.some((e) => e.texto === 'Usar el diseño anterior' && e.href === DISENO_ANTERIOR)),
    JSON.stringify(accesoMovil));
  await captura(movil, 'bulwark-acceso-movil');
  await acceder(movil, WEBMAIL);
  await bandejaVisible(movil);
  comprobar('móvil: aparece la bienvenida', await esperarTarjeta(movil));
  g = await geometria(movil, []);
  comprobar('móvil: hoja a todo el ancho, encima de la barra inferior de Bulwark',
    Boolean(g.barra) && g.tarjeta.l <= 16 && g.ancho - g.tarjeta.r <= 16 && g.tarjeta.b <= g.barra.t && g.barra.t - g.tarjeta.b <= 20,
    JSON.stringify(g));
  await tarjetaDe(movil).getByRole('button', { name: 'Ver lo básico' }).click();
  await recorrerPasos(movil, ZONAS_MOVIL, 'móvil');
  await tarjetaDe(movil).getByRole('button', { name: 'Cerrar la bienvenida' }).click();
  comprobar('× la cierra', await tarjetaDe(movil).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false));
  await movil.waitForTimeout(800);
  comprobar('y también avisa al panel', vistas.join(',') === '204', vistas.join(','));
  // La guía desde Configuración: en el móvil vuelve por la barra inferior.
  await movil.locator('nav[data-mobile-navigation] a[href$="/settings"]').first().click();
  const bloqueMovil = movil.locator('#mailway-nubimio-ajustes');
  await bloqueMovil.waitFor({ timeout: 15000 }).catch(() => {});
  await bloqueMovil.scrollIntoViewIfNeeded().catch(() => {});
  await bloqueMovil.getByRole('button', { name: 'Guía de la bandeja' }).click().catch(() => {});
  const guiaMovil = await esperarTarjeta(movil);
  g = guiaMovil ? await geometria(movil, []) : { titulo: null };
  comprobar('móvil: «Guía de la bandeja» vuelve a la bandeja por la barra inferior, sin perder la sesión',
    guiaMovil && g.titulo === 'Guía de la bandeja' && (await movil.locator('#password').count()) === 0, `${g.titulo} / ${movil.url()}`);
  if (guiaMovil) {
    await tarjetaDe(movil).getByRole('button', { name: 'Cerrar', exact: true }).click();
    await movil.waitForTimeout(800);
    comprobar('móvil: «Cerrar» cierra la guía sin anotarla', (await tarjetaDe(movil).count()) === 0 && vistas.join(',') === '204', vistas.join(','));
  }
  // «Volver al diseño anterior», desde Configuración: Roundcube en el móvil.
  await movil.locator('nav[data-mobile-navigation] a[href$="/settings"]').first().click();
  await bloqueMovil.waitFor({ timeout: 15000 }).catch(() => {});
  await bloqueMovil.scrollIntoViewIfNeeded().catch(() => {});
  await movil.waitForTimeout(500);
  await captura(movil, 'bulwark-ajustes-movil');
  const vistoMovil = vigilarAnterior(movil.context());
  await bloqueMovil.getByRole('link', { name: 'Volver al diseño anterior' }).click().catch(() => {});
  await movil.waitForURL(/\/anterior\//, { timeout: 15000 }).catch(() => {});
  const entraMovil = await accederAnterior(movil);
  comprobar('móvil: «Volver al diseño anterior» de Configuración lleva a Roundcube, y se accede a su bandeja',
    entraMovil && /\/anterior\/\?_task=mail/.test(movil.url()), movil.url());
  const avisoMovil = await avisoDiseno(movil);
  comprobar('móvil: la bandeja de Roundcube con el aviso, que cabe sin desplazamiento horizontal',
    Boolean(avisoMovil && avisoMovil.visible && avisoMovil.texto === AVISO_DISENO && avisoMovil.cabe && !avisoMovil.desborda),
    JSON.stringify(avisoMovil));
  await movil.waitForTimeout(1500);
  await captura(movil, 'anterior-bandeja-movil');
  await movil.locator('#mailway-diseno-cerrar').click().catch(() => {});
  comprobar('móvil: «Cerrar aviso» lo quita', (await movil.locator('#mailway-diseno').count()) === 0);
  const sinAviso = (await movil.context().cookies()).find((c) => c.name === 'mw_aviso_diseno');
  comprobar('y lo recuerda hasta cerrar el navegador (cookie de sesión bajo /anterior/)',
    Boolean(sinAviso && sinAviso.value === '0' && sinAviso.path === '/anterior/' && sinAviso.expires === -1), JSON.stringify(sinAviso));
  await movil.reload({ waitUntil: 'load' });
  await movil.locator('#messagelist').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('al recargar, el aviso no vuelve', (await movil.locator('#messagelist').count()) === 1 && (await movil.locator('#mailway-diseno').count()) === 0);
  vistoMovil.activo = false;
  comprobar('móvil: todo lo que pide Roundcube está bajo /anterior/ y sin errores', vistoMovil.fuera.length === 0 && vistoMovil.fallidas.length === 0,
    `${vistoMovil.fuera.join(', ')} | ${vistoMovil.fallidas.join(', ')}`);

  // --------------------------------- Acceso desde el webmail de otro cliente
  for (const [donde, opciones] of [['escritorio', {}], ['móvil', MOVIL]]) {
    const ajena = await (await nuevoContexto(opciones)).newPage();
    await acceder(ajena, WEBMAIL_OTRO);
    const aviso = ajena.locator('#mailway-bienvenida .aviso[role="alert"]');
    const sale = await aviso.waitFor({ timeout: 15000 }).then(() => true, () => false);
    await ajena.waitForTimeout(800);
    const texto = sale ? await aviso.innerText() : '';
    comprobar(`${donde}: un buzón de otro cliente ve por qué no accede`,
      /No puedes acceder desde aquí/.test(texto) && /Accede a tu correo desde la dirección de tu empresa/.test(texto), texto);
    comprobar(`${donde}: y se queda en la pantalla de acceso`, /\/login/.test(ajena.url()), ajena.url());
    if (sale) {
      const cajas = await ajena.evaluate(() => {
        const a = document.getElementById('mailway-bienvenida').shadowRoot.querySelector('.aviso').getBoundingClientRect();
        const f = document.querySelector('#password').closest('form').getBoundingClientRect();
        return { aviso: { l: a.left, t: a.top, r: a.right, b: a.bottom }, formulario: { l: f.left, t: f.top, r: f.right, b: f.bottom } };
      });
      comprobar(`${donde}: el aviso no tapa el formulario de acceso`, !solapan(cajas.aviso, cajas.formulario), JSON.stringify(cajas));
      await aviso.getByRole('button', { name: 'Cerrar el aviso' }).click();
      comprobar(`${donde}: × cierra el aviso`, (await aviso.count()) === 0);
    }
  }

  // ------------------------------------------- Diseño anterior (Roundcube)
  const contextoAnterior = await nuevoContexto();
  const vistoAnterior = vigilarAnterior(contextoAnterior);
  const anterior = await contextoAnterior.newPage();
  await anterior.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  await anterior.locator('#mailway-nubimio-acceso').getByRole('link', { name: 'Usar el diseño anterior' }).click().catch(() => {});
  await anterior.waitForURL(/\/anterior\//, { timeout: 15000 }).catch(() => {});
  await anterior.locator('#rcmloginuser').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('«Usar el diseño anterior» lleva, en la misma pestaña, al acceso de Roundcube en /anterior/',
    new URL(anterior.url()).pathname === '/anterior/' && (await anterior.locator('#rcmloginuser').count()) === 1 &&
      contextoAnterior.pages().length === 1, anterior.url());
  const eleccion = (await contextoAnterior.cookies()).find((c) => c.name === 'mw_diseno');
  comprobar('y lo recuerda un año (cookie mw_diseno de todo el webmail: Secure, HttpOnly, Lax)',
    Boolean(eleccion && eleccion.value === 'anterior' && eleccion.path === '/' && eleccion.secure && eleccion.httpOnly &&
      eleccion.sameSite === 'Lax' && eleccion.expires * 1000 > Date.now() + 364 * 24 * 3600 * 1000), JSON.stringify(eleccion));
  let avisoAnterior = await avisoDiseno(anterior);
  comprobar('acceso de Roundcube: el aviso, con «cambiar ahora al nuevo» (a /_mailway/nuevo-diseno) y «Cerrar aviso»',
    Boolean(avisoAnterior && avisoAnterior.visible && avisoAnterior.rol === 'note' && avisoAnterior.texto === AVISO_DISENO &&
      avisoAnterior.enlace && avisoAnterior.enlace.texto === 'cambiar ahora al nuevo' && avisoAnterior.enlace.ruta === '/_mailway/nuevo-diseno' &&
      avisoAnterior.cerrar === 'Cerrar aviso'), JSON.stringify(avisoAnterior));
  await captura(anterior, 'anterior-acceso-escritorio');
  const entraAnterior = await accederAnterior(anterior);
  comprobar('acceso con el buzón: la bandeja de Roundcube en /anterior/?_task=mail, con su mensaje',
    entraAnterior && /\/anterior\/\?_task=mail/.test(anterior.url()), anterior.url());
  avisoAnterior = await avisoDiseno(anterior);
  comprobar('la bandeja también lleva el aviso, sin desplazamiento horizontal',
    Boolean(avisoAnterior && avisoAnterior.visible && avisoAnterior.texto === AVISO_DISENO && avisoAnterior.cabe && !avisoAnterior.desborda),
    JSON.stringify(avisoAnterior));
  await anterior.waitForTimeout(1500);
  await captura(anterior, 'anterior-bandeja-escritorio');
  await anterior.goto(`${WEBMAIL}/`, { waitUntil: 'load' });
  await anterior.locator('#messagelist').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('con la cookie, la raíz del webmail lleva al diseño anterior, con la sesión de Roundcube abierta',
    /\/anterior\//.test(anterior.url()) && (await anterior.locator('#messagelist').count()) === 1, anterior.url());
  vistoAnterior.activo = false;
  comprobar('todo lo que pide Roundcube está bajo /anterior/', vistoAnterior.fuera.length === 0, vistoAnterior.fuera.join(', '));
  comprobar('y nada responde con error', vistoAnterior.fallidas.length === 0, vistoAnterior.fallidas.join(', '));
  await anterior.locator('#mailway-diseno a').click().catch(() => {});
  await anterior.waitForURL(/\/es\/login$/, { timeout: 20000 }).catch(() => {});
  comprobar('«cambiar ahora al nuevo» vuelve a Bulwark y olvida la elección',
    /\/es\/login$/.test(anterior.url()) && !(await contextoAnterior.cookies()).some((c) => c.name === 'mw_diseno'), anterior.url());
  await anterior.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  comprobar('y la raíz vuelve a ser Bulwark', /\/es\/login$/.test(anterior.url()), anterior.url());
  await contextoAnterior.close();

  // Con el diseño anterior retirado (MAILWAY_DISENO_ANTERIOR=0), Bulwark no lo ofrece.
  const contextoRetirado = await nuevoContexto();
  const retirado = await contextoRetirado.newPage();
  await retirado.goto(`${RETIRADO}/`, { waitUntil: 'networkidle' });
  const accesoRetirado = await bloqueNubimio(retirado, 'mailway-nubimio-acceso');
  comprobar('retirado: el acceso no ofrece el diseño anterior',
    Boolean(accesoRetirado && accesoRetirado.texto === 'Correo gestionado por' && accesoRetirado.enlaces.length === 1), JSON.stringify(accesoRetirado));
  await acceder(retirado, RETIRADO);
  await bandejaVisible(retirado);
  await retirado.locator('[data-tour="nav-settings"]').first().click();
  const ajustesRetirado = await bloqueNubimio(retirado, 'mailway-nubimio-ajustes');
  comprobar('retirado: Configuración tampoco', Boolean(ajustesRetirado && ajustesRetirado.texto === 'Guía de la bandeja Soporte'),
    JSON.stringify(ajustesRetirado && ajustesRetirado.texto));
  await retirado.goto(`${RETIRADO}/anterior/`, { waitUntil: 'networkidle' });
  comprobar('retirado: /anterior/ lleva al correo web nuevo', /^\/es(\/|$)/.test(new URL(retirado.url()).pathname), retirado.url());
  await contextoRetirado.close();

  // ------------------------------------------------- Idioma por defecto
  // Bulwark usa el inglés si el navegador no pide ninguno de sus idiomas; la
  // pasarela añade el español como última preferencia.
  for (const [idioma, esperado, recordar] of [['fi-FI', 'es', 'Recordarme'], ['fr-FR', 'fr', 'Se souvenir de moi'], ['en-US', 'en', 'Remember me']]) {
    const contextoIdioma = await nuevoContexto({ locale: idioma });
    const p = await contextoIdioma.newPage();
    await p.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
    await p.locator('#password').waitFor({ timeout: 15000 }).catch(() => {});
    const casilla = await p.locator('label', { hasText: recordar }).count();
    const lang = await p.evaluate(() => document.documentElement.lang);
    comprobar(`navegador en ${idioma}: acceso en «${esperado}»${esperado === 'es' ? ' (Bulwark no tiene ese idioma)' : ''}`,
      new URL(p.url()).pathname === `/${esperado}/login` && lang === esperado && casilla === 1, `${p.url()} lang=${lang} «${recordar}» ${casilla}`);
    await contextoIdioma.close();
  }

  // -------------------------------------------------------- Inactividad
  // Con el reloj de Playwright: el tiempo pasa sin esperarlo, como un equipo
  // que se suspende y vuelve. Sin «Recordarme», dos pestañas con su propio
  // acceso: la actividad en una mantiene viva la otra.
  const inactivo = await nuevoContexto();
  await inactivo.clock.install();
  const [primera, segunda] = [await inactivo.newPage(), await inactivo.newPage()];
  for (const p of [primera, segunda]) {
    await acceder(p, WEBMAIL);
    await bandejaVisible(p);
  }
  const marca401Inactividad = motor.filter((m) => m.estado === 401).length;
  await sinCargasPendientes(primera, segunda);
  await inactivo.clock.fastForward('20:00');
  await segunda.mouse.move(300, 300);
  await segunda.mouse.move(320, 340);
  await sinCargasPendientes(primera, segunda);
  await inactivo.clock.fastForward('20:00');
  await primera.waitForTimeout(1500);
  comprobar('inactividad: 40 minutos sin tocar una pestaña, con actividad en la otra hace 20, la sesión sigue',
    /\/mail/.test(primera.url()) && /\/mail/.test(segunda.url()), `${primera.url()} | ${segunda.url()}`);
  await sinCargasPendientes(primera, segunda);
  await inactivo.clock.fastForward('31:00');
  const [avisoPrimera, avisoSegunda] = await Promise.all([avisoEnAcceso(primera, 20000), avisoEnAcceso(segunda, 20000)]);
  comprobar('inactividad: tras 30 minutos sin actividad en ninguna pestaña, las dos vuelven al acceso con el aviso',
    avisoPrimera === `Acceso al correo Se ha cerrado la sesión ${AVISO_INACTIVIDAD}` && avisoSegunda === avisoPrimera &&
      /\/es\/login/.test(primera.url()) && /\/es\/login/.test(segunda.url()),
    `${avisoPrimera} / ${avisoSegunda} / ${primera.url()} | ${segunda.url()}`);
  const restos = await restosDeSesion(primera);
  comprobar('inactividad: sin restos de la sesión en el navegador', restos.length === 0, restos.join(', '));
  comprobar('inactividad: ningún 401 del motor', motor.filter((m) => m.estado === 401).length === marca401Inactividad);
  await primera.reload({ waitUntil: 'load' });
  await primera.locator('#password').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('inactividad: el aviso sale una sola vez', (await avisoEnAcceso(primera, 2000)) === null);
  await inactivo.close();

  const recordado = await nuevoContexto();
  await recordado.clock.install();
  const conRecordarme = await recordado.newPage();
  await acceder(conRecordarme, WEBMAIL, { recordar: true });
  await bandejaVisible(conRecordarme);
  await sinCargasPendientes(conRecordarme);
  await recordado.clock.fastForward('45:00');
  await conRecordarme.waitForTimeout(2000);
  comprobar('inactividad: con «Recordarme», la sesión no caduca', /\/mail/.test(conRecordarme.url()) && (await avisoEnAcceso(conRecordarme, 500)) === null,
    conRecordarme.url());
  await recordado.close();

  // ------------------------------------- Contraseña cambiada con pestañas abiertas
  // Bulwark 1.17 reintentaba sin fin con la contraseña vieja (cientos de 401
  // desde la IP del usuario). Dos navegadores: el de antes, sin «Recordarme»,
  // y otro con «Recordarme» y dos pestañas.
  for (const p of [oscuro, movil]) await p.context().close();
  const cambio = await nuevoContexto();
  const [unaPestana, otraPestana] = [await cambio.newPage(), await cambio.newPage()];
  await acceder(unaPestana, WEBMAIL, { recordar: true });
  await bandejaVisible(unaPestana);
  await otraPestana.goto(`${WEBMAIL}/`, { waitUntil: 'load' });
  comprobar('con «Recordarme», otra pestaña abre la bandeja sin volver a acceder', await bandejaVisible(otraPestana), otraPestana.url());
  // La primera pestaña del ensayo sigue en la bandeja desde la guía.
  if (!/\/mail/.test(pagina.url()) || (await pagina.locator('#password').count())) await acceder(pagina, WEBMAIL);
  await bandejaVisible(pagina);

  const nueva = `Nueva-${Date.now()}`;
  const hash = execFileSync('openssl', ['passwd', '-6', nueva], { encoding: 'utf8' }).trim();
  const t0 = Date.now();
  const r = await jmapAdmin([['x:Account/set', { update: { [process.env.MWB_CUENTA_ID]: { 'credentials/0/secret': hash } } }, 'a']]);
  comprobar('el panel cambia la contraseña del buzón con tres pestañas abiertas', Boolean(r.methodResponses?.[0]?.[1]?.updated), JSON.stringify(r).slice(0, 200));
  claveActual = nueva;
  const avisos = await Promise.all([pagina, unaPestana, otraPestana].map((p) => avisoEnAcceso(p, 240000)));
  const cierre = Math.round((Date.now() - t0) / 1000);
  comprobar(`las tres pestañas vuelven al acceso con el aviso de Roundcube (en ${cierre} s)`,
    avisos.every((a) => a === `Acceso al correo Se ha cerrado la sesión ${AVISO_CLAVE}`) &&
      [pagina, unaPestana, otraPestana].every((p) => /\/es\/login/.test(p.url())),
    `${avisos.join(' / ')} / ${[pagina, unaPestana, otraPestana].map((p) => p.url()).join(' | ')}`);
  await pagina.waitForTimeout(PESTANA_MS);
  const rechazos = motor.filter((m) => m.t >= t0 && m.estado === 401);
  const porNavegador = [contexto, cambio].map((c) => rechazos.filter((m) => m.contexto === c).length);
  console.log(`info - 401 del motor tras el cambio: ${porNavegador.join(' y ')} (sin y con «Recordarme»); instantes (s): ` +
    `${rechazos.map((m) => Math.round((m.t - t0) / 1000)).join(' ')}; ${rechazos.map((m) => m.ruta).join(', ')}`);
  comprobar(`como mucho dos 401 del motor por navegador, ninguno más en ${PESTANA_MS / 1000} s`,
    porNavegador.every((n) => n >= 1 && n <= 2) && rechazos.length === porNavegador.reduce((a, b) => a + b, 0), porNavegador.join(' y '));
  const restosCambio = await restosDeSesion(unaPestana);
  comprobar('sin restos de la sesión en el navegador', restosCambio.length === 0, restosCambio.join(', '));
  const sesionesRecordadas = (await cambio.cookies()).filter((c) => /^jmap_session/.test(c.name));
  comprobar('las cookies de «Recordarme» se borran', sesionesRecordadas.length === 0, sesionesRecordadas.map((c) => c.name).join(', '));
  await unaPestana.reload({ waitUntil: 'load' });
  await unaPestana.waitForTimeout(3000);
  comprobar('al recargar, la sesión recordada no vuelve (sigue en el acceso, sin más 401)',
    /\/es\/login/.test(unaPestana.url()) && motor.filter((m) => m.t >= t0 && m.estado === 401).length === rechazos.length, unaPestana.url());
  await acceder(unaPestana, WEBMAIL);
  comprobar('con la contraseña nueva se vuelve a acceder (la IP del usuario no queda bloqueada)', await bandejaVisible(unaPestana), unaPestana.url());

  comprobar('ninguna violación de la CSP', csp.length === 0, csp.join(' | '));
  comprobar('ningún error de JavaScript en las páginas ni de la bienvenida en la consola', errores.length === 0, errores.join(' | '));
  if (hidratacion.length > 0) {
    const paginas = [...new Set(hidratacion.map((t) => t.replace(/^.* \(en /, '').replace(/\)$/, '')))];
    console.log(`info - React rehízo la página de Bulwark por no coincidir con la del servidor (#418, suyo con el ` +
      `navegador lento; ${hidratacion.length} en total): ${paginas.join(', ')}`);
  }
  comprobar('ninguna petición del navegador a terceros', ajenos.size === 0, [...ajenos].join(', '));

  await navegador.close();
  process.exit(fallos > 0 ? 1 : 0);
})().catch((err) => {
  console.log(`FALLO - el navegador no pudo completar la prueba: ${err.message.split('\n')[0]}`);
  process.exit(1);
});
