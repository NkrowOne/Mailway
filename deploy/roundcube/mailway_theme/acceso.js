/**
 * Avisos de la pantalla de acceso. mailway_theme.php pone la pila de avisos
 * dentro de la tarjeta, encima de «Acceder».
 *
 * Ahí un aviso no se cierra solo: Roundcube quita los errores a los 10
 * segundos y el resto a los 5, y en el formulario eso deja a medio leer «La
 * dirección de correo o la contraseña no son correctas.» y mueve el botón
 * justo cuando se va a pulsar. Se queda hasta que se vuelve a enviar el
 * formulario (Roundcube limpia los avisos al enviarlo) o se pulsa encima.
 *
 * «Cargando» no se muestra en la tarjeta: lo dice el propio botón
 * (mailway.css), que Roundcube desactiva al enviar.
 *
 * Con poca altura (el teclado del móvil abierto) el aviso se trae a la vista
 * al salir y al volver a un campo, sin desplazar más de lo necesario.
 */
(function () {
  if (!window.rcmail || typeof rcmail.display_message !== 'function') {
    return;
  }

  // Un día: un plazo «sin fin» con un número que setTimeout admite.
  var SIN_CIERRE = 24 * 60 * 60 * 1000;
  var mostrar = rcmail.display_message;

  rcmail.display_message = function (msg, type, timeout, key) {
    if (!timeout && type !== 'loading' && type !== 'uploading'
      && document.querySelector('#login-form #messagestack')
    ) {
      timeout = SIN_CIERRE;
    }

    var id = mostrar.call(this, msg, type, timeout, key);
    setTimeout(alaVista, 0);

    return id;
  };

  function alaVista() {
    var aviso = document.querySelector('#login-form #messagestack > div:not(.voice):not(.loading)');
    if (aviso && aviso.offsetParent && aviso.scrollIntoView) {
      aviso.scrollIntoView({ block: 'nearest' });
    }
  }

  // El teclado tarda en abrirse y el navegador solo trae el campo.
  document.addEventListener('focusin', function (e) {
    if (e.target && e.target.closest && e.target.closest('#login-form')) {
      setTimeout(alaVista, 350);
    }
  });
})();
