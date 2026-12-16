<?php

/*
 * mailway_remitente: en el webmail solo se envía desde la dirección del buzón.
 *
 * Los buzones de todos los clientes conviven en el mismo motor. Sin esto, un
 * titular podía crear en «Identidades» una con la dirección de otra persona
 * (de su empresa o de otro cliente) o escribir un remitente a mano al
 * redactar, y el mensaje salía firmado con el DKIM de su dominio. El motor ya
 * lo rechaza (engine/antispam.ts: MAIL FROM del buzón y From igual a MAIL
 * FROM); esto lo evita antes y lo explica:
 *
 * - Identidades: la dirección no se puede cambiar (identities_level 1, que
 *   mailway.php fija y este complemento mantiene). Las nuevas nacen con la
 *   dirección vigente del buzón; el nombre, la firma, «Responder a» y la
 *   copia oculta se siguen cambiando. Las que ya existían con una dirección
 *   ajena pasan a la del buzón al acceder, con su nombre y su firma (no se
 *   borra ninguna).
 * - Envío (message_before_send): From con una sola dirección, que sea la del
 *   sobre y una de las del buzón; Sender, si lo hay, la misma. Si no, no se
 *   envía y se explica. Un rechazo del motor por lo mismo se traduce
 *   (message_send_error).
 * - Redirigir (bounce) conserva el From original: el motor lo rechazaría
 *   siempre. Se oculta y no se envía; «Reenviar» sigue disponible.
 *
 * Direcciones del buzón: las que da el panel (POST /api/webmail/cuenta, con
 * X-Mailway-Token, como mailway_cuentas): su usuario del motor y su dirección
 * vigente. Al acceder se usa la respuesta que ya ha recibido mailway_cuentas
 * (una sola consulta); si no la hay, se piden aquí, y una vez en las sesiones
 * abiertas antes de desplegar esto. Se guardan en la sesión. Sin panel configurado, la del
 * usuario de la sesión. Si el panel no responde, no se toca ninguna identidad
 * y el envío solo comprueba que From y el sobre coincidan (el motor exige el
 * resto); se vuelve a preguntar a los cinco minutos. En el registro de
 * errores nunca van direcciones ni secretos.
 *
 * Orden en ROUNDCUBEMAIL_PLUGINS: detrás de mailway_cuentas, que en el mismo
 * login_after pasa a la dirección vigente la identidad que aún tiene la
 * anterior (aquí se corrige lo que quede).
 */
class mailway_remitente extends rcube_plugin
{
    /** Clave de la sesión con las direcciones del buzón. */
    public const SESION = 'mailway_remitente';

    /** Segundos hasta volver a preguntar al panel si no respondió. */
    private const REINTENTO = 300;

    /** Texto con el que el motor rechaza un remitente ajeno (engine/antispam.ts). */
    private const RECHAZO_MOTOR = '/5\.7\.1 El remitente \(From\)|not allowed to send from this address/i';

    private string $panel = '';
    private string $token = '';

    public function init()
    {
        $rcmail = rcmail::get_instance();
        $this->panel = rtrim(trim((string) getenv('MAILWAY_PANEL_INTERNAL_URL')), '/');
        $this->token = trim((string) getenv('MAILWAY_WEBMAIL_TOKEN'));

        // 1 (varias identidades) y 3 (una) no dejan cambiar la dirección; 4
        // solo deja la firma. Cualquier otro valor se lleva al más cercano.
        $nivel = (int) $rcmail->config->get('identities_level', 0);
        if (!in_array($nivel, [1, 3, 4], true)) {
            $rcmail->config->set('identities_level', $nivel === 2 ? 3 : 1);
        }

        $this->add_texts('localization/');
        $this->add_hook('login_after', [$this, 'login_after']);
        $this->add_hook('ready', [$this, 'ready']);
        $this->add_hook('identity_create', [$this, 'identity_create']);
        $this->add_hook('identity_update', [$this, 'identity_update']);
        $this->add_hook('identity_form', [$this, 'identity_form']);
        $this->add_hook('message_before_send', [$this, 'message_before_send']);
        $this->add_hook('message_send_error', [$this, 'message_send_error']);

        if ($rcmail->task === 'mail' && $rcmail->output instanceof rcmail_output_html) {
            $this->include_script('mailway_remitente.js');
            $this->include_stylesheet('mailway_remitente.css');
            $this->add_label('redirigir');
        }
    }

    /** Recién aceptada la contraseña: direcciones del buzón y corrección de las identidades. */
    public function login_after($args)
    {
        unset($_SESSION[self::SESION]);
        // mailway_cuentas ya ha preguntado al panel en este acceso: su
        // respuesta (o que no la hubo) vale aquí.
        $deCuentas = class_exists('mailway_cuentas', false) ? mailway_cuentas::$respuesta : false;
        $this->preparar(rcmail::get_instance(), $deCuentas);

        return $args;
    }

    /** Sesiones abiertas antes de desplegar esto, o con el panel caído al acceder. */
    public function ready($args)
    {
        $datos = $_SESSION[self::SESION] ?? null;
        if (!is_array($datos) || (empty($datos['completo']) && time() - (int) ($datos['en'] ?? 0) >= self::REINTENTO)) {
            $this->preparar(rcmail::get_instance());
        }

        return $args;
    }

    /** Identidad nueva: con la dirección vigente del buzón. */
    public function identity_create($args)
    {
        $datos = $this->datos();
        if ($datos !== null) {
            $args['record']['email'] = $datos['principal'];
        }

        return $args;
    }

    /** Identidad cambiada: si su dirección no es del buzón, pasa a la vigente. */
    public function identity_update($args)
    {
        $datos = $this->datos();
        if ($datos !== null && !in_array(self::normalizar((string) ($args['record']['email'] ?? '')), $datos['direcciones'], true)) {
            $args['record']['email'] = $datos['principal'];
        }

        return $args;
    }

    /** Formulario de la identidad: la dirección del buzón, sin poder cambiarla, y por qué. */
    public function identity_form($args)
    {
        $datos = $this->datos();
        $email = (string) ($args['record']['email'] ?? '');
        if ($datos !== null && !in_array(self::normalizar($email), $datos['direcciones'], true)) {
            $email = $datos['principal'];
            $args['record']['email'] = $email;
        }
        if (isset($args['form']['addressing']['content']['email'])) {
            $campo = new html_inputfield([
                'name' => '_email',
                'id' => 'rcmfd_email',
                'size' => 40,
                'class' => 'form-control disabled',
                'disabled' => true,
            ]);
            $args['form']['addressing']['content']['email']['value'] = $campo->show(rcube_utils::idn_to_utf8($email))
                . html::div('mailway-remitente-ayuda form-text text-muted', rcube::Q($this->gettext('ayudaidentidad')));
        }

        return $args;
    }

    /** Antes de enviar: el remitente tiene que ser la dirección del buzón. */
    public function message_before_send($args)
    {
        $mensaje = $args['message'] ?? null;
        if ($mensaje instanceof rcmail_resend_mail) {
            return self::rechazar($args, 'redirigir', 'se ha intentado redirigir un mensaje');
        }
        if (!is_object($mensaje) || !method_exists($mensaje, 'headers')) {
            return $args;
        }
        $cabeceras = (array) $mensaje->headers();
        $sobre = self::normalizar((string) ($args['from'] ?? ''));
        $autores = self::direccionesDe((string) ($cabeceras['From'] ?? ''));
        $sender = trim((string) ($cabeceras['Sender'] ?? ''));
        $responsables = $sender === '' ? null : self::direccionesDe($sender);

        $valido = $sobre !== '' && count($autores) === 1 && $autores[0] === $sobre
            && ($responsables === null || (count($responsables) === 1 && $responsables[0] === $sobre));
        $datos = $this->datos();
        if ($valido && $datos !== null && !in_array($sobre, $datos['direcciones'], true)) {
            $valido = false;
        }

        return $valido ? $args : self::rechazar($args, 'ajeno', 'se ha bloqueado un envío con un remitente que no es del buzón');
    }

    /** Rechazo del motor por el remitente: el mismo mensaje que el de aquí. */
    public function message_send_error($args)
    {
        $error = $args['error'] ?? null;
        $texto = is_array($error) ? (string) ($error['vars']['msg'] ?? '') : (string) $error;
        if ($texto !== '' && preg_match(self::RECHAZO_MOTOR, $texto)) {
            $args['error'] = ['label' => 'mailway_remitente.ajeno', 'vars' => []];
        }

        return $args;
    }

    /* ------------------------------- Internos ------------------------------- */

    /**
     * Direcciones del buzón para comprobar, o null si no se conocen con
     * seguridad (panel caído, usuario que no es una dirección).
     *
     * @return array{direcciones: string[], principal: string}|null
     */
    private function datos(): ?array
    {
        $datos = $_SESSION[self::SESION] ?? null;
        if (!is_array($datos) || empty($datos['completo']) || empty($datos['direcciones']) || empty($datos['principal'])) {
            return null;
        }

        return ['direcciones' => (array) $datos['direcciones'], 'principal' => (string) $datos['principal']];
    }

    /**
     * Pide las direcciones (si hace falta), las guarda en la sesión y corrige
     * las identidades.
     *
     * @param array{login: string, email: string}|false|null $deCuentas respuesta que ya
     *        recibió mailway_cuentas (null si no la hubo), o false para preguntar aquí
     */
    private function preparar(rcmail $rcmail, $deCuentas = false): void
    {
        $user = $rcmail->user;
        if (!$user instanceof rcube_user || empty($user->ID)) {
            return;
        }
        $usuario = self::normalizar((string) $user->get_username());
        $datos = ['direcciones' => [$usuario], 'principal' => $usuario, 'completo' => true, 'en' => time()];

        if ($this->panel !== '' && $this->token !== '') {
            $respuesta = $deCuentas === false ? $this->consultar($usuario) : self::deCuentas($deCuentas, $usuario);
            if ($respuesta === false) {
                $datos['completo'] = false;
            } elseif (is_array($respuesta)) {
                $datos['principal'] = $respuesta['email'];
                $datos['direcciones'] = array_values(array_unique([$respuesta['email'], $respuesta['login'], $usuario]));
            }
        }
        // Un usuario que no es una dirección (una cuenta de administración del
        // motor): no hay con qué corregir ni comparar.
        if (!rcube_utils::check_email($datos['principal'], false)) {
            $datos['completo'] = false;
        }
        $_SESSION[self::SESION] = $datos;

        if ($datos['completo']) {
            try {
                $this->corregirIdentidades($user, $datos['direcciones'], $datos['principal']);
            } catch (Throwable $e) {
                self::registrar('no se han podido corregir las identidades: ' . $e->getMessage());
            }
        }
    }

    /**
     * La respuesta que recibió mailway_cuentas (con lo tecleado): vale si su
     * usuario es el de la sesión. Si no la hubo (404, 409, panel caído) o no
     * encaja, false: no se sabe, y ready vuelve a preguntar más tarde.
     *
     * @return array{login: string, email: string}|false
     */
    private static function deCuentas(?array $datos, string $usuario)
    {
        $login = self::normalizar((string) ($datos['login'] ?? ''));
        $email = self::normalizar((string) ($datos['email'] ?? ''));
        if ($login !== $usuario || !rcube_utils::check_email($email, false)) {
            return false;
        }

        return ['login' => $login, 'email' => $email];
    }

    /**
     * Las identidades con una dirección que no es del buzón pasan a la
     * vigente, con su nombre, su firma y lo demás. Nunca se borra ninguna.
     *
     * @param string[] $direcciones
     */
    public static function corregirIdentidades(rcube_user $user, array $direcciones, string $principal): int
    {
        $corregidas = 0;
        foreach ($user->list_identities() as $identidad) {
            if (!in_array(self::normalizar((string) $identidad['email']), $direcciones, true)) {
                if ($user->update_identity($identidad['identity_id'], ['email' => rcube_utils::idn_to_ascii($principal)])) {
                    $corregidas++;
                }
            }
        }
        if ($corregidas > 0) {
            self::registrar($corregidas === 1
                ? '1 identidad con una dirección ajena pasa a la del buzón'
                : "{$corregidas} identidades con una dirección ajena pasan a la del buzón");
        }

        return $corregidas;
    }

    /**
     * Respuesta del panel: ['login' => …, 'email' => …], null si el panel no
     * conoce el buzón (404) o false si no se sabe (sin respuesta, 409 mientras
     * cambia el usuario del buzón u otra cosa).
     *
     * @return array{login: string, email: string}|false|null
     */
    private function consultar(string $usuario)
    {
        try {
            $cliente = rcube::get_instance()->get_http_client([
                'timeout' => 2,
                'connect_timeout' => 1,
                'read_timeout' => 2,
                'http_errors' => false,
                'allow_redirects' => false,
            ]);
            $respuesta = $cliente->request('POST', $this->panel . '/api/webmail/cuenta', [
                'headers' => ['X-Mailway-Token' => $this->token, 'Accept' => 'application/json'],
                'json' => ['user' => $usuario],
            ]);
        } catch (Throwable $e) {
            self::registrar('el panel no responde: ' . $e->getMessage());

            return false;
        }
        $estado = $respuesta->getStatusCode();
        if ($estado === 404) {
            return null;
        }
        if ($estado !== 200) {
            if ($estado !== 409) {
                self::registrar("el panel ha respondido {$estado} a la consulta de la cuenta" . ($estado === 401 ? ': revisa MAILWAY_WEBMAIL_TOKEN.' : '.'));
            }

            return false;
        }
        $cuerpo = json_decode((string) $respuesta->getBody(), true);
        $login = self::normalizar(is_array($cuerpo) ? (string) ($cuerpo['login'] ?? '') : '');
        $email = self::normalizar(is_array($cuerpo) ? (string) ($cuerpo['email'] ?? '') : '');
        if (!rcube_utils::check_email($login, false) || !rcube_utils::check_email($email, false)) {
            self::registrar('la respuesta del panel a la consulta de la cuenta no es válida.');

            return false;
        }

        return ['login' => $login, 'email' => $email];
    }

    /**
     * Direcciones de una cabecera de remitente, normalizadas. Un grupo vacío
     * o una cabecera que no se entiende no tiene ninguna.
     *
     * @return string[]
     */
    private static function direccionesDe(string $cabecera): array
    {
        $direcciones = [];
        foreach (rcube_mime::decode_address_list($cabecera, null, false, null, true) as $direccion) {
            $direccion = self::normalizar((string) $direccion);
            if ($direccion !== '') {
                $direcciones[] = $direccion;
            }
        }

        return $direcciones;
    }

    /** Dirección en minúsculas y con el dominio en ASCII, como la guarda Roundcube. */
    public static function normalizar(string $direccion): string
    {
        $direccion = mb_strtolower(trim($direccion));

        return $direccion === '' ? '' : (string) rcube_utils::idn_to_ascii($direccion);
    }

    private static function rechazar(array $args, string $etiqueta, string $motivo): array
    {
        self::registrar($motivo);
        $args['abort'] = true;
        $args['result'] = false;
        $args['error'] = ['label' => 'mailway_remitente.' . $etiqueta, 'vars' => []];

        return $args;
    }

    /** Al registro de errores de Roundcube, sin direcciones ni secretos. */
    private static function registrar(string $mensaje): void
    {
        rcube::raise_error(['code' => 500, 'message' => 'mailway_remitente: ' . $mensaje], true, false);
    }
}
