/*
 * Adjuntar archivos e imágenes al redactar (Roundcube 1.7, Elastic).
 *
 * - «Adjuntar» abre directamente el selector de archivos del equipo, con
 *   varios a la vez, en todas las pantallas (en el móvil, también en la barra
 *   inferior).
 * - Arrastrar archivos a cualquier parte de la redacción muestra una zona
 *   «Suelta los archivos aquí»; con el editor HTML, otra para insertar las
 *   imágenes en el texto.
 * - Pegar una imagen: en el editor HTML entra en el texto; en texto plano (o
 *   fuera de un campo de texto) se adjunta.
 * - «Insertar imagen» en la barra del editor HTML abre el selector de
 *   imágenes; la dirección web queda en su desplegable.
 * - Los adjuntos van en fichas encima del texto: miniatura de las imágenes,
 *   nombre, tamaño, progreso, «Quitar» y los errores en palabras.
 *
 * Todo pasa por la maquinaria de Roundcube: cada archivo sube aparte a la
 * acción «upload» de la redacción y su respuesta la procesa
 * rcmail.http_response, que crea el adjunto como siempre. Las imágenes del
 * texto las sube TinyMCE (images_upload_handler) por ese mismo camino y
 * quedan enlazadas con «display-attachment», que Roundcube convierte en
 * partes «cid:» al enviar y al guardar el borrador (y al revés al reabrirlo).
 */
(function () {
    'use strict';

    if (!window.rcmail || !window.jQuery || !window.FormData || !rcmail.addEventListener) {
        return;
    }

    var $ = window.jQuery;
    var DOMINIO = 'mailway_adjuntos';
    // Las que cualquier programa de correo muestra dentro del texto. Las demás
    // (HEIC, TIFF, BMP, SVG…) se adjuntan.
    var EN_LINEA = /^image\/(png|jpeg|gif|webp)$/i;
    var EXTENSIONES_EN_LINEA = 'jpeg,jpg,jpe,jfi,jif,jfif,png,gif,webp';
    var ACEPTA_EN_LINEA = 'image/png,image/jpeg,image/gif,image/webp';
    // Ancho con el que entra en el texto una imagen grande (una captura de
    // pantalla, una foto): el de un correo. Los tiradores del editor lo
    // cambian después.
    var ANCHO_MAXIMO = 640;
    // Lo que Roundcube suma por el cuerpo al comprobar el tamaño del mensaje
    // (check_message_size en attachment_upload.php).
    var CUERPO = 10 * 1024;
    // Marca invisible que identifica un aviso propio dentro del de TinyMCE.
    var MARCA = '\u2063';
    // Orden de tabulación de las fichas: el de los campos de la redacción
    // (tabindex 1), entre el asunto y el texto, donde están. Roundcube les
    // da el de la columna de opciones, que llega después de «Enviar».
    var ORDEN = '1';

    var contador = 0;
    var imagenes = 0;
    var subidas = {}; // en curso, por su _uploadid
    var tamanos = {}; // de cada adjunto ya subido: {tamano, tipo}
    var avisos = {}; // textos propios para los avisos del editor
    var quitando = {}; // adjuntos que se están quitando, con dónde dejar el foco
    var pegado = { quedan: 0, hasta: 0 }; // imágenes pegadas que aún no ha leído TinyMCE
    var region, lista, anuncio, zona, selectorImagenes;
    var arrastre = { visible: false, ultimo: 0, reloj: null };

    /* ------------------------------ Utilidades ------------------------------ */

    function texto(nombre, valores) {
        var t = rcmail.get_label(nombre, DOMINIO);

        $.each(valores || {}, function (clave, valor) {
            t = t.split('$' + clave).join(valor);
        });

        return t;
    }

    function numero(valor) {
        try {
            return new Intl.NumberFormat(String(rcmail.env.locale || 'es_ES').replace('_', '-'), {
                maximumFractionDigits: 1,
            }).format(valor);
        } catch (e) {
            return String(valor);
        }
    }

    // Tamaño legible, como el de Roundcube (un decimal por debajo de 10). Los
    // límites se redondean a la baja: nunca se promete más de lo que cabe.
    function tamanoLegible(bytes, aLaBaja) {
        var unidades = [[1073741824, 'GB'], [1048576, 'MB'], [1024, 'KB']],
            redondeo = aLaBaja ? Math.floor : Math.round,
            i, valor;

        for (i = 0; i < unidades.length; i++) {
            if (bytes >= unidades[i][0]) {
                valor = bytes / unidades[i][0];
                valor = valor >= 10 ? redondeo(valor) : redondeo(valor * 10) / 10;

                return numero(valor) + ' ' + rcmail.get_label(unidades[i][1]);
            }
        }

        return numero(bytes) + ' ' + rcmail.get_label('B');
    }

    function config() {
        return rcmail.env.mailway_adjuntos || {};
    }

    // Límite por archivo: el que calcula Roundcube (upload_max_filesize de
    // PHP y max_message_size, ver compose_attachment_form).
    function limiteArchivo() {
        return Number(rcmail.env.max_filesize) || 0;
    }

    // Lo que pesa un adjunto en el mensaje: en base64, un 33 % más, salvo un
    // mensaje adjunto (como lo cuenta Roundcube).
    function peso(bytes, tipo) {
        return bytes * (tipo === 'message/rfc822' ? 1 : 1.33);
    }

    // Lo que pueden sumar los archivos adjuntos, en bytes de archivo.
    function limiteTotal() {
        var mensaje = Number(config().mensaje) || 0;

        return mensaje ? Math.max(0, (mensaje - CUERPO) / 1.33) : 0;
    }

    function cabe(bytes, tipo) {
        var mensaje = Number(config().mensaje) || 0,
            total = CUERPO + peso(bytes, tipo);

        if (!mensaje) {
            return true;
        }

        // Object.keys: en una redacción nueva, env.attachments es un Array
        // vacío ([] en el JSON de Roundcube) con los adjuntos como propiedades,
        // y $.each sobre un Array solo recorre sus índices.
        $.each(Object.keys(rcmail.env.attachments || {}), function (i, id) {
            if (tamanos[id]) {
                total += peso(tamanos[id].tamano, tamanos[id].tipo);
            }
        });
        $.each(subidas, function () {
            total += peso(this.tamano, this.tipo);
        });

        return total <= mensaje;
    }

    // Por qué no se puede subir este archivo, o null.
    function motivoRechazo(bytes, tipo) {
        var limite = limiteArchivo();

        if (!bytes) {
            return texto('error_vacio');
        }
        if (limite && bytes > limite) {
            return texto('error_tamano', { limite: tamanoLegible(limite, true) });
        }
        if (!cabe(bytes, tipo)) {
            return texto('error_total', { limite: tamanoLegible(limiteTotal(), true) });
        }

        return null;
    }

    // Archivos de un portapapeles o de un arrastre.
    function archivosDe(datos) {
        var archivos = [];

        if (!datos) {
            return archivos;
        }
        if (datos.items && datos.items.length) {
            $.each(datos.items, function () {
                var archivo = this.kind === 'file' && this.getAsFile();
                if (archivo) {
                    archivos.push(archivo);
                }
            });
        } else {
            $.each(datos.files || [], function () {
                archivos.push(this);
            });
        }

        return archivos;
    }

    // ¿Es texto lo que se pega? Word y Office ponen, además del texto, una
    // imagen de lo copiado: eso es texto. Una captura o una imagen copiada
    // de una página no traen texto (o solo el HTML de la imagen).
    function esTexto(datos) {
        var plano = '';

        try {
            plano = String(datos.getData('text/plain') || '').trim();
        } catch (e) {
            plano = '';
        }

        return plano !== '' && String(datos.getData('text/html') || '') !== '';
    }

    function llevaArchivos(evento) {
        var tipos = evento.dataTransfer && evento.dataTransfer.types;

        return !!tipos && Array.prototype.indexOf.call(tipos, 'Files') >= 0;
    }

    function editorHtml() {
        var ed = rcmail.editor;

        return ed && ed.is_html && ed.is_html() && ed.editor && ed.editor.initialized ? ed.editor : null;
    }

    function urlAdjunto(id) {
        // La misma que pone Roundcube al elegir una imagen adjunta (editor.js):
        // _file tiene que ir al final para que al enviar la reconozca.
        return rcmail.env.comm_path + '&_from=' + rcmail.env.action + '&_id=' + rcmail.env.compose_id
            + '&_action=display-attachment&_file=' + id;
    }

    function anunciar(mensaje) {
        if (!anuncio) {
            return;
        }
        // Vaciar antes: así se repite aunque el texto sea el mismo.
        anuncio.text('');
        setTimeout(function () {
            anuncio.text(mensaje);
        }, 60);
    }

    function boton(clase, etiqueta, nombreAccesible) {
        return $('<button type="button">').addClass('mw-adj-accion ' + clase)
            .attr({ title: nombreAccesible || etiqueta, 'aria-label': nombreAccesible || etiqueta, tabindex: ORDEN })
            .append($('<span class="mw-adj-accion-texto">').text(etiqueta));
    }

    function extension(nombre, tipo) {
        var m = /\.([a-z0-9]{1,5})$/i.exec(nombre || '');

        if (m) {
            return m[1].toUpperCase();
        }
        m = /\/([a-z0-9]+)$/i.exec(tipo || '');

        return m && m[1].length <= 4 ? m[1].toUpperCase() : '';
    }

    // Tesela de la ficha: la miniatura de una imagen o la extensión.
    function tesela(tipo, nombre, src) {
        var vista = $('<span class="mw-adj-vista" aria-hidden="true">'),
            ext = extension(nombre, tipo);

        if (src && EN_LINEA.test(tipo || '')) {
            $('<img alt="">').attr('src', src).on('error', function () {
                vista.removeClass('mw-adj-miniatura');
                $(this).replaceWith($('<span class="mw-adj-ext">').text(ext));
            }).appendTo(vista.addClass('mw-adj-miniatura'));
        } else if (ext) {
            vista.append($('<span class="mw-adj-ext">').text(ext));
        } else {
            vista.addClass('mw-adj-sin-ext');
        }

        return vista;
    }

    /* ------------------------------- Subidas -------------------------------- */

    // Sube un archivo como adjunto de la redacción. opciones.enLinea: es una
    // imagen del texto (la sube TinyMCE y recibe el resultado en alTerminar o
    // alFallar). Devuelve la subida (con su ficha, de error si no cabe).
    function subir(archivo, opciones) {
        var subida = {
            id: 'upload' + Date.now() + '-' + (++contador),
            archivo: archivo,
            nombre: opciones.nombre || archivo.name || texto('imagen') + '.png',
            tamano: archivo.size || 0,
            tipo: archivo.type || '',
            enLinea: !!opciones.enLinea,
            alTerminar: opciones.alTerminar,
            alFallar: opciones.alFallar,
        };
        var motivo = motivoRechazo(subida.tamano, subida.tipo);

        subida.chip = fichaSubida(subida);
        if (opciones.enLugarDe) {
            $(opciones.enLugarDe).replaceWith(subida.chip);
        } else {
            lista.append(subida.chip);
        }

        if (motivo) {
            fallar(subida, motivo, false);

            return subida;
        }

        enviar(subida);

        return subida;
    }

    function enviar(subida) {
        var datos = new FormData();

        datos.append('_attachments[]', subida.archivo, subida.nombre);
        subidas[subida.id] = subida;
        // Mientras exista, Roundcube no deja enviar el mensaje
        // (check_compose_input: «No todos los adjuntos han sido cargados»).
        rcmail.env.attachments[subida.id] = { name: subida.nombre, complete: false };

        subida.xhr = $.ajax({
            type: 'POST',
            dataType: 'json',
            url: rcmail.url('upload', {
                _id: rcmail.env.compose_id || '',
                _uploadid: subida.id,
                _from: rcmail.env.action,
            }),
            contentType: false,
            processData: false,
            data: datos,
            timeout: rcmail.uploadTimeout || 0,
            headers: { 'X-Roundcube-Request': rcmail.env.request_token },
            xhr: function () {
                var xhr = $.ajaxSettings.xhr();

                if (xhr.upload) {
                    xhr.upload.onprogress = function (e) {
                        if (e.lengthComputable && e.total) {
                            progreso(subida, e.loaded / e.total);
                        }
                    };
                }

                return xhr;
            },
            success: function (respuesta) {
                recibir(subida, respuesta);
            },
            error: function (xhr, estado) {
                if (estado !== 'abort' && !subida.cancelada) {
                    fallar(subida, texto('error_red'), true);
                }
            },
        });
    }

    // La respuesta de Roundcube a la subida: la procesa http_response como
    // siempre (crea el adjunto con add2attachment_list). Si en vez de eso
    // trae un error, se muestra en la ficha y no en un aviso suelto.
    function recibir(subida, respuesta) {
        var mostrar = rcmail.display_message,
            error = null;

        rcmail.display_message = function (mensaje, tipo) {
            if (tipo === 'error' && error === null) {
                error = $('<div>').html(String(mensaje)).text();

                return;
            }

            return mostrar.apply(rcmail, arguments);
        };
        try {
            rcmail.http_response(respuesta);
        } finally {
            rcmail.display_message = mostrar;
        }

        if (subidas[subida.id] === subida) {
            fallar(subida, error || texto('error_servidor'), !error);
        }
    }

    function progreso(subida, fraccion) {
        // El 100 % llega con la respuesta, no al terminar de enviar.
        var pct = Math.min(99, Math.round(fraccion * 100));

        subida.chip.find('.mw-adj-estado').text(texto('subiendo_pct', { pct: numero(pct) }));
        subida.chip.find('.mw-adj-barra').attr('aria-valuenow', pct)
            .children().css('width', pct + '%');
    }

    function terminar(subida, id, li) {
        delete subidas[subida.id];
        tamanos[id] = { tamano: subida.tamano, tipo: subida.tipo };
        // La ficha de Roundcube ocupa el sitio de la de la subida.
        subida.chip.replaceWith(li);
        if (subida.vista) {
            URL.revokeObjectURL(subida.vista);
        }
        if (subida.alTerminar) {
            subida.alTerminar(id);
        }
        anunciar(texto(subida.enLinea ? 'aviso_insertada' : 'aviso_adjuntado', { nombre: subida.nombre }));
    }

    function fallar(subida, motivo, reintentable) {
        var chip = subida.chip,
            foco = chip.find(':focus').length > 0;

        delete subidas[subida.id];
        delete rcmail.env.attachments[subida.id];
        if (subida.vista) {
            URL.revokeObjectURL(subida.vista);
        }

        // Una imagen del texto: TinyMCE la quita del texto y lo avisa allí.
        if (subida.enLinea) {
            chip.remove();
            if (subida.alFallar) {
                subida.alFallar(texto('error_nombre', { nombre: subida.nombre, motivo: motivo }), 'error');
            }

            return;
        }

        chip.removeClass('mw-adj-subiendo').addClass('mw-adj-error').attr('id', 'mwad-error-' + subida.id);
        chip.find('.mw-adj-barra, .mw-adj-accion').remove();
        chip.find('.mw-adj-vista').replaceWith('<span class="mw-adj-vista mw-adj-aviso" aria-hidden="true"></span>');
        chip.find('.mw-adj-estado').text(motivo);

        if (reintentable) {
            chip.append(boton('mw-adj-reintentar', texto('reintentar'), texto('reintentar_nombre', { nombre: subida.nombre }))
                .on('click', function () {
                    subir(subida.archivo, { nombre: subida.nombre, enLugarDe: chip })
                        .chip.find('button').first().trigger('focus');
                }));
        }
        chip.append(boton('mw-adj-quitar', texto('quitar'), texto('quitar_nombre', { nombre: subida.nombre }))
            .on('click', function () {
                enfocarTrasQuitar(chip);
                chip.remove();
                anunciar(texto('aviso_quitado', { nombre: subida.nombre }));
            }));

        if (foco) {
            chip.find('button').first().trigger('focus');
        }
        anunciar(texto('error_nombre', { nombre: subida.nombre, motivo: motivo }));
    }

    function cancelar(subida) {
        subida.cancelada = true;
        delete subidas[subida.id];
        delete rcmail.env.attachments[subida.id];
        if (subida.xhr) {
            subida.xhr.abort();
        }
        enfocarTrasQuitar(subida.chip);
        subida.chip.remove();
        if (subida.vista) {
            URL.revokeObjectURL(subida.vista);
        }
        if (subida.enLinea && subida.alFallar) {
            subida.alFallar(texto('cancelada', { nombre: subida.nombre }), 'info');
        } else {
            anunciar(texto('cancelada', { nombre: subida.nombre }));
        }
    }

    // Adjunta varios archivos, cada uno con su ficha y su subida. Lo pegado
    // llega con el nombre genérico del portapapeles («image.png»).
    function adjuntar(archivos, pegados) {
        $.each(archivos, function () {
            subir(this, { nombre: pegados ? nombreClaro(this.name, this.type) : null });
        });
    }

    /* ------------------------------- Fichas --------------------------------- */

    function fichaSubida(subida) {
        var chip = $('<li class="mw-adj mw-adj-subiendo">').attr('id', 'mwad-' + subida.id),
            src = null;

        if (EN_LINEA.test(subida.tipo) && window.URL && URL.createObjectURL) {
            src = subida.vista = URL.createObjectURL(subida.archivo);
        }

        return chip.append(
            tesela(subida.tipo, subida.nombre, src),
            $('<span class="mw-adj-texto">').append(
                $('<span class="attachment-name">').text(subida.nombre),
                $('<span class="mw-adj-meta">').append($('<span class="mw-adj-estado">').text(texto('subiendo')))
            ),
            boton('mw-adj-cancelar', texto('cancelar'), texto('cancelar_nombre', { nombre: subida.nombre }))
                .on('click', function () {
                    cancelar(subida);
                }),
            $('<span class="mw-adj-barra" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">')
                .attr('aria-label', texto('subiendo_nombre', { nombre: subida.nombre }))
                .append('<span></span>')
        );
    }

    // Da forma de ficha a un adjunto de Roundcube (el de una subida, el de un
    // borrador reabierto, un reenvío, una vCard…) sin cambiar sus enlaces:
    // «a.filename» abre la vista previa, el menú de Elastic sigue al lado y
    // «a.delete» lo quita con el comando de Roundcube.
    function decorar(li, id, adjunto) {
        li = $(li);
        if (!li.length || li.hasClass('mw-adj')) {
            return;
        }
        li.addClass('mw-adj');

        if (!adjunto || !adjunto.complete) {
            // Subida de Roundcube (el diálogo de imágenes del editor, una
            // vCard): su ficha, con el progreso que ella misma escribe.
            li.addClass('mw-adj-roundcube').prepend(tesela('', '', null)).find('a').attr('tabindex', ORDEN);

            return;
        }

        var nombre = adjunto.name || li.find('.attachment-name').text(),
            tipo = adjunto.mimetype || '',
            enlace = li.children('a.filename'),
            medida = enlace.find('.attachment-size'),
            datos = tamanos[id];

        li.prepend(tesela(tipo, nombre, rcmail.url('display-attachment', {
            _id: rcmail.env.compose_id,
            _file: id,
            _thumbnail: 1,
        })));
        medida.text(datos && datos.tamano ? tamanoLegible(datos.tamano) : medida.text().replace(/^\s*\((.*)\)\s*$/, '$1'));
        $('<span class="mw-adj-meta">').append(medida, $('<span class="mw-adj-entexto">').text(texto('en_texto')))
            .appendTo(enlace);
        li.find('a').attr('tabindex', ORDEN);
        li.children('a.delete').attr({
            title: texto('quitar_nombre', { nombre: nombre }),
            'aria-label': texto('quitar_nombre', { nombre: nombre }),
        });
    }

    // Marca las fichas de las imágenes que están en el texto. Si se borran
    // del texto, saldrían como adjunto normal: la ficha lo dice.
    function marcarEnLinea() {
        var ed = editorHtml(),
            enTexto = {};

        if (ed && ed.getBody()) {
            $('img', ed.getBody()).each(function () {
                var m = /[?&](?:amp;)?_file=(rcmfile[\w.-]+)$/.exec(this.getAttribute('src') || '');
                if (m) {
                    enTexto[m[1]] = true;
                }
            });
        }

        lista.children('li.mw-adj').each(function () {
            $(this).toggleClass('mw-adj-en-texto', !!enTexto[this.id]);
        });
    }

    var marcarLuego = (function () {
        var reloj;

        return function () {
            clearTimeout(reloj);
            reloj = setTimeout(marcarEnLinea, 250);
        };
    })();

    // Al quitar una ficha, el foco pasa a la siguiente (o a la anterior, o al
    // botón «Adjuntar»), no al principio de la página.
    function enfocarTrasQuitar(li) {
        li = $(li);
        if (!li.find(':focus').length) {
            return;
        }

        var destino = li.next('li').find('a.delete, button').first();

        if (!destino.length) {
            destino = li.prev('li').find('a.delete, button').last();
        }
        if (!destino.length) {
            destino = $('a.mw-adj-adjuntar:visible').first();
        }
        setTimeout(function () {
            destino.trigger('focus');
        }, 0);
    }

    /* ---------------------------- Editor HTML ------------------------------- */

    // Aviso del editor con un texto propio: TinyMCE escribe «Failed to upload
    // image: …» (en inglés si no tiene el idioma del usuario); la marca deja
    // cambiarlo entero en BeforeOpenNotification.
    function marca(mensaje, tipo) {
        var n = String(++contador);

        avisos[n] = { texto: mensaje, tipo: tipo || 'error' };

        return MARCA + n + MARCA;
    }

    function avisoEditor(ed, mensaje, tipo) {
        ed.notificationManager.open({ text: mensaje, type: tipo || 'error', timeout: 8000 });
    }

    // Los nombres que ponen TinyMCE (mceclip0.png, blobid123.jpg) y el
    // portapapeles (image.png, Pasted Graphic.png) dicen poco a quien recibe
    // el mensaje: imagen-1.png, imagen-2.jpg…
    function nombreClaro(nombre, tipo) {
        if (nombre && !/^(mceclip\d*|blobid\d*|imagetools\d*|image|pasted graphic( \d+)?)\.\w+$/i.test(nombre)) {
            return nombre;
        }
        if (!/^image\//.test(tipo || '')) {
            return nombre || texto('imagen');
        }

        return texto('imagen') + '-' + (++imagenes) + '.' + tipo.split('/')[1].replace('jpeg', 'jpg').replace(/\W.*$/, '');
    }

    function nombreImagen(info) {
        return nombreClaro(info.filename ? info.filename() : '', info.blob().type || 'image/png');
    }

    // Una imagen grande entra con el ancho de un correo (ver ANCHO_MAXIMO).
    function ajustarAncho(ed, img) {
        if (!img || img.getAttribute('width')) {
            return;
        }

        var ajustar = function () {
            var ancho = img.naturalWidth,
                alto = img.naturalHeight;

            if (ancho > ANCHO_MAXIMO && alto) {
                ed.dom.setAttribs(img, {
                    width: ANCHO_MAXIMO,
                    height: Math.round(alto * ANCHO_MAXIMO / ancho),
                });
                ed.nodeChanged();
            }
        };

        if (img.complete && img.naturalWidth) {
            ajustar();
        } else {
            img.addEventListener('load', ajustar, { once: true });
        }
    }

    // Gestor de subidas de TinyMCE (images_upload_handler): imágenes pegadas,
    // las de «Insertar imagen» y las soltadas en «Insertar en el texto».
    function subidaDelEditor(ed) {
        return function (info, ok, fallo) {
            var imgs = ed.dom.select('img[src="' + info.blobUri() + '"]');

            // Roundcube marca lo pegado para cambiar, cuando cargue, una
            // imagen de otra web por su contenido en data: (editor.js). Con la
            // dirección del adjunto, la imagen saldría dos veces en el mensaje.
            $.each(imgs, function () {
                this.onload = null;
                this.removeAttribute('data-img-id');
            });
            ajustarAncho(ed, imgs[0]);
            subir(info.blob(), {
                nombre: nombreImagen(info),
                enLinea: true,
                alTerminar: function (id) {
                    ok(urlAdjunto(id));
                    marcarLuego();
                },
                alFallar: function (mensaje, tipo) {
                    fallo(marca(mensaje, tipo), { remove: true });
                },
            });
        };
    }

    // Mete imágenes en el texto, donde está el cursor, por el mismo camino que
    // una imagen pegada: TinyMCE la muestra al momento y la sube.
    function insertarImagenes(ed, archivos) {
        var cache = ed.editorUpload && ed.editorUpload.blobCache,
            resto = [];

        $.each(archivos, function () {
            var archivo = this,
                motivo = !EN_LINEA.test(archivo.type) ? 'tipo' : motivoRechazo(archivo.size, archivo.type),
                lector;

            if (motivo === 'tipo') {
                resto.push(archivo);

                return;
            }
            if (motivo || !cache) {
                avisoEditor(ed, texto('error_nombre', { nombre: archivo.name, motivo: motivo || texto('error_servidor') }));

                return;
            }

            lector = new FileReader();
            lector.onload = function () {
                var info = cache.create({
                    id: 'mwad' + Date.now() + (++contador),
                    name: archivo.name.replace(/\.[^.]+$/, ''),
                    filename: archivo.name,
                    blob: archivo,
                    base64: String(lector.result).split(',')[1],
                });

                cache.add(info);
                ed.focus();
                ed.insertContent(ed.dom.createHTML('img', { src: info.blobUri(), alt: info.name() }));
                ed.uploadImages();
            };
            lector.readAsDataURL(archivo);
        });

        return resto;
    }

    function elegirImagenes(ed) {
        if (!selectorImagenes) {
            selectorImagenes = $('<input type="file" multiple hidden tabindex="-1" aria-hidden="true">')
                .attr('accept', ACEPTA_EN_LINEA)
                .appendTo(document.body);
        }

        selectorImagenes.off('change').on('change', function () {
            var archivos = Array.prototype.slice.call(this.files || []),
                resto;

            this.value = '';
            // Si se elige otro tipo de archivo («Todos los archivos»), se
            // adjunta, como al soltarlo en «Insertar en el texto».
            resto = insertarImagenes(ed, archivos);
            if (resto.length) {
                adjuntar(resto);
                avisoEditor(ed, texto('resto_adjuntado'), 'info');
            }
        });
        selectorImagenes[0].click();
    }

    function prepararEditor(ed) {
        // «Insertar imagen»: abre el selector de imágenes; la dirección web
        // (el diálogo de TinyMCE) queda en el desplegable.
        ed.ui.registry.addSplitButton('mwimagen', {
            icon: 'image',
            tooltip: texto('insertar_imagen'),
            onAction: function () {
                elegirImagenes(ed);
            },
            onItemAction: function (api, valor) {
                if (valor === 'web') {
                    ed.execCommand('mceImage');
                } else {
                    elegirImagenes(ed);
                }
            },
            fetch: function (responder) {
                responder([
                    { type: 'choiceitem', text: texto('desde_ordenador'), value: 'archivo' },
                    { type: 'choiceitem', text: texto('desde_web'), value: 'web' },
                ]);
            },
        });

        // TinyMCE abre el aviso de una subida fallida una vez por cada
        // llamada a uploadImages que esperaba esa imagen: con el mismo texto y
        // sin tiempo de cierre, reutiliza el aviso abierto en vez de abrir
        // otro igual. Queda hasta que se cierra con su botón.
        ed.on('BeforeOpenNotification', function (e) {
            var n = e.notification,
                m = n && typeof n.text === 'string' && new RegExp(MARCA + '(\\d+)' + MARCA).exec(n.text),
                aviso = m && avisos[m[1]];

            if (aviso) {
                n.text = aviso.texto;
                n.type = aviso.tipo;
                delete n.timeout;
                if (!aviso.borrar) {
                    aviso.borrar = setTimeout(function () {
                        delete avisos[m[1]];
                    }, 60000);
                }
            }
        });

        // Pegar archivos que no son imágenes del texto (un PDF copiado en el
        // explorador de archivos, una foto HEIC): se adjuntan. Las imágenes
        // las pega TinyMCE.
        ed.on('paste', function (e) {
            var datos = e.clipboardData,
                archivos = datos && !esTexto(datos) ? archivosDe(datos) : [],
                otros = $.grep(archivos, function (a) {
                    return !EN_LINEA.test(a.type);
                });

            // Las imágenes que va a leer el complemento de pegar (ver
            // images_dataimg_filter).
            pegado = { quedan: archivos.length - otros.length, hasta: Date.now() + 15000 };

            if (!otros.length) {
                return;
            }
            adjuntar(otros, true);
            if (otros.length === archivos.length) {
                e.preventDefault();
                e.stopImmediatePropagation();

                return false;
            }
        });

        ed.on('init', function () {
            var doc = ed.getDoc();

            // Arrastrar sobre el texto también muestra la zona para soltar.
            doc.addEventListener('dragenter', alEntrar);
            doc.addEventListener('dragover', alEntrar);
            marcarEnLinea();
        });
        ed.on('change SetContent undo redo', marcarLuego);
        ed.on('keyup', function (e) {
            if (e.keyCode === 8 || e.keyCode === 46) {
                marcarLuego();
            }
        });
    }

    // editor-init: se registra después que el de Elastic (que cambia la barra
    // en pantallas táctiles y define setup_callback), para tocar la versión
    // final de la configuración.
    function alCrearEditor(o) {
        var conf = o.config,
            previo = conf.setup_callback;

        if (rcmail.env.action !== 'compose' || o.id !== 'composebody') {
            return;
        }

        if (!foco.registrado) {
            foco.registrado = true;
            $('#compose-content > form').on('scroll', devolverFoco);
        }

        conf.automatic_uploads = true;
        conf.images_upload_handler = null;
        conf.images_file_types = EXTENSIONES_EN_LINEA;
        // Solo se suben las imágenes pegadas como archivo y las insertadas.
        // Las que ya vienen como data: (la de una firma, las de un texto
        // pegado de una página) siguen como en Roundcube: se convierten en
        // partes del mensaje al enviar, y la firma puede cambiarse sin dejar
        // un adjunto suelto. El complemento de pegar de TinyMCE consulta este
        // filtro con una imagen suelta, sin insertar, por cada archivo pegado.
        conf.images_dataimg_filter = function (img) {
            if (!img.isConnected && pegado.quedan > 0 && Date.now() < pegado.hasta) {
                pegado.quedan--;

                return true;
            }

            return false;
        };
        // Mientras se escribe, una imagen ancha cabe en el editor (en el móvil,
        // sin desplazamiento lateral). No cambia el mensaje.
        conf.content_style = (conf.content_style ? conf.content_style + ' ' : '')
            + 'img { max-width: 100%; height: auto; }';
        conf.toolbar = String(conf.toolbar || '').replace(/(^|\s)image(?=\s|$)/, '$1');
        // A la vista, junto al formato del texto (en escritorio, «image» queda
        // dentro del «Más» de la barra).
        if (/(^|\s)underline(\s|$)/.test(conf.toolbar)) {
            conf.toolbar = conf.toolbar.replace(/(^|\s)underline(?=\s|$)/, '$1underline | mwimagen');
        } else if (/(^|\s)link(\s|$)/.test(conf.toolbar)) {
            conf.toolbar = conf.toolbar.replace(/(^|\s)link(?=\s|$)/, '$1link mwimagen');
        } else {
            conf.toolbar += ' | mwimagen';
        }
        conf.toolbar = conf.toolbar.replace(/\|\s*\|/g, '|');

        conf.setup_callback = function (ed) {
            if (previo) {
                previo(ed);
            }
            ed.settings.images_upload_handler = subidaDelEditor(ed);
            prepararEditor(ed);
        };
    }

    /* ------------------------------ Arrastrar ------------------------------- */

    function prepararZona() {
        var limite = limiteArchivo();

        zona = $('<div id="mw-adj-soltar" class="mw-adj-soltar" aria-hidden="true">')
            .append($('<div class="mw-adj-zonas">').append(
                $('<div class="mw-adj-zona mw-adj-zona-adjuntar" data-destino="adjuntar">').append(
                    '<span class="mw-adj-zona-icono"></span>',
                    $('<strong>').text(texto('soltar')),
                    $('<span>').text(texto('soltar_detalle', { limite: limite ? tamanoLegible(limite, true) : '' }))
                ),
                $('<div class="mw-adj-zona mw-adj-zona-texto" data-destino="texto">').append(
                    '<span class="mw-adj-zona-icono"></span>',
                    $('<strong>').text(texto('soltar_texto')),
                    $('<span>').text(texto('soltar_texto_detalle'))
                )
            ))
            .appendTo(document.body);

        zona[0].addEventListener('dragenter', alPasar);
        zona[0].addEventListener('dragover', alPasar);
        zona[0].addEventListener('drop', alSoltar);

        // Fuera de la zona, soltar un archivo nunca debe abrirlo en la
        // pestaña (se perdería el mensaje).
        document.addEventListener('dragenter', alEntrar);
        document.addEventListener('dragover', alEntrar);
        document.addEventListener('drop', function (e) {
            if (llevaArchivos(e) && !zona[0].contains(e.target)) {
                e.preventDefault();
                ocultarZona();
            }
        });
    }

    // ¿Puede ir en el texto algo de lo que se arrastra? Si el navegador no dice
    // el tipo, se ofrece y se decide al soltar.
    function hayImagenes(evento) {
        var items = evento.dataTransfer && evento.dataTransfer.items,
            hay = !items || !items.length;

        $.each(items || [], function () {
            if (this.kind === 'file' && (!this.type || EN_LINEA.test(this.type))) {
                hay = true;
            }
        });

        return hay;
    }

    function alEntrar(e) {
        if (!llevaArchivos(e)) {
            return;
        }
        e.preventDefault();
        if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'none';
        }
        if (!arrastre.visible) {
            zona.toggleClass('mw-adj-con-texto', !!editorHtml() && hayImagenes(e));
            zona.addClass('mw-adj-visible');
            arrastre.visible = true;
            arrastre.reloj = setInterval(function () {
                // Ya no llega «dragover»: el arrastre salió de la ventana o se
                // canceló con Escape.
                if (Date.now() - arrastre.ultimo > 350) {
                    ocultarZona();
                }
            }, 150);
        }
        arrastre.ultimo = Date.now();
    }

    function alPasar(e) {
        var destino = $(e.target).closest('.mw-adj-zona');

        if (!llevaArchivos(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        arrastre.ultimo = Date.now();
        e.dataTransfer.dropEffect = destino.length ? 'copy' : 'none';
        zona.find('.mw-adj-zona').each(function () {
            $(this).toggleClass('mw-adj-encima', this === destino[0]);
        });
    }

    function ocultarZona() {
        clearInterval(arrastre.reloj);
        arrastre.visible = false;
        if (zona) {
            zona.removeClass('mw-adj-visible').find('.mw-adj-zona').removeClass('mw-adj-encima');
        }
    }

    function alSoltar(e) {
        var datos = e.dataTransfer,
            destino = $(e.target).closest('.mw-adj-zona').data('destino'),
            archivos = [],
            carpetas = [],
            ed;

        e.preventDefault();
        e.stopPropagation();
        ocultarZona();
        if (!destino) {
            return;
        }

        // Las carpetas llegan como un archivo que no se puede leer.
        $.each(datos.items || [], function () {
            var entrada = this.kind === 'file' && this.webkitGetAsEntry && this.webkitGetAsEntry(),
                archivo = this.kind === 'file' && this.getAsFile();

            if (entrada && entrada.isDirectory) {
                carpetas.push(entrada.name);
            } else if (archivo) {
                archivos.push(archivo);
            }
        });
        if (!datos.items || !datos.items.length) {
            archivos = archivosDe(datos);
        }

        $.each(carpetas, function () {
            var subida = { id: 'carpeta' + (++contador), nombre: String(this), tamano: 0, tipo: '' };

            subida.chip = fichaSubida(subida).appendTo(lista);
            fallar(subida, texto('error_carpeta'), false);
        });

        if (destino === 'texto' && (ed = editorHtml())) {
            archivos = insertarImagenes(ed, archivos);
            if (archivos.length) {
                avisoEditor(ed, texto('resto_adjuntado'), 'info');
            }
        }
        adjuntar(archivos);
    }

    /* ------------------------------ Arranque -------------------------------- */

    // Elastic pone el foco en el asunto cuando la redacción vuelve arriba del
    // todo con la barra del editor flotando (su arreglo del #8046). Si el
    // foco estaba en una ficha (se llega a ellas con el tabulador o al
    // quitar otra), vuelve a la ficha: si no, Intro actuaría en el asunto.
    // El primer manejador va antes que el de Elastic (se registra al cargar
    // la página) y el segundo después (al crear el editor, ver alCrearEditor).
    var foco = { previo: null, robado: null, enDesplazamiento: false, registrado: false };

    function vigilarFoco() {
        document.addEventListener('focusin', function (e) {
            if (foco.enDesplazamiento && e.target.id === 'compose-subject'
                && foco.previo && region && region[0].contains(foco.previo)
            ) {
                foco.robado = foco.previo;
            }
            foco.previo = e.target;
        }, true);
        $('#compose-content > form').on('scroll', function () {
            foco.enDesplazamiento = true;
        });
    }

    function devolverFoco() {
        var robado = foco.robado;

        foco.enDesplazamiento = false;
        foco.robado = null;
        if (robado && robado.isConnected && document.activeElement && document.activeElement.id === 'compose-subject') {
            robado.focus({ preventScroll: true });
        }
    }

    // Los avisos del editor se colocan al abrirse: si la lista crece o mengua
    // encima del editor, se quedarían tapando las fichas. TinyMCE los vuelve
    // a colocar con ResizeEditor.
    function recolocarAvisos() {
        var ed = rcmail.editor && rcmail.editor.editor;

        if (ed && ed.initialized && ed.notificationManager && ed.notificationManager.getNotifications().length) {
            ed.fire('ResizeEditor');
        }
    }

    // La lista de adjuntos pasa de la columna de opciones (que en el móvil y
    // la tableta está escondida) a encima del texto, a la vista siempre.
    function prepararLista() {
        // Antes de rcmail.init(), gui_objects guarda el id, no el elemento.
        var objeto = rcmail.gui_objects.attachmentlist || 'attachment-list';

        lista = typeof objeto === 'string' ? $(document.getElementById(objeto)) : $(objeto);
        if (!lista.length || !$('#composebodycontainer').length) {
            return false;
        }

        region = $('<div id="mw-adjuntos" class="mw-adjuntos" role="region" aria-labelledby="mw-adjuntos-titulo">')
            .append($('<h2 id="mw-adjuntos-titulo" class="voice">').text(texto('adjuntos')))
            .insertBefore('#composebodycontainer')
            .append(lista.attr('data-tabindex', ORDEN));
        anuncio = $('<div class="voice" role="status" aria-live="polite">').appendTo(document.body);

        var vacia = function () {
            region.toggleClass('mw-adj-vacia', !lista.children().length);
        };

        new MutationObserver(function (cambios) {
            vacia();
            recolocarAvisos();
            // Un adjunto quitado con «Quitar» (a.delete): Roundcube lo saca
            // de la lista cuando el servidor responde.
            $.each(cambios, function () {
                $.each(this.removedNodes, function () {
                    var q = this.id && quitando[this.id];

                    if (q && !document.getElementById(this.id)) {
                        delete quitando[this.id];
                        delete tamanos[this.id];
                        anunciar(texto('aviso_quitado', { nombre: q.nombre }));
                        if (q.foco && (!document.activeElement || document.activeElement === document.body)) {
                            q.foco.trigger('focus');
                        }
                    }
                });
            });
        }).observe(lista[0], { childList: true });
        vacia();

        return true;
    }

    // El botón «Adjuntar» del complemento ocupa el sitio del clip de Elastic,
    // que en el móvil no se ve.
    function prepararBoton() {
        var nuevo = $('a.mw-adj-adjuntar').first(),
            viejo = $('#toolbar-menu a.attach, #messagetoolbar a.attach').not('.mw-adj-adjuntar').first(),
            sitio;

        if (!nuevo.length || !viejo.length) {
            return;
        }
        sitio = viejo.parent('li').length ? viejo.parent('li') : viejo;
        (nuevo.parent('li').length ? nuevo.parent('li') : nuevo).insertBefore(sitio);
        sitio.remove();
    }

    $(function () {
        if (rcmail.env.action !== 'compose' || !prepararLista()) {
            return;
        }

        $.each((config().adjuntos) || {}, function (id, datos) {
            tamanos[id] = { tamano: Number(datos.tamano) || 0, tipo: String(datos.tipo || '') };
        });

        prepararBoton();
        prepararZona();
        vigilarFoco();

        rcmail.addEventListener('editor-init', alCrearEditor);

        // Los adjuntos de Roundcube (los que ya tiene la redacción y los que
        // llegan después) en forma de ficha.
        rcmail.addEventListener('fileappended', function (e) {
            var subida = e.id && subidas[e.id];

            if (subida && e.attachment && e.attachment.complete) {
                terminar(subida, e.name, e.item);
            }
            decorar(e.item, e.name, e.attachment);
            marcarLuego();
        });

        // Elegir archivos con el selector de Roundcube (su botón de la
        // columna de opciones, el clip): uno a uno, cada uno con su ficha.
        rcmail.addEventListener('beforesend-attachment', function (formulario) {
            var archivos = [];

            $('input[type="file"]', formulario).each(function () {
                $.each(this.files || [], function () {
                    archivos.push(this);
                });
            });
            if (!archivos.length) {
                return;
            }
            adjuntar(archivos);

            return false;
        });

        // «Quitar» un adjunto: si es una imagen del texto, sale también del
        // texto (si no, quedaría un hueco roto en el mensaje).
        rcmail.addEventListener('beforeremove-attachment', function (id) {
            var li = $(document.getElementById(id)),
                ed = editorHtml(),
                siguiente = null;

            if (li.find(':focus').length) {
                siguiente = li.next('li').find('a.delete, button').first();
                if (!siguiente.length) {
                    siguiente = li.prev('li').find('a.delete, button').last();
                }
                if (!siguiente.length) {
                    siguiente = $('a.mw-adj-adjuntar:visible').first();
                }
            }
            quitando[id] = { nombre: li.find('.attachment-name').first().text(), foco: siguiente };
            li.addClass('mw-adj-quitando');

            if (ed) {
                var quitadas = $('img', ed.getBody()).filter(function () {
                    return new RegExp('[?&](?:amp;)?_file=' + id + '$').test(this.getAttribute('src') || '');
                });

                if (quitadas.length) {
                    ed.undoManager.transact(function () {
                        quitadas.each(function () {
                            ed.dom.remove(this);
                        });
                    });
                    ed.nodeChanged();
                }
            }
        });

        rcmail.addEventListener('aftertoggle-editor', marcarLuego);

        // Pegar archivos en el texto plano, o con el foco fuera de un campo:
        // se adjuntan.
        document.addEventListener('paste', function (e) {
            var objetivo = e.target,
                datos = e.clipboardData,
                archivos;

            if (!datos || esTexto(datos)) {
                return;
            }
            archivos = archivosDe(datos);
            if (!archivos.length) {
                return;
            }
            if (!(objetivo && objetivo.id === 'composebody')
                && $(objetivo).is('input, textarea, select, [contenteditable], [contenteditable] *')
            ) {
                return;
            }
            e.preventDefault();
            adjuntar(archivos, true);
        });

        rcmail.addEventListener('init', function () {
            // Con Elastic ya preparado: ficha para los adjuntos que trae la
            // redacción (borrador, reenvío).
            lista.children('li').each(function () {
                decorar(this, this.id, rcmail.env.attachments[this.id]);
            });
            marcarEnLinea();

            rcmail.register_command('mailway-adjuntar', function () {
                rcmail.upload_input('uploadform');
            }, true);
            if (rcmail.env.compose_commands) {
                rcmail.env.compose_commands.push('mailway-adjuntar');
            }
        });
    });
})();
