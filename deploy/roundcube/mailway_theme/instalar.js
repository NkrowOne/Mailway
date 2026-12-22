/**
 * «Instalar como aplicación» (mailway_theme.php, boton_instalar).
 *
 * El navegador avisa con «beforeinstallprompt» cuando la página se puede
 * instalar (Chrome y Edge, en el ordenador y en Android). Hasta entonces el
 * botón no se ve: en Safari y en Firefox ese aviso no existe y un botón que no
 * responde sobraría. También se oculta en cuanto la aplicación se instala.
 */
(function () {
  var aviso = null;

  function botones() {
    return document.querySelectorAll('.mw-instalar');
  }

  function mostrar(si) {
    botones().forEach(function (boton) {
      boton.hidden = !si;
    });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    // Sin el cartel del navegador: lo pide el titular con el botón.
    e.preventDefault();
    aviso = e;
    mostrar(true);
  });

  window.addEventListener('appinstalled', function () {
    aviso = null;
    mostrar(false);
  });

  document.addEventListener('click', function (e) {
    var boton = e.target.closest ? e.target.closest('.mw-instalar') : null;
    if (!boton || !aviso) {
      return;
    }
    // El aviso solo sirve una vez: el navegador manda otro si se cancela.
    var pedir = aviso;
    aviso = null;
    mostrar(false);
    pedir.prompt();
  });

  // El aviso puede llegar antes de que el botón esté en la página.
  document.addEventListener('DOMContentLoaded', function () {
    mostrar(!!aviso);
  });
})();
