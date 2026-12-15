<?php

/*
 * Prueba del complemento mailway_remitente con la imagen real de Roundcube.
 *
 * Usa rcmail en modo de línea de órdenes con la configuración de producción
 * (mailway.php), su esquema SQLite sobre una base desechable en /tmp y los
 * ganchos por la API de complementos real. El panel de Mailway se simula con
 * el servidor integrado de PHP y el motor, con un SMTP falso que rechaza como
 * Stalwart: los dos en 127.0.0.1, dentro del mismo contenedor y sin red.
 * Cubre las direcciones del buzón (panel, 404, 409, caído, sin panel), la
 * corrección de las identidades, el formulario, el envío (rcube::
 * deliver_message de verdad), Redirigir, la traducción del rechazo del motor
 * y que los dos compose cargan y montan el complemento en su sitio.
 *
 * Necesita la carpeta deploy entera (lee los compose):
 *
 *   docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_remitente.php
 *
 * El comportamiento con un Stalwart real (el motor rechaza un From ajeno) lo
 * prueba server/test/panel-motor-real.test.ts.
 *
 * Cada comprobación escribe una línea «OK: …» o «FALLO: …»; el código de
 * salida es 0 solo si todas pasan.
 */

if (\PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

// Roundcube trata los errores fatales con un manejador de cierre que termina
// con código 0: sin este, registrado antes, un fallo pasaría por un éxito.
register_shutdown_function(static function (): void {
    $error = error_get_last();
    if ($error && in_array($error['type'], [\E_ERROR, \E_PARSE, \E_CORE_ERROR, \E_COMPILE_ERROR, \E_USER_ERROR], true)) {
        echo 'FALLO: error fatal de PHP: ' . strtok($error['message'], "\n") . "\n";
        exit(3);
    }
});

const TMP = '/tmp/mailway-remitente';
const PUERTO_PANEL = 18775;
const PUERTO_SMTP = 18776;

// Con «php» como orden, el punto de entrada de la imagen no copia Roundcube a
// /var/www/html (solo lo hace al arrancar Apache): se usa la copia de origen.
$raiz = getenv('MAILWAY_ROUNDCUBE_DIR')
    ?: (is_file('/var/www/html/program/include/iniset.php') ? '/var/www/html' : '/usr/src/roundcubemail');
define('INSTALL_PATH', rtrim($raiz, '/') . '/');
define('ROUNDCUBE_STDERR_DISABLE', true);

$roundcubeDir = dirname(__DIR__);
$deployDir = dirname(__DIR__, 2);

@mkdir(TMP . '/config', 0o700, true);
@mkdir(TMP . '/registros', 0o700, true);
$base = TMP . '/roundcube.db';
@unlink($base);
// La configuración de producción y, encima, lo que cambia en la prueba.
file_put_contents(TMP . '/config/config.inc.php', '<?php
$config = [];
require ' . var_export($roundcubeDir . '/mailway.php', true) . ';
$config["db_dsnw"] = ' . var_export('sqlite:///' . $base . '?mode=0600', true) . ';
$config["imap_host"] = "ssl://mailway-mail:993";
$config["smtp_host"] = "127.0.0.1:' . PUERTO_SMTP . '";
$config["smtp_user"] = "";
$config["smtp_pass"] = "";
$config["plugins"] = [];
$config["des_key"] = "mailway-prueba-24-bytes!";
$config["log_driver"] = "file";
$config["log_dir"] = ' . var_export(TMP . '/registros', true) . ';
$config["temp_dir"] = "/tmp";
');
putenv('RCUBE_CONFIG_PATH=' . INSTALL_PATH . 'config/' . \PATH_SEPARATOR . TMP . '/config/');
// Los complementos de la imagen y este, como los monta el compose (sus
// textos se buscan ahí).
@mkdir(TMP . '/plugins', 0o700, true);
$enlaces = ['mailway_remitente' => $roundcubeDir . '/mailway_remitente'];
foreach (glob(INSTALL_PATH . 'plugins/*', \GLOB_ONLYDIR) ?: [] as $dir) {
    $enlaces[basename($dir)] ??= $dir;
}
foreach ($enlaces as $nombre => $destino) {
    @unlink(TMP . "/plugins/{$nombre}");
    symlink($destino, TMP . "/plugins/{$nombre}");
}
define('RCUBE_PLUGINS_DIR', TMP . '/plugins/');
require_once INSTALL_PATH . 'program/include/iniset.php';
require_once RCUBE_PLUGINS_DIR . 'mailway_remitente/mailway_remitente.php';

$fallos = 0;

function comprobar(bool $condicion, string $descripcion, string $detalle = ''): void
{
    global $fallos;
    if ($condicion) {
        echo "OK: {$descripcion}\n";
    } else {
        $fallos++;
        echo "FALLO: {$descripcion}" . ($detalle !== '' ? " ({$detalle})" : '') . "\n";
    }
}

/* -------------------- Compose: lista de complementos y montaje ---------------- */

$compose = ['docker-compose.mail.yml', 'docker-compose.standalone.yml'];
if (!is_file("{$deployDir}/{$compose[0]}")) {
    echo "FALLO: no se encuentran los compose en {$deployDir}: monta la carpeta deploy entera (ver la cabecera).\n";
    exit(2);
}
foreach ($compose as $fichero) {
    $texto = (string) file_get_contents("{$deployDir}/{$fichero}");
    preg_match('/^\s*ROUNDCUBEMAIL_PLUGINS:\s*(\S+)\s*$/m', $texto, $m);
    $p = array_flip(explode(',', $m[1] ?? ''));
    comprobar(
        isset($p['mailway_cuentas'], $p['mailway_remitente']) && $p['mailway_cuentas'] < $p['mailway_remitente'],
        "{$fichero}: mailway_remitente va en ROUNDCUBEMAIL_PLUGINS detrás de mailway_cuentas",
        $m[1] ?? 'sin ROUNDCUBEMAIL_PLUGINS'
    );
    comprobar(
        str_contains($texto, '- ./roundcube/mailway_remitente:/var/www/html/plugins/mailway_remitente:ro'),
        "{$fichero}: monta roundcube/mailway_remitente en plugins/mailway_remitente en solo lectura"
    );
}

/* ------------------------------- Producción ---------------------------------- */

$config = [];
require $roundcubeDir . '/mailway.php';
comprobar(
    ($config['identities_level'] ?? null) === 1 && ($config['mdn_use_from'] ?? null) === true,
    'mailway.php: identidades sin cambiar la dirección (identities_level 1) y acuses con la dirección del buzón (mdn_use_from)'
);
unset($config);

/* --------------------------- Roundcube y su base ---------------------------- */

$_SESSION = ['language' => 'es_ES'];
$rcmail = rcmail::get_instance();
$db = $rcmail->get_dbh();
$db->db_connect('w');
if (!$db->is_connected() || array_diff(['users', 'identities'], (array) $db->list_tables())) {
    echo 'FALLO: no se ha podido crear el esquema de Roundcube: ' . ($db->is_error() ?: 'faltan tablas') . "\n";
    exit(2);
}
echo 'OK: Roundcube ' . RCMAIL_VERSION . " en modo de línea de órdenes con mailway.php\n";
$rcmail->load_language('es_ES');

function crearUsuario(string $usuario): rcube_user
{
    global $db;
    $db->query(
        'INSERT INTO ' . $db->table_name('users', true)
        . ' (`username`, `mail_host`, `created`, `language`, `preferences`) VALUES (?, ?, ' . $db->now() . ', ?, ?)',
        $usuario,
        'mailway-mail',
        'es_ES',
        serialize([])
    );

    return new rcube_user((int) $db->insert_id('users'));
}

function crearIdentidad(rcube_user $user, string $email, string $nombre, string $firma = ''): int
{
    return (int) $user->insert_identity([
        'email' => $email,
        'name' => $nombre,
        'signature' => $firma,
        'standard' => 0,
    ]);
}

/** @return array<string, array<string, mixed>> identidades por dirección */
function identidades(rcube_user $user): array
{
    $todas = [];
    foreach ($user->list_identities() as $identidad) {
        $todas[] = $identidad;
    }

    return $todas;
}

/* ------------------------------ Panel simulado ------------------------------- */

file_put_contents(TMP . '/panel.php', <<<'PHP'
<?php
$estado = json_decode((string) @file_get_contents('/tmp/mailway-remitente/panel.json'), true) ?: [];
$cuerpo = (string) file_get_contents('php://input');
file_put_contents('/tmp/mailway-remitente/peticiones.jsonl', json_encode([
    'ruta' => $_SERVER['REQUEST_URI'],
    'token' => $_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? null,
    'cuerpo' => json_decode($cuerpo, true),
]) . "\n", FILE_APPEND);
if (($_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? '') !== 'secreto-de-prueba') {
    http_response_code(401);
    echo '{"error":"El token del webmail no es válido.","code":"webmail_token_invalid"}';
    return;
}
if (isset($estado['dormir'])) {
    sleep((int) $estado['dormir']);
}
if (isset($estado['crudo'])) {
    http_response_code((int) ($estado['codigo'] ?? 200));
    echo $estado['crudo'];
    return;
}
$usuario = json_decode($cuerpo, true)['user'] ?? '';
if ($_SERVER['REQUEST_URI'] !== '/api/webmail/cuenta' || !isset($estado['cuentas'][$usuario])) {
    http_response_code(404);
    echo '{"error":"No hay ningún buzón con esa dirección o ese usuario.","code":"not_found"}';
    return;
}
header('Content-Type: application/json');
echo json_encode($estado['cuentas'][$usuario]);
PHP);

function estadoPanel(array $estado): void
{
    file_put_contents(TMP . '/panel.json', json_encode($estado));
    @unlink(TMP . '/peticiones.jsonl');
}

/** @return array<int, array<string, mixed>> */
function peticionesPanel(): array
{
    $lineas = is_file(TMP . '/peticiones.jsonl') ? file(TMP . '/peticiones.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES) : [];

    return array_map(static fn (string $l): array => json_decode($l, true), $lineas);
}

/* ---------------------- SMTP falso que rechaza como Stalwart ----------------- */

// Contesta a MAIL y a DATA lo que diga el fichero de estado (lo de Stalwart:
// 501 5.5.4 si el sobre no es del buzón, 550 5.7.1 si From no es el sobre).
file_put_contents(TMP . '/smtp.php', <<<'PHP'
<?php
$servidor = stream_socket_server('tcp://127.0.0.1:' . $argv[1], $codigo, $error);
while ($conexion = @stream_socket_accept($servidor, -1)) {
    stream_set_timeout($conexion, 5);
    $estado = json_decode((string) @file_get_contents('/tmp/mailway-remitente/smtp.json'), true) ?: [];
    $decir = static function (string $linea) use ($conexion): void { fwrite($conexion, $linea . "\r\n"); };
    $decir('220 smtp.prueba ESMTP');
    while (($linea = fgets($conexion)) !== false) {
        $orden = strtoupper(substr(trim($linea), 0, 4));
        if ($orden === 'EHLO' || $orden === 'HELO') {
            fwrite($conexion, "250-smtp.prueba\r\n250 8BITMIME\r\n");
        } elseif ($orden === 'MAIL') {
            file_put_contents('/tmp/mailway-remitente/smtp.jsonl', json_encode(['mail' => trim($linea)]) . "\n", FILE_APPEND);
            $decir($estado['mail'] ?? '250 2.1.0 OK');
        } elseif ($orden === 'RCPT') {
            $decir('250 2.1.5 OK');
        } elseif ($orden === 'DATA') {
            $decir('354 Adelante');
            $datos = '';
            while (($l = fgets($conexion)) !== false && rtrim($l, "\r\n") !== '.') {
                $datos .= $l;
            }
            file_put_contents('/tmp/mailway-remitente/smtp.jsonl', json_encode(['data' => $datos]) . "\n", FILE_APPEND);
            $decir($estado['data'] ?? '250 2.0.0 OK');
        } elseif ($orden === 'QUIT') {
            $decir('221 2.0.0 Adiós');
            break;
        } else {
            $decir('250 2.0.0 OK');
        }
    }
    fclose($conexion);
}
PHP);

function estadoSmtp(array $estado): void
{
    file_put_contents(TMP . '/smtp.json', json_encode($estado));
    @unlink(TMP . '/smtp.jsonl');
}

/** @return array<int, array<string, string>> */
function conversacionSmtp(): array
{
    $lineas = is_file(TMP . '/smtp.jsonl') ? file(TMP . '/smtp.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES) : [];

    return array_map(static fn (string $l): array => json_decode($l, true), $lineas);
}

$procesos = [];
foreach ([[PUERTO_PANEL, ['-S', '127.0.0.1:' . PUERTO_PANEL, TMP . '/panel.php']], [PUERTO_SMTP, [TMP . '/smtp.php', (string) PUERTO_SMTP]]] as [$puerto, $argumentos]) {
    $procesos[] = proc_open(
        array_merge([\PHP_BINARY], $argumentos),
        [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
        $tuberias
    );
    for ($i = 0, $conexion = false; $i < 50 && !$conexion; $i++) {
        $conexion = @fsockopen('127.0.0.1', $puerto, $codigo, $error, 0.2);
        $conexion ? fclose($conexion) : usleep(100_000);
    }
    comprobar((bool) $conexion, "servidor de prueba escuchando en 127.0.0.1:{$puerto}");
}
register_shutdown_function(static function () use ($procesos): void {
    foreach ($procesos as $proceso) {
        if (is_resource($proceso)) {
            proc_terminate($proceso);
        }
    }
});
estadoPanel([]);
estadoSmtp([]);

/* ------------------------------ El complemento ------------------------------- */

$api = rcube_plugin_api::get_instance();
$rcmail->plugins = $api;
$avisos = [];

/** Instancia el complemento con estas variables de entorno, como lo haría Roundcube. */
function complemento(?string $panel, ?string $token = 'secreto-de-prueba'): mailway_remitente
{
    global $api, $avisos;
    $api->handlers = [];
    $api->register_hook('raise_error', static function (array $arg): array {
        $GLOBALS['avisos'][] = (string) ($arg['message'] ?? '');

        return $arg;
    });
    $avisos = [];
    putenv($panel === null ? 'MAILWAY_PANEL_INTERNAL_URL' : "MAILWAY_PANEL_INTERNAL_URL={$panel}");
    putenv($token === null ? 'MAILWAY_WEBMAIL_TOKEN' : "MAILWAY_WEBMAIL_TOKEN={$token}");
    $plugin = new mailway_remitente($api);
    $plugin->init();

    return $plugin;
}

/** Acceso de este usuario: login_after como en rcmail::login. */
function acceder(rcube_user $user): void
{
    global $api, $rcmail;
    $rcmail->set_user($user);
    $api->exec_hook('login_after', ['_task' => 'mail']);
}

/** Envío de verdad por rcube::deliver_message, como en rcmail_sendmail. */
function enviar(string $sobre, array $cabeceras, ?Mail_mime $mensaje = null): array
{
    global $rcmail;
    // Con las cabeceras en UTF-8, como rcmail_sendmail.
    $mensaje ??= new Mail_mime(['eol' => "\r\n", 'head_charset' => RCUBE_CHARSET, 'text_charset' => RCUBE_CHARSET]);
    $mensaje->headers($cabeceras + ['To' => 'destino@externo.test', 'Subject' => 'Prueba', 'Message-ID' => '<' . uniqid() . '@prueba>']);
    $mensaje->setTXTBody('Hola');
    // Una conexión por envío, cerrada con QUIT: el SMTP falso atiende una cada vez.
    if (is_object($rcmail->smtp)) {
        $rcmail->smtp->disconnect();
    }
    $rcmail->smtp = null;
    @unlink(TMP . '/smtp.jsonl');
    $error = null;
    $enviado = $rcmail->deliver_message($mensaje, $sobre, 'destino@externo.test', $error);

    return [$enviado, $error, conversacionSmtp()];
}

function textoDeError($error): string
{
    return is_array($error) ? rcmail::get_instance()->gettext($error['label']) : (string) $error;
}

$panel = 'http://127.0.0.1:' . PUERTO_PANEL;

// El nivel de identidades: 1 y 3 no dejan cambiar la dirección; 4, solo la firma.
foreach ([0 => 1, 1 => 1, 2 => 3, 3 => 3, 4 => 4] as $nivel => $esperado) {
    $rcmail->config->set('identities_level', $nivel);
    complemento(null);
    comprobar(
        $rcmail->config->get('identities_level') === $esperado,
        "identities_level {$nivel} queda en {$esperado} (la dirección de una identidad no se cambia)"
    );
}

// Textos: los mismos en los dos idiomas, y en español conforme a la guía.
$es = $en = [];
foreach (['es_ES' => &$es, 'en_US' => &$en] as $idioma => &$destino) {
    $labels = $messages = [];
    include $roundcubeDir . "/mailway_remitente/localization/{$idioma}.inc";
    $destino = $labels + $messages;
}
unset($destino);
comprobar(
    array_keys($es) === array_keys($en) && count($es) === 3,
    'los textos son los mismos en español y en inglés',
    implode(',', array_keys($es)) . ' / ' . implode(',', array_keys($en))
);
comprobar(
    !preg_grep('/\bse va a\b|\bpor favor\b|\bentrar\b/i', $es),
    'los textos en español no usan «se va a», «por favor» ni «entrar»'
);

/* --------------------- Direcciones del buzón y sus identidades ---------------- */

// Panel con el buzón en un cambio de dominio: usuario del motor anterior,
// dirección vigente nueva. Una identidad de otro cliente y otra de su empresa.
$ana = crearUsuario('ana@viejo.test');
$idPropia = crearIdentidad($ana, 'ana@nuevo.test', 'Ana', 'Firma de Ana');
$idLogin = crearIdentidad($ana, 'ana@viejo.test', 'Ana (anterior)');
$idAjena = crearIdentidad($ana, 'beto@otro-cliente.test', 'Banco Seguro', 'Firma falsa');
$idCompanera = crearIdentidad($ana, 'Luis@Nuevo.test', 'Luis');
estadoPanel(['cuentas' => ['ana@viejo.test' => [
    'login' => 'ana@viejo.test',
    'email' => 'ana@nuevo.test',
    'anteriores' => [],
    'otrasDirecciones' => ['ana@viejo.test'],
]]]);
complemento($panel);
acceder($ana);
$peticiones = peticionesPanel();
comprobar(
    count($peticiones) === 1 && $peticiones[0]['ruta'] === '/api/webmail/cuenta'
        && $peticiones[0]['token'] === 'secreto-de-prueba' && $peticiones[0]['cuerpo'] === ['user' => 'ana@viejo.test'],
    'al acceder pregunta al panel por el usuario de la sesión, con el token',
    json_encode($peticiones)
);
$sesion = $_SESSION[mailway_remitente::SESION] ?? [];
comprobar(
    ($sesion['principal'] ?? '') === 'ana@nuevo.test' && ($sesion['completo'] ?? false) === true
        && ($sesion['direcciones'] ?? []) === ['ana@nuevo.test', 'ana@viejo.test'],
    'las direcciones del buzón son la vigente y su usuario del motor',
    json_encode($sesion)
);
$tras = [];
foreach (identidades($ana) as $identidad) {
    $tras[(int) $identidad['identity_id']] = $identidad;
}
comprobar(
    count($tras) === 4 && $tras[$idPropia]['email'] === 'ana@nuevo.test' && $tras[$idLogin]['email'] === 'ana@viejo.test'
        && $tras[$idAjena]['email'] === 'ana@nuevo.test' && $tras[$idCompanera]['email'] === 'ana@nuevo.test',
    'las identidades con una dirección ajena (otro cliente, su empresa) pasan a la vigente; no se borra ninguna',
    json_encode(array_column($tras, 'email', 'identity_id'))
);
comprobar(
    $tras[$idAjena]['name'] === 'Banco Seguro' && $tras[$idAjena]['signature'] === 'Firma falsa',
    'la identidad corregida conserva su nombre y su firma'
);
comprobar(
    count($avisos) === 1 && str_contains($avisos[0], '2 identidades') && !str_contains($avisos[0], '@'),
    'el registro dice cuántas se han corregido, sin direcciones',
    implode(' | ', $avisos)
);

// Identidad nueva y cambio de una existente (identity_save las pasa por aquí).
$nueva = $api->exec_hook('identity_create', ['record' => ['email' => 'presidente@otro-cliente.test', 'name' => 'X'], 'login' => false]);
comprobar(($nueva['record']['email'] ?? '') === 'ana@nuevo.test', 'una identidad nueva nace con la dirección vigente del buzón');
$cambio = $api->exec_hook('identity_update', ['id' => $idAjena, 'record' => ['email' => 'beto@otro-cliente.test', 'name' => 'Y']]);
comprobar(($cambio['record']['email'] ?? '') === 'ana@nuevo.test', 'cambiar una identidad a una dirección ajena la deja en la vigente');
$cambio = $api->exec_hook('identity_update', ['id' => $idLogin, 'record' => ['email' => 'ANA@viejo.test', 'name' => 'Z']]);
comprobar(($cambio['record']['email'] ?? '') === 'ANA@viejo.test', 'una dirección del buzón (su usuario del motor) se respeta');

// Formulario: la dirección, sin poder cambiarla, y la explicación.
$formulario = ['addressing' => ['content' => ['email' => ['type' => 'text', 'size' => 40, 'disabled' => true]]]];
$form = $api->exec_hook('identity_form', ['form' => $formulario, 'record' => ['email' => 'beto@otro-cliente.test']]);
$html = (string) ($form['form']['addressing']['content']['email']['value'] ?? '');
comprobar(
    ($form['record']['email'] ?? '') === 'ana@nuevo.test' && str_contains($html, 'value="ana@nuevo.test"')
        && str_contains($html, 'disabled') && str_contains($html, 'name="_email"')
        && str_contains($html, 'Todas tus identidades envían desde tu dirección de correo.'),
    'el formulario muestra la dirección del buzón desactivada y por qué',
    $html
);
$form = $api->exec_hook('identity_form', ['form' => $formulario, 'record' => []]);
comprobar(
    str_contains((string) ($form['form']['addressing']['content']['email']['value'] ?? ''), 'value="ana@nuevo.test"'),
    'y en una identidad nueva, la vigente'
);

/* ---------------------------------- Envío ------------------------------------ */

[$enviado, $error, $smtp] = enviar('ana@nuevo.test', ['From' => 'Ana <ANA@Nuevo.test>']);
comprobar(
    $enviado === true && ($smtp[0]['mail'] ?? '') === 'MAIL FROM:<ana@nuevo.test>' && isset($smtp[1]['data']),
    'con su dirección en From (sin importar mayúsculas) se envía',
    json_encode([$error, $smtp])
);
[$enviado, $error, $smtp] = enviar('ana@viejo.test', ['From' => 'Ana <ana@viejo.test>', 'Sender' => 'ana@viejo.test']);
comprobar($enviado === true && $smtp !== [], 'con su usuario del motor en From y en Sender, también', json_encode([$error, $smtp]));

$ajenos = [
    'From de otro cliente' => ['ana@nuevo.test', ['From' => 'Banco <avisos@banco.test>']],
    'From de su empresa' => ['ana@nuevo.test', ['From' => 'luis@nuevo.test']],
    'dos autores' => ['ana@nuevo.test', ['From' => 'ana@nuevo.test, jefe@nuevo.test']],
    'Sender ajeno' => ['ana@nuevo.test', ['From' => 'ana@nuevo.test', 'Sender' => 'otro@banco.test']],
    'grupo vacío' => ['ana@nuevo.test', ['From' => 'Sin remitente:;']],
    'sobre y From ajenos y iguales' => ['beto@otro-cliente.test', ['From' => 'beto@otro-cliente.test']],
];
foreach ($ajenos as $caso => [$sobre, $cabeceras]) {
    [$enviado, $error, $smtp] = enviar($sobre, $cabeceras);
    comprobar(
        $enviado === false && $smtp === [] && ($error['label'] ?? '') === 'mailway_remitente.ajeno',
        "{$caso}: no se envía (ni llega al motor) y se explica",
        json_encode([$enviado, $error, $smtp])
    );
}
comprobar(
    textoDeError(['label' => 'mailway_remitente.ajeno']) === 'Solo puedes enviar desde tu propia dirección de correo. Elige una de tus identidades en «De» y vuelve a enviarlo.',
    'el mensaje de error es el del complemento, en español'
);
comprobar(
    count(array_filter($avisos, static fn (string $a): bool => str_contains($a, 'se ha bloqueado un envío'))) === count($ajenos)
        && !preg_grep('/@/', $avisos),
    'cada envío bloqueado queda en el registro, sin direcciones'
);

// Redirigir conserva el From original: no se envía.
$redirigir = new rcmail_resend_mail(['bounce_headers' => ['Resent-From' => 'ana@nuevo.test']]);
$hook = $api->exec_hook('message_before_send', ['message' => $redirigir, 'from' => 'ana@nuevo.test', 'mailto' => 'x@externo.test', 'options' => []]);
comprobar(
    !empty($hook['abort']) && ($hook['error']['label'] ?? '') === 'mailway_remitente.redirigir'
        && str_contains(textoDeError($hook['error']), 'Usa «Reenviar»'),
    'Redirigir no se envía y se explica que use «Reenviar»'
);

// El rechazo del motor (si llega) se explica igual.
estadoSmtp(['data' => '550 5.7.1 El remitente (From) tiene que ser tu propia direccion de correo.']);
[$enviado, $error] = enviar('ana@nuevo.test', ['From' => 'ana@nuevo.test']);
comprobar(
    $enviado === false && ($error['label'] ?? '') === 'mailway_remitente.ajeno',
    'el rechazo del motor en DATA (550 5.7.1) se traduce al mismo mensaje',
    json_encode($error)
);
estadoSmtp(['mail' => '501 5.5.4 You are not allowed to send from this address.']);
[$enviado, $error] = enviar('ana@nuevo.test', ['From' => 'ana@nuevo.test']);
comprobar(
    $enviado === false && ($error['label'] ?? '') === 'mailway_remitente.ajeno',
    'y el de MAIL FROM (501 5.5.4), también',
    json_encode($error)
);
estadoSmtp(['data' => '552 5.3.4 Message too big']);
[$enviado, $error] = enviar('ana@nuevo.test', ['From' => 'ana@nuevo.test']);
comprobar(
    $enviado === false && ($error['label'] ?? '') === 'smtperror',
    'otro error del motor se queda como el de Roundcube',
    json_encode($error)
);
estadoSmtp([]);

// Un dominio internacional: Roundcube guarda la dirección en ASCII.
$idn = crearUsuario('eva@xn--caf-dma.test');
crearIdentidad($idn, 'eva@xn--caf-dma.test', 'Eva');
estadoPanel(['cuentas' => ['eva@xn--caf-dma.test' => ['login' => 'eva@xn--caf-dma.test', 'email' => 'eva@xn--caf-dma.test']]]);
complemento($panel);
acceder($idn);
[$enviado, $error] = enviar('eva@xn--caf-dma.test', ['From' => 'Eva <eva@café.test>']);
comprobar($enviado === true, 'con un dominio internacional (en Unicode en From) se envía', json_encode($error));

/* ------------------------- Sin respuesta segura del panel --------------------- */

// 404: el panel no conoce el buzón; vale el usuario de la sesión.
$sofia = crearUsuario('sofia@suelto.test');
$idSofia = crearIdentidad($sofia, 'otra@suelto.test', 'Sofía');
estadoPanel(['cuentas' => []]);
complemento($panel);
acceder($sofia);
comprobar(
    ($_SESSION[mailway_remitente::SESION]['direcciones'] ?? []) === ['sofia@suelto.test']
        && $sofia->get_identity($idSofia)['email'] === 'sofia@suelto.test',
    'si el panel no conoce el buzón (404), vale el usuario de la sesión',
    json_encode($_SESSION[mailway_remitente::SESION] ?? null)
);

// 409 mientras cambia el usuario del buzón: no se toca ninguna identidad, sin
// aviso; el envío solo exige que From sea el sobre (el motor exige el resto).
$olga = crearUsuario('olga@cambio.test');
$idOlga = crearIdentidad($olga, 'ajena@otro.test', 'Olga');
estadoPanel(['codigo' => 409, 'crudo' => '{"error":"El buzón está cambiando de usuario.","code":"cambio_en_curso"}']);
complemento($panel);
acceder($olga);
comprobar(
    ($_SESSION[mailway_remitente::SESION]['completo'] ?? true) === false && $olga->get_identity($idOlga)['email'] === 'ajena@otro.test' && $avisos === [],
    'con el panel en 409 no se corrige ninguna identidad ni se avisa',
    implode(' | ', $avisos)
);
[$enviado] = enviar('olga@cambio.test', ['From' => 'olga@cambio.test']);
[$ajeno, $error] = enviar('olga@cambio.test', ['From' => 'jefa@otro.test']);
comprobar(
    $enviado === true && $ajeno === false && ($error['label'] ?? '') === 'mailway_remitente.ajeno',
    'y el envío sigue exigiendo que From sea la dirección del sobre'
);

// ready: no vuelve a preguntar antes de cinco minutos; después, sí.
estadoPanel(['cuentas' => ['olga@cambio.test' => ['login' => 'olga@cambio.test', 'email' => 'olga@cambio.test']]]);
$api->exec_hook('ready', ['task' => 'mail', 'action' => '']);
comprobar(peticionesPanel() === [], 'no vuelve a preguntar al panel antes de cinco minutos');
$_SESSION[mailway_remitente::SESION]['en'] = time() - 301;
$api->exec_hook('ready', ['task' => 'mail', 'action' => '']);
comprobar(
    count(peticionesPanel()) === 1 && ($_SESSION[mailway_remitente::SESION]['completo'] ?? false) === true
        && $olga->get_identity($idOlga)['email'] === 'olga@cambio.test',
    'a los cinco minutos pregunta otra vez y corrige las identidades'
);
$api->exec_hook('ready', ['task' => 'mail', 'action' => '']);
comprobar(count(peticionesPanel()) === 1, 'con la respuesta completa no vuelve a preguntar');

// Sesiones abiertas antes de desplegar esto: sin datos, pregunta en ready.
unset($_SESSION[mailway_remitente::SESION]);
estadoPanel(['cuentas' => ['olga@cambio.test' => ['login' => 'olga@cambio.test', 'email' => 'olga@cambio.test']]]);
$api->exec_hook('ready', ['task' => 'mail', 'action' => '']);
comprobar(count(peticionesPanel()) === 1 && !empty($_SESSION[mailway_remitente::SESION]['completo']), 'una sesión abierta antes de desplegarlo pregunta al panel en la siguiente petición');

// Token rechazado, respuesta que no es JSON o sin dirección válida: no se sabe.
foreach ([
    'token rechazado (401)' => [['cuentas' => []], 'otro-token', 'revisa MAILWAY_WEBMAIL_TOKEN'],
    'respuesta que no es JSON' => [['crudo' => '<html>no</html>'], 'secreto-de-prueba', 'no es válida'],
    'respuesta sin dirección' => [['crudo' => '{"login":"sin-arroba","email":"x"}'], 'secreto-de-prueba', 'no es válida'],
] as $caso => [$estado, $token, $motivo]) {
    estadoPanel($estado);
    complemento($panel, $token);
    acceder($olga);
    comprobar(
        ($_SESSION[mailway_remitente::SESION]['completo'] ?? true) === false && count($avisos) === 1
            && str_contains($avisos[0], $motivo) && !str_contains($avisos[0], 'otro-token'),
        "{$caso}: no se toca nada y queda en el registro, sin el token",
        implode(' | ', $avisos)
    );
}

// Sin panel configurado: el usuario de la sesión, sin preguntar.
estadoPanel([]);
complemento(null, null);
acceder($sofia);
comprobar(
    peticionesPanel() === [] && ($_SESSION[mailway_remitente::SESION]['direcciones'] ?? []) === ['sofia@suelto.test'],
    'sin MAILWAY_PANEL_INTERNAL_URL vale el usuario de la sesión, sin preguntar'
);

// Un usuario que no es una dirección (administración del motor): nada que corregir.
$admin = crearUsuario('admin');
$idAdmin = crearIdentidad($admin, 'cualquiera@externo.test', 'Admin');
complemento(null, null);
acceder($admin);
[$enviado] = enviar('cualquiera@externo.test', ['From' => 'cualquiera@externo.test']);
comprobar(
    ($_SESSION[mailway_remitente::SESION]['completo'] ?? true) === false && $admin->get_identity($idAdmin)['email'] === 'cualquiera@externo.test' && $enviado === true,
    'un usuario que no es una dirección no corrige nada y envía si From es el sobre (el motor decide)'
);

// Al acceder, mailway_cuentas ya ha preguntado al panel con lo tecleado: se
// usa su respuesta (una sola consulta por acceso).
require_once $roundcubeDir . '/mailway_cuentas/datos.php';
require_once $roundcubeDir . '/mailway_cuentas/mailway_cuentas.php';
$rosa = crearUsuario('rosa@viejo.test');
$idRosa = crearIdentidad($rosa, 'falsa@otro.test', 'Rosa');
estadoPanel(['cuentas' => []]);
complemento($panel);
mailway_cuentas::$respuesta = ['login' => 'Rosa@Viejo.test', 'email' => 'rosa@nuevo.test', 'anteriores' => [], 'otrasDirecciones' => ['rosa@viejo.test']];
acceder($rosa);
comprobar(
    peticionesPanel() === [] && ($_SESSION[mailway_remitente::SESION]['direcciones'] ?? []) === ['rosa@nuevo.test', 'rosa@viejo.test']
        && $rosa->get_identity($idRosa)['email'] === 'rosa@nuevo.test',
    'al acceder usa la respuesta que ya ha recibido mailway_cuentas, sin volver a preguntar',
    json_encode([peticionesPanel(), $_SESSION[mailway_remitente::SESION] ?? null])
);
foreach ([
    'mailway_cuentas no ha tenido respuesta' => null,
    'la respuesta de mailway_cuentas es de otro usuario' => ['login' => 'otra@viejo.test', 'email' => 'otra@nuevo.test'],
] as $caso => $respuesta) {
    $rosa->update_identity($idRosa, ['email' => 'falsa@otro.test']);
    mailway_cuentas::$respuesta = $respuesta;
    acceder($rosa);
    comprobar(
        peticionesPanel() === [] && ($_SESSION[mailway_remitente::SESION]['completo'] ?? true) === false
            && $rosa->get_identity($idRosa)['email'] === 'falsa@otro.test',
        "si {$caso}, no se toca nada ni se pregunta al acceder (ready lo hará más tarde)"
    );
}
mailway_cuentas::$respuesta = false;

// El panel colgado: el acceso no espera más de 2 s. Va el último: el servidor
// integrado de PHP atiende una petición cada vez.
estadoPanel(['dormir' => 6, 'cuentas' => []]);
complemento($panel);
$inicio = microtime(true);
acceder($sofia);
$espera = microtime(true) - $inicio;
comprobar(
    $espera < 3.5 && ($_SESSION[mailway_remitente::SESION]['completo'] ?? true) === false && count($avisos) === 1,
    'con el panel colgado el acceso sigue tras el plazo de 2 s',
    sprintf('%.2f s', $espera)
);

/* ---------------------------------- Final ----------------------------------- */

foreach (['panel.php', 'panel.json', 'peticiones.jsonl', 'smtp.php', 'smtp.json', 'smtp.jsonl', 'config/config.inc.php', 'roundcube.db'] as $fichero) {
    @unlink(TMP . '/' . $fichero);
}
foreach (array_keys($enlaces) as $nombre) {
    @unlink(TMP . "/plugins/{$nombre}");
}
array_map('unlink', glob(TMP . '/registros/*') ?: []);
@rmdir(TMP . '/registros');
@rmdir(TMP . '/config');
@rmdir(TMP . '/plugins');
if ($fallos > 0) {
    echo "FALLO: {$fallos} comprobaciones del complemento mailway_remitente han fallado.\n";
    exit(1);
}
echo 'OK: complemento mailway_remitente con Roundcube ' . RCMAIL_VERSION . "\n";
exit(0);
