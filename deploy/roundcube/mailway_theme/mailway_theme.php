<?php

/**
 * Capa visual de Mailway sobre Elastic (Roundcube 1.7).
 *
 * Apariencia: añade dos hojas de estilo (iconos y tema), una clase en
 * <html>, el color de la barra del navegador, el icono de Mailway en la
 * pestaña y su logotipo (con el nombre del servicio en la pantalla de
 * acceso). No toca la autenticación, el contenido de los mensajes ni los
 * atajos, y la navegación solo la recoloca (los mismos botones de Roundcube
 * en otro sitio): si algo de esto fallara, el webmail seguiría funcionando
 * con el aspecto original de Elastic. Lo único que guarda es la marca de la
 * guía en las preferencias del buzón.
 *
 * Además:
 * - El esqueleto del correo (barra_superior y esqueleto.js): el carril solo
 *   con las aplicaciones, y arriba «Redactar», la búsqueda, los ajustes
 *   rápidos y la cuenta. Mueve lo que ya había (botones de Roundcube y la
 *   búsqueda de la lista), sin funciones nuevas.
 * - «Ofrecido por» y el logotipo de Nubimio, la empresa que da el servicio
 *   (no la marca del cliente, que se queda como está): bajo el formulario de
 *   acceso, al pie de la columna de carpetas y en «Acerca de». Solo en los
 *   webmail de los clientes y dentro de Bulwark: en la dirección general de
 *   la instancia (mailway_webmail_general, de mailway.php) todo el webmail
 *   ya es de Nubimio y sobra.
 * - La guía del correo (guia.js): un recorrido sobre la bandeja real que se
 *   muestra una vez a cada buzón. Al omitirla o terminarla se anota en sus
 *   preferencias de Roundcube (acción plugin.mailway_guia) y no vuelve a
 *   salir; «Ver la guía» (Configuración > Preferencias > Interfaz de usuario
 *   y «Acerca de») la repite sin anotar nada.
 * - «Usar Bulwark» cuando Roundcube se sirve dentro del correo web de Bulwark
 *   de un cliente (mailway_diseno_anterior, de mailway.php): las dos son
 *   opciones del mismo correo y el titular pasa de una a otra con un enlace
 *   discreto (pantalla de acceso, pie de las carpetas y Preferencias), sin
 *   avisos ni barras.
 */
class mailway_theme extends rcube_plugin
{
    /** Web de Nubimio, a la que lleva «Ofrecido por» (la misma que en Bulwark). */
    private const NUBIMIO_WEB = 'https://www.nubimio.com';

    /** Preferencia del usuario de Roundcube que anota la guía como vista. */
    private const PREF_GUIA = 'mailway_guia';

    /** Parámetro de la bandeja que repite la guía («Ver la guía»). */
    private const PARAM_REPASO = '_mwguia';

    /** El favicon de Elastic cuando nadie ha configurado otro. */
    private const FAVICON_ROUNDCUBE = '/images/favicon.ico';

    /** @var bool Si se ponen los iconos de Mailway (el operador no tiene los suyos). */
    private $iconos_propios = false;

    /** @var bool Si se pone el logotipo de Mailway (el operador no tiene el suyo). */
    private $logo_propio = false;

    /** @var bool Si Roundcube se sirve dentro del correo web de Bulwark de un cliente. */
    private $dentro_de_bulwark = false;

    /** @var bool Si se llega por la dirección general del webmail (sin «Ofrecido por»). */
    private $host_general = false;

    /** @var bool Si la pila de avisos ya va dentro del formulario de acceso. */
    private $avisos_en_formulario = false;

    /** Id de la pila de avisos en Elastic (includes/footer.html). */
    private const PILA_AVISOS = 'messagestack';

    /**
     * Ruta de la pasarela de Bulwark (deploy/bulwark/nginx) que olvida la
     * elección de Roundcube y abre Bulwark. Es de la raíz del dominio del
     * webmail, no de Roundcube: no depende de la ruta en la que se sirva.
     */
    private const RUTA_USAR_BULWARK = '/_mailway/usar-bulwark';

    /**
     * Avisos en español con la guía de estilo: de tú, sin exclamaciones, qué
     * ha pasado y qué hacer. Los de Roundcube dicen «nombre de usuario» donde
     * se pide la dirección de correo, tratan de usted o gritan
     * («¡Error de conexión (fallo al intentar alcanzar el servidor)!»). Solo
     * los que ve un titular en el uso normal.
     */
    private const AVISOS_ES = [
        // Acceso y sesión.
        'loginfailed' => 'La dirección de correo o la contraseña no son correctas.',
        'cookiesdisabled' => 'Tu navegador no acepta cookies. Actívalas para acceder.',
        'cookiesmismatch' => 'Las cookies del navegador no coinciden. Elimínalas y vuelve a acceder.',
        'sessionerror' => 'Tu sesión ha caducado. Vuelve a acceder.',
        'loggedout' => 'Se ha cerrado la sesión.',
        'noscriptwarning' => 'Este correo web necesita JavaScript. Actívalo en tu navegador.',
        // Errores generales.
        'errortitle' => 'Ha ocurrido un error.',
        'servererror' => 'Error del servidor. Inténtalo de nuevo.',
        'connerror' => 'No se ha podido conectar con el servidor. Comprueba tu conexión.',
        'internalerror' => 'Ha ocurrido un error interno. Inténtalo de nuevo.',
        'invalidrequest' => 'La petición no es válida y no se han guardado los datos.',
        'opnotpermitted' => 'Esta operación no está permitida.',
        // Redacción y contactos.
        'norecipientwarning' => 'Añade al menos un destinatario.',
        'nosenderwarning' => 'Indica la dirección de correo del remitente.',
        'noemailwarning' => 'Introduce una dirección de correo válida.',
        'nonamewarning' => 'Introduce un nombre.',
        'notuploadedwarning' => 'Aún se están subiendo adjuntos. Espera o cancela la subida.',
        'senttooquickly' => 'Espera $sec segundos antes de enviar este mensaje.',
    ];

    /**
     * Erratas de la traducción española de Roundcube 1.7. Se quitan de aquí
     * cuando su imagen las traiga corregidas (lo avisa la prueba).
     */
    private const ERRATAS_ES = [
        // Decía «incio», en la respuesta automática.
        'managesieve.vacation.start' => 'Fecha y hora de inicio de ausencia',
    ];

    public function init()
    {
        // Las reglas están escritas contra el marcado de Elastic; con otro
        // tema romperían más de lo que arreglan.
        if (rcmail::get_instance()->config->get('skin') !== 'elastic') {
            return;
        }

        $this->include_stylesheet('iconos.css');
        $this->include_stylesheet('mailway.css');
        // El editor HTML sigue el modo oscuro (ver editor.js).
        $this->include_script('editor.js');
        $this->add_hook('render_page', [$this, 'render_page']);

        $rcmail = rcmail::get_instance();
        // Sin el aviso de la carpeta vacía, que repite lo que dice la lista y
        // en el móvil tapaba la barra de arriba (ver avisos.js). El navegador
        // necesita el texto para reconocerlo.
        if ($rcmail->output instanceof rcmail_output_html) {
            $rcmail->output->add_label('nomessagesfound');
            $this->include_script('avisos.js');
            // En el teléfono, el menú lateral lleva primero las carpetas (ver
            // menu.js); «Carpetas» es el nombre de ese grupo para los lectores
            // de pantalla.
            $rcmail->output->add_label('folders');
            $this->include_script('menu.js');
            // La barra superior (barra_superior): búsqueda, ajustes rápidos
            // y cuenta.
            $this->include_script('esqueleto.js');
            // El correo web, instalable como aplicación (ver boton_instalar).
            $this->include_script('instalar.js');
        }
        // Avisos del acceso, dentro de la tarjeta (ver avisos_en_formulario).
        // En cualquier tarea: al cerrar la sesión, la pantalla de acceso sale
        // de una petición que empezó en el correo.
        $this->add_hook('template_object_loginform', [$this, 'avisos_en_formulario']);
        $this->add_hook('template_object_message', [$this, 'sin_pila_al_pie']);
        // Dentro del correo web de Bulwark de un cliente (mailway.php pone el
        // valor con la cabecera de su pasarela): con «Usar Bulwark».
        $this->dentro_de_bulwark = (bool) $rcmail->config->get('mailway_diseno_anterior', false);
        $this->host_general = !$this->dentro_de_bulwark && (bool) $rcmail->config->get('mailway_webmail_general', false);
        // El acceso único (la dirección general, por la misma pasarela): como
        // el webmail general y sin «Usar Bulwark», que lo decide el panel.
        if ((bool) $rcmail->config->get('mailway_acceso_unico', false)) {
            $this->dentro_de_bulwark = false;
            $this->host_general = true;
        }

        // Panel vacío propio (vacio.html) en lugar de la marca de agua de
        // Elastic, que muestra el logotipo de Roundcube aunque haya marca
        // blanca. Si el operador configuró otra página, se respeta.
        if ($rcmail->output instanceof rcmail_output_html
            && $rcmail->config->get('blankpage_url', '/watermark.html') === '/watermark.html'
        ) {
            $rcmail->output->set_env('blankpage', $this->urlbase . 'vacio.html');
        }

        // Icono de la pestaña: el de Nubimio (el mismo que el panel) y no el
        // de Roundcube, también en los dominios de marca blanca del webmail.
        // Va como valor por defecto de «favicon», que Roundcube solo usa si el
        // operador no ha puesto el suyo en skin_logo; si lo cambió en
        // «favicon», tampoco se toca.
        $this->iconos_propios = $this->sin_iconos_del_operador($rcmail);
        if ($this->iconos_propios) {
            $rcmail->config->set('favicon', $this->urlbase . 'favicon.ico');
        }

        // Logotipo: el de Nubimio en lugar del de Roundcube (acceso y menú),
        // también con marca blanca. Se añade a skin_logo con la clave
        // «elastic:*», que Roundcube solo consulta para el logotipo de
        // pantalla: no alcanza al favicon ni a la impresión, que piden un tipo
        // concreto. Va después de decidir los iconos porque esa decisión mira
        // skin_logo y debe ver solo lo que puso el operador. Un tipo «[dark]»
        // o «[small]» no hace falta: el círculo noche se lee igual en claro y en
        // oscuro y a cualquier tamaño.
        //
        // La fecha del fichero va a mano: Roundcube no la añade a las rutas
        // de skin_logo y, sin ella, un logotipo nuevo tardaría en verse.
        $this->logo_propio = $this->sin_logo_del_operador($rcmail);

        // En el acceso, el usuario es la dirección completa: la etiqueta lo
        // dice en lugar de «Nombre de usuario», que hace dudar a la gente. El
        // botón dice «Acceder», como el panel y «Mi buzón» (guía de estilo).
        // Solo en español: en otro idioma se quedan los textos de Roundcube.
        // Con el hook «unauthenticated», que llega antes de cada pantalla de
        // acceso, también la que sale al cerrar la sesión (una petición que
        // empieza en otra tarea).
        $espanol = $this->en_espanol($rcmail);
        if ($espanol && $this->logo_propio) {
            $this->add_hook('unauthenticated', [$this, 'textos_de_acceso']);
        }
        // Los avisos, con las mismas palabras que el formulario y «Mi buzón»,
        // de tú y sin exclamaciones. En cualquier tarea: el cierre
        // de sesión llega con la tarea «logout» y la sesión caducada, también
        // en las peticiones del correo.
        if ($espanol) {
            // Las erratas van aquí aunque managesieve cargue después sus
            // textos: los de un complemento no sustituyen a los que ya están.
            $rcmail->load_language(null, [], self::AVISOS_ES + self::ERRATAS_ES);
            // Roundcube pasa estas dos al navegador al preparar la página,
            // antes de cargar los complementos: se vuelven a pasar con el
            // texto nuevo. Las demás se piden después y ya salen con él.
            if ($rcmail->output instanceof rcmail_output_html) {
                $rcmail->output->add_label('servererror', 'connerror');
            }
        }
        // El enlace de soporte lleva a «Mi buzón» (mailway.php): se llama así
        // en lugar de «Obtener soporte», que promete algo que no es. Si el
        // operador lo apunta a otro sitio, se queda la etiqueta de Roundcube.
        $soporte = (string) $rcmail->config->get('support_url', '');
        if (str_ends_with($soporte, '/mi-buzon')) {
            $rcmail->load_language(null, [], ['support' => 'Mi buzón']);
        }
        if ($this->logo_propio) {
            $logo = $rcmail->config->get('skin_logo');
            $logo = is_array($logo) ? $logo : [];
            $fecha = @filemtime($this->home . '/logo.svg');
            $logo['elastic:*'] = $this->urlbase . 'logo.svg' . ($fecha ? '?s=' . $fecha : '');
            $rcmail->config->set('skin_logo', $logo);
        }

        // La guía, en el webmail general y dentro de Bulwark por igual.
        // «ready» llega con el usuario ya autenticado y la petición
        // comprobada; «startup» llegaría antes, también sin sesión.
        $this->add_hook('ready', [$this, 'ready']);
        $this->add_hook('preferences_list', [$this, 'preferences_list']);
        $this->register_action('plugin.mailway_guia', [$this, 'guia_vista']);
    }

    /**
     * Carga la guía en la bandeja si toca: la primera vez que el buzón la ve
     * o cuando la pide con «Ver la guía» (parámetro _mwguia=1).
     *
     * Solo en la vista de la lista (tarea mail sin acción) y en la página
     * completa: no en los marcos, en la ventana aparte ni al redactar. Los
     * scripts y la hoja de estilos de la guía solo se añaden entonces; quien
     * ya la ha visto no descarga nada.
     */
    public function ready($args)
    {
        $rcmail = rcmail::get_instance();
        $salida = $rcmail->output;
        if (!$salida instanceof rcmail_output_html
            || ($args['task'] ?? '') !== 'mail'
            || !in_array((string) ($args['action'] ?? ''), ['', 'index'], true)
            || empty($rcmail->user->ID)
            || !empty($_REQUEST['_framed'])
            || !empty($_REQUEST['_extwin'])
        ) {
            return $args;
        }

        $repaso = rcube_utils::get_input_string(self::PARAM_REPASO, rcube_utils::INPUT_GET) === '1';
        if (!$repaso && !empty($rcmail->config->get(self::PREF_GUIA))) {
            return $args;
        }

        // Lo que la guía nombra depende de los complementos activos: sin ellos
        // no se habla de su sección ni se señala su botón.
        $activos = (array) $rcmail->plugins->active_plugins;
        $salida->set_env('mailway_guia', [
            'repaso' => $repaso,
            'spam' => in_array('markasjunk', $activos, true),
            'ausencia' => in_array('managesieve', $activos, true) && (int) $rcmail->config->get('managesieve_vacation', 0) > 0,
            'contrasena' => in_array('password', $activos, true),
            // La firma «Ofrecido por» de su portada, como en el resto de la página.
            'ofrecido' => !$this->host_general,
        ]);
        $this->include_stylesheet('guia.css');
        $this->include_script('guia.js');

        return $args;
    }

    /**
     * Anota la guía como vista (al pulsar «Omitir» o «Finalizar», o con Esc).
     *
     * Solo por POST y con el token de la sesión en la cabecera
     * X-Roundcube-Request, como la manda rcmail.http_post. check_request() de
     * Roundcube da por buena una petición POST sin cuerpo, así que aquí se
     * exige la cabecera siempre: un formulario de otro sitio no puede
     * ponerla. Sin sesión, Roundcube ya contesta «session_error» antes de
     * llegar aquí.
     */
    public function guia_vista()
    {
        $rcmail = rcmail::get_instance();
        $esperado = (string) $rcmail->get_request_token();
        $recibido = (string) rcube_utils::request_header('X-Roundcube-Request');
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST'
            || empty($rcmail->user->ID)
            || $esperado === ''
            || !hash_equals($esperado, $recibido)
        ) {
            http_response_code(403);
            exit('Invalid Request');
        }

        $rcmail->user->save_prefs([self::PREF_GUIA => 1]);
        $rcmail->output->send();
    }

    /**
     * Configuración > Preferencias > Interfaz de usuario: «Ver la guía» y,
     * dentro de Bulwark, «Usar Bulwark».
     *
     * «Ver la guía» es un enlace a la bandeja con _mwguia=1 que se abre en la
     * página completa (las preferencias van en un marco): allí se repite la
     * guía.
     */
    public function preferences_list($args)
    {
        if (($args['section'] ?? '') !== 'general') {
            return $args;
        }

        $args['blocks']['mailway_guia'] = [
            'name' => rcube::Q('Guía'),
            'options' => [
                'mailway_guia' => [
                    'title' => rcube::Q('Lo esencial de tu correo, paso a paso'),
                    'content' => $this->enlace_guia(),
                ],
            ],
        ];

        if ($this->dentro_de_bulwark) {
            $args['blocks']['mailway_bulwark'] = [
                'name' => rcube::Q('Correo web'),
                'options' => [
                    'mailway_bulwark' => [
                        'title' => rcube::Q('Tu correo en Bulwark'),
                        'content' => $this->enlace_bulwark('btn btn-secondary mw-usar-bulwark-boton'),
                    ],
                ],
            ];
        }

        return $args;
    }

    /**
     * «Usar Bulwark»: a la pasarela, en la página completa (target _top: las
     * preferencias van en un marco), que olvida la elección de Roundcube y
     * abre Bulwark en la misma pestaña.
     */
    private function enlace_bulwark(string $clase): string
    {
        return html::a(['href' => self::RUTA_USAR_BULWARK, 'target' => '_top', 'class' => $clase], rcube::Q('Usar Bulwark'));
    }

    /** Botón «Ver la guía»: la bandeja con la guía, en la página completa. */
    private function enlace_guia(): string
    {
        $url = rcmail::get_instance()->url(['_task' => 'mail', self::PARAM_REPASO => 1]);

        return html::a(
            ['href' => $url, 'target' => '_top', 'class' => 'btn btn-secondary mw-ver-guia'],
            rcube::Q('Ver la guía')
        );
    }

    /**
     * Marca el documento y ajusta el color del navegador.
     *
     * La clase «mailway» en <html> da a todas las reglas del tema la misma
     * especificidad que las de Elastic para el modo oscuro (html.dark-mode),
     * así que una sola regla con variables sirve para los dos modos sin
     * recurrir a !important. Se pone en el servidor, no con JavaScript, para
     * que no haya un parpadeo con el aspecto original al cargar.
     */
    public function render_page($args)
    {
        $html = $this->con_clase_html($args['content'], 'mailway');

        // Elastic declara un gris fijo (#f4f4f4). La barra del navegador del
        // móvil se tiñe con lo que tiene debajo: en el acceso con la portada,
        // su franja noche; sin ella, el papel; dentro del correo, la barra
        // superior. En claro y en oscuro (mailway.css).
        $acceso = ($args['template'] ?? '') === 'login';
        if ($acceso && $this->logo_propio) {
            [$claro, $oscuro] = ['#131928', '#1b2234'];
        } elseif ($acceso) {
            [$claro, $oscuro] = ['#f4f4f7', '#131928'];
        } else {
            [$claro, $oscuro] = ['#ffffff', '#1b2234'];
        }
        $html = preg_replace(
            '/<meta name="theme-color"[^>]*>/i',
            '<meta name="theme-color" content="' . $claro . '" media="(prefers-color-scheme: light)">'
                . '<meta name="theme-color" content="' . $oscuro . '" media="(prefers-color-scheme: dark)">',
            $html,
            1
        );

        // Junto al .ico, la versión vectorial (nítida en cualquier tamaño, la
        // que prefieren los navegadores actuales) y el icono para la pantalla
        // de inicio de iOS. Elastic no declara ninguno de los dos. Rutas
        // relativas: Roundcube las pasa luego por static.php y les añade la
        // fecha del fichero para invalidar la caché.
        if ($this->iconos_propios) {
            $iconos = "\n" . '<link rel="icon" type="image/svg+xml" href="' . $this->urlbase . 'favicon.svg">'
                . "\n" . '<link rel="apple-touch-icon" href="' . $this->urlbase . 'apple-touch-icon.png">'
                // La ficha de aplicación, para instalar el correo web en el
                // móvil o en el ordenador. Acaba en .json porque static.php no
                // sirve la extensión .webmanifest. Lleva los iconos de Nubimio:
                // con los del operador no se declara.
                . "\n" . '<link rel="manifest" href="' . $this->urlbase . 'aplicacion.json">';
            $html = preg_replace('/<link[^>]*rel="apple-touch-icon"[^>]*>\s*/i', '', $html);
            $con_icono = preg_replace('/(<link[^>]*rel="shortcut icon"[^>]*>)/i', '$1' . $iconos, $html, 1, $hechos);
            if ($hechos) {
                $html = $con_icono;
            } else {
                $html = preg_replace('/<\/head>/i', $iconos . "\n</head>", $html, 1);
            }
        }

        if ($acceso && $this->logo_propio) {
            $html = $this->marca_en_acceso($html, rcmail::get_instance());
        }

        // Nubimio: con marca blanca o sin ella, porque es quien da el
        // servicio, no una marca más del cliente. En la dirección general
        // solo queda «Ver la guía» en «Acerca de» (ofrecido_por está vacío).
        $plantilla = (string) ($args['template'] ?? '');
        if ($acceso) {
            $html = $this->nubimio_en_acceso($html);
        } elseif ($plantilla === 'mail' && empty($_REQUEST['_framed']) && empty($_REQUEST['_extwin'])) {
            // La bandeja en la página completa: en un marco o en la ventana
            // aparte, la columna de carpetas no es la del titular.
            $html = $this->nubimio_en_carpetas($html);
        } elseif ($plantilla === 'about') {
            $html = $this->nubimio_en_acerca($html);
        }
        // Al pie del menú lateral, que en el teléfono es un cajón (mailway.css
        // solo lo muestra ahí): en cualquier página con el menú.
        if (!$acceso && empty($_REQUEST['_framed'])) {
            $html = $this->nubimio_en_menu($html);
            $html = $this->cuenta_en_menu($html);
            $html = $this->instalar_en_menu($html);
            // La barra superior, en la página completa (en la ventana aparte
            // Elastic no muestra el carril y no hace falta).
            if (empty($_REQUEST['_extwin'])) {
                $html = $this->barra_superior($html);
            }
        }

        $args['content'] = $html;

        return $args;
    }

    /**
     * Añade una clase a <html> (si no la tiene ya). Va en el servidor, no
     * con JavaScript, para que no haya un parpadeo al cargar.
     */
    private function con_clase_html(string $html, string $nueva): string
    {
        $resultado = preg_replace_callback('/<html\b([^>]*)>/i', static function (array $m) use ($nueva): string {
            $atributos = $m[1];
            if (preg_match('/\bclass\s*=\s*(["\'])([^"\']*)\1/i', $atributos, $clase)) {
                if (preg_match('/(^|\s)' . preg_quote($nueva, '/') . '(\s|$)/', $clase[2])) {
                    return $m[0];
                }
                $atributos = str_replace($clase[0], 'class=' . $clase[1] . trim($clase[2] . ' ' . $nueva) . $clase[1], $atributos);
            } else {
                $atributos .= ' class="' . $nueva . '"';
            }

            return '<html' . $atributos . '>';
        }, $html, 1);

        return is_string($resultado) ? $resultado : $html;
    }

    /**
     * Barra superior del correo (el esqueleto de docs/EXPLORACION-CORREO.md):
     * cada menú con un solo trabajo y siempre en el mismo sitio.
     *
     * - «Redactar» sale del carril (que queda para las aplicaciones: Correo,
     *   Contactos y las que añadan otros complementos) y va al principio de
     *   la barra, a la altura de la columna de carpetas. Se mueve el botón
     *   de Roundcube tal cual (mismo id, misma orden y el data-fab del que
     *   Elastic copia el botón flotante del móvil), no una copia.
     * - El hueco de la búsqueda: esqueleto.js sube allí la de la lista.
     * - Ajustes rápidos (engranaje): el modo oscuro y «Ver todos los
     *   ajustes». Densidad y panel de lectura no: Elastic solo tiene una
     *   disposición (widescreen) y Roundcube no tiene densidad.
     * - Cuenta (avatar): foto o iniciales, nombre y dirección, «Acerca de» y
     *   «Cerrar sesión».
     *
     * Configuración, el modo oscuro, «Acerca de» y «Cerrar sesión» siguen en
     * el carril (mailway.css los oculta allí en la tableta y el escritorio):
     * Elastic engancha a ellos el modo oscuro y la barra usa sus órdenes, y
     * en el teléfono forman el final del cajón. La cabecera de la columna de
     * carpetas, que llevaba la dirección del titular, dice «Carpetas»: la
     * cuenta ya está en el avatar.
     *
     * Sin sesión o con un marcado que no es el esperado, la página se queda
     * como estaba (con «Redactar» en el carril).
     */
    private function barra_superior(string $html): string
    {
        $rcmail = rcmail::get_instance();
        if (empty($rcmail->user->ID)
            || substr_count($html, '<div id="layout">') !== 1
            || !str_contains($html, '<div id="layout-menu"')
        ) {
            return $html;
        }

        $redactar = '';
        $sin_redactar = preg_replace_callback(
            '/(<div id="taskmenu"[^>]*>\s*)<span class="action-buttons">((?:\s*<a\b[^>]*>.*?<\/a>)+)\s*<\/span>/s',
            static function (array $m) use (&$redactar): string {
                $redactar = trim($m[2]);

                return $m[1];
            },
            $html,
            1
        );
        if (is_string($sin_redactar)) {
            $html = $sin_redactar;
        }

        [$nombre, $correo] = $this->titular($rcmail);
        $barra = '<header id="mw-barra">'
            . '<div class="mw-barra-inicio">' . $redactar . '</div>'
            . '<div class="mw-barra-busqueda" data-filtros="Filtros"></div>'
            . '<div class="mw-barra-fin">' . $this->ajustes_rapidos($rcmail) . $this->menu_cuenta($rcmail, $nombre, $correo) . '</div>'
            . '</header>';
        $html = $this->insertar_tras('/<div id="layout">/', $html, "\n" . $barra);

        // «Carpetas» en lugar de la dirección (Elastic no usa la clase
        // «username» para nada más).
        $carpetas = preg_replace(
            '/(<div id="layout-sidebar"[^>]*>\s*<div class="header">(?:(?!<\/div>).)*?)<span class="header-title username">[^<]*<\/span>/s',
            '$1<span class="header-title mw-titulo-carpetas">' . rcube::Q($rcmail->gettext('folders')) . '</span>',
            $html,
            1
        );
        if (is_string($carpetas)) {
            $html = $carpetas;
        }

        return $this->con_clase_html($html, 'mw-con-barra');
    }

    /** Engranaje de la barra: modo oscuro y «Ver todos los ajustes». */
    private function ajustes_rapidos(rcmail $rcmail): string
    {
        $titulo = 'Ajustes rápidos';

        return '<div class="mw-desplegable" id="mw-ajustes">'
            . '<button type="button" class="mw-barra-boton mw-boton-ajustes" aria-expanded="false" aria-controls="mw-panel-ajustes" title="' . rcube::Q($titulo) . '">'
            . '<span class="mw-oculto">' . rcube::Q($titulo) . '</span></button>'
            . '<div class="mw-panel" id="mw-panel-ajustes" role="group" aria-labelledby="mw-titulo-ajustes" hidden>'
            . '<div class="mw-panel-cabecera">'
            . '<h2 class="mw-panel-titulo" id="mw-titulo-ajustes">' . rcube::Q($titulo) . '</h2>'
            . '<button type="button" class="mw-panel-cerrar" title="' . rcube::Q($rcmail->gettext('close')) . '">'
            . '<span class="mw-oculto">' . rcube::Q($rcmail->gettext('close')) . '</span></button>'
            . '</div>'
            . '<a class="mw-panel-boton mw-todos-ajustes" href="' . rcube::Q($rcmail->url(['_task' => 'settings'])) . '">'
            . rcube::Q('Ver todos los ajustes') . '</a>'
            . $this->boton_instalar('mw-panel-boton')
            // Solo si Elastic tiene el modo oscuro (esqueleto.js la muestra).
            . '<div class="mw-panel-seccion mw-seccion-tema" hidden>'
            . '<h3 class="mw-panel-subtitulo">' . rcube::Q('Tema') . '</h3>'
            . '<button type="button" role="switch" aria-checked="false" class="mw-interruptor mw-modo-oscuro">'
            . '<span class="mw-interruptor-texto">' . rcube::Q($rcmail->gettext('darkmode')) . '</span>'
            . '<span class="mw-interruptor-pista" aria-hidden="true"></span></button>'
            . '</div>'
            . '</div></div>';
    }

    /**
     * Avatar de la barra y su menú: la foto del panel (las variables de
     * mailway_perfil, como en la cabecera de las carpetas antes) o las
     * iniciales, el nombre de la identidad principal y la dirección, y
     * «Acerca de» y «Cerrar sesión», que esqueleto.js hace funcionar como
     * los del carril.
     */
    private function menu_cuenta(rcmail $rcmail, string $nombre, string $correo): string
    {
        $iniciales = rcube::Q($this->iniciales($nombre, $correo));
        $avatar = static fn (string $clase): string => '<span class="mw-avatar' . $clase . '" aria-hidden="true">'
            . '<span class="mw-iniciales">' . $iniciales . '</span></span>';
        $titulo = 'Tu cuenta';
        $ficha = ($nombre !== '' ? '<span class="mw-ficha-nombre">' . rcube::Q($nombre) . '</span>' : '')
            . ($correo !== '' ? '<span class="mw-ficha-correo">' . rcube::Q($correo) . '</span>' : '');

        return '<div class="mw-desplegable" id="mw-cuenta">'
            . '<button type="button" class="mw-barra-boton mw-boton-cuenta" aria-expanded="false" aria-controls="mw-panel-cuenta" title="' . rcube::Q($titulo) . '">'
            . $avatar('') . '<span class="mw-oculto">' . rcube::Q($titulo) . '</span></button>'
            . '<div class="mw-panel" id="mw-panel-cuenta" role="group" aria-label="' . rcube::Q($titulo) . '" hidden>'
            . '<div class="mw-ficha">' . $avatar(' mw-avatar-grande') . $ficha . '</div>'
            . $this->otras_cuentas($rcmail)
            . '<div class="mw-panel-lista">'
            . '<button type="button" class="mw-panel-opcion mw-opcion-acerca">' . rcube::Q($rcmail->gettext('about')) . '</button>'
            . '<button type="button" class="mw-panel-opcion mw-opcion-salir">' . rcube::Q($rcmail->gettext('logout')) . '</button>'
            . '</div>'
            . '</div></div>';
    }

    /**
     * Los demás buzones de este navegador (mailway_multicuenta): cambiar a
     * uno, quitarlo de la lista y añadir otro. Formularios y <details>, sin
     * JavaScript: cada acción es un POST con el token de la sesión. Va en el
     * menú del avatar y, en el teléfono, en el cajón.
     */
    private function otras_cuentas(rcmail $rcmail): string
    {
        if (!class_exists('mailway_multicuenta', false)) {
            return '';
        }
        $abrir = static fn (string $clase, string $hacer, string $cuenta = ''): string => '<form method="post" class="' . $clase . '" action="'
            . rcube::Q($rcmail->url(['_task' => 'login', '_action' => mailway_multicuenta::ACCION])) . '">'
            . '<input type="hidden" name="_token" value="' . rcube::Q($rcmail->get_request_token()) . '">'
            . '<input type="hidden" name="_hacer" value="' . $hacer . '">'
            . ($cuenta !== '' ? '<input type="hidden" name="_cuenta" value="' . rcube::Q($cuenta) . '">' : '');

        $otras = mailway_multicuenta::otras();
        $html = '';
        foreach ($otras as $cuenta) {
            $visible = (string) rcube_utils::idn_to_utf8($cuenta);
            $html .= '<div class="mw-otra-cuenta">'
                . $abrir('mw-otra-cambiar', 'cambiar', $cuenta)
                . '<button type="submit" class="mw-otra-boton" title="' . rcube::Q('Cambiar a ' . $visible) . '">'
                . '<span class="mw-otra-inicial" aria-hidden="true">' . rcube::Q($this->iniciales('', $visible)) . '</span>'
                . '<span class="mw-otra-correo">' . rcube::Q($visible) . '</span></button></form>'
                . $abrir('mw-otra-quitar', 'quitar', $cuenta)
                . '<button type="submit" class="mw-otra-x" title="' . rcube::Q('Quitar ' . $visible) . '" aria-label="' . rcube::Q('Quitar ' . $visible) . '"></button></form>'
                . '</div>';
        }
        if (count($otras) + 1 < mailway_multicuenta::TOPE) {
            $html .= '<details class="mw-anadir-cuenta"><summary>' . rcube::Q('Añadir otra cuenta') . '</summary>'
                . $abrir('mw-anadir-formulario', 'anadir')
                . '<label><span>' . rcube::Q('Dirección de correo') . '</span>'
                . '<input type="email" name="_cuenta" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="320" required></label>'
                . '<label><span>' . rcube::Q('Contraseña') . '</span>'
                . '<input type="password" name="_clave" autocomplete="off" maxlength="1024" required></label>'
                . '<button type="submit" class="btn btn-primary">' . rcube::Q('Añadir cuenta') . '</button></form></details>';
        }

        return '<div class="mw-otras-cuentas">' . $html . '</div>';
    }

    /**
     * Iniciales del avatar, como las del panel: la primera letra de las dos
     * primeras palabras del nombre o, sin nombre, de la parte de la
     * dirección antes de la arroba («ana.garcia» da «AG»; «ana», «AN»).
     */
    private function iniciales(string $nombre, string $correo): string
    {
        $base = $nombre !== '' ? $nombre : (str_contains($correo, '@') ? strstr($correo, '@', true) : $correo);
        $palabras = preg_split('/[\s._+-]+/u', (string) $base, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $palabras = array_values(array_filter(
            array_map(static fn (string $p): string => (string) preg_replace('/[^\p{L}\p{N}]/u', '', $p), $palabras),
            static fn (string $p): bool => $p !== ''
        ));
        if (!$palabras) {
            return '';
        }
        $letras = count($palabras) > 1
            ? mb_substr($palabras[0], 0, 1) . mb_substr($palabras[1], 0, 1)
            : mb_substr($palabras[0], 0, 2);

        return mb_strtoupper($letras);
    }

    /**
     * Nombre y dirección del titular: los de su identidad principal (el
     * nombre sigue al nombre visible del panel). Sin nombre, o si el nombre
     * es la propia dirección, el nombre va vacío.
     *
     * @return array{0: string, 1: string}
     */
    private function titular(rcmail $rcmail): array
    {
        $identidad = $rcmail->user->get_identity();
        $correo = trim((string) ($identidad['email'] ?? ''));
        if ($correo === '') {
            $correo = trim((string) $rcmail->get_user_email());
        }
        $correo = $correo !== '' ? (string) rcube_utils::idn_to_utf8($correo) : '';
        $nombre = trim((string) ($identidad['name'] ?? ''));
        if (strcasecmp($nombre, $correo) === 0) {
            $nombre = '';
        }

        return [$nombre, $correo];
    }

    /**
     * Portada de la pantalla de acceso: panel de marca a la izquierda (la
     * palabra «nubimio_» y el nombre del servicio sobre la noche de la marca)
     * y la tarjeta a la derecha; en el móvil, el panel queda como franja de
     * cabecera. Solo con el logotipo de la instancia: un operador con marca
     * propia conserva el acceso sencillo con su logotipo.
     *
     * El nombre (product_name, de MAILWAY_BRAND) sale escapado; si es el de
     * la propia marca («Nubimio»), no se repite bajo la palabra. Al estar en
     * el panel, se quita del pie, que si no diría «<nombre> • Obtener
     * soporte» bajo la tarjeta.
     */
    private function marca_en_acceso(string $html, rcmail $rcmail): string
    {
        $nombre = html::quote(trim((string) $rcmail->config->get('product_name', '')) ?: 'Webmail');
        // La palabra de la marca en línea (sigue al color del texto: blanco
        // sobre la noche) y, si no es el mismo nombre, el del servicio.
        $firma = strcasecmp(html_entity_decode($nombre), 'Nubimio') === 0 ? '' : '<span>' . $nombre . '</span>';

        // Solo marca y diseño, sin textos añadidos: el logotipo y el nombre
        // centrados y, debajo, una bandeja de entrada dibujada (avatares y
        // barras, nada legible) que dice «correo» sin palabras.
        $fila = static function (string $clase): string {
            return '<div class="mw-fila ' . $clase . '"><i class="mw-avatar"></i>'
                . '<span class="mw-lineas"><b></b><b></b></span><i class="mw-hora"></i></div>';
        };
        $bandeja = '<div class="mw-escena">'
            . '<div class="mw-tarjeta mw-tarjeta-fondo"></div>'
            . '<div class="mw-tarjeta">'
            . '<div class="mw-tarjeta-barra"><i></i><i></i><i></i><span></span></div>'
            . $fila('mw-no-leido mw-a1') . $fila('mw-no-leido mw-a2') . $fila('mw-a3') . $fila('mw-a4')
            . '</div>'
            . '<div class="mw-chip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4.5 7.5 6.3 4.7a2 2 0 0 0 2.4 0l6.3-4.7"/></svg></div>'
            . '</div>';
        $portada = "\n" . '<aside id="mailway-portada" aria-hidden="true"><div class="mw-portada-centro">'
            . '<div class="mw-portada-marca">' . $this->nubimio_svg('mw-portada-logo') . $firma . '</div>'
            . $bandeja
            . '</div></aside>';

        // La portada abre el contenedor de la página; la clase en <body>
        // activa la disposición en dos columnas y oculta el logotipo suelto.
        $html = preg_replace('/<div id="layout">/', '<div id="layout">' . $portada, $html, 1, $hechos);
        if (!$hechos) {
            return $html;
        }
        $html = preg_replace('/<body class="task-login/', '<body class="mailway-portada task-login', $html, 1);


        $html = preg_replace(
            '/(<div id="login-footer"[^>]*>\s*)' . preg_quote($nombre, '/') . '\s*(?:&nbsp;&bull;&nbsp;\s*)?/',
            '$1',
            $html,
            1
        );
        // Sin enlace de soporte (no hay URL del panel), el pie se queda
        // vacío: se marca para que su margen no deje un hueco en la tarjeta.
        // No se quita, porque otros complementos pueden escribir en él desde
        // JavaScript (contenedor «loginfooter»).
        $html = preg_replace(
            '/<div id="login-footer"([^>]*)>\s*<\/div>/',
            '<div id="login-footer"$1 class="mailway-vacio"></div>',
            $html,
            1
        );

        return $html;
    }

    /**
     * Logotipo de Nubimio («nubimio_») en línea, para que siga al color del
     * texto: las letras en su tinta (#131928) o, en oscuro, en su claro
     * (#f4f4f7), y el guion en su cian (mailway.css). El vector es el de su
     * web y vive en nubimio.svg; si no se puede leer, queda el nombre.
     */
    private function nubimio_svg(string $clase = 'mw-nubimio'): string
    {
        static $fichero = null;
        $fichero ??= trim((string) @file_get_contents($this->home . '/nubimio.svg'));

        return str_starts_with($fichero, '<svg ')
            ? '<svg class="' . $clase . '" role="img" aria-label="Nubimio" focusable="false" ' . substr($fichero, 5)
            : '<span class="mw-nubimio-texto">Nubimio</span>';
    }

    /**
     * «Ofrecido por nubimio_»: enlace a su web, en otra pestaña. Vacío en la
     * dirección general del webmail, que ya es de Nubimio.
     */
    private function ofrecido_por(): string
    {
        if ($this->host_general) {
            return '';
        }

        return '<a class="mw-ofrecido" href="' . self::NUBIMIO_WEB . '" target="_blank" rel="noopener noreferrer">'
            . '<span>Ofrecido por</span>' . $this->nubimio_svg() . '</a>';
    }

    /** Hook unauthenticated: «Dirección de correo» y «Acceder» (ver init). */
    public function textos_de_acceso(array $args): array
    {
        rcmail::get_instance()->load_language(null, [], ['username' => 'Dirección de correo', 'login' => 'Acceder']);

        return $args;
    }

    /**
     * En el acceso, la pila de avisos (#messagestack, que Elastic pone al
     * final de la página) va dentro de la tarjeta, justo encima de
     * «Acceder»: el error se lee junto a los campos que hay que corregir y
     * no tapa nada, tampoco con el teclado del móvil abierto. Va en el
     * servidor para que no salte al cargar; Roundcube la encuentra por su id
     * (acceso.js hace que el aviso no se cierre solo). Si el marcado no es el
     * esperado, se queda donde estaba.
     *
     * Hook template_object_loginform: el formulario se pinta antes que el pie
     * de la página, donde sin_pila_al_pie quita la pila original.
     */
    public function avisos_en_formulario(array $args): array
    {
        $contenido = (string) ($args['content'] ?? '');
        $botones = '<p class="formbuttons">';
        if (substr_count($contenido, $botones) === 1 && !str_contains($contenido, 'id="' . self::PILA_AVISOS . '"')) {
            $args['content'] = str_replace($botones, '<div id="' . self::PILA_AVISOS . '"></div>' . $botones, $contenido);
            $this->avisos_en_formulario = true;
            $this->include_script('acceso.js');
        }

        return $args;
    }

    /**
     * Hook template_object_message: sin la pila del pie cuando ya va en el
     * formulario de acceso (dos elementos con el mismo id). Roundcube ya la ha
     * registrado por su id, que es el de la del formulario.
     */
    public function sin_pila_al_pie(array $args): array
    {
        if ($this->avisos_en_formulario && ($args['id'] ?? '') === self::PILA_AVISOS) {
            $args['content'] = '';
        }

        return $args;
    }

    /**
     * Bajo la tarjeta del formulario de acceso. Dentro de Bulwark, encima,
     * «Usar Bulwark» (quien llega aquí puede no haber accedido aún).
     */
    private function nubimio_en_acceso(string $html): string
    {
        if ($this->usar_bulwark() . $this->ofrecido_por() === '') {
            return $html;
        }

        return $this->insertar_tras('/<form\b[^>]*\bid="login-form".*?<\/form>/s', $html,
            "\n" . '<div id="mailway-ofrecido-acceso">' . $this->usar_bulwark() . $this->ofrecido_por() . '</div>');
    }

    /**
     * Enlace discreto a Bulwark, con un icono de cambio, para la pantalla de
     * acceso y el pie de las carpetas. Vacío fuera de Bulwark.
     */
    private function usar_bulwark(): string
    {
        if (!$this->dentro_de_bulwark) {
            return '';
        }
        $icono = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"'
            . ' stroke-linejoin="round" aria-hidden="true" focusable="false">'
            . '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/></svg>';

        return '<a class="mw-usar-bulwark" href="' . self::RUTA_USAR_BULWARK . '" target="_top">'
            . $icono . '<span>Usar Bulwark</span></a>';
    }

    /**
     * Al pie de la columna de carpetas, en el pie de Elastic (donde va la
     * cuota), así que queda siempre abajo y la lista se acorta lo que ocupa.
     * En el teléfono sale al abrir las carpetas. La guía copia de aquí el
     * logotipo para su presentación. Dentro de Bulwark, encima, «Usar
     * Bulwark».
     */
    private function nubimio_en_carpetas(string $html): string
    {
        $bulwark = $this->usar_bulwark();
        $ofrecido = $this->ofrecido_por();
        if ($bulwark . $ofrecido === '') {
            return $html;
        }

        return $this->insertar_tras('/<div id="layout-sidebar"[^>]*>.*?<div class="footer small">/s', $html,
            ($bulwark !== '' ? "\n" . '<div id="mailway-bulwark">' . $bulwark . '</div>' : '')
            . ($ofrecido !== '' ? "\n" . '<div id="mailway-ofrecido">' . $ofrecido . '</div>' : ''));
    }

    /**
     * Al pie del menú lateral (#layout-menu), detrás de la lista de tareas
     * (#taskmenu). En el teléfono el menú es un cajón y las carpetas, con su
     * pie, quedan detrás de otro botón: así «Ofrecido por» se ve al abrir el
     * menú. En la tableta y el escritorio no se muestra (ya está al pie de
     * las carpetas). #taskmenu solo lleva enlaces y spans: si un complemento
     * le añadiera un bloque, no se encuentra su cierre y no se inserta nada.
     */
    private function nubimio_en_menu(string $html): string
    {
        if ($this->ofrecido_por() === '') {
            return $html;
        }

        return $this->insertar_tras('/<div id="taskmenu"[^>]*>(?:(?!<div\b).)*?<\/div>/s', $html,
            "\n" . '<div id="mailway-ofrecido-menu">' . $this->ofrecido_por() . '</div>');
    }

    /**
     * «Instalar como aplicación», oculto hasta que el navegador avisa de que
     * se puede (instalar.js).
     */
    private function boton_instalar(string $clase): string
    {
        return '<button type="button" class="mw-instalar ' . $clase . '" hidden>'
            . rcube::Q('Instalar como aplicación') . '</button>';
    }

    /**
     * El mismo botón en el menú lateral, que en el teléfono es un cajón y es
     * donde la barra superior no se ve (mailway.css solo lo muestra ahí).
     */
    private function instalar_en_menu(string $html): string
    {
        if (!$this->iconos_propios) {
            return $html;
        }

        return $this->insertar_tras('/<div id="taskmenu"[^>]*>(?:(?!<div\b).)*?<\/div>/s', $html,
            "\n" . '<div id="mailway-instalar-menu">' . $this->boton_instalar('btn btn-secondary') . '</div>');
    }

    /**
     * En la cabecera del menú lateral, junto al logotipo: el nombre del
     * titular (el de su identidad principal, que sigue al nombre visible del
     * panel) y, debajo, su dirección. Sin nombre, solo la dirección. Solo se
     * ve en el teléfono (mailway.css), donde el menú es un cajón con sitio
     * para ello; en el carril de la tableta y el escritorio no cabe.
     */
    private function cuenta_en_menu(string $html): string
    {
        $rcmail = rcmail::get_instance();
        if (empty($rcmail->user->ID)) {
            return $html;
        }
        [$nombre, $correo] = $this->titular($rcmail);
        if ($nombre === '') {
            [$nombre, $correo] = [$correo, ''];
        }
        if ($nombre === '') {
            return $html;
        }
        $bloque = '<span id="mailway-cuenta-menu"><span class="mw-cuenta-nombre">' . rcube::Q($nombre) . '</span>'
            . ($correo !== '' ? '<span class="mw-cuenta-correo">' . rcube::Q($correo) . '</span>' : '') . '</span>';

        $html = $this->insertar_tras('/<div id="layout-menu"[^>]*>.*?<div class="popover-header">\s*<img\b[^>]*>/s', $html, $bloque);

        return $this->insertar_tras('/<div id="layout-menu"[^>]*>.*?<div class="popover-header">.*?<\/div>/s', $html, $this->otras_cuentas($rcmail));
    }

    /**
     * Al principio de «Acerca de»: «Ofrecido por nubimio_» y «Ver la guía».
     * Es un marco dentro de un diálogo: el botón abre la bandeja en la página
     * completa.
     */
    private function nubimio_en_acerca(string $html): string
    {
        $bloque = '<div id="mailway-acerca">' . $this->ofrecido_por() . $this->enlace_guia() . '</div>';

        return $this->insertar_tras('/<div class="frame-content">/', $html, "\n" . $bloque);
    }

    /**
     * Pone $nuevo justo después de lo primero que encaje con $patron (con una
     * función y no con «$0» en el reemplazo, para que nada de lo insertado se
     * lea como referencia). Si no encaja, la página se queda como estaba.
     */
    private function insertar_tras(string $patron, string $html, string $nuevo): string
    {
        $resultado = preg_replace_callback($patron, static fn (array $m): string => $m[0] . $nuevo, $html, 1);

        return is_string($resultado) ? $resultado : $html;
    }

    /**
     * Si la interfaz va en español (es_ES, es_419…). En el acceso todavía no
     * hay usuario: vale el idioma de la sesión, que Roundcube ya ha fijado con
     * el de la configuración.
     */
    private function en_espanol(rcmail $rcmail): bool
    {
        $idioma = (string) ($_SESSION['language'] ?? $rcmail->config->get('language', ''));

        return str_starts_with($idioma, 'es');
    }

    /**
     * Cierto si el operador no ha configurado iconos propios.
     *
     * Roundcube toma el favicon de skin_logo (una entrada «[favicon]» o, si
     * skin_logo es un texto, el propio logotipo) y, si no, de «favicon».
     * Cualquiera de los dos puestos por el operador manda sobre los nuestros.
     */
    private function sin_iconos_del_operador(rcmail $rcmail): bool
    {
        $logo = $rcmail->config->get('skin_logo');
        if (is_string($logo) && $logo !== '') {
            return false;
        }
        if (is_array($logo)) {
            foreach (array_keys($logo) as $clave) {
                if (str_contains((string) $clave, '[favicon]')) {
                    return false;
                }
            }
        }

        $favicon = (string) $rcmail->config->get('favicon', '');

        return $favicon === '' || $favicon === self::FAVICON_ROUNDCUBE;
    }

    /**
     * Cierto si el operador no ha puesto un logotipo propio en skin_logo.
     *
     * Cuenta como logotipo cualquier entrada que Roundcube pinte en pantalla:
     * un texto, o una clave sin tipo («login», «elastic:*», «*»...) o con los
     * tipos de Elastic para el modo oscuro y el móvil. Si solo configuró el
     * favicon, el enlace del logotipo o el logotipo de impresión, en pantalla
     * seguiría saliendo el de Roundcube: ahí sí va el de Nubimio.
     */
    private function sin_logo_del_operador(rcmail $rcmail): bool
    {
        $logo = $rcmail->config->get('skin_logo');
        if (is_string($logo)) {
            return $logo === '';
        }
        if (!is_array($logo)) {
            return true;
        }

        foreach (array_keys($logo) as $clave) {
            if (!preg_match('/\[([a-z-]+)\]$/', (string) $clave, $tipo)
                || in_array($tipo[1], ['dark', 'small', 'small-dark'], true)
            ) {
                return false;
            }
        }

        return true;
    }
}
