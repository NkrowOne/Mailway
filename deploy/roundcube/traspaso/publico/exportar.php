<?php

/*
 * Entrada HTTP del exportador del traspaso (ver ../exportador.php).
 *
 * Solo la sirve el sitio interno de Apache del puerto 8081 (../apache.conf),
 * que no está publicado en el servidor ni tiene ruta en Traefik: Traefik solo
 * lleva al puerto 80 del webmail. La llama el panel por la red interna de
 * Docker con el secreto compartido del webmail. Aun así, cada petición tiene
 * que cumplir todo esto, o no se lee nada:
 *
 * - MAILWAY_WEBMAIL_TOKEN definido (sin él, 404: el exportador no existe) y
 *   la cabecera X-Mailway-Token igual (comparación en tiempo constante).
 * - POST con un JSON pequeño (16 KB como mucho).
 * - Host «mailway-webmail» (el nombre del contenedor en la red interna) y
 *   ninguna cabecera de proxy (X-Forwarded-*, Forwarded, X-Real-IP,
 *   CF-Connecting-IP…): lo que haya pasado por Traefik o por otro proxy las
 *   lleva, y lo que llega por un nombre público no lleva ese Host.
 *
 * Responde siempre JSON sin caché. Los errores no dicen nada de los datos.
 */

const MAILWAY_TRASPASO_HOST = 'mailway-webmail';
const MAILWAY_TRASPASO_MAX_CUERPO = 16 * 1024;

function mailway_traspaso_responder(int $estado, array $cuerpo): never
{
    if (!headers_sent()) {
        http_response_code($estado);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
    }
    echo json_encode($cuerpo, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

// Un error fatal de PHP o de Roundcube responde un JSON de error en vez de
// la página de error de Roundcube (registrado antes que el suyo).
register_shutdown_function(static function (): void {
    $error = error_get_last();
    if ($error && in_array($error['type'], [\E_ERROR, \E_PARSE, \E_CORE_ERROR, \E_COMPILE_ERROR, \E_USER_ERROR], true)) {
        error_log('mailway_traspaso: error interno: ' . strtok($error['message'], "\n"));
        mailway_traspaso_responder(500, ['error' => 'error_interno']);
    }
});

$token = trim((string) getenv('MAILWAY_WEBMAIL_TOKEN'));
if ($token === '') {
    mailway_traspaso_responder(404, ['error' => 'no_disponible']);
}

foreach ([
    'HTTP_X_FORWARDED_FOR', 'HTTP_X_FORWARDED_HOST', 'HTTP_X_FORWARDED_PROTO', 'HTTP_X_FORWARDED_PORT',
    'HTTP_X_FORWARDED_SERVER', 'HTTP_X_REAL_IP', 'HTTP_FORWARDED', 'HTTP_CF_CONNECTING_IP', 'HTTP_TRUE_CLIENT_IP',
    'HTTP_X_ORIGINAL_FORWARDED_FOR',
] as $cabecera) {
    if (isset($_SERVER[$cabecera])) {
        mailway_traspaso_responder(403, ['error' => 'prohibido']);
    }
}
$host = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? '')));
$host = preg_replace('/:\d*$/', '', $host);
if ($host !== MAILWAY_TRASPASO_HOST) {
    mailway_traspaso_responder(403, ['error' => 'prohibido']);
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    mailway_traspaso_responder(405, ['error' => 'metodo_no_permitido']);
}

$recibido = (string) ($_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? '');
if (!hash_equals(hash('sha256', $token), hash('sha256', $recibido))) {
    mailway_traspaso_responder(401, ['error' => 'token_no_valido']);
}

$cuerpo = file_get_contents('php://input', false, null, 0, MAILWAY_TRASPASO_MAX_CUERPO + 1);
if (!is_string($cuerpo) || strlen($cuerpo) > MAILWAY_TRASPASO_MAX_CUERPO) {
    mailway_traspaso_responder(413, ['error' => 'demasiado_grande']);
}

// MAILWAY_ROUNDCUBE_DIR solo existe para probar este fichero fuera de la imagen.
define('INSTALL_PATH', rtrim(getenv('MAILWAY_ROUNDCUBE_DIR') ?: '/var/www/html', '/') . '/');
require_once INSTALL_PATH . 'program/include/iniset.php';
require_once dirname(__DIR__) . '/exportador.php';

$peticion = mailway_traspaso::validarPeticion(json_decode($cuerpo, true, 8));
if ($peticion === null) {
    mailway_traspaso_responder(400, ['error' => 'peticion_no_valida']);
}

try {
    // La memoria por defecto de la imagen (64 MB) es justa para una página
    // con fotos codificada en JSON.
    @ini_set('memory_limit', '256M');
    $rcube = rcube::get_instance();
    $db = $rcube->get_dbh();
    $db->db_connect('r');
    if (!$db->is_connected()) {
        throw new RuntimeException('sin conexión con la base de Roundcube: ' . ($db->is_error() ?: 'sin detalle'));
    }
    $host = mailway_traspaso::hostDeAlmacen($rcube->config->get('imap_host', 'localhost:143'));
    if ($peticion['que'] === 'resumen') {
        mailway_traspaso_responder(200, mailway_traspaso::resumen($db, $host, $peticion['usuarios'], $peticion['desde']));
    }
    $pagina = mailway_traspaso::contactos(
        $db,
        $host,
        $peticion['usuarios'],
        $peticion['fila'],
        $peticion['despuesDe'],
        $peticion['limite'],
        $peticion['desde'],
    );
    if ($pagina === null) {
        mailway_traspaso_responder(404, ['error' => 'fila_no_encontrada']);
    }
    mailway_traspaso_responder(200, $pagina);
} catch (Throwable $e) {
    // Sin datos del buzón en el registro: solo el motivo.
    error_log('mailway_traspaso: ' . $e->getMessage());
    mailway_traspaso_responder(500, ['error' => 'error_interno']);
}
