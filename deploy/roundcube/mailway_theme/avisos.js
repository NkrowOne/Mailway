/**
 * Avisos emergentes del correo.
 *
 * «No se han encontrado mensajes en este buzón» no sale: la lista vacía ya lo
 * dice y el pie también («El buzón está vacío»). En el móvil, ese aviso tapaba
 * la barra de arriba (menú, carpeta y acciones) cada vez que se abría una
 * carpeta vacía. Una búsqueda sin resultados sí avisa: ahí la lista vacía no
 * explica por qué.
 *
 * El texto se compara con la etiqueta que mailway_theme.php pasa al navegador
 * (rcmail.add_label), así que vale en cualquier idioma.
 */
(function () {
  if (!window.rcmail || typeof rcmail.display_message !== 'function') {
    return;
  }

  var mostrar = rcmail.display_message;

  function normal(texto) {
    return String(texto || '').replace(/\s+/g, ' ').trim();
  }

  function esCarpetaVacia(msg) {
    var vacia = rcmail.labels && rcmail.labels.nomessagesfound;

    return msg === 'nomessagesfound' || (typeof vacia === 'string' && vacia !== '' && normal(msg) === normal(vacia));
  }

  rcmail.display_message = function (msg, type) {
    if ((!type || type === 'notice') && esCarpetaVacia(msg)) {
      return 0;
    }

    return mostrar.apply(this, arguments);
  };
})();
