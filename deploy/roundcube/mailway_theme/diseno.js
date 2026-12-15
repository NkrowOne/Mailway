/* Aviso del diseño anterior (mailway_theme.php).
 *
 * «Cerrar aviso» lo quita de la página y guarda una cookie de sesión con la
 * ruta del diseño anterior: el servidor deja de ponerlo hasta que se cierra
 * el navegador. Sin JavaScript, el aviso se queda y el webmail funciona
 * igual. */
(function () {
  'use strict';

  function preparar() {
    var aviso = document.getElementById('mailway-diseno');
    var boton = document.getElementById('mailway-diseno-cerrar');
    if (!aviso || !boton) return;

    boton.addEventListener('click', function () {
      document.cookie = 'mw_aviso_diseno=0; Path=/anterior/; SameSite=Lax'
        + (location.protocol === 'https:' ? '; Secure' : '');
      aviso.parentNode.removeChild(aviso);
      document.body.classList.remove('mailway-con-aviso');
      // Elastic ajusta listas y paneles al tamaño de la ventana: con el
      // espacio del aviso libre, se le pide que vuelva a medir.
      var evento;
      try {
        evento = new Event('resize');
      } catch (e) {
        evento = document.createEvent('Event');
        evento.initEvent('resize', false, false);
      }
      window.dispatchEvent(evento);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', preparar);
  } else {
    preparar();
  }
})();
