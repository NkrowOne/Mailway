<?php

/*
 * Exportador de Roundcube para el traspaso al correo web nuevo (Bulwark).
 *
 * Cuando un cliente pasa de Roundcube a Bulwark, el panel copia en el motor
 * (JMAP) los contactos, los grupos, las identidades y las firmas que cada
 * buzón tenía solo en la base de datos de Roundcube. Este fichero es la parte
 * que lee esa base: sin estado (solo métodos estáticos) para poder probarlo
 * con la biblioteca y el esquema reales de la imagen
 * (deploy/roundcube/pruebas/traspaso.php). La entrada HTTP, con sus
 * comprobaciones, está en publico/exportar.php.
 *
 * Reglas:
 * - Solo lee (SELECT). Nunca escribe ni borra nada en la base de Roundcube.
 * - Un buzón por petición: el panel dice qué usuarios son de ese buzón (el
 *   del motor, su dirección y los anteriores de un cambio de dominio, como
 *   mailway_cuentas) y, para cada uno, en qué periodo fue suyo (`desde` y,
 *   si dejó de serlo, `hasta`). Una fila de `users` creada fuera de ese
 *   periodo es de otro que tuvo la misma dirección (otro buzón, quizá de otro
 *   cliente) y no se exporta. Las filas apartadas (<usuario>#apartado-<id>)
 *   no coinciden con ningún usuario y tampoco.
 * - Solo los datos que se van a copiar, normalizados y con topes: nada de
 *   preferencias, respuestas, direcciones recogidas ni contraseñas.
 * - Con `desde` (segundos UTC), solo lo cambiado desde entonces: el panel
 *   vuelve a mirar lo que el titular crea o cambia en Roundcube después de la
 *   primera copia (el diseño anterior detrás de Bulwark). Lo decide la
 *   columna `changed`, que Roundcube pone al crear, cambiar y borrar
 *   contactos, grupos e identidades; un contacto añadido a un grupo solo deja
 *   la fecha de su fila en contactgroupmembers, y uno quitado no deja nada.
 */
class mailway_traspaso
{
    /** Usuarios de un buzón por petición (el vigente, su dirección y los anteriores). */
    public const MAX_USUARIOS = 10;

    /** Contactos por página como mucho. */
    public const MAX_POR_PAGINA = 200;

    /** Bytes de fotos por página: la página se corta antes si se pasa. */
    public const MAX_BYTES_FOTOS_PAGINA = 2 * 1024 * 1024;

    /** Foto de un contacto como mucho (la decodificada); las mayores no se copian. */
    public const MAX_BYTES_FOTO = 256 * 1024;

    /** Elementos de cada lista de un contacto (correos, teléfonos…). */
    private const MAX_ELEMENTOS = 20;

    /** Identidades, grupos y miembros de cada grupo como mucho. */
    private const MAX_IDENTIDADES = 100;
    private const MAX_GRUPOS = 500;
    private const MAX_MIEMBROS = 5000;

    /** Longitud de los textos cortos y de las notas (en caracteres). */
    private const MAX_TEXTO = 500;
    private const MAX_NOTA = 10000;

    /** Firma como mucho (la base admite más; el motor solo 2047 bytes, el panel decide). */
    private const MAX_FIRMA = 64 * 1024;

    /**
     * Petición validada, o null si no tiene la forma esperada. `usuarios` es
     * una lista de {usuario, desde, hasta}: segundos UTC, `hasta` null si el
     * usuario sigue siendo del buzón. Un usuario repetido invalida la petición
     * (no se sabría qué periodo vale). `desde` (opcional, en las dos
     * peticiones) limita la respuesta a lo cambiado desde ese momento.
     *
     * @return array{que: string, usuarios: array<string, array{desde: int, hasta: int|null}>, fila: int, despuesDe: int, limite: int, desde: int|null}|null
     */
    public static function validarPeticion($datos): ?array
    {
        if (!is_array($datos)) {
            return null;
        }
        $que = $datos['que'] ?? null;
        if ($que !== 'resumen' && $que !== 'contactos') {
            return null;
        }
        $usuarios = $datos['usuarios'] ?? null;
        if (!is_array($usuarios) || !array_is_list($usuarios) || !$usuarios || count($usuarios) > self::MAX_USUARIOS) {
            return null;
        }
        $lista = [];
        foreach ($usuarios as $entrada) {
            if (!is_array($entrada)) {
                return null;
            }
            $direccion = self::direccion($entrada['usuario'] ?? null);
            $desde = $entrada['desde'] ?? null;
            $hasta = $entrada['hasta'] ?? null;
            if ($direccion === null || isset($lista[$direccion]) || !is_int($desde) || $desde < 0
                || ($hasta !== null && (!is_int($hasta) || $hasta < $desde))) {
                return null;
            }
            $lista[$direccion] = ['desde' => $desde, 'hasta' => $hasta];
        }
        $cambiosDesde = $datos['desde'] ?? null;
        if ($cambiosDesde !== null && (!is_int($cambiosDesde) || $cambiosDesde < 0)) {
            return null;
        }
        $peticion = [
            'que' => $que, 'usuarios' => $lista, 'fila' => 0, 'despuesDe' => 0, 'limite' => 0, 'desde' => $cambiosDesde,
        ];
        if ($que === 'contactos') {
            $fila = $datos['fila'] ?? null;
            $despuesDe = $datos['despuesDe'] ?? 0;
            $limite = $datos['limite'] ?? self::MAX_POR_PAGINA;
            if (!is_int($fila) || $fila <= 0 || !is_int($despuesDe) || $despuesDe < 0
                || !is_int($limite) || $limite <= 0 || $limite > self::MAX_POR_PAGINA) {
                return null;
            }
            $peticion['fila'] = $fila;
            $peticion['despuesDe'] = $despuesDe;
            $peticion['limite'] = $limite;
        }

        return $peticion;
    }

    /**
     * mail_host de las filas de users: el nombre del servidor IMAP sin esquema
     * ni puerto y en ASCII, con el mismo cálculo que rcmail::login (y que
     * mailway_cuentas_datos::hostDeAlmacen, que no se usa para no depender
     * de otro complemento).
     *
     * @param mixed $imapHost Valor de imap_host en la configuración
     */
    public static function hostDeAlmacen($imapHost): string
    {
        if (is_array($imapHost)) {
            $clave = key($imapHost);
            $imapHost = is_numeric($clave) ? $imapHost[$clave] : $clave;
        }
        $host = rcube_utils::parse_host((string) $imapHost);
        if (!is_string($host) || $host === '') {
            return '';
        }
        [$nombre] = rcube_utils::parse_host_uri($host, 143, 993);

        return (string) rcube_utils::idn_to_ascii((string) $nombre);
    }

    /**
     * Filas de users del buzón (en el orden de los usuarios pedidos), sus
     * identidades y sus grupos, y cuántos contactos tiene cada fila. `ahora`
     * es la hora de la base (segundos UTC) antes de leer nada: el `desde` de
     * la vez siguiente, con el mismo reloj que `changed`.
     *
     * Con `desde`, solo lo cambiado desde entonces: los contactos que cuenta
     * cada fila, las identidades y los grupos (cambiados o con algún miembro
     * añadido; con todos sus miembros). Cada fila lleva además en `previos`
     * el id más alto de lo que no ha cambiado desde entonces (borrado o no):
     * todo lo que tiene un id menor o igual ya existía.
     *
     * @param array<string, array{desde: int, hasta: int|null}> $usuarios
     */
    public static function resumen(rcube_db $db, string $host, array $usuarios, ?int $desde = null): array
    {
        $ahora = self::ahora($db);
        $filas = self::filas($db, $host, $usuarios);
        if (!$filas) {
            return ['filas' => [], 'identidades' => [], 'grupos' => [], 'ahora' => $ahora];
        }
        $ids = array_column($filas, 'fila');
        $lista = $db->array2list($ids, 'integer');

        $cuentas = [];
        $resultado = self::consulta(
            $db,
            'SELECT `user_id`, COUNT(*) AS `total` FROM ' . $db->table_name('contacts', true)
            . " WHERE `user_id` IN ({$lista}) AND `del` <> 1" . self::cambiadoDesde($db, '`changed`', $desde)
            . ' GROUP BY `user_id`',
        );
        while ($fila = $db->fetch_assoc($resultado)) {
            $cuentas[(int) $fila['user_id']] = (int) $fila['total'];
        }
        $previos = $desde === null ? [] : self::previos($db, $lista, $desde);
        foreach ($filas as &$f) {
            $f['contactos'] = $cuentas[$f['fila']] ?? 0;
            if ($desde !== null) {
                $f['previos'] = $previos[$f['fila']] ?? ['contactos' => 0, 'grupos' => 0, 'identidades' => 0];
            }
        }
        unset($f);

        return [
            'filas' => $filas,
            'identidades' => self::identidades($db, $lista, $desde),
            'grupos' => self::grupos($db, $lista, $desde),
            'ahora' => $ahora,
        ];
    }

    /**
     * Una página de contactos de una fila del buzón, por orden de contact_id.
     * La fila tiene que ser una de las del buzón (los mismos usuarios y los
     * mismos periodos): un número de fila suelto no da acceso a nada. Con
     * `desde`, solo los cambiados desde entonces.
     *
     * @param array<string, array{desde: int, hasta: int|null}> $usuarios
     *
     * @return array{contactos: array[], siguiente: int|null}|null null si la fila no es del buzón
     */
    public static function contactos(
        rcube_db $db,
        string $host,
        array $usuarios,
        int $fila,
        int $despuesDe,
        int $limite,
        ?int $desde = null
    ): ?array {
        $filas = self::filas($db, $host, $usuarios);
        if (!in_array($fila, array_column($filas, 'fila'), true)) {
            return null;
        }
        // Uno más para saber si hay otra página.
        $resultado = $db->limitquery(
            'SELECT `contact_id`, `name`, `email`, `firstname`, `surname`, `vcard` FROM '
            . $db->table_name('contacts', true)
            . ' WHERE `user_id` = ? AND `del` <> 1 AND `contact_id` > ?' . self::cambiadoDesde($db, '`changed`', $desde)
            . ' ORDER BY `contact_id`',
            0,
            $limite + 1,
            $fila,
            $despuesDe,
        );
        if ($resultado === false) {
            throw new RuntimeException('no se han podido leer los contactos: ' . ($db->is_error() ?: 'sin detalle'));
        }
        $contactos = [];
        $bytesFotos = 0;
        $ultimo = null;
        $hayMas = false;
        while ($registro = $db->fetch_assoc($resultado)) {
            if (count($contactos) >= $limite || ($contactos && $bytesFotos >= self::MAX_BYTES_FOTOS_PAGINA)) {
                $hayMas = true;
                break;
            }
            $contacto = self::contacto($registro);
            $bytesFotos += isset($contacto['foto']) ? strlen($contacto['foto']['datos']) : 0;
            $contactos[] = $contacto;
            $ultimo = (int) $registro['contact_id'];
        }

        return ['contactos' => $contactos, 'siguiente' => $hayMas ? $ultimo : null];
    }

    /**
     * Un contacto de Roundcube normalizado a partir de su vCard (la fuente de
     * verdad de rcube_contacts) o, si no la tiene, de sus columnas.
     */
    public static function contacto(array $registro): array
    {
        $assoc = [];
        $vcard = (string) ($registro['vcard'] ?? '');
        if (trim($vcard) !== '') {
            try {
                $assoc = (new rcube_vcard($vcard, RCUBE_CHARSET, false))->get_assoc();
            } catch (Throwable $e) {
                $assoc = [];
            }
        }

        $contacto = ['id' => (int) $registro['contact_id']];
        $nombre = self::texto($assoc['name'] ?? null) ?? self::texto($registro['name'] ?? null);
        if ($nombre !== null) {
            $contacto['nombre'] = $nombre;
        }
        $simples = [
            'firstname' => 'nombrePila',
            'middlename' => 'segundoNombre',
            'surname' => 'apellidos',
            'prefix' => 'prefijo',
            'suffix' => 'sufijo',
            'nickname' => 'apodo',
            'organization' => 'organizacion',
            'department' => 'departamento',
            'jobtitle' => 'cargo',
        ];
        foreach ($simples as $campo => $clave) {
            $valor = self::texto(self::primero($assoc[$campo] ?? null));
            if ($valor === null && ($campo === 'firstname' || $campo === 'surname')) {
                $valor = self::texto($registro[$campo] ?? null);
            }
            if ($valor !== null) {
                $contacto[$clave] = $valor;
            }
        }

        $listas = ['email' => 'correos', 'phone' => 'telefonos', 'website' => 'webs', 'im' => 'mensajeria'];
        $direcciones = [];
        foreach ($assoc as $campo => $valores) {
            if (!is_string($campo)) {
                continue;
            }
            [$base, $tipo] = array_pad(explode(':', $campo, 2), 2, '');
            $tipo = self::tipo($tipo);
            if ($base === 'address') {
                foreach ((array) $valores as $valor) {
                    if (!is_array($valor) || count($direcciones) >= self::MAX_ELEMENTOS) {
                        continue;
                    }
                    $direccion = ['tipo' => $tipo];
                    foreach (['street' => 'calle', 'locality' => 'localidad', 'region' => 'region', 'zipcode' => 'cp', 'country' => 'pais'] as $origen => $destino) {
                        $texto = self::texto($valor[$origen] ?? null);
                        if ($texto !== null) {
                            $direccion[$destino] = $texto;
                        }
                    }
                    if (count($direccion) > 1) {
                        $direcciones[] = $direccion;
                    }
                }
                continue;
            }
            if (!isset($listas[$base])) {
                continue;
            }
            foreach ((array) $valores as $valor) {
                $texto = self::texto($valor);
                $clave = $listas[$base];
                if ($texto !== null && count($contacto[$clave] ?? []) < self::MAX_ELEMENTOS) {
                    $contacto[$clave][] = ['tipo' => $tipo, 'valor' => $texto];
                }
            }
        }
        // Sin vCard, el correo de la columna (separado por comas si hay varios).
        if (empty($contacto['correos']) && trim((string) ($registro['email'] ?? '')) !== '') {
            foreach (array_slice(explode(',', (string) $registro['email']), 0, self::MAX_ELEMENTOS) as $correo) {
                $texto = self::texto($correo);
                if ($texto !== null) {
                    $contacto['correos'][] = ['tipo' => 'other', 'valor' => $texto];
                }
            }
        }
        if ($direcciones) {
            $contacto['direcciones'] = $direcciones;
        }

        foreach (['birthday' => 'cumpleanos', 'anniversary' => 'aniversario'] as $campo => $clave) {
            $fecha = self::fecha(self::primero($assoc[$campo] ?? null));
            if ($fecha !== null) {
                $contacto[$clave] = $fecha;
            }
        }
        $notas = self::texto(self::primero($assoc['notes'] ?? null), self::MAX_NOTA, true);
        if ($notas !== null) {
            $contacto['notas'] = $notas;
        }

        $foto = $assoc['photo'] ?? null;
        if (is_string($foto) && $foto !== '') {
            $tipoFoto = self::tipoImagen($foto);
            if ($tipoFoto !== null && strlen($foto) <= self::MAX_BYTES_FOTO) {
                $contacto['foto'] = ['tipo' => $tipoFoto, 'datos' => base64_encode($foto)];
            } else {
                // Una URL (VALUE=uri), otro formato o demasiado grande: no se copia.
                $contacto['fotoOmitida'] = true;
            }
        }

        return $contacto;
    }

    /* ------------------------------- Internos ------------------------------- */

    /**
     * Filas de users con alguno de los usuarios en este servidor, creadas
     * dentro del periodo de cada uno, en el orden de los usuarios pedidos.
     *
     * @param array<string, array{desde: int, hasta: int|null}> $usuarios
     *
     * @return array<int, array{fila: int, usuario: string, creado: int}>
     */
    private static function filas(rcube_db $db, string $host, array $usuarios): array
    {
        if ($host === '' || !$usuarios) {
            return [];
        }
        $resultado = self::consulta(
            $db,
            'SELECT `user_id`, `username`, ' . $db->unixtimestamp('`created`') . ' AS `creado` FROM '
            . $db->table_name('users', true)
            . ' WHERE `mail_host` = ? AND `username` IN (' . $db->array2list(array_keys($usuarios), 'text') . ')',
            $host,
        );
        $porUsuario = [];
        while ($fila = $db->fetch_assoc($resultado)) {
            $creado = (int) ($fila['creado'] ?? 0);
            // Exacto: users.username es sensible a mayúsculas en SQLite.
            $usuario = (string) $fila['username'];
            $periodo = $usuarios[$usuario] ?? null;
            if ($periodo !== null && $creado >= $periodo['desde']
                && ($periodo['hasta'] === null || $creado <= $periodo['hasta'])) {
                $porUsuario[$usuario] = ['fila' => (int) $fila['user_id'], 'usuario' => $usuario, 'creado' => $creado];
            }
        }
        $salida = [];
        foreach (array_keys($usuarios) as $usuario) {
            if (isset($porUsuario[$usuario])) {
                $salida[] = $porUsuario[$usuario];
            }
        }

        return $salida;
    }

    /**
     * Identidades no borradas (con `desde`, las cambiadas desde entonces), con
     * la predeterminada de cada fila primero (como rcube_user::list_identities).
     */
    private static function identidades(rcube_db $db, string $lista, ?int $desde): array
    {
        $responder = $db->quote_identifier('reply-to');
        $resultado = $db->limitquery(
            "SELECT `identity_id`, `user_id`, `standard`, `name`, `organization`, `email`, {$responder} AS `responder`,"
            . ' `bcc`, `signature`, `html_signature` FROM ' . $db->table_name('identities', true)
            . " WHERE `user_id` IN ({$lista}) AND `del` <> 1" . self::cambiadoDesde($db, '`changed`', $desde)
            . ' ORDER BY `user_id`, `standard` DESC, `name` ASC, `email` ASC, `identity_id` ASC',
            0,
            self::MAX_IDENTIDADES,
        );
        if ($resultado === false) {
            throw new RuntimeException('no se han podido leer las identidades: ' . ($db->is_error() ?: 'sin detalle'));
        }
        $salida = [];
        while ($fila = $db->fetch_assoc($resultado)) {
            $correo = self::texto($fila['email'] ?? null);
            if ($correo === null) {
                continue;
            }
            $firma = (string) ($fila['signature'] ?? '');
            $salida[] = [
                'id' => (int) $fila['identity_id'],
                'fila' => (int) $fila['user_id'],
                'predeterminada' => (int) $fila['standard'] === 1,
                'nombre' => self::texto($fila['name'] ?? null) ?? '',
                'organizacion' => self::texto($fila['organization'] ?? null) ?? '',
                'correo' => mb_strtolower($correo),
                'responderA' => self::direcciones((string) ($fila['responder'] ?? '')),
                'cco' => self::direcciones((string) ($fila['bcc'] ?? '')),
                // Tal cual (recortada): la limpia el panel antes de llevarla al motor.
                'firma' => self::recortar(self::utf8($firma), self::MAX_FIRMA),
                'firmaHtml' => (int) $fila['html_signature'] === 1,
            ];
        }

        return $salida;
    }

    /**
     * Grupos no borrados con sus miembros no borrados. Con `desde`, los
     * cambiados desde entonces (creados o renombrados) y los que tienen algún
     * miembro añadido desde entonces, siempre con todos sus miembros.
     */
    private static function grupos(rcube_db $db, string $lista, ?int $desde): array
    {
        $cambiados = '';
        if ($desde !== null) {
            $cambiados = ' AND (' . self::segundos($db, 'g.`changed`') . ' >= ' . $desde . ' OR EXISTS (SELECT 1 FROM '
                . $db->table_name('contactgroupmembers', true) . ' m WHERE m.`contactgroup_id` = g.`contactgroup_id`'
                . ' AND ' . self::segundos($db, 'm.`created`') . ' >= ' . $desde . '))';
        }
        $resultado = $db->limitquery(
            'SELECT g.`contactgroup_id`, g.`user_id`, g.`name` FROM ' . $db->table_name('contactgroups', true) . ' g'
            . " WHERE g.`user_id` IN ({$lista}) AND g.`del` <> 1{$cambiados} ORDER BY g.`user_id`, g.`contactgroup_id`",
            0,
            self::MAX_GRUPOS,
        );
        if ($resultado === false) {
            throw new RuntimeException('no se han podido leer los grupos: ' . ($db->is_error() ?: 'sin detalle'));
        }
        $grupos = [];
        while ($fila = $db->fetch_assoc($resultado)) {
            $nombre = self::texto($fila['name'] ?? null);
            if ($nombre !== null) {
                $grupos[(int) $fila['contactgroup_id']] = [
                    'id' => (int) $fila['contactgroup_id'],
                    'fila' => (int) $fila['user_id'],
                    'nombre' => $nombre,
                    'miembros' => [],
                ];
            }
        }
        if (!$grupos) {
            return [];
        }
        $miembros = self::consulta(
            $db,
            'SELECT m.`contactgroup_id`, m.`contact_id` FROM ' . $db->table_name('contactgroupmembers', true) . ' m'
            . ' JOIN ' . $db->table_name('contacts', true) . ' c ON c.`contact_id` = m.`contact_id`'
            . ' WHERE m.`contactgroup_id` IN (' . $db->array2list(array_keys($grupos), 'integer') . ')'
            . ' AND c.`del` <> 1 ORDER BY m.`contactgroup_id`, m.`contact_id`',
        );
        while ($fila = $db->fetch_assoc($miembros)) {
            $grupo = (int) $fila['contactgroup_id'];
            if (isset($grupos[$grupo]) && count($grupos[$grupo]['miembros']) < self::MAX_MIEMBROS) {
                $grupos[$grupo]['miembros'][] = (int) $fila['contact_id'];
            }
        }

        return array_values($grupos);
    }

    /**
     * Por fila, el id más alto de los contactos, grupos e identidades que no
     * han cambiado desde `desde`, borrados o no: lo que tenga un id menor o
     * igual ya existía entonces (los ids solo crecen).
     *
     * @return array<int, array{contactos: int, grupos: int, identidades: int}>
     */
    private static function previos(rcube_db $db, string $lista, int $desde): array
    {
        $salida = [];
        foreach (['contacts' => ['contactos', 'contact_id'], 'contactgroups' => ['grupos', 'contactgroup_id'], 'identities' => ['identidades', 'identity_id']] as $tabla => [$clave, $columna]) {
            $resultado = self::consulta(
                $db,
                "SELECT `user_id`, MAX(`{$columna}`) AS `maximo` FROM " . $db->table_name($tabla, true)
                . " WHERE `user_id` IN ({$lista}) AND " . self::segundos($db, '`changed`') . " < {$desde} GROUP BY `user_id`",
            );
            while ($fila = $db->fetch_assoc($resultado)) {
                $usuario = (int) $fila['user_id'];
                $salida[$usuario] ??= ['contactos' => 0, 'grupos' => 0, 'identidades' => 0];
                $salida[$usuario][$clave] = (int) $fila['maximo'];
            }
        }

        return $salida;
    }

    /** Hora de la base en segundos UTC: el mismo reloj con el que Roundcube escribe `changed`. */
    private static function ahora(rcube_db $db): int
    {
        $fila = $db->fetch_assoc(self::consulta($db, 'SELECT ' . self::segundos($db, $db->now()) . ' AS `ahora`'));

        return (int) ($fila['ahora'] ?? time());
    }

    /**
     * Una fecha de la base en segundos UTC, comparable con un número. En
     * SQLite strftime() devuelve texto, y sin el CAST cualquier texto es mayor
     * que cualquier número: el filtro no filtraría nada.
     */
    private static function segundos(rcube_db $db, string $expresion): string
    {
        $segundos = $db->unixtimestamp($expresion);

        return $db->db_provider === 'sqlite' ? "CAST({$segundos} AS INTEGER)" : $segundos;
    }

    /**
     * Condición «cambiado desde», o nada sin `desde`. El número va en la
     * consulta (es un entero validado): como parámetro, Roundcube lo citaría
     * como texto.
     */
    private static function cambiadoDesde(rcube_db $db, string $columna, ?int $desde): string
    {
        return $desde === null ? '' : ' AND ' . self::segundos($db, $columna) . ' >= ' . $desde;
    }

    /** @return mixed Resultado de la consulta; lanza si falla */
    private static function consulta(rcube_db $db, string $sql, ...$parametros)
    {
        $resultado = $db->query($sql, ...$parametros);
        if ($resultado === false) {
            throw new RuntimeException('no se ha podido leer la base de Roundcube: ' . ($db->is_error() ?: 'sin detalle'));
        }

        return $resultado;
    }

    /** «Responder a» y «CCO» de una identidad: [{nombre, correo}] con direcciones válidas. */
    private static function direcciones(string $valor): array
    {
        if (trim($valor) === '') {
            return [];
        }
        $salida = [];
        foreach (rcube_mime::decode_address_list(self::utf8($valor), null, false) as $direccion) {
            $correo = self::direccion($direccion['mailto'] ?? null);
            if ($correo === null || count($salida) >= self::MAX_ELEMENTOS) {
                continue;
            }
            $salida[] = ['nombre' => self::texto($direccion['name'] ?? null) ?? '', 'correo' => $correo];
        }

        return $salida;
    }

    /** Dirección o usuario válido (algo@algo), en minúsculas; null si no lo es. */
    private static function direccion($valor): ?string
    {
        if (!is_string($valor)) {
            return null;
        }
        $valor = mb_strtolower(trim($valor));
        $arroba = strrpos($valor, '@');
        if ($valor === '' || strlen($valor) > 320 || $arroba === false || $arroba === 0
            || $arroba === strlen($valor) - 1 || preg_match('/[\s\x00-\x1F\x7F#]/', $valor)) {
            return null;
        }

        return $valor;
    }

    /** Tipo de un correo, teléfono, dirección… ('home', 'work', 'mobile'…), en minúsculas y corto. */
    private static function tipo(string $tipo): string
    {
        $tipo = mb_strtolower(trim($tipo));

        return preg_match('/^[a-z0-9-]{1,20}$/', $tipo) ? $tipo : 'other';
    }

    /** Primer valor de un campo que rcube_vcard da como lista. */
    private static function primero($valor)
    {
        return is_array($valor) ? (reset($valor) ?: null) : $valor;
    }

    /** Texto en UTF-8 válido, sin caracteres de control, recortado; null si queda vacío. */
    private static function texto($valor, int $maximo = self::MAX_TEXTO, bool $multilinea = false): ?string
    {
        if (!is_string($valor) && !is_int($valor)) {
            return null;
        }
        $valor = self::utf8((string) $valor);
        $valor = $multilinea
            ? preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/u', '', str_replace("\r\n", "\n", $valor))
            : preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $valor);
        $valor = trim((string) $valor);
        if ($valor === '') {
            return null;
        }

        return mb_substr($valor, 0, $maximo);
    }

    private static function recortar(string $valor, int $maximo): string
    {
        return strlen($valor) > $maximo ? mb_strcut($valor, 0, $maximo, 'UTF-8') : $valor;
    }

    private static function utf8(string $valor): string
    {
        return mb_check_encoding($valor, 'UTF-8') ? $valor : mb_scrub($valor, 'UTF-8');
    }

    /** Fecha AAAA-MM-DD (o --MM-DD sin año) válida; null si no lo es. */
    private static function fecha($valor): ?string
    {
        if (!is_string($valor)) {
            return null;
        }
        $valor = trim($valor);
        if (preg_match('/^(\d{4})-?(\d{2})-?(\d{2})/', $valor, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            return sprintf('%04d-%02d-%02d', $m[1], $m[2], $m[3]);
        }
        if (preg_match('/^--(\d{2})-?(\d{2})$/', $valor, $m) && checkdate((int) $m[1], (int) $m[2], 2000)) {
            return sprintf('--%02d-%02d', $m[1], $m[2]);
        }

        return null;
    }

    /** Tipo de imagen por sus primeros bytes (PNG, JPEG o WebP); null si es otra cosa. */
    private static function tipoImagen(string $datos): ?string
    {
        if (strncmp($datos, "\xFF\xD8\xFF", 3) === 0) {
            return 'image/jpeg';
        }
        if (strncmp($datos, "\x89PNG\r\n\x1A\n", 8) === 0) {
            return 'image/png';
        }
        if (strlen($datos) >= 12 && substr($datos, 0, 4) === 'RIFF' && substr($datos, 8, 4) === 'WEBP') {
            return 'image/webp';
        }

        return null;
    }
}
