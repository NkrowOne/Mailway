// Parte del ensayo de Bulwark (deploy/bulwark/prueba.sh) con un Chromium real
// (Playwright): acceso en la pantalla del cliente, bandeja de entrada por JMAP
// directo al motor (CORS y CSP de verdad), «Mi buzón» en el menú «Apps»,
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
// llegue ningún 401 más. Roundcube (en /roundcube/): desde «Usar Roundcube»
// del acceso y de Configuración (escritorio y móvil), su «Usar Bulwark», la
// bandeja, la raíz que lo recuerda y, con Roundcube retirado, ningún enlace a
// él. Varias cuentas: «Agregar cuenta» en el selector de cuentas (escritorio
// y móvil), la barra y Configuración, sin la copia de la lista de cuentas;
// añadir una segunda, cambiar de una a otra y cerrarlas todas, sin ninguna
// contraseña guardada en el navegador; y el aviso de las notificaciones en segundo plano, en una frase. Lo que trae de Roundcube:
// «Recordarme durante 7 días», «Usar llave de acceso» (la ida a «Mi buzón» y
// la vuelta con el código del doble del panel), el nombre y el correo junto
// al avatar, «Correo» para regresar desde el calendario, «Ofrecido por» al
// pie de las carpetas, «Insertar imagen» en el mensaje, «Llaves de acceso» en
// Configuración y el modo oscuro más claro (tema.css). Y el acceso único de
// la dirección general: cada buzón llega a su correo web, Bulwark o Roundcube,
// en escritorio y en el móvil.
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
//   MWB_BUZON_ROUNDCUBE, MWB_CLAVE_ROUNDCUBE, MWB_ASUNTO_ROUNDCUBE
//                           buzón con el que se accede a Roundcube (y la
//                           segunda cuenta), su contraseña y el asunto del
//                           mensaje de su bandeja
//   MWB_CAPTURAS            carpeta para las capturas (opcional)
//
// Salida como la del ensayo: «ok - …», «FALLO - …» e «info - …»; código 1 si
// alguna comprobación falla.

'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const { chromium } = require(process.env.MWB_PLAYWRIGHT || 'playwright');

const PUERTO = process.env.MWB_PUERTO_TRAEFIK;
// La pantalla de acceso: /login desde Bulwark 1.21.2 (su imagen ya no lleva
// el idioma en la dirección) y /<idioma>/login antes.
const ACCESO_RE = /\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?login$/;
const EN_ACCESO_RE = /\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?login(?:[?#]|$)/;
const WEBMAIL = 'https://webmail.cliente.test';
const WEBMAIL_OTRO = 'https://webmail.otro.test';
// Una pasarela con Roundcube retirado (MAILWAY_DISENO_ANTERIOR=0).
const RETIRADO = 'https://correo.retirado.test';
// La dirección general, con el acceso único de todos los clientes.
const WEBMAIL_UNICO = 'https://webmail.mwb.test';
const PANEL = `http://127.0.0.1:${process.env.MWB_PUERTO_PANEL}`;
const PROPIOS = new Set(['webmail.cliente.test', 'webmail.otro.test', 'mail.mwb.test', 'correo.retirado.test', 'webmail.mwb.test']);
const PESTANA_MS = Math.max(20, Number(process.env.MWB_PESTANA_SEGUNDOS || 0)) * 1000;
const MI_BUZON = 'https://panel.cliente.test/mi-buzon';
const AVISO_CLAVE = 'Tu contraseña ya no es válida, posiblemente porque ha cambiado, y la sesión se ha cerrado. Vuelve a acceder.';
const AVISO_INACTIVIDAD = 'Tu sesión ha caducado por inactividad. Vuelve a acceder.';
const MOVIL = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const USAR_ROUNDCUBE = '/_mailway/usar-roundcube';
const USAR_BULWARK = '/_mailway/usar-bulwark';
// El aviso de Bulwark para activar las notificaciones en segundo plano, en una frase.
const AVISO_PUSH = 'Recibe un aviso cuando llegue correo nuevo, aunque tengas el correo cerrado.';

// Mountain View, el diseño de partida en escritorio (la política de Mailway):
// en vez de la barra lateral de navegación, una barra superior con
// «Configuración» (la rueda) y el menú «Apps» (calendario, contactos y «Mi buzón»).
const BARRA_SUPERIOR = 'header[data-mv-topbar]';
const MENU_APPS = `${BARRA_SUPERIOR} button[aria-haspopup="menu"]:has(> svg.tabler-icon-grid-dots)`;
const AJUSTES_ARRIBA = `${BARRA_SUPERIOR} a[href$="/settings"]`;
// Configuración en escritorio, con un diseño u otro.
const AJUSTES_ESCRITORIO = `[data-tour="nav-settings"], ${AJUSTES_ARRIBA}`;

// Lo que debe resaltar cada paso de la bienvenida: grupos de selectores (de
// cada grupo, el primero que se vea; el paso resalta la unión de todos).
const PASOS = ['Escribe un mensaje', 'Busca en tu correo', 'Organiza tus mensajes', 'Calendario y contactos', 'Atajos de teclado', 'Personaliza tu correo'];
// En el móvil no hay teclado: sin el paso de los atajos.
const PASOS_MOVIL = PASOS.filter((p) => p !== 'Atajos de teclado');
const ZONAS_ESCRITORIO = [
  [['[data-tour="compose-button"]']],
  [['[data-tour="search-input"]']],
  [['[data-tour="sidebar"]']],
  [['nav[data-mv-side-rail] button:first-of-type'], ['nav[data-mv-side-rail] button:last-of-type']],
  [[`${BARRA_SUPERIOR} button:has(> svg.tabler-icon-keyboard)`]],
  [[AJUSTES_ARRIBA]],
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
 * y las rutas fuera de /roundcube/ (salvo las de la pasarela para pasar de
 * uno a otro). Para mirar Roundcube desde que se entra en él.
 */
function vigilarRoundcube(contexto) {
  const visto = { fallidas: [], fuera: [], activo: true };
  const enRoundcube = (ruta) => /^\/roundcube\//.test(ruta);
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
    if (!enRoundcube(url.pathname) && !enRoundcube(desde)) return;
    const ruta = `${url.pathname}${url.search}`;
    if (r.status() >= 400) visto.fallidas.push(`${r.status()} ${ruta}`);
    if (!enRoundcube(url.pathname)) visto.fuera.push(ruta);
  });
  return visto;
}

/**
 * «Usar Bulwark» de Roundcube dentro de `contenedor` (su acceso o el pie de
 * las carpetas): texto, ruta, destino y si se ve y cabe en la pantalla.
 */
function usarBulwark(pagina, contenedor) {
  return pagina.evaluate((contenedor) => {
    const enlaces = [...document.querySelectorAll(`${contenedor} a`)].filter((a) => new URL(a.href).pathname.startsWith('/_mailway/'));
    if (enlaces.length !== 1) return enlaces.length ? { varios: enlaces.length } : null;
    const enlace = enlaces[0];
    const r = enlace.getBoundingClientRect();
    return {
      texto: enlace.textContent.replace(/\s+/g, ' ').trim(),
      ruta: new URL(enlace.href).pathname,
      destino: enlace.getAttribute('target'),
      visible: r.width > 0 && r.height > 0,
      cabe: r.left >= 0 && r.right <= innerWidth + 0.5,
      desborda: document.documentElement.scrollWidth > innerWidth,
    };
  }, contenedor);
}

/**
 * Accede a Roundcube con su buzón y espera su bandeja. Su guía de la bandeja,
 * si sale (la primera vez), se cierra con Esc: es de Roundcube y aquí estorba.
 */
async function accederRoundcube(pagina) {
  await pagina.locator('#rcmloginuser').waitFor({ timeout: 15000 });
  await pagina.fill('#rcmloginuser', process.env.MWB_BUZON_ROUNDCUBE);
  await pagina.fill('#rcmloginpwd', process.env.MWB_CLAVE_ROUNDCUBE);
  await pagina.click('#rcmloginsubmit');
  await pagina.waitForURL(/\/roundcube\/\?_task=mail/, { timeout: 30000 }).catch(() => {});
  const entra = await pagina.getByText(process.env.MWB_ASUNTO_ROUNDCUBE).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  if (await pagina.locator('#mailway-guia').waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await pagina.keyboard.press('Escape');
    await pagina.locator('#mailway-guia').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }
  return entra;
}

/**
 * Abre el selector de cuentas que se ve entero (en el móvil, el de la
 * cabecera) y dice qué ofrece: las cuentas, las opciones a la vista, si
 * «Agregar cuenta» sigue en la página (oculto) o se ve, y si queda alguna raya
 * suelta donde estaba. En Mountain View la cuenta activa va en una tarjeta
 * (`actual`) y la lista solo trae las demás.
 */
async function selectorDeCuentas(pagina) {
  const i = await pagina.evaluate(() => [...document.querySelectorAll('[data-testid="account-switcher"]')].findIndex((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  }));
  if (i < 0) return null;
  await pagina.locator('[data-testid="account-switcher"]').nth(i).click();
  if (!(await pagina.locator('[role="menu"]').first().waitFor({ timeout: 5000 }).then(() => true, () => false))) return null;
  await pagina.waitForTimeout(400);
  return pagina.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    const seVe = (n) => {
      const r = n.getBoundingClientRect();
      const e = getComputedStyle(n);
      return r.width > 0 && r.height > 0 && e.display !== 'none' && e.visibility !== 'hidden';
    };
    const agregar = [...menu.querySelectorAll('[data-testid="add-account"]')];
    const caja = menu.getBoundingClientRect();
    const tarjeta = menu.querySelector('[data-mv-account-current]');
    const correo = tarjeta && [...tarjeta.querySelectorAll('p')].map((n) => n.textContent.trim()).find((t) => /^[^\s@]+@[^\s@]+$/.test(t));
    return {
      cuentas: [...menu.querySelectorAll('[data-testid="account-option"]')].map((b) => b.getAttribute('data-account-email')),
      actual: correo || null,
      agregarVisible: agregar.filter(seVe).length,
      opciones: [...menu.querySelectorAll('[role="menuitem"]')].filter(seVe).map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
      cabe: caja.left >= 0 && caja.right <= innerWidth + 0.5 && document.documentElement.scrollWidth <= innerWidth,
    };
  });
}

/** Las cuentas del selector: la activa de Mountain View (si la hay) y las de la lista, en orden. */
const cuentasDelSelector = (s) => [...(s.actual ? [s.actual] : []), ...s.cuentas].sort();
/** Cerrar la sesión de la única cuenta: «Cerrar sesión» en Mountain View, «Cerrar sesión de <cuenta>» en el diseño de Bulwark. */
const cierraLaSesion = (s, correo) => s.opciones.includes('Cerrar sesión') || s.opciones.includes(`Cerrar sesión de ${correo}`);
// La cuenta con la que se abre Bulwark: «Abrir esta cuenta al iniciar» en la
// 1.22 («Establecer como predeterminada» en la 1.17).
const PREDETERMINADA = 'Abrir esta cuenta al iniciar';

/** «Cuentas conectadas» (Configuración → Cuenta): sus filas y los botones a la vista. */
async function cuentasEnAjustes(pagina) {
  const sale = await pagina.locator('[data-settings-section="browser"] [draggable]').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
  if (!sale) return null;
  await pagina.waitForTimeout(500);
  return pagina.evaluate(() => {
    const seccion = document.querySelector('[data-settings-section="browser"]');
    const seVe = (n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(n).display !== 'none';
    };
    const mas = [...seccion.querySelectorAll('button')].filter((b) => b.querySelector(':scope > svg.tabler-icon-plus'));
    return {
      filas: seccion.querySelectorAll('[draggable]').length,
      masVisible: mas.filter(seVe).length,
      botones: [...seccion.querySelectorAll('button')].filter(seVe)
        .map((b) => b.textContent.replace(/\s+/g, ' ').trim() || b.getAttribute('aria-label') || b.title),
    };
  });
}

/** Abre Configuración y una de sus pestañas por su nombre. */
async function abrirAjustes(pagina, pestana) {
  await pagina.locator(AJUSTES_ESCRITORIO).first().click();
  await pagina.getByRole('button', { name: pestana, exact: true }).first().click();
}

/**
 * Los logotipos de marca de la pantalla de acceso, con lo que ocupan: Bulwark
 * solo les pone un máximo, así que una imagen sin tamaño propio (un SVG sin
 * width ni height) se queda en 0×0.
 */
async function logosAcceso(pagina) {
  return pagina.evaluate(() => [...document.images].filter((i) => /\/branding\//.test(i.getAttribute('src') || '')).map((i) => {
    const r = i.getBoundingClientRect();
    return `${i.getAttribute('src')} ${Math.round(r.width)}×${Math.round(r.height)}`;
  }));
}

/**
 * Ya en Configuración, su página «Acerca de» (la última de la lista desde
 * Bulwark 1.21; en la 1.17 la tarjeta iba al pie de la barra lateral), donde
 * el script pone el bloque de Nubimio.
 */
async function abrirAcercaDe(pagina) {
  await pagina.getByRole('button', { name: 'Acerca de', exact: true })
    .or(pagina.getByRole('link', { name: 'Acerca de', exact: true })).first().click().catch(() => {});
  await pagina.locator('[data-testid="settings-about"]').first().waitFor({ timeout: 15000 }).catch(() => {});
}

async function acceder(pagina, webmail, opciones = {}) {
  await pagina.goto(`${webmail}/`, { waitUntil: 'networkidle' });
  await pagina.fill('#username', opciones.buzon || process.env.MWB_BUZON);
  await pagina.fill('#password', opciones.clave || claveActual);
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
 * de 120 s y Bulwark lo da por fallido. Hacen falta dos lecturas seguidas sin
 * ninguno, a medio segundo: lo que Bulwark pide con un pequeño retraso (en la
 * 1.22, el editor de mensajes tras mover el ratón) también tiene que haber
 * empezado y terminado.
 */
async function sinCargasPendientes(...paginas) {
  for (const pagina of paginas) {
    let quietas = 0;
    for (let i = 0; i < 100 && quietas < 2; i++) {
      const cargando = await pagina.evaluate(() => document.querySelectorAll('script[data-webpack]').length);
      quietas = cargando === 0 ? quietas + 1 : 0;
      if (quietas < 2) await new Promise((r) => setTimeout(r, cargando === 0 ? 500 : 200));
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

/** Cierra la guía si sale (la primera vez de cada buzón): atenúa la página y no deja pulsar lo de debajo. */
async function cerrarGuia(pagina) {
  if (!(await tarjetaDe(pagina).and(pagina.locator('.abierta')).waitFor({ timeout: 5000 }).then(() => true, () => false))) return;
  await tarjetaDe(pagina).locator('.cerrar').click();
  await tarjetaDe(pagina).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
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
      texto: sombra.querySelector('#mw-texto').textContent,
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

/** Recorre los pasos con «Siguiente» comprobando qué resalta cada uno (y, si se dan, qué dice). */
async function recorrerPasos(pagina, zonas, donde, textos = [], pasos = PASOS) {
  const problemas = [];
  for (let i = 0; i < pasos.length; i++) {
    await pagina.waitForTimeout(450);
    const g = await geometria(pagina, zonas[i]);
    if (g.titulo !== pasos[i]) problemas.push(`paso ${i + 1}: «${g.titulo}» en vez de «${pasos[i]}»`);
    if (textos[i] && !textos[i].test(g.texto)) problemas.push(`paso ${i + 1}: dice «${g.texto}»`);
    if (!g.zona) problemas.push(`paso ${i + 1}: no se ve ${g.falta}`);
    else if (!g.foco || !envuelve(g.foco, g.zona, g.ancho, g.alto)) problemas.push(`paso ${i + 1}: el anillo ${JSON.stringify(g.foco)} no rodea ${JSON.stringify(g.zona)}`);
    else if (solapan(g.tarjeta, g.zona)) problemas.push(`paso ${i + 1}: la tarjeta tapa lo que resalta`);
    if (g.barra && g.tarjeta.b > g.barra.t) problemas.push(`paso ${i + 1}: la tarjeta tapa la barra inferior`);
    if (g.tarjeta.l < 0 || g.tarjeta.r > g.ancho || g.tarjeta.t < 0 || g.tarjeta.b > g.alto) problemas.push(`paso ${i + 1}: la tarjeta se sale de la pantalla`);
    if (i < pasos.length - 1) await tarjetaDe(pagina).getByRole('button', { name: 'Siguiente', exact: true }).click();
  }
  comprobar(`${donde}: cada paso resalta lo suyo, sin taparlo y sin salirse de la pantalla`, problemas.length === 0, problemas.join('; '));
}

(async () => {
  await panel('reiniciar', { method: 'POST' });
  // Los nombres de la prueba van a Traefik en 127.0.0.1, sin proxy: el
  // navegador conserva el nombre (SNI, Host y Origin) y solo cambia el destino.
  const argumentos = [
    '--no-proxy-server',
    `--host-resolver-rules=MAP webmail.cliente.test 127.0.0.1:${PUERTO}, MAP webmail.otro.test 127.0.0.1:${PUERTO}, ` +
      `MAP mail.mwb.test 127.0.0.1:${PUERTO}, MAP correo.retirado.test 127.0.0.1:${PUERTO}, MAP webmail.mwb.test 127.0.0.1:${PUERTO}`,
  ];
  const navegador = await chromium.launch({ args: argumentos });
  const ajenos = new Set();
  const csp = [];
  const errores = [];
  const hidratacion = [];
  const motor = [];
  const vistas = [];
  // La CA del ensayo no está en el almacén del navegador.
  const nuevoContexto = async (opciones, en = navegador) => {
    const c = await en.newContext({ ignoreHTTPSErrors: true, locale: 'es-ES', ...opciones });
    c.on('request', (r) => {
      const host = new URL(r.url()).hostname;
      if (!PROPIOS.has(host)) ajenos.add(host);
    });
    c.on('page', (p) => {
      p.on('console', (m) => {
        if (/Content Security Policy|Refused to (connect|load|frame|execute|apply)/i.test(m.text())) csp.push(m.text().slice(0, 200));
        // El 401 de la contraseña mala del acceso único es lo que se prueba: el navegador lo apunta como error.
        if (/\/_mailway\/acceso$/.test(m.location().url) && / 401 /.test(m.text())) return;
        if (m.type() === 'error' && /_mailway|bienvenida/i.test(`${m.text()} ${m.location().url}`)) errores.push(m.text().slice(0, 200));
      });
      // React #418 es de Bulwark (visto en la 1.17.2): con el navegador lento, su pantalla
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
  const idiomaAcceso = await pagina.evaluate(() => document.documentElement.lang);
  comprobar('el navegador llega a la pantalla de acceso en español', ACCESO_RE.test(pagina.url()) && idiomaAcceso === 'es',
    `${pagina.url()} lang=${idiomaAcceso}`);
  // «Iniciar sesión - <nombre>» en la 1.22; en la 1.17, solo el nombre.
  comprobar('con el nombre del cliente en el título', /(?:^| - )Correo de Cliente$/.test(await pagina.title()), await pagina.title());
  const logoCliente = await logosAcceso(pagina);
  comprobar('acceso: el logotipo del cliente a la vista (64×64)',
    logoCliente.join() === '/branding/clientes/cliente/logo.svg 64×64', logoCliente.join(', '));
  const acceso = await bloqueNubimio(pagina, 'mailway-nubimio-acceso');
  const formulario = await pagina.locator('#password').evaluate((n) => n.closest('form').getBoundingClientRect().bottom);
  comprobar('acceso: «Ofrecido por» y el logotipo de Nubimio, bajo el formulario; debajo, «Usar Roundcube»',
    Boolean(acceso && acceso.texto === 'Ofrecido por Usar Roundcube' && acceso.logo && acceso.logo.etiqueta === 'Nubimio' &&
      acceso.logo.color === 'rgb(19, 25, 40)' && acceso.logo.alto === 11 && acceso.caja.t > formulario),
    JSON.stringify(acceso));
  comprobar('acceso: enlaza con nubimio.com en otra pestaña, sin opener, y con Roundcube en la misma',
    Boolean(acceso && acceso.enlaces.length === 2 && acceso.enlaces[0].href === 'https://www.nubimio.com' &&
      acceso.enlaces[0].nueva === 'noopener noreferrer' && acceso.enlaces[1].texto === 'Usar Roundcube' &&
      acceso.enlaces[1].href === USAR_ROUNDCUBE && acceso.enlaces[1].nueva === null), JSON.stringify(acceso && acceso.enlaces));
  const lineasAcceso = await pagina.evaluate(() => {
    const [nubimio, roundcube] = document.getElementById('mailway-nubimio-acceso').shadowRoot.querySelectorAll('a');
    const [a, b] = [nubimio.getBoundingClientRect(), roundcube.getBoundingClientRect()];
    return { debajo: b.top >= a.bottom, centrados: Math.abs((a.left + a.right) / 2 - (b.left + b.right) / 2) <= 1, letra: getComputedStyle(roundcube).fontSize };
  });
  comprobar('acceso: «Usar Roundcube», pequeño y centrado bajo la línea de Nubimio',
    lineasAcceso.debajo && lineasAcceso.centrados && lineasAcceso.letra === '12px', JSON.stringify(lineasAcceso));
  await captura(pagina, 'bulwark-acceso-escritorio');

  const recordarme = pagina.locator('label', { hasText: 'Recordarme' }).locator('input[type="checkbox"]');
  comprobar('«Recordarme» a la vista y sin marcar (la sesión acaba al cerrar el navegador)',
    (await recordarme.count()) === 1 && !(await recordarme.isChecked()));
  const rotuloRecordar = (await pagina.locator('form label', { hasText: 'Recordarme' }).first().innerText()).trim();
  comprobar('y dice cuánto: «Recordarme durante 7 días» (lo que deja la política)', rotuloRecordar === 'Recordarme durante 7 días', rotuloRecordar);
  const marcador = await pagina.locator('#password').getAttribute('placeholder');
  comprobar('el campo de la contraseña habla de tú: «Escribe tu contraseña»', marcador === 'Escribe tu contraseña', String(marcador));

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
    return [e.externalContentPolicy, e.replyIdentityMatch, e.senderFavicons, e.signaturePosition, e.sendDelaySeconds, e.interfaceLayout]
      .map(String).join(' ');
  });
  comprobar('la política llega al navegador: contenido remoto a petición, respuestas con las identidades propias, ' +
    'sin favicons, firma encima de la cita, 10 s para deshacer el envío y Mountain View de partida',
    ajustesBulwark === 'ask exact false above_quote 10 mountain-view', ajustesBulwark);
  const diseno = await pagina.evaluate(([barra]) => {
    const seVe = (n) => Boolean(n && n.getBoundingClientRect().width > 0);
    return { barra: seVe(document.querySelector(barra)), lateral: seVe(document.querySelector('[data-tour="nav-settings"]')) };
  }, [BARRA_SUPERIOR]);
  comprobar('escritorio: Mountain View, con la barra superior y sin la barra lateral de navegación',
    diseno.barra && !diseno.lateral, JSON.stringify(diseno));

  // ------------------------------------------------ Bienvenida (escritorio)
  comprobar('aparece la bienvenida de Mailway', await esperarTarjeta(pagina));
  let g = await geometria(pagina, []);
  comprobar('en el centro, con la página atenuada', Math.abs(g.ancho - g.tarjeta.r - g.tarjeta.l) <= 2 && Math.abs(g.alto - g.tarjeta.b - g.tarjeta.t) <= 2 &&
    (await pagina.locator('#mailway-bienvenida .velo.activo').count()) === 1, JSON.stringify(g.tarjeta));
  comprobar('con su título', g.titulo === 'Hemos renovado tu correo web', g.titulo);
  const servicio = await tarjetaDe(pagina).locator('.marca .servicio').evaluate((n) => ({
    texto: n.textContent,
    letra: getComputedStyle(n).fontFamily,
    cargada: document.fonts.check('650 19px "Figtree Mailway"'),
    simbolo: Math.round(n.querySelector('svg').getBoundingClientRect().width),
  })).catch(() => null);
  comprobar('sin logotipo propio, «Mailway» con el símbolo de Nubimio y en Figtree',
    Boolean(servicio && servicio.texto === 'Mailway' && /Figtree Mailway/.test(servicio.letra) && servicio.cargada && servicio.simbolo === 28),
    JSON.stringify(servicio));
  comprobar('el foco va a su botón principal', g.enFoco === 'Ver la guía', String(g.enFoco));
  const banner = await bannerDe(pagina).count();
  await captura(pagina, 'bulwark-bienvenida-escritorio');
  if (banner > 0) comprobar('el banner de bienvenida de Bulwark no se ve mientras tanto', !(await bannerDe(pagina).first().isVisible()));
  else console.log('info - Bulwark no ha mostrado su banner de bienvenida (nada que ocultar)');

  // Con el ratón y con el teclado: «Ver la guía» (clic), Atrás, flechas e Intro.
  await tarjetaDe(pagina).getByRole('button', { name: 'Ver la guía' }).click();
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
  await recorrerPasos(pagina, ZONAS_ESCRITORIO, 'escritorio', [/C\s*Redactar desde el teclado$/, /\/\s*Ir al buscador$/, null, /^Ábrelos al lado de tu correo/, /\?\s*Ver todos$/]);
  const empezar = tarjetaDe(pagina).getByRole('button', { name: 'Empezar' });
  comprobar('el último paso termina con «Empezar»', (await empezar.count()) === 1);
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
  // En Mountain View, las apps fijas (como «Mi buzón») van en el menú «Apps».
  await pagina.locator(MENU_APPS).first().click().catch(() => {});
  const miBuzon = await pagina.locator('[role="menu"] [role="menuitem"]', { hasText: /^Mi buzón$/ }).count();
  comprobar('«Mi buzón» en el menú «Apps»', miBuzon > 0);
  await pagina.keyboard.press('Escape');
  await pagina.locator(`${BARRA_SUPERIOR} [role="menu"]`).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  const galleta = (await contexto.cookies()).find((c) => c.name === 'jmap_stalwart_ctx');
  comprobar('cookie de sesión de Bulwark Secure y HttpOnly', Boolean(galleta && galleta.secure && galleta.httpOnly));

  // Dentro de la aplicación: una carga completa perdería la sesión, que sin
  // «Recordarme» vive en la memoria de la pestaña.
  await pagina.locator(AJUSTES_ESCRITORIO).first().click();
  await pagina.getByText('Apariencia', { exact: true }).first().waitFor({ timeout: 15000 }).catch(() => {});
  const seguridad = await pagina.getByText('Seguridad', { exact: true }).count();
  const apariencia = await pagina.getByText('Apariencia', { exact: true }).count();
  comprobar('en Ajustes no está la pestaña Seguridad (contraseña y 2FA van por «Mi buzón»)', apariencia > 0 && seguridad === 0,
    `Apariencia ${apariencia}, Seguridad ${seguridad}`);

  // ------------------------------------------- Nubimio en Configuración
  await abrirAcercaDe(pagina);
  const ajustes = await bloqueNubimio(pagina, 'mailway-nubimio-ajustes');
  const acercaDe = await pagina.locator('[data-testid="settings-about"]').first().evaluate((n) => Math.round(n.getBoundingClientRect().bottom)).catch(() => null);
  comprobar('Configuración: el bloque de Nubimio va justo después de «Acerca de»',
    Boolean(ajustes && acercaDe !== null && ajustes.caja.t >= acercaDe && ajustes.caja.t - acercaDe <= 2 && ajustes.logo &&
      ajustes.logo.etiqueta === 'Nubimio' && ajustes.logo.alto === 13),
    JSON.stringify({ ajustes, acercaDe }));
  const enlacesAjustes = ajustes ? ajustes.enlaces.map((e) => `${e.texto}=${e.href || ''}=${e.nueva || ''}`).join(' | ') : '';
  comprobar('Configuración: el logotipo lleva a nubimio.com; debajo, la guía, «Cambiar contraseña» y «Llaves de acceso» ' +
    '(su «Mi buzón», en otra pestaña), el soporte y «Usar Roundcube» (en la misma)',
    Boolean(ajustes && ajustes.texto === 'Guía del correo Cambiar contraseña Llaves de acceso Soporte Usar Roundcube') &&
      enlacesAjustes === `=https://www.nubimio.com=noopener noreferrer | Guía del correo== | Cambiar contraseña=${MI_BUZON}=noopener | ` +
        `Llaves de acceso=${MI_BUZON}#llaves-acceso=noopener | Soporte=mailto:hola@nubimio.com= | Usar Roundcube=${USAR_ROUNDCUBE}=`,
    `${ajustes && ajustes.texto} / ${enlacesAjustes}`);
  const enColumna = await pagina.evaluate(() => {
    const anfitrion = document.getElementById('mailway-nubimio-ajustes');
    const bloque = anfitrion.getBoundingClientRect();
    const cajas = [...anfitrion.shadowRoot.querySelectorAll('.enlaces > *')].map((n) => n.getBoundingClientRect());
    return cajas.length === 5 && cajas.every((c, i) => c.left >= bloque.left && c.right <= bloque.right && c.bottom <= bloque.bottom &&
      (i === 0 || c.top >= cajas[i - 1].bottom - 1) && Math.round(c.left) === Math.round(cajas[0].left));
  }).catch(() => false);
  comprobar('Configuración: la guía, «Cambiar contraseña», «Llaves de acceso», el soporte y «Usar Roundcube», uno debajo de otro y dentro del bloque', enColumna);
  await captura(pagina, 'bulwark-ajustes-escritorio');
  const llamadasAntes = (await panel('estado')).llamadas.length;
  await pagina.locator('#mailway-nubimio-ajustes').getByRole('button', { name: 'Guía del correo' }).click();
  const guia = await esperarTarjeta(pagina);
  g = guia ? await geometria(pagina, []) : { titulo: null };
  comprobar('«Guía del correo» vuelve a la bandeja, sin recargar ni perder la sesión, y abre la guía',
    guia && g.titulo === 'Guía del correo' && !/\/settings/.test(pagina.url()) && (await pagina.locator('#password').count()) === 0,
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

  // El recorrido de Bulwark: donde lo ofrece, abre la guía de Mailway.
  await pagina.keyboard.press('Shift+?');
  await pagina.getByText('Ver la guía del correo', { exact: true }).first().click().catch(() => {});
  const enLugar = await esperarTarjeta(pagina);
  comprobar('el recorrido de Bulwark (ventana de atajos) abre la guía de Mailway, y el suyo no queda en marcha',
    enLugar && (await pagina.locator('[data-tour-layer]').count()) === 0);
  await pagina.keyboard.press('Escape');
  await tarjetaDe(pagina).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});

  // ------------------------------------ Lo de Roundcube, en Bulwark (escritorio)
  // Nombre y correo junto al avatar (el título del selector de cuentas).
  const rotuloCuenta = await pagina.locator('#mailway-cuenta .cuenta').first().waitFor({ timeout: 10000 })
    .then(() => pagina.evaluate(() => {
      const anfitrion = document.getElementById('mailway-cuenta');
      const selector = document.querySelector('[data-testid="account-switcher"]');
      const r = anfitrion.getBoundingClientRect();
      return {
        texto: anfitrion.shadowRoot.querySelector('.cuenta').innerText.replace(/\s+/g, ' ').trim(),
        antes: anfitrion.nextElementSibling === selector,
        visible: r.width > 0 && r.height > 0,
      };
    }), () => null);
  comprobar('barra superior: el nombre y el correo del buzón, junto al avatar',
    Boolean(rotuloCuenta && rotuloCuenta.antes && rotuloCuenta.visible && rotuloCuenta.texto.endsWith(process.env.MWB_BUZON)),
    JSON.stringify(rotuloCuenta));
  // «Ofrecido por nubimio_» al pie de las carpetas, como en Roundcube.
  const pie = await pagina.locator('.mailway-nubimio-carpetas').first().waitFor({ timeout: 10000 })
    .then(() => pagina.evaluate(() => {
      const anfitrion = [...document.querySelectorAll('.mailway-nubimio-carpetas')].find((n) => n.getBoundingClientRect().width > 0);
      if (!anfitrion) return null;
      const bloque = anfitrion.shadowRoot.querySelector('.bloque');
      const enlace = bloque.querySelector('a');
      const carpetas = anfitrion.previousElementSibling.getBoundingClientRect();
      const bandeja = anfitrion.previousElementSibling.querySelector('svg.tabler-icon-inbox');
      return {
        texto: bloque.innerText.replace(/\s+/g, ' ').trim(),
        href: enlace && enlace.getAttribute('href'),
        logo: Boolean(bloque.querySelector('svg.nubimio')),
        debajo: anfitrion.getBoundingClientRect().top >= carpetas.bottom - 1,
        // Empieza donde los iconos de las carpetas.
        sangria: bandeja ? Math.round(enlace.getBoundingClientRect().left - bandeja.getBoundingClientRect().left) : null,
      };
    }), () => null);
  comprobar('al pie de las carpetas, «Ofrecido por» y el logotipo de Nubimio (enlace a nubimio.com)',
    Boolean(pie && pie.texto === 'Ofrecido por' && pie.logo && pie.href === 'https://www.nubimio.com' && pie.debajo), JSON.stringify(pie));
  comprobar('y alineado con los iconos de las carpetas', Boolean(pie && pie.sangria === 0), JSON.stringify(pie && pie.sangria));
  await captura(pagina, 'bulwark-bandeja-escritorio');
  // Desde el calendario, «Correo» regresa a la bandeja sin cargar la página
  // (la sesión sin «Recordarme» vive en la pestaña).
  comprobar('en el correo no hace falta el botón «Correo»', (await pagina.locator('#mailway-volver').count()) === 0);
  await pagina.locator(MENU_APPS).first().click().catch(() => {});
  await pagina.locator('[role="menu"] [role="menuitem"]', { hasText: /^Calendario$/ }).first().click().catch(() => {});
  await pagina.waitForURL(/\/calendar/, { timeout: 15000 }).catch(() => {});
  const volver = pagina.locator('#mailway-volver button');
  const hayVolver = await volver.waitFor({ timeout: 10000 }).then(() => true, () => false);
  comprobar('en el calendario, «Correo» junto al nombre del webmail',
    hayVolver && /\/calendar/.test(pagina.url()) && (await volver.innerText()).trim() === 'Correo', pagina.url());
  await captura(pagina, 'bulwark-calendario-escritorio');
  if (hayVolver) await volver.click();
  comprobar('«Correo» regresa a la bandeja sin perder la sesión',
    (await bandejaVisible(pagina)) && (await pagina.locator('#password').count()) === 0 && (await pagina.locator('#mailway-volver').count()) === 0,
    pagina.url());
  // «Insertar imagen», junto a adjuntar: la imagen va dentro del mensaje.
  await pagina.getByRole('button', { name: 'Redactar' }).first().click().catch(() => {});
  const insertar = pagina.locator('[data-composer-footer] .mailway-imagen button').first();
  const hayInsertar = await insertar.waitFor({ timeout: 15000 }).then(() => true, () => false);
  comprobar('al redactar, «Insertar imagen» junto a adjuntar', hayInsertar && (await insertar.getAttribute('title')) === 'Insertar imagen');
  const iconosPie = hayInsertar ? await pagina.evaluate(() => {
    const pie = document.querySelector('[data-composer-footer]');
    const medir = (svg, boton) => svg && boton && {
      icono: Math.round(svg.getBoundingClientRect().width),
      boton: `${Math.round(boton.getBoundingClientRect().width)}×${Math.round(boton.getBoundingClientRect().height)}`,
      centro: Math.round(boton.getBoundingClientRect().top + boton.getBoundingClientRect().height / 2),
    };
    const clip = pie.querySelector('svg.tabler-icon-paperclip');
    const sombra = pie.querySelector('.mailway-imagen').shadowRoot;
    return { clip: medir(clip, clip && clip.closest('button')), imagen: medir(sombra.querySelector('svg'), sombra.querySelector('button')) };
  }) : null;
  comprobar('con el icono, el botón y la altura del de adjuntar',
    Boolean(iconosPie && iconosPie.clip && iconosPie.imagen && JSON.stringify(iconosPie.clip) === JSON.stringify(iconosPie.imagen)),
    JSON.stringify(iconosPie));
  if (hayInsertar) {
    const eleccion = pagina.waitForEvent('filechooser');
    await insertar.click();
    await (await eleccion).setFiles({ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(logo.split(',')[1], 'base64') });
    const enElTexto = await pagina.waitForFunction(() => document.querySelectorAll('.ProseMirror img').length > 0, null, { timeout: 20000 })
      .then(() => true, () => false);
    const editores = await pagina.evaluate(() => [...document.querySelectorAll('.ProseMirror')].map((n) => ({
      editable: n.getAttribute('contenteditable'),
      imagenes: n.querySelectorAll('img').length,
      total: document.images.length,
      html: n.innerHTML.slice(0, 300),
    })));
    comprobar('la imagen elegida queda dentro del texto del mensaje', enElTexto, JSON.stringify(editores));
    await captura(pagina, 'bulwark-redactar-imagen');
    // Alinear la imagen: solo se mueve ella, aunque comparta párrafo con el texto.
    await pagina.waitForTimeout(800);
    const alineada = await pagina.evaluate(() => {
      const editor = [...document.querySelectorAll('.ProseMirror[contenteditable="true"]')].find((n) => n.querySelector('img[src]')).editor;
      const imagen = () => {
        let pos = -1;
        editor.state.doc.descendants((n, p) => { if (n.type.name === 'image' && pos < 0) pos = p; });
        return pos;
      };
      const parrafos = () => {
        const lista = [];
        editor.state.doc.descendants((n) => {
          if (!n.isTextblock) return true;
          let imagenes = 0;
          n.forEach((h) => { if (h.type.name === 'image') imagenes++; });
          if (n.textContent.trim() || imagenes) lista.push(`${n.textContent.trim() || 'imagen'}:${n.textContent.trim() && imagenes ? 'juntos' : n.attrs.textAlign || 'sin'}`);
          return false;
        });
        return lista.join(' ');
      };
      const pos = imagen();
      editor.chain().insertContentAt(pos + 1, [{ type: 'hardBreak' }, { type: 'text', text: 'Después' }])
        .insertContentAt(pos, [{ type: 'text', text: 'Antes' }, { type: 'hardBreak' }]).run();
      const juntos = parrafos();
      editor.commands.setNodeSelection(imagen());
      editor.chain().focus().setTextAlign('right').run();
      const derecha = parrafos();
      const activo = editor.isActive({ textAlign: 'right' });
      editor.chain().focus().setTextAlign('center').run();
      return { juntos, derecha, activo, centro: parrafos() };
    }).catch((e) => ({ error: String(e) }));
    comprobar('alinear la imagen la mueve solo a ella: el texto de antes y el de después se quedan como estaban',
      /juntos/.test(alineada.juntos || '') && /Antes:sin imagen:right Después:sin/.test(alineada.derecha || '') && alineada.activo &&
        /Antes:sin imagen:center Después:sin/.test(alineada.centro || ''), JSON.stringify(alineada));
  }
  await pagina.keyboard.press('Escape');
  await pagina.locator('[data-composer-footer]').first().waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});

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
  const paleta = await oscuro.evaluate(() => {
    const raiz = getComputedStyle(document.documentElement);
    return {
      fondo: raiz.getPropertyValue('--color-background').trim(),
      lienzo: raiz.getPropertyValue('--mv-canvas').trim(),
      temaPropio: Boolean(document.getElementById('active-theme')),
    };
  });
  comprobar('tema oscuro: la noche de Nubimio (tema.css), no el casi negro de Bulwark',
    !paleta.temaPropio && paleta.fondo === '#1b2234' && paleta.lienzo === '#131928', JSON.stringify(paleta));
  await captura(oscuro, 'bulwark-bandeja-oscuro');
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
  comprobar('móvil: la línea de Nubimio del acceso y «Usar Roundcube» caben, sin desplazamiento horizontal',
    Boolean(accesoMovil && accesoMovil.caja.l >= 0 && accesoMovil.caja.r <= accesoMovil.ancho && !accesoMovil.desborda &&
      accesoMovil.enlaces.some((e) => e.texto === 'Usar Roundcube' && e.href === USAR_ROUNDCUBE)),
    JSON.stringify(accesoMovil));
  await captura(movil, 'bulwark-acceso-movil');
  await acceder(movil, WEBMAIL);
  await bandejaVisible(movil);
  comprobar('móvil: aparece la bienvenida', await esperarTarjeta(movil));
  g = await geometria(movil, []);
  comprobar('móvil: hoja a todo el ancho, encima de la barra inferior de Bulwark',
    Boolean(g.barra) && g.tarjeta.l <= 16 && g.ancho - g.tarjeta.r <= 16 && g.tarjeta.b <= g.barra.t && g.barra.t - g.tarjeta.b <= 20,
    JSON.stringify(g));
  // El móvil en horizontal y una ventana estrecha: entre 600 y 767 px Bulwark
  // ya no usa su diseño de móvil. La tarjeta, entera y con sus botones a la vista.
  const giros = [];
  for (const [width, height] of [[844, 390], [667, 375], [568, 320], [640, 900], [767, 900]]) {
    await movil.setViewportSize({ width, height });
    await movil.waitForTimeout(700);
    const t = await tarjetaDe(movil).boundingBox();
    const b = await tarjetaDe(movil).getByRole('button', { name: 'Ver la guía' }).boundingBox();
    if (!t || !b || t.x < 0 || t.y < 0 || t.x + t.width > width || t.y + t.height > height || b.y + b.height > height) {
      giros.push(`${width}x${height}: ${JSON.stringify({ t, b })}`);
    }
    if (width === 667) await captura(movil, 'bienvenida-movil-horizontal');
  }
  comprobar('móvil en horizontal y ventana estrecha: la guía cabe entera, con sus botones', giros.length === 0, giros.join(' | '));
  await movil.setViewportSize(MOVIL.viewport);
  await movil.waitForTimeout(700);
  await tarjetaDe(movil).getByRole('button', { name: 'Ver la guía' }).click();
  await recorrerPasos(movil, ZONAS_MOVIL, 'móvil', [/mensaje nuevo\.$/, null, null, /^Están en la barra inferior/], PASOS_MOVIL);
  await tarjetaDe(movil).getByRole('button', { name: 'Cerrar la bienvenida' }).click();
  comprobar('× la cierra', await tarjetaDe(movil).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false));
  await movil.waitForTimeout(800);
  comprobar('y también avisa al panel', vistas.join(',') === '204', vistas.join(','));
  // La guía desde Configuración: en el móvil vuelve por la barra inferior.
  await movil.locator('nav[data-mobile-navigation] a[href$="/settings"]').first().click();
  await abrirAcercaDe(movil);
  const bloqueMovil = movil.locator('#mailway-nubimio-ajustes');
  await bloqueMovil.waitFor({ timeout: 15000 }).catch(() => {});
  await bloqueMovil.scrollIntoViewIfNeeded().catch(() => {});
  await bloqueMovil.getByRole('button', { name: 'Guía del correo' }).click().catch(() => {});
  const guiaMovil = await esperarTarjeta(movil);
  g = guiaMovil ? await geometria(movil, []) : { titulo: null };
  comprobar('móvil: «Guía del correo» vuelve a la bandeja por la barra inferior, sin perder la sesión',
    guiaMovil && g.titulo === 'Guía del correo' && (await movil.locator('#password').count()) === 0, `${g.titulo} / ${movil.url()}`);
  if (guiaMovil) {
    await tarjetaDe(movil).getByRole('button', { name: 'Cerrar', exact: true }).click();
    await movil.waitForTimeout(800);
    comprobar('móvil: «Cerrar» cierra la guía sin anotarla', (await tarjetaDe(movil).count()) === 0 && vistas.join(',') === '204', vistas.join(','));
  }
  // «Usar Roundcube», desde Configuración: Roundcube en el móvil.
  await movil.locator('nav[data-mobile-navigation] a[href$="/settings"]').first().click();
  await abrirAcercaDe(movil);
  await bloqueMovil.waitFor({ timeout: 15000 }).catch(() => {});
  await bloqueMovil.scrollIntoViewIfNeeded().catch(() => {});
  await movil.waitForTimeout(500);
  await captura(movil, 'bulwark-ajustes-movil');
  const vistoMovil = vigilarRoundcube(movil.context());
  await bloqueMovil.getByRole('link', { name: 'Usar Roundcube' }).click().catch(() => {});
  await movil.waitForURL(/\/roundcube\//, { timeout: 15000 }).catch(() => {});
  const entraMovil = await accederRoundcube(movil);
  comprobar('móvil: «Usar Roundcube» de Configuración lleva a Roundcube, y se accede a su bandeja',
    entraMovil && /\/roundcube\/\?_task=mail/.test(movil.url()), movil.url());
  // En el teléfono, el pie de las carpetas (con «Usar Bulwark») sale al abrirlas.
  const bulwarkMovil = await usarBulwark(movil, '#mailway-bulwark');
  comprobar('móvil: la bandeja de Roundcube lleva «Usar Bulwark» (a /_mailway/usar-bulwark, en la página completa), sin desplazamiento horizontal',
    Boolean(bulwarkMovil && bulwarkMovil.texto === 'Usar Bulwark' && bulwarkMovil.ruta === USAR_BULWARK && bulwarkMovil.destino === '_top' &&
      !bulwarkMovil.desborda), JSON.stringify(bulwarkMovil));
  await movil.waitForTimeout(1500);
  await captura(movil, 'roundcube-bandeja-movil');
  vistoMovil.activo = false;
  comprobar('móvil: todo lo que pide Roundcube está bajo /roundcube/ y sin errores', vistoMovil.fuera.length === 0 && vistoMovil.fallidas.length === 0,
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

  // ---------------------------------------------------------- Roundcube
  const contextoRoundcube = await nuevoContexto();
  const vistoRoundcube = vigilarRoundcube(contextoRoundcube);
  const roundcube = await contextoRoundcube.newPage();
  await roundcube.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  await roundcube.locator('#mailway-nubimio-acceso').getByRole('link', { name: 'Usar Roundcube' }).click().catch(() => {});
  await roundcube.waitForURL(/\/roundcube\//, { timeout: 15000 }).catch(() => {});
  await roundcube.locator('#rcmloginuser').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('«Usar Roundcube» lleva, en la misma pestaña, al acceso de Roundcube en /roundcube/',
    new URL(roundcube.url()).pathname === '/roundcube/' && (await roundcube.locator('#rcmloginuser').count()) === 1 &&
      contextoRoundcube.pages().length === 1, roundcube.url());
  const eleccion = (await contextoRoundcube.cookies()).find((c) => c.name === 'mw_diseno');
  comprobar('y lo recuerda un año (cookie mw_diseno de todo el webmail: Secure, HttpOnly, Lax)',
    Boolean(eleccion && eleccion.value === 'anterior' && eleccion.path === '/' && eleccion.secure && eleccion.httpOnly &&
      eleccion.sameSite === 'Lax' && eleccion.expires * 1000 > Date.now() + 364 * 24 * 3600 * 1000), JSON.stringify(eleccion));
  const bulwarkAcceso = await usarBulwark(roundcube, '#mailway-ofrecido-acceso');
  comprobar('acceso de Roundcube: «Usar Bulwark» (a /_mailway/usar-bulwark, en la página completa), a la vista',
    Boolean(bulwarkAcceso && bulwarkAcceso.texto === 'Usar Bulwark' && bulwarkAcceso.ruta === USAR_BULWARK && bulwarkAcceso.destino === '_top' &&
      bulwarkAcceso.visible && bulwarkAcceso.cabe && !bulwarkAcceso.desborda), JSON.stringify(bulwarkAcceso));
  await captura(roundcube, 'roundcube-acceso-escritorio');
  const entraRoundcube = await accederRoundcube(roundcube);
  comprobar('acceso con el buzón: la bandeja de Roundcube en /roundcube/?_task=mail, con su mensaje',
    entraRoundcube && /\/roundcube\/\?_task=mail/.test(roundcube.url()), roundcube.url());
  const bulwarkBandeja = await usarBulwark(roundcube, '#mailway-bulwark');
  comprobar('la bandeja lleva «Usar Bulwark» al pie de las carpetas, sin desplazamiento horizontal',
    Boolean(bulwarkBandeja && bulwarkBandeja.texto === 'Usar Bulwark' && bulwarkBandeja.ruta === USAR_BULWARK && bulwarkBandeja.visible &&
      bulwarkBandeja.cabe && !bulwarkBandeja.desborda), JSON.stringify(bulwarkBandeja));
  await roundcube.waitForTimeout(1500);
  await captura(roundcube, 'roundcube-bandeja-escritorio');
  await roundcube.goto(`${WEBMAIL}/`, { waitUntil: 'load' });
  await roundcube.locator('#messagelist').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('con la cookie, la raíz del webmail lleva a Roundcube, con su sesión abierta',
    /\/roundcube\//.test(roundcube.url()) && (await roundcube.locator('#messagelist').count()) === 1, roundcube.url());
  await roundcube.goto(`${WEBMAIL}/anterior/?_task=mail`, { waitUntil: 'load' });
  await roundcube.locator('#messagelist').waitFor({ timeout: 15000 }).catch(() => {});
  comprobar('un marcador de antes (/anterior/) lleva a /roundcube/, con la sesión abierta',
    new URL(roundcube.url()).pathname === '/roundcube/' && (await roundcube.locator('#messagelist').count()) === 1, roundcube.url());
  vistoRoundcube.activo = false;
  comprobar('todo lo que pide Roundcube está bajo /roundcube/', vistoRoundcube.fuera.length === 0, vistoRoundcube.fuera.join(', '));
  comprobar('y nada responde con error', vistoRoundcube.fallidas.length === 0, vistoRoundcube.fallidas.join(', '));
  await roundcube.locator('#mailway-bulwark a').click().catch(() => {});
  await roundcube.waitForURL(ACCESO_RE, { timeout: 20000 }).catch(() => {});
  comprobar('«Usar Bulwark» vuelve a Bulwark y olvida la elección',
    ACCESO_RE.test(roundcube.url()) && !(await contextoRoundcube.cookies()).some((c) => c.name === 'mw_diseno'), roundcube.url());
  await roundcube.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  comprobar('y la raíz vuelve a ser Bulwark', ACCESO_RE.test(roundcube.url()), roundcube.url());
  await contextoRoundcube.close();

  // Con Roundcube retirado (MAILWAY_DISENO_ANTERIOR=0), Bulwark no lo ofrece.
  const contextoRetirado = await nuevoContexto();
  const retirado = await contextoRetirado.newPage();
  await retirado.goto(`${RETIRADO}/`, { waitUntil: 'networkidle' });
  const accesoRetirado = await bloqueNubimio(retirado, 'mailway-nubimio-acceso');
  const logoMailway = await logosAcceso(retirado);
  comprobar('sin marca del cliente, el acceso lleva el logotipo de Mailway a la vista (64×64)',
    logoMailway.join() === '/branding/mailway/logo.svg 64×64', logoMailway.join(', '));
  comprobar('retirado: el acceso no ofrece Roundcube',
    Boolean(accesoRetirado && accesoRetirado.texto === 'Ofrecido por' && accesoRetirado.enlaces.length === 1), JSON.stringify(accesoRetirado));
  await acceder(retirado, RETIRADO);
  await bandejaVisible(retirado);
  await cerrarGuia(retirado);
  await retirado.locator(AJUSTES_ESCRITORIO).first().click();
  await abrirAcercaDe(retirado);
  const ajustesRetirado = await bloqueNubimio(retirado, 'mailway-nubimio-ajustes');
  comprobar('retirado: Configuración tampoco', Boolean(ajustesRetirado && ajustesRetirado.texto === 'Guía del correo Soporte'),
    JSON.stringify(ajustesRetirado && ajustesRetirado.texto));
  await retirado.goto(`${RETIRADO}/roundcube/`, { waitUntil: 'networkidle' });
  comprobar('retirado: /roundcube/ lleva a Bulwark', !/^\/roundcube(\/|$)/.test(new URL(retirado.url()).pathname), retirado.url());
  await contextoRetirado.close();

  // ---------------------------------------------------- Llave de acceso
  // «Usar llave de acceso»: la ida a «Mi buzón» (panel.cliente.test, que en
  // el ensayo no existe: basta con la petición) y la vuelta con el código que
  // daría el panel tras usar la llave (el doble lo crea con la contraseña del
  // buzón). Primero con un estado ajeno, luego como lo haría el navegador.
  await panel('reiniciar', { method: 'POST' });
  const contextoLlave = await nuevoContexto();
  const conLlave = await contextoLlave.newPage();
  await conLlave.goto(`${WEBMAIL}/`, { waitUntil: 'networkidle' });
  const botonLlave = conLlave.locator('#mailway-llave a');
  const hayLlave = await botonLlave.waitFor({ timeout: 15000 }).then(() => true, () => false);
  const posicionLlave = hayLlave ? await conLlave.evaluate(() => {
    const enviar = document.querySelector('form button[type="submit"]').getBoundingClientRect();
    const llave = document.getElementById('mailway-llave').getBoundingClientRect();
    return { debajo: llave.top >= enviar.bottom - 1, ancho: Math.abs(llave.width - enviar.width) <= 1 };
  }) : null;
  comprobar('acceso: «Usar llave de acceso», bajo «Iniciar sesión» y del mismo ancho',
    hayLlave && (await botonLlave.innerText()).trim() === 'Usar llave de acceso' && posicionLlave.debajo && posicionLlave.ancho,
    JSON.stringify(posicionLlave));
  const aMiBuzon = async () => {
    await conLlave.locator('label', { hasText: 'Recordarme' }).click();
    const ida = conLlave.waitForRequest((r) => new URL(r.url()).hostname === 'panel.cliente.test', { timeout: 15000 });
    await botonLlave.click();
    const url = new URL((await ida).url());
    // La única petición fuera del webmail que se espera: el «Mi buzón» de su cliente.
    ajenos.delete('panel.cliente.test');
    return url;
  };
  const ida = await aMiBuzon();
  comprobar('la llave lleva al «Mi buzón» de su cliente, con el nombre del webmail, Bulwark y un estado',
    `${ida.origin}${ida.pathname}` === 'https://panel.cliente.test/mi-buzon/correo-web' && ida.searchParams.get('destino') === 'webmail.cliente.test' &&
      ida.searchParams.get('webmail') === 'bulwark' && /^[A-Za-z0-9_-]{32}$/.test(ida.searchParams.get('estado') || ''),
    ida.href.replace(/estado=[^&]+/, 'estado=…'));
  const { codigo: codigoLlave } = await panel('llave', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ usuario: process.env.MWB_BUZON, contrasena: claveActual, host: 'webmail.cliente.test' }),
  });
  await conLlave.goto(`${WEBMAIL}/_mailway/llave?codigo=${codigoLlave}&estado=${'A'.repeat(32)}`, { waitUntil: 'networkidle' }).catch(() => {});
  const avisoLlave = await avisoEnAcceso(conLlave, 15000);
  comprobar('con un estado que no es el de este navegador, al acceso con un aviso (y la dirección limpia)',
    Boolean(avisoLlave && avisoLlave.includes('No se ha podido acceder con tu llave')) && ACCESO_RE.test(conLlave.url()),
    `${avisoLlave} / ${conLlave.url()}`);
  await captura(conLlave, 'bulwark-llave-error');
  // Otra persona dejó su cuenta en este navegador: su lista (la de un acceso
  // de verdad) y las cookies de una segunda ranura.
  const deOtra = await nuevoContexto();
  const suPagina = await deOtra.newPage();
  await acceder(suPagina, WEBMAIL, { buzon: process.env.MWB_BUZON_ROUNDCUBE, clave: process.env.MWB_CLAVE_ROUNDCUBE });
  await suPagina.waitForURL(/\/mail/, { timeout: 30000 }).catch(() => {});
  await suPagina.waitForTimeout(1500);
  const suLista = await suPagina.evaluate(() => localStorage.getItem('account-registry'));
  await deOtra.close();
  await contextoLlave.addCookies(['jmap_session_1', 'jmap_stalwart_ctx_1'].map((name) => ({ name, value: 'x', url: WEBMAIL, httpOnly: true, secure: true })));
  await conLlave.evaluate((lista) => localStorage.setItem('account-registry', lista), suLista || '');
  const vuelta = await aMiBuzon();
  await conLlave.goto(`${WEBMAIL}/_mailway/llave?codigo=${codigoLlave}&estado=${vuelta.searchParams.get('estado')}`).catch(() => {});
  comprobar('con la llave, a la bandeja', await bandejaVisible(conLlave), conLlave.url());
  await conLlave.waitForTimeout(1500);
  const enLaLista = await conLlave.evaluate(() => localStorage.getItem('account-registry') || '');
  const susCookies = (await contextoLlave.cookies()).filter((c) => /^jmap_.*_1$/.test(c.name)).map((c) => c.name);
  comprobar('y sin las cuentas de quien usó antes el navegador: ni en la lista de Bulwark ni en las cookies',
    Boolean(suLista && suLista.includes(process.env.MWB_BUZON_ROUNDCUBE)) && enLaLista.includes(process.env.MWB_BUZON) &&
      !enLaLista.includes(process.env.MWB_BUZON_ROUNDCUBE) && susCookies.length === 0,
    `antes=${(suLista || '').length} ahora=${enLaLista.slice(0, 400)} ${susCookies.join()}`);
  const sesionLlave = (await contextoLlave.cookies()).find((c) => c.name === 'jmap_session');
  comprobar('con «Recordarme», Bulwark recuerda la sesión (y la política la corta a los 7 días)',
    Boolean(sesionLlave && sesionLlave.expires > Date.now() / 1000 + 6 * 86400), JSON.stringify(sesionLlave && sesionLlave.expires));
  const canjes = (await panel('estado')).llamadas.filter((l) => l.ruta === '/api/webmail/llave');
  comprobar('el panel canjea el código una vez, ligado al webmail y con «Recordarme»',
    canjes.length === 1 && canjes[0].host === 'webmail.cliente.test' && canjes[0].recordar === true, JSON.stringify(canjes));
  await contextoLlave.close();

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
      ACCESO_RE.test(p.url()) && lang === esperado && casilla === 1, `${p.url()} lang=${lang} «${recordar}» ${casilla}`);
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
      EN_ACCESO_RE.test(primera.url()) && EN_ACCESO_RE.test(segunda.url()),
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
  // Una segunda cuenta que no lo pidió: la inactividad las cierra.
  const conOtra = await conRecordarme.evaluate(() => {
    const lista = JSON.parse(localStorage.getItem('account-registry') || 'null');
    if (!lista || !lista.state || !lista.state.accounts.length) return false;
    lista.state.accounts.push({ ...lista.state.accounts[0], id: 'otra', rememberMe: false });
    localStorage.setItem('account-registry', JSON.stringify(lista));
    return true;
  });
  await recordado.clock.fastForward('45:00');
  const avisoMixta = await avisoEnAcceso(conRecordarme, 20000);
  comprobar('inactividad: con una cuenta sin «Recordarme» entre varias, sí caduca',
    conOtra && avisoMixta === `Acceso al correo Se ha cerrado la sesión ${AVISO_INACTIVIDAD}`, `${avisoMixta} / ${conRecordarme.url()}`);
  await recordado.close();

  // ------------------------------------------------------- Varias cuentas
  // Varios buzones en el mismo navegador: «Agregar cuenta» en el selector de
  // cuentas, la barra y Configuración, sin la copia de la lista de cuentas en
  // el servidor. Lo que oculta el script no debe romper nada: ni errores de
  // React (#418) ni otros en la consola.
  const marca418 = hidratacion.length;
  const erroresCuentas = [];
  // Del entorno del ensayo, no de la página: el certificado de prueba para el
  // service worker y los 401/404 de lo que Bulwark tantea.
  const RUIDO = /SSL certificate error|Service Worker registration failed|Failed to load resource: the server responded with a status of 40[14]/;
  // La consola no dice qué recurso falló: se guardan las respuestas 4xx/5xx
  // (sin la cadena de consulta) para que el fallo lo diga.
  const respuestasFallidas = [];
  // Al abrir el correo, Bulwark hace siete o más peticiones JMAP a la vez y el
  // motor admite cuatro por buzón: a veces responde 400 a una (también antes de
  // las varias cuentas), y la bandeja se abre igual. Solo se descuentan esas, contadas
  // por el motivo que da el motor; cualquier otro 400 falla.
  let porElLimite = 0;
  const vigilarConsola = (contexto) => contexto.on('page', (p) => {
    p.on('console', (m) => {
      if (m.type() === 'error' && !RUIDO.test(m.text())) erroresCuentas.push(`${m.text().slice(0, 160)} (en ${p.url()})`);
    });
    p.on('response', (r) => {
      if (r.status() >= 400 && r.status() !== 401 && r.status() !== 404) {
        const n = respuestasFallidas.push(`${r.status()} ${r.request().method()} ${r.url().split('?')[0]}`) - 1;
        r.text().then((t) => {
          respuestasFallidas[n] += ` ${t.slice(0, 200)}`;
          if (r.status() === 400 && /maxConcurrentRequests|maximum number of concurrent requests/.test(t)) porElLimite++;
        }, () => {});
      }
    });
  });
  const buzon = process.env.MWB_BUZON;
  const otroBuzon = process.env.MWB_BUZON_ROUNDCUBE;

  const unaCuenta = await nuevoContexto();
  vigilarConsola(unaCuenta);
  // Chromium sin interfaz da las notificaciones por denegadas y Bulwark no
  // pregunta: se le hace creer que aún no se ha decidido.
  await unaCuenta.addInitScript(() => {
    try {
      Object.defineProperty(Notification, 'permission', { get: () => 'default' });
    } catch {
      // Sin Notification: no hay aviso que mirar.
    }
  });
  const cuenta = await unaCuenta.newPage();
  await acceder(cuenta, WEBMAIL, { recordar: true });
  await bandejaVisible(cuenta);
  await cerrarGuia(cuenta);
  // «Notificaciones cuando <nombre> está cerrado» en la 1.22 («Notificaciones
  // en segundo plano» en la 1.17); el texto que se acorta es el mismo.
  const avisoPush = cuenta.locator('div.fixed', { has: cuenta.locator('h3', { hasText: /segundo plano|está cerrado/ }) }).first();
  let textoPush = null;
  if (await avisoPush.waitFor({ timeout: 15000 }).then(() => true, () => false)) {
    // El script lo cambia en cuanto React lo pinta (o al segundo siguiente).
    for (let i = 0; i < 10 && textoPush !== AVISO_PUSH; i++) {
      textoPush = (await avisoPush.locator('p').first().innerText().catch(() => '')).trim();
      if (textoPush !== AVISO_PUSH) await cuenta.waitForTimeout(300);
    }
  }
  comprobar('el aviso de las notificaciones en segundo plano, en una frase y sin el relay de Bulwark',
    textoPush === AVISO_PUSH && !(await cuenta.evaluate(() => /relay/i.test(document.body.innerText))), textoPush);
  await captura(cuenta, 'cuentas-aviso-notificaciones');

  const una = await selectorDeCuentas(cuenta);
  comprobar('selector de cuentas (escritorio): la cuenta, «Agregar cuenta» y «Cerrar sesión»',
    Boolean(una && cuentasDelSelector(una).join() === buzon && una.agregarVisible === 1 &&
      cierraLaSesion(una, buzon) && una.opciones.some((t) => /Agregar|Añadir/i.test(t))), JSON.stringify(una));
  await captura(cuenta, 'cuentas-selector-escritorio');
  await cuenta.keyboard.press('Escape');

  await abrirAjustes(cuenta, 'Cuenta');
  const ajustesUna = await cuentasEnAjustes(cuenta);
  comprobar('Configuración → Cuenta: «Cuentas conectadas» con su cuenta y «Añadir cuenta»',
    Boolean(ajustesUna && ajustesUna.filas === 1 && ajustesUna.masVisible === 1 &&
      ajustesUna.botones.some((t) => /Añadir cuenta/.test(t))), JSON.stringify(ajustesUna));
  await cuenta.locator('[data-settings-section="browser"]').scrollIntoViewIfNeeded().catch(() => {});
  await captura(cuenta, 'cuentas-ajustes-escritorio');
  const avanzados = cuenta.locator('[data-testid="settings-advanced-switch"]');
  await avanzados.click().catch(() => {});
  await cuenta.waitForTimeout(800);
  comprobar('con los ajustes avanzados, tampoco «Copia de la lista de cuentas»',
    (await cuenta.getByText('Copia de la lista de cuentas').count()) === 0 || !(await cuenta.getByText('Copia de la lista de cuentas').first().isVisible()));
  // La copia solo existe si la política de Bulwark la activa (Mailway no):
  // la regla se prueba con una estructura como la suya, fuera de React. La
  // copia de seguridad de los ajustes, en su propia pestaña, sí se ve.
  const reglaCopia = await cuenta.evaluate(() => {
    const prueba = document.createElement('div');
    prueba.innerHTML = '<div><section data-settings-section="profile"></section><section data-settings-section="backup">copia</section></div>' +
      '<div><section data-settings-section="backup">ajustes</section></div>';
    document.body.appendChild(prueba);
    const [copia, ajustes] = prueba.querySelectorAll('[data-settings-section="backup"]');
    const resultado = { copia: getComputedStyle(copia).display, ajustes: getComputedStyle(ajustes).display };
    prueba.remove();
    return resultado;
  });
  // «Copia de seguridad e importación» en la 1.22 («… y restablecer» en la 1.17).
  await cuenta.getByRole('button', { name: /^Copia de seguridad (?:e importación|y restablecer)$/ }).first().click().catch(() => {});
  const copiaAjustes = await cuenta.locator('[data-settings-section="backup"]').first().waitFor({ timeout: 10000 }).then(() => true, () => false) &&
    (await cuenta.locator('[data-settings-section="backup"]').first().isVisible());
  comprobar('la copia de la lista de cuentas se oculta tras el perfil, y la de los ajustes («Copia de seguridad e importación») sigue a la vista',
    reglaCopia.copia === 'none' && reglaCopia.ajustes !== 'none' && copiaAjustes, `${JSON.stringify(reglaCopia)} ajustes=${copiaAjustes}`);
  // Como estaba: los ajustes se guardan con el buzón.
  if ((await avanzados.getAttribute('aria-checked').catch(() => null)) === 'true') await avanzados.click().catch(() => {});
  await cuenta.goto(`${WEBMAIL}/es/mail`, { waitUntil: 'load' });
  await bandejaVisible(cuenta);
  await cerrarGuia(cuenta);
  await selectorDeCuentas(cuenta);
  await cuenta.locator('[role="menu"] [data-testid="add-account"]').first().click();
  await cuenta.locator('#password').waitFor({ timeout: 15000 }).catch(() => {});
  await cuenta.waitForTimeout(1500);
  // La llave y Roundcube abren una sesión nueva en lugar de sumarla.
  comprobar('«Agregar cuenta» pide la dirección y la contraseña, sin la llave de acceso ni «Usar Roundcube»',
    (await cuenta.locator('#password').count()) === 1 && (await cuenta.getByText('Iniciar sesión con otra cuenta').count()) > 0 &&
      (await cuenta.locator('#mailway-llave').count()) === 0 && (await cuenta.getByText('Usar Roundcube').count()) === 0, cuenta.url());
  await captura(cuenta, 'cuentas-agregar-escritorio');
  await unaCuenta.close();

  const sinSesion = await nuevoContexto();
  vigilarConsola(sinSesion);
  const nadie = await sinSesion.newPage();
  await nadie.goto(`${WEBMAIL}/es/login?mode=add-account&username=${encodeURIComponent(otroBuzon)}`, { waitUntil: 'networkidle' });
  comprobar('sin sesión, el acceso en ese modo sigue pidiendo la contraseña', (await nadie.locator('#password').count()) === 1, nadie.url());
  await sinSesion.close();

  const cuentaMovil = await nuevoContexto(MOVIL);
  vigilarConsola(cuentaMovil);
  const enMovil = await cuentaMovil.newPage();
  await acceder(enMovil, WEBMAIL);
  await bandejaVisible(enMovil);
  await cerrarGuia(enMovil);
  const unaMovil = await selectorDeCuentas(enMovil);
  comprobar('selector de cuentas (móvil): la cuenta, «Agregar cuenta» y «Cerrar sesión», sin desplazamiento horizontal',
    Boolean(unaMovil && cuentasDelSelector(unaMovil).join() === buzon && unaMovil.agregarVisible === 1 &&
      unaMovil.cabe && cierraLaSesion(unaMovil, buzon) && unaMovil.opciones.some((t) => /Agregar|Añadir/i.test(t))),
    JSON.stringify(unaMovil));
  await captura(enMovil, 'cuentas-selector-movil');
  await cuentaMovil.close();

  // Con dos cuentas en el mismo navegador.
  const dosCuentas = await nuevoContexto();
  vigilarConsola(dosCuentas);
  const dos = await dosCuentas.newPage();
  await acceder(dos, WEBMAIL, { recordar: true });
  await bandejaVisible(dos);
  await cerrarGuia(dos);
  await dos.goto(`${WEBMAIL}/es/login?mode=add-account`, { waitUntil: 'networkidle' });
  await dos.fill('#username', otroBuzon);
  await dos.fill('#password', process.env.MWB_CLAVE_ROUNDCUBE);
  await dos.locator('label', { hasText: 'Recordarme' }).click();
  await dos.click('button[type="submit"]');
  await dos.waitForURL(/\/mail/, { timeout: 30000 }).catch(() => {});
  await dos.waitForTimeout(1500);
  await dos.goto(`${WEBMAIL}/es/mail`, { waitUntil: 'load' });
  const conLaSegunda = await dos.getByText(process.env.MWB_ASUNTO_ROUNDCUBE).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  comprobar('la segunda cuenta se añade sin cerrar la primera y se abre su bandeja', conLaSegunda, dos.url());
  const ambas = await selectorDeCuentas(dos);
  comprobar(`el selector las lista, con «${PREDETERMINADA}» y «Cerrar sesión de todas las cuentas»`,
    Boolean(ambas && cuentasDelSelector(ambas).join() === [buzon, otroBuzon].sort().join() && ambas.agregarVisible === 1 &&
      [PREDETERMINADA, `Cerrar sesión de ${otroBuzon}`, 'Cerrar sesión de todas las cuentas'].every((t) => ambas.opciones.includes(t))), JSON.stringify(ambas));
  await captura(dos, 'cuentas-selector-dos-cuentas');
  await dos.locator(`[role="menu"] [data-testid="account-option"][data-account-email="${buzon}"]`).click().catch(() => {});
  comprobar('y se cambia de una a otra: la bandeja de la primera', await bandejaVisible(dos), dos.url());

  await abrirAjustes(dos, 'Cuenta');
  const ajustesDos = await cuentasEnAjustes(dos);
  comprobar('Configuración → Cuenta: las dos, para ordenarlas o elegir la predeterminada',
    Boolean(ajustesDos && ajustesDos.filas === 2 && ajustesDos.masVisible === 1 &&
      ajustesDos.botones.includes(PREDETERMINADA)),
    JSON.stringify(ajustesDos));
  await dos.locator('[data-settings-section="browser"]').scrollIntoViewIfNeeded().catch(() => {});
  await captura(dos, 'cuentas-ajustes-dos-cuentas');
  await dos.getByRole('button', { name: 'Apariencia', exact: true }).first().click();
  // La barra de navegación (con sus cuentas y el «+») es del diseño de
  // Bulwark; Mountain View no la tiene. El titular puede cambiar de diseño en
  // Apariencia: se pasa al de Bulwark para mirarla y se vuelve.
  const disenoInterfaz = dos.getByRole('group', { name: 'Diseño de la interfaz' });
  const queDiseno = () => dos.evaluate((barra) => {
    const seVe = (n) => Boolean(n && n.getBoundingClientRect().width > 0);
    return { superior: seVe(document.querySelector(barra)), lateral: seVe(document.querySelector('[data-tour="nav-settings"]')) };
  }, BARRA_SUPERIOR);
  await disenoInterfaz.locator('button[data-option-value="default"]').click().catch(() => {});
  await dos.waitForTimeout(800);
  const deBulwark = await queDiseno();
  comprobar('Configuración → Apariencia: el titular puede pasar al diseño de Bulwark (barra lateral de navegación, sin la superior)',
    !deBulwark.superior && deBulwark.lateral, JSON.stringify(deBulwark));
  const avatares = dos.getByRole('switch', { name: 'Mostrar avatares de cuentas en la barra de navegación' });
  await avatares.click().catch(() => {});
  await dos.waitForTimeout(800);
  const barra = await dos.evaluate(() => {
    const seVe = (n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(n).display !== 'none';
    };
    const mas = [...document.querySelectorAll('button.rounded-full.border-dashed')];
    return { masVisible: mas.filter(seVe).length };
  });
  comprobar('la barra de navegación con las cuentas y el «+» para añadir otra',
    barra.masVisible === 1, JSON.stringify(barra));
  await captura(dos, 'cuentas-barra-dos-cuentas');
  await avatares.click().catch(() => {});
  await disenoInterfaz.locator('button[data-option-value="mountain-view"]').click().catch(() => {});
  await dos.waitForTimeout(800);
  const deVuelta = await queDiseno();
  comprobar('y volver a Mountain View', deVuelta.superior && !deVuelta.lateral, JSON.stringify(deVuelta));

  // Ni las contraseñas al alcance de un script ni las cookies sin proteger.
  const guardado = await dos.evaluate(async () => {
    let texto = JSON.stringify(localStorage) + JSON.stringify(sessionStorage);
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((si, no) => { const q = indexedDB.open(name); q.onsuccess = () => si(q.result); q.onerror = no; });
      for (const almacen of db.objectStoreNames) {
        texto += JSON.stringify(await new Promise((si) => {
          const q = db.transaction(almacen).objectStore(almacen).getAll();
          q.onsuccess = () => si(q.result);
          q.onerror = () => si([]);
        }));
      }
      db.close();
    }
    return texto;
  });
  const claves = [process.env.MWB_CLAVE, process.env.MWB_CLAVE_ROUNDCUBE];
  comprobar('ninguna contraseña guardada en el navegador (localStorage, sessionStorage ni IndexedDB)',
    !claves.some((c) => guardado.includes(c) || guardado.includes(Buffer.from(c).toString('base64'))));
  const deSesion = (await dosCuentas.cookies()).filter((c) => /^jmap_(session|stalwart_ctx)/.test(c.name));
  comprobar('las cookies de las dos sesiones: HttpOnly, Secure y SameSite',
    deSesion.filter((c) => c.name.startsWith('jmap_session')).length === 2 && deSesion.every((c) => c.httpOnly && c.secure && c.sameSite !== 'None'),
    JSON.stringify(deSesion.map((c) => [c.name, c.httpOnly, c.secure, c.sameSite])));

  await dos.goto(`${WEBMAIL}/es/mail`, { waitUntil: 'load' });
  await bandejaVisible(dos);
  await cerrarGuia(dos);
  await selectorDeCuentas(dos);
  await dos.getByRole('menuitem', { name: 'Cerrar sesión de todas las cuentas' }).click().catch(() => {});
  await dos.waitForURL(ACCESO_RE, { timeout: 20000 }).catch(() => {});
  comprobar('«Cerrar sesión de todas las cuentas» no deja ninguna abierta',
    ACCESO_RE.test(dos.url()) && !(await dosCuentas.cookies()).some((c) => /^jmap_session/.test(c.name)), dos.url());
  await dosCuentas.close();

  comprobar('sin errores de React (#418) en estas páginas', hidratacion.length === marca418, hidratacion.slice(marca418).join(' | '));
  const UN_400 = /^Failed to load resource: the server responded with a status of 400 /;
  for (let i = erroresCuentas.length - 1; i >= 0 && porElLimite > 0; i--) {
    if (!UN_400.test(erroresCuentas[i])) continue;
    erroresCuentas.splice(i, 1);
    porElLimite--;
  }
  comprobar('ni otros en la consola', erroresCuentas.length === 0,
    erroresCuentas.concat(respuestasFallidas.length ? [`respuestas: ${respuestasFallidas.join(', ')}`] : []).join(' | '));

  // Con las cinco ranuras ocupadas, un aviso en vez de una sexta que no se
  // guarda. En su propio contexto: Bulwark anota el rechazo en la consola.
  const conCinco = await nuevoContexto();
  const llena = await conCinco.newPage();
  await acceder(llena, WEBMAIL, { recordar: true });
  await bandejaVisible(llena);
  await conCinco.addCookies([1, 2, 3, 4].map((n) => ({ name: `jmap_session_${n}`, value: 'x', url: WEBMAIL, httpOnly: true, secure: true })));
  await llena.goto(`${WEBMAIL}/es/login?mode=add-account`, { waitUntil: 'networkidle' });
  await llena.fill('#username', otroBuzon);
  await llena.fill('#password', process.env.MWB_CLAVE_ROUNDCUBE);
  await llena.click('button[type="submit"]');
  const avisoTope = await avisoEnAcceso(llena, 15000);
  comprobar('con cinco cuentas, la sexta no se añade y un aviso dice por qué',
    Boolean(avisoTope && avisoTope.includes('Ya tienes 5 cuentas en este navegador') && avisoTope.includes('Quita una para añadir otra.')) &&
      EN_ACCESO_RE.test(llena.url()), `${avisoTope} / ${llena.url()}`);
  await captura(llena, 'cuentas-tope');
  await conCinco.close();

  // ------------------------------------- Contraseña cambiada con pestañas abiertas
  // Bulwark 1.17 reintentaba sin fin con la contraseña vieja (cientos de 401
  // desde la IP del usuario). Dos navegadores: el de antes, sin «Recordarme»,
  // y otro con «Recordarme» y dos pestañas.
  for (const p of [oscuro, movil]) await p.context().close();

  // La dirección general: una sola pantalla y cada buzón, a su correo web.
  const accederUnico = async (p, buzon, clave) => {
    await p.locator('#username').waitFor({ timeout: 15000 });
    await p.fill('#username', buzon);
    await p.fill('#password', clave);
    await p.click('#acceder');
  };
  for (const [donde, opciones] of [['escritorio', {}], ['móvil', MOVIL]]) {
    const c = await nuevoContexto(opciones);
    const p = await c.newPage();
    await p.goto(`${WEBMAIL_UNICO}/`, { waitUntil: 'networkidle' });
    const ancho = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    comprobar(`acceso único (${donde}): la raíz lleva a su pantalla, sin desplazamiento horizontal`,
      p.url() === `${WEBMAIL_UNICO}/acceso` && ancho <= 0, `${p.url()} ${ancho}`);
    await captura(p, `acceso-unico-${donde}`);
    comprobar(`acceso único (${donde}): el correo dibujado, solo en el ordenador`,
      (await p.locator('.dibujo').isVisible()) === (donde === 'escritorio'));

    await c.setOffline(true);
    await accederUnico(p, process.env.MWB_BUZON, 'da-igual');
    await p.locator('#aviso').waitFor({ timeout: 15000 }).catch(() => {});
    const sinRed = (await p.locator('#aviso').textContent()).trim();
    comprobar(`acceso único (${donde}): sin conexión, lo dice y conserva lo escrito`,
      sinRed === 'No hay conexión a internet. Compruébala y vuelve a intentarlo.'
        && (await p.inputValue('#password')) === 'da-igual' && !(await p.locator('#acceder').isDisabled()), sinRed);
    await c.setOffline(false);
    // El corte es a propósito y el navegador lo anota en la consola: solo ese aviso no es un fallo.
    for (let i = errores.length - 1; i >= 0; i -= 1) {
      if (errores[i].includes('net::ERR_INTERNET_DISCONNECTED')) errores.splice(i, 1);
    }

    await accederUnico(p, process.env.MWB_BUZON, 'no-es-esta');
    const aviso = p.locator('#aviso[data-motivo="error"]');
    await aviso.waitFor({ timeout: 15000 }).catch(() => {});
    const texto = (await aviso.textContent()).trim();
    comprobar(`acceso único (${donde}): con una contraseña mala, el aviso y la contraseña vacía`,
      texto === 'La dirección o la contraseña no son correctas.' && (await p.inputValue('#password')) === '', texto);
    await captura(p, `acceso-unico-error-${donde}`);

    await accederUnico(p, process.env.MWB_BUZON, claveActual);
    comprobar(`acceso único (${donde}): el buzón con Bulwark llega a su bandeja de Bulwark`,
      (await bandejaVisible(p)) && p.url().startsWith(`${WEBMAIL_UNICO}/`) && !p.url().includes('/roundcube/'), p.url());
    await captura(p, `acceso-unico-bulwark-${donde}`);

    // Otra persona en el mismo navegador, con Roundcube: no queda nada de la sesión anterior.
    await p.goto(`${WEBMAIL_UNICO}/acceso`, { waitUntil: 'networkidle' });
    await accederUnico(p, process.env.MWB_BUZON_ROUNDCUBE, process.env.MWB_CLAVE_ROUNDCUBE);
    await p.waitForURL(/\/roundcube\/\?_task=mail/, { timeout: 30000 }).catch(() => {});
    const roundcube = await p.getByText(process.env.MWB_ASUNTO_ROUNDCUBE).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
    const deBulwark = (await c.cookies()).filter((k) => /^jmap_session/.test(k.name));
    comprobar(`acceso único (${donde}): el buzón con Roundcube llega a su bandeja de Roundcube, sin la sesión de Bulwark`,
      roundcube && deBulwark.length === 0, `${p.url()} ${deBulwark.map((k) => k.name).join()}`);
    await captura(p, `acceso-unico-roundcube-${donde}`);
    await p.goto(`${WEBMAIL_UNICO}/`, { waitUntil: 'load' });
    comprobar(`acceso único (${donde}): al volver a la raíz sigue en Roundcube`,
      /\/roundcube\//.test(p.url()), p.url());
    // La orden de «Cerrar sesión» de Roundcube: su enlace, sin el token, no la cierra.
    // Roundcube descarta las órdenes mientras carga la lista (rcmail.busy).
    await p.waitForFunction(() => window.rcmail?.commands?.logout === true && !window.rcmail.busy, null, { timeout: 15000 }).catch(() => {});
    await p.evaluate(() => window.rcmail.command('logout'));
    await p.waitForURL(`${WEBMAIL_UNICO}/acceso`, { timeout: 15000 }).catch(() => {});
    comprobar(`acceso único (${donde}): al cerrar la sesión vuelve a la misma pantalla`,
      p.url() === `${WEBMAIL_UNICO}/acceso`, p.url());
    await c.close();
  }
  const cambio = await nuevoContexto();
  const [unaPestana, otraPestana] = [await cambio.newPage(), await cambio.newPage()];
  await acceder(unaPestana, WEBMAIL, { recordar: true });
  await bandejaVisible(unaPestana);
  await cerrarGuia(unaPestana);
  await otraPestana.goto(`${WEBMAIL}/`, { waitUntil: 'load' });
  comprobar('con «Recordarme», otra pestaña abre la bandeja sin volver a acceder', await bandejaVisible(otraPestana), otraPestana.url());
  // La primera pestaña del ensayo sigue en la bandeja desde la guía.
  if (!/\/mail/.test(pagina.url()) || (await pagina.locator('#password').count())) await acceder(pagina, WEBMAIL);
  await bandejaVisible(pagina);
  await cerrarGuia(pagina);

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
      [pagina, unaPestana, otraPestana].every((p) => EN_ACCESO_RE.test(p.url())),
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
    EN_ACCESO_RE.test(unaPestana.url()) && motor.filter((m) => m.t >= t0 && m.estado === 401).length === rechazos.length, unaPestana.url());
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
