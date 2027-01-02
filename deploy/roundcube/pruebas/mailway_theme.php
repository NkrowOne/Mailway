<?php

/*
 * Prueba de la guía del correo, «Ofrecido por» Nubimio y «Usar Bulwark» del
 * complemento mailway_theme con la imagen real de Roundcube.
 *
 * Un navegador simulado (cliente HTTP con cookies) accede por el index.php de
 * la imagen (servidor integrado de PHP, configuración de producción
 * mailway.php, base SQLite desechable e IMAP falso) con los complementos de
 * deploy/docker-compose.mail.yml en su orden. Sin las variables del panel,
 * como en un servidor de pruebas: mailway_acceso y mailway_llave no hacen
 * nada y «password» se queda fuera, como lo deja mailway.php.
 *
 * Cubre: «Ofrecido por» con el enlace a Nubimio en el acceso, al pie de las
 * carpetas y en «Acerca de»; la guía en la bandeja la primera vez de cada
 * buzón y nunca en marcos, ventana aparte, redacción ni otras tareas; la
 * acción que la anota (solo POST, con sesión y con el token en la cabecera
 * X-Roundcube-Request) y que no vuelva a salir; «Ver la guía» en Preferencias
 * y en «Acerca de», que la repite sin anotar; los avisos del acceso dentro
 * de la tarjeta, encima de «Acceder», también al cerrar la sesión (con
 * «Dirección de correo» y «Acceder»); y Roundcube dentro del correo
 * web de Bulwark (la cabecera de su pasarela, con la ruta que da mailway.php,
 * sin escribirla aquí): «Usar Bulwark» en el acceso, al pie de las carpetas y
 * en Preferencias, sin aviso ni barra, y la guía también allí.
 *
 *   docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_theme.php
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
$tema = $roundcubeDir . '/mailway_theme';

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

/* ------------------------------- Ficheros ---------------------------------- */

$php = (string) file_get_contents($tema . '/mailway_theme.php');
comprobar(
    !is_file($tema . '/diseno.js') && !str_contains($php, 'mw_aviso_diseno') && !str_contains($php, 'nuevo-diseno')
        && !str_contains($php, 'mailway-diseno'),
    'sin el aviso de antes: ni diseno.js, ni su cookie, ni su enlace, ni su marcado'
);

$svg = (string) file_get_contents($tema . '/nubimio.svg');
preg_match('/<path fill="currentColor" d="([^"]+)"/', $svg, $letras);
$bienvenida = (string) @file_get_contents($deployDir . '/bulwark/nginx/bienvenida/bienvenida.js');
comprobar(
    str_starts_with($svg, '<svg ') && str_contains($svg, 'viewBox="0 0 4137 874"')
        && str_contains($svg, '<rect class="mw-nubimio-cursor" x="3667" y="741" width="470" height="133" fill="#0bb5d8"/>')
        && isset($letras[1]) && ($bienvenida === '' || str_contains($bienvenida, "'" . $letras[1] . "'")),
    'nubimio.svg es el logotipo de Nubimio de Bulwark: las mismas letras (en el color del texto) y el guion cian'
);

// Los textos de la guía (literales de guia.js): la guía de estilo y las dos
// opciones de correo web en pie de igualdad.
preg_match_all("/'((?:[^'\\\\\\n]|\\\\.)*)'/", (string) file_get_contents($tema . '/guia.js'), $literales);
$prohibidos = array_values(array_filter($literales[1], static fn (string $t): bool => (bool) preg_match(
    '/\b(se va a|sol[oa]s?|se sube|se cambia|nuevo diseño|diseño anterior|viejo|se actualizará)\b/iu',
    $t
)));
comprobar($prohibidos === [], 'los textos de la guía no usan «se va a», «solo», «nuevo diseño», «diseño anterior» ni «se actualizará»', implode(' | ', $prohibidos));

// El español del editor HTML: Roundcube solo trae es_419, casi todo en inglés,
// y editor.js carga tinymce/es.js (completo y en «tú»).
$idioma = (string) @file_get_contents($tema . '/tinymce/es.js');
$textosEditor = preg_match("/^tinymce\\.addI18n\\('es',(\\{.*\\})\\);\\s*\$/ms", $idioma, $m) === 1
    ? json_decode($m[1], true) : null;
comprobar(
    is_array($textosEditor) && count($textosEditor) > 400 && str_contains($idioma, 'tinymce-i18n 26.12.15')
        && ($textosEditor['Bold'] ?? '') === 'Negrita' && ($textosEditor['Insert/edit link'] ?? '') === 'Insertar/editar enlace'
        && ($textosEditor['Rich Text Area'] ?? '') === 'Texto del mensaje' && ($textosEditor['Blockquote'] ?? '') === 'Cita',
    'tinymce/es.js registra el español completo del editor (tinymce-i18n 26.12.15, con «Rich Text Area» y «Blockquote»)'
);
$usted = array_values(array_filter((array) $textosEditor, static fn ($t): bool => is_string($t) && (bool) preg_match(
    '/\b(usted|su|sus|pulse|introduzca|seleccione|escriba|haga|use|utilice|desea|desee|desactive|arrastre|tiene|está seguro)\b/iu',
    $t
)));
comprobar($usted === [], 'los textos del editor tratan de «tú» (sin «Pulse», «Introduzca», «su»…)', implode(' | ', $usted));
// El menú de formatos del móvil («Párrafo»): «Formato» es el grupo de
// negrita, cursiva…, no «Alineado».
$menu = [
    'Headings' => 'Títulos', 'Heading 1' => 'Título 1', 'Heading 6' => 'Título 6', 'Inline' => 'Formato',
    'Blocks' => 'Bloques', 'Paragraph' => 'Párrafo', 'Div' => 'Bloque', 'Pre' => 'Preformateado',
    'Align' => 'Alineación', 'Left' => 'Izquierda', 'Center' => 'Centro', 'Right' => 'Derecha', 'Justify' => 'Justificar',
];
$distintos = array_filter($menu, static fn (string $v, string $k): bool => ($textosEditor[$k] ?? null) !== $v, ARRAY_FILTER_USE_BOTH);
comprobar(
    $distintos === [],
    'tinymce/es.js: el menú de formatos dice «Títulos», «Formato», «Bloques» y «Alineación», y sus opciones, en español de España',
    implode(' | ', array_map(static fn (string $k): string => $k . ' = ' . json_encode($textosEditor[$k] ?? null, JSON_UNESCAPED_UNICODE), array_keys($distintos)))
);
$editor = (string) file_get_contents($tema . '/editor.js');
comprobar(
    str_contains($editor, "o.config.language = 'es';") && str_contains($editor, "'plugins/mailway_theme/tinymce/es.js'")
        && str_contains($editor, 'o.config.language_url') && !str_contains($editor, "'es_419'"),
    'editor.js usa tinymce/es.js cuando el editor se quedaría en inglés'
);
comprobar(
    preg_match("/var VISTA_PREVIA = '([^']+)'/", $editor, $m) === 1 && str_contains($m[1], 'font-weight')
        && str_contains($m[1], 'color') && !str_contains($m[1], 'background') && str_contains($editor, 'o.config.preview_styles = VISTA_PREVIA'),
    'editor.js: las opciones del menú de formatos conservan la letra y el color, sin el fondo del área de escritura'
);

/* ------------------------ Configuración y complementos ----------------------- */

$compose = (string) @file_get_contents($deployDir . '/docker-compose.mail.yml');
if (!preg_match('/^\s*ROUNDCUBEMAIL_PLUGINS:\s*(\S+)\s*$/m', $compose, $m)) {
    echo "FALLO: no se encuentra ROUNDCUBEMAIL_PLUGINS en {$deployDir}/docker-compose.mail.yml: monta la carpeta deploy entera.\n";
    exit(2);
}
// «password» sin el panel no se carga (mailway.php lo quita de la lista).
$complementos = array_values(array_diff(explode(',', $m[1]), ['password']));
comprobar(
    end($complementos) === 'mailway_theme' && str_contains($compose, '- ./roundcube/mailway_theme:/var/www/html/plugins/mailway_theme:ro'),
    'docker-compose.mail.yml carga mailway_theme el último y monta su carpeta entera (la guía y el logotipo van dentro)'
);

// La ruta y la cabecera de Roundcube dentro de Bulwark las pone mailway.php:
// se leen de allí para no repetirlas en la prueba.
$_SERVER['HTTP_X_MAILWAY_DISENO'] = 'anterior';
$config = [];
require $roundcubeDir . '/mailway.php';
unset($_SERVER['HTTP_X_MAILWAY_DISENO']);
$prefijo = (string) ($config['request_path'] ?? '');
comprobar(
    ($config['mailway_diseno_anterior'] ?? false) === true && preg_match('#^/[a-z0-9-]+/$#', $prefijo) === 1
        && ($config['session_path'] ?? '') === $prefijo,
    "mailway.php: con la cabecera de la pasarela, Roundcube va bajo {$prefijo} y mailway_diseno_anterior es cierto",
    json_encode([$config['request_path'] ?? null, $config['session_path'] ?? null, $config['mailway_diseno_anterior'] ?? null])
);
const BULWARK = ['X-Mailway-Diseno' => 'anterior'];

/* --------------------------- IMAP falso y webmail --------------------------- */

const TMP = '/tmp/mailway-theme';
const GENERAL = 'webmail.general.test';
$puertoImap = 18795;
$puertoRc = 18796;
@mkdir(TMP, 0700);
$base = TMP . '/roundcube.db';
$imapFalso = TMP . '/imap.php';
$configRc = TMP . '/config';
$complementosRc = TMP . '/complementos';
$prependRc = TMP . '/prepend.php';
$registrosRc = TMP . '/registro';
@unlink($base);
foreach ([$configRc, $complementosRc, $registrosRc] as $d) {
    @mkdir($d, 0700);
}
array_map('unlink', glob($registrosRc . '/*') ?: []);

// IMAP mínimo: LOGIN con las contraseñas de abajo; al resto de órdenes, OK.
file_put_contents($imapFalso, <<<'PHP'
<?php
$claves = ['ana@a.test' => 'Clave-de-ana-1', 'olga@a.test' => 'Clave-de-olga-1', 'rita@a.test' => 'Clave-de-rita-1'];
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
                $valida = preg_match('/^' . $cadena . ' ' . $cadena . '$/', $resto, $m)
                    && ($claves[stripcslashes($m[1])] ?? null) === stripcslashes($m[2]);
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

// La configuración de producción y, encima, lo de la prueba.
file_put_contents($configRc . '/config.inc.php', '<?php
$config = [];
require ' . var_export($roundcubeDir . '/mailway.php', true) . ';
$config["db_dsnw"] = ' . var_export('sqlite:///' . $base . '?mode=0600', true) . ';
$config["imap_host"] = ' . var_export("127.0.0.1:{$puertoImap}", true) . ';
$config["plugins"] = ' . var_export($complementos, true) . ';
$config["create_default_folders"] = false;
$config["des_key"] = "mailway-prueba-24-bytes!";
$config["log_driver"] = "file";
$config["log_dir"] = ' . var_export($registrosRc, true) . ';
$config["temp_dir"] = "/tmp";
');
// Los complementos de la imagen y los nuestros, como los montan los compose.
$enlacesRc = [];
foreach ($complementos as $nombre) {
    if (is_dir($roundcubeDir . '/' . $nombre)) {
        $enlacesRc[$nombre] = realpath($roundcubeDir . '/' . $nombre);
    }
}
foreach (glob(INSTALL_PATH . 'plugins/*', \GLOB_ONLYDIR) ?: [] as $dir) {
    $enlacesRc[basename($dir)] ??= $dir;
}
foreach ($enlacesRc as $nombre => $destino) {
    @unlink("{$complementosRc}/{$nombre}");
    symlink((string) $destino, "{$complementosRc}/{$nombre}");
}
file_put_contents($prependRc, "<?php\ndefine('RCUBE_PLUGINS_DIR', " . var_export($complementosRc . '/', true) . ");\n");

$silencio = [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$procesos = [
    proc_open([\PHP_BINARY, $imapFalso, (string) $puertoImap], $silencio, $tuberias),
    // El servidor integrado lleva cualquier ruta que no existe (también la de
    // Roundcube dentro de Bulwark) al index.php de la raíz, como la pasarela
    // al quitar el prefijo.
    proc_open(
        [\PHP_BINARY, '-d', "auto_prepend_file={$prependRc}", '-S', "127.0.0.1:{$puertoRc}", '-t', INSTALL_PATH . 'public_html'],
        [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', TMP . '/rc.log', 'w']],
        $tuberias,
        INSTALL_PATH . 'public_html',
        // La dirección general del webmail, como la pasan los compose: el
        // resto de la prueba usa webmail.a.test, el webmail de un cliente.
        ['PATH' => (string) getenv('PATH'), 'RCUBE_CONFIG_PATH' => INSTALL_PATH . 'config/' . \PATH_SEPARATOR . $configRc . '/',
            'MAILWAY_WEBMAIL_HOST' => GENERAL]
    ),
];
register_shutdown_function(static function () use (&$procesos): void {
    foreach ($procesos as $proceso) {
        if (is_resource($proceso)) {
            proc_terminate($proceso);
        }
    }
});

function esperarPuerto(int $puerto): bool
{
    for ($i = 0; $i < 50; $i++) {
        $conexion = @fsockopen('127.0.0.1', $puerto, $codigo, $error, 0.2);
        if ($conexion) {
            fclose($conexion);

            return true;
        }
        usleep(100_000);
    }

    return false;
}

$escuchan = esperarPuerto($puertoImap) && esperarPuerto($puertoRc);
comprobar($escuchan, "IMAP falso y Roundcube escuchando en 127.0.0.1:{$puertoImap} y :{$puertoRc}");
if (!$escuchan) {
    exit(1);
}

$rcube = rcube::get_instance();
$rcube->config->set('db_dsnw', 'sqlite:///' . $base . '?mode=0600');

/** Un navegador nuevo: un tarro de cookies y su cliente. */
function navegador(): array
{
    global $rcube, $puertoRc;
    $tarro = new \GuzzleHttp\Cookie\CookieJar();

    return ['cliente' => $rcube->get_http_client([
        'base_uri' => "http://127.0.0.1:{$puertoRc}/",
        'cookies' => $tarro,
        'allow_redirects' => false,
        'http_errors' => false,
        'timeout' => 20,
    ]), 'tarro' => $tarro];
}

/** Petición como un navegador: [estado HTTP, Location, cuerpo]. */
function pedir(array $navegador, string $ruta, array $cabeceras = [], string $metodo = 'GET', array $opciones = []): array
{
    $respuesta = $navegador['cliente']->request($metodo, $ruta, ['headers' => $cabeceras + ['Host' => 'webmail.a.test']] + $opciones);

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), (string) $respuesta->getBody()];
}

/** El formulario de acceso en $raiz ('/' o la ruta dentro de Bulwark): [estado, Location, cuerpo]. */
function acceder(array $navegador, string $raiz, string $usuario, string $clave, array $cabeceras = []): array
{
    [, , $pagina] = pedir($navegador, $raiz . '?_task=login', $cabeceras);
    preg_match('/name="_token" value="([^"]+)"/', $pagina, $token);
    preg_match('/<form[^>]*id="login-form"[^>]*action="([^"]+)"/', $pagina, $accion);

    return pedir($navegador, html_entity_decode($accion[1] ?? ($raiz . '?_task=login')), $cabeceras, 'POST', ['form_params' => [
        '_token' => $token[1] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
        '_user' => $usuario, '_pass' => $clave,
    ]]);
}

/** La sesión de Roundcube de ese navegador, leída de la base (formato de rcube_session). */
function sesion(array $navegador): array
{
    global $rcube;
    $cookie = $navegador['tarro']->getCookieByName('roundcube_sessid');
    if (!$cookie) {
        return [];
    }
    $db = $rcube->get_dbh();
    $fila = $db->fetch_assoc($db->query('SELECT `vars` FROM ' . $db->table_name('session', true) . ' WHERE `sess_id` = ?', $cookie->getValue()));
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

/** Las preferencias guardadas del buzón en la tabla users. */
function preferencias(string $usuario): array
{
    global $rcube;
    $db = $rcube->get_dbh();
    $fila = $db->fetch_assoc($db->query('SELECT `preferences` FROM ' . $db->table_name('users', true) . ' WHERE `username` = ?', $usuario));
    $prefs = is_array($fila) ? @unserialize((string) $fila['preferences'], ['allowed_classes' => false]) : [];

    return is_array($prefs) ? $prefs : [];
}

/** La acción que anota la guía, con o sin el token de la sesión en la cabecera. */
function anotarGuia(array $navegador, string $raiz, ?string $token, string $metodo = 'POST', array $opciones = [], array $cabeceras = []): array
{
    $cabeceras += $token === null ? [] : ['X-Roundcube-Request' => $token];

    return pedir($navegador, $raiz . '?_task=mail&_action=plugin.mailway_guia&_remote=1', $cabeceras, $metodo, $opciones);
}

/** El entorno de la guía en la página («rcmail.set_env({...})»), o null si no está. */
function entornoGuia(string $pagina): ?array
{
    if (!preg_match('/"mailway_guia":(\{[^}]*\})/', $pagina, $m)) {
        return null;
    }

    return json_decode($m[1], true);
}

function conGuia(string $pagina): bool
{
    return str_contains($pagina, 'plugins/mailway_theme/guia.js') && entornoGuia($pagina) !== null;
}

function sinGuia(string $pagina): bool
{
    return !str_contains($pagina, 'mailway_theme/guia.js') && !str_contains($pagina, 'mailway_guia":');
}

function registros(): string
{
    $salida = [];
    foreach (array_merge(glob(TMP . '/registro/*') ?: [], [TMP . '/rc.log']) as $f) {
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

const OFRECIDO = '<a class="mw-ofrecido" href="https://www.nubimio.com" target="_blank" rel="noopener noreferrer"><span>Ofrecido por</span><svg class="mw-nubimio" role="img" aria-label="Nubimio"';
const PROHIBIDOS = '/nuevo diseño|diseño anterior|se actualizará|mailway-diseno|mw_aviso_diseno/iu';

/* --------------------------- Webmail general --------------------------------- */

$a = navegador();
[$http, , $acceso] = pedir($a, '/?_task=login');
comprobar(
    $http === 200 && (bool) preg_match('#</form>\s*<div id="mailway-ofrecido-acceso">' . preg_quote(OFRECIDO, '#') . '#', $acceso)
        && !str_contains($acceso, 'mw-usar-bulwark') && sinGuia($acceso),
    'acceso: «Ofrecido por» y el logotipo de Nubimio bajo el formulario, enlazando a su web en otra pestaña (noopener noreferrer); sin «Usar Bulwark» ni guía',
    (string) $http
);

// La portada del acceso: la palabra «nubimio_» en línea (sigue al color del
// texto), sin el logotipo suelto; con «Webmail» (MAILWAY_BRAND sin definir)
// debajo, y la barra del navegador en la noche de la portada.
comprobar(
    (bool) preg_match('#<aside id="mailway-portada" aria-hidden="true"><div class="mw-portada-centro"><div class="mw-portada-marca"><svg class="mw-portada-logo" role="img" aria-label="Nubimio" focusable="false" [^>]*viewBox="0 0 4137 874".*?</svg><span>Webmail</span></div>#s', $acceso)
        && str_contains($acceso, '<body class="mailway-portada task-login')
        && str_contains($acceso, '<meta name="theme-color" content="#131928" media="(prefers-color-scheme: light)">'),
    'acceso: portada con «nubimio_» y el nombre del servicio, y la barra del navegador en su noche'
);

/* ------------------- Dirección general del webmail -------------------------- */

// Por la dirección general (MAILWAY_WEBMAIL_HOST), el webmail ya es de
// Nubimio: sin «Ofrecido por» en ningún sitio, también en la guía.
$general = navegador();
$enGeneral = ['Host' => GENERAL];
[$http, , $pagina] = pedir($general, '/?_task=login', $enGeneral);
comprobar(
    $http === 200 && str_contains($pagina, 'class="mw-portada-logo"') && str_contains($pagina, 'id="login-form"')
        && !str_contains($pagina, 'mw-ofrecido') && !str_contains($pagina, 'mailway-ofrecido-acceso'),
    'dirección general: el acceso lleva la portada y no «Ofrecido por»',
    (string) $http
);
// Con un puerto o en mayúsculas, la misma dirección.
[, , $pagina] = pedir(navegador(), '/?_task=login', ['Host' => 'WebMail.General.Test:443']);
comprobar(!str_contains($pagina, 'mw-ofrecido'), 'dirección general con puerto y mayúsculas: tampoco');
$r = acceder($general, '/', 'olga@a.test', 'Clave-de-olga-1', $enGeneral);
[$http, , $pagina] = pedir($general, '/?_task=mail&_mbox=INBOX', $enGeneral);
comprobar(
    $r[0] === 302 && $http === 200 && !str_contains($pagina, 'mw-ofrecido') && !str_contains($pagina, 'id="mailway-ofrecido')
        && conGuia($pagina) && (entornoGuia($pagina)['ofrecido'] ?? null) === false,
    'dirección general: la bandeja, sin «Ofrecido por» al pie de las carpetas ni del menú, y la guía sin su firma',
    "{$r[0]} {$http} " . json_encode(entornoGuia($pagina))
);
[$http, , $pagina] = pedir($general, '/?_task=settings&_action=about&_framed=1', $enGeneral);
comprobar(
    $http === 200 && str_contains($pagina, 'id="mailway-acerca"') && str_contains($pagina, 'mw-ver-guia')
        && !str_contains($pagina, 'mw-ofrecido'),
    '«Acerca de» en la dirección general: «Ver la guía», sin «Ofrecido por»',
    (string) $http
);
// Dentro de Bulwark, en el webmail de un cliente, manda su marca.
[, , $pagina] = pedir(navegador(), $prefijo . '?_task=login', BULWARK + ['Host' => 'webmail.cliente.test']);
comprobar(str_contains($pagina, 'mailway-ofrecido-acceso') && str_contains($pagina, 'mw-ofrecido'), 'dentro de Bulwark, «Ofrecido por» se queda');
// La dirección general por la pasarela de Bulwark es el acceso único: su
// pantalla sustituye a la de Roundcube (mailway_acceso), que da el token.
$unico = navegador();
[$http, $destino] = pedir($unico, $prefijo . '?_task=login', BULWARK + $enGeneral);
comprobar($http === 302 && $destino === '/acceso', 'acceso único: por la pasarela, el acceso de la dirección general lleva a /acceso', "{$http} {$destino}");
[, , $json] = pedir($unico, $prefijo . '?_task=login&_mwtoken=1', BULWARK + $enGeneral);
$r = pedir($unico, $prefijo . '?_task=login', BULWARK + $enGeneral, 'POST', ['form_params' => [
    '_token' => json_decode($json, true)['token'] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
    '_user' => 'olga@a.test', '_pass' => 'Clave-de-olga-1',
]]);
[$http, , $pagina] = pedir($unico, $prefijo . '?_task=mail&_mbox=INBOX', BULWARK + $enGeneral);
comprobar(
    $r[0] === 302 && $http === 200 && conGuia($pagina) && !str_contains($pagina, 'mw-ofrecido') && !str_contains($pagina, 'mw-usar-bulwark'),
    'acceso único: su bandeja, como en la dirección general y sin «Usar Bulwark» (el correo web lo decide el panel)',
    "{$r[0]} {$http}"
);

comprobar(
    (bool) preg_match('#<label for="rcmloginuser"[^>]*>Dirección de correo</label>#', $acceso)
        && (bool) preg_match('#<button[^>]*id="rcmloginsubmit"[^>]*>Acceder</button>#', $acceso),
    'acceso: la etiqueta dice «Dirección de correo» y el botón, «Acceder»'
);

/** Si la pila de avisos va una sola vez, en el formulario y justo antes de «Acceder». */
function avisosEnFormulario(string $pagina): bool
{
    return substr_count($pagina, 'id="messagestack"') === 1
        && (bool) preg_match('#<form[^>]*id="login-form".*?<div id="messagestack"></div><p class="formbuttons"><button[^>]*id="rcmloginsubmit".*?</form>#s', $pagina)
        && str_contains($pagina, 'rcmail.gui_object(\'message\', \'messagestack\')')
        && (bool) preg_match('#<script src="[^"]*plugins/mailway_theme/acceso\.js#', $pagina);
}

comprobar(
    avisosEnFormulario($acceso),
    'acceso: los avisos van en la tarjeta, justo encima de «Acceder» (una sola pila, con acceso.js)'
);

// Con la contraseña equivocada, el aviso dice lo mismo que el formulario y
// «Mi buzón», sin «nombre de usuario».
$fallido = navegador();
[$http, , $pagina] = acceder($fallido, '/', 'ana@a.test', 'Clave-equivocada');
$aviso = preg_match('/display_message\(("(?:[^"\\\\]|\\\\.)*")/', $pagina, $m) === 1 ? json_decode($m[1]) : null;
comprobar(
    $aviso === 'La dirección de correo o la contraseña no son correctas.' && !str_contains($pagina, 'nombre de usuario'),
    'acceso fallido: «La dirección de correo o la contraseña no son correctas.»',
    $http . ' ' . json_encode($aviso, JSON_UNESCAPED_UNICODE)
);
[$http, , $pagina] = pedir(navegador(), '/?_task=login&_err=session');
$aviso = preg_match('/display_message\(("(?:[^"\\\\]|\\\\.)*")/', $pagina, $m) === 1 ? json_decode($m[1]) : null;
comprobar(
    $aviso === 'Tu sesión ha caducado. Vuelve a acceder.',
    'sesión caducada: «Tu sesión ha caducado. Vuelve a acceder.» (de tú, como en «Mi buzón»)',
    $http . ' ' . json_encode($aviso, JSON_UNESCAPED_UNICODE)
);

// Cerrar la sesión: la pantalla de acceso sale de una petición de otra tarea
// y lleva lo mismo (textos y avisos en la tarjeta).
$saliente = navegador();
acceder($saliente, '/', 'ana@a.test', 'Clave-de-ana-1');
[$http, , $pagina] = pedir($saliente, '/?_task=logout&_token=' . urlencode((string) (sesion($saliente)['request_token'] ?? '')));
$aviso = preg_match('/display_message\(("(?:[^"\\\\]|\\\\.)*")/', $pagina, $m) === 1 ? json_decode($m[1]) : null;
comprobar(
    $http === 200 && $aviso === 'Se ha cerrado la sesión.' && avisosEnFormulario($pagina)
        && (bool) preg_match('#<label for="rcmloginuser"[^>]*>Dirección de correo</label>#', $pagina)
        && (bool) preg_match('#<button[^>]*id="rcmloginsubmit"[^>]*>Acceder</button>#', $pagina),
    'cierre de sesión: «Se ha cerrado la sesión.» en la tarjeta, con «Dirección de correo» y «Acceder»',
    $http . ' ' . json_encode($aviso, JSON_UNESCAPED_UNICODE)
);

$r = acceder($a, '/', 'ana@a.test', 'Clave-de-ana-1');
comprobar($r[0] === 302 && str_contains($r[1], '_task=mail') && !empty(sesion($a)['user_id']), 'ana accede al correo', "{$r[0]} {$r[1]} " . registros());
$token = (string) (sesion($a)['request_token'] ?? '');

[$http, , $correo] = pedir($a, '/?_task=mail&_mbox=INBOX');
comprobar(
    $http === 200 && conGuia($correo)
        && entornoGuia($correo) === ['repaso' => false, 'spam' => true, 'ausencia' => true, 'contrasena' => false, 'ofrecido' => true],
    'la bandeja carga la guía la primera vez, con lo que puede nombrar (spam y ausencia sí; sin «password», contraseña no)',
    $http . ' ' . json_encode(entornoGuia($correo))
);
comprobar(
    (bool) preg_match('#<div id="layout-sidebar"[^>]*>.*?<div class="footer small">\s*<div id="mailway-ofrecido">' . preg_quote(OFRECIDO, '#') . '#s', $correo)
        && !str_contains($correo, 'mailway-bulwark') && !preg_match(PROHIBIDOS, $correo),
    'la bandeja lleva «Ofrecido por» al pie de la columna de carpetas, sin «Usar Bulwark» ni aviso alguno'
);
// Y al pie del menú lateral, después de la lista de tareas y del botón de
// instalar: en el
// teléfono es un cajón y el pie de las carpetas queda detrás de otro botón.
comprobar(
    (bool) preg_match('#<div id="taskmenu"[^>]*>(?:(?!<div\b).)*?</div>\s*(?:<div id="mailway-instalar-menu">.*?</div>\s*)?<div id="mailway-ofrecido-menu">' . preg_quote(OFRECIDO, '#') . '#s', $correo)
        && substr_count($correo, 'id="mailway-ofrecido-menu"') === 1,
    'la bandeja lleva «Ofrecido por» al pie del menú lateral (el cajón del teléfono), una sola vez'
);
// En la cabecera del menú, junto al logotipo, el titular: sin nombre en su
// identidad, la dirección.
comprobar(
    (bool) preg_match('#<div id="layout-menu"[^>]*>.*?<div class="popover-header">\s*<img\b[^>]*><span id="mailway-cuenta-menu"><span class="mw-cuenta-nombre">ana@a\.test</span></span>#s', $correo)
        && substr_count($correo, 'id="mailway-cuenta-menu"') === 1,
    'la cabecera del menú lateral lleva, junto al logotipo, la dirección del titular (sin nombre en su identidad)'
);

// Los avisos que la bandeja deja preparados para el navegador (sin conexión,
// error del servidor) también van de tú y sin exclamaciones.
$conTexto = static fn (string $pagina, string $texto): bool => str_contains($pagina, json_encode($texto))
    || str_contains($pagina, json_encode($texto, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
comprobar(
    $conTexto($correo, 'No se ha podido conectar con el servidor. Comprueba tu conexión.')
        && $conTexto($correo, 'Error del servidor. Inténtalo de nuevo.')
        && !str_contains($correo, 'fallo al intentar alcanzar') && !str_contains($correo, '¡Error del servidor!'),
    'la bandeja lleva los avisos de conexión y de servidor de tú y sin exclamaciones'
);
// Sin el aviso de la carpeta vacía (la lista ya lo dice; en el móvil tapaba la
// barra de arriba): avisos.js lo reconoce por el texto de la etiqueta.
$avisos = (string) file_get_contents($tema . '/avisos.js');
comprobar(
    (bool) preg_match('#<script src="[^"]*plugins/mailway_theme/avisos\.js#', $correo)
        && $conTexto($correo, 'No se han encontrado mensajes en este buzón.')
        && str_contains($avisos, 'rcmail.labels.nomessagesfound') && !str_contains($avisos, 'searchnomatch'),
    'la bandeja carga avisos.js con el texto de la carpeta vacía, para no mostrar ese aviso (la búsqueda sin resultados sí avisa)'
);
// En el teléfono, el menú lateral lleva primero las carpetas (menu.js), que
// copia de la barra lateral; «Correo» se oculta allí (mailway.css).
$menu = (string) file_get_contents($tema . '/menu.js');
$hoja = (string) file_get_contents($tema . '/mailway.css');
comprobar(
    (bool) preg_match('#<script src="[^"]*plugins/mailway_theme/menu\.js#', $correo)
        && $conTexto($correo, 'Carpetas')
        && str_contains($menu, "getElementById('mailboxlist')") && str_contains($menu, "rcmail.command('list', mbox")
        && str_contains($menu, 'textContent') && !str_contains($menu, 'innerHTML')
        && str_contains($hoja, 'html.mailway.layout-phone #taskmenu nav.mw-carpetas')
        && str_contains($hoja, 'html.mailway.layout-phone #taskmenu.mw-con-carpetas > a.mail'),
    'la bandeja carga menu.js: en el teléfono, el menú lateral lleva primero las carpetas (sin «Correo») y sus nombres van como texto'
);

foreach ([
    'en un marco' => '/?_task=mail&_framed=1',
    'en la ventana aparte' => '/?_task=mail&_extwin=1',
    'en la vista de un mensaje' => '/?_task=mail&_action=show&_uid=1&_mbox=INBOX',
    'en la libreta de direcciones' => '/?_task=addressbook',
    'en Configuración' => '/?_task=settings',
] as $donde => $ruta) {
    [$http, , $pagina] = pedir($a, $ruta);
    comprobar(sinGuia($pagina), "sin guía {$donde}", (string) $http);
}
[$http, $destino] = pedir($a, '/?_task=mail&_action=compose');
[$httpRedactar, , $redactar] = $http === 302 ? pedir($a, $destino) : [$http, '', ''];
comprobar(
    $httpRedactar === 200 && str_contains($redactar, 'id="compose-content"') && sinGuia($redactar),
    'sin guía al redactar',
    "{$http} {$httpRedactar}"
);

// La acción que la anota: solo POST, con la sesión y con el token en la
// cabecera X-Roundcube-Request (la que pone rcmail.http_post).
$http = anotarGuia($a, '/', $token, 'GET')[0];
comprobar($http === 403 && !isset(preferencias('ana@a.test')['mailway_guia']), 'por GET no se anota', (string) $http);
$http = anotarGuia($a, '/', null)[0];
comprobar($http === 403 && !isset(preferencias('ana@a.test')['mailway_guia']), 'por POST sin el token no se anota', (string) $http);
$http = anotarGuia($a, '/', 'otro-token')[0];
comprobar($http === 403 && !isset(preferencias('ana@a.test')['mailway_guia']), 'con un token que no es el de la sesión, tampoco', (string) $http);
$http = anotarGuia($a, '/', null, 'POST', ['form_params' => ['_token' => $token]])[0];
comprobar(
    $http === 403 && !isset(preferencias('ana@a.test')['mailway_guia']),
    'el token en el cuerpo de un formulario no basta: tiene que ir en la cabecera',
    (string) $http
);
$ajena = navegador();
[$http, , $cuerpo] = anotarGuia($ajena, '/', $token);
comprobar(
    str_contains($cuerpo, 'session_error') && !isset(preferencias('ana@a.test')['mailway_guia']),
    'sin sesión, Roundcube contesta session_error y no se anota nada',
    $http . ' ' . substr($cuerpo, 0, 120)
);
[$http, , $cuerpo] = anotarGuia($a, '/', $token);
comprobar(
    $http === 200 && str_starts_with(trim($cuerpo), '{') && (preferencias('ana@a.test')['mailway_guia'] ?? null) === 1,
    'por POST con el token en la cabecera, la guía queda anotada en las preferencias del buzón (mailway_guia = 1)',
    $http . ' ' . substr($cuerpo, 0, 120) . ' ' . json_encode(preferencias('ana@a.test'))
);

[$http, , $correo] = pedir($a, '/?_task=mail&_mbox=INBOX');
comprobar($http === 200 && sinGuia($correo) && str_contains($correo, 'id="mailway-ofrecido"'), 'anotada, la bandeja ya no la carga (y «Ofrecido por» sigue)', (string) $http);
$a2 = navegador();
acceder($a2, '/', 'ana@a.test', 'Clave-de-ana-1');
[, , $correo] = pedir($a2, '/?_task=mail');
comprobar(sinGuia($correo), 'tampoco en otra sesión del mismo buzón (otro navegador)');

[$http, , $repaso] = pedir($a, '/?_task=mail&_mwguia=1');
comprobar(
    $http === 200 && conGuia($repaso) && (entornoGuia($repaso)['repaso'] ?? null) === true,
    '«Ver la guía» (_mwguia=1) la vuelve a cargar, como repaso',
    (string) $http
);
foreach (['/?_task=mail&_mwguia=1&_framed=1', '/?_task=mail&_mwguia=0', '/?_task=mail&_mwguia=x'] as $ruta) {
    [, , $pagina] = pedir($a, $ruta);
    comprobar(sinGuia($pagina), "y no con {$ruta}");
}

[$http, , $prefs] = pedir($a, '/?_task=settings&_action=edit-prefs&_section=general&_framed=1');
preg_match('#<a href="([^"]*)" target="_top" class="btn btn-secondary mw-ver-guia">Ver la guía</a>#', $prefs, $enlace);
comprobar(
    $http === 200 && isset($enlace[1]) && html_entity_decode($enlace[1]) === '/?_task=mail&_mwguia=1'
        && str_contains($prefs, 'Lo esencial de tu correo, paso a paso') && !str_contains($prefs, 'mw-usar-bulwark'),
    'Preferencias > Interfaz de usuario: «Ver la guía», a la bandeja con _mwguia=1 en la página completa; sin «Usar Bulwark»',
    $http . ' ' . ($enlace[1] ?? 'sin enlace')
);
[$http, , $acerca] = pedir($a, '/?_task=settings&_action=about&_framed=1');
comprobar(
    $http === 200 && (bool) preg_match('#<div class="frame-content">\s*<div id="mailway-acerca">' . preg_quote(OFRECIDO, '#') . '.*?</a><a href="/\?_task=mail&amp;_mwguia=1" target="_top" class="btn btn-secondary mw-ver-guia">Ver la guía</a></div>#s', $acerca),
    '«Acerca de»: «Ofrecido por nubimio_» y «Ver la guía» al principio',
    (string) $http
);
comprobar((preferencias('ana@a.test')['mailway_guia'] ?? null) === 1, 'repetir la guía no cambia la marca');

// Cada buzón tiene la suya.
$o = navegador();
acceder($o, '/', 'olga@a.test', 'Clave-de-olga-1');
[, , $correo] = pedir($o, '/?_task=mail');
comprobar(conGuia($correo) && !isset(preferencias('olga@a.test')['mailway_guia']), 'otro buzón la ve su primera vez');

/* ------------------------ Roundcube dentro de Bulwark ----------------------- */

$b = navegador();
[$http, , $acceso] = pedir($b, $prefijo . '?_task=login', BULWARK);
comprobar(
    $http === 200 && (bool) preg_match(
        '#</form>\s*<div id="mailway-ofrecido-acceso"><a class="mw-usar-bulwark" href="/_mailway/usar-bulwark" target="_top"><svg [^>]*aria-hidden="true"[^>]*>.*?</svg><span>Usar Bulwark</span></a>' . preg_quote(OFRECIDO, '#') . '#s',
        $acceso
    ) && !preg_match(PROHIBIDOS, $acceso) && !str_contains($acceso, 'diseno.js'),
    'dentro de Bulwark, el acceso lleva «Usar Bulwark» (a /_mailway/usar-bulwark, en la misma pestaña) sobre «Ofrecido por», sin aviso ni barra',
    (string) $http
);
$r = acceder($b, $prefijo, 'rita@a.test', 'Clave-de-rita-1', BULWARK);
comprobar(
    $r[0] === 302 && str_starts_with($r[1], $prefijo . '?_task=mail') && !empty(sesion($b)['user_id']),
    "rita accede dentro de Bulwark y vuelve a {$prefijo}",
    "{$r[0]} {$r[1]} " . registros()
);
$tokenB = (string) (sesion($b)['request_token'] ?? '');
[$http, , $correo] = pedir($b, $prefijo . '?_task=mail', BULWARK);
comprobar(
    $http === 200 && conGuia($correo) && (entornoGuia($correo)['repaso'] ?? null) === false
        && str_contains($correo, '"comm_path":"' . $prefijo . '?_task=mail"'),
    'la guía también sale dentro de Bulwark, con las peticiones bajo la ruta de Roundcube (comm_path)',
    (string) $http
);
comprobar(
    (bool) preg_match(
        '#<div class="footer small">\s*<div id="mailway-bulwark"><a class="mw-usar-bulwark" href="/_mailway/usar-bulwark" target="_top">.*?<span>Usar Bulwark</span></a></div>\s*<div id="mailway-ofrecido">' . preg_quote(OFRECIDO, '#') . '#s',
        $correo
    ) && !preg_match(PROHIBIDOS, $correo),
    'y el pie de las carpetas lleva «Usar Bulwark» encima de «Ofrecido por», sin aviso'
);
[$http] = anotarGuia($b, $prefijo, $tokenB, 'POST', [], BULWARK);
[, , $correo] = pedir($b, $prefijo . '?_task=mail', BULWARK);
comprobar(
    $http === 200 && (preferencias('rita@a.test')['mailway_guia'] ?? null) === 1 && sinGuia($correo),
    'anotada dentro de Bulwark (la misma marca), no vuelve a salir',
    (string) $http
);
[$http, , $prefs] = pedir($b, $prefijo . '?_task=settings&_action=edit-prefs&_section=general&_framed=1', BULWARK);
comprobar(
    $http === 200 && str_contains($prefs, 'Tu correo en Bulwark')
        && str_contains($prefs, '<a href="/_mailway/usar-bulwark" target="_top" class="btn btn-secondary mw-usar-bulwark-boton">Usar Bulwark</a>')
        && str_contains($prefs, '<a href="' . $prefijo . '?_task=mail&amp;_mwguia=1" target="_top" class="btn btn-secondary mw-ver-guia">Ver la guía</a>')
        && !preg_match(PROHIBIDOS, $prefs),
    'Preferencias dentro de Bulwark: «Usar Bulwark» y «Ver la guía», que se queda bajo la ruta de Roundcube',
    (string) $http
);
[$http, , $repaso] = pedir($b, $prefijo . '?_task=mail&_mwguia=1', BULWARK);
comprobar($http === 200 && (entornoGuia($repaso)['repaso'] ?? null) === true, 'y la repite allí', (string) $http);
[, , $marco] = pedir($b, $prefijo . '?_task=mail&_framed=1', BULWARK);
comprobar(!str_contains($marco, 'mw-usar-bulwark') && sinGuia($marco), 'en los marcos, ni «Usar Bulwark» ni guía');

/* ------------------------- Instalar como aplicación ------------------------- */

comprobar(
    (bool) preg_match('#<link rel="manifest" href="([^"]*plugins/mailway_theme/aplicacion\.json[^"]*)">#', $correo),
    'la página declara la ficha de aplicación'
);
$carpetaTema = dirname(__DIR__) . '/mailway_theme';
$ficha = json_decode((string) file_get_contents($carpetaTema . '/aplicacion.json'), true);
$iconosBien = is_array($ficha) && count($ficha['icons'] ?? []) === 2;
foreach ($ficha['icons'] ?? [] as $icono) {
    $medidas = @getimagesize($carpetaTema . '/' . $icono['src']);
    $iconosBien = $iconosBien && $medidas && $medidas[0] . 'x' . $medidas[1] === $icono['sizes'] && $medidas['mime'] === $icono['type'];
}
comprobar($iconosBien, 'sus iconos existen y miden lo que dice');
// Que static.php la sirve lo comprueba deploy/prueba-stack.py, con el montaje real.
comprobar(($ficha['start_url'] ?? '') === '/' && ($ficha['scope'] ?? '') === '/', 'y se abre en la raíz del dominio');
comprobar(
    preg_match_all('#<button type="button" class="mw-instalar [^"]*" hidden>Instalar como aplicación</button>#', $correo) === 2,
    '«Instalar como aplicación» va en los ajustes rápidos y en el cajón, oculto hasta que el navegador lo permite'
);

/* ------------------------ Erratas de la traducción ------------------------- */

require_once $tema . '/mailway_theme.php';
$erratas = (new ReflectionClassConstant('mailway_theme', 'ERRATAS_ES'))->getValue();
foreach ($erratas as $clave => $corregido) {
    [$complemento, $etiqueta] = explode('.', $clave, 2);
    $labels = [];
    include INSTALL_PATH . "plugins/{$complemento}/localization/es_ES.inc";
    $original = $labels[$etiqueta] ?? null;
    comprobar(is_string($original), "el texto «{$clave}» existe en Roundcube");
    comprobar($original !== $corregido, "Roundcube sigue sin corregir «{$clave}» (si falla, quítalo de ERRATAS_ES)");
    // En el mismo orden que en una petición: primero el tema y después el complemento con sus textos.
    $textos = rcube::get_instance();
    $textos->load_language('es_ES', [], [$clave => $corregido]);
    $textos->load_language('es_ES', [$clave => $original]);
    comprobar($textos->gettext($clave) === $corregido, "se lee «{$corregido}»", $textos->gettext($clave));
}

/* ---------------------------------- Final ----------------------------------- */

$errores = (string) @file_get_contents(TMP . '/registro/errors.log');
comprobar(!preg_match('/mailway_theme|guia/i', $errores), 'el registro de errores no tiene nada de mailway_theme', substr($errores, 0, 300));

foreach ($procesos as $proceso) {
    proc_terminate($proceso);
}
foreach (array_keys($enlacesRc) as $nombre) {
    @unlink("{$complementosRc}/{$nombre}");
}
array_map('unlink', glob($registrosRc . '/*') ?: []);
foreach ([$base, $imapFalso, $prependRc, $configRc . '/config.inc.php', TMP . '/rc.log'] as $f) {
    @unlink($f);
}
foreach ([$registrosRc, $configRc, $complementosRc, TMP] as $d) {
    @rmdir($d);
}
if ($fallos > 0) {
    echo "FALLO: {$fallos} comprobaciones del complemento mailway_theme han fallado.\n";
    exit(1);
}
echo 'OK: complemento mailway_theme con Roundcube ' . RCMAIL_VERSION . "\n";
exit(0);
