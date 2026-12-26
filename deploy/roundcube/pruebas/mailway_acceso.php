<?php

/*
 * Prueba del complemento mailway_acceso con la imagen real de Roundcube.
 *
 * Un navegador simulado (cliente HTTP con cookies) accede por el index.php de
 * la imagen (servidor integrado de PHP, configuración de producción
 * mailway.php, base SQLite desechable e IMAP falso) con los complementos
 * mailway_* en el orden de deploy/docker-compose.mail.yml. El panel de Mailway
 * se simula con otro servidor integrado de PHP en 127.0.0.1, dentro del mismo
 * contenedor y sin red. Un segundo Roundcube con la misma base y sin las
 * variables del panel hace de webmail de antes del despliegue: las sesiones
 * que abre son las «ya abiertas».
 *
 * Cubre: el buzón del cliente accede a su webmail de marca y la dirección
 * general admite a todos; el de otro cliente se queda sin sesión y la pantalla
 * de acceso lo explica (también con el nombre en mayúsculas, con puerto y con
 * el punto final que Traefik acepta); una contraseña incorrecta no pregunta al
 * panel; con el panel caído, 401, 404, 500, una respuesta rara o sin
 * respuesta en 2 s se accede; sin las variables no hace nada; las sesiones ya
 * abiertas se comprueban una vez (página normal, AJAX y marco) y otra vez si
 * cambia el nombre; la entrada con llave denegada retira su contraseña
 * temporal; Roundcube dentro de la pasarela de Bulwark («Usar Bulwark», rutas
 * y cookies bajo /roundcube/, y la contraseña solo por el formulario); varias
 * cuentas (mailway_multicuenta: añadir, cambiar, quitar, cinco como mucho, el
 * buzón de otro cliente, las contraseñas temporales de llave y la lista vacía
 * tras un acceso nuevo); y el orden y el montaje en los dos compose.
 *
 * Necesita la carpeta deploy entera (lee los compose):
 *
 *   docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_acceso.php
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
define('ROUNDCUBE_STDERR_DISABLE', true);
require_once INSTALL_PATH . 'program/include/iniset.php';

$roundcubeDir = dirname(__DIR__);
$deployDir = dirname(__DIR__, 2);
require_once $roundcubeDir . '/mailway_acceso/mailway_acceso.php';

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

/* ------------------------------ Nombre del webmail ---------------------------- */

$rcube = rcube::get_instance();
$hostDe = static function (string $host): ?string {
    $_SERVER['HTTP_HOST'] = $host;

    return mailway_acceso::hostActual();
};
comprobar(
    $hostDe('Webmail.Cliente.es') === 'webmail.cliente.es' && $hostDe('webmail.cliente.es:8443') === 'webmail.cliente.es'
        && $hostDe('127.0.0.1:8000') === '127.0.0.1',
    'el nombre va en minúsculas y sin puerto'
);
comprobar(
    $hostDe('webmail.cliente.es.') === 'webmail.cliente.es' && $hostDe('webmail.cliente.es:') === 'webmail.cliente.es'
        && $hostDe('WEBMAIL.cliente.es.:443') === 'webmail.cliente.es',
    'sin el punto final ni un puerto vacío, que Traefik lleva al mismo router'
);
comprobar(
    $hostDe('') === null && $hostDe('[::1]:8000') === null && $hostDe('a b.es') === null && $hostDe('x_y.es') === null
        && $hostDe('-a.es') === null && $hostDe('...') === null && $hostDe(str_repeat('a.', 127) . 'es') === null,
    'sin un nombre válido no hay nada que comprobar'
);
$rcube->config->set('trusted_host_patterns', ['webmail.cliente.es']);
comprobar(
    $hostDe('webmail.cliente.es.') === 'webmail.cliente.es' && $hostDe('otro.es') === 'otro.es',
    'con trusted_host_patterns sigue siendo el nombre de la petición, no «localhost»'
);
$rcube->config->set('trusted_host_patterns', []);
unset($_SERVER['HTTP_HOST']);

/* -------------------- Compose: lista de complementos y montaje ---------------- */

$compose = ['docker-compose.mail.yml', 'docker-compose.standalone.yml'];
if (!is_file("{$deployDir}/{$compose[0]}")) {
    echo "FALLO: no se encuentran los compose en {$deployDir}: monta la carpeta deploy entera (ver la cabecera).\n";
    exit(2);
}
$ordenProduccion = [];
foreach ($compose as $fichero) {
    $texto = (string) file_get_contents("{$deployDir}/{$fichero}");
    preg_match('/^\s*ROUNDCUBEMAIL_PLUGINS:\s*(\S+)\s*$/m', $texto, $m);
    $lista = explode(',', $m[1] ?? '');
    $p = array_flip($lista);
    comprobar(
        isset($p['mailway_llave'], $p['mailway_multicuenta'], $p['mailway_acceso'], $p['mailway_cuentas'], $p['mailway_perfil'], $p['mailway_sesion'])
            && $p['mailway_multicuenta'] === $p['mailway_llave'] + 1 && $p['mailway_acceso'] === $p['mailway_multicuenta'] + 1 && $p['mailway_acceso'] < $p['mailway_cuentas']
            && $p['mailway_acceso'] < $p['mailway_perfil'] && $p['mailway_acceso'] < $p['mailway_sesion'],
        "{$fichero}: mailway_acceso va en ROUNDCUBEMAIL_PLUGINS justo detrás de mailway_llave y mailway_multicuenta y antes de mailway_cuentas, mailway_perfil y mailway_sesion",
        $m[1] ?? 'sin ROUNDCUBEMAIL_PLUGINS'
    );
    comprobar(
        str_contains($texto, '- ./roundcube/mailway_acceso:/var/www/html/plugins/mailway_acceso:ro'),
        "{$fichero}: monta roundcube/mailway_acceso en plugins/mailway_acceso en solo lectura"
    );
    comprobar(
        str_contains($texto, '- ./roundcube/mailway_multicuenta:/var/www/html/plugins/mailway_multicuenta:ro'),
        "{$fichero}: monta roundcube/mailway_multicuenta en plugins/mailway_multicuenta en solo lectura"
    );
    if (!$ordenProduccion) {
        $ordenProduccion = array_values(array_filter($lista, static fn (string $c): bool => str_starts_with($c, 'mailway_')));
    }
}

/* -------------------------- Sin panel no hace nada --------------------------- */

$api = rcube_plugin_api::get_instance();
foreach ([[null, null], ['http://127.0.0.1:1', null], [null, 'secreto'], ['  ', 'secreto']] as [$url, $token]) {
    putenv($url === null ? 'MAILWAY_PANEL_INTERNAL_URL' : "MAILWAY_PANEL_INTERNAL_URL={$url}");
    putenv($token === null ? 'MAILWAY_WEBMAIL_TOKEN' : "MAILWAY_WEBMAIL_TOKEN={$token}");
    $api->handlers = [];
    (new mailway_acceso($api))->init();
    comprobar(!$api->handlers, 'sin MAILWAY_PANEL_INTERNAL_URL o sin MAILWAY_WEBMAIL_TOKEN no registra ningún gancho', json_encode([$url, $token]));
}
putenv('MAILWAY_PANEL_INTERNAL_URL=http://127.0.0.1:1');
putenv('MAILWAY_WEBMAIL_TOKEN=secreto');
$api->handlers = [];
(new mailway_acceso($api))->init();
comprobar(
    array_keys($api->handlers) === ['login_after', 'ready', 'unauthenticated'],
    'con las dos variables registra sus ganchos',
    implode(',', array_keys($api->handlers))
);
putenv('MAILWAY_PANEL_INTERNAL_URL');
putenv('MAILWAY_WEBMAIL_TOKEN');
$api->handlers = [];

/* ----------------------- Panel simulado, IMAP falso y webmail ----------------- */

const PUERTO_PANEL = 18785;
const TOKEN = 'secreto-de-prueba';
const TMP = '/tmp/mailway-acceso';
$puertoImap = 18786;
$puertoRc = 18787;
$puertoRcSin = 18788;
@mkdir(TMP, 0700);
$base = TMP . '/roundcube.db';
$enrutador = TMP . '/panel.php';
$imapFalso = TMP . '/imap.php';
$configRc = TMP . '/config';
$complementosRc = TMP . '/complementos';
$prependRc = TMP . '/prepend.php';
$registrosRc = TMP . '/registro';
foreach ([$base, TMP . '/panel.json', TMP . '/panel.jsonl', TMP . '/imap.json', TMP . '/imap.jsonl'] as $f) {
    @unlink($f);
}
foreach ([$configRc, $complementosRc, $registrosRc] as $d) {
    @mkdir($d, 0700);
}
array_map('unlink', glob($registrosRc . '/*') ?: []);

// El panel anota cada petición y contesta según el fichero de estado:
// «marcas» son los webmail de marca con los buzones de su cliente (cualquier
// otro nombre es la dirección general: permitido); «forzado» sustituye la
// respuesta de /api/webmail/acceso ([código, cuerpo, segundos de espera]).
// Las rutas de la llave, como en pruebas/mailway_llave.php.
file_put_contents($enrutador, <<<'PHP'
<?php
$fichero = '/tmp/mailway-acceso/panel.json';
$estado = json_decode((string) @file_get_contents($fichero), true) ?: [];
$ruta = (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$cuerpo = json_decode((string) file_get_contents('php://input'), true);
file_put_contents('/tmp/mailway-acceso/panel.jsonl', json_encode([
    'metodo' => $_SERVER['REQUEST_METHOD'],
    'ruta' => $ruta,
    'query' => $_GET,
    'token' => $_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? null,
    'tipo' => $_SERVER['CONTENT_TYPE'] ?? null,
    'cuerpo' => $cuerpo,
]) . "\n", FILE_APPEND);
header('Content-Type: application/json');
$responder = static function (int $codigo, $datos): void {
    http_response_code($codigo);
    echo json_encode($datos);
};
if (($_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? '') !== 'secreto-de-prueba') {
    $responder(401, ['error' => 'El token del webmail no es válido.', 'code' => 'webmail_token_invalid']);
    return;
}
$noEncontrado = ['error' => 'No encontrado.', 'code' => 'not_found'];
switch ($ruta) {
    case '/api/webmail/acceso':
        if (is_array($estado['forzado'] ?? null)) {
            [$codigo, $texto, $espera] = $estado['forzado'] + [0, '', 0];
            if ($espera > 0) {
                sleep($espera);
            }
            http_response_code($codigo);
            echo $texto;
            return;
        }
        $host = (string) ($cuerpo['host'] ?? '');
        $marca = $estado['marcas'][$host] ?? null;
        $responder(200, ['permitido' => !is_array($marca) || in_array($cuerpo['user'] ?? '', $marca, true)]);
        return;
    case '/api/webmail/llave/portal':
        $r = $estado['portales'][$_GET['host'] ?? ''] ?? null;
        $r ? $responder($r[0], $r[1]) : $responder(404, $noEncontrado);
        return;
    case '/api/webmail/llave':
        $codigo = (string) ($cuerpo['codigo'] ?? '');
        $r = $estado['codigos'][$codigo] ?? null;
        if (!$r) {
            $responder(404, ['error' => 'El código no es válido.', 'code' => 'passkey_code_invalid']);
            return;
        }
        unset($estado['codigos'][$codigo]);
        file_put_contents($fichero, json_encode($estado));
        $responder($r[0], $r[1]);
        return;
    case '/api/webmail/llave/salir':
        $responder(200, ['ok' => true]);
        return;
    default:
        $responder(404, $noEncontrado);
}
PHP);

function estadoPanel(array $estado): void
{
    file_put_contents(TMP . '/panel.json', json_encode($estado));
}

function cambiarPanel(callable $cambio): void
{
    estadoPanel($cambio(json_decode((string) file_get_contents(TMP . '/panel.json'), true) ?: []));
}

/** Respuesta forzada de /api/webmail/acceso, o null para la normal. */
function forzarAcceso(?array $respuesta): void
{
    cambiarPanel(static function (array $e) use ($respuesta): array {
        $e['forzado'] = $respuesta;

        return $e;
    });
}

/** @return array<int, array<string, mixed>> */
function peticionesPanel(): array
{
    $lineas = is_file(TMP . '/panel.jsonl') ? file(TMP . '/panel.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES) : [];

    return array_map(static fn (string $l): array => json_decode($l, true), $lineas);
}

/** Peticiones al panel a partir de la n-ésima, solo de esa ruta. */
function peticionesDesde(int $desde, string $ruta): array
{
    return array_values(array_filter(
        array_slice(peticionesPanel(), $desde),
        static fn (array $p): bool => $p['ruta'] === $ruta,
    ));
}

/** Comprobaciones de acceso pedidas al panel a partir de la n-ésima petición. */
function accesosDesde(int $desde): array
{
    return peticionesDesde($desde, '/api/webmail/acceso');
}

function esperarPuerto(int $puerto, bool $abierto = true): bool
{
    for ($i = 0; $i < 50; $i++) {
        $conexion = @fsockopen('127.0.0.1', $puerto, $codigo, $error, 0.2);
        if ($conexion) {
            fclose($conexion);
        }
        if ((bool) $conexion === $abierto) {
            return true;
        }
        usleep(100_000);
    }

    return false;
}

$silencio = [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$procesoPanel = null;

function arrancarPanel(): bool
{
    global $procesoPanel, $silencio, $enrutador;
    $procesoPanel = proc_open([\PHP_BINARY, '-S', '127.0.0.1:' . PUERTO_PANEL, $enrutador], $silencio, $tuberias);

    return esperarPuerto(PUERTO_PANEL);
}

function pararPanel(): bool
{
    global $procesoPanel;
    if (is_resource($procesoPanel)) {
        proc_terminate($procesoPanel);
        proc_close($procesoPanel);
    }

    return esperarPuerto(PUERTO_PANEL, false);
}

// IMAP mínimo: LOGIN solo con un usuario y una de sus contraseñas del fichero
// de estado (anota cada intento); al resto de órdenes, OK. Una conexión cada vez.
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
                $estado = json_decode((string) @file_get_contents('/tmp/mailway-acceso/imap.json'), true) ?: [];
                $usuario = $clave = null;
                if (preg_match('/^' . $cadena . ' ' . $cadena . '$/', $resto, $m)) {
                    $usuario = stripcslashes($m[1]);
                    $clave = stripcslashes($m[2]);
                }
                $valida = $usuario !== null && in_array($clave, (array) ($estado[$usuario] ?? []), true);
                file_put_contents('/tmp/mailway-acceso/imap.jsonl', json_encode(['usuario' => $usuario, 'valida' => $valida]) . "\n", FILE_APPEND);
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

function ultimoLoginImap(): array
{
    $lineas = is_file(TMP . '/imap.jsonl') ? file(TMP . '/imap.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES) : [];

    return $lineas ? json_decode((string) end($lineas), true) : [];
}

// Configuración: la de producción y, encima, lo que cambia en la prueba. Los
// complementos mailway_* en el orden de los compose.
file_put_contents($configRc . '/config.inc.php', '<?php
$config = [];
require ' . var_export($roundcubeDir . '/mailway.php', true) . ';
$config["db_dsnw"] = ' . var_export('sqlite:///' . $base . '?mode=0600', true) . ';
$config["imap_host"] = ' . var_export("127.0.0.1:{$puertoImap}", true) . ';
$config["plugins"] = ' . var_export($ordenProduccion, true) . ';
$config["create_default_folders"] = false;
$config["des_key"] = "mailway-prueba-24-bytes!";
$config["log_driver"] = "file";
$config["log_dir"] = ' . var_export($registrosRc, true) . ';
$config["temp_dir"] = "/tmp";
$config["support_url"] = "https://portal.test/mi-buzon";
');
// Los complementos de la imagen y los nuestros, como los montan los compose.
$enlacesRc = [];
foreach ($ordenProduccion as $nombre) {
    $enlacesRc[$nombre] = realpath($roundcubeDir . '/' . $nombre);
}
foreach (glob(INSTALL_PATH . 'plugins/*', \GLOB_ONLYDIR) ?: [] as $dir) {
    $enlacesRc[basename($dir)] ??= $dir;
}
foreach ($enlacesRc as $nombre => $destino) {
    @unlink("{$complementosRc}/{$nombre}");
    symlink((string) $destino, "{$complementosRc}/{$nombre}");
}
file_put_contents($prependRc, "<?php\ndefine('RCUBE_PLUGINS_DIR', " . var_export($complementosRc . '/', true) . ");\n");

// Webmail de marca de cada cliente y su buzón. La llave se ofrece en el de A.
estadoPanel([
    'marcas' => ['webmail.a.test' => ['ana@a.test'], 'webmail.b.test' => ['olga@b.test']],
    'portales' => ['webmail.a.test' => [200, ['portal' => 'https://portal.test']]],
]);
file_put_contents(TMP . '/imap.json', json_encode([
    'ana@a.test' => ['Clave-de-ana-1'],
    'olga@b.test' => ['Clave-de-olga-1', 'Temporal-olga-1'],
]));

$entornoRc = [
    'PATH' => (string) getenv('PATH'),
    'RCUBE_CONFIG_PATH' => INSTALL_PATH . 'config/' . \PATH_SEPARATOR . $configRc . '/',
];
$servidorRc = static fn (int $puerto, array $entorno, string $registro) => proc_open(
    [\PHP_BINARY, '-d', "auto_prepend_file={$prependRc}", '-S', "127.0.0.1:{$puerto}", '-t', INSTALL_PATH . 'public_html'],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', $registro, 'w']],
    $tuberias,
    INSTALL_PATH . 'public_html',
    $entorno
);
$procesos = [
    proc_open([\PHP_BINARY, $imapFalso, (string) $puertoImap], $silencio, $tuberias),
    // El webmail desplegado, con las variables del panel.
    $servidorRc($puertoRc, $entornoRc + [
        'MAILWAY_PANEL_INTERNAL_URL' => 'http://127.0.0.1:' . PUERTO_PANEL,
        'MAILWAY_WEBMAIL_TOKEN' => TOKEN,
    ], TMP . '/rc.log'),
    // El de antes del despliegue (o sin configurar): sin ellas.
    $servidorRc($puertoRcSin, $entornoRc, TMP . '/rc-sin.log'),
];
register_shutdown_function(static function () use (&$procesos): void {
    global $procesoPanel;
    foreach (array_merge($procesos, [$procesoPanel]) as $proceso) {
        if (is_resource($proceso)) {
            proc_terminate($proceso);
        }
    }
});
$escuchan = arrancarPanel();
foreach ([$puertoImap, $puertoRc, $puertoRcSin] as $p) {
    $escuchan = esperarPuerto($p) && $escuchan;
}
comprobar(
    $escuchan,
    'panel simulado, IMAP falso y dos Roundcube (con y sin las variables del panel) escuchando en 127.0.0.1:'
        . PUERTO_PANEL . ", :{$puertoImap}, :{$puertoRc} y :{$puertoRcSin}"
);
if (!$escuchan) {
    exit(1);
}

// La base la crea Roundcube con el esquema de la imagen en la primera petición;
// esta conexión solo lee (sesiones) para comprobar.
$rcube->config->set('db_dsnw', 'sqlite:///' . $base . '?mode=0600');

/**
 * Un navegador nuevo: un tarro de cookies y un cliente para cada webmail. Las
 * cookies no distinguen puertos, así que la sesión abierta en uno vale en el
 * otro (misma base y misma clave), como tras desplegar el complemento.
 */
function navegador(): array
{
    global $rcube, $puertoRc, $puertoRcSin;
    $tarro = new \GuzzleHttp\Cookie\CookieJar();
    $cliente = static fn (int $puerto) => $rcube->get_http_client([
        'base_uri' => "http://127.0.0.1:{$puerto}/",
        'cookies' => $tarro,
        'allow_redirects' => false,
        'http_errors' => false,
        'timeout' => 20,
    ]);

    return ['con' => $cliente($puertoRc), 'sin' => $cliente($puertoRcSin), 'tarro' => $tarro];
}

/** GET como un navegador, por el nombre dado: [estado HTTP, Location, cuerpo]. */
function pedir(array $navegador, string $consulta, string $host, array $cabeceras = [], string $webmail = 'con'): array
{
    $respuesta = $navegador[$webmail]->request('GET', $consulta, ['headers' => ['Host' => $host] + $cabeceras]);

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), (string) $respuesta->getBody()];
}

/** El formulario de acceso con esta dirección y contraseña: [estado HTTP, Location, cuerpo]. */
function acceder(array $navegador, string $host, string $usuario, string $clave, string $webmail = 'con'): array
{
    [, , $pagina] = pedir($navegador, '?_task=login', $host, [], $webmail);
    preg_match('/name="_token" value="([^"]+)"/', $pagina, $m);
    $respuesta = $navegador[$webmail]->request('POST', '?_task=login', [
        'headers' => ['Host' => $host],
        'form_params' => [
            '_token' => $m[1] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
            '_user' => $usuario, '_pass' => $clave,
        ],
    ]);

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), (string) $respuesta->getBody()];
}

function cookie(array $navegador, string $nombre): ?string
{
    $cookie = $navegador['tarro']->getCookieByName($nombre);

    return $cookie && !$cookie->isExpired() ? (string) $cookie->getValue() : null;
}

/** La sesión de Roundcube de ese navegador, leída de la base (formato de rcube_session). */
function sesion(array $navegador): array
{
    global $rcube;
    $id = cookie($navegador, 'roundcube_sessid');
    if ($id === null) {
        return [];
    }
    $db = $rcube->get_dbh();
    $fila = $db->fetch_assoc($db->query('SELECT `vars` FROM ' . $db->table_name('session', true) . ' WHERE `sess_id` = ?', $id));
    $datos = is_array($fila) ? (string) base64_decode((string) $fila['vars']) : '';
    $salida = [];
    $pos = 0;
    while ($pos < strlen($datos) && ($barra = strpos($datos, '|', $pos)) !== false) {
        $valor = @unserialize(substr($datos, $barra + 1), ['allowed_classes' => false]);
        $salida[substr($datos, $pos, $barra - $pos)] = $valor;
        $pos = $barra + 1 + strlen(serialize($valor));
    }

    return $salida;
}

/** ¿Ha accedido al correo? (302 al correo y sesión iniciada) */
function dentro(array $respuesta, array $navegador): bool
{
    return $respuesta[0] === 302 && str_contains($respuesta[1], '_task=mail') && !str_contains($respuesta[1], '_mwacceso')
        && !empty(sesion($navegador)['user_id']);
}

/** ¿Es la redirección a la pantalla de acceso con el aviso de este complemento? */
function alAviso(string $destino): bool
{
    return (bool) preg_match('#^/?\?_task=login&_mwacceso=1$#D', $destino);
}

/** Petición AJAX con el token de la sesión, como el refresco de la bandeja. */
function ajax(array $navegador, string $host, string $accion = 'refresh'): array
{
    $token = (string) (sesion($navegador)['request_token'] ?? '');

    return pedir($navegador, "?_task=mail&_action={$accion}&_remote=1", $host, ['X-Roundcube-Request' => $token]);
}

const AVISO = 'no puede acceder a este correo web. Accede a tu correo desde el de tu empresa.';

function registroDeErrores(): string
{
    return (string) @file_get_contents(TMP . '/registro/errors.log');
}

/** Las últimas líneas de los registros, para entender un fallo. */
function registros(): string
{
    $salida = [];
    foreach (glob(TMP . '/registro/*') ?: [] as $f) {
        $salida[] = basename($f) . ': ' . implode(' | ', array_slice(file($f, \FILE_IGNORE_NEW_LINES) ?: [], -3));
    }
    foreach (['rc.log', 'rc-sin.log'] as $log) {
        $lineas = array_values(array_filter(
            is_file(TMP . "/{$log}") ? (file(TMP . "/{$log}", \FILE_IGNORE_NEW_LINES) ?: []) : [],
            static fn (string $l): bool => !preg_match('/ (Accepted|Closing|\[\d+\]: (GET|POST) )/', $l)
        ));
        if ($lineas) {
            $salida[] = "{$log}: " . implode(' | ', array_slice($lineas, -3));
        }
    }

    return implode(' || ', $salida);
}

/* ------------------------- Acceso con el formulario ------------------------- */

// La dirección general del webmail admite a todos.
$a = navegador();
$antes = count(peticionesPanel());
$r = acceder($a, "127.0.0.1:{$puertoRc}", 'olga@b.test', 'Clave-de-olga-1');
$accesos = accesosDesde($antes);
comprobar(
    dentro($r, $a) && count($accesos) === 1 && $accesos[0]['metodo'] === 'POST' && $accesos[0]['token'] === TOKEN
        && str_starts_with((string) $accesos[0]['tipo'], 'application/json')
        && $accesos[0]['cuerpo'] === ['host' => '127.0.0.1', 'user' => 'olga@b.test', 'webmail' => 'roundcube', 'ip' => '127.0.0.1'],
    'en la dirección general se accede; pregunta al panel POST /api/webmail/acceso {host, user, webmail, ip} con X-Mailway-Token',
    "{$r[0]} {$r[1]} " . json_encode($accesos) . ' ' . registros()
);
comprobar((sesion($a)[mailway_acceso::SESION] ?? null) === '127.0.0.1', 'y anota en la sesión el nombre ya comprobado');

// El buzón del cliente, en su webmail de marca.
$b = navegador();
$antes = count(peticionesPanel());
$r = acceder($b, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1');
$accesos = accesosDesde($antes);
comprobar(
    dentro($r, $b) && count($accesos) === 1 && $accesos[0]['cuerpo'] === ['host' => 'webmail.a.test', 'user' => 'ana@a.test', 'webmail' => 'roundcube', 'ip' => '127.0.0.1'],
    'el buzón del cliente accede a su webmail de marca',
    "{$r[0]} {$r[1]} " . json_encode($accesos) . ' ' . registros()
);
$antes = count(peticionesPanel());
[$http] = pedir($b, '?_task=addressbook', 'webmail.a.test');
[$httpAjax, , $json] = ajax($b, 'webmail.a.test', 'keep-alive');
comprobar(
    $http === 200 && $httpAjax === 200 && !str_contains($json, 'session_error') && !accesosDesde($antes),
    'y no vuelve a preguntar en las peticiones siguientes (página y AJAX): una vez por sesión',
    "{$http} {$httpAjax} " . json_encode(accesosDesde($antes))
);

// Contraseña incorrecta: el error de siempre, sin preguntar al panel.
$c = navegador();
$antes = count(peticionesPanel());
$r = acceder($c, 'webmail.a.test', 'olga@b.test', 'no-es-la-clave');
comprobar(
    $r[0] === 401 && ultimoLoginImap() === ['usuario' => 'olga@b.test', 'valida' => false] && !accesosDesde($antes)
        && !str_contains($r[2], AVISO) && empty(sesion($c)['user_id']),
    'con una contraseña incorrecta no se pregunta al panel: ni el aviso ni el tiempo de respuesta delatan de quién es el buzón',
    "{$r[0]} " . json_encode(accesosDesde($antes))
);

// El buzón de otro cliente, con su contraseña correcta.
$d = navegador();
$antes = count(peticionesPanel());
$errores = registroDeErrores();
$r = acceder($d, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1');
$tras = array_slice(peticionesPanel(), $antes);
$posAcceso = array_search('/api/webmail/acceso', array_column($tras, 'ruta'), true);
comprobar(
    $r[0] === 302 && alAviso($r[1]) && ultimoLoginImap() === ['usuario' => 'olga@b.test', 'valida' => true]
        && $posAcceso !== false && $tras[$posAcceso]['cuerpo'] === ['host' => 'webmail.a.test', 'user' => 'olga@b.test', 'webmail' => 'roundcube', 'ip' => '127.0.0.1'],
    'el buzón de otro cliente, tras aceptar el IMAP su contraseña, vuelve a la pantalla de acceso con el aviso',
    "{$r[0]} {$r[1]} " . json_encode($tras) . ' ' . registros()
);
comprobar(
    empty(sesion($d)['user_id']) && cookie($d, 'roundcube_sessauth') === null,
    'sin sesión iniciada ni cookie de autenticación',
    json_encode(array_keys(sesion($d)))
);
// olga ya tiene su fila (accedió por la dirección general): no hay user_create
// y la única petición de perfil posible es la del login_after de mailway_perfil.
comprobar(
    $posAcceso !== false && !in_array('/api/webmail/profile', array_column($tras, 'ruta'), true),
    'corta antes que los complementos que van detrás (mailway_perfil no llega a pedir el perfil, que marca el buzón como configurado)',
    json_encode(array_column($tras, 'ruta'))
);
$nuevos = substr(registroDeErrores(), strlen($errores));
comprobar(
    str_contains($nuevos, 'mailway_acceso: un buzón de @b.test no puede acceder al webmail webmail.a.test; se cierra la sesión')
        && !str_contains($nuevos, 'olga@'),
    'queda en el registro de errores con el dominio del buzón, sin la dirección completa',
    $nuevos
);
[$http, , $html] = pedir($d, $r[1], 'webmail.a.test');
comprobar(
    $http === 200 && str_contains($html, AVISO) && str_contains($html, 'rcmloginuser'),
    'la pantalla de acceso lo explica: «Esta dirección ' . AVISO . '»',
    "{$http} " . (preg_match('/display_message\([^)]*\)/', $html, $m) ? $m[0] : registros())
);
[, , $html] = pedir($d, '?_task=login', 'webmail.a.test');
comprobar(!str_contains($html, AVISO), 'el aviso solo aparece al llegar desde el cierre');

// El mismo nombre en mayúsculas, con puerto y con el punto final de un nombre
// completo: Traefik lo lleva al mismo router y el panel recibe el nombre limpio.
$e = navegador();
$antes = count(peticionesPanel());
$r = acceder($e, 'Webmail.A.Test.:443', 'olga@b.test', 'Clave-de-olga-1');
$accesos = accesosDesde($antes);
comprobar(
    $r[0] === 302 && alAviso($r[1]) && count($accesos) === 1 && ($accesos[0]['cuerpo']['host'] ?? null) === 'webmail.a.test'
        && empty(sesion($e)['user_id']),
    'también por «Webmail.A.Test.:443»: el panel recibe webmail.a.test',
    "{$r[0]} {$r[1]} " . json_encode($accesos)
);

// Tras volver a acceder, el aviso no pasa a la dirección del correo.
$f = navegador();
[, , $pagina] = pedir($f, '?_task=login&_mwacceso=1', 'webmail.b.test');
preg_match('/name="_token" value="([^"]+)"/', $pagina, $m);
$respuesta = $f['con']->request('POST', '?_task=login', [
    'headers' => ['Host' => 'webmail.b.test'],
    'form_params' => [
        '_token' => $m[1] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid',
        '_url' => '_task=login&_mwacceso=1', '_user' => 'olga@b.test', '_pass' => 'Clave-de-olga-1',
    ],
]);
$destino = $respuesta->getHeaderLine('Location');
comprobar(
    $respuesta->getStatusCode() === 302 && str_contains($destino, '_task=mail') && !str_contains($destino, '_mwacceso'),
    'el buzón accede a su propio webmail de marca y el aviso no pasa a la dirección del correo',
    "{$respuesta->getStatusCode()} {$destino}"
);

/* ----------------------- Fallo abierto: el panel no sabe --------------------- */

$casos = [
    'el panel caído' => [null, 'mailway_acceso: El panel no responde en http://127.0.0.1:' . PUERTO_PANEL . ' y se deja pasar'],
    '401 (token rechazado)' => [[401, '{"error":"No","code":"webmail_token_invalid"}', 0], 'mailway_acceso: El panel ha respondido 401 a la comprobación del acceso y se deja pasar: revisa MAILWAY_WEBMAIL_TOKEN.'],
    '404 (panel sin token o anterior)' => [[404, '{"error":"Ruta no encontrada.","code":"not_found"}', 0], 'mailway_acceso: El panel ha respondido 404 a la comprobación del acceso y se deja pasar: el panel no tiene configurado'],
    '500' => [[500, '{"error":"Error interno.","code":"internal"}', 0], 'mailway_acceso: El panel ha respondido 500 a la comprobación del acceso y se deja pasar.'],
    '200 sin un permitido booleano' => [[200, '{"permitido":"no"}', 0], 'mailway_acceso: La respuesta del panel a la comprobación del acceso no es válida y se deja pasar.'],
    // Tarda 3 s: más que el plazo del complemento (2 s), y el panel simulado,
    // que atiende de una en una, queda libre antes de la siguiente petición.
    'el panel sin responder en 2 s' => [[200, '{"permitido":false}', 3], 'mailway_acceso: El panel no responde en http://127.0.0.1:' . PUERTO_PANEL . ' y se deja pasar'],
];
foreach ($casos as $caso => [$forzado, $mensaje]) {
    $g = navegador();
    $errores = registroDeErrores();
    if ($forzado === null) {
        $parado = pararPanel();
    } else {
        forzarAcceso($forzado);
    }
    $inicio = microtime(true);
    $r = acceder($g, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1');
    $segundos = microtime(true) - $inicio;
    if ($forzado === null) {
        $parado = arrancarPanel() && $parado;
    } else {
        forzarAcceso(null);
    }
    $nuevos = substr(registroDeErrores(), strlen($errores));
    comprobar(
        dentro($r, $g) && str_contains($nuevos, $mensaje) && !str_contains($nuevos, 'olga@') && !str_contains($nuevos, TOKEN)
            && ($forzado === null ? $parado : true) && $segundos < 4.5
            && (($forzado[2] ?? 0) === 0 || $segundos >= 1.8),
        "con {$caso} se accede (fallo abierto) y queda en el registro de errores sin direcciones",
        sprintf('%d %s %.1fs %s', $r[0], $r[1], $segundos, trim($nuevos) ?: registros())
    );
    // Ya está anotado: aunque ahora el panel lo denegaría, no vuelve a preguntar.
    $antes = count(peticionesPanel());
    [$http] = pedir($g, '?_task=addressbook', 'webmail.a.test');
    comprobar(
        $http === 200 && !accesosDesde($antes) && !empty(sesion($g)['user_id']),
        "y, con {$caso}, la sesión queda anotada: no se pregunta en cada petición",
        "{$http} " . json_encode(accesosDesde($antes))
    );
}

/* ------------------------------ Sin las variables ---------------------------- */

$h = navegador();
$antes = count(peticionesPanel());
$r = acceder($h, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1', 'sin');
comprobar(
    dentro($r, $h) && !accesosDesde($antes) && !isset(sesion($h)[mailway_acceso::SESION]),
    'sin MAILWAY_PANEL_INTERNAL_URL ni MAILWAY_WEBMAIL_TOKEN no hace nada (se accede sin preguntar)',
    "{$r[0]} {$r[1]} " . json_encode(accesosDesde($antes)) . ' ' . registros()
);

/* -------------------- Sesiones abiertas antes del despliegue ------------------ */

// Página normal: se comprueba en la primera petición y se cierra con el aviso.
$i = navegador();
$abierta = dentro(acceder($i, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1', 'sin'), $i);
$antes = count(peticionesPanel());
[$http, $destino] = pedir($i, '?_task=mail', 'webmail.a.test');
$accesos = accesosDesde($antes);
comprobar(
    $abierta && $http === 302 && alAviso($destino) && count($accesos) === 1
        && $accesos[0]['cuerpo'] === ['host' => 'webmail.a.test', 'user' => 'olga@b.test', 'webmail' => 'roundcube', 'ip' => '127.0.0.1']
        && empty(sesion($i)['user_id']) && cookie($i, 'roundcube_sessauth') === null,
    'una sesión ya abierta del buzón de otro cliente se cierra en su primera petición y va al acceso con el aviso',
    "{$http} {$destino} " . json_encode($accesos) . ' ' . registros()
);
[, , $html] = pedir($i, $destino, 'webmail.a.test');
comprobar(str_contains($html, AVISO), 'con el mismo aviso en la pantalla de acceso');

// AJAX (el refresco de la bandeja): el navegador recibe la orden de ir al acceso.
$j = navegador();
$abierta = dentro(acceder($j, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1', 'sin'), $j);
[$http, , $json] = ajax($j, 'webmail.a.test');
comprobar(
    $abierta && $http === 200 && str_contains($json, 'session_error') && str_contains($json, '_mwacceso=1')
        && str_contains($json, 'no puede acceder a este correo web') && empty(sesion($j)['user_id']),
    'en AJAX se cierra igual y ordena al navegador ir al acceso con el aviso, como una sesión caducada',
    "{$http} " . substr($json, 0, 400)
);

// En un marco (vista previa, ajustes): lo mismo, para la ventana entera.
$k = navegador();
$abierta = dentro(acceder($k, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1', 'sin'), $k);
[$http, , $html] = pedir($k, '?_task=settings&_action=edit-prefs&_section=general&_framed=1', 'webmail.a.test');
comprobar(
    $abierta && $http === 200 && str_contains($html, 'session_error') && str_contains($html, '_mwacceso=1')
        && empty(sesion($k)['user_id']),
    'en un marco también se cierra y se ordena ir al acceso',
    "{$http} " . (preg_match('/[^;]*session_error[^;]*/', $html, $m) ? $m[0] : substr($html, 0, 300))
);

// La de un buzón del cliente sigue, y solo se pregunta una vez.
$l = navegador();
$abierta = dentro(acceder($l, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1', 'sin'), $l);
$antes = count(peticionesPanel());
[$http] = pedir($l, '?_task=addressbook', 'webmail.a.test');
$primera = accesosDesde($antes);
[$http2] = pedir($l, '?_task=addressbook', 'webmail.a.test');
[$httpAjax, , $json] = ajax($l, 'webmail.a.test', 'keep-alive');
comprobar(
    $abierta && $http === 200 && $http2 === 200 && $httpAjax === 200 && !str_contains($json, 'session_error')
        && count($primera) === 1 && count(accesosDesde($antes)) === 1
        && (sesion($l)[mailway_acceso::SESION] ?? null) === 'webmail.a.test',
    'una sesión ya abierta del buzón del cliente sigue y se comprueba una sola vez',
    "{$http} {$http2} {$httpAjax} " . json_encode(accesosDesde($antes))
);

// Si el panel no contesta, también se anota: no se le espera en cada petición.
$fallando = navegador();
$abierta = dentro(acceder($fallando, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1', 'sin'), $fallando);
forzarAcceso([500, '{"error":"Error interno.","code":"internal"}', 0]);
$antes = count(peticionesPanel());
[$http] = pedir($fallando, '?_task=addressbook', 'webmail.a.test');
forzarAcceso(null);
[$http2] = pedir($fallando, '?_task=addressbook', 'webmail.a.test');
comprobar(
    $abierta && $http === 200 && $http2 === 200 && count(accesosDesde($antes)) === 1 && !empty(sesion($fallando)['user_id']),
    'una sesión ya abierta con el panel fallando sigue y queda anotada (no se vuelve a preguntar)',
    "{$http} {$http2} " . json_encode(accesosDesde($antes))
);

// Con la cookie compartida entre nombres (session_domain), cambiar de nombre
// vuelve a comprobar: ana, comprobada en el de A, no sirve en el de B.
$n = navegador();
$dentroA = dentro(acceder($n, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1'), $n);
$antes = count(peticionesPanel());
[$http, $destino] = pedir($n, '?_task=mail', 'webmail.b.test');
$accesos = accesosDesde($antes);
comprobar(
    $dentroA && $http === 302 && alAviso($destino) && count($accesos) === 1
        && ($accesos[0]['cuerpo']['host'] ?? null) === 'webmail.b.test' && empty(sesion($n)['user_id']),
    'la misma sesión por otro nombre se vuelve a comprobar',
    "{$http} {$destino} " . json_encode($accesos)
);

/* --------------------------- Entrada con llave de acceso ---------------------- */

// mailway_llave va antes: su login_after guarda la sesión del panel y, al
// cerrarla aquí, su session_destroy retira la contraseña temporal.
$o = navegador();
pedir($o, '?_task=login', 'webmail.a.test');
[$http, $destino] = pedir($o, '?_task=login&_action=plugin.mailway_llave_ir&_timezone=Europe%2FMadrid', 'webmail.a.test');
$estado = preg_match('#^https://portal\.test/mi-buzon/correo-web\?destino=webmail\.a\.test&estado=([A-Za-z0-9_-]{32})$#', $destino, $m) ? $m[1] : '';
$codigo = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
cambiarPanel(static function (array $e) use ($codigo): array {
    $e['codigos'][$codigo] = [200, [
        'usuario' => 'olga@b.test', 'contrasena' => 'Temporal-olga-1', 'sesion' => 'ses-olga-1',
        'expira' => (int) floor(microtime(true) * 1000) + 3600_000,
    ]];

    return $e;
});
$antes = count(peticionesPanel());
[$http, $destino] = pedir($o, "?_task=login&_action=plugin.mailway_llave&_codigo={$codigo}&_estado={$estado}", 'webmail.a.test');
$salidas = peticionesDesde($antes, '/api/webmail/llave/salir');
comprobar(
    $estado !== '' && $http === 302 && alAviso($destino) && ultimoLoginImap() === ['usuario' => 'olga@b.test', 'valida' => true]
        && count(accesosDesde($antes)) === 1 && count($salidas) === 1 && $salidas[0]['cuerpo'] === ['sesion' => 'ses-olga-1']
        && empty(sesion($o)['user_id']) && cookie($o, 'mailway_llave_fin') === null,
    'con llave de acceso, el buzón de otro cliente vuelve al acceso con el aviso y la contraseña temporal se retira',
    "{$http} {$destino} " . json_encode(array_slice(peticionesPanel(), $antes)) . ' ' . registros()
);
[, , $html] = pedir($o, $destino, 'webmail.a.test');
comprobar(str_contains($html, AVISO) && !str_contains($html, 'llave de acceso ya no es'), 'con el aviso de este complemento');
comprobar(
    str_contains(registroDeErrores(), 'no puede acceder al webmail webmail.a.test') && !str_contains(registroDeErrores(), $codigo)
        && !str_contains(registroDeErrores(), 'Temporal-'),
    'el registro no contiene el código de un solo uso de la vuelta (va en la URL) ni la contraseña temporal'
);

/* ------------------------- Roundcube dentro de Bulwark ---------------------- */

// La pasarela de Bulwark sirve este Roundcube en /roundcube/ con la cabecera
// X-Mailway-Diseno: anterior. El servidor integrado de PHP lleva /roundcube/
// al index.php de la raíz, como la pasarela al quitar el prefijo; las cookies
// con Path=/roundcube/ solo viajan en esas peticiones, como en el navegador.
const DISENO = ['X-Mailway-Diseno' => 'anterior'];
const USAR_BULWARK = '<a class="mw-usar-bulwark" href="/_mailway/usar-bulwark" target="_top">';

function intentosImap(): int
{
    return is_file(TMP . '/imap.jsonl') ? count(file(TMP . '/imap.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES)) : 0;
}

/** POST a Roundcube dentro de Bulwark: [estado HTTP, Location, cuerpo, Set-Cookie]. */
function enviarAnterior(array $navegador, string $consulta, string $host, array $campos): array
{
    $respuesta = $navegador['con']->request('POST', '/roundcube/' . $consulta, [
        'headers' => ['Host' => $host] + DISENO,
        'form_params' => $campos,
    ]);

    return [
        $respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), (string) $respuesta->getBody(),
        implode("\n", $respuesta->getHeader('Set-Cookie')),
    ];
}

/** El formulario de acceso de Roundcube dentro de Bulwark, enviado a $destino (por defecto, el suyo). */
function accederAnterior(array $navegador, string $host, string $usuario, string $clave, ?string $destino = null): array
{
    [, , $pagina] = pedir($navegador, '/roundcube/?_task=login', $host, DISENO);
    preg_match('/name="_token" value="([^"]+)"/', $pagina, $m);
    preg_match('/<form[^>]*id="login-form"[^>]*action="([^"]+)"/', $pagina, $accion);

    return enviarAnterior($navegador, $destino ?? substr(html_entity_decode($accion[1] ?? ''), strlen('/roundcube/')), $host, [
        '_token' => $m[1] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
        '_user' => $usuario, '_pass' => $clave,
    ]);
}

$v = navegador();
$respuesta = $v['con']->request('GET', '/roundcube/', ['headers' => ['Host' => 'webmail.a.test'] + DISENO]);
$pagina = (string) $respuesta->getBody();
$galletas = implode("\n", $respuesta->getHeader('Set-Cookie'));
comprobar(
    $respuesta->getStatusCode() === 200
        && preg_match('/<div id="mailway-ofrecido-acceso">\s*' . preg_quote(USAR_BULWARK, '/') . '/', $pagina)
        && !str_contains($pagina, 'mailway-diseno') && !str_contains($pagina, 'se actualizará')
        && preg_match('/<form[^>]*id="login-form"[^>]*action="\/roundcube\/\?_task=login"/', $pagina)
        && preg_match('/roundcube_sessid=[^;]+;.*path=\/roundcube\//i', $galletas),
    'dentro de Bulwark, el acceso ofrece «Usar Bulwark» sin avisos, va a /roundcube/ y deja sus cookies bajo /roundcube/',
    $respuesta->getStatusCode() . ' ' . $galletas
);
[, , $sinCabecera] = pedir(navegador(), '?_task=login', 'webmail.a.test');
comprobar(
    !str_contains($sinCabecera, 'mw-usar-bulwark') && str_contains($sinCabecera, 'action="/?_task=login"'),
    'sin la cabecera no hay «Usar Bulwark» ni prefijo'
);

$antes = count(peticionesPanel());
$r = accederAnterior($v, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1');
$accesos = accesosDesde($antes);
comprobar(
    $r[0] === 302 && str_starts_with($r[1], '/roundcube/?_task=mail') && !empty(sesion($v)['user_id'])
        && preg_match('/roundcube_sessauth=[^;]+;.*path=\/roundcube\//i', $r[3])
        && count($accesos) === 1 && $accesos[0]['cuerpo'] === ['host' => 'webmail.a.test', 'user' => 'ana@a.test', 'webmail' => 'roundcube', 'ip' => '127.0.0.1'],
    'el buzón del cliente accede a Roundcube dentro de Bulwark: vuelve a /roundcube/ y el panel comprueba el nombre como siempre',
    "{$r[0]} {$r[1]} " . json_encode($accesos) . ' ' . registros()
);
[$http, , $correo] = pedir($v, '/roundcube/?_task=mail', 'webmail.a.test', DISENO);
[$httpMarco, , $marco] = pedir($v, '/roundcube/?_task=settings&_action=preferences&_framed=1', 'webmail.a.test', DISENO);
comprobar(
    $http === 200 && str_contains($correo, '<div id="mailway-bulwark">') && str_contains($correo, '"comm_path":"/roundcube/?_task=mail"')
        && $httpMarco === 200 && !str_contains($marco, 'id="mailway-bulwark"'),
    'dentro, «Usar Bulwark» sale al pie de las carpetas y no en los marcos',
    "{$http} {$httpMarco}"
);

$antes = count(peticionesPanel());
$d = navegador();
$r = accederAnterior($d, 'webmail.a.test', 'olga@b.test', 'Clave-de-olga-1');
comprobar(
    $r[0] === 302 && str_contains($r[1], '_mwacceso=1') && empty(sesion($d)['user_id']),
    'el buzón de otro cliente tampoco accede a Roundcube dentro de Bulwark',
    "{$r[0]} {$r[1]} " . json_encode(accesosDesde($antes))
);

// Un intento de acceso que no llega como el del formulario (otra tarea en la
// dirección y _action=login en el cuerpo) no se distingue en la pasarela de
// una petición AJAX, que no limita: se rechaza sin preguntar al IMAP.
$e = navegador();
$imap = intentosImap();
$r = accederAnterior($e, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1', '?_task=mail');
$r2 = accederAnterior($e, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1', '?_task=mail&_x=_task=login');
comprobar(
    $r[0] === 401 && $r2[0] === 401 && empty(sesion($e)['user_id']) && intentosImap() === $imap,
    'dentro de Bulwark, la contraseña solo se acepta por el formulario (POST a ?_task=login), sin preguntar al IMAP',
    "{$r[0]} {$r[1]} {$r2[0]} " . (intentosImap() - $imap)
);
$f = navegador();
$r = acceder($f, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1');
comprobar(dentro($r, $f), 'sin la cabecera de Bulwark, el acceso sigue como siempre', "{$r[0]} {$r[1]}");

/* -------------------------- Varias cuentas (mailway_multicuenta) ------------- */

const OTRAS = 'mailway_multicuenta';
$buzones = ['ana@a.test' => ['Clave-de-ana-1', 'Temporal-ana-1'], 'olga@b.test' => ['Clave-de-olga-1']];
foreach (range(1, 5) as $n) {
    $buzones["a{$n}@a.test"] = ["Clave-de-a{$n}"];
}
file_put_contents(TMP . '/imap.json', json_encode($buzones));
cambiarPanel(static function (array $e) use ($buzones): array {
    $e['marcas']['webmail.a.test'] = array_values(array_diff(array_keys($buzones), ['olga@b.test']));

    return $e;
});

/** El token de la sesión, que Roundcube crea al pintar la página (como en el navegador tras cada cambio). */
function tokenDePagina(array $navegador): string
{
    pedir($navegador, '?_task=addressbook', 'webmail.a.test');

    return (string) (sesion($navegador)['request_token'] ?? '');
}

/** Añadir, cambiar o quitar: [estado HTTP, Location]. Con el token de la sesión, salvo que se dé otro. */
function cuenta(array $navegador, string $hacer, string $usuario, string $clave = '', ?string $token = null): array
{
    $respuesta = $navegador['con']->request('POST', '?_task=login&_action=plugin.mailway_multicuenta', [
        'headers' => ['Host' => 'webmail.a.test'],
        'form_params' => [
            '_token' => $token ?? tokenDePagina($navegador),
            '_hacer' => $hacer, '_cuenta' => $usuario, '_clave' => $clave,
        ],
    ]);

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location')];
}

/** El buzón abierto y los demás, en orden. */
function cuentas(array $navegador): string
{
    $sesion = sesion($navegador);
    $otras = array_keys((array) ($sesion[OTRAS] ?? []));
    sort($otras);

    return ($sesion['username'] ?? '-') . '|' . implode(',', $otras);
}

/** Accede con llave de acceso: usuario, contraseña temporal y sesión del panel. */
function accederConLlave(array $navegador, string $usuario, string $clave, string $sesionLlave): void
{
    pedir($navegador, '?_task=login', 'webmail.a.test');
    [, $destino] = pedir($navegador, '?_task=login&_action=plugin.mailway_llave_ir&_timezone=Europe%2FMadrid', 'webmail.a.test');
    preg_match('#estado=([A-Za-z0-9_-]{32})$#', $destino, $m);
    $codigo = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    cambiarPanel(static function (array $e) use ($codigo, $usuario, $clave, $sesionLlave): array {
        $e['codigos'][$codigo] = [200, [
            'usuario' => $usuario, 'contrasena' => $clave, 'sesion' => $sesionLlave,
            'expira' => (int) floor(microtime(true) * 1000) + 3600_000,
        ]];

        return $e;
    });
    pedir($navegador, "?_task=login&_action=plugin.mailway_llave&_codigo={$codigo}&_estado=" . ($m[1] ?? ''), 'webmail.a.test');
}

$n = navegador();
acceder($n, 'webmail.a.test', 'ana@a.test', 'Clave-de-ana-1');
$imap = intentosImap();
$sinToken = cuenta($n, 'anadir', 'a1@a.test', 'Clave-de-a1', 'no-es-el-token');
[$httpGet] = pedir($n, '?_task=login&_action=plugin.mailway_multicuenta&_hacer=anadir&_cuenta=a1@a.test&_clave=Clave-de-a1', 'webmail.a.test');
comprobar(
    $sinToken[0] === 302 && $httpGet === 302 && cuentas($n) === 'ana@a.test|' && intentosImap() === $imap,
    'varias cuentas: sin el token de la sesión o por GET no se añade nada ni se pregunta al IMAP',
    cuentas($n) . " {$sinToken[0]} {$httpGet}"
);
$fuera = navegador();
$r = cuenta($fuera, 'anadir', 'a1@a.test', 'Clave-de-a1');
comprobar(
    $r[0] === 302 && empty(sesion($fuera)['user_id']) && intentosImap() === $imap,
    'sin sesión abierta tampoco',
    "{$r[0]} {$r[1]}"
);
$r = cuenta($n, 'anadir', 'a1@a.test', 'no-es-la-clave');
comprobar(
    str_contains($r[1], '_mwcuenta=error') && cuentas($n) === 'ana@a.test|',
    'con una contraseña incorrecta se sigue en el buzón de antes, con el aviso',
    "{$r[1]} " . cuentas($n) . ' ' . registros()
);
$antes = count(peticionesPanel());
$r = cuenta($n, 'anadir', 'olga@b.test', 'Clave-de-olga-1');
comprobar(
    str_contains($r[1], '_mwcuenta=otro') && cuentas($n) === 'ana@a.test|'
        && in_array('olga@b.test', array_column(array_column(accesosDesde($antes), 'cuerpo'), 'user'), true),
    'el buzón de otro cliente no se añade en un webmail de marca: lo decide el panel y se sigue en el de antes',
    "{$r[1]} " . cuentas($n) . ' ' . registros()
);
[$http] = pedir($n, '?_task=addressbook', 'webmail.a.test');
comprobar($http === 200 && !empty(sesion($n)['user_id']), 'y la sesión de antes sigue abierta', (string) $http);

$idAntes = cookie($n, 'roundcube_sessid');
$tokenAntes = tokenDePagina($n);
$antes = count(peticionesPanel());
$r = cuenta($n, 'anadir', 'A1@a.test', 'Clave-de-a1');
$sesion = sesion($n);
comprobar(
    $r[0] === 302 && str_contains($r[1], '_task=mail') && !str_contains($r[1], '_mwcuenta') && cuentas($n) === 'a1@a.test|ana@a.test'
        && count(accesosDesde($antes)) === 1 && cookie($n, 'roundcube_sessid') !== $idAntes && ($sesion['request_token'] ?? '') !== $tokenAntes,
    'con la contraseña buena se abre la otra cuenta, por el acceso normal (pregunta al panel) y con sesión y token nuevos',
    "{$r[1]} " . cuentas($n) . ' ' . registros()
);
comprobar(
    !str_contains(serialize($sesion), 'Clave-de-') && ($sesion[OTRAS]['ana@a.test']['clave'] ?? '') !== '',
    'las contraseñas guardadas en la sesión van cifradas'
);
$r = cuenta($n, 'anadir', 'ana@a.test', 'Clave-de-ana-1');
comprobar(str_contains($r[1], '_mwcuenta=repetida') && cuentas($n) === 'a1@a.test|ana@a.test', 'una cuenta que ya está no se repite', $r[1]);
foreach (['a2', 'a3', 'a4'] as $otro) {
    cuenta($n, 'anadir', "{$otro}@a.test", "Clave-de-{$otro}");
}
$imap = intentosImap();
$r = cuenta($n, 'anadir', 'a5@a.test', 'Clave-de-a5');
comprobar(
    str_contains($r[1], '_mwcuenta=tope') && cuentas($n) === 'a4@a.test|a1@a.test,a2@a.test,a3@a.test,ana@a.test' && intentosImap() === $imap,
    'cinco como mucho: la sexta se rechaza en el servidor, sin preguntar al IMAP',
    "{$r[1]} " . cuentas($n)
);
$r = cuenta($n, 'cambiar', 'ana@a.test');
comprobar(
    !str_contains($r[1], '_mwcuenta') && cuentas($n) === 'ana@a.test|a1@a.test,a2@a.test,a3@a.test,a4@a.test',
    'se cambia a otra sin escribir la contraseña',
    "{$r[1]} " . cuentas($n)
);
$r = cuenta($n, 'cambiar', 'olga@b.test');
comprobar(str_contains($r[1], '_mwcuenta=error') && str_starts_with(cuentas($n), 'ana@a.test|'), 'pero solo a una de la lista', $r[1]);
$r = cuenta($n, 'quitar', 'a1@a.test');
comprobar(
    str_contains($r[1], '_mwcuenta=quitada') && cuentas($n) === 'ana@a.test|a2@a.test,a3@a.test,a4@a.test',
    'quitar una deja las demás',
    "{$r[1]} " . cuentas($n)
);
// La contraseña de una guardada ha cambiado.
file_put_contents(TMP . '/imap.json', json_encode(['a2@a.test' => ['Otra-clave']] + $buzones));
$r = cuenta($n, 'cambiar', 'a2@a.test');
comprobar(
    str_contains($r[1], '_mwcuenta=clave') && str_starts_with(cuentas($n), 'ana@a.test|') && !str_contains(cuentas($n), 'a2@'),
    'si la contraseña guardada ya no vale, se sigue en la de antes y esa cuenta sale de la lista',
    "{$r[1]} " . cuentas($n)
);
// Otra persona accede en el mismo navegador: el formulario empieza de cero.
[$http, $destino] = pedir($n, '?_task=logout&_token=' . tokenDePagina($n), 'webmail.a.test');
comprobar(cuentas($n) === '-|', 'cerrar la sesión las cierra todas', "{$http} {$destino} " . cuentas($n));
acceder($n, 'webmail.a.test', 'a3@a.test', 'Clave-de-a3');
comprobar(cuentas($n) === 'a3@a.test|', 'y un acceso nuevo en el mismo navegador empieza con la lista vacía', cuentas($n));
// Lo mismo sin cerrar antes: el formulario enviado con una sesión abierta.
cuenta($n, 'anadir', 'a4@a.test', 'Clave-de-a4');
$token = tokenDePagina($n);
$n['con']->request('POST', '?_task=login', ['headers' => ['Host' => 'webmail.a.test'], 'form_params' => [
    '_token' => $token, '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
    '_user' => 'ana@a.test', '_pass' => 'Clave-de-ana-1',
]]);
comprobar(
    cuentas($n) === 'a4@a.test|a3@a.test',
    'y con una sesión abierta, Roundcube no admite el formulario de acceso: nadie se suma a la lista por ahí',
    cuentas($n)
);

// Una cuenta abierta con llave de acceso: su contraseña temporal se conserva
// al cambiar y se retira al cerrar la sesión, aunque no sea la abierta.
$q = navegador();
accederConLlave($q, 'ana@a.test', 'Temporal-ana-1', 'ses-ana-1');
$antes = count(peticionesPanel());
$abierta = cuentas($q);
cuenta($q, 'anadir', 'a1@a.test', 'no-es-la-clave');
cuenta($q, 'anadir', 'a1@a.test', 'Clave-de-a1');
$enLaOtra = cuentas($q);
cuenta($q, 'cambiar', 'ana@a.test');
cuenta($q, 'cambiar', 'a1@a.test');
comprobar(
    $abierta === 'ana@a.test|' && $enLaOtra === 'a1@a.test|ana@a.test' && cuentas($q) === 'a1@a.test|ana@a.test'
        && !peticionesDesde($antes, '/api/webmail/llave/salir'),
    'con llave de acceso, ir y volver conserva su contraseña temporal',
    "{$abierta} {$enLaOtra} " . cuentas($q) . ' ' . json_encode(peticionesDesde($antes, '/api/webmail/llave/salir'))
);
pedir($q, '?_task=logout&_token=' . tokenDePagina($q), 'webmail.a.test');
comprobar(
    array_column(peticionesDesde($antes, '/api/webmail/llave/salir'), 'cuerpo') === [['sesion' => 'ses-ana-1']],
    'y cerrar la sesión desde la otra cuenta la retira',
    json_encode(peticionesDesde($antes, '/api/webmail/llave/salir'))
);
$q = navegador();
accederConLlave($q, 'ana@a.test', 'Temporal-ana-1', 'ses-ana-2');
cuenta($q, 'anadir', 'a1@a.test', 'Clave-de-a1');
$antes = count(peticionesPanel());
cuenta($q, 'quitar', 'ana@a.test');
comprobar(
    cuentas($q) === 'a1@a.test|' && array_column(peticionesDesde($antes, '/api/webmail/llave/salir'), 'cuerpo') === [['sesion' => 'ses-ana-2']],
    'quitar de la lista la cuenta de la llave también la retira',
    cuentas($q) . ' ' . json_encode(peticionesDesde($antes, '/api/webmail/llave/salir'))
);
$q = navegador();
accederConLlave($q, 'ana@a.test', 'Temporal-ana-1', 'ses-ana-3');
cuenta($q, 'anadir', 'a1@a.test', 'Clave-de-a1');
// El panel ya no admite la contraseña temporal de ana: la cuenta sale de la lista.
file_put_contents(TMP . '/imap.json', json_encode(['ana@a.test' => ['Clave-de-ana-1']] + $buzones));
$antes = count(peticionesPanel());
$r = cuenta($q, 'cambiar', 'ana@a.test');
comprobar(
    str_contains($r[1], '_mwcuenta=clave') && cuentas($q) === 'a1@a.test|'
        && array_column(peticionesDesde($antes, '/api/webmail/llave/salir'), 'cuerpo') === [['sesion' => 'ses-ana-3']],
    'una cuenta de llave que ya no se abre sale de la lista y se retira',
    "{$r[1]} " . cuentas($q) . ' ' . json_encode(peticionesDesde($antes, '/api/webmail/llave/salir'))
);
file_put_contents(TMP . '/imap.json', json_encode($buzones));
$q = navegador();
accederConLlave($q, 'ana@a.test', 'Temporal-ana-1', 'ses-ana-4');
$token = tokenDePagina($q);
// Ni la nueva ni la de antes.
file_put_contents(TMP . '/imap.json', json_encode(['ana@a.test' => ['Clave-de-ana-1']] + $buzones));
$antes = count(peticionesPanel());
$r = cuenta($q, 'anadir', 'a1@a.test', 'no-es-la-clave', $token);
comprobar(
    str_contains($r[1], '_task=login') && empty(sesion($q)['user_id'])
        && array_column(peticionesDesde($antes, '/api/webmail/llave/salir'), 'cuerpo') === [['sesion' => 'ses-ana-4']],
    'si no se puede reabrir ninguna, se cierra la sesión y se retira la contraseña temporal',
    "{$r[1]} " . json_encode(peticionesDesde($antes, '/api/webmail/llave/salir'))
);
file_put_contents(TMP . '/imap.json', json_encode($buzones));
comprobar(
    !preg_match('/Clave-de-|Temporal-/', registroDeErrores()),
    'ninguna contraseña en los registros'
);

/* ---------------------------------- Registros -------------------------------- */

$lineas = array_filter(explode("\n", registroDeErrores()), static fn (string $l): bool => str_contains($l, 'mailway_acceso'));
comprobar(
    $lineas !== [] && !array_filter($lineas, static fn (string $l): bool => (bool) preg_match('/[a-z0-9._-]+@[a-z0-9.-]+/', $l))
        && !str_contains(registroDeErrores(), TOKEN),
    'ninguna línea de mailway_acceso del registro contiene una dirección completa ni el token',
    implode(' | ', array_slice($lineas, 0, 3))
);

/* ---------------------------------- Final ----------------------------------- */

pararPanel();
foreach ($procesos as $proceso) {
    proc_terminate($proceso);
}
foreach (array_keys($enlacesRc) as $nombre) {
    @unlink("{$complementosRc}/{$nombre}");
}
array_map('unlink', glob($registrosRc . '/*') ?: []);
foreach ([$base, TMP . '/panel.json', TMP . '/panel.jsonl', $enrutador, TMP . '/imap.json', TMP . '/imap.jsonl', $imapFalso,
    $prependRc, $configRc . '/config.inc.php', TMP . '/rc.log', TMP . '/rc-sin.log'] as $f) {
    @unlink($f);
}
foreach ([$registrosRc, $configRc, $complementosRc, TMP] as $d) {
    @rmdir($d);
}
if ($fallos > 0) {
    echo "FALLO: {$fallos} comprobaciones del complemento mailway_acceso han fallado.\n";
    exit(1);
}
echo 'OK: complemento mailway_acceso con Roundcube ' . RCMAIL_VERSION . "\n";
exit(0);
