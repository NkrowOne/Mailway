<?php

/*
 * Prueba de «Recordarme durante 7 días» (complemento mailway_sesion) con la
 * imagen real de Roundcube.
 *
 * Un navegador simulado (cliente HTTP con cookies) entra por el index.php de la
 * imagen (servidor integrado de PHP, configuración de producción mailway.php,
 * base SQLite desechable e IMAP falso) con los complementos mailway_* en el
 * orden de deploy/docker-compose.mail.yml. El panel de Mailway (para la
 * entrada con llave) se simula con otro servidor integrado de PHP en
 * 127.0.0.1, dentro del mismo contenedor y sin red.
 *
 * Cubre la casilla (a la vista, sin marcar, delante de «Acceder»), la sesión de
 * siempre sin marcarla (30 minutos y cookies sin fecha, que mueren al cerrar el
 * navegador), la de 7 días al marcarla (fila de la base, cookies con fecha,
 * sigue tras cerrar el navegador, también por AJAX), la cookie de
 * autenticación renovada al cambiar de franja (vuelve a llevar fecha), el
 * cierre a los 7 días con su aviso (página y AJAX), un acceso nuevo sin
 * marcar encima de una sesión recordada, salir, el cierre por contraseña
 * cambiada (con y sin «Recordarme») y la entrada con llave (la casilla viaja
 * en el enlace, el canje la pide al panel y la sesión dura lo que la
 * contraseña temporal).
 *
 * Necesita la carpeta deploy entera (lee los compose):
 *
 *   docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_sesion.php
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
require_once $roundcubeDir . '/mailway_sesion/mailway_sesion.php';
require_once $roundcubeDir . '/mailway_llave/mailway_llave.php';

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

const SIETE_DIAS = 7 * 86400;
const MEDIA_FRANJA = SIETE_DIAS / 2;

/* ------------------------------- Validación ---------------------------------- */

$ahoraMs = (int) floor(microtime(true) * 1000);
$canje = ['usuario' => 'ana@cliente.es', 'contrasena' => 'Temporal-1', 'sesion' => 'ses_1', 'expira' => $ahoraMs + 30 * 86400_000];
comprobar(
    (mailway_llave::validarCanje($canje, $ahoraMs)['expira'] ?? 0) === $ahoraMs + 12 * 3600_000
        && (mailway_llave::validarCanje($canje, $ahoraMs, true)['expira'] ?? 0) === $ahoraMs + SIETE_DIAS * 1000,
    'la contraseña temporal de la llave se recorta a 12 horas, y a 7 días con «Recordarme», diga lo que diga el panel'
);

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
    comprobar(
        in_array('mailway_sesion', $lista, true)
            && str_contains($texto, '- ./roundcube/mailway_sesion:/var/www/html/plugins/mailway_sesion:ro'),
        "{$fichero}: mailway_sesion en ROUNDCUBEMAIL_PLUGINS y montado en solo lectura"
    );
    if (!$ordenProduccion) {
        $ordenProduccion = array_values(array_filter($lista, static fn (string $p): bool => str_starts_with($p, 'mailway_')));
    }
}

/* ----------------------- Panel simulado, IMAP falso y webmail ----------------- */

$puertoPanel = 18785;
$puertoImap = 18786;
$puertoRc = 18787;
const TOKEN = 'secreto-de-prueba';
$tmp = '/tmp/mailway-sesion';
@mkdir($tmp, 0700);
$base = "{$tmp}/roundcube.db";
$enrutador = "{$tmp}/panel.php";
$imapFalso = "{$tmp}/imap.php";
$configRc = "{$tmp}/config";
$complementosRc = "{$tmp}/complementos";
$prependRc = "{$tmp}/prepend.php";
$registrosRc = "{$tmp}/registro";
foreach ([$base, "{$tmp}/panel.json", "{$tmp}/panel.jsonl", "{$tmp}/imap.json"] as $f) {
    @unlink($f);
}
foreach ([$configRc, $complementosRc, $registrosRc] as $d) {
    @mkdir($d, 0700);
}
array_map('unlink', glob($registrosRc . '/*') ?: []);

// El panel contesta según el fichero de estado y anota cada petición. Los
// códigos se gastan al canjearlos, como en el panel de verdad.
file_put_contents($enrutador, <<<'PHP'
<?php
$fichero = '/tmp/mailway-sesion/panel.json';
$estado = json_decode((string) @file_get_contents($fichero), true) ?: [];
$ruta = (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$cuerpo = json_decode((string) file_get_contents('php://input'), true);
file_put_contents('/tmp/mailway-sesion/panel.jsonl', json_encode([
    'ruta' => $ruta,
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
switch ($ruta) {
    case '/api/webmail/llave/portal':
        ($_GET['host'] ?? '') === '127.0.0.1'
            ? $responder(200, ['portal' => 'https://portal.test/'])
            : $responder(404, ['error' => 'No encontrado.', 'code' => 'not_found']);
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
        $responder(200, $r);
        return;
    case '/api/webmail/llave/salir':
        $responder(200, ['ok' => true]);
        return;
    case '/api/webmail/llave/estado':
        $responder(200, ['ofrecer' => false, 'tieneLlave' => false, 'portal' => null]);
        return;
    default:
        $responder(404, ['error' => 'No encontrado.', 'code' => 'not_found']);
}
PHP);

// IMAP mínimo: LOGIN solo con el usuario y la contraseña del fichero de estado;
// al resto de órdenes, OK. Una conexión cada vez.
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
                $estado = json_decode((string) @file_get_contents('/tmp/mailway-sesion/imap.json'), true) ?: [];
                $usuario = $clave = null;
                if (preg_match('/^' . $cadena . ' ' . $cadena . '$/', $resto, $m)) {
                    $usuario = stripcslashes($m[1]);
                    $clave = stripcslashes($m[2]);
                }
                $valida = $usuario !== null && isset($estado[$usuario]) && $clave === $estado[$usuario];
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

function estadoPanel(array $estado): void
{
    file_put_contents('/tmp/mailway-sesion/panel.json', json_encode($estado));
}

/** Peticiones al panel de esta ruta, en orden. */
function peticionesPanel(string $ruta): array
{
    $lineas = is_file('/tmp/mailway-sesion/panel.jsonl')
        ? file('/tmp/mailway-sesion/panel.jsonl', \FILE_IGNORE_NEW_LINES | \FILE_SKIP_EMPTY_LINES)
        : [];

    return array_values(array_filter(
        array_map(static fn (string $l): array => json_decode($l, true), $lineas),
        static fn (array $p): bool => $p['ruta'] === $ruta,
    ));
}

/** Usuarios y contraseñas que acepta el IMAP falso. */
function cuentasImap(array $cuentas): void
{
    file_put_contents('/tmp/mailway-sesion/imap.json', json_encode($cuentas));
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

estadoPanel([]);
cuentasImap(['ana@cliente.es' => 'Clave-de-Ana-1', 'luis@cliente.es' => 'Clave-de-Luis-1']);
$silencio = [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w']];
$procesos = [
    proc_open([\PHP_BINARY, '-S', "127.0.0.1:{$puertoPanel}", $enrutador], $silencio + [2 => ['file', '/dev/null', 'w']], $tuberias),
    proc_open([\PHP_BINARY, $imapFalso, (string) $puertoImap], $silencio + [2 => ['file', "{$tmp}/imap.log", 'w']], $tuberias),
    proc_open(
        [\PHP_BINARY, '-d', "auto_prepend_file={$prependRc}", '-S', "127.0.0.1:{$puertoRc}", '-t', INSTALL_PATH . 'public_html'],
        $silencio + [2 => ['file', "{$tmp}/rc.log", 'w']],
        $tuberias,
        INSTALL_PATH . 'public_html',
        [
            'PATH' => (string) getenv('PATH'),
            'RCUBE_CONFIG_PATH' => INSTALL_PATH . 'config/' . \PATH_SEPARATOR . $configRc . '/',
            'MAILWAY_PANEL_INTERNAL_URL' => "http://127.0.0.1:{$puertoPanel}",
            'MAILWAY_WEBMAIL_TOKEN' => TOKEN,
        ]
    ),
];
register_shutdown_function(static function () use ($procesos): void {
    foreach ($procesos as $proceso) {
        if (is_resource($proceso)) {
            proc_terminate($proceso);
        }
    }
});
$escuchan = true;
foreach ([$puertoPanel, $puertoImap, $puertoRc] as $p) {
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
comprobar($escuchan, "panel simulado, IMAP falso y Roundcube (index.php) escuchando en 127.0.0.1:{$puertoPanel}, :{$puertoImap} y :{$puertoRc}");
if (!$escuchan) {
    exit(1);
}

// La base la crea Roundcube con el esquema de la imagen en la primera petición;
// esta conexión lee (y, para adelantar el reloj, cambia) las sesiones.
$rcube = rcube::get_instance();
$rcube->config->set('db_dsnw', 'sqlite:///' . $base . '?mode=0600');

/** Un navegador nuevo: cliente HTTP con su propio tarro de cookies. */
function navegador(?\GuzzleHttp\Cookie\CookieJar $tarro = null): array
{
    global $rcube, $puertoRc;
    $tarro ??= new \GuzzleHttp\Cookie\CookieJar();
    $cliente = $rcube->get_http_client([
        'base_uri' => "http://127.0.0.1:{$puertoRc}/",
        'cookies' => $tarro,
        'allow_redirects' => false,
        'http_errors' => false,
        'timeout' => 20,
    ]);

    return [$cliente, $tarro];
}

/**
 * El mismo navegador tras cerrarlo y abrirlo: solo quedan las cookies con
 * fecha. Un tarro nuevo con copias, para no tocar el del original.
 */
function reabierto(array $navegador): array
{
    $tarro = new \GuzzleHttp\Cookie\CookieJar();
    foreach ($navegador[1] as $c) {
        $tarro->setCookie(new \GuzzleHttp\Cookie\SetCookie($c->toArray()));
    }
    $tarro->clearSessionCookies();

    return navegador($tarro);
}

/** GET como un navegador: [estado HTTP, Location, cuerpo, cabeceras Set-Cookie]. */
function pedir(array $navegador, string $consulta, array $cabeceras = []): array
{
    $respuesta = $navegador[0]->request('GET', $consulta, ['headers' => $cabeceras]);

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), (string) $respuesta->getBody(), $respuesta->getHeader('Set-Cookie')];
}

/** La cookie (sin caducar) de ese nombre, o null. */
function galleta(array $navegador, string $nombre): ?\GuzzleHttp\Cookie\SetCookie
{
    foreach ($navegador[1] as $c) {
        if ($c->getName() === $nombre && !$c->isExpired()) {
            return $c;
        }
    }

    return null;
}

function cookie(array $navegador, string $nombre): ?string
{
    $c = galleta($navegador, $nombre);

    return $c ? (string) $c->getValue() : null;
}

/** Segundos que le quedan a la cookie, o null si no lleva fecha (muere al cerrar el navegador). */
function vidaCookie(array $navegador, string $nombre): ?int
{
    $c = galleta($navegador, $nombre);
    $expira = $c ? $c->getExpires() : null;

    return $expira === null ? null : (int) $expira - time();
}

/** ¿Da esta respuesta la cookie de ese nombre con fecha de caducidad (y no para borrarla)? */
function enviadaConFecha(array $setCookies, string $nombre): bool
{
    foreach ($setCookies as $linea) {
        if (str_starts_with($linea, $nombre . '=') && preg_match('/;\s*expires=/i', $linea)
            && !preg_match('/;\s*Max-Age=0(;|$)/i', $linea) && !str_starts_with($linea, $nombre . '=-del-')
            && !str_starts_with($linea, $nombre . '=deleted')
        ) {
            return true;
        }
    }

    return false;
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

/** Cambia la sesión guardada de ese navegador (para adelantar el reloj). */
function cambiarSesion(array $navegador, callable $cambio): void
{
    global $rcube;
    $datos = '';
    foreach ($cambio(sesion($navegador)) as $clave => $valor) {
        $datos .= $clave . '|' . serialize($valor);
    }
    $db = $rcube->get_dbh();
    $db->query(
        'UPDATE ' . $db->table_name('session', true) . ' SET `vars` = ? WHERE `sess_id` = ?',
        base64_encode($datos),
        (string) cookie($navegador, 'roundcube_sessid')
    );
}

/** Segundos que le quedan a la fila de la sesión en la base, o null si no hay fila. */
function vidaFila(array $navegador): ?int
{
    global $rcube;
    $db = $rcube->get_dbh();
    $fila = $db->fetch_assoc($db->query(
        "SELECT CAST(strftime('%s', `expires_at`) AS INTEGER) - CAST(strftime('%s', 'now') AS INTEGER) AS `vida` FROM "
            . $db->table_name('session', true) . ' WHERE `sess_id` = ?',
        (string) cookie($navegador, 'roundcube_sessid')
    ));

    return is_array($fila) ? (int) $fila['vida'] : null;
}

/** Acceso con contraseña desde un navegador nuevo: [navegador, estado HTTP, Location, Set-Cookie]. */
function acceder(string $usuario, string $clave, bool $recordar, ?array $n = null): array
{
    $n ??= navegador();
    [, , $pagina] = pedir($n, '?_task=login');
    preg_match('/name="_token" value="([^"]+)"/', $pagina, $m);
    $campos = [
        '_token' => $m[1] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
        '_user' => $usuario, '_pass' => $clave,
    ];
    if ($recordar) {
        $campos['_mwrecordar'] = '1';
    }
    $respuesta = $n[0]->request('POST', '?_task=login', ['form_params' => $campos]);

    return [$n, $respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), $respuesta->getHeader('Set-Cookie')];
}

/** ¿Está dentro? La bandeja contesta con la página del correo, no con el acceso. */
function dentro(array $navegador): bool
{
    [$http, , $html] = pedir($navegador, '?_task=mail&_mbox=INBOX');

    return $http === 200 && str_contains($html, '"task":"mail"') && !str_contains($html, 'id="rcmloginuser"');
}

/** Petición AJAX como rcmail.http_post, con el token de la sesión: [estado HTTP, cuerpo, Set-Cookie]. */
function ajax(array $navegador, string $accion): array
{
    $respuesta = $navegador[0]->request('POST', "?_task=mail&_action={$accion}&_remote=1", [
        'headers' => ['X-Roundcube-Request' => (string) (sesion($navegador)['request_token'] ?? '')],
        'form_params' => ['_remote' => '1', '_unlock' => '0'],
    ]);

    return [$respuesta->getStatusCode(), (string) $respuesta->getBody(), $respuesta->getHeader('Set-Cookie')];
}

/** Avisos (display_message) que una página deja preparados: sus textos. */
function avisos(string $pagina): array
{
    preg_match_all('/display_message\(("(?:[^"\\\\]|\\\\.)*"),/', $pagina, $m);

    return array_map('json_decode', $m[1]);
}

/** Las últimas líneas de los registros, para entender un fallo. */
function registros(): string
{
    $salida = [];
    foreach (glob('/tmp/mailway-sesion/registro/*') ?: [] as $f) {
        $salida[] = basename($f) . ': ' . implode(' | ', array_slice(file($f, \FILE_IGNORE_NEW_LINES) ?: [], -3));
    }

    return implode(' || ', $salida);
}

function casi(?int $valor, int $esperado, int $margen = 60): bool
{
    return $valor !== null && abs($valor - $esperado) <= $margen;
}

/* ------------------------- Casilla de la pantalla de acceso ------------------- */

$a = navegador();
[$http, , $html] = pedir($a, '?_task=login');
$casilla = strpos($html, 'id="mwrecordar"');
$acceder = strpos($html, 'id="rcmloginsubmit"');
comprobar(
    $http === 200 && $casilla !== false && $acceder !== false && $casilla < $acceder
        && preg_match('#<p class="mailway-recordar"><span class="custom-control custom-checkbox"><input type="checkbox" name="_mwrecordar" id="mwrecordar" value="1" class="custom-control-input"><label for="mwrecordar" class="custom-control-label">Recordarme durante 7 días</label></span></p>#u', $html)
        // Con los complementos fuera de INSTALL_PATH (los enlaces de la prueba)
        // Roundcube no enlaza las hojas de estilo; en la imagen van dentro.
        && (str_contains($html, 'mailway_sesion/mailway_sesion.css')
            || !str_starts_with((string) realpath($complementosRc . '/mailway_sesion'), INSTALL_PATH)),
    'la casilla «Recordarme durante 7 días» está en el formulario, sin marcar, delante de «Acceder» (y con su estilo, en la imagen)',
    substr($html, max(0, (int) $casilla - 200), 600)
);
comprobar(
    !preg_match('/id="mwrecordar"[^>]*checked/', $html),
    'la casilla no viene marcada (un equipo compartido no debe quedarse con el correo abierto)'
);

/* ------------------------- Sin «Recordarme»: lo de siempre -------------------- */

[$normal, $http, $destino, $setCookies] = acceder('ana@cliente.es', 'Clave-de-Ana-1', false);
comprobar(
    $http === 302 && str_contains($destino, '_task=mail') && dentro($normal),
    'sin marcar la casilla se entra como siempre',
    "{$http} {$destino} " . registros()
);
comprobar(
    !isset(sesion($normal)[mailway_sesion::SESION_RECORDAR]) && casi(vidaFila($normal), 30 * 60)
        && vidaCookie($normal, 'roundcube_sessid') === null && vidaCookie($normal, 'roundcube_sessauth') === null,
    'sin «Recordarme», la sesión dura 30 minutos y sus cookies no llevan fecha',
    json_encode([vidaFila($normal), vidaCookie($normal, 'roundcube_sessid'), vidaCookie($normal, 'roundcube_sessauth')])
);
comprobar(!dentro(reabierto($normal)), 'sin «Recordarme», al cerrar el navegador hay que volver a acceder');

/* ------------------------------ Con «Recordarme» ------------------------------ */

[$rec, $http, $destino, $setCookies] = acceder('ana@cliente.es', 'Clave-de-Ana-1', true);
$hasta = sesion($rec)[mailway_sesion::SESION_RECORDAR] ?? null;
comprobar(
    $http === 302 && str_contains($destino, '_task=mail') && is_int($hasta) && casi($hasta - time(), SIETE_DIAS, 30),
    'con la casilla marcada se entra y la sesión queda recordada 7 días',
    "{$http} {$destino} " . json_encode($hasta) . ' ' . registros()
);
comprobar(
    enviadaConFecha($setCookies, 'roundcube_sessid') && enviadaConFecha($setCookies, 'roundcube_sessauth')
        && casi(vidaCookie($rec, 'roundcube_sessid'), SIETE_DIAS) && casi(vidaCookie($rec, 'roundcube_sessauth'), SIETE_DIAS),
    'al acceder, las dos cookies llevan la fecha de caducidad de la sesión (7 días)',
    json_encode([vidaCookie($rec, 'roundcube_sessid'), vidaCookie($rec, 'roundcube_sessauth'), $setCookies])
);
comprobar(dentro($rec), 'la sesión recordada sigue dentro en la siguiente petición (la cookie de autenticación vale con franjas de 7 días)');
comprobar(casi(vidaFila($rec), SIETE_DIAS), 'la fila de la sesión en la base dura 7 días', json_encode(vidaFila($rec)));
$reabierto = reabierto($rec);
comprobar(
    cookie($reabierto, 'roundcube_sessid') !== null && dentro($reabierto),
    'con «Recordarme», tras cerrar el navegador se sigue dentro'
);
[$http, $cuerpo, $setCookies] = ajax($rec, 'refresh');
comprobar(
    $http === 200 && !str_contains($cuerpo, 'session_error') && enviadaConFecha($setCookies, 'roundcube_sessid')
        && enviadaConFecha($setCookies, 'roundcube_sessauth'),
    'por AJAX también: dentro y con las dos cookies otra vez con fecha',
    "{$http} " . substr($cuerpo, 0, 200) . ' ' . json_encode($setCookies)
);

// Roundcube da la cookie de autenticación por franjas de media duración y
// acepta la actual y las dos anteriores; al ver una anterior, la renueva y la
// manda sin fecha. Una de hace 3,5 días tiene que seguir valiendo y volver
// con fecha.
$auth = (string) cookie($rec, 'roundcube_sessauth');
$guion = strrpos($auth, '-');
$franja = (int) substr($auth, $guion + 1);
galleta($rec, 'roundcube_sessauth')->setValue(substr($auth, 0, $guion + 1) . ($franja - MEDIA_FRANJA));
[$http, , $html, $setCookies] = pedir($rec, '?_task=mail&_mbox=INBOX');
comprobar(
    $http === 200 && str_contains($html, '"task":"mail"') && cookie($rec, 'roundcube_sessauth') === $auth
        && enviadaConFecha($setCookies, 'roundcube_sessauth') && casi(vidaCookie($rec, 'roundcube_sessauth'), $hasta - time()),
    'la cookie de autenticación de la franja anterior sigue valiendo y Roundcube la renueva con la fecha de la sesión',
    "{$http} " . json_encode([$auth, cookie($rec, 'roundcube_sessauth'), $setCookies])
);
galleta($rec, 'roundcube_sessauth')->setValue(substr($auth, 0, $guion + 1) . ($franja - 3 * MEDIA_FRANJA));
comprobar(!dentro($rec), 'una cookie de autenticación de hace más de 7 días ya no vale');

/* ------------------------------ A los 7 días ---------------------------------- */

[$rec, $http] = acceder('ana@cliente.es', 'Clave-de-Ana-1', true);
cambiarSesion($rec, static fn (array $s): array => [mailway_sesion::SESION_RECORDAR => time() - 1] + $s);
[$http, $destino] = pedir($rec, '?_task=mail&_mbox=INBOX');
$fila = sesion($rec);
comprobar(
    $http === 302 && preg_match('#^/?\?_task=login&_mwcaducada=1$#D', $destino) && empty($fila['user_id']),
    'a los 7 días la sesión se cierra y lleva al acceso con su aviso',
    "{$http} {$destino} " . json_encode(array_keys($fila))
);
[$http, , $html] = pedir($rec, $destino);
comprobar(
    $http === 200 && str_contains($html, 'id="rcmloginuser"') && in_array('Tu sesión ha caducado. Vuelve a acceder.', avisos($html), true),
    'la pantalla de acceso explica que la sesión ha caducado',
    json_encode(avisos($html))
);

[$rec] = acceder('ana@cliente.es', 'Clave-de-Ana-1', true);
cambiarSesion($rec, static fn (array $s): array => [mailway_sesion::SESION_RECORDAR => time() - 1] + $s);
[$http, $cuerpo] = ajax($rec, 'refresh');
comprobar(
    $http === 200 && str_contains($cuerpo, 'session_error') && str_contains($cuerpo, '_mwcaducada=1')
        && str_contains($cuerpo, 'Tu sesión ha caducado') && empty(sesion($rec)['user_id']),
    'por AJAX, a los 7 días se cierra y se ordena al navegador ir al acceso con el aviso',
    "{$http} " . substr($cuerpo, 0, 300)
);

// Salir de una sesión recordada que ya ha caducado: sale, sin el aviso.
[$rec] = acceder('ana@cliente.es', 'Clave-de-Ana-1', true);
[, , $pagina] = pedir($rec, '?_task=mail&_mbox=INBOX');
preg_match('/"request_token":"([^"]+)"/', $pagina, $m);
cambiarSesion($rec, static fn (array $s): array => [mailway_sesion::SESION_RECORDAR => time() - 1] + $s);
[$http, $destino] = pedir($rec, '?_task=logout&_token=' . ($m[1] ?? ''));
comprobar(
    !str_contains($destino, '_mwcaducada') && empty(sesion($rec)['user_id']) && cookie($rec, 'roundcube_sessauth') === null,
    'salir de una sesión recordada caducada sale como siempre, sin el aviso de caducidad',
    "{$http} {$destino}"
);

/* ----------------------------- Salir y acceder otra vez ----------------------- */

[$rec] = acceder('ana@cliente.es', 'Clave-de-Ana-1', true);
[, , $pagina] = pedir($rec, '?_task=mail&_mbox=INBOX');
preg_match('/"request_token":"([^"]+)"/', $pagina, $m);
[$http, , , $setCookies] = pedir($rec, '?_task=logout&_token=' . ($m[1] ?? ''));
comprobar(
    empty(sesion($rec)['user_id']) && cookie($rec, 'roundcube_sessauth') === null
        && !enviadaConFecha($setCookies, 'roundcube_sessauth') && !dentro($rec) && !dentro(reabierto($rec)),
    'salir cierra la sesión recordada y no vuelve a dar sus cookies',
    json_encode($setCookies)
);

// Acceso nuevo sin marcar encima de una sesión recordada (otra persona en el
// mismo navegador): la nueva es de 30 minutos y funciona.
[$rec] = acceder('ana@cliente.es', 'Clave-de-Ana-1', true);
[$rec, $http, $destino] = acceder('luis@cliente.es', 'Clave-de-Luis-1', false, $rec);
comprobar(
    $http === 302 && dentro($rec) && (sesion($rec)['username'] ?? '') === 'luis@cliente.es'
        && !isset(sesion($rec)[mailway_sesion::SESION_RECORDAR]) && casi(vidaFila($rec), 30 * 60)
        && vidaCookie($rec, 'roundcube_sessauth') === null,
    'un acceso sin marcar encima de una sesión recordada queda con la duración normal (y funciona)',
    "{$http} {$destino} " . json_encode([vidaFila($rec), vidaCookie($rec, 'roundcube_sessauth')]) . ' ' . registros()
);
comprobar(!dentro(reabierto($rec)), 'y esa sesión no sobrevive al cierre del navegador');

/* ----------------------- Contraseña cambiada (mailway_sesion) ------------------ */

foreach ([false => 'sin', true => 'con'] as $recordar => $nombre) {
    [$n] = acceder('ana@cliente.es', 'Clave-de-Ana-1', (bool) $recordar);
    cuentasImap(['ana@cliente.es' => 'Otra-clave-de-Ana-2', 'luis@cliente.es' => 'Clave-de-Luis-1']);
    [$http, $destino] = pedir($n, '?_task=mail&_mbox=INBOX');
    [, , $html] = pedir($n, (string) $destino);
    comprobar(
        $http === 302 && preg_match('#^/?\?_task=login&_mwclave=1$#D', (string) $destino) && empty(sesion($n)['user_id'])
            && in_array('Tu contraseña ya no es válida, posiblemente porque ha cambiado, y la sesión se ha cerrado. Vuelve a acceder.', avisos($html), true),
        "{$nombre} «Recordarme», una contraseña cambiada cierra la sesión con su aviso",
        "{$http} {$destino}"
    );
    cuentasImap(['ana@cliente.es' => 'Clave-de-Ana-1', 'luis@cliente.es' => 'Clave-de-Luis-1']);
}

/* ------------------------------ Entrada con llave ----------------------------- */

/** Código nuevo en el panel simulado con su respuesta de canje. */
function codigoNuevo(int $segundos): string
{
    $codigo = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    estadoPanel(['codigos' => [$codigo => [
        'usuario' => 'ana@cliente.es',
        'contrasena' => 'Temporal-de-Ana',
        'sesion' => 'wml_' . bin2hex(random_bytes(4)),
        'expira' => (int) floor(microtime(true) * 1000) + $segundos * 1000,
    ]]]);

    return $codigo;
}

/** Botón de la llave (con o sin la casilla en el enlace), canje y vuelta: [navegador, estado HTTP, Location]. */
function conLlave(bool $recordar, int $segundos): array
{
    $n = navegador();
    pedir($n, '?_task=login');
    [, $destino] = pedir($n, '?_task=login&_action=plugin.mailway_llave_ir&_timezone=Europe%2FMadrid' . ($recordar ? '&_mwrecordar=1' : ''));
    preg_match('#estado=([A-Za-z0-9_-]{32})$#', $destino, $m);
    [$http, $vuelta] = pedir($n, '?_task=login&_action=plugin.mailway_llave&_codigo=' . codigoNuevo($segundos) . '&_estado=' . ($m[1] ?? ''));

    return [$n, $http, $vuelta];
}

cuentasImap(['ana@cliente.es' => 'Temporal-de-Ana']);
$antes = count(peticionesPanel('/api/webmail/llave'));
[$llave, $http, $destino] = conLlave(true, SIETE_DIAS);
$canjes = array_slice(peticionesPanel('/api/webmail/llave'), $antes);
$hasta = sesion($llave)[mailway_sesion::SESION_RECORDAR] ?? null;
comprobar(
    $http === 302 && str_contains($destino, '_task=mail') && count($canjes) === 1 && ($canjes[0]['cuerpo']['recordar'] ?? null) === true,
    'con la casilla marcada, la entrada con llave pide al panel una contraseña temporal de 7 días',
    "{$http} {$destino} " . json_encode($canjes) . ' ' . registros()
);
comprobar(
    is_int($hasta) && casi($hasta - time(), SIETE_DIAS - 60, 30) && dentro($llave) && casi(vidaCookie($llave, 'roundcube_sessauth'), SIETE_DIAS - 60)
        && dentro(reabierto($llave)),
    'y la sesión con llave queda recordada hasta poco antes de que caduque esa contraseña, también con el navegador cerrado',
    json_encode([$hasta === null ? null : $hasta - time(), vidaCookie($llave, 'roundcube_sessauth')])
);

$antes = count(peticionesPanel('/api/webmail/llave'));
[$llave, $http, $destino] = conLlave(false, SIETE_DIAS);
$canjes = array_slice(peticionesPanel('/api/webmail/llave'), $antes);
$llaveSesion = sesion($llave)[mailway_llave::SESION] ?? [];
comprobar(
    $http === 302 && count($canjes) === 1 && !array_key_exists('recordar', (array) $canjes[0]['cuerpo'])
        && !isset(sesion($llave)[mailway_sesion::SESION_RECORDAR]) && vidaCookie($llave, 'roundcube_sessauth') === null
        && casi((int) floor(((int) ($llaveSesion['expira'] ?? 0)) / 1000) - time(), 12 * 3600, 30),
    'sin la casilla, la entrada con llave no la pide, no queda recordada y la contraseña temporal sigue siendo de 12 horas como mucho',
    "{$http} " . json_encode([$canjes, $llaveSesion])
);

echo $fallos === 0 ? "\nTodo bien.\n" : "\n{$fallos} fallos.\n";
exit($fallos === 0 ? 0 : 1);
