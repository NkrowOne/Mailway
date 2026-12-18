<?php

/*
 * Prueba del complemento mailway_cuentas con la imagen real de Roundcube.
 *
 * Usa la biblioteca de la imagen (rcube_db, rcube_user, rcube_plugin_api y el
 * cliente HTTP de rcube) y su esquema SQLite (SQL/sqlite.initial.sql) sobre
 * una base desechable en /tmp. El panel de Mailway se simula con el servidor
 * integrado de PHP en 127.0.0.1, dentro del mismo contenedor y sin red. Al
 * final entra como un navegador por el index.php de la imagen (servidor
 * integrado de PHP, configuración de producción mailway.php e IMAP falso):
 * rcmail::login, rcube_user::create y los ganchos tal y como los ejecuta el
 * webmail.
 *
 * Lo que más importa: nada se escribe en la base antes de que el IMAP acepte
 * la contraseña (ni en authenticate ni con una contraseña errónea), y tras un
 * acceso correcto la sesión queda en la fila trasladada, no en la que
 * Roundcube acababa de crear. La misma comprobación con un Stalwart y un
 * Roundcube enteros está en deploy/prueba-cambio-dominio.py.
 *
 *   docker run --rm -v "$PWD/deploy/roundcube:/opt/mailway-rc:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-rc/pruebas/mailway_cuentas.php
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

// Con «php» como orden, el punto de entrada de la imagen no copia Roundcube a
// /var/www/html (solo lo hace al arrancar Apache): se usa la copia de origen.
$raiz = getenv('MAILWAY_ROUNDCUBE_DIR')
    ?: (is_file('/var/www/html/program/include/iniset.php') ? '/var/www/html' : '/usr/src/roundcubemail');
define('INSTALL_PATH', rtrim($raiz, '/') . '/');
// Los avisos que el complemento manda al registro se recogen abajo (gancho
// raise_error) en vez de ensuciar la salida.
define('ROUNDCUBE_STDERR_DISABLE', true);
require_once INSTALL_PATH . 'program/include/iniset.php';

$complemento = dirname(__DIR__) . '/mailway_cuentas';
require_once $complemento . '/datos.php';
require_once $complemento . '/mailway_cuentas.php';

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

/* ------------------------------ Base de Roundcube ---------------------------- */

const HOST = 'mailway-mail';
$base = '/tmp/mailway-cuentas-prueba.db';
@unlink($base);
$rcube = rcube::get_instance();
$rcube->config->set('db_dsnw', 'sqlite:///' . $base . '?mode=0600');
$rcube->config->set('imap_host', 'ssl://mailway-mail:993');
$db = $rcube->get_dbh();
// El driver SQLite de Roundcube crea el esquema (SQL/sqlite.initial.sql de la
// imagen) al conectar con una base vacía, igual que en el webmail.
$esquema = RCUBE_INSTALL_PATH . 'SQL/sqlite.initial.sql';
$db->db_connect('w');
$tablas = $db->is_connected() ? (array) $db->list_tables() : [];
if (!is_file($esquema) || array_diff(['users', 'identities', 'contacts'], $tablas)) {
    echo "FALLO: no se ha podido crear el esquema de Roundcube ({$esquema}): " . ($db->is_error() ?: 'faltan tablas') . "\n";
    exit(2);
}
echo 'OK: esquema SQLite de Roundcube ' . RCMAIL_VERSION . " ({$esquema})\n";

function crearUsuario(string $usuario, string $host = HOST, array $preferencias = ['timezone' => 'Europe/Madrid']): int
{
    global $db;
    $db->query(
        'INSERT INTO ' . $db->table_name('users', true)
        . ' (`username`, `mail_host`, `created`, `preferences`) VALUES (?, ?, ' . $db->now() . ', ?)',
        $usuario,
        $host,
        serialize($preferencias)
    );

    return (int) $db->insert_id('users');
}

function crearIdentidad(int $userId, string $email, bool $predeterminada, string $firma = ''): int
{
    global $db;
    $db->query(
        'INSERT INTO ' . $db->table_name('identities', true)
        . ' (`user_id`, `changed`, `standard`, `name`, `email`, `signature`, `html_signature`)'
        . ' VALUES (?, ' . $db->now() . ', ?, ?, ?, ?, ?)',
        $userId,
        $predeterminada ? 1 : 0,
        'Nombre ' . $userId,
        $email,
        $firma,
        $firma !== '' ? 1 : 0
    );

    return (int) $db->insert_id('identities');
}

function crearContacto(int $userId, string $email): void
{
    global $db;
    $db->query(
        'INSERT INTO ' . $db->table_name('contacts', true)
        . ' (`user_id`, `changed`, `name`, `email`, `vcard`, `words`) VALUES (?, ' . $db->now() . ', ?, ?, ?, ?)',
        $userId,
        'Contacto',
        $email,
        "BEGIN:VCARD\nVERSION:3.0\nFN:Contacto\nEMAIL:{$email}\nEND:VCARD",
        " contacto {$email}"
    );
}

function contar(string $tabla, string $donde = '1 = 1', ...$parametros): int
{
    global $db;
    $resultado = $db->query('SELECT COUNT(*) AS n FROM ' . $db->table_name($tabla, true) . " WHERE {$donde}", ...$parametros);

    return (int) ($db->fetch_assoc($resultado)['n'] ?? -1);
}

function usuarioDe(int $userId): ?string
{
    global $db;
    $fila = $db->fetch_assoc($db->query(
        'SELECT `username` FROM ' . $db->table_name('users', true) . ' WHERE `user_id` = ?',
        $userId
    ));

    return $fila['username'] ?? null;
}

function identidad(int $identityId): array
{
    global $db;

    return $db->fetch_assoc($db->query(
        'SELECT * FROM ' . $db->table_name('identities', true) . ' WHERE `identity_id` = ?',
        $identityId
    )) ?: [];
}

/** La tabla users entera, columna a columna: para comprobar que algo no la ha tocado. */
function volcadoUsuarios(): string
{
    global $db;
    $filas = [];
    $resultado = $db->query('SELECT * FROM ' . $db->table_name('users', true) . ' ORDER BY `user_id`');
    while ($fila = $db->fetch_assoc($resultado)) {
        $filas[] = $fila;
    }

    return json_encode($filas);
}

/**
 * Lo que hace rcmail::login() con la contraseña ya aceptada por el IMAP: busca
 * la fila del usuario, la crea si no existe (rcube_user::create, con su
 * identidad) y abre la sesión con ella. Después Roundcube ejecuta login_after.
 */
function abrirSesion(string $usuario): rcube_user
{
    global $rcube;
    $user = rcube_user::query($usuario, HOST);
    if ($user) {
        $user->touch();
    } else {
        $user = rcube_user::create($usuario, HOST);
    }
    $rcube->set_user($user);
    $_SESSION['user_id'] = $user->ID;
    $_SESSION['username'] = $user->data['username'];

    return $user;
}

/* -------------------------------- trasladarFila ------------------------------ */

$ana = crearUsuario('ana@viejo.test');
crearIdentidad($ana, 'ana@viejo.test', true, '<b>Ana</b> · Firma');
crearContacto($ana, 'cliente@externo.test');
crearContacto($ana, 'proveedor@externo.test');
$filas = contar('users');

$r = mailway_cuentas_datos::trasladarFila($db, HOST, 'ana@nuevo.test', ['ana@viejo.test']);
comprobar($r === 'trasladada', 'trasladarFila traslada la fila del usuario anterior al vigente', $r);
comprobar(usuarioDe($ana) === 'ana@nuevo.test', 'la fila conserva su user_id con el usuario nuevo', (string) usuarioDe($ana));
comprobar(contar('contacts', '`user_id` = ?', $ana) === 2, 'los contactos siguen con la misma fila');
comprobar(contar('users') === $filas, 'no se crea ni se borra ninguna fila de users');
$r = mailway_cuentas_datos::trasladarFila($db, HOST, 'ana@nuevo.test', ['ana@viejo.test']);
comprobar($r === 'sin_cambios', 'repetir el traslado no cambia nada', $r);
comprobar(usuarioDe($ana) === 'ana@nuevo.test', 'la fila sigue con el usuario nuevo tras repetir');

// El titular ya había entrado con la dirección nueva: Roundcube le creó una
// fila vacía, que se aparta (nunca se borra).
$luis = crearUsuario('luis@viejo.test');
crearIdentidad($luis, 'luis@viejo.test', true);
crearContacto($luis, 'cliente@externo.test');
$luisVacio = crearUsuario('luis@nuevo.test');
crearIdentidad($luisVacio, 'luis@nuevo.test', true);
$filas = contar('users');
$identidades = contar('identities');
$r = mailway_cuentas_datos::trasladarFila($db, HOST, 'luis@nuevo.test', ['luis@viejo.test']);
comprobar($r === 'trasladada_apartando', 'con fila del usuario vigente, la aparta y traslada la anterior', $r);
comprobar(usuarioDe($luis) === 'luis@nuevo.test', 'la fila con los datos pasa al usuario vigente');
comprobar(
    usuarioDe($luisVacio) === 'luis@nuevo.test#apartado-' . $luisVacio,
    'la fila que estorbaba queda apartada como <usuario>#apartado-<id>',
    (string) usuarioDe($luisVacio)
);
comprobar(contar('users') === $filas && contar('identities') === $identidades, 'apartar no borra filas ni identidades');
comprobar(contar('contacts', '`user_id` = ?', $luis) === 1, 'los contactos de la fila trasladada siguen');
$r = mailway_cuentas_datos::trasladarFila($db, HOST, 'luis@nuevo.test', ['luis@viejo.test']);
comprobar($r === 'sin_cambios' && usuarioDe($luisVacio) === 'luis@nuevo.test#apartado-' . $luisVacio, 'repetir tras apartar no cambia nada', $r);

// Otro servidor IMAP, el propio usuario como «anterior» o nada que trasladar.
$otroHost = crearUsuario('marta@viejo.test', 'otro-servidor');
$r = mailway_cuentas_datos::trasladarFila($db, HOST, 'marta@nuevo.test', ['marta@viejo.test']);
comprobar($r === 'sin_cambios' && usuarioDe($otroHost) === 'marta@viejo.test', 'no toca filas de otro servidor IMAP', $r);
comprobar(
    mailway_cuentas_datos::trasladarFila($db, HOST, 'ana@nuevo.test', ['ana@nuevo.test', 'no-es-una-direccion']) === 'sin_cambios'
        && mailway_cuentas_datos::trasladarFila($db, HOST, 'ana@nuevo.test', []) === 'sin_cambios'
        && mailway_cuentas_datos::trasladarFila($db, '', 'ana@nuevo.test', ['ana@viejo.test']) === 'sin_cambios',
    'sin un anterior válido distinto del vigente no hace nada'
);

// Un usuario largo: el nombre apartado no pasa de los 128 de users.username.
$largo = str_repeat('a', 110) . '@nuevo.test';
$largoViejo = crearUsuario(str_repeat('a', 110) . '@viejo.test');
$largoVacio = crearUsuario($largo);
$r = mailway_cuentas_datos::trasladarFila($db, HOST, $largo, [str_repeat('a', 110) . '@viejo.test']);
$apartado = (string) usuarioDe($largoVacio);
comprobar(
    $r === 'trasladada_apartando' && strlen($apartado) <= 128 && str_ends_with($apartado, '#apartado-' . $largoVacio)
        && usuarioDe($largoViejo) === $largo,
    'el nombre apartado se recorta a 128 caracteres y conserva el id',
    $apartado
);

/* --------------------------- esElUsuario y pasarSesion ----------------------- */

// Tras un acceso correcto, rcmail::login() ha abierto la sesión con la fila del
// usuario vigente (aquí, vacía) y el traslado la aparta: la sesión tiene que
// pasar a la trasladada.
$noe = crearUsuario('noe@viejo.test', HOST, ['mailway_prueba' => 'de la fila anterior']);
crearContacto($noe, 'cliente@externo.test');
$noeVacia = crearUsuario('noe@nuevo.test', HOST, ['mailway_prueba' => 'de la fila vacía']);
$db->query('UPDATE ' . $db->table_name('users', true) . ' SET `last_login` = ? WHERE `user_id` = ?', '2020-01-02 03:04:05', $noe);
$sesion = new rcube_user($noeVacia);
$rcube->set_user($sesion);
$_SESSION['user_id'] = $noeVacia;
$_SESSION['username'] = 'noe@nuevo.test';

comprobar(
    mailway_cuentas_datos::esElUsuario($sesion, 'noe@nuevo.test')
        && mailway_cuentas_datos::esElUsuario($sesion, ' Noe@Nuevo.test ')
        && !mailway_cuentas_datos::esElUsuario($sesion, 'noe@viejo.test')
        && !mailway_cuentas_datos::esElUsuario($sesion, '')
        && !mailway_cuentas_datos::esElUsuario(new rcube_user(), 'noe@nuevo.test'),
    'esElUsuario: solo la fila del usuario que dio el panel (sin distinguir mayúsculas)'
);
$enIdn = new rcube_user(null, ['user_id' => 999999, 'username' => 'ana@xn--espaa-rta.test', 'mail_host' => HOST, 'language' => null, 'preferences' => '']);
comprobar(
    mailway_cuentas_datos::esElUsuario($enIdn, 'ana@españa.test') && mailway_cuentas_datos::esElUsuario($enIdn, 'ana@xn--espaa-rta.test'),
    'esElUsuario: un dominio con «ñ» se compara en ASCII, como lo guarda rcmail::login'
);

comprobar(
    mailway_cuentas_datos::pasarSesion($rcube, $sesion) === null && $_SESSION['user_id'] === $noeVacia && $rcube->user === $sesion,
    'pasarSesion no hace nada si la sesión ya está en la fila de su usuario'
);
$r = mailway_cuentas_datos::trasladarFila($db, (string) $sesion->data['mail_host'], (string) $sesion->data['username'], ['noe@viejo.test']);
$pasado = mailway_cuentas_datos::pasarSesion($rcube, $sesion);
comprobar(
    $r === 'trasladada_apartando' && $pasado instanceof rcube_user && $pasado->ID === $noe && $pasado->get_username() === 'noe@nuevo.test',
    'pasarSesion devuelve el usuario de la fila trasladada',
    $r . ' ' . json_encode($pasado ? $pasado->data : null)
);
comprobar($rcube->user === $pasado && $_SESSION['user_id'] === $noe, 'la petición y la sesión quedan en la fila trasladada', json_encode($_SESSION));
comprobar($_SESSION['username'] === 'noe@nuevo.test', 'el usuario de la sesión, con el que se entra en el IMAP, no cambia');
comprobar(
    $rcube->config->get('mailway_prueba') === 'de la fila anterior',
    'las preferencias en vigor son las de la fila trasladada',
    (string) $rcube->config->get('mailway_prueba')
);
$ultimo = (string) ($db->fetch_assoc($db->query(
    'SELECT `last_login` FROM ' . $db->table_name('users', true) . ' WHERE `user_id` = ?',
    $noe
))['last_login'] ?? '');
comprobar($ultimo !== '' && !str_starts_with($ultimo, '2020-'), 'y su último acceso queda al día', $ultimo);
comprobar(
    usuarioDe($noeVacia) === 'noe@nuevo.test#apartado-' . $noeVacia && contar('contacts', '`user_id` = ?', $noe) === 1,
    'la fila con la que se abrió la sesión queda apartada y los contactos, con la trasladada'
);
comprobar(mailway_cuentas_datos::pasarSesion($rcube, $pasado) === null && $_SESSION['user_id'] === $noe, 'repetir pasarSesion no cambia nada');
// Dos accesos a la vez del mismo buzón: el segundo abrió la sesión con la fila
// vacía antes de que el primero la apartara (en memoria conserva su usuario).
$rcube->set_user($sesion);
$_SESSION['user_id'] = $noeVacia;
$r = mailway_cuentas_datos::trasladarFila($db, (string) $sesion->data['mail_host'], (string) $sesion->data['username'], ['noe@viejo.test']);
$otra = mailway_cuentas_datos::pasarSesion($rcube, $sesion);
comprobar(
    $r === 'sin_cambios' && $otra instanceof rcube_user && $otra->ID === $noe && $_SESSION['user_id'] === $noe,
    'un acceso simultáneo cuya fila apartó el otro también pasa a la trasladada',
    $r
);
comprobar(
    mailway_cuentas_datos::pasarSesion($rcube, new rcube_user()) === null,
    'sin una fila en la sesión no hace nada'
);

/* ---------------------------- actualizarIdentidades -------------------------- */

$eva = crearUsuario('eva@viejo.test');
$evaPrincipal = crearIdentidad($eva, 'eva@viejo.test', true, '<p>Eva Pérez</p><p>Dirección</p>');
$evaInfo = crearIdentidad($eva, 'info@viejo.test', false);
$antes = identidad($evaPrincipal);
$usuarioEva = new rcube_user($eva);
$cambio = mailway_cuentas_datos::actualizarIdentidades($usuarioEva, 'eva@nuevo.test', ['eva@viejo.test']);
$despues = identidad($evaPrincipal);
comprobar($cambio === true && $despues['email'] === 'eva@nuevo.test', 'la identidad predeterminada pasa a la dirección vigente', json_encode($despues));
comprobar(
    $despues['name'] === $antes['name'] && $despues['signature'] === $antes['signature']
        && (int) $despues['html_signature'] === 1 && (int) $despues['standard'] === 1,
    'conserva el nombre, la firma HTML y que es la predeterminada'
);
comprobar(identidad($evaInfo)['email'] === 'info@viejo.test', 'no toca otras identidades');
$repetido = mailway_cuentas_datos::actualizarIdentidades(new rcube_user($eva), 'eva@nuevo.test', ['eva@viejo.test']);
comprobar($repetido === false && identidad($evaPrincipal) == $despues, 'la segunda vez no cambia nada');
// Volver al dominio anterior: la misma regla en sentido contrario.
$vuelta = mailway_cuentas_datos::actualizarIdentidades(new rcube_user($eva), 'eva@viejo.test', ['eva@nuevo.test']);
comprobar($vuelta === true && identidad($evaPrincipal)['email'] === 'eva@viejo.test', 'al volver, la identidad recupera la dirección anterior');

// La predeterminada es otra (un alias): cambia la primera con la dirección anterior.
$pau = crearUsuario('pau@viejo.test');
$pauAlias = crearIdentidad($pau, 'ventas@viejo.test', true);
$pauPropia = crearIdentidad($pau, 'pau@viejo.test', false, 'Pau');
$cambio = mailway_cuentas_datos::actualizarIdentidades(new rcube_user($pau), 'pau@nuevo.test', ['pau@viejo.test']);
comprobar(
    $cambio === true && identidad($pauPropia)['email'] === 'pau@nuevo.test' && identidad($pauAlias)['email'] === 'ventas@viejo.test',
    'si la predeterminada no es del buzón, cambia la primera que lo es'
);
$usuarioSinDatos = mailway_cuentas_datos::actualizarIdentidades(new rcube_user($pau), 'pau@nuevo.test', []);
comprobar($usuarioSinDatos === false, 'sin direcciones anteriores no hace nada');

/* ---------------------------- La respuesta del panel ------------------------- */

comprobar(
    mailway_cuentas_datos::validarRespuesta([
        'login' => 'Ana@Viejo.test', 'email' => 'ana@nuevo.test', 'anteriores' => [], 'otrasDirecciones' => ['ana@viejo.test', 7],
    ]) === ['login' => 'ana@viejo.test', 'email' => 'ana@nuevo.test', 'anteriores' => [], 'otrasDirecciones' => ['ana@viejo.test']],
    'la respuesta del panel se valida y se pasa a minúsculas'
);
comprobar(
    mailway_cuentas_datos::validarRespuesta(null) === null
        && mailway_cuentas_datos::validarRespuesta(['login' => 'sin-arroba', 'email' => 'a@b.test']) === null
        && mailway_cuentas_datos::validarRespuesta(['login' => "a@b.test\nX: y", 'email' => 'a@b.test']) === null,
    'una respuesta sin la forma esperada se descarta'
);

/* ------------------- El complemento con un panel simulado -------------------- */

$puerto = 18765;
$estadoPanel = '/tmp/mailway-cuentas-panel.json';
$registroPanel = '/tmp/mailway-cuentas-peticiones.jsonl';
$enrutador = '/tmp/mailway-cuentas-panel.php';
@unlink($registroPanel);
// El panel simulado contesta según el fichero de estado y anota cada petición.
file_put_contents($enrutador, <<<'PHP'
<?php
$estado = json_decode((string) @file_get_contents('/tmp/mailway-cuentas-panel.json'), true) ?: [];
$cuerpo = (string) file_get_contents('php://input');
file_put_contents('/tmp/mailway-cuentas-peticiones.jsonl', json_encode([
    'metodo' => $_SERVER['REQUEST_METHOD'],
    'ruta' => $_SERVER['REQUEST_URI'],
    'token' => $_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? null,
    'tipo' => $_SERVER['CONTENT_TYPE'] ?? $_SERVER['HTTP_CONTENT_TYPE'] ?? null,
    'cuerpo' => json_decode($cuerpo, true),
]) . "\n", FILE_APPEND);
if (($_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? '') !== 'secreto-de-prueba') {
    http_response_code(401);
    echo '{"error":"El token del webmail no es válido.","code":"webmail_token_invalid"}';
    return;
}
$usuario = json_decode($cuerpo, true)['user'] ?? '';
if (isset($estado['dormir'])) {
    sleep((int) $estado['dormir']);
}
if (isset($estado['crudo'])) {
    http_response_code((int) ($estado['codigo'] ?? 200));
    echo $estado['crudo'];
    return;
}
if (!isset($estado['cuentas'][$usuario])) {
    http_response_code(404);
    echo '{"error":"No hay ningún buzón con esa dirección o ese usuario.","code":"not_found"}';
    return;
}
header('Content-Type: application/json');
echo json_encode($estado['cuentas'][$usuario]);
PHP);

function estadoPanel(array $estado): void
{
    file_put_contents('/tmp/mailway-cuentas-panel.json', json_encode($estado));
}

/** @return array<int, array<string, mixed>> */
function peticionesPanel(): array
{
    $lineas = is_file('/tmp/mailway-cuentas-peticiones.jsonl')
        ? file('/tmp/mailway-cuentas-peticiones.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES)
        : [];

    return array_map(static fn (string $l): array => json_decode($l, true), $lineas);
}

estadoPanel([]);
$servidor = proc_open(
    [\PHP_BINARY, '-S', "127.0.0.1:{$puerto}", $enrutador],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
    $tuberias
);
register_shutdown_function(static function () use ($servidor): void {
    if (is_resource($servidor)) {
        proc_terminate($servidor);
    }
});
for ($i = 0; $i < 50; $i++) {
    $conexion = @fsockopen('127.0.0.1', $puerto, $codigo, $error, 0.2);
    if ($conexion) {
        fclose($conexion);
        break;
    }
    usleep(100_000);
}
comprobar(isset($conexion) && $conexion !== false, "panel simulado escuchando en 127.0.0.1:{$puerto}");

// Los avisos del complemento al registro de errores, para comprobarlos.
$avisos = [];
$api = rcube_plugin_api::get_instance();
// Como en el webmail (rcmail), los ganchos van por la API de complementos real:
// rcube sin más usa una ficticia y raise_error no llegaría al gancho de abajo.
$rcube->plugins = $api;

function reiniciarGanchos(): void
{
    global $api, $avisos;
    $api->handlers = [];
    $api->register_hook('raise_error', static function (array $arg): array {
        $GLOBALS['avisos'][] = (string) ($arg['message'] ?? '');

        return $arg;
    });
    $avisos = [];
}

/** Instancia el complemento con estas variables de entorno, como lo haría Roundcube. */
function complemento(?string $panel, ?string $token): mailway_cuentas
{
    global $api;
    reiniciarGanchos();
    putenv($panel === null ? 'MAILWAY_PANEL_INTERNAL_URL' : "MAILWAY_PANEL_INTERNAL_URL={$panel}");
    putenv($token === null ? 'MAILWAY_WEBMAIL_TOKEN' : "MAILWAY_WEBMAIL_TOKEN={$token}");
    $plugin = new mailway_cuentas($api);
    $plugin->init();

    return $plugin;
}

function entrar(string $usuario, bool $valida = true): array
{
    global $api;

    return $api->exec_hook('authenticate', [
        'host' => 'ssl://mailway-mail:993',
        'user' => $usuario,
        'pass' => 'contraseña',
        'valid' => $valida,
        'error' => null,
        'cookiecheck' => true,
    ]);
}

$panel = "http://127.0.0.1:{$puerto}";

// Sin las variables, el complemento no registra nada.
complemento(null, null);
comprobar(empty($api->handlers['authenticate']) && empty($api->handlers['login_after']), 'sin MAILWAY_PANEL_INTERNAL_URL ni token no registra ningún gancho');
complemento($panel, null);
comprobar(empty($api->handlers['authenticate']), 'sin MAILWAY_WEBMAIL_TOKEN tampoco');
$sinCambio = entrar('ana@nuevo.test');
comprobar($sinCambio['user'] === 'ana@nuevo.test' && !peticionesPanel(), 'y se entra como siempre, sin preguntar al panel');

// Pendiente de actualizar: se teclea la dirección nueva y se entra con el usuario anterior.
$sofia = crearUsuario('sofia@viejo.test');
$sofiaPrincipal = crearIdentidad($sofia, 'sofia@viejo.test', true, 'Sofía');
crearContacto($sofia, 'amiga@externo.test');
estadoPanel(['cuentas' => [
    'sofia@nuevo.test' => ['login' => 'sofia@viejo.test', 'email' => 'sofia@nuevo.test', 'anteriores' => [], 'otrasDirecciones' => ['sofia@viejo.test']],
]]);
complemento($panel . '/', 'secreto-de-prueba');
comprobar(count($api->handlers['authenticate'] ?? []) === 1 && count($api->handlers['login_after'] ?? []) === 1, 'con las dos variables registra authenticate y login_after');
$args = entrar('  Sofia@Nuevo.test ');
comprobar($args['user'] === 'sofia@viejo.test', 'authenticate traduce la dirección nueva al usuario del motor', (string) $args['user']);
$peticion = peticionesPanel()[0] ?? [];
comprobar(
    ($peticion['metodo'] ?? '') === 'POST' && ($peticion['ruta'] ?? '') === '/api/webmail/cuenta'
        && ($peticion['token'] ?? '') === 'secreto-de-prueba' && str_starts_with((string) ($peticion['tipo'] ?? ''), 'application/json')
        && ($peticion['cuerpo'] ?? null) === ['user' => 'sofia@nuevo.test'],
    'consulta POST /api/webmail/cuenta con X-Mailway-Token y {"user"} en JSON (cliente HTTP de rcube)',
    json_encode($peticion)
);
comprobar(usuarioDe($sofia) === 'sofia@viejo.test', 'sin usuario anterior no se traslada ninguna fila');
// rcmail::login fija el usuario; después Roundcube ejecuta login_after.
$rcube->user = rcube_user::query('sofia@viejo.test', HOST);
$api->exec_hook('login_after', ['_task' => 'mail']);
comprobar(identidad($sofiaPrincipal)['email'] === 'sofia@nuevo.test', 'login_after pasa la identidad a la dirección vigente');
comprobar(identidad($sofiaPrincipal)['signature'] === 'Sofía', 'y conserva la firma');

// Ya actualizado: se teclea la dirección vieja y authenticate la lleva al
// usuario nuevo, pero la contraseña aún no se ha comprobado: no toca la base.
$sofiaActualizada = ['login' => 'sofia@nuevo.test', 'email' => 'sofia@nuevo.test', 'anteriores' => ['sofia@viejo.test'], 'otrasDirecciones' => ['sofia@viejo.test']];
$teresa = crearUsuario('teresa@viejo.test');
$teresaPrincipal = crearIdentidad($teresa, 'teresa@viejo.test', true);
estadoPanel(['cuentas' => [
    'sofia@viejo.test' => $sofiaActualizada,
    'sofia@nuevo.test' => $sofiaActualizada,
    'teresa@viejo.test' => ['login' => 'teresa@nuevo.test', 'email' => 'teresa@nuevo.test', 'anteriores' => ['teresa@viejo.test'], 'otrasDirecciones' => ['teresa@viejo.test']],
]]);
complemento($panel, 'secreto-de-prueba');
$antes = volcadoUsuarios();
$args = entrar('sofia@viejo.test');
comprobar($args['user'] === 'sofia@nuevo.test', 'tras actualizar, lo tecleado lleva al usuario nuevo');
comprobar(
    volcadoUsuarios() === $antes && usuarioDe($sofia) === 'sofia@viejo.test',
    'authenticate no traslada ni aparta nada: la contraseña aún no se ha comprobado'
);
// Con una contraseña errónea Roundcube no pasa de ahí. Con la correcta,
// rcmail::login() no encuentra fila del usuario nuevo, la crea vacía y abre la
// sesión con ella; después ejecuta login_after.
$creada = abrirSesion('sofia@nuevo.test');
comprobar(
    $creada->ID !== $sofia && usuarioDe($sofia) === 'sofia@viejo.test' && contar('identities', '`user_id` = ?', $creada->ID) === 1,
    'rcmail::login abre la sesión con una fila nueva y vacía del usuario vigente'
);
$filas = contar('users');
$identidades = contar('identities');
$api->exec_hook('login_after', ['_task' => 'mail']);
comprobar(usuarioDe($sofia) === 'sofia@nuevo.test', 'login_after traslada la fila del usuario anterior al nuevo, con su user_id', (string) usuarioDe($sofia));
comprobar(
    usuarioDe($creada->ID) === 'sofia@nuevo.test#apartado-' . $creada->ID,
    'y aparta la fila vacía que acababa de crear Roundcube',
    (string) usuarioDe($creada->ID)
);
comprobar(
    contar('users') === $filas && contar('identities') === $identidades
        && contar('contacts', '`user_id` = ?', $sofia) === 1 && contar('identities', '`user_id` = ?', $creada->ID) === 1,
    'sin borrar nada: los contactos siguen con la fila trasladada y la apartada conserva su identidad'
);
comprobar(
    $rcube->user instanceof rcube_user && $rcube->user->ID === $sofia && $_SESSION['user_id'] === $sofia && $_SESSION['username'] === 'sofia@nuevo.test',
    'la sesión queda en la fila trasladada, con el usuario vigente',
    json_encode($_SESSION)
);
comprobar(
    identidad($sofiaPrincipal)['email'] === 'sofia@nuevo.test' && identidad($sofiaPrincipal)['signature'] === 'Sofía',
    'y su identidad sigue con la dirección vigente y su firma'
);
// El siguiente acceso (tecleando ya la dirección nueva) no cambia nada más.
$antes = volcadoUsuarios();
entrar('sofia@nuevo.test');
$encontrada = abrirSesion('sofia@nuevo.test');
$trasEntrar = volcadoUsuarios();
$api->exec_hook('login_after', ['_task' => 'mail']);
comprobar($encontrada->ID === $sofia, 'en el siguiente acceso Roundcube encuentra la fila trasladada');
comprobar(
    volcadoUsuarios() === $trasEntrar && contar('users') === $filas && $_SESSION['user_id'] === $sofia
        && array_column(json_decode($antes, true), 'username', 'user_id') === array_column(json_decode($trasEntrar, true), 'username', 'user_id'),
    'y login_after ya no traslada ni aparta nada'
);
comprobar(!$avisos, 'el camino bueno no escribe en el registro de errores', implode(' | ', $avisos));

// Los datos del panel son del usuario que authenticate pasó a Roundcube: si la
// sesión se abre con otro (lo cambió después otro complemento), no se usan.
entrar('teresa@viejo.test');
$ajena = abrirSesion('ajena@nuevo.test');
$api->exec_hook('login_after', ['_task' => 'mail']);
comprobar(
    usuarioDe($teresa) === 'teresa@viejo.test' && usuarioDe($ajena->ID) === 'ajena@nuevo.test'
        && $_SESSION['user_id'] === $ajena->ID && identidad($teresaPrincipal)['email'] === 'teresa@viejo.test' && !$avisos,
    'si se entra con otro usuario que el que dijo el panel, no se traslada ninguna fila ni se toca ninguna identidad',
    implode(' | ', $avisos)
);

// El traslado falla (aquí, un disparador de la base lo impide): se entra
// igual, con la fila de la sesión, queda en el registro y no se pierde nada.
$db->query('CREATE TRIGGER mailway_prueba_fallo BEFORE UPDATE OF `username` ON ' . $db->table_name('users', true)
    . " BEGIN SELECT RAISE(ABORT, 'fallo de prueba'); END");
entrar('teresa@viejo.test');
$nuevaTeresa = abrirSesion('teresa@nuevo.test');
$antes = volcadoUsuarios();
$api->exec_hook('login_after', ['_task' => 'mail']);
comprobar(
    volcadoUsuarios() === $antes && $_SESSION['user_id'] === $nuevaTeresa->ID && $rcube->user === $nuevaTeresa
        && count(array_filter($avisos, static fn (string $a): bool => str_contains($a, 'No se ha podido trasladar la fila'))) === 1,
    'si el traslado falla, se entra con la fila de la sesión, nada cambia a medias y se registra',
    implode(' | ', $avisos)
);
comprobar(
    identidad($teresaPrincipal)['email'] === 'teresa@viejo.test',
    'y la fila anterior sigue intacta, con su identidad'
);
$db->query('DROP TRIGGER mailway_prueba_fallo');
// En el acceso siguiente, ya sin el fallo, se traslada.
complemento($panel, 'secreto-de-prueba');
entrar('teresa@viejo.test');
abrirSesion('teresa@nuevo.test');
$api->exec_hook('login_after', ['_task' => 'mail']);
comprobar(
    usuarioDe($teresa) === 'teresa@nuevo.test' && usuarioDe($nuevaTeresa->ID) === 'teresa@nuevo.test#apartado-' . $nuevaTeresa->ID
        && $_SESSION['user_id'] === $teresa && identidad($teresaPrincipal)['email'] === 'teresa@nuevo.test' && !$avisos,
    'y el acceso siguiente traslada la fila que quedó pendiente',
    implode(' | ', $avisos)
);

// Casos en los que se entra como siempre.
$peticionesAntes = count(peticionesPanel());
$noValida = entrar('sofia@viejo.test', false);
$sinArroba = entrar('sofia');
comprobar(
    $noValida['user'] === 'sofia@viejo.test' && $sinArroba['user'] === 'sofia' && count(peticionesPanel()) === $peticionesAntes,
    'sin el token del formulario o sin «@» no pregunta al panel'
);
$desconocido = entrar('nadie@nuevo.test');
comprobar($desconocido['user'] === 'nadie@nuevo.test' && !$avisos, 'un 404 del panel deja lo tecleado y no es un error');
estadoPanel(['crudo' => '<html>no es JSON</html>']);
$basura = entrar('sofia@viejo.test');
comprobar($basura['user'] === 'sofia@viejo.test' && count($avisos) === 1, 'una respuesta que no es JSON deja lo tecleado y se registra');
estadoPanel(['crudo' => json_encode(['login' => 'sin-arroba', 'email' => 'sofia@nuevo.test'])]);
$malFormada = entrar('sofia@viejo.test');
comprobar($malFormada['user'] === 'sofia@viejo.test', 'una respuesta sin la forma esperada deja lo tecleado');
// Cambio de usuario a medias en el panel (409 mailbox_login_updating).
$avisos = [];
estadoPanel(['codigo' => 409, 'crudo' => json_encode([
    'error' => 'Se está actualizando el usuario de este buzón. Vuelve a intentarlo en unos minutos.',
    'code' => 'mailbox_login_updating',
])]);
$aMedias = entrar('sofia@viejo.test');
comprobar(
    $aMedias['user'] === 'sofia@viejo.test' && usuarioDe($sofia) === 'sofia@nuevo.test'
        && count($avisos) === 1 && str_contains($avisos[0], 'se está actualizando el usuario'),
    'con un cambio de usuario a medias (409) entra con lo tecleado, no traslada nada y lo registra',
    implode(' | ', $avisos)
);

complemento($panel, 'secreto-equivocado');
$tokenMalo = entrar('sofia@viejo.test');
comprobar(
    $tokenMalo['user'] === 'sofia@viejo.test' && count($avisos) === 1 && str_contains($avisos[0], 'MAILWAY_WEBMAIL_TOKEN'),
    'con un token erróneo (401) se entra como siempre y se avisa en el registro',
    implode(' | ', $avisos)
);

complemento('http://127.0.0.1:1', 'secreto-de-prueba');
$inicio = microtime(true);
$caido = entrar('sofia@viejo.test');
$espera = microtime(true) - $inicio;
comprobar(
    $caido['user'] === 'sofia@viejo.test' && $espera < 3 && count($avisos) === 1,
    'con el panel caído se entra como siempre, sin esperar más de 2 s',
    sprintf('%.2f s', $espera)
);

/* -------------- Entrada real: index.php, rcmail::login y los ganchos ---------- */

// Lo de arriba llama a los ganchos a mano. Aquí entra un navegador simulado por
// el index.php de la imagen, con la configuración de producción (mailway.php),
// un IMAP falso y el mismo panel simulado. Demuestra lo que solo se ve en el
// flujo real: que Roundcube carga el complemento en la tarea «login», que con
// una contraseña errónea no se ejecuta nada que escriba, que login_after llega
// con la fila del usuario vigente ya creada y con su mail_host (el que usa el
// traslado), y que la sesión que guarda Roundcube es la de la fila trasladada
// (si no, el titular entraría a un webmail vacío).

$puertoImap = 18766;
$puertoRc = 18767;
const CLAVE_IMAP = 'Clave-de-prueba-1';
$estadoImap = '/tmp/mailway-cuentas-imap.json';
$registroImap = '/tmp/mailway-cuentas-imap.jsonl';
$imapFalso = '/tmp/mailway-cuentas-imap.php';
$configRc = '/tmp/mailway-cuentas-config';
$complementosRc = '/tmp/mailway-cuentas-complementos';
$prependRc = '/tmp/mailway-cuentas-prepend.php';
$registrosRc = '/tmp/mailway-cuentas-registro';
@unlink($registroImap);
@mkdir($configRc, 0700);
@mkdir($complementosRc, 0700);
@mkdir($registrosRc, 0700);

// IMAP mínimo: LOGIN solo con el usuario y la contraseña del fichero de estado
// (anota cada intento); al resto de órdenes, OK. Atiende una conexión cada vez,
// como el servidor integrado de PHP una petición.
file_put_contents($imapFalso, <<<'PHP'
<?php
$servidor = stream_socket_server('tcp://127.0.0.1:' . (int) $argv[1], $codigo, $error);
if (!$servidor) {
    fwrite(STDERR, "IMAP falso: {$error}\n");
    exit(1);
}
$capacidades = 'IMAP4rev1 LITERAL+ NAMESPACE';
$cadena = '"((?:[^"\\\\]|\\\\.)*)"';
while (true) {
    $c = @stream_socket_accept($servidor, -1);
    if (!$c) {
        continue;
    }
    fwrite($c, "* OK [CAPABILITY {$capacidades}] IMAP de prueba\r\n");
    while (($linea = fgets($c)) !== false) {
        $linea = rtrim($linea, "\r\n");
        [$etiqueta, $orden, $resto] = array_pad(explode(' ', $linea, 3), 3, '');
        switch (strtoupper($orden)) {
            case 'LOGIN':
                $estado = json_decode((string) @file_get_contents('/tmp/mailway-cuentas-imap.json'), true) ?: [];
                $usuario = $clave = null;
                if (preg_match('/^' . $cadena . ' ' . $cadena . '$/', $resto, $m)) {
                    $usuario = stripcslashes($m[1]);
                    $clave = stripcslashes($m[2]);
                }
                $valida = $usuario !== null && $usuario === ($estado['usuario'] ?? '') && $clave === ($estado['clave'] ?? '');
                file_put_contents('/tmp/mailway-cuentas-imap.jsonl', json_encode(['usuario' => $usuario, 'valida' => $valida]) . "\n", FILE_APPEND);
                fwrite($c, $valida
                    ? "{$etiqueta} OK [CAPABILITY {$capacidades}] Dentro\r\n"
                    : "{$etiqueta} NO [AUTHENTICATIONFAILED] Credenciales no válidas\r\n");
                break;
            case 'CAPABILITY':
                fwrite($c, "* CAPABILITY {$capacidades}\r\n{$etiqueta} OK\r\n");
                break;
            case 'NAMESPACE':
                fwrite($c, "* NAMESPACE ((\"\" \"/\")) NIL NIL\r\n{$etiqueta} OK\r\n");
                break;
            case 'LIST':
            case 'LSUB':
                fwrite($c, ($resto === '"" ""' ? "* LIST (\\Noselect) \"/\" \"\"\r\n" : "* {$orden} (\\HasNoChildren) \"/\" INBOX\r\n") . "{$etiqueta} OK\r\n");
                break;
            case 'LOGOUT':
                fwrite($c, "* BYE\r\n{$etiqueta} OK\r\n");
                break 2;
            default:
                fwrite($c, "{$etiqueta} OK\r\n");
        }
    }
    @fclose($c);
}
PHP);

// Configuración: la de producción y, encima, lo que cambia en la prueba.
file_put_contents($configRc . '/config.inc.php', '<?php
$config = [];
require ' . var_export(dirname(__DIR__) . '/mailway.php', true) . ';
$config["db_dsnw"] = ' . var_export('sqlite:///' . $base . '?mode=0600', true) . ';
$config["imap_host"] = ' . var_export("127.0.0.1:{$puertoImap}", true) . ';
$config["plugins"] = ["mailway_cuentas"];
$config["create_default_folders"] = false;
$config["des_key"] = "mailway-prueba-24-bytes!";
$config["log_driver"] = "file";
$config["log_dir"] = ' . var_export($registrosRc, true) . ';
$config["temp_dir"] = "/tmp";
');
// Los complementos de la imagen (Roundcube exige filesystem_attachments y
// jqueryui) y el nuestro, como lo montan los compose en plugins/mailway_cuentas,
// sin tocar la instalación de la imagen.
$enlacesRc = ['mailway_cuentas' => realpath($complemento)];
foreach (glob(INSTALL_PATH . 'plugins/*', \GLOB_ONLYDIR) ?: [] as $dir) {
    $enlacesRc[basename($dir)] ??= $dir;
}
foreach ($enlacesRc as $nombre => $destino) {
    @unlink("{$complementosRc}/{$nombre}");
    symlink($destino, "{$complementosRc}/{$nombre}");
}
file_put_contents($prependRc, "<?php\ndefine('RCUBE_PLUGINS_DIR', " . var_export($complementosRc . '/', true) . ");\n");

$imap = proc_open(
    [\PHP_BINARY, $imapFalso, (string) $puertoImap],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/tmp/mailway-cuentas-imap.log', 'w']],
    $tuberias
);
$webmail = proc_open(
    [\PHP_BINARY, '-d', "auto_prepend_file={$prependRc}", '-S', "127.0.0.1:{$puertoRc}", '-t', INSTALL_PATH . 'public_html'],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/tmp/mailway-cuentas-rc.log', 'w']],
    $tuberias,
    INSTALL_PATH . 'public_html',
    [
        'PATH' => (string) getenv('PATH'),
        'RCUBE_CONFIG_PATH' => INSTALL_PATH . 'config/' . \PATH_SEPARATOR . $configRc . '/',
        'MAILWAY_PANEL_INTERNAL_URL' => $panel,
        'MAILWAY_WEBMAIL_TOKEN' => 'secreto-de-prueba',
    ]
);
register_shutdown_function(static function () use ($imap, $webmail): void {
    foreach ([$imap, $webmail] as $proceso) {
        if (is_resource($proceso)) {
            proc_terminate($proceso);
        }
    }
});
$escuchan = true;
foreach ([$puertoImap, $puertoRc] as $p) {
    $listo = false;
    for ($i = 0; $i < 50 && !$listo; $i++) {
        $conexion = @fsockopen('127.0.0.1', $p, $codigo, $error, 0.2);
        if ($conexion) {
            fclose($conexion);
            $listo = true;
        } else {
            usleep(100_000);
        }
    }
    $escuchan = $escuchan && $listo;
}
comprobar($escuchan, "IMAP falso y Roundcube (index.php) escuchando en 127.0.0.1:{$puertoImap} y :{$puertoRc}");

/**
 * Entra por el formulario de Roundcube como un navegador: [estado HTTP,
 * Location, id de la sesión que queda en la cookie].
 */
function entrarPorFormulario(string $usuario, string $clave): array
{
    global $rcube, $puertoRc;
    $navegador = $rcube->get_http_client([
        'base_uri' => "http://127.0.0.1:{$puertoRc}/",
        'cookies' => true,
        'allow_redirects' => false,
        'http_errors' => false,
        'timeout' => 20,
    ]);
    $pagina = (string) $navegador->request('GET', '?_task=login')->getBody();
    if (!preg_match('/name="_token" value="([^"]+)"/', $pagina, $m)) {
        return [0, 'sin _token en la página de entrada', ''];
    }
    $respuesta = $navegador->request('POST', '?_task=login', ['form_params' => [
        '_token' => $m[1],
        '_task' => 'login',
        '_action' => 'login',
        '_timezone' => 'Europe/Madrid',
        '_url' => '',
        '_user' => $usuario,
        '_pass' => $clave,
    ]]);

    $cookie = $navegador->getConfig('cookies')->getCookieByName('roundcube_sessid');

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), $cookie ? (string) $cookie->getValue() : ''];
}

/**
 * user_id de una sesión tal y como la guarda Roundcube (tabla session): el de
 * la fila con la que el titular verá sus contactos y preferencias.
 */
function usuarioDeLaSesion(string $sesion): int
{
    global $db;
    $fila = $db->fetch_assoc($db->query(
        'SELECT `vars` FROM ' . $db->table_name('session', true) . ' WHERE `sess_id` = ?',
        $sesion
    ));
    $vars = base64_decode((string) ($fila['vars'] ?? ''), true) ?: '';

    return preg_match('/(?:^|;|\})user_id\|i:(\d+);/', $vars, $m) ? (int) $m[1] : 0;
}

/** Último LOGIN que ha recibido el IMAP falso. */
function ultimoLoginImap(): array
{
    $lineas = is_file('/tmp/mailway-cuentas-imap.jsonl')
        ? file('/tmp/mailway-cuentas-imap.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES)
        : [];

    return $lineas ? json_decode((string) end($lineas), true) : [];
}

function filaDe(string $usuario): array
{
    global $db;

    return $db->fetch_assoc($db->query(
        'SELECT * FROM ' . $db->table_name('users', true) . ' WHERE `username` = ?',
        $usuario
    )) ?: [];
}

/** Las últimas líneas de los registros, para entender un fallo. */
function registrosDelFlujo(): string
{
    $salida = [];
    foreach (glob('/tmp/mailway-cuentas-registro/*') ?: [] as $f) {
        $salida[] = basename($f) . ': ' . implode(' | ', array_slice(file($f, \FILE_IGNORE_NEW_LINES) ?: [], -3));
    }
    foreach (['/tmp/mailway-cuentas-rc.log', '/tmp/mailway-cuentas-imap.log'] as $f) {
        $lineas = array_values(array_filter(
            is_file($f) ? (file($f, \FILE_IGNORE_NEW_LINES) ?: []) : [],
            static fn (string $l): bool => !preg_match('/ (Accepted|Closing|\[\d+\]: (GET|POST) )/', $l)
        ));
        if ($lineas) {
            $salida[] = basename($f) . ': ' . implode(' | ', array_slice($lineas, -3));
        }
    }

    return implode(' || ', $salida);
}

$olgaVieja = 'olga@viejo.test';
$olgaNueva = 'olga@nuevo.test';

// 1. Pendiente de actualizar: se teclea la dirección nueva y Roundcube entra en
// el IMAP con el usuario anterior; login_after deja la identidad en la nueva.
$pendiente = ['login' => $olgaVieja, 'email' => $olgaNueva, 'anteriores' => [], 'otrasDirecciones' => [$olgaVieja]];
estadoPanel(['cuentas' => [$olgaNueva => $pendiente, $olgaVieja => $pendiente]]);
file_put_contents($estadoImap, json_encode(['usuario' => $olgaVieja, 'clave' => CLAVE_IMAP]));
[$estado, $destino, $sesionOlga] = entrarPorFormulario('Olga@Nuevo.test', CLAVE_IMAP);
comprobar(
    $estado === 302 && str_contains($destino, '_task=mail'),
    'flujo real: con la dirección nueva se entra (302 al correo)',
    "{$estado} {$destino} " . registrosDelFlujo()
);
comprobar(
    ultimoLoginImap() === ['usuario' => $olgaVieja, 'valida' => true],
    'flujo real: Roundcube entra en el IMAP con el usuario del motor',
    json_encode(ultimoLoginImap())
);
$filaOlga = filaDe($olgaVieja);
$olga = (int) ($filaOlga['user_id'] ?? 0);
comprobar(
    $olga > 0 && ($filaOlga['mail_host'] ?? '') === '127.0.0.1' && usuarioDeLaSesion($sesionOlga) === $olga,
    'flujo real: rcube_user::create crea la fila del usuario del motor y la sesión se abre con ella',
    json_encode($filaOlga) . ' sesión ' . usuarioDeLaSesion($sesionOlga)
);
$identidadesOlga = $olga > 0 ? (new rcube_user($olga))->list_identities() : [];
comprobar(
    count($identidadesOlga) === 1 && $identidadesOlga[0]['email'] === $olgaNueva,
    'flujo real: login_after se ejecuta y la identidad creada al entrar pasa a la dirección nueva',
    json_encode($identidadesOlga)
);
if ($olga > 0) {
    crearContacto($olga, 'cliente-de-olga@externo.test');
}

// 2. Ya actualizado, con una contraseña errónea: quien solo conoce la dirección
// (la vieja o la nueva) no entra y no cambia nada en la base. El IMAP recibe
// el intento con el usuario nuevo, así que authenticate sí se ha ejecutado.
$actualizada = ['login' => $olgaNueva, 'email' => $olgaNueva, 'anteriores' => [$olgaVieja], 'otrasDirecciones' => [$olgaVieja]];
estadoPanel(['cuentas' => [$olgaNueva => $actualizada, $olgaVieja => $actualizada]]);
file_put_contents($estadoImap, json_encode(['usuario' => $olgaNueva, 'clave' => CLAVE_IMAP]));
$antes = volcadoUsuarios();
$identidadesAntes = contar('identities');
foreach ([$olgaVieja, $olgaNueva] as $tecleado) {
    [$estado] = entrarPorFormulario($tecleado, 'otra-clave');
    comprobar(
        $estado !== 302 && ultimoLoginImap() === ['usuario' => $olgaNueva, 'valida' => false],
        "flujo real: con una contraseña errónea no se entra (tecleando {$tecleado})",
        $estado . ' ' . json_encode(ultimoLoginImap())
    );
    comprobar(
        volcadoUsuarios() === $antes && contar('identities') === $identidadesAntes,
        "flujo real: y la tabla users queda idéntica: ni se traslada, ni se aparta, ni se crea nada (tecleando {$tecleado})",
        json_encode(array_column(json_decode(volcadoUsuarios(), true), 'username', 'user_id'))
    );
}

// 3. Con la contraseña correcta, tecleando la dirección vieja: se entra con el
// usuario nuevo, la fila (con su contacto) pasa a él con su user_id, la que
// Roundcube acaba de crear vacía queda apartada y la sesión es la de la fila
// trasladada.
$filas = contar('users');
[$estado, $destino, $sesionOlga] = entrarPorFormulario($olgaVieja, CLAVE_IMAP);
comprobar(
    $estado === 302 && ultimoLoginImap() === ['usuario' => $olgaNueva, 'valida' => true],
    'flujo real: tras actualizar, la dirección vieja entra con el usuario nuevo',
    "{$estado} {$destino} " . json_encode(ultimoLoginImap()) . ' ' . registrosDelFlujo()
);
comprobar(
    $olga > 0 && (int) (filaDe($olgaNueva)['user_id'] ?? 0) === $olga && !filaDe($olgaVieja),
    'flujo real: la fila del usuario anterior pasa al nuevo con su user_id',
    json_encode(filaDe($olgaNueva))
);
$apartadas = [];
$resultado = $db->query(
    'SELECT `user_id`, `username` FROM ' . $db->table_name('users', true) . ' WHERE `username` LIKE ?',
    $olgaNueva . mailway_cuentas_datos::APARTADO . '%'
);
while ($fila = $db->fetch_assoc($resultado)) {
    $apartadas[] = $fila;
}
comprobar(
    count($apartadas) === 1 && $apartadas[0]['username'] === $olgaNueva . '#apartado-' . $apartadas[0]['user_id']
        && (int) $apartadas[0]['user_id'] !== $olga && contar('users') === $filas + 1
        && contar('identities', '`user_id` = ?', (int) $apartadas[0]['user_id']) === 1,
    'flujo real: la fila vacía que creó Roundcube en ese acceso queda apartada, con su identidad (no se borra nada)',
    json_encode($apartadas) . ' ' . registrosDelFlujo()
);
comprobar(contar('contacts', '`user_id` = ?', $olga) === 1, 'flujo real: los contactos siguen con la fila trasladada');
comprobar(
    $sesionOlga !== '' && usuarioDeLaSesion($sesionOlga) === $olga,
    'flujo real: la sesión que guarda Roundcube es la de la fila trasladada, no la de la apartada',
    'sesión de ' . usuarioDeLaSesion($sesionOlga) . ', fila trasladada ' . $olga
);
$identidadesOlga = $olga > 0 ? (new rcube_user($olga))->list_identities() : [];
comprobar(
    count($identidadesOlga) === 1 && $identidadesOlga[0]['email'] === $olgaNueva,
    'flujo real: y conserva su identidad, con la dirección vigente',
    json_encode($identidadesOlga)
);

// 4. Un segundo acceso, ya con la dirección nueva, no cambia nada más.
$nombres = array_column(json_decode(volcadoUsuarios(), true), 'username', 'user_id');
[$estado, , $sesionOlga] = entrarPorFormulario($olgaNueva, CLAVE_IMAP);
comprobar(
    $estado === 302 && array_column(json_decode(volcadoUsuarios(), true), 'username', 'user_id') === $nombres
        && usuarioDeLaSesion($sesionOlga) === $olga,
    'flujo real: un segundo acceso no traslada ni aparta nada y abre la sesión con la misma fila',
    $estado . ' ' . json_encode(array_column(json_decode(volcadoUsuarios(), true), 'username', 'user_id'))
);
comprobar(
    !preg_match('/mailway_cuentas:/', registrosDelFlujo()),
    'flujo real: el complemento no ha escrito nada en el registro de errores',
    registrosDelFlujo()
);

foreach ([$imap, $webmail] as $proceso) {
    proc_terminate($proceso);
}
foreach ([$imapFalso, $estadoImap, $registroImap, $prependRc, $configRc . '/config.inc.php',
    '/tmp/mailway-cuentas-imap.log', '/tmp/mailway-cuentas-rc.log'] as $f) {
    @unlink($f);
}
foreach (array_keys($enlacesRc) as $nombre) {
    @unlink("{$complementosRc}/{$nombre}");
}
array_map('unlink', glob($registrosRc . '/*') ?: []);
@rmdir($registrosRc);
@rmdir($configRc);
@rmdir($complementosRc);

// El panel acepta la conexión pero no contesta: el plazo total es de 2 s.
// Va la última: el servidor integrado de PHP atiende una petición cada vez.
complemento($panel, 'secreto-de-prueba');
estadoPanel(['dormir' => 6, 'cuentas' => []]);
$inicio = microtime(true);
$lento = entrar('sofia@viejo.test');
$espera = microtime(true) - $inicio;
comprobar(
    $lento['user'] === 'sofia@viejo.test' && $espera < 3.5 && count($avisos) === 1,
    'con el panel colgado se entra como siempre tras el plazo de 2 s',
    sprintf('%.2f s', $espera)
);

/* ---------------------------------- Final ----------------------------------- */

@unlink($base);
@unlink($enrutador);
@unlink($estadoPanel);
@unlink($registroPanel);
if ($fallos > 0) {
    echo "FALLO: {$fallos} comprobaciones del complemento mailway_cuentas han fallado.\n";
    exit(1);
}
echo "OK: complemento mailway_cuentas con Roundcube " . RCMAIL_VERSION . "\n";
exit(0);
