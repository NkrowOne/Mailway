/**
 * Carpetas en el menú lateral del móvil.
 *
 * En el teléfono, Elastic deja las carpetas detrás de un botón aparte
 * («Carpetas») y el menú (☰) solo lleva Correo, Contactos y Configuración.
 * Lo que más se usa queda a dos toques. Aquí el menú lleva primero las
 * carpetas (Entrada, Borradores, Enviados…, con los mensajes sin leer y la
 * carpeta abierta marcada) y después el resto (Contactos y, al final,
 * Configuración, el modo oscuro, «Acerca de» y «Cerrar sesión»), como en las
 * aplicaciones de correo del móvil. «Correo» se quita: las carpetas ya son
 * el correo. «Redactar» no está en el menú: es el botón flotante.
 *
 * La lista se copia de la de la barra lateral (#mailboxlist) cada vez que se
 * abre el menú: mismos nombres, mismo orden, subcarpetas visibles y los
 * contadores al día. Solo en la tarea de correo, donde está esa lista, y solo
 * se ve en el teléfono (mailway.css): en la tableta y el escritorio la barra
 * lateral ya está a la vista.
 */
(function () {
  if (!window.rcmail || !rcmail.addEventListener) {
    return;
  }

  var TIPOS = ['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive'];
  // Como en la barra lateral (mailway.css): las subcarpetas de Borradores,
  // Enviados, Spam y Papelera llevan su icono; las de Entrada y Archivo, el
  // de carpeta.
  var SOLO_ELLA = ['inbox', 'archive'];

  function tipoDe(li) {
    var actual = li;
    var i;

    while (actual && actual.id !== 'mailboxlist') {
      if (actual.tagName === 'LI') {
        for (i = 0; i < TIPOS.length; i++) {
          if (actual.classList.contains(TIPOS[i])) {
            return actual === li || SOLO_ELLA.indexOf(TIPOS[i]) === -1 ? TIPOS[i] : '';
          }
        }
      }
      actual = actual.parentNode;
    }

    return '';
  }

  // Una subcarpeta de una carpeta plegada en la barra lateral no se copia.
  function plegada(li) {
    var ul = li.parentNode;

    while (ul && ul.id !== 'mailboxlist') {
      if (ul.tagName === 'UL' && ul.style.display === 'none') {
        return true;
      }
      ul = ul.parentNode;
    }

    return false;
  }

  function nombreDe(mbox, enlace) {
    var datos = rcmail.env.mailboxes && rcmail.env.mailboxes[mbox];
    var copia;

    if (datos && typeof datos.name === 'string' && datos.name !== '') {
      return datos.name;
    }
    copia = enlace.cloneNode(true);
    Array.prototype.forEach.call(copia.querySelectorAll('.unreadcount'), function (n) {
      n.parentNode.removeChild(n);
    });

    return copia.textContent.trim();
  }

  function cerrarMenu() {
    // Elastic cierra el cajón al pulsar fuera (su capa #menu-overlay).
    var capa = document.getElementById('menu-overlay');

    if (capa) {
      capa.click();
    }
  }

  function construir() {
    var menu = document.getElementById('taskmenu');
    var arbol = document.getElementById('mailboxlist');
    var acciones;
    var nav;
    var anterior;

    if (!menu || !arbol) {
      return;
    }
    acciones = menu.querySelector('.action-buttons');
    nav = document.createElement('nav');
    nav.className = 'mw-carpetas';
    nav.setAttribute('aria-label', rcmail.get_label('folders'));

    Array.prototype.forEach.call(arbol.querySelectorAll('li.mailbox'), function (li) {
      var origen = li.querySelector(':scope > a[rel]');
      var mbox;
      var enlace;
      var nombre;
      var sinLeer;
      var tipo;
      var nivel;

      if (!origen || li.classList.contains('virtual') || plegada(li)) {
        return;
      }
      mbox = origen.getAttribute('rel');
      sinLeer = parseInt((rcmail.env.unread_counts || {})[mbox], 10) || 0;
      tipo = tipoDe(li);
      nivel = Math.max(0, (parseInt(li.getAttribute('aria-level'), 10) || 1) - 1);

      enlace = document.createElement('a');
      enlace.className = 'mw-carpeta' + (sinLeer > 0 ? ' mw-sin-leer' : '');
      enlace.href = origen.getAttribute('href') || '#';
      enlace.setAttribute('data-mbox', mbox);
      if (tipo) {
        enlace.setAttribute('data-tipo', tipo);
      }
      if (nivel > 0) {
        enlace.style.setProperty('--mw-nivel', String(Math.min(nivel, 4)));
      }
      if (mbox === rcmail.env.mailbox) {
        enlace.setAttribute('aria-current', 'page');
      }

      nombre = document.createElement('span');
      nombre.className = 'inner';
      nombre.textContent = nombreDe(mbox, origen);
      enlace.appendChild(nombre);

      if (sinLeer > 0) {
        var cuenta = document.createElement('span');
        cuenta.className = 'mw-carpeta-cuenta';
        cuenta.textContent = sinLeer > 999 ? '999+' : String(sinLeer);
        enlace.appendChild(cuenta);
      }

      enlace.addEventListener('click', function (e) {
        e.preventDefault();
        cerrarMenu();
        rcmail.command('list', mbox, origen, e);
      });
      nav.appendChild(enlace);
    });

    if (!nav.firstChild) {
      return;
    }
    anterior = menu.querySelector('nav.mw-carpetas');
    if (anterior) {
      menu.replaceChild(nav, anterior);
    } else if (acciones && acciones.nextSibling) {
      menu.insertBefore(nav, acciones.nextSibling);
    } else {
      // Con la barra superior, «Redactar» ya no está en el menú (es el botón
      // flotante): las carpetas van las primeras.
      menu.insertBefore(nav, menu.firstChild);
    }
    menu.classList.add('mw-con-carpetas');
  }

  rcmail.addEventListener('init', function () {
    if (rcmail.env.task !== 'mail' || !document.getElementById('mailboxlist')) {
      return;
    }
    construir();
    // Al abrir el menú, antes de que Elastic lo muestre: contadores y carpeta
    // abierta al día.
    document.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('a.task-menu-button')) {
        construir();
      }
    }, true);
  });
})();
