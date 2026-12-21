<?php

/*
 * Prueba del exportador del traspaso a Bulwark (deploy/roundcube/traspaso)
 * con la imagen real de Roundcube.
 *
 * Usa la biblioteca de la imagen y su esquema SQLite sobre una base
 * desechable en /tmp. Los contactos, los grupos y las identidades se crean
 * con las mismas clases que el webmail (rcube_contacts, rcube_user), así que
 * las vCard son las que guarda Roundcube. Después llama a la entrada HTTP
 * (publico/exportar.php) con el servidor integrado de PHP, dentro del mismo
 * contenedor y sin red: las comprobaciones de acceso y las respuestas.
 *
 *   docker run --rm -v "$PWD/deploy/roundcube:/opt/mailway-rc:ro" \
 *     roundcube/roundcubemail:1.7.7-apache php /opt/mailway-rc/pruebas/traspaso.php
 *
 * El sitio de Apache del puerto 8081 (traspaso/apache.conf) no se prueba aquí:
 * lo prueba la pila con contenedores reales.
 *
 * Cada comprobación escribe una línea «OK: …» o «FALLO: …»; el código de
 * salida es 0 solo si todas pasan.
 */

if (\PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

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

$traspaso = dirname(__DIR__) . '/traspaso';
require_once $traspaso . '/exportador.php';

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
const TOKEN = 'token-del-webmail-de-prueba-0123456789';
$tmp = '/tmp/mailway-traspaso';
@mkdir($tmp, 0700, true);
$base = $tmp . '/roundcube.db';
@unlink($base);
$rcube = rcube::get_instance();
$rcube->config->set('db_dsnw', 'sqlite:///' . $base . '?mode=0600');
$rcube->config->set('imap_host', 'ssl://mailway-mail:993');
$db = $rcube->get_dbh();
$db->db_connect('w');
$tablas = $db->is_connected() ? (array) $db->list_tables() : [];
if (array_diff(['users', 'identities', 'contacts', 'contactgroups', 'contactgroupmembers'], $tablas)) {
    echo 'FALLO: no se ha podido crear el esquema de Roundcube: ' . ($db->is_error() ?: 'faltan tablas') . "\n";
    exit(2);
}
echo 'OK: esquema SQLite de Roundcube ' . RCMAIL_VERSION . "\n";

comprobar(
    mailway_traspaso::hostDeAlmacen($rcube->config->get('imap_host')) === HOST,
    'mail_host calculado como rcmail::login (ssl://mailway-mail:993 → mailway-mail)'
);

/** Fila de users con fecha de alta `hace` segundos (UTC, como la guarda Roundcube en SQLite). */
function crearUsuario(string $usuario, int $hace = 0, string $host = HOST): int
{
    global $db;
    $db->query(
        'INSERT INTO ' . $db->table_name('users', true) . ' (`username`, `mail_host`, `created`) VALUES (?, ?, ?)',
        $usuario,
        $host,
        gmdate('Y-m-d H:i:s', time() - $hace)
    );

    return (int) $db->insert_id('users');
}

function contacto(int $userId, array $datos): int
{
    global $db;
    $libreta = new rcube_contacts($db, $userId);
    $id = $libreta->insert($datos);
    if (!$id) {
        echo 'FALLO: no se ha podido crear el contacto: ' . ($db->is_error() ?: 'sin detalle') . "\n";
        exit(2);
    }

    return (int) $id;
}

// PNG de 1×1 válido y una «imagen» que no lo es.
$png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
$ana = crearUsuario('ana@uno.test');
$anaVieja = crearUsuario('ana@viejo.test', 60);
$otroServidor = crearUsuario('ana@uno.test', 0, 'otro-imap');
$luis = crearUsuario('luis@otro.test');
$apartada = crearUsuario('ana@uno.test#apartado-99');
$antigua = crearUsuario('pepa@uno.test', 86400 * 30);

$pepe = contacto($ana, [
    'name' => 'Pepe Pérez',
    'firstname' => 'Pepe',
    'middlename' => 'José',
    'surname' => 'Pérez',
    'prefix' => 'Dr.',
    'suffix' => 'Jr.',
    'nickname' => 'Pepito',
    'organization' => 'Empresa SA',
    'department' => 'Ventas',
    'jobtitle' => 'Jefe',
    'email:work' => ['pepe@empresa.es'],
    'email:home' => ['pepe@casa.es'],
    'phone:mobile' => ['+34 600 000 000'],
    'phone:workfax' => ['+34 910 000 000'],
    'address:work' => [['street' => 'Calle Mayor 1', 'locality' => 'Madrid', 'zipcode' => '28001', 'region' => 'Madrid', 'country' => 'España']],
    'website:homepage' => ['https://pepe.es'],
    'im:jabber' => ['pepe@jabber.es'],
    'birthday' => '1980-05-03',
    'anniversary' => '2005-06-01',
    'notes' => "Primera línea\nSegunda línea",
    'photo' => $png,
]);
$sinFoto = contacto($ana, ['name' => 'Foto rara', 'email:other' => ['rara@ejemplo.es'], 'photo' => '<svg onload="x"></svg>']);
$grande = contacto($ana, ['name' => 'Foto enorme', 'photo' => "\x89PNG\r\n\x1A\n" . str_repeat('a', mailway_traspaso::MAX_BYTES_FOTO)]);
$borrado = contacto($ana, ['name' => 'Borrado', 'email:home' => ['borrado@ejemplo.es']]);
(new rcube_contacts($db, $ana))->delete([$borrado]);
$deLuis = contacto($luis, ['name' => 'Contacto de Luis', 'email:home' => ['secreto@luis.es']]);
contacto($otroServidor, ['name' => 'De otro servidor']);
contacto($apartada, ['name' => 'De la fila apartada']);
contacto($antigua, ['name' => 'De otra persona con la misma dirección']);
// Fila anterior (cambio de dominio) con más de una página de contactos.
$viejos = [];
for ($i = 1; $i <= 205; $i++) {
    $viejos[] = contacto($anaVieja, ['name' => sprintf('Viejo %03d', $i), 'email:home' => [sprintf('viejo%03d@ejemplo.es', $i)]]);
}

// Grupos (con un miembro borrado, que no sale).
$libretaAna = new rcube_contacts($db, $ana);
$grupo = $libretaAna->create_group('Amigos');
$libretaAna->add_to_group($grupo['id'], [$pepe, $sinFoto]);
$db->query('INSERT INTO ' . $db->table_name('contactgroupmembers', true) . ' (`contactgroup_id`, `contact_id`, `created`) VALUES (?, ?, ' . $db->now() . ')', $grupo['id'], $borrado);
$borradoGrupo = $libretaAna->create_group('Grupo borrado');
$libretaAna->delete_group($borradoGrupo['id']);
(new rcube_contacts($db, $luis))->create_group('Grupo de Luis');

// Identidades.
$usuarioAna = new rcube_user($ana);
$usuarioAna->insert_identity(['name' => 'Ana Uno', 'email' => 'ana@uno.test', 'standard' => 1, 'signature' => '<p><b>Ana</b> Uno</p><script>alert(1)</script>', 'html_signature' => 1, 'reply-to' => 'Respuestas <respuestas@uno.test>, otra@uno.test', 'bcc' => 'copia@uno.test']);
$usuarioAna->insert_identity(['name' => 'Ventas', 'email' => 'VENTAS@uno.test', 'standard' => 0, 'signature' => "Equipo de ventas\n--", 'html_signature' => 0]);
$borrada = $usuarioAna->insert_identity(['name' => 'Borrada', 'email' => 'borrada@uno.test', 'standard' => 0]);
$db->query('UPDATE ' . $db->table_name('identities', true) . ' SET `del` = 1 WHERE `identity_id` = ?', $borrada);
(new rcube_user($luis))->insert_identity(['name' => 'Luis', 'email' => 'luis@otro.test', 'standard' => 1, 'signature' => 'Firma de Luis']);

/* ------------------------------ Validación ---------------------------------- */

$valida = ['que' => 'resumen', 'usuarios' => [['usuario' => 'ana@uno.test', 'desde' => 0, 'hasta' => null]]];
comprobar(mailway_traspaso::validarPeticion($valida) !== null, 'petición de resumen válida');
$ventana = static fn (string $usuario, $desde = 0, $hasta = null) => ['usuario' => $usuario, 'desde' => $desde, 'hasta' => $hasta];
foreach ([
    'sin usuarios' => ['usuarios' => []] + $valida,
    'demasiados usuarios' => ['usuarios' => array_map(static fn ($i) => $ventana("u{$i}@uno.test"), range(1, 11))] + $valida,
    'usuario sin arroba' => ['usuarios' => [$ventana('ana')]] + $valida,
    'usuario de una fila apartada' => ['usuarios' => [$ventana('ana@uno.test#apartado-99')]] + $valida,
    'usuario suelto, sin periodo' => ['usuarios' => ['ana@uno.test']] + $valida,
    'usuarios que no son una lista' => ['usuarios' => ['a' => $ventana('ana@uno.test')]] + $valida,
    'usuario repetido' => ['usuarios' => [$ventana(' ANA@uno.test'), $ventana('ana@uno.test')]] + $valida,
    'desde negativo' => ['usuarios' => [$ventana('ana@uno.test', -1)]] + $valida,
    'desde de texto' => ['usuarios' => [$ventana('ana@uno.test', '0')]] + $valida,
    'hasta antes de desde' => ['usuarios' => [$ventana('ana@uno.test', 10, 5)]] + $valida,
    'hasta de texto' => ['usuarios' => [$ventana('ana@uno.test', 0, '5')]] + $valida,
    'qué desconocido' => ['que' => 'todo'] + $valida,
    'contactos sin fila' => ['que' => 'contactos'] + $valida,
    'contactos con un límite enorme' => ['que' => 'contactos', 'fila' => 1, 'limite' => 1000] + $valida,
    'no es un objeto' => 'ana@uno.test',
] as $caso => $datos) {
    comprobar(mailway_traspaso::validarPeticion($datos) === null, "rechaza la petición: {$caso}");
}
$normalizada = mailway_traspaso::validarPeticion(['usuarios' => [$ventana(' ANA@uno.test', 5, 9)]] + $valida);
comprobar(
    ($normalizada['usuarios'] ?? null) === ['ana@uno.test' => ['desde' => 5, 'hasta' => 9]],
    'los usuarios van en minúsculas y con su periodo'
);

/* ------------------------------- Resumen ------------------------------------ */

$desde = time() - 3600;
$lista = [$ventana('ana@uno.test', $desde), $ventana('ana@viejo.test', $desde, time() + 60), $ventana('pepa@uno.test', $desde)];
$usuarios = mailway_traspaso::validarPeticion(['usuarios' => $lista] + $valida)['usuarios'];
$resumen = mailway_traspaso::resumen($db, HOST, $usuarios);
$filas = $resumen['filas'];
comprobar(
    array_column($filas, 'usuario') === ['ana@uno.test', 'ana@viejo.test'],
    'resumen: las filas del buzón en el orden pedido',
    json_encode(array_column($filas, 'usuario'))
);
comprobar(
    !in_array($antigua, array_column($filas, 'fila'), true),
    'resumen: una fila creada antes de que existiera el buzón (otra persona con la misma dirección) no sale'
);
$cerrado = mailway_traspaso::resumen($db, HOST, ['ana@viejo.test' => ['desde' => $desde, 'hasta' => time() - 3000]]);
comprobar(
    $cerrado['filas'] === [] && $cerrado['identidades'] === [],
    'resumen: una fila creada después de que el usuario dejara de ser del buzón (hasta) no sale'
);
comprobar(
    !array_intersect([$otroServidor, $apartada, $luis], array_column($filas, 'fila')),
    'resumen: ni la fila de otro servidor IMAP, ni la apartada, ni la de otro buzón'
);
comprobar(
    ($filas[0]['contactos'] ?? null) === 3 && ($filas[1]['contactos'] ?? null) === 205,
    'resumen: cuántos contactos no borrados tiene cada fila',
    json_encode(array_column($filas, 'contactos'))
);
comprobar(abs(($filas[0]['creado'] ?? 0) - time()) < 120, 'resumen: fecha de alta de la fila en segundos UTC');

$identidades = $resumen['identidades'];
comprobar(
    array_column($identidades, 'correo') === ['ana@uno.test', 'ventas@uno.test'],
    'resumen: identidades no borradas, la predeterminada primero y en minúsculas',
    json_encode(array_column($identidades, 'correo'))
);
$primera = $identidades[0] ?? [];
comprobar(
    ($primera['predeterminada'] ?? null) === true && ($primera['firmaHtml'] ?? null) === true
        && ($primera['firma'] ?? '') === '<p><b>Ana</b> Uno</p><script>alert(1)</script>',
    'resumen: la firma HTML va tal cual (la limpia el panel)'
);
comprobar(
    ($primera['responderA'] ?? null) === [['nombre' => 'Respuestas', 'correo' => 'respuestas@uno.test'], ['nombre' => '', 'correo' => 'otra@uno.test']]
        && ($primera['cco'] ?? null) === [['nombre' => '', 'correo' => 'copia@uno.test']],
    'resumen: «Responder a» y «CCO» como listas de direcciones',
    json_encode([$primera['responderA'] ?? null, $primera['cco'] ?? null])
);
comprobar(
    ($identidades[1]['firma'] ?? '') === "Equipo de ventas\n--" && ($identidades[1]['firmaHtml'] ?? null) === false,
    'resumen: firma de texto'
);
$grupos = $resumen['grupos'];
comprobar(
    count($grupos) === 1 && $grupos[0]['nombre'] === 'Amigos' && $grupos[0]['miembros'] === [$pepe, $sinFoto],
    'resumen: grupos no borrados con sus miembros no borrados',
    json_encode($grupos)
);
comprobar(
    !str_contains(json_encode($resumen), 'Luis'),
    'resumen: nada de otro buzón (identidades ni grupos)'
);
$vacio = mailway_traspaso::resumen($db, HOST, ['nadie@uno.test' => ['desde' => 0, 'hasta' => null]]);
comprobar(
    array_diff_key($vacio, ['ahora' => 0]) === ['filas' => [], 'identidades' => [], 'grupos' => []]
        && abs(($vacio['ahora'] ?? 0) - time()) < 5,
    'resumen vacío si no hay filas, con la hora de la base',
    json_encode($vacio)
);
comprobar(
    !isset($filas[0]['previos']),
    'resumen sin «desde»: las filas no llevan «previos»'
);

/* ------------------------------ Contactos ----------------------------------- */

$pagina = mailway_traspaso::contactos($db, HOST, $usuarios, $ana, 0, 200);
$porId = [];
foreach ($pagina['contactos'] ?? [] as $c) {
    $porId[$c['id']] = $c;
}
comprobar(
    array_keys($porId) === [$pepe, $sinFoto, $grande] && $pagina['siguiente'] === null,
    'contactos: los no borrados de la fila, en una página',
    json_encode(array_keys($porId))
);
$c = $porId[$pepe] ?? [];
$esperado = [
    'nombre' => 'Pepe Pérez', 'nombrePila' => 'Pepe', 'segundoNombre' => 'José', 'apellidos' => 'Pérez',
    'prefijo' => 'Dr.', 'sufijo' => 'Jr.', 'apodo' => 'Pepito', 'organizacion' => 'Empresa SA',
    'departamento' => 'Ventas', 'cargo' => 'Jefe', 'cumpleanos' => '1980-05-03', 'aniversario' => '2005-06-01',
    'notas' => "Primera línea\nSegunda línea",
];
foreach ($esperado as $clave => $valor) {
    comprobar(($c[$clave] ?? null) === $valor, "contacto completo: {$clave}", json_encode($c[$clave] ?? null));
}
comprobar(
    in_array(['tipo' => 'work', 'valor' => 'pepe@empresa.es'], $c['correos'] ?? [], true)
        && in_array(['tipo' => 'home', 'valor' => 'pepe@casa.es'], $c['correos'] ?? [], true),
    'contacto completo: correos con su tipo',
    json_encode($c['correos'] ?? null)
);
comprobar(
    in_array(['tipo' => 'mobile', 'valor' => '+34 600 000 000'], $c['telefonos'] ?? [], true)
        && in_array(['tipo' => 'workfax', 'valor' => '+34 910 000 000'], $c['telefonos'] ?? [], true),
    'contacto completo: teléfonos con su tipo',
    json_encode($c['telefonos'] ?? null)
);
comprobar(
    ($c['direcciones'] ?? null) === [['tipo' => 'work', 'calle' => 'Calle Mayor 1', 'localidad' => 'Madrid', 'region' => 'Madrid', 'cp' => '28001', 'pais' => 'España']],
    'contacto completo: dirección postal',
    json_encode($c['direcciones'] ?? null)
);
comprobar(
    ($c['webs'] ?? null) === [['tipo' => 'homepage', 'valor' => 'https://pepe.es']]
        && ($c['mensajeria'] ?? null) === [['tipo' => 'jabber', 'valor' => 'pepe@jabber.es']],
    'contacto completo: web y mensajería',
    json_encode([$c['webs'] ?? null, $c['mensajeria'] ?? null])
);
comprobar(
    ($c['foto'] ?? null) === ['tipo' => 'image/png', 'datos' => base64_encode($png)],
    'contacto completo: la foto PNG en base64 con su tipo por el contenido'
);
comprobar(
    !isset($porId[$sinFoto]['foto']) && ($porId[$sinFoto]['fotoOmitida'] ?? false) === true
        && !isset($porId[$grande]['foto']) && ($porId[$grande]['fotoOmitida'] ?? false) === true,
    'contactos: una foto que no es PNG, JPEG ni WebP, o demasiado grande, no se exporta'
);

$pagina1 = mailway_traspaso::contactos($db, HOST, $usuarios, $anaVieja, 0, 200);
$pagina2 = mailway_traspaso::contactos($db, HOST, $usuarios, $anaVieja, (int) $pagina1['siguiente'], 200);
comprobar(
    count($pagina1['contactos']) === 200 && $pagina1['siguiente'] === $viejos[199]
        && array_column($pagina2['contactos'], 'id') === array_slice($viejos, 200) && $pagina2['siguiente'] === null,
    'contactos: por páginas, sin repetir ni saltar ninguno'
);
comprobar(
    mailway_traspaso::contactos($db, HOST, $usuarios, $luis, 0, 200) === null
        && mailway_traspaso::contactos($db, HOST, $usuarios, $antigua, 0, 200) === null
        && mailway_traspaso::contactos($db, HOST, $usuarios, $apartada, 0, 200) === null
        && mailway_traspaso::contactos($db, 'otro-imap', $usuarios, $otroServidor, 0, 200) !== null
        && mailway_traspaso::contactos($db, HOST, $usuarios, $otroServidor, 0, 200) === null,
    'contactos: una fila que no es del buzón (otro buzón, anterior al buzón, apartada u otro servidor) no da nada'
);

/* ------------------------- Solo lo cambiado (desde) ------------------------- */

// Eva: lo de hace dos horas ya se copió; después cambia un contacto, borra
// otro, crea uno nuevo, renombra un grupo, añade un miembro a otro y cambia
// una identidad. Con desde = hace una hora solo sale lo cambiado después.
$eva = crearUsuario('eva@uno.test');
$libretaEva = new rcube_contacts($db, $eva);
$evaQuieto = contacto($eva, ['name' => 'Quieto', 'email:home' => ['quieto@ejemplo.es']]);
$evaCambiado = contacto($eva, ['name' => 'Cambiado', 'email:home' => ['antes@ejemplo.es']]);
$evaBorrado = contacto($eva, ['name' => 'Borrado después', 'email:home' => ['borrado2@ejemplo.es']]);
$gQuieto = $libretaEva->create_group('Quieto');
$libretaEva->add_to_group($gQuieto['id'], [$evaQuieto]);
$gRenombrado = $libretaEva->create_group('Antes');
$gMiembro = $libretaEva->create_group('Trabajo');
$libretaEva->add_to_group($gMiembro['id'], [$evaQuieto]);
$usuarioEva = new rcube_user($eva);
$iQuieta = (int) $usuarioEva->insert_identity(['name' => 'Eva', 'email' => 'eva@uno.test', 'standard' => 1]);
$iCambiada = (int) $usuarioEva->insert_identity(['name' => 'Eva (ventas)', 'email' => 'eva@uno.test', 'standard' => 0, 'signature' => 'Antes']);
$haceDosHoras = gmdate('Y-m-d H:i:s', time() - 7200);
foreach (['contacts', 'contactgroups', 'identities'] as $tabla) {
    $db->query('UPDATE ' . $db->table_name($tabla, true) . ' SET `changed` = ? WHERE `user_id` = ?', $haceDosHoras, $eva);
}
$db->query(
    'UPDATE ' . $db->table_name('contactgroupmembers', true) . ' SET `created` = ? WHERE `contactgroup_id` IN (?, ?)',
    $haceDosHoras,
    $gQuieto['id'],
    $gMiembro['id']
);
$libretaEva->update($evaCambiado, ['name' => 'Cambiado', 'email:home' => ['despues@ejemplo.es']]);
$libretaEva->delete([$evaBorrado]);
$evaNuevo = contacto($eva, ['name' => 'Nuevo', 'email:home' => ['nuevo@ejemplo.es']]);
$libretaEva->rename_group($gRenombrado['id'], 'Después', $nuevoId);
$libretaEva->add_to_group($gMiembro['id'], [$evaNuevo]);
$usuarioEva->update_identity($iCambiada, ['signature' => 'Después']);

$desdeEva = time() - 3600;
$evaUsuarios = ['eva@uno.test' => ['desde' => 0, 'hasta' => null]];
$normal = ['que' => 'contactos', 'fila' => 1, 'usuarios' => [$ventana('eva@uno.test')]];
comprobar(
    (mailway_traspaso::validarPeticion($normal + ['desde' => 5])['desde'] ?? null) === 5
        && mailway_traspaso::validarPeticion($normal)['desde'] === null
        && (mailway_traspaso::validarPeticion(['desde' => 0] + $valida)['desde'] ?? null) === 0,
    'desde: opcional, un entero de segundos en las dos peticiones'
);
foreach (['negativo' => -1, 'de texto' => '5', 'con decimales' => 1.5, 'booleano' => true, 'lista' => [5]] as $caso => $valor) {
    comprobar(mailway_traspaso::validarPeticion(['desde' => $valor] + $valida) === null, "rechaza la petición: desde {$caso}");
}

$cambios = mailway_traspaso::resumen($db, HOST, $evaUsuarios, $desdeEva);
$filaEva = $cambios['filas'][0] ?? [];
comprobar(
    ($filaEva['fila'] ?? null) === $eva && ($filaEva['contactos'] ?? null) === 2,
    'desde: la fila cuenta solo los contactos cambiados después y no borrados',
    json_encode($filaEva)
);
// El grupo con un miembro nuevo cuenta como no cambiado: añadir un miembro no
// toca su fila. Ya existía, que es lo que dice «previos».
comprobar(
    ($filaEva['previos'] ?? null) === ['contactos' => $evaQuieto, 'grupos' => (int) $gMiembro['id'], 'identidades' => $iQuieta],
    'desde: «previos», el id más alto de lo que no ha cambiado (ya existía antes)',
    json_encode($filaEva['previos'] ?? null)
);
comprobar(
    array_column($cambios['identidades'], 'id') === [$iCambiada] && ($cambios['identidades'][0]['firma'] ?? '') === 'Después',
    'desde: solo la identidad cambiada, con lo nuevo',
    json_encode(array_column($cambios['identidades'], 'id'))
);
$porGrupo = array_column($cambios['grupos'], null, 'id');
comprobar(
    array_keys($porGrupo) === [(int) $gRenombrado['id'], (int) $gMiembro['id']]
        && $porGrupo[$gRenombrado['id']]['nombre'] === 'Después'
        && $porGrupo[$gMiembro['id']]['miembros'] === [$evaQuieto, $evaNuevo],
    'desde: el grupo renombrado y el que tiene un miembro nuevo (con todos sus miembros); el quieto no',
    json_encode($cambios['grupos'])
);
comprobar(abs(($cambios['ahora'] ?? 0) - time()) < 5, 'desde: la hora de la base en segundos UTC');
$paginaEva = mailway_traspaso::contactos($db, HOST, $evaUsuarios, $eva, 0, 200, $desdeEva);
comprobar(
    array_column($paginaEva['contactos'] ?? [], 'id') === [$evaCambiado, $evaNuevo] && $paginaEva['siguiente'] === null
        && ($paginaEva['contactos'][0]['correos'] ?? null) === [['tipo' => 'home', 'valor' => 'despues@ejemplo.es']],
    'desde: la página solo trae los contactos cambiados, con lo nuevo; ni el quieto ni el borrado',
    json_encode($paginaEva)
);
$parte1 = mailway_traspaso::contactos($db, HOST, $evaUsuarios, $eva, 0, 1, $desdeEva);
$parte2 = mailway_traspaso::contactos($db, HOST, $evaUsuarios, $eva, (int) $parte1['siguiente'], 1, $desdeEva);
comprobar(
    array_column($parte1['contactos'], 'id') === [$evaCambiado] && $parte1['siguiente'] === $evaCambiado
        && array_column($parte2['contactos'], 'id') === [$evaNuevo] && $parte2['siguiente'] === null,
    'desde: por páginas, sin repetir ni saltar ninguno'
);
$futuro = mailway_traspaso::resumen($db, HOST, $evaUsuarios, time() + 3600);
comprobar(
    ($futuro['filas'][0]['contactos'] ?? null) === 0 && $futuro['identidades'] === [] && $futuro['grupos'] === []
        && mailway_traspaso::contactos($db, HOST, $evaUsuarios, $eva, 0, 200, time() + 3600)['contactos'] === [],
    'desde en el futuro: nada'
);
$todo = mailway_traspaso::resumen($db, HOST, $evaUsuarios);
comprobar(
    ($todo['filas'][0]['contactos'] ?? null) === 3 && count($todo['grupos']) === 3 && count($todo['identidades']) === 2,
    'sin desde, todo como siempre (lo no borrado)',
    json_encode($todo['filas'])
);
comprobar(
    !str_contains(json_encode($cambios), 'Luis') && !str_contains(json_encode($cambios), 'Pepe'),
    'desde: nada de otras filas'
);

/* ---------------------------- Entrada HTTP ---------------------------------- */

$configRc = $tmp . '/config';
@mkdir($configRc, 0700, true);
file_put_contents($configRc . '/config.inc.php', '<?php
$config = [];
$config["db_dsnw"] = ' . var_export('sqlite:///' . $base . '?mode=0600', true) . ';
$config["imap_host"] = "ssl://mailway-mail:993";
$config["des_key"] = "mailway-prueba-24-bytes!";
$config["log_driver"] = "file";
$config["log_dir"] = ' . var_export($tmp, true) . ';
$config["temp_dir"] = "/tmp";
');
$puerto = 18081;
$servidor = static fn (array $entorno) => proc_open(
    [\PHP_BINARY, '-S', "127.0.0.1:{$puerto}", '-t', $traspaso . '/publico'],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', $tmp . '/servidor.log', 'a']],
    $tuberias,
    $traspaso . '/publico',
    $entorno + [
        'PATH' => (string) getenv('PATH'),
        'MAILWAY_ROUNDCUBE_DIR' => rtrim(INSTALL_PATH, '/'),
        'RCUBE_CONFIG_PATH' => INSTALL_PATH . 'config/' . \PATH_SEPARATOR . $configRc . '/',
    ]
);

function esperarPuerto(int $puerto): bool
{
    for ($i = 0; $i < 50; $i++) {
        $conexion = @fsockopen('127.0.0.1', $puerto, $codigo, $error, 0.2);
        if ($conexion) {
            fclose($conexion);

            return true;
        }
        usleep(100000);
    }

    return false;
}

function pedir(int $puerto, string $metodo, array $cabeceras, string $cuerpo = ''): array
{
    $contexto = stream_context_create(['http' => [
        'method' => $metodo,
        'header' => implode("\r\n", $cabeceras),
        'content' => $cuerpo,
        'ignore_errors' => true,
        'timeout' => 10,
    ]]);
    $respuesta = @file_get_contents("http://127.0.0.1:{$puerto}/exportar.php", false, $contexto);
    $estado = 0;
    foreach ($http_response_header ?? [] as $linea) {
        if (preg_match('#^HTTP/\S+ (\d{3})#', $linea, $m)) {
            $estado = (int) $m[1];
        }
    }

    return [$estado, json_decode((string) $respuesta, true), $http_response_header ?? []];
}

// Sin MAILWAY_WEBMAIL_TOKEN: el exportador no existe.
$proceso = $servidor([]);
if (!esperarPuerto($puerto)) {
    echo "FALLO: no arranca el servidor de PHP\n";
    exit(2);
}
[$estado] = pedir($puerto, 'POST', ['Host: mailway-webmail:8081', 'X-Mailway-Token: ' . TOKEN, 'Content-Type: application/json'], json_encode($valida));
comprobar($estado === 404, 'sin MAILWAY_WEBMAIL_TOKEN en el webmail: 404, el exportador no existe', (string) $estado);
proc_terminate($proceso);
proc_close($proceso);

$proceso = $servidor(['MAILWAY_WEBMAIL_TOKEN' => TOKEN]);
register_shutdown_function(static function () use (&$proceso): void {
    if (is_resource($proceso)) {
        proc_terminate($proceso);
    }
});
esperarPuerto($puerto);
$bien = ['Host: mailway-webmail:8081', 'X-Mailway-Token: ' . TOKEN, 'Content-Type: application/json'];
$resumenHttp = ['que' => 'resumen', 'usuarios' => $lista];

foreach ([
    'X-Forwarded-For' => 'X-Forwarded-For: 203.0.113.9',
    'X-Forwarded-Host' => 'X-Forwarded-Host: webmail.cliente.test',
    'X-Real-IP' => 'X-Real-IP: 203.0.113.9',
    'Forwarded' => 'Forwarded: for=203.0.113.9',
    'CF-Connecting-IP' => 'CF-Connecting-IP: 203.0.113.9',
] as $nombre => $cabecera) {
    [$estado, $cuerpo] = pedir($puerto, 'POST', array_merge($bien, [$cabecera]), json_encode($resumenHttp));
    comprobar($estado === 403 && !isset($cuerpo['filas']), "con la cabecera de proxy {$nombre}: 403 sin datos", (string) $estado);
}
foreach (['webmail.cliente.test', '127.0.0.1:18081', 'mailway-webmail.evil.test'] as $nombre) {
    [$estado] = pedir($puerto, 'POST', array_merge(['Host: ' . $nombre], array_slice($bien, 1)), json_encode($resumenHttp));
    comprobar($estado === 403, "con Host {$nombre}: 403", (string) $estado);
}
[$estado] = pedir($puerto, 'GET', $bien);
comprobar($estado === 405, 'GET: 405', (string) $estado);
[$estado] = pedir($puerto, 'POST', ['Host: mailway-webmail:8081', 'Content-Type: application/json'], json_encode($resumenHttp));
comprobar($estado === 401, 'sin X-Mailway-Token: 401', (string) $estado);
[$estado, $cuerpo] = pedir($puerto, 'POST', ['Host: mailway-webmail:8081', 'X-Mailway-Token: otro', 'Content-Type: application/json'], json_encode($resumenHttp));
comprobar($estado === 401 && !isset($cuerpo['filas']), 'con otro token: 401 sin datos', (string) $estado);
[$estado] = pedir($puerto, 'POST', $bien, str_repeat(' ', 17 * 1024));
comprobar($estado === 413, 'cuerpo de más de 16 KB: 413', (string) $estado);
[$estado] = pedir($puerto, 'POST', $bien, '{"que":"resumen"');
comprobar($estado === 400, 'JSON no válido: 400', (string) $estado);

[$estado, $cuerpo, $cabeceras] = pedir($puerto, 'POST', $bien, json_encode($resumenHttp));
comprobar(
    $estado === 200 && array_column($cuerpo['filas'] ?? [], 'usuario') === ['ana@uno.test', 'ana@viejo.test']
        && count($cuerpo['identidades'] ?? []) === 2 && count($cuerpo['grupos'] ?? []) === 1,
    'resumen por HTTP',
    $estado . ' ' . substr(json_encode($cuerpo), 0, 300)
);
comprobar(
    in_array('Cache-Control: no-store', $cabeceras, true) && in_array('Content-Type: application/json; charset=utf-8', $cabeceras, true),
    'respuesta JSON y sin caché'
);
[$estado, $cuerpo] = pedir($puerto, 'POST', $bien, json_encode(['que' => 'contactos', 'fila' => $anaVieja, 'limite' => 50] + $resumenHttp));
comprobar(
    $estado === 200 && count($cuerpo['contactos'] ?? []) === 50 && ($cuerpo['siguiente'] ?? null) === $viejos[49],
    'página de contactos por HTTP',
    (string) $estado
);
[$estado, $cuerpo] = pedir($puerto, 'POST', $bien, json_encode(['que' => 'contactos', 'fila' => $luis] + $resumenHttp));
comprobar($estado === 404 && !isset($cuerpo['contactos']), 'la fila de otro buzón por HTTP: 404 sin datos', (string) $estado);
$evaHttp = ['que' => 'resumen', 'usuarios' => [$ventana('eva@uno.test')], 'desde' => $desdeEva];
[$estado, $cuerpo] = pedir($puerto, 'POST', $bien, json_encode($evaHttp));
comprobar(
    $estado === 200 && ($cuerpo['filas'][0]['contactos'] ?? null) === 2 && array_column($cuerpo['identidades'] ?? [], 'id') === [$iCambiada]
        && count($cuerpo['grupos'] ?? []) === 2 && is_int($cuerpo['ahora'] ?? null),
    'resumen con desde por HTTP',
    $estado . ' ' . substr(json_encode($cuerpo), 0, 300)
);
[$estado, $cuerpo] = pedir($puerto, 'POST', $bien, json_encode(['que' => 'contactos', 'fila' => $eva] + $evaHttp));
comprobar(
    $estado === 200 && array_column($cuerpo['contactos'] ?? [], 'id') === [$evaCambiado, $evaNuevo],
    'página de contactos con desde por HTTP',
    (string) $estado
);
[$estado] = pedir($puerto, 'POST', $bien, json_encode(['desde' => -5] + $evaHttp));
comprobar($estado === 400, 'desde negativo por HTTP: 400', (string) $estado);

proc_terminate($proceso);
proc_close($proceso);
foreach ([$base, $configRc . '/config.inc.php', $tmp . '/servidor.log'] as $f) {
    @unlink($f);
}
@rmdir($configRc);

echo $fallos === 0 ? "Todo correcto.\n" : "{$fallos} comprobaciones han fallado.\n";
exit($fallos === 0 ? 0 : 1);
