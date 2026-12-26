<?php

/*
 * mailway_acceso: cada webmail de marca, solo para los buzones de su cliente.
 *
 * Un mismo Roundcube atiende la dirección general del webmail de la instancia
 * y los webmail de marca de los clientes (webmail.<dominio> y los demás
 * nombres propios de tipo «webmail»). Los clientes son empresas distintas: el
 * webmail de una no debe abrir el buzón de otra. La dirección general sigue
 * abierta a todos. Quién puede acceder por cada nombre lo decide el panel:
 *
 *   POST /api/webmail/acceso {host, user, webmail: "roundcube", ip} con X-Mailway-Token
 *   → 200 {"permitido": true|false}
 *
 * `webmail` dice al panel que pregunta Roundcube (la pasarela de Bulwark usa
 * la misma ruta sin él). Si el buzón es de un cliente que ya usa
 * Bulwark, el panel anota que vuelve a usar Roundcube y copiará después
 * a Bulwark lo que cree o cambie aquí (contactos, grupos, identidades y
 * firmas). No cambia la respuesta.
 *
 * - login_after: recién aceptada la contraseña (o la llave de acceso), se
 *   pregunta al panel por el nombre por el que se ha llegado y el usuario del
 *   motor de la sesión. Si no está permitido, la sesión se cierra y la
 *   pantalla de acceso lo explica.
 * - ready: las sesiones abiertas antes de desplegar esto (o abiertas por otro
 *   nombre, si el operador comparte la cookie entre nombres) se comprueban una
 *   vez, con la sesión ya validada por Roundcube (cookie de autenticación y
 *   token de la petición): una cookie de sesión falsa o caducada nunca llega a
 *   preguntar al panel. También en las peticiones AJAX y en los marcos.
 *
 * Por qué después de la contraseña y no antes (en authenticate): quien no la
 * conoce recibe exactamente el «error de inicio de sesión» de siempre, sin
 * preguntar al panel. Ni el mensaje ni el tiempo de respuesta le dicen qué
 * direcciones son buzones de otro cliente.
 *
 * Orden en ROUNDCUBEMAIL_PLUGINS: justo detrás de mailway_llave y mailway_multicuenta
 * y antes de mailway_cuentas (los compose lo hacen así y la prueba lo comprueba).
 * Roundcube ejecuta los ganchos en el orden de esa lista, y ninguno de los
 * complementos de la imagen que van delante registra login_after (password
 * solo lo hace con password_force_new_user, que mailway.php no activa):
 * - Detrás de mailway_llave: su login_after guarda en la sesión la contraseña
 *   temporal de una entrada con llave; así, al cerrar aquí la sesión, su
 *   session_destroy la retira en el panel en vez de dejarla viva hasta que
 *   caduque (12 horas como mucho). Y su unauthenticated (que borra su cookie de
 *   fin de sesión) va antes que el de aquí.
 * - Antes de mailway_cuentas, mailway_perfil y mailway_sesion: este
 *   login_after corta la petición (no vuelve), así que no se actualizan las
 *   identidades ni el nombre de quien no debe estar, ni se pide al panel su
 *   perfil (que marca el buzón como configurado).
 * rcmail::login ya se ha ejecutado al llegar aquí: el primer acceso de un buzón
 * a este Roundcube crea su fila de users (y user_create de mailway_perfil pide
 * su perfil), como cualquier acceso con la contraseña correcta.
 *
 * Fallo abierto, como mailway_cuentas: sin MAILWAY_PANEL_INTERNAL_URL o sin
 * MAILWAY_WEBMAIL_TOKEN no registra nada, y si el panel no responde (2 s como
 * mucho) o contesta otra cosa que 200 con un permitido booleano, se deja pasar
 * y se anota en el registro de errores de Roundcube (sin direcciones ni
 * secretos). El webmail nunca depende del panel para funcionar. Solo un
 * «permitido: false» explícito cierra la sesión.
 */
class mailway_acceso extends rcube_plugin
{
    /** Pantalla del acceso único (deploy/bulwark/nginx/acceso) en la dirección general. */
    private const ACCESO_UNICO = '/acceso';

    /** Parámetro con el que esa pantalla pide el token del formulario de acceso. */
    private const PARAM_TOKEN = '_mwtoken';

    /** Avisos de los demás complementos y el que enseña esa pantalla (lista cerrada). */
    private const AVISOS_UNICO = ['_mwllave' => 'llave', '_mwclave' => 'clave', '_mwcaducada' => 'caducada'];

    /** Parámetro de la pantalla de acceso que pide el aviso de este complemento. */
    public const AVISO = '_mwacceso';

    /**
     * Clave de la sesión con el nombre para el que ya se comprobó (también si
     * el panel no respondió): una pregunta por sesión, no una por petición.
     */
    public const SESION = 'mailway_acceso';

    private string $panel = '';
    private string $token = '';

    public function init()
    {
        // Roundcube detrás de la pasarela de Bulwark (mailway.php): solo
        // se acepta la contraseña enviada por el formulario de acceso. Va
        // antes de la comprobación del panel porque no depende de él.
        if (rcube::get_instance()->config->get('mailway_diseno_anterior', false)) {
            $this->add_hook('authenticate', [$this, 'authenticate']);
        }
        if (rcube::get_instance()->config->get('mailway_acceso_unico', false)) {
            $this->add_hook('unauthenticated', [$this, 'accesoUnico']);
        }

        $panel = rtrim(trim((string) getenv('MAILWAY_PANEL_INTERNAL_URL')), '/');
        $token = trim((string) getenv('MAILWAY_WEBMAIL_TOKEN'));
        if ($panel === '' || $token === '') {
            return;
        }
        $this->panel = $panel;
        $this->token = $token;

        $this->add_hook('login_after', [$this, 'login_after']);
        $this->add_hook('ready', [$this, 'ready']);
        $this->add_hook('unauthenticated', [$this, 'unauthenticated']);
    }

    /* -------------------------------- Ganchos -------------------------------- */

    /**
     * Recién aceptada la contraseña. Los argumentos son la redirección tras
     * acceder: el aviso de la pantalla de acceso no pasa al correo.
     */
    public function login_after($args)
    {
        // A null y no unset(): Roundcube une lo devuelto con los argumentos
        // anteriores (rcube_plugin_api::exec_hook), así que una clave quitada
        // vuelve; rcmail::url() omite las que valen null.
        $args[self::AVISO] = null;
        $this->comprobar(rcmail::get_instance());

        return $args;
    }

    /**
     * Roundcube dentro de Bulwark: el intento de acceso tiene que llegar como el del
     * formulario, un POST a «?_task=login».
     *
     * La pasarela limita los intentos de acceso por IP, y solo puede
     * reconocerlos por el método y la dirección: no lee el cuerpo. Roundcube,
     * en cambio, toma _action también del cuerpo y trata como acceso
     * cualquier petición sin sesión, así que un POST a «?_task=mail» con
     * _action=login en el cuerpo sería un intento que escapa del límite. Aquí
     * se descarta sin consultar al servidor de correo, con el mismo «error de
     * inicio de sesión» de siempre. El formulario de Roundcube envía a
     * «?_task=login» y no nota nada.
     */
    public function authenticate($args)
    {
        // La llave de acceso (mailway_llave, en el acceso único): la contraseña
        // la ha dado el panel a cambio de un código de un solo uso, así que no
        // hay nada que adivinar. La marca es del complemento: no sale de la
        // petición.
        if (($args['mailway_llave'] ?? false) === true) {
            return $args;
        }

        $consulta = (string) ($_SERVER['QUERY_STRING'] ?? '');
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST'
            || !preg_match('/(?:^|&)_task=login(?:&|$)/', $consulta)
        ) {
            $args['abort'] = true;
        }

        return $args;
    }

    /**
     * En la dirección general, la pantalla de acceso es la del acceso único:
     * Roundcube lleva allí en lugar de enseñar la suya, con el motivo (salir,
     * contraseña cambiada, sesión caducada o acceso fallido).
     *
     * Con _mwtoken=1 da el token de su formulario, que esa pantalla necesita
     * para enviarlo: es de la sesión de este navegador y otra web no puede
     * leerlo (sin CORS, la respuesta JSON es solo del mismo origen).
     */
    public function accesoUnico($args)
    {
        $rcmail = rcmail::get_instance();
        header('Cache-Control: no-store');
        if (rcube_utils::get_input_string(self::PARAM_TOKEN, rcube_utils::INPUT_GET) === '1') {
            $_SESSION['temp'] = true;
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode(['token' => $rcmail->get_request_token()]);
            exit;
        }

        $aviso = null;
        foreach (self::AVISOS_UNICO as $parametro => $nombre) {
            if ((string) rcube_utils::get_input_string($parametro, rcube_utils::INPUT_GET) !== '') {
                $aviso = $nombre;
                break;
            }
        }
        if ($aviso === null && ($args['http_code'] ?? 200) === 401) {
            $aviso = 'error';
        } elseif ($aviso === null && (!empty($args['error']) || ($_REQUEST['_err'] ?? '') === 'session')) {
            $aviso = 'sesion';
        }
        header('Location: ' . self::ACCESO_UNICO . ($aviso === null ? '' : '?aviso=' . $aviso), true, 302);
        exit;
    }

    /** Cada petición con la sesión iniciada: solo pregunta la primera vez. */
    public function ready($args)
    {
        $this->comprobar(rcmail::get_instance());

        return $args;
    }

    /** Pantalla de acceso: el aviso, si se llega desde un cierre de este complemento. */
    public function unauthenticated($args)
    {
        if (rcube_utils::get_input_string(self::AVISO, rcube_utils::INPUT_GET) === '1') {
            $this->add_texts('localization/');
            rcmail::get_instance()->output->show_message($this->gettext('denegado'), 'warning', null, true, -1);
        }

        return $args;
    }

    /* ------------------------------ Comprobación ----------------------------- */

    /**
     * Pregunta al panel si el buzón de la sesión puede usar este nombre, una
     * vez por sesión y nombre. Si no puede, cierra la sesión (y no vuelve).
     */
    private function comprobar(rcmail $rcmail): void
    {
        $usuario = trim((string) ($_SESSION['username'] ?? ''));
        if (empty($_SESSION['user_id']) || $usuario === '') {
            return;
        }
        // Sin un nombre válido no hay webmail de marca que proteger: Traefik
        // solo lleva a Roundcube los nombres de sus reglas (ver hostActual()).
        $host = self::hostActual();
        if ($host === null || ($_SESSION[self::SESION] ?? null) === $host) {
            return;
        }

        if ($this->consultar($host, $usuario) === false) {
            $this->cerrarSesion($rcmail, $host, $usuario);
        }

        $_SESSION[self::SESION] = $host;
    }

    /**
     * Respuesta del panel: true o false, o null si no se sabe (no responde, no
     * tiene el token configurado, rechaza el token o contesta algo que no se
     * entiende). Con null se deja pasar.
     */
    private function consultar(string $host, string $usuario): ?bool
    {
        try {
            // Plazos cortos: quien acaba de acceder espera, y sin respuesta se
            // deja pasar igual.
            $cliente = rcube::get_instance()->get_http_client([
                'timeout' => 2,
                'connect_timeout' => 1,
                'read_timeout' => 2,
                // Un 404 o un 401 son respuestas, no excepciones.
                'http_errors' => false,
                'allow_redirects' => false,
            ]);
            $respuesta = $cliente->request('POST', $this->panel . '/api/webmail/acceso', [
                'headers' => ['X-Mailway-Token' => $this->token, 'Accept' => 'application/json'],
                'json' => ['host' => $host, 'user' => $usuario, 'webmail' => 'roundcube', 'ip' => rcube_utils::remote_addr()],
            ]);
            $cuerpo = (string) $respuesta->getBody();
        } catch (Throwable $e) {
            self::registrar('El panel no responde en ' . $this->panel . ' y se deja pasar: ' . $e->getMessage());

            return null;
        }

        $estado = $respuesta->getStatusCode();
        if ($estado !== 200) {
            self::registrar("El panel ha respondido {$estado} a la comprobación del acceso y se deja pasar" . match ($estado) {
                401 => ': revisa MAILWAY_WEBMAIL_TOKEN.',
                404 => ': el panel no tiene configurado MAILWAY_WEBMAIL_TOKEN o es de una versión anterior.',
                default => '.',
            });

            return null;
        }
        // La respuesta es de unos pocos bytes.
        $datos = strlen($cuerpo) <= 4096 ? json_decode($cuerpo, true) : null;
        if (!is_array($datos) || !is_bool($datos['permitido'] ?? null)) {
            self::registrar('La respuesta del panel a la comprobación del acceso no es válida y se deja pasar.');

            return null;
        }

        return $datos['permitido'];
    }

    /**
     * Cierra la sesión y lleva a la pantalla de acceso con el aviso. Mismo
     * camino que mailway_sesion y que Roundcube con una sesión caducada: en
     * AJAX o en un marco se ordena al navegador ir al acceso; en una página
     * normal, redirección. No vuelve.
     */
    private function cerrarSesion(rcmail $rcmail, string $host, string $usuario): never
    {
        // Solo el dominio del buzón: basta para saber de qué cliente es.
        $arroba = strrpos($usuario, '@');
        $dominio = $arroba === false ? '' : strtolower(substr($usuario, $arroba + 1));
        $dominio = preg_match('/^[a-z0-9.-]{1,253}$/D', $dominio) ? '@' . $dominio : 'sin dominio';
        self::registrar("un buzón de {$dominio} no puede acceder al webmail {$host}; se cierra la sesión");

        // Se estaba añadiendo otra cuenta: vuelve a la de antes, no cierra todo.
        if (class_exists('mailway_multicuenta', false)) {
            mailway_multicuenta::rechazada();
        }

        $this->add_texts('localization/');
        $aviso = $this->gettext('denegado');

        // session_destroy de mailway_llave retira aquí la contraseña temporal
        // de una entrada con llave.
        $rcmail->kill_session();

        $acceso = ['_task' => 'login', self::AVISO => 1];
        if ($rcmail->output->ajax_call || $rcmail->output->get_env('framed')) {
            $rcmail->output->show_message($aviso, 'warning');
            $rcmail->output->command('session_error', $rcmail->url($acceso));
            $rcmail->output->send('iframe');
            exit;
        }

        $rcmail->output->redirect($acceso);
        exit; // redirect() ya termina; «never» lo deja claro.
    }

    /* ---------------------- Nombre (público para la prueba) --------------------- */

    /**
     * Nombre por el que se ha llegado al webmail (sin puerto, en minúsculas), o
     * null si no parece un nombre de host. Como mailway_llave::hostActual():
     * Host y no X-Forwarded-Host (Traefik pasa el Host original y mailway.php no
     * confía en ninguna cabecera de host), con dos diferencias porque aquí es
     * una comprobación de seguridad:
     *
     * - Se quitan el puerto aunque esté vacío y el punto final del nombre
     *   completo. Traefik lleva al router de webmail.cliente.es también
     *   «webmail.cliente.es.», «webmail.cliente.es:» y «webmail.cliente.es.:»;
     *   sin normalizarlos, el nombre no sería válido y no se comprobaría nada.
     * - Se lee $_SERVER['HTTP_HOST'] y no rcube_utils::server_name(): con
     *   trusted_host_patterns, server_name() devuelve «localhost» para un
     *   nombre que no esté en la lista, y el panel lo daría por bueno.
     */
    public static function hostActual(): ?string
    {
        $host = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? '')));
        $host = rtrim((string) preg_replace('/:\d*$/D', '', $host), '.');
        if ($host === '' || strlen($host) > 253
            || !preg_match('/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/D', $host)
        ) {
            return null;
        }

        return $host;
    }

    /* -------------------------------- Internos ------------------------------- */

    /**
     * Al registro de errores de Roundcube, sin direcciones ni secretos. Con
     * write_log y no con raise_error, que añade la dirección de la petición:
     * en la vuelta de una entrada con llave lleva el código de un solo uso.
     */
    private static function registrar(string $mensaje): void
    {
        rcube::write_log('errors', 'mailway_acceso: ' . $mensaje);
    }
}
