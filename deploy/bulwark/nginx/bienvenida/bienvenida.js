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
 */
(function () {
  'use strict';

  if (window.__mailwayBienvenida) return;
  window.__mailwayBienvenida = true;

  var RUTA = '/_mailway/bienvenida';
  var SESION_VISTA = 'mailway.bienvenida.cerrada';
  var tactil = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  var menosMovimiento = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  /** ¿Se ve el elemento? (en pantalla y con tamaño). */
  function visible(nodo) {
    if (!nodo) return false;
    var r = nodo.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
      r.top < window.innerHeight && r.left < window.innerWidth;
  }

  function primeroVisible(selectores) {
    for (var i = 0; i < selectores.length; i++) {
      var nodos = document.querySelectorAll(selectores[i]);
      for (var j = 0; j < nodos.length; j++) if (visible(nodos[j])) return nodos[j];
    }
    return null;
  }

  /* -------------------------------- Estilos -------------------------------- */

  var CSS = [
    ':host{all:initial;font-family:inherit}',
    '*{box-sizing:border-box}',
    '.tarjeta{position:fixed;right:20px;bottom:20px;z-index:2147483000;width:368px;max-width:calc(100vw - 24px);',
    'background:var(--color-popover,#fff);color:var(--color-popover-foreground,#111);',
    'border:1px solid var(--color-border,rgba(0,0,0,.12));border-radius:14px;',
    'box-shadow:0 16px 40px rgba(0,0,0,.18),0 2px 8px rgba(0,0,0,.08);',
    'font:14px/1.5 var(--font-sans,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);',
    'opacity:0;transform:translateY(8px);transition:opacity .18s ease-out,transform .18s ease-out}',
    '.tarjeta.abierta{opacity:1;transform:none}',
    '.tarjeta.oculta{display:none}',
    '.cabecera{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 14px 0 18px}',
    '.marca{display:flex;align-items:center;gap:10px;min-width:0}',
    '.marca img{display:block;max-height:28px;max-width:150px;width:auto;height:auto;object-fit:contain}',
    '.placa{display:block;padding:5px 8px;border-radius:8px;background:#fff}',
    '.placa img{max-height:22px}',
    '.iniciales{display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:8px;',
    'font-weight:600;font-size:12px;background:var(--color-primary,#0f766e);color:var(--color-primary-foreground,#fff)}',
    '.nombre{font-weight:600;font-size:13px;color:var(--color-muted-foreground,#555);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.cerrar{flex:none;display:flex;align-items:center;justify-content:center;width:32px;height:32px;margin:0;padding:0;',
    'border:0;border-radius:8px;background:transparent;color:var(--color-muted-foreground,#555);cursor:pointer}',
    '.cerrar:hover{background:var(--color-muted,rgba(0,0,0,.06));color:var(--color-foreground,#111)}',
    '.cuerpo{padding:12px 18px 4px}',
    '.paso{margin:0 0 2px;font-size:12px;font-weight:500;color:var(--color-muted-foreground,#666)}',
    'h2{margin:0 0 6px;font-size:16px;line-height:1.35;font-weight:600;color:var(--color-popover-foreground,#111);letter-spacing:-.005em}',
    '.texto{margin:0;color:var(--color-muted-foreground,#444)}',
    '.texto a{color:inherit;text-decoration:underline;text-underline-offset:2px}',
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
    'button:focus-visible{outline:2px solid var(--color-ring,var(--color-primary,#0f766e));outline-offset:2px}',
    '.foco{position:fixed;z-index:2147482999;pointer-events:none;border-radius:12px;',
    'box-shadow:0 0 0 2px var(--color-primary,#0f766e),0 0 0 6px color-mix(in srgb,var(--color-primary,#0f766e) 22%,transparent);',
    'transition:all .2s ease-out;opacity:0}',
    '.foco.activo{opacity:1}',
    '.aviso .cuerpo{padding-bottom:16px}',
    '@media (max-width:640px){.tarjeta{left:12px;right:12px;width:auto;bottom:calc(76px + env(safe-area-inset-bottom,0px))}',
    'button.boton{min-height:40px}}',
    '@media (prefers-reduced-motion:reduce){.tarjeta,.foco,.puntos span{transition:none}}',
  ].join('');

  /* ------------------------------ Contenedor ------------------------------- */

  var anfitrion = null;
  var raiz = null;

  function raizSombra() {
    if (raiz) return raiz;
    anfitrion = el('div', { id: 'mailway-bienvenida' });
    document.body.appendChild(anfitrion);
    raiz = anfitrion.attachShadow({ mode: 'open' });
    raiz.appendChild(el('style', { texto: CSS }));
    return raiz;
  }

  var ICONO_CERRAR =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  function botonCerrar(etiqueta, alPulsar) {
    var b = el('button', { type: 'button', class: 'cerrar', 'aria-label': etiqueta, title: etiqueta, onclick: alPulsar });
    b.innerHTML = ICONO_CERRAR;
    return b;
  }

  /** Solo imágenes incrustadas (data URL) de los tipos que admite el panel. */
  function logoValido(url) {
    return typeof url === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : null;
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
    var iniciales = el('div', { class: 'iniciales', 'aria-hidden': 'true', texto: iniciar(marca.nombre) });
    var nombre = el('span', { class: 'nombre', texto: marca.nombre });
    if (url) {
      var img = el('img', { src: url, alt: marca.nombre });
      img.addEventListener('error', function () {
        contenedor.replaceChildren(iniciales, nombre);
      });
      if (oscuro() && !oscuroUrl) {
        contenedor.appendChild(el('span', { class: 'placa' }, [img]));
      } else {
        contenedor.appendChild(img);
      }
    } else {
      contenedor.appendChild(iniciales);
      contenedor.appendChild(nombre);
    }
    return contenedor;
  }

  function iniciar(nombre) {
    var palabras = String(nombre || '').trim().split(/\s+/).filter(Boolean);
    var letras = palabras.length > 1 ? palabras[0][0] + palabras[1][0] : (palabras[0] || '?').slice(0, 2);
    return letras.toUpperCase();
  }

  /* --------------------------- Banner de Bulwark --------------------------- */

  /*
   * Bulwark trae su propio aviso de bienvenida («Bienvenido a tu buzón», con
   * «Iniciar tour»). Mientras se ve el nuestro se esconde, para no repetir lo
   * mismo dos veces; al terminar se cierra (o, si se elige, se lanza su
   * recorrido guiado). Se reconoce por su icono de bombilla; si una versión
   * lo cambia, simplemente no se toca.
   */
  function bannerDeBulwark() {
    var candidatos = document.querySelectorAll('[role="complementary"]');
    for (var i = 0; i < candidatos.length; i++) {
      if (candidatos[i].querySelector('.tabler-icon-bulb')) return candidatos[i];
    }
    return null;
  }

  function botonDelBanner(banner, icono) {
    var botones = banner ? banner.querySelectorAll('button') : [];
    for (var i = 0; i < botones.length; i++) if (botones[i].querySelector(icono)) return botones[i];
    return null;
  }

  /* ------------------------------- Bienvenida ------------------------------ */

  function pasosPara(datos) {
    var f = datos.funciones || {};
    var extras = f.calendario && f.contactos ? ', con calendario y contactos' : f.calendario ? ', con calendario' : f.contactos ? ', con contactos' : '';
    var pasos = [
      {
        titulo: 'Hemos cambiado tu bandeja de correo',
        texto: 'Tu correo estrena una bandeja nueva, más rápida' + extras +
          '. Tus mensajes y tus carpetas siguen aquí, como siempre.',
        siguiente: 'Ver lo básico',
        anterior: 'Ahora no',
      },
      {
        titulo: 'Escribe un mensaje',
        texto: tactil
          ? 'Toca el botón del lápiz para escribir un mensaje nuevo.'
          : 'Pulsa «Redactar» para escribir un mensaje nuevo. También puedes pulsar la tecla C.',
        objetivo: ['[data-tour="compose-button"]'],
      },
      {
        titulo: 'Encuentra cualquier mensaje',
        texto: tactil
          ? 'Busca por remitente, asunto o texto desde el buscador.'
          : 'Busca por remitente, asunto o texto desde el buscador. Con la tecla / vas directo a él.',
        objetivo: ['[data-tour="search-input"]', '[data-tour="nav-search"]'],
      },
      {
        titulo: 'Ordena tu bandeja',
        texto: tactil
          ? 'Abre un mensaje para archivarlo, moverlo a una carpeta o marcarlo como spam.'
          : 'Arrastra los mensajes a tus carpetas, o pulsa con el botón derecho sobre uno para archivarlo, moverlo o marcarlo como spam.',
        objetivo: ['[data-tour="sidebar"]'],
      },
    ];
    if (f.calendario || f.contactos) {
      pasos.push({
        titulo: f.calendario && f.contactos ? 'Calendario y contactos' : f.calendario ? 'Tu calendario' : 'Tus contactos',
        texto: (f.calendario && f.contactos ? 'Los tienes' : 'Lo tienes') + ' en la barra lateral, junto a tu correo.' +
          (f.contactos ? ' Los contactos que guardaste en el correo anterior no se pasan solos: puedes añadirlos o importarlos allí.' : ''),
        objetivo: f.calendario ? ['[data-tour="nav-calendar"]', '[data-tour="nav-contacts"]'] : ['[data-tour="nav-contacts"]'],
      });
    }
    pasos.push({
      titulo: 'Déjalo a tu gusto',
      texto: 'En Configuración tienes tu firma, la respuesta de ausencia y el modo oscuro. La firma del correo anterior no se pasa sola: vuelve a crearla allí.',
      enlace: datos.miBuzonUrl ? { antes: ' Tu contraseña se cambia en ', texto: '«Mi buzón»', url: datos.miBuzonUrl, despues: '.' } : null,
      objetivo: ['[data-tour="nav-settings"]'],
      siguiente: 'Empezar',
      final: true,
    });
    return pasos;
  }

  function mostrarBienvenida(datos) {
    var sombra = raizSombra();
    var pasos = pasosPara(datos);
    var actual = 0;
    var cerrada = false;
    var banner = bannerDeBulwark();
    var tourDeBulwark = botonDelBanner(banner, '.tabler-icon-player-play');
    if (banner) banner.style.display = 'none';

    var foco = el('div', { class: 'foco', 'aria-hidden': 'true' });
    var titulo = el('h2', { id: 'mw-titulo' });
    var texto = el('p', { class: 'texto', id: 'mw-texto' });
    var contador = el('p', { class: 'paso' });
    var puntos = el('div', { class: 'puntos', 'aria-hidden': 'true' });
    var acciones = el('div', { class: 'acciones' });
    pasos.forEach(function () {
      puntos.appendChild(el('span'));
    });

    var tarjeta = el(
      'div',
      { class: 'tarjeta', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'mw-titulo', 'aria-describedby': 'mw-texto' },
      [
        el('div', { class: 'cabecera' }, [marcaVisual(datos.marca), botonCerrar('Cerrar la bienvenida', function () { cerrar(); })]),
        el('div', { class: 'cuerpo' }, [contador, titulo, texto]),
        el('div', { class: 'pie' }, [puntos, acciones]),
      ],
    );
    tarjeta.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cerrar();
      }
    });
    sombra.appendChild(foco);
    sombra.appendChild(tarjeta);

    function boton(textoBoton, clase, alPulsar) {
      return el('button', { type: 'button', class: 'boton ' + clase, texto: textoBoton, onclick: alPulsar });
    }

    function situarFoco() {
      var paso = pasos[actual];
      var objetivo = paso && paso.objetivo ? primeroVisible(paso.objetivo) : null;
      if (!objetivo) {
        foco.classList.remove('activo');
        return;
      }
      var r = objetivo.getBoundingClientRect();
      var margen = 4;
      foco.style.left = r.left - margen + 'px';
      foco.style.top = r.top - margen + 'px';
      foco.style.width = r.width + margen * 2 + 'px';
      foco.style.height = r.height + margen * 2 + 'px';
      foco.classList.add('activo');
    }

    function pintar() {
      var paso = pasos[actual];
      contador.textContent = actual === 0 ? '' : 'Paso ' + actual + ' de ' + (pasos.length - 1);
      contador.style.display = actual === 0 ? 'none' : '';
      titulo.textContent = paso.titulo;
      texto.textContent = paso.texto;
      if (paso.enlace) {
        texto.appendChild(document.createTextNode(paso.enlace.antes));
        texto.appendChild(el('a', { href: paso.enlace.url, target: '_blank', rel: 'noopener', texto: paso.enlace.texto }));
        texto.appendChild(document.createTextNode(paso.enlace.despues));
      }
      Array.prototype.forEach.call(puntos.children, function (p, i) {
        p.className = i === actual ? 'actual' : '';
      });
      acciones.replaceChildren();
      if (actual === 0) {
        acciones.appendChild(boton(paso.anterior, 'secundario', function () { cerrar(); }));
      } else if (paso.final && tourDeBulwark && document.contains(tourDeBulwark)) {
        acciones.appendChild(boton('Recorrido guiado', 'secundario', function () { cerrar({ tour: true }); }));
      } else {
        acciones.appendChild(boton('Atrás', 'secundario', function () { ir(actual - 1); }));
      }
      var principal = boton(paso.siguiente || 'Siguiente', 'primario', function () {
        if (paso.final) cerrar();
        else ir(actual + 1);
      });
      acciones.appendChild(principal);
      situarFoco();
      return principal;
    }

    function ir(indice) {
      actual = Math.max(0, Math.min(pasos.length - 1, indice));
      pintar().focus({ preventScroll: true });
    }

    // Mientras hay un diálogo de Bulwark encima (el editor, un menú modal…),
    // la tarjeta se aparta para no tapar sus botones.
    function apartarSiHaceFalta() {
      if (cerrada) return;
      var dialogo = document.querySelector('[data-tour="composer"], [role="dialog"][aria-modal="true"], [role="alertdialog"]');
      var apartar = Boolean(dialogo && visible(dialogo));
      tarjeta.classList.toggle('oculta', apartar);
      if (apartar) foco.classList.remove('activo');
      else situarFoco();
    }
    var vigilancia = setInterval(apartarSiHaceFalta, 700);
    window.addEventListener('resize', situarFoco);
    window.addEventListener('scroll', situarFoco, true);

    function cerrar(opciones) {
      if (cerrada) return;
      cerrada = true;
      clearInterval(vigilancia);
      window.removeEventListener('resize', situarFoco);
      window.removeEventListener('scroll', situarFoco, true);
      try {
        sessionStorage.setItem(SESION_VISTA, '1');
      } catch (e) {
        /* sin almacenamiento */
      }
      // Una sola vez: el panel lo anota para todos sus dispositivos.
      fetch(RUTA, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(function () {});
      tarjeta.classList.remove('abierta');
      foco.classList.remove('activo');
      setTimeout(function () {
        tarjeta.remove();
        foco.remove();
      }, menosMovimiento ? 0 : 200);
      if (banner) {
        banner.style.display = '';
        // El nuestro ya ha dado la bienvenida: el de Bulwark se cierra, salvo
        // que se quiera su recorrido guiado (que también lo cierra).
        var destino = opciones && opciones.tour ? tourDeBulwark : botonDelBanner(banner, '.tabler-icon-x');
        if (destino && document.contains(destino)) destino.click();
      }
    }

    pintar();
    requestAnimationFrame(function () {
      tarjeta.classList.add('abierta');
      var principal = acciones.querySelector('.primario');
      if (principal) principal.focus({ preventScroll: true });
    });
  }

  /* ------------------------- Cuándo preguntar ------------------------------ */

  /** La bandeja está a la vista (no la pantalla de acceso). */
  function bandejaLista() {
    return Boolean(document.querySelector('[data-tour="email-list"], [data-tour="sidebar"]')) &&
      !document.querySelector('input[type="password"]');
  }

  var preguntado = false;

  function quizaBienvenida() {
    if (preguntado || !bandejaLista()) return;
    preguntado = true;
    clearInterval(espera);
    try {
      if (sessionStorage.getItem(SESION_VISTA) === '1') return;
    } catch (e) {
      /* sin almacenamiento */
    }
    fetch(RUTA, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (datos) {
        if (datos && datos.mostrar === true && datos.marca && typeof datos.marca.nombre === 'string') {
          // Un momento para que la bandeja termine de pintarse.
          setTimeout(function () {
            mostrarBienvenida(datos);
          }, 600);
        }
      })
      .catch(function () {});
  }

  var espera = setInterval(quizaBienvenida, 1000);

  /* --------------------------- Aviso de acceso ----------------------------- */

  var avisoAbierto = null;

  function mostrarAvisoAcceso() {
    var sombra = raizSombra();
    if (avisoAbierto) avisoAbierto.remove();
    var tarjeta = el('div', { class: 'tarjeta aviso', role: 'alert' }, [
      el('div', { class: 'cabecera' }, [
        el('div', { class: 'marca' }, [el('span', { class: 'nombre', texto: 'Acceso al correo' })]),
        botonCerrar('Cerrar el aviso', function () {
          tarjeta.remove();
          avisoAbierto = null;
        }),
      ]),
      el('div', { class: 'cuerpo' }, [
        el('h2', { texto: 'No puedes acceder desde aquí' }),
        el('p', {
          class: 'texto',
          texto: 'Esta dirección no pertenece a este correo web. Accede a tu correo desde la dirección de tu empresa.',
        }),
      ]),
    ]);
    sombra.appendChild(tarjeta);
    avisoAbierto = tarjeta;
    requestAnimationFrame(function () {
      tarjeta.classList.add('abierta');
    });
  }

  // Bulwark pregunta a /api/auth/verify antes de acceder. Se mira solo la
  // cabecera de la respuesta, nunca el cuerpo ni lo que se envía.
  var fetchOriginal = window.fetch;
  if (typeof fetchOriginal === 'function') {
    window.fetch = function (entrada) {
      var promesa = fetchOriginal.apply(this, arguments);
      try {
        var url = typeof entrada === 'string' ? entrada : entrada && entrada.url;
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
