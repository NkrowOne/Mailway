// Parte del ensayo de Bulwark (deploy/bulwark/prueba.sh) con un Chromium real
// (Playwright): acceso en la pantalla del cliente, bandeja de entrada por JMAP
// directo al motor (CORS y CSP de verdad), «Mi buzón» en la barra lateral,
// sin pestaña Seguridad y sin peticiones a terceros. La bienvenida del correo
// web nuevo (bienvenida.js, con el doble del panel de prueba.sh): abajo a la
// derecha con el logotipo del servicio, cada paso resaltando lo suyo sin
// taparlo, Atrás/Siguiente/Empezar, teclado, Esc y ×, la vista anotada una
// vez, el banner de Bulwark oculto mientras tanto, tema oscuro, movimiento
// reducido y móvil; y el aviso cuando un buzón de otro cliente intenta
// acceder. Con MWB_PESTANA_SEGUNDOS mide además qué hace una pestaña abierta
// cuando el panel cambia la contraseña del buzón (cuántos 401 llegan al motor
// desde la IP del usuario).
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
//   MWB_PESTANA_SEGUNDOS    0 para no medir la pestaña abierta
//
// Salida como la del ensayo: «ok - …», «FALLO - …» e «info - …»; código 1 si
// alguna comprobación falla.

'use strict';

const { execFileSync } = require('node:child_process');

const { chromium } = require(process.env.MWB_PLAYWRIGHT || 'playwright');

const PUERTO = process.env.MWB_PUERTO_TRAEFIK;
const WEBMAIL = 'https://webmail.cliente.test';
const WEBMAIL_OTRO = 'https://webmail.otro.test';
const PANEL = `http://127.0.0.1:${process.env.MWB_PUERTO_PANEL}`;
const PROPIOS = new Set(['webmail.cliente.test', 'webmail.otro.test', 'mail.mwb.test']);
const PESTANA_MS = Number(process.env.MWB_PESTANA_SEGUNDOS || 0) * 1000;
const MOVIL = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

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

async function acceder(pagina, webmail) {
  await pagina.goto(`${webmail}/`, { waitUntil: 'networkidle' });
  await pagina.fill('#username', process.env.MWB_BUZON);
  await pagina.fill('#password', process.env.MWB_CLAVE);
  await pagina.click('button[type="submit"]');
}

async function bandejaVisible(pagina) {
  await pagina.waitForURL(/\/mail/, { timeout: 30000 }).catch(() => {});
  return pagina
    .getByText(process.env.MWB_ASUNTO)
    .first()
    .waitFor({ timeout: 30000 })
    .then(() => true, () => false);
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
        `MAP mail.mwb.test 127.0.0.1:${PUERTO}`,
    ],
  });
  const ajenos = new Set();
  const csp = [];
  const errores = [];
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
      p.on('pageerror', (e) => errores.push(`${e.message}`.slice(0, 200)));
      p.on('response', (r) => {
        const url = new URL(r.url());
        if (url.hostname === 'mail.mwb.test') motor.push({ t: Date.now(), estado: r.status(), ruta: `${r.request().method()} ${url.pathname}` });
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
  comprobar('acceso: «Correo gestionado por» y el logotipo de Nubimio, bajo el formulario',
    Boolean(acceso && acceso.texto === 'Correo gestionado por' && acceso.logo && acceso.logo.etiqueta === 'Nubimio' &&
      acceso.logo.color === 'rgb(19, 25, 40)' && acceso.logo.alto === 11 && acceso.caja.t > formulario),
    JSON.stringify(acceso));
  comprobar('acceso: enlaza con nubimio.com en otra pestaña, sin opener',
    Boolean(acceso && acceso.enlaces.length === 1 && acceso.enlaces[0].href === 'https://www.nubimio.com' &&
      acceso.enlaces[0].nueva === 'noopener noreferrer'), JSON.stringify(acceso && acceso.enlaces));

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
  comprobar('Configuración: el logotipo lleva a nubimio.com; debajo, la guía y el soporte',
    Boolean(ajustes && /^Correo gestionado por Nubimio\./.test(ajustes.texto)) &&
      enlacesAjustes === '=https://www.nubimio.com=noopener noreferrer | Guía de la bandeja== | Soporte=mailto:hola@nubimio.com=',
    `${ajustes && ajustes.texto} / ${enlacesAjustes}`);
  const enUnaLinea = await pagina.evaluate(() => {
    const [a, b] = document.getElementById('mailway-nubimio-ajustes').shadowRoot.querySelectorAll('.enlaces > *');
    return Math.round(a.getBoundingClientRect().top) === Math.round(b.getBoundingClientRect().top);
  }).catch(() => false);
  comprobar('Configuración: la guía y el soporte caben en una línea', enUnaLinea);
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
  comprobar('móvil: la línea de Nubimio del acceso cabe, sin desplazamiento horizontal',
    Boolean(accesoMovil && accesoMovil.caja.l >= 0 && accesoMovil.caja.r <= accesoMovil.ancho && !accesoMovil.desborda),
    JSON.stringify(accesoMovil));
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

  comprobar('ninguna violación de la CSP', csp.length === 0, csp.join(' | '));
  comprobar('ningún error de JavaScript en las páginas ni de la bienvenida en la consola', errores.length === 0, errores.join(' | '));
  comprobar('ninguna petición del navegador a terceros', ajenos.size === 0, [...ajenos].join(', '));

  if (PESTANA_MS > 0) {
    await pagina.goBack({ waitUntil: 'networkidle' }).catch(() => {});
    const nuevo = execFileSync('openssl', ['passwd', '-6', `Nueva-${Date.now()}`], { encoding: 'utf8' }).trim();
    const t0 = Date.now();
    // Umbral alto mientras se mide: interesa el ritmo de reintentos, no que el
    // bloqueo de prueba (10 fallos) lo corte a la mitad.
    const r = await jmapAdmin([
      ['x:Security/set', { update: { singleton: { authBanRate: { count: 1000, period: 86400000 } } } }, 'u'],
      ['x:Action/set', { create: { r: { '@type': 'ReloadSettings' } } }, 'r'],
      ['x:Account/set', { update: { [process.env.MWB_CUENTA_ID]: { 'credentials/0/secret': nuevo } } }, 'a'],
    ]);
    comprobar('el panel cambia la contraseña del buzón con la pestaña abierta', Boolean(r.methodResponses?.[2]?.[1]?.updated));
    await pagina.waitForTimeout(PESTANA_MS);
    const despues = motor.filter((m) => m.t >= t0);
    const rechazos = despues.filter((m) => m.estado === 401);
    const minutos = PESTANA_MS / 60000;
    console.log(
      `info - pestaña abierta ${PESTANA_MS / 1000} s tras el cambio: ${rechazos.length} respuestas 401 del motor ` +
        `(${(rechazos.length / minutos).toFixed(1)} por minuto) desde la IP del usuario; ` +
        `instantes (s): ${rechazos.map((m) => Math.round((m.t - t0) / 1000)).join(' ')}`,
    );
    const porRuta = {};
    for (const m of rechazos) porRuta[m.ruta] = (porRuta[m.ruta] || 0) + 1;
    console.log(`info - 401 por petición: ${JSON.stringify(porRuta)}`);
    const enAcceso = /\/login/.test(pagina.url());
    console.log(`info - la pestaña ${enAcceso ? 'vuelve a la pantalla de acceso' : `sigue en ${new URL(pagina.url()).pathname} reintentando`}`);
    const aviso = await pagina.getByText(/Conexión perdida/).count();
    if (aviso) console.log('info - aviso visible: «Conexión perdida. Intentando reconectar…»');
  }

  await navegador.close();
  process.exit(fallos > 0 ? 1 : 0);
})().catch((err) => {
  console.log(`FALLO - el navegador no pudo completar la prueba: ${err.message.split('\n')[0]}`);
  process.exit(1);
});
