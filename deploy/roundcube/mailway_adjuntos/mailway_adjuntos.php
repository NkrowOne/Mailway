<?php

/**
 * Adjuntar archivos e imágenes al redactar, como en un cliente de correo
 * actual (Roundcube 1.7, Elastic).
 *
 * Solo se carga en la redacción. Lo hace todo en el navegador
 * (mailway_adjuntos.js) con la maquinaria de Roundcube: los archivos suben
 * por la acción «upload» de la redacción y las imágenes del texto por el
 * gestor de subidas de TinyMCE hacia esa misma acción, así que los adjuntos,
 * las imágenes del texto (que salen como partes «cid:»), los borradores y el
 * reenvío siguen funcionando igual. Aquí solo se añade lo que el navegador
 * no puede saber por sí mismo:
 *
 * - el botón «Adjuntar» de la barra, visible también en el móvil (Elastic lo
 *   copia a la barra inferior, junto a «Guardar» y «Enviar»);
 * - los textos, el tamaño máximo del mensaje (max_message_size) y lo que ya
 *   ocupan los adjuntos de la redacción (un borrador reabierto, un reenvío),
 *   para avisar antes de subir un archivo que no cabe.
 *
 * Sin JavaScript, o si algo falla, la redacción queda como en Elastic.
 */
class mailway_adjuntos extends rcube_plugin
{
    /** Solo en el correo; las peticiones AJAX (la subida misma) no lo necesitan. */
    public $task = 'mail';

    public $noajax = true;

    /** Comando del botón «Adjuntar» (lo registra mailway_adjuntos.js). */
    public const COMANDO = 'mailway-adjuntar';

    public function init()
    {
        $rcmail = rcmail::get_instance();

        // El JavaScript cuenta con el marcado de la redacción de Elastic.
        if ($rcmail->action !== 'compose' || $rcmail->config->get('skin') !== 'elastic'
            || !($rcmail->output instanceof rcmail_output_html)
        ) {
            return;
        }

        $this->add_texts('localization/', true);
        $this->include_stylesheet('mailway_adjuntos.css');
        $this->include_script('mailway_adjuntos.js');

        // Elastic esconde su clip en el móvil y deja adjuntar solo desde
        // «Opciones y ficheros adjuntos». Este va en todas las pantallas y,
        // con data-content-button, también en la barra inferior del móvil.
        // El JavaScript lo pone en el lugar del clip de Elastic.
        $this->add_button([
            'type' => 'link',
            'command' => self::COMANDO,
            'class' => 'attach mw-adj-adjuntar disabled',
            'classact' => 'attach mw-adj-adjuntar',
            'label' => 'mailway_adjuntos.adjuntar',
            'title' => 'mailway_adjuntos.adjuntar_archivos',
            'innerclass' => 'inner',
            'tabindex' => '2',
            'data-content-button' => 'true',
        ], 'toolbar');

        $this->add_hook('template_object_composeattachmentlist', [$this, 'lista_adjuntos']);
    }

    /**
     * Junto a la lista de adjuntos: el límite del mensaje y lo que ocupan los
     * adjuntos que ya tiene la redacción. Roundcube rechaza un archivo si,
     * sumado a ellos, el mensaje pasa de max_message_size
     * (attachment_upload.php); con estos datos el navegador lo avisa sin
     * subirlo.
     *
     * @param array $args Atributos del objeto de la plantilla y su contenido
     *
     * @return array
     */
    public function lista_adjuntos($args)
    {
        $rcmail = rcmail::get_instance();
        $redaccion = (string) $rcmail->output->get_env('compose_id');
        $adjuntos = [];

        if ($redaccion !== '') {
            foreach ($rcmail->list_uploaded_files($redaccion) as $archivo) {
                if (!empty($archivo['id'])) {
                    $adjuntos['rcmfile' . $archivo['id']] = [
                        'tamano' => (int) ($archivo['size'] ?? 0),
                        'tipo' => (string) ($archivo['mimetype'] ?? ''),
                    ];
                }
            }
        }

        $rcmail->output->set_env('mailway_adjuntos', [
            'mensaje' => (int) parse_bytes((string) $rcmail->config->get('max_message_size')),
            'adjuntos' => (object) $adjuntos,
        ]);

        return $args;
    }
}
