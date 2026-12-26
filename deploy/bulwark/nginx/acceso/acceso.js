/*
 * Acceso único al correo web (index.html). La pasarela comprueba la contraseña
 * y dice, solo si es buena, qué correo web usa ese buzón (mailway.js, «Acceso
 * único»):
 *
 *   - Bulwark: la sesión ya viene abierta en sus cookies; se va a la raíz.
 *   - Roundcube: se envía su formulario de acceso de siempre, con su token,
 *     para que abra él la sesión. Va por POST: la contraseña nunca está en una
 *     dirección.
 *
 * Nada de lo que se escribe se guarda en el navegador.
 */
(function () {
  'use strict';

  // Los que usa bienvenida.js en Bulwark («Sesión con el servidor de correo»).
  var AVISO_SESION = 'mailway.sesion.aviso';
  var ACTIVIDAD = 'mailway.sesion.actividad';
  var RECORDAR = 'mailway.sesion.recordar';
  // Lo que Bulwark recuerda de sus cuentas: con una sesión nueva, empieza de cero.
  var ALMACEN_DE_SESION = [
    'auth-storage', 'account-registry', 'email-snapshot', 'identity-storage', 'contact-storage', 'calendar-storage',
    'calendar-notification-storage', 'pro-tabs', 'search-history-storage', 'files-favorites', 'files-recent-files',
    'files-last-parent-id', 'files-path-stack',
  ];
  var ESPERA_MS = 40000;

  var TEXTOS = {
    error: 'La dirección o la contraseña no son correctas.',
    limite: 'Demasiados intentos. Espera unos minutos y vuelve a intentarlo.',
    datos: 'Escribe tu dirección de correo y tu contraseña.',
    sinred: 'No hay conexión a internet. Compruébala y vuelve a intentarlo.',
    red: 'No se ha podido conectar con el servidor. Vuelve a intentarlo.',
    llave: 'No se ha podido acceder con tu llave. Vuelve a intentarlo o accede con tu contraseña.',
    clave: 'Tu contraseña ya no es válida, posiblemente porque ha cambiado, y la sesión se ha cerrado. Vuelve a acceder.',
    inactividad: 'Tu sesión ha caducado por inactividad. Vuelve a acceder.',
    caducada: 'Tu sesión ha caducado. Vuelve a acceder.',
    sesion: 'Tu sesión ha caducado. Vuelve a acceder.',
  };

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

  /* El modo claro u oscuro que el titular eligió en Bulwark o, si no, el del sistema. */
  function ponerTema() {
    var elegido = null;
    try {
      elegido = JSON.parse(leer('localStorage', 'theme-storage') || 'null').state.theme;
    } catch (e) {
      elegido = null;
    }
    var oscuro = elegido === 'dark' || (elegido !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', oscuro);
  }
  ponerTema();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', ponerTema);

  function zonaHoraria() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (e) {
      return '';
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var formulario = document.getElementById('formulario');
    var usuario = document.getElementById('username');
    var contrasena = document.getElementById('password');
    var recordar = document.getElementById('recordar');
    var acceder = document.getElementById('acceder');
    var ver = document.getElementById('ver');
    var llave = document.getElementById('llave');
    var aviso = document.getElementById('aviso');

    function avisar(motivo) {
      aviso.textContent = Object.prototype.hasOwnProperty.call(TEXTOS, motivo) ? TEXTOS[motivo] : '';
      aviso.hidden = aviso.textContent === '';
      aviso.dataset.motivo = aviso.hidden ? '' : motivo;
      [usuario, contrasena].forEach(function (campo) {
        if (motivo === 'error') campo.setAttribute('aria-invalid', 'true');
        else campo.removeAttribute('aria-invalid');
      });
    }

    function ocupado(si) {
      acceder.disabled = si;
      acceder.textContent = si ? 'Accediendo…' : 'Acceder';
      formulario.setAttribute('aria-busy', si ? 'true' : 'false');
    }

    function mostrarContrasena(si) {
      contrasena.type = si ? 'text' : 'password';
      ver.setAttribute('aria-pressed', si ? 'true' : 'false');
      ver.setAttribute('aria-label', si ? 'Ocultar contraseña' : 'Mostrar contraseña');
    }

    /* ---------------------------- Avisos al llegar --------------------------- */

    // Bulwark deja el motivo en sessionStorage; Roundcube y la llave, en ?aviso=.
    var motivo = leer('sessionStorage', AVISO_SESION) || new URLSearchParams(location.search).get('aviso');
    guardar('sessionStorage', AVISO_SESION, null);
    avisar(motivo);
    if (location.search) history.replaceState(null, '', location.pathname);

    /* ---------------------------------- Abrir --------------------------------- */

    function olvidarSesionAnterior() {
      ALMACEN_DE_SESION.forEach(function (clave) {
        guardar('localStorage', clave, null);
      });
    }

    function abrirBulwark() {
      olvidarSesionAnterior();
      // Sin «Recordarme», bienvenida.js cierra la sesión a los 30 minutos sin actividad.
      guardar('sessionStorage', RECORDAR, recordar.checked ? '1' : '0');
      guardar('localStorage', ACTIVIDAD, String(Date.now()));
      location.replace('/');
    }

    function abrirRoundcube() {
      // La sesión de Bulwark que quedase de otro buzón, fuera: es una por navegador.
      return fetch('/api/auth/session?all=true', { method: 'DELETE', credentials: 'same-origin' })
        .catch(function () {})
        .then(function () {
          return fetch('/roundcube/?_task=login&_mwtoken=1', { credentials: 'same-origin', cache: 'no-store' });
        })
        .then(function (r) {
          if (!r.ok) throw new Error('Roundcube ' + r.status);
          return r.json();
        })
        .then(function (datos) {
          var envio = document.createElement('form');
          envio.method = 'post';
          envio.action = '/roundcube/?_task=login';
          envio.hidden = true;
          var campos = {
            _token: datos.token, _task: 'login', _action: 'login', _timezone: zonaHoraria(), _url: '',
            _user: usuario.value.trim(), _pass: contrasena.value,
          };
          if (recordar.checked) campos._mwrecordar = '1';
          Object.keys(campos).forEach(function (nombre) {
            var campo = document.createElement('input');
            campo.type = 'hidden';
            campo.name = nombre;
            campo.value = campos[nombre];
            envio.appendChild(campo);
          });
          document.body.appendChild(envio);
          envio.submit();
        });
    }

    /* -------------------------------- Formulario ------------------------------- */

    formulario.addEventListener('submit', function (e) {
      e.preventDefault();
      if (acceder.disabled) return;
      if (!usuario.value.trim() || !contrasena.value) {
        avisar('datos');
        (usuario.value.trim() ? contrasena : usuario).focus();
        return;
      }
      avisar(null);
      mostrarContrasena(false);
      ocupado(true);
      var corte = new AbortController();
      var plazo = setTimeout(function () { corte.abort(); }, ESPERA_MS);
      fetch('/_mailway/acceso', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: usuario.value.trim(), contrasena: contrasena.value, recordar: recordar.checked }),
        signal: corte.signal,
      })
        .then(function (r) {
          clearTimeout(plazo);
          if (r.status === 401 || r.status === 429 || r.status === 400) {
            avisar(r.status === 401 ? 'error' : r.status === 429 ? 'limite' : 'datos');
            ocupado(false);
            if (r.status === 401) {
              contrasena.value = '';
              contrasena.focus();
            }
            return null;
          }
          if (!r.ok) throw new Error('acceso ' + r.status);
          return r.json().then(function (datos) {
            return datos.correoWeb === 'bulwark' ? abrirBulwark() : abrirRoundcube();
          });
        })
        .catch(function () {
          clearTimeout(plazo);
          avisar(navigator.onLine === false ? 'sinred' : 'red');
          ocupado(false);
        });
    });

    // Al volver con «Atrás», el navegador puede traer la página como estaba al enviarla.
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted) return;
      contrasena.value = '';
      ocupado(false);
    });

    ver.addEventListener('click', function () {
      mostrarContrasena(contrasena.type === 'password');
      contrasena.focus();
    });

    /* ------------------------------ Llave de acceso ---------------------------- */

    fetch('/_mailway/llave?disponible=1', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (datos) { llave.hidden = !(datos && datos.disponible === true); })
      .catch(function () {});
    llave.addEventListener('click', function () {
      var consulta = new URLSearchParams();
      if (recordar.checked) consulta.set('recordar', '1');
      consulta.set('zona', zonaHoraria());
      llave.setAttribute('href', '/_mailway/llave?' + consulta.toString());
      // La vuelta de la llave va directa a la bandeja, sin pasar por aquí.
      olvidarSesionAnterior();
      guardar('sessionStorage', RECORDAR, recordar.checked ? '1' : '0');
      guardar('localStorage', ACTIVIDAD, String(Date.now()));
    });

    if (window.matchMedia('(pointer: fine)').matches) usuario.focus();
  });
})();
