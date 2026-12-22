<?php

/*
 * Elimina de la base de Roundcube los datos de buzones ya eliminados: su fila
 * de users y, con ella, contactos, identidades, firmas, preferencias y cachés;
 * también sus sesiones y las filas que mailway_cuentas apartó de ellos.
 *
 * Lo ejecuta «deploy/copias.sh almacen preparar» dentro del contenedor, como
 * www-data y con el webmail en marcha, con la lista del panel por la entrada
 * estándar:
 *   {"borrados":[{"nombre":"ana@ejemplo.es","borradoAt":1700000000000,"reutilizado":false}]}
 *
 * Si otro buzón usa hoy la misma dirección, solo se elimina la fila que ya
 * existía cuando se eliminó el anterior: contiene los datos de esa persona.
 *
 * Al terminar compacta la base y vacía su registro de escritura: lo eliminado
 * no queda en páginas libres del fichero.
 */

if (\PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$ruta = $argv[1] ?? '/var/roundcube/db/sqlite.db';
$entrada = json_decode((string) stream_get_contents(\STDIN), true);
if (!is_array($entrada) || !is_array($entrada['borrados'] ?? null)) {
    fwrite(\STDERR, "FALLO: la lista de buzones eliminados no es válida.\n");
    exit(1);
}
if (!is_file($ruta)) {
    // Nadie ha accedido todavía al webmail: no hay nada que eliminar.
    echo "OK: 0\n";
    exit(0);
}

try {
    $db = new PDO('sqlite:' . $ruta, null, null, [\PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION, \PDO::ATTR_TIMEOUT => 30]);
    // Sin claves ajenas no se eliminarían en cascada las tablas de cada persona.
    $db->exec('PRAGMA foreign_keys = ON');
    $db->exec('PRAGMA secure_delete = ON');

    $eliminados = 0;
    $db->exec('BEGIN IMMEDIATE');
    $usuarios = $db->query('SELECT user_id, username, created FROM users')->fetchAll(\PDO::FETCH_ASSOC);
    $sesiones = $db->query('SELECT sess_id, vars FROM session')->fetchAll(\PDO::FETCH_ASSOC);
    $borrarUsuario = $db->prepare('DELETE FROM users WHERE user_id = ?');
    $borrarSesion = $db->prepare('DELETE FROM session WHERE sess_id = ?');
    foreach ($entrada['borrados'] as $b) {
        $nombre = (string) $b['nombre'];
        // Roundcube guarda las fechas en UTC.
        $limite = empty($b['reutilizado']) ? null : gmdate('Y-m-d H:i:s', intdiv((int) $b['borradoAt'], 1000));
        $ids = [];
        foreach ($usuarios as $u) {
            // «<usuario>#apartado-<id>»: ver mailway_cuentas/datos.php.
            $propio = preg_replace('/#apartado-\d+$/', '', mb_strtolower($u['username']));
            if ($propio === $nombre && ($limite === null || $u['created'] <= $limite)) {
                $borrarUsuario->execute([$u['user_id']]);
                $eliminados += $borrarUsuario->rowCount();
                $ids[] = (int) $u['user_id'];
            }
        }
        foreach ($sesiones as $s) {
            $vars = (string) base64_decode($s['vars'], false);
            if (preg_match('/(?:^|[;}])user_id\|(?:i:|s:\d+:")(\d+)/', $vars, $m) && in_array((int) $m[1], $ids, true)) {
                $borrarSesion->execute([$s['sess_id']]);
            }
        }
    }
    $db->exec('COMMIT');

    // También sin filas que eliminar: una limpieza anterior pudo cortarse aquí.
    $db->exec('VACUUM');
    $ocupada = (int) $db->query('PRAGMA wal_checkpoint(TRUNCATE)')->fetch(\PDO::FETCH_NUM)[0];
    if ($ocupada !== 0) {
        fwrite(\STDERR, "FALLO: la base estaba en uso y su registro de escritura no se ha vaciado.\n");
        exit(1);
    }
    echo "OK: {$eliminados}\n";
} catch (\Throwable $e) {
    fwrite(\STDERR, 'FALLO: ' . $e->getMessage() . "\n");
    exit(1);
}
