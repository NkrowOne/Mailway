# Bulwark en Mailway (correo web por cliente)

[Bulwark](https://github.com/bulwarkmail/webmail) es un correo web JMAP
(Next.js, AGPL-3.0) y una de las dos opciones de correo web de Mailway, por
cliente, junto a Roundcube: los clientes nuevos empiezan con Roundcube, salvo
que Ajustes → Correo web diga Bulwark, y los que ya existían no cambian hasta que
la administración los pasa. Esta carpeta reúne sus piezas de
despliegue; sus dos servicios (`mailway-bulwark` y su pasarela,
`mailway-bulwark-gw`) están en los dos compose con el perfil `bulwark`, y el
instalador los activa y desactiva (ver «Activar y desactivar»). El panel ya
está conectado: la elección por cliente, su marca y la sincronización viven en
`server/src/modules/correoweb.ts` y `server/src/modules/bulwark.ts`. Para
quien opera el servidor, el resumen está en la sección 11.1 de
[docs/DESPLIEGUE-SKYWAY.md](../../docs/DESPLIEGUE-SKYWAY.md), y el modelo de
seguridad en [docs/SEGURIDAD.md](../../docs/SEGURIDAD.md) (sección 7).

- Versión fijada: **1.22.2**
  (`ghcr.io/bulwarkmail/webmail:1.22.2@sha256:707097284fdb66163c6fc4a6349fb0b82029054097063eb257b017eee2832e83`).
  En Docker Hub no hay imagen oficial: solo copias de terceros.
- Necesita **Stalwart 0.16.6 o posterior** (ensayado con 0.16.25, 0.16.27 y
  1.3.1). Con el motor 0.15.5 no funciona. La 1.22.2 es la última versión de
  Bulwark que funciona con la 0.16 (la 1.23 exige Stalwart 1.0.3 o
  posterior): se queda en ella mientras haya instalaciones con la 0.16.

## Activar y desactivar

```bash
sudo mailway bulwark on       # o: sudo bash deploy/instalar.sh --activar-bulwark
sudo mailway bulwark status   # o: --estado-bulwark (no cambia nada)
sudo mailway bulwark off      # o: --desactivar-bulwark
```

- **Solo con Stalwart 0.16 o 1.x** (`MAILWAY_MOTOR=stalwart-0.16` o
  `stalwart-1`). Con la 0.15,
  `on` se niega sin cambiar nada y remite a `sudo mailway migrar-motor`.
- **Activo por defecto**: con la 0.16 o la 1.x y `MAILWAY_BULWARK` sin valor en
  `deploy/.env`, la instalación o la primera actualización lo activa como
  `on`. Con la 0.15 se queda sin valor (y avisa): se activará en la primera
  actualización tras migrar el motor.
- **`on`** deja `MAILWAY_BULWARK=1` en `deploy/.env` y aplica como
  `--actualizar`: genera **una vez** los dos secretos (ver «Secretos»), levanta
  Bulwark y su pasarela (el instalador añade `--profile bulwark` a cada orden
  de Compose mientras está activo), espera a que estén sanos y da al panel sus
  tres variables (junto a Skyway, en las del servicio del panel, que se
  redespliega; en la instalación autónoma, por el compose):

  | Variable del panel | Valor |
  |---|---|
  | `MAILWAY_BULWARK_URL` | `http://mailway-bulwark:3000` (API de administración, red interna) |
  | `MAILWAY_BULWARK_ADMIN_PASSWORD` | la de `BULWARK_ADMIN_PASSWORD` |
  | `MAILWAY_BULWARK_BACKEND_URL` | `http://mailway-bulwark-gw:8080` (destino de Traefik) |

  Sin las tres, el panel no ofrece Bulwark y sus clientes siguen en Roundcube.
- **`off`** deja `MAILWAY_BULWARK=0`, quita las tres variables del panel (sus
  clientes vuelven a Roundcube) y retira los dos contenedores. **No borra
  nada**: los volúmenes `mailway-bulwark-*` y los secretos de `deploy/.env` se
  conservan, y un `on` posterior recupera la marca, la política, la
  administración y los ajustes de los usuarios.
- **Una actualización respeta la elección**: solo lo activa si nunca se ha
  elegido; con `MAILWAY_BULWARK=0` (lo que deja `off`) no lo vuelve a activar
  y retira sus contenedores si quedara alguno. Nunca cambia el correo web de
  los clientes que ya existen.
- **Volver a la 0.15** (`sudo mailway revertir-motor`) lo desactiva (con sus
  datos): Bulwark necesita la 0.16, y el panel deja de ofrecerlo solo al ver
  la 0.15. Tras migrar de nuevo, `on`.
- `--comprobar` (y `mailway update --auto`) revisa, con Bulwark activo, sus
  dos contenedores, su salud a través de la pasarela, el certificado de
  `MAIL_HOSTNAME` que ve en el 443 interno del motor, que el motor escucha
  ahí y si su bloqueo por fallos caduca (aviso, sin contar como incidencia).
  `status` dice además si el panel tiene las tres variables (sin mostrarlas).
- **Copias de seguridad**: sus tres volúmenes (`mailway-bulwark-ajustes`,
  `mailway-bulwark-admin`, `mailway-bulwark-estado`) y `deploy/.env`, que
  guarda `BULWARK_SESSION_SECRET` (sin él, los ajustes copiados no se pueden
  leer). El resumen del instalador muestra la orden.

## Cómo encaja

```
Navegador ──HTTPS──▶ Traefik ──▶ mailway-bulwark-gw :8080 (nginx) ──▶ mailway-bulwark :3000
    │                                                                    │ comprobaciones de acceso
    │                                                                    ▼ (red interna exenta)
    └──JMAP con CORS──▶ Traefik ──▶ mailway-mail-gw :8080 ──▶ mailway-mail :8080
                                     (pasarela del motor)       https://MAIL_HOSTNAME → 10.203.53.10:443
Panel ──http://mailway-bulwark:3000/api/admin──▶ marca por dominio y política
```

- **La aplicación** (páginas, ajustes del usuario) pasa por la pasarela.
- **El correo no pasa por Bulwark**: el navegador habla JMAP directamente con
  el motor en `https://MAIL_HOSTNAME`, otro origen, a través de la pasarela
  del motor (`mailway-mail-gw`, `deploy/motor/pasarela`), que le entrega la IP
  real. Por eso el motor necesita CORS permisivo y el correo y sus adjuntos no
  cuentan para los límites de la pasarela de Bulwark.
- **Bulwark comprueba contraseñas desde el servidor** (antes del acceso y al
  crear su sesión). Esas peticiones salen de su contenedor: tiene que llegar al
  motor por la red interna, la exenta del bloqueo automático, o el motor lo
  bloquearía a la primera oleada de contraseñas erróneas. `JMAP_SERVER_URL` es
  la dirección pública (el navegador también la usa), así que el contenedor
  resuelve `MAIL_HOSTNAME` a la IP interna del motor con `extra_hosts` y
  entra por su 443, que sirve el certificado de `MAIL_HOSTNAME`.
- **El panel aplica la marca de cada cliente** con la API de administración de
  Bulwark, directamente por la red interna (la pasarela la cierra).

## Ficheros

| Fichero | Qué es |
|---|---|
| `nginx/nginx.conf` | Configuración de la pasarela (ver «Pasarela»). |
| `nginx/mailway.js` | Módulo njs de la pasarela: cada webmail de marca solo para su cliente y la cookie y la ruta de la bienvenida (ver «Acceso por cliente y bienvenida»). |
| `nginx/acceso/` | Pantalla del acceso único de la dirección general, que lleva a cada buzón a su correo web (ver «Acceso único»). |
| `nginx/bienvenida/tema.css` | Hoja de Mailway que la pasarela enlaza en el `<head>` de cada página: el modo oscuro en la noche de Nubimio (ver «Modo oscuro») y la pantalla de acceso con el diseño de la de Roundcube (ver «Pantalla de acceso»). |
| `nginx/bienvenida/bienvenida.js` | Script de Mailway que la pasarela añade a cada página: la bienvenida tras el cambio (y la guía a petición), Nubimio en el acceso y en Configuración, la llave de acceso, el nombre en la barra superior, el botón «Correo», «Insertar imagen» y el aviso de acceso denegado. No es código de Bulwark. |
| `nginx/cloudflare.conf` | Rangos de Cloudflare para la pasarela. **Generado**: no se edita. |
| `cloudflare/rangos.txt` | Fuente única de los rangos de Cloudflare (IPv4 e IPv6), también para la pasarela del motor. |
| `cloudflare/generar.sh` | Regenera `nginx/cloudflare.conf` y `deploy/motor/pasarela/cloudflare.conf`; `--comprobar` falla si alguno no está al día. |
| `bulwark.env` | Valores fijos de Mailway para Bulwark (`env_file`). |
| `marca/mailway/` | Logotipo y favicon de la instancia, montados en `/app/public/branding/mailway`. |
| `prueba.sh` | Ensayo con contenedores reales (ver «Ensayo»). |
| `prueba-navegador.cjs` | Parte del ensayo con un Chromium real (Playwright), opcional. |

Los servicios están en `deploy/docker-compose.mail.yml` y
`deploy/docker-compose.standalone.yml` (perfil `bulwark`); su activación, en
`deploy/instalar.sh` y `deploy/mailway.sh`. La lógica del panel está en
`server/src/modules/bulwark.ts` (marca por dominio, política, huella y
cliente de la API de administración) y `server/src/modules/correoweb.ts`
(elección por cliente, marca y sincronización), y sus pruebas en
`server/test/bulwark.test.ts`. Esas pruebas también exigen que
`cloudflare/rangos.txt` coincida con los rangos de
`deploy/roundcube/mailway.php` y de `server/src/modules/whitelabel.ts`, y que
este README, `prueba.sh` y `bulwark.env` fijen lo mismo.

## Servicios en los compose

Los dos están en `deploy/docker-compose.mail.yml` (en `skyway-edge`) y en
`deploy/docker-compose.standalone.yml` (en `mailway-edge`), con
`profiles: ['bulwark']`: ninguna orden de Compose los crea sin ese perfil, y
el instalador solo lo añade con Bulwark activo.

| | `mailway-bulwark` | `mailway-bulwark-gw` |
|---|---|---|
| Imagen | `ghcr.io/bulwarkmail/webmail:1.22.2@sha256:707097284fdb66163c6fc4a6349fb0b82029054097063eb257b017eee2832e83` | `nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce` (la misma que la pasarela del motor) |
| Redes | `mailway-internal` (el motor, desde la subred exenta) y la de Traefik (la pasarela y el panel) | la de Traefik (por ella llega también a Roundcube, `mailway-webmail:80`, para Roundcube dentro de Bulwark; nunca la interna) |
| Puertos publicados | ninguno | ninguno |
| Sistema de ficheros | solo lectura; tmpfs en `/tmp` y `/app/.next/cache` | solo lectura (usuario 101); tmpfs en `/tmp` |
| Capacidades | ninguna, sin privilegios nuevos | ninguna, sin privilegios nuevos |
| Volúmenes | `mailway-bulwark-ajustes` (`/app/data/settings`), `mailway-bulwark-admin` (`/app/data/admin`: configuración, política, `admin.json` y las imágenes de marca que sube el panel) y `mailway-bulwark-estado` (`/app/data/admin-state`); `marca/mailway` en solo lectura | `nginx/` en solo lectura |
| Salud | `GET 127.0.0.1:3000/api/health` | `GET 127.0.0.1:8081/salud` |
| Huella | `mailway.bulwark-marca` (`marca/mailway/*`) | `mailway.bulwark-gw-config` (`nginx/*`) |

- **Entorno de Bulwark**: `bulwark.env` (`env_file`) y, de cada instalación,
  `JMAP_SERVER_URL=https://${MAIL_HOSTNAME}`, `SESSION_SECRET` y
  `ADMIN_PASSWORD` (de `BULWARK_SESSION_SECRET` y `BULWARK_ADMIN_PASSWORD`,
  sin `:?`: Compose las exigiría también con el perfil apagado; el instalador
  no activa Bulwark sin ellas), `APP_NAME: Mailway` y
  `LOGIN_WEBSITE_URL` (`MAILWAY_PANEL_URL` + `/mi-buzon`).
- **Entorno de la pasarela**: `MAILWAY_PANEL_INTERNAL_URL`,
  `MAILWAY_WEBMAIL_TOKEN` y `MAILWAY_DISENO_ANTERIOR`
  (`${MAILWAY_DISENO_ANTERIOR:-1}`; con `0`, Roundcube dentro de Bulwark
  queda retirado: `sudo mailway bulwark roundcube off`). Para el acceso único,
  `MAILWAY_WEBMAIL_HOST` (`WEBMAIL_HOSTNAME`) y `MAILWAY_PANEL_URL`.
- **`extra_hosts`**: `MAIL_HOSTNAME` → la IP interna del motor
  (`MAILWAY_MAIL_INTERNAL_IP`). Sus comprobaciones de acceso salen así por la
  subred exenta y llegan al 443 del motor, que sirve el certificado de
  `MAIL_HOSTNAME` que pone el extractor (con la 0.16 siempre está en marcha).
- **Huellas**: las calcula el instalador (`huella_carpeta`). nginx no relee su
  configuración y Next.js solo sirve los ficheros de `public/` que había al
  arrancar: si cambian tras un `git pull`, Compose recrea el contenedor. Un
  cambio de `bulwark.env` lo detecta el propio Compose.

Las únicas etiquetas de Traefik son las de la dirección general
(`mailway-webmail-unico`, ver «Acceso único»): los nombres `webmail.<dominio>` de los clientes que
usan Bulwark los publica el panel en `/api/traefik/config`, con el servicio
`mailway-bulwark` hacia `http://mailway-bulwark-gw:8080`. El puente de Skyway
lo admite: su saneado (`server/src/mailwaytraefik.ts` de Skyway) acepta
destinos `http://<contenedor>:<puerto>` cuyo nombre empieza por `mailway-`.
Bulwark no tiene ruta pública propia: siempre se llega por la pasarela.

Bulwark también está en la red de Traefik para que el panel (que despliega
Skyway) llegue a su API de administración. Cualquier otro contenedor de esa
red llega a él sin pasar por la pasarela: la administración sigue protegida
por `ADMIN_PASSWORD` (5 intentos por IP y 50 en total cada 15 minutos), igual
que la API del motor lo está por la suya. El panel guarda en memoria la
cookie de dispositivo que Bulwark (1.21+) da tras un acceso correcto y la
presenta al volver a iniciar sesión: sus intentos cuentan aparte (5 cada 15
minutos), así que quien agote el cupo compartido no le corta la
sincronización (salvo justo después de reiniciar el panel, que la pierde).

## Secretos

Los dos los genera el instalador **una sola vez** (al activarlo por primera
vez), los guarda en `deploy/.env` (600) y no los muestra nunca. Desactivar
Bulwark los conserva.

- `BULWARK_SESSION_SECRET`: 32 bytes aleatorios en hexadecimal (64
  caracteres; Bulwark exige al menos 32 y el instalador no lo activa con uno
  más corto), como `ROUNDCUBE_DES_KEY`. Cifra las cookies de sesión (con la
  contraseña del buzón dentro) y los ajustes sincronizados. Quien tenga este
  secreto y una cookie robada recupera la contraseña: se guarda como el resto
  de `deploy/.env`. **Rotarlo** cierra todas las sesiones y deja ilegibles los
  ajustes sincronizados de los usuarios (el instalador lo avisa si genera uno
  con ajustes ya guardados).
- `BULWARK_ADMIN_PASSWORD`: 24 bytes aleatorios en hexadecimal; solo la
  conocen el panel (`MAILWAY_BULWARK_ADMIN_PASSWORD`) y Bulwark. **Bulwark la
  lee una sola vez**: en el primer arranque guarda su hash en `admin.json`
  (volumen `mailway-bulwark-admin`) y después ignora la variable. Si
  `deploy/.env` la pierde, el instalador reutiliza la que tiene el panel o,
  si no puede, genera otra y retira ese `admin.json` para que Bulwark la tome.
  Para cambiarla a mano: la nueva en `deploy/.env`, y
  `docker run --rm -v mailway-bulwark-admin:/a alpine rm /a/admin.json && sudo mailway update -y --reaplicar`.
  Si no coinciden, el panel lo dice con el error `bulwark_credenciales`.

## Valores de `bulwark.env`

| Variable | Valor | Por qué |
|---|---|---|
| `STALWART_FEATURES` | `false` | Sin pestaña Seguridad: contraseña, contraseñas de aplicación y 2FA siguen en «Mi buzón», que conserva las contraseñas de aplicación, limpia enlaces y sesiones del portal y deja auditoría. |
| `STALWART_JMAP_PASSTHROUGH_ENABLED` | `false` | Cierra `/api/account/stalwart/jmap`, el paso a los métodos `x:` con la sesión del usuario (la pasarela también lo cierra). |
| `LOGIN_SHOW_TOTP`, `LOGIN_SHOW_TOKEN_LOGIN` | `false` | Mailway no usa 2FA del motor ni acceso con token. |
| `LOGIN_SHOW_REMEMBER_ME` | `true` | «Recordarme» a la vista y sin marcar: la sesión acaba al cerrar el navegador salvo que se pida, y entonces dura 7 días (`organisation.session` de la política). Sin ella, Bulwark (1.15+) recuerda cada acceso, con la contraseña cifrada en la cookie, y «Mi buzón» no puede cerrar esas sesiones. |
| `STALWART_ADMIN_ACCESS` | `off` | Ser administrador del motor no abre la administración de Bulwark: solo `ADMIN_PASSWORD`. |
| `ALLOW_CUSTOM_JMAP_ENDPOINT`, `OAUTH_ENABLED` | `false` | Un único servidor JMAP, el de la instalación. |
| `DESKTOP_BROWSER_SIGN_IN` | `false` | Sin «Acceder con el navegador» de la aplicación de escritorio de Bulwark (1.21+): comprobaría la contraseña contra el motor sin pasar por el acceso por cliente. La pasarela también cierra sus rutas. |
| `BULWARK_TELEMETRY`, `BULWARK_UPDATE_CHECK`, `CONNECTOR_ENABLED` | `off`/`false` | Nada hacia servicios de Bulwark. Las versiones se actualizan con `mailway update`. |
| `SEARCH_ENGINE_INDEXING`, `LOGIN_SHOW_VERSION` | `false` | Sin indexación ni versión a la vista de quien no ha entrado. |
| `TRUSTED_PROXY_DEPTH` | `1` | La pasarela entrega una sola IP, la real. |
| `COOKIE_SECURE`, `COOKIE_SAME_SITE` | `true`, `lax` | Siempre HTTPS; `lax` deja llegar desde el enlace del portal con la sesión. |
| `SETTINGS_SYNC_ENABLED` | `true` | Ajustes del usuario en el servidor, cifrados con `SESSION_SECRET`. |
| `LOG_FORMAT`, `LOG_LEVEL` | `json`, `info` | Registro estructurado. |
| `VERSION_CHECK_DATA_DIR`, `TELEMETRY_DATA_DIR` | `/tmp/…` | Con la raíz en solo lectura; sin esto, `/api/system/update-status` responde 500. |
| `APP_SHORT_NAME`, `FAVICON_URL`, `PWA_ICON_URL`, `APP_LOGO_*`, `LOGIN_LOGO_*_URL` | marca de Mailway | Sin ellos se verían el logotipo y el favicon de Bulwark en cualquier nombre sin marca propia. |
| `LOGIN_LOGO_MAX_HEIGHT`, `LOGIN_LOGO_MAX_WIDTH` | `64px`, `240px` | El logotipo del acceso cabe apaisado (sin ellas, una caja de 64×64 lo encoge). Son de toda la instancia. Como solo ponen un máximo, el logotipo necesita un tamaño propio: el de la instancia (`marca/mailway/logo.svg`, el de Nubimio) lleva `width` y `height` (64×64), y sin ellos se quedaría en 0×0; los de los clientes son PNG, JPEG o WebP, que ya lo tienen. |

No se fija `PWA_THEME_COLOR`: sin él, Bulwark ajusta el color de la barra del
navegador al tema claro u oscuro.

El idioma por defecto de Bulwark es el inglés y no se configura en marcha:
la pasarela añade `es` con el peso mínimo al `Accept-Language` (y `es` si no
llega ninguno), así que un navegador en un idioma que Bulwark no tiene ve el
español y uno en un idioma que sí tiene, el suyo. Lo que no se puede
configurar en 1.22: el registro de los textos en español mezcla «tú» y
«usted»; «Bulwark» aparece en algunos textos.

## Pasarela

Lo que hace `nginx/nginx.conf`, comprobado en el ensayo:

- **404** en `/admin`, `/setup`, `/api/admin`, `/api/setup`, `/api/auth/impersonate`
  (suplantación con JWT), `/api/account` (métodos `x:` de Stalwart) y
  `/api/dev-jmap`, sin distinguir mayúsculas y sobre la ruta normalizada
  (`/api/%61dmin`, `//admin` y `/admin/../admin` también). También en
  peticiones con la cabecera `Next-Action` (acciones de servidor de Next.js,
  que se invocan desde cualquier ruta; Bulwark no tiene ninguna, comprobado
  hasta la 1.22.2).
- **404 en los accesos que Mailway no usa** y que no pasarían por la
  comprobación por cliente: `/api/auth/totp-token-exchange` (contraseña y
  código TOTP a tokens del motor), `/api/auth/sso/` y `/api/auth/reauth/`
  (inicio de sesión único), `/api/auth/pair/` (vincular un móvil: crearía una
  contraseña de aplicación fuera de «Mi buzón»), `/api/auth/token` salvo
  `DELETE` (canjear y renovar tokens OAuth; cerrar sesión solo borra cookies)
  y, desde la 1.20 (móvil) y la 1.21 (escritorio), el traspaso del acceso a
  las aplicaciones de Bulwark:
  `/api/auth/handoff/` (móvil: guarda la contraseña para entregársela a la
  aplicación), `/api/auth/desktop-handoff/` (escritorio: la comprueba contra
  el motor), `/api/auth/desktop-oauth` y `/api/auth/discover-server`. El
  acceso con contraseña no los usa.
- Excepciones de solo lectura (GET y HEAD) que el correo web necesita y que
  Bulwark deja públicas por diseño: `/api/admin/policy` (sin ella el
  navegador vuelve a la política por defecto y pierde la de Mailway),
  `/api/admin/branding/<fichero>` (recursos de marca subidos) y
  `/api/admin/themes/<id>/css`.
- **Rutas propias de Mailway**: `/_mailway/bienvenida.js`, `/_mailway/bienvenida`,
  `/_mailway/tema.css` (el modo oscuro y la pantalla de acceso), `/_mailway/llave`
  (la llave de acceso, ver «Llave de acceso») y la interna `/_mw_bulwark_sesion`
  (solo para la pasarela: abre la sesión de Bulwark tras canjear el código de
  la llave; desde fuera no se llega).
- **404 en `/api/favicon`, `/api/bimi`, `/api/remote-content` y
  `/api/translate`**: el servidor de Bulwark pediría el favicon y el logotipo
  BIMI (1.19.1) a cada dominio que escribe a un buzón (el remitente sabría
  cuándo se ve su correo), descargaría las imágenes remotas de los mensajes
  (1.22) y la traducción va a MyMemory. La traducción es un complemento
  (apagados), los favicons y BIMI van apagados con candado en la política
  (`senderFavicons`) y las imágenes por el servidor, con
  `remoteContentProxyEnabled`; la pasarela los corta igual. Sin favicon,
  Bulwark muestra las iniciales.
- **IP real**: Bulwark recibe una sola IP en `X-Forwarded-For` y `X-Real-IP`.

  | Petición que llega de Traefik | IP para Bulwark |
  |---|---|
  | Último salto ajeno a Cloudflare | ese salto (lo escribe Traefik) |
  | Último salto de Cloudflare con un salto anterior (Traefik con `trustedIPs`) | el salto anterior |
  | Último salto de Cloudflare, sin salto anterior (Traefik de Skyway) | `CF-Connecting-IP` |
  | Último salto de Cloudflare sin datos del visitante | el nodo de Cloudflare |
  | Conexión desde fuera de las redes de Docker | la suya, sin creer cabeceras |

  `CF-Connecting-IP`, `Forwarded` y `True-Client-IP` no llegan a Bulwark.
  `Host` y `X-Forwarded-Host` pasan tal cual: Bulwark elige la marca por el
  nombre y compara el origen con él. Cualquier contenedor de las redes de
  Docker se trata como Traefik (no hay forma de distinguirlos), igual que en
  `roundcube/mailway.php`.
- **Límite en las comprobaciones de credenciales** (`POST`/`PUT` en
  `/api/auth/*`): 20 por minuto y ráfagas de 40 por IP real, 180 por minuto en
  toda la instancia. `/api/auth/stalwart-context` y `/api/auth/session`
  comprueban la contraseña desde Bulwark; hasta la 1.13 lo hacían sin límite
  propio (un oráculo de contraseñas) y desde la 1.17 aplican el presupuesto
  de 5 fallos por IP cada 15 minutos (ensayo: como mucho 5 de 40 reciben
  respuesta). Las lecturas no gastan.
- HSTS de un año (sin `includeSubDomains`: el dominio es del cliente), sin
  `X-Powered-By` (desde la 1.18 Bulwark lo pone en cada respuesta), cuerpos de hasta 30 MB, tiempos de 60 a 120 s, búferes
  para la CSP de Bulwark y sus cookies.
- Registro de acceso en JSON con la IP real y la ruta **sin la cadena de
  consulta** (el acceso con token y la vuelta de OAuth llevan secretos en
  ella), sin cabeceras.
- `127.0.0.1:8081/salud`, solo dentro del contenedor, para el healthcheck.
- La API de la copia de la lista de cuentas (`/api/account-archive` y lo que
  cuelga de ella) responde 404, con cualquier método.
- **Varias cuentas** (`mailway.js`): Bulwark guarda cada buzón del navegador en
  una ranura (`?slot=N`), con sus cookies. La pasarela admite cinco (0 a 4),
  comprueba el cliente de cada una como la primera y rechaza la sesión sin un
  usuario reconocible. `POST`, `PUT` y `DELETE` de `/api/auth/*` exigen
  `Origin` del propio webmail (y JSON si llevan cuerpo). Un acceso normal borra
  las demás cuentas; solo `/login?mode=add-account` las conserva. En la
  dirección general, esa pantalla se abre con una sesión ya iniciada; sin ella,
  va al acceso único. Salir de una cuenta no toca las otras y solo retira la
  contraseña temporal de llave si era la suya. La llave de acceso cuenta como
  acceso normal en todos los webmail: borra las cookies de las demás cuentas y
  el script, lo que Bulwark recuerda de ellas. Con cinco cuentas, `verify`
  rechaza la sexta con `X-Mailway-Acceso: tope` y el script lo explica.

Los rangos de Cloudflare se cambian en `cloudflare/rangos.txt` y se regeneran
con `bash deploy/bulwark/cloudflare/generar.sh`; las pruebas fallan si
`nginx/cloudflare.conf`, `mailway.php` o `whitelabel.ts` no coinciden.

### Acceso por cliente y bienvenida

La pasarela carga njs (el módulo viene en la imagen de nginx) y
`nginx/mailway.js`. Habla con el panel por la red interna
(`MAILWAY_PANEL_INTERNAL_URL`, con `MAILWAY_WEBMAIL_TOKEN` en
`X-Mailway-Token`); sin esas variables, o con el panel caído, deja pasar y no
hay bienvenida: Bulwark nunca depende del panel.

- **Cada webmail de marca, solo para su cliente.** En `/api/auth/verify`,
  `/api/auth/stalwart-context` y `/api/auth/session`, la pasarela pasa la
  petición a Bulwark (subpetición interna a `/_mw_bulwark/`) y, si Bulwark
  acepta la contraseña, pregunta al panel (`POST /api/webmail/acceso`) si el
  buzón es del cliente dueño de ese nombre. Si no lo es: `verify` responde
  `{"result":"unauthorized"}` con `X-Mailway-Acceso: otro-cliente` (el script
  de la bienvenida lo explica en pantalla), `GET`/`PUT /session` 401 y lo
  demás 403, sin las cookies de Bulwark. Con una contraseña mala no se
  pregunta al panel: la respuesta es la de siempre.
- **Bienvenida tras el cambio.** Cuando Bulwark acepta a un buzón permitido,
  la pasarela pone la cookie `mw_bienvenida` (firmada con HMAC, `HttpOnly`,
  `Secure`, `SameSite=Strict`, `Path=/_mailway/`, 30 días; salir la borra).
  `GET /_mailway/bienvenida` pregunta al panel por ese buzón en ese webmail y
  `POST /_mailway/bienvenida` (solo con el `Origin` del propio webmail) la
  marca como vista. Con `sub_filter`, cada página carga
  `/_mailway/bienvenida.js`, que la pinta en un Shadow DOM con los colores de
  Bulwark y el logotipo del servicio (Ajustes → Correo web; sin uno propio,
  «Mailway» con el símbolo de Nubimio): la portada en el centro y cada paso al
  lado de lo que señala, con el resto de la página atenuado y las teclas
  dibujadas como teclas. Para que `sub_filter`
  vea el HTML, la pasarela pide las páginas a Bulwark sin comprimir y las
  comprime ella; el resto sigue pidiendo compresión.
- **La guía sustituye al aviso y al recorrido de Bulwark** («Bienvenido a tu
  buzón», «Iniciar tour»), que `tema.css` oculta siempre. Si Bulwark iba a
  mostrar su aviso (`[data-welcome]`) y no toca la bienvenida del cambio, sale
  la guía con «Te damos la bienvenida a tu correo»; al cerrarla se pulsa la ×
  del aviso, que Bulwark guarda en los ajustes del buzón. Si se pide su
  recorrido (Configuración → General o la ventana de los atajos,
  `[data-tour-layer]`), el script lo detiene con Esc y abre la guía.
- **Alinear una imagen no mueve el texto.** En el editor de Bulwark una imagen
  va dentro del párrafo y alinear mueve el párrafo entero. El script envuelve
  la orden `setTextAlign` del editor: con una imagen seleccionada (o el cursor
  justo detrás), la pasa a su propio párrafo y alinea solo ese, en un cambio
  que se deshace de una vez. Si una versión del editor no lo permite, queda la
  orden de Bulwark.
- Nubimio, la empresa que da el servicio, firma también el correo web:
  - Acceso: «Ofrecido por» y su logotipo bajo el formulario, al
    final del pie de Bulwark (la empresa y los enlaces de cada cliente siguen
    encima). Enlaza con nubimio.com. El mismo «Ofrecido por nubimio_» va al
    pie de la columna de carpetas (barra lateral en escritorio y cajón en
    móvil), como en Roundcube, alineado con los iconos de las carpetas.
  - Configuración: después de la tarjeta «Acerca de» de Bulwark (desde la
    1.21, en la página «Acerca de», la última de la lista; en la 1.17, al pie
    de la barra lateral de Configuración), su bloque:
    el logotipo (enlace a nubimio.com) y, uno debajo de otro, «Guía de la
    bandeja», «Cambiar contraseña» (el «Mi buzón» del cliente que da el
    panel, en otra pestaña) y «Soporte» (`hola@nubimio.com`).
    «Llaves de acceso» (junto a «Cambiar contraseña») lleva a «Mi buzón»
    (`#llaves-acceso`): añadir una llave desde el webmail solo existe en
    Roundcube.
    La guía es la misma bienvenida a petición
    (`GET /_mailway/bienvenida?repaso=1`): vuelve a la bandeja con la
    navegación de Bulwark (una recarga cerraría la sesión que no se recuerda)
    y no se anota como vista.
  - Cada bloque va en su Shadow DOM y sigue el tema claro u oscuro. Los
    enlaces externos abren otra pestaña con `noopener`. Si una versión de
    Bulwark cambia esos sitios, no se pintan.
- **Sesión como en Roundcube.** El script cierra la sesión al fallar la
  contraseña (cambiada o buzón suspendido) y tras 30 minutos sin actividad
  en ninguna pestaña si no se pidió «Recordarme» (el `session_lifetime` de
  Roundcube; con varias cuentas, basta una sin «Recordarme», y se cierran todas), y lo avisa en el acceso con los textos de `mailway_sesion`.
  Cerrar bloquea las peticiones con credenciales que queden, borra las
  cookies de «Recordarme» de todas las cuentas
  (`DELETE /api/auth/session?all=true`) y lo que Bulwark guarda en el
  navegador, y avisa a las demás pestañas. Solo mira el estado de las
  respuestas del motor y una huella de la cabecera `Authorization` que
  funcionó, nunca la credencial. Inserta sus bloques solo cuando React ya ha
  recorrido ese nodo.
- **«Recordarme» dura 7 días como máximo**, igual que en Roundcube: la política
  fija `organisation.session` en `{ idleMinutes: 0, maxHours: 168,
  warnSeconds: 60 }` (`HORAS_SESION_BULWARK`; sin ella, Bulwark recuerda 30
  días). La casilla sigue sin marcar y el script la rotula «Recordarme durante
  7 días» («Remember me for 7 days»); sin marcarla, la sesión acaba al cerrar
  el navegador. Un cambio de esos tres valores en Bulwark lo corrige la
  siguiente sincronización (`politicaCoincide()` compara solo esas claves).
- **Llave de acceso** (botón «Usar llave de acceso» en el acceso, como en
  Roundcube; el texto del campo de la contraseña es «Escribe tu contraseña»).
  `GET /_mailway/llave?disponible=1` responde `{disponible}` y decide si el
  botón se pinta. Con el botón, `GET /_mailway/llave[?recordar=1]` pide al
  panel `GET /api/webmail/llave/portal?host=…&webmail=bulwark`, pone la cookie
  `__Host-mw_llave` (estado aleatorio, 10 min, `Lax`) y redirige al «Mi
  buzón» del cliente (`/mi-buzon/correo-web?destino=…&estado=…&webmail=bulwark`),
  donde se usa la llave. De vuelta en
  `https://<webmail>/_mailway/llave?codigo=…&estado=…`, la pasarela comprueba
  el estado con la cookie, canjea el código (`POST /api/webmail/llave`, un
  solo uso, 2 min, ligado al nombre) por el usuario del motor y una contraseña
  de aplicación temporal (12 h; 7 días con «Recordarme»), abre la sesión con
  `POST /api/auth/session` (`/_mw_bulwark_sesion`) y lleva a la bandeja. Ante
  cualquier fallo, `/login?mwllave=error` con un aviso y la contraseña
  temporal retirada. Al cerrar sesión (`DELETE /api/auth/session`) la
  pasarela retira esa contraseña con la cookie firmada `mw_llave_sesion`.
  `/_mailway/llave` comparte los límites de las credenciales
  (`mw_credenciales_ip` y `mw_credenciales_instancia`). Detalle del flujo en
  el comentario «Llave de acceso» de `nginx/mailway.js` y en
  `docs/INTEGRACIONES.md`.
- **Modo oscuro** (`nginx/bienvenida/tema.css`, servido en
  `/_mailway/tema.css` y enlazado con `sub_filter` antes de `</head>` junto
  con `bienvenida.js`): la noche de Nubimio, como Roundcube, en lugar del casi
  negro de Bulwark, con las variables `--color-*` y, en Mountain View, las
  `--mv-*`. Solo cuenta si el titular no ha elegido un tema de Bulwark propio
  (`:not(:has(#active-theme))`); el modo claro no cambia, salvo en el
  acceso.
- **Pantalla de acceso** (la misma hoja): el diseño de la de Roundcube, para
  que entrar en uno u otro sea la misma pantalla. En escritorio, el
  `.login-backdrop` de Bulwark pasa a ser un panel con la noche de Nubimio, la
  palabra «nubimio_» y la bandeja dibujada, y la tarjeta queda sobre el papel;
  hasta tableta, una columna con la tarjeta sobre un cielo que baja de la
  noche al papel (el único degradado de la marca, ver `DESIGN.md`,
  «Webmail»). Solo CSS sobre el marcado de Bulwark
  (`components/auth/login-frame.tsx`), con los dibujos incrustados como
  `data:` (la CSP los admite): son los de Roundcube (`nubimio.svg` y
  `.mw-escena`), y al cambiar uno hay que cambiar el otro. La marca del
  cliente sigue en la tarjeta; «nubimio_» solo aparece junto al logotipo de
  Mailway (`/branding/mailway/…`), y en el teléfono sustituye al círculo de
  la tarjeta. No se aplica si el administrador de Bulwark puso un fondo o la
  disposición partida (`data-login-bg`, `data-login-layout="split"`), y con
  «más contraste» o colores forzados vuelve la superficie lisa de Bulwark.
- **Nombre y correo junto al avatar** de la barra superior en escritorio
  (desde 64rem; en móvil los muestra el cajón). Al pulsarlos se abre el menú
  de la cuenta de Bulwark.
- **Botón «Correo»** junto al nombre del webmail en la barra superior cuando
  no se está en el correo (calendario, contactos, Configuración…): vuelve con
  la navegación de Bulwark. En móvil ya está «Correo» en la barra inferior.
- **«Insertar imagen»** en el pie del editor, junto al clip de adjuntar:
  elige PNG, JPEG, GIF o WebP y los inserta en el cuerpo del mensaje, por el
  mismo camino que pegar una imagen en Bulwark (como las mejoras estilo Gmail
  de Roundcube).
- **Varias cuentas.** Las de Bulwark: «Agregar cuenta» en el selector, cambiar
  de una a otra, elegir la predeterminada y cerrar sesión de una o de todas. El
  script oculta con CSS (hojas adoptadas, sin nodos nuevos) la «Copia de la
  lista de cuentas» de los ajustes avanzados y, en la pantalla para añadir
  otra, no pone «Usar llave de acceso» ni «Usar Roundcube», que abren una
  sesión nueva en lugar de sumarla.
- **Aviso de las notificaciones en una frase**: «Recibe un aviso cuando
  llegue correo nuevo, aunque tengas el correo cerrado.» Se cambia el nodo de
  texto exacto y solo cuando React ya lo ha hidratado.
- **Español por defecto**: el `map` de `Accept-Language` de `nginx.conf`
  (sección «Valores de `bulwark.env`»).
- Bulwark sigue sin modificar (AGPL): su CSP admite scripts del mismo origen
  y el script solo pinta encima y mira las anclas `data-tour` de su interfaz.
  Si una versión las cambia, la bienvenida deja de resaltar ese paso, nada
  más. En Mountain View (el diseño de partida en escritorio) no hay barra
  lateral de navegación: el calendario y los contactos están en el menú
  «Apps» de la barra superior y «Configuración» es su rueda, que no llevan
  `data-tour`; la bienvenida los resalta por sus propios atributos
  (`header[data-mv-topbar]`) y lo dice así. El diseño de móvil empieza por
  debajo de 37.5rem (600 px desde la 1.21; en la 1.17, 768 px), con la misma
  consulta que usa Bulwark.

### Roundcube dentro de Bulwark (`/roundcube/`)

Roundcube y Bulwark son dos opciones equivalentes. Mientras su cliente usa
Bulwark, cada titular puede usar Roundcube en el mismo nombre,
`https://webmail.<dominio>/roundcube/`, desde «Usar Roundcube» (pantalla de
acceso, bajo la línea de Nubimio, y bloque de Nubimio en Configuración), en la
misma pestaña. Dentro de Roundcube, un enlace discreto «Usar Bulwark» vuelve
a Bulwark (ver [deploy/roundcube/README.md](../roundcube/README.md),
«Roundcube detrás de Bulwark»). No hay aviso de actualización.

- `GET /_mailway/usar-roundcube` guarda la elección en la cookie
  `mw_diseno=anterior` (`Path=/`, un año, `Secure`, `HttpOnly`,
  `SameSite=Lax`) y redirige a `/roundcube/`. Con ella, la raíz `/` redirige a
  `/roundcube/`; las demás rutas de Bulwark se sirven igual.
  `GET /_mailway/usar-bulwark` («Usar Bulwark», en Roundcube) caduca la cookie
  y redirige a `/`.
- `/roundcube/` pasa a `mailway-webmail:80` sin el prefijo. El destino se
  resuelve en cada uso: la pasarela arranca y sigue sana sin Roundcube, y
  entonces `/roundcube/` responde 502.
- Cabeceras:
  - `Host` y `X-Forwarded-Host` pasan tal cual: `mailway_acceso` limita cada
    webmail de marca a su cliente también aquí.
  - `X-Forwarded-For` y `X-Real-IP` llevan la IP real, con la misma tabla
    que Bulwark.
  - Se quitan `Forwarded`, `CF-Connecting-IP`, `True-Client-IP`,
    `X-Forwarded-Port` y `X-Forwarded-Prefix`.
  - Siempre `X-Mailway-Diseno: anterior`, que sustituye la del navegador.
    Con ella, `mailway.php` genera las direcciones y las cookies de Roundcube
    bajo `/roundcube/` y `mailway_theme` muestra «Usar Bulwark».
  - Sin `sub_filter`, con la compresión y el idioma del navegador.
- Límite: solo los `POST` con `_task=login` en la cadena de consulta (el envío
  del formulario de acceso), con los topes de las comprobaciones de Bulwark:
  20 por minuto y ráfagas de 40 por IP real, 180 por minuto en toda la
  instancia. Roundcube toma `_action` también del cuerpo, que la pasarela no
  lee: `mailway_acceso` rechaza con 401, sin consultar al motor, cualquier
  intento de acceso por la pasarela sin `_task=login` en la cadena de
  consulta (la misma expresión). Listas, refrescos y adjuntos no se limitan.
- Adjuntos: pasan a Roundcube según llegan (`proxy_request_buffering off`),
  sin ocupar el `/tmp` de la pasarela. Los 30 MB de la pasarela cubren los
  25 MB de Roundcube.
- Las direcciones de antes redirigen a las nuevas con destinos fijos:
  `/anterior` y `/anterior/…` a `/roundcube/`, `/_mailway/diseno-anterior` a
  `/_mailway/usar-roundcube` y `/_mailway/nuevo-diseno` a
  `/_mailway/usar-bulwark`. La cookie sigue valiendo `mw_diseno=anterior`,
  así que se respeta lo que cada usuario eligió.
- El script sabe si se ofrece por el atributo `data-diseno-anterior` de su
  etiqueta, que pone la pasarela: los enlaces salen con la página, sin otra
  petición.
- **Retirada**: `sudo mailway bulwark roundcube off` (`MAILWAY_DISENO_ANTERIOR=0`
  en `deploy/.env`; la actualización recrea la pasarela):
  - `/roundcube/…` y `/_mailway/usar-roundcube` redirigen a `/` y caducan la
    cookie;
  - la raíz no la tiene en cuenta y también la caduca;
  - Bulwark deja de mostrar los enlaces.

  `sudo mailway bulwark roundcube on` lo vuelve a ofrecer. Sin la variable, o
  con cualquier otro valor, se ofrece.

### Acceso único (la dirección general)

Con Bulwark activo, `https://WEBMAIL_HOSTNAME` la sirve esta pasarela (router
`mailway-webmail-unico`, por delante del de Roundcube) con una sola pantalla
para todos: el titular escribe su dirección y su contraseña una vez y llega al
correo web que usa su cliente. Con Bulwark apagado o Stalwart 0.15, el perfil
no está, tampoco el router, y esa dirección es la de Roundcube, como antes.

- `/` lleva a la sesión que haya (Roundcube o Bulwark) o a `/acceso`, la
  pantalla (`nginx/acceso/`), con su propia hoja: el acceso de Roundcube con un
  correo dibujado más completo en el ordenador y, hasta tableta, solo la marca
  y la tarjeta. `tema.css` sigue siendo la del acceso de los webmail de marca.
- `POST /_mailway/acceso` `{ usuario, contrasena, recordar }`: pregunta al
  panel el destino (`POST /api/webmail/destino`), comprueba la contraseña con
  `/api/auth/verify` de Bulwark y, **solo si es buena**, responde
  `{ correoWeb }`. Con una mala, la respuesta es la misma (401, un segundo)
  use lo que use el buzón y aunque no exista. Su límite por IP es
  el de los demás accesos; el total, 180 por minuto, es propio.
- Con Bulwark, la pasarela abre ya su sesión. Con Roundcube, la pantalla envía
  el formulario de Roundcube con su token, por `POST`: la contraseña no pasa
  nunca por una dirección ni por el panel.
- Si el panel no responde o Bulwark ha agotado sus comprobaciones (ver «Riesgos
  conocidos», 3), Roundcube, que sirve para cualquier buzón.
- La llave de acceso sale de la misma pantalla y el panel devuelve el correo
  web del buzón (`correo=roundcube` en la vuelta; sin él, Bulwark).
- No hay «Usar Roundcube» ni «Usar Bulwark»: lo decide el cliente en el panel.
- Al cerrar la sesión, los dos vuelven a `/acceso`, con su aviso si lo hay.
- Los webmail de marca (`webmail.<dominio>`) no cambian.

## Marca

- **De la instancia** (cualquier nombre sin marca propia): `marca/mailway/`,
  montada en `/app/public/branding/mailway`, y `APP_NAME`, «Mailway». Para usar otra, se monta otra carpeta o se cambian las
  `*_URL` en el compose.
- **De cada cliente**: el panel calcula `domainBranding` con
  `marcaPorHostBulwark()` (nombre, empresa, logotipos claro y oscuro, favicon,
  icono, colores, enlace a «Mi buzón», privacidad y aviso legal) y la aplica
  con `ClienteAdminBulwark.aplicarMarca()`, que solo escribe si cambia. Bulwark
  la aplica al momento, sin reiniciar. Solo nombres exactos (sin comodines,
  que alcanzarían a otros clientes) y solo direcciones `https://` o rutas de
  `/branding/` y `/api/admin/branding/`.
- **Dónde viven los logotipos de cada cliente**: Next.js solo sirve los
  ficheros de `public/` que existen al arrancar (comprobado: uno añadido
  después da 404), así que no sirve una carpeta compartida. O los sirve el
  panel por `https://` (la CSP de Bulwark admite imágenes `https:`; para el
  icono de la aplicación, Bulwark descarga la imagen desde el servidor y solo
  de direcciones públicas), o se suben a Bulwark con su API
  (`POST /api/admin/branding`, multipart con `host` y `slot`) y se enlazan como
  `/api/admin/branding/<fichero>`, del mismo origen que cada webmail.
- Colores por cliente: los de la aplicación instalada (`pwaThemeColor` y
  `pwaBackgroundColor`), que el cliente pone en su marca.
- **Aspecto de Mailway** (Bulwark 1.21+, sin complementos ni temas): cada
  webmail lleva la paleta de Mailway, la de Nubimio (`PALETA_MAILWAY` en
  `server/src/modules/bulwark.ts`, en `palette` de su entrada), que Bulwark
  escribe como variables `--brand-*` en un `<style>` de la página y usa en
  botones, enlaces, el acento, la selección y los no leídos:

  | Color | Claro | Oscuro |
  |---|---|---|
  | `primary` (botones, enlaces, no leídos) | `#131928` (tinta) | `#f4f4f7` (papel) |
  | `primary-foreground` (texto sobre él) | `#ffffff` | `#131928` |
  | `accent` (fondos de lo activo) | `#e9eaf0` | `#242c41` |
  | `accent-foreground` | `#131928` | `#f4f4f7` |

  En oscuro, los del tema oscuro de Roundcube (`mailway_theme`): Bulwark usa
  el mismo color para los botones y para el texto de los enlaces y los no
  leídos, y la tinta no se lee sobre su fondo oscuro. El cian de Nubimio no
  entra en la paleta: es solo el cursor. Todos los pares
  superan el contraste AA (4,5:1). Lo que la paleta no alcanza: el anillo de
  foco y la selección en modo oscuro (azules fijos de Bulwark), los temas
  que el usuario elija (ganan a la paleta), el modo «más contraste» y los
  nombres sin marca propia (la paleta va por nombre; no la hay de la
  instancia). El correo lleva la letra de Bulwark (`appFont` solo ofrece las
  suyas); Figtree, desde `marca/mailway/figtree.woff2` y con `tema.css`, solo
  en el nombre del correo web (barra superior y acceso) y en la guía.

  Un cliente sin nombre ni logotipo propios lleva «Mailway» con el símbolo de
  Nubimio (`logo.svg` y, en oscuro, `logo-oscuro.svg`). Escribir «Nubimio» sin
  subir un logotipo cuenta como no tener marca. Con logotipo y sin nombre, el
  de su empresa; con el logotipo del servicio subido en Ajustes, su marca.

## Política

`politicaBulwark()` la deja entera (se envía con `PUT`) y todos los
interruptores explícitos:

| Interruptor | Valor | Por qué |
|---|---|---|
| `pluginsEnabled`, `pluginsUploadEnabled` | no | Código de terceros en el origen del correo web. |
| `userThemesEnabled` | no | CSS que sube cada usuario. |
| `sidebarAppsEnabled` | no | Apps propias de cada usuario en un marco (amplían la CSP). Las fijas de la política siguen. |
| `debugModeEnabled` | no | Herramientas de depuración para usuarios finales. |
| `filesEnabled` | no (Ajustes) | Archivos del motor: ocupan la cuota del buzón. |
| `calendarEnabled`, `calendarTasksEnabled`, `contactsEnabled` | sí (Ajustes) | Calendario y contactos del motor (JMAP/CalDAV/CardDAV). |
| `accountArchiveEnabled`, `accountArchivePasswordsEnabled` | no | Copia de la lista de cuentas (y sus contraseñas) en el servidor de Bulwark; la pasarela también la cierra (404 en `/api/account-archive`). |
| `smimeEnabled` | no | S/MIME y PGP son complementos desde Bulwark 1.7.6 (el interruptor ya no hace nada) y los complementos van apagados. Se firma y cifra desde los clientes de escritorio. |
| `structuredMailEnabled` | sí | Tarjetas de reservas, envíos y pedidos a partir del marcado schema.org del propio mensaje (1.19.1): se leen en el navegador, sin pedir nada fuera. |
| `remoteContentProxyEnabled` | no | Imágenes remotas descargadas por el servidor de Bulwark (1.22): saldría a cualquier dirección en nombre de cada buzón. El contenido remoto se carga a petición desde el navegador; la pasarela también cierra `/api/remote-content`. |
| `organisation.session` | `idleMinutes: 0`, `maxHours: 168`, `warnSeconds: 60` | «Recordarme» dura 7 días como mucho (como en Roundcube) y no hay cierre por inactividad en Bulwark (lo hace el script de la pasarela). `politicaCoincide()` compara solo estas claves. |
| `organisation.templates.library` | 7 plantillas de correo | General (texto libre), presupuesto, seguimiento, respuesta a una consulta, bienvenida, factura y recordatorio de pago (`plantillascorreo.ts`). Son de solo lectura: el titular las usa o guarda las suyas. |
| `scopes` | uno por cliente | Las mismas plantillas con la cabecera del negocio, en sus dominios verificados: la imagen de los correos automáticos con su logotipo para fondo oscuro (PNG; 40 negocios como mucho) o, sin él, su nombre en texto (Bulwark admite 200; el resto se queda con las comunes). Cada buzón solo recibe el ámbito de su dominio. |
| resto | valor de Bulwark | Etiquetas, temas incluidos… |
| `defaultSidebarApps` | «Mi buzón» | Enlace al panel en la barra lateral (en Mountain View, en el menú «Apps»), en otra pestaña. Es de toda la instancia (la política no es por nombre): el enlace de cada cliente es el del pie del acceso. |
| `pushRelayUrl` | vacío (Ajustes) | Sin relé propio, quien active las notificaciones del navegador las recibe por el relé alojado de Bulwark (ve la suscripción y los identificadores de lo que cambia, no el contenido). Con `relePush` se fija uno propio. |
| `directorySameDomainOnly` | sí | Un Bulwark para todos los clientes: el directorio, las sugerencias de destinatarios, el uso compartido y la disponibilidad (1.21.2+) solo enseñan cuentas de los dominios del propio buzón. Solo cambia lo que muestra Bulwark, no lo que el motor responde por JMAP. |
| `directoryHiddenLocalparts` | `configuration` | El remitente de las configuraciones (`configuration@<dominio>`) existe en el motor pero no es de nadie: no aparece en esas listas. |

Las marcadas «Ajustes» las decide la administración en **Ajustes → Correo web** (`GET|PUT /api/settings/correo-web`) para toda la instancia: la
política de Bulwark es una sola, no la hay por dominio.

Ajustes del usuario que fija la política (Bulwark 1.16+ los aplica en el
navegador; comprobado en el ensayo):

| Ajuste | Cómo | Valor | Por qué |
|---|---|---|---|
| `externalContentPolicy` | con candado | `ask` | Imágenes y contenido remotos (píxeles de seguimiento) solo cuando se piden en cada mensaje. |
| `replyIdentityMatch` | con candado | `exact` | Al responder, solo las identidades del buzón: con `domain`, Bulwark pondría de remitente un alias del dominio, que en el motor es una lista. |
| `senderFavicons` | con candado | `false` | Sin peticiones a los dominios de los remitentes (la pasarela también las corta). |
| `signaturePosition` | de partida | `above_quote` | La firma al final de lo escrito, encima de la cita. |
| `sendDelaySeconds` | de partida | `10` | «Deshacer envío» durante 10 s: el motor retiene el mensaje (FUTURERELEASE) y cancelarlo no deja rastro fuera. |
| `interfaceLayout` | de partida | `mountain-view` | El diseño «Mountain View» (la bandeja a lo ancho y la conversación en su lugar). Cada titular puede volver al de Bulwark en Configuración → Apariencia; quien no lo haya elegido nunca, también los que ya usaban Bulwark, pasa a verlo. |

De partida también van las etiquetas de color (`defaults.emailKeywords`): las
siete de Bulwark en español (Rojo, Naranja, Amarillo, Verde, Azul, Morado y
Rosa, con sus mismos identificadores y colores;
`ETIQUETAS_DE_PARTIDA_BULWARK`). Quien ya las había cambiado conserva las suyas.

Con candado, Bulwark lo aplica en cada carga, también sobre lo que el usuario
hubiera elegido o importado. De partida, solo a quien no lo ha cambiado.

**Plantillas**: en el redactor, botón «Plantillas» («Insertar plantilla» y
«Guardar como plantilla»). Los campos van como `{{campo:[Campo]}}`: lo que no
se escribe queda entre corchetes y Bulwark avisa al pulsar «Enviar».
La imagen de la cabecera va dentro de la plantilla y Bulwark la envía incrustada en
el mensaje (`cid:`). `tema.css` la ajusta al ancho del redactor. Con 16 colores
como mucho (`core/cabeceraligera.ts`), para que pese poco. Las plantillas del
titular se guardan en sus ajustes de Bulwark (`/api/settings`). El servidor de
Bulwark 1.22.2 limita a 2 MB el cuerpo de cada escritura, entre plantillas y
ajustes; no comprueba de nuevo el tamaño total después de fusionar cambios
concurrentes. No equivale a una cuota de almacenamiento estricta. Si devuelve
HTTP 413, la pasarela muestra «Algunos ajustes no se han guardado» en la página
abierta, sin leer el contenido enviado, ni atribuirlo a otro buzón, ni modificar
la respuesta. La escritura rechazada no se confirma: conviene conservar una
copia de las plantillas, reducir las imágenes y volver a intentar guardarlas.
El aviso no puede mostrarse si la pestaña ya se ha cerrado; no es una
confirmación de sincronización ni una copia de seguridad.

**Complementos**: ninguno. Encender los complementos obliga a servir su
marco con `'unsafe-eval'` y a abrir `/api/admin/plugins/*` en la pasarela;
los privilegiados (S/MIME, PGP) tienen acceso total al origen del correo de
todos los clientes, y la configuración de cada uno es una sola para toda la
instancia, que no encaja con un servicio por clientes. Lo que harían los
útiles ya lo hacen el motor (filtro de correo no deseado), la pasarela y la
política. El directorio de extensiones (`extensions.bulwarkmail.org`) solo se
consulta desde la administración de Bulwark, que la pasarela cierra.

## Lo que necesita del motor (Stalwart 0.16 y 1.x)

Todo comprobado en el ensayo con Stalwart 0.16.25 (y en la pila de la CI con
la 1.x, `prueba-stack.py --bulwark --motor stalwart-1`). Los ajustes los aplica el
panel con sus ajustes recomendados; el despliegue pone el certificado, la
pasarela del motor y la retirada de `Forwarded`:

- `Http.usePermissiveCors = true`: sin él, el navegador no puede hablar JMAP
  desde `webmail.<dominio>`. Es global (`Access-Control-Allow-Origin: *`),
  **sin** `Access-Control-Allow-Credentials`: las cookies no viajan a otro
  origen y JMAP se autentica con la cabecera `Authorization`. Se aplica con
  `ReloadSettings`, sin reiniciar. **El panel lo abre mientras algún
  cliente usa Bulwark o los clientes nuevos nacen con él** (lo
  predeterminado), antes de dar de alta a uno con Bulwark, y el vigilante lo
  vuelve a abrir si hace falta; lo cierra cuando ya nadie lo necesita.
- `Metadata` con `vendorNamespaces` y `privateMetadata` en `false` y `dataTypes`
  vacío (solo 1.x), con el mismo criterio que el CORS. Con los metadatos abiertos,
  Bulwark guarda ahí las plantillas del titular, 8 KB por plantilla, y el motor
  no los cuenta en la cuota del buzón. Al cerrarlos, las que ya estuvieran ahí
  no se borran, pero dejan de verse en un navegador sin copia previa.
  **Recuperación sin abrir los metadatos en producción:** comprobar primero,
  con el buzón correcto activo, si se ven sus plantillas en el navegador que
  las guardó. Si están, usar Configuración → Plantillas → Exportar y guardar
  el JSON privado del titular; no cerrar sesión ni limpiar el navegador antes
  de verificar esa copia. En una sesión nueva del mismo buzón, exportar también
  sus plantillas actuales antes de importar las históricas, revisar duplicados
  y tamaño (Bulwark admite ficheros de importación de hasta 1 MiB) y comprobar
  que se ven tras abrir otra sesión del mismo buzón. Nunca mezclar exportaciones
  de cuentas distintas. Si ya no quedan visibles, no borrar los metadatos ni
  reabrirlos globalmente: preservar la copia del motor y preparar, con revisión
  y autorización del titular, una restauración aislada sin salida a Internet y
  acceso restringido a ese buzón, para extraer sus propias plantillas con la
  interfaz de Bulwark y seguir el mismo procedimiento. No subir al panel de
  clientes archivos sin comprobar propietario; no guardar contraseñas ni enviar
  los JSON por chat. No existe aún migración automática ni ensayo de recuperación
  del motor en este cambio.
- `Http.useXForwarded = true` y `AllowedIp` con la subred interna (ya los
  aplica Mailway para Roundcube).
- El certificado de `MAIL_HOSTNAME` en el 443 del motor (`Certificate` y
  `SystemSettings.defaultCertificateId`, `ReloadTlsCertificates`), para que
  Bulwark lo verifique por la red interna. Lo pone el extractor (perfil
  `tls`, siempre en marcha con la 0.16) y `--comprobar` lo verifica desde
  Bulwark. Con el autofirmado, sus comprobaciones dan «inconclusive» y el
  navegador comprueba por su cuenta.
- **La pasarela del motor** (`mailway-mail-gw`, `deploy/motor/pasarela`):
  Traefik llega al motor por ella, que le entrega una sola IP en
  `X-Forwarded-For`, la real. Sin ella, si Traefik confía en Cloudflare, la
  primera dirección de esa cabecera la escribiría el visitante (ver
  docs/SEGURIDAD.md, sección 7).
- **Retirar la cabecera `Forwarded` en el router de Traefik del motor**
  (middleware `headers.customRequestHeaders.Forwarded=""`, en todas las rutas
  del motor; la pasarela del motor también la retira). Stalwart, con
  `useXForwarded`, lee `Forwarded: for=` antes que `X-Forwarded-For`, de
  cualquiera; Traefik reescribe `X-Forwarded-For` pero deja pasar `Forwarded`.
  Sin el middleware, cualquiera puede decir que viene de la red exenta y
  probar contraseñas contra `https://MAIL_HOSTNAME` sin bloqueo (comprobado:
  12 fallos sin bloqueo frente a bloqueo al pasar el umbral con el
  middleware). Stalwart 0.15.5 lee las cabeceras igual: afecta también a la
  instalación actual con Roundcube.
- Los fallos que llegan por Bulwark **cuentan con la IP del visitante**: desde
  la 1.17, Bulwark manda al motor la IP real en `X-Forwarded-For` y el motor
  (con `useXForwarded`) la cree. Stalwart cuenta esos fallos para esa IP y
  para el buzón, igual que los del navegador (JMAP directo); la IP de Bulwark
  sigue exenta y nunca queda bloqueada para todos. Pasado el umbral de un
  buzón, cualquier IP nueva que falle con él queda bloqueada al primer
  intento, también a través de Bulwark (contesta «inconclusive» o 502); la
  contraseña buena sigue entrando. Hasta la 1.13, los fallos por Bulwark no
  contaban para el buzón: solo los limitaban Bulwark y la pasarela.
- Bloqueo por fallos **con caducidad** (`Security.authBanPeriod`): por defecto
  es para siempre. Con Bulwark los usuarios entran desde su IP real (con
  Roundcube no) y, sin el script de la pasarela, una pestaña abierta tras
  cambiar la contraseña llegaba a unos 30 fallos por minuto (ver «Riesgos»).
  Queda como red de seguridad. El panel la fija en **una hora** en todas las
  instalaciones, también en las que ya existían (`docs/SEGURIDAD.md`,
  «Bloqueos automáticos de direcciones IP»).

## Frente a Roundcube

Se conserva, con lo que añade Mailway:

- La sesión: se cierra con aviso si la contraseña deja de valer y tras 30
  minutos sin actividad si no se pidió «Recordarme» (el script de la
  pasarela, con los textos de `mailway_sesion`).
- El cambio de contraseña: Configuración lleva «Cambiar contraseña», que abre
  «Mi buzón» del cliente.
- El nombre del remitente: sigue al nombre visible del panel con la regla de
  `mailway_perfil`. El panel pone al día la identidad JMAP al cambiar el
  nombre y al pasar el cliente a Bulwark, salvo que el titular la
  haya editado en Bulwark (`server/src/modules/identidades.ts`).
- Las libretas (contactos con foto y grupos), las identidades y las firmas de
  Roundcube: al pasar el cliente a Bulwark, el panel las copia una
  vez por buzón al servidor de correo (contactos e identidades JMAP), en
  segundo plano. Las firmas HTML se limpian y se ajustan a los 2047 bytes del
  motor. No pasan la organización de la identidad, las fotos que no son PNG,
  JPEG o WebP o superan 256 KB, ni lo que se cree en Roundcube después
  (`deploy/roundcube/README.md`, «Traspaso a Bulwark»).
- Ajustes y plantillas tras actualizar dispositivos en un cambio de dominio:
  el panel los traslada con la API de Bulwark mientras la dirección anterior
  siga en la cuenta (hasta la baja del dominio anterior), salvo que el
  usuario nuevo ya tenga los suyos. Si el titular escribió su usuario con
  mayúsculas al acceder, no se encuentran.
- El español para los navegadores en un idioma que Bulwark no tiene (la
  pasarela).

Se pierde:

- Los avatares de compañeros del mismo cliente: Bulwark solo los toma de las
  fotos de los contactos que ve cada buzón, y darle una libreta compartida
  por cliente la vería también cada móvil por CardDAV.
- Los favicons de los remitentes (la pasarela los corta).
- Filtros y ausencia: Bulwark los ofrece (Sieve del motor), con un editor de
  Sieve en bruto que Roundcube no muestra y que no se puede ocultar (Bulwark
  no tiene un interruptor para él en la política, comprobado hasta la
  1.22.2). Los reenvíos los limita el motor.
- S/MIME y PGP en el correo web (siguen en los clientes de escritorio).
- Contactos limpios en los móviles: Bulwark crea en los contactos del motor
  la libreta «Trusted Senders» (en inglés), que los móviles ven por CardDAV.
  No se puede renombrar (Bulwark la busca por su nombre y la volvería a
  crear) ni fijar en la política (su valor de fábrica es nulo); cada titular
  puede desactivarla en Configuración → Lectura.
- Un registro uniforme de los textos: el español de Bulwark mezcla «tú» y
  «usted».
- Una superficie más simple: Roundcube entra por IMAP desde la red exenta y
  nada más; Bulwark añade CORS global en el motor, JMAP desde Internet y un
  contenedor más (la pasarela).
- Personalizaciones privadas: con AGPL, modificar Bulwark obliga a publicar
  el código a sus usuarios (se usa sin modificar; configurar no es modificar).

Se gana:

- Marca por cliente en el mismo servicio (nombre, logotipos, favicon, enlaces),
  aplicada en caliente desde el panel.
- Calendario, contactos y (si se activan) archivos del motor, compartidos con
  los dispositivos; push en tiempo real; aplicación instalable (PWA).
- Interfaz actual: hilos, varias cuentas, plantillas, envío programado,
  deshacer envío, aviso de remitente sin verificar (DKIM, SPF y DMARC del
  motor).
- CSP estricta con nonce y el correo HTML en un marco aislado.
- El bloqueo por IP real del navegador en el motor, que con Roundcube no
  existía (todo llegaba desde la red exenta).

## Riesgos conocidos

Comprobados en el ensayo salvo que se diga otra cosa:

1. **Pestaña abierta tras cambiar la contraseña**: Bulwark, sin el script de
   la pasarela, no vuelve al acceso; reintenta con la contraseña vieja desde
   la IP del usuario (150 fallos en 5 minutos en el ensayo). Con el umbral por
   defecto del motor la IP del usuario —una oficina entera tras NAT, también
   para IMAP y SMTP— quedaría bloqueada en minutos. **Mitigado**: el script de
   la pasarela mira las respuestas del motor y, ante un 401 con una
   contraseña que ya había funcionado, cierra la sesión en todas las
   pestañas: no deja salir más peticiones con credenciales, borra las cookies
   de «Recordarme» (`DELETE /api/auth/session?all=true`) y lo que Bulwark
   guarda en el navegador, y muestra el aviso de `mailway_sesion`. En el
   ensayo llega un 401 por navegador, con «Recordarme» o sin él. El bloqueo
   que caduca a la hora queda como red de seguridad.
2. **Oráculo de contraseñas** en `/api/auth/stalwart-context` y
   `/api/auth/session`: **resuelto en la 1.17**, que aplica a esas rutas el
   presupuesto de 5 fallos por IP de `/api/auth/verify` (429 al agotarlo). La
   pasarela sigue siendo el límite general.
3. **Presupuesto global de comprobaciones**: con 30 contraseñas erróneas cada
   15 minutos, cualquiera deja `/api/auth/verify` en «inconclusive» para todos;
   el acceso sigue funcionando (el navegador comprueba por su cuenta). En la
   dirección general, mientras dura, todos acceden a Roundcube.
4. **IP del visitante hasta el motor**: la cabecera `Forwarded` (la retira
   Traefik) y un `X-Forwarded-For` que Traefik conserve (si confía en
   Cloudflare): los neutraliza la pasarela del motor (ver «Lo que necesita del
   motor»).
5. **CORS global** en el motor para cualquier origen. Sin credenciales por
   cookie, el riesgo es el de cualquier cliente JMAP en el navegador.
6. **API de administración sin contrato documentado**: la marca depende de
   `PATCH /api/admin/config` y `PUT /api/admin/policy`. Cada versión nueva pasa
   por el ensayo.
7. **Madurez**: versiones semanales, avisos de seguridad recientes (XSS por
   correo HTML corregido en 1.10.0; XSS en los borradores reabiertos, por la
   cita y la firma sin sanear, corregido en 1.17.2: GHSA-g35q-3gpc-x2rr) y la
   contraseña del buzón en la memoria de la pestaña: un XSS la expone. La CSP
   con nonce lo mitiga.
8. **Licencia AGPL-3.0**: imagen sin modificar y configurada; cualquier
   parche obligaría a ofrecer el código (`SOURCE_CODE_URL`).
9. **Mismo origen que Roundcube** mientras se ofrezca Roundcube dentro de Bulwark:
   Roundcube y Bulwark comparten `https://webmail.<dominio>`. Un XSS en uno
   puede llamar a las rutas del otro con las cookies de ese navegador y leer
   su almacenamiento local (por ejemplo, la sesión recordada de Bulwark o la
   sesión abierta de Roundcube). Que las cookies de Roundcube vayan bajo
   `/roundcube/` no separa orígenes. Se puede retirar con
   `sudo mailway bulwark roundcube off` cuando ningún cliente lo necesita.

## Actualizar Bulwark

Con el motor en la serie 0.16, Bulwark se queda en la 1.22.x: la 1.23 y las
posteriores exigen Stalwart 1.0.3 o posterior (Dependabot no las propone).

1. Leer la sección «Security» del CHANGELOG de cada versión intermedia.
2. Buscar rutas nuevas de administración o equivalentes
   (`app/api/**/route.ts`, `app/(main)/**/page.tsx`), rutas nuevas que
   comprueben contraseñas desde el servidor y acciones de servidor
   (`'use server'`): la pasarela solo bloquea lo que conoce.
3. Revisar las variables nuevas (`lib/admin/types.ts`, `CONFIG_ENV_MAP`), los
   interruptores nuevos de la política (`FeatureGates`) y si `domainBranding`
   cambia de forma (`lib/admin/domain-branding.ts`).
4. Cambiar la etiqueta y el digest en los dos compose (Dependabot propone los
   parches 1.22.x en un PR propio, grupo `bulwark`, que no se fusiona solo:
   ver `.github/dependabot.yml`), en este README, en `prueba.sh` y en
   `server/test/bulwark.test.ts`: las pruebas exigen que README y ensayo
   fijen la misma imagen. La CI ensaya la de los compose
   (`deploy/bulwark/prueba.sh` con `MWB_IMAGEN_*` y la pila con Bulwark,
   `.github/workflows/stack.yml`).
5. Ejecutar el ensayo con Playwright (`MWB_PLAYWRIGHT`).
6. En el servidor, `mailway update` la aplica (el perfil `bulwark` también
   descarga su imagen) y `--comprobar` revisa su salud.

## Ensayo

```bash
bash deploy/bulwark/prueba.sh               # ≈ 3 minutos (7–8 con Playwright); código 1 si algo falla
bash deploy/bulwark/prueba.sh --conservar   # deja la pila en marcha para mirarla
bash deploy/bulwark/prueba.sh --retirar     # retira una pila conservada
MWB_PLAYWRIGHT=/ruta/a/node_modules/playwright bash deploy/bulwark/prueba.sh
```

Levanta Stalwart 0.16.25 (arranque inicial por JMAP, dominio y buzones con
hash `$6$`), Bulwark y la pasarela tal como en «Servicio de referencia»,
Traefik 3.7 como el de Skyway y un eco que devuelve las cabeceras que le
llegan. Un contenedor con una IP de un rango de Cloudflare hace de nodo de
Cloudflare. Comprueba la salud y las cabeceras; el bloqueo de la
administración; la marca y la política aplicadas con el cliente del panel
(dos veces, la segunda sin escribir) y visibles por nombre; el acceso con
contraseña buena y mala y la lectura de la bandeja por JMAP con CORS; la IP
real en todos los casos de la tabla; el bloqueo del motor (IP de control
bloqueada, Bulwark no, cómo cuenta por buzón); el límite de
`/api/auth/stalwart-context`; la
cabecera `Forwarded`; los accesos por tokens, inicio de sesión único y
vincular un móvil cerrados; la política con candado y «deshacer envío»
(retener y cancelar en el motor); el idioma según el navegador; el cierre de
sesión que borra las cookies de sesión y la de la bienvenida; límites y
registros sin secretos; una sección «Varias cuentas» con curl
(dos buzones, cada uno en su ranura; el tope; el de otro cliente; peticiones
desde otra web; salir de una; un acceso normal borra las demás y la API de la
copia → 404). Un doble del panel
(`node` en la imagen de Bulwark) responde a `mailway.js`: cada webmail solo
para su cliente (la contraseña buena de otro cliente se rechaza; sin el
panel, se accede igual) y la bienvenida (cookie firmada, una sola vez). Con
Playwright añade un Chromium real (acceso, bandeja, la bienvenida paso a
paso en claro, oscuro y móvil sin tapar lo que señala, el aviso del acceso
denegado, Nubimio en el acceso y en Configuración, la guía a petición,
«Recordarme» sin marcar, el logotipo del acceso a la vista (del cliente y,
sin marca, el de Mailway), la política aplicada en el navegador (Mountain
View de partida, y el titular puede pasar al diseño de Bulwark en Apariencia
y volver), «Mi buzón» en el menú «Apps»,
«Cambiar contraseña» en Configuración, el idioma según el navegador (fi da
español; fr y en, los suyos), el cierre por inactividad en dos pestañas con
el reloj de Playwright (y ninguno con «Recordarme»), el cambio de contraseña
con tres pestañas abiertas (aviso, como mucho dos 401 por navegador, sin
restos ni cookies, la contraseña nueva entra), sin pestaña Seguridad, sin
violaciones de la CSP ni peticiones a terceros; el aviso de las
notificaciones, el selector y los ajustes con una y con dos cuentas (cambiar
de cuenta, cerrarlas todas), sin contraseñas guardadas en el navegador, y la
pantalla para añadir otra sin la llave ni Roundcube). `MWB_PESTANA_SEGUNDOS` (20
por defecto) es cuánto se sigue mirando tras ese cierre.

Roundcube dentro de Bulwark se ensaya con un Roundcube real en `/roundcube/`
(cabeceras, cookie y redirecciones, recursos bajo `/roundcube/`, acceso y bandeja, adjunto
de 20 MB, otro cliente rechazado, `_action=login` fuera del formulario
rechazado, límite solo en el acceso, pasarela retirada con
`MAILWAY_DISENO_ANTERIOR=0`) y, con Playwright, los dos enlaces de Bulwark en
escritorio y móvil.

Necesita docker, curl, jq, openssl y node con las dependencias del
repositorio. Solo crea contenedores, redes y volúmenes `mwb-*` con la etiqueta
`mailway.ensayo=bulwark`, publica puertos de `127.0.0.1:22000-22999` y lo
retira todo al terminar. Si Docker Hub limita las descargas, usa el espejo
`mirror.gcr.io` con el mismo digest. Las subredes se cambian con
`MWB_SUBRED_*` si chocan con otras. Las imágenes, con `MWB_IMAGEN_BULWARK`,
`MWB_IMAGEN_NGINX`, `MWB_IMAGEN_STALWART` y `MWB_IMAGEN_TRAEFIK`: la CI ensaya
así las de los compose en los PR que tocan Bulwark (esta carpeta, el cliente
del panel o los compose) y en las demás ejecuciones de `stack.yml`.

El despliegue se prueba además en:

- `deploy/prueba-stack.py --bulwark` (contenedores reales, pila montada por el
  instalador): `--activar-bulwark`, sus dos contenedores sanos, solo en las
  redes internas, sin puertos publicados y con la raíz en solo lectura; la API
  de administración por dentro (como el panel) y 404 por la pasarela; el
  acceso con un buzón por la red exenta y el 443 interno del motor; los
  secretos generados una vez y nunca a la vista; `--comprobar` y
  `--estado-bulwark`; una actualización no lo recrea; `--desactivar-bulwark`
  conserva volúmenes y secretos, y activarlo de nuevo recupera la misma
  administración. Con la 0.15 (`--motor stalwart-0.15`), que se niega.
- `deploy/prueba-motor016.sh` (dobles): secretos, perfil de Compose, 0.15,
  secreto corto, `admin.json` de antes, desactivar y volver a la 0.15.
- `deploy/prueba-emparejado.sh` (dobles): las tres variables en el servicio del
  panel de Skyway mientras está activo, y fuera cuando no.

No cubre: redactar y enviar, filtros, «Fuera de la oficina» y notificaciones
push en el navegador; Cloudflare real; el puente de Traefik de Skyway.
