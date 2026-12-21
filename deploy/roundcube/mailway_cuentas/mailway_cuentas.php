<?php

/*
 * mailway_cuentas: el webmail durante un cambio de dominio de Mailway.
 *
 * Cuando un cliente pasa de @dominio.es a @dominio2.es, el motor sigue
 * conociendo cada buzón por su usuario anterior (ana@dominio.es) hasta que su
 * titular pulsa «Actualizar mis dispositivos». Este complemento hace que el
 * webmail funcione igual se teclee lo que se teclee y que no se pierda nada:
 *
 * - authenticate: pregunta al panel (POST /api/webmail/cuenta, con el secreto
 *   compartido X-Mailway-Token, el mismo canal que el complemento password)
 *   qué usuario corresponde a lo tecleado —la dirección vieja, la nueva o el
 *   usuario— y entra con ese. Solo cambia el usuario con el que Roundcube va
 *   al IMAP: aquí no se escribe nada en la base de Roundcube.
 * - login_after: con la contraseña ya aceptada, si el buzón cambió de usuario,
 *   le traslada la fila de users del usuario anterior (los contactos, las
 *   identidades, las respuestas y las preferencias van con ella), deja la
 *   sesión en esa fila y pasa a la dirección vigente la identidad que aún
 *   tiene la anterior, conservando nombre, firma y respuestas. Nunca se borra
 *   nada: la fila que ocupaba el usuario vigente se aparta renombrándola.
 *
 * Por qué el traslado va en login_after y no en authenticate, donde ya se
 * conoce el usuario vigente: authenticate se ejecuta con cualquier intento de
 * acceso, también con una contraseña errónea. Trasladando allí, quien solo
 * conociera una dirección podría mover y apartar filas de un buzón ajeno sin
 * credenciales. login_after solo se ejecuta cuando el IMAP ha aceptado la
 * contraseña: hasta entonces el complemento no escribe nada.
 *
 * Para entonces rcmail::login() ya ha buscado la fila del usuario vigente (o
 * la ha creado vacía, si no existía) y ha abierto la sesión con ella. Por eso
 * esa es la fila que se aparta, y la sesión se pasa a la trasladada
 * (mailway_cuentas_datos::pasarSesion): el titular ve sus contactos y sus
 * preferencias desde ese mismo acceso, sin tener que volver a entrar.
 *
 * Orden en ROUNDCUBEMAIL_PLUGINS: detrás de mailway_acceso (si su login_after
 * cierra la sesión, aquí no se llega y no se traslada nada) y antes de
 * mailway_perfil y mailway_remitente, cuyos login_after encuentran ya el
 * usuario trasladado en la sesión.
 *
 * Sin MAILWAY_PANEL_INTERNAL_URL o sin MAILWAY_WEBMAIL_TOKEN no registra nada,
 * y si el panel no responde (2 s como mucho) se entra como siempre: el
 * webmail nunca depende del panel para funcionar.
 */

require_once __DIR__ . '/datos.php';

class mailway_cuentas extends rcube_plugin
{
    // authenticate y login_after solo existen al entrar.
    public $task = 'login';

    private string $panel = '';
    private string $token = '';
    /** @var array{login: string, email: string, anteriores: string[], otrasDirecciones: string[]}|null */
    private ?array $datos = null;

    /**
     * Respuesta del panel en este acceso, para mailway_remitente (así no
     * vuelve a preguntar): la validada o null si no la hubo; false si no se
     * ha preguntado.
     *
     * @var array{login: string, email: string, anteriores: string[], otrasDirecciones: string[]}|false|null
     */
    public static $respuesta = false;

    public function init()
    {
        $panel = rtrim(trim((string) getenv('MAILWAY_PANEL_INTERNAL_URL')), '/');
        $token = trim((string) getenv('MAILWAY_WEBMAIL_TOKEN'));
        if ($panel === '' || $token === '') {
            return;
        }
        $this->panel = $panel;
        $this->token = $token;
        $this->add_hook('authenticate', [$this, 'authenticate']);
        $this->add_hook('login_after', [$this, 'login_after']);
    }

    /**
     * Traduce lo tecleado al usuario vigente. La contraseña aún no se ha
     * comprobado: no escribe nada (ver la cabecera).
     */
    public function authenticate($args)
    {
        // Sin el token del formulario (o abortada por otro complemento) no se
        // va a entrar: no hace falta preguntar nada al panel.
        if (empty($args['valid']) || !empty($args['abort'])) {
            return $args;
        }
        $usuario = mb_strtolower(trim((string) ($args['user'] ?? '')));
        if ($usuario === '' || strpos($usuario, '@') === false) {
            return $args;
        }
        $datos = $this->consultar($usuario);
        self::$respuesta = $datos;
        if ($datos === null) {
            return $args;
        }

        $this->datos = $datos;
        $args['user'] = $datos['login'];

        return $args;
    }

    /**
     * Con la contraseña aceptada: fila del usuario anterior, sesión en ella e
     * identidad con la dirección vigente.
     */
    public function login_after($args)
    {
        $datos = $this->datos;
        $this->datos = null;
        $rcube = rcube::get_instance();
        $user = $rcube->user;
        // Los datos del panel son del usuario que authenticate pasó a
        // Roundcube: si se ha entrado con otro (lo cambió después otro
        // complemento), no son de esta sesión y no se toca nada.
        if ($datos === null || !$user instanceof rcube_user || !$user->ID
            || !mailway_cuentas_datos::esElUsuario($user, $datos['login'])
        ) {
            return $args;
        }

        if ($datos['anteriores']) {
            $user = self::trasladar($rcube, $user, $datos['anteriores']);
        }
        try {
            mailway_cuentas_datos::actualizarIdentidades($user, $datos['email'], $datos['otrasDirecciones']);
        } catch (Throwable $e) {
            self::registrarError('No se ha podido actualizar la identidad: ' . $e->getMessage());
        }

        return $args;
    }

    /**
     * Traslada la fila del usuario anterior y deja la sesión en ella. Devuelve
     * el usuario con el que sigue la sesión: el trasladado o, si no había nada
     * que trasladar o algo falla, el mismo.
     *
     * @param string[] $anteriores
     */
    private static function trasladar(rcube $rcube, rcube_user $user, array $anteriores): rcube_user
    {
        try {
            // Con el mail_host y el usuario de la propia fila de la sesión,
            // que son los que guardó Roundcube, y no con otros recalculados.
            mailway_cuentas_datos::trasladarFila(
                $rcube->get_dbh(),
                (string) ($user->data['mail_host'] ?? ''),
                (string) ($user->data['username'] ?? ''),
                $anteriores,
            );
        } catch (Throwable $e) {
            // Se entra igual, con la fila de la sesión; la anterior sigue
            // intacta y se trasladará en el próximo acceso.
            self::registrarError('No se ha podido trasladar la fila del usuario anterior: ' . $e->getMessage());
        }
        try {
            // También si lo anterior ha fallado: otro acceso del mismo buzón
            // puede haber hecho el traslado a la vez y apartado esta fila.
            return mailway_cuentas_datos::pasarSesion($rcube, $user) ?? $user;
        } catch (Throwable $e) {
            // La sesión sigue en la fila apartada (un webmail vacío): el
            // próximo acceso encuentra ya la trasladada.
            self::registrarError('No se ha podido pasar la sesión a la fila trasladada: ' . $e->getMessage());

            return $user;
        }
    }

    /**
     * Datos del buzón según el panel, o null para entrar como siempre (el panel
     * no responde, no conoce lo tecleado o contesta algo que no se entiende).
     */
    private function consultar(string $usuario): ?array
    {
        try {
            // Plazos cortos: el formulario espera, y sin respuesta se entra igual.
            $cliente = rcube::get_instance()->get_http_client([
                'timeout' => 2,
                'connect_timeout' => 1,
                'read_timeout' => 2,
                'http_errors' => false,
            ]);
            $respuesta = $cliente->request('POST', $this->panel . '/api/webmail/cuenta', [
                'headers' => ['X-Mailway-Token' => $this->token, 'Accept' => 'application/json'],
                'json' => ['user' => $usuario],
            ]);
        } catch (Throwable $e) {
            self::registrarError('El panel no responde en ' . $this->panel . ': ' . $e->getMessage());

            return null;
        }

        $estado = $respuesta->getStatusCode();
        if ($estado !== 200) {
            // 404: lo tecleado no es ningún buzón de Mailway (no es un error).
            // 409: el usuario del buzón se está cambiando y no se sabe cuál es
            // el vigente; se entra con lo tecleado.
            if ($estado !== 404) {
                self::registrarError("El panel ha respondido {$estado} a la consulta de la cuenta" . match ($estado) {
                    401 => ': revisa MAILWAY_WEBMAIL_TOKEN.',
                    409 => ': se está actualizando el usuario del buzón y se entra con lo tecleado.',
                    default => '.',
                });
            }

            return null;
        }
        $datos = mailway_cuentas_datos::validarRespuesta(json_decode((string) $respuesta->getBody(), true));
        if ($datos === null) {
            self::registrarError('La respuesta del panel a la consulta de la cuenta no es válida.');
        }

        return $datos;
    }

    /** Al registro de errores de Roundcube, sin direcciones ni secretos. */
    private static function registrarError(string $mensaje): void
    {
        rcube::raise_error(['code' => 500, 'message' => 'mailway_cuentas: ' . $mensaje], true, false);
    }
}
