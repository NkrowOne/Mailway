<?php

/*
 * Prueba del complemento mailway_adjuntos con la imagen real de Roundcube.
 *
 * Un navegador simulado (cliente HTTP con cookies) accede por el index.php de
 * la imagen (servidor integrado de PHP, configuración de producción
 * mailway.php, base SQLite desechable e IMAP falso) con los complementos de
 * deploy/docker-compose.mail.yml en su orden. Cubre: que los dos compose lo
 * cargan y montan; los textos (los mismos en español e inglés, todos los que
 * usa el JavaScript y conforme a la guía de estilo); que solo se carga al
 * redactar (ni en el acceso, ni en la bandeja, ni en otras tareas, ni en las
 * peticiones AJAX); en la redacción, el script, los textos, el botón
 * «Adjuntar» (también para la barra inferior del móvil) y el límite del
 * mensaje, sin quitar nada de Elastic (sin JavaScript sigue su clip); y que
 * subir y quitar un adjunto por la acción de Roundcube funciona y deja su
 * tamaño en la página al volver a la redacción (como un borrador reabierto).
 *
 * El comportamiento en el navegador (selector, arrastrar, pegar, «Insertar
 * imagen», borradores y envío) se prueba con un navegador real; ver
 * deploy/roundcube/README.md.
 *
 *   docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_adjuntos.php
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
$complemento = $roundcubeDir . '/mailway_adjuntos';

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

/* ------------------------------ Ficheros y textos ---------------------------- */

foreach (['mailway_adjuntos.php', 'mailway_adjuntos.js', 'mailway_adjuntos.css', 'localization/es_ES.inc', 'localization/en_US.inc'] as $f) {
    comprobar(is_file("{$complemento}/{$f}"), "mailway_adjuntos/{$f} existe");
}

/** Las etiquetas de un fichero de localization/. */
function etiquetas(string $fichero): array
{
    $labels = [];
    include $fichero;

    return $labels;
}

$es = etiquetas($complemento . '/localization/es_ES.inc');
$en = etiquetas($complemento . '/localization/en_US.inc');
comprobar(
    $es !== [] && array_keys($es) == array_keys($en),
    'español e inglés tienen las mismas etiquetas',
    implode(', ', array_merge(array_diff(array_keys($es), array_keys($en)), array_diff(array_keys($en), array_keys($es))))
);
$js = (string) file_get_contents($complemento . '/mailway_adjuntos.js');
preg_match_all("/\\btexto\\('([a-z_]+)'/", $js, $usadas);
$faltan = array_values(array_diff(array_unique($usadas[1]), array_keys($es)));
comprobar($usadas[1] !== [] && $faltan === [], 'todas las etiquetas que usa el JavaScript existen', implode(', ', $faltan));
// Usada: su nombre aparece en el JavaScript como cadena (algunas se eligen
// con un ternario) o es del botón, que pone el PHP.
preg_match_all("/'([a-z_]+)'/", $js, $cadenas);
$sobran = array_values(array_diff(array_keys($es), $cadenas[1], ['adjuntar', 'adjuntar_archivos']));
comprobar($sobran === [], 'no hay etiquetas sin usar (las del botón las usa el PHP)', implode(', ', $sobran));
$prohibidos = array_filter($es, static fn (string $t): bool => (bool) preg_match('/\b(se va a|sol[oa]s?|usted|entrar|webmail|roundcube)\b|!/iu', $t));
comprobar($prohibidos === [], 'los textos siguen la guía de estilo (sin «se va a», «solo», «usted», «entrar», «webmail» ni exclamaciones)', implode(' | ', $prohibidos));
comprobar(
    ($es['error_tamano'] ?? '') === 'El archivo supera el límite de $limite.' && ($es['soltar'] ?? '') === 'Suelte los archivos aquí'
        && ($es['adjuntar'] ?? '') === 'Adjuntar' && ($es['quitar'] ?? '') === 'Eliminar' && ($es['reintentar'] ?? '') === 'Reintentar'
        && ($es['insertar_imagen'] ?? '') === 'Insertar imagen',
    'los textos principales: «Adjuntar», «Suelte los archivos aquí», «Insertar imagen», «Eliminar», «Reintentar» y el límite por archivo'
);
comprobar(!preg_match('/[\x{200B}-\x{200F}\x{2060}-\x{2064}\x{FEFF}]/u', $js), 'el JavaScript no lleva caracteres invisibles literales (van escapados)');
// En una redacción nueva env.attachments es un Array vacío con los adjuntos
// como propiedades: $.each no los ve y el límite total no contaba los ya
// subidos (lo rechazaba el servidor después de subir el archivo entero).
comprobar(
    !preg_match('/\$\.each\(\s*rcmail\.env\.attachments\b/', $js) && str_contains($js, 'Object.keys(rcmail.env.attachments'),
    'el JavaScript recorre env.attachments con Object.keys, nunca con $.each'
);

/* ------------------------ Compose: lista y montaje ---------------------------- */

$ficherosCompose = ['docker-compose.mail.yml', 'docker-compose.standalone.yml'];
if (!is_file("{$deployDir}/{$ficherosCompose[0]}")) {
    echo "FALLO: no se encuentran los compose en {$deployDir}: monta la carpeta deploy entera (ver la cabecera).\n";
    exit(2);
}
$complementos = [];
foreach ($ficherosCompose as $fichero) {
    $texto = (string) file_get_contents("{$deployDir}/{$fichero}");
    preg_match('/^\s*ROUNDCUBEMAIL_PLUGINS:\s*(\S+)\s*$/m', $texto, $m);
    $lista = explode(',', $m[1] ?? '');
    $posicion = array_flip($lista);
    comprobar(
        isset($posicion['mailway_adjuntos'], $posicion['mailway_theme']) && $posicion['mailway_adjuntos'] < $posicion['mailway_theme'],
        "{$fichero} carga mailway_adjuntos (antes que mailway_theme, que va el último)",
        $m[1] ?? 'sin ROUNDCUBEMAIL_PLUGINS'
    );
    comprobar(
        str_contains($texto, '- ./roundcube/mailway_adjuntos:/var/www/html/plugins/mailway_adjuntos:ro'),
        "{$fichero} monta la carpeta del complemento"
    );
    if ($fichero === $ficherosCompose[0]) {
        $complementos = $lista;
    }
}
// «password» sin el panel no se carga (mailway.php lo quita de la lista). Si
// el compose aún no lo lista, se prueba igual, antes de mailway_theme.
$complementos = array_values(array_diff($complementos, ['password']));
if (!in_array('mailway_adjuntos', $complementos, true)) {
    $tema = array_search('mailway_theme', $complementos, true);
    array_splice($complementos, $tema === false ? count($complementos) : $tema, 0, ['mailway_adjuntos']);
}

$config = [];
require $roundcubeDir . '/mailway.php';
$limiteMensaje = (int) parse_bytes((string) ($config['max_message_size'] ?? ''));
comprobar($limiteMensaje > 0, "mailway.php fija max_message_size ({$limiteMensaje} bytes)");

/* --------------------------- IMAP falso y webmail --------------------------- */

const TMP = '/tmp/mailway-adjuntos';
$puertoImap = 18805;
$puertoRc = 18806;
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

// IMAP mínimo: LOGIN con la contraseña de abajo; al resto de órdenes, OK.
file_put_contents($imapFalso, <<<'PHP'
<?php
$claves = ['ana@a.test' => 'Clave-de-ana-1'];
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
    proc_open(
        [\PHP_BINARY, '-d', "auto_prepend_file={$prependRc}", '-d', 'upload_max_filesize=25M', '-d', 'post_max_size=26M',
            '-S', "127.0.0.1:{$puertoRc}", '-t', INSTALL_PATH . 'public_html'],
        [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', TMP . '/rc.log', 'w']],
        $tuberias,
        INSTALL_PATH . 'public_html',
        ['PATH' => (string) getenv('PATH'), 'RCUBE_CONFIG_PATH' => INSTALL_PATH . 'config/' . \PATH_SEPARATOR . $configRc . '/']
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
    $respuesta = $navegador['cliente']->request($metodo, $ruta, ['headers' => ['Host' => 'webmail.a.test'] + $cabeceras] + $opciones);

    return [$respuesta->getStatusCode(), $respuesta->getHeaderLine('Location'), (string) $respuesta->getBody()];
}

function acceder(array $navegador, string $usuario, string $clave): array
{
    [, , $pagina] = pedir($navegador, '/?_task=login');
    preg_match('/name="_token" value="([^"]+)"/', $pagina, $token);

    return pedir($navegador, '/?_task=login', [], 'POST', ['form_params' => [
        '_token' => $token[1] ?? '', '_task' => 'login', '_action' => 'login', '_timezone' => 'Europe/Madrid', '_url' => '',
        '_user' => $usuario, '_pass' => $clave,
    ]]);
}

/** El entorno de la página (los rcmail.set_env({...}) juntos). */
function entorno(string $pagina): array
{
    preg_match_all('/^rcmail\.set_env\((\{.*\})\);$/m', $pagina, $m);
    $env = [];
    foreach ($m[1] as $json) {
        $env = array_merge($env, (array) json_decode($json, true));
    }

    return $env;
}

/** Los textos de la página (los rcmail.add_label({...}) juntos). */
function textos(string $pagina): array
{
    preg_match_all('/rcmail\.add_label\((\{.*?\})\);/', $pagina, $m);
    $labels = [];
    foreach ($m[1] as $json) {
        $labels = array_merge($labels, (array) json_decode($json, true));
    }

    return $labels;
}

/** Sin nada del complemento: ni script, ni estilos, ni textos, ni entorno, ni botón. */
function sinComplemento(string $pagina): bool
{
    return !str_contains($pagina, 'mailway_adjuntos') && !str_contains($pagina, 'mailway-adjuntar');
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

/* ------------------------------ Fuera de la redacción ------------------------ */

$a = navegador();
[$http, , $acceso] = pedir($a, '/?_task=login');
comprobar($http === 200 && sinComplemento($acceso), 'acceso: sin nada del complemento', (string) $http);

$r = acceder($a, 'ana@a.test', 'Clave-de-ana-1');
comprobar($r[0] === 302 && str_contains($r[1], '_task=mail'), 'ana accede al correo', "{$r[0]} {$r[1]} " . registros());

foreach ([
    'en la bandeja' => '/?_task=mail&_mbox=INBOX',
    'en la vista de un mensaje' => '/?_task=mail&_action=show&_uid=1&_mbox=INBOX',
    'en la libreta de direcciones' => '/?_task=addressbook',
    'en Configuración' => '/?_task=settings',
    'en las identidades' => '/?_task=settings&_action=identities',
] as $donde => $ruta) {
    [$http, , $pagina] = pedir($a, $ruta);
    comprobar(sinComplemento($pagina), "sin el complemento {$donde}", (string) $http);
}

/* --------------------------------- Redacción --------------------------------- */

[$http, $destino] = pedir($a, '/?_task=mail&_action=compose');
preg_match('/[?&]_id=([0-9a-zA-Z]+)/', $destino, $id);
$redaccion = $id[1] ?? '';
[$http, , $pagina] = $http === 302 ? pedir($a, $destino) : [$http, '', ''];
$env = entorno($pagina);
$labels = textos($pagina);
comprobar($http === 200 && $redaccion !== '' && str_contains($pagina, 'id="compose-content"'), 'la redacción se abre', "{$http} {$destino}");
comprobar(
    (bool) preg_match('#<script src="[^"]*mailway_adjuntos/mailway_adjuntos\.js[^"]*"></script>#', $pagina),
    'la redacción carga mailway_adjuntos.js'
);
// Con los complementos fuera de INSTALL_PATH (los enlaces de la prueba)
// Roundcube no enlaza las hojas de estilo; en la imagen van dentro.
comprobar(
    str_contains($pagina, 'mailway_adjuntos.css') || !str_starts_with((string) realpath($complementosRc . '/mailway_adjuntos'), INSTALL_PATH),
    'la redacción enlaza mailway_adjuntos.css (si el complemento está dentro de Roundcube, como en la imagen)'
);
comprobar(
    ($labels['mailway_adjuntos.soltar'] ?? '') === 'Suelte los archivos aquí'
        && ($labels['mailway_adjuntos.error_tamano'] ?? '') === 'El archivo supera el límite de $limite.'
        && count(array_filter(array_keys($labels), static fn (string $k): bool => str_starts_with($k, 'mailway_adjuntos.'))) === count($es),
    'la redacción lleva todos los textos del complemento, en español',
    json_encode(array_slice($labels, 0, 3, true), \JSON_UNESCAPED_UNICODE)
);
comprobar(
    ($env['mailway_adjuntos']['mensaje'] ?? null) === $limiteMensaje && ($env['mailway_adjuntos']['adjuntos'] ?? null) === []
        && (float) ($env['max_filesize'] ?? 0) > 0,
    'el entorno lleva el límite del mensaje (max_message_size) y ningún adjunto; Roundcube, el límite por archivo',
    json_encode([$env['mailway_adjuntos'] ?? null, $env['max_filesize'] ?? null])
);
comprobar(
    (bool) preg_match('/^rcmail\.set_env\(\{.*"attachments":\[\].*\}\);$/m', $pagina),
    'en una redacción nueva Roundcube manda env.attachments como [] (un Array: el JavaScript lo recorre con Object.keys)'
);
preg_match('/<a [^>]*class="attach mw-adj-adjuntar disabled"[^>]*>.*?<\/a>/s', $pagina, $boton);
comprobar(
    isset($boton[0]) && str_contains($boton[0], 'data-content-button="true"') && str_contains($boton[0], 'title="Adjuntar archivos"')
        && str_contains($boton[0], '<span class="inner">Adjuntar</span>') && !str_contains($boton[0], 'data-hidden')
        && preg_match("/rcmail\\.register_button\\('mailway-adjuntar', '[^']+', 'link', 'attach mw-adj-adjuntar'/", $pagina) === 1,
    'el botón «Adjuntar» va en la barra, en todas las pantallas y en la barra inferior del móvil (data-content-button)',
    $boton[0] ?? 'sin botón'
);
comprobar(
    str_contains($pagina, 'id="attachment-list"') && str_contains($pagina, 'id="uploadformFrm"')
        && str_contains($pagina, 'id="composebodycontainer"') && str_contains($pagina, 'name="_attachments[]"')
        && (bool) preg_match('/<a [^>]*class="attach"[^>]*data-hidden="small"/', $pagina),
    'la redacción de Elastic sigue entera (lista, formulario de subida, texto y su clip, para quien no tenga JavaScript)'
);

// Subir un adjunto como el navegador (una petición por archivo, con el token
// en la cabecera): lo procesa Roundcube; el complemento no se carga en AJAX.
$token = (string) ($env['request_token'] ?? '');
$contenido = "Presupuesto 2027\nLínea 1: 1.200 EUR\n";
[$http, , $cuerpo] = pedir(
    $a,
    '/?_task=mail&_action=upload&_id=' . $redaccion . '&_uploadid=upload1797000000000-1&_from=compose',
    ['X-Roundcube-Request' => $token],
    'POST',
    ['multipart' => [['name' => '_attachments[]', 'contents' => $contenido, 'filename' => 'presupuesto.txt', 'headers' => ['Content-Type' => 'text/plain']]]]
);
$respuesta = json_decode($cuerpo, true);
preg_match('/add2attachment_list\(\\\\?"(rcmfile[\w]+)/', $cuerpo, $subido);
comprobar(
    $http === 200 && is_array($respuesta) && str_contains($cuerpo, 'add2attachment_list') && str_contains($cuerpo, 'upload1797000000000-1')
        && isset($subido[1]) && !str_contains($cuerpo, 'mailway_adjuntos'),
    'la subida por la acción de Roundcube crea el adjunto (y la respuesta AJAX no carga el complemento)',
    $http . ' ' . substr($cuerpo, 0, 200)
);
$fichero = $subido[1] ?? '';

[$http, , $pagina] = pedir($a, '/?_task=mail&_action=compose&_id=' . $redaccion);
$adjuntos = entorno($pagina)['mailway_adjuntos']['adjuntos'] ?? null;
comprobar(
    $http === 200 && is_array($adjuntos) && ($adjuntos[$fichero] ?? null) === ['tamano' => strlen($contenido), 'tipo' => 'text/plain']
        && str_contains($pagina, 'id="' . $fichero . '"'),
    'al volver a la redacción (como al reabrir un borrador), el entorno lleva el tamaño y el tipo de cada adjunto',
    json_encode($adjuntos)
);

[$http, , $cuerpo] = pedir(
    $a,
    '/?_task=mail&_action=remove-attachment&_id=' . $redaccion . '&_file=' . $fichero,
    ['X-Roundcube-Request' => $token],
    'POST',
    ['form_params' => ['_id' => $redaccion, '_file' => $fichero]]
);
[, , $pagina] = pedir($a, '/?_task=mail&_action=compose&_id=' . $redaccion);
comprobar(
    $http === 200 && str_contains($cuerpo, 'remove_from_attachment_list') && (entorno($pagina)['mailway_adjuntos']['adjuntos'] ?? null) === [],
    'quitar el adjunto por la acción de Roundcube lo saca también del entorno',
    $http . ' ' . substr($cuerpo, 0, 160)
);

// En la ventana aparte también: es la misma redacción.
[$http, $destino] = pedir($a, '/?_task=mail&_action=compose&_extwin=1');
[$http, , $pagina] = $http === 302 ? pedir($a, $destino) : [$http, '', ''];
comprobar($http === 200 && str_contains($pagina, 'mailway_adjuntos.js'), 'la redacción en ventana aparte también lo carga', (string) $http);

$errores = (string) @file_get_contents(TMP . '/registro/errors.log');
comprobar(!preg_match('/mailway_adjuntos/i', $errores), 'el registro de errores no tiene nada de mailway_adjuntos', substr($errores, 0, 300));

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
    echo "FALLO: {$fallos} comprobaciones del complemento mailway_adjuntos han fallado.\n";
    exit(1);
}
echo 'OK: complemento mailway_adjuntos con Roundcube ' . RCMAIL_VERSION . "\n";
exit(0);
