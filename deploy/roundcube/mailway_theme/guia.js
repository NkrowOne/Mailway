/*
 * Guía del correo (mailway_theme.php): un recorrido sobre la bandeja real.
 *
 * Empieza con una presentación centrada («Aprende a usar tu correo»,
 * «Empezar» y «Omitir») y sigue paso a paso: oscurece la pantalla, deja a la
 * vista el elemento de cada paso (redactar, buscar, carpetas, correo no
 * deseado y configuración) y lo explica junto a él, con una flecha y un
 * ejemplo. Lo que señala cada paso depende del diseño de Elastic: en el
 * teléfono el carril y las carpetas están ocultos y se señala el botón que
 * los abre; si no se encuentra nada visible, el paso sale centrado.
 *
 * El servidor solo carga este script en la lista de la bandeja y cuando toca
 * (rcmail.env.mailway_guia): la primera vez del buzón o con «Ver la guía». Al
 * omitirla (también con Esc) o terminarla se anota en sus preferencias con
 * plugin.mailway_guia, por POST con el token de la sesión; en el repaso no se
 * anota nada.
 *
 * Mientras está abierta es modal: un velo recoge los clics, el foco se queda
 * en el globo (Tab no sale de él) y ninguna tecla llega a los atajos de
 * Roundcube (la lista se mueve con las flechas y borra con Supr). ← y →
 * cambian de paso; al cerrarla, el foco vuelve a donde estaba. Los colores
 * son las variables de mailway.css, así que sigue el modo claro u oscuro.
 *
 * Todo el contenido es texto fijo de este fichero o de la propia interfaz
 * (nombres de botones y carpetas, siempre como texto): nunca HTML de fuera.
 */
(function () {
  'use strict';

  if (!window.rcmail || window.top !== window.self || window.__mailwayGuia) return;
  window.__mailwayGuia = true;

  var ACCION = 'plugin.mailway_guia';
  var NUBIMIO_WEB = 'https://www.nubimio.com';
  // Sin «Ofrecido por» en el webmail general de la instancia, que ya es de
  // Nubimio (mailway_theme.php lo dice con ofrecido: false).
  var conFirma = true;
  var CURVA = 'cubic-bezier(.2,.8,.2,1)';

  /* ------------------------------- Utilidades ------------------------------- */

  function el(etiqueta, atributos, hijos) {
    var nodo = document.createElement(etiqueta);
    for (var k in atributos || {}) {
      if (!Object.prototype.hasOwnProperty.call(atributos, k) || atributos[k] === null || atributos[k] === undefined) continue;
      if (k === 'texto') nodo.textContent = atributos[k];
      else if (k.indexOf('on') === 0) nodo.addEventListener(k.slice(2), atributos[k]);
      else nodo.setAttribute(k, atributos[k]);
    }
    (hijos || []).forEach(function (h) {
      if (h) nodo.appendChild(typeof h === 'string' ? document.createTextNode(h) : h);
    });
    return nodo;
  }

  function consulta(media) {
    return Boolean(window.matchMedia && window.matchMedia(media).matches);
  }

  function menosMovimiento() {
    return consulta('(prefers-reduced-motion: reduce)');
  }

  /** Pantalla táctil (Elastic marca <html> con «touch»): sin arrastrar ni atajos. */
  function tactil() {
    return document.documentElement.classList.contains('touch') || consulta('(pointer: coarse)');
  }

  /** El diseño de teléfono de Elastic (un panel cada vez). */
  function telefono() {
    return document.documentElement.classList.contains('layout-phone') || window.innerWidth <= 480;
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

  function primeroVisible(selector) {
    var nodos = document.querySelectorAll(selector);
    for (var i = 0; i < nodos.length; i++) if (visible(nodos[i])) return nodos[i];
    return null;
  }

  function limitar(valor, minimo, maximo) {
    return Math.max(minimo, Math.min(maximo, valor));
  }

  /** El texto de un elemento de la interfaz (su etiqueta), o el de respaldo. */
  function rotuloDe(selector, respaldo) {
    var nodo = document.querySelector(selector);
    var texto = '';
    // Sin el contador de no leídos que Elastic pone dentro del nombre de la
    // carpeta: «Spam», no «Spam1».
    for (var hijo = nodo ? nodo.firstChild : null; hijo; hijo = hijo.nextSibling) {
      if (hijo.nodeType !== 1 || !hijo.classList.contains('unreadcount')) texto += hijo.textContent || '';
    }
    texto = texto.replace(/\s+/g, ' ').trim();
    return texto && texto.length <= 40 ? texto : respaldo;
  }

  /* --------------------------------- Iconos --------------------------------- */

  // Trazos de Lucide, los mismos iconos de línea que pone iconos.css.
  var TRAZO = {
    correo: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7.5 6.8 5a2 2 0 0 0 2.4 0L20 7.5"/>',
    lupa: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    carpeta: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    flecha: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  };

  /** Un icono de línea; los trazos son siempre los de TRAZO (texto fijo). */
  function icono(trazos, tamano) {
    var span = el('span', { class: 'mwg-icono', 'aria-hidden': 'true' });
    span.innerHTML = '<svg width="' + tamano + '" height="' + tamano + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false">' +
      trazos + '</svg>';
    return span;
  }

  /**
   * «Ofrecido por nubimio_»: el mismo enlace que el servidor pone al pie de
   * las carpetas (con el logotipo en vector); si no está, con el nombre.
   */
  function ofrecidoPor() {
    var fuente = document.querySelector('#mailway-ofrecido a.mw-ofrecido');
    if (fuente) return fuente.cloneNode(true);
    return el('a', { class: 'mw-ofrecido', href: NUBIMIO_WEB, target: '_blank', rel: 'noopener noreferrer' }, [
      el('span', { texto: 'Ofrecido por' }),
      el('span', { class: 'mw-nubimio-texto', texto: 'Nubimio' }),
    ]);
  }

  /* --------------------------------- Pasos ---------------------------------- */

  function ejemplo(hijos, clase) {
    return el('div', { class: 'mwg-ejemplo' + (clase ? ' ' + clase : '') }, hijos);
  }

  /*
   * Los pasos, después de la presentación. Cada uno prueba sus `objetivos`
   * por orden y señala el primero que se vea; el objetivo puede cambiar el
   * texto, el ejemplo, la nota y los lados por los que abrir el globo (por
   * orden de preferencia). Si no se ve ninguno, el paso sale centrado con
   * sus valores generales. Los nombres de botones y carpetas se leen de la
   * propia interfaz, así que siguen a lo que de verdad pone en pantalla.
   */
  function construirPasos(datos) {
    var redactar = rotuloDe('#mw-barra a.compose .inner, #taskmenu a.compose .inner', 'Redactar');
    var configuracion = rotuloDe('#taskmenu a.settings .inner', 'Configuración');
    var borradores = rotuloDe('#mailboxlist li.drafts > a .name, #mailboxlist li.drafts > a', 'Borradores');
    var carpetaSpam = rotuloDe('#mailboxlist li.junk > a .name, #mailboxlist li.junk > a', 'SPAM');
    var botonSpam = rotuloDe('#layout-content .header a.junk .inner, #layout-content .header a.junk', 'SPAM');
    var noSpam = rotuloDe('#layout-content .header a.notjunk .inner, #layout-content .header a.notjunk', 'No es spam');
    var mas = rotuloDe('#messagemenulink .inner, #messagemenulink', 'Más');
    var mover = 'Mover a…';

    var pasos = [];

    pasos.push({
      id: 'redactar',
      titulo: 'Escribe un mensaje',
      texto: 'Pulsa «' + redactar + '» para escribir un mensaje nuevo.',
      ejemplo: function () {
        return ejemplo([
          el('span', { class: 'mwg-rotulo', texto: 'Para' }), el('span', { texto: 'ana@empresa.es' }),
          el('span', { class: 'mwg-rotulo', texto: 'Asunto' }), el('span', { texto: 'Presupuesto de marzo' }),
        ], 'mwg-tabla');
      },
      nota: 'Mientras escribes, se guarda un borrador en «' + borradores + '» cada minuto.',
      objetivos: [
        // En la barra superior (tableta y escritorio), en el botón flotante
        // (móvil) o, en una página sin barra, en el carril.
        { sel: '#mw-barra a.compose', lados: ['bottom', 'right'] },
        { sel: '.floating-action-buttons a.compose', lados: ['top', 'left'] },
        { sel: '#taskmenu a.compose', lados: ['right', 'bottom', 'top'] },
      ],
    });

    pasos.push({
      id: 'buscar',
      titulo: 'Busca en tu correo',
      texto: 'Escribe un nombre, un asunto o una palabra y pulsa Intro.',
      ejemplo: function () {
        return ejemplo([
          el('div', { class: 'mwg-buscador' }, [
            icono(TRAZO.lupa, 15),
            el('span', { class: 'mwg-consulta' }, ['factura', el('span', { class: 'mwg-cursor', 'aria-hidden': 'true' })]),
          ]),
        ]);
      },
      nota: 'Para buscar también en el texto de los mensajes, abre los filtros del buscador.',
      objetivos: [
        { sel: '#mw-barra .searchbar', lados: ['bottom', 'left', 'right'] },
        { sel: '#layout-list .searchbar', lados: ['bottom', 'right', 'top'] },
      ],
    });

    var moverConMenu = function () {
      // Con la barra del mensaje a la vista (escritorio y tableta) «Más» está
      // en ella; en el teléfono, dentro del menú ⋮ del mensaje.
      return primeroVisible('#messagemenulink')
        ? 'Para mover un mensaje, ábrelo y elige «' + mas + '» > «' + mover + '».'
        : 'Para mover un mensaje, ábrelo y elige ⋮ > «' + mas + '» > «' + mover + '».';
    };
    pasos.push({
      id: 'carpetas',
      titulo: 'Ordena tus mensajes',
      texto: 'Tus carpetas están en el panel de carpetas.',
      nota: moverConMenu,
      objetivos: [
        {
          // Con ratón: arrastrar un mensaje hasta la carpeta.
          sel: '#layout-sidebar #mailboxlist',
          si: function () { return !tactil(); },
          texto: 'Arrastra un mensaje hasta una carpeta para moverlo.',
          ejemplo: function () {
            return ejemplo([
              el('span', { class: 'mwg-ficha' }, [icono(TRAZO.correo, 15), el('span', { texto: 'Factura de marzo' })]),
              el('span', { class: 'mwg-entre' }, [icono(TRAZO.flecha, 15)]),
              el('span', { class: 'mwg-ficha mwg-ficha-carpeta' }, [icono(TRAZO.carpeta, 15), el('span', { texto: 'Facturas' })]),
            ], 'mwg-arrastre');
          },
          nota: 'Crea carpetas nuevas en «' + configuracion + '» > «Carpetas».',
          lados: ['right', 'bottom'],
        },
        {
          sel: '#layout-sidebar #mailboxlist',
          texto: 'Pulsa una carpeta para ver sus mensajes.',
          lados: ['right', 'bottom'],
        },
        {
          // Teléfono y tableta: las carpetas se abren con este botón.
          sel: '#messagelist-header a.back-sidebar-button',
          texto: 'Pulsa este botón para consultar tus carpetas y seleccionar otra.',
          lados: ['bottom', 'right'],
        },
      ],
    });

    if (datos.spam) {
      pasos.push({
        id: 'spam',
        titulo: 'Correo no deseado',
        texto: 'Abre un mensaje y elige «' + botonSpam + '» en sus acciones. Pasa a la carpeta «' + carpetaSpam + '».',
        nota: 'Si te equivocas, abre el mensaje en «' + carpetaSpam + '» y elige «' + noSpam + '».',
        objetivos: [
          {
            sel: '#layout-content .header a.junk',
            texto: 'Selecciona un mensaje y pulsa este botón para marcarlo como spam. Pasa a la carpeta «' + carpetaSpam + '».',
            nota: 'Si te equivocas, selecciónalo en «' + carpetaSpam + '» y pulsa «' + noSpam + '».',
            lados: ['bottom', 'left', 'right'],
          },
          {
            // Teléfono: las acciones del mensaje están en el menú ⋮.
            sel: '#messagelist-header a.toolbar-menu-button',
            texto: 'Abre un mensaje, pulsa ⋮ y elige «' + botonSpam + '». Pasa a la carpeta «' + carpetaSpam + '».',
            lados: ['bottom', 'left'],
          },
        ],
      });
    }

    var ajustes = [['Tu firma', 'Identidades']];
    if (datos.ausencia) ajustes.push(['Respuesta automática', 'Aviso de ausencia'], ['Reglas para ordenar', 'Filtros']);
    if (datos.contrasena) ajustes.push(['Tu contraseña', 'Contraseña']);
    var que = datos.ausencia ? 'tu firma, el aviso de ausencia o los filtros' : 'tu firma y tus preferencias';
    pasos.push({
      id: 'configuracion',
      titulo: 'Personaliza tu correo',
      texto: 'En «' + configuracion + '» puedes cambiar ' + que + '.',
      ejemplo: function () {
        var hijos = [];
        ajustes.forEach(function (fila) {
          hijos.push(el('span', { class: 'mwg-rotulo', texto: fila[0] }), el('span', { class: 'mwg-seccion', texto: fila[1] }));
        });
        return ejemplo(hijos, 'mwg-tabla');
      },
      nota: 'Repite esta guía cuando quieras desde «' + configuracion + '» > «Preferencias».',
      objetivos: [
        {
          // Tableta y escritorio: el engranaje de la barra superior.
          sel: '#mw-barra .mw-boton-ajustes',
          texto: 'Pulsa el engranaje y elige «Ver todos los ajustes» para cambiar ' + que + '.',
          lados: ['bottom', 'left'],
        },
        { sel: '#taskmenu a.settings', lados: ['right', 'top', 'bottom'] },
        {
          // Teléfono: el carril está en el menú ☰ de la lista.
          sel: '#messagelist-header a.task-menu-button',
          texto: 'Abre el menú y pulsa «' + configuracion + '» para cambiar ' + que + '.',
          lados: ['bottom', 'right'],
        },
      ],
      principal: 'Finalizar',
    });

    return pasos;
  }

  /**
   * Lo que señala ahora el paso: el primer objetivo visible (y que cumpla su
   * condición) con su rectángulo, o null si no se ve ninguno.
   */
  function elegir(paso) {
    var lista = paso.objetivos || [];
    for (var i = 0; i < lista.length; i++) {
      var objetivo = lista[i];
      if (objetivo.si && !objetivo.si()) continue;
      var nodo = primeroVisible(objetivo.sel);
      if (!nodo) continue;
      var r = nodo.getBoundingClientRect();
      return {
        indice: i,
        objetivo: objetivo,
        nodo: nodo,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        redondo: esRedondo(nodo, r),
      };
    }
    return null;
  }

  /** Un botón redondo se señala con un hueco redondo. */
  function esRedondo(nodo, r) {
    var radio = parseFloat(window.getComputedStyle(nodo).borderTopLeftRadius) || 0;
    return Math.abs(r.width - r.height) < 2 && radio >= r.width / 2 - 1;
  }

  /*
   * Dónde abrir el globo junto a la zona: el primer lado de `lados` en el que
   * cabe entero en la pantalla con la flecha apuntando a la zona. null si no
   * cabe en ninguno.
   */
  function situar(zona, lados, ancho, alto, vw, vh, margen) {
    var separacion = 14;
    var cx = (zona.left + zona.right) / 2;
    var cy = (zona.top + zona.bottom) / 2;
    for (var i = 0; i < lados.length; i++) {
      var lado = lados[i];
      var vertical = lado === 'top' || lado === 'bottom';
      var p;
      if (lado === 'bottom') p = { left: limitar(cx - ancho / 2, margen, vw - margen - ancho), top: zona.bottom + separacion };
      else if (lado === 'top') p = { left: limitar(cx - ancho / 2, margen, vw - margen - ancho), top: zona.top - separacion - alto };
      else if (lado === 'right') p = { left: zona.right + separacion, top: limitar(cy - alto / 2, margen, vh - margen - alto) };
      else p = { left: zona.left - separacion - ancho, top: limitar(cy - alto / 2, margen, vh - margen - alto) };
      if (p.left < margen - 0.5 || p.top < margen - 0.5 || p.left + ancho > vw - margen + 0.5 || p.top + alto > vh - margen + 0.5) continue;
      // La flecha, frente al centro de la zona; si la zona es más grande que
      // el globo, dentro de lo que tienen en común.
      var largo = vertical ? ancho : alto;
      var flecha = vertical ? cx - p.left : cy - p.top;
      var desde = vertical ? zona.left - p.left : zona.top - p.top;
      var hasta = vertical ? zona.right - p.left : zona.bottom - p.top;
      flecha = limitar(flecha, 22, largo - 22);
      if (flecha < desde + 6 || flecha > hasta - 6) {
        if (Math.min(hasta, largo - 22) - Math.max(desde, 22) < 8) continue;
        flecha = (Math.max(desde, 22) + Math.min(hasta, largo - 22)) / 2;
      }
      p.lado = lado;
      p.flecha = flecha;
      return p;
    }
    return null;
  }

  /* --------------------------------- Guía ----------------------------------- */

  var abierta = null;

  function abrir(datos) {
    if (abierta) return;
    var repaso = Boolean(datos.repaso);
    var pasos = [{ tipo: 'portada', id: 'presentacion' }].concat(construirPasos(datos));
    var total = pasos.length - 1;
    var actual = 0;
    var cerrada = false;
    var focoAnterior = document.activeElement;
    var temporizador = null;
    var huellaActual = '';
    var objetivoActual = -1;

    var velo = el('div', { class: 'mwg-velo', 'aria-hidden': 'true' });
    var pulso = el('div', { class: 'mwg-pulso' });
    var hueco = el('div', { class: 'mwg-hueco', 'aria-hidden': 'true' }, [pulso]);
    var globo = el('div', {
      class: 'mwg-globo',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'mwg-titulo',
      'aria-describedby': 'mwg-texto',
    });
    // Cada paso se anuncia entero, no solo el botón que recibe el foco.
    var anuncio = el('p', { class: 'mwg-lector', 'aria-live': 'polite' });
    var raiz = el('div', { id: 'mailway-guia', 'data-modo': repaso ? 'repaso' : 'primera' }, [velo, hueco, globo, anuncio]);
    document.body.appendChild(raiz);

    function boton(texto, clase, alPulsar) {
      return el('button', { type: 'button', class: 'mwg-boton ' + clase, texto: texto, onclick: alPulsar });
    }

    function valor(v) {
      return typeof v === 'function' ? v() : v;
    }

    /** El contenido del globo para el paso actual; devuelve su botón principal. */
    function pintar(zona) {
      var paso = pasos[actual];
      var principal;
      globo.replaceChildren();
      globo.className = 'mwg-globo';
      globo.setAttribute('data-paso', paso.id);

      if (paso.tipo === 'portada') {
        globo.classList.add('mwg-portada');
        principal = boton('Empezar', 'mwg-primario', function () { ir(actual + 1); });
        globo.appendChild(el('div', { class: 'mwg-cuerpo' }, [
          el('div', { class: 'mwg-tesela' }, [icono(TRAZO.correo, 24)]),
          el('h2', { id: 'mwg-titulo', texto: 'Aprende a usar tu correo' }),
          el('p', { id: 'mwg-texto', class: 'mwg-texto', texto: 'Un recorrido de un minuto por lo esencial: escribir, buscar, ordenar y personalizar tu correo.' }),
          el('div', { class: 'mwg-pie' }, [boton('Omitir', 'mwg-secundario', function () { cerrar(); }), principal]),
        ]));
        if (conFirma) globo.appendChild(el('div', { class: 'mwg-firma' }, [ofrecidoPor()]));
        anuncio.textContent = '';
        return principal;
      }

      var objetivo = zona ? zona.objetivo : {};
      var texto = valor(objetivo.texto || paso.texto);
      var muestra = valor(objetivo.ejemplo || paso.ejemplo || null);
      var nota = valor(objetivo.nota || paso.nota || null);
      var puntos = el('div', { class: 'mwg-puntos', 'aria-hidden': 'true' });
      for (var i = 1; i <= total; i++) {
        puntos.appendChild(el('span', { class: i === actual ? 'mwg-actual' : i < actual ? 'mwg-hecho' : null }));
      }
      principal = boton(paso.principal || 'Siguiente', 'mwg-primario', function () {
        if (actual === total) cerrar();
        else ir(actual + 1);
      });
      globo.appendChild(el('div', { class: 'mwg-cabeza' }, [
        el('span', { class: 'mwg-progreso', texto: 'Paso ' + actual + ' de ' + total }),
        el('button', { type: 'button', class: 'mwg-omitir', texto: 'Omitir', onclick: function () { cerrar(); } }),
      ]));
      globo.appendChild(el('h2', { id: 'mwg-titulo', texto: paso.titulo }));
      globo.appendChild(el('p', { id: 'mwg-texto', class: 'mwg-texto', texto: texto }));
      if (muestra) globo.appendChild(muestra);
      if (nota) globo.appendChild(el('p', { class: 'mwg-nota', texto: nota }));
      globo.appendChild(el('div', { class: 'mwg-pie' }, [
        puntos,
        boton('Anterior', 'mwg-secundario', function () { ir(actual - 1); }),
        principal,
      ]));
      anuncio.textContent = 'Paso ' + actual + ' de ' + total + '. ' + paso.titulo + '. ' + texto + (nota ? ' ' + nota : '');
      return principal;
    }

    function dimensiones() {
      return { vw: document.documentElement.clientWidth || window.innerWidth, vh: window.innerHeight };
    }

    /** El hueco sobre la zona (con un poco de aire y dentro de la pantalla), o cerrado en el centro. */
    function colocarHueco(zona) {
      var d = dimensiones();
      if (!zona) {
        hueco.style.left = d.vw / 2 + 'px';
        hueco.style.top = d.vh / 2 + 'px';
        hueco.style.width = '0px';
        hueco.style.height = '0px';
        hueco.classList.add('mwg-sin-borde');
        return;
      }
      var aire = zona.redondo ? 6 : 4;
      var izquierda = Math.max(2, zona.left - aire);
      var arriba = Math.max(2, zona.top - aire);
      hueco.style.left = izquierda + 'px';
      hueco.style.top = arriba + 'px';
      hueco.style.width = Math.min(d.vw - 2, zona.right + aire) - izquierda + 'px';
      hueco.style.height = Math.min(d.vh - 2, zona.bottom + aire) - arriba + 'px';
      hueco.style.borderRadius = zona.redondo ? '50%' : '12px';
      hueco.classList.remove('mwg-sin-borde');
    }

    /*
     * El globo: la presentación y los pasos sin nada que señalar, centrados;
     * cada paso, junto a lo que señala con la flecha hacia ello, por el
     * primer lado en que quepa; si no cabe en ninguno, en el teléfono como
     * hoja abajo (o arriba si lo señalado está abajo) y en pantallas grandes,
     * abajo o arriba en el centro, donde no lo tape.
     */
    function colocarGlobo(zona) {
      var paso = pasos[actual];
      var d = dimensiones();
      var movil = telefono();
      var punta = globo.querySelector('.mwg-flecha');
      if (punta) punta.remove();
      globo.classList.remove('mwg-hoja', 'mwg-hoja-arriba', 'mwg-con-flecha');
      globo.style.left = globo.style.top = '';
      globo.style.setProperty('--mwg-dx', '0px');
      globo.style.setProperty('--mwg-dy', '6px');
      var ancho = globo.offsetWidth;
      var alto = globo.offsetHeight;
      var margen = movil ? 12 : 16;
      if (paso.tipo || !zona) {
        globo.style.left = Math.round((d.vw - ancho) / 2) + 'px';
        globo.style.top = Math.round(Math.max(margen, (d.vh - alto) / 2)) + 'px';
        return;
      }
      var lados = (zona.objetivo.lados || []).concat(['bottom', 'top', 'right', 'left']);
      var p = situar({ left: zona.left - 6, top: zona.top - 6, right: zona.right + 6, bottom: zona.bottom + 6 },
        lados, ancho, alto, d.vw, d.vh, margen);
      if (!p) {
        if (movil) {
          globo.classList.add('mwg-hoja');
          if ((zona.top + zona.bottom) / 2 > d.vh / 2) globo.classList.add('mwg-hoja-arriba');
          return;
        }
        var abajo = d.vh - margen - alto;
        var tapa = zona.bottom > abajo && zona.top < d.vh - margen;
        globo.style.left = Math.round((d.vw - ancho) / 2) + 'px';
        globo.style.top = (tapa ? margen : abajo) + 'px';
        return;
      }
      globo.style.left = Math.round(p.left) + 'px';
      globo.style.top = Math.round(p.top) + 'px';
      var desplazamiento = { bottom: ['0px', '-6px'], top: ['0px', '6px'], right: ['-6px', '0px'], left: ['6px', '0px'] }[p.lado];
      globo.style.setProperty('--mwg-dx', desplazamiento[0]);
      globo.style.setProperty('--mwg-dy', desplazamiento[1]);
      var clase = { bottom: 'mwg-arriba', top: 'mwg-abajo', right: 'mwg-izquierda', left: 'mwg-derecha' }[p.lado];
      punta = el('div', { class: 'mwg-flecha ' + clase, 'aria-hidden': 'true' });
      if (p.lado === 'bottom' || p.lado === 'top') punta.style.left = Math.round(p.flecha - 7) + 'px';
      else punta.style.top = Math.round(p.flecha - 7) + 'px';
      globo.classList.add('mwg-con-flecha');
      globo.appendChild(punta);
    }

    function huella(zona) {
      return zona ? [zona.indice, zona.left, zona.top, zona.right, zona.bottom].map(Math.round).join(',') : '';
    }

    function zonaActual() {
      var paso = pasos[actual];
      return paso.tipo ? null : elegir(paso);
    }

    /*
     * Vuelve a colocar todo (al redimensionar, al girar el teléfono o si lo
     * señalado se mueve). Si ahora se señala otro objetivo (Elastic ha pasado
     * de un diseño a otro), el texto también cambia.
     */
    function recolocar() {
      if (cerrada) return;
      var zona = zonaActual();
      huellaActual = huella(zona);
      colocarHueco(zona);
      var indice = zona ? zona.indice : -1;
      if (indice !== objetivoActual && !pasos[actual].tipo) {
        objetivoActual = indice;
        var enFoco = globo.contains(document.activeElement);
        var principal = pintar(zona);
        if (enFoco) principal.focus({ preventScroll: true });
      }
      colocarGlobo(zona);
    }

    function latido() {
      pulso.classList.remove('mwg-latido');
      if (menosMovimiento() || pasos[actual].tipo) return;
      void pulso.offsetWidth;
      pulso.classList.add('mwg-latido');
    }

    /** Al paso `indice`: el hueco va hacia lo que señala y, al llegar, aparece su globo. */
    function ir(indice) {
      if (cerrada || indice < 0 || indice >= pasos.length || indice === actual) return;
      actual = indice;
      clearTimeout(temporizador);
      globo.classList.remove('mwg-visible');
      var zona = zonaActual();
      huellaActual = huella(zona);
      objetivoActual = zona ? zona.indice : -1;
      colocarHueco(zona);
      temporizador = setTimeout(function () {
        if (cerrada) return;
        var principal = pintar(zona);
        colocarGlobo(zona);
        latido();
        requestAnimationFrame(function () {
          globo.classList.add('mwg-visible');
        });
        principal.focus({ preventScroll: true });
      }, menosMovimiento() ? 0 : 220);
    }

    /* Teclado: el globo es modal. */
    function enfocables() {
      return [].slice.call(globo.querySelectorAll('button, a[href]'));
    }

    function alTeclado(e) {
      if (cerrada) return;
      // Nada llega a los atajos de Roundcube (lista, borrar, buscar…): el
      // evento se para aquí, en la ventana, antes de bajar a la página. Lo
      // que hace la tecla por sí misma (pulsar el botón con el foco) sigue.
      e.stopPropagation();
      if (e.type !== 'keydown') return;
      var sinModificadores = !e.altKey && !e.ctrlKey && !e.metaKey;
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        cerrar();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        var lista = enfocables();
        if (!lista.length) return;
        var i = lista.indexOf(document.activeElement);
        var siguiente = e.shiftKey ? (i <= 0 ? lista.length - 1 : i - 1) : (i < 0 || i === lista.length - 1 ? 0 : i + 1);
        lista[siguiente].focus();
      } else if (e.key === 'ArrowRight' && sinModificadores) {
        e.preventDefault();
        if (actual < total) ir(actual + 1);
      } else if (e.key === 'ArrowLeft' && sinModificadores) {
        e.preventDefault();
        if (actual > 0) ir(actual - 1);
      } else if (e.key === 'Enter' && !globo.contains(document.activeElement)) {
        // El foco se ha quedado fuera del globo: Intro es su botón principal.
        e.preventDefault();
        var principal = globo.querySelector('.mwg-primario');
        if (principal) principal.click();
      }
    }
    ['keydown', 'keypress', 'keyup'].forEach(function (tipo) {
      window.addEventListener(tipo, alTeclado, true);
    });

    // El foco nunca se queda en la página mientras la guía está abierta.
    function alEnfocar(e) {
      if (cerrada || globo.contains(e.target)) return;
      var principal = globo.querySelector('.mwg-primario');
      if (principal) principal.focus({ preventScroll: true });
    }
    document.addEventListener('focusin', alEnfocar, true);

    /*
     * Cada medio segundo: si lo señalado se ha movido (la lista ha cargado,
     * ha llegado correo, Elastic ha cambiado de diseño), se recoloca.
     */
    function vigilar() {
      if (cerrada || !globo.classList.contains('mwg-visible')) return;
      if (huella(zonaActual()) !== huellaActual) recolocar();
    }
    var vigilancia = setInterval(vigilar, 500);
    window.addEventListener('resize', recolocar);
    window.addEventListener('scroll', recolocar, true);

    function retirar() {
      cerrada = true;
      abierta = null;
      clearTimeout(temporizador);
      clearInterval(vigilancia);
      ['keydown', 'keypress', 'keyup'].forEach(function (tipo) {
        window.removeEventListener(tipo, alTeclado, true);
      });
      document.removeEventListener('focusin', alEnfocar, true);
      window.removeEventListener('resize', recolocar);
      window.removeEventListener('scroll', recolocar, true);
      globo.classList.remove('mwg-visible');
      raiz.classList.remove('mwg-abierta');
      velo.style.pointerEvents = 'none';
      setTimeout(function () {
        if (raiz.parentNode) raiz.parentNode.removeChild(raiz);
      }, menosMovimiento() ? 0 : 240);
      // El foco vuelve a donde estaba, si sigue ahí.
      if (focoAnterior && focoAnterior !== document.body && focoAnterior.isConnected && typeof focoAnterior.focus === 'function') {
        try {
          focoAnterior.focus({ preventScroll: true });
        } catch (e) { /* elemento que ya no admite el foco */ }
      } else if (globo.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    }

    /** «Omitir», Esc o «Finalizar»: se cierra y, salvo en el repaso, se anota como vista. */
    function cerrar() {
      if (cerrada) return;
      retirar();
      rcmail.env.mailway_guia = null;
      if (!repaso) rcmail.http_post(ACCION, {}, false);
    }

    abierta = { retirar: retirar };
    colocarHueco(null);
    var principal = pintar(null);
    colocarGlobo(null);
    requestAnimationFrame(function () {
      raiz.classList.add('mwg-abierta');
      globo.classList.add('mwg-visible');
      principal.focus({ preventScroll: true });
    });
  }

  /* ------------------------------ Cuándo abrirla ---------------------------- */

  /** Un diálogo o menú de Roundcube abierto: la guía espera a que se cierre. */
  function ocupado() {
    var nodos = document.querySelectorAll('.ui-dialog, .popover.show, #layout-menu.popover-open, #mw-barra .mw-panel:not([hidden]), #mw-barra .searchbar.open');
    for (var i = 0; i < nodos.length; i++) if (visible(nodos[i])) return true;
    return false;
  }

  /** «Ver la guía» llega con _mwguia=1: se quita de la dirección para que recargar no la repita. */
  function limpiarDireccion() {
    if (!/[?&]_mwguia=1(&|$)/.test(location.search) || !window.history || !history.replaceState) return;
    var busqueda = location.search.replace(/([?&])_mwguia=1(&|$)/, function (m, antes, despues) {
      return despues ? antes : '';
    });
    try {
      history.replaceState(history.state, '', location.pathname + busqueda + location.hash);
    } catch (e) { /* sin historial */ }
  }

  rcmail.addEventListener('init', function () {
    var datos = rcmail.env.mailway_guia;
    if (!datos || typeof datos !== 'object' || rcmail.env.task !== 'mail' || !document.getElementById('messagelist')) return;
    conFirma = datos.ofrecido !== false;
    limpiarDireccion();

    // Cuando la lista ha llegado (la pide Roundcube después de cargar la
    // página) y la bandeja se ha pintado; con un diálogo abierto, cuando se
    // cierre.
    var empezada = false;
    var intentos = 0;
    function empezar() {
      if (empezada) return;
      empezada = true;
      setTimeout(function intentar() {
        if (!rcmail.env.mailway_guia) return;
        if (ocupado() && intentos++ < 120) {
          setTimeout(intentar, 500);
          return;
        }
        abrir(datos);
      }, 400);
    }
    rcmail.addEventListener('listupdate', empezar);
    setTimeout(empezar, 2500);
  });
})();
