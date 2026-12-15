<?php

/*
 * mailway_spam: la carpeta Spam del webmail, clara y sin riesgos.
 *
 * - Nombres en español: la carpeta del motor («Junk Mail») se llama «Spam»
 *   (Roundcube la llamaba «SPAM») y los botones de markasjunk dicen «Marcar
 *   como spam» y «No es spam». El botón de marcar usa el mismo texto que la
 *   carpeta («junk»): vale «Marcar como spam» mientras markasjunk pinta sus
 *   botones (al iniciarse) y «Spam» desde startup, antes de pintar la página.
 *   markasjunk mueve el mensaje en los dos sentidos (mailway.php) y el motor
 *   aprende de ese movimiento: Stalwart guarda una muestra por cada mensaje
 *   que entra en su carpeta de correo no deseado o sale de ella (comprobado
 *   con 0.16.27 y en el código de 0.15.5).
 * - Aviso al abrir un mensaje que está en Spam o que el filtro marcó como
 *   spam (X-Spam-Status: Yes, sin «No es spam» después): que no abra enlaces
 *   ni adjuntos, con la dirección completa del remitente. En esos mensajes
 *   las imágenes remotas nunca se cargan (ni con «Permitir», ni con
 *   «_safe=1» en la dirección, ni con la preferencia de cargarlas siempre o
 *   de los contactos) y no se ofrece cargarlas. Roundcube no pide
 *   X-Spam-Status al IMAP: se añade a las cabeceras que pide (imap_init).
 * - En la lista de Spam, una nota con el borrado automático («se eliminan a
 *   los 30 días», lo que el motor aplica: engine/antispam.ts) y «Vaciar
 *   Spam», que usa el vaciado de carpeta de Roundcube (pide confirmación).
 *
 * Va delante de markasjunk en ROUNDCUBEMAIL_PLUGINS: markasjunk pinta sus
 * botones al iniciarse con los textos que ya haya, y los suyos no sustituyen a
 * los de aquí. Solo en español; en otro idioma quedan los de Roundcube.
 */
class mailway_spam extends rcube_plugin
{
    public $task = 'mail|settings';

    /** Textos de Roundcube y de markasjunk que se sustituyen (solo en español). */
    private const TEXTOS_ES = [
        'junk' => 'Spam',
        'purgefolderconfirm' => '¿Seguro que quieres eliminar todos los mensajes de esta carpeta? No se pueden recuperar.',
        'folderpurged' => 'Carpeta vaciada.',
        'markasjunk.buttonjunk' => 'Marcar como spam',
        'markasjunk.markasjunk' => 'Marcar como spam',
        'markasjunk.asjunk' => 'Como spam',
        'markasjunk.buttonnotjunk' => 'No es spam',
        'markasjunk.asnotjunk' => 'Como no spam',
        'markasjunk.markasnotjunk' => 'Marcar como no spam',
        'markasjunk.notjunk' => 'No es spam',
        'markasjunk.reportedasjunk' => 'Movido a Spam.',
        'markasjunk.reportedasnotjunk' => 'Movido a la bandeja de entrada.',
    ];

    /** Botón de markasjunk para marcar como spam (su texto es el de la carpeta, «junk»). */
    private const BOTON_SPAM_ES = 'Marcar como spam';

    /** Mensaje mostrado y por qué es spam ('carpeta' o 'filtro'); null si no lo es. */
    private ?string $motivo = null;

    public function init()
    {
        $rcmail = rcmail::get_instance();
        $this->textos($rcmail);
        $this->add_texts('localization/');

        $this->add_hook('startup', [$this, 'startup']);
        $this->add_hook('imap_init', [$this, 'imap_init']);
        $this->add_hook('message_load', [$this, 'message_load']);
        $this->add_hook('message_objects', [$this, 'message_objects']);

        if ($rcmail->task === 'mail' && $rcmail->output instanceof rcmail_output_html) {
            $this->include_stylesheet('mailway_spam.css');
            if ($rcmail->action === '') {
                $this->include_script('mailway_spam.js');
                $this->add_label('nota', 'vaciar');
                $rcmail->output->set_env('mailway_spam', [
                    'carpeta' => (string) $rcmail->config->get('junk_mbox', ''),
                    'dias' => max(0, (int) $rcmail->config->get('mailway_spam_dias', 30)),
                ]);
            }
        }
    }

    /** Ya pintados los botones de markasjunk: la carpeta se llama «Spam». */
    public function startup($args)
    {
        if ($this->enEspanol()) {
            rcmail::get_instance()->load_language(null, [], ['junk' => self::TEXTOS_ES['junk']]);
        }

        return $args;
    }

    /** La cabecera con la que el motor marca el spam, también en las cabeceras que se piden. */
    public function imap_init($args)
    {
        $args['fetch_headers'] = trim(($args['fetch_headers'] ?? '') . ' X-Spam-Status');

        return $args;
    }

    /**
     * Al cargar un mensaje de spam: sin imágenes remotas. set_safe(false)
     * anula «Permitir» (guardado en la sesión), sin «_safe» en la petición y
     * con show_images a 0 en esta petición, check_safe no las vuelve a
     * permitir por la preferencia («siempre» o «de mis contactos»).
     */
    public function message_load($args)
    {
        $mensaje = $args['object'] ?? null;
        if ($mensaje instanceof rcube_message) {
            $rcmail = rcmail::get_instance();
            $this->motivo = self::motivo($mensaje, (string) $rcmail->config->get('junk_mbox', ''));
            if ($this->motivo !== null) {
                $mensaje->set_safe(false);
                unset($_GET['_safe']);
                $rcmail->config->set('show_images', 0);
            }
        }

        return $args;
    }

    /** Aviso encima del mensaje, en lugar del de «Permitir» las imágenes remotas. */
    public function message_objects($args)
    {
        $mensaje = $args['message'] ?? null;
        if ($this->motivo === null || !$mensaje instanceof rcube_message) {
            return $args;
        }
        $contenido = array_values(array_filter(
            (array) $args['content'],
            static fn ($html): bool => !str_contains((string) $html, 'remote-objects-message'),
        ));
        // Un solo elemento junto al icono del aviso: la dirección va debajo
        // del texto, no en otra columna.
        $texto = html::span('mailway-spam-texto', rcube::Q($this->gettext($this->motivo === 'carpeta' ? 'avisocarpeta' : 'avisofiltro')));
        $direccion = (string) ($mensaje->sender['mailto'] ?? '');
        if ($direccion !== '') {
            $texto .= ' ' . html::span(
                'mailway-spam-remitente',
                rcube::Q($this->gettext(['name' => 'remitente', 'vars' => ['direccion' => rcube_utils::idn_to_utf8($direccion)]]))
            );
        }
        array_unshift($contenido, html::div(
            ['id' => 'mailway-spam-aviso', 'class' => 'warning', 'role' => 'alert'],
            html::span('mailway-spam-contenido', $texto)
        ));
        $args['content'] = $contenido;

        return $args;
    }

    /**
     * ¿Por qué es spam? 'carpeta' si está en la de correo no deseado;
     * 'filtro' si el motor lo marcó (X-Spam-Status: Yes en cualquiera de sus
     * cabeceras) y nadie ha dicho después que no lo es; null si no lo es.
     */
    public static function motivo(rcube_message $mensaje, string $carpetaSpam): ?string
    {
        if ($carpetaSpam !== '' && (string) $mensaje->folder === $carpetaSpam) {
            return 'carpeta';
        }
        $cabeceras = $mensaje->headers;
        if (!$cabeceras instanceof rcube_message_header) {
            return null;
        }
        $marcas = array_change_key_case((array) $cabeceras->flags, \CASE_UPPER);
        // «No es spam»: $NotJunk (sin «$» en Roundcube) o la marca de markasjunk.
        if (!empty($marcas['NOTJUNK']) || !empty($marcas['NONJUNK'])) {
            return null;
        }
        foreach ((array) $cabeceras->get('x-spam-status', false) as $valor) {
            if (preg_match('/^\s*yes\b/i', (string) $valor)) {
                return 'filtro';
            }
        }

        return null;
    }

    /** Nombres en español de los botones (también el de markasjunk) y de los avisos. */
    private function textos(rcmail $rcmail): void
    {
        if ($this->enEspanol()) {
            $rcmail->load_language(null, [], ['junk' => self::BOTON_SPAM_ES] + self::TEXTOS_ES);
        }
    }

    private function enEspanol(): bool
    {
        $idioma = (string) ($_SESSION['language'] ?? rcmail::get_instance()->config->get('language', ''));

        return str_starts_with($idioma, 'es');
    }
}
