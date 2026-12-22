<?php

/*
 * Prueba del complemento mailway_spam con la imagen real de Roundcube.
 *
 * Usa rcmail en modo de línea de órdenes con la configuración de producción
 * (mailway.php), markasjunk de la imagen detrás, como en el compose, y los
 * ganchos por la API de complementos real. Cubre los nombres en español (y
 * que en inglés quedan los de Roundcube), la cabecera X-Spam-Status en las
 * que se piden al IMAP, cuándo un mensaje es spam (carpeta, filtro, «No es
 * spam»), que en esos mensajes las imágenes remotas no se cargan (también con
 * «_safe=1», «Permitir» o la preferencia de cargarlas siempre), el aviso con
 * la dirección del remitente y que los dos compose cargan y montan el
 * complemento delante de markasjunk.
 *
 * Necesita la carpeta deploy entera (lee los compose):
 *
 *   docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
 *     roundcube/roundcubemail:1.7.x-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_spam.php
 *
 * La nota y «Vaciar Spam» de la lista, mover y que el motor aprenda se
 * prueban con un navegador y un Stalwart reales (ver roundcube/README.md).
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

const TMP = '/tmp/mailway-spam';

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
@mkdir(TMP . '/plugins', 0o700, true);
$base = TMP . '/roundcube.db';
@unlink($base);
file_put_contents(TMP . '/config/config.inc.php', '<?php
$config = [];
require ' . var_export($roundcubeDir . '/mailway.php', true) . ';
$config["db_dsnw"] = ' . var_export('sqlite:///' . $base . '?mode=0600', true) . ';
$config["imap_host"] = "ssl://mailway-mail:993";
$config["plugins"] = [];
$config["des_key"] = "mailway-prueba-24-bytes!";
$config["log_driver"] = "file";
$config["log_dir"] = ' . var_export(TMP . '/registros', true) . ';
$config["temp_dir"] = "/tmp";
');
putenv('RCUBE_CONFIG_PATH=' . INSTALL_PATH . 'config/' . \PATH_SEPARATOR . TMP . '/config/');
// Los complementos de la imagen y este, como los monta el compose.
$enlaces = ['mailway_spam' => $roundcubeDir . '/mailway_spam'];
foreach (glob(INSTALL_PATH . 'plugins/*', \GLOB_ONLYDIR) ?: [] as $dir) {
    $enlaces[basename($dir)] ??= $dir;
}
foreach ($enlaces as $nombre => $destino) {
    @unlink(TMP . "/plugins/{$nombre}");
    symlink($destino, TMP . "/plugins/{$nombre}");
}
define('RCUBE_PLUGINS_DIR', TMP . '/plugins/');
require_once INSTALL_PATH . 'program/include/iniset.php';
require_once RCUBE_PLUGINS_DIR . 'mailway_spam/mailway_spam.php';
require_once RCUBE_PLUGINS_DIR . 'markasjunk/markasjunk.php';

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
        isset($p['markasjunk'], $p['mailway_spam']) && $p['mailway_spam'] < $p['markasjunk'],
        "{$fichero}: mailway_spam va en ROUNDCUBEMAIL_PLUGINS delante de markasjunk (que pinta sus botones al iniciarse)",
        $m[1] ?? 'sin ROUNDCUBEMAIL_PLUGINS'
    );
    comprobar(
        str_contains($texto, '- ./roundcube/mailway_spam:/var/www/html/plugins/mailway_spam:ro'),
        "{$fichero}: monta roundcube/mailway_spam en plugins/mailway_spam en solo lectura"
    );
}

/* ------------------------------- Producción ---------------------------------- */

$config = [];
require $roundcubeDir . '/mailway.php';
comprobar(
    ($config['junk_mbox'] ?? '') === 'Junk Mail' && ($config['markasjunk_move_spam'] ?? false) === true
        && ($config['markasjunk_move_ham'] ?? false) === true && ($config['mailway_spam_dias'] ?? 0) === 30,
    'mailway.php: markasjunk mueve en los dos sentidos a la carpeta del motor, que borra a los 30 días'
);
comprobar(
    !array_key_exists('markasjunk_spam_flag', $config) && !array_key_exists('markasjunk_ham_flag', $config),
    'mailway.php: markasjunk con sus marcas de serie (con $Junk y $NotJunk el motor aprendería varias veces)'
);
unset($config);

/* --------------------------------- Textos ------------------------------------ */

$_SESSION = ['language' => 'es_ES'];
$rcmail = rcmail::get_instance();
$api = rcube_plugin_api::get_instance();
$rcmail->plugins = $api;
echo 'OK: Roundcube ' . RCMAIL_VERSION . " en modo de línea de órdenes con mailway.php\n";

/** mailway_spam y markasjunk, en ese orden, como en una petición de la bandeja. */
function complementos(string $idioma): mailway_spam
{
    global $api, $rcmail;
    // load_language deja el idioma en la sesión, como al cambiarlo en Preferencias.
    $rcmail->load_language($idioma);
    $rcmail->task = 'mail';
    $rcmail->action = 'show';
    $api->handlers = [];
    $plugin = new mailway_spam($api);
    $plugin->init();
    (new markasjunk($api))->init();
    // markasjunk pinta sus botones al iniciarse: con este texto en el de marcar.
    $GLOBALS['botonSpam'] = $rcmail->gettext('junk');
    // Después, como en index.php, startup (antes de pintar la página).
    $api->exec_hook('startup', ['task' => 'mail', 'action' => 'show']);

    return $plugin;
}

$es = $en = [];
foreach (['es_ES' => &$es, 'en_US' => &$en] as $idioma => &$destino) {
    $labels = [];
    include $roundcubeDir . "/mailway_spam/localization/{$idioma}.inc";
    $destino = $labels;
}
unset($destino);
comprobar(array_keys($es) === array_keys($en) && count($es) === 5, 'los textos son los mismos en español y en inglés');
comprobar(
    !preg_grep('/\bse va a\b|\bpor favor\b|SPAM/', $es) && str_contains($es['nota'], '$dias') && str_contains($es['remitente'], '$direccion'),
    'los textos en español siguen la guía (sin «se va a», sin «SPAM») y llevan sus variables'
);

complementos('es_ES');
$esperados = [
    'junk' => 'Spam',
    'markasjunk.buttonjunk' => 'Marcar como spam',
    'markasjunk.buttonnotjunk' => 'No es spam',
    'markasjunk.markasjunk' => 'Marcar como spam',
    'markasjunk.notjunk' => 'No es spam',
    'markasjunk.asjunk' => 'Como spam',
    'markasjunk.reportedasjunk' => 'Movido a Spam.',
    'markasjunk.reportedasnotjunk' => 'Movido a la bandeja de entrada.',
    'mailway_spam.avisocarpeta' => 'Este mensaje está en Spam. No abras enlaces ni adjuntos si no conoces al remitente.',
    'mailway_spam.vaciar' => 'Vaciar Spam',
];
$vistos = array_map(static fn (string $clave): string => $rcmail->gettext($clave), array_combine(array_keys($esperados), array_keys($esperados)));
comprobar($vistos === $esperados, 'en español, la carpeta se llama «Spam» y los botones «Marcar como spam» y «No es spam»', json_encode(array_diff_assoc($vistos, $esperados), \JSON_UNESCAPED_UNICODE));
comprobar(
    $botonSpam === 'Marcar como spam',
    'el botón de markasjunk, que usa el texto de la carpeta, dice «Marcar como spam» (la carpeta, «Spam» desde startup)',
    (string) $botonSpam
);

complementos('en_US');
comprobar(
    $rcmail->gettext('junk') === 'Junk' && $botonSpam === 'Junk' && $rcmail->gettext('markasjunk.buttonjunk') === 'This message is junk'
        && $rcmail->gettext('mailway_spam.vaciar') === 'Empty Junk',
    'en inglés quedan los nombres de Roundcube y de markasjunk',
    $rcmail->gettext('junk') . ' / ' . $rcmail->gettext('markasjunk.buttonjunk')
);
complementos('es_ES');

// La cabecera del filtro del motor, en las que se piden al IMAP.
$imap = $api->exec_hook('imap_init', ['fetch_headers' => 'List-Id']);
comprobar(($imap['fetch_headers'] ?? '') === 'List-Id X-Spam-Status', 'X-Spam-Status se añade a las cabeceras que se piden al IMAP, sin quitar las demás');

/* ------------------------------ ¿Es spam? ------------------------------------ */

/** Un mensaje cargado como lo deja rcube_message (sin hablar con el IMAP). */
function mensaje(string $carpeta, array $spamStatus = [], array $marcas = [], string $remitente = 'avisos@banco-falso.test'): rcube_message
{
    static $uid = 0;
    $cabeceras = new rcube_message_header();
    $cabeceras->flags = array_fill_keys($marcas, true);
    if ($spamStatus) {
        $cabeceras->others['x-spam-status'] = count($spamStatus) === 1 ? $spamStatus[0] : $spamStatus;
    }
    $mensaje = (new ReflectionClass(rcube_message::class))->newInstanceWithoutConstructor();
    $mensaje->uid = (string) ++$uid;
    $mensaje->folder = $carpeta;
    $mensaje->headers = $cabeceras;
    $mensaje->sender = ['name' => 'Banco', 'mailto' => $remitente, 'string' => "Banco <{$remitente}>"];
    $mensaje->is_safe = true;

    return $mensaje;
}

$casos = [
    'en la carpeta Spam' => [mensaje('Junk Mail'), 'carpeta'],
    'en Spam aunque diga X-Spam-Status: No' => [mensaje('Junk Mail', ['No, score=0.1']), 'carpeta'],
    'con X-Spam-Status: Yes' => [mensaje('INBOX', ['Yes, score=7.10']), 'filtro'],
    'con dos X-Spam-Status, una Yes' => [mensaje('INBOX', ['No, score=0.0', 'Yes, score=9.0']), 'filtro'],
    'con X-Spam-Status: No' => [mensaje('INBOX', ['No, score=1.2']), null],
    'sin X-Spam-Status' => [mensaje('INBOX'), null],
    'con Yes y después «No es spam» (NonJunk)' => [mensaje('INBOX', ['Yes, score=7.1'], ['NONJUNK']), null],
    'con Yes y $NotJunk' => [mensaje('INBOX', ['Yes, score=7.1'], ['NOTJUNK']), null],
];
foreach ($casos as $caso => [$mensaje, $esperado]) {
    $motivo = mailway_spam::motivo($mensaje, 'Junk Mail');
    comprobar($motivo === $esperado, "mensaje {$caso}: " . ($esperado ?? 'no es spam'), var_export($motivo, true));
}
comprobar(mailway_spam::motivo(mensaje('Junk Mail'), '') === null, 'sin carpeta de spam configurada, la carpeta no cuenta');

/* ------------------------- Imágenes remotas y aviso --------------------------- */

$rcmail->config->set('show_images', 2);
$_GET['_safe'] = '1';
$spam = mensaje('Junk Mail');
$api->exec_hook('message_load', ['object' => $spam]);
comprobar(
    $spam->is_safe === false && !isset($_GET['_safe']) && $_SESSION['safe_messages']["Junk Mail:{$spam->uid}"] === false,
    'al cargar un mensaje de spam, sin imágenes remotas aunque se hayan permitido o lleguen con _safe=1'
);
comprobar(
    rcmail_action_mail_index::check_safe($spam) === false && (int) $rcmail->config->get('show_images') === 0,
    'y la preferencia de cargarlas siempre o de los contactos no las vuelve a permitir (check_safe de Roundcube)'
);

$avisoRemoto = html::div(['id' => 'remote-objects-message', 'class' => 'notice'], 'Se han bloqueado recursos remotos. ' . html::a('#', 'Permitir'));
$objetos = $api->exec_hook('message_objects', ['content' => [$avisoRemoto, '<div id="otro">Otro</div>'], 'message' => $spam]);
$contenido = $objetos['content'];
comprobar(
    count($contenido) === 2 && str_contains($contenido[0], 'id="mailway-spam-aviso"') && str_contains($contenido[0], 'class="warning"')
        && str_contains($contenido[0], 'role="alert"')
        && str_contains($contenido[0], 'Este mensaje está en Spam. No abras enlaces ni adjuntos si no conoces al remitente.')
        && str_contains($contenido[0], 'Dirección del remitente: avisos@banco-falso.test.')
        && $contenido[1] === '<div id="otro">Otro</div>',
    'el aviso va el primero, con la dirección completa del remitente, en lugar de «Permitir» las imágenes',
    implode(' | ', $contenido)
);

// Del filtro, con una dirección que intenta colar HTML y un dominio internacional.
$rcmail->config->set('show_images', 1);
$_GET['_safe'] = '1';
$filtro = mensaje('INBOX', ['Yes, score=8.0'], [], '"<b>x</b>"@xn--bcher-kva.test');
$api->exec_hook('message_load', ['object' => $filtro]);
$objetos = $api->exec_hook('message_objects', ['content' => [$avisoRemoto], 'message' => $filtro]);
$aviso = (string) ($objetos['content'][0] ?? '');
comprobar(
    count($objetos['content']) === 1 && $filtro->is_safe === false
        && str_contains($aviso, 'El filtro ha marcado este mensaje como spam.')
        && str_contains($aviso, '&quot;&lt;b&gt;x&lt;/b&gt;&quot;@bücher.test') && !str_contains($aviso, '<b>x'),
    'del filtro: su aviso, la dirección escapada y con el dominio en Unicode',
    $aviso
);

// Un mensaje normal: nada cambia.
$rcmail->config->set('show_images', 1);
$_GET['_safe'] = '1';
$normal = mensaje('INBOX', ['No, score=0.3']);
$api->exec_hook('message_load', ['object' => $normal]);
$objetos = $api->exec_hook('message_objects', ['content' => [$avisoRemoto], 'message' => $normal]);
comprobar(
    $normal->is_safe === true && ($_GET['_safe'] ?? '') === '1' && (int) $rcmail->config->get('show_images') === 1
        && $objetos['content'] === [$avisoRemoto],
    'un mensaje que no es spam se muestra como siempre (con «Permitir» las imágenes)'
);

/* ---------------------------------- Final ----------------------------------- */

@unlink($base);
@unlink(TMP . '/config/config.inc.php');
foreach (array_keys($enlaces) as $nombre) {
    @unlink(TMP . "/plugins/{$nombre}");
}
array_map('unlink', glob(TMP . '/registros/*') ?: []);
foreach (['registros', 'config', 'plugins'] as $dir) {
    @rmdir(TMP . "/{$dir}");
}
if ($fallos > 0) {
    echo "FALLO: {$fallos} comprobaciones del complemento mailway_spam han fallado.\n";
    exit(1);
}
echo 'OK: complemento mailway_spam con Roundcube ' . RCMAIL_VERSION . "\n";
exit(0);
