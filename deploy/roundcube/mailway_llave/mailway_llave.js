/*
 * mailway_llave en el navegador.
 *
 * 1. Botón «Usar llave de acceso» de la pantalla de acceso: añade al enlace la
 *    zona horaria del navegador. El formulario de acceso de Roundcube la manda
 *    en el campo _timezone y, con timezone = 'auto' (mailway.php), es la que
 *    usa el webmail para las horas. La entrada con llave no pasa por ese
 *    formulario: la zona viaja en el enlace hasta plugin.mailway_llave_ir, se
 *    guarda en la sesión y se aplica al entrar. Se pone al cargar (no al
 *    pulsar) para que también valga al abrir el enlace en otra pestaña. Sin
 *    JavaScript se entra igual, con la hora del servidor. También lleva en el
 *    enlace la casilla «Recordarme durante 7 días» (_mwrecordar=1) mientras
 *    está marcada.
 *
 * 2. Aviso «Accede sin contraseña» en la bandeja (rcmail.env.mailway_llave_aviso,
 *    que el servidor solo pone cuando toca): una tarjeta que entra deslizando
 *    desde arriba, con «Añadir llave de acceso» y «Ahora no». No sale si en la
 *    misma página está la guía del correo de mailway_theme
 *    (rcmail.env.mailway_guia): espera a la siguiente carga. Escape equivale a
 *    «Ahora no». Es un diálogo no modal: no tapa nada más que su sitio y el
 *    correo sigue funcionando debajo. En el móvil espera a que se vayan los
 *    avisos emergentes, que el tema pone arriba, en su mismo sitio.
 *
 * 3. «Añadir llave de acceso» (el aviso y Configuración > Preferencias): pide
 *    a plugin.mailway_llave_alta el enlace de «Mi buzón» (por AJAX, con el
 *    token de la sesión que añade Roundcube) y lleva allí la pestaña entera.
 *    Si el servidor contesta con un aviso, se muestra y se sigue en el correo;
 *    la tarjeta de la bandeja se retira (el aviso explica qué pasa) y vuelve
 *    en otra carga si sigue tocando ofrecerla.
 *
 * 4. Vuelta de «Mi buzón» (rcmail.env.mailway_llave_alta): quita
 *    _mwllave_alta de la barra de direcciones para que recargar no repita la
 *    confirmación.
 *
 * Todo el texto sale de las etiquetas del complemento (rcmail.gettext) y se
 * pone como texto, nunca como HTML.
 */
(function () {
  'use strict';

  var ACCION_ALTA = 'plugin.mailway_llave_alta';
  var ACCION_AHORA_NO = 'plugin.mailway_llave_ahora_no';
  var PARAM_ALTA = '_mwllave_alta';
  // Lo que tarda en aparecer el aviso tras cargar la bandeja: que se vea la
  // lista antes que el aviso.
  var RETRASO_AVISO = 700;
  // Lo más que espera la tarjeta, en el móvil, a que se vayan los avisos
  // emergentes de arriba (Roundcube los quita a los pocos segundos).
  var ESPERA_AVISOS = 12000;
  // La llave de Lucide, la misma de iconos.css (texto fijo).
  var ICONO_LLAVE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 ' +
    '1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/>' +
    '<circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg>';

  /* ------------------------ 1. Zona horaria del acceso ------------------------ */

  function ponerZona() {
    var enlace = document.getElementById('mailway-llave');
    var zona = '';

    if (!enlace) {
      return;
    }
    try {
      zona = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (e) {
      zona = '';
    }
    // El mismo formato que acepta Roundcube para _timezone.
    if (!/^[A-Za-z0-9\/_+-]{1,64}$/.test(zona) || /[?&]_timezone=/.test(enlace.href)) {
      return;
    }
    enlace.href += (enlace.href.indexOf('?') === -1 ? '?' : '&') + '_timezone=' + encodeURIComponent(zona);
  }

  /* -------------------- 1 bis. «Recordarme» en el enlace -------------------- */

  // La casilla «Recordarme durante 7 días» (mailway_sesion) es del formulario,
  // y el botón de la llave es un enlace: lleva _mwrecordar=1 mientras está
  // marcada. Se actualiza al cambiarla, al pulsar el botón (el navegador lee
  // el enlace después) y al cargar (puede volver marcada al ir atrás).
  function ponerRecordar() {
    var enlace = document.getElementById('mailway-llave');
    var casilla = document.getElementById('mwrecordar');
    if (!enlace || !casilla || !window.URL) {
      return;
    }

    function actualizar() {
      var url;
      try {
        url = new URL(enlace.href);
      } catch (e) {
        return;
      }
      if (casilla.checked) {
        url.searchParams.set('_mwrecordar', '1');
      } else {
        url.searchParams.delete('_mwrecordar');
      }
      enlace.href = url.toString();
    }

    casilla.addEventListener('change', actualizar);
    enlace.addEventListener('click', actualizar);
    actualizar();
  }

  function alCargar() {
    ponerZona();
    ponerRecordar();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', alCargar);
  } else {
    alCargar();
  }

  var rc = window.rcmail;
  if (!rc || !rc.addEventListener) {
    return;
  }

  function texto(etiqueta) {
    return rc.gettext(etiqueta, 'mailway_llave');
  }

  function menosMovimiento() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* ------------------------ 3. Añadir llave de acceso ------------------------ */

  // La petición en curso: el botón pulsado y qué hacer si no se puede seguir.
  var enCurso = null;

  function anadir(boton, alFallar) {
    var peticion;

    if (enCurso) {
      return;
    }
    enCurso = { boton: boton, alFallar: alFallar };
    boton.disabled = true;
    boton.setAttribute('aria-busy', 'true');
    peticion = rc.http_post(ACCION_ALTA, {}, rc.set_busy(true, 'loading'));
    // Sin respuesta del servidor (red, 500…), Roundcube ya muestra su aviso:
    // aquí solo se devuelve el botón.
    if (peticion && typeof peticion.fail === 'function') {
      peticion.fail(noSeSigue);
    }
  }

  function noSeSigue() {
    var actual = enCurso;

    enCurso = null;
    if (!actual) {
      return;
    }
    actual.boton.disabled = false;
    actual.boton.removeAttribute('aria-busy');
    if (actual.alFallar) {
      actual.alFallar();
    }
  }

  // Respuesta de plugin.mailway_llave_alta: {url} o {error} (el aviso ya lo
  // ha mostrado Roundcube). El servidor ya ha validado el enlace; aquí solo
  // se comprueba que sea https antes de ir.
  rc.addEventListener(ACCION_ALTA, function (datos) {
    var url = datos && typeof datos.url === 'string' ? datos.url : '';

    if (enCurso && /^https:\/\/[^\s\\]+$/.test(url)) {
      // La pestaña entera: desde el marco de Preferencias, redirect() lo pasa
      // a la ventana principal. Se queda «Cargando» hasta que se va.
      rc.redirect(url, true);
      return;
    }
    noSeSigue();
  });

  /* ------------------------ 2. Aviso de la bandeja ------------------------ */

  var aviso = null;
  var focoPrevio = null;

  function el(etiqueta, atributos, hijos) {
    var nodo = document.createElement(etiqueta);
    var k;

    for (k in atributos) {
      if (Object.prototype.hasOwnProperty.call(atributos, k)) {
        if (k === 'texto') {
          nodo.textContent = atributos[k];
        } else {
          nodo.setAttribute(k, atributos[k]);
        }
      }
    }
    (hijos || []).forEach(function (hijo) {
      nodo.appendChild(hijo);
    });
    return nodo;
  }

  /**
   * En el móvil y la tableta los avisos emergentes del tema van arriba, en el
   * mismo sitio que la tarjeta, y al abrir la bandeja suele haber alguno
   * («No se han encontrado mensajes…», «Cargando…»): la tarjeta espera a que
   * se vayan para no quedar tapada. En el escritorio van abajo y no se
   * espera. Con un límite: si los avisos no se van, la tarjeta sale igual
   * (por encima va el aviso, que dura poco).
   */
  function cuandoNoHayaAvisosArriba(seguir) {
    var limite = Date.now() + ESPERA_AVISOS;
    var estrecha = window.matchMedia && window.matchMedia('(max-width: 768px)').matches;

    function mirar() {
      var pila = document.getElementById('messagestack');
      var hay = pila && pila.querySelector(':scope > div:not(.voice)');
      if (!hay || Date.now() >= limite) {
        seguir();
      } else {
        window.setTimeout(mirar, 250);
      }
    }

    if (estrecha) {
      mirar();
    } else {
      seguir();
    }
  }

  function mostrarAviso() {
    var icono = el('span', { class: 'mailway-llave-aviso-icono', 'aria-hidden': 'true' });
    var principal = el('button', { type: 'button', class: 'mailway-llave-boton mailway-llave-principal', texto: texto('anadir') });
    var secundario = el('button', { type: 'button', class: 'mailway-llave-boton mailway-llave-secundario', texto: texto('ahora_no') });
    var nodo;

    if (aviso || document.getElementById('mailway-llave-aviso')) {
      return;
    }
    icono.innerHTML = ICONO_LLAVE;
    nodo = el('div', {
      id: 'mailway-llave-aviso',
      class: 'mailway-llave-aviso',
      role: 'dialog',
      'aria-modal': 'false',
      'aria-labelledby': 'mailway-llave-aviso-titulo',
      'aria-describedby': 'mailway-llave-aviso-texto',
      tabindex: '-1',
    }, [
      icono,
      el('div', { class: 'mailway-llave-aviso-cuerpo' }, [
        el('h2', { id: 'mailway-llave-aviso-titulo', class: 'mailway-llave-aviso-titulo', texto: texto('aviso_titulo') }),
        el('p', { id: 'mailway-llave-aviso-texto', class: 'mailway-llave-aviso-texto', texto: texto('aviso_texto') }),
        el('div', { class: 'mailway-llave-aviso-botones' }, [principal, secundario]),
      ]),
    ]);

    principal.addEventListener('click', function () {
      anadir(principal, ocultarAviso);
    });
    secundario.addEventListener('click', ahoraNo);
    nodo.addEventListener('keydown', function (e) {
      if ((e.key === 'Escape' || e.key === 'Esc') && !enCurso) {
        e.preventDefault();
        ahoraNo();
      }
      // Las teclas del aviso no llegan a los atajos de Roundcube (la lista se
      // mueve con las flechas y borra con Supr).
      e.stopPropagation();
    });

    aviso = nodo;
    focoPrevio = document.activeElement;
    document.body.appendChild(nodo);
    // Un fotograma en su sitio de partida (fuera de la pantalla) y luego
    // entra: la transición está en la hoja de estilos.
    nodo.getBoundingClientRect();
    window.requestAnimationFrame(function () {
      nodo.classList.add('mailway-llave-visible');
    });
    // El foco va al aviso (se anuncia su título y su texto, y Escape funciona)
    // solo si nadie lo tenía: no se le quita a quien ya está escribiendo o
    // moviéndose por la lista.
    if (!focoPrevio || focoPrevio === document.body || focoPrevio === document.documentElement) {
      try {
        nodo.focus({ preventScroll: true });
      } catch (e) {
        nodo.focus();
      }
    }
  }

  function ocultarAviso() {
    var nodo = aviso;
    var teniaFoco;
    var quitar;

    if (!nodo) {
      return;
    }
    aviso = null;
    teniaFoco = nodo.contains(document.activeElement);
    nodo.classList.remove('mailway-llave-visible');
    quitar = function () {
      if (nodo.parentNode) {
        nodo.parentNode.removeChild(nodo);
      }
    };
    if (menosMovimiento()) {
      quitar();
    } else {
      nodo.addEventListener('transitionend', quitar);
      window.setTimeout(quitar, 600);
    }
    if (teniaFoco) {
      document.activeElement.blur();
      if (focoPrevio && focoPrevio !== document.body && document.documentElement.contains(focoPrevio) && focoPrevio.focus) {
        focoPrevio.focus();
      }
    }
  }

  function ahoraNo() {
    ocultarAviso();
    // Sin bloqueo ni aviso de «Cargando»: es una preferencia. Si no llega,
    // el aviso vuelve en la próxima carga.
    rc.http_post(ACCION_AHORA_NO, {}, false);
  }

  /* ------------------------------ Arranque ------------------------------ */

  function quitarParametroAlta() {
    var url;

    if (!window.history || !window.history.replaceState || !window.URL) {
      return;
    }
    try {
      url = new URL(window.location.href);
      if (url.searchParams.has(PARAM_ALTA)) {
        url.searchParams.delete(PARAM_ALTA);
        window.history.replaceState(window.history.state, document.title, url.pathname + url.search + url.hash);
      }
    } catch (e) {
      // Sin URL ni replaceState se queda como estaba.
    }
  }

  rc.addEventListener('init', function () {
    var botones = document.querySelectorAll('[data-mwllave="anadir"]');
    var i;

    // Configuración > Preferencias > Llaves de acceso.
    for (i = 0; i < botones.length; i++) {
      botones[i].addEventListener('click', function (e) {
        anadir(e.currentTarget, null);
      });
    }

    if (rc.env.mailway_llave_alta) {
      quitarParametroAlta();
    }

    if (rc.env.mailway_llave_aviso && !rc.env.mailway_guia && rc.env.task === 'mail'
      && window.top === window.self && !rc.env.extwin
    ) {
      window.setTimeout(function () {
        cuandoNoHayaAvisosArriba(function () {
          // La guía pudo abrirse por otro camino mientras tanto.
          if (!rc.env.mailway_guia && !document.getElementById('mailway-guia')) {
            mostrarAviso();
          }
        });
      }, menosMovimiento() ? 0 : RETRASO_AVISO);
    }
  });
})();
