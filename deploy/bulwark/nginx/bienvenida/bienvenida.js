/*
 * Lo que Mailway añade a Bulwark: la guía del correo (la bienvenida, en
 * lugar del aviso y del recorrido de Bulwark), el aviso de acceso desde el webmail de
 * otra empresa, el cierre de la sesión cuando la contraseña deja de valer o
 * por inactividad, Nubimio con «Cambiar contraseña» en Configuración, el
 * paso a Roundcube, varias cuentas en el mismo navegador, alinear
 * una imagen sin mover el texto y unos textos de Bulwark más cortos.
 *
 * La pasarela de Bulwark (deploy/bulwark/nginx) añade este script a cada
 * página. Es de Mailway, no de Bulwark: no modifica su código, solo pinta
 * encima, aislado en un Shadow DOM para que sus estilos no se mezclen, y
 * mira las peticiones que hace (envuelve fetch y XMLHttpRequest).
 *
 * - Bienvenida: cuando la bandeja está lista pregunta a /_mailway/bienvenida
 *   (la pasarela sabe quién ha accedido por una cookie firmada y pregunta al
 *   panel). «Hemos renovado tu correo web» solo se muestra a los
 *   buzones que ya existían cuando su empresa pasó a Bulwark, y una sola vez:
 *   al cerrarla o terminarla se avisa al panel y no vuelve a salir en ningún
 *   dispositivo. A los demás, la primera vez, la misma guía con «Te damos la
 *   bienvenida a tu correo», cuando Bulwark mostraría su aviso (ver «Aviso y
 *   recorrido de Bulwark»).
 * - Acceso: si el webmail rechaza a alguien que ha escrito bien su contraseña
 *   porque su buzón es de otra empresa (cabecera X-Mailway-Acceso de la
 *   pasarela), se le explica en vez de dejarle con «contraseña incorrecta».
 * - Sesión: cuando el servidor de correo deja de aceptar la contraseña (se ha
 *   cambiado en «Mi buzón» o el buzón se ha suspendido), o tras 30 minutos
 *   sin actividad en una sesión sin «Recordarme», se cierra la sesión y se
 *   vuelve al acceso con un aviso, como en Roundcube (ver «Sesión con el
 *   servidor de correo»).
 * - Nubimio, la empresa que da el servicio: «Ofrecido por nubimio_» bajo el
 *   formulario de acceso y al pie de las carpetas y, en Configuración, su
 *   bloque con la guía del correo (la misma bienvenida, a petición),
 *   «Cambiar contraseña» y «Llaves de acceso» (el «Mi buzón» del cliente, que
 *   da el panel), soporte y su web.
 * - Roundcube: mientras se ofrezca, «Usar Roundcube» en Configuración y en la
 *   pantalla de acceso lleva a Roundcube en /roundcube/
 *   (/_mailway/usar-roundcube, que lo recuerda con una cookie). Si se ofrece
 *   lo dice la pasarela en la etiqueta de este script
 *   (data-diseno-anterior="1"): los enlaces salen con la página, sin esperar
 *   a otra petición, y sin esa marca no salen.
 * - Varias cuentas: sin la copia de la lista de cuentas en el servidor de
 *   Bulwark ni, al añadir otra, la llave de acceso o «Usar Roundcube», que
 *   abren una sesión nueva en lugar de sumarla (ver «Varias cuentas»).
 * - Ajustes: si POST /api/settings lo rechaza por tamaño, se avisa sin leer
 *   el contenido ni modificar la respuesta o los datos de Bulwark.
 * - Textos: el aviso para activar las notificaciones en segundo plano, en una
 *   frase, y «Recordarme durante 7 días» (ver «Textos de Bulwark, más
 *   cortos»).
 * - Lo que tenía Roundcube (ver «Lo que tenía Roundcube, en Bulwark»): el
 *   nombre y la dirección junto al avatar, «Correo» para volver desde el
 *   calendario, los contactos o Configuración, «Ofrecido por nubimio_» al pie
 *   de las carpetas, «Insertar imagen» en el redactor y «Usar llave de
 *   acceso» en la pantalla de acceso. Los colores del modo oscuro van aparte,
 *   en tema.css.
 *
 * Usa los colores de Bulwark (sus variables --color-*), así que sigue el tema
 * claro u oscuro y el color del webmail de cada cliente, y lo firma el
 * servicio con su logotipo (Ajustes → Correo web), no el cliente.
 *
 * Los elementos que resalta son los mismos que usa el recorrido de Bulwark
 * (data-tour) y, donde no los marca (su diseño de móvil y la barra superior
 * de Mountain View), la barra inferior, el buscador, el botón del menú, el
 * menú «Apps» y «Configuración» por sus propios atributos. Si una versión de
 * Bulwark los cambia, el paso se muestra sin resaltar nada.
 */
(function () {
  'use strict';

  // La etiqueta que añade la pasarela; solo se puede leer ahora, mientras el
  // script se ejecuta por primera vez.
  var etiqueta = document.currentScript;
  var CON_ROUNDCUBE = Boolean(etiqueta && etiqueta.getAttribute('data-diseno-anterior') === '1');

  // Solo en la página principal: nunca dentro de un marco del propio webmail.
  if (window.__mailwayBienvenida || window.top !== window.self) return;
  window.__mailwayBienvenida = true;

  var RUTA = '/_mailway/bienvenida';
  var SESION_VISTA = 'mailway.bienvenida.cerrada';
  // Por debajo de este ancho Bulwark pasa a su diseño de móvil: su
  // PHONE_BELOW, 600 px en rem (37.5rem desde la 1.21; en la 1.17 era su
  // «md», 768 px). La misma consulta que la suya, que mide en rem.
  var MOVIL = '(width < 37.5rem)';
  // Separación entre la tarjeta, los bordes y lo que resalta.
  var HUECO = 12;

  function consulta(media) {
    return Boolean(window.matchMedia && window.matchMedia(media).matches);
  }
  function tactil() {
    return consulta('(pointer: coarse)');
  }
  function menosMovimiento() {
    return consulta('(prefers-reduced-motion: reduce)');
  }
  function disenoMovil() {
    return consulta(MOVIL);
  }

  /* ------------------------------- Utilidades ------------------------------- */

  function el(etiqueta, atributos, hijos) {
    var nodo = document.createElement(etiqueta);
    for (var k in atributos || {}) {
      if (k === 'texto') nodo.textContent = atributos[k];
      else if (k.indexOf('on') === 0) nodo.addEventListener(k.slice(2), atributos[k]);
      else nodo.setAttribute(k, atributos[k]);
    }
    (hijos || []).forEach(function (h) {
      if (h) nodo.appendChild(typeof h === 'string' ? document.createTextNode(h) : h);
    });
    return nodo;
  }

  function oscuro() {
    return document.documentElement.classList.contains('dark');
  }

  /** ¿Se ve el elemento? (en pantalla, con tamaño y sin ocultar). */
  function visible(nodo) {
    if (!nodo || !nodo.isConnected) return false;
    var r = nodo.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
      r.top < window.innerHeight && r.left < window.innerWidth)) return false;
    var estilo = window.getComputedStyle(nodo);
    return estilo.visibility !== 'hidden' && estilo.opacity !== '0';
  }

  function primeroVisible(selectores) {
    for (var i = 0; i < selectores.length; i++) {
      var nodos = document.querySelectorAll(selectores[i]);
      for (var j = 0; j < nodos.length; j++) if (visible(nodos[j])) return nodos[j];
    }
    return null;
  }

  /** ¿Está escribiendo? Entonces no se le quita el foco. */
  function escribiendo() {
    var activo = document.activeElement;
    if (!activo || activo === document.body) return false;
    return activo.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(activo.tagName);
  }

  /** Barra de navegación inferior de Bulwark (móvil y tableta), si se ve. */
  function barraInferior() {
    var barra = document.querySelector('nav[data-mobile-navigation]');
    return visible(barra) ? barra.getBoundingClientRect() : null;
  }

  /* -------------------------------- Estilos -------------------------------- */

  var CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box}',
    '[hidden]{display:none!important}',
    '.tarjeta{position:fixed;right:20px;bottom:20px;z-index:2147483000;width:372px;max-width:calc(100vw - 24px);',
    'max-height:calc(100vh - 24px);overflow:auto;overscroll-behavior:contain;',
    'background:var(--color-popover,#fff);color:var(--color-popover-foreground,#111);',
    'border:1px solid var(--color-border,rgba(0,0,0,.12));border-radius:16px;',
    'box-shadow:0 24px 60px rgba(11,15,28,.28),0 2px 8px rgba(11,15,28,.1);',
    'font:14px/1.5 var(--font-sans,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);',
    '-webkit-font-smoothing:antialiased;',
    'opacity:0;transform:translateY(8px) scale(.985);',
    'transition:opacity .2s ease-out,transform .24s cubic-bezier(.23,1,.32,1),left .24s cubic-bezier(.23,1,.32,1),top .24s cubic-bezier(.23,1,.32,1)}',
    '.tarjeta.portada{width:440px}',
    '.tarjeta.abierta{opacity:1;transform:none}',
    '.tarjeta.oculta{display:none}',
    '.cabecera{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 12px 0 18px;min-height:46px}',
    '.portada .cabecera{padding:18px 16px 0 24px}',
    // La ilustración de la portada: una bandeja en la noche de Nubimio, con su cursor.
    '.escena{display:block;width:100%;height:auto;background:#131928}',
    // La posición, en cada paso: su icono y «Paso 1 de 6».
    '.guia{display:flex;align-items:center;gap:10px;min-width:0}',
    '.ficha{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:10px;',
    'background:var(--color-muted,#eef0f4);color:var(--color-foreground,#131928)}',
    // «Mailway» con el símbolo de Nubimio, como en la barra superior.
    '.servicio{display:flex;align-items:center;gap:9px;font:650 19px/1.3 "Figtree Mailway",var(--font-sans,system-ui,sans-serif);',
    'letter-spacing:-.025em;color:var(--color-popover-foreground,#131928)}',
    '.servicio svg{display:block;width:28px;height:28px}',
    // Teclas de verdad, no letras dentro de la frase.
    'kbd{display:inline-grid;place-items:center;min-width:26px;height:26px;padding:0 7px;border-radius:7px;',
    'font:600 13px/1 "Figtree Mailway",var(--font-sans,system-ui,sans-serif);',
    'color:var(--color-popover-foreground,#131928);background:var(--color-background,#fff);',
    'border:1px solid var(--color-border,rgba(0,0,0,.16));',
    'box-shadow:0 2px 0 var(--color-border,rgba(0,0,0,.16))}',
    '.teclas{display:grid;grid-template-columns:1fr;gap:10px 16px;margin:12px 0 0;padding:12px 14px 13px;list-style:none;border-radius:12px;',
    'background:var(--color-muted,#f1f3f7);color:var(--color-popover-foreground,#131928);font-size:13px}',
    '.teclas.varias{grid-template-columns:1fr 1fr}',
    '.teclas li{display:flex;align-items:center;gap:10px;min-width:0}',
    '.marca{display:flex;align-items:center;gap:10px;min-width:0}',
    '.marca img{display:block;max-height:28px;max-width:150px;width:auto;height:auto;object-fit:contain}',
    '.placa{display:block;padding:5px 8px;border-radius:8px;background:#fff;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06)}',
    '.placa img{max-height:22px}',
    '.nubimio{display:block;height:22px;width:auto;aspect-ratio:4137/874;color:#131928}',
    '.nubimio.en-oscuro{color:#f4f4f7}',
    '.nubimio-cursor{animation:mw-cursor 1.05s steps(1,end) 4}',
    '@keyframes mw-cursor{0%{opacity:1}50%{opacity:0}100%{opacity:1}}',
    '@media (prefers-reduced-motion:reduce){.nubimio-cursor{animation:none}}',
    '@media (forced-colors:active){.nubimio{color:CanvasText}.nubimio-cursor{fill:CanvasText}}',
    '.iniciales{display:flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;border-radius:8px;',
    'font-weight:600;font-size:12px;background:var(--color-primary,#0f766e);color:var(--color-primary-foreground,#fff)}',
    '.nombre{font-weight:600;font-size:13px;color:var(--color-muted-foreground,#555);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.cerrar{flex:none;display:flex;align-items:center;justify-content:center;width:32px;height:32px;margin:0;padding:0;',
    'border:0;border-radius:8px;background:transparent;color:var(--color-muted-foreground,#555);cursor:pointer}',
    '.cerrar:hover{background:var(--color-muted,rgba(0,0,0,.06));color:var(--color-foreground,#111)}',
    '.cuerpo{padding:12px 18px 4px}',
    '.portada .cuerpo{padding:14px 24px 4px}',
    '.paso{margin:0;font-size:12.5px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--color-muted-foreground,#666)}',
    'h2{margin:0 0 6px;font:700 18px/1.3 "Figtree Mailway",var(--font-sans,system-ui,sans-serif);color:var(--color-popover-foreground,#111);',
    'letter-spacing:-.02em;text-wrap:balance}',
    '.portada h2{font-size:23px;line-height:1.2;letter-spacing:-.028em;margin-bottom:8px}',
    '.portada .texto{font-size:15px}',
    '.aviso h2{font-size:16px}',
    '.texto{margin:0;color:var(--color-muted-foreground,#444)}',
    '.texto+.texto{margin-top:8px}',
    'a{color:var(--color-primary,#0f766e);text-decoration:underline;text-underline-offset:2px;border-radius:3px;white-space:nowrap}',
    '.pie{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 16px 16px 18px}',
    '.portada .pie{padding:18px 24px 24px}',
    '.portada .acciones{margin-left:0}',
    '.puntos{display:flex;gap:6px}',
    '.puntos span{width:6px;height:6px;border-radius:50%;background:var(--color-border,rgba(0,0,0,.18));transition:width .18s}',
    '.puntos span.actual{width:16px;border-radius:3px;background:var(--color-primary,#0f766e)}',
    '.acciones{display:flex;gap:8px;margin-left:auto}',
    'button.boton{font:inherit;font-weight:500;font-size:13px;min-height:34px;padding:0 14px;border-radius:9px;cursor:pointer;',
    'border:1px solid transparent;white-space:nowrap}',
    '.primario{background:var(--color-primary,#0f766e);color:var(--color-primary-foreground,#fff)}',
    '.primario:hover{filter:brightness(1.06)}',
    '.secundario{background:transparent;color:var(--color-foreground,#111);border-color:var(--color-border,rgba(0,0,0,.15))}',
    '.secundario:hover{background:var(--color-muted,rgba(0,0,0,.05))}',
    'button:focus-visible,a:focus-visible{outline:2px solid var(--color-ring,var(--color-primary,#0f766e));outline-offset:2px}',
    // La página, atenuada mientras se ve la guía: con un objetivo la atenúa la
    // sombra del propio anillo, que deja a la luz lo que señala el paso.
    '.velo{position:fixed;inset:0;z-index:2147482998;background:rgba(11,15,28,.52);opacity:0;transition:opacity .2s ease-out}',
    '.velo.activo{opacity:1}',
    '.velo.con-foco{background:transparent}',
    '.foco{position:fixed;z-index:2147482999;pointer-events:none;border-radius:12px;',
    'box-shadow:0 0 0 2px #0bb5d8,0 0 0 6px rgba(11,181,216,.28),0 0 0 200vmax rgba(11,15,28,.52);',
    'transition:left .2s ease-out,top .2s ease-out,width .2s ease-out,height .2s ease-out,border-radius .2s ease-out,opacity .15s;opacity:0}',
    '.foco.activo{opacity:1}',
    '.aviso .cuerpo{padding-bottom:16px}',
    '.etiqueta{color:var(--color-muted-foreground,#555)}.etiqueta svg{flex:none}',
    // Móvil: hoja a todo el ancho, encima de la barra inferior de Bulwark
    // (la distancia al borde la pone colocar()); botones de dedo.
    // A lo ancho, solo donde el script la coloca como hoja (MOVIL): si no
    // coincidieran, entre 600 y 767 px se saldría por un lado.
    '@media ' + MOVIL + '{.tarjeta,.tarjeta.portada{left:12px;right:12px!important;width:auto;max-width:none}}',
    // Móvil en horizontal: sin el dibujo, para que quepan los botones.
    '@media (max-height:480px){.escena{display:none}}',
    '@media (max-width:767px){',
    '.cerrar{width:40px;height:40px}button.boton{min-height:44px;padding:0 16px}.pie{padding:12px 14px 14px 18px}',
    '.portada .cabecera{padding:14px 12px 0 20px}.portada .cuerpo{padding:10px 20px 4px}.portada .pie{padding:14px 20px 20px}',
    '.portada .acciones{flex:1}.portada .acciones .boton{flex:1}',
    '.aviso{bottom:calc(12px + env(safe-area-inset-bottom,0px))}}',
    '@media (prefers-reduced-motion:reduce){.tarjeta,.foco,.velo,.puntos span{transition:none}.tarjeta{transform:none}}',
    '@media (forced-colors:active){.tarjeta{border:1px solid CanvasText}.foco{outline:3px solid Highlight;outline-offset:2px}}',
    '@media print{:host{display:none}}',
  ].join('');

  /* ------------------------------ Contenedor ------------------------------- */

  var raiz = null;

  function raizSombra() {
    if (raiz) return raiz;
    var anfitrion = el('div', { id: 'mailway-bienvenida' });
    document.body.appendChild(anfitrion);
    raiz = anfitrion.attachShadow({ mode: 'open' });
    raiz.appendChild(el('style', { texto: CSS }));
    return raiz;
  }

  var ICONO_CERRAR =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  function botonCerrar(etiqueta, alPulsar) {
    var b = el('button', { type: 'button', class: 'cerrar', 'aria-label': etiqueta, title: 'Cerrar', onclick: alPulsar });
    b.innerHTML = ICONO_CERRAR;
    return b;
  }

  /** Solo imágenes incrustadas (data URL) de los tipos que admite el panel. */
  function logoValido(url) {
    return typeof url === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : null;
  }

  function iniciar(nombre) {
    var palabras = String(nombre || '').trim().split(/\s+/).filter(Boolean);
    var letras = palabras.length > 1 ? palabras[0][0] + palabras[1][0] : (palabras[0] || '?').slice(0, 2);
    return letras.toUpperCase();
  }

  /*
   * Logotipo de Nubimio («nubimio_»), la empresa que da el servicio: el de su
   * repositorio (src/components/sitio/Marca.astro), en vector. Las letras van
   * en su tinta (#131928) o, con el tema oscuro, en su claro (#f4f4f7); el
   * guion es su cursor cian y parpadea 4 veces al aparecer, como en su web
   * (sin fundido, 1,05 s por ciclo; nunca con «reducir movimiento»).
   */
  var NUBIMIO_LETRAS =
    'M0 723.2V223.2H123.4L128.5 291.2Q153 252.2 191.2 231.7Q229.5 211.2 279.5 211.2Q339.7 211.2 382.5 235.2Q425.3 259.2 447.8 309.7Q470.2 360.2 470.2 440.2V723.2H339.7V467.2Q339.7 415.2 327.4 385.7Q315.2 356.2 292.7 344.2Q270.3 332.2 240.7 331.2Q187.7 330.2 159.1 363.7Q130.6 397.2 130.6 461.2V723.2Z M760.4 735.2Q700.2 735.2 657.4 711.2Q614.5 687.2 592.1 636.7Q569.6 586.2 569.6 506.2V223.2H700.2V479.2Q700.2 531.2 712.4 560.7Q724.7 590.2 747.1 602.2Q769.6 614.2 798.1 615.2Q851.2 616.2 880.2 582.7Q909.3 549.2 909.3 485.2V223.2H1039.9V723.2H916.4L911.3 655.2Q885.8 693.2 847.6 714.2Q809.3 735.2 760.4 735.2Z M1455.9 735.2Q1402.9 735.2 1362.8 713.2Q1322.8 691.2 1287.4 651.2L1283.3 723.2H1156.4V23.2H1289.5V292.2Q1324.9 253.2 1364.4 232.2Q1403.9 211.2 1455.9 211.2Q1527.7 211.2 1580.2 243.2Q1632.7 275.2 1661.8 334.2Q1691 393.2 1691 473.2Q1691 552.2 1661.8 611.7Q1632.7 671.2 1580.2 703.2Q1527.7 735.2 1455.9 735.2ZM1422.6 618.2Q1460.1 618.2 1489.7 599.2Q1519.4 580.2 1536.5 547.7Q1553.7 515.2 1553.7 473.2Q1553.7 431.2 1537 398.7Q1520.4 366.2 1490.8 347.7Q1461.1 329.2 1423.7 329.2Q1387.3 329.2 1358.7 347.7Q1330.1 366.2 1309.8 398.7Q1289.5 431.2 1289.5 473.2Q1289.5 515.2 1309.8 548.2Q1330.1 581.2 1358.2 599.7Q1386.2 618.2 1422.6 618.2Z M1784.2 723.2V223.2H1914.7V723.2ZM1849.4 161Q1816.1 161 1791.7 137.1Q1767.3 113.2 1767.3 80.5Q1767.3 47.9 1791.7 23.9Q1816.1 0 1849.4 0Q1883.8 0 1907.7 23.9Q1931.6 47.9 1931.6 80.5Q1931.6 113.2 1907.7 137.1Q1883.8 161 1849.4 161Z M2034 723.2V223.2H2151.4L2156.2 289.2Q2178.5 251.2 2213.5 231.2Q2248.4 211.2 2292 211.2Q2350.2 211.2 2390.5 237.2Q2430.7 263.2 2449.2 318.2Q2471.5 266.2 2510.3 238.7Q2549.1 211.2 2599.5 211.2Q2684.9 211.2 2730 266.7Q2775.1 322.2 2774.1 437.2V723.2H2650.9V467.2Q2650.9 415.2 2639.8 385.7Q2628.6 356.2 2609.7 344.2Q2590.8 332.2 2564.6 331.2Q2517.1 330.2 2491.9 363.7Q2466.6 397.2 2466.6 461.2V723.2H2342.5V467.2Q2342.5 415.2 2331.3 385.7Q2320.2 356.2 2301.3 344.2Q2282.3 332.2 2256.1 331.2Q2208.6 330.2 2183.4 363.7Q2158.2 397.2 2158.2 461.2V723.2Z M2885.2 723.2V223.2H3015.8V723.2ZM2950.5 161Q2917.2 161 2892.8 137.1Q2868.4 113.2 2868.4 80.5Q2868.4 47.9 2892.8 23.9Q2917.2 0 2950.5 0Q2984.9 0 3008.7 23.9Q3032.6 47.9 3032.6 80.5Q3032.6 113.2 3008.7 137.1Q2984.9 161 2950.5 161Z M3375.1 735.2Q3297.6 735.2 3237.4 701.7Q3177.2 668.2 3143.1 609.2Q3108.9 550.2 3108.9 473.2Q3108.9 396.2 3142.6 337.2Q3176.2 278.2 3236.4 244.7Q3296.6 211.2 3373.1 211.2Q3451.6 211.2 3511.3 244.7Q3571 278.2 3604.6 337.2Q3638.3 396.2 3638.3 473.2Q3638.3 550.2 3605.1 609.2Q3572 668.2 3512.3 701.7Q3452.6 735.2 3375.1 735.2ZM3375.1 617.2Q3413.9 617.2 3442.9 598.7Q3472 580.2 3488.8 547.7Q3505.7 515.2 3505.7 473.2Q3505.7 431.2 3488.8 398.7Q3472 366.2 3441.9 347.7Q3411.8 329.2 3373.1 329.2Q3335.3 329.2 3305.2 347.7Q3275.2 366.2 3258.8 398.2Q3242.5 430.2 3242.5 473.2Q3242.5 515.2 3259.3 547.7Q3276.2 580.2 3306.3 598.7Q3336.4 617.2 3375.1 617.2Z';

  function logoNubimio() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    // marcaVisual se vuelve a pintar si cambia el tema.
    svg.setAttribute('class', oscuro() ? 'nubimio en-oscuro' : 'nubimio');
    svg.setAttribute('viewBox', '0 0 4137 874');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Nubimio');
    svg.setAttribute('translate', 'no');
    var titulo = document.createElementNS(ns, 'title');
    titulo.textContent = 'Nubimio';
    var letras = document.createElementNS(ns, 'path');
    letras.setAttribute('fill', 'currentColor');
    letras.setAttribute('d', NUBIMIO_LETRAS);
    var cursor = document.createElementNS(ns, 'rect');
    cursor.setAttribute('class', 'nubimio-cursor');
    cursor.setAttribute('x', '3667');
    cursor.setAttribute('y', '741');
    cursor.setAttribute('width', '470');
    cursor.setAttribute('height', '133');
    cursor.setAttribute('fill', '#0bb5d8');
    svg.appendChild(titulo);
    svg.appendChild(letras);
    svg.appendChild(cursor);
    return svg;
  }

  /**
   * «Mailway» con el símbolo de Nubimio: el nombre del correo web de quien no
   * ha puesto su marca (deploy/bulwark/marca/mailway/logo.svg), en vector.
   */
  function marcaMailway() {
    var nodo = el('div', { class: 'servicio', translate: 'no' });
    nodo.innerHTML =
      '<svg viewBox="0 0 512 512" aria-hidden="true"><circle cx="256" cy="256" r="256" fill="' + (oscuro() ? '#2d364b' : '#131928') + '"/>' +
      '<path fill="#fff" d="M132.2 314.1V184.3H164.3L165.6 201.9Q172 191.8 181.9 186.5Q191.8 181.1 204.8 181.1Q220.4 181.1 231.6 187.4Q242.7 193.6 248.5 206.7Q254.3 219.8 254.3 240.6V314.1H220.4V247.6Q220.4 234.1 217.3 226.5Q214.1 218.8 208.3 215.7Q202.4 212.6 194.7 212.3Q181 212.1 173.5 220.8Q166.1 229.5 166.1 246.1V314.1Z"/>' +
      '<rect x="275.6" y="317.6" width="119" height="32.1" fill="#0bb5d8"/></svg>';
    nodo.appendChild(el('span', { texto: 'Mailway' }));
    return nodo;
  }

  /**
   * Quién firma la guía: el logotipo del servicio (Ajustes → Correo web), no
   * el del cliente. Sin uno propio, «Mailway» con el símbolo de Nubimio. Con
   * uno propio: el oscuro con el tema oscuro y, si no lo hay, el normal sobre
   * una placa clara; si no carga, sus iniciales y su nombre.
   */
  function marcaVisual(marca) {
    var contenedor = el('div', { class: 'marca' });
    var claro = logoValido(marca.logoClaro);
    var oscuroUrl = logoValido(marca.logoOscuro);
    var url = oscuro() ? oscuroUrl || claro : claro || oscuroUrl;
    if (!url) {
      contenedor.appendChild(marcaMailway());
      return contenedor;
    }
    var conTexto = function () {
      contenedor.replaceChildren(
        el('div', { class: 'iniciales', 'aria-hidden': 'true', texto: iniciar(marca.nombre) }),
        el('span', { class: 'nombre', texto: marca.nombre }),
      );
    };
    var img = el('img', { src: url, alt: marca.nombre });
    img.addEventListener('error', conTexto);
    contenedor.appendChild(oscuro() && url !== oscuroUrl ? el('span', { class: 'placa' }, [img]) : img);
    return contenedor;
  }

  /* ---------------------- Aviso y recorrido de Bulwark --------------------- */

  /*
   * Bulwark trae su propio aviso («Bienvenido a tu buzón», con las teclas
   * dentro de las frases e «Iniciar tour») y un recorrido. Los dos los
   * sustituye esta guía, sin tocar su código:
   *  - tema.css los oculta siempre, así que no llegan a verse;
   *  - que el aviso esté en la página dice que a este titular le toca la
   *    bienvenida (Bulwark lo decide y lo guarda con sus ajustes, también con
   *    «Mostrar en dispositivos nuevos»): se abre la nuestra y, al cerrarla,
   *    se pulsa su ×, que lo deja anotado en su cuenta;
   *  - si se pide el recorrido (Configuración → General, la ventana de los
   *    atajos), se detiene con Esc, como lo haría el titular, y se abre la
   *    guía en la bandeja.
   */
  function avisoDeBulwark() {
    var avisos = document.querySelectorAll('[data-welcome]');
    for (var i = 0; i < avisos.length; i++) {
      // Al cerrarse se queda en la página, transparente, hasta que se
      // desmonta: ya no cuenta.
      if (!avisos[i].classList.contains('opacity-0')) return avisos[i];
    }
    return null;
  }

  function cerrarAvisoDeBulwark() {
    var aviso = avisoDeBulwark();
    var icono = aviso && aviso.querySelector('button svg.tabler-icon-x');
    if (icono) icono.closest('button').click();
  }

  var deteniendoRecorrido = false;

  function sustituirRecorrido() {
    if (deteniendoRecorrido || !document.querySelector('[data-tour-layer]')) return;
    deteniendoRecorrido = true;
    var intentos = 0;
    // Escucha el teclado un instante después de pintarse.
    var detener = setInterval(function () {
      intentos++;
      if (document.querySelector('[data-tour-layer]') && intentos <= 40) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        return;
      }
      clearInterval(detener);
      deteniendoRecorrido = false;
      abrirGuia();
    }, 50);
  }

  /** La guía, a petición: señala la bandeja, así que antes se vuelve a ella. */
  function abrirGuia() {
    if (abierta) return;
    guiaPendiente = true;
    if (bandejaLista() && !enAjustes()) return;
    // Con la navegación de Bulwark: una carga completa cerraría la sesión que
    // no se recuerda.
    var correo = enlaceAlCorreo();
    if (correo) correo.click();
    else location.assign('/');
  }

  /* ------------------------------- Pasos ----------------------------------- */

  // Barra inferior de Bulwark en móvil y tableta: sus enlaces no llevan
  // data-tour; se reconocen por su destino (/es/calendar…).
  function enBarra(destino) {
    return 'nav[data-mobile-navigation] a[href$="/' + destino + '"]';
  }

  // Mountain View en escritorio (el diseño de partida de Mailway) cambia la
  // barra lateral de navegación por una barra superior: «Configuración» (la
  // rueda) y el menú «Apps» (la cuadrícula: correo, calendario, contactos y
  // las apps fijas, como «Mi buzón»). Sus enlaces tampoco llevan data-tour.
  var BARRA_SUPERIOR = 'header[data-mv-topbar]';
  var MENU_APPS = BARRA_SUPERIOR + ' button[aria-haspopup="menu"]:has(> svg.tabler-icon-grid-dots)';
  var AJUSTES_ARRIBA = BARRA_SUPERIOR + ' a[href$="/settings"]';
  var ATAJOS_ARRIBA = BARRA_SUPERIOR + ' button:has(> svg.tabler-icon-keyboard)';
  // Su columna de la derecha: calendario (y tareas) y contactos se abren al
  // lado del correo.
  var COLUMNA = 'nav[data-mv-side-rail]';
  function conColumna() {
    return visible(document.querySelector(COLUMNA + ' button'));
  }

  /* Iconos de línea (Tabler, como los de Bulwark; licencia MIT). */
  function iconoDePaso(trazos) {
    return '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + trazos + '</svg>';
  }
  var ICONOS_PASO = {
    lapiz: iconoDePaso('<path d="M4 20h4L18.5 9.5a2.8 2.8 0 1 0-4-4L4 16v4"/><path d="m13.5 6.5 4 4"/>'),
    lupa: iconoDePaso('<path d="M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0"/><path d="m21 21-6-6"/>'),
    carpeta: iconoDePaso('<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/>'),
    calendario: iconoDePaso('<path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z"/><path d="M16 3v4M8 3v4M4 11h16"/>'),
    teclado: iconoDePaso('<path d="M2 8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"/><path d="M6 10v.01M10 10v.01M14 10v.01M18 10v.01M6 14v.01M18 14v.01M10 14h4"/>'),
    ajustes: iconoDePaso('<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h7M15 18h5"/><path d="M14 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M11 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0"/>'),
  };

  /* La ilustración de la portada: una bandeja con un mensaje a medio escribir. */
  var ESCENA =
    '<svg class="escena" viewBox="0 0 440 156" aria-hidden="true">' +
    '<g transform="translate(56 26)"><rect width="328" height="150" rx="12" fill="#1f2840"/>' +
    '<rect x="14" y="14" width="66" height="22" rx="11" fill="#0bb5d8"/><path d="M36 25h22" stroke="#131928" stroke-width="3.5" stroke-linecap="round"/>' +
    '<g fill="#36415f"><rect x="14" y="50" width="62" height="7" rx="3.5"/><rect x="14" y="68" width="48" height="7" rx="3.5"/>' +
    '<rect x="14" y="86" width="56" height="7" rx="3.5"/><rect x="14" y="104" width="40" height="7" rx="3.5"/></g>' +
    '<path d="M96 0h220a12 12 0 0 1 12 12v138H96z" fill="#f4f4f7"/>' +
    '<rect x="110" y="22" width="204" height="16" rx="8" fill="#dfe2ea"/>' +
    '<circle cx="119" cy="61" r="7" fill="#131928"/><rect x="134" y="57.5" width="52" height="7" rx="3.5" fill="#131928"/><rect x="196" y="57.5" width="92" height="7" rx="3.5" fill="#c3c8d4"/>' +
    '<circle cx="119" cy="85" r="7" fill="#c3c8d4"/><rect x="134" y="81.5" width="40" height="7" rx="3.5" fill="#c3c8d4"/><rect x="196" y="81.5" width="74" height="7" rx="3.5" fill="#dfe2ea"/>' +
    '<circle cx="119" cy="109" r="7" fill="#c3c8d4"/><rect x="134" y="105.5" width="46" height="7" rx="3.5" fill="#c3c8d4"/><rect x="196" y="105.5" width="84" height="7" rx="3.5" fill="#dfe2ea"/></g>' +
    '<g transform="translate(270 66)"><rect width="140" height="80" rx="12" fill="#fff" stroke="#131928" stroke-width="4"/>' +
    '<rect x="16" y="18" width="70" height="7" rx="3.5" fill="#131928"/><rect x="16" y="36" width="106" height="6" rx="3" fill="#c3c8d4"/>' +
    '<rect x="16" y="50" width="44" height="6" rx="3" fill="#c3c8d4"/><rect class="nubimio-cursor" x="66" y="53" width="18" height="5" fill="#0bb5d8"/></g></svg>';

  /*
   * Cada paso dice qué resaltar como una lista de grupos de selectores: de
   * cada grupo se toma el primero que se vea, y se resalta lo que ocupan
   * todos juntos (calendario y contactos van uno junto al otro). Las teclas
   * van aparte del texto, como teclas, y solo donde hay teclado.
   *
   * `modo`: 'cambio' (su empresa ha pasado a Bulwark), 'nuevo' (la primera
   * vez, en lugar del aviso de Bulwark) o 'repaso' (la guía, a petición).
   */
  function pasosPara(datos, modo) {
    var f = datos.funciones || {};
    var ambos = f.calendario && f.contactos;
    var extras = ambos ? ', con calendario y contactos' : f.calendario ? ', con calendario' : f.contactos ? ', con contactos' : '';
    var cambio = modo === 'cambio';
    var conTeclado = function (movil) { return !movil && !tactil(); };
    var portadas = {
      cambio: {
        titulo: 'Hemos renovado tu correo web',
        texto: 'Tu correo ahora usa Bulwark' + extras + '. Tus mensajes y carpetas se conservan.',
        secundario: 'Omitir',
        principal: 'Ver la guía',
      },
      nuevo: {
        titulo: 'Te damos la bienvenida a tu correo',
        texto: 'Conoce en un minuto las funciones principales: escribir, buscar y organizar tus mensajes.',
        secundario: 'Ahora no',
        principal: 'Ver la guía',
      },
      repaso: {
        titulo: 'Guía del correo',
        texto: 'Las funciones principales de tu correo, paso a paso.',
        secundario: 'Cerrar',
        principal: 'Empezar la guía',
      },
    };
    var portada = portadas[modo];
    var pasos = [
      {
        titulo: portada.titulo,
        texto: function () { return [portada.texto]; },
        secundario: portada.secundario,
        principal: portada.principal,
      },
      {
        titulo: 'Escribe un mensaje',
        icono: 'lapiz',
        texto: function (movil) {
          return [conTeclado(movil)
            ? 'Pulsa «Redactar» para empezar un mensaje nuevo.'
            : 'Pulsa el botón del lápiz para empezar un mensaje nuevo.'];
        },
        teclas: [['C', 'Redactar desde el teclado']],
        objetivo: [['[data-tour="compose-button"]']],
      },
      {
        titulo: 'Busca en tu correo',
        icono: 'lupa',
        texto: function () {
          return ['Encuentra un mensaje por su remitente, su asunto o su contenido.'];
        },
        teclas: [['/', 'Ir al buscador']],
        objetivo: [['[data-tour="search-input"]', '[data-mobile-mail-search]', '[data-tour="nav-search"]']],
      },
      {
        titulo: 'Organiza tus mensajes',
        icono: 'carpeta',
        texto: function (movil) {
          return [movil
            ? 'Las carpetas están en el menú. Desliza un mensaje para archivarlo o eliminarlo; mantenlo pulsado para ver más opciones.'
            : 'Arrastra un mensaje a una carpeta o pulsa sobre él con el botón derecho para archivarlo, moverlo o marcarlo como correo no deseado.'];
        },
        objetivo: [['[data-tour="sidebar"]', '[data-sidebar-toggle]']],
      },
    ];
    if (f.calendario || f.contactos) {
      var grupos = [];
      if (f.calendario) grupos.push(['[data-tour="nav-calendar"]', enBarra('calendar'), COLUMNA + ' button:first-of-type']);
      if (f.contactos) grupos.push(['[data-tour="nav-contacts"]', enBarra('contacts'), COLUMNA + ' button:last-of-type']);
      // Sin la columna, los dos están en el mismo menú: se resalta una vez.
      grupos[0].push(MENU_APPS);
      pasos.push({
        titulo: ambos ? 'Calendario y contactos' : f.calendario ? 'Tu calendario' : 'Tus contactos',
        icono: 'calendario',
        texto: function (movil) {
          var abre = ambos ? 'Ábrelos' : 'Ábrelo';
          var lineas = [movil
            ? (ambos ? 'Están' : 'Está') + ' en la barra inferior, junto a tu correo.'
            : conColumna()
              ? abre + ' al lado de tu correo, sin salir de la bandeja. En el menú «Apps», arriba, ocupan toda la pantalla.'
              : visible(document.querySelector(BARRA_SUPERIOR))
                ? (ambos ? 'Están' : 'Está') + ' en el menú «Apps», arriba a la derecha.'
                : (ambos ? 'Están' : 'Está') + ' en la barra lateral, junto a tu correo.'];
          if (cambio && f.contactos) {
            lineas.push('Tus contactos y grupos de Roundcube se importarán en «Contactos».');
          }
          return lineas;
        },
        objetivo: grupos,
      });
    }
    // Solo con teclado, y solo si la barra tiene el botón que los enseña.
    if (!disenoMovil() && !tactil() && primeroVisible([ATAJOS_ARRIBA])) {
      pasos.push({
        titulo: 'Atajos de teclado',
        icono: 'teclado',
        texto: function () { return ['Con una sola tecla, desde la bandeja o con un mensaje abierto.']; },
        teclas: [['C', 'Redactar'], ['R', 'Responder'], ['/', 'Buscar'], ['F', 'Reenviar'], ['E', 'Archivar'], ['?', 'Ver todos']],
        objetivo: [[ATAJOS_ARRIBA]],
      });
    }
    pasos.push({
      titulo: 'Personaliza tu correo',
      icono: 'ajustes',
      texto: function () {
        return [
          'En «Configuración» tienes tu firma, la respuesta automática («Ausencia») y el modo oscuro.',
          cambio ? 'Tus firmas de Roundcube se importarán en «Configuración».' : 'Allí puedes volver a abrir esta guía.',
        ];
      },
      enlace: datos.miBuzonUrl ? { antes: 'Tu contraseña se cambia en «', texto: 'Mi buzón', url: datos.miBuzonUrl, despues: '».' } : null,
      objetivo: [['[data-tour="nav-settings"]', enBarra('settings'), AJUSTES_ARRIBA]],
      principal: modo === 'repaso' ? 'Terminar' : 'Empezar',
      final: true,
    });
    return pasos;
  }

  /** Lo que ocupa lo que resalta el paso (la unión de sus grupos), o null. */
  function zonaDe(paso) {
    if (!paso || !paso.objetivo) return null;
    var zona = null;
    var forma = null;
    paso.objetivo.forEach(function (grupo) {
      var nodo = primeroVisible(grupo);
      if (!nodo) return;
      var r = nodo.getBoundingClientRect();
      if (!zona) {
        zona = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        forma = nodo;
      } else {
        zona = {
          left: Math.min(zona.left, r.left),
          top: Math.min(zona.top, r.top),
          right: Math.max(zona.right, r.right),
          bottom: Math.max(zona.bottom, r.bottom),
        };
        forma = null;
      }
    });
    if (zona) zona.redondo = Boolean(forma && esRedondo(forma));
    return zona;
  }

  /** Un botón redondo (el de redactar) se resalta con un anillo redondo. */
  function esRedondo(nodo) {
    var r = nodo.getBoundingClientRect();
    var radio = parseFloat(window.getComputedStyle(nodo).borderTopLeftRadius) || 0;
    return Math.abs(r.width - r.height) < 2 && radio >= r.width / 2 - 1;
  }

  /* ------------------------------- Bienvenida ------------------------------ */

  var abierta = null;

  /** La guía en uno de sus modos (ver pasosPara). Solo la de 'cambio' se anota en el panel. */
  function mostrarBienvenida(datos, modo) {
    var sombra = raizSombra();
    var pasos = pasosPara(datos, modo);
    var actual = 0;
    var cerrada = false;
    var focoAnterior = document.activeElement;

    var velo = el('div', { class: 'velo', 'aria-hidden': 'true' });
    // Pulsar fuera no la cierra ni le quita el foco.
    velo.addEventListener('mousedown', function (e) { e.preventDefault(); });
    var foco = el('div', { class: 'foco', 'aria-hidden': 'true' });
    var marca = marcaVisual(datos.marca);
    var ficha = el('span', { class: 'ficha', 'aria-hidden': 'true' });
    var titulo = el('h2', { id: 'mw-titulo' });
    var texto = el('div', { id: 'mw-texto' });
    var contador = el('p', { class: 'paso' });
    var puntos = el('div', { class: 'puntos', 'aria-hidden': 'true' });
    var acciones = el('div', { class: 'acciones' });
    for (var i = 1; i < pasos.length; i++) puntos.appendChild(el('span'));

    var guia = el('div', { class: 'guia' }, [ficha, contador]);
    var escena = el('div');
    escena.innerHTML = ESCENA;
    var cabecera = el('div', { class: 'cabecera' }, [
      marca,
      guia,
      botonCerrar(modo === 'repaso' ? 'Cerrar la guía' : 'Cerrar la bienvenida', function () { cerrar(); }),
    ]);
    var tarjeta = el(
      'div',
      { class: 'tarjeta', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mw-titulo', 'aria-describedby': 'mw-texto' },
      [
        escena,
        cabecera,
        // Cada paso nuevo se anuncia entero, no solo su botón.
        el('div', { class: 'cuerpo', 'aria-live': 'polite' }, [titulo, texto]),
        el('div', { class: 'pie' }, [puntos, acciones]),
      ],
    );
    tarjeta.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        // Que no le llegue a Bulwark (cerraría su banner o el mensaje abierto).
        e.stopPropagation();
        e.preventDefault();
        cerrar();
      } else if (e.key === 'Tab') {
        // La página está atenuada: el tabulador no sale de la tarjeta.
        var paradas = tarjeta.querySelectorAll('button, a[href]');
        var borde = e.shiftKey ? paradas[0] : paradas[paradas.length - 1];
        if (raiz.activeElement === borde) {
          e.preventDefault();
          paradas[e.shiftKey ? paradas.length - 1 : 0].focus();
        }
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && !e.ctrlKey && !e.metaKey) {
        var destino = actual + (e.key === 'ArrowRight' ? 1 : -1);
        if (destino >= 0 && destino < pasos.length) {
          e.stopPropagation();
          e.preventDefault();
          ir(destino);
        }
      }
    });
    sombra.appendChild(velo);
    sombra.appendChild(foco);
    sombra.appendChild(tarjeta);

    function boton(textoBoton, clase, alPulsar) {
      return el('button', { type: 'button', class: 'boton ' + clase, texto: textoBoton, onclick: alPulsar });
    }

    function colocarFoco(zona, vw, vh) {
      velo.classList.toggle('con-foco', Boolean(zona));
      if (!zona) {
        foco.classList.remove('activo');
        return;
      }
      // La primera vez aparece en su sitio, sin venir de otro.
      var aparece = !foco.classList.contains('activo');
      if (aparece) foco.style.transition = 'none';
      // El anillo, dentro de la pantalla aunque lo resaltado toque el borde
      // (en móvil, «Configuración» llega hasta el borde derecho).
      var margen = 4;
      var izquierda = Math.max(2, zona.left - margen);
      var arriba = Math.max(2, zona.top - margen);
      foco.style.left = izquierda + 'px';
      foco.style.top = arriba + 'px';
      foco.style.width = Math.min(vw - 2, zona.right + margen) - izquierda + 'px';
      foco.style.height = Math.min(vh - 2, zona.bottom + margen) - arriba + 'px';
      foco.style.borderRadius = zona.redondo ? '50%' : '12px';
      if (aparece) {
        void foco.offsetWidth;
        foco.style.transition = '';
      }
      foco.classList.add('activo');
    }

    /*
     * Coloca el anillo sobre lo que resalta el paso y la tarjeta al lado, sin
     * taparlo ni salirse de la pantalla. La portada, en el centro. En el
     * móvil, siempre una hoja a todo el ancho, encima de la barra inferior de
     * Bulwark y, si ahí tapa lo que señala, encima o debajo de ello.
     */
    function colocar() {
      if (cerrada || tarjeta.classList.contains('oculta')) return;
      var zona = zonaDe(pasos[actual]);
      var vw = document.documentElement.clientWidth || window.innerWidth;
      var vh = window.innerHeight;
      colocarFoco(zona, vw, vh);
      if (disenoMovil()) colocarHoja(zona, vh);
      else colocarAlLado(zona, vw, vh);
    }

    function colocarHoja(zona, vh) {
      var barra = barraInferior();
      var abajo = barra ? Math.max(HUECO, vh - barra.top + HUECO) : HUECO;
      var alto = tarjeta.offsetHeight;
      var tapa = function (top) {
        return top < HUECO || top + alto > vh - abajo + 0.5 ||
          Boolean(zona) && zona.top - 8 < top + alto && top < zona.bottom + 8;
      };
      var top = null;
      if (tapa(vh - abajo - alto) && zona) {
        [zona.top - HUECO - alto, zona.bottom + HUECO].forEach(function (candidato) {
          if (top === null && !tapa(candidato)) top = candidato;
        });
      }
      tarjeta.style.left = tarjeta.style.right = '';
      tarjeta.style.top = top === null ? 'auto' : top + 'px';
      // Sin barra inferior, por encima de la zona segura del teléfono.
      tarjeta.style.bottom = top !== null ? 'auto'
        : barra ? abajo + 'px' : 'calc(' + abajo + 'px + env(safe-area-inset-bottom, 0px))';
    }

    function colocarAlLado(zona, vw, vh) {
      var ancho = tarjeta.offsetWidth;
      var alto = tarjeta.offsetHeight;
      var separacion = 16;
      var barra = barraInferior();
      var fondo = (barra ? barra.top : vh) - HUECO;
      var ajustar = function (v, max) { return Math.max(HUECO, Math.min(v, max)); };
      var x = (vw - ancho) / 2;
      var y = (vh - alto) / 2;
      if (zona) {
        var alLado = ajustar(zona.top, fondo - alto);
        var centrada = ajustar((zona.left + zona.right - ancho) / 2, vw - HUECO - ancho);
        var derecha = [zona.right + separacion, alLado];
        var izquierda = [zona.left - separacion - ancho, alLado];
        var debajo = [centrada, zona.bottom + separacion];
        var encima = [centrada, zona.top - separacion - alto];
        // Lo que está en la barra superior, con la tarjeta debajo; lo demás, al lado.
        var enBarraSuperior = zona.bottom <= 72;
        var orden = enBarraSuperior ? [debajo, derecha, izquierda, encima] : [derecha, izquierda, debajo, encima];
        // Si no cabe en ningún sitio, abajo a la derecha.
        x = vw - ancho - 20;
        y = fondo - alto - 8;
        for (var k = 0; k < orden.length; k++) {
          var p = orden[k];
          if (p[0] >= HUECO && p[0] + ancho <= vw - HUECO && p[1] >= HUECO && p[1] + alto <= fondo + 0.5) {
            x = p[0];
            y = p[1];
            break;
          }
        }
      }
      tarjeta.style.right = tarjeta.style.bottom = 'auto';
      tarjeta.style.left = Math.round(x) + 'px';
      tarjeta.style.top = Math.round(Math.max(HUECO, y)) + 'px';
    }

    /** Las teclas del paso, cada una con lo que hace. */
    function listaDeTeclas(teclas) {
      return el('ul', { class: teclas.length > 1 ? 'teclas varias' : 'teclas' }, teclas.map(function (t) {
        return el('li', {}, [el('kbd', { texto: t[0] }), el('span', { texto: t[1] })]);
      }));
    }

    function pintar() {
      var paso = pasos[actual];
      var movil = disenoMovil();
      var portada = actual === 0;
      tarjeta.classList.toggle('portada', portada);
      escena.hidden = marca.hidden = !portada;
      guia.hidden = portada;
      contador.textContent = portada ? '' : 'Paso ' + actual + ' de ' + (pasos.length - 1);
      ficha.innerHTML = paso.icono ? ICONOS_PASO[paso.icono] : '';
      titulo.textContent = paso.titulo;
      texto.replaceChildren();
      paso.texto(movil).forEach(function (linea) {
        texto.appendChild(el('p', { class: 'texto', texto: linea }));
      });
      if (paso.enlace) {
        var parrafo = texto.lastChild;
        parrafo.appendChild(document.createTextNode(' ' + paso.enlace.antes));
        parrafo.appendChild(el('a', { href: paso.enlace.url, target: '_blank', rel: 'noopener', texto: paso.enlace.texto }));
        parrafo.appendChild(document.createTextNode(paso.enlace.despues));
      }
      if (paso.teclas && !movil && !tactil()) texto.appendChild(listaDeTeclas(paso.teclas));
      puntos.hidden = actual === 0;
      Array.prototype.forEach.call(puntos.children, function (p, i) {
        p.className = i === actual - 1 ? 'actual' : '';
      });
      acciones.replaceChildren();
      var principal = boton(paso.principal || 'Siguiente', 'primario', function () {
        if (paso.final) cerrar();
        else ir(actual + 1);
      });
      if (portada) {
        // En la portada, lo que se propone va primero, alineado con el texto.
        acciones.appendChild(principal);
        acciones.appendChild(boton(paso.secundario, 'secundario', function () { cerrar(); }));
      } else {
        acciones.appendChild(boton('Atrás', 'secundario', function () { ir(actual - 1); }));
        acciones.appendChild(principal);
      }
      colocar();
      return principal;
    }

    function ir(indice) {
      actual = Math.max(0, Math.min(pasos.length - 1, indice));
      pintar().focus({ preventScroll: true });
    }

    // Mientras hay un diálogo de Bulwark encima (el editor, un menú modal…),
    // la tarjeta se aparta para no tapar sus botones.
    function vigilar() {
      if (cerrada) return;
      var dialogo = document.querySelector('[data-tour="composer"], [role="dialog"][aria-modal="true"], [role="alertdialog"]');
      var apartar = Boolean(dialogo && visible(dialogo));
      tarjeta.classList.toggle('oculta', apartar);
      velo.hidden = apartar;
      if (apartar) foco.classList.remove('activo');
      else colocar();
    }
    var vigilancia = setInterval(vigilar, 500);
    window.addEventListener('resize', colocar);
    window.addEventListener('scroll', colocar, true);

    // Si cambia el tema mientras se ve, el logotipo que toca.
    var tema = new MutationObserver(function () {
      var nueva = marcaVisual(datos.marca);
      nueva.hidden = marca.hidden;
      cabecera.replaceChild(nueva, marca);
      marca = nueva;
    });
    tema.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    function retirar() {
      cerrada = true;
      abierta = null;
      clearInterval(vigilancia);
      tema.disconnect();
      window.removeEventListener('resize', colocar);
      window.removeEventListener('scroll', colocar, true);
      tarjeta.classList.remove('abierta');
      foco.classList.remove('activo');
      velo.classList.remove('activo', 'con-foco');
      velo.style.pointerEvents = 'none';
      var teniaFoco = raiz.activeElement !== null;
      setTimeout(function () {
        tarjeta.remove();
        foco.remove();
        velo.remove();
      }, menosMovimiento() ? 0 : 200);
      // El foco vuelve a donde estaba, si sigue ahí.
      if (teniaFoco && focoAnterior && focoAnterior !== document.body && focoAnterior.isConnected &&
        typeof focoAnterior.focus === 'function') {
        focoAnterior.focus({ preventScroll: true });
      }
    }

    function cerrar() {
      if (cerrada) return;
      retirar();
      // Con cualquiera de ellas ya se ha visto la guía: el aviso de Bulwark
      // queda cerrado en su cuenta y no se vuelve a mostrar.
      cerrarAvisoDeBulwark();
      if (modo !== 'cambio') return;
      try {
        sessionStorage.setItem(SESION_VISTA, '1');
      } catch (e) {
        /* sin almacenamiento */
      }
      // Una sola vez: el panel lo anota para todos sus dispositivos.
      fetch(RUTA, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(function () {});
    }

    abierta = { retirar: retirar };
    var principal = pintar();
    requestAnimationFrame(function () {
      tarjeta.classList.add('abierta');
      velo.classList.add('activo');
      // Al teclado, la tarjeta; salvo que esté escribiendo en otro sitio.
      if (!escribiendo()) principal.focus({ preventScroll: true });
    });
  }

  /* ------------------------- Cuándo preguntar ------------------------------ */

  /** La pantalla de acceso de Bulwark (no cualquier campo de contraseña de sus ajustes). */
  function pantallaDeAcceso() {
    return Boolean(document.querySelector('input#password[type="password"]') && document.querySelector('input#username'));
  }

  /** El acceso, pero para añadir otra cuenta a la sesión que ya está abierta. */
  function anadiendoCuenta() {
    return /(?:^|[?&])mode=add-account(?:&|$)/.test(location.search);
  }

  /** La bandeja está a la vista (no la pantalla de acceso). */
  function bandejaLista() {
    return Boolean(document.querySelector('[data-tour="email-list"], [data-tour="sidebar"]')) && !pantallaDeAcceso();
  }

  var preguntado = false;
  // «Mi buzón» del cliente (Configuración → «Cambiar contraseña»): lo da el
  // panel con la bienvenida, se muestre o no.
  var miBuzonUrl = null;
  var enlacePedido = false;
  // El panel ha dicho que no toca la del cambio (o no ha respondido): si
  // Bulwark iba a mostrar su aviso, la guía de la primera vez. Una por sesión.
  var sinCambio = false;
  var nuevaVista = false;

  function quizaBienvenida() {
    if (pantallaDeAcceso()) {
      // Ha cerrado sesión (o aún no ha accedido): se preguntará de nuevo por
      // quien acceda; lo que estuviera abierto era de la sesión anterior.
      preguntado = false;
      guiaPendiente = false;
      miBuzonUrl = null;
      enlacePedido = false;
      sinCambio = false;
      nuevaVista = false;
      if (abierta) abierta.retirar();
      return;
    }
    if (guiaPendiente) {
      // La guía pedida desde Configuración se abre al volver a la bandeja.
      if (abierta || !bandejaLista() || enAjustes()) return;
      guiaPendiente = false;
      preguntado = true;
      nuevaVista = true;
      pedirGuia('repaso');
      return;
    }
    if (!preguntado && bandejaLista()) {
      preguntado = true;
      enlacePedido = true;
      cerrarAviso();
      pedirBienvenida({});
    } else if (!enlacePedido && document.querySelector('[data-testid="settings-about"]')) {
      // Configuración sin pasar por la bandeja (una sesión recordada que se
      // abre ahí): solo hace falta el enlace.
      enlacePedido = true;
      pedirBienvenida({ soloEnlace: true });
    } else if (sinCambio && !nuevaVista && !abierta && bandejaLista() && avisoDeBulwark()) {
      nuevaVista = true;
      pedirGuia('nuevo');
    }
  }

  /** Solo enlaces https sin nada que pueda romper el atributo (lo comprueba también la pasarela). */
  function urlSegura(url) {
    return typeof url === 'string' && url.length <= 2000 && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null;
  }

  function pedirDatos(consulta) {
    return fetch(RUTA + consulta, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .catch(function () { return null; })
      .then(function (datos) {
        if (datos) miBuzonUrl = urlSegura(datos.miBuzonUrl) || miBuzonUrl;
        return datos && datos.mostrar === true && datos.marca && typeof datos.marca.nombre === 'string' ? datos : null;
      });
  }

  /** Un momento para que la bandeja termine de pintarse. */
  function mostrarEnBreve(datos, modo) {
    setTimeout(function () {
      if (!abierta && bandejaLista()) mostrarBienvenida(datos, modo);
    }, 600);
  }

  function pedirBienvenida(opciones) {
    pedirDatos('').then(function (datos) {
      if (opciones.soloEnlace) return;
      // Ya cerrada en esta pestaña (el panel la anota, pero el aviso puede no haber llegado).
      if (datos && leer('sessionStorage', SESION_VISTA) !== '1') mostrarEnBreve(datos, 'cambio');
      else sinCambio = true;
    });
  }

  /** La guía ('nuevo' o 'repaso'). No depende del panel: sin él, con lo que se ve en la página. */
  function pedirGuia(modo) {
    pedirDatos('?repaso=1').then(function (datos) {
      mostrarEnBreve(datos || {
        marca: { nombre: 'Mailway' },
        miBuzonUrl: miBuzonUrl,
        funciones: {
          calendario: Boolean(primeroVisible([enBarra('calendar'), COLUMNA + ' button:first-of-type'])),
          contactos: Boolean(primeroVisible([enBarra('contacts'), COLUMNA + ' button:last-of-type'])),
        },
      }, modo);
    });
  }

  /* ------------------------------ Nubimio ---------------------------------- */

  /*
   * Nubimio, la empresa que da el servicio, dentro del correo:
   *  - en la pantalla de acceso, una línea bajo el formulario y, debajo,
   *    «Usar Roundcube» mientras se ofrezca;
   *  - en Configuración, junto a la tarjeta «Acerca de» de Bulwark, su bloque
   *    con la guía del correo (la misma bienvenida, a petición), soporte,
   *    «Usar Roundcube» mientras se ofrezca y su web. Desde la 1.21 esa
   *    tarjeta está en la página «Acerca de», la última de la lista; en la
   *    1.17 iba al pie de la barra lateral de Configuración.
   * Cada uno en su propio Shadow DOM dentro del sitio de Bulwark; si una
   * versión de Bulwark cambia ese sitio, no se pinta nada.
   */
  var NUBIMIO_WEB = 'https://www.nubimio.com';
  var NUBIMIO_SOPORTE = 'mailto:hola@nubimio.com';
  // En la misma pestaña: la pasarela guarda la elección y lleva a /roundcube/.
  var USAR_ROUNDCUBE_URL = '/_mailway/usar-roundcube';
  var guiaPendiente = false;

  var CSS_NUBIMIO = [
    ':host{all:initial;display:block}',
    '*{box-sizing:border-box}',
    '.bloque{font:12px/1.5 var(--font-sans,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);',
    'color:var(--color-muted-foreground,#666);-webkit-font-smoothing:antialiased}',
    '.nubimio{display:block;width:auto;aspect-ratio:4137/874;color:#131928}',
    '.nubimio.en-oscuro{color:#f4f4f7}',
    'a,button{font:inherit;color:inherit;text-decoration:none;border-radius:4px}',
    'a:hover,button:hover{color:var(--color-foreground,#111);text-decoration:underline;text-underline-offset:2px}',
    'a:focus-visible,button:focus-visible{outline:2px solid var(--color-ring,var(--color-primary,#0f766e));outline-offset:2px}',
    'button{background:none;border:0;padding:0;margin:0;cursor:pointer}',
    '.acceso{display:flex;flex-direction:column;align-items:center;gap:6px;margin-top:10px}',
    '.acceso a{display:inline-flex;align-items:center;gap:6px;opacity:.8}',
    '.acceso a:hover{opacity:1;text-decoration:none}',
    '.acceso a.roundcube:hover{text-decoration:underline}',
    '.acceso .nubimio{height:11px}',
    // Alineado con los iconos de las carpetas (--mw-sangria, que mide el script).
    '.carpetas{padding:10px 16px 12px var(--mw-sangria,28px)}',
    '.carpetas a{display:inline-flex;align-items:center;gap:6px;opacity:.8}',
    '.carpetas a:hover{opacity:1;text-decoration:none}',
    '.carpetas .nubimio{height:11px}',
    '.ajustes{padding:10px 12px 12px;border-top:1px solid var(--color-border,rgba(0,0,0,.08))}',
    '.ajustes .logo{display:inline-block;margin-bottom:6px}',
    '.ajustes .nubimio{height:13px}',
    // Uno debajo de otro: en la barra lateral de Configuración no caben tres en una línea.
    '.enlaces{display:flex;flex-direction:column;align-items:flex-start;gap:2px}',
    '.nubimio-cursor{animation:none}',
    '@media (forced-colors:active){.nubimio{color:CanvasText}.nubimio-cursor{fill:CanvasText}}',
  ].join('');

  function bloqueNubimio(id, clase, hijos) {
    var anfitrion = el('div', { id: id, translate: 'no' });
    var sombra = anfitrion.attachShadow({ mode: 'open' });
    sombra.appendChild(el('style', { texto: CSS_NUBIMIO }));
    sombra.appendChild(el('div', { class: 'bloque ' + clase }, hijos));
    return anfitrion;
  }

  /** Bajo el formulario de acceso: «Ofrecido por nubimio_», como en Roundcube. */
  /*
   * La pantalla de acceso llega pintada desde el servidor y React la recorre
   * después («hidratación»). Un nodo añadido antes dentro de lo que pinta
   * Bulwark no coincide con lo que espera, y React rehace la página entera
   * (su error 418; con el equipo cargado pasa a menudo). React marca cada
   * nodo que ya ha recorrido, hijos incluidos, con una propiedad
   * __reactFiber$…: hasta verla no se añade nada dentro.
   */
  function hidratado(nodo) {
    return Boolean(nodo) && Object.keys(nodo).some(function (clave) {
      return clave.indexOf('__reactFiber$') === 0;
    });
  }

  function nubimioEnAcceso() {
    if (!pantallaDeAcceso() || document.getElementById('mailway-nubimio-acceso')) return;
    var formulario = document.querySelector('input#password').closest('form');
    // El pie de Bulwark (empresa del cliente y sus enlaces) va justo después
    // de la tarjeta del formulario; la línea de Nubimio, al final de ese pie.
    // En la 1.22 es .login-footer (en la 1.17, un div «mt-6 … items-center»).
    var pie = null;
    for (var nodo = formulario; nodo && nodo !== document.body; nodo = nodo.parentElement) {
      var siguiente = nodo.nextElementSibling;
      if (
        siguiente &&
        (siguiente.classList.contains('login-footer') ||
          (siguiente.classList.contains('mt-6') && siguiente.classList.contains('items-center')))
      ) {
        pie = siguiente;
        break;
      }
    }
    if (!pie || !hidratado(pie)) return;
    var enlace = el('a', { href: NUBIMIO_WEB, target: '_blank', rel: 'noopener noreferrer' }, ['Ofrecido por', logoNubimio()]);
    pie.appendChild(bloqueNubimio('mailway-nubimio-acceso', 'acceso', [
      enlace,
      CON_ROUNDCUBE && !anadiendoCuenta() ? el('a', { class: 'roundcube', href: USAR_ROUNDCUBE_URL, texto: 'Usar Roundcube' }) : null,
    ]));
  }

  /**
   * En Configuración, después de la tarjeta «Acerca de» (en su página desde la
   * 1.21): guía, «Cambiar contraseña»,
   * soporte, «Usar Roundcube» y web de Nubimio. El enlace a «Mi
   * buzón» se añade en cuanto el panel lo da (puede llegar después de pintar
   * el bloque).
   */
  function nubimioEnAjustes() {
    var acerca = document.querySelector('[data-testid="settings-about"]');
    if (!acerca || !hidratado(acerca.parentElement)) return;
    var existente = document.getElementById('mailway-nubimio-ajustes');
    if (existente) {
      enlaceContrasena(existente.shadowRoot);
      return;
    }
    var guia = el('button', {
      type: 'button',
      texto: 'Guía del correo',
      onclick: abrirGuia,
    });
    // El logotipo lleva a nubimio.com; debajo, la guía y el soporte. Con
    // ellos ya se ve quién da el servicio: sin «Correo gestionado por».
    var web = el('a', { class: 'logo', href: NUBIMIO_WEB, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'nubimio.com' }, [
      logoNubimio(),
    ]);
    var bloque = bloqueNubimio('mailway-nubimio-ajustes', 'ajustes', [
      web,
      el('div', { class: 'enlaces' }, [
        guia,
        el('a', { class: 'soporte', href: NUBIMIO_SOPORTE, texto: 'Soporte' }),
        CON_ROUNDCUBE ? el('a', { class: 'roundcube', href: USAR_ROUNDCUBE_URL, texto: 'Usar Roundcube' }) : null,
      ]),
    ]);
    acerca.insertAdjacentElement('afterend', bloque);
    enlaceContrasena(bloque.shadowRoot);
  }

  /*
   * «Cambiar contraseña» y «Llaves de acceso», entre la guía y el soporte: Bulwark no cambia
   * contraseñas (sin su pestaña Seguridad), se hace en «Mi buzón», que
   * conserva las contraseñas de aplicación y cierra las sesiones del portal.
   * Al cambiarla, esta sesión se cierra sola (ver «Sesión con el servidor de
   * correo»).
   */
  function enlaceContrasena(sombra) {
    if (!miBuzonUrl || !sombra || sombra.querySelector('a.contrasena')) return;
    var enlaces = sombra.querySelector('.enlaces');
    if (!enlaces) return;
    enlaces.insertBefore(
      el('a', { class: 'contrasena', href: miBuzonUrl, target: '_blank', rel: 'noopener', texto: 'Cambiar contraseña' }),
      enlaces.querySelector('a.soporte'),
    );
    // Las llaves de acceso (passkeys) se crean en «Mi buzón», en su sección;
    // con ellas se accede también aquí («Usar llave de acceso»).
    enlaces.insertBefore(
      el('a', { class: 'llaves', href: miBuzonUrl.split('#')[0] + '#llaves-acceso', target: '_blank', rel: 'noopener', texto: 'Llaves de acceso' }),
      enlaces.querySelector('a.soporte'),
    );
  }

  /**
   * El enlace «Correo» de Bulwark: el de la barra lateral (escritorio), el de
   * la barra inferior (móvil) o el nombre del webmail en la barra superior
   * (Mountain View); estos dos, sin ancla data-tour: el que lleva a la raíz o
   * a la de su idioma. Primero el que se ve.
   */
  function enlaceAlCorreo() {
    var candidatos = [].slice.call(document.querySelectorAll(
      'a[data-tour="nav-mail"], nav[data-mobile-navigation] a[href], ' + BARRA_SUPERIOR + ' a[href]'))
      .filter(function (a) {
        if (a.getAttribute('data-tour') === 'nav-mail') return true;
        try {
          return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(new URL(a.href, location.href).pathname);
        } catch (e) {
          return false;
        }
      });
    return candidatos.filter(visible)[0] || candidatos[0] || null;
  }

  /** Configuración está a la vista (su ruta es /<idioma>/settings/...). */
  function enAjustes() {
    return /\/settings(\/|$)/.test(location.pathname);
  }

  /** Si cambia el tema, el logotipo de los bloques pasa a su tinta o a su claro. */
  function temaNubimio() {
    var anfitriones = [].slice.call(document.querySelectorAll('#mailway-nubimio-acceso, #mailway-nubimio-ajustes, .mailway-nubimio-carpetas'));
    anfitriones.forEach(function (anfitrion) {
      var svg = anfitrion.shadowRoot && anfitrion.shadowRoot.querySelector('svg.nubimio');
      if (svg) svg.classList.toggle('en-oscuro', oscuro());
    });
  }

  setInterval(function () {
    nubimioEnAcceso();
    nubimioEnAjustes();
    temaNubimio();
  }, 1000);

  setInterval(quizaBienvenida, 1000);

  /* ------------------------------ Varias cuentas --------------------------- */

  /*
   * Bulwark deja tener varios buzones en este navegador; quién puede entrar y
   * cuántos lo decide la pasarela (mailway.js, «Varias cuentas»). Aquí solo se
   * oculta la copia de la lista de cuentas en su servidor (con sus
   * contraseñas, si se pide), que la política ya apaga y la pasarela cierra.
   *
   * Solo CSS, nunca quitando nodos de React: una hoja adoptada por el
   * documento, que no añade nada al DOM y no se cruza con la hidratación, o,
   * en un navegador sin ellas, una <style> en <head> cuando React ya lo ha
   * recorrido (ver hidratado).
   */
  var CSS_CUENTAS = [
    // La copia de la lista de cuentas, en Configuración → Cuenta (después de
    // su primera sección). La otra «backup», la copia de los ajustes en
    // «Copia de seguridad y restablecer», sigue a la vista.
    '[data-settings-section="profile"] ~ [data-settings-section="backup"]{display:none!important}',
  ].join('');

  var hojaCuentas = null;

  /** La hoja de «Varias cuentas» en el documento (otra vez, si alguien la quita). */
  function instalarHojaCuentas() {
    try {
      if (typeof CSSStyleSheet === 'function' && typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
        Array.isArray(document.adoptedStyleSheets)) {
        if (!hojaCuentas) {
          var hoja = new CSSStyleSheet();
          hoja.replaceSync(CSS_CUENTAS);
          hojaCuentas = hoja;
        }
        if (document.adoptedStyleSheets.indexOf(hojaCuentas) === -1) {
          document.adoptedStyleSheets = document.adoptedStyleSheets.concat([hojaCuentas]);
        }
        return;
      }
    } catch (e) {
      /* sin hojas adoptadas: la <style> de abajo */
    }
    if (document.getElementById('mailway-cuentas') || !hidratado(document.head)) return;
    document.head.appendChild(el('style', { id: 'mailway-cuentas', texto: CSS_CUENTAS }));
  }

  /* ---------------------- Textos de Bulwark, más cortos --------------------- */

  /*
   * El aviso para activar las notificaciones en segundo plano (y su sección
   * en Configuración → Notificaciones) explica el relé de Bulwark: basta con
   * lo que hace. Se cambia el nodo de texto que coincide exactamente, nunca
   * el HTML, y solo dentro de lo que React ya ha recorrido (ver hidratado).
   * React compara con lo que pintó, no con la página, así que no lo vuelve a
   * escribir mientras su texto no cambie; si cambia (otro idioma), se mira de
   * nuevo. Un nodo que React aún no ha recorrido se intenta cada segundo.
   */
  var TEXTOS_CORTOS = {
    'Recibe notificaciones del sistema para correo nuevo cuando este sitio está cerrado. Se entrega a través del relay push de Bulwark; el relay nunca ve el contenido del correo.':
      'Recibe un aviso cuando llegue correo nuevo, aunque tengas el correo cerrado.',
    'Receive system notifications for new mail when this site is closed. Delivered via the Bulwark push relay; the relay never sees mail content.':
      'Get notified when new mail arrives, even with your mail closed.',
    // El recorrido de Bulwark es la guía de Mailway (ver «Aviso y recorrido de Bulwark»).
    'Tour introductorio': 'Guía del correo',
    'Repetir el recorrido guiado por la interfaz': 'Las funciones principales de tu correo, paso a paso',
    'Reiniciar tour': 'Ver la guía',
    'Haz un recorrido por la interfaz': 'Ver la guía del correo',
    'Vuelve a mostrar el banner de bienvenida y el tour la primera vez que inicies sesión en un dispositivo nuevo, incluso si ya los completaste en otro lugar':
      'Mostrar la guía la primera vez que accedas desde un dispositivo nuevo',
  };
  // «Recordarme» dura 7 días como mucho (organisation.session.maxHours de la
  // política de Mailway, server/src/modules/bulwark.ts), como en Roundcube:
  // se dice. Solo la casilla de la pantalla de acceso.
  var TEXTOS_ACCESO = {
    'Recordarme': 'Recordarme durante 7 días',
    'Remember me': 'Remember me for 7 days',
  };
  Object.keys(TEXTOS_ACCESO).forEach(function (corto) {
    TEXTOS_CORTOS[corto] = TEXTOS_ACCESO[corto];
  });
  var TEXTOS_LARGOS = Object.keys(TEXTOS_CORTOS);
  var textosPendientes = [];

  function acortarTexto(nodo) {
    if (!Object.prototype.hasOwnProperty.call(TEXTOS_CORTOS, nodo.nodeValue)) return;
    if (Object.prototype.hasOwnProperty.call(TEXTOS_ACCESO, nodo.nodeValue) &&
      !(nodo.parentElement && nodo.parentElement.closest('form') && pantallaDeAcceso())) return;
    if (hidratado(nodo.parentElement)) nodo.nodeValue = TEXTOS_CORTOS[nodo.nodeValue];
    else if (textosPendientes.indexOf(nodo) === -1) textosPendientes.push(nodo);
  }

  function acortarEn(nodo) {
    if (nodo.nodeType === Node.TEXT_NODE) {
      acortarTexto(nodo);
      return;
    }
    if (nodo.nodeType !== Node.ELEMENT_NODE) return;
    // Casi nada de lo que pinta Bulwark lleva estos textos: se mira de una vez.
    var contenido = nodo.textContent || '';
    if (!TEXTOS_LARGOS.some(function (largo) { return contenido.indexOf(largo) !== -1; })) return;
    var recorrido = document.createTreeWalker(nodo, NodeFilter.SHOW_TEXT);
    for (var texto = recorrido.nextNode(); texto; texto = recorrido.nextNode()) acortarTexto(texto);
  }

  function reintentarTextos() {
    var pendientes = textosPendientes;
    textosPendientes = [];
    pendientes.forEach(function (nodo) {
      if (nodo.isConnected) acortarTexto(nodo);
    });
  }

  instalarHojaCuentas();
  // Antes de que se pinte: el observador corre en cuanto React cambia el DOM.
  new MutationObserver(function (cambios) {
    for (var i = 0; i < cambios.length; i++) {
      if (cambios[i].type === 'characterData') acortarTexto(cambios[i].target);
      else for (var j = 0; j < cambios[i].addedNodes.length; j++) acortarEn(cambios[i].addedNodes[j]);
    }
    sustituirRecorrido();
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  acortarEn(document.body);

  setInterval(function () {
    instalarHojaCuentas();
    reintentarTextos();
  }, 1000);

  /* --------------------------- Aviso de acceso ----------------------------- */

  var avisoAbierto = null;

  var ICONO_AVISO =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/>' +
    '<path d="M12 8v4M12 16h.01"/></svg>';

  function cerrarAviso() {
    if (!avisoAbierto) return;
    avisoAbierto.remove();
    avisoAbierto = null;
    window.removeEventListener('resize', colocarAviso);
  }

  /** El recuadro de acceso de Bulwark (el del formulario, con su sombra). */
  function recuadroDeAcceso() {
    var campo = document.querySelector('input#password');
    var nodo = campo && campo.closest('form');
    for (var n = nodo; n && n !== document.body; n = n.parentElement) {
      if (window.getComputedStyle(n).boxShadow !== 'none') return n.getBoundingClientRect();
    }
    return nodo ? nodo.getBoundingClientRect() : null;
  }

  /*
   * Junto al recuadro de acceso, donde se mira tras pulsar «Acceder»: a su
   * derecha si cabe o, si no, a su izquierda; si tampoco, abajo (en móvil, a todo el ancho), sin taparlo
   * si hay sitio debajo o encima.
   */
  function colocarAviso() {
    if (!avisoAbierto) return;
    var aviso = avisoAbierto;
    aviso.style.left = aviso.style.top = aviso.style.right = aviso.style.bottom = '';
    var recuadro = recuadroDeAcceso();
    if (!recuadro) return;
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vh = window.innerHeight;
    var ancho = aviso.offsetWidth;
    var alto = aviso.offsetHeight;
    if (!disenoMovil() && vw - recuadro.right >= ancho + 24 + 20) {
      aviso.style.left = recuadro.right + 24 + 'px';
      aviso.style.right = 'auto';
      aviso.style.top = Math.max(HUECO, Math.min(recuadro.top, vh - alto - 20)) + 'px';
      aviso.style.bottom = 'auto';
    } else if (!disenoMovil() && recuadro.left >= ancho + 24 + 20) {
      // Sin sitio a la derecha, a la izquierda, sobre el panel del dibujo.
      aviso.style.left = recuadro.left - 24 - ancho + 'px';
      aviso.style.right = 'auto';
      aviso.style.top = Math.max(HUECO, Math.min(recuadro.top, vh - alto - 20)) + 'px';
      aviso.style.bottom = 'auto';
    } else if (vh - recuadro.bottom < alto + 2 * HUECO && recuadro.top >= alto + 2 * HUECO) {
      aviso.style.top = HUECO + 'px';
      aviso.style.bottom = 'auto';
    }
  }

  /** Aviso de acceso o de guardado de ajustes; no modifica el estado de Bulwark. */
  function mostrarAviso(titulo, texto, seccion) {
    var sombra = raizSombra();
    cerrarAviso();
    var etiqueta = el('div', { class: 'marca etiqueta' });
    etiqueta.innerHTML = ICONO_AVISO;
    etiqueta.appendChild(el('span', { class: 'nombre', texto: seccion || 'Acceso al correo' }));
    var tarjeta = el('div', { class: 'tarjeta aviso abierta', role: 'alert' }, [
      el('div', { class: 'cabecera' }, [etiqueta, botonCerrar('Cerrar el aviso', cerrarAviso)]),
      el('div', { class: 'cuerpo' }, [el('h2', { texto: titulo }), el('p', { class: 'texto', texto: texto })]),
    ]);
    tarjeta.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cerrarAviso();
      }
    });
    sombra.appendChild(tarjeta);
    avisoAbierto = tarjeta;
    colocarAviso();
    // Bulwark pinta su propio error a la vez y el recuadro crece: se vuelve
    // a colocar cuando ha terminado.
    setTimeout(colocarAviso, 150);
    setTimeout(colocarAviso, 600);
    window.addEventListener('resize', colocarAviso);
  }

  function mostrarAvisoAcceso() {
    mostrarAviso(
      'No puedes acceder desde aquí',
      'Tu buzón no pertenece a la empresa de esta página. Accede a tu correo desde la dirección de tu empresa.',
    );
  }

  /* ------------------------ Sesión con el servidor de correo ------------------------ */

  /*
   * El navegador habla JMAP directamente con el servidor de correo (otro
   * origen), con la contraseña del buzón en Authorization. Cuando deja de
   * valer (se ha cambiado en «Mi buzón» o el buzón se ha suspendido), Bulwark
   * 1.17 no vuelve al acceso: reintenta sin fin, y cada intento es un fallo
   * de acceso desde la IP del usuario que el servidor de correo acaba
   * bloqueando, también para IMAP y SMTP (README, «Riesgos conocidos»).
   *
   *  - Se miran las respuestas del servidor de correo a fetch y a
   *    XMLHttpRequest (las subidas), las dos únicas vías por las que Bulwark
   *    le envía credenciales: sus avisos en tiempo real van por fetch, y
   *    EventSource no puede llevar Authorization (y tras un 401 no reintenta).
   *  - Un 401 a una credencial que ya había funcionado en esta página, o
   *    cualquier 401 fuera de la pantalla de acceso (una sesión recordada con
   *    la contraseña de antes), cierra la sesión. En la pantalla de acceso,
   *    un 401 es una contraseña mal escrita: no se toca.
   *  - Cerrar: desde ese momento ninguna petición con credenciales sale hacia
   *    el servidor de correo (Bulwark recibe un 401 sin que haya red), se
   *    borran las cookies de «Recordarme» de todas las cuentas
   *    (DELETE /api/auth/session?all=true) y lo que Bulwark guarda en el
   *    navegador al cerrar sesión, se avisa a las demás pestañas y se vuelve
   *    al acceso, que muestra el aviso de Roundcube (mailway_sesion). Al
   *    servidor de correo llegan uno o dos fallos por pestaña, no cientos.
   *  - Inactividad, como Roundcube (session_lifetime de 30 minutos en
   *    roundcube/mailway.php): si alguna cuenta de este navegador no pidió
   *    «Recordarme», la sesión se cierra tras 30 minutos sin actividad en
   *    ninguna de sus pestañas (la última actividad se comparte en
   *    localStorage). Con «Recordarme» en todas, dura lo que Bulwark diga.
   */
  var AVISO_SESION = 'mailway.sesion.aviso'; // sessionStorage: por qué se cerró (clave o inactividad)
  var FIN_SESION = 'mailway.sesion.fin'; // localStorage: señal para las demás pestañas
  var ACTIVIDAD = 'mailway.sesion.actividad'; // localStorage: última actividad (ms)
  var RECORDAR = 'mailway.sesion.recordar'; // sessionStorage: «Recordarme» al acceder ('1' o '0')
  var INACTIVIDAD_MS = 30 * 60 * 1000;
  // Como mucho una escritura de la actividad cada 15 s: el ratón da muchos eventos.
  var ANOTAR_CADA_MS = 15 * 1000;
  var TEXTOS_SESION = {
    clave: 'Tu contraseña ya no es válida, posiblemente porque ha cambiado, y la sesión se ha cerrado. Vuelve a acceder.',
    inactividad: 'Tu sesión ha caducado por inactividad. Vuelve a acceder.',
  };
  // Lo que Bulwark 1.17 borra del navegador al cerrar sesión (stores/auth-store.ts,
  // performFullLogout, y lib/sign-out-cleanup.ts): nada de las cuentas se queda
  // para quien use después el mismo equipo.
  var ALMACEN_DE_SESION = [
    'auth-storage', 'account-registry', 'email-snapshot', 'identity-storage', 'contact-storage', 'calendar-storage',
    'calendar-notification-storage', 'pro-tabs', 'search-history-storage', 'files-favorites', 'files-recent-files',
    'files-last-parent-id', 'files-path-stack',
  ];

  var fetchOriginal = window.fetch;
  var aceptadas = {}; // huellas de las credenciales que el servidor de correo ha aceptado en esta página
  var conSesion = false;
  var cerrando = false;
  var ultimaActividad = 0;

  function leer(tipo, clave) {
    try {
      return window[tipo].getItem(clave);
    } catch (e) {
      return null;
    }
  }

  function guardar(tipo, clave, valor) {
    try {
      if (valor === null) window[tipo].removeItem(clave);
      else window[tipo].setItem(clave, valor);
    } catch (e) {
      /* sin almacenamiento */
    }
  }

  /** Huella (FNV-1a) de la cabecera: se recuerda qué credencial funcionó sin guardarla. */
  function huella(texto) {
    var h = 0x811c9dc5;
    for (var i = 0; i < texto.length; i++) {
      h ^= texto.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return texto.length + ':' + h.toString(16);
  }

  /** ¿Va a otro origen? Con credenciales, solo puede ser el servidor de correo. */
  function ajena(url) {
    try {
      var destino = new URL(String(url), location.href);
      return /^https?:$/.test(destino.protocol) && destino.origin !== location.origin;
    } catch (e) {
      return false;
    }
  }

  function urlDe(entrada) {
    if (typeof entrada === 'string') return entrada;
    return entrada && (entrada.url || entrada.href) || null;
  }

  /** Identifica solo la escritura de ajustes en este mismo origen, sin leer el cuerpo. */
  function escribeAjustes(entrada, init) {
    try {
      var url = new URL(urlDe(entrada), location.href);
      var metodo = (init && init.method) || (entrada && entrada.method) || 'GET';
      return url.origin === location.origin && url.pathname === '/api/settings' && String(metodo).toUpperCase() === 'POST';
    } catch (e) {
      return false;
    }
  }

  function avisoDeAjustes(r) {
    if (!r || r.status !== 413 || r.redirected || cerrando || enAcceso()) return;
    // Puede haber varios buzones en este navegador. No leemos el contenido
    // ni suponemos que el buzón visible es el que recibió la respuesta.
    mostrarAviso(
      'No se han guardado unos ajustes',
      'El servidor ha rechazado un guardado por tamaño (límite de envío: 2 MB, incluidas las plantillas). Antes de salir, conserva una copia de tus plantillas del buzón correspondiente, reduce el tamaño de las imágenes y vuelve a intentarlo.',
      'Ajustes del correo'
    );
  }

  /** La cabecera Authorization de una llamada a fetch (objeto, Headers, lista o Request). */
  function autorizacionDe(entrada, init) {
    var cabeceras = init && init.headers;
    if (!cabeceras && entrada && typeof entrada === 'object' && entrada.headers) cabeceras = entrada.headers;
    if (!cabeceras) return null;
    if (typeof cabeceras.get === 'function') return cabeceras.get('Authorization');
    var i;
    if (Array.isArray(cabeceras)) {
      for (i = 0; i < cabeceras.length; i++) {
        if (cabeceras[i] && /^authorization$/i.test(cabeceras[i][0])) return cabeceras[i][1];
      }
      return null;
    }
    for (i in cabeceras) if (/^authorization$/i.test(i)) return cabeceras[i];
    return null;
  }

  /** La pantalla de acceso, donde un 401 es una contraseña mal escrita. */
  function enAcceso() {
    return /\/login\/?$/.test(location.pathname) || pantallaDeAcceso();
  }

  function alResponder(cabecera, estado) {
    if (cerrando) return;
    var h = huella(String(cabecera));
    if (estado >= 200 && estado < 300) {
      aceptadas[h] = true;
      if (!conSesion) {
        // La sesión empieza ahora en esta pestaña: cuenta como actividad.
        conSesion = true;
        anotarActividad(true);
      }
    } else if (estado === 401 && (aceptadas[h] || !enAcceso())) {
      cerrarSesion('clave');
    }
  }

  /** Lo que recibe Bulwark en lugar de ir al servidor de correo una vez cerrada la sesión. */
  function respuestaSinRed() {
    return new Response('{"status":401}', { status: 401, statusText: 'Unauthorized', headers: { 'Content-Type': 'application/json' } });
  }

  /**
   * El acceso, como lo calcula Bulwark: con el idioma de la dirección si lo
   * lleva (/es/login, hasta la 1.21.1) y, si no, /login (desde la 1.21.2 su
   * imagen no pone el idioma en la dirección).
   */
  function rutaDeAcceso() {
    var m = location.pathname.match(/^\/([a-z]{2}(?:-[A-Z]{2})?)(?=\/|$)/);
    return m ? '/' + m[1] + '/login' : '/login';
  }

  function olvidarCuentas() {
    ALMACEN_DE_SESION.forEach(function (clave) {
      guardar('localStorage', clave, null);
    });
  }

  function olvidarSesion() {
    olvidarCuentas();
    guardar('localStorage', ACTIVIDAD, null);
    guardar('sessionStorage', RECORDAR, null);
    // El aviso de sesión caducada de Bulwark repetiría el nuestro.
    guardar('sessionStorage', 'session_expired', null);
  }

  function cerrarSesion(motivo, desdeOtraPestana) {
    if (cerrando) return;
    cerrando = true;
    guardar('sessionStorage', AVISO_SESION, motivo);
    if (!desdeOtraPestana) {
      // Las demás pestañas lo ven como un evento «storage»: la clave no tiene que quedarse.
      guardar('localStorage', FIN_SESION, motivo + ' ' + Date.now());
      guardar('localStorage', FIN_SESION, null);
    }
    olvidarSesion();
    // Bulwark puede volver a escribir su estado mientras tanto: se borra otra vez al salir.
    window.addEventListener('pagehide', olvidarSesion);
    var ido = false;
    var irAlAcceso = function () {
      if (ido) return;
      ido = true;
      olvidarSesion();
      location.replace(rutaDeAcceso());
    };
    // Primero las cookies de «Recordarme»: sin ellas, la sesión no vuelve al
    // recargar. Si no responde en 3 s, se sale igual (keepalive la termina).
    setTimeout(irAlAcceso, 3000);
    try {
      fetchOriginal
        .call(window, '/api/auth/session?all=true', { method: 'DELETE', credentials: 'same-origin', keepalive: true })
        .then(irAlAcceso, irAlAcceso);
    } catch (e) {
      irAlAcceso();
    }
  }

  /*
   * ¿Pidieron «Recordarme» todas las cuentas de este navegador? Lo dice el
   * registro de cuentas de Bulwark (account-registry, el mismo para todas las
   * pestañas); sin él, lo marcado al acceder en esta pestaña. Basta una sin
   * «Recordarme» para que haya cierre por inactividad, que las cierra todas:
   * recordar un buzón no deja abierto otro que no lo pidió.
   */
  function recordada() {
    var registro = null;
    try {
      registro = JSON.parse(leer('localStorage', 'account-registry') || 'null');
    } catch (e) {
      registro = null;
    }
    var cuentas = registro && registro.state && registro.state.accounts;
    if (Array.isArray(cuentas) && cuentas.length > 0) {
      return cuentas.every(function (c) {
        return !c || c.rememberMe !== false;
      });
    }
    return leer('sessionStorage', RECORDAR) !== '0';
  }

  /** ¿Lleva la sesión sin «Recordarme» más de 30 minutos sin actividad en ninguna pestaña? */
  function caducada(ahora) {
    if (cerrando || !conSesion || enAcceso() || recordada()) return false;
    var ultima = Math.max(Number(leer('localStorage', ACTIVIDAD)) || 0, ultimaActividad);
    return ultima > 0 && ahora - ultima >= INACTIVIDAD_MS;
  }

  function comprobarInactividad() {
    if (caducada(Date.now())) cerrarSesion('inactividad');
  }

  function anotarActividad(forzar) {
    if (cerrando) return;
    var ahora = Date.now();
    if (!forzar && ahora - ultimaActividad < ANOTAR_CADA_MS) return;
    // Al volver tras la inactividad (el equipo dormía y los temporizadores no
    // corrían), el primer clic no la renueva: cierra la sesión.
    if (!forzar && caducada(ahora)) {
      cerrarSesion('inactividad');
      return;
    }
    ultimaActividad = ahora;
    guardar('localStorage', ACTIVIDAD, String(ahora));
  }

  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'].forEach(function (tipo) {
    window.addEventListener(tipo, function () {
      anotarActividad(false);
    }, { capture: true, passive: true });
  });
  setInterval(comprobarInactividad, 15000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') comprobarInactividad();
  });
  window.addEventListener('focus', comprobarInactividad);

  // Otra pestaña ha cerrado la sesión: sus cuentas son también las de esta.
  window.addEventListener('storage', function (e) {
    if (e.key !== FIN_SESION || !e.newValue || !conSesion || enAcceso()) return;
    cerrarSesion(e.newValue.indexOf('inactividad') === 0 ? 'inactividad' : 'clave', true);
  });

  // Al acceder: si se ha marcado «Recordarme» (sin la casilla, Bulwark
  // recuerda o no según su configuración: lo dirá su registro de cuentas).
  document.addEventListener('submit', function (e) {
    var formulario = e.target;
    if (!formulario || typeof formulario.querySelector !== 'function' || !formulario.querySelector('input#password')) return;
    var casilla = formulario.querySelector('input[type="checkbox"]');
    guardar('sessionStorage', RECORDAR, casilla && !casilla.checked ? '0' : '1');
    anotarActividad(true);
    // Quien vuelve a acceder ya ha leído el aviso.
    cerrarAviso();
  }, true);

  /** En el acceso, por qué se cerró la sesión (una sola vez). */
  function avisoDeSesion() {
    if (!pantallaDeAcceso()) return;
    var motivo = leer('sessionStorage', AVISO_SESION);
    if (!motivo) return;
    guardar('sessionStorage', AVISO_SESION, null);
    mostrarAviso('Se ha cerrado la sesión', TEXTOS_SESION[motivo] || TEXTOS_SESION.clave);
  }
  setInterval(avisoDeSesion, 500);

  if (typeof fetchOriginal === 'function') {
    window.fetch = function (entrada, init) {
      var cabecera = null;
      try {
        if (ajena(urlDe(entrada))) cabecera = autorizacionDe(entrada, init);
      } catch (e) {
        cabecera = null;
      }
      // Sesión cerrada: nada con credenciales vuelve a salir hacia el servidor de correo.
      if (cabecera && cerrando) return Promise.resolve(respuestaSinRed());
      var promesa = fetchOriginal.apply(window, arguments);
      try {
        if (escribeAjustes(entrada, init)) {
          // No consumir el cuerpo, alterar el estado ni dar por guardado nada.
          promesa.then(avisoDeAjustes, function () {}).catch(function () {});
        }
        if (cabecera) {
          promesa.then(function (r) {
            alResponder(cabecera, r.status);
          }, function () {});
        } else {
          // Bulwark pregunta a /api/auth/verify antes de acceder. Se mira solo
          // la cabecera de la respuesta, nunca el cuerpo ni lo que se envía.
          var url = urlDe(entrada);
          if (url && /\/api\/auth\/verify$/i.test(new URL(url, location.href).pathname)) {
            promesa.then(function (r) {
              var motivo = r && r.headers && r.headers.get('X-Mailway-Acceso');
              if (motivo === 'otro-cliente') mostrarAvisoAcceso();
              if (motivo === 'tope') mostrarAviso('Ya tienes 5 cuentas en este navegador', 'Quita una para añadir otra.');
            }, function () {});
          }
        }
      } catch (e) {
        /* nunca romper una petición de Bulwark */
      }
      return promesa;
    };
  }

  // Las subidas de adjuntos (con progreso) van por XMLHttpRequest.
  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    var abrirXhr = XHR.prototype.open;
    var cabeceraXhr = XHR.prototype.setRequestHeader;
    var enviarXhr = XHR.prototype.send;
    XHR.prototype.open = function (metodo, url) {
      this.__mailway = { url: url, autorizacion: null };
      return abrirXhr.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function (nombre, valor) {
      if (this.__mailway && /^authorization$/i.test(String(nombre))) this.__mailway.autorizacion = valor;
      return cabeceraXhr.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      var xhr = this;
      var datos = xhr.__mailway;
      var cabecera = datos && datos.autorizacion && ajena(datos.url) ? datos.autorizacion : null;
      if (cabecera && cerrando) {
        // Como una petición que no llega: error, sin red.
        setTimeout(function () {
          xhr.dispatchEvent(new ProgressEvent('error'));
          xhr.dispatchEvent(new ProgressEvent('loadend'));
        }, 0);
        return undefined;
      }
      if (cabecera) {
        xhr.addEventListener('loadend', function () {
          if (xhr.status) alResponder(cabecera, xhr.status);
        });
      }
      return enviarXhr.apply(this, arguments);
    };
  }

  /* ===================== Lo que tenía Roundcube, en Bulwark ==================== */

  /*
   * Lo que el titular ya tenía en Roundcube (mailway_theme, mailway_llave,
   * mailway_adjuntos) y echaba en falta en Bulwark, pintado igual que lo
   * demás: cada añadido en su Shadow DOM, con los colores de Bulwark, y solo
   * dentro de lo que React ya ha recorrido (ver hidratado). Si una versión de
   * Bulwark cambia el sitio en que va, no se pinta; nada más.
   */

  /** Iconos de línea (Tabler, como los de Bulwark; licencia MIT), en línea. */
  // Los iconos junto a los de Bulwark (Tabler, 16 px en botones y formularios)
  // van a su mismo tamaño y grosor; el de «Correo», en la barra superior, a 18.
  function icono(trazos, tam) {
    tam = tam || 18;
    return '<svg width="' + tam + '" height="' + tam + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + trazos + '</svg>';
  }
  var ICONO_CORREO = icono('<path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/><path d="m3 7 9 6 9-6"/>');
  var ICONO_IMAGEN = icono('<path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6z"/>' +
    '<path d="m3 16 5-5c.928-.893 2.072-.893 3 0l5 5"/><path d="m14 14 1-1c.928-.893 2.072-.893 3 0l3 3"/>', 16);
  var ICONO_LLAVE = icono('<path d="M16.555 3.843l3.602 3.602a2.877 2.877 0 0 1 0 4.069l-2.643 2.643a2.877 2.877 0 0 1-4.069 0' +
    'l-.301-.301-6.558 6.558a2 2 0 0 1-1.239.578L5.172 21H4a1 1 0 0 1-.993-.883L3 20v-1.172a2 2 0 0 1 .467-1.284' +
    'l.119-.13L4 17h2v-2h2v-2l2.144-2.144-.301-.301a2.877 2.877 0 0 1 0-4.069l2.643-2.643a2.877 2.877 0 0 1 4.069 0z"/>' +
    '<path d="M15 9h.01"/>', 16);

  var CSS_EXTRA = [
    ':host{all:initial;display:block}',
    '*{box-sizing:border-box}',
    '.letra{font-family:var(--font-sans,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);-webkit-font-smoothing:antialiased}',
    'button,a{font:inherit;color:inherit;text-decoration:none;cursor:pointer}',
    ':focus-visible{outline:2px solid var(--color-ring,var(--color-primary,#131928));outline-offset:2px}',
    // Nombre y correo junto al avatar (Mountain View, escritorio).
    '.cuenta{display:flex;flex-direction:column;align-items:flex-end;justify-content:center;max-width:220px;',
    'padding:0 4px 0 8px;line-height:1.25;cursor:pointer;user-select:none}',
    '.cuenta .nombre{font-size:13px;font-weight:500;color:var(--color-foreground,#111)}',
    '.cuenta .correo{font-size:12px;color:var(--color-muted-foreground,#555)}',
    '.cuenta span{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
    // «Correo», para volver desde el calendario, los contactos o Configuración.
    '.volver{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 16px 0 12px;border-radius:9999px;',
    'border:1px solid var(--color-border,rgba(0,0,0,.12));background:var(--color-background,#fff);',
    'color:var(--color-foreground,#111);font-size:14px;font-weight:500;white-space:nowrap}',
    '.volver:hover{background:var(--mv-nav-hover,var(--color-muted,#f1f5f9))}',
    '.volver svg{flex:none;color:var(--color-primary,#131928)}',
    // «Insertar imagen», en la barra del redactor, como «Adjuntar».
    '.imagen{display:grid;place-items:center;width:36px;height:36px;border:0;border-radius:6px;background:none;color:inherit;padding:0}',
    '.imagen:hover{background:var(--color-accent,#eef);color:var(--color-accent-foreground,inherit)}',
    '@media (max-width:767px){.imagen{width:44px;height:44px}}',
    // «Usar llave de acceso», debajo de «Iniciar sesión».
    // De la altura, las esquinas y la letra del botón de arriba (tema.css,
    // «Pantalla de acceso»).
    '.llave{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:44px;',
    'padding:8px 16px;border-radius:10px;border:1px solid var(--color-border,rgba(0,0,0,.15));',
    'background:var(--color-background,#fff);color:var(--color-foreground,#111);font-size:15px;font-weight:600}',
    '.llave:hover{background:var(--color-muted,#f1f5f9)}',
    '.llave svg{flex:none}',
    '@media (forced-colors:active){.volver,.llave{border-color:ButtonText}}',
  ].join('');

  function anfitrion(id, etiqueta, clase) {
    var nodo = el(etiqueta || 'div', { id: id, translate: 'no' });
    if (clase) nodo.className = clase;
    var sombra = nodo.attachShadow({ mode: 'open' });
    sombra.appendChild(el('style', { texto: CSS_EXTRA }));
    return nodo;
  }

  /* ------------------------ Nombre y correo a la vista --------------------- */

  /*
   * En Mountain View (escritorio) Bulwark solo enseña el avatar con las
   * iniciales; el nombre y la dirección están en su «title». Como en el menú
   * de Roundcube, se ven al lado: el nombre del titular (el de su identidad)
   * y su dirección; sin nombre, solo la dirección. Es un rótulo: un clic abre
   * el selector de cuentas de Bulwark, que es quien lo anuncia a los lectores
   * de pantalla («Cambiar cuenta»). En el móvil, el cajón ya los enseña.
   */
  var ESCRITORIO_ANCHO = '(min-width: 64rem)';

  function nombreYCorreo() {
    var barra = document.querySelector(BARRA_SUPERIOR);
    var selector = barra && barra.querySelector('[data-testid="account-switcher"]');
    var existente = document.getElementById('mailway-cuenta');
    if (!selector || !hidratado(selector.parentElement) || !consulta(ESCRITORIO_ANCHO)) {
      if (existente) existente.remove();
      return;
    }
    var lineas = String(selector.getAttribute('title') || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var correo = lineas.filter(function (l) { return l.indexOf('@') > 0; })[0] || '';
    var nombre = lineas.filter(function (l) { return l !== correo; })[0] || '';
    if (!correo) {
      if (existente) existente.remove();
      return;
    }
    var clave = nombre + '\n' + correo;
    if (existente && existente.getAttribute('data-cuenta') === clave && existente.nextElementSibling === selector) return;
    if (existente) existente.remove();
    var nodo = anfitrion('mailway-cuenta');
    nodo.setAttribute('data-cuenta', clave);
    nodo.style.minWidth = '0';
    nodo.style.alignSelf = 'stretch';
    nodo.style.display = 'flex';
    var rotulo = el('div', { class: 'cuenta letra', 'aria-hidden': 'true', title: correo, onclick: function () { selector.click(); } }, [
      nombre ? el('span', { class: 'nombre', texto: nombre }) : null,
      el('span', { class: nombre ? 'correo' : 'nombre', texto: correo }),
    ]);
    nodo.shadowRoot.appendChild(rotulo);
    selector.insertAdjacentElement('beforebegin', nodo);
  }

  /* ------------------------------ Botón «Correo» ---------------------------- */

  /*
   * En Mountain View, el calendario, los contactos y Configuración se abren
   * desde la barra superior, pero para regresar al correo solo está el nombre
   * del webmail (el enlace a la raíz), que no lo parece. Fuera del correo,
   * junto a ese nombre, un botón «Correo» que vuelve con la navegación de
   * Bulwark (una carga completa cerraría la sesión que no se recuerda). En el
   * móvil ya está «Correo» en la barra inferior.
   */
  function enElCorreo() {
    return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?(?:mail(?:\/|$)|$)/i.test(location.pathname);
  }

  function volverAlCorreo() {
    var barra = document.querySelector(BARRA_SUPERIOR);
    var marca = barra && barra.firstElementChild;
    var existente = document.getElementById('mailway-volver');
    if (!marca || enElCorreo() || pantallaDeAcceso() || !visible(barra) || !hidratado(marca)) {
      if (existente) existente.remove();
      return;
    }
    if (existente && existente.parentElement === marca) return;
    if (existente) existente.remove();
    var nodo = anfitrion('mailway-volver');
    nodo.style.display = 'flex';
    nodo.style.alignItems = 'center';
    var boton = el('button', {
      type: 'button',
      class: 'volver letra',
      title: 'Ir al correo',
      onclick: function () {
        var correo = enlaceAlCorreo();
        if (correo) correo.click();
        else location.assign('/');
      },
    });
    boton.innerHTML = ICONO_CORREO;
    boton.appendChild(document.createTextNode('Correo'));
    nodo.shadowRoot.appendChild(boton);
    marca.appendChild(nodo);
  }

  /* --------------------------- Ofrecido por nubimio_ ------------------------ */

  /*
   * Al pie de la columna de carpetas (escritorio) y del cajón del móvil, como
   * en Roundcube: «Ofrecido por nubimio_», discreto, fuera de la lista que se
   * desplaza. Lo que da el servicio, también con marca blanca.
   */
  function nubimioEnCarpetas() {
    var listas = document.querySelectorAll('nav[data-folder-nav]');
    for (var i = 0; i < listas.length; i++) {
      var lista = listas[i];
      var bloque = lista.nextElementSibling;
      if (!bloque || !bloque.classList.contains('mailway-nubimio-carpetas')) {
        if (!hidratado(lista.parentElement)) continue;
        var enlace = el('a', { href: NUBIMIO_WEB, target: '_blank', rel: 'noopener noreferrer' }, ['Ofrecido por', logoNubimio()]);
        bloque = bloqueNubimio('', 'carpetas', [enlace]);
        bloque.removeAttribute('id');
        bloque.className = 'mailway-nubimio-carpetas';
        bloque.style.flex = 'none';
        lista.insertAdjacentElement('afterend', bloque);
      }
      sangriaDeCarpetas(lista, bloque);
    }
  }

  /*
   * La línea empieza donde los iconos de las carpetas (28 px en la 1.22, en
   * la barra lateral y en el cajón): se mide el de la bandeja de entrada, o
   * el primero, por si Bulwark cambia su margen.
   */
  function sangriaDeCarpetas(lista, bloque) {
    if (!visible(lista)) return;
    var icono = lista.querySelector('svg.tabler-icon-inbox') || lista.querySelector('button svg');
    if (!icono) return;
    var sangria = Math.round(icono.getBoundingClientRect().left - lista.getBoundingClientRect().left);
    if (sangria < 8 || sangria > 64) return;
    if (bloque.style.getPropertyValue('--mw-sangria') !== sangria + 'px') bloque.style.setProperty('--mw-sangria', sangria + 'px');
  }

  /* ------------------------------ Insertar imagen --------------------------- */

  /*
   * Bulwark pone en el texto las imágenes que se pegan o se arrastran, pero
   * su barra solo ofrece «Adjuntar» (y la imagen desde una dirección web).
   * Como «Insertar imagen» → «Desde tu ordenador» de Roundcube: junto a
   * «Adjuntar», un botón que abre el selector de imágenes y las pone en el
   * texto por el mismo camino que una imagen pegada (un evento «paste» con
   * los archivos, que Bulwark sube y convierte en cid: al enviar). Solo con
   * el editor con formato: en texto sin formato no hay dónde ponerlas.
   */
  var TIPOS_IMAGEN = 'image/png,image/jpeg,image/gif,image/webp';

  function editorDe(nodo) {
    for (var n = nodo; n && n !== document.body; n = n.parentElement) {
      var editor = n.querySelector('.ProseMirror[contenteditable="true"]');
      if (editor) return editor;
    }
    return null;
  }

  function pegarImagenes(editor, archivos) {
    var datos;
    try {
      datos = new DataTransfer();
      for (var i = 0; i < archivos.length; i++) datos.items.add(archivos[i]);
    } catch (e) {
      return;
    }
    editor.focus();
    var evento;
    try {
      evento = new ClipboardEvent('paste', { clipboardData: datos, bubbles: true, cancelable: true });
    } catch (e) {
      evento = null;
    }
    if (!evento || !evento.clipboardData) {
      // Sin ese evento (navegadores antiguos), como se arrastran.
      evento = new DragEvent('drop', { dataTransfer: datos, bubbles: true, cancelable: true });
    }
    editor.dispatchEvent(evento);
  }

  function insertarImagenEnRedactores() {
    var pies = document.querySelectorAll('[data-composer-footer]');
    for (var i = 0; i < pies.length; i++) {
      var pie = pies[i];
      var clip = pie.querySelector('button > svg.tabler-icon-paperclip');
      var adjuntar = clip && clip.parentElement;
      var editor = editorDe(pie);
      var existente = pie.querySelector('.mailway-imagen');
      if (!adjuntar || !editor || !hidratado(adjuntar.parentElement)) {
        if (existente) existente.remove();
        continue;
      }
      if (existente) continue;
      var nodo = anfitrion('', 'span', 'mailway-imagen');
      nodo.removeAttribute('id');
      nodo.style.display = 'inline-flex';
      nodo.style.color = window.getComputedStyle(adjuntar).color;
      var entrada = el('input', { type: 'file', accept: TIPOS_IMAGEN, multiple: '', hidden: '', tabindex: '-1', 'aria-hidden': 'true' });
      entrada.addEventListener('change', function (e) {
        var campo = e.target;
        var archivos = [].slice.call(campo.files || []).filter(function (f) { return TIPOS_IMAGEN.indexOf(f.type) !== -1; });
        var destino = editorDe(campo.getRootNode().host);
        if (archivos.length > 0 && destino) pegarImagenes(destino, archivos);
        campo.value = '';
      });
      var boton = el('button', {
        type: 'button',
        class: 'imagen',
        title: 'Insertar imagen',
        'aria-label': 'Insertar imagen',
        onclick: function (e) {
          e.currentTarget.getRootNode().querySelector('input[type="file"]').click();
        },
      });
      boton.innerHTML = ICONO_IMAGEN;
      nodo.shadowRoot.appendChild(boton);
      nodo.shadowRoot.appendChild(entrada);
      adjuntar.insertAdjacentElement('afterend', nodo);
    }
  }

  /* ----------------------- Alinear solo la imagen --------------------------- */

  /*
   * En Bulwark una imagen va dentro de un párrafo, como una letra más, y
   * alinear mueve el párrafo entero: con el texto y la imagen en el mismo, se
   * mueve todo el mensaje. Aquí, con una imagen seleccionada (o el cursor
   * justo detrás de ella), la imagen pasa antes a su propio párrafo y solo se
   * alinea ese. El texto conserva su alineación.
   *
   * Se cambia la orden «setTextAlign» del editor (TipTap, que deja su editor
   * en el propio nodo), así que vale para los botones y para el teclado. Va
   * todo en una transacción: Ctrl+Z lo deshace de una vez, y el mensaje sale
   * con párrafos normales, que cualquier correo sabe leer. En los demás casos
   * (texto, varias líneas, una imagen que ya está sola), la orden de siempre.
   */
  function sinBordes(contenido, alFinal) {
    // El salto de línea que separaba la imagen del texto sobra entre párrafos.
    var borde = alFinal ? contenido.lastChild : contenido.firstChild;
    if (borde && borde.type.name === 'hardBreak') {
      contenido = alFinal ? contenido.cut(0, contenido.size - borde.nodeSize) : contenido.cut(borde.nodeSize);
    }
    var vacio = true;
    contenido.forEach(function (nodo) {
      if (!nodo.isText || /[^\s\u00a0]/.test(nodo.text)) vacio = false;
    });
    return vacio ? null : contenido;
  }

  /** Posición de la imagen a la que se refiere la selección, o -1. */
  function imagenElegida(seleccion) {
    if (seleccion.node) return seleccion.node.type.name === 'image' ? seleccion.from : -1;
    var antes = seleccion.empty && seleccion.$from.nodeBefore;
    if (antes && antes.type.name === 'image') return seleccion.from - antes.nodeSize;
    var despues = seleccion.$from.nodeAfter;
    return !seleccion.empty && despues && despues.type.name === 'image' && seleccion.to === seleccion.from + despues.nodeSize
      ? seleccion.from : -1;
  }

  function separarImagen(tr, alineacion) {
    var pos = imagenElegida(tr.selection);
    if (pos < 0) return false;
    var lugar = tr.doc.resolve(pos);
    var bloque = lugar.parent;
    var imagen = lugar.nodeAfter;
    var parrafo = tr.doc.type.schema.nodes.paragraph;
    if (!bloque.isTextblock || !parrafo || !('textAlign' in (parrafo.spec.attrs || {}))) return false;
    var antes = sinBordes(bloque.content.cut(0, lugar.parentOffset), true);
    var despues = sinBordes(bloque.content.cut(lugar.parentOffset + imagen.nodeSize), false);
    if (!antes && !despues) return false;
    var atributos = {};
    if (bloque.type === parrafo) for (var k in bloque.attrs) atributos[k] = bloque.attrs[k];
    atributos.textAlign = alineacion;
    var nodos = [parrafo.create(atributos, imagen)];
    if (antes) nodos.unshift(bloque.copy(antes));
    if (despues) nodos.push(bloque.copy(despues));
    var indice = lugar.index(-1);
    // Donde no caben varios párrafos seguidos, como siempre.
    if (!lugar.node(-1).canReplaceWith(indice, indice + 1, parrafo)) return false;
    var inicio = lugar.before();
    var seleccion = tr.selection;
    tr.replaceWith(inicio, lugar.after(), nodos);
    var nueva = inicio + (antes ? nodos[0].nodeSize : 0) + 1;
    // La misma selección que había: la imagen, o el cursor detrás de ella.
    tr.setSelection(seleccion.node
      ? seleccion.constructor.create(tr.doc, nueva)
      : seleccion.constructor.create(tr.doc, seleccion.empty ? nueva + imagen.nodeSize : nueva, nueva + imagen.nodeSize));
    return true;
  }

  function alinearSoloLaImagen() {
    var editores = document.querySelectorAll('.ProseMirror[contenteditable="true"]');
    for (var i = 0; i < editores.length; i++) {
      var editor = editores[i].editor;
      var ordenes = editor && editor.commandManager && editor.commandManager.rawCommands;
      if (!ordenes || typeof ordenes.setTextAlign !== 'function' || ordenes.setTextAlign.mailway) continue;
      ordenes.setTextAlign = conImagenAparte(ordenes.setTextAlign);
    }
  }

  function conImagenAparte(original) {
    var orden = function (alineacion) {
      var deSiempre = original(alineacion);
      return function (props) {
        try {
          // Sin dispatch solo se pregunta si se puede.
          if (props.dispatch && separarImagen(props.tr, alineacion)) return true;
        } catch (e) {
          /* otra versión del editor: la orden de siempre */
        }
        return deSiempre(props);
      };
    };
    orden.mailway = true;
    return orden;
  }

  /* ------------------------------ Llave de acceso --------------------------- */

  /*
   * «Usar llave de acceso» debajo de «Iniciar sesión», como en Roundcube.
   * Lo lleva la pasarela (/_mailway/llave, ver mailway.js): al «Mi buzón» del
   * cliente, donde se comprueba la llave, y de vuelta con la sesión abierta.
   * Solo si el panel la ofrece para este webmail (?disponible=1). Con
   * «Recordarme» marcada, la sesión dura 7 días, como con la contraseña.
   */
  var LLAVE = '/_mailway/llave';
  var llaveDisponible = null;
  var llavePreguntada = false;
  var avisoLlaveMostrado = false;

  function casillaRecordarme() {
    var campo = document.querySelector('input#password');
    var formulario = campo && campo.closest('form');
    return formulario ? formulario.querySelector('input[type="checkbox"]') : null;
  }

  function enlaceLlave() {
    var casilla = casillaRecordarme();
    return LLAVE + (casilla && casilla.checked ? '?recordar=1' : '');
  }

  /*
   * La traducción de Bulwark trata de usted al pedir la contraseña («Ingrese
   * su contraseña») y de tú en el resto («Inicia sesión en tu cuenta»): de
   * tú, como Roundcube. Es un atributo que React no vuelve a escribir
   * mientras no cambie el suyo.
   */
  var MARCADORES = { 'Ingrese su contraseña': 'Escribe tu contraseña' };

  function marcadoresDeAcceso() {
    var campo = document.querySelector('input#password');
    var actual = campo && campo.getAttribute('placeholder');
    if (actual && Object.prototype.hasOwnProperty.call(MARCADORES, actual) && hidratado(campo)) {
      campo.setAttribute('placeholder', MARCADORES[actual]);
    }
  }

  function botonLlave() {
    marcadoresDeAcceso();
    if (!pantallaDeAcceso()) {
      llavePreguntada = false;
      llaveDisponible = null;
      avisoLlaveMostrado = false;
      return;
    }
    // La vuelta de la llave con un fallo: aviso junto al acceso, una vez.
    if (!avisoLlaveMostrado && /(?:^|[?&])mwllave=error(?:&|$)/.test(location.search)) {
      avisoLlaveMostrado = true;
      mostrarAviso('No se ha podido acceder con tu llave', 'Vuelve a intentarlo o accede con tu contraseña.');
      try {
        var limpia = new URL(location.href);
        limpia.searchParams.delete('mwllave');
        history.replaceState(history.state, '', limpia.pathname + limpia.search + limpia.hash);
      } catch (e) {
        /* se queda en la dirección */
      }
    }
    if (!llavePreguntada) {
      llavePreguntada = true;
      fetch(LLAVE + '?disponible=1', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (datos) { llaveDisponible = Boolean(datos && datos.disponible === true); })
        .catch(function () { llaveDisponible = false; });
    }
    if (llaveDisponible !== true || anadiendoCuenta() || document.getElementById('mailway-llave')) return;
    var campo = document.querySelector('input#password');
    var formulario = campo && campo.closest('form');
    var enviar = formulario && formulario.querySelector('button[type="submit"]');
    if (!enviar || !hidratado(enviar.parentElement)) return;
    var nodo = anfitrion('mailway-llave');
    var enlace = el('a', {
      class: 'llave letra',
      href: enlaceLlave(),
      onclick: function (e) {
        var casilla = casillaRecordarme();
        e.currentTarget.setAttribute('href', enlaceLlave());
        // Como al enviar el formulario: la sesión sin «Recordarme» se cierra
        // tras 30 minutos sin actividad (ver «Sesión con el servidor de correo»).
        guardar('sessionStorage', RECORDAR, casilla && !casilla.checked ? '0' : '1');
        guardar('localStorage', ACTIVIDAD, String(Date.now()));
        // La vuelta va directa a la bandeja: las cuentas que recordase Bulwark
        // en este navegador se olvidan aquí, y otra vez al salir, por si las
        // vuelve a escribir. Con el acceso ya hecho en esta pestaña (la llave se
        // abrió en otra), no: serían las de la sesión nueva.
        olvidarCuentas();
        window.addEventListener('pagehide', function () {
          if (enAcceso()) olvidarCuentas();
        }, { once: true });
        cerrarAviso();
      },
    });
    enlace.innerHTML = ICONO_LLAVE;
    enlace.appendChild(document.createTextNode('Usar llave de acceso'));
    nodo.shadowRoot.appendChild(enlace);
    enviar.insertAdjacentElement('afterend', nodo);
  }

  setInterval(function () {
    nombreYCorreo();
    volverAlCorreo();
    nubimioEnCarpetas();
    insertarImagenEnRedactores();
    alinearSoloLaImagen();
    botonLlave();
  }, 500);
})();
