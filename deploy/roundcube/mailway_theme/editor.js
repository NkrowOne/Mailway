/*
 * Editor HTML de Roundcube 1.7 (Elastic): modo oscuro e idioma.
 *
 * Elastic deja el área de escritura en blanco también en oscuro: un bloque
 * deslumbrante en mitad de la pantalla. Aquí sigue el modo de la interfaz.
 * Solo cambia cómo se ve mientras se escribe: el estilo va en content_style,
 * que no forma parte del mensaje; el correo sale sin colores añadidos y el
 * destinatario lo ve como siempre.
 *
 * El modo se marca con la clase dark-mode en el <html> del editor, la misma
 * que Elastic pone y quita en todos los marcos al cambiar de modo, así que
 * el editor también cambia en vivo. Al crearlo, la clase mw-oscuro del
 * <body> cubre el arranque hasta que el editor termina de cargar.
 *
 * Idioma: Roundcube busca el del editor como es_ES o es y, como la imagen
 * solo trae es_419 (casi todo sin traducir), lo dejaba en inglés. Con la
 * interfaz en español, el editor usa tinymce/es.js, completo y en «tú».
 *
 * Menú de formatos («Párrafo» en el móvil): TinyMCE pinta cada opción con el
 * estilo del formato y, si este no tiene fondo, le copia el del área de
 * escritura; en oscuro, cada opción salía en una caja oscura. La vista previa
 * se queda con la letra, el color y el borde, sin el fondo.
 */
(function () {
    if (!window.rcmail || !rcmail.addEventListener) {
        return;
    }

    var OSCURO = 'html.dark-mode body,body.mw-oscuro{background-color:#1b2234;color:#f4f4f7}'
        + 'html.dark-mode a,body.mw-oscuro a{color:#f4f4f7}'
        + 'html.dark-mode blockquote,body.mw-oscuro blockquote{border-left-color:rgba(255,255,255,.18);color:#a7aebe}';
    var IDIOMA = 'plugins/mailway_theme/tinymce/es.js';
    // Los de TinyMCE 5 sin background-color.
    var VISTA_PREVIA = 'font-family font-size font-weight font-style text-decoration text-transform color border border-radius outline text-shadow';

    function oscuro() {
        return document.documentElement.classList.contains('dark-mode');
    }

    rcmail.addEventListener('editor-init', function (o) {
        // Solo si Roundcube no encontró el idioma de la interfaz y TinyMCE
        // iba a quedarse en inglés.
        if (o.config.language === 'en' && /^es(_|$)/.test(String(rcmail.env.locale || ''))) {
            o.config.language = 'es';
            // assets_path: en la imagen, los ficheros de los complementos se
            // sirven por static.php/.
            o.config.language_url = rcmail.assets_path ? rcmail.assets_path(IDIOMA) : IDIOMA;
        }
        o.config.content_style = (o.config.content_style ? o.config.content_style + ' ' : '') + OSCURO;
        if (o.config.preview_styles === undefined) {
            o.config.preview_styles = VISTA_PREVIA;
        }
        if (oscuro()) {
            o.config.body_class = ((o.config.body_class || '') + ' mw-oscuro').trim();
        }
    });

    rcmail.addEventListener('editor-load', function (o) {
        try {
            var ed = o.ref.editor || (window.tinymce && tinymce.get(o.ref.id)),
                doc = ed && ed.getDoc();

            if (doc) {
                doc.documentElement.classList.toggle('dark-mode', oscuro());
                doc.body.classList.remove('mw-oscuro');
            }
        } catch (e) { /* sin editor HTML: nada que hacer */ }
    });
})();
