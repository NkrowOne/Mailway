<?php

/*
 * Configuración de Roundcube para Mailway.
 *
 * El entrypoint de la imagen roundcube/roundcubemail incluye todos los
 * /var/roundcube/config/*.php DESPUÉS de lo que genera a partir de las
 * variables ROUNDCUBEMAIL_*, así que lo de aquí prevalece. El compose monta
 * este fichero en solo lectura; los valores que cambian por instalación
 * llegan por variables de entorno (MAILWAY_*), nunca escritos aquí.
 *
 * Criterio: que el webmail funcione desde el primer minuto (por la red
 * interna, sin depender del certificado público), en español, con la marca
 * del operador y con valores de uso cómodos para quien viene de Gmail u
 * Outlook.
 */

// Lectura de variables con valor por defecto. Es una closure y no una
// función con nombre: este fichero se incluye dentro de un método de
// Roundcube, y una función global redeclarada sería un error fatal.
$mailwayEnv = static function (string $name, string $default = ''): string {
    $value = getenv($name);

    return ($value === false || trim($value) === '') ? $default : trim($value);
};

/* ------------------------------ Idioma y marca ----------------------------- */

$config['language'] = 'es_ES';
$config['product_name'] = $mailwayEnv('MAILWAY_BRAND', 'Webmail');
// Solo el nombre en la pantalla de acceso, sin número de versión.
$config['display_product_info'] = 1;
// Sin versión en la cabecera User-Agent de los mensajes enviados.
$config['useragent'] = $config['product_name'];
// El tema lo elige la instalación (ROUNDCUBEMAIL_SKIN del compose: Elastic),
// no cada titular: nadie se queda con un tema que ya no se instala (como
// Elastic2022, que se usó un tiempo) y el selector de temas no aparece en los
// ajustes.
$config['dont_override'] = array_values(array_unique(array_merge(
    (array) ($config['dont_override'] ?? []),
    ['skin']
)));

$mailwayPanelUrl = rtrim($mailwayEnv('MAILWAY_PANEL_URL'), '/');
if ($mailwayPanelUrl !== '') {
    // «Mi buzón» del panel: datos de conexión, dispositivos y contraseñas
    // de aplicación, sin depender del administrador.
    $config['support_url'] = $mailwayPanelUrl . '/mi-buzon';
}

$config['timezone'] = 'auto';
$config['date_format'] = 'd/m/Y';
$config['time_format'] = 'H:i';
// Fecha completa (lista de mensajes, cabecera del mensaje) en el mismo
// formato. Roundcube solo la deriva de las dos anteriores cuando el usuario
// guarda sus preferencias; hasta entonces mostraría «2026-10-01 09:30».
$config['date_long'] = 'd/m/Y H:i';

/* ---------------------------- Inicio de sesión ----------------------------- */

// Usuario = dirección completa: los buzones de todos los clientes conviven
// en el mismo motor y un nombre sin dominio sería ambiguo.
$config['username_domain'] = '';
$config['login_username_filter'] = 'email';
$config['login_lc'] = 2;
// El navegador puede recordar la dirección (no la contraseña).
$config['login_autocomplete'] = 1;
$config['session_lifetime'] = 30;

// Detrás de Traefik: se aceptan X-Forwarded-For y X-Forwarded-Proto solo de
// las redes de Docker. Así Roundcube toma la IP real del visitante, no la de
// Traefik, y las cookies se marcan como seguras al servirse por HTTPS. El
// límite de intentos fallidos (login_rate_limit) no depende de la IP:
// Roundcube lo lleva por usuario.
$config['proxy_whitelist'] = array_values(array_filter(array_map(
    'trim',
    explode(',', $mailwayEnv('MAILWAY_PROXY_WHITELIST', '172.16.0.0/12,192.168.0.0/16,10.0.0.0/8'))
)));

// Roundcube dentro de Bulwark: un cliente con Bulwark puede usar también
// este webmail desde su propio dominio. La pasarela de Bulwark lo
// sirve en https://webmail.<dominio>/roundcube/, quita el prefijo y pone
// siempre la cabecera X-Mailway-Diseno: anterior (la que mande el navegador
// se reemplaza). Roundcube no puede deducir el prefijo de la petición, así
// que se le da escrito: las redirecciones (al acceder y al salir) van a
// /roundcube/ y sus cookies quedan bajo esa ruta, sin mezclarse con las de
// Bulwark. Del valor de la cabecera solo se comprueba si es «anterior»; nunca
// se copia en la configuración. Quien la mande a mano al webmail general solo
// consigue, para sí mismo, enlaces que no funcionan y una respuesta sin HSTS
// (cabeceras.conf).
$mailwayDisenoAnterior = ($_SERVER['HTTP_X_MAILWAY_DISENO'] ?? '') === 'anterior';
if ($mailwayDisenoAnterior) {
    $config['request_path'] = '/roundcube/';
    $config['session_path'] = '/roundcube/';
}
// mailway_theme pone «Usar Bulwark» con este valor.
$config['mailway_diseno_anterior'] = $mailwayDisenoAnterior;

// ¿Se llega por la dirección general del webmail de la instancia
// (WEBMAIL_HOSTNAME de deploy/.env, que el compose pasa como
// MAILWAY_WEBMAIL_HOST) y no por el webmail de marca de un cliente ni dentro
// de Bulwark? Ahí el webmail ya es de Nubimio y mailway_theme quita
// «Ofrecido por nubimio_»; en los de los clientes se queda. Solo decide eso:
// un Host escrito a mano solo cambia, para quien lo escribe, si ve esa línea.
// Sin la variable (una instalación anterior), se trata como de un cliente:
// la línea se queda, como hasta ahora.
$mailwayHostGeneral = strtolower(rtrim($mailwayEnv('MAILWAY_WEBMAIL_HOST'), '.'));
$mailwayHostPedido = strtolower(rtrim((string) preg_replace('/:\d+$/', '', (string) ($_SERVER['HTTP_HOST'] ?? '')), '.'));
$mailwayEsGeneral = $mailwayHostGeneral !== '' && $mailwayHostPedido === $mailwayHostGeneral;
$config['mailway_webmail_general'] = !$mailwayDisenoAnterior && $mailwayEsGeneral;
// La dirección general detrás de la pasarela de Bulwark: el acceso único de
// todos los titulares (deploy/bulwark/nginx/mailway.js). Roundcube no enseña
// ahí su pantalla de acceso (mailway_acceso lleva a /acceso) ni «Usar
// Bulwark» (mailway_theme): qué correo web toca lo decide el panel.
$config['mailway_acceso_unico'] = $mailwayDisenoAnterior && $mailwayEsGeneral;
unset($mailwayDisenoAnterior, $mailwayHostGeneral, $mailwayHostPedido, $mailwayEsGeneral);

// Webmail con el proxy de Cloudflare (nube naranja): quien conecta con
// Traefik es un nodo de Cloudflare, y Roundcube anotaría su IP en la sesión
// y en los registros en lugar de la del visitante, que llega en
// CF-Connecting-IP. La cabecera solo se cree si la petición ha pasado de
// verdad por Cloudflare, porque la IP del servidor es pública y cualquiera
// puede conectar sin pasar por él y escribirla: tiene que llegar de Traefik
// (REMOTE_ADDR en proxy_whitelist) y el último elemento de X-Forwarded-For,
// que Traefik fija siempre con la IP que le conectó, tiene que ser de
// Cloudflare. Entonces X-Forwarded-For se queda solo con la IP del
// visitante, la que elige Roundcube (la primera fuera de proxy_whitelist
// empezando por la derecha). En cualquier otro caso no se toca nada.
//
// Rangos publicados en https://www.cloudflare.com/ips/ (IPv4 e IPv6).
$mailwayCloudflare = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
    '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
    '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
    '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];
// ¿Está la IP en alguno de los rangos (CIDR o dirección suelta)? Compara los
// bytes de inet_pton, así vale igual para IPv4 que para IPv6 sin bibliotecas.
// Una IP o un rango mal escritos nunca coinciden.
$mailwayEnRango = static function (string $ip, array $rangos): bool {
    if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
        return false;
    }
    $direccion = inet_pton($ip);
    foreach ($rangos as $rango) {
        $partes = explode('/', trim((string) $rango), 2);
        if (filter_var($partes[0], FILTER_VALIDATE_IP) === false) {
            continue;
        }
        $red = inet_pton($partes[0]);
        $bits = strlen($red) * 8;
        if (isset($partes[1])) {
            if (!preg_match('/^\d{1,3}$/', $partes[1]) || (int) $partes[1] > $bits) {
                continue;
            }
            $bits = (int) $partes[1];
        }
        if (strlen($red) !== strlen($direccion)) {
            continue;
        }
        $bytes = intdiv($bits, 8);
        $resto = $bits % 8;
        if (
            substr($direccion, 0, $bytes) === substr($red, 0, $bytes)
            && ($resto === 0 || ((ord($direccion[$bytes]) ^ ord($red[$bytes])) >> (8 - $resto)) === 0)
        ) {
            return true;
        }
    }

    return false;
};
$mailwaySaltos = explode(',', (string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? ''));
$mailwayVisitante = trim((string) ($_SERVER['HTTP_CF_CONNECTING_IP'] ?? ''));
if (
    $mailwayEnRango((string) ($_SERVER['REMOTE_ADDR'] ?? ''), $config['proxy_whitelist'])
    && $mailwayEnRango(trim(end($mailwaySaltos)), $mailwayCloudflare)
    && filter_var($mailwayVisitante, FILTER_VALIDATE_IP) !== false
) {
    $_SERVER['HTTP_X_FORWARDED_FOR'] = $mailwayVisitante;
}
unset($mailwayCloudflare, $mailwayEnRango, $mailwaySaltos, $mailwayVisitante);

/* ------------------------- Conexión con el motor ---------------------------- */

// El webmail llega al motor por la red interna (ssl://mailway-mail). El
// certificado del motor es de su nombre público —o autofirmado mientras no
// se emita—, así que la verificación se desactiva SOLO para ese host
// interno; cualquier otro servidor se verificaría con normalidad.
$mailwayTlsInterno = [
    'ssl' => [
        'verify_peer' => false,
        'verify_peer_name' => false,
        'allow_self_signed' => true,
    ],
];
$config['imap_conn_options'] = ['mailway-mail' => $mailwayTlsInterno];
$config['smtp_conn_options'] = ['mailway-mail' => $mailwayTlsInterno];
$config['managesieve_conn_options'] = ['mailway-mail' => $mailwayTlsInterno];
$config['smtp_user'] = '%u';
$config['smtp_pass'] = '%p';

// Carpetas especiales con los nombres que crea Stalwart. Roundcube las
// muestra traducidas («Enviados», «Papelera», «Correo no deseado»).
$config['drafts_mbox'] = 'Drafts';
$config['sent_mbox'] = 'Sent Items';
$config['junk_mbox'] = 'Junk Mail';
$config['trash_mbox'] = 'Deleted Items';
$config['archive_mbox'] = 'Archive';
$config['create_default_folders'] = true;
$config['show_real_foldernames'] = false;

/* ------------------------ Filtros y respuesta automática -------------------- */

// Roundcube 1.7: esquema y puerto van en el host (tls:// = STARTTLS).
$config['managesieve_host'] = 'tls://mailway-mail:4190';
$config['managesieve_vacation'] = 1;
$config['managesieve_forward'] = 1;
$config['managesieve_raw_editor'] = false;

/* ------------------------------- Uso diario -------------------------------- */

$config['prefer_html'] = true;
// Imágenes remotas: solo de contactos y remitentes conocidos. Bloquearlas
// siempre es incómodo; permitirlas siempre delata la apertura del mensaje.
$config['show_images'] = 1;
// Redactar en HTML salvo al responder a un mensaje de texto plano.
$config['htmleditor'] = 4;
// Letra del editor: Arial a 11 pt, legible y presente en cualquier equipo
// del destinatario. La predeterminada de Roundcube (Verdana a 10 pt) se ve
// pequeña y anticuada al escribir.
$config['default_font'] = 'Arial';
$config['default_font_size'] = '11pt';
$config['draft_autosave'] = 60;
// Responder encima del mensaje citado, con la firma bajo la respuesta,
// como en Gmail y Outlook.
$config['reply_mode'] = 1;
$config['sig_below'] = true;
$config['strip_existing_sig'] = true;
// La dirección junto al nombre ayuda a detectar suplantaciones.
$config['message_show_email'] = true;
$config['mdn_requests'] = 0;
// Tamaño total del mensaje: 25 MB de adjuntos, como Gmail, más la
// codificación. Roundcube divide este valor entre 1,33 para el límite de los
// adjuntos: con 34 MB quedan 25 MB, el mismo que la subida de PHP
// (ROUNDCUBEMAIL_UPLOAD_MAX_FILESIZE).
$config['max_message_size'] = '34M';

// Marcar como correo no deseado lo mueve a la carpeta del motor, y al
// revés al desmarcarlo. El motor aprende de ese movimiento: una muestra por
// mensaje. Las marcas de markasjunk se quedan en las de serie (Junk y
// NonJunk, sin «$»), que el motor no usa: con $Junk y $NotJunk cada botón
// dejaría dos o tres muestras (comprobado con Stalwart 0.16.27).
$config['markasjunk_move_spam'] = true;
$config['markasjunk_move_ham'] = true;
$config['markasjunk_read_spam'] = true;
// Días que pasa un mensaje en Spam antes de que el motor lo borre (Mailway
// lo fija en el motor: engine/antispam.ts). mailway_spam lo dice en la lista.
$config['mailway_spam_dias'] = 30;

/* ----------------------------- Remitente propio ----------------------------- */

// Cada identidad envía desde la dirección del buzón: el nombre, la firma,
// «Responder a» y la copia oculta se cambian; la dirección no. Lo mantiene
// mailway_remitente y lo exige el motor (From igual a la dirección del buzón).
$config['identities_level'] = 1;
// Acuse de recibo con la dirección del buzón en el sobre: sin esto Roundcube
// lo envía con el remitente vacío, que el motor no admite en una sesión
// autenticada.
$config['mdn_use_from'] = true;

$config['newmail_notifier_basic'] = true;
$config['newmail_notifier_desktop'] = true;
$config['attachment_reminder'] = true;

// Corrector ortográfico: la imagen solo trae el diccionario inglés, así que
// se desactiva salvo que se instalen otros con ROUNDCUBEMAIL_ASPELL_DICTS
// (p. ej. «es,en»).
$mailwayDicts = array_values(array_filter(array_map(
    'trim',
    explode(',', $mailwayEnv('ROUNDCUBEMAIL_ASPELL_DICTS'))
)));
if ($mailwayDicts) {
    $mailwayNombres = [
        'es' => 'Español',
        'ca' => 'Català',
        'gl' => 'Galego',
        'eu' => 'Euskara',
        'en' => 'English',
        'fr' => 'Français',
        'pt' => 'Português',
        'de' => 'Deutsch',
        'it' => 'Italiano',
    ];
    $config['enable_spellcheck'] = true;
    $config['spellcheck_engine'] = 'pspell';
    $config['spellcheck_languages'] = [];
    foreach ($mailwayDicts as $mailwayCodigo) {
        $config['spellcheck_languages'][$mailwayCodigo] = $mailwayNombres[$mailwayCodigo] ?? $mailwayCodigo;
    }
    unset($mailwayNombres, $mailwayCodigo);
} else {
    $config['enable_spellcheck'] = false;
}

/* -------------------------- Cambio de contraseña ---------------------------- */

// El complemento «password» pide el cambio al panel de Mailway, que lo
// aplica en el motor conservando las contraseñas de aplicación del buzón.
// Sin token o sin dirección del panel, el complemento se retira: mejor sin
// pestaña de contraseña que con una que siempre falla.
$mailwayToken = $mailwayEnv('MAILWAY_WEBMAIL_TOKEN');
$mailwayPanelInterno = rtrim($mailwayEnv('MAILWAY_PANEL_INTERNAL_URL'), '/');
if ($mailwayToken !== '' && $mailwayPanelInterno !== '') {
    $config['password_driver'] = 'httpapi';
    $config['password_httpapi_url'] = $mailwayPanelInterno . '/api/webmail/password';
    $config['password_httpapi_method'] = 'POST';
    $config['password_httpapi_var_user'] = 'user';
    $config['password_httpapi_var_curpass'] = 'curpass';
    $config['password_httpapi_var_newpass'] = 'newpass';
    $config['password_httpapi_expect'] = '/^ok$/';
    // Sin «http_errors», el cliente HTTP convierte cualquier respuesta 4xx en
    // una excepción y el usuario vería «error de conexión» aunque el panel
    // haya contestado (p. ej. contraseña actual incorrecta o demasiados
    // intentos). Así el complemento distingue el rechazo de la caída.
    $config['password_http_client'] = [
        'timeout' => 10,
        'connect_timeout' => 5,
        'http_errors' => false,
        'headers' => ['X-Mailway-Token' => $mailwayToken],
    ];
    $config['password_confirm_current'] = true;
    $config['password_minimum_length'] = 10;
    $config['password_log'] = false;
} else {
    $config['plugins'] = array_values(array_diff((array) ($config['plugins'] ?? []), ['password']));
}

/* --------------------------- Nombre y foto del buzón ------------------------- */

// El complemento «mailway_perfil» trae del panel el nombre visible y la foto
// que el titular puso en «Mi buzón»: la identidad del remitente sale con su
// nombre y los buzones del mismo cliente se ven con su foto. Usa el mismo
// token que el cambio de contraseña; sin él, se retira (no tendría a quién
// preguntar).
if ($mailwayToken !== '' && $mailwayPanelInterno !== '') {
    $config['mailway_perfil_url'] = $mailwayPanelInterno;
    $config['mailway_perfil_token'] = $mailwayToken;
} else {
    $config['plugins'] = array_values(array_diff((array) ($config['plugins'] ?? []), ['mailway_perfil']));
}

unset($mailwayEnv, $mailwayPanelUrl, $mailwayTlsInterno, $mailwayDicts, $mailwayToken, $mailwayPanelInterno);
