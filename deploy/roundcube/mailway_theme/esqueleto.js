/**
 * Barra superior del correo (mailway_theme.php, barra_superior).
 *
 * El servidor pone la barra con «Redactar» (el botón de Roundcube, movido
 * desde el carril), un hueco para la búsqueda, el engranaje de los ajustes
 * rápidos y el avatar de la cuenta. Aquí:
 *
 * - La búsqueda de la lista (correo y contactos) sube a la barra en la
 *   tableta y el escritorio, con sus opciones como filtros desplegables bajo
 *   el campo. En el teléfono vuelve a su sitio de Elastic, encima de la
 *   lista (la barra no se ve). Es el mismo buscador de Elastic, movido: no
 *   se copia nada y sus órdenes siguen siendo las de Roundcube.
 * - Los dos menús de la barra se abren y cierran con el ratón, el dedo y el
 *   teclado (Intro o Espacio en el botón, Escape para cerrar y volver al
 *   botón, y al salir con el tabulador o pulsar fuera se cierran). Solo
 *   uno abierto a la vez.
 * - Lo que hacen sus opciones es lo que ya hacían los botones del carril:
 *   el modo oscuro y «Cerrar sesión» pulsan los de Elastic (que siguen en
 *   el carril, ocultos en la tableta y el escritorio), «Acerca de» abre su
 *   mismo diálogo y «Ver todos los ajustes» va a Configuración.
 * - «Redactar» se alinea con la columna de carpetas, y en el móvil y la
 *   tableta, donde Elastic pone el botón flotante, no se repite en la barra.
 *
 * Solo con el DOM (sin innerHTML): los textos vienen del servidor.
 */
(function () {
  if (!window.rcmail || !rcmail.addEventListener) {
    return;
  }

  var raiz = document.documentElement;
  var barra = null;
  var abierto = null;
  var busqueda = null;

  function modo() {
    var m = window.UI && typeof UI.get_screen_mode === 'function' ? UI.get_screen_mode() : '';
    var ancho = window.innerWidth;

    if (m) {
      return m;
    }

    return ancho <= 480 ? 'phone' : ancho <= 768 ? 'small' : ancho <= 1200 ? 'normal' : 'large';
  }

  function visible(nodo) {
    return !!nodo && !!(nodo.offsetWidth || nodo.offsetHeight || nodo.getClientRects().length);
  }

  /** Pulsa un botón de Elastic: sus manejadores de jQuery sin seguir su enlace («#»). */
  function pulsarJquery(nodo) {
    if (window.jQuery) {
      jQuery(nodo).triggerHandler('click');
    } else {
      nodo.click();
    }
  }

  /* ----------------------------- Menús de la barra ---------------------------- */

  function cerrar(devolverFoco) {
    var actual = abierto;

    if (!actual) {
      return;
    }
    abierto = null;
    actual.panel.hidden = true;
    actual.boton.setAttribute('aria-expanded', 'false');
    actual.caja.classList.remove('mw-abierto');
    if (devolverFoco) {
      actual.boton.focus();
    }
  }

  function enfocables(panel) {
    return Array.prototype.filter.call(panel.querySelectorAll('a[href], button:not([disabled])'), visible);
  }

  function abrir(caja, conTeclado) {
    var boton = caja.querySelector('.mw-barra-boton');
    var panel = caja.querySelector('.mw-panel');
    var primero;

    cerrar(false);
    cerrarFiltros(false);
    panel.hidden = false;
    boton.setAttribute('aria-expanded', 'true');
    caja.classList.add('mw-abierto');
    abierto = { caja: caja, boton: boton, panel: panel };
    actualizarTema();
    // Con el teclado, el foco entra en el menú (en su primera opción, no en
    // el aspa de cerrar); con el ratón se queda en el botón (el tabulador
    // lleva igualmente a las opciones, que van detrás).
    if (conTeclado) {
      primero = enfocables(panel).filter(function (n) {
        return !n.classList.contains('mw-panel-cerrar');
      })[0];
      if (primero) {
        primero.focus();
      }
    }
  }

  function prepararDesplegable(caja) {
    var boton = caja.querySelector('.mw-barra-boton');
    var panel = caja.querySelector('.mw-panel');
    var cerrarBoton = caja.querySelector('.mw-panel-cerrar');

    if (!boton || !panel) {
      return;
    }
    boton.addEventListener('click', function (e) {
      e.preventDefault();
      if (abierto && abierto.caja === caja) {
        cerrar(false);
      } else {
        // detail 0: Intro o Espacio, no un clic.
        abrir(caja, e.detail === 0);
      }
    });
    if (cerrarBoton) {
      cerrarBoton.addEventListener('click', function () {
        cerrar(true);
      });
    }
    caja.addEventListener('keydown', function (e) {
      if ((e.key === 'Escape' || e.key === 'Esc') && abierto && abierto.caja === caja) {
        e.preventDefault();
        // Que Roundcube no cierre además otra cosa con la misma tecla.
        e.stopPropagation();
        cerrar(true);
      }
    });
    caja.addEventListener('focusout', function (e) {
      if (abierto && abierto.caja === caja && e.relatedTarget && !caja.contains(e.relatedTarget)) {
        cerrar(false);
      }
    });
  }

  /* -------------------------- Opciones de los menús --------------------------- */

  function botonTema() {
    return rcmail.env.dark_mode_support === false ? null : document.querySelector('#taskmenu a.theme');
  }

  function actualizarTema() {
    var interruptor = barra && barra.querySelector('.mw-modo-oscuro');

    if (interruptor) {
      interruptor.setAttribute('aria-checked', raiz.classList.contains('dark-mode') ? 'true' : 'false');
    }
  }

  function prepararOpciones() {
    var seccionTema = barra.querySelector('.mw-seccion-tema');
    var interruptor = barra.querySelector('.mw-modo-oscuro');
    var ajustes = barra.querySelector('.mw-todos-ajustes');
    var acerca = barra.querySelector('.mw-opcion-acerca');
    var salir = barra.querySelector('.mw-opcion-salir');

    // Modo oscuro: el botón de Elastic, que cambia el modo, lo recuerda en
    // su cookie y avisa a los marcos. El interruptor sigue a la clase de
    // <html>, también cuando cambia el modo del sistema.
    if (seccionTema && interruptor && botonTema()) {
      seccionTema.hidden = false;
      interruptor.addEventListener('click', function () {
        var original = botonTema();

        if (original) {
          pulsarJquery(original);
        }
        actualizarTema();
      });
      if (window.MutationObserver) {
        new MutationObserver(actualizarTema).observe(raiz, { attributes: true, attributeFilter: ['class'] });
      }
      actualizarTema();
    }

    // «Ver todos los ajustes»: la orden del carril (la que usa Roundcube al
    // cambiar de tarea); con Ctrl, Mayúsculas o el botón central, el enlace
    // normal, que se abre en otra pestaña.
    if (ajustes) {
      ajustes.addEventListener('click', function (e) {
        var original = document.querySelector('#taskmenu a.settings');

        if (!original || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button) {
          return;
        }
        e.preventDefault();
        cerrar(false);
        original.click();
      });
    }

    // «Acerca de»: el diálogo de Elastic, con el texto del botón de título.
    if (acerca) {
      acerca.addEventListener('click', function () {
        var original = document.querySelector('#taskmenu a.about');

        cerrar(false);
        if (window.UI && typeof UI.about_dialog === 'function') {
          UI.about_dialog(acerca);
        } else if (original) {
          original.click();
        }
      });
    }

    // «Cerrar sesión»: el botón de Roundcube (su orden lleva el token).
    if (salir) {
      salir.addEventListener('click', function () {
        var original = document.querySelector('#taskmenu a.logout');

        cerrar(false);
        if (original) {
          original.click();
        } else {
          rcmail.command('logout');
        }
      });
    }
  }

  /* --------------------------------- Búsqueda --------------------------------- */

  /**
   * Sube el buscador de la lista a la barra (tableta y escritorio) o lo
   * devuelve a su sitio (teléfono). Sus opciones (#searchmenu) van detrás,
   * al final del hueco: Elastic, al abrirlas, oculta lo que las sigue (la
   * lista) y aquí no las sigue nada, así que quedan como un desplegable
   * bajo el campo. En su sitio, el orden es el de Elastic: buscador,
   * opciones y lista.
   */
  function colocarBusqueda() {
    var b = busqueda;
    var arriba;
    var padre;

    if (!b) {
      return;
    }
    arriba = modo() !== 'phone';
    if ((b.buscador.parentNode === b.hueco) === arriba) {
      return;
    }
    cerrarFiltros(false);
    if (arriba) {
      b.hueco.appendChild(b.buscador);
      if (b.opciones) {
        b.hueco.appendChild(b.opciones);
      }
    } else {
      padre = b.sitio.parentNode;
      if (b.opciones) {
        padre.insertBefore(b.opciones, b.sitio.nextSibling);
        padre.insertBefore(b.buscador, b.opciones);
      } else {
        padre.insertBefore(b.buscador, b.sitio.nextSibling);
      }
    }
    raiz.classList.toggle('mw-busqueda-arriba', arriba);
  }

  function filtrosAbiertos() {
    return !!busqueda && busqueda.buscador.classList.contains('open');
  }

  /** Cierra los filtros con el mismo botón (Elastic deja la lista como estaba). */
  function cerrarFiltros(devolverFoco) {
    if (!filtrosAbiertos() || !busqueda.boton) {
      return;
    }
    if (window.jQuery) {
      jQuery(busqueda.boton).trigger('click');
    } else {
      busqueda.boton.click();
    }
    if (devolverFoco) {
      busqueda.boton.focus();
    }
  }

  function prepararBusqueda() {
    var hueco = barra.querySelector('.mw-barra-busqueda');
    var lista = document.getElementById('layout-list');
    var buscador;
    var boton;
    var opciones;
    var sitio;
    var nombre;
    var texto;

    if (!hueco || !lista || ['mail', 'addressbook'].indexOf(rcmail.env.task) === -1) {
      return;
    }
    buscador = lista.querySelector(':scope > .searchbar');
    if (!buscador) {
      return;
    }
    boton = buscador.querySelector('a.options');
    opciones = boton ? document.getElementById(boton.getAttribute('data-target') || '') : null;
    if (opciones && opciones.parentNode !== lista) {
      opciones = null;
    }

    // Las opciones son los filtros de la búsqueda: se llaman así.
    nombre = hueco.getAttribute('data-filtros');
    if (boton && nombre) {
      boton.setAttribute('title', nombre);
      texto = boton.querySelector('.inner');
      if (texto) {
        texto.textContent = nombre;
      }
      if (opciones) {
        boton.setAttribute('aria-controls', opciones.id);
      }
    }

    sitio = document.createElement('span');
    sitio.className = 'mw-sitio-busqueda';
    sitio.hidden = true;
    lista.insertBefore(sitio, buscador);
    busqueda = { hueco: hueco, buscador: buscador, boton: boton, opciones: opciones, sitio: sitio };

    // Abiertos en la barra: Escape y un clic fuera (también en el mensaje
    // abierto, ver preparar) los cierran; en la lista, Elastic los cierra
    // con su botón o al buscar. Las listas
    // desplegables de Elastic, sus calendarios y diálogos cuentan como
    // dentro: se abren encima de la página, fuera del hueco.
    hueco.addEventListener('keydown', function (e) {
      if ((e.key === 'Escape' || e.key === 'Esc') && filtrosAbiertos() && busqueda.buscador.parentNode === hueco) {
        e.preventDefault();
        e.stopPropagation();
        cerrarFiltros(true);
      }
    });
    document.addEventListener('pointerdown', function (e) {
      var t = e.target;

      if (filtrosAbiertos() && busqueda.buscador.parentNode === hueco && t && t.closest
        && !hueco.contains(t) && !t.closest('.popover, .ui-datepicker, .ui-dialog, .ui-widget-overlay')
      ) {
        cerrarFiltros(false);
      }
    }, true);
    if (boton) {
      boton.addEventListener('click', function () {
        cerrar(false);
      });
    }

    // En la tableta, con un mensaje abierto, la lista no se ve: al buscar
    // desde la barra se vuelve a ella para ver los resultados.
    rcmail.addEventListener('beforesearch', function () {
      if (busqueda.buscador.parentNode === hueco && !visible(lista) && window.UI && typeof UI.show_list === 'function') {
        UI.show_list();
      }
    });

    colocarBusqueda();
  }

  /* ------------------------------- Redactar ---------------------------------- */

  /**
   * «Redactar» a la altura de la columna de carpetas (en la tableta no se ve
   * y el botón toma su ancho), para que la búsqueda empiece donde empieza la
   * lista. La columna se puede ensanchar con su separador.
   */
  function prepararAncho() {
    var carpetas = document.querySelector('#layout-sidebar:not(.sidebar-right)');
    var medir;

    if (!carpetas) {
      return;
    }
    medir = function () {
      var ancho = carpetas.offsetWidth;
      var m = modo();

      if (ancho > 0 && (m === 'normal' || m === 'large')) {
        barra.style.setProperty('--mw-ancho-carpetas', ancho + 'px');
      } else {
        barra.style.removeProperty('--mw-ancho-carpetas');
      }
    };
    if (window.ResizeObserver) {
      new ResizeObserver(medir).observe(carpetas);
    }
    rcmail.addEventListener('skin-resize', medir);
    medir();
  }

  /**
   * En el móvil y la tableta Elastic copia «Redactar» en un botón flotante
   * al cargar la página. Si la ventana se estrecha después, no lo hace: se
   * crea aquí uno igual (mismas clases, pulsa el original), para que
   * «Redactar» no desaparezca. La clase en <html> quita el de la barra
   * mientras haya flotante.
   */
  function prepararFlotante() {
    var original = barra.querySelector('a.compose[data-fab]');
    var lista = document.getElementById('layout-list');
    var revisar;

    if (!original || !lista) {
      return;
    }
    revisar = function () {
      var m = modo();
      var caja;
      var copia;
      var texto;

      if ((m === 'phone' || m === 'small') && !document.querySelector('.floating-action-buttons')
        && rcmail.env.task === 'mail' && !rcmail.env.action
      ) {
        copia = document.createElement('a');
        copia.className = 'compose button';
        copia.href = '#';
        copia.setAttribute('role', 'button');
        texto = document.createElement('span');
        texto.className = 'inner';
        texto.textContent = (original.textContent || '').trim();
        copia.appendChild(texto);
        copia.addEventListener('click', function (e) {
          e.preventDefault();
          original.click();
        });
        caja = document.createElement('div');
        caja.className = 'floating-action-buttons';
        caja.appendChild(copia);
        lista.appendChild(caja);
      }
      raiz.classList.toggle('mw-con-flotante', !!document.querySelector('.floating-action-buttons a.compose'));
    };
    rcmail.addEventListener('skin-resize', revisar);
    revisar();
  }

  /* -------------------------------- Arranque --------------------------------- */

  function preparar() {
    barra = document.getElementById('mw-barra');
    if (!barra || barra.getAttribute('data-preparada')) {
      return;
    }
    barra.setAttribute('data-preparada', '1');

    Array.prototype.forEach.call(barra.querySelectorAll('.mw-desplegable'), prepararDesplegable);
    // La lista de Roundcube atiende el teclado de toda la página mientras
    // la cree enfocada (Intro abre el mensaje, Espacio lo selecciona); se
    // entera al pulsar fuera o con el tabulador, no si el foco llega a la
    // barra de otro modo (un atajo, un lector de pantalla). Al entrar en la
    // barra, la lista suelta el teclado.
    barra.addEventListener('focusin', function () {
      ['message_list', 'contact_list'].forEach(function (nombre) {
        var lista = rcmail[nombre];

        if (lista && lista.focused && typeof lista.blur === 'function') {
          lista.blur();
        }
      });
    });
    prepararOpciones();
    prepararBusqueda();
    prepararAncho();

    // Pulsar fuera de un menú abierto lo cierra; también entrar en un marco
    // (el mensaje abierto), que no avisa a esta página de sus clics.
    document.addEventListener('pointerdown', function (e) {
      if (abierto && e.target && !abierto.caja.contains(e.target)) {
        cerrar(false);
      }
    }, true);
    window.addEventListener('blur', function () {
      window.setTimeout(function () {
        if (document.activeElement && document.activeElement.tagName === 'IFRAME') {
          cerrar(false);
          if (busqueda && busqueda.buscador.parentNode === busqueda.hueco) {
            cerrarFiltros(false);
          }
        }
      }, 0);
    });
    rcmail.addEventListener('skin-resize', function () {
      cerrar(false);
      colocarBusqueda();
    });
  }

  // Lo antes posible, para que la búsqueda no salte de sitio al cargar; el
  // botón flotante, cuando Elastic ya ha puesto el suyo.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', preparar);
  } else {
    preparar();
  }
  rcmail.addEventListener('init', function () {
    preparar();
    if (barra) {
      prepararFlotante();
      colocarBusqueda();
    }
  });
})();
