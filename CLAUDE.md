# CLAUDE.md — guía del repositorio para agentes/LLM

Punto de entrada para navegar Mailway. Arquitectura, decisiones y modelo de
datos en **[docs/PLAN.md](docs/PLAN.md)**; despliegue en
**[docs/DESPLIEGUE-SKYWAY.md](docs/DESPLIEGUE-SKYWAY.md)**; API de envío en
**[docs/API.md](docs/API.md)**; API de gestión e integraciones (tokens,
Skyway, Cloudflare, autoconfiguración, portal, marca blanca, correo web
nuevo) en
**[docs/INTEGRACIONES.md](docs/INTEGRACIONES.md)**; modelo de seguridad en
**[docs/SEGURIDAD.md](docs/SEGURIDAD.md)**. Sistema de diseño de la web en
**[DESIGN.md](DESIGN.md)** y producto en **[PRODUCT.md](PRODUCT.md)**. Lo que comparten
todos los productos de Nubimio (color, formas, estados, textos) está en
`docs/DISENO.md` del repositorio `NkrowOne/Nubimio` y manda sobre el anterior.

Dentro de Nubimio, Mailway es el dueño del correo y Skyway lo gobierna con un
token de gestión; Mailway nunca llama a Skyway y tiene que seguir funcionando
solo. Qué pieza es dueña de cada dato y las reglas para cambiar la API que usa
Skyway (compatible hacia atrás, lo nuevo declarado en `features` de
`GET /api/integrations/info`) están en `docs/PLATAFORMA.md` del repositorio
`NkrowOne/Nubimio`. Léelo antes de cambiar una ruta de
`/api/integrations/*`.

## Qué es

Servicio de correo multi-cliente auto-alojado: el administrador da de alta
clientes con un plan; cada cliente gestiona sus dominios (DNS guiado o en
Cloudflare, con verificación de propiedad), buzones, alias, contraseñas de
aplicación y claves de API; los titulares configuran sus dispositivos con un
enlace de configuración o desde «Mi buzón». Motor Stalwart con versión
exacta por serie: 1.3.1 en las instalaciones nuevas, y 0.16.27 o 0.15.5 en
las anteriores hasta que se migran, una serie cada vez (`mailway
migrar-motor`); correo web de cada cliente: Roundcube o Bulwark 1.22, dos
opciones equivalentes (Bulwark con Stalwart 0.16 o 1.x; la dirección
general lleva a cada buzón al suyo; Roundcube es el de la 0.15); panel Node + SQLite. Se despliega junto a
[Skyway](https://github.com/NkrowOne/Skyway) (≥ 0.34 lo gestiona por
proyecto y publica sus rutas de Traefik) o de forma autónoma.

## Estructura

- `server/` — Node 22+/TypeScript/Fastify. `src/app.ts` construye la app
  (`buildApp()`: CSRF, sesión/token, rutas, manejador de errores);
  `src/index.ts` la pone a escuchar y arranca el vigilante.
  - `src/modules/`: un módulo por área. `auth` (sesiones, tokens `mwt_`,
    guardas), `tokens`, `integrations`, `audit`, `setup`, `settings`,
    `clients` (planes, clientes, usuarios, `assertWithinLimit`),
    `invitaciones` (enlace de bienvenida del cliente), `llaves` (llaves de acceso, passkeys, del
    panel y de «Mi buzón», la entrada en Roundcube con llave mediante una
    contraseña de aplicación temporal y su alta desde Roundcube con un código
    de un solo uso), `restablecimientos`
    (enlace por correo para restablecer la contraseña del panel de un usuario
    de un cliente), `sso` (acceso de un solo uso al panel de un cliente, que
    pide Skyway para el Área de clientes de Nubimio: 120 s, un uso, nunca
    para la administración), `cuentanubimio` (cuenta Nubimio: Skyway
    identifica y Mailway abre el panel; el acceso de un solo uso de la
    administración, que solo pide un token de gestión y abre una sesión
    delegada, el interruptor que solo cambia la sesión local y la salida
    encadenada), `cuentaobligatoria` (la cuenta Nubimio obligatoria para
    quien administra un cliente vinculado: `exigeCuentaNubimio`, que
    consultan todas las vías de acceso locales; sin dependencias de otros
    módulos), `domains`
    (DNS y propiedad), `propiedadprevia` (un cliente demuestra que el dominio
    es suyo antes del alta: su TXT, que no vale para otro cliente, o su
    Cloudflare; nunca el MX), `zonefile`, `deliverability`, `cloudflare`,
    `mailboxes` (buzones, altas masivas, alias), `direcciones` (usuario del
    motor de cada buzón, cambios abiertos y su conciliador),
    `domainmigrations` (cambio de dominio: plan, preparar, pasar, volver,
    cancelar y dar de baja), `recepcion` (dominios con el correo en otro
    proveedor y sus reglas en el motor), `recepcioncerrada` (clientes
    suspendidos cuyos buzones rechazan el correo que llega: el motor se deja
    como dice la base de datos), `apppasswords`, `credencialesrevocadas`
    (eliminar de las listas claves, tokens y contraseñas de aplicación ya
    revocadas, nunca activas, y regenerar una clave de API), `perfil`
    (nombre visible y foto del buzón), `portal` (enlaces de configuración y
    su reinicio, «Mi buzón», «Actualizar mis dispositivos», rutas
    `/api/webmail/*` de Roundcube), `remitente` (cuenta oculta
    `configuration@<dominio>`, reservada),
    `traslado` y `trasladorutas` (traer el correo de otro proveedor desde «Mi
    buzón»: datos, plazos y reglas; al panel solo salen el estado y las
    cifras), `trasladocopia` (rutas internas del contenedor que hace la copia:
    turno, progreso y resultado; toda actualización exige el turno vigente),
    `descargabuzon` (el titular descarga todo su correo en un ZIP con un MBOX por
    carpeta, que se genera al vuelo con `core/zip.ts` y `core/mbox.ts` y nunca se
    guarda; lee con `engine/lectorbuzon.ts`, por JMAP y como el buzón) y
    `envioconfiguracion` (correo «Configura tu correo» con el enlace de cada
    titular y marca de buzón configurado),
    `connection` (datos de conexión y generadores de autoconfiguración),
    `autoconfig` (rutas públicas y estado de los nombres), `whitelabel`
    (marca blanca, webmail automático de cada dominio y `/api/traefik/config`), `transactional` (claves y
    `/v1/send`), `engineops` (ajustes recomendados, TLS y ACME del motor),
    `alerts`, `watchdog`, `dashboard`, `limiteenvio` (límite de envío por
    buzón de cada plan, en el motor), `bloqueos` (los bloqueos automáticos de
    direcciones IP del motor caducan a la hora; de serie son para siempre), `trafico` (datos de tráfico del correo, 12
    meses por la Ley 25/2007, en su propio fichero `trafico.db`; nunca salen por
    un token ni hacia Skyway), `suspensiones` (corrección única, al
    arrancar o desde el vigilante, de lo que dejó la suspensión anterior:
    buzones con `roles: []` y alias sin sus destinos), `nombreservidor` (lo
    que arrastra cambiar el nombre del servidor), `ipservidor` (IP de salida
    frente a la de Ajustes: aviso y «Usar esta IP»), `entorno` (identidad del
    servidor que trae el entorno tras un cambio de dominio o de IP en el
    instalador) y `demo` (propiedad simulada solo con `MAILWAY_DEMO=1`).
    Borrado real: `borradoreal` (qué se ha eliminado, cuándo dejó de estar en
    los ficheros y las bases del panel; sin dependencias del motor),
    `reconstruccion` (cuándo toca rehacer el almacén del motor y su
    resultado) y `borradowebmail` (nombres de los buzones eliminados que aún
    hay que quitar de Roundcube y Bulwark: se anotan antes de borrar la fila).
    Correo web (Roundcube y Bulwark): `webmailmotor` (si Bulwark está instalado y qué
    clientes lo usan; sin dependencias de otros módulos, lo importan Traefik
    y los ajustes del motor), `bulwark` (cliente de su API de
    administración: marca por dominio, imágenes y política) y `plantillascorreo` (las plantillas de
    correo de partida que la política entrega a Bulwark), `correoweb`
    (elección por cliente, su marca y la sincronización con Bulwark, que
    nunca bloquea una ruta). `webmailacceso` (cada webmail de marca solo
    para los buzones de su cliente, y la bienvenida de Bulwark
    tras el cambio), `marcaservicio` (logotipo del servicio, el de quien da
    el correo, que firma esa bienvenida), `identidades` (el nombre del
    remitente, la identidad JMAP, sigue al nombre visible del panel) y
    `ajustesbulwark` (traslado de los ajustes y plantillas de Bulwark tras
    un cambio de usuario del motor).
  - `src/engine/`: interfaz `MailEngine` y drivers `stalwart` (0.15, API
    REST), `stalwart016` (0.16 y 1.x, JMAP: la API es `jmap016` en las dos y
    su tabla `DIALECTOS` traduce los ajustes que cambian de nombre en la
    1.x) y `demo`; `detector.ts` averigua la versión del motor
    (`detectSerie()` da la serie: 0.15, 0.16, 1 o demo) y `protegido.ts`
    rechaza las escrituras durante su mantenimiento;
    `apiconocida.ts` guarda la última versión y serie del motor vistas (las rutas de
    Traefik la usan sin esperar al motor) y `recepcion.ts`, las reglas de
    Stalwart 0.15 para los dominios con el correo en otro proveedor.
  - `src/core/`: base de datos y migraciones (`db.ts`), cifrado, DNS,
    cliente de Cloudflare, cerrojos (`locks.ts`), errores, avisos,
    sha512-crypt, imágenes (`imagenes.ts`: tipo y dimensiones por el
    contenido), prueba del puerto 25 (`puerto25.ts`), detección de la IP
    pública (`ippublica.ts`), tope de elementos del cuerpo de las
    peticiones (`elementos.ts`) y registro de peticiones sin los tokens que
    viajan en la ruta (`registro.ts`).
  - `src/tools/reset-password.ts`: restablecer la contraseña de un usuario
    del panel desde la terminal; `src/tools/emparejar.ts`: emparejado con
    Skyway (administrador, puesta en marcha con el entorno y token «Skyway»;
    una línea JSON por la salida estándar), que usa el instalador. Los pasos
    del asistente que comparte viven en `modules/setup.ts`.
    `src/tools/avisar.ts`: aviso a la administración (incidencia en Avisos y
    canales) desde la terminal, que usa `mailway update --auto`.
    `src/tools/identidad.ts`: Ajustes adopta la identidad del entorno tras un
    cambio de dominio o de IP confirmado en el instalador (la comparación
    con el entorno, en `modules/entorno.ts`).
- `web/` — React + Vite + Tailwind. Panel en `src/pages/` (administración en
  `src/pages/admin/`; la ficha del cliente, con sus pestañas, en
  `ClienteDetalle.tsx` y `src/pages/admin/cliente/`), portal del titular en `src/pages/portal/`, kit de UI
  en `src/ui/`, componentes de área en `src/components/`, tipos y utilidades
  en `src/lib/`, esqueleto y navegación en `src/shell/AppShell.tsx`.
- `deploy/` — `instalar.sh` (instalador idempotente), `mailway.sh` (la orden
  `mailway update -y` del servidor: `git pull` y `instalar.sh --actualizar`;
  `update --auto`, con comprobación antes y después y vuelta atrás,
  `reiniciar`, que para y arranca la pila de correo y la comprueba,
  `auto-update on|off|status`, su temporizador de systemd, y
  `bulwark on|off|status`, Bulwark, activo por defecto con
  Stalwart 0.16 y 1.x, y `bulwark roundcube on|off`, Roundcube dentro de su webmail,
  `traslado on|off|status`, desactivado de serie, y `copias`, que pasa a
  `skyway copias`), `copias.sh` (la parte de Mailway de las copias externas
  de Skyway: `inventario` de lo que hay que copiar y cómo, `parar`,
  `arrancar`, `reaplicar`, `mantenimiento on|off`, que avisa al panel
  mientras la copia para el motor, y `almacen preparar|rehacer|terminar|volver`, el
  borrado real del correo eliminado, con `motor/almacen.sh` dentro de la
  imagen del motor), pruebas de los
  scripts con dobles (`prueba-*.sh`), compose del motor y el
  webmail (`docker-compose.mail.yml`) y autónomo
  (`docker-compose.standalone.yml`), el motor de cada serie
  (`motor/stalwart-0.15/compose.yml`, `motor/stalwart-0.16/compose.yml` y
  `motor/stalwart-1/compose.yml`, con `stalwart-migrate` para pasar de la
  0.16 a la 1.x, que elige `MAILWAY_MOTOR`), la pasarela HTTP del motor (`motor/pasarela`: nginx
  con la IP real, delante de sus rutas de Traefik), el ayudante de la
  migración (`motor/migracion.py`), Bulwark y su pasarela (`bulwark/`, ver su
  README; la pasarela lleva en njs la comprobación de acceso y la bienvenida,
  `bulwark/nginx/mailway.js` y `bulwark/nginx/bienvenida/`, y sirve Roundcube
  en `/roundcube/`), el traslado del correo de otro proveedor (`traslado/`, ver su
  README: quien copia no tiene red ni registra lo que escribe imapsync; se
  prueba con `prueba-traslado.py`), las pruebas de la pila con contenedores reales (`prueba-stack.py`,
  también con `--bulwark`, `--motor` y `--migracion-1`; `prueba-pasarela.sh`, `prueba-motor016.sh`,
  `prueba-panel-motor.js`; `prueba-cambio-dominio.py`, el cambio de dominio
  con un Stalwart 0.15 real), `.env.example`, configuración de
  Roundcube (`roundcube/mailway.php`) y sus complementos
  (`roundcube/mailway_*`: marca sobre Elastic, perfil, sesión,
  `mailway_acceso`, que limita cada webmail de marca a su cliente,
  `mailway_multicuenta`, varios buzones en el mismo navegador, y
  `mailway_cuentas`, que traslada la fila del usuario anterior tras un
  cambio de dominio), plantilla
  del override de Traefik y punto de entrada de la imagen.
  `deploy/envio/` es otra máquina, sin panel ni motor: el servidor que solo
  envía los correos personales a negocios de Nubimio (`instalar.sh`,
  `envio.py` y su prueba con un Ubuntu limpio, `prueba.sh`; ver su README). No
  comparte nada con el servidor de los clientes y no guarda ninguna clave suya.
- `docs/` — documentación consultable.

## Comandos

```bash
npm install
npm run dev                  # servidor :4100 + web :5173
MAILWAY_DEMO=1 npm run dev   # sin motor de correo real
npm run typecheck            # SIEMPRE antes de dar por terminado un cambio
npm run lint                 # reglas de hooks de React en la web
npm test                     # pruebas del servidor (node:test + app.inject)
npm run build                # compila web y servidor
npm run pantallas            # cada pantalla en el móvil y la tableta (tras el build; Chromium)
npm run reset-password -w server -- correo@ejemplo.com NuevaContraseña
```

**`npm run typecheck`, `npm run lint`, `npm test` y `npm run build`** son la
verificación mínima; la CI (`.github/workflows/ci.yml`) ejecuta los cuatro,
comprueba la sintaxis de `deploy/*.sh` (`bash -n`) y construye y arranca la
imagen del panel. Si tocas `deploy/`, ejecuta también sus `prueba-*.sh`
(`bash deploy/prueba-actualizacion.sh`…), que corren en
`.github/workflows/stack.yml` con `shellcheck` y la pila de correo real.

Si tocas `web/`, pasa también **`npm run pantallas`** (`scripts/pantallas/`): arranca Mailway en
demostración con un cliente normal y otro de nombres muy largos, abre cada pantalla a 320, 390,
430, 768 y 1024 px y falla si algo se superpone, se corta, se sale o desplaza la página en horizontal.
Las pantallas salen de los enlaces y de las pestañas; si una nueva necesita datos, se crean en
`index.mjs`. `PANTALLAS_CAPTURAS=<carpeta>` guarda una captura de cada fallo. `defectos.mjs` es la
misma comprobación que la de Nubimio (`scripts/uniones/pantallas.mjs`): se cambian a la vez.

Las pruebas viven en `server/test/*.test.ts` y se ejecutan con `node --test`.
`test/env.ts` da a cada fichero una carpeta de datos temporal propia, activa
el motor de demostración, desactiva el vigilante y activa el modo sin red
(`MAILWAY_DNS_OFFLINE=1`: el DNS devuelve «no se pudo consultar»).
`test/helpers.ts` crea la app, el administrador, clientes, dominios y buzones
para probar rutas reales con `app.inject()`. Si arreglas un fallo, añade la
prueba que lo reproduce.
`test/aislamiento-rutas.test.ts` pide cada ruta con las credenciales de un
cliente y los identificadores de otro: una ruta nueva se prueba sin añadirla,
pero un tipo de identificador nuevo se apunta en `SEGMENTOS`.

## Convenciones

- **Idioma**: código, comentarios, mensajes de interfaz y de error en
  **español**. Los comentarios explican el *porqué*.
- **Registro de los textos**: profesional y neutro, tratando al usuario de
  tú («Revisa el token», «Tu sesión ha caducado»), con construcciones
  impersonales cuando encajen, botones en infinitivo y sin coloquialismos.
  La guía completa está en **[docs/ESTILO-TEXTOS.md](docs/ESTILO-TEXTOS.md)**:
  el acceso es «Acceder» cuando va solo y «Accede a…» cuando lleva algo
  detrás («Accede al panel», «Accede a tu correo»; nunca «entrar» ni
  «Acceder a…»), el botón de la llave es «Usar llave de
  acceso» y al titular se le habla de «tu correo». «Su», «le» y
  «puede» no cambian cuando se refieren a un tercero (el cliente, el buzón,
  el titular). Terminología fija: buzón, alias, clave de API, token de
  gestión, contraseña de aplicación, enlace de configuración, plan,
  entregabilidad, Roundcube y Bulwark (siempre por su nombre, nunca «correo web
  nuevo», «principal», «alternativa» ni «diseño anterior»), cambio de dominio (pasar un cliente de dominio.es a
  dominio2.es), dominio anterior (el origen de un cambio, que no cuenta en el
  plan), actualizar dispositivos (el buzón pasa a entrar con su dirección
  nueva) y usuario del motor (con el que entra un buzón; durante un cambio de
  dominio puede no ser su dirección).
- **Rutas**: `requireAuth` / `requireAdmin` / `requireClientAccess` según el
  recurso, y `requireSession` para lo que un token no debe poder hacer (crear
  tokens, cambiar la contraseña). `requireAdminSession` (administrador con
  sesión del panel) es el guarda para cambiar la conexión con el motor: un
  token de gestión no puede, ni siquiera el de administración. Tampoco
  una sesión delegada (la de la administración que entra con su cuenta
  Nubimio, `esSesionDelegada`): los dos guardas le responden
  `403 local_session_required`, porque puede lo mismo que el token que la
  pidió y nada más. Cuerpo
  validado con **zod**. Errores con los ayudantes de `core/errors.ts` y un
  `code` estable: la respuesta es siempre `{ error, code }`.
  `audit(req, 'area.accion', {...}, clientId)` en las acciones sensibles, con
  el cliente afectado para que aparezca en su Actividad, y nunca con
  secretos.
- **Altas**: dentro de `withLock(clientLockKey(clientId), …)` (dominios:
  `'altas:dominios'`) y con `assertWithinLimit` dentro del cerrojo. El plan de
  un cliente se lee con `planDe(client)`, que aplica sus buzones contratados;
  `getPlan` es el del catálogo. Buzones y alias exigen
  `assertDomainOwnership(domainId)` y `assertAltasPermitidas` (un dominio en un
  cambio de dominio no admite altas).
- **Cerrojos** (`core/locks.ts`), siempre en este orden y nunca al revés
  (`withLock` no es reentrante): `altas:dominios` → `altas:<cliente>`
  (`clientLockKey`) → `cambio:<id>` (`cambioLockKey`) → `buzon:<id>`
  (`buzonLockKey`) → `estado-buzon:<id>` (`mailboxStateLockKey`),
  `credenciales:<id>` o `contrasenas-app:<id>` (estos tres no se anidan entre
  sí). Quien tiene uno solo pide los que van después; lo que habla con el
  motor con el usuario de un buzón relee la fila dentro de `buzon:<id>`.
- **Motor**: las rutas nunca hablan con Stalwart directamente, siempre vía
  `getEngine()`, que averigua si el motor es 0.15 (API REST) o 0.16 o 1.x
  (JMAP) y usa su driver (`engine/stalwart.ts` o `engine/stalwart016.ts`).
  Un ajuste que cambia de nombre en la 1.x va en `DIALECTOS` de
  `stalwart016.ts`, nunca en las rutas. Lo que
  identifica un buzón en el motor usa su usuario del motor
  (`loginParaMotor(id)`, o `loginDe(fila)` para mostrarlo), nunca su
  dirección, y los destinos internos de un alias van con `nombreEnMotor`.
  Las rutas que escriben en el motor llaman antes a
  `exigirSinMantenimiento()` (503 `engine_maintenance` mientras cambia de
  versión).
  Stalwart 0.15 devuelve los errores de gestión con HTTP 200 y
  cuerpo `{ error }`; el driver los convierte en `HttpError` 502
  (`engine_not_found`, `engine_exists`, `engine_error`,
  `engine_unreachable`). Los ajustes de Stalwart (`POST /api/settings`)
  exigen `assert_empty`. Suspender un buzón le quita los permisos
  `authenticate` y `authenticate-oauth` y le deja el rol `user` (el que da
  `email-receive`): no inicia sesión, pero el correo le sigue llegando. Nunca
  `set` sobre `roles` de un buzón existente: en Stalwart 0.15 roles, listas y
  grupos son la misma relación y `set roles` lo saca de todos sus alias; el
  rol se añade con `addItem`. El filtro de correo no deseado (reglas de
  Stalwart, las de Mailway y listas de bloqueo estrictas) se define en
  `engine/antispam.ts` y lo aplica el vigilante cada hora
  (`modules/antispam.ts`), nunca en los ajustes recomendados; el motor
  resuelve con `mailway-dns` (unbound, `deploy/dns/`) y dos de respaldo.
  Con el filtro va la retención de los informes automáticos (DMARC y TLS)
  que llegan a `postmaster@` (`engine/informes.ts`): en 0.16 y 1.x se quedan
  en el motor y no se entregan en ningún buzón; en 0.15 no se toca (allí
  retenerlos descartaría todo lo que va a `postmaster@`).
  El límite de envío por buzón (destinatarios al día de cada buzón
  autenticado, `smtpDailyLimit` del plan más su cupo diario de API) se define
  en `engine/limiteenvio.ts` y lo concilia `modules/limiteenvio.ts` al
  arrancar, desde el vigilante y, con `programarLimiteEnvio()`, tras cada
  cambio que lo altera (un plan, el plan de un cliente, un dominio).
- **Contraseñas de buzón**: se verifican en local contra la copia del hash
  `$6$` (`comprobarContrasenaBuzon` en `modules/credenciales.ts`), nunca
  pidiendo al motor que autentique: los fallos alimentarían su bloqueo
  automático de IPs. Cambiar la principal con
  `setMailboxPassword` conserva las contraseñas de aplicación; tras
  cambiarla, `alCambiarContrasenaBuzon()` limpia enlaces y sesiones del
  portal.
- **Secretos**: cifrados con `encryptSecret` si hay que recuperarlos; si no,
  solo hash (`hashToken`). Contraseñas, tokens y claves se devuelven una sola
  vez.
- **Autoconfiguración y Traefik**: los documentos se generan en
  `modules/connection.ts` para que panel, portal, enlaces y rutas públicas
  digan lo mismo. Solo se publican en Traefik los nombres cuyo DNS ya apunta
  al servidor.
- **Correo web (Roundcube y Bulwark)**: son dos opciones equivalentes. Los
  clientes nuevos nacen con Roundcube, salvo que Ajustes → Correo web diga
  Bulwark (`paraNuevos`, `'roundcube'` por defecto) y los que ya existían
  solo cambian cuando la administración los pasa (nunca solos). Un
  alta de cliente pasa por `altaConCorreoWeb()` (`correoweb.ts`, importado de
  forma diferida para no cerrar un ciclo de carga): bajo `correoweb:cors`
  comprueba Stalwart 0.16 o 1.x y abre el CORS del motor antes de guardarlo; si no
  puede, nace con Roundcube con aviso (solo ocurre si los nuevos van a Bulwark). El vigilante
  (`conciliarCorsDelMotor()`) reabre ese CORS si hace falta. Se habla con
  Bulwark solo con `ClienteAdminBulwark` (la sesión compartida de
  `correoweb.ts`: Bulwark limita los inicios de sesión, también los buenos)
  y bajo `withLock('bulwark')`. Los cambios que afectan a su marca llaman a
  `programarSincronizacionBulwark()`: la sincronización va en segundo plano
  y ninguna ruta la espera. Imágenes de marca: PNG, JPEG o WebP comprobados
  por su contenido, nunca SVG.
- **Web**: seguir `DESIGN.md` (tarjetas blancas, la marca de Nubimio: tinta y el cian solo como cursor,
  sin adornos de instrumento). Estados de carga (`Cargando`), vacío (`Vacio`,
  con el icono de la vista) y error (`AvisoError`) en cada vista; tablas
  regladas con flex, nunca `<table>`; búsqueda, filtros y orden de una lista,
  con las piezas de `ui/listas.tsx` (`DESIGN.md`, «Listas»), sin párrafos que
  expliquen la pantalla; enlaces con aspecto de botón mediante
  `estiloBoton`; sin desplazamiento horizontal en móvil.
- **Copias de seguridad**: todo volumen o fichero nuevo con estado se
  declara en `deploy/copias.sh`: los volúmenes en `regla_volumen` (rol,
  consistencia —`parar`, `pausar` o `en-caliente`— y los contenedores que lo
  usan; o ignorado, con su motivo) y los ficheros fuera de los volúmenes y de
  git en `ficheros_con_estado`. `deploy/prueba-copias.sh` lo exige: falla si un
  volumen de los compose (o de `deploy/motor/*`) no tiene su regla. De
  `deploy/.env`, el inventario solo saca su ruta y nombres de volúmenes:
  nunca un secreto.
- **Migraciones**: se añaden al final de `core/db.ts` (`018-…`); nunca se
  edita una publicada. Las que deben tolerar un esquema que ya tenga parte de
  lo que añaden (016 y 017, que la rama del cambio de dominio publicó con
  otros ids) usan `aplicar` en vez de `sql`.
- **Versión**: **un PR no la cambia** (la CI lo rechaza): si cada uno la sube,
  los PR abiertos chocan siempre en las mismas líneas. Se pone al publicar, con
  todo lo del lote ya en `main`, en un PR que no lleva nada más: `npm run
  version:poner -- siguiente`, que la cambia en todos los sitios
  (`scripts/version.mjs`). Para decir desde cuándo existe algo, el número del
  PR («desde #227»), nunca la versión que se espera.
- **Dependencias e imágenes**: versión exacta siempre (`Dockerfile` y
  compose, nunca `1.7.x` ni `22-alpine`). Dependabot (`.github/dependabot.yml`)
  propone las nuevas y `parches-automaticos.yml` fusiona solo los parches
  cuando todo ha pasado. Stalwart solo recibe parches dentro de su serie
  (en la 1, también las menores, en un PR que no se fusiona solo);
  cambiar de serie es una migración (`mailway migrar-motor`). Bulwark se
  queda en la 1.22 mientras haya instalaciones con la 0.16 (la 1.23 exige
  Stalwart 1.0.3 o posterior). **Congeladas**
  (no se suben salvo por algo crítico, como un fallo de seguridad grave que
  solo arregla la versión nueva): todas las versiones mayores de npm, que
  Dependabot ya no propone. Las que más pesan, con su motivo en
  `.github/dependabot.yml`: TypeScript 6/7, React 19, Tailwind 4, zod 4 y
  vite 7/8 con `@vitejs/plugin-react` 5/6. El aviso GHSA-mrhx-c7xc-m3w5 de
  zod 3 (valida cada elemento de una lista aunque pase de su `.max()`) lo
  cubre el tope de elementos del cuerpo de `app.ts`
  (`superaTopeElementos`, en `core/elementos.ts`: `400 demasiados_elementos`).

## Seguridad (imprescindible)

- Un token de gestión de administración (el que usa Skyway) lo puede todo:
  ninguna comprobación de pertenencia puede depender solo del rol.
- La propiedad del dominio se exige a todos, también a la administración. A un
  cliente, antes de crear el dominio: toda vía nueva de alta pasa por
  `pruebaPrevia` (`propiedadprevia.ts`), porque un dominio que existe en el
  motor ya desvía el correo que le envían los demás.
- Cuenta Nubimio (`cuentanubimio.ts`): el acceso de la administración solo
  lo pide un token de gestión (nunca una cookie), solo para un administrador
  que ya exista (nunca se crea) y abre una sesión delegada, que no puede más
  que ese token. `adminSso` solo lo cambia la sesión local. Mailway nunca
  llama a Skyway. Con la cuenta conectada y `exigirClientes` (activo por
  defecto, y solo lo cambia la sesión local), quien administra un cliente
  vinculado accede solo con ella: toda vía local nueva (acceso, enlace,
  contraseña o llave del panel) consulta `exigeCuentaNubimio`
  (`cuentaobligatoria.ts`) y responde `nubimio_account_required`; nunca se
  aplica a los titulares de los buzones. A la administración del servicio se
  le exige desde su primer acceso con la cuenta (`users.cuenta_at`); su sesión
  local la abre solo `mailway acceso <correo>` en el servidor
  (`src/tools/acceso-emergencia.ts`): nunca añadas una ruta que la emita.
- Las cuentas de Cloudflare de la instancia solo las usa la administración
  (`soloCliente=1` lo fuerza aunque llegue un token de administración). Las
  dos excepciones son del registro del webmail de marca: la cuenta con la que
  se aplicó el DNS de su dominio y, para el webmail automático (`enSuZona`),
  las de la instancia en la zona del dominio con la propiedad comprobada; con
  ellas solo se crea (nunca se modifica ni se reemplaza nada).
- Rutas públicas (autoconfiguración, `/api/public/*`, portal, webmail): sin
  datos de otros clientes, con límite de peticiones y sin registrar
  credenciales (Autodiscover nunca lee `Authorization`).
- Peticiones mutantes con cookie desde otro sitio: `403 cross_site_request`.
  La IP del cliente depende de `MAILWAY_TRUST_PROXY`: no la cambies a `true`.
- Detalle en `docs/SEGURIDAD.md`.

## Git

Desarrolla en la rama indicada por la tarea; no hagas push a otra rama sin
permiso explícito. No incluyas identificadores internos de modelo en commits
ni artefactos.
