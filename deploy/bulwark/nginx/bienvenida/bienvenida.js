/*
 * Bienvenida del correo web nuevo de Mailway («Hemos cambiado tu bandeja de
 * correo») y aviso de acceso desde el webmail de otra empresa.
 *
 * La pasarela de Bulwark (deploy/bulwark/nginx) añade este script a cada
 * página. Es de Mailway, no de Bulwark: no modifica su código, solo pinta
 * encima, aislado en un Shadow DOM para que sus estilos no se mezclen.
 *
 * - Bienvenida: cuando la bandeja está lista pregunta a /_mailway/bienvenida
 *   (la pasarela sabe quién ha accedido por una cookie firmada y pregunta al
 *   panel). Solo se muestra a los buzones que ya existían cuando su empresa
 *   pasó al correo web nuevo, y una sola vez: al cerrarla o terminarla se
 *   avisa al panel y no vuelve a salir en ningún dispositivo.
 * - Acceso: si el webmail rechaza a alguien que ha escrito bien su contraseña
 *   porque su buzón es de otra empresa (cabecera X-Mailway-Acceso de la
 *   pasarela), se le explica en vez de dejarle con «contraseña incorrecta».
 *
 * Usa los colores de Bulwark (sus variables --color-*), así que sigue el tema
 * claro u oscuro y el color del webmail de cada cliente, y lo firma el
 * servicio con su logotipo (Ajustes → Correo web nuevo), no el cliente.
 *
 * Los elementos que resalta son los mismos que usa el recorrido de Bulwark
 * (data-tour) y, en su diseño de móvil, que no los marca, la barra inferior,
 * el buscador y el botón del menú por sus propios atributos. Si una versión
 * de Bulwark los cambia, el paso se muestra sin resaltar nada.
 */
(function () {
  'use strict';

  // Solo en la página principal: nunca dentro de un marco del propio webmail.
  if (window.__mailwayBienvenida || window.top !== window.self) return;
  window.__mailwayBienvenida = true;

  var RUTA = '/_mailway/bienvenida';
  var SESION_VISTA = 'mailway.bienvenida.cerrada';
  // Por debajo de este ancho Bulwark pasa a su diseño de móvil (su «md»).
  var ANCHO_MOVIL = 768;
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
    return window.innerWidth < ANCHO_MOVIL;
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

  function solapan(a, b) {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  }

  function ampliar(r, margen) {
    return { left: r.left - margen, top: r.top - margen, right: r.right + margen, bottom: r.bottom + margen };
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
    '.tarjeta{position:fixed;right:20px;bottom:20px;z-index:2147483000;width:368px;max-width:calc(100vw - 24px);',
    'max-height:calc(100vh - 24px);overflow:auto;overscroll-behavior:contain;',
    'background:var(--color-popover,#fff);color:var(--color-popover-foreground,#111);',
    'border:1px solid var(--color-border,rgba(0,0,0,.12));border-radius:14px;',
    'box-shadow:0 16px 40px rgba(0,0,0,.18),0 2px 8px rgba(0,0,0,.08);',
    'font:14px/1.5 var(--font-sans,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);',
    '-webkit-font-smoothing:antialiased;',
    'opacity:0;transform:translateY(8px);transition:opacity .18s ease-out,transform .18s ease-out}',
    '.tarjeta.abierta{opacity:1;transform:none}',
    '.tarjeta.oculta{display:none}',
    '.cabecera{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 12px 0 18px;min-height:46px}',
    '.marca{display:flex;align-items:center;gap:10px;min-width:0}',
    '.marca img{display:block;max-height:28px;max-width:150px;width:auto;height:auto;object-fit:contain}',
    '.placa{display:block;padding:5px 8px;border-radius:8px;background:#fff;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06)}',
    '.placa img{max-height:22px}',
    '.iniciales{display:flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;border-radius:8px;',
    'font-weight:600;font-size:12px;background:var(--color-primary,#0f766e);color:var(--color-primary-foreground,#fff)}',
    '.nombre{font-weight:600;font-size:13px;color:var(--color-muted-foreground,#555);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.cerrar{flex:none;display:flex;align-items:center;justify-content:center;width:32px;height:32px;margin:0;padding:0;',
    'border:0;border-radius:8px;background:transparent;color:var(--color-muted-foreground,#555);cursor:pointer}',
    '.cerrar:hover{background:var(--color-muted,rgba(0,0,0,.06));color:var(--color-foreground,#111)}',
    '.cuerpo{padding:10px 18px 4px}',
    '.paso{margin:0 0 2px;font-size:12px;font-weight:500;color:var(--color-muted-foreground,#666)}',
    'h2{margin:0 0 6px;font-size:16px;line-height:1.35;font-weight:600;color:var(--color-popover-foreground,#111);letter-spacing:-.005em}',
    '.texto{margin:0;color:var(--color-muted-foreground,#444)}',
    '.texto+.texto{margin-top:8px}',
    'a,.enlace{color:var(--color-primary,#0f766e);text-decoration:underline;text-underline-offset:2px;border-radius:3px;white-space:nowrap}',
    '.enlace{font:inherit;font-weight:500;padding:0;margin:0;border:0;background:none;cursor:pointer}',
    '.pie{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 14px 14px 18px}',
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
    '.foco{position:fixed;z-index:2147482999;pointer-events:none;border-radius:12px;',
    'box-shadow:0 0 0 2px var(--color-primary,#0f766e),0 0 0 6px color-mix(in srgb,var(--color-primary,#0f766e) 22%,transparent);',
    'transition:left .2s ease-out,top .2s ease-out,width .2s ease-out,height .2s ease-out,border-radius .2s ease-out,opacity .15s;opacity:0}',
    '.foco.activo{opacity:1}',
    '.aviso .cuerpo{padding-bottom:16px}',
    '.etiqueta{color:var(--color-muted-foreground,#555)}.etiqueta svg{flex:none}',
    // Móvil: hoja a todo el ancho, encima de la barra inferior de Bulwark
    // (la distancia al borde la pone colocar()); botones de dedo.
    '@media (max-width:767px){.tarjeta{left:12px;right:12px!important;width:auto;max-width:none}',
    '.cerrar{width:40px;height:40px}button.boton{min-height:44px;padding:0 16px}.pie{padding:12px 14px 14px 18px}',
    '.aviso{bottom:calc(12px + env(safe-area-inset-bottom,0px))}}',
    '@media (prefers-reduced-motion:reduce){.tarjeta,.foco,.puntos span{transition:none}.tarjeta{transform:none}}',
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

  /**
   * Logotipo del servicio (el de quien da el correo, no el del cliente): el
   * oscuro con el tema oscuro y, si no lo hay, el normal sobre una placa
   * clara. Sin logotipo, sus iniciales y su nombre.
   */
  function marcaVisual(marca) {
    var contenedor = el('div', { class: 'marca' });
    var claro = logoValido(marca.logoClaro);
    var oscuroUrl = logoValido(marca.logoOscuro);
    var url = oscuro() ? oscuroUrl || claro : claro || oscuroUrl;
    var conTexto = function () {
      contenedor.replaceChildren(
        el('div', { class: 'iniciales', 'aria-hidden': 'true', texto: iniciar(marca.nombre) }),
        el('span', { class: 'nombre', texto: marca.nombre }),
      );
    };
    if (!url) {
      conTexto();
      return contenedor;
    }
    var img = el('img', { src: url, alt: marca.nombre });
    img.addEventListener('error', conTexto);
    contenedor.appendChild(oscuro() && url !== oscuroUrl ? el('span', { class: 'placa' }, [img]) : img);
    return contenedor;
  }

  /* --------------------------- Banner de Bulwark --------------------------- */

  /*
   * Bulwark trae su propio aviso de bienvenida («Bienvenido a tu buzón», con
   * «Iniciar tour»). Mientras se ve el nuestro queda oculto (con una regla en
   * la página, así que también si aparece después), para no repetir lo mismo
   * dos veces; al terminar se cierra (o, si se elige, se lanza su recorrido
   * guiado). Se reconoce por su icono de bombilla; si una versión lo cambia,
   * simplemente no se toca.
   */
  var REGLA_BANNER = '[role="complementary"]:has(.tabler-icon-bulb){display:none!important}';

  function bannerDeBulwark() {
    var candidatos = document.querySelectorAll('[role="complementary"]');
    for (var i = 0; i < candidatos.length; i++) {
      if (candidatos[i].querySelector('.tabler-icon-bulb')) return candidatos[i];
    }
    return null;
  }

  function botonDelBanner(icono) {
    var banner = bannerDeBulwark();
    var botones = banner ? banner.querySelectorAll('button') : [];
    for (var i = 0; i < botones.length; i++) if (botones[i].querySelector(icono)) return botones[i];
    return null;
  }

  function ocultarBanner() {
    var estilo = el('style', { id: 'mailway-bienvenida-banner', texto: REGLA_BANNER });
    document.head.appendChild(estilo);
    return function mostrarBanner() {
      // Después de que Bulwark lo retire: así no se le ve cerrarse.
      setTimeout(function () {
        estilo.remove();
      }, 600);
    };
  }

  /* ------------------------------- Pasos ----------------------------------- */

  // Barra inferior de Bulwark en móvil y tableta: sus enlaces no llevan
  // data-tour; se reconocen por su destino (/es/calendar…).
  function enBarra(destino) {
    return 'nav[data-mobile-navigation] a[href$="/' + destino + '"]';
  }

  /*
   * Cada paso dice qué resaltar como una lista de grupos de selectores: de
   * cada grupo se toma el primero que se vea, y se resalta lo que ocupan
   * todos juntos (calendario y contactos van uno junto al otro).
   */
  function pasosPara(datos) {
    var f = datos.funciones || {};
    var ambos = f.calendario && f.contactos;
    var extras = ambos ? ', con calendario y contactos' : f.calendario ? ', con calendario' : f.contactos ? ', con contactos' : '';
    var pasos = [
      {
        titulo: 'Hemos cambiado tu bandeja de correo',
        texto: function () {
          return ['Tu correo tiene una bandeja nueva' + extras + '. Tus mensajes y tus carpetas siguen aquí, como antes.'];
        },
        secundario: 'Omitir',
        principal: 'Ver lo básico',
      },
      {
        titulo: 'Escribe un mensaje',
        texto: function (movil) {
          return [movil || tactil()
            ? 'Pulsa el botón del lápiz para escribir un mensaje nuevo.'
            : 'Pulsa «Redactar», el botón del lápiz, para escribir un mensaje nuevo. También puedes pulsar la tecla C.'];
        },
        objetivo: [['[data-tour="compose-button"]']],
      },
      {
        titulo: 'Busca en tu correo',
        texto: function (movil) {
          return [movil || tactil()
            ? 'Pulsa el buscador para encontrar mensajes por remitente, asunto o contenido.'
            : 'Encuentra mensajes por remitente, asunto o contenido desde el buscador. La tecla / te lleva directamente a él.'];
        },
        objetivo: [['[data-tour="search-input"]', '[data-mobile-mail-search]', '[data-tour="nav-search"]']],
      },
      {
        titulo: 'Organiza tus mensajes',
        texto: function (movil) {
          return [movil
            ? 'Tus carpetas están en el menú. En la lista, desliza un mensaje hacia un lado para archivarlo o eliminarlo, o mantenlo pulsado para ver más opciones.'
            : 'Tus carpetas están en la barra lateral. Arrastra un mensaje a una carpeta, o pulsa sobre él con el botón derecho para archivarlo, moverlo o marcarlo como spam.'];
        },
        objetivo: [['[data-tour="sidebar"]', '[data-sidebar-toggle]']],
      },
    ];
    if (f.calendario || f.contactos) {
      var grupos = [];
      if (f.calendario) grupos.push(['[data-tour="nav-calendar"]', enBarra('calendar')]);
      if (f.contactos) grupos.push(['[data-tour="nav-contacts"]', enBarra('contacts')]);
      pasos.push({
        titulo: ambos ? 'Calendario y contactos' : f.calendario ? 'Tu calendario' : 'Tus contactos',
        texto: function (movil) {
          var lineas = [(ambos ? 'Están' : 'Está') + ' en la barra ' + (movil ? 'inferior' : 'lateral') + ', junto a tu correo.'];
          if (f.contactos) {
            lineas.push('Los contactos de tu correo anterior no se copian automáticamente: puedes importarlos en «Contactos» desde un archivo vCard.');
          }
          return lineas;
        },
        objetivo: grupos,
      });
    }
    pasos.push({
      titulo: 'Personaliza tu correo',
      texto: function () {
        return [
          'En «Configuración» puedes cambiar tu firma, activar la respuesta automática («Ausencia») y elegir el modo oscuro.',
          'La firma de tu correo anterior no se copia automáticamente: vuelve a crearla allí.',
        ];
      },
      enlace: datos.miBuzonUrl ? { antes: 'Tu contraseña se cambia en «', texto: 'Mi buzón', url: datos.miBuzonUrl, despues: '».' } : null,
      objetivo: [['[data-tour="nav-settings"]', enBarra('settings')]],
      principal: 'Empezar',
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

  function mostrarBienvenida(datos) {
    var sombra = raizSombra();
    var pasos = pasosPara(datos);
    var actual = 0;
    var cerrada = false;
    var focoAnterior = document.activeElement;
    var mostrarBanner = ocultarBanner();

    var foco = el('div', { class: 'foco', 'aria-hidden': 'true' });
    var marca = marcaVisual(datos.marca);
    var titulo = el('h2', { id: 'mw-titulo' });
    var texto = el('div', { id: 'mw-texto' });
    var contador = el('p', { class: 'paso' });
    var puntos = el('div', { class: 'puntos', 'aria-hidden': 'true' });
    var acciones = el('div', { class: 'acciones' });
    for (var i = 1; i < pasos.length; i++) puntos.appendChild(el('span'));

    var cabecera = el('div', { class: 'cabecera' }, [marca, botonCerrar('Cerrar la bienvenida', function () { cerrar(); })]);
    var tarjeta = el(
      'div',
      { class: 'tarjeta', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'mw-titulo', 'aria-describedby': 'mw-texto' },
      [
        cabecera,
        // Cada paso nuevo se anuncia entero, no solo su botón.
        el('div', { class: 'cuerpo', 'aria-live': 'polite' }, [contador, titulo, texto]),
        el('div', { class: 'pie' }, [puntos, acciones]),
      ],
    );
    tarjeta.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        // Que no le llegue a Bulwark (cerraría su banner o el mensaje abierto).
        e.stopPropagation();
        e.preventDefault();
        cerrar();
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && !e.ctrlKey && !e.metaKey) {
        var destino = actual + (e.key === 'ArrowRight' ? 1 : -1);
        if (destino >= 0 && destino < pasos.length) {
          e.stopPropagation();
          e.preventDefault();
          ir(destino);
        }
      }
    });
    sombra.appendChild(foco);
    sombra.appendChild(tarjeta);

    function boton(textoBoton, clase, alPulsar) {
      return el('button', { type: 'button', class: 'boton ' + clase, texto: textoBoton, onclick: alPulsar });
    }

    /*
     * Coloca el anillo sobre lo que resalta el paso y la tarjeta donde no lo
     * tape: abajo a la derecha (en móvil, a todo el ancho y encima de la
     * barra inferior de Bulwark) y, si ahí lo taparía, encima de ello, debajo
     * o, en escritorio, a su izquierda.
     */
    function colocar() {
      if (cerrada || tarjeta.classList.contains('oculta')) return;
      var zona = zonaDe(pasos[actual]);
      var vw = document.documentElement.clientWidth || window.innerWidth;
      var vh = window.innerHeight;
      if (zona) {
        // El anillo, dentro de la pantalla aunque lo resaltado toque el borde
        // (en móvil, «Configuración» llega hasta el borde derecho).
        var margen = 4;
        var izquierda = Math.max(2, zona.left - margen);
        var arribaFoco = Math.max(2, zona.top - margen);
        foco.style.left = izquierda + 'px';
        foco.style.top = arribaFoco + 'px';
        foco.style.width = Math.min(vw - 2, zona.right + margen) - izquierda + 'px';
        foco.style.height = Math.min(vh - 2, zona.bottom + margen) - arribaFoco + 'px';
        foco.style.borderRadius = zona.redondo ? '50%' : '12px';
        foco.classList.add('activo');
      } else {
        foco.classList.remove('activo');
      }

      var movil = disenoMovil();
      var borde = movil ? HUECO : 20;
      var barra = barraInferior();
      var abajo = barra ? Math.max(borde, vh - barra.top + HUECO) : borde;
      var ancho = tarjeta.offsetWidth;
      var alto = tarjeta.offsetHeight;
      var derecha = movil ? HUECO : borde;
      var posicion = { abajo: abajo, arriba: null, derecha: derecha };
      var rect = function (p) {
        var top = p.arriba !== null ? p.arriba : vh - p.abajo - alto;
        var right = vw - p.derecha;
        return { left: right - ancho, top: top, right: right, bottom: top + alto };
      };
      // Dentro de la pantalla, nunca sobre la barra inferior y sin tapar nada.
      var cabe = function (p) {
        var r = rect(p);
        return r.top >= HUECO && r.left >= HUECO && r.bottom <= vh - abajo + 0.5 &&
          (!zona || !solapan(r, ampliar(zona, 8)));
      };
      if (zona && !cabe(posicion)) {
        var opciones = [
          { abajo: vh - zona.top + HUECO, arriba: null, derecha: derecha },
          { abajo: null, arriba: zona.bottom + HUECO, derecha: derecha },
        ];
        if (!movil) opciones.push({ abajo: abajo, arriba: null, derecha: vw - zona.left + HUECO });
        for (var k = 0; k < opciones.length; k++) {
          if (cabe(opciones[k])) {
            posicion = opciones[k];
            break;
          }
        }
      }
      // Sin barra inferior, por encima de la zona segura del teléfono.
      tarjeta.style.bottom = posicion.arriba !== null ? 'auto'
        : barra ? posicion.abajo + 'px' : 'calc(' + posicion.abajo + 'px + env(safe-area-inset-bottom, 0px))';
      tarjeta.style.top = posicion.arriba === null ? 'auto' : posicion.arriba + 'px';
      tarjeta.style.right = posicion.derecha + 'px';
    }

    function pintar() {
      var paso = pasos[actual];
      var movil = disenoMovil();
      contador.textContent = actual === 0 ? '' : 'Paso ' + actual + ' de ' + (pasos.length - 1);
      contador.hidden = actual === 0;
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
      // El recorrido guiado de Bulwark, si su banner sigue ahí para lanzarlo.
      if (paso.final && botonDelBanner('.tabler-icon-player-play')) {
        texto.appendChild(el('p', { class: 'texto' }, [
          el('button', { type: 'button', class: 'enlace', texto: 'Ver el recorrido guiado', onclick: function () { cerrar({ tour: true }); } }),
        ]));
      }
      puntos.hidden = actual === 0;
      Array.prototype.forEach.call(puntos.children, function (p, i) {
        p.className = i === actual - 1 ? 'actual' : '';
      });
      acciones.replaceChildren();
      acciones.appendChild(actual === 0
        ? boton(paso.secundario, 'secundario', function () { cerrar(); })
        : boton('Atrás', 'secundario', function () { ir(actual - 1); }));
      var principal = boton(paso.principal || 'Siguiente', 'primario', function () {
        if (paso.final) cerrar();
        else ir(actual + 1);
      });
      acciones.appendChild(principal);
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
      if (apartar) foco.classList.remove('activo');
      else colocar();
    }
    var vigilancia = setInterval(vigilar, 500);
    window.addEventListener('resize', colocar);
    window.addEventListener('scroll', colocar, true);

    // Si cambia el tema mientras se ve, el logotipo que toca.
    var tema = new MutationObserver(function () {
      var nueva = marcaVisual(datos.marca);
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
      var teniaFoco = raiz.activeElement !== null;
      setTimeout(function () {
        tarjeta.remove();
        foco.remove();
      }, menosMovimiento() ? 0 : 200);
      // El foco vuelve a donde estaba, si sigue ahí.
      if (teniaFoco && focoAnterior && focoAnterior !== document.body && focoAnterior.isConnected &&
        typeof focoAnterior.focus === 'function') {
        focoAnterior.focus({ preventScroll: true });
      }
    }

    function cerrar(opciones) {
      if (cerrada) return;
      retirar();
      try {
        sessionStorage.setItem(SESION_VISTA, '1');
      } catch (e) {
        /* sin almacenamiento */
      }
      // Una sola vez: el panel lo anota para todos sus dispositivos.
      fetch(RUTA, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(function () {});
      // El nuestro ya ha dado la bienvenida: el de Bulwark se cierra, salvo
      // que se quiera su recorrido guiado (que también lo cierra).
      var destino = botonDelBanner(opciones && opciones.tour ? '.tabler-icon-player-play' : '.tabler-icon-x');
      if (destino) destino.click();
      mostrarBanner();
    }

    abierta = { retirar: function () { retirar(); mostrarBanner(); } };
    var principal = pintar();
    requestAnimationFrame(function () {
      tarjeta.classList.add('abierta');
      // Al teclado, la tarjeta; salvo que esté escribiendo en otro sitio.
      if (!escribiendo()) principal.focus({ preventScroll: true });
    });
  }

  /* ------------------------- Cuándo preguntar ------------------------------ */

  /** La pantalla de acceso de Bulwark (no cualquier campo de contraseña de sus ajustes). */
  function pantallaDeAcceso() {
    return Boolean(document.querySelector('input#password[type="password"]') && document.querySelector('input#username'));
  }

  /** La bandeja está a la vista (no la pantalla de acceso). */
  function bandejaLista() {
    return Boolean(document.querySelector('[data-tour="email-list"], [data-tour="sidebar"]')) && !pantallaDeAcceso();
  }

  var preguntado = false;

  function quizaBienvenida() {
    if (pantallaDeAcceso()) {
      // Ha cerrado sesión (o aún no ha accedido): se preguntará de nuevo por
      // quien acceda; lo que estuviera abierto era de la sesión anterior.
      preguntado = false;
      if (abierta) abierta.retirar();
      return;
    }
    if (preguntado || !bandejaLista()) return;
    preguntado = true;
    cerrarAviso();
    try {
      if (sessionStorage.getItem(SESION_VISTA) === '1') return;
    } catch (e) {
      /* sin almacenamiento */
    }
    fetch(RUTA, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (datos) {
        if (datos && datos.mostrar === true && datos.marca && typeof datos.marca.nombre === 'string') {
          // Un momento para que la bandeja termine de pintarse.
          setTimeout(function () {
            if (!abierta && bandejaLista()) mostrarBienvenida(datos);
          }, 600);
        }
      })
      .catch(function () {});
  }

  setInterval(quizaBienvenida, 1000);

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
   * derecha si cabe; si no, abajo (en móvil, a todo el ancho), sin taparlo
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
    } else if (vh - recuadro.bottom < alto + 2 * HUECO && recuadro.top >= alto + 2 * HUECO) {
      aviso.style.top = HUECO + 'px';
      aviso.style.bottom = 'auto';
    }
  }

  function mostrarAvisoAcceso() {
    var sombra = raizSombra();
    cerrarAviso();
    var etiqueta = el('div', { class: 'marca etiqueta' });
    etiqueta.innerHTML = ICONO_AVISO;
    etiqueta.appendChild(el('span', { class: 'nombre', texto: 'Acceso al correo' }));
    var tarjeta = el('div', { class: 'tarjeta aviso abierta', role: 'alert' }, [
      el('div', { class: 'cabecera' }, [etiqueta, botonCerrar('Cerrar el aviso', cerrarAviso)]),
      el('div', { class: 'cuerpo' }, [
        el('h2', { texto: 'No puedes acceder desde aquí' }),
        el('p', {
          class: 'texto',
          texto: 'Tu buzón no pertenece a la empresa de esta página. Accede a tu correo desde la dirección de tu empresa.',
        }),
      ]),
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

  // Bulwark pregunta a /api/auth/verify antes de acceder. Se mira solo la
  // cabecera de la respuesta, nunca el cuerpo ni lo que se envía.
  var fetchOriginal = window.fetch;
  if (typeof fetchOriginal === 'function') {
    window.fetch = function (entrada) {
      var promesa = fetchOriginal.apply(window, arguments);
      try {
        var url = typeof entrada === 'string' ? entrada : entrada && (entrada.url || entrada.href);
        if (url && /\/api\/auth\/verify$/i.test(new URL(url, location.href).pathname)) {
          promesa.then(function (r) {
            if (r && r.headers && r.headers.get('X-Mailway-Acceso') === 'otro-cliente') mostrarAvisoAcceso();
          }, function () {});
        }
      } catch (e) {
        /* nunca romper una petición de Bulwark */
      }
      return promesa;
    };
  }
})();
