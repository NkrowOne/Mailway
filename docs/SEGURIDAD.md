# Modelo de seguridad de Mailway

Qué protege Mailway, frente a quién y cómo. Complementa
[PLAN.md](PLAN.md) (decisiones) e [INTEGRACIONES.md](INTEGRACIONES.md)
(rutas y códigos de error).

## 1. Qué se protege y frente a quién

| Activo | Amenaza principal |
|---|---|
| El correo de cada cliente | Otro cliente de la misma instancia, un tercero que adivina o roba credenciales |
| La reputación de la IP | Un cliente o una clave filtrada que envía spam |
| Las credenciales (contraseñas, tokens, claves, tokens de Cloudflare) | Robo de la base de datos, registros o respuestas de la API |
| El servidor y las demás aplicaciones (Skyway) | Un cliente que reclama nombres ajenos en Traefik |
| La disponibilidad del motor | El bloqueo automático de IPs del motor usado contra el propio servicio |

Se parte de que **los clientes no confían entre sí** y de que un usuario de
cliente puede usar la API directamente, no solo la interfaz.

## 2. Superficie y niveles de acceso

| Superficie | Quién accede | Protección |
|---|---|---|
| Panel (`/api/*`) | Usuarios del panel (sesión) e integraciones (token `mwt_`) | Guardas por ruta, CSRF, límites de intentos |
| Estado de la puesta en marcha (`GET /api/setup/status`) | Cualquiera, sin sesión | Terminada la puesta en marcha, solo la marca y tres indicadores; el detalle, solo para la administración |
| API de envío (`/v1/send`) | Aplicaciones con clave `mw_` | Clave hasheada, límites del plan por cliente |
| «Mi buzón» (`/api/portal/*`) | Titulares con la contraseña del buzón | Cookie propia (`__Host-mailway_buzon`), que solo abre `/api/portal/*`, verificación local, límites de fallos |
| Enlaces de bienvenida (`/api/invite/*`) | Quien tenga el enlace (la persona de contacto del cliente) | Token de 256 bits de un solo uso, caducidad, 60 peticiones por minuto e IP; solo la administración los crea o los vuelve a enviar; aceptar crea un usuario del cliente (nunca de administración) o, si el correo ya es de un usuario de ese mismo cliente, le pone la contraseña elegida; nunca entra en una cuenta de la administración ni de otro cliente (se comprueba al crearlo y al aceptarlo); pasa la protección CSRF |
| Enlaces de configuración (`/api/public/setup/*`) | Quien tenga el enlace | Token de 256 bits, caducidad, 60 peticiones por minuto e IP. Se busca por su hash; la copia cifrada (para que solo la administración pueda volver a enviarlo) se borra al caducar o revocar |
| Formularios de contacto (`/forms/*`) | Visitantes de las webs permitidas | `Origin` en la lista del formulario, campo trampa, límites por IP y por formulario (cupo diario propio, separado del de la API), Turnstile opcional; destinatario fijo del cliente |
| Autoconfiguración (`/mail/…`, `/autodiscover/…`, `/.well-known/…`) | Programas de correo | Solo dominios de la instancia; sin datos de cuentas |
| Cambio de contraseña y perfil del webmail (`/api/webmail/*`) | Roundcube, por la red interna | Secreto compartido `MAILWAY_WEBMAIL_TOKEN`; sin él las rutas no existen. Las fotos solo entre buzones del mismo cliente |
| Fotos de buzones (`…/photo`) | Las mismas guardas que la ruta que las sirve | Solo JPEG, PNG o WebP comprobados por su firma (nunca SVG ni HTML), máximo 512 KB, servidas con `nosniff` y `Content-Security-Policy: default-src 'none'` |
| Rutas de Traefik (`/api/traefik/config`) | Traefik o el puente de Skyway | `X-Mailway-Token` comparado en tiempo constante |
| Motor (`mailway-mail`) | El panel y el webmail por red interna; programas de correo por 25/465/587/993/4190 | Contraseña de administración del motor, bloqueo automático de IPs, TLS |

## 3. Autenticación

### 3.1 Usuarios del panel

- Contraseñas con **scrypt** (N = 16384, sal aleatoria), de al menos 10
  caracteres.
- Sesión en la cookie `__Host-mailway_session` (`httpOnly`, `SameSite=Lax`,
  `Secure`). El prefijo (`core/cookies.ts`) impide que otra web del mismo
  dominio escriba una con ese nombre; sin HTTPS, en desarrollo, va sin él. En la base de datos solo está el hash HMAC del
  token. Duración: `MAILWAY_SESSION_TTL_HOURS` (7 días por defecto).
- Cambiar la contraseña cierra las demás sesiones del usuario. Quien la cambia
  puede marcar «Eliminar también mis llaves de acceso» (`cerrarLlaves`); los
  restablecimientos hechos por otra persona o por enlace las eliminan siempre
  (sección 3.5).
- **Acceso de un solo uso (SSO)** para el «Abrir mi correo» del Área de
  clientes (`modules/sso.ts`; detalle en
  [INTEGRACIONES.md](INTEGRACIONES.md) §2.2). Solo lo emite la administración
  (también su token de gestión, el que usa Skyway) y solo para un usuario de
  **ese** cliente: el correo de la administración o de otro cliente da
  `409 email_in_use`, y un usuario deshabilitado, `409 user_disabled`. Token
  de 32 bytes aleatorios, en la base solo su hash; **un solo uso**, gastado
  con un único `UPDATE … WHERE used_at IS NULL AND expires_at > ? RETURNING`
  (de dos canjes a la vez, uno gana); caduca a los **120 segundos**; como
  mucho 30 por usuario y hora (`429 rate_limited`), para que un token de
  gestión filtrado no sea una fuente ilimitada de sesiones. El canje
  (`POST /api/sso/:token/redeem`) pasa por la guarda CSRF, tiene límite por IP
  y repite las comprobaciones del inicio de sesión (usuario habilitado y
  todavía de ese cliente); inexistente, usado y caducado dan el mismo
  `404 sso_invalid`. La página `/acceso/<token>` lo canjea con `POST` (los
  analizadores de enlaces hacen `GET`) y quita el token de la barra de
  direcciones. Respuestas `no-store`; el token no se anota en la Actividad, y
  el registro de peticiones del panel sustituye por `[oculto]` el token de la
  URL de esta ruta y de las de bienvenida, restablecimiento y configuración
  (`core/registro.ts`). Un usuario creado así tiene una contraseña aleatoria
  que nadie conoce. Riesgo asumido: quien tenga el token de administración de
  Skyway puede entrar en el panel de cualquier cliente; ese token ya lo puede
  todo en la API de gestión. En el de la administración solo entra con la
  cuenta Nubimio (el punto siguiente) y con una sesión delegada.
- **Cuenta Nubimio** (`modules/cuentanubimio.ts`; detalle en
  [INTEGRACIONES.md](INTEGRACIONES.md) §2.2): una sola cuenta con Skyway.
  Skyway identifica (su contraseña, su llave de acceso) y Mailway confía en él
  para abrir el panel; Mailway nunca llama a Skyway.
  - La administración entra con un acceso de un solo uso que **solo pide un
    token de gestión de administración** (`403 token_required` con una cookie:
    una página abierta en el navegador no puede fabricarse uno) y **solo para
    un administrador que ya exista y esté habilitado** con ese correo; nunca
    se crea. Mismo diseño que el de los clientes: 32 bytes, solo el hash, un
    uso con un único `UPDATE … RETURNING`, 120 segundos, 30 por administrador
    y hora, y el mismo `404 sso_invalid` en el canje.
  - La sesión que abre es **delegada** (`sessions.origen = 'nubimio'` y rol de
    administración): `requireSession` y `requireAdminSession` la rechazan con
    `403 local_session_required`, así que no crea tokens, no cambia la
    contraseña ni las llaves de acceso y no toca la conexión con el motor.
    Puede lo que ya podía el token que la pidió: **entrar desde Skyway no le
    da a Skyway nada nuevo**. La Actividad anota lo que hace con
    `via: "cuenta-nubimio"`.
  - Que la administración pueda entrar así (`adminSso`, activo por defecto)
    solo lo cambia una **sesión local** de administración: ni el token ni una
    sesión delegada pueden concedérselo ni volver a encenderlo. Apagarlo
    cierra las sesiones delegadas y anula los accesos sin canjear.
  - La URL de Skyway que guarda el token solo decide adónde lleva el botón
    «Accede con tu cuenta…»: `https` (o `http` en la propia máquina), solo el
    origen. Quien tenga el token de administración podría apuntarlo a otro
    sitio; ese token ya puede cambiar la marca y los nombres del servicio, y
    el cambio queda en la Actividad.
  - Al cerrar sesión en Skyway, este cierra aquí las sesiones abiertas con la
    cuenta para ese correo (`/salida`); las abiertas con contraseña o llave en
    Mailway no se tocan. La sesión de un cliente abierta con el acceso de un
    solo uso lleva el mismo origen, pero no es delegada: conserva todo lo suyo.
  - **Cuenta obligatoria para quien administra un cliente**
    (`modules/cuentaobligatoria.ts`; `exigirClientes`, activo por defecto).
    Con la cuenta conectada, el usuario del panel de un cliente vinculado a
    Skyway (`external_ref`) solo entra con el acceso de un solo uso. El
    porqué: queda **una sola contraseña que custodiar y vigilar, la de
    Skyway**. Una segunda en Mailway, que casi nadie usaría, sería una
    credencial olvidada: nadie la cambia ni la echa de menos si se filtra.
    Una única función (`exigeCuentaNubimio`) lo decide y la consultan todas
    las vías locales: contraseña y llave de acceso
    (`403 nubimio_account_required`), enlace de bienvenida y de
    restablecimiento (no se emiten, `409`, ni se canjean los emitidos antes,
    `403`), y el cambio de contraseña y el alta de llaves, propios o hechos
    por la administración (`409`). El `403` del inicio de sesión llega
    **después** de comprobar la credencial: quien no la conoce recibe el
    `401` de siempre, sus fallos siguen contando en el límite de intentos y
    no averigua a quién se le exige la cuenta; a quien sí la conoce le
    confirma una contraseña que ya no abre nada. Cada rechazo queda en la
    Actividad del cliente (`auth.login_rechazado`), sin la credencial.
    - Nunca se aplica a los titulares de los buzones. Un cliente sin vincular conserva su acceso de siempre.
    - Las sesiones locales de los afectados se cierran cuando la regla
      empieza a aplicárseles: al activarla, al conectar la cuenta y al
      vincular su cliente. Las abiertas con la cuenta siguen.
    - Solo la cambia una **sesión local** de administración: el token de
      Skyway y una sesión delegada reciben `403`. Quien tuviera ese token no
      puede devolver a los clientes una contraseña local sin vigilar.
    - Los tokens de gestión (`mwt_`) de un usuario de cliente siguen
      valiendo: son para la API, no abren el panel y solo se crean con una
      sesión, que ya exige la cuenta.
    - **Riesgo asumido**: si Skyway no responde, quien administra un cliente
      no puede entrar en el panel de correo hasta que vuelva. El correo no
      depende de Skyway: los buzones siguen recibiendo y enviando, y «Mi
      buzón», el webmail y los dispositivos entran con la contraseña de cada
      buzón. En una avería larga, la administración del servicio gestiona a
      ese cliente con un acceso de emergencia o apaga la exigencia en
      Conexiones.
  - **También para la administración del servicio**, desde su primer acceso con
    la cuenta (`users.cuenta_at`), mientras haya una conectada y `adminSso`
    esté activo. Así conectar la cuenta no deja fuera a quien aún no ha
    comprobado que le abre el panel. A partir de ahí, su contraseña (también
    la de `MAILWAY_ADMIN_PASSWORD`) y sus llaves de este panel responden
    `nubimio_account_required`, y sus sesiones locales se cierran.
    - **Acceso de emergencia**: `mailway acceso <correo>` en el servidor
      (`tools/acceso-emergencia.ts`) muestra un enlace de un solo uso, válido
      10 minutos, que abre una sesión **local** de 2 horas. Es la vía con
      Skyway caído y la única para lo reservado a la sesión local: tokens de
      gestión, conexión con el motor, interruptores de la cuenta, reinicio de
      la puesta en marcha de un cliente (`onboarding-reset`) y datos de
      tráfico para una autoridad judicial (`/api/trafico`). No hay
      ninguna ruta que lo emita: ni el token de Skyway ni una sesión pueden
      conseguirlo. Quien ejecuta la orden ya es root en el servidor. Solo se
      guarda el hash del enlace, uno nuevo anula el anterior y la Actividad
      anota la emisión (`cuenta_nubimio.emergencia_emitida`) y el acceso
      (`via: "emergencia"`).
    - **Riesgo asumido**: sin Skyway y sin la terminal del servidor, la
      administración no puede entrar en el panel. El correo sigue
      funcionando.
- Límite de intentos: 8 fallos por IP y 10 por dirección de correo cada 10
  minutos (`429 rate_limited`). El contador por dirección es el que protege de
  verdad: la IP puede rotarse.
- Un correo inexistente, una contraseña incorrecta y un usuario deshabilitado
  reciben la misma respuesta: `401 bad_credentials`, «El correo electrónico o
  la contraseña no son correctos.».
- **Puesta en marcha**: con `MAILWAY_SETUP_TOKEN` (el instalador lo genera),
  crear el primer administrador exige ese token; así el primer visitante de un
  panel recién publicado no se queda con la instancia. Los intentos con un
  token incorrecto se limitan a 10 por IP cada 15 minutos (`429`).
- **Administrador desde el entorno**: `MAILWAY_ADMIN_PASSWORD` (con
  `MAILWAY_ADMIN_EMAIL`, o para el único administrador si falta) crea un
  administrador o fija su contraseña al arrancar (solo quien controla el
  entorno del panel). Mientras exista, es la contraseña de esa cuenta: vale
  al iniciar sesión aunque la de la base sea otra (se compara en tiempo
  constante, tras el límite de intentos, y la base se pone al día), el
  cambio desde el panel responde `409 password_managed_by_env` y
  `reset-password.js` se niega, para que la variable y el acceso no digan
  cosas distintas. A quien ya accede con su cuenta Nubimio no le abre el panel. Nunca modifica a un usuario que no sea administrador y la
  contraseña no se registra ni se anota en la Actividad. Quien la deja en las
  variables acepta que cualquiera con acceso a ellas (en Skyway, la
  administración de la plataforma) conoce esa contraseña.

### 3.2 Tokens de gestión

- `mwt_<prefijo>_<secreto de 256 bits>`; en la base de datos, solo el hash.
- Heredan los permisos de su usuario y se comprueban en **cada** petición:
  revocar el token, deshabilitar al usuario o cambiarle el rol surte efecto
  de inmediato.
- Un token **no puede** crear otros tokens, cambiar la contraseña del panel,
  conectar, cambiar o probar el motor de correo ni reiniciar la puesta en
  marcha de un cliente (`403 session_required`): un token filtrado no puede
  perpetuarse, dejar fuera al titular, desviar los secretos del motor (sección
  7) ni dejar de golpe sin correo los dispositivos de toda una empresa.
- Con `Authorization: Bearer` no se lee la cookie: una integración nunca
  actúa con la sesión de un navegador que comparta la petición.
- Caducidad opcional; máximo 25 activos por usuario; último uso (fecha e IP)
  visible en **Conexiones**.
- **Emparejado con Skyway** (`server/src/tools/emparejar.ts`): solo desde la
  terminal del servidor (`docker exec` en el contenedor del panel), sin
  ninguna ruta HTTP; quien la ejecuta ya es root en el servidor. Crea el token
  de administración «Skyway» sin caducidad y revoca antes los que hubiera
  activos con ese nombre de cualquier administrador (nunca los de un usuario
  de cliente), en una sola transacción. El token y, si la crea, la contraseña
  aleatoria del primer administrador solo salen por su salida estándar: no
  pasan por argumentos, registros ni auditoría, que anota cada paso como
  «Sistema» y sin secretos. El instalador pasa el token a Skyway por la
  entrada estándar y muestra la contraseña una sola vez. Con
  `--nombre-token` (el correo en un servidor aparte, `MAILWAY_EMPAREJADO_NOMBRE`
  en el instalador) emite y revoca solo los de ese nombre: puede lo mismo que
  el «Skyway», así que se revoca en **Conexiones** al apagar ese servidor.
- **Identidad del servidor desde el instalador**
  (`server/src/tools/identidad.ts`): también solo desde la terminal, tras un
  cambio de dominio o de IP que quien instala ha confirmado. Hace que Ajustes
  adopte los valores del entorno del panel (nombre del servidor, URL del
  webmail y del panel, IP) aunque se hubieran cambiado a mano; nada más.
  Sin confirmación, el panel solo adopta lo que nadie ha cambiado en Ajustes
  y avisa de lo demás (`modules/entorno.ts`). Su salida (nombres, URL e IP)
  no lleva secretos.

### 3.3 Claves de API

`mw_<prefijo>_<secreto>`; solo el hash en la base de datos; comparación en
tiempo constante; revocación inmediata (también se cierra su conexión SMTP y
se retira su credencial del motor). Solo valen en `/v1/send`.

- **Adjuntos**: lista cerrada de tipos (PDF, calendario, imágenes, texto,
  CSV, JSON y documentos de Office u OpenDocument), con la extensión del
  nombre comprobada contra el tipo y el contenido contra su firma: un
  ejecutable no sale etiquetado como PDF ni como `factura.pdf.exe`. El nombre
  se sanea (sin rutas, controles ni marcas de dirección como U+202E). Máximo
  5 adjuntos y 10 MB decodificados; la petición, 20 MB.
- **Idempotency-Key**: se guarda por clave de API, solo su hash, durante
  24 horas. Una clave nunca ve ni reutiliza la respuesta guardada de otra.
- **El cupo diario cuenta destinatarios** (`to` + `cc` + `bcc`, hasta 90 por
  envío), en el del plan y en el de la clave, reservados de forma atómica
  antes de enviar. Hasta la 1.8 contaba peticiones: con un plan de 1000
  envíos al día se podía llegar a 90 000 destinatarios.

### 3.4 Titulares de buzones

- La contraseña se comprueba **en el panel**, contra su propia copia del hash
  `$6$` de la contraseña principal, nunca pidiéndole al motor que autentique
  (sección 7). El panel calcula ese hash una sola vez, al dar de alta el buzón
  o cambiar su contraseña, y es el mismo que recibe el motor; la contraseña en
  claro no se guarda. Los buzones anteriores a la copia toman el hash de
  Stalwart 0.15 la primera vez que se comprueba su contraseña, al arrancar el
  panel, en el vigilante y con `motor.js capturar` antes de actualizar el
  motor. Sin copia y con un motor que ya no la da (0.16 o 1.x), la respuesta es
  `409 password_unverifiable`: hay que restablecer la contraseña del buzón.
- La suspensión que cuenta es la del panel (el buzón o su cliente): un buzón
  suspendido no entra en «Mi buzón» aunque el motor lo tenga activo (tras
  actualizar a 0.16, hasta que `motor.js provisionar` lo vuelve a suspender en
  él).
- 5 fallos por buzón y 20 por IP cada 15 minutos; los contadores sobreviven a
  un reinicio.
- La misma respuesta (`401 bad_credentials`, «La dirección de correo o la
  contraseña no son correctas.») para una dirección inexistente y para una
  contraseña incorrecta: no se revela qué direcciones existen. La web muestra
  en ambas pantallas de acceso (panel y «Mi buzón») el mismo texto, «El correo
  electrónico o la contraseña no son correctos.».
- Una **contraseña de aplicación** no sirve para entrar en «Mi buzón» ni para
  cambiar la contraseña principal: quien encuentre un móvil perdido no puede
  adueñarse del buzón. El panel las reconoce por un verificador irreversible
  (sección 6), también las que dejaron de funcionar al actualizar el motor.
- Máximo de **25 contraseñas de aplicación activas** por buzón, con la misma
  respuesta (`409 app_password_limit`) en el panel, en «Mi buzón» y en las
  integraciones: cada una es una puerta más al buzón, y decenas suelen indicar
  que no se revocan las antiguas. Las invalidadas por una actualización del
  motor ya no abren nada y no cuentan.
- Cambiar la contraseña cierra las demás sesiones de «Mi buzón» y borra la
  contraseña guardada en los enlaces de configuración.
- Suspender el buzón o su cliente corta las sesiones abiertas del portal.
- **Sesión de Roundcube**: 30 minutos sin actividad y cookies que mueren al
  cerrar el navegador. Con «Recordarme durante 7 días» (casilla sin marcar por
  defecto, `mailway_sesion`), 7 días fijos desde el acceso, con las cookies
  `roundcube_sessid` y `roundcube_sessauth` persistentes y los mismos
  atributos (`HttpOnly`, `Secure` por HTTPS, ruta y `SameSite` de la sesión).
  Durante esos días Roundcube conserva la contraseña cifrada en su sesión,
  como siempre; una contraseña cambiada o un buzón suspendido cierran la
  sesión en la siguiente petición, igual que salir. Nada amplía el plazo:
  pasado, se vuelve a escribir la contraseña. Bulwark tiene su propio
  «Recordarme» (sección 7).

### 3.5 Llaves de acceso (passkeys)

Usuarios del panel y titulares pueden entrar con una **llave de acceso**
(WebAuthn) en lugar de la contraseña: Proton Pass, 1Password, Bitwarden, el
llavero de iCloud, el gestor de Google, Windows Hello o una llave física. La
contraseña sigue valiendo. Código en `server/src/modules/llaves.ts`
(verificación con `@simplewebauthn/server`).

- **Verificación del usuario obligatoria** (PIN, huella o cara) al registrar y
  al entrar: sin ella, tener el dispositivo un momento bastaría para entrar.
- **Ligadas al nombre**: el RP ID es el host de la petición, y solo se
  aceptan el del panel de la instancia (`panelUrl`) y los paneles de marca
  blanca activos, siempre por https (en desarrollo, también `localhost`). El
  navegador firma su origen real; una web que imite al panel no puede usar
  las llaves del panel. Una llave registrada en `panel.cliente.es` no sirve en
  el panel de la instancia ni al revés: cada llave muestra dónde funciona.
  Tras cambiar `panelUrl`, los nombres anteriores (los 5 últimos, ajuste
  `panel_hosts_anteriores`) solo admiten **acceder** con las llaves que ya
  estaban registradas en ellos, nunca registrar otras; sirven mientras ese
  nombre siga llevando al panel (junto a Skyway, que conserva sus dominios).
  Quien controle un nombre anterior podría pedir esas llaves desde su propia
  web, así que, si un dominio anterior deja de ser tuyo, retíralo antes del
  servicio del panel en Skyway: sin esa ruta, Traefik no lleva ninguna
  petición con ese nombre al panel.
- **Desafíos de un solo uso** (5 minutos), ligados al propósito, al nombre, al
  origen y, al registrar, a la persona que lo pidió. Se borran también si la
  comprobación falla.
- **Sin enumeración**: entrar no pide el correo; el gestor ofrece sus llaves de
  ese nombre (llaves «descubribles») y una llave desconocida recibe
  `401 passkey_unknown` sin decir de quién podría ser.
- Límite: 20 fallos por IP cada 10 minutos (`429`), aparte del de contraseñas.
- El contador de firmas se guarda en cada acceso (detecta copias de llaves que
  no se sincronizan).
- Máximo 10 llaves por persona. Añadir, renombrar y borrar exige la sesión del
  panel o de «Mi buzón»: un token de gestión no puede añadirse una llave
  (`403 session_required`). Las altas y bajas se anotan en la Actividad
  (`auth.passkey_added`, `portal.passkey_added`…), y la entrada con llave como
  `auth.login` o `portal.login` con `via: "llave"`.
- Una llave de un titular no abre el panel ni al revés (tablas y desafíos
  distintos).
- **Los restablecimientos eliminan las llaves.** Quien roba una contraseña
  puede registrarse una llave con ella, y la llave no depende de la
  contraseña: hasta la 1.8 seguía entrando (y creándose contraseñas de
  aplicación desde «Mi buzón») después de que la víctima o la administración
  restablecieran la contraseña. Ahora eliminan todas las llaves del buzón o
  del usuario, además de cerrar sus sesiones:
  - en un buzón, el restablecimiento desde el panel
    (`POST /api/mailboxes/:id/password`), el reinicio de su configuración
    (`setup-reset`), el de la puesta en marcha del cliente
    (`onboarding-reset`) y el correo de configuración que genera una
    contraseña nueva; con las llaves se cierran las sesiones del webmail
    abiertas con ellas y los enlaces para añadir una desde el webmail;
  - en un usuario del panel, el `PATCH` con contraseña nueva, el uso del
    enlace para restablecerla, la invitación aceptada por un usuario que ya
    existía y `reset-password.js` desde la terminal.

  Cuando el propio titular o usuario cambia su contraseña con su sesión
  (`/api/portal/password`, `/api/auth/password`), elige si las elimina con la
  casilla «Eliminar también mis llaves de acceso» (`cerrarLlaves`): si la
  cambia por rutina, sus llaves siguen. El cambio desde Roundcube
  (`/api/webmail/password`) no las toca: no tiene esa opción, y lo hace quien
  ya está dentro del webmail. La administración y el cliente dueño ven las
  llaves de un buzón y de un usuario del panel y las eliminan, una o todas
  (`GET`/`DELETE /api/mailboxes/:id/llaves[/:llaveId]` y
  `/api/clients/:id/users/:userId/llaves[/:llaveId]`; en la ficha del buzón,
  «Llaves de acceso», y en la pestaña «Usuarios» del cliente). Añadirlas sigue
  siendo solo de cada persona con su sesión.

**Webmail (Roundcube y Bulwark) con llave.** Los dos webmail entran en el
motor con usuario y contraseña. El botón «Usar llave de acceso» del acceso al
webmail (en Roundcube, el complemento `mailway_llave`; en Bulwark, su
pasarela, `deploy/bulwark/nginx/mailway.js`) guarda un estado aleatorio en
ese navegador y lleva al titular a `/mi-buzon/correo-web` del «Mi buzón» que
corresponde a ese webmail (el panel de marca blanca del cliente o el de la
instancia; Bulwark lo indica con `webmail=bulwark`). Tras comprobar la llave,
el panel:

- solo continúa si el webmail es de ese tipo y del titular: con Roundcube,
  uno de Roundcube de su cliente o el general de la instancia; con Bulwark,
  uno propio de su cliente servido por Bulwark (nunca el de otro cliente ni
  el general, que es Roundcube). Roundcube dentro de Bulwark (`/roundcube/`)
  no ofrece la llave: el panel no le da su «Mi buzón». Sin el estado,
  `400 passkey_state`;
- crea en el motor una **contraseña de aplicación temporal** solo para esa
  sesión (no aparece entre las del titular ni cuenta para su máximo) y
  devuelve la vuelta a ese mismo nombre (en Bulwark, `/_mailway/llave`) con
  un **código de un solo uso de 2 minutos** y el mismo estado;
- el complemento o la pasarela comprueba que el estado coincide con el que
  guardó (sin eso, un enlace preparado por otra persona haría entrar a la
  víctima en el buzón de quien lo preparó) y canjea el código de servidor a
  servidor, con `X-Mailway-Token`. La pasarela de Bulwark, que atiende los
  webmail de todos sus clientes, dice además por qué nombre le llegó
  (`host`): el código **solo se canjea en el webmail para el que se abrió**,
  y en otro responde como un código que no vale y no lo gasta. El secreto
  sale una sola vez y se borra de la base al canjearlo; hasta entonces está
  cifrado con la clave maestra. El acceso se anota como
  `webmail.login_passkey` (con `webmail: "bulwark"` en Bulwark).

La contraseña temporal se retira del motor al salir del webmail, a las
12 horas (a los 7 días si el titular marcó «Recordarme durante 7 días»: solo
la puede pedir el canje, de servidor a servidor, y Roundcube la recorta a ese
plazo diga lo que diga el panel), al cambiar o restablecer la contraseña del buzón, al borrar la llave
con la que se abrió, al suspender el buzón o su cliente y al abrir más de 10
a la vez (la más antigua). El vigilante reintenta las retiradas que fallaron
con el motor caído. Como mucho, quien robara la cookie del webmail tendría
una contraseña que caduca sola y que el titular puede cortar cambiando la
suya.

**Añadir una llave desde el webmail.** Una llave del webmail solo sirve si se
registra en el «Mi buzón» al que ese webmail manda a entrar, y el titular está
en otro nombre (el del webmail). Por eso «Añadir llave de acceso» en Roundcube
(complemento `mailway_llave`, aviso desplegable y Configuración → Preferencias)
no registra nada allí:

- el servidor de Roundcube presenta al panel, con `X-Mailway-Token`, el
  usuario y la **contraseña de la sesión**, que el panel comprueba en local
  contra la copia del hash (nunca pidiendo al motor que autentique) y con el
  mismo límite de fallos por buzón que el cambio de contraseña desde el
  webmail. El token solo no basta: quien lo tuviera no podría añadirse una
  llave en un buzón ajeno. Una contraseña de aplicación, o la temporal de una
  sesión abierta con llave, no sirve (`403 app_password`);
- el panel solo lo ofrece si ese webmail es uno de Roundcube del titular (o el
  general) y su «Mi buzón» va por https, y devuelve un enlace a
  `/mi-buzon/anadir-llave` con un **código de un solo uso de 10 minutos** en el
  fragmento (`#codigo=…`: no llega a registros ni a `Referer`). Se guarda solo
  su hash;
- la página registra la llave con ese código, sin abrir sesión de «Mi buzón»:
  solo vale en el nombre desde el que se pidió, para una llave, y deja de valer
  al usarse, al caducar, al cambiar la contraseña del buzón y al suspender o
  borrar el buzón o su cliente. Un código que no vale cuenta como fallo por IP
  (el límite de las llaves). El alta se anota como `portal.passkey_added` con
  `via: "correo-web"`.

El panel y «Mi buzón» ofrecen lo mismo con un aviso desplegable a quien no
tiene ninguna llave en ese nombre; ahí la llave se registra con la sesión
abierta, como desde la tarjeta «Llaves de acceso».

## 4. Autorización y aislamiento entre clientes

- Cada ruta declara su nivel: `requireAuth`, `requireAdmin`,
  `requireClientAccess(clientId)`, `requireSession` o `requireAdminSession`
  (cambiar la conexión con el motor y reiniciar la puesta en marcha de un
  cliente: sesión de administración, nunca un token). Un usuario de cliente
  recibe `403` al pedir un recurso de otro cliente, exista o no, sin poder
  enumerar identificadores.
- **Propiedad de los dominios**: nadie crea buzones ni alias en un dominio sin
  probar que es suyo (MX hacia el servidor o TXT `_mailway.<dominio>` =
  `mailway-verificacion=<token>`; si no, `409 domain_ownership_pending`). Se
  aplica también a la administración y a los tokens. Una zona de Cloudflare solo
  prueba la propiedad si está activa: cualquiera puede añadir un dominio ajeno
  a su cuenta de Cloudflare, pero no activarlo. La única excepción es el modo
  demostración: solo con `MAILWAY_DEMO=1` (no con el motor «demo» elegido en
  el asistente, que puede pasar a Stalwart sin reiniciar), quien tiene acceso
  al cliente puede simular la propiedad; queda anotada y, al arrancar sin
  `MAILWAY_DEMO`, vuelve a quedar pendiente, así que un motor real nunca
  hereda un dominio ajeno dado por comprobado.
- **La propiedad, antes del alta** (`modules/propiedadprevia.ts`): un cliente,
  o un token de administración con `soloCliente=1`, no crea un dominio sin
  demostrar que es suyo (`409 domain_ownership_required`). Aquí el MX no vale:
  quien se fue pudo dejarlo apuntando a este servidor. Tampoco una zona de una
  cuenta de Cloudflare de la instancia. No hay variable de entorno que lo
  desactive; solo queda fuera la demostración. `altaDeDominioSinCerrojo` exige
  que quien la llame diga si está comprobada: una vía nueva que lo olvide no
  compila, y sin comprobar no crea nada.
- **El TXT lleva el cliente**: el token es HMAC(clave maestra,
  `propiedad:<dominio>:<cliente>`). El registro que un cliente deja publicado al
  irse no sirve a otro para dar de alta el dominio, verificarlo, crear buzones
  ni desviar su correo (`test/propiedad-previa.test.ts`). `domains.propiedad_ref`
  guarda con qué cliente se calcula; vacío, es el TXT anterior, sin cliente
  (dominios ya comprobados y altas de la administración).
- **Un dominio dado de alta existe en el motor**, también sin la propiedad
  comprobada (solo lo da de alta así la administración): con Stalwart 0.16 sus
  claves DKIM y los registros que hay que publicar solo existen así. Para Stalwart, un dominio que existe es local
  para todo el servidor (rechaza con «550 Mailbox does not exist» cualquier
  dirección que no tenga y entrega en local las demás), así que dar de alta
  gmail.com (o el dominio de otro cliente) afectaría al correo que los demás
  clientes del servidor le envían. Lo limitan la propiedad, que se exige a los
  clientes antes del alta y a todos para cualquier buzón o alias, y, con la 0.15, la recepción en otro proveedor
  (siguiente punto), que devuelve ese correo a su MX en cuanto se mide. Está
  en los límites conocidos de `docs/PLAN.md`; la rama del cambio de dominio
  lo retrasaba hasta el primer buzón, pero solo funcionaba con la 0.15.
- **Dominios con el correo en otro proveedor**: aunque el dominio tenga buzones
  aquí, mientras su MX público apunte a otro servidor, lo que se envía desde
  este servidor a sus direcciones sale por ese MX y no se entrega en local
  (véase «Recepción en otro proveedor» en `INTEGRACIONES.md`). Así, preparar
  un traslado o tener solo el envío en Mailway no desvía el correo que se
  envía desde aquí. Límite conocido: el correo de Internet que llega a un
  alias de otro dominio de este servidor y reenvía a un buzón de ese dominio
  se entrega en el buzón de aquí (Stalwart no distingue en la cola un
  destinatario que viene de un alias); el formulario de alias lo avisa.
- **Recepción cerrada de un cliente**: solo la administración la cierra o la
  abre (`PATCH /api/clients/:id`, `receptionClosed`), y solo con el cliente
  suspendido. El rechazo es en la fase RCPT, antes de recibir el mensaje: no
  se guarda ni se devuelve nada a un remitente falsificado. Las condiciones del
  motor se escriben con los dominios ya validados en el alta.
- **Marca blanca y cambios de IP**: la comprobación del DNS de un dominio
  propio acepta un CNAME al servidor de correo o un A a una IP del servidor
  (la de Ajustes o las del nombre del servidor de correo). Ampliarla no abre
  nada: quién puede dar de alta un nombre lo decide la regla de propiedad.
- **Destinos de alias**: solo buzones del mismo cliente o direcciones
  externas; una dirección de un dominio de la instancia que no existe se
  rechaza en lugar de salir a Internet. Solo cuenta como dominio de la
  instancia uno con la propiedad comprobada: si alguien da de alta gmail.com
  (o el dominio de otro) sin probarla, sus direcciones siguen siendo destinos
  externos para todos los clientes, y borrarlo después no quita esos
  reenvíos de ningún alias (solo se retiran los destinos que eran buzones
  del dominio borrado).
- **Remitente de las claves**: siempre un buzón del mismo cliente; el `From`
  no se puede cambiar.
- **Correo de configuración** (`POST /api/mailboxes/:id/setup-email`): solo
  para un buzón del propio cliente, activo, de un cliente no suspendido
  (`403 client_suspended`, como la API de envío) y de un dominio con la
  propiedad comprobada. Sale de `configuration@<dominio>`, una cuenta oculta
  del motor por dominio que no es un buzón del cliente: no aparece en los
  listados ni cuenta para el plan, no entra en «Mi buzón» y su contraseña
  (aleatoria, de 32 caracteres) solo la conoce el panel y no se devuelve
  nunca. La parte local `configuration` está reservada: nadie, tampoco la
  administración, crea un buzón ni un alias con ella (`400 reserved_address`),
  y ningún alias puede reenviar a la cuenta oculta (no es un buzón). Si ya
  existe un buzón o alias `configuration@` anterior a la reserva, no se envía
  (`409 configuration_sender_taken`): enviar desde él sería suplantarlo.
  Límites: 5 por buzón y 50 por cliente cada hora, contando también los
  fallidos (`429 too_many_setup_emails`). La contraseña del titular solo
  cambia cuando no queda otra: se reutiliza el enlace vigente (más de 24 horas
  de validez, recuperable y con la contraseña si se pide); si se pide sin
  contraseña, nunca se envía un enlace que la lleve; y si hay que generar una,
  se hace después de comprobar el remitente, para que un error previo al envío
  no deje al titular sin acceso. La respuesta, el registro de envíos y la
  actividad (`mailbox.setup_email_sent` / `_failed`) nunca llevan la URL, el
  token ni la contraseña; solo la dirección de destino.
- **Reiniciar la puesta en marcha** (`POST /api/clients/:id/onboarding-reset`):
  solo la administración con sesión del panel (`requireAdminSession`); ni el
  propio cliente ni un token de gestión, tampoco el de administración. Recorre
  solo los buzones de los dominios de ese cliente y salta los suspendidos.
  Las contraseñas nuevas no se devuelven, no se guardan en ningún enlace y no
  aparecen en la actividad (`client.onboarding_reset`, una sola anotación con
  los recuentos). Los errores inesperados del motor no se devuelven tal cual.
- **Enlace de bienvenida para un usuario que ya existe**: solo si es un
  usuario (rol `client`) del mismo cliente, comparando el correo sin
  distinguir mayúsculas; aceptarlo equivale a un restablecimiento de la
  administración (contraseña nueva, cuenta habilitada, demás sesiones
  cerradas). El correo de la administración o de otro cliente se rechaza al
  crear el enlace y, otra vez, al aceptarlo (`409 user_exists`, sin sesión y
  con el enlace aún pendiente), por si ha cambiado de manos entretanto. No da
  a la administración nada que no tuviera: ya podía restablecer esa
  contraseña.
- **Formularios de contacto**: el buzón destinatario es del mismo cliente y de
  un dominio con la propiedad comprobada (también para la administración); un
  cliente no ve, edita ni elimina los formularios de otro.
- **Marca blanca**: solo subdominios de un dominio de correo del mismo cliente
  con la propiedad comprobada (no basta con que esté activo), sin prefijos
  reservados ni nombres de la instancia.
- **Cloudflare**: un cliente solo usa sus cuentas; las de la instancia (el
  token del operador, también la que deja el instalador), solo la
  administración. Ni siquiera una cuenta de la instancia que la administración
  dejó asociada al dominio al aplicar su DNS sirve después al cliente: si
  sirviera, le bastaría con dar de alta un subdominio de una zona del operador,
  esperar a que la administración aplicara su DNS una vez y, desde entonces,
  reescribir esa zona (con `replaceConflicts`, incluso su MX). `soloCliente=1`
  fuerza esta regla aunque llegue un token de administración: en el plan y la
  aplicación del DNS de un dominio, en el alta con `autoDns: true`, en el DNS
  de un dominio de marca blanca y en el listado, la conexión y el borrado de
  cuentas; las rutas que solo trabajan con la cuenta de la instancia (DNS de
  la plataforma y certificado del motor) responden
  `403 cloudflare_instance_admin_only`.
  **Única excepción: el registro del dominio de marca blanca.** Para él vale
  la cuenta con la que se aplicó el DNS del dominio de correo del que cuelga,
  aunque sea de la instancia y actúe el cliente (o Skyway con
  `soloCliente=1`). No abre ninguna zona nueva: la administración ya escribió
  en ella para ese mismo dominio del mismo cliente, el nombre es un subdominio
  suyo con la propiedad comprobada, el registro tiene un valor fijo (CNAME al
  servidor de correo o A a su IP) y con esa cuenta nunca se reemplaza lo que
  haya, ni pidiéndolo (`replaceConflicts` se ignora). Una zona del operador
  cuyo DNS no aplicó la administración para ese cliente sigue cerrada a todo
  lo que pida alguien.
  **El webmail automático (`webmail.<dominio>`)**, que Mailway crea y retira
  solo, sin que nadie lo pida, puede usar además las cuentas de la instancia,
  pero solo en la zona del propio dominio de correo (o una que lo contenga),
  con su propiedad comprobada: si no, un dominio cuyo DNS no se aplicó desde
  Mailway (a mano o desde Skyway) se quedaba sin webmail aunque la cuenta del
  operador viera su zona. Con ella solo crea el registro si falta (nunca
  modifica ni reemplaza uno existente) y, al desactivar el automático del
  cliente, solo borra el suyo (con el comentario de la instancia y apuntando
  aquí). No abre nada que el cliente no controle ya: la propiedad se prueba
  con un TXT propio del dominio o con su MX hacia este servidor, así que quien
  la ha probado decide ya el DNS de ese dominio; el nombre es fijo, cuelga de
  ese dominio y tiene un valor fijo. Una zona de la instancia más específica
  que ese dominio (`webmail.<dominio>` como zona propia) no se usa.
- **Webmail detrás del proxy de Cloudflare**: el registro del webmail de
  marca blanca se crea con proxy. Como el DNS público devuelve entonces IP de
  Cloudflare, la comprobación pregunta a Cloudflare (con la misma cuenta, solo
  lectura) si el registro apunta de verdad a este servidor; sin una cuenta que
  vea la zona, el dominio no se publica en Traefik. El webmail solo toma la IP
  del visitante de `CF-Connecting-IP` cuando quien conectó con Traefik es una
  IP de Cloudflare: el servidor tiene la IP pública y cualquiera podría enviar
  esa cabecera directamente. Queda el límite habitual de fiarse de los rangos
  de Cloudflare: quien consiga llegar desde una IP de Cloudflare (un Worker u
  otra zona de Cloudflare apuntada al servidor) puede elegir esa IP. Solo
  cambia la IP anotada en la sesión y en los registros; no da acceso a nada.
- **Dominios en zonas del operador**: si la administración escribió el DNS de
  un dominio con una cuenta de la instancia, sus registros (MX, TXT de
  verificación) siguen en la zona del operador aunque el dominio se borre, y
  probarían la propiedad a cualquiera que lo diera de alta. El dominio queda
  reservado al cliente para el que se escribió (`cloudflare_reservas`): otro
  cliente, o Skyway con `soloCliente=1`, recibe `409 domain_reserved`. Solo la
  administración (sin `soloCliente`) puede darlo de alta para otro cliente, y
  entonces la reserva pasa a ese cliente. Al actualizar desde la 1.0, que ya
  escribía en esas zonas sin reservar nada, la migración
  `008-reservas-de-cloudflare` reserva a su cliente los dominios que siguen en
  la base con el DNS aplicado con una cuenta de la instancia, o con una cuenta
  ya desconectada (no se sabe si era la del operador). Los dominios borrados
  antes de actualizar no se pueden reconstruir: sus registros siguen en la
  zona y nada impide a otro cliente darlos de alta. Para cerrarlo, busca en
  las zonas del operador los registros que la 1.0 marcó con el comentario
  `Mailway` (MX y TXT `_mailway.`) de dominios que ya no estén en el panel, y
  bórralos.
- **El alta automática solo crea** (`autoDns`, y el registro del webmail de
  marca blanca al darlo de alta o al comprobarlo): no modifica ni borra ningún
  registro existente, ni para activarle el proxy; las actualizaciones (SPF, proxy, registros propios) solo
  las aplica «Aplicar» tras revisar el plan, y solo sobre registros con el
  comentario exacto de esta instancia.
- **Lo que el cliente no ve de la administración**: las notas internas del
  cliente (`notes`: acuerdos, incidencias, precios) solo las recibe la
  administración, y en **Actividad** no ve el correo ni la IP de quien
  administra (el campo `ip` llega vacío), ni tampoco la IP de un usuario que
  ya no existe, que podía serlo. Sí ve las IP de sus propios usuarios y de los
  titulares de sus buzones.
- **Cada webmail de marca, solo para su cliente**: `webmail.<dominio>` (y
  cualquier nombre de tipo «webmail» de un cliente) solo admite los buzones de
  ese cliente; la dirección general del webmail del servidor sigue abierta a
  todos. No es lo que protege el correo (cada buzón solo ve lo suyo, con su
  contraseña): es que una empresa no vea a gente de otra accediendo por su
  dirección y con su marca. Lo pregunta el webmail al panel
  (`POST /api/webmail/acceso`, con el secreto compartido `X-Mailway-Token`)
  **después** de que el motor acepte la contraseña, así que no sirve para
  averiguar qué direcciones son de otro cliente: con una contraseña mala la
  respuesta es la de siempre. Roundcube lo hace en el complemento
  `mailway_acceso` (al acceder y una vez en cada sesión ya abierta); la
  pasarela de Bulwark, en `/api/auth/verify`, `/stalwart-context` y
  `/session` (`bulwark/nginx/mailway.js`). El nombre se normaliza como lo
  publica Traefik (mayúsculas, puerto, punto final). Si el panel no responde,
  los dos dejan pasar: el webmail nunca depende del panel para funcionar, y
  lo que se pierde mientras tanto es esta separación de marcas, no el
  aislamiento del correo.
- **Límites del plan** en el servidor, con las altas de cada cliente en fila
  (`core/locks.ts`): ni las peticiones simultáneas superan el plan. Los envíos
  por API se cuentan por cliente, sumando todas sus claves.
- **Skyway** trabaja con un token de administración, así que el aislamiento
  entre proyectos lo impone Skyway: comprueba cada dominio y buzón contra el
  resumen del cliente vinculado antes de actuar.

## 5. CSRF e IP real

- Las peticiones mutantes (`POST`, `PUT`, `PATCH`, `DELETE`) a `/api/` que
  llegan con cookie y que el navegador marca como de otro sitio
  (`Sec-Fetch-Site`, o `Origin` distinto del host) se rechazan con
  `403 cross_site_request`. `SameSite=Lax` no basta cuando otra aplicación
  del mismo servidor comparte sitio. Quedan fuera las peticiones con
  `Authorization`, las rutas públicas y la del webmail, que no usan la cookie
  del panel.
- `MAILWAY_TRUST_PROXY` (por defecto `1`: un salto, el Traefik) decide qué
  parte de `X-Forwarded-For` se cree. Con `true`, cualquiera podría elegir su
  IP en cada intento y esquivar los límites. Cámbialo solo si hay más proxies
  delante.
- Con un número de saltos se da por bueno lo que diga quien conecta con el
  panel, sea cual sea su IP: su `X-Forwarded-For` y también
  `X-Forwarded-Proto` y `X-Forwarded-Host`, de donde sale la URL pública
  cuando no está configurada. Por eso el puerto del panel no se expone fuera
  de Traefik: con Skyway no se publica y el despliegue autónomo lo publica en
  `127.0.0.1`. Si tuviera que quedar accesible desde fuera, indica en su lugar
  la IP o la red del proxy (`MAILWAY_TRUST_PROXY=172.18.0.0/16`, p. ej.): así
  esas cabeceras solo valen cuando llegan de él.
- **Tamaño de los cuerpos**: 5 MB por petición (20 MB en `/v1/send`) y, como
  máximo, 20 000 elementos entre todas sus listas y las claves de sus objetos
  (`superaTopeElementos`, en `preValidation` para todas las rutas). zod 3
  valida cada elemento de una lista aunque pase de su `.max()` (aviso
  GHSA-mrhx-c7xc-m3w5): un cuerpo de 5 MB lleno de elementos ocupaba unos
  700 MB de memoria antes de responder. Se rechaza con
  `400 demasiados_elementos` antes de llegar a la ruta, así que tampoco gasta
  cupo de envío.

### Cabeceras de seguridad

`core/cabeceras.ts` las pone en todas las respuestas del panel, salvo donde la
ruta ya trae la suya: CSP de origen propio, `frame-ancestors 'none'` y
`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin` y, sobre
HTTPS, HSTS de seis meses sin `includeSubDomains` (el panel también se sirve en
dominios de clientes). El motivo principal son los marcos: una web de otro
subdominio de la casa cuenta como el mismo sitio para la cookie `SameSite=Lax`.
Las fotos, las imágenes de marca y la página de resultado de los formularios
conservan su propia política.

El webmail general (`WEBMAIL_HOSTNAME`) sin Bulwark y los de marca con Roundcube no pasan por
el panel ni por la pasarela de Bulwark: su HSTS de un año lo pone el Apache del
propio webmail (`deploy/roundcube/cabeceras.conf`), que también retira
`X-Powered-By`. Los de marca con Bulwark, y el general cuando Bulwark está
activo, lo llevan de su pasarela.

## 6. Secretos

- **Clave maestra** (`MAILWAY_SECRET` o `/data/.secret`): firma sesiones, cifra
  secretos y deriva los tokens de verificación de propiedad. **No la cambies**
  en una instalación en uso: invalidaría sesiones, tokens de gestión, claves de
  API, enlaces, los secretos cifrados y los TXT de verificación.
- **Cifrado en reposo** (AES-256-GCM) de lo que hay que recuperar: contraseña
  del motor, tokens de Cloudflare, credencial SMTP de cada clave de API y de
  cada formulario, secreto de Turnstile de un formulario, contraseña opcional
  de un enlace de configuración, contraseña de la cuenta remitente
  `configuration@` de cada dominio, contraseña del proveedor anterior de un
  traslado de correo abierto (sección 12 ter).
- **Copia del hash `$6$`** (sha512-crypt) de la contraseña principal de cada
  buzón (`credenciales_buzon`), cifrada además con la clave maestra: una copia
  de la base de datos sin esa clave no sirve para atacar los hashes sin
  conexión. Si la clave cambia, la copia deja de poder leerse y se vuelve a
  tomar del motor (0.15) o hay que restablecer la contraseña.
- **Verificador `$6$`** de cada contraseña de aplicación (irreversible), solo
  para reconocerla y rechazarla donde hace falta la principal. No permite
  recuperarla: las contraseñas de aplicación, como las demás, se muestran una
  sola vez.
- **Solo hash** (HMAC-SHA256 con la clave maestra) de lo que no hay que
  recuperar: sesiones, tokens de gestión, claves de API, tokens de enlaces.
- Contraseñas, tokens y claves se devuelven **una sola vez**. Los bloques
  listos para copiar que acompañan a una clave de API o a una contraseña de
  aplicación viajan solo en esa respuesta (`Cache-Control: no-store`) y no se
  pueden regenerar; el secreto solo aparece en las líneas de `.env`. Los tokens de
  Cloudflare nunca se vuelven a mostrar (solo sus últimos caracteres). La
  contraseña del motor no sale del servidor: el asistente conecta el motor del
  entorno sin enviarla al navegador, y los mensajes de error se depuran de
  ella. Para cambiar la URL, el usuario o el servidor SMTP del motor hay que
  escribirla de nuevo (sección 7).
- La actividad nunca guarda secretos; las acciones hechas con un token llevan
  su nombre (`via: token:<nombre>`).
- `deploy/.env` contiene todos los secretos del despliegue: permisos 600 y
  copia de seguridad cifrada. Con Bulwark, también sus dos secretos (sección
  7, «Bulwark»). Las copias externas de Skyway lo guardan cifrado con el
  resto, y el inventario que les da `deploy/copias.sh` solo lo nombra: nunca
  muestra ningún valor suyo.

## 7. El motor de correo

- **API de gestión**: el puerto 8080 no se publica en el host; el panel la usa
  por la red `skyway-edge` y el instalador por la red interna. Traefik publica
  la web del motor en `https://mail.<dominio>` a través de la pasarela del
  motor (más abajo), protegida por la contraseña de administración del motor:
  usa una larga y aleatoria (el instalador la genera). En la instalación
  autónoma sin proxy propio, lo publicado en `127.0.0.1:8080` también es la
  pasarela.
- **Conexión del panel con el motor**: conectarlo, cambiarlo o probarlo
  (`POST /api/setup/engine`, `PUT /api/settings/engine`,
  `POST /api/settings/engine/test`) exige la sesión de un administrador, no
  vale un token de gestión (`403 session_required`), y, si cambian la URL, el
  usuario o el servidor SMTP, escribir de nuevo la contraseña del motor
  (`400 engine_password_required`). Si bastara un token, uno filtrado podría
  hacer que el panel enviase la contraseña guardada, o las credenciales SMTP de
  las claves de API, a un servidor ajeno. La URL solo admite `http(s)` y sin
  usuario ni contraseña incrustados.
- **Versión del motor**: el panel averigua si habla con Stalwart 0.15 (API
  REST) o con 0.16 o 1.x (JMAP) preguntando al propio motor con su usuario de
  administración (`/jmap/session` y, si no anuncia la gestión de 0.16,
  `/api/principal`). Entre 0.16 y 1.x, que se gestionan igual, distingue la
  serie por los nombres de sus ajustes (`x:Http/get`, y si no basta,
  `x:Exchange/get`), y la vuelve a leer en cada comprobación: un motor
  migrado con el panel en marcha se nota sin reiniciarlo. Unas credenciales
  rechazadas dan `502 engine_auth_failed`, nunca se toman por otra versión.
- **Rutas desconocidas**: un HTTP 404 del motor se trata como un error
  (`engine_error`), nunca como «el elemento no existe»; si no, los borrados
  darían por buena una eliminación que el motor no ha hecho y los buzones
  seguirían recibiendo correo. Antes, el panel vuelve a averiguar la versión
  (el motor puede haberse actualizado con el panel en marcha) y repite la
  operación una sola vez, y solo si la versión ha cambiado: así no se repite
  una escritura que el mismo motor ya rechazó.
- **Bloqueo automático**: Stalwart bloquea para siempre una IP tras 100 fallos
  de autenticación al día y al instante ante rutas típicas de escáneres
  (`*.php`, `/wp-*`…). Por eso:
  - el panel **nunca** pide al motor que autentique contraseñas de titulares
    (portal, enlaces, webmail): las verifica en local, contra su copia del
    hash (sección 3.4). Hasta Stalwart 0.15 bastaba con leer el hash del
    motor, pero 0.16 lo devuelve enmascarado; la copia evita volver a
    autenticar contra el motor, que con unos cuantos errores tecleando
    bloquearía la IP del webmail o del proxy para todos y serviría de oráculo
    de contraseñas sin el límite de intentos del panel. Con 0.15, si la copia
    no coincide con lo que guarda el motor (un cambio hecho fuera del panel),
    se vuelve a leer del motor; con 0.16, los ajustes recomendados quitan a
    los usuarios del motor el autoservicio de contraseñas, contraseñas de
    aplicación y claves de API, para que nadie las cambie fuera del panel, y
    Ajustes comprueba que siga así;
  - el motor exime de su bloqueo **solo** la red interna `mailway-internal`
    (`10.203.53.0/24`), por la que llega el webmail, cuyos usuarios comparten
    IP. La red del proxy no se exime: por ella entra Internet;
  - `http.use-x-forwarded=true` hace que el motor vea la IP real de quien llega
    por Traefik, en lugar de bloquear la IP de Traefik para todos. Stalwart
    toma la **primera** dirección de `X-Forwarded-For` (y antes, la de
    `Forwarded: for=`), que es la que escribe el cliente si nadie la
    sustituye: por eso el motor no recibe nunca esas cabeceras tal como
    llegan (los dos puntos siguientes);
  - **la pasarela del motor** (`mailway-mail-gw`, nginx, `deploy/motor/pasarela`,
    con las dos series del motor) se pone entre Traefik y todas las rutas HTTP
    del motor: el servicio de Traefik del motor apunta a ella
    (`loadbalancer.server.url`), no al motor. Calcula la IP real como la
    pasarela de Bulwark (tabla de abajo) y entrega al motor **una sola**
    dirección en `X-Forwarded-For` y en `X-Real-IP`, sin `Forwarded`,
    `CF-Connecting-IP` ni `True-Client-IP`. Así el motor ve la IP real aunque
    Traefik conserve la cabecera que trae la petición, que es lo que hace si
    confía en los rangos de Cloudflare (`forwardedHeaders.trustedIPs`, para
    que las aplicaciones de Skyway vean al visitante): sin la pasarela, una
    petición enviada a través de Cloudflare con
    `X-Forwarded-For: <IP de la red interna>` se hacía pasar por la red exenta
    y podía probar contraseñas sin límite (`deploy/prueba-pasarela.sh` lo
    reproduce sin la pasarela y comprueba que con ella el motor bloquea la IP
    real, con un Traefik que confía en Cloudflare y otro que no). Solo está
    en la red de Traefik: nunca entra al motor por la red exenta. Todo lo
    demás pasa tal cual (rutas, DAV, subidas de JMAP sin tope propio, el push
    por EventSource y WebSocket); solo anota las respuestas de error, con la
    IP real y sin la cadena de consulta ni cabeceras;

    | Petición que llega de Traefik | IP para el motor |
    |---|---|
    | Último salto ajeno a Cloudflare | ese salto (lo escribe Traefik) |
    | Último salto de Cloudflare con un salto anterior (Traefik con `trustedIPs`) | el salto anterior (lo añade Cloudflare); nada de su izquierda |
    | Último salto de Cloudflare, sin salto anterior (Traefik de Skyway) | `CF-Connecting-IP` |
    | Último salto de Cloudflare sin datos del visitante | el nodo de Cloudflare |
    | Conexión desde fuera de las redes de Docker | la suya, sin creer cabeceras |

    Queda el límite habitual de fiarse de los rangos de Cloudflare: quien
    llegue desde una IP de Cloudflare (un Worker u otra zona apuntada al
    servidor) aparece con esa IP de Cloudflare, nunca con una de la red
    exenta;
  - Traefik **borra además la cabecera `Forwarded`** antes de llegar a la
    pasarela (middleware `mailway-mail-sin-forwarded`, en
    `deploy/motor/*/compose.yml`, encadenado en cada router del motor), como
    defensa en profundidad: Traefik solo reescribe las `X-Forwarded-*`. La CI
    comprueba que el middleware sigue en cada router y que el servicio del
    motor es la pasarela, con los dos motores.
- **Compromiso conocido**: con `http.use-x-forwarded=true`, un contenedor
  conectado a `skyway-edge` podría falsear `X-Forwarded-For` al hablar
  directamente con `mailway-mail:8080` (el panel llega al motor por esa red),
  o con la pasarela, que trata como Traefik a cualquier contenedor de las
  redes de Docker. La mejora prevista es una red dedicada entre Traefik, la
  pasarela y Stalwart.
- **TLS**: IMAP y SMTP con certificado de Let's Encrypt (ACME del motor, solo
  con 0.15, o certificado de Traefik copiado por el extractor del perfil
  `tls`, que solo lleva al volumen del motor el par del servidor de correo,
  nunca las claves de otros dominios). El vigilante avisa si caduca, es
  autofirmado o no corresponde al nombre. La API de envío verifica el
  certificado del SMTP interno contra el nombre público;
  `MAILWAY_SMTP_ALLOW_SELF_SIGNED=1` solo debe usarse mientras no hay
  certificado.
- La autenticación en claro solo se admite sobre TLS (IMAP, SMTP de envío,
  ManageSieve).
- **Actualización del motor (0.15 → 0.16)**: se hace desde la terminal del
  servidor (`motor.js`, [INTEGRACIONES.md, sección 2.10](INTEGRACIONES.md#210-actualización-del-motor-stalwart-015--016)),
  con el **modo mantenimiento** activo: el panel, «Mi buzón» y las
  integraciones no pueden escribir en un motor a medio migrar
  (`503 engine_maintenance`) y el vigilante no lo da por caído. Solo se
  activa desde la terminal (ninguna ruta HTTP lo hace: un token de gestión no
  puede bloquear el panel) y caduca solo, como mucho a las 24 horas. Lo que la
  migración no conserva se resuelve sin exponer secretos:
  - las suspensiones: los buzones suspendidos vuelven activos en 0.16 hasta
    que `motor.js provisionar` los suspende de nuevo a partir de la base del
    panel, que es la fuente de verdad. Entre el arranque del motor nuevo y la
    provisión, un buzón suspendido podría entrar por IMAP o SMTP; la provisión
    informa de los que no ha podido volver a suspender;
  - las contraseñas de aplicación de 0.15 dejan de funcionar: se marcan como
    invalidadas (ya no cuentan ni se ofrecen como activas), se avisa a la
    administración y a cada titular, y se revocan sin llamar al motor;
  - las credenciales SMTP internas de las claves de API y de los formularios
    se renuevan en el motor nuevo y se guardan cifradas, como antes;
  - al volver a la 0.15 (`mailway revertir-motor`), las contraseñas de
    aplicación de la 0.15 que el motor todavía tiene vuelven a valer, y las
    creadas en la 0.16 se marcan como invalidadas: no existen en la 0.15.
- **Actualización del motor (0.16 → 1.x)**: también desde la terminal
  (`mailway migrar-motor`, sección 8.3 de
  [DESPLIEGUE-SKYWAY.md](DESPLIEGUE-SKYWAY.md)) y con el modo mantenimiento.
  Copia los datos con `stalwart-migrate`, que corre sin red
  (`--network none`), sin privilegios (`--cap-drop ALL`,
  `no-new-privileges`) y con los volúmenes de la 0.16 en solo lectura; la
  contraseña de administración del motor nunca va en los argumentos de un
  proceso. La copia conserva las contraseñas (el hash `$6$`), las
  contraseñas de aplicación, las suspensiones, las claves DKIM y los roles,
  así que no se invalida ni se renueva nada. Mientras se puede volver a la
  0.16, la 1.x arranca sin añadir permisos nuevos a sus roles
  (`STALWART_UPDATE_ROLE_PERMISSIONS=false`): con ellos, la vuelta atrás de
  `stalwart-migrate` ya no podría leer los datos. Los volúmenes de la 0.16
  no se tocan hasta `mailway retirar-motor-anterior`.
- **Remitente propio**: el motor exige que el sobre (MAIL FROM) de un envío
  autenticado sea del buzón, pero no miraba la cabecera From: un buzón podía
  enviar con la dirección de otro cliente y el mensaje salía con el DKIM de
  su dominio (comprobado con 0.15.5, 0.16.27 y 1.3.1, por SMTP y JMAP). Mailway
  instala un guion Sieve de sistema (`mailway-remitente`,
  `engine/antispam.ts`) en la fase DATA de las sesiones autenticadas: From
  con una sola dirección igual a MAIL FROM, y Sender, si lo hay, la misma; si
  no, `550 5.7.1`. Alias, remitente vacío y subdirecciones ya fallan en MAIL
  FROM (`501 5.5.4`). Lo aplica el vigilante cada hora con el filtro (0.15:
  `sieve.trusted.scripts`, `session.data.script`,
  `session.auth.must-match-sender`; 0.16: `x:SieveSystemScript`,
  `x:MtaStageData.script`, `x:MtaStageAuth.mustMatchSender`) y sustituye
  cualquier guion de DATA puesto a mano. Los envíos por JMAP (Bulwark, también
  los retenidos para «deshacer envío») pasan por el mismo guion, y el motor
  rechaza las identidades JMAP con una dirección ajena. Lo que envía el panel
  ya usa la dirección del buzón con el que se autentica. No cubre el nombre
  visible ni `Resent-From`.
  En Roundcube, `mailway_remitente` lo adelanta y quita «Redirigir».
- **Spam a 30 días**: el motor borra lo que lleva 30 días en Spam y en la
  Papelera (0.15 `email.auto-expunge`, 0.16
  `x:DataRetention.expungeTrashAfter`); Mailway lo devuelve a 30 si cambia.
- **Spam en Roundcube**: en los mensajes de Spam o marcados por el filtro
  nunca se cargan imágenes remotas y se muestra la dirección completa del
  remitente.

### Stalwart 0.16 y el cambio de motor

- **Credencial del motor 0.16.** `STALWART_RECOVERY_ADMIN=admin:<STALWART_ADMIN_PASSWORD>`
  en el entorno de `mailway-mail` es la credencial de administración
  permanente del motor: la 0.16 la acepta en cada arranque, también fuera del
  modo de recuperación. Quien lea `deploy/.env` (600, root) o
  `docker inspect mailway-mail` (root o grupo `docker`) la tiene. Para
  cambiarla: `deploy/.env` y las variables del panel, y recrear el motor. La
  cuenta `admin@<servidor>` que crea el primer arranque (todos los permisos,
  contraseña que nadie guarda) se borra en cuanto el motor arranca, si es la
  única cuenta.
- **`mail.<dominio>` con la 0.16.** Traefik solo deja pasar una lista de rutas
  (`/jmap`, `/.well-known/`, `/dav/`, autoconfiguración de Thunderbird y
  Outlook, `/healthz/`, `/robots.txt`); todo lo demás (administración
  `/admin`, autoservicio `/account`, `/login`, `/api/…` y lo que añada un
  parche) responde 403 con un router de prioridad mínima y una lista de IP que
  solo admite 127.0.0.1. `/jmap` queda abierto a los titulares: lo que pueden
  hacer con los objetos de gestión (`x:…`) depende de los permisos de su rol,
  de los que el panel retira el autoservicio. La cabecera `Forwarded` se borra
  en los tres routers.
- **Suspensión en 0.16.** Se quita el permiso `authenticate`, que el motor
  exige con cualquier credencial: contraseña, contraseña de aplicación, token
  OAuth o clave de API (no hay un permiso aparte para OAuth, como en la 0.15).
- **Migración (`mailway migrar-motor`).** Carpeta de trabajo
  `deploy/.migracion-motor/` (700). El volcado y el plan llevan hashes de
  contraseñas, claves privadas DKIM y secretos de la 0.15: ficheros 600 que se
  borran al terminar, también si vuelve atrás (`MAILWAY_MIGRACION_CONSERVAR=1`
  los deja); el registro no lleva secretos (la prueba de la pila lo
  comprueba). La contraseña del motor llega al ayudante por la entrada
  estándar y al CLI de Stalwart por el entorno, nunca en los argumentos. El
  script oficial (`migrate_v016.py`) y sus dependencias se descargan de URL
  fijadas y se comprueba su sha256; se ejecutan con `python -I -B` en un
  contenedor efímero sin capacidades, sin privilegios nuevos, con el sistema
  de ficheros de solo lectura (salvo la carpeta de trabajo) y solo en
  `mailway-internal`.
- **Motores temporales.** Comparten la IP fija y el alias `mailway-mail` (red
  interna y de Traefik) pero no publican puertos ni llevan etiquetas de
  Traefik (`exposedbydefault=false`). El de recuperación solo escucha en el
  8080. Las suspensiones se vuelven a aplicar, por si el script oficial no las
  conserva, ANTES de abrir los puertos de correo.
- **Datos que se conservan.** El volumen de la 0.15 (correo, hashes y claves
  DKIM) sigue intacto tras migrar, como vuelta atrás, hasta
  `mailway retirar-motor-anterior` (que exige escribir su nombre). Los
  volúmenes de intentos que volvieron atrás también conservan datos: se
  listan, no se borran solos. Las copias externas los incluyen mientras
  existen (`deploy/copias.sh`); bórralos cuando ya no hagan falta.
- **Certificado con la 0.16.** El motor corre como el usuario 2000: el
  extractor escribe la clave privada con ese grupo y permisos 0640 (carpetas
  0750), para lo que conserva solo la capacidad `CHOWN`.

### Bulwark

Bulwark es uno de los dos correos web que el panel sirve por cliente, junto a
Roundcube y en pie de igualdad (con Stalwart 0.16 el instalador lo activa por
defecto; `sudo mailway bulwark off` lo desactiva). Detalle en
[deploy/bulwark/README.md](../deploy/bulwark/README.md) («Riesgos conocidos»).

- **Dos contenedores sin puertos publicados**: Bulwark (en la red interna y en
  la de Traefik) y su pasarela (nginx, solo en la de Traefik), los dos con la
  raíz en solo lectura, sin capacidades y sin privilegios nuevos. Traefik
  solo llega a la pasarela, con los nombres que publica el panel; la API de
  administración de Bulwark (el panel la usa directamente, sin la pasarela)
  da 404 por la pasarela, igual que su asistente, la suplantación con JWT, el paso a los
  métodos `x:` del motor y las acciones de servidor de Next.js. También los
  accesos que no pasan por la comprobación por cliente: contraseña a tokens
  del motor, inicio de sesión único, vincular un móvil (crearía una
  contraseña de aplicación fuera de «Mi buzón») y canjear o renovar tokens
  OAuth (cerrar sesión sigue). Otro
  contenedor de la red de Traefik sí llega a Bulwark directamente: su
  administración la protege `ADMIN_PASSWORD` (5 intentos por IP y 50 en total
  cada 15 minutos).
- **CORS global del motor**: el navegador habla JMAP con el motor desde
  `webmail.<dominio>`, otro origen, así que el motor responde
  `Access-Control-Allow-Origin: *` (`Http.usePermissiveCors`) para todos los
  orígenes, **sin** `Access-Control-Allow-Credentials`: ninguna cookie viaja
  a otro origen y JMAP se autentica con la cabecera `Authorization` (el riesgo
  es el de cualquier cliente JMAP en el navegador). El panel lo abre **solo
  mientras hace falta**: algún cliente usa Bulwark o los clientes nuevos van
  a empezar con él (Ajustes → Correo web; por defecto empiezan con Roundcube).
  Lo abre antes de guardar cualquier cosa que mande a alguien a
  Bulwark, también el alta de un cliente (si no puede, el cliente nace con
  Roundcube), y lo cierra cuando ya nadie lo necesita. Si se quitan las variables de Bulwark con el CORS abierto
  (`sudo mailway bulwark off`), sigue abierto hasta volver a aplicar los
  ajustes recomendados: Ajustes → Servidor de correo lo muestra pendiente.
- **Red exenta**: Bulwark comprueba las contraseñas desde el servidor (antes
  del acceso y al crear su sesión) contra `https://MAIL_HOSTNAME`, que en su
  contenedor apunta a la IP interna del motor (`extra_hosts`) y a su 443 con
  el certificado de `MAIL_HOSTNAME`. Esas comprobaciones salen de la red
  exenta, así que el motor nunca bloquea a Bulwark para todos; desde la 1.17,
  Bulwark manda la IP del visitante en `X-Forwarded-For` y el motor cuenta
  los fallos para esa IP y para el buzón, igual que los del navegador (JMAP
  directo, por la pasarela del motor).
- **Oráculo de contraseñas y su límite**: `/api/auth/stalwart-context` y
  `/api/auth/session` respondían 200 o 401 a cada contraseña sin límite
  propio en Bulwark 1.13. Desde la 1.17 aplican 5 fallos por IP cada 15
  minutos y contestan 429 (el ensayo lo comprueba: como mucho 5 de 40). La
  pasarela de Bulwark añade su límite general: 20 comprobaciones por minuto y
  ráfagas de 40 por IP real (calculada como la del motor), y 180 por minuto
  en toda la instancia, solo en `POST` y `PUT` de `/api/auth/*`.
- **Sesión y correo seguro**: «Recordarme» va a la vista y sin marcar
  (`LOGIN_SHOW_REMEMBER_ME`; sin ella, Bulwark recordaría cada acceso, con la
  contraseña cifrada en la cookie) y la política corta la sesión recordada a
  los 7 días (`organisation.session`; Bulwark la deja en 30). La política fija con candado el
  contenido remoto a petición (píxeles de seguimiento), las respuestas solo
  con las identidades del buzón y los favicons apagados. Sin complementos:
  su marco necesitaría `'unsafe-eval'` y los privilegiados (S/MIME, PGP)
  tienen acceso total al origen del correo de todos los clientes.
- **Cabeceras de IP**: la pasarela de Bulwark entrega una sola IP real y
  retira `Forwarded`, `CF-Connecting-IP` y `True-Client-IP`; la del motor
  hace lo mismo con el JMAP del navegador.
- **Caducidad de los bloqueos automáticos**: con Bulwark, los usuarios llegan al motor desde
  su IP real. Una pestaña abierta tras cambiar la contraseña cierra la sesión
  al primer 401 (uno por navegador en el ensayo; sin el script de la
  pasarela, Bulwark reintentaría sin fin), y «Mi buzón» avisa de cerrar el
  correo web abierto tras cambiar la contraseña. Como red de seguridad, los
  bloqueos del motor caducan a la **hora** («Bloqueos automáticos de
  direcciones IP», más abajo).
- **Secretos**: `BULWARK_SESSION_SECRET` (64 caracteres hexadecimales) cifra
  las cookies de sesión, que llevan dentro la contraseña del buzón, y los
  ajustes sincronizados de los usuarios: quien tenga el secreto y una cookie
  robada recupera la contraseña. `BULWARK_ADMIN_PASSWORD` abre la
  administración de Bulwark (marca y política de toda la instancia); en el
  panel es `MAILWAY_BULWARK_ADMIN_PASSWORD` y solo vive en su entorno, nunca
  en la base de datos, los registros ni la actividad. Los dos los genera el
  instalador una vez, en `deploy/.env` (600); nunca se muestran. Desactivar
  Bulwark los conserva; rotar el de sesión cierra las sesiones y deja
  ilegibles los ajustes sincronizados.
- **Imágenes de la marca de cada cliente**: el panel solo acepta PNG, JPEG y
  WebP, reconocidos por su contenido (nunca por el tipo declarado ni la
  extensión), de hasta 512 KB y entre 16 y 4096 píxeles de lado, y las sube a
  Bulwark con un nombre que sale de su contenido. Ni SVG ni HTML: se servirían
  como código desde el origen del correo web.
- **Peticiones a terceros**: sin telemetría, comprobación de versiones,
  conectores ni indexación (`bulwark.env`). La pasarela corta `/api/favicon`
  (el servidor pediría el icono de cada dominio que escribe a un buzón: el
  remitente sabría cuándo se lee su correo), `/api/bimi` (desde la 1.19.1, el
  logotipo BIMI del remitente, por la misma razón), `/api/remote-content`
  (desde la 1.22, las imágenes remotas descargadas por el servidor; la
  política lo apaga con `remoteContentProxyEnabled: false`) y
  `/api/translate` (MyMemory).
- **Accesos que no pasan por la comprobación por cliente**: la pasarela da
  404 a las formas de acceder que Mailway no usa, también las de Bulwark
  1.20 y 1.21 que traspasan el acceso a sus aplicaciones de móvil y
  escritorio (`/api/auth/handoff`, `desktop-handoff`, `desktop-oauth` y
  `discover-server`: guardan la contraseña o la comprueban contra el motor
  para entregarla a la aplicación); `DESKTOP_BROWSER_SIGN_IN=false` en
  `bulwark.env`. El directorio de Bulwark solo enseña direcciones del mismo
  dominio y oculta `configuration@` (`directorySameDomainOnly` y
  `directoryHiddenLocalparts` de la política); es un filtro de lo que enseña
  Bulwark, no de lo que el motor responde por JMAP.
- **Administración de Bulwark**: desde la 1.22, su acceso de administración
  da una cookie `admin_device` que el panel guarda en memoria y reenvía, con
  lo que tiene su propio cupo de intentos; se pierde al reiniciar el panel y
  no es un secreto que haya que proteger aparte de la contraseña.
  Quien activa las notificaciones del navegador las recibe por el relé de
  notificaciones de Bulwark (`notifications.relay.bulwarkmail.org`), que ve la
  suscripción y los identificadores de lo que cambia, no el contenido; con
  uno propio (`pushRelayUrl` de la política), no.
- **Bienvenida tras el cambio**: la pasarela añade a cada página un script
  propio de Mailway (`/_mailway/bienvenida.js`, del mismo origen: la CSP de
  Bulwark lo admite sin tocarla) que pinta la bienvenida en un Shadow DOM.
  Para saber quién ha accedido sin preguntar a Bulwark, la pasarela pone,
  solo cuando Bulwark acepta la contraseña y el buzón es del cliente, la
  cookie `mw_bienvenida` (`HttpOnly`, `Secure`, `SameSite=Strict`,
  `Path=/_mailway/`, 30 días): el usuario, la caducidad y una HMAC-SHA256 del
  nombre del webmail, el usuario y la caducidad, con una clave derivada de
  `MAILWAY_WEBMAIL_TOKEN`. Con ella `/_mailway/bienvenida` solo responde por
  ese buzón en ese webmail (una cookie de otro webmail, manipulada o caducada
  da «no mostrar»), así que tampoco sirve para averiguar direcciones. Marcarla
  como vista exige el `Origin` del propio webmail. El script solo lee la
  cabecera `X-Mailway-Acceso` de la respuesta de `/api/auth/verify`, nunca
  el cuerpo ni lo que se envía. El logotipo del servicio que la firma se
  sube en Ajustes con las mismas reglas que las imágenes de marca (sin él, el
  de Nubimio, que el script lleva dentro: nada se pide fuera). La guía a
  petición (`?repaso=1`) usa la misma cookie y no anota nada. Los bloques de
  Nubimio del acceso y de Configuración no hacen peticiones: solo enlazan con
  nubimio.com en otra pestaña (`noopener noreferrer`) y con `mailto:`;
  «Cambiar contraseña» solo abre una dirección https que da el panel. El
  mismo script mira el estado de las respuestas del motor a `fetch` y XHR
  (no su contenido) y guarda solo una huella FNV de la cabecera
  `Authorization` que funcionó, nunca la credencial. Al cerrar la sesión
  (contraseña que deja de valer, o 30 minutos de inactividad sin
  «Recordarme») bloquea las peticiones con credenciales que queden, borra las
  cookies de sesión de todas las cuentas y lo que Bulwark guarda en el
  navegador.
- **Varias cuentas en el mismo navegador** (cinco como mucho, en Bulwark y en
  Roundcube; el tope se aplica en el servidor):
  - Bulwark: cada buzón en su ranura, con cookies cifradas `HttpOnly`,
    `Secure` y `SameSite`. La pasarela comprueba el cliente en cada una y falla
    cerrada si la sesión no dice de quién es; las rutas que la cambian exigen
    `Origin` propio. Un acceso normal borra las demás. La API de la copia de la
    lista de cuentas sigue cerrada (404).
  - Roundcube (`mailway_multicuenta`): la contraseña de los demás buzones se
    guarda solo en la sesión del servidor, cifrada como la del buzón abierto.
    Añadir y cambiar pasan por el acceso normal (mismo límite por IP y
    `mailway_acceso`), por `POST` con el token de la sesión, y estrenan
    identificador y token. Cerrar la sesión las cierra todas y retira las
    contraseñas temporales de llave de cada una.
  - El script de Bulwark solo añade CSS (hojas adoptadas) y cambia un texto
    exacto ya hidratado; no lee ni envía nada de la sesión.
- **Nombre del remitente y ajustes tras un cambio de usuario**: el panel pone
  al día el nombre de la identidad JMAP con JMAP de administración (nunca con
  la contraseña del titular) y solo si el titular no lo ha editado. Para
  trasladar los ajustes de Bulwark tras un cambio de usuario del motor, crea
  una contraseña de aplicación temporal (`mw-bulwark-ajustes-*`, nunca
  guardada ni registrada), accede a Bulwark por la red interna con los dos
  usuarios del buzón y la retira al terminar; solo lo intenta si las dos
  direcciones son de la cuenta, para no sumar fallos al bloqueo automático.
- **Traspaso de Roundcube a Bulwark**: el panel lee los contactos,
  grupos, identidades y firmas de cada buzón con un exportador de solo
  lectura dentro del webmail (`deploy/roundcube/traspaso`), en un sitio de
  Apache aparte en el puerto 8081 que no se publica ni enruta Traefik. Exige
  `X-Mailway-Token` (`MAILWAY_WEBMAIL_TOKEN`; 404 sin él, 401 si no coincide),
  `Host: mailway-webmail`, ninguna cabecera de proxy (403) y `POST` de 16 KB
  como mucho. Un buzón por petición: el panel manda sus usuarios de
  Roundcube y el periodo en que cada uno fue suyo (alta del buzón, del
  dominio o del cambio que se lo dio; hasta la baja del dominio). Una fila de
  otra persona con la misma dirección, de otro cliente, apartada o de otro
  servidor nunca sale. Escribe con la administración del motor sobre la
  cuenta (`accountId`), sin contraseñas del titular; el usuario del motor se
  lee en `buzon:<id>`. Identidades solo con direcciones de la cuenta. Firmas
  reconstruidas con la lista blanca de Bulwark (sin scripts, manejadores,
  `javascript:` ni `url()`), que además las vuelve a limpiar. Fotos
  comprobadas por su contenido. Nunca escribe en Roundcube.
- **Licencia AGPL-3.0**: la imagen se usa sin modificar y solo se configura;
  cualquier parche obligaría a ofrecer su código a los usuarios
  (`SOURCE_CODE_URL`). La bienvenida y la comprobación de acceso viven en la
  pasarela (nginx), fuera de Bulwark.
- **Madurez**: versiones semanales y avisos de seguridad recientes; la
  contraseña del buzón está en la memoria de la pestaña (un XSS la expondría;
  la CSP con nonce y el correo HTML aislado lo mitigan). Por eso Dependabot
  solo propone sus parches y no se fusionan solos (sección 11).


#### Acceso único (la dirección general)

Con Bulwark activo, `WEBMAIL_HOSTNAME` tiene una sola pantalla para los
buzones de todos los clientes (`deploy/bulwark/README.md`, «Acceso único»).

- **No dice si un buzón existe ni qué correo web usa.** El panel se consulta
  para cualquier dirección, antes de comprobar la contraseña, y su respuesta
  solo sale con la contraseña buena. Con una mala, el código, el cuerpo y las
  cabeceras son los mismos y la respuesta tarda siempre al menos un segundo.
- **Límites**: 20 por minuto e IP, compartido con los demás accesos por la
  pasarela, y 180 por minuto en total, propio: agotarlo no cierra los webmail
  de marca, ni al revés.
- **Si Bulwark deja de comprobar**: con 5 contraseñas malas desde una IP, o 30
  en toda la instancia, en 15 minutos, `/api/auth/verify` no contesta sí ni no.
  Mientras dura, la pantalla lleva a todos a Roundcube, que vale para cualquier
  buzón y comprueba él la contraseña, con su propio límite en la pasarela. Quien
  usa Bulwark ve Roundcube durante ese rato; nadie pierde el acceso ni se expone
  nada, porque la respuesta es la misma para cualquier dirección.
- **La contraseña** va por `POST` en el mismo origen, nunca en una dirección,
  no se guarda en el navegador, no pasa por el panel y no se registra.
- **Otro sitio** no puede usarla: exige JSON y rechaza lo que el navegador
  marca como de otro origen.
- **CSP** de la pantalla: solo `'self'`, sin scripts ni estilos en línea.
- **`POST /api/webmail/destino`** exige el secreto del webmail, como las demás.
- **Una sesión por navegador**: al acceder, con contraseña o con llave, se borra
  la que quedase de otra persona, de Bulwark o de Roundcube.
- **Llave de acceso**: estado de un solo navegador (`__Host-mw_llave`) y código
  de un solo uso. En Roundcube, solo la entrada que hace `mailway_llave` con
  ese código se libra de la exigencia de `POST` de `mailway_acceso`.

#### Roundcube dentro de Bulwark (`/roundcube/`)

Mientras se ofrece (`MAILWAY_DISENO_ANTERIOR`, retirable con `sudo mailway
bulwark roundcube off`), la pasarela de Bulwark sirve Roundcube en
`https://webmail.<dominio>/roundcube/`.

- **Cabecera `X-Mailway-Diseno`**: la pone siempre la pasarela
  (`proxy_set_header` sustituye la del navegador). Roundcube solo comprueba si
  vale «anterior», y con ella cambia las rutas de sus direcciones y cookies
  (`/roundcube/`), muestra el enlace «Usar Bulwark» y aplica un guarda de acceso más estricto.
  Enviada a mano a un webmail que no pasa por la pasarela, solo deja al
  remitente con enlaces que no existen y con ese guarda: no da acceso a nada.
- **IP real**: la pasarela envía una sola IP en `X-Forwarded-For` y
  `X-Real-IP` (la de su tabla) y quita `Forwarded`, `CF-Connecting-IP` y
  `True-Client-IP`. Roundcube solo cree `X-Forwarded-For` de
  `proxy_whitelist`, las redes de Docker.
- **Cada webmail, su cliente**: `Host` se conserva y `mailway_acceso`
  pregunta al panel por ese buzón en ese nombre. En el ensayo, la contraseña
  buena de otro cliente no accede.
- **Límite de accesos**: Roundcube habla con el motor por la red exenta del
  bloqueo automático de IPs, y su `login_rate_limit` solo cuenta usuarios que
  ya tienen fila en su tabla, así que no frena probar direcciones nuevas. Por
  eso el límite va en la pasarela: 20 por minuto y ráfagas de 40 por IP real,
  180 por minuto en la instancia, sobre los `POST` con `_task=login` en la
  consulta. Roundcube también acepta `_action=login` en el cuerpo con otra
  `_task` (sin sesión fuerza la tarea de acceso): `mailway_acceso` aborta con
  401, sin consultar al motor, cualquier intento por la pasarela sin
  `_task=login` en la consulta. Límite y guarda usan la misma expresión, y
  ninguna comprobación de contraseña escapa al límite.
- **Cookie `mw_diseno`**: `HttpOnly`, `Secure`, `SameSite=Lax`; solo la lee la
  pasarela. Un enlace desde otro sitio a `/_mailway/usar-roundcube` solo
  cambia qué correo web se abre en la raíz, sin datos ni sesión.
- **Redirecciones de compatibilidad** desde `/anterior/`,
  `/_mailway/diseno-anterior` y `/_mailway/nuevo-diseno`: van a destinos
  fijos y no copian nada de la petición, así que no permiten inyectar
  cabeceras ni redirigir fuera.
- **Mismo origen**: Roundcube y Bulwark comparten origen mientras se ofrezca
  Roundcube dentro de Bulwark. Un XSS en uno alcanza las rutas y el almacenamiento del
  otro en ese navegador; las cookies de Roundcube van bajo `/roundcube/`, pero
  la ruta no separa orígenes. Se puede retirar con
  `MAILWAY_DISENO_ANTERIOR=0`.
- La pasarela sigue fuera de `mailway-internal`: llega a Roundcube por la red
  de Traefik, donde ya estaba.

### Bloqueos automáticos de direcciones IP

Stalwart deja de aceptar las conexiones de una IP cuando, en un día, suma 100
fallos de contraseña, 35 destinatarios que no existen, 150 conexiones sin
actividad o 30 rutas web de escáner. De serie, **para siempre** y sin aviso.

El segundo caso no exige ningún ataque: basta con que un servidor de Google u
Outlook entregue 36 mensajes en un día a direcciones mal escritas, a un buzón
eliminado o a un dominio que ya no está en este servidor. Desde ese momento,
ningún cliente recibe el correo que llegue por esa IP. Comprobado con Stalwart
1.3.1 y 0.16.27 en ejecución (`server/test/panel-motor-real.test.ts`).

Por eso, con Stalwart 0.16 y 1.x (`engine/bloqueos.ts`, `modules/bloqueos.ts`):

- Los cuatro bloqueos duran **una hora** (`authBanPeriod`, `abuseBanPeriod`,
  `loiterBanPeriod` y `scanBanPeriod` de `x:Security`). Los umbrales no
  cambian: siguen frenando a quien prueba contraseñas o direcciones, y quien
  envía correo legítimo lo reintenta durante días, así que el mensaje llega con
  retraso. Un periodo más corto que ya tenga el motor se respeta.
- Los bloqueos automáticos que ya existían sin fecha de fin se retiran. Los que
  haya puesto la administración del motor (motivos `manual` y `other`) no se
  tocan.
- Los ya caducados se borran: el motor los conserva con su IP, que es un dato
  personal. El registro de actividad anota cuántos se han retirado
  (`engine.auto_bans_synced`), nunca las direcciones.
- El vigilante lo aplica al arrancar el panel y lo revisa cada hora (cada 10
  minutos tras un fallo). Una instalación que ya existía solo tiene que
  actualizarse. Si el motor rechaza el cambio, se abre el aviso
  `engine_auto_bans`.

Con Stalwart 0.15 los bloqueos no admiten fecha de fin: se retiran como indica
`docs/DESPLIEGUE-SKYWAY.md`, «Una IP legítima no puede conectar al motor».

El propio panel también puede llegar a esos 100 fallos: envía desde una sola IP
el correo por API y de los formularios de todos los clientes, y junto a Skyway
esa IP no está entre las exentas. Por eso una credencial de envío que el motor
rechaza (5xx al autenticar) no se vuelve a probar enseguida, aunque la
aplicación reintente: espera 15 minutos, 30, dos veces una hora y, desde el
quinto rechazo seguido, 4 horas (`modules/transactional.ts`). Mientras,
`/v1/send` responde `failed` sin contactar con el motor. La espera es de esa
credencial: una renovada se prueba al momento y las demás claves no lo notan.
La administración recibe un aviso con el cliente y el nombre de la clave
(`send_failing`, tras cinco envíos fallidos seguidos) o del formulario
(`form_failing`, tras dos).

### Límite de envío por buzón

Un buzón con la contraseña robada (la suya o una de aplicación) no puede
enviar sin tope: el motor admite a cada buzón autenticado un número de
destinatarios al día, y al superarlo responde `452 4.4.5 Rate limit
exceeded`, un rechazo temporal que no devuelve nada ni pierde el mensaje en
el programa de correo. Sin esto, el cupo de `/v1/send` solo cubría la API y
bastaba una contraseña para llevar la IP del servidor, que comparten todos
los clientes, a las listas de bloqueo.

- **De dónde sale el tope.** Cada plan tiene «Envíos por buzón al día»
  (`smtpDailyLimit`, de 1 a 1 000 000; 1000 por defecto) y vale para todos
  los buzones de los dominios de sus clientes. Quien se autentica con un
  dominio que el panel no conoce (o que aún no ha llevado al motor) tiene el
  tope del «resto», 1000: nadie envía sin límite.
- **Qué cuenta.** Destinatarios, no mensajes (un mensaje admite 100), de todo
  lo que envía el buzón autenticado: SMTP por el 465 y el 587, Roundcube (que
  envía por SMTP como el buzón) y JMAP, que es lo que usa Bulwark. El contador
  es del buzón, no de la conexión ni de la credencial, y empieza de nuevo a
  medianoche UTC (una ventana fija de un día, como el cupo de la API). El
  correo que entra por el 25 no se autentica y no cuenta.
- **Cómo se aplica** (`engine/limiteenvio.ts`). Un limitador de entrada del
  motor con la clave `authenticated_as` lleva un contador por usuario; como
  su condición menciona `rcpt`, el motor lo evalúa en cada `RCPT TO`. Los
  limitadores son reglas globales, así que el tope de cada dominio va en una
  búsqueda en memoria del motor (`mailway-envio`: dominio → tope) y hay un
  limitador por cada tope distinto, más el del «resto». El dominio sale del
  usuario autenticado, nunca del remitente del sobre, que elige quien envía.
  Con Stalwart 0.15 son ajustes (`lookup.mailway-envio.*` y
  `queue.limiter.inbound.mailway-envio-*`); con 0.16, objetos
  `x:MemoryLookupKeyValue` y `x:MtaInboundThrottle`. Los limitadores de serie
  de Stalwart no se tocan: uno admite 25 correos por hora desde un mismo
  dominio a una misma dirección, y responde lo mismo que el del buzón. Por eso
  el error de Mailway nombra los dos.
  Otro admite cinco conexiones nuevas por segundo desde una misma IP y cierra
  las demás sin responder: como todas las claves y los formularios salen desde
  la del panel, Mailway da turno a cada conexión (cuatro por segundo,
  `esperaDeConexion`) y ningún envío simultáneo se pierde.
- **La API suma su cupo.** `/v1/send` se autentica en el SMTP del motor como
  el buzón remitente y el motor no distingue esos envíos. Por eso el tope del
  motor es el del plan **más** el cupo diario de la API del plan
  (`topeDelPlan()`): la API nunca choca con el motor antes que con su propio
  cupo, y un buzón comprometido envía por SMTP, como mucho, esa suma. Si el
  buzón remitente ya gastó su tope por SMTP, `/v1/send` falla y lo dice
  (`status: "failed"`, «ha alcanzado uno de sus límites de
  envío»). Con la API sin límite diario (0) no hay cupo que sumar: el tope es
  el del plan y acota también lo que ese buzón envía por API.
- **Planes que ya existían.** Reciben 1000. La excepción son los que tienen
  la API sin límite diario: sus buzones pueden estar enviando por API más que
  eso, así que la migración les deja 1 000 000, el máximo de Stalwart, que en
  la práctica no limita. **Conviene bajarlo** en Planes: hasta entonces, los
  buzones de esos planes siguen sin un tope real.
- **Cuándo llega al motor** (`modules/limiteenvio.ts`). Al arrancar el panel,
  tras cambiar un plan, el plan de un cliente o un dominio (en segundo plano:
  ninguna ruta lo espera) y desde el vigilante, que lo repite en cuanto lo
  aplicado no coincide con lo que pide la base y lo comprueba en el motor
  cada hora. Nunca durante el mantenimiento del motor; en un cambio de
  versión lo deja la provisión antes de abrir los puertos, porque la
  migración oficial no lo traslada. Si el motor no lo acepta se abre el aviso
  `engine_send_limit`. `GET /api/engine/send-limits` enseña el estado y
  `POST` lo aplica ya (administración).
- **Lo que no hace.** No limita las ráfagas (solo el total del día), no
  separa los envíos por API de los del buzón en el contador del motor y no
  sabe qué buzón llena la cola: el aviso `queue_backed_up` sigue diciendo
  solo el total. Un cliente con muchos buzones comprometidos a la vez puede
  enviar el tope de cada uno.

Lo comprueban `server/test/limiteenvio.test.ts` (qué se escribe y cuándo) y,
con Stalwart 0.15 y 0.16 reales, `server/test/panel-motor-real.test.ts`
(trabajo «contrato» de `.github/workflows/stack.yml`): el motor corta en el
destinatario siguiente al tope, también en otra conexión, con una contraseña
de aplicación, por JMAP y por la API; otro buzón del mismo dominio y el de
otro plan siguen enviando, el correo entrante no se ve afectado y subir el
plan vale en cuanto se concilia.

## 8. Rutas públicas

- **Autodiscover** responde siempre `200` y **nunca lee** la cabecera
  `Authorization`, en la que Thunderbird envía la contraseña real; las rutas
  públicas registran a nivel de aviso para no dejar direcciones en los
  registros.
- **Enlaces de configuración**: token de 256 bits (solo el hash en la base de
  datos), caducidad de 1 a 720 horas, revocables, respuestas sin caché. La
  contraseña inicial, si se incluye, va cifrada y se borra en cuanto deja de
  hacer falta. Al crear un enlace con contraseña, esta se comprueba antes de
  guardarla y debe ser la principal; como esa comprobación podría servir para
  probar contraseñas, cada fallo cuenta por buzón: con 5 en 15 minutos la ruta
  responde `429 rate_limited` (también con la contraseña correcta) y, si el
  motor no responde, `503 engine_unreachable` sin crear el enlace.
- **Autoconfiguración y MTA-STS**: solo responden para dominios dados de alta
  y no incluyen datos de las cuentas.
- **Formularios de contacto** (`POST /forms/:clave`): la clave `mwf_…` es
  pública. La cabecera `Origin` debe estar en la lista del formulario (solo
  `https://`); es lo único que responde con CORS, y solo para ese origen. El
  `Origin` frena a otras webs en un navegador, no a un script que lo falsee:
  contra eso están el campo trampa, los límites (5 envíos por IP cada 10
  minutos, 20 por formulario y hora, 200 por formulario y día y 60 peticiones
  por minuto e IP), Turnstile con el `hostname` comprobado y, sobre todo, que
  el destinatario es siempre el buzón del propio cliente: no sirve para enviar
  correo a terceros. El cupo diario de los formularios es **propio y separado
  del de la API del plan**: si lo compartieran, quien falsee el `Origin`
  podría agotarlo y dejar al cliente sin `/v1/send` (códigos de un solo uso,
  recuperación de contraseña) hasta medianoche UTC. Cada envío guarda su
  origen (`messages.source`), así que eliminar un formulario atacado tampoco
  pasa sus mensajes al cupo de la API. El mensaje sale con el remitente del buzón (nunca con la
  dirección del visitante, que va saneada en `Reply-To`), en texto plano y con
  el asunto que fija el formulario, así que el visitante no puede inyectar
  cabeceras ni HTML. Envíos de 32 KB como máximo; el widget envía sin cookies
  (`credentials: 'omit'`). Ni la ruta ni la actividad registran lo que escribe
  el visitante.
- **Acceso de un solo uso** (`POST /api/sso/:token/redeem`): fuera de
  `/api/public/` a propósito, como los enlaces de bienvenida y de
  restablecimiento, para que pase por la guarda CSRF; 60 peticiones por minuto
  e IP; el token no aparece en los registros (sección 3.1).
- **Estado de la puesta en marcha** (`GET /api/setup/status`): sin sesión y con
  la puesta en marcha terminada, solo devuelve `setupComplete`, `hasAdmin`,
  `requiresSetupToken` e `instance.brandName`; ni la IP pública, ni los nombres
  internos, ni la URL del motor. El detalle completo es para la administración
  (y para el asistente mientras no ha terminado); la contraseña del motor y el
  token de puesta en marcha no se devuelven nunca.

## 9. Traefik y otras aplicaciones del servidor

- Mailway solo publica en Traefik nombres cuyo DNS ya apunta al servidor
  (evita bloqueos de Let's Encrypt) y, en la marca blanca, solo subdominios de
  dominios de correo del mismo cliente con la propiedad comprobada.
- Con Skyway 0.34 o posterior, Traefik no consulta a Mailway sino al puente de
  Skyway, que solo deja pasar reglas `Host()` hacia contenedores de Mailway y
  nunca un dominio que ya sirve Skyway. Un Mailway comprometido no puede
  quedarse con el tráfico de otras aplicaciones.
- El token de Traefik solo se entrega a la administración
  (`/api/integrations/info`, `/api/whitelabel/setup`).
- Las rutas del nombre del servidor de correo (etiquetas del motor) llevan a
  la pasarela del motor, nunca al motor (sección 7). Los webmail de los
  clientes con Bulwark los publica el panel hacia su pasarela
  (`http://mailway-bulwark-gw:8080`), que el puente de Skyway admite como
  cualquier destino `mailway-*`.

## 10. Contenedor del panel

La imagen se ejecuta como el usuario `node` (no `root`) con `tini` como
proceso inicial. El punto de entrada solo usa `root` para asegurar que `/data`
pertenece a `node` tras actualizar desde imágenes antiguas.

Las herramientas de terminal se ejecutan también como `node`
(`docker exec -u node …`). Si `emparejar` se lanza como `root`, cede los
privilegios al dueño de `/data` antes de abrir la base de datos: un fichero de
SQLite creado por `root` dejaría al panel sin poder escribir en su base.

Los secretos llegan a las herramientas por la entrada estándar, nunca como
argumento (los procesos del contenedor se ven con `ps` desde el host). La de
Cloudflare (`tools/cloudflare.js conectar`, que usa el instalador para guardar
el token del operador como cuenta de la instancia) rechaza `--token` y
cualquier argumento que parezca un token antes de leer nada, no lee desde un
terminal, limita el tamaño de la entrada y no repite nunca lo recibido; el
token queda cifrado en la base y fuera de `deploy/.env` y de la actividad.

La de avisos (`tools/avisar.js`, que usa la actualización automática) no
recibe secretos: limpia los textos de colores y caracteres de control, los
acorta, no repite las opciones que no reconoce y nunca muestra las URL ni los
tokens de los canales.

## 11. Actualizaciones

Los parches de seguridad llegan solos, pero solo después de probarse:

- **Versiones exactas.** El `Dockerfile` y los compose fijan cada imagen con
  su versión completa (p. ej. `node:22.23.4-alpine`,
  `roundcube/roundcubemail:1.7.5-apache`, Stalwart `v0.15.5`): un `pull` o
  una reconstrucción nunca traen una versión que no haya pasado la CI.
- **Solo parches, y tras todas las comprobaciones.** Dependabot agrupa los
  parches (x.y.Z) de npm, de las imágenes y de las acciones.
  `.github/workflows/parches-automaticos.yml` fusiona uno solo si el PR es de
  Dependabot, sale de una rama de este repositorio hacia la principal, su
  último commit es de Dependabot y es exactamente el probado, todas sus
  dependencias suben solo un parche y han terminado bien todas las
  comprobaciones del commit: la CI, la imagen del panel construida y
  arrancada y, si cambian los compose, la pila de correo real. Las versiones
  menores y mayores, y Stalwart fuera de su serie, las revisa una persona.
  Bulwark solo recibe parches y en un PR propio que tampoco se fusiona solo:
  su pasarela bloquea solo las rutas que conoce, y cada versión pasa por la
  lista «Actualizar Bulwark» de `deploy/bulwark/README.md` (la CI ensaya la
  imagen nueva). nginx, la imagen de las dos pasarelas, se fusiona como las
  demás tras probar las dos con contenedores reales.
- **El workflow con permisos no ejecuta el código del PR.** Corre por
  `workflow_run` con la configuración de la rama principal y permiso de
  escritura, así que nunca hace checkout ni ejecuta nada del PR: solo consulta
  la API con `gh`, y lo que llega del evento pasa por variables de entorno,
  nunca dentro del script.
- **Vuelta atrás en el servidor.** `mailway update --auto` (activado con
  `sudo mailway auto-update on`) no hace nada si no hay versión nueva; si la
  hay, comprueba el servidor antes y después, y si falla vuelve al commit
  anterior y a sus imágenes. No toca los volúmenes ni restaura bases de datos
  (los parches de Stalwart no migran sus datos), no inicia sesión en ningún
  buzón y no prueba los puertos desde fuera (esas conexiones llegarían desde
  una IP sin exención y contarían para el bloqueo automático del motor). En
  el registro del sistema se tapan los secretos que el resumen del instalador
  muestra a quien instala a mano. Se niega a actualizar si hay cambios hechos
  a mano en la copia (volver atrás los borraría).

Detalle en la sección 8.1 de [DESPLIEGUE-SKYWAY.md](DESPLIEGUE-SKYWAY.md).

## 12. Cambio de dominio

El cambio de dominio de un cliente (dominio.es → dominio2.es,
[INTEGRACIONES.md](INTEGRACIONES.md), sección 10) separa el **usuario del
motor** de la dirección: Stalwart 0.15 solo autentica por el nombre del
principal y la 0.16 por la dirección de la cuenta (o un alias con la misma
parte local), así que durante la transición un buzón ya tiene la dirección
nueva y sigue entrando con su usuario anterior. Decisiones con efecto en la
seguridad:

- **La propiedad del dominio nuevo se prueba de nuevo**: si lo pide un
  cliente, antes de crearlo (como en cualquier alta: el plan lo da como
  bloqueo, con el TXT en `propiedad`); si lo pide la administración, por las
  vías de siempre (TXT `_mailway`, MX hacia aquí o escritura en una zona
  activa de Cloudflare). No se hereda del dominio viejo, ni siquiera para la
  administración: dominio2.es pasa por la misma alta que cualquier dominio, así
  que el cambio no amplía lo que hoy se puede dar de alta.
- **Reserva del dominio dado de baja.** Tras la baja, el TXT de verificación y
  quizá el MX de dominio.es siguen en su DNS y bastarían para que otro cliente
  «probara» la propiedad y recibiera el correo que aún llegue. Un dominio dado
  de baja en un cambio de dominio queda reservado a su cliente: otro cliente, o
  Skyway con `soloCliente=1`, recibe `409 domain_reserved`; solo la
  administración (sin `soloCliente`) puede darlo de alta para otro.
- **La baja exige que el MX viejo ya no apunte aquí** (medido en ese momento;
  sin DNS, `503`): el correo ajeno que siguiera llegando se rechazaría, y los
  rechazos alimentan el bloqueo automático de IPs del motor. Por la misma razón
  no se cancela un cambio cuyo dominio nuevo ya recibe aquí, tanto si lo creó
  el cambio como si ya existía. Tras pasar, el vigilante tampoco avisa de que
  el DNS del dominio anterior «ha dejado de ser correcto»: seguir ese aviso
  devolvería el MX a este servidor y bloquearía la baja.
- **Ningún reenvío sale a Internet por la dirección vieja.** Al pasar, los
  alias de toda la instancia que reenvían a un buzón que se muda se vuelven a
  escribir en el motor con el buzón como miembro (por id). Un reenvío que el
  motor guardaba por dirección (creado cuando dominio.es aún no tenía la
  propiedad comprobada, p. ej. desde otro cliente) seguiría apuntando a
  `ana@dominio.es` y, tras la baja, entregaría en el MX de dominio.es, es
  decir, a quien tenga ese dominio después. En Stalwart 0.16 los destinos de
  una lista son siempre direcciones: al quitar una (la baja), el driver pasa a
  la dirección nueva todas las listas que la tenían, antes de que el dominio
  salga del motor.
- **«Actualizar mis dispositivos» desde el enlace de configuración no pide la
  contraseña.** La acción solo cambia el usuario del propio buzón a su
  dirección vigente, algo que la baja hará de todos modos: no da acceso ni
  revela nada. Quien tiene el enlace (un secreto de 256 bits que crea la
  administración del cliente) ya puede ver los datos de conexión y, a veces, la
  contraseña. Lo peor que puede pasar es que unos dispositivos dejen de conectar
  antes de tiempo. La ruta tiene el límite de las rutas públicas.
- **Aplicaciones que envían por SMTP.** Un buzón con contraseñas de aplicación
  `skyway:*` activas solo cambia de usuario con el token de gestión de la
  administración: Skyway lo actualiza, cambia sus variables y vuelve a
  desplegar la aplicación. Ni el titular, ni la sesión del panel, ni un token
  que se crea un usuario del cliente pueden dejarla sin enviar
  (`409 mailbox_used_by_app`), tampoco cancelando un cambio que devolvería el
  buzón a su usuario anterior, y la baja no sigue con alguno pendiente. El
  prefijo `skyway:` está reservado a las integraciones: el panel y «Mi buzón»
  no crean contraseñas con ese nombre (`400 app_password_name_reserved`), que
  bloquearían la actualización del buzón y la baja de todo el dominio.
- **Cambios de Skyway.** Un cambio creado por Skyway (`origen: "skyway"`) solo
  se crea, se pasa, se vuelve, se cancela o se da de baja con el token de
  gestión de la administración, que es el que usa Skyway. Con la sesión del
  panel, o con un token que se crea un usuario del cliente (`POST /api/tokens`
  solo pide su sesión), crearlo da `403 token_required` y las acciones,
  `409 migration_managed_externally`. Así nadie
  desacompasa por error el correo de la web y los despliegues que lleva
  Skyway. Por lo mismo, Skyway no adopta un cambio que se lleva desde el panel
  ni el de otro proyecto: pedir el mismo cambio da `409 migration_exists`.
- **El complemento del webmail solo traslada la fila de Roundcube con la
  contraseña ya comprobada.** Al acceder, `mailway_cuentas` pregunta al panel
  (con el token del webmail, nunca con la contraseña) cuál es el usuario
  vigente de lo que se ha tecleado y accede con él. Ese gancho
  (`authenticate`) se ejecuta con cualquier intento, también con una
  contraseña errónea, así que ahí no escribe nada en la base de Roundcube. El
  traslado de la fila de `users` del usuario anterior va en `login_after`, que
  Roundcube solo ejecuta cuando el servidor de correo ha aceptado la
  contraseña: quien conoce una dirección pero no su contraseña no mueve ni
  aparta ninguna fila. Para entonces `rcmail::login()` ya ha encontrado (o
  creado vacía) la fila del usuario vigente y ha abierto la sesión con ella;
  por eso el complemento aparta esa (`#apartado-<id>`, nunca se borra nada),
  traslada la anterior y pasa la sesión a la trasladada, y el titular ve sus
  contactos y su identidad en ese mismo acceso. Solo actúa si el usuario de
  la sesión es el que dio el panel, y si el traslado falla se accede igual y
  lo reintenta el siguiente acceso. Lo comprueban
  `deploy/roundcube/pruebas/mailway_cuentas.php` (los ganchos, con la imagen
  real de Roundcube) y `deploy/prueba-cambio-dominio.py`, con un Roundcube y
  un Stalwart 0.15 reales: con una contraseña errónea, tecleando la dirección
  nueva o la anterior, `users`, `identities` y `contacts` quedan idénticas; con
  la correcta, la fila pasa al usuario vigente con sus contactos y su firma.
  `POST /api/webmail/cuenta` exige el token del webmail (`404` si no está
  configurado, `401` si no coincide) y no cuenta fallos de contraseña porque no
  las comprueba.
- **La autoconfiguración revela el usuario de una dirección en cambio.** Con
  `?emailaddress=`, Thunderbird y Autodiscover reciben como usuario el login
  vigente cuando no coincide con la dirección pedida (si no, el programa se
  configuraría con un usuario que no existe). Para una dirección normal la
  respuesta no cambia (`%EMAILADDRESS%`), así que no se revela si existe; para
  una en cambio solo se revela su usuario anterior, que ya se deduce por SMTP.
- **Usuarios del motor y cerrojos.** Toda llamada al motor que identifica un
  buzón usa su usuario del motor (`loginParaMotor`). Un cambio de usuario se
  marca antes de tocar el motor (`usuario_cambiando_a`): si el panel cae a
  mitad, el buzón responde `409 mailbox_login_updating` hasta que el
  conciliador (al arrancar y en el vigilante) sabe con qué nombre quedó el
  principal, para no llamar nunca al motor con un nombre equivocado. La
  contraseña se sigue comprobando con la copia local del hash (sección 3.4),
  que no depende del nombre: sin copia, «no se puede comprobar ahora», nunca
  una pregunta al motor con el nombre equivocado. Las acciones del cambio van
  en fila con los cerrojos `altas:dominios → altas:<cliente> → cambio:<id> →
  buzon:<id> → estado-buzon:<id> | credenciales:<id> | contrasenas-app:<id>`,
  siempre en ese orden (la corrección de las suspensiones y el nombre visible
  también toman `buzon:<id>`).
- **Cambio de versión del motor.** Con el motor en mantenimiento ningún paso
  del cambio escribe en él (`503 engine_maintenance`), y el motor no se migra
  de la 0.15 a la 0.16 con un cambio sin terminar o con buzones que siguen
  con el usuario anterior: la migración oficial convierte cada cuenta por su
  nombre y el panel podría quedarse llamando a una cuenta con otro.
- **La cuenta oculta `configuration@` se va con el dominio.** La baja (y la
  cancelación que elimina el dominio nuevo) la retira del motor antes de
  borrar el dominio: no queda una cuenta con contraseña en un dominio que ya
  no es del cliente.
- **Auditoría.** Cada paso queda en la Actividad del cliente
  (`domain.migration_created`, `…_switched`, `…_rolled_back`, `…_cancelled`,
  `…_retired`, `…_mx_changed`) y cada cambio de usuario, con quién lo pidió
  (`mailbox.login_updated` con `por: panel|integracion|titular|enlace|baja|cancelacion|conciliador`).

## 12 bis. Plazos de conservación

`modules/plazos.ts` tiene en una sola tabla (`PLAZOS`) lo que el panel guarda
con fecha y cuánto tiempo, y el vigilante lo purga una vez al día
(`purgarPlazosSiToca`). Hoy todo es de 12 meses, contados por meses del
calendario:

- Registro de actividad (`audit_log`) y accesos de un solo uso
  (`sso_accesos`, `cuenta_accesos`): interés legítimo en la seguridad. Con
  una alerta crítica abierta, la actividad se conserva desde 30 días antes de
  que empezara.
- Envíos por la API (`messages`: remitente, destinatarios, fecha, estado y
  tamaño; nunca el cuerpo, salvo en las cuentas propias, ver «Texto de los envíos propios»): 12 meses exactos (Ley 25/2007, art. 5), también
  tras la baja del cliente. Solo se entregan con orden judicial; ninguna ruta
  los expone fuera del panel. El asunto es contenido (art. 1.3): se vacía a
  los 30 días y la fila sigue (criterio de Legal).
- Contadores diarios de la API (`api_usage`).

La purga solo toca las tablas del panel: nunca los registros del motor.

### Datos de tráfico del correo

La Ley 25/2007 obliga a conservar 12 meses quién se conecta y quién envía. Va en
`modules/trafico.ts`, con Stalwart 0.16 y 1.x (la 0.15 no tiene este registro:
hay que migrar el motor).

- **Qué se guarda.** De cada conexión: usuario, IP, protocolo, primera y última
  hora. De cada envío: usuario, remitente, destinatarios, IP y hora. Nunca el
  asunto ni el contenido: el motor no los manda (`engine/trafico.ts`).
- **Agrupación.** Las conexiones del mismo usuario, IP y protocolo con menos de 15
  minutos entre una y otra son una fila con su número de veces. Roundcube abre
  una por clic. Ninguna fila dura más de 24 horas: se abre otra, y así se conserva
  la fecha real y cada día vence por su cuenta. Los días siguientes de una misma
  conexión abierta llevan `veces` a 0.
- **Quién escribe desde fuera.** No se guarda (criterio de Legal): serían datos de
  personas que no son clientes.
- **IP real.** Desde Roundcube y desde la API, el motor solo ve una IP interna: la
  de la persona (o la de la aplicación) la anota el panel, como `webmail` y `api`.
- **Cómo llega.** El motor llama a `POST /api/motor/trafico` por la red interna,
  con la firma HMAC-SHA256 del cuerpo. La clave la genera el panel y se guarda
  cifrada. Un aviso no confirmado se repite durante un día, y uno repetido no se
  anota dos veces. Lo que llega por Traefik (con `X-Forwarded-For`) o sin firma se
  rechaza antes de leer el cuerpo.
- **Dónde.** En su propio fichero, `/data/trafico.db` (permisos `600`), separado de
  `mailway.db`. Entra en las copias con el resto de `/data`.
- **Plazo.** 12 meses exactos, con purga diaria y borrado que sobrescribe. La baja
  de un buzón o de un cliente no lo borra antes. La constancia de las entregas
  dura 60 meses y nunca lleva los datos entregados.
- **Copias.** Un dato vencido puede seguir hasta 210 días en una copia externa
  cifrada. Las copias no se consultan para contestar a una petición, y al restaurar
  una el panel purga al arrancar, antes de atender a nadie.
- **Quién.** `GET /api/trafico` y `POST /api/trafico/entregas` exigen
  `requireAdminSession`: ni un token de gestión (Skyway) ni una sesión delegada.
  Una entrega pide un buzón o una IP, las fechas, quién lo pide y la referencia de
  la autorización judicial. Queda apuntada en el almacén. En la actividad general
  solo sale que ha habido una entrega, sin decir de quién: un token la puede leer
  y al cliente no se le avisa.
- **Si deja de funcionar.** Un aviso crítico (`traffic_log`) salta si el motor
  rechaza la configuración o si un buzón ha usado el motor y a los 10 minutos no
  ha llegado nada.

El registro en fichero que traen algunos motores (`x:Tracer` de tipo `Log`), que
no caduca, se apaga cuando el motor ya escribe por la salida estándar. Ese
registro del contenedor lleva la hora, la IP, el buzón, el remitente, los
destinatarios y el tamaño de cada mensaje, nunca el asunto ni el texto. Docker lo
acota: cinco ficheros de 20 MB, y tres de 10 MB en los demás servicios. El límite de
90 días de los registros de Skyway no alcanza a los contenedores de Mailway.

Lo anterior al almacén de tráfico (versión 1.16) solo está en ese registro, y Docker
lo elimina al volver a crear el contenedor. Por eso, la primera actualización que
lo haría lo guarda antes, una sola vez, en `deploy/.registros-motor/` (carpeta `700` y
fichero `600`, de root), y no sigue si no puede. Se elimina a los 12 meses, con la
primera actualización posterior, y entra en las copias externas cifradas.

### Borrado real

Eliminar un buzón lo quita del servicio al momento, pero sus datos siguen un tiempo
en los ficheros. Dejan de estar así:

- **Motor (Stalwart 1.x).** Su almacén conserva los mensajes eliminados sin fecha de
  caducidad. `deploy/copias.sh almacen` lo exporta y lo vuelve a crear con el motor
  parado, dentro de la copia externa y como mucho una vez por semana. Dos
  exportaciones iguales, byte a byte, demuestran que no se ha perdido nada, y el
  motor tiene que arrancar antes, sin red, con otra copia del mismo almacén. El
  anterior solo se elimina con el motor en marcha sobre el nuevo. Si no responde, se
  conservan los dos y salta un aviso crítico: nunca se vuelve automáticamente, porque
  el nuevo puede tener correo recibido después. `almacen volver`, a mano, recupera el
  anterior y aparta el nuevo. Con un cambio sin cerrar o un almacén apartado no se
  empieza otro. Con la 0.15 y la 0.16 no se hace.
- **Correo web.** De Roundcube se quitan la fila del buzón, sus contactos, firmas,
  preferencias, cachés y sesiones, y se compacta la base. De Bulwark, sus ajustes
  cifrados y su archivo de cuentas. Bulwark nombra cada fichero con una huella del
  usuario tal como se escribió al acceder: se prueban minúsculas, primera letra en
  mayúscula y todo en mayúsculas; otra combinación quedaría, cifrada y sin nombre.
- **Bases del panel.** Lo borrado se sobrescribe (`secure_delete`) y el registro de
  escritura se vacía cada hora.
- **Avisos del panel.** Los del servidor nombran dominios y buzones de varios clientes.
  Al eliminar uno, los resueltos que lo nombran se borran y en los abiertos se quita
  solo su nombre (`olvidarEnAvisos`).
- **Motores anteriores.** Los volúmenes que se conservan tras cambiar de versión
  también guardan correo antiguo: se cuentan en `motoresAnteriores` y se retiran con
  `sudo mailway retirar-motor-anterior`.
- **Copias.** Lo eliminado sigue hasta 210 días en las copias externas cifradas.

`GET /api/integrations/info` publica las fechas (`borradoReal`), sin nombres. El
panel guarda los nombres de un buzón eliminado solo hasta que el correo web queda
limpio. La Actividad sí conserva su dirección, con el plazo de la Actividad.

La copia de Skyway tiene que pedirlo: `copias.sh almacen` no se ejecuta por su
cuenta ni con las actualizaciones.

## 12 ter. Traslado del correo anterior

El titular puede traer a su buzón el correo de otro proveedor, desde «Mi
buzón». Solo se ofrece con `MAILWAY_TRASLADO_TOKEN` (32 caracteres como
mínimo), el secreto del contenedor que hace la copia; sin él, las rutas
responden `404 traslado_no_disponible`. Está desactivado de serie; lo activa
`sudo mailway traslado on` (piezas y funcionamiento, en
[deploy/traslado/README.md](../deploy/traslado/README.md)).

- **La contraseña del proveedor anterior la escribe el titular**, con su
  sesión. Ni la administración ni un token de gestión pueden pedir, cambiar o
  repetir un traslado. Se guarda cifrada (sección 6), ninguna ruta la devuelve
  y no se registra.
- **Se elimina con el servidor y el usuario** al terminar, al cancelar, al
  suspender el buzón o su cliente, al eliminar el buzón, al desactivar el
  traslado (`mailway traslado off`) y al vencer el plazo: 7
  días desde la última copia o 30 desde la entrega, lo que llegue antes. El
  plazo se comprueba en cada vuelta del vigilante y antes de cada lectura o
  cambio. Un `CHECK` de la tabla impide conservar esos datos en un traslado
  cerrado.
- **Servidor de origen** (`core/servidorimap.ts`): solo un nombre público, sin
  IP ni puerto. Se resuelve con los resolutores públicos, y basta una
  dirección privada, de Docker, reservada o del propio servidor entre las
  suyas para rechazarlo. La respuesta es la misma que para un nombre que no
  existe, para que no sirva para explorar la red interna. La conexión tiene
  que ir a la dirección comprobada, no al nombre. Se vuelve a resolver y a
  comprobar justo antes de cada copia, también al repetirla, y el certificado
  se valida con el nombre antes de enviar la contraseña.
- Google y Microsoft no se admiten hasta tener su acceso propio.
- **Al panel y a la API de gestión solo salen el estado y las cifras**: nunca
  el servidor, el usuario, asuntos, remitentes ni nombres de carpetas. Los
  fallos son una lista cerrada: el texto que devuelve el otro servidor no se
  guarda, porque puede repetir la contraseña recibida.
- Un traslado abierto por buzón, 10 peticiones guardadas al día y 30 intentos
  al día, que cuentan también los de un servidor no válido.
- **Quien copia no tiene red.** El contenedor `mailway-traslado` va con
  `network_mode: none`, sin capacidades, sin privilegios y con la raíz en solo
  lectura; no tiene el socket de Docker ni los datos del panel. Solo alcanza
  tres sockets de `mailway-traslado-salida`: el panel, el IMAP interno del
  motor y una dirección pública por el puerto 993, que esa salida comprueba
  otra vez. Aunque el servidor de origen lograra ejecutar algo en él, no
  llegaría a la red interna ni a otros contenedores.
- **Las contraseñas no salen de la memoria del contenedor**: no van en los
  argumentos de una orden, en variables de entorno ni en registros. En el buzón
  de destino se entra con una contraseña de aplicación temporal, que se revoca
  al acabar cada copia, no con la del titular.
- **En el origen solo se lee**: nada se borra ni se marca como leído.
- **Rutas internas** (`/api/interno/traslado/*`): exigen el secreto en
  `X-Mailway-Token`, comparado en tiempo constante, y responden 404 a lo que
  llega por el proxy. Cada copia lleva un turno, y toda actualización exige que
  ese turno siga abierto: si el traslado se cancela, se suspende o vence, la
  copia se detiene (en unos 15 segundos, o 90 si el panel no responde) y un
  resultado tardío no reabre nada.
- **Copias de seguridad.** La contraseña del proveedor anterior se elimina de
  `mailway.db` al cerrar el traslado, pero una copia de seguridad hecha mientras
  estaba abierto la conserva, cifrada con la clave maestra, hasta que esa copia
  caduca, más de 30 días después. La copia incluye también esa clave: quien
  pudiera abrir la copia entera podría leer la contraseña. Por eso se pide una
  contraseña de aplicación creada solo para el traslado, y «Mi buzón» indica
  que se elimine en el proveedor anterior al terminar: desde ese momento, la
  que quede en una copia no sirve.

## 12 quater. Descarga del correo del buzón

El titular puede llevarse su correo desde «Mi buzón»: un ZIP con un MBOX por
carpeta (`modules/descargabuzon.ts`). **No se guarda en ningún sitio**: se genera
mientras se descarga, así que no queda en el disco ni en las copias de
seguridad.

- **Solo el titular**, con su sesión y escribiendo otra vez su contraseña
  principal. Los fallos cuentan en el mismo límite que el acceso. Ni la
  administración, ni el cliente, ni un token de gestión, ni un enlace de
  configuración pueden pedirla.
- **Dos pasos.** El primero (`POST /api/portal/descarga`) comprueba la contraseña
  y devuelve un código de un solo uso, que vale 60 segundos y solo en esa sesión.
  El segundo entrega el fichero; el código va en el cuerpo, nunca en la
  dirección, y no se registra.
- **Lee el buzón con una contraseña de aplicación temporal** (JMAP, con las
  credenciales del buzón y no las de administración). Se revoca al acabar, al
  cortarse, al fallar y si el código no se usa. Si el panel se reinicia a mitad,
  la retira el vigilante. Su nombre está reservado: nadie puede crear otra igual.
- **Se detiene** en unos segundos si se cierra la sesión, se suspende el buzón o su
  cliente o el motor entra en mantenimiento; tras 3 minutos sin que el
  navegador reciba nada, y a las 4 horas.
- **Una por buzón, dos en todo el servidor y cinco al día por buzón.** Los mensajes
  pasan por lotes de 4 MB como máximo, al ritmo de la descarga: la memoria no
  crece con el buzón.
- **Una descarga cortada no parece completa**: el índice del ZIP va al final y la
  conexión se cierra con error. El último fichero, `LEEME.txt`, lleva el
  recuento por carpeta.
- **Un mensaje que falta nunca pasa inadvertido.** Si el motor dice que ya no
  existe (se eliminó mientras se leía), se cuenta en `LEEME.txt`, en «Mi buzón» y
  en la actividad; si falta por otro motivo, la descarga falla. La lista de
  mensajes se reúne antes de empezar, y de nuevo si el buzón cambia entre dos
  páginas: moverlos de carpeta durante la descarga no los deja fuera. Los que
  llegan después no entran.
- **Nombres de carpeta** sin rutas, «..», controles ni nombres reservados, y sin
  repetir. En el MBOX se protegen las líneas que empiezan por «From ».
- **En la actividad**, la fecha, el buzón, el número de mensajes, el de los que
  ya no estaban y si acabó. Nunca carpetas ni asuntos.
- **Tiene que hacerse antes de la baja.** Con el buzón o el cliente suspendidos no
  se puede: quien administra el servicio lo reactiva mientras dura la descarga. Una
  vez eliminado el buzón, su correo ya no existe.

## 13. Recomendaciones operativas

- Mantén cerrados en el cortafuegos todos los puertos salvo 22, 25, 80, 443,
  465, 587, 993 y 4190.
- Conecta a Cloudflare tokens con los permisos mínimos (*Zona → Zona → Leer* y
  *Zona → DNS → Editar*) y limitados a las zonas necesarias; nunca la clave
  global.
- Da a cada integración su propio token de gestión, con caducidad si es
  temporal, y revoca los que no se usen. Para Skyway, un token de
  administración dedicado.
- Retira `MAILWAY_SMTP_ALLOW_SELF_SIGNED` en cuanto el motor tenga
  certificado.
- Revisa **Actividad** y **Avisos** con regularidad y configura al menos un
  canal de aviso.
- Ajusta «Envíos por buzón al día» de cada plan a lo que de verdad envían sus
  buzones, sobre todo en los planes con la API sin límite diario, que tras
  actualizar quedan con el máximo (sección 7, «Límite de envío por buzón»).
- Activa la actualización automática (`sudo mailway auto-update on`): los
  parches de seguridad llegan probados y, si algo falla al aplicarlos, el
  servidor vuelve solo a la versión anterior.
- Activa las copias externas de Skyway (`sudo skyway copias`), que guardan
  cifrado todo lo de Mailway, y guarda su contraseña fuera del servidor; sin
  Skyway, guarda cifradas las copias de `/data`, de los volúmenes del motor y
  de `deploy/.env` (sección 13.4 de DESPLIEGUE-SKYWAY.md).

## Texto de los envíos propios

De un envío por la API solo quedan sus datos (destinatario, asunto, estado y fecha). La excepción son las cuentas de
quien da el servicio, las de `MAILWAY_CLIENTES_PROPIOS`:

- La lista la fija el servidor; ni el panel ni un token la cambian. En la cuenta de un tercero no se guarda nada.
- Se guarda solo texto (sin HTML ni adjuntos), sin claves ni la parte secreta de los enlaces, y solo de la API, no de
  los formularios. De un correo que habla de códigos o contraseñas no queda texto (`server/src/core/copiacorreo.ts`).
- Lo ve solo una persona administradora con su sesión (`GET /api/messages/:id`). Se borra a los 30 días.
