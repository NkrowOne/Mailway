<?php

/*
 * mailway_multicuenta: varios buzones en el mismo navegador, para cambiar de
 * uno a otro sin cerrar la sesión.
 *
 * Roundcube solo tiene un buzón por sesión. Los demás se guardan en la propia
 * sesión del servidor, con su contraseña cifrada igual que Roundcube guarda la
 * del buzón abierto ($_SESSION['password'], con des_key), y nada más: ni en
 * las tablas de usuarios ni en el panel. Desaparecen al cerrar la sesión o al
 * caducar.
 *
 * Añadir pide siempre la contraseña del otro buzón, y solo admite buzones del
 * mismo servidor de correo: no se puede escribir otro. Si el otro buzón no se
 * abre (contraseña mala o de otro cliente), se vuelve al de antes.
 *
 * Cambiar es, por dentro, un acceso completo de Roundcube (index.php): sesión
 * nueva con otro identificador y otro token, y los ganchos de siempre
 * (mailway_acceso, que comprueba el cliente, mailway_cuentas…). El token nuevo
 * hace que una pestaña abierta con el buzón anterior no pueda escribir en este.
 *
 * Las acciones son POST a «?_task=login», como el formulario de acceso, para
 * que la pasarela les aplique el mismo límite por IP (y mailway_acceso las dé
 * por buenas).
 */
class mailway_multicuenta extends rcube_plugin
{
    public const ACCION = 'plugin.mailway_multicuenta';

    /** Los otros buzones: usuario => ['clave' => cifrada, 'llave' => ?array]. */
    public const SESION = 'mailway_multicuenta';

    /** Aviso que enseña la bandeja a la vuelta (lista cerrada). */
    private const AVISO = '_mwcuenta';
    private const AVISOS = ['error', 'tope', 'repetida', 'otro', 'servidor', 'clave', 'quitada'];

    /** Buzones por navegador, con el abierto. */
    public const TOPE = 5;

    /** @var array{usuario: string, clave: string, otras: array, llave: ?array, hasta: ?int, zona: string, guardada: bool, origen: string}|null */
    private ?array $cambio = null;

    public function init()
    {
        $this->add_hook('startup', [$this, 'startup']);
        $this->add_hook('authenticate', [$this, 'authenticate']);
        $this->add_hook('login_after', [$this, 'login_after']);
        $this->add_hook('login_failed', [$this, 'login_failed']);
        $this->add_hook('ready', [$this, 'ready']);
        $this->add_hook('session_destroy', [$this, 'session_destroy']);
    }

    /** Direcciones de los otros buzones, para el menú de la cuenta (mailway_theme). */
    public static function otras(): array
    {
        return array_map('strval', array_keys(self::guardadas()));
    }

    public function startup($args)
    {
        if (($args['task'] ?? '') !== 'login' || ($args['action'] ?? '') !== self::ACCION) {
            return $args;
        }
        $rcmail = rcmail::get_instance();
        if (empty($_SESSION['user_id'])) {
            $rcmail->output->redirect(['_task' => 'login']);
        }
        // Solo desde la propia página: POST con el token de esta sesión.
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || !$rcmail->check_request(rcube_utils::INPUT_POST)) {
            $rcmail->output->redirect(['_task' => 'mail']);
        }

        $usuario = mb_strtolower(trim((string) rcube_utils::get_input_string('_cuenta', rcube_utils::INPUT_POST)));
        switch ((string) rcube_utils::get_input_string('_hacer', rcube_utils::INPUT_POST)) {
            case 'anadir':
                $clave = (string) rcube_utils::get_input_string('_clave', rcube_utils::INPUT_POST, true);
                $llave = null;
                $this->antesDeAnadir($rcmail, $usuario, $clave);
                break;
            case 'cambiar':
                $guardada = self::guardadas()[$usuario] ?? null;
                if ($guardada === null) {
                    $this->volver($rcmail, 'error');
                }
                $clave = (string) $rcmail->decrypt($guardada['clave']);
                $llave = $guardada['llave'] ?? null;
                break;
            case 'quitar':
                $this->olvidar($usuario);
                $this->volver($rcmail, 'quitada');
                // no vuelve
            default:
                $this->volver($rcmail, 'error');
        }

        // El buzón abierto pasa a la lista y el pedido, a abierto.
        $otras = self::guardadas();
        unset($otras[$usuario]);
        $otras[(string) $_SESSION['username']] = [
            'clave' => $_SESSION['password'],
            'llave' => class_exists('mailway_llave', false) ? ($_SESSION[mailway_llave::SESION] ?? null) : null,
        ];
        $this->cambio = [
            'usuario' => $usuario,
            'clave' => $clave,
            'otras' => $otras,
            'llave' => $llave,
            'guardada' => isset(self::guardadas()[$usuario]),
            'hasta' => class_exists('mailway_sesion', false) ? mailway_sesion::recordadaHasta() : null,
            'zona' => (string) ($_SESSION['timezone'] ?? ''),
            // Para volver a él si el otro buzón no se abre.
            'origen' => (string) $_SESSION['username'],
        ];
        // index.php cierra la sesión actual antes de abrir la otra: sin esto,
        // mailway_llave retiraría una contraseña temporal que sigue en uso.
        if (class_exists('mailway_llave', false)) {
            $rcmail->session->remove(mailway_llave::SESION);
        }
        if ($this->cambio['zona'] !== '') {
            $_GET['_timezone'] = $this->cambio['zona'];
        }
        // El acceso normal de index.php, con el token ya comprobado.
        $_SESSION['temp'] = true;
        $args['action'] = 'login';

        return $args;
    }

    public function authenticate($args)
    {
        if ($this->cambio !== null) {
            $args['user'] = $this->cambio['usuario'];
            $args['pass'] = $this->cambio['clave'];
        }

        return $args;
    }

    public function login_after($args)
    {
        if ($this->cambio === null) {
            return $args;
        }
        // Si mailway_acceso lo rechaza después (es de otro cliente), llama a
        // rechazada() y se vuelve al de antes.
        $this->abrirCon($this->cambio['otras'], $this->cambio['llave'], $this->cambio['hasta']);

        // Siempre a la bandeja: la página de antes era de otro buzón.
        return ['_task' => 'mail', '_action' => null, '_mbox' => null, '_uid' => null] + $args;
    }

    /** El otro buzón no se abre: se vuelve al de antes, con el motivo. */
    public function login_failed($args)
    {
        if ($this->cambio !== null) {
            $this->volverAlDeAntes($args['code'] === rcmail::ERROR_STORAGE ? 'servidor' : ($this->cambio['guardada'] ? 'clave' : 'error'));
        }

        return $args;
    }

    /**
     * El buzón recién abierto no puede usar este correo web (mailway_acceso).
     * Si se estaba añadiendo, vuelve al de antes y no regresa; si no, no hace
     * nada y mailway_acceso cierra la sesión.
     */
    public static function rechazada(): void
    {
        $este = rcube::get_instance()->plugins->get_plugin('mailway_multicuenta');
        if ($este instanceof self && $este->cambio !== null) {
            $este->volverAlDeAntes('otro');
        }
    }

    public function ready($args)
    {
        $aviso = (string) rcube_utils::get_input_string(self::AVISO, rcube_utils::INPUT_GET);
        if (in_array($aviso, self::AVISOS, true)) {
            $this->add_texts('localization/');
            rcmail::get_instance()->output->show_message($this->gettext($aviso), $aviso === 'quitada' ? 'confirmation' : 'warning', null, true, 8);
        }

        return $args;
    }

    /** Al cerrar la sesión se retiran las contraseñas temporales de todos. */
    public function session_destroy($args)
    {
        if ($this->cambio === null) {
            foreach (array_keys(self::guardadas()) as $usuario) {
                $this->olvidar((string) $usuario);
            }
        }

        return $args;
    }

    /* -------------------------------- Internos ------------------------------- */

    private static function guardadas(): array
    {
        $otras = $_SESSION[self::SESION] ?? null;

        return is_array($otras) ? $otras : [];
    }

    private function antesDeAnadir(rcmail $rcmail, string $usuario, string $clave): void
    {
        if ($clave === '' || strlen($clave) > 1024 || !rcube_utils::check_email($usuario, false)) {
            $this->volver($rcmail, 'error');
        }
        if ($usuario === mb_strtolower((string) $_SESSION['username']) || isset(self::guardadas()[$usuario])) {
            $this->volver($rcmail, 'repetida');
        }
        if (count(self::guardadas()) + 1 >= self::TOPE) {
            $this->volver($rcmail, 'tope');
        }
    }

    private function olvidar(string $usuario): void
    {
        $otras = self::guardadas();
        $sesion = $otras[$usuario]['llave']['sesion'] ?? null;
        unset($otras[$usuario]);
        $_SESSION[self::SESION] = $otras;
        self::retirarLlave($sesion);
    }

    /** Retira en el panel la contraseña temporal de un buzón abierto con llave de acceso. */
    private static function retirarLlave($sesion): void
    {
        if (is_string($sesion) && $sesion !== '' && method_exists('mailway_llave', 'retirar')) {
            mailway_llave::retirar($sesion);
        }
    }

    /** La sesión recién abierta: los demás buzones, su llave y el plazo de «Recordarme». */
    private function abrirCon(array $otras, ?array $llave, ?int $hasta): void
    {
        $_SESSION[self::SESION] = $otras;
        if ($llave !== null && class_exists('mailway_llave', false)) {
            $_SESSION[mailway_llave::SESION] = $llave;
        }
        // «Recordarme» es del navegador: conserva su plazo, no lo alarga.
        if ($hasta !== null) {
            mailway_sesion::recordar($hasta);
        }
    }

    /**
     * Abre otra vez el buzón de antes, por el acceso de Roundcube
     * (rcmail::login) y como index.php: identificador nuevo y su cookie. El
     * que no se ha abierto no queda en la lista. No vuelve.
     */
    private function volverAlDeAntes(string $aviso): never
    {
        $rcmail = rcmail::get_instance();
        $cambio = $this->cambio;
        $this->cambio = null;
        $otras = $cambio['otras'];
        $antes = $otras[$cambio['origen']];
        unset($otras[$cambio['origen']]);
        // El que no se ha abierto sale de la lista: su contraseña temporal también.
        self::retirarLlave($cambio['llave']['sesion'] ?? null);

        $rcmail->get_storage()->close();
        $rcmail->session->kill();
        $_SESSION = [];
        if (!$rcmail->login($cambio['origen'], (string) $rcmail->decrypt($antes['clave']), $rcmail->autoselect_host())) {
            // Tampoco se abre el de antes: se cierra todo, y se retiran las
            // contraseñas temporales que solo conocía esta sesión.
            foreach ($cambio['otras'] as $otra) {
                self::retirarLlave($otra['llave']['sesion'] ?? null);
            }
            $rcmail->kill_session();
            $rcmail->output->redirect(['_task' => 'login']);
        }
        $rcmail->session->remove('temp');
        $rcmail->session->regenerate_id(false);
        $rcmail->session->set_auth_cookie();
        $this->abrirCon($otras, $antes['llave'], $cambio['hasta']);
        $this->volver($rcmail, $aviso);
    }

    private function volver(rcmail $rcmail, string $aviso): never
    {
        $rcmail->output->redirect(['_task' => 'mail', self::AVISO => $aviso]);
        exit; // redirect() ya termina; «never» lo deja claro.
    }
}
