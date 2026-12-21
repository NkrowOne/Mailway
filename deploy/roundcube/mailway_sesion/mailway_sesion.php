<?php

/**
 * Sesión del webmail cuando la contraseña del buzón cambia por fuera.
 *
 * Roundcube guarda la contraseña en la sesión y vuelve a entrar en IMAP en
 * cada petición. Si mientras tanto la contraseña cambia (el titular la
 * restablece en el panel, la administración «reinicia la configuración»…),
 * cada refresco falla con un error de conexión confuso y el usuario no
 * vuelve a la pantalla de acceso. Este complemento detecta ese caso concreto
 * (IMAP rechaza las credenciales con una sesión ya iniciada), cierra la sesión
 * y lleva al acceso con un aviso claro, igual que Roundcube hace con una
 * sesión caducada, también en las peticiones AJAX.
 *
 * No depende del panel. No cambia el acceso normal: un intento fallido en la
 * pantalla de acceso sigue mostrando el mensaje de siempre. Y un fallo de red
 * o de TLS (IMAP caído) no cierra la sesión: no es un problema de credenciales
 * y basta con reintentar.
 *
 * «Recordarme durante 7 días». Sin marcarla, la sesión es la de siempre: se
 * cierra tras 30 minutos sin actividad (session_lifetime de mailway.php) y sus
 * cookies mueren al cerrar el navegador. Marcada (casilla de la pantalla de
 * acceso, sin marcar por defecto: un equipo compartido no debe quedarse con
 * el correo abierto), la sesión dura 7 días desde el acceso, también con el
 * navegador cerrado, y entonces se cierra con un aviso. Son 7 días fijos, no
 * 7 días sin usarla: una vez por semana se vuelve a escribir la contraseña.
 * Lo demás no cambia: salir la cierra, y una contraseña cambiada o un buzón
 * suspendido la cierran en la siguiente petición (lo de arriba).
 *
 * Cómo, sin tocar Roundcube: rcube_session usa una sola duración para tres
 * cosas, y las tres tienen que ser de 7 días en una sesión recordada:
 * - la caducidad de la fila de la sesión en la base (expires_at), que se
 *   renueva al usarla;
 * - las franjas de la cookie de autenticación (roundcube_sessauth): vale la
 *   franja actual y las dos anteriores, de media duración cada una; con 30
 *   minutos, un navegador que vuelve al día siguiente ya no pasaría;
 * - y, por eso, tiene que ser la misma al dar la cookie (al acceder) que al
 *   comprobarla (en cada petición).
 * Así que en cada petición de una sesión recordada, antes de que index.php
 * compruebe la cookie (gancho startup), se le da a la sesión la duración de 7
 * días; al acceder, se da y se vuelve a enviar la cookie con la franja nueva.
 * Las dos cookies (la de la sesión y la de autenticación) se envían con la
 * fecha de caducidad de la sesión para que sobrevivan al navegador, y se
 * vuelven a enviar en cada petición (gancho ready): Roundcube renueva la de
 * autenticación al cambiar de franja y la manda sin fecha.
 */
class mailway_sesion extends rcube_plugin
{
    /** Parámetro de la pantalla de acceso que pide mostrar el aviso. */
    private const AVISO = '_mwclave';

    /**
     * Códigos de respuesta (RFC 5530) con los que el servidor dice que estas
     * credenciales ya no valen. Otros, como UNAVAILABLE (fallo temporal del
     * servidor) o LIMIT, no deben echar a nadie.
     */
    private const CODIGOS_CREDENCIALES = ['AUTHENTICATIONFAILED', 'AUTHORIZATIONFAILED', 'EXPIRED'];

    /** Casilla «Recordarme» del formulario de acceso (y del enlace de la llave, ver mailway_llave). */
    public const CAMPO_RECORDAR = '_mwrecordar';

    /** id de la casilla: mailway_llave.js la lee para llevarla en el enlace de la llave. */
    public const ID_RECORDAR = 'mwrecordar';

    /** Clave de la sesión recordada: hasta cuándo dura (segundos Unix). */
    public const SESION_RECORDAR = 'mailway_recordar';

    /** Lo que dura una sesión con «Recordarme»: 7 días desde el acceso. */
    public const VIDA_RECORDAR = 7 * 86400;

    /** Parámetro de la pantalla de acceso que pide el aviso de sesión recordada que ha caducado. */
    private const AVISO_CADUCADA = '_mwcaducada';

    public function init()
    {
        $this->add_hook('storage_connect', [$this, 'storage_connect']);
        $this->add_hook('unauthenticated', [$this, 'unauthenticated']);
        $this->add_hook('login_after', [$this, 'login_after']);
        $this->add_hook('loginform_content', [$this, 'loginform_content']);
        $this->add_hook('startup', [$this, 'startup']);
        $this->add_hook('ready', [$this, 'ready']);
    }

    /**
     * Antes de cada intento de conexión IMAP.
     *
     * Roundcube no avisa a los complementos cuando la conexión falla, pero
     * vuelve a llamar a este hook si en el primer intento se pide «retry».
     * Se aprovecha eso: en el primer intento se pide un segundo turno, que
     * solo llega si la conexión ha fallado; en él se mira por qué y, si no son
     * las credenciales, se renuncia al reintento (retry = false) y la petición
     * sigue exactamente como sin el complemento.
     */
    public function storage_connect($args)
    {
        $rcmail = rcmail::get_instance();

        // Solo con una sesión ya iniciada. En el acceso (y al salir) se deja
        // todo como está.
        if (empty($_SESSION['user_id']) || in_array($rcmail->task, ['login', 'logout'], true)) {
            return $args;
        }

        $intento = (int) ($args['attempt'] ?? 1);

        if ($intento === 1) {
            $args['retry'] = true;

            return $args;
        }

        if ($intento === 2 && $this->credenciales_rechazadas($rcmail)) {
            $usuario = (string) ($_SESSION['username'] ?? '');
            rcube::raise_error([
                'code' => 401,
                'type' => 'imap',
                'message' => "mailway_sesion: IMAP rechaza la contraseña guardada de {$usuario}; se cierra la sesión",
            ], true, false);
            $this->cerrar_sesion($rcmail, 'clave_cambiada', self::AVISO);
        }

        $args['retry'] = false;

        return $args;
    }

    /** Pantalla de acceso: el aviso, si se llega desde un cierre por contraseña o por caducidad. */
    public function unauthenticated($args)
    {
        $etiqueta = null;
        if (rcube_utils::get_input_string(self::AVISO, rcube_utils::INPUT_GET) === '1') {
            $etiqueta = 'clave_cambiada';
        } elseif (rcube_utils::get_input_string(self::AVISO_CADUCADA, rcube_utils::INPUT_GET) === '1') {
            $etiqueta = 'recordar_caducada';
        }
        if ($etiqueta !== null) {
            $this->add_texts('localization/');
            rcmail::get_instance()->output->show_message($this->gettext($etiqueta), 'warning', null, true, -1);
        }

        return $args;
    }

    /**
     * Tras volver a entrar: la pantalla de acceso recuerda su dirección (con
     * el parámetro del aviso) para redirigir después; se quita para que no
     * quede en la dirección del correo.
     *
     * Y, si se marcó «Recordarme», la sesión nueva pasa a durar 7 días. La
     * entrada con llave no pasa por el formulario: la pide mailway_llave con
     * recordar(), en su propio login_after (va antes en la lista).
     */
    public function login_after($args)
    {
        unset($args[self::AVISO], $args[self::AVISO_CADUCADA]);

        if (rcube_utils::get_input_string(self::CAMPO_RECORDAR, rcube_utils::INPUT_POST) === '1') {
            self::recordar(time() + self::VIDA_RECORDAR);
        }

        return $args;
    }

    /**
     * Casilla «Recordarme durante 7 días» entre la contraseña y «Acceder», sin
     * marcar. Va con los botones y no en la tabla de los campos: Elastic
     * convierte cada fila de esa tabla en un campo de texto con icono (oculta
     * la etiqueta y le pone form-control), y la casilla quedaría invisible.
     * Los botones se pintan en orden, cada uno en su párrafo: se pone la
     * primera, delante de «Acceder» (y de «Usar llave de acceso»).
     */
    public function loginform_content($contenido)
    {
        $this->add_texts('localization/');
        $this->include_stylesheet('mailway_sesion.css');

        $casilla = html::span(
            ['class' => 'custom-control custom-checkbox'],
            html::tag('input', [
                'type' => 'checkbox',
                'name' => self::CAMPO_RECORDAR,
                'id' => self::ID_RECORDAR,
                'value' => '1',
                'class' => 'custom-control-input',
            ])
            . html::label(['for' => self::ID_RECORDAR, 'class' => 'custom-control-label'], html::quote($this->gettext('recordar')))
        );
        $contenido['buttons'] = ['mailway_recordar' => ['outterclass' => 'mailway-recordar', 'content' => $casilla]]
            + (array) ($contenido['buttons'] ?? []);

        return $contenido;
    }

    /**
     * Cada petición, antes de que index.php compruebe la cookie de
     * autenticación: una sesión recordada se comprueba con franjas de 7 días
     * (las mismas con las que se dio la cookie) y su fila se guarda con 7 días.
     * Si ya ha pasado su plazo, se cierra con su aviso (no vuelve). Salir sigue
     * su camino de siempre.
     *
     * En la tarea «login» no se toca: si es un acceso nuevo encima de una
     * sesión recordada, Roundcube purga la anterior y la nueva tiene que nacer
     * con la duración normal (con 7 días, su cookie llevaría una franja que la
     * siguiente petición, ya con 30 minutos, no reconocería). Si se vuelve a
     * marcar «Recordarme», login_after le da los 7 días.
     */
    public function startup($args)
    {
        $hasta = self::recordadaHasta();
        $tarea = (string) ($args['task'] ?? '');
        if ($hasta === null || $tarea === 'login') {
            return $args;
        }

        $rcmail = rcmail::get_instance();
        if (time() >= $hasta && $tarea !== 'logout') {
            $this->cerrar_sesion($rcmail, 'recordar_caducada', self::AVISO_CADUCADA);
        }
        $rcmail->session->set_lifetime(self::VIDA_RECORDAR);

        return $args;
    }

    /**
     * Ya comprobada la petición: las dos cookies de una sesión recordada, otra
     * vez con su fecha. Roundcube renueva la de autenticación al cambiar de
     * franja (en check_auth, antes de este gancho) y la envía sin fecha: sin
     * esto, se perdería al cerrar el navegador.
     */
    public function ready($args)
    {
        $hasta = self::recordadaHasta();
        if ($hasta !== null) {
            self::enviarCookies($hasta);
        }

        return $args;
    }

    /**
     * La sesión recién abierta dura hasta $hasta (segundos Unix; nunca más de
     * 7 días): se guarda en la sesión, se le da la duración de 7 días, se le
     * vuelve a dar la cookie de autenticación con la franja de esa duración (la
     * que Roundcube acaba de enviar es de la de 30 minutos y no pasaría en la
     * siguiente petición) y se envían las dos cookies con fecha.
     *
     * Solo con la sesión ya iniciada: lo llaman login_after de este
     * complemento y el de mailway_llave.
     */
    public static function recordar(int $hasta): void
    {
        $rcmail = rcmail::get_instance();
        if (empty($_SESSION['user_id']) || !$rcmail->session) {
            return;
        }
        $hasta = min($hasta, time() + self::VIDA_RECORDAR);
        if ($hasta <= time()) {
            return;
        }

        $_SESSION[self::SESION_RECORDAR] = $hasta;
        $rcmail->session->set_lifetime(self::VIDA_RECORDAR);
        $rcmail->session->set_auth_cookie();
        self::enviarCookies($hasta);
    }

    /** Hasta cuándo dura la sesión recordada (segundos Unix), o null si no lo es. */
    public static function recordadaHasta(): ?int
    {
        $hasta = $_SESSION[self::SESION_RECORDAR] ?? null;
        if (empty($_SESSION['user_id']) || !is_int($hasta) || $hasta <= 0) {
            return null;
        }

        return $hasta;
    }

    /**
     * Las cookies de la sesión y de autenticación con fecha de caducidad (las
     * de Roundcube no la llevan). Mismos atributos que las suyas
     * (rcube_utils::setcookie toma ruta, dominio, SameSite y Secure de la
     * sesión): así sustituyen a las de Roundcube y no conviven con ellas.
     */
    private static function enviarCookies(int $hasta): void
    {
        $rcmail = rcmail::get_instance();
        $sesion = session_name();
        $id = session_id();
        $auth = (string) ($rcmail->config->get('session_auth_name') ?: 'roundcube_sessauth');
        if ($sesion !== false && $sesion !== '' && $id !== false && $id !== '') {
            rcube_utils::setcookie($sesion, $id, $hasta);
        }
        $valor = $_COOKIE[$auth] ?? null;
        if (is_string($valor) && $valor !== '' && $valor !== '-del-') {
            rcube_utils::setcookie($auth, $valor, $hasta);
        }
    }

    /**
     * Cierto si el último intento falló porque IMAP no aceptó el usuario y la
     * contraseña: respuesta NO (no BAD ni BYE, que son de conexión, TLS o
     * servidor) sin código o con uno de credenciales. También cubre una
     * contraseña de sesión que ya no se puede descifrar («Empty password»).
     */
    private function credenciales_rechazadas(rcmail $rcmail): bool
    {
        $conexion = $rcmail->get_storage()->conn ?? null;

        if (!($conexion instanceof rcube_imap_generic) || $conexion->errornum !== rcube_imap_generic::ERROR_NO) {
            return false;
        }

        $codigo = strtoupper((string) $conexion->resultcode);

        return $codigo === '' || in_array($codigo, self::CODIGOS_CREDENCIALES, true);
    }

    /**
     * Cierra la sesión y lleva a la pantalla de acceso con el aviso $etiqueta
     * (lo pide el parámetro $parametro). Mismo camino que Roundcube con una
     * sesión caducada (index.php): en AJAX o en un marco se ordena al
     * navegador ir al acceso; en una página normal, redirección. No vuelve.
     */
    private function cerrar_sesion(rcmail $rcmail, string $etiqueta, string $parametro): never
    {
        $this->add_texts('localization/');
        $aviso = $this->gettext($etiqueta);

        $rcmail->kill_session();

        $acceso = ['_task' => 'login', $parametro => 1];
        if ($rcmail->output->ajax_call || $rcmail->output->get_env('framed')) {
            $rcmail->output->show_message($aviso, 'warning');
            $rcmail->output->command('session_error', $rcmail->url($acceso));
            $rcmail->output->send('iframe');
            exit;
        }

        $rcmail->output->redirect($acceso);
        exit; // redirect() ya termina; «never» lo deja claro.
    }
}
