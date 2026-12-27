# Integraciones de Mailway

Cómo conectar Mailway con otras piezas:

- **cualquier sistema** (scripts, CI, agentes): API de gestión con tokens
  (secciones 1 y 2);
- **Skyway**: el correo de cada proyecto desde su panel (sección 3);
- **Cloudflare**: DNS de correo en un clic (sección 4);
- **programas de correo** de los titulares: autoconfiguración, enlaces de
  configuración y «Mi buzón» (secciones 5 y 6);
- **Traefik**: marca blanca, rutas y el correo web (Roundcube y Bulwark, sección 7);
- **otras plataformas** que envían correo (sección 8);
- **webs estáticas**: formularios de contacto sin claves secretas (sección 9);
- **cambio de dominio** de un cliente (dominio.es → dominio2.es) sin perder
  correo, contraseñas ni configuración (sección 10).

Base de todas las rutas: la URL pública del panel, p. ej.
`https://panel.miempresa.com`.

---

## 1. Tokens de gestión

Todo lo que hace el panel existe como ruta bajo `/api`. Para usarla desde
fuera se crea un **token de gestión** en **Conexiones → Tokens de gestión**.

- **Formato**: `mwt_<prefijo de 8 hexadecimales>_<secreto de 43 caracteres>`.
  Se muestra **una sola vez**; en la base de datos solo queda su hash. El
  prefijo, visible en el panel, sirve para reconocerlo.
- **Permisos**: los del usuario que lo crea. Un token de administración lo
  puede todo; el de un usuario de cliente solo ve y gestiona ese cliente. Si el
  usuario se deshabilita o cambia de rol, el token lo refleja en la siguiente
  petición.
- **Creación**: solo desde una sesión del panel, nunca con otro token (un
  token filtrado no puede perpetuarse creando más). Caducidad opcional de 1 a
  3650 días. Máximo **25 tokens activos** por usuario. El panel propone 365
  días y, si el nombre incluye «Skyway», **sin caducidad** (como el token que
  crea el instalador al emparejar): un token de Skyway caducado corta la
  pestaña Correo de todos los proyectos.
- **Caducidad**: el vigilante avisa 14 días antes de que caduque un token que
  se ha usado alguna vez (`token_expiring`, aviso) y, al caducar, durante una
  semana (`token_expired`, crítico). Los de un usuario de cliente se le
  muestran en su panel, sin enviarse a los canales de la administración. Los
  avisos se cierran solos al revocar el token. `GET /api/integrations/info`
  devuelve `tokenExpiresAt` para que la integración lo muestre.
- **Revocación**: inmediata. El panel anota el último uso (fecha e IP).
- **Actividad**: cada acción hecha con un token queda en **Actividad** con
  `via: "token:<nombre>"` en el detalle.

```bash
BASE="https://panel.miempresa.com"
TOKEN="mwt_..."

curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/auth/me"
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/api/integrations/info"
```

### 1.1 Reglas de la cabecera `Authorization`

- Con `Authorization: Bearer …` **no se lee la cookie** de sesión, aunque
  venga: una llamada de máquina actúa siempre con la identidad de su token, y
  un token no válido nunca «cae» a la sesión de un navegador.
- Las peticiones con `Authorization` no pasan por la protección CSRF (no usan
  cookies).
- `GET /api/auth/me` devuelve `{ user, via }`, con
  `via = { kind: "token", tokenId, name }` o `{ kind: "session" }`.

### 1.2 Rutas de tokens

| Método y ruta | Descripción |
|---|---|
| `GET /api/tokens` | Tokens propios (`{ tokens }`). La administración ve los de todos con `?all=1`. |
| `POST /api/tokens` | `{ name (1–60), expiresInDays? (1–3650 o null) }` → `{ token, info }`. **Solo con sesión del panel.** |
| `DELETE /api/tokens/:id` | Revoca → `{ ok, token }`. Idempotente. Un token ajeno responde `404 token_not_found`. |
| `DELETE /api/tokens/:id/revocado` | Elimina de la lista un token ya revocado → `{ ok }`. `409 credential_not_revoked` si no lo está. Queda en la actividad (`token.deleted`). |

`info`: `{ id, name, prefix, createdAt, expiresAt, lastUsedAt, lastUsedIp,
revokedAt, status: active|expired|revoked, userId, ownerEmail, ownerName,
ownerRole, ownerClientId, ownerClientName, current }`.

### 1.3 Errores de autenticación

| HTTP | `code` | Causa |
|---|---|---|
| `401` | `unauthorized` | Sin sesión ni token |
| `401` | `invalid_token` | El token no tiene el formato `mwt_…` o no existe |
| `401` | `token_revoked` | Token revocado |
| `401` | `token_expired` | Token caducado |
| `401` | `token_user_disabled` | El usuario dueño del token está deshabilitado |
| `401` | `api_key_not_allowed` | Se ha usado una clave de envío `mw_…` en `/api` (solo vale en `/v1/send`) |
| `401` | `bad_credentials` | Inicio de sesión del panel (`POST /api/auth/login`) con un correo o una contraseña incorrectos, o con un usuario deshabilitado. Mismo mensaje en todos los casos: «El correo electrónico o la contraseña no son correctos.» |
| `403` · `409` | `nubimio_account_required` | La cuenta Nubimio es obligatoria para quien administra ese cliente (sección 2.2): `403` al acceder por una vía local con la credencial correcta, `409` al pedir algo que daría o cambiaría ese acceso local |
| `403` | `session_required` | Operación reservada a la sesión del panel: crear tokens, cambiar la contraseña del panel y conectar, cambiar o probar el motor de correo (sección 2.9) |
| `403` | `forbidden` | El usuario no tiene acceso a ese cliente o la operación es de administración |
| `403` | `cross_site_request` | Petición con cookie enviada desde otro sitio web (CSRF) |
| `409` | `token_limit` | Ya hay 25 tokens activos |
| `429` | `rate_limited` | Inicio de sesión del panel bloqueado de forma temporal: 8 fallos desde la misma IP, o 10 con el mismo correo, en los últimos 10 minutos |

> Las claves `mw_…` solo sirven para **enviar** correo por `POST /v1/send`
> ([API.md](API.md)). No dan acceso a la gestión.

---

## 2. API de gestión: referencia

### 2.1 Convenciones

- Cuerpos y respuestas en JSON. Los errores llegan siempre como
  `{ "error": "<mensaje en español listo para mostrar>", "code": "<código>" }`;
  los de validación (`400 validation`) añaden `issues: [{ path, message }]`.
- Los errores del motor de correo se devuelven como `502` con
  `engine_unreachable`, `engine_error`, `engine_not_found`, `engine_exists` o
  `engine_auth_failed` (el motor rechaza el usuario o la contraseña de
  administración que guarda el panel; se corrige en Ajustes → Servidor
  de correo). `engine_not_found` significa que el motor no encuentra un elemento
  concreto (Stalwart 0.15 lo comunica con HTTP 200 y `{ error }`). Un HTTP 404
  del motor es otra cosa, una ruta de gestión desconocida, y se devuelve como
  `engine_error`: tomarlo por «no existe» daría por hechos borrados que no se
  han realizado. Antes de darlo, el panel vuelve a averiguar la versión del
  motor (por si se ha actualizado con el panel en marcha) y, solo si ha
  cambiado, repite la operación una vez.
- `503 engine_maintenance`: el servidor de correo se está actualizando
  (sección 2.10). Se rechaza, sin aplicar nada, todo lo que cambiaría algo en
  el motor: altas y bajas de dominios, buzones, alias, claves de API y
  formularios; cambios de buzones y alias; contraseñas de buzón y de
  aplicación; suspensiones de clientes y buzones, y ajustes y certificado del
  motor. Las lecturas y lo que solo vive en el panel (planes, usuarios,
  tokens, marca blanca…) siguen funcionando. Es temporal: muestra `error` y
  repite más tarde, sin tratarlo como un fallo definitivo.
- `409 engine_unsupported`: la versión del motor no admite la operación (la
  emisión del certificado con el ACME del motor en Stalwart 0.16).
- Contraseñas, tokens y claves se devuelven **una sola vez**, en la respuesta
  que los crea.
- Un usuario de cliente solo ve lo suyo: los filtros `clientId` de las rutas
  de listado solo los usa la administración.

### 2.2 Rutas pensadas para integraciones

| Método y ruta | Quién | Descripción |
|---|---|---|
| `GET /api/integrations/info` | cualquiera autenticado | `{ version, brandName, mailHostname, webmailUrl, panelUrl, imap, smtp, submission, user, engine: { api, serie }, features: { cloudflare, autoconfig, portal, cloudflareSoloCrear, webmailAutomatico, invites, appPasswordInvalidation, domainMigrations, sso, cuentaNubimio, cuentaNubimioObligatoria, inlineImages, borradoReal, traslado, buzonesContratados, buzonesContratadosEnAlta, receptionClosed }, tokenExpiresAt, traefik, borradoReal }`. `borradoReal`, solo para la administración (`null` en otro caso), dice si lo eliminado sigue en los ficheros del servicio: `{ correo: { pendiente, inicioAt, terminadoAt, motoresAnteriores }, webmail: { pendiente, limpioAt }, bases: { limpiasAt } }`, en milisegundos o `null`. Un buzón eliminado en el momento T ya no está en ellos cuando `correo.inicioAt`, `webmail.limpioAt` y `bases.limpiasAt` son posteriores a T y `correo.motoresAnteriores` es 0; sin alguno de esos datos, no se puede dar por hecho (SEGURIDAD.md, «Borrado real»). `tokenExpiresAt` es la caducidad (milisegundos) del token con el que se pregunta; `null` si no caduca o si se pregunta con la sesión del panel. `imap` es 993 SSL/TLS, `smtp` 465 SSL/TLS y `submission` 587 STARTTLS. `traefik` = `{ configPath, token }` solo para la administración (`null` en otro caso). Un cliente con webmail de marca propia recibe su URL. `features.cloudflare` indica si ese usuario puede usar alguna cuenta de Cloudflare: la administración, cualquiera; un cliente, solo las suyas (las de la instancia no cuentan). `features.webmailAutomatico` es el interruptor general del webmail automático (sección 7.1); que exista la clave indica que este Mailway lo admite. `features.invites` (siempre `true`) indica que admite los enlaces de bienvenida del cliente (`/api/clients/:id/invites`); Skyway no ofrece «Enviar configuración inicial» a un Mailway que no lo declare. `engine.api` es la API de gestión del motor: `'rest015'` (Stalwart 0.15, API REST), `'jmap016'` (Stalwart 0.16 o 1.x, JMAP; se gestionan igual), `'demo'` (modo demostración) o `null` (sin motor configurado, o no ha respondido en 3 segundos; `null` no indica un cambio de versión). `engine.serie` solo informa: `'0.15'`, `'0.16'`, `'1'`, `'demo'` o `null` (aún no se sabe). Pasar de 0.16 a 1.x no cambia `engine.api` ni invalida nada: la migración copia las contraseñas de aplicación. `features.appPasswordInvalidation` (siempre `true`) indica que las contraseñas de aplicación llevan `invalidatedAt` cuando dejan de funcionar por una actualización del motor (secciones 2.6 y 3.5). `features.cloudflareSoloCrear` (siempre `true` desde la 1.1) es un compromiso para quien integra: el alta con `autoDns` y el registro de marca blanca con `soloCrear` solo crean lo que falta (nunca modifican un registro existente) y la cuenta de la instancia asociada a un dominio nunca se usa en nombre de un cliente; Skyway no pide el DNS automático del correo a un Mailway que no lo declare. `features.sso` (siempre `true` desde la 1.8) indica que admite el acceso de un solo uso al panel de un cliente (debajo); Skyway no ofrece «Abrir mi correo» a un Mailway que no lo declare. `features.cuentaNubimio` (siempre `true` desde la 1.11) indica que admite la cuenta Nubimio (debajo): Skyway solo se da a conocer como cuenta y pide accesos de administración a un Mailway que lo declare. `features.cuentaNubimioObligatoria` (desde la 1.12) es `true` mientras la cuenta esté conectada y se exija a los clientes: quien administra un cliente vinculado solo accede con ella, y los enlaces de bienvenida, los restablecimientos y las contraseñas de sus usuarios responden `nubimio_account_required` (debajo); que la clave exista indica que este Mailway admite la regla. `features.inlineImages` (siempre `true` desde la 1.13) indica que los adjuntos de `POST /v1/send` admiten `contentId`: imágenes PNG, JPEG o GIF incrustadas en el HTML con `<img src="cid:…">` (`docs/API.md`, sección 1.3); Skyway solo incrusta el logotipo de sus correos en un Mailway que lo declare. `features.traslado` indica si el servidor tiene el traslado del correo de otro proveedor (sección 6.2): con `false`, `GET /api/mailboxes/:id/traslado` solo devuelve los que ya hubiera; que la clave exista indica que este Mailway admite la ruta. `features.buzonesContratados` (siempre `true`) indica que admite el número de buzones contratados de cada cliente (sección 3.6); Skyway no lo envía a un Mailway que no lo declare. `features.buzonesContratadosEnAlta: true` indica que el alta por referencia externa acepta la capacidad inicial. `features.receptionClosed` (siempre `true`) indica que `PATCH /api/clients/:id` admite `receptionClosed` (sección 3.6): Skyway solo lo pide a un Mailway que lo declare. |
| `POST /api/integrations/clients/ensure` | administración | `{ externalRef, name, contactEmail?, planId?, buzonesContratados? }` → `{ client, created }`. Idempotente: si ya existe un cliente con esa referencia se devuelve sin modificarlo. Sin `planId` usa el primer plan. Con `buzonesContratados` (0–100000 o null) fija la capacidad inicial en la propia alta. Si se omite o vale null, manda el plan. El cliente que se crea empieza con el correo web de los clientes nuevos (sección 7.4). |
| `GET /api/integrations/propiedad?domain=&clientId=` | administración | `{ domain, record: { type, name, content }, verified }`: la prueba de propiedad de un dominio que todavía no está dado de alta, sin crearlo. `record` es el mismo TXT que tendrá después. Con `clientId`, el TXT solo vale para ese cliente (`features.propiedadPorCliente: true`) y el alta se pide con `propiedadPorCliente: true`: así, el que dejó publicado un cliente que se fue no sirve a otro. Sin él, es el del dominio, como antes; `verified` es `true` (el TXT o un MX hacia este servidor ya están), `false` o `null` (el DNS no ha contestado). `400 domain_public_provider` si es un servicio de correo público (gmail.com…), que tampoco se puede dar de alta. Mailway lo declara con `features.propiedadPrevia: true`: Skyway no crea el dominio propio de un cliente hasta que la supera, porque un dominio dado de alta es local para el motor aunque nadie haya demostrado que es suyo. |
| `GET /api/integrations/clients/by-ref?externalRef=` | administración | `{ client }` o `404 client_not_found`. |
| `PUT /api/integrations/clients/:id/link` | administración | `{ externalRef }` → `{ client }`. Vincula un cliente existente. Si la cuenta Nubimio es obligatoria (debajo), al vincularlo se cierran las sesiones que sus usuarios tuvieran abiertas con contraseña o llave. |
| `DELETE /api/integrations/clients/:id/link` | administración | Quita la referencia (no borra nada más) → `{ client }`. Con `?externalRef=<referencia>` solo la quita si sigue siendo esa (ver debajo); sin el parámetro, siempre. |
| `POST /api/integrations/clients/:id/sso` | administración (vale el token de gestión de administración) | **Acceso de un solo uso** al panel del cliente para un usuario (ver debajo). `{ email, name? }` → `{ url, expiresAt, user: { id, email, created } }`. |
| `GET /api/integrations/clients/:id/summary` | acceso al cliente | Todo en una llamada: `{ client: { id, name, slug, externalRef, suspended, receptionClosedAt, webmailAutomatico }, webmailDomains, plan, usage, domains, mailboxes, apiKeys, appPasswords, connection: { imap, smtp, submission, webmailUrl } }`. `client.webmailAutomatico` es el interruptor del webmail automático del cliente y `webmailDomains` sus webmail de marca (`{ id, hostname, status, detail, automatico, isPrimary, … }`; sección 7.1). Cada elemento de `appPasswords` es `{ id, mailboxId, email, name, createdAt, revokedAt, invalidatedAt }`, como en la sección 2.6. Cada buzón lleva `login` (su usuario del motor) y `loginPending` (pendiente de actualizar dispositivos), y cada dominio, `migracion` (sección 10). Un usuario de otro cliente recibe `403` exista o no el id. |

Reglas de `externalRef`: de 3 a 200 caracteres (letras, números, `:`, `.`,
`_`, `-`), empezando por letra o número; p. ej. `skyway:workspace:<id>`. Es
única entre clientes. El nombre (`name`) tiene de 2 a 80 caracteres; si el
*slug* ya existe se añade un sufijo (`acme-2`, `acme-3`…).

**Desvinculación condicional.** Con el parámetro `externalRef`
(`DELETE /api/integrations/clients/:id/link?externalRef=<referencia>`), la
referencia se quita solo si el cliente sigue vinculado a esa. Así una
integración que se desactiva (Skyway, al desactivar el correo de un proyecto o
al borrarlo) no puede quitarle el cliente a otra que lo reclamó entre su
comprobación y la llamada: si el cliente lleva otra referencia, responde
`409 external_ref_mismatch` y no cambia nada. Si no lleva ninguna, responde
`200` sin cambios. Sin el parámetro, desvincula siempre.

| Código | Cuándo |
|---|---|
| `400 plan_not_found` | `planId` no existe |
| `409 no_plans` | No hay ningún plan definido |
| `409 external_ref_in_use` | La referencia ya está vinculada a otro cliente |
| `409 external_ref_mismatch` | Desvinculación condicional: el cliente está vinculado a otra referencia |
| `404 client_not_found` | No hay cliente con esa referencia o ese id |

**Acceso de un solo uso (SSO).** Lo usa el «Abrir mi correo» del Área de
clientes de Nubimio: Skyway, con su token de gestión de administración, pide
un acceso para el correo de la persona y lleva su navegador a `url`.

- `POST /api/integrations/clients/:id/sso` con `{ email, name? }` asegura que
  existe un **usuario del panel de ese cliente** con ese correo (sin distinguir
  mayúsculas). Si no existe, lo crea con una contraseña aleatoria que nunca se
  devuelve ni se anota (`name`, de 2 a 80 caracteres, o la parte local del
  correo) y `user.created` es `true`. Emite un acceso de **un solo uso** que
  caduca a los **120 segundos**: `url` es `<panel del cliente>/acceso/<token>`
  (el dominio de marca blanca del panel del cliente si lo tiene activo) y
  `expiresAt`, su caducidad en milisegundos. El token son 32 bytes aleatorios;
  en la base solo se guarda su hash. Respuesta con `Cache-Control: no-store`.
- `POST /api/sso/:token/redeem` (público, 60 peticiones por minuto e IP) gasta
  el acceso en un solo paso y abre la sesión del panel con las mismas
  comprobaciones que el inicio de sesión con contraseña (usuario habilitado y
  todavía de ese cliente) → `{ ok: true, redirect: '/' }`. Pasa por la
  protección CSRF de las peticiones con cookie, como las rutas de los enlaces
  de bienvenida (solo desde el propio panel). De dos canjes a la vez solo uno
  abre sesión.
- La página `/acceso/<token>` de la web quita el token de la barra de
  direcciones y lo canjea con `POST` al cargarse; nunca con `GET`, para que
  los analizadores de enlaces del correo y las vistas previas no lo gasten.
  Si no vale, explica que el enlace ha caducado y ofrece «Acceder».
- Nunca sirve para la administración ni para el usuario de otro cliente.
  Queda en la Actividad del cliente como `client.sso_issued` (y
  `client.user_created` con `via: "sso"` si se creó el usuario) y el canje,
  como `auth.login` con `via: "sso"`; el token no se anota, y los registros
  del panel lo sustituyen por `[oculto]` en la URL.

| Código | Cuándo |
|---|---|
| `404 not_found` | El cliente no existe |
| `409 email_in_use` | El correo es de la administración o de un usuario de otro cliente |
| `409 user_disabled` | El usuario del cliente con ese correo está deshabilitado |
| `429 rate_limited` | Más de 30 accesos para ese usuario en la última hora |
| `404 sso_invalid` | Canje: token inexistente, ya usado o caducado (el mismo error para los tres) |
| `403 cross_site_request` | Canje desde otro sitio |

**Cuenta Nubimio (una sola cuenta con Skyway).** Skyway identifica a las
personas y Mailway les abre el panel sin otra contraseña. Los clientes
entran con el acceso de un solo uso de arriba; la **administración**, con el
de este apartado. Mailway nunca llama a Skyway: solo guarda adónde lleva el
botón «Accede con tu cuenta…» de su pantalla de acceso. Con la cuenta
conectada, ese botón es la primera opción de la pantalla; la contraseña de la
cuenta se recupera en la pantalla de acceso de Skyway, no aquí. Si además se
exige a los clientes (por defecto, sí), el acceso propio del panel deja de
servir a quien administra un cliente vinculado y la pantalla lo pliega como
«Acceso con la contraseña de este panel», o no lo enseña si ya no lo usa nadie:
ver «Cuenta obligatoria», debajo.

| Método y ruta | Quién | Descripción |
|---|---|---|
| `GET /api/integrations/cuenta-nubimio` | administración | `{ url, nombre, adminSso, exigirClientes }`. `url` vacía: sin conectar. |
| `PUT /api/integrations/cuenta-nubimio` | administración (vale su token de gestión) | `{ url, nombre? }`: el origen público del panel de Skyway (solo `https`, o `http` en la propia máquina; sin ruta, usuario ni parámetros → `400 invalid_account_url`) y el nombre con el que se ofrece (hasta 40 caracteres, sin `<` ni `>`; «Nubimio» si falta). `url: ""` la desconecta. No cambia `adminSso` ni `exigirClientes`. Al conectarla con `exigirClientes` activo se cierran las sesiones locales de quienes pasan a acceder con ella. |
| `PUT /api/integrations/cuenta-nubimio/administracion` | administración **con la sesión local del panel** | `{ adminSso }`: si la administración puede entrar con la cuenta (activo por defecto). Un token recibe `403 session_required` y una sesión abierta con la cuenta, `403 local_session_required`. Al apagarlo se cierran las sesiones de administración abiertas con la cuenta y se anulan los accesos sin canjear. |
| `PUT /api/integrations/cuenta-nubimio/clientes` | administración **con la sesión local del panel** | `{ exigir }` → `{ url, nombre, adminSso, exigirClientes }`: si a quien administra un cliente vinculado se le exige la cuenta (activo por defecto). Un token recibe `403 session_required` y una sesión abierta con la cuenta, `403 local_session_required`. Al activarlo se cierran las sesiones locales (contraseña o llave) de esos usuarios; las abiertas con la cuenta siguen. Sin la cuenta conectada el ajuste se guarda, pero no se aplica. |
| `POST /api/integrations/cuenta-nubimio/acceso` | **token de gestión** de administración | `{ email }` → `{ url, expiresAt, user: { id, email } }`: acceso de **un solo uso** (120 s) para el administrador que ya exista con ese correo. `url` es `<panel>/acceso/<token>`; se canjea con el mismo `POST /api/sso/:token/redeem`. |
| `POST /api/integrations/cuenta-nubimio/salida` | **token de gestión** de administración | `{ email }` → `{ ok, closed }`: cierra las sesiones de ese correo abiertas con la cuenta (de un cliente o de la administración). Las abiertas con contraseña o llave en Mailway no se tocan. Lo llama Skyway al cerrar sesión. |

- El acceso de la administración nunca crea un administrador: el correo debe
  ser el de **uno que ya exista y esté habilitado** en Mailway, el mismo con
  el que esa persona entra en Skyway. 32 bytes aleatorios, solo su hash en la
  base, un uso, 120 segundos y 30 por administrador y hora.
- La sesión que abre es **delegada**: puede lo mismo que el token de gestión
  que la pidió y nada más. Lo reservado a la sesión local (crear tokens,
  cambiar la contraseña, las llaves de acceso, conectar o cambiar el motor,
  este mismo interruptor) responde `403 local_session_required`.
  `GET /api/auth/me` la describe en `via`: `{ kind: 'session', origen:
  'nubimio', delegada: true }` (`origen: 'local'` y `delegada: false` en una
  sesión abierta con contraseña o llave; la de un cliente que entra con el
  acceso de un solo uso lleva `origen: 'nubimio'` y conserva todo lo suyo).
- `GET /api/setup/status` devuelve `cuentaNubimio: { url, nombre,
  exigeClientes, accesoLocal }` (o `null`), también sin sesión (`accesoLocal:
  false` cuando ningún usuario habilitado accede ya con una contraseña o una
  llave de este panel): es lo que necesita la
  pantalla de acceso, cuyo botón lleva a `<url>/cuenta/mailway`.
- **Una sola llave de acceso.** La llave de acceso de la cuenta Nubimio se
  registra solo en Skyway: cada navegador la ata al nombre de ese panel, así
  que en este no aparece. Con la cuenta conectada, la pantalla de acceso lo
  dice junto al botón «Usar llave de acceso» (que solo usa las llaves de este
  panel) y junto al de la cuenta. Si una llave local es correcta pero su
  usuario accede con la cuenta (`403 nubimio_account_required`), la pantalla
  lleva al navegador a `<url>/cuenta/mailway`, la dirección fija que Skyway dio
  al conectar la cuenta, nunca una que llegue en la petición. Mailway no llama
  a Skyway, y las llaves locales siguen para los administradores que aún no
  han accedido con la cuenta, los clientes sin vincular y los titulares de los buzones.
- En la Actividad: `cuenta_nubimio.configurada`, `cuenta_nubimio.administracion`,
  `cuenta_nubimio.clientes`, `cuenta_nubimio.acceso_emitido` y
  `cuenta_nubimio.salida`; el canje, como `auth.login` con
  `via: "cuenta-nubimio"`, y todo lo que hace una sesión delegada lleva ese
  mismo `via`. El token nunca se anota.

**Cuenta obligatoria para quien administra un cliente.** Con la cuenta
conectada y `exigirClientes` activo, un usuario del panel de un cliente
**vinculado** (`externalRef` con valor: lo gestiona Skyway) accede solo con su
cuenta Nubimio, por el acceso de un solo uso de arriba. Una sola función lo
decide en el servidor (`exigeCuentaNubimio`, en `modules/cuentaobligatoria.ts`)
y todas las vías locales la consultan.

| Quién | Accede con | Depende de Skyway |
|---|---|---|
| Administración del servicio | Hasta su primer acceso con la cuenta, contraseña o llave de acceso de este panel. Después, y mientras `adminSso` esté activo, solo su cuenta Nubimio, con una sesión delegada | Sí, salvo con un acceso de emergencia (`mailway acceso <correo>` en el servidor) |
| Administración de un cliente vinculado | Solo su cuenta Nubimio (acceso de un solo uso). Sin contraseña, llaves de acceso, enlace de bienvenida ni restablecimiento en este panel | Sí |
| Administración de un cliente sin vincular | Contraseña o llave de acceso de este panel, enlace de bienvenida y restablecimiento, como siempre | No |
| Titular de un buzón | «Mi buzón» y el webmail, con su dirección y su contraseña (o su llave). No cambia | No |

Lo que responde cada vía local a un usuario al que se le exige la cuenta:

| Vía | Respuesta |
|---|---|
| `POST /api/auth/login` · `POST /api/auth/llave/entrar` | Con la contraseña o la llave **correctas**: `403 nubimio_account_required` («Accede con tu cuenta Nubimio.»), sin abrir sesión, y `auth.login_rechazado` en la Actividad del cliente. Con una credencial incorrecta, el `401 bad_credentials` (o el error de la llave) de siempre: no se revela nada antes de comprobarla. |
| `POST /api/clients/:id/invites` · `GET /api/clients/:id/invites/:inviteId/url` | `409 nubimio_account_required`: el cliente no necesita un enlace de bienvenida. Listar y revocar siguen igual. |
| `GET /api/invite/:token` · `POST /api/invite/:token/accept` | `403 nubimio_account_required`, también con un enlace emitido antes: no crea el usuario ni cambia su contraseña. |
| `POST /api/clients/:id/users/:userId/password-reset` | `409 nubimio_account_required`: la contraseña se recupera en Skyway. |
| `GET /api/password-reset/:token` · `POST /api/password-reset/:token` | `403 nubimio_account_required`, también con un enlace emitido antes. |
| `POST /api/clients/:id/users` · `PATCH /api/clients/:id/users/:userId` con `password` o `generatePassword` | `409 nubimio_account_required`. Cambiar `name` o `disabled` y eliminar el usuario siguen funcionando. |
| `POST /api/auth/password` · `POST /api/auth/llaves/opciones` · `POST /api/auth/llaves` | `409 nubimio_account_required` a quien ya está dentro con su cuenta. `GET /api/auth/llaves` responde `altaAqui: false`; renombrar o eliminar una llave anterior sigue permitido. |

- El acceso de un solo uso (`POST /api/integrations/clients/:id/sso` y su
  canje) **no cambia**: es la única vía de esos usuarios.
- Los tokens de gestión (`mwt_`) de un usuario de cliente siguen valiendo:
  son para la API, no abren el panel, y solo se crean con una sesión.
- `GET /api/clients/:id` añade `client.cuentaNubimioObligatoria` y
  `GET /api/auth/me`, `user.cuentaNubimioObligatoria`: la web deja de ofrecer
  contraseñas, enlaces y llaves a quien no los puede usar.
- Las sesiones locales de esos usuarios se cierran cuando la regla empieza a
  aplicárseles: al activar `exigirClientes`, al conectar la cuenta y al
  vincular su cliente. Al desactivarla o desconectar la cuenta, las vías
  locales vuelven a funcionar con lo que cada usuario tuviera.
- El texto del error nombra la cuenta con su `nombre` configurado.
- **Acceso de emergencia de la administración**: `mailway acceso <correo>` en el
  servidor muestra un enlace de un solo uso (10 minutos) que abre una sesión
  local de 2 horas. Sirve si Skyway no responde y para lo que una sesión
  delegada no puede hacer: crear tokens de gestión, cambiar la conexión con el
  motor y los dos interruptores de la cuenta, reiniciar la puesta en marcha de
  un cliente (`POST /api/clients/:id/onboarding-reset`) y consultar o entregar
  los datos de tráfico a una autoridad judicial (`GET /api/trafico` y
  `POST /api/trafico/entregas`). No lo emite ninguna ruta de la API.

| Código | Cuándo |
|---|---|
| `403 token_required` | El acceso o la salida se piden con una sesión del navegador y no con un token de gestión |
| `409 admin_sso_disabled` | La administración ha apagado el acceso con la cuenta |
| `404 admin_not_found` | No hay un administrador habilitado con ese correo |
| `429 rate_limited` | Más de 30 accesos para ese administrador en la última hora |
| `409 panel_url_missing` | Mailway no sabe su propia dirección pública (Ajustes) |
| `403 local_session_required` | Operación reservada a la sesión local, pedida con una sesión delegada |
| `403 nubimio_account_required` | Acceso por una vía local (contraseña, llave, enlace de bienvenida o de restablecimiento) de un usuario al que se le exige la cuenta |
| `409 nubimio_account_required` | Se pide algo que daría o cambiaría ese acceso local: enlace de bienvenida, restablecimiento, contraseña o llave de acceso |

### 2.3 Clientes, planes y usuarios (administración)

| Método y ruta | Descripción |
|---|---|
| `GET /api/plans` | `{ plans }`, cada uno con `clientCount`. |
| `POST /api/plans` · `PATCH /api/plans/:id` · `DELETE /api/plans/:id` | Campos: `name`, `maxDomains`, `maxMailboxes`, `maxAliases`, `mailboxQuotaMb` (64–1048576), `apiDailyLimit` (0 = sin límite), `apiPerMinuteLimit` (≥ 1), `smtpDailyLimit` (1–1000000; opcional al crear, 1000 por defecto), `notes`. Los dos límites de la API se aplican al cliente en conjunto, sumando todas sus claves ([API.md](API.md#17-límites)); `smtpDailyLimit` son los destinatarios al día de cada buzón por SMTP y correo web, que aplica el motor («Límite de envío por buzón», más abajo). Borrar: `409 plan_in_use` o `409 last_plan`. Nombre repetido: `409 plan_exists`. |
| `GET /api/clients` | Clientes con `plan` y `usage` (`{ domains, mailboxes, aliases, apiKeys, messagesLast30d }`). `plan.maxMailboxes` es el límite que se aplica a ese cliente: el del plan o sus buzones contratados (`buzonesContratados`), si son menos; sección 3.6. |
| `POST /api/clients` | `{ name, planId, contactEmail?, notes?, user?: { email, name, password? } }` → `{ client, user?, password? }` (`password` solo si se generó). |
| `GET /api/clients/:id` | `{ client, plan, usage, users }` (también accesible al propio cliente, que no recibe `notes`: son notas internas de la administración). `client.webmailMotor` es el correo web de sus webmail propios: `roundcube` o `bulwark`, dos opciones equivalentes; sección 7.4. |
| `PATCH /api/clients/:id` | `{ name?, contactEmail?, planId?, notes?, suspended?, buzonesContratados?, receptionClosed? }` → `{ client, suspension?, reception? }`. `buzonesContratados` y `receptionClosed`: sección 3.6. Un plan por debajo del uso actual: `409 plan_below_usage`. Suspender o reactivar se aplica a todos los buzones en el motor (como al suspender un buzón: no inician sesión y el correo les sigue llegando): `suspension = { updated, skipped, failed: [{ email, error }] }`; repetir la petición reintenta los fallidos. |
| `DELETE /api/clients/:id` | `409 client_has_domains` si aún tiene dominios. |
| `POST /api/clients/:id/users` | `{ email, name, password? }`. Correo repetido: `409 user_exists`. Cliente que accede con su cuenta Nubimio (sección 2.2): `409 nubimio_account_required`, igual que `password`, `generatePassword`, el restablecimiento y los enlaces de bienvenida de las filas siguientes. |
| `PATCH /api/clients/:id/users/:userId` | `{ name?, password?, generatePassword?, disabled? }`. Con `password` o `generatePassword` cierra sus sesiones y **elimina sus llaves de acceso** (quien conocía la contraseña anterior pudo registrarse una). |
| `GET /api/clients/:id/users/:userId/llaves` | Acceso al cliente (la administración o el propio cliente): `{ llaves: [{ id, nombre, proveedor, host, creadaEn, ultimoUso, sincronizada }] }` del usuario del panel. |
| `DELETE /api/clients/:id/users/:userId/llaves/:llaveId` · `DELETE /api/clients/:id/users/:userId/llaves` | Elimina una llave de acceso del usuario, o todas (`{ ok, retiradas }`). Se anota como `client.user_passkey_removed` o `client.user_passkeys_removed`. |
| `DELETE /api/clients/:id/users/:userId` | Elimina el usuario. |
| `POST /api/clients/:id/users/:userId/password-reset` | **Restablecer el acceso al panel** por correo (solo administración). `{ to? (su correo por defecto), ttlHours? (1–168, 24 por defecto) }` → `{ reset: { id, url, email, to, expiresAt, status (sent\|failed), error? } }`. Envía a `to` un enlace (`<panel>/restablecer/<token>`) con el que el usuario elige una contraseña nueva; sale de `configuration@<dominio del cliente>` (un dominio con la propiedad comprobada, primero el del propio usuario). Si el correo no sale (sin dominio con propiedad, SMTP caído), `status: 'failed'` y la administración envía ella `url`, que solo llega aquí. Uno nuevo sustituye al pendiente; sirve una vez; ponerle una contraseña con `PATCH` o que el usuario la cambie lo anula. Máximo 5 por usuario y hora (`429`). Cliente suspendido: `400 client_suspended`; usuario deshabilitado: `400 user_disabled`. Usarlo (`GET`/`POST /api/password-reset/:token`, `{ password }` de 10 a 200 caracteres) cierra sus sesiones y abre una nueva; enlace usado, sustituido o caducado: `404 reset_invalid`. |
| `POST /api/clients/:id/invites` | **Enlace de bienvenida** para la persona de contacto (ver abajo). `{ email, name?, ttlHours? (1–720, 168 por defecto) }` → `{ invite: { id, url, email, name, expiresAt, existingUser } }`. Correo de un usuario de **este** cliente: se admite (`existingUser: true`; al aceptarlo elige una contraseña nueva). Correo de la administración o de un usuario de otro cliente (sin distinguir mayúsculas): `409 user_exists`; cliente suspendido: `400 client_suspended`. |
| `POST /api/clients/:id/onboarding-reset` | **Solo administración con sesión del panel** (un token de gestión, también el de administración: `403 session_required`). Reinicia la puesta en marcha del cliente (sección 2.7). `{ revokeAppPasswords? (false por defecto) }` → `{ reset, skipped, failed: [{ email, error }] }`. Cliente suspendido: `400 client_suspended`; sin motor configurado: `400 engine_not_configured`. |
| `GET /api/clients/:id/invites` | Últimos 50: `{ invites: [{ id, email, name, createdAt, expiresAt, openedAt, acceptedAt, revokedAt, status (pending\|accepted\|expired\|revoked), recoverable }] }`. |
| `GET /api/clients/:id/invites/:inviteId/url` | Vuelve a dar la URL de un enlace pendiente → `{ invite }`. Usado, revocado o caducado: `404 invite_invalid`; ilegible: `409 invite_not_recoverable`. |
| `DELETE /api/clients/:id/invites/:inviteId` | Revoca un enlace pendiente. |

**Enlace de bienvenida.** Es para la empresa, no para un buzón: la persona de
contacto lo abre (`<panel>/bienvenida/<token>`, con el dominio de marca blanca
del panel del cliente si lo tiene activo), crea su propio acceso al panel
—nadie le dicta una contraseña— y entra en la **puesta en marcha**: dominio y
DNS, los buzones de su equipo de una vez (cada uno con su enlace de
configuración) y sus dispositivos. Solo la
administración lo crea, lo vuelve a enviar o lo revoca. Sirve una vez y caduca
(7 días por defecto); uno nuevo para el mismo correo sustituye al pendiente.
El token se busca por su hash y se guarda además cifrado mientras está
pendiente. Si el correo ya es de un usuario del mismo cliente (habitual tras
reiniciar la puesta en marcha), el enlace no crea otro: esa persona elige una
contraseña nueva para su usuario. Nunca sirve para una cuenta de la
administración ni de otro cliente; se comprueba al crearlo y otra vez al
aceptarlo, por si el correo ha cambiado de manos. Rutas del enlace (60
peticiones por minuto e IP):

| Ruta | Descripción |
|---|---|
| `GET /api/invite/:token` | `{ clientName, brandName, email, name, expiresAt, existingUser }`. `existingUser: true` si el correo ya es de un usuario de ese cliente (la página dice «Elige una contraseña nueva» en vez de «Crea tu acceso»). No existe, caducó o se revocó: `404 invite_invalid`; ya usado: `409 invite_used`; cliente suspendido: `403 client_suspended`. |
| `POST /api/invite/:token/accept` | `{ name (2–80), password (10–200) }` → crea el usuario del cliente, abre su sesión del panel y devuelve `{ ok, redirect: '/puesta-en-marcha' }`. Si el correo ya es de un usuario de ese cliente, `name` es opcional (vacío o ausente conserva el suyo) y, en vez de crear otro usuario, le pone la contraseña elegida, lo habilita si estaba deshabilitado y cierra sus demás sesiones. Si ahora es de la administración o de otro cliente: `409 user_exists` y el enlace sigue pendiente. Queda en la actividad como `client.invite_accepted` con `existing`. Al abrir una sesión, pasa la protección CSRF de las peticiones con cookie (solo desde el propio panel). |

### 2.4 Dominios

| Método y ruta | Descripción |
|---|---|
| `GET /api/domains?clientId=` | `{ domains: DomainRecord[] }`. |
| `POST /api/domains` | `{ domain, clientId?, autoDns?, confirmWww?, propiedadPorCliente? }` → `{ domain, cloudflare, cloudflareReason? }`. Admite dominios con acentos o «ñ» (se guardan en *punycode*) y la URL completa de la web (se quitan el esquema y la ruta). Un dominio que empieza por `www.` responde `409 domain_www` («¿Querías decir empresa.com?») salvo con `confirmWww: true`: quien pega la URL de la web casi siempre quiere el correo sin `www.`, pero el correo en un subdominio es legítimo. El alta **crea el dominio en el motor** con sus claves DKIM (con Stalwart 0.16, los registros que hay que publicar solo existen así); sus buzones y alias exigen la propiedad comprobada (véase «Propiedad del dominio»). Salvo a la administración sin `soloCliente`, la propiedad se exige **antes del alta** (desde #244): si falta, `409 domain_ownership_required` y no se crea nada; si el DNS no contesta, `409 domain_ownership_unchecked`. `propiedadPorCliente: true` (solo lo tiene en cuenta la administración; en los demás siempre es así) da al dominio el TXT propio del cliente. Con `autoDns: true` aplica el DNS en Cloudflare (sección 4; con `?soloCliente=1`, solo con las cuentas del cliente, sección 4.3). Dominio ya dado de alta, incluso por otra petición simultánea: `409 domain_exists`. Dominio cuyo DNS escribió la administración con una cuenta de la instancia para otro cliente, o que otro cliente dio de baja en un cambio de dominio: `409 domain_reserved` (secciones 4.3 y 10.5), salvo que lo dé de alta la administración sin `soloCliente`. |
| `GET /api/domains/:id` | `{ domain }`. |
| `GET /api/domains/propiedad?domain=&clientId=&autoDns=1&confirmWww=1` | Antes del alta: si hay que demostrar que el dominio es del cliente y con qué TXT → `{ domain, domainUnicode, necesaria, record: { type, name, content } }`. No crea nada ni consulta el DNS público. Con `autoDns=1`, `necesaria` es `false` si el alta puede escribir el TXT en una zona activa de la cuenta de Cloudflare del cliente. Responde los mismos errores que el alta (`domain_exists`, `domain_www`, `plan_limit_reached`…). |
| `GET /api/domains/:id/dns` | `{ records: [{ type, name, content, required, category }], mxInternos }`, sin punto final, sin SRV de puertos que no se publican, sin registros de la web del dominio raíz ni de `www` (A, AAAA, CNAME, HTTPS y SVCB) y sin el CNAME `mail.<dominio>` que propone el motor (véase «SPF, DMARC y mail.<dominio> propuestos»). `category` es `obligatorio`, `autoconfiguracion`, `verificacion` (el TXT de propiedad, con `required: false`) o `endurecimiento` (MTA-STS y TLS-RPT). `mxInternos` lista los destinos MX que propone el motor y son nombres internos (ver «MX interno»); si no está vacío, no publiques la tabla. |
| `GET /api/domains/:id/zonefile?nivel=obligatorios\|recomendados\|completo` | Fichero de zona BIND para importar (`recomendados` por defecto). Incluye el TXT de verificación salvo en `obligatorios`. Nunca incluye registros de la web del dominio raíz ni de `www`, ni el CNAME `mail.<dominio>`: si el motor propusiera alguno, la cabecera del fichero lo dice. Con un MX interno: `409 mx_hostname_internal`. |
| `GET /api/domains/:id/conflicto` | ¿El dominio ya recibe correo en otro proveedor? → `{ hayOtroProveedor, mxActuales, spfActual, dmarcPolitica, aviso, mxInternos, avisoServidor, politicaMtaSts, avisoMtaSts }`. Los MX publicados se comparan con el nombre del servidor de Ajustes y con los destinos MX que genera el motor; si el motor no responde, solo con el de Ajustes. `dmarcPolitica` es `null` si hay varios DMARC. `avisoServidor` explica `mxInternos` (null si está vacío). `politicaMtaSts` es el TXT `_mta-sts.<dominio>` (`v=STSv1`) si el dominio publica una política MTA-STS; con otro proveedor, `avisoMtaSts` (y el final de `aviso`) explica qué hacer antes de cambiar el MX: añadir el MX nuevo a la política (o pasar a `mode: none`), cambiar su `id` y esperar su `max_age`; si no, los remitentes que la tengan en caché no entregan en el MX nuevo. Mailway no descarga el fichero de la política. |
| `POST /api/domains/:id/verify` | Mide el DNS y actualiza el estado → `{ domain, ownershipCheck }`; mientras la propiedad esté pendiente, la comprueba también. `ownershipCheck` es el resultado de esa comprobación: `true`, `false` (el TXT o el MX no están) o `null` (no se pudo consultar el DNS, o la propiedad ya estaba comprobada). Con `?auto=1` (sondeo) no se anota cada vuelta en la actividad. |
| `POST /api/domains/:id/dkim` | Regenera las claves DKIM en el motor. |
| `PUT /api/domains/:id/recogida` | Solo administración. `{ mailboxId \| null }` → `{ domain }`: el correo a una dirección que no existe en el dominio llega a ese buzón suyo (`null`: se devuelve al remitente). Stalwart 0.16 o posterior (en 0.15, `409 engine_unsupported`). Al eliminar ese buzón se quita. |
| `DELETE /api/domains/:id?confirm=<dominio>` | Borra buzones, alias, dominio y los dominios de marca blanca que cuelgan de él (`webmail.<dominio>`…) → `{ ok, apiKeysRevoked, aliasesUpdated, aliasesDeleted, whitelabelDeleted }` (ver «Baja de un dominio»). Con buzones o dominios de marca blanca exige `confirm` (`409 needs_confirmation`, que ya indica cuántas claves de API dejarán de funcionar y qué nombres dejarán de publicarse). Si el motor falla a mitad: `502 partial_delete` (repetir completa el borrado). Un dominio en un cambio de dominio abierto, como origen o como destino: `409 domain_migrating` (se gestiona desde el asistente, sección 10). |

`DomainRecord`: `{ id, clientId, domain, domainUnicode, status:
pending_dns|active|error, dkimSelector, dnsStatus: { checks, requiredTotal,
requiredOk, allRequiredOk, checkedAt }, lastCheckedAt, verifiedAt, createdAt,
cloudflare: { accountId, zoneId } | null, dnsAppliedAt, ownershipVerifiedAt,
ownershipRecord: { type: "TXT", name, content }, recepcionExterna, migracion,
recogidaMailboxId }`.
`recepcionExterna` es `true` si la última medición definitiva del MX dice que el
correo del dominio se recibe en otro servidor (véase «Recepción en otro
proveedor»). `migracion` es el cambio de dominio abierto en el que participa,
o `null`: `{ id, rol: origen|destino, estado, pareja, cuentaEnPlan }`, donde
`pareja` es el otro dominio y `cuentaEnPlan` es `false` para el origen (el
dominio anterior no cuenta en el plan mientras dura el cambio).

Cada elemento de `checks` es `{ id, label, type, name, expected, found, status:
ok|missing|mismatch|unknown, required, help, engineMissing?, suggested? }`.
`found` es lo que devuelve el DNS público (`null` si no se pudo consultar;
cadena vacía si no existe). `unknown` significa que no se pudo consultar, no
que falte. `suggested` aparece cuando hay que **sustituir** un registro que ya
existe en lugar de crear `expected`: hoy, el SPF actual con lo que le falta
añadido delante de `all`; pegar `expected` en su lugar dejaría sin autorizar a
Google, al hosting o a Mailchimp.

**Comprobación DNS.** Se mide lo que genera el motor tras la selección común
(la misma que la tabla, el fichero de zona y Cloudflare), con estas reglas:

- **MX**: en rango si apunta al servidor y ningún MX de otro proveedor tiene la
  misma o mayor preferencia. Cualquier prioridad vale, y un segundo MX propio o
  un respaldo con menor preferencia no lo estropean.
- **SPF**: uno solo por nombre (con dos, ninguno vale). Uno propio vale si
  autoriza al servidor **antes de `all`**: `a:<nombre del servidor>` (lo que
  propone Mailway, con o sin prefijo de red), una `ip4:` que contenga la IP
  pública del servidor o, si el MX del dominio apunta al servidor, `mx`, `+mx`,
  `mx:<el propio dominio>` o `mx/24`. Con el MX en otro proveedor, `mx`
  autoriza a ese proveedor y no basta. Un `include:` no se resuelve. Lo que va
  detrás de `all` no se evalúa, y `help` lo indica. Si falta algo, `suggested`
  trae el SPF actual con `a:<servidor>` añadido, salvo que así pasara de 10
  consultas DNS siguiendo sus `include` (RFC 7208 §4.6.4: el SPF entero dejaría
  de valer); entonces `help` explica cómo hacer sitio o usar `ip4:`.
- **DMARC**: uno solo por nombre (con varios, los receptores no aplican
  ninguno) y con una política `p=none`, `p=quarantine` o `p=reject`; se
  admiten espacios (`p = reject`).
- **SRV**: se comparan destino y puerto; la prioridad y el peso no cuentan.
- **A y AAAA**: se consultan de verdad; las IPv6 se comparan en forma canónica.
- **Registros que el motor no generó**: si falta un obligatorio (MX, SPF, DKIM
  o DMARC) en lo que devuelve el motor, por ejemplo porque la creación de la
  clave DKIM falló, la comprobación añade una medida con `engineMissing: true`,
  `status: "missing"`, `expected` vacío e `id` `motor:mx`, `motor:spf`,
  `motor:dkim` o `motor:dmarc`. El dominio no puede quedar activo hasta que el
  motor la genere (para el DKIM, `POST /api/domains/:id/dkim`).

**SPF, DMARC y mail.<dominio> propuestos.** La tabla, el fichero de zona y
Cloudflare no copian tal cual lo que propone Stalwart, pensado para un dominio
que solo envía desde este servidor:

- **SPF** `v=spf1 a:<servidor> ~all` (Stalwart propone `v=spf1 mx ra=postmaster
  -all`). `a:<servidor>` autoriza a este servidor antes y después de mover el MX,
  por IPv4 e IPv6, con una sola consulta DNS; `mx` solo lo hace con el MX ya
  aquí, y `-all` deja fuera a la web o a cualquier herramienta que envíe hoy
  en nombre del dominio. Un SPF existente nunca se sustituye: se completa.
- **DMARC** `v=DMARC1; p=none`, con `rua=mailto:dmarc@<dominio>` (o
  `postmaster@`) solo si existe ese buzón o alias, y nunca `ruf` (Stalwart
  propone `p=reject` con informes a `postmaster@`, que no existe). La política
  se endurece después, cuando los informes confirmen que todo el correo
  legítimo supera SPF o DKIM. Un DMARC existente nunca se toca. Los informes
  que llegan a `postmaster@` se quedan en el motor y no se entregan en ningún
  buzón (Stalwart 0.16 y 1.x; estado en `GET /api/engine/antispam`,
  `status.reportsHeld`); quien quiera leerlos crea `dmarc@`, que se entrega
  como cualquier dirección. Stalwart 0.15 no puede retenerlos
  (`reportsHeld: null`): con él solo se proponen a `dmarc@`.
- **CNAME `mail.<dominio>`**: no se publica. Mailway no lo usa (los datos de
  conexión y el certificado del motor llevan siempre el nombre del servidor) y
  crearlo, o reemplazar con él el `mail.<dominio>` de un hosting, haría que los
  dispositivos aún sin reconfigurar conectaran aquí antes de tiempo: aviso de
  certificado, contraseña antigua rechazada y fallos que alimentan el bloqueo
  de IPs del motor. Durante un traslado, mantén `mail.<dominio>` apuntando al
  proveedor anterior hasta terminar la importación y la reconfiguración.

**Recepción en otro proveedor.** Para Stalwart, un dominio que existe es local
para todo el servidor: sin más, lo que se envía desde aquí a sus direcciones
(otros clientes, la web, `/v1/send`, los formularios) se entregaría en los
buzones de aquí, que nadie lee todavía, o se rechazaría con «550 Mailbox does
not exist» si la dirección solo existe en el proveedor actual. Por eso cada
medición del DNS anota si el MX público apunta a otro servidor
(`recepcionExterna`; una consulta fallida no cambia nada) y Mailway mantiene en
el motor tres reglas con la lista de esos dominios. Un MX es de este servidor
si su nombre es el de Ajustes o el destino MX que propone el motor, o si
resuelve a la IP pública de Ajustes: así cuentan como propios un
`mx.<dominio>` que apunta aquí o el nombre anterior del servidor tras
cambiarlo. Las reglas:

- `session.rcpt.directory`: en las sesiones **autenticadas**, los destinatarios
  de esos dominios no se validan contra el directorio y pasan por
  `session.rcpt.relay` (que permite reenviar a quien se autentica). El correo
  de Internet (puerto 25, sin autenticar) se valida como siempre.
- `queue.strategy.route` y `queue.strategy.schedule`: lo que se origina aquí
  (`source` distinto de `unauthenticated` y `dmarc_pass`) se entrega por MX y
  en la cola remota. Lo recibido de Internet se entrega en local: si el MX
  acaba de pasar a este servidor y la lista aún no se ha actualizado, lo que
  sale por MX y vuelve aquí no da vueltas.

Detrás de la regla de Mailway van los valores por defecto de Stalwart 0.15.5,
porque escribir el bloque sustituye el predeterminado. La lista se actualiza al
medir un dominio cuya recepción cambia, al borrarlo y cada 10 minutos en el
vigilante (que repara lo que no se pudo aplicar). La ruta se evalúa en cada
intento de entrega: al hacer el cambio, lo que esperaba en la cola se entrega
en local en el siguiente. Mailway es el dueño de esas tres claves: si el
administrador del motor las ha personalizado (un valor que no coincide con el
que escribiría Mailway, o la forma de valor directo), no las toca y abre un
aviso. Si la recarga del motor devuelve errores (con ellos Stalwart no aplica
ningún cambio hasta reiniciarse), también avisa y la repite en cada vuelta.
Verificado contra una 0.15.5 real: con la regla, un buzón autenticado puede
escribir a `nadie@<dominio>` (sale por MX) y el correo de Internet a una
dirección que existe aquí se entrega en local.

**Límite: alias de otro dominio que reenvían a este.** Stalwart expande el
alias al recibir el mensaje y cada destino hereda el origen de la sesión, y
las expresiones de la cola no saben si un destinatario viene de un alias. Así,
el correo que llega **de Internet** a `info@b.es` (un alias de un dominio que
ya recibe aquí) y reenvía a `luis@a.es` (un buzón de un dominio con la
recepción en otro proveedor) se entrega en el buzón de aquí, no en el
proveedor actual; lo que se envía a ese alias desde este servidor sí sale por
el MX de `a.es`. El formulario de alias lo avisa al elegir un buzón de un
dominio así, y la ficha del dominio lo recuerda. Mientras dure el traslado,
conviene no reenviar a buzones de ese dominio desde alias de otros dominios,
o contar con que esa parte del correo llegue al buzón de aquí.

**Trasladar el correo desde otro proveedor**, en orden:

1. Prueba la propiedad con el TXT `_mailway.<dominio>` y da de alta el dominio
   (el MX sigue donde está). El correo, también el que se envíe desde aquí,
   sigue llegando al proveedor actual.
2. Crea los buzones y alias. Si el dominio ya tiene SPF, complétalo con el
   valor que indica la ficha (`suggested`): así lo enviado desde aquí ya sale
   autorizado.
3. Si `/conflicto` informa de una política MTA-STS, actualízala antes del
   cambio y espera su `max_age`.
4. Haz el cambio: en Cloudflare, **Hacer el cambio de proveedor** (MX, y el
   SPF y el DMARC si no existían); en otro proveedor DNS, cambia el MX y crea
   lo que la ficha marca como pendiente. Conserva `mail.<dominio>`, el
   autodiscover y los demás nombres del proveedor anterior hasta terminar la
   importación del correo y la reconfiguración de los dispositivos.
5. Tras el cambio, la siguiente medición saca el dominio de la lista de
   recepción en otro proveedor y el correo se entrega aquí. En Cloudflare,
   **Deshacer el cambio** devuelve la zona a como estaba si algo falla
   (durante 30 días desde el cambio).

**MX interno.** Si el motor propone como destino MX un nombre interno (sin
punto, como el identificador del contenedor de Stalwart sin `server.hostname`;
`localhost`; una IP; una última etiqueta numérica; o los sufijos `.local`,
`.internal`, `.lan`, `.docker`, `.localdomain` y `.home.arpa`), ningún servidor
de Internet podría entregar correo al dominio. La medida del MX queda fuera de
rango aunque el DNS coincida, el fichero de zona, el plan y la aplicación en
Cloudflare responden `409 mx_hostname_internal` (sin escribir nada), y
`/conflicto` y `/dns` lo indican en `mxInternos`. Se corrige fijando el nombre
del servidor de correo (Ajustes → Servidor de correo, «Aplicar ajustes
recomendados») y volviendo a medir.

**Propiedad del dominio.** Cada dominio expone `ownershipVerifiedAt` (fecha en
que quedó comprobada; `null` si está pendiente) y `ownershipRecord` (el TXT que
la prueba). Nadie (ni la administración ni un token) puede crear buzones ni
alias en un dominio cuya propiedad no se ha comprobado:
`409 domain_ownership_pending`.

Un cliente (y un token de administración con `soloCliente=1`) la demuestra
**antes de dar de alta el dominio**, porque para el motor todo dominio que
existe es local, aunque nadie haya probado que es suyo. Sirven el TXT de
`GET /api/domains/propiedad`, una zona activa en su propia cuenta de Cloudflare
(con `autoDns: true`, el alta escribe el TXT) o colgar de un dominio suyo ya
comprobado. No sirve el MX, que pudo dejarlo apuntando aquí un cliente
anterior, ni una zona de una cuenta de la instancia. El TXT se busca primero en
los servidores DNS del propio dominio, para no esperar a que caduque un «no
existe» anterior. En la demostración no se exige.

Cuando da de alta la administración, el dominio nace con la propiedad
pendiente. Queda comprobada, y no se vuelve a perder, cuando al medir el DNS (con `POST /api/domains/:id/verify` o por el
vigilante):

- algún MX del dominio, de cualquier prioridad, apunta al servidor de correo de
  la instancia, o
- existe el TXT `_mailway.<dominio>` con el valor
  `mailway-verificacion=<token>` (`ownershipRecord`; el token es estable y
  propio de cada dominio, cliente e instancia). Los dominios que ya estaban
  comprobados antes de #244, y los que da de alta la administración sin
  `propiedadPorCliente`, tienen el del dominio, sin el cliente.

Una consulta DNS que falla no cuenta como «no»: la propiedad sigue pendiente
hasta la siguiente medición. El TXT permite preparar los buzones antes de mover
el MX desde otro proveedor, y no cambia dónde se recibe el correo: mientras el
MX siga en el proveedor actual, también lo que se envíe desde aquí al dominio
llega allí («Recepción en otro proveedor»). El dominio existe en el motor desde
su alta, pero sin la propiedad comprobada no admite buzones ni alias. Figura en la tabla de registros con la categoría
`verificacion` y en el fichero de zona de los niveles `recomendados` y
`completo`; el nivel `obligatorios` no lo incluye, porque un MX hacia el
servidor ya prueba la propiedad. **Aplicar en Cloudflare** lo crea cuando se
aplica lo recomendado (el valor por defecto). Si la zona está activa en
Cloudflare, escribirlo prueba la propiedad al instante; si está pendiente de
activación, no prueba nada. Los dominios de versiones anteriores que ya estaban
verificados o tenían buzones o alias quedaron comprobados al actualizar.

**Baja de un dominio.** La respuesta es
`{ ok: true, apiKeysRevoked, aliasesUpdated, aliasesDeleted, whitelabelDeleted }`:

- `apiKeysRevoked`: número de claves de API activas cuyo remitente era un
  buzón del dominio; dejan de funcionar y se eliminan con él.
- `aliasesUpdated`: direcciones de alias de **otros** dominios que reenviaban a
  buzones del dominio borrado y a los que se les ha quitado ese destino. Los
  reenvíos a direcciones del dominio que no eran buzones de aquí (destinos
  externos) se conservan.
- `aliasesDeleted`: direcciones de alias de otros dominios que se han eliminado
  por quedarse sin destinos.

- `whitelabelDeleted`: nombres de marca blanca (webmail o panel) que colgaban
  del dominio y se han eliminado con él (cada uno queda en la Actividad del
  cliente como `whitelabel.domain_deleted`). Si se quedaran, los datos de
  conexión seguirían enlazándolos, se serviría la marca del cliente en un
  nombre que ya no es suyo y otro cliente no podría darlo de alta. Uno que
  cuelga de un dominio suyo más específico (`webmail.sub.empresa.com` con
  `sub.empresa.com`) se queda. Como red de seguridad, la comprobación de un
  dominio de marca blanca que ya no cuelga de ningún dominio de correo del
  cliente con la propiedad comprobada lo deja pendiente y fuera de Traefik.

Los alias del propio dominio se borran con él y no figuran en la respuesta.

### 2.5 Buzones y alias

| Método y ruta | Descripción |
|---|---|
| `GET /api/mailboxes?clientId=&domainId=` | `{ mailboxes }`, con `usedBytes` (ocupación leída del motor, en caché unos minutos; `null` = sin dato), `photoUpdatedAt` (`null` = sin foto), `configuredAt` y `setup` (ver «Buzón configurado», abajo). |
| `POST /api/mailboxes` | `{ domainId, localPart, displayName?, password? (10–200), quotaMb? }` → `{ mailbox, password? }` (`password` solo si se generó). La cuota se acota a la del plan. `displayName` (≤ 80) se guarda sin saltos de línea, caracteres de control ni medio emoji de un nombre recortado: el motor rechazaría el alta. |
| `POST /api/mailboxes/bulk` | `{ domainId, entries: [{ localPart, displayName? }] (1–100), quotaMb?, dryRun? }`. Con `dryRun: true` solo valida y devuelve `{ dryRun, capacity, valid, exceedsPlan, ownershipPending, ownershipError, results }`; con la propiedad del dominio pendiente, cada línea sale con su error y no se responde `409`. Si no, exige la propiedad (`409 domain_ownership_pending`), comprueba el plan para el lote entero antes de crear ninguno y devuelve `{ results (con la contraseña de cada buzón creado), created, failed, capacity }`. Otro lote en curso: `409 bulk_in_progress`. Con `setupLinks: { ttlHours? (1–720, 72) }`, cada buzón creado lleva además `setupLink: { id, url, expiresAt, hasPassword }`: su enlace de configuración con la contraseña dentro, listo para enviar a su titular. |
| `PATCH /api/mailboxes/:id` | `{ displayName?, quotaMb?, status?: active\|suspended }`. Un buzón suspendido no puede iniciar sesión (IMAP, SMTP ni webmail, tampoco con sus contraseñas de aplicación), pero el correo le sigue llegando, también por los alias que lo tienen de destino. Reactivar con el cliente suspendido: `409 client_suspended`. |
| `POST /api/mailboxes/:id/password` | `{ password? }` → `{ ok, password? }`. Sin cuerpo genera una. **Desconecta los dispositivos** que usan la contraseña principal; las contraseñas de aplicación siguen valiendo. Cierra las sesiones de «Mi buzón», borra la contraseña guardada en los enlaces de configuración y **elimina las llaves de acceso del titular** (el reinicio de la configuración, sección 2.7, también). |
| `GET /api/mailboxes/:id/llaves` | Acceso al cliente: `{ llaves: [{ id, nombre, proveedor, host, creadaEn, ultimoUso, sincronizada }] }` del titular. |
| `DELETE /api/mailboxes/:id/llaves/:llaveId` · `DELETE /api/mailboxes/:id/llaves` | Elimina una llave de acceso del titular, o todas (`{ ok, retiradas }`), y cierra las sesiones del webmail abiertas con ellas. Se anota como `mailbox.passkey_removed` o `mailbox.passkeys_removed`. |
| `DELETE /api/mailboxes/:id` | → `{ ok, aliasesUpdated, aliasesDeleted }`: antes de borrar, quita el buzón de los alias que reenvían a él (y borra los que se quedan sin destinos). Remitente de una clave activa: `409 mailbox_in_use`. |
| `GET /api/mailboxes/:id/connection` | Datos de conexión (sección 5.3). |
| `GET /api/mailboxes/:id/mobileconfig` | Perfil de Apple del buzón, sin contraseña. Sin nombre de servidor configurado: `409 mail_hostname_missing`. |
| `GET\|PUT\|DELETE /api/mailboxes/:id/photo` | Foto del buzón (ver «Perfil del buzón», abajo). `PUT { photo }` → `{ photoUpdatedAt }`. |
| `POST /api/mailboxes/:id/configured` | `{ configured: boolean }` → `{ configuredAt }`. Marca a mano el buzón como configurado (el titular puso los datos a mano) o lo desmarca. Conserva el primer momento si ya lo estaba. Queda en la actividad como `mailbox.marked_configured`. |
| `GET\|PUT /api/domains/:id/essential-addresses` | **postmaster@ y abuse@** del dominio → `{ addresses: [{ localPart, email, kind: alias\|mailbox\|null, destinations }] }`. `PUT { destinations (1–20) }` los crea o actualiza como alias (mismas reglas de destinos que los alias); un buzón con ese nombre se deja como está. Exige la propiedad del dominio. |
| `GET /api/aliases?clientId=&domainId=` | `{ aliases }`, cada uno con `destinations` y `externalDestinations`. |
| `POST /api/aliases` | `{ domainId, localPart, destinations (1–20) }`. |
| `PATCH /api/aliases/:id` | `{ destinations }`: sustituye los destinos. Con el cliente suspendido: `400 client_suspended`. |
| `DELETE /api/aliases/:id` | Elimina el alias. |

postmaster@ y abuse@ (RFC 5321 y 2142) **no cuentan para el límite de alias
del plan**, se creen con la ruta anterior o como alias normales. Si faltan en un
dominio con la propiedad comprobada, el vigilante las crea hacia su primer buzón
activo (nunca un «no-reply»); el destino se cambia como el de cualquier alias.

Los destinos de un alias pueden ser buzones del **mismo cliente** o direcciones
externas (reenvío a otro proveedor). Una dirección de un dominio de esta
instancia que no es un buzón existente se rechaza en lugar de salir a Internet.
Un dominio con la propiedad pendiente no cuenta como de esta instancia (tampoco
existe en el motor): sus direcciones son destinos externos, también para el
cliente que lo dio de alta.

**Perfil del buzón.** El nombre visible y la foto los puede poner quien
administra (aquí), el titular en el onboarding (sección 6.1) o en «Mi buzón»
(6.2); el webmail los usa (6.3). La foto viaja como data URL en JSON
(`{ "photo": "data:image/jpeg;base64,…" }`): solo JPEG, PNG o WebP
**comprobados por su firma**, hasta 512 KB (`400 invalid_photo`, `400
photo_too_large`). La web la recorta y la reduce a 256×256 JPEG antes de
subirla, lo que además quita los metadatos. Se sirve con su tipo real,
`nosniff`, `Content-Security-Policy: default-src 'none'` y caché privada de 5
minutos; las URL llevan `?v=<photoUpdatedAt>`. Sin foto: `404
photo_not_found`. Cambios en la actividad: `mailbox.photo_updated`,
`mailbox.photo_removed` y, desde el titular, `portal.profile_updated`,
`portal.photo_updated` y `portal.photo_removed`.

**Buzón configurado.** Cada buzón lleva:

```json
{
  "configuredAt": 1791475119879,
  "setup": {
    "lastLinkAt": 1791475119877,
    "lastOpenedAt": null,
    "lastEmail": { "to": "ana@gmail.com", "at": 1791475119879, "status": "sent" }
  }
}
```

- `configuredAt` (`null` = sin configurar) es el **primer** momento en que el
  titular demostró tener acceso: pulsó «Ya lo he configurado» en el enlace de
  configuración, descargó el perfil de Apple, entró en «Mi buzón» o en el
  webmail; o se marcó a mano. Vuelve a `null` cuando el panel deja sus
  dispositivos sin acceso: contraseña nueva desde el panel
  (`POST …/password`), reinicio del buzón (`POST …/setup-reset`) o de la
  puesta en marcha del cliente (`POST /api/clients/:id/onboarding-reset`), o
  el correo de configuración con contraseña nueva (sección 2.7). No cambia cuando el
  titular cambia su contraseña desde «Mi buzón» o el webmail.
- `setup.lastLinkAt` y `setup.lastOpenedAt`: creación del último enlace de
  configuración y última apertura de cualquiera de ellos (de cualquier
  estado; `null` si no hay).
- `setup.lastEmail`: último correo de configuración (sección 2.7), enviado
  (`sent`) o fallido (`failed`), con la dirección a la que se envió; `null` si
  no hay ninguno o se reinició la configuración.

Errores frecuentes de altas:

| Código | Cuándo |
|---|---|
| `400 plan_limit_reached` | Se superaría el máximo de dominios, buzones o alias del plan, o el de buzones contratados (sección 3.6) |
| `400 client_suspended` | El cliente está suspendido: no se crean recursos |
| `409 domain_ownership_pending` | La propiedad del dominio no está comprobada (buzones, altas masivas y alias; sección 2.4) |
| `409 domain_ownership_required` | Falta el TXT que demuestra que el dominio es del cliente, y el dominio no se da de alta. El mensaje lleva el nombre y el valor del registro (sección 2.4) |
| `409 domain_ownership_unchecked` | El DNS del dominio no ha contestado: no se sabe si el TXT está. Tampoco se da de alta |
| `409 domain_www` | El dominio que se da de alta empieza por `www.`: repetir con el dominio sin `www.` o con `confirmWww: true` (sección 2.4) |
| `400 invalid_local_part` | Nombre no válido (solo `a-z`, `0-9`, `.`, `-`, `_`; sin símbolo al principio o al final ni `..`) |
| `400 reserved_address` | `configuration@` está reservada: desde ella se envían los correos de configuración (buzones, altas masivas, también en la revisión con `dryRun`, y alias) |
| `409 mailbox_exists` · `409 alias_exists` | Ya existe un buzón o un alias con esa dirección |
| `400 alias_loop` | El alias se reenvía a sí mismo |
| `400 destination_other_client` | El destino es un buzón de otro cliente |
| `400 destination_not_found` | El destino es de un dominio de esta instancia (con la propiedad comprobada) pero no existe |

Las altas de un mismo cliente (dominios, buzones, alias) se ejecutan en fila:
varias peticiones simultáneas nunca superan el plan.

### 2.6 Contraseñas de aplicación

Una por dispositivo o programa (el móvil, una aplicación de Skyway…). Se
revocan una a una sin tocar la contraseña principal. Usuario IMAP/SMTP: la
dirección completa del buzón (durante un cambio de dominio, su usuario del
motor, que puede ser la dirección anterior: sección 10). Dan acceso IMAP y
SMTP al buzón entero: para un bot o un worker que solo envía es preferible una
clave de API, que solo envía desde su buzón ([API.md](API.md#4-bots-y-workers)).

| Método y ruta | Descripción |
|---|---|
| `GET /api/mailboxes/:id/app-passwords` | `{ appPasswords: [{ id, mailboxId, email, name, createdAt, revokedAt, invalidatedAt }] }`. Las fechas, en milisegundos desde 1970. |
| `POST /api/mailboxes/:id/app-passwords` | `{ name (1–60) }` → `{ appPassword, password, snippets }` con `Cache-Control: no-store`; **`password` y `snippets` solo aparecen aquí**. Máximo 25 activas por buzón: `409 app_password_limit`. |
| `DELETE /api/mailboxes/:id/app-passwords/:appId` | Revoca al instante → `{ ok }`. Idempotente: una ya revocada responde `{ ok }` sin cambios. |
| `DELETE /api/mailboxes/:id/app-passwords/:appId/revocada` | Elimina de la lista una ya revocada → `{ ok }`. `409 credential_not_revoked` si no lo está. En «Mi buzón», `DELETE /api/portal/app-passwords/:appId/revocada`. |

`password` es opaco: con Stalwart 0.16 lo genera el propio motor, así que no
supongas su longitud ni su formato.

El máximo de 25 contraseñas activas (sin revocar ni invalidadas) por buzón se
comprueba al crearlas, sea cual sea la vía: este panel y las integraciones con
token (también la conexión de un servicio desde Skyway) y «Mi buzón»
(`POST /api/portal/app-passwords`). Todas responden `409 app_password_limit`;
hay que revocar alguna antes de crear otra. Con el cliente o el buzón
suspendido no se crean (`400 client_suspended`, `400 mailbox_suspended`). Las
altas de un mismo buzón se ejecutan en fila, así que varias peticiones
simultáneas no superan el máximo. No cuentan las credenciales SMTP que crea
cada clave de API ([API.md](API.md)).

Una contraseña de aplicación **no sirve** para entrar en «Mi buzón» ni para
cambiar la contraseña principal (`400 app_password_not_allowed`): quien
encuentre un móvil perdido no puede adueñarse del buzón.

**Contraseñas invalidadas por una actualización del motor.** Las contraseñas
de aplicación creadas con Stalwart 0.15 no funcionan en 0.16. Al terminar la
actualización (sección 2.10) se marcan con `invalidatedAt` (milisegundos desde
1970; `null` mientras sigue valiendo) y siguen en la lista, con
`revokedAt: null`, hasta que alguien las revoca:

- ya no abren IMAP ni SMTP y **no cuentan** para el máximo de 25;
- se revocan con el mismo `DELETE /api/mailboxes/:id/app-passwords/:appId`,
  que no llama al motor (no queda nada que retirar en él), así que también
  funciona durante el mantenimiento y es idempotente;
- su sustituta se crea con `POST /api/mailboxes/:id/app-passwords`, como
  cualquier otra.

El panel y «Mi buzón» las muestran con el texto «Dejó de funcionar con la
actualización del servidor de correo. Crea una nueva.»; «Mi buzón» avisa
arriba del todo y el titular de un buzón activo (de un cliente activo y un
dominio con la propiedad comprobada) recibe un correo desde
`configuration@<dominio>` con las que debe sustituir, una sola vez. Las
`skyway:<servicio>` no entran en esos avisos: las renueva la integración que
las creó (sección 3.5). `invalidatedAt` aparece igual en
`GET /api/portal/app-passwords` y en el resumen del cliente (sección 2.2).

**Variables listas para copiar.** La respuesta del alta (en el panel y en
`POST /api/portal/app-passwords`) incluye `snippets`, bloques
`{ id, label, language, filename, content }` para conectar una aplicación por
SMTP, que el panel y «Mi buzón» muestran en pestañas con botón de copiar:

| `id` | Contenido |
|---|---|
| `env` | `SMTP_HOST` (servidor de correo), `SMTP_PORT=587`, `SMTP_SECURE=false` (STARTTLS), `SMTP_USER` y `SMTP_FROM` (la dirección del buzón) y `SMTP_PASS` (la contraseña). |
| `node` | Transporte de **nodemailer** que lee `SMTP_*` del entorno y un envío de prueba. |
| `laravel` | `.env` de Laravel (`MAIL_MAILER=smtp`, `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_ENCRYPTION=tls` para Laravel 10 o anterior y `MAIL_SCHEME=smtp` para Laravel 11 o posterior). |
| `django` | `settings.py` con `EmailBackend` SMTP que lee `SMTP_*` del entorno y la orden de prueba `sendtestemail`. |

Son los mismos nombres y el mismo puerto que Skyway inyecta en modo SMTP. Los
bloques se generan en `server/src/modules/connection.ts`, como el resto de
datos de conexión, y **no se pueden volver a generar**: la contraseña no se
guarda en claro.

### 2.7 Enlaces de configuración

| Método y ruta | Descripción |
|---|---|
| `POST /api/mailboxes/:id/setup-links` | `{ includePassword?, password?, ttlHours? (1–720, 72 por defecto) }` → `{ link: { id, url, expiresAt, hasPassword } }`. `url` = `<panel>/conectar/<token>`. |
| `GET /api/mailboxes/:id/setup-links` | Últimos 50: `{ links: [{ id, createdAt, expiresAt, lastOpenedAt, revokedAt, hasPassword, recoverable }] }`. |
| `GET /api/mailboxes/:id/setup-links/:linkId/url` | **Solo administración.** Vuelve a dar la URL de un enlace activo → `{ link: { id, url, expiresAt, hasPassword } }`. Caducado o revocado: `404 setup_link_invalid`; creado antes de la 1.3 (sin token guardado): `409 setup_link_not_recoverable`. Queda en la actividad como `mailbox.setup_link_viewed`. |
| `DELETE /api/mailboxes/:id/setup-links/:linkId` | Revoca el enlace y borra su contraseña → `{ ok }`. |
| `POST /api/mailboxes/:id/setup-reset` | Reinicia la configuración del buzón (ver abajo). `{ revokeAppPasswords? (true por defecto), includePassword? (true por defecto), ttlHours? (1–720, 72 por defecto) }` → `{ password, link: { id, url, expiresAt, hasPassword }, linksRemoved, appPasswordsRevoked, photoRemoved }`. |
| `POST /api/mailboxes/:id/setup-email` | Envía al titular su enlace de configuración por correo (ver abajo). `{ to (correo, ≤ 254), includePassword? (true por defecto), ttlHours? (1–720, 168 por defecto) }` → `{ sent: { to, at, status: 'sent' }, link: { expiresAt, hasPassword }, reused }`. **Nunca devuelve la URL ni el token.** |

- Con `includePassword: true` hay que indicar en `password` la contraseña
  recién generada (`400 password_required`). Se comprueba con el motor antes de
  guardarla, y debe ser la principal del buzón:
  - `400 password_mismatch`: no es la del buzón.
  - `400 app_password_not_allowed`: es una contraseña de aplicación.
  - `429 rate_limited`: ya se han indicado 5 contraseñas incorrectas para ese
    buzón en los últimos 15 minutos. El bloqueo alcanza también a la contraseña
    correcta, para que la ruta no sirva para probar contraseñas: espera 15
    minutos o crea el enlace sin contraseña.
  - `503 engine_unreachable`: el motor no ha respondido, así que no se puede
    comprobar. No se crea ningún enlace; reintenta o crea uno sin contraseña.
- El token del enlace tiene 256 bits. Se busca por su hash; además se guarda
  **cifrado** con la clave maestra para que la administración pueda volver a
  enviarlo, y ese cifrado se borra al caducar o revocar el enlace. La contraseña
  se guarda cifrada y se borra al caducar o revocar el enlace, cuando el
  titular pulsa «Ya lo he configurado» o cuando cambia la contraseña del
  buzón. Los enlaces caducados se eliminan 30 días después.
- Buzón o cliente suspendido: `400 mailbox_suspended`.

**Reiniciar la configuración** (`setup-reset`) deja el buzón como recién
creado para entregárselo al titular, normalmente después de haberlo probado:
genera una contraseña principal nueva, elimina todos los enlaces anteriores,
cierra las sesiones de «Mi buzón», borra los intentos fallidos registrados del
buzón, quita la foto (parte del onboarding del titular; el nombre visible se
conserva) y crea un enlace nuevo (con la contraseña cifrada si
`includePassword`).
Con `revokeAppPasswords` revoca en el motor las contraseñas de aplicación
activas y borra su historial; desmárcalo si alguna la usa una integración que
debe seguir enviando. El correo del buzón no se modifica. Primero se revocan
las contraseñas de aplicación y luego se cambia la principal: si el motor no
responde (`502`), no se ha borrado ningún enlace y el reinicio se puede
repetir. Queda en la actividad como `mailbox.setup_reset`, sin secretos. El
buzón vuelve a estar sin configurar (`configuredAt: null`) y se olvidan sus
correos de configuración (`setup.lastEmail: null`).

**Reiniciar la puesta en marcha del cliente** (`POST
/api/clients/:id/onboarding-reset`) hace lo mismo con **todos los buzones
activos** del cliente, de todos sus dominios, pero **sin crear enlaces**: la
entrega vuelve a empezar desde la puesta en marcha (el enlace de bienvenida a
la persona de contacto y, desde ella, el correo de configuración de cada
titular). Las contraseñas nuevas no se devuelven ni se guardan en ningún
enlace. `revokeAppPasswords` es `false` por defecto: en un cliente entero es
fácil que alguna contraseña de aplicación la use una integración que debe
seguir enviando. Solo la administración con sesión del panel, nunca con un
token de gestión: cambia de una vez las contraseñas de una empresa entera.

- `reset`: buzones reiniciados. `skipped`: buzones suspendidos, que se quedan
  como estaban (su titular no puede entrar y conservan su configuración al
  reactivarlos).
- `failed`: buzones en los que el motor ha fallado, con el mensaje del error;
  no detienen los demás y quedan como estaban, salvo las contraseñas de
  aplicación ya revocadas (mismo orden que en `setup-reset`). Repetir la
  petición los reintenta.
- Queda en la actividad del cliente una sola anotación,
  `client.onboarding_reset`, con `{ clientId, reset, skipped, failed (número),
  revokeAppPasswords }`, sin contraseñas ni enlaces (no una por buzón).

**Correo de configuración** (`setup-email`): la puesta en marcha del cliente
envía a cada titular, a la dirección que elija quien gestiona (su correo
personal, el de otro trabajo…), un correo con su enlace de configuración.

- Sale de **`configuration@<dominio del buzón>`** con el nombre «Configure su
  correo», el asunto `Configura tu correo <buzón>` y, como `Reply-To`, el
  correo del usuario del panel que lo envía. El texto (en texto y HTML, de
  usted) saluda por el nombre visible, explica qué hacer, lleva un botón
  «Configurar mi correo» con la URL debajo, dice hasta cuándo vale el enlace
  (y, si lleva la contraseña, que no se reenvíe) y lo firma «Se lo envía
  <cliente>» (nunca el nombre de una persona). No menciona la plataforma
  (marca blanca).
- `configuration@` es una cuenta oculta del motor por dominio, que se crea en
  el primer envío: no es un buzón del cliente (no sale en ningún listado ni
  cuenta para el plan) y su contraseña no se devuelve nunca. Por eso nadie
  puede crear un buzón ni un alias `configuration` (`400 reserved_address`).
  Se borra con el dominio.
- **Enlace**: se reutiliza el más reciente que no esté revocado, venza dentro
  de más de 24 horas, se pueda volver a enviar y lleve la contraseña (con
  `includePassword`) o no la lleve (sin él; nunca se envía la contraseña si se
  ha pedido sin ella). Si no hay ninguno, se crea uno con `ttlHours`; con
  `includePassword` eso **genera una contraseña principal nueva** (como el
  reinicio: los dispositivos que usaban la anterior dejan de entrar, las
  contraseñas de aplicación siguen valiendo, se cierran las sesiones de «Mi
  buzón» y el buzón vuelve a estar sin configurar). `reused` dice si se
  reutilizó.
- Límites por hora: 5 por buzón y 50 por cliente, contando también los
  fallidos (`429 too_many_setup_emails`).
- Errores: `400 setup_email_same_mailbox` (la dirección es la del propio
  buzón, que aún no está configurado en ningún sitio), `403 client_suspended`
  (cliente suspendido), `400 mailbox_suspended`, `409
  domain_ownership_pending`, `409 configuration_sender_taken` (ya hay un buzón
  o alias `configuration@` en el dominio, de antes de reservarla: copia el
  enlace y envíalo tú), `503 engine_not_configured` y `502 setup_email_failed`
  (el SMTP del motor lo ha rechazado; el mensaje incluye la causa). Si falla
  el SMTP, el envío queda anotado como fallido y reintentar reutiliza el mismo
  enlace. Ningún error previo al envío cambia la contraseña.
- En modo demostración no se abre ninguna conexión SMTP: el envío se da por
  hecho.
- Queda en la actividad como `mailbox.setup_email_sent` o
  `mailbox.setup_email_failed` con `{ mailboxId, email, to, linkId, reused,
  hasPassword }`, nunca con la URL, el token ni la contraseña.

### 2.8 Actividad

`GET /api/audit?clientId=&limit=&before=` → `{ entries, nextBefore }`.
`limit` de 1 a 500 (100 por defecto); para la página siguiente, pasa
`before=<nextBefore>`. Cada anotación es `{ id, userId, clientId, clientName,
action, label, detail, ip, createdAt, actor: { name, email, role } | null }`.
`label` es el nombre legible de la acción en español (`core/acciones.ts`, la
única tabla); `null` si la anotó otra versión de Mailway, y no existe en las
anteriores a este cambio: quien lo lea conserva una alternativa.

Un usuario de cliente solo ve su cliente. De las acciones de la administración
(también las hechas con un token) no ve el correo ni la **IP** de quien
administra: `actor.email` llega `null` e `ip` llega vacía. Tampoco ve la IP de
una acción de un usuario que ya no existe, porque podía ser de la
administración. Sí ve la de las acciones de sus propios usuarios y de los
titulares de sus buzones. La administración lo ve todo.

### 2.9 Otras rutas

Envíos de la API y de los formularios (`GET /api/messages`; cada uno lleva
`source`, `api` o `form`, y los de un formulario que sigue existiendo,
`formId`), formularios (sección 9), marca blanca (sección 7), Cloudflare
(sección 4), alertas (`GET /api/alerts`, `POST /api/alerts/:id/dismiss`),
canales de aviso (`GET|PUT /api/notify/channels`, `POST /api/notify/test`),
entregabilidad (`GET /api/deliverability/server`), resúmenes
(`GET /api/dashboard/admin`, `GET /api/dashboard/client`) y ajustes y motor
(`/api/settings`, `/api/engine/*`, solo administración).

**Modo demostración.** Con `MAILWAY_DEMO=1` (solo con la variable de
entorno, no con el motor «demo» elegido en el asistente),
`POST /api/demo/domains/:id/ownership` da por comprobada la propiedad de un
dominio sin consultar el DNS, para poder recorrer buzones, alias y el portal;
exige acceso al cliente del dominio y queda en la Actividad
(`domain.ownership_simulated`). Fuera de la demostración responde
`404 demo_only`. Al arrancar el panel sin `MAILWAY_DEMO`, la propiedad
simulada vuelve a quedar pendiente. `GET /api/setup/status` incluye
`demoMode` para cualquier usuario con sesión.

**Cambio del nombre del servidor de correo.**
`GET /api/settings/mail-hostname/impact?nombre=` (administración) devuelve lo
que arrastra cambiarlo, y el panel lo muestra antes de guardarlo en Ajustes y
antes de «Aplicar ajustes recomendados» cuando el motor se anuncia con otro
nombre: `actual` (el nombre con el que se anuncia el motor; si es interno,
como el identificador del contenedor antes de aplicarle uno, el de Ajustes), `nuevo`,
`dominios: { total, conMxAlActual }`, `registroA: { ips, ip, apuntaAqui }`,
`ptr: { ip, nombres, coincide }`, `certificado: { cubre, detalle }` (el
certificado que presenta el motor para ese nombre) y `comando` (la orden del
instalador, con `MAILWAY_DOMINIO` si cambia el dominio base:
`cambiaDominioBase`). El dominio base es el del nombre del que lo deduce el
instalador (`MAILWAY_MAIL_HOSTNAME` del entorno del panel, que es el
`MAIL_HOSTNAME` de `deploy/.env`) o, sin él, el de `actual`; con un nombre
interno no se conoce y `cambiaDominioBase` es `false`. Guardar el nombre cambia al momento los datos de
conexión de los titulares; aplicarlo en el motor hace que todos los dominios
exijan el MX hacia el nombre nuevo. El aviso `engine_hostname` dice cuántos
dominios pasarán a pendientes.

**Nombre del servidor de correo.** `mailHostname` (`PUT /api/settings/instance`
y `POST /api/setup/instance`) debe ser un nombre completo: al menos dos
etiquetas y una última etiqueta no numérica (una IP no vale; los dominios de
primer nivel `xn--` sí). Si no: `400 validation`. Con Stalwart no se puede
dejar vacío salvo que el entorno lo defina (`MAILWAY_MAIL_HOSTNAME`): sin él,
los datos de conexión de los buzones saldrían sin servidor
(`400 mail_hostname_required`). Lo guardado en Ajustes manda:
el entorno solo da el valor inicial.

**Nombre en ejecución del motor.** `GET /api/engine/status` devuelve en
`hostname` el `server.hostname` guardado en el motor (`configured`), el de
Ajustes (`expected`), si coinciden (`ok`) y, además, el nombre con el que el
motor genera de verdad los registros de los dominios (`running`, el destino de
su MX; Stalwart solo lo cambia al recargar o reiniciar), si coincide con el de
Ajustes (`runningOk`, `null` si no se pudo comparar) y, si no se pudo leer, el
motivo (`runningError`). `POST /api/engine/recommended` devuelve también
`running` tras recargar: si sigue siendo otro, lo fija la configuración local
del motor. El vigilante compara ese nombre cada 10 minutos y, si difiere, abre
un aviso (`engine_hostname`) que se cierra solo al coincidir; no reinicia el
estado DNS de los dominios, que se vuelven a medir con su frecuencia habitual.
Ni la puesta en marcha ni Ajustes se bloquean por ello.

**Versión del motor.** `GET /api/engine/status` incluye además `api` (la de
la sección 2.2; `null` si el motor no respondió), `extraChecks`
(`[{ key, label, ok }]`, comprobaciones propias de la versión; con Stalwart
0.16: `submission587`, `maxAppPasswords`, `selfServiceBlocked`,
`defaultDomain`, `logToStdout`, `authBanExpiry` (los bloqueos
automáticos de direcciones IP caducan) y, solo mientras algún cliente usa el correo web
nuevo o el CORS del motor sigue abierto, `permissiveCors` (sección 7.4);
`extra` las da como mapa `{ key: ok }`; una clave ausente es una comprobación
que no aplica),
`restartRequired` (cambios guardados en el motor que solo se aplican al
reiniciar su contenedor, como abrir el puerto 587 en 0.16; se guardan en la
base de datos del panel, así que el aviso sigue tras reiniciar el panel o
tras `provisionar`, y desaparece solo cuando el motor ha arrancado de nuevo), `acmeSupported`
(`false` con 0.16: el certificado lo obtiene Traefik y el extractor lo lleva
al motor) y `maintenance: { active, until }` (sección 2.10).
`POST /api/engine/recommended` devuelve también `restartRequired`; no es un
error: tras reiniciar el motor, volver a aplicarlos lo deja vacío. Con 0.16 los
ajustes recomendados suben además a 100 el máximo de contraseñas de aplicación
por buzón del motor (5 por defecto), que cubre las 25 de dispositivos, las
credenciales SMTP de las claves de API y las de los formularios, y quitan a
los usuarios del motor el autoservicio de contraseñas, contraseñas de
aplicación y claves de API. También fijan en una hora la duración de
los cuatro bloqueos automáticos de direcciones IP (`authBanPeriod`,
`abuseBanPeriod`, `loiterBanPeriod` y `scanBanPeriod` de `x:Security`; de serie,
para siempre), que el vigilante revisa además cada hora, y abren el CORS del motor
(`Http.usePermissiveCors`) solo mientras algún cliente usa Bulwark:
el navegador habla JMAP con el motor desde el webmail del cliente (sección
7.4). Con Stalwart 0.15 nada de esto aplica. Con 0.16 aplicarlos tarda 15 segundos o más (el
motor recarga su configuración y repite sus comprobaciones), hasta minuto y
medio: no pongas a esta ruta, ni a `POST /api/setup/engine` y
`POST /api/setup/instance`, que también los aplican, un tiempo de espera más
corto. `POST /api/engine/acme` responde `409 engine_unsupported` con 0.16.
`POST /api/settings/engine/test` y `GET /api/dashboard/admin` (`engine.api`
y `engine.serie`; en `GET /api/engine/status`, `api`, `serie` y `engineName`)
indican también la versión detectada; con 0.16, la antigüedad del mensaje más
antiguo de la cola (`queue.oldestSeconds`) es aproximada, porque el motor solo
ordena la cola por el próximo reintento.

**Entregabilidad del servidor.** `GET /api/deliverability/server` incluye
`hostnameIpv6` (AAAA del nombre del servidor; `null` si no se pudo consultar,
vacío si solo tiene IPv4) e `ipv6Ok`: `false` si alguna IPv6 tiene un inverso
(PTR) que no apunta al servidor, en cuyo caso el plan de acción recomienda
eliminar el AAAA si no es de este servidor o el servidor no tiene IPv6, o
configurar su PTR si lo es.

**Webmail.** El vigilante solo da por disponible el webmail con una respuesta
HTTP 2xx o 3xx; un 404, un 403 o un 5xx abren el aviso `webmail_down`.

**Límite de envío por buzón.** El motor admite a cada buzón autenticado (SMTP
465/587, Roundcube y, por JMAP, Bulwark) los destinatarios al día de su plan
(`smtpDailyLimit`) más el cupo diario de la API del plan, porque `/v1/send`
se autentica como el buzón; al superarlo responde `452 4.4.5 Rate limit
exceeded` hasta la medianoche UTC. El panel lo lleva al motor solo, en segundo
plano, tras cambiar un plan, el plan de un cliente o un dominio, y el
vigilante lo repite si no llegó. `GET /api/engine/send-limits` devuelve
`{ configured, upToDate, checkedAt, defaultDaily, domains, limits, errors,
warnings }` (`upToDate`: lo último aplicado en el motor es lo que piden hoy
los planes; `defaultDaily`: el tope de un dominio que el panel no conoce;
`limits`: los topes distintos en uso) y `POST /api/engine/send-limits` lo
aplica ya: `{ applied, changed, errors, warnings }` (`503 engine_maintenance`
durante el mantenimiento del motor). Si el motor lo rechaza se abre el aviso
`engine_send_limit`. Detalle en
[SEGURIDAD.md](SEGURIDAD.md#límite-de-envío-por-buzón).

**Puerto 25 y cola de salida.** Entregabilidad mide el puerto 25 de salida
(conexión TCP a los servidores de entrada de Gmail y Outlook; basta con que
uno acepte) en lugar de recomendarlo siempre: si está bloqueado, la
recomendación es crítica y resta 30 puntos; si no se pudo medir (sin DNS), es
informativa; si está abierto, no aparece. Solo se mide con Stalwart: con el
motor de demostración no hay recomendación del puerto 25. Una resolución DNS
que no termina dentro del tiempo límite cuenta como «no se pudo medir», no
como puerto bloqueado. El vigilante lo mide a diario (cada hora mientras está
bloqueado) y abre `smtp_port_blocked`. La cola tiene dos avisos con claves
distintas, para que uno abierto no oculte el otro: `queue_backed_up` con 50
mensajes pendientes o más (dice si el puerto 25 está bloqueado) y
`queue_stale` con un mensaje retenido más de una hora, que solo se abre si el
puerto 25 no está comprobado como abierto (con el puerto abierto, un mensaje
diferido es un destino que aplaza los envíos) ni hay ya aviso por volumen, y
se cierra al vaciarse la cola o al responder el puerto.

**IP pública.** El vigilante compara a diario la IP con la que el servidor
sale a Internet con la de Ajustes. Si difieren y el nombre del servidor de
correo ya no resuelve a la guardada (una mudanza), abre
`public_ip_mismatch`; con varias IP y el nombre aún en la guardada, no avisa,
y si el nombre vuelve a la guardada, lo cierra. `GET /api/settings/public-ip`
(administración) aplica la misma regla sin tocar los avisos y devuelve
`{ detectada, guardada, mailHostname, registroA, proponer }`: Ajustes →
Identidad del servidor solo muestra «Usar esta IP» con `proponer`. Guardar
una IP distinta en `PUT /api/settings/instance` cierra el aviso al momento y
vuelve a medir en segundo plano.

**Motor de correo.** Conectarlo, cambiarlo o probarlo (`POST /api/setup/engine`,
`PUT /api/settings/engine`, `POST /api/settings/engine/test`) exige la **sesión
del panel** de un administrador: con un token, aunque sea de administración,
responde `403 session_required`. Si no, un token filtrado podría hacer que el
panel enviase la contraseña guardada del motor, o las credenciales SMTP de las
claves de API, a otro servidor. Por la misma razón, si cambian la URL, el
usuario o el servidor SMTP hay que escribir de nuevo la contraseña del
administrador del motor (`400 engine_password_required`); si el destino no
cambia, se reutiliza la guardada. La URL debe empezar por `http://` o
`https://` y no puede incluir usuario ni contraseña. Un motor que no responde
da `400 engine_test_failed`.

**Estado de la puesta en marcha.** `GET /api/setup/status` no exige
autenticación (lo usan la pantalla de inicio de sesión y el asistente). Con la
puesta en marcha terminada, quien no es administrador recibe solo
`{ setupComplete, hasAdmin, requiresSetupToken, instance: { brandName } }`. La
administración, y cualquiera mientras la puesta en marcha no ha terminado,
recibe además `engineConfigured`, `demoMode`, `engineFromEnv`, `engineDefaults`
(URL, usuario y servidor SMTP del motor del entorno, y `hasPassword`; nunca la
contraseña) e `instance` completa (nombre y IP pública del servidor, URL del
panel y del webmail).

### 2.10 Actualización del motor (Stalwart 0.15 → 0.16)

El cambio de versión se hace con el panel en marcha, desde la terminal del
servidor, con la orden `motor` del contenedor del panel (la ejecuta el
instalador):

```bash
docker exec -u node <panel> node server/dist/tools/motor.js <orden> [opciones]
```

Imprime **una sola línea JSON** por la salida estándar (el texto para
personas va a la salida de errores; nunca imprime secretos). Código de salida:
`0` si todo ha ido bien, `1` si hay un problema (la línea lleva `ok: false` y
`error`) y `2` si la orden no es válida (`{ ok: false, error }`).

| Orden | Respuesta |
|---|---|
| `estado` | `{ ok, api, mantenimiento: { activo, hasta }, buzones: { total, conHash, sinHash }, contrasenasAplicacion: { porApi: { rest015?, jmap016?, demo? }, invalidadas }, credencialesInternas: { porApi, invalidadas } }`. `api` es `null` (y `ok: false`) si el motor no responde. |
| `capturar` | `{ ok, capturados, yaEstaban, fallidos: [direcciones] }`. Copia en el panel el hash de la contraseña de **todos** los buzones (sección 3.4 de [SEGURIDAD.md](SEGURIDAD.md)). Código 1 si falla alguno o si el motor no es Stalwart 0.15. |
| `mantenimiento on [--minutos N]` | `{ ok, activo, hasta }`. Activa el modo mantenimiento durante `N` minutos (de 1 a 1440; 120 por defecto); repetirla fija el plazo de nuevo desde ese momento. |
| `mantenimiento off` | `{ ok, activo, hasta }`. |
| `provisionar` | `{ ok, api, aplicados: [textos], avisos: [textos], restartRequired: [textos], errores: [textos], suspensiones: { reaplicadas, fallidas: [direcciones] }, faltan: { dominios, buzones, alias } }`. Aplica los ajustes recomendados (con 0.16 tarda 15 segundos o más), vuelve a suspender en el motor los buzones suspendidos (la migración los deja activos) y comprueba que el motor tiene todos los dominios, buzones y alias del panel. Código 1 ante cualquier error o si falta algo. `restartRequired` no vacío **no** es un error: se reinicia el motor y se repite la orden, que entonces lo devuelve vacío. |
| `tras-migrar` | `{ ok, api, credencialesInternas: { renovadas, fallidas: [textos] }, contrasenasInvalidadas, contrasenasRecuperadas, avisados, avisosFallidos: [direcciones], sinCopia }`. Renueva en el motor nuevo las credenciales SMTP internas de las claves de API y de los formularios, marca como invalidadas las contraseñas de aplicación creadas con el motor anterior (sección 2.6), recupera las de este motor que se invalidaron al migrar y que el motor aún tiene (tras `mailway revertir-motor`, `contrasenasRecuperadas`), avisa a la administración y a los titulares, y cuenta los buzones sin copia del hash (`sinCopia`: sus titulares no podrán entrar en «Mi buzón» hasta que se restablezca su contraseña). Idempotente: repetirla solo reintenta lo que falló. Código 1 si el motor no responde o falla alguna credencial interna (un aviso que no se ha podido enviar no lo es: queda en `avisosFallidos` y se reintenta al repetirla). |

`capturar`, `provisionar` y `tras-migrar` funcionan con el modo mantenimiento
activo: son la propia migración. Las fechas (`hasta`) van en milisegundos desde
1970.

**Modo mantenimiento.** Mientras está activo, la API responde
`503 engine_maintenance` a lo que cambiaría algo en el motor (sección 2.1) y
el vigilante deja en pausa lo que depende del motor (si responde, su cola, el
webmail, el certificado, el nombre en ejecución y el DNS de los dominios), así
que no avisa de una caída que es la propia actualización. Caduca solo (como
mucho, a las 24 horas), para que un instalador interrumpido no deje el panel
bloqueado. Solo se activa desde la terminal del servidor: ninguna ruta HTTP lo
hace, así que un token de gestión no puede bloquear el panel. Ajustes →
Servidor de correo lo muestra mientras dura.

**Qué cambia para quien integra.** `engine.api` pasa de `rest015` a
`jmap016`. Las claves de API (`mw_…`) y los formularios siguen funcionando: el
panel renueva sus credenciales internas. Las contraseñas de aplicación
anteriores dejan de funcionar y llevan `invalidatedAt`; las de los servicios
conectados con una integración hay que volver a crearlas (sección 3.5).

---

## 3. Skyway

Con Skyway 0.34 o posterior, el correo de cada proyecto se crea y se gestiona
desde el propio proyecto. Skyway usa la API de la sección 2 con un token de
administración y **aísla los proyectos por su cuenta**: antes de actuar sobre
un dominio o un buzón comprueba, con el resumen del cliente vinculado, que es
de ese proyecto (si no, responde 404 sin llegar a Mailway).

### 3.1 Conectar (una vez)

Si Mailway se instala con `deploy/instalar.sh` en el mismo servidor que
Skyway, el instalador hace esta conexión solo al terminar (emparejado:
[DESPLIEGUE-SKYWAY.md, sección 2.6](DESPLIEGUE-SKYWAY.md#26-emparejado-con-skyway)),
con un token de gestión de administración llamado «Skyway»; se repite con
`sudo bash deploy/instalar.sh --emparejar`. A mano:

1. En Mailway: **Conexiones → Tokens de gestión → Crear token** con la cuenta
   de administración (p. ej. «Skyway», sin caducidad).
2. En Skyway: **Ajustes → Correo (Mailway)**. Selecciona el servicio de Skyway
   que ejecuta el panel de Mailway (Skyway le habla por la red interna,
   `http://skyway-<proyecto>-<servicio>:4100`) o escribe su URL pública;
   pega el token (debe empezar por `mwt_`) y pulsa **Probar conexión**. Skyway
   muestra la versión, la marca y el servidor de correo, y avisa si el token no
   es de administración. Guarda.
3. Para los usuarios de Skyway que no son administradores, el plan de su
   cuenta debe incluir el módulo **Correo** (`mail`). Los planes anteriores a
   la 0.34 no lo incluyen.

### 3.2 Usar desde un proyecto

El botón **Correo** de la cabecera del proyecto abre el correo del proyecto:

- **Activar correo**: los clientes de Mailway son los **clientes de
  Skyway** (sus espacios de trabajo), con el mismo nombre. El primer proyecto
  de un cliente que activa el correo crea su cliente en Mailway
  (`POST /api/integrations/clients/ensure` con
  `externalRef = skyway:workspace:<id del espacio de trabajo>` y su nombre),
  y los demás proyectos de ese cliente que lo activan comparten ese mismo
  cliente: dominios, buzones y plan. Los proyectos que no lo activan (los
  bots, por ejemplo) no crean nada. Un proyecto sin espacio de trabajo usa
  `skyway:project:<id del proyecto>`, como antes. Repetirlo nunca duplica
  clientes.
  - *vincular uno existente* (solo la administración de Skyway):
    `PUT /api/integrations/clients/:id/link` con la referencia del cliente de
    Skyway.
  - **Nombre sincronizado**: al renombrar un cliente en Skyway, Skyway
    renombra su cliente de Mailway (`PATCH /api/clients/:id`), y lo corrige
    también al abrir el correo de cualquiera de sus proyectos si no coincide.
  - Los vínculos de antes (`skyway:project:<id>`) pasan solos al cliente de
    Skyway la primera vez, sin perder nada. Si dos proyectos de un mismo
    cliente tenían cada uno su cliente en Mailway, no se fusionan: el segundo
    sigue con el suyo y el panel lo indica.
- **Dominios**: añadir, ver los registros (incluido el TXT de verificación de
  la propiedad), **Configurar en Cloudflare** (vista previa de cambios y
  conflictos antes de aplicar) y verificar. Hasta que la propiedad esté
  comprobada (sección 2.4), crear buzones o alias responde
  `409 domain_ownership_pending` y Skyway muestra el TXT que falta.
- **Buzones**: crear (la contraseña se muestra una vez), generar el enlace de
  configuración para el titular, restablecer la contraseña y eliminar.
- **Conectar a un servicio**: elige un servicio del proyecto (no de base de
  datos) y un buzón.
  - *SMTP*: crea una contraseña de aplicación `skyway:<servicio>` (en un
    proyecto de una cuenta, `skyway:<proyecto>/<servicio>`) y añade
    `SMTP_HOST` (`mail.<dominio>`), `SMTP_PORT=587`, `SMTP_SECURE=false`
    (STARTTLS), `SMTP_USER` (el usuario del motor del buzón), `SMTP_FROM` (la
    dirección del buzón) y `SMTP_PASS`. La contraseña de aplicación también
    permite leer el buzón por IMAP.
  - *API*: crea una clave de envío («Skyway · <servicio>»; en un proyecto de
    una cuenta, «Skyway · <proyecto>/<servicio>») y añade
    `MAILWAY_API_URL` (la URL base pública del panel: el envío es
    `POST {MAILWAY_API_URL}/v1/send`), `MAILWAY_API_KEY` y `MAIL_FROM`. Es el
    modo recomendado para bots y workers: la clave solo envía desde ese buzón
    y no da acceso a su contenido ([API.md](API.md#4-bots-y-workers)).
  - Las variables se fusionan con las existentes y sus valores nunca se
    muestran ni se anotan. Opcionalmente vuelve a desplegar el servicio.
  - Conectar de nuevo **revoca la credencial anterior** de Skyway de ese
    servicio en ese modo y crea otra: hasta que el servicio se vuelve a
    desplegar con la nueva, no puede enviar (Skyway propone volver a
    desplegarlo en ese caso).
  - Si el motor de correo se actualiza, las contraseñas `skyway:<servicio>`
    dejan de funcionar y hay que volver a conectar esos servicios
    (sección 3.5).
- **Webmail propio**: los webmail de marca del cliente (`webmail.<dominio>`)
  con su estado y el interruptor del webmail automático
  (`PUT /api/clients/:id/webmail-automatico`, sección 7.1). Es del cliente:
  vale para todos sus proyectos.
- **Enviar configuración inicial**: crea el enlace de bienvenida del cliente
  (`POST /api/clients/:id/invites`, sección 2.1) para que su contacto cree su
  acceso y, en la puesta en marcha, los buzones que quiera; lo muestra para
  copiarlo o enviarlo por correo, y lista los enlaces recientes para volver a
  verlos o revocarlos. Solo aparece con un Mailway que declara
  `features.invites`. Con la cuenta Nubimio obligatoria
  (`features.cuentaNubimioObligatoria`, sección 2.2) el enlace no hace falta
  y pedirlo responde `409 nubimio_account_required`: el contacto abre su
  panel con la cuenta y encuentra la misma puesta en marcha.
- **Desactivar el correo**: quita el vínculo de ese proyecto (los datos se
  conservan). Con un cliente de Skyway, su cliente de Mailway sigue vinculado
  a él, para que al reactivarlo aparezca todo como estaba; solo al borrar el
  cliente en Skyway se quita su referencia. Un proyecto sin espacio de trabajo
  quita la suya, como antes, de forma condicional
  (`DELETE …/link?externalRef=skyway:project:<id>`, sección 2.2): si el
  cliente ya está vinculado a otra referencia, Mailway responde
  `409 external_ref_mismatch` y no lo toca. Borrar el proyecto también la
  quita.

Con un usuario de Skyway que no es administrador, Skyway solo usa las cuentas
de Cloudflare **del propio cliente** (parámetro `soloCliente=1`, sección 4.3).

### 3.3 Rutas automáticas en Traefik

El Traefik de Skyway consulta `GET http://skyway:4000/api/traefik/mailway`
cada 15 segundos. Skyway obtiene las rutas de Mailway
(`/api/traefik/config`, con el token de Traefik que le da
`/api/integrations/info`), las **filtra** (solo reglas `Host()` hacia
contenedores de Mailway, nunca un dominio que ya sirve Skyway, solo
redirecciones a HTTPS y el emisor `le`) y, si Mailway no responde, sirve la
última configuración válida. No hace falta ningún
`docker-compose.override.yml`.

Sin Skyway, o con una versión anterior, el bloque manual está en **Ajustes →
Rutas de Traefik** (sección 7.3).

### 3.4 Variables que Mailway aprovecha de Skyway

Cuando el panel se despliega con Skyway, Mailway deduce el nombre de su
contenedor (`skyway-<SKYWAY_PROJECT>-<SKYWAY_SERVICE>`, para las rutas de
Traefik) y su URL pública (`PUBLIC_URL`, si no se define `MAILWAY_PANEL_URL`).

### 3.5 Tras actualizar el motor de correo

Al pasar de Stalwart 0.15 a 0.16 (sección 2.10), las contraseñas de aplicación
anteriores dejan de funcionar, también las `skyway:<servicio>` que Skyway
inyecta en los servicios conectados en modo SMTP (`SMTP_PASS`). Mailway no
puede renovarlas por su cuenta (no sabe dónde se usan), así que quien las creó
debe volver a conectar esos servicios. Un Mailway que lo admite declara
`features.appPasswordInvalidation: true` en `GET /api/integrations/info`.

**Cómo detectarlo.**

- `engine.api` de `GET /api/integrations/info` cambia (de `rest015` a
  `jmap016`). Compara solo valores no nulos: `null` significa que el motor no
  ha respondido a tiempo (por ejemplo, mientras se reinicia), no un cambio.
- En el resumen del cliente (`GET /api/integrations/clients/:id/summary`) o
  en `GET /api/mailboxes/:id/app-passwords`, una contraseña con
  `invalidatedAt` distinto de `null` y `revokedAt: null` es una que dejó de
  funcionar. Esta comprobación basta por sí sola: el cambio de `engine.api`
  solo indica cuándo conviene hacerla.

**Qué hacer con cada `skyway:<servicio>` invalidada**, en este orden:

1. Crear otra con el mismo nombre en el mismo buzón
   (`POST /api/mailboxes/:id/app-passwords`). La invalidada no cuenta para el
   máximo de 25, así que no lo impide.
2. Sustituir `SMTP_PASS` en el servicio por la contraseña nueva (`password`
   de la respuesta, que solo aparece ahí) y, si procede, volver a
   desplegarlo.
3. Revocar la invalidada (`DELETE /api/mailboxes/:id/app-passwords/:appId`).
   No llama al motor y es idempotente: si se repite tras un fallo, responde
   `{ ok }` igual.

Revocarla al final hace que, si algo falla a mitad, la invalidada siga
indicando qué servicio falta por reconectar; al repetirlo, revoca también la
contraseña nueva que no llegó a usarse. Durante la actualización, el alta
puede responder
`503 engine_maintenance`: hay que reintentarla más tarde, no darla por
fallida. Los servicios conectados en modo *API* (`MAILWAY_API_KEY`) no
necesitan nada: las claves de API siguen funcionando.

### 3.6 Gestión desde Skyway y el Área de clientes de Nubimio

El Área de clientes de Nubimio no habla con Mailway: se lo pide a Skyway, y
Skyway llama a Mailway con su token de gestión de administración, sin sesión
del panel. Estas cuatro operaciones funcionan con ese token tal como están
(lo comprueba `server/test/gestion-skyway.test.ts`), así que no hay una marca
nueva en `features`. Antes de cada una, Skyway comprueba que el cliente, el
buzón o el dominio son del proyecto (sección 3): Mailway no lo sabe, porque el
token de administración lo puede todo.

| Qué | Petición | Respuesta y notas |
|---|---|---|
| Cambiar el plan de un cliente | `PATCH /api/clients/:id` `{ "planId": "plan_…" }` | `{ client, suspension }`. `409 plan_below_usage` si el cliente usa más de lo que da el plan nuevo. Ajusta el límite de envío de sus buzones en segundo plano. Actividad: `client.updated` con `planFrom` y `planTo`. |
| Suspender o reactivar un buzón | `PATCH /api/mailboxes/:id` `{ "status": "suspended" }` o `{ "status": "active" }` | `{ mailbox }`. Suspendido, no accede pero sigue recibiendo correo. Reactivar el buzón de un cliente suspendido da `409 client_suspended`. Durante el mantenimiento del motor, `503 engine_maintenance` (reintentar más tarde). Actividad: `mailbox.updated`. |
| Leer la actividad de un cliente | `GET /api/audit?clientId=…&limit=…&before=…` | `{ entries, nextBefore }` (sección 2.8). Con el token de administración llega todo, también el correo y la IP de quien administra: Skyway decide qué enseña al cliente. |
| Crear una clave de envío | `POST /api/apikeys` `{ "clientId", "name", "senderMailboxId", "dailyLimit"? }` | `{ key, info, snippets }`. `key` (`mw_…`) solo aparece en esta respuesta. El buzón remitente tiene que ser de ese cliente (`400` si no) y estar activo (`400 sender_suspended`). `dailyLimit` solo puede acotar el del plan. Actividad: `apikey.created`. |

Las cuatro quedan en la actividad del cliente, con la cuenta de
administración dueña del token como autor y `detail.via: "token:<nombre>"`
(por ejemplo, `token:Skyway`), así que lo hecho desde el Área de clientes
también aparece en la «Actividad» del panel del cliente.

**Buzones contratados.** Cuando los buzones se cobran por unidades, el límite
de un cliente es el número que paga, no el máximo de su plan. Lo calcula Skyway
con las cuotas del cliente y Mailway lo guarda y lo aplica:
`PATCH /api/clients/:id` `{ "buzonesContratados": 3 }` (entero de 0 a 100000;
`null`, el valor inicial, deja solo el máximo del plan).

- Con `features.buzonesContratadosEnAlta: true` se puede enviar este mismo campo
  en `POST /api/integrations/clients/ensure`: la capacidad inicial y el plan se
  guardan juntos al crear. Si el cliente ya existe, el alta lo devuelve sin
  modificar ningún dato, aunque se envíe otra cantidad; un cambio posterior se
  realiza con `PATCH`. Omitir el campo conserva la compatibilidad con
  integraciones anteriores.
- Es el número completo, no una suma: repetir la petición no cambia nada.
- Se aplica el menor de los dos, el del plan y el contratado, en todas las
  altas de buzones (el panel del cliente, la API y las altas masivas) y en
  `plan.maxMailboxes` de las respuestas de cada cliente. `GET /api/plans` da
  siempre el del plan.
- Con menos buzones contratados que creados, ninguno se elimina, se suspende ni
  deja de funcionar: solo se impide crear otro (`400 plan_limit_reached`).
- Cambiar de plan compara el uso con el plan nuevo (`409 plan_below_usage`), no
  con los buzones contratados.
- Una excepción se hace en Skyway, con una cuota a 0 €: un cambio hecho aquí se
  pierde la próxima vez que Skyway envíe el número.
- Actividad: `client.contracted_mailboxes`, con `contratados` o, al volver al
  del plan, `limite`.

**Cerrar la recepción de correo.** Un cliente suspendido no accede a sus
buzones, pero el correo le sigue llegando. `PATCH /api/clients/:id`
`{ "receptionClosed": true }` es el paso siguiente, para un contrato terminado:
desde ese momento, el motor rechaza cada mensaje dirigido a sus dominios
(`550 5.2.1`) y quien escribe recibe el error de su propio proveedor. No se
elimina nada: los mensajes ya recibidos siguen en el buzón.

- Solo con el cliente suspendido (`409 client_active`); las dos cosas pueden ir
  en la misma petición. Con `suspended: false`, la recepción se abre a la vez.
  Con `receptionClosed: false` se abre y el cliente sigue suspendido.
- La respuesta trae `client.receptionClosedAt` (cuándo se cerró; `null`, recibe
  correo) y `reception: { applied, error }`. Con `applied: false` el cambio
  está guardado, pero el motor no lo tiene todavía: se reintenta
  automáticamente cada 10 minutos, con un aviso en Alertas, y repetir la petición también lo reintenta.
- Si el MX de un dominio ya apunta a otro proveedor, lo que se envía desde este
  servidor a ese dominio sale hacia allí (con Stalwart 0.15 y 1.x).
- No cuenta como destinatario fallido: Stalwart no bloquea la IP de quien
  escribe (el porqué, en `server/src/engine/recepcioncerrada.ts`).
- Actividad: `client.reception_closed` y `client.reception_opened`.

---

## 4. Cloudflare

Si el DNS de un dominio está en Cloudflare, Mailway crea los registros por ti.

### 4.1 Conectar una cuenta

**Conexiones → Cloudflare → Conectar cuenta.** El botón abre Cloudflare con un
token ya preparado con los permisos mínimos: *Zona → Zona → Leer* y *Zona →
DNS → Editar*. Limítalo a las zonas que quieras, créalo y pégalo.

- La administración puede conectar una cuenta para **toda la instancia** o
  para un cliente. Cada cliente puede conectar la suya.
- Se admiten tokens de usuario y de cuenta (`cfat_…`). Se **rechaza la clave
  global** de la API (`400 cloudflare_global_key`): da acceso a toda la
  cuenta.
- El token se verifica al conectarlo y debe ver al menos una zona
  (`400 cloudflare_no_zones`). Se guarda cifrado y no se vuelve a mostrar.

| Método y ruta | Descripción |
|---|---|
| `GET /api/cloudflare/accounts` | Cuentas visibles: `{ accounts: [{ id, clientId, label, tokenHint, createdAt, lastVerifiedAt, lastError, zones?, zonesTotal? }] }`. Administración: `?clientId=<id>` o `?clientId=instancia`. `?refresh=1` vuelve a leer las zonas. Con `?soloCliente=1`, solo las del `?clientId` indicado (sin él, ninguna). |
| `POST /api/cloudflare/accounts` | `{ token, label?, clientId? }` (`clientId` null o ausente = instancia; solo administración) → `{ account }`. Mismo token en el mismo ámbito: `409 cloudflare_duplicate`. Con `?soloCliente=1` hay que indicar el cliente: sin él, `403 cloudflare_instance_admin_only`. |
| `DELETE /api/cloudflare/accounts/:id` | Desconecta la cuenta. Con `?soloCliente=1`, una cuenta de la instancia responde `404`. |

#### La cuenta de la instancia que deja el instalador

Si das un token de Cloudflare al instalar (`deploy/instalar.sh`, variable
`CLOUDFLARE_API_TOKEN` o la pregunta del instalador), además de crear los
registros de la plataforma se guarda en el panel como **cuenta de la
instancia** («Instalador de Mailway»), así que no tienes que volver a pegarlo
en Conexiones. Desde entonces, los dominios que da de alta **la
administración** (en el panel, en el alta de un cliente con su primer dominio
o desde Skyway) configuran su DNS en Cloudflare solos, sin modificar los
registros existentes (sección 4.4): lo que falta se crea y lo que choca se
informa y no se toca. Las acciones de un cliente nunca la usan (sección 4.3).

El instalador usa la herramienta de terminal del panel, con el token por la
entrada estándar (nunca como argumento, que se vería en `ps`):

```bash
printf '%s' "$TOKEN" | docker exec -i -u node <contenedor del panel> \
  node server/dist/tools/cloudflare.js conectar [--nombre <nombre>]
```

- Rechaza `--token` y cualquier argumento que parezca un token antes de leer
  nada, no lee desde un terminal y no repite nunca lo recibido.
- Imprime una línea JSON `{"ok":true,"id","label","zones","creada","sustituida"}`;
  los avisos van a la salida de errores con «Aviso: » y un fallo termina con
  código 1.
- Es idempotente: con el mismo token ya conectado como cuenta de la instancia
  devuelve esa cuenta (`creada: false`) sin cambiarla.
- Con un token distinto, si ya hay una cuenta de la instancia conectada desde
  la terminal (la del instalador), le **sustituye el token** tras verificarlo
  (`sustituida: true`, `cloudflare.account_token_replaced` en la Actividad) en
  vez de añadir otra: así se rota el token repitiendo el instalador con
  `CLOUDFLARE_API_TOKEN`, y los dominios asociados a la cuenta lo siguen estando.
  Las cuentas de la instancia conectadas desde el panel no se tocan. Esa
  variable se exporta y se pasa con `sudo --preserve-env` (o desde una sesión
  de root), nunca escrita en la orden: `sudo CLOUDFLARE_API_TOKEN=…` la deja a
  la vista en `ps` mientras dura la instalación (docs/DESPLIEGUE-SKYWAY.md,
  sección 2.5).
- Queda en la Actividad como «Sistema» (`cloudflare.account_connected`, sin el
  token). El token no se escribe en `deploy/.env`: `--actualizar` sin
  `CLOUDFLARE_API_TOKEN` y `--emparejar` (que nunca lo usa, aunque exista esa
  variable) no lo tienen y no tocan la cuenta que hubiera conectada.

### 4.2 Aplicar el DNS de un dominio

1. En el detalle de un dominio, **Revisar cambios** muestra qué registros se
   crearán, cuáles ya están bien y cuáles chocan con otros, con el motivo.
2. **Aplicar en Cloudflare** los crea en una sola operación (si Cloudflare
   rechaza el lote, se aplican uno a uno y se informa de cada error) y el panel
   mide la propagación.
3. Al dar de alta un dominio, la casilla **Configurar el DNS automáticamente
   en Cloudflare** (`autoDns: true`) crea en un paso los registros que faltan
   y **no modifica nada que ya exista**: un SPF que habría que completar, un
   registro con proxy o uno propio que haya cambiado quedan en `skipped` con su
   motivo, igual que un conflicto, para revisarlos y aplicarlos desde la ficha
   del dominio (pasos 1 y 2). Aparece en Dominios y, para la administración, en
   el alta de un cliente con su primer dominio (con las cuentas de la
   instancia). Sin `autoDns` en el cuerpo, `POST /api/domains` no toca
   Cloudflare.

| Método y ruta | Descripción |
|---|---|
| `GET /api/domains/:id/cloudflare` | Plan (no modifica nada): `{ available, reason?, account?: { id, label }, zone?: { id, name, status, nameServers }, changes: [{ action: create\|update\|keep\|conflict, type, name, content, priority?, current?, reason, required }], summary }`. `?includeRecommended=false` limita a los obligatorios. |
| `POST /api/domains/:id/cloudflare/apply` | `{ replaceConflicts?, includeRecommended? (true por defecto) }` → `{ applied, errors, skipped, domain }`. Sin cuenta que vea la zona: `400 cloudflare_unavailable`. Si el motor propone un MX interno, ni el plan ni la aplicación siguen: `409 mx_hostname_internal` (sección 2.4). |
| `POST /api/whitelabel/domains/:id/cloudflare` | Crea el CNAME (o A) de un dominio de marca blanca → `{ applied, errors, skipped, domain }`; el de tipo `webmail`, con el proxy de Cloudflare (a uno existente que apunta aquí se le activa) si el certificado gratuito de Cloudflare cubre el nombre, es decir, la zona y un nivel de subdominio; uno más profundo, como el webmail de un dominio de correo que ya es un subdominio, va sin proxy. `{ soloCrear: true }` (lo envía Skyway al crearlo automáticamente) no modifica uno existente, ni para activarle el proxy. Usa también la cuenta con la que se aplicó el DNS del dominio de correo del que cuelga, aunque sea de la instancia (sección 4.3). |
| `GET /api/cloudflare/instance-dns` · `POST` | DNS de la plataforma (administración): A de `mail.`, `webmail.` y `panel.` y CNAME `autoconfig.`/`autodiscover.` del dominio base. `POST` acepta `{ replaceConflicts? }` → `{ applied, errors, skipped, missing }`. |

Si la zona está pendiente de activación en Cloudflare, `zone.nameServers`
indica los servidores de nombres que debes poner en tu registrador.

### 4.3 Qué cuentas se usan

- Primero, la cuenta ya asociada al dominio, si quien actúa puede usarla;
  después, las del **cliente** dueño del dominio; y, solo si actúa la
  **administración** (y no pide `soloCliente=1`), las de la instancia.
- Un cliente **nunca** usa las cuentas de la instancia, ni directa ni
  indirectamente: si pudiera, le bastaría con dar de alta un dominio que vive
  en la cuenta del administrador (o un subdominio suyo) para escribir en esa
  zona. Tampoco cuando la cuenta quedó asociada al dominio porque la
  administración aplicó su DNS con ella: la asociación solo la aprovecha la
  administración, y el cliente recibe un motivo que lo explica (conectar una
  cuenta propia o pedir a la administración que vuelva a aplicarlo).
- **`?soloCliente=1`** (o `true`) limita la búsqueda a las cuentas del cliente
  aunque la petición llegue con un token de administración. Se aplica en las
  cuatro rutas que planifican o escriben DNS con una cuenta de Cloudflare:
  - `GET /api/domains/:id/cloudflare` (plan);
  - `POST /api/domains/:id/cloudflare/apply`;
  - `POST /api/domains` con `autoDns: true`: el alta se completa igualmente y,
    si el cliente no tiene una cuenta que contenga la zona, `cloudflare` es
    `null` y `cloudflareReason` explica el motivo;
  - `POST /api/whitelabel/domains/:id/cloudflare`.

  Sin una cuenta propia que contenga la zona, el plan responde
  `available: false` y la aplicación `400 cloudflare_unavailable`: nunca se
  escribe en una zona de la instancia, salvo el registro de marca blanca de
  abajo. Skyway lo envía cuando quien actúa en
  Skyway no es administrador (propietario o miembro de un espacio de trabajo),
  para que su token de administración no abra a los proyectos las cuentas de la
  instancia.
- **Excepción: el registro de un dominio de marca blanca.** Vale también la
  cuenta con la que se aplicó el DNS del dominio de correo del que cuelga,
  aunque sea de la instancia y actúe el cliente (o Skyway con
  `soloCliente=1`): la administración ya escribió en esa zona para ese mismo
  dominio. Con esa cuenta solo se crea el registro (o se le activa el proxy),
  nunca se reemplaza un conflicto, aunque se pida `replaceConflicts`. Una zona
  del operador cuyo DNS no aplicó la administración para ese cliente no se
  toca a petición de nadie (docs/SEGURIDAD.md).
- **El webmail automático** (sección 7.1), que Mailway crea solo, usa además
  las cuentas de la instancia en la zona del propio dominio de correo, con la
  propiedad comprobada: así sale aunque el DNS del dominio no se aplicara
  desde Mailway (a mano o desde Skyway). Con ellas solo crea el registro si
  falta, nunca lo modifica, y al desactivar el automático solo borra el suyo.
- Lo que la administración escribe con una cuenta de la instancia queda
  **reservado**: los registros de un dominio (MX, TXT de verificación) siguen
  en la zona del operador aunque el dominio se borre, y probarían la propiedad
  a cualquiera. Ese dominio solo lo puede volver a dar de alta el cliente para
  el que se escribió o la administración (sin `soloCliente`); para otro
  cliente, `409 domain_reserved`. Si la administración lo da de alta para otro
  cliente, la reserva pasa a ese cliente. Borrar el dominio no borra sus
  registros en Cloudflare. Al actualizar desde la 1.0 se reservan los
  dominios que siguen en la base con el DNS aplicado con una cuenta de la
  instancia (o con una ya desconectada); los borrados antes de actualizar no
  se pueden reconstruir (docs/SEGURIDAD.md).
- Con `soloCliente=1`, además, las cuentas de la instancia no se listan ni se
  borran, no se puede conectar una cuenta sin cliente y las rutas que solo
  trabajan con ellas (`/api/cloudflare/instance-dns` y `POST /api/engine/acme`)
  responden `403 cloudflare_instance_admin_only`.

### 4.4 Reglas que protegen el correo existente

- El **alta automática** (`autoDns`) solo crea: nunca modifica ni borra un
  registro existente. Lo que esta sección describe como «se corrige», «se
  fusiona» o «se actualiza» solo lo hace **Aplicar en Cloudflare** desde la
  ficha del dominio, después de revisar el plan.
- Todos los registros del correo van **sin proxy** (nube gris): el proxy de
  Cloudflare rompe SMTP e IMAP. Un registro con proxy se corrige. La
  excepción es el **webmail de marca blanca**, que va con proxy (sección 7.1):
  es solo una página web y el correo va al nombre del servidor. Solo si el
  certificado gratuito de Cloudflare cubre el nombre (la zona y un nivel de
  subdominio): con el proxy, `webmail.correo.ejemplo.com` daría un error de
  certificado a los visitantes, así que ese va sin proxy.
- **SPF**: si ya existe uno, se fusiona (se añade `a:<servidor>` delante del
  primer `all`) en lugar de crear un segundo, que invalidaría ambos. Un
  mecanismo escrito detrás de `all` no cuenta, igual que en la comprobación
  DNS. Con dos SPF no se toca y se avisa. Si con el añadido el SPF pasara de 10
  consultas DNS (siguiendo sus `include`; sin poder resolverlos, con más de 8
  de primer nivel), no se fusiona: es un conflicto que no se aplica solo y el
  motivo explica cómo hacer sitio o usar `ip4:`.
- **Correo en otro proveedor**: mientras el MX de la zona lleve el correo a
  otro sitio, ni el alta ni «Aplicar» crean el SPF ni el DMARC de un dominio
  que no los tenía: un SPF nuevo dejaría sin autorizar a quien envía hoy en su
  nombre (el proveedor actual, la web en otro hosting, Mailchimp) y un DMARC
  nuevo cambiaría su política. Salen como conflictos con `alCambiar` y se crean
  al hacer el cambio, junto con el MX. Completar un SPF existente sí se aplica
  antes: solo añade autorización.
- **Registros propios**: Mailway marca lo que crea con el comentario
  `Mailway (instancia <huella>)`, propio de cada instalación. Solo un registro
  con exactamente ese comentario se actualiza sin confirmación (una clave DKIM
  nueva, un SRV que cambia de puerto); el de otra instalación de Mailway que
  gestione la misma zona, o uno que solo mencione «Mailway», es un conflicto.
- **DMARC**: si ya existe uno, se respeta. Con varios, es un conflicto que no
  se corrige solo: conserva tú una única política.
- **Web del dominio**: nunca se crean A, AAAA, CNAME, HTTPS ni SVCB en el
  dominio raíz ni en `www`.
- **MX de otro proveedor** (Google, Microsoft…): se marcan como conflicto y
  solo se sustituyen si se confirma expresamente (`replace` con su clave o
  `replaceConflicts: true`), porque cambiarlos mueve el correo de todo el
  dominio. Se borran todos los MX del proveedor anterior, también los de
  respaldo: si se quedaran, recibirían correo que ya no les corresponde. En la
  ficha, **Hacer el cambio de proveedor** marca solo el MX y lo que va con él
  (SPF y DMARC); el resto de conflictos (autodiscover, un `mail.<dominio>` del
  hosting) se conserva hasta que lo decidas. Si el dominio publica una política
  MTA-STS, el motivo del conflicto explica qué hacer con ella antes del cambio.
  **Deshacer el cambio** vuelve a dejar la zona como estaba (durante 30 días
  desde cada reemplazo).
- Un **CNAME** no convive con otros registros del mismo nombre: se marca como
  conflicto.
- No se crean registros CAA (restringirían las autoridades de certificación de
  todo el dominio). Sí se leen: antes de publicar en Traefik un host de
  autoconfiguración o de marca blanca, se comprueba que el CAA que le aplica
  (el suyo o el del dominio padre más cercano que tenga) autoriza a
  `letsencrypt.org`; si no, el host queda pendiente con el registro exacto que
  falta, `0 issue "letsencrypt.org"`, en lugar de publicarse con el
  certificado por defecto de Traefik. Un CAA que no se pudo consultar no lo
  impide.

### 4.5 Errores de Cloudflare

| Código | Causa |
|---|---|
| `400 cloudflare_token_invalid` · `cloudflare_token_malformed` · `cloudflare_token_inactive` | Token no válido, incompleto, desactivado o caducado |
| `400 cloudflare_forbidden` | El token no tiene permiso sobre la zona o está limitado por IP |
| `409 cloudflare_email_routing` | La zona tiene *Email Routing* activado, que bloquea MX y SPF: desactívalo en Cloudflare (Email → Email Routing) |
| `409 cloudflare_exists` | Otro registro con ese nombre impide crear el nuevo |
| `409 cloudflare_nothing_to_undo` · `409 cloudflare_zone_changed` | No hay ningún cambio guardado que deshacer, o la zona del dominio ya no es la del cambio |
| `429 cloudflare_rate_limited` | Límite de Cloudflare (1200 peticiones cada 5 minutos por token) |
| `502 cloudflare_unreachable` · `504 cloudflare_timeout` | Cloudflare no responde o tarda más de 15 segundos |

---

## 5. Programas de correo (autoconfiguración)

El panel sirve la configuración que piden los programas de correo, de modo que
el titular solo escribe su dirección y su contraseña.

| Programa | Cómo se configura |
|---|---|
| Thunderbird (escritorio) y Thunderbird para Android | Solos. Buscan `autoconfig.<dominio>` y, si no existe, `autoconfig.<dominio del MX>`: basta con que la plataforma tenga `autoconfig.<dominio base>` para cubrir a todos los clientes cuyo MX sea este servidor. |
| iPhone, iPad y Mac | Perfil de configuración (`.mobileconfig`) desde el enlace de configuración o desde «Mi buzón», con el correo, el calendario (CalDAV) y los contactos (CardDAV) del buzón en el nombre del servidor de correo (principal en `/dav/pal/<usuario>/`). |
| Calendario y contactos en Android y otros programas | DAVx⁵ u otro programa CalDAV/CardDAV con `https://<nombre del servidor de correo>/`, que los descubren por `/.well-known/caldav` y `/.well-known/carddav`. La guía de «Mi buzón» da los datos. |
| Outlook | Autodiscover (`autodiscover.<dominio>`). Las versiones recientes de Outlook apenas autodetectan IMAP, así que el enlace muestra también los datos manuales. |
| Gmail, Samsung Email y otros | Datos manuales (servidor, puertos, cifrado) con botones de copiar. |

### 5.1 Rutas públicas

| Ruta | Uso |
|---|---|
| `GET /mail/config-v1.1.xml?emailaddress=` y `GET /.well-known/autoconfig/mail/config-v1.1.xml` | Thunderbird. El dominio se toma de `emailaddress` o del host (`autoconfig.<dominio>`). En el host de la instancia sin dirección se devuelve un documento genérico con `%EMAILDOMAIN%`. |
| `GET\|POST /autodiscover/autodiscover.xml` | Autodiscover (Outlook y Thunderbird), sin distinguir mayúsculas. Responde siempre `200` (con el XML de error si no procede) y **nunca lee** la cabecera `Authorization`, en la que Thunderbird envía la contraseña real. |
| `GET /autodiscover/autodiscover.json?Email=&Protocol=AutodiscoverV1` y `GET /autodiscover/autodiscover.json/v1.0/<dirección>` | Autodiscover v2: devuelve la URL del documento XML. |
| `GET /.well-known/mta-sts.txt` | Política MTA-STS (modo `testing`) en `mta-sts.<dominio>`. |

Solo se responde para dominios dados de alta en esta instancia.

### 5.2 Nombres y rutas de Traefik

Cada dominio tiene tres nombres (`autoconfig.`, `autodiscover.`, `mta-sts.`) y
la instancia dos (`autoconfig.` y `autodiscover.` del dominio base, derivado
del nombre del servidor de correo). Traefik solo los enruta al panel cuando su
DNS apunta a este servidor (CNAME al servidor de correo o A a la IP pública):
publicar uno que no resuelve haría fallar Let's Encrypt. El vigilante los
revisa cada hora, y los de un dominio en cuanto este queda activo. Hace falta
conocer el contenedor del panel (`MAILWAY_PANEL_BACKEND_URL` o despliegue con
Skyway).

| Método y ruta | Descripción |
|---|---|
| `GET /api/autoconfig/status` | Administración: estado de cada nombre (`ok`, `pending`, `unknown`), si está enrutado y los CNAME que faltan para la instancia. |
| `POST /api/autoconfig/refresh` | Administración: vuelve a comprobarlos → `{ summary, status }`. |

### 5.3 Datos de conexión de un buzón

`GET /api/mailboxes/:id/connection` →

```json
{
  "email": "ana@cliente.es",
  "username": "ana@cliente.es",
  "imap":    { "host": "mail.miempresa.com", "port": 993, "security": "SSL/TLS" },
  "smtp":    { "host": "mail.miempresa.com", "port": 465, "security": "SSL/TLS" },
  "smtpAlt": { "host": "mail.miempresa.com", "port": 587, "security": "STARTTLS" },
  "webmailUrl": "https://webmail.miempresa.com",
  "autoconfig": {
    "thunderbird": "https://autoconfig.cliente.es/mail/config-v1.1.xml?emailaddress=ana%40cliente.es",
    "outlook": "https://autodiscover.cliente.es/autodiscover/autodiscover.xml",
    "appleProfileUrl": "https://panel.miempresa.com/api/mailboxes/mbx_…/mobileconfig"
  },
  "portalUrl": "https://panel.miempresa.com/mi-buzon"
}
```

Las URL de autoconfiguración usan el nombre del dominio si su DNS ya apunta
aquí; si no, el de la instancia; y, como último recurso, el panel (que sirve
las mismas rutas en cualquier nombre). `webmailUrl` es el webmail de marca
blanca del cliente si tiene uno en servicio.

---

## 6. Enlace de configuración, «Mi buzón» y webmail

### 6.1 Enlace de configuración

Desde **Buzones → (buzón) → Conectar dispositivos** se genera un enlace
(`/conectar/<token>`) con su código QR. Al abrirlo, el titular ve los pasos
para su dispositivo (iPhone o iPad, Mac, Android, Outlook, Thunderbird, otros),
con el perfil de Apple, el QR de importación de Thunderbird para Android, los
datos manuales, el webmail y el acceso a «Mi buzón». Antes de los
dispositivos puede poner su **nombre visible y su foto** (el nombre va en el
perfil de Apple y en el QR de Thunderbird). Si el enlace se crea al dar de alta
el buzón, puede incluir la contraseña inicial.

Rutas públicas (60 peticiones por minuto e IP, sin caché):

| Ruta | Descripción |
|---|---|
| `GET /api/public/setup/:token` | `{ email, displayName, brandName, connection, password?, hasPassword, expiresAt, portalUrl, photoUrl, appleProfileUrl, thunderbirdAndroidQr }`. `photoUrl` es relativa o `null`. |
| `GET /api/public/setup/:token/perfil.mobileconfig` | Perfil de Apple (con la contraseña si el enlace la lleva). Marca el buzón como configurado. |
| `POST /api/public/setup/:token/done` | «Ya lo he configurado»: borra la contraseña del enlace y marca el buzón como configurado. |
| `PATCH /api/public/setup/:token/profile` | `{ displayName (≤ 80) }` → `{ displayName }`. Cambia también el motor. |
| `GET\|PUT\|DELETE /api/public/setup/:token/photo` | Foto del buzón (sección 2.5). `PUT { photo }` → `{ photoUrl, photoUpdatedAt }`. |

Enlace inexistente, caducado o revocado: `404 setup_link_invalid`. Buzón o
cliente suspendido: `403 mailbox_suspended`.

### 6.2 «Mi buzón»

En `/mi-buzon` el titular entra con su dirección y la **contraseña principal**
del buzón para ver sus datos de conexión y su espacio ocupado, descargar el
perfil de Apple, cambiar la contraseña y crear o revocar contraseñas de
aplicación.

| Método y ruta | Descripción |
|---|---|
| `POST /api/portal/login` | `{ email, password }` → `{ ok, email }`. Cookie `__Host-mailway_buzon` (httpOnly, `Secure`, `SameSite=Lax`, 12 horas). Marca el buzón como configurado. |
| `GET /api/portal/me` | Datos del buzón, conexión, ocupación, webmail y `photoUrl` (relativa o `null`). `newWebmail: true` si el buzón entra por Bulwark (sección 7.4). |
| `PATCH /api/portal/profile` | `{ displayName (≤ 80) }` → `{ displayName }`. |
| `GET\|PUT\|DELETE /api/portal/photo` | Foto del buzón (sección 2.5). `PUT { photo }` → `{ photoUrl, photoUpdatedAt }`. |
| `POST /api/portal/logout` | Cierra la sesión. |
| `POST /api/portal/password` | `{ current, next (≥ 10), cerrarLlaves? (false por defecto) }` → `{ ok, reopenWebmail }`. Cierra las demás sesiones de «Mi buzón» y borra la contraseña de los enlaces; las contraseñas de aplicación siguen valiendo. Con `cerrarLlaves: true` elimina también las llaves de acceso del titular (la casilla «Eliminar también mis llaves de acceso»). `reopenWebmail: true` si el buzón usa Bulwark: una pestaña abierta seguiría reintentando con la contraseña antigua (y acabaría bloqueando su IP en el motor), así que «Mi buzón» pide cerrarlo y volver a entrar. |
| `GET /api/portal/mobileconfig` | Perfil de Apple sin contraseña. |
| `GET\|POST /api/portal/app-passwords`, `DELETE /api/portal/app-passwords/:appId` | Contraseñas de aplicación del buzón (`POST` con `{ name }` → `{ appPassword, password, snippets }`, con las variables listas para copiar de la sección 2.6). Máximo 25 activas por buzón: `409 app_password_limit`, igual que en el panel. |
| `GET /api/portal/traslado` | `{ traslado }`: el último traslado del correo de otro proveedor o `null`. `{ id, status, server, username, sourceMessages, copiedMessages, failedMessages, passes, failure, requestedAt, lastPassAt, closedAt, expiresAt }`. Nunca la contraseña. `status`: `pendiente`, `en_curso`, `copiado`, `fallo`, `terminado`, `cancelado` o `caducado`. |
| `POST /api/portal/traslado` | `{ servidor, usuario, clave }` → `{ traslado }`. Sustituye al anterior si había fallado. |
| `GET /api/portal/descarga` | `{ enCurso, ultima }`: si hay una descarga del buzón en marcha y la última (`{ at, messages, skipped, complete }` o `null`; `skipped`, los mensajes que ya no estaban en el buzón al ir a leerlos). |
| `POST /api/portal/descarga` | `{ password }` → `{ codigo, mensajes }`. Prepara la descarga de todo el buzón (`docs/SEGURIDAD.md`, sección 12 quater). El código vale una vez, 60 segundos y en esa sesión. Errores: `400 bad_current_password`, `409 descarga_en_curso`, `429 descarga_ocupada`, `429 descarga_limite`, `503 engine_maintenance`. |
| `POST /api/portal/descarga/fichero` | Formulario (`application/x-www-form-urlencoded`) con `codigo` → el ZIP, un MBOX por carpeta y `LEEME.txt` al final. `404 descarga_no_encontrada`. |
| `POST /api/portal/traslado/repetir\|terminar\|cancelar` | Otra copia con los mismos datos, terminar (tras una copia completa) o cancelar → `{ traslado }`. Terminar y cancelar eliminan la contraseña. |

- La contraseña se comprueba **en local** contra el hash del motor, nunca
  pidiéndole al motor que autentique (sus fallos bloquearían la IP del proxy
  para todos).
- Traslado (`docs/SEGURIDAD.md`, sección 12 ter): `me.traslado` indica si se
  ofrece. Errores: `404 traslado_no_disponible`, `404 traslado_no_encontrado`,
  `400 traslado_servidor_no_valido`, `400 traslado_proveedor_no_admitido`,
  `409 traslado_en_curso`, `409 traslado_sin_copiar`, `429 traslado_limite`,
  `502 traslado_dns`. El panel y un token de gestión leen
  `GET /api/mailboxes/:id/traslado` → `{ traslado }` solo con el estado, las
  cifras y las fechas. `/api/interno/traslado/*` no es parte de la API: es
  solo para el contenedor que copia.
- Límite: 5 fallos por buzón y 20 por IP cada 15 minutos (`429 rate_limited`).
- Mismo `401 bad_credentials` y mismo mensaje («La dirección de correo o la
  contraseña no son correctas.») para una dirección inexistente que para una
  contraseña incorrecta. Buzón suspendido: `403 mailbox_suspended`. Motor sin
  respuesta: `503 engine_unreachable`. Sin sesión: `401 portal_unauthorized`.
- El inicio de sesión del panel (`POST /api/auth/login`) usa el mismo código con
  el mensaje «El correo electrónico o la contraseña no son correctos.». Las dos
  pantallas de la web muestran este último texto cuando reciben
  `bad_credentials`; una integración debe guiarse por el `code`, no por el
  texto.
- Contraseña nueva igual a la actual: `400 same_password`; actual incorrecta:
  `400 bad_current_password`; contraseña de aplicación en lugar de la
  principal: `400 app_password_not_allowed`.

**Llaves de acceso (passkeys).** El panel y «Mi buzón» admiten entrar con una
llave de acceso (Proton Pass, 1Password, Bitwarden, iCloud, Google, Windows
Hello, llaves físicas). Modelo de seguridad en `docs/SEGURIDAD.md`, sección
3.5. `opciones` y `respuesta` son los JSON estándar de WebAuthn
(`@simplewebauthn/browser` 14: `startRegistration`, `startAuthentication`).
Cada llave: `{ id, nombre, proveedor, host, creadaEn, ultimoUso, sincronizada }`.

| Método y ruta | Descripción |
|---|---|
| `POST /api/auth/llave/opciones`, `POST /api/portal/llave/opciones` | `{}` → `{ desafio, opciones }` para entrar (sin indicar la cuenta). |
| `POST /api/auth/llave/entrar` | `{ desafio, respuesta }` → `{ user }`, como `/api/auth/login`. |
| `POST /api/portal/llave/entrar` | `{ desafio, respuesta, webmail?, estado?, correoWeb? }` → `{ ok, email, webmailUrl? }`. Con `webmail` (host de un webmail del titular) y `estado`, `webmailUrl` vuelve al webmail ya identificado (sección 6.3). `correoWeb` (`roundcube`, por defecto, o `bulwark`) dice cuál es: con `bulwark`, solo un webmail propio de su cliente servido por Bulwark; con Roundcube, los suyos de Roundcube o el general. Un nombre que no es de ese tipo entra en «Mi buzón» sin `webmailUrl`. |
| `GET /api/auth/llaves`, `GET /api/portal/llaves` | `{ llaves, hostActual }`; «Mi buzón» añade `portalCorreoWeb`: el origen de «Mi buzón» cuyas llaves sirven para el webmail, sea Roundcube o Bulwark (`null` si el titular no tiene webmail). |
| `POST /api/auth/llaves/opciones`, `POST /api/portal/llaves/opciones` | `{}` → `{ desafio, opciones }` para registrar una llave. |
| `POST /api/auth/llaves`, `POST /api/portal/llaves` | `{ desafio, respuesta, nombre? }` → `{ llave }`. Sin nombre, el del gestor (por su AAGUID). |
| `PATCH /api/auth/llaves/:id`, `PATCH /api/portal/llaves/:id` | `{ nombre }` → `{ llave }`. |
| `DELETE /api/auth/llaves/:id`, `DELETE /api/portal/llaves/:id` | `{ ok }`. En «Mi buzón» cierra también las sesiones del webmail abiertas con esa llave. |
| `POST /api/portal/llave/alta/datos` | `{ codigo }` → `{ email, webmail }`: el buzón del código de alta que da `/api/webmail/llave/alta` (página `/mi-buzon/anadir-llave#codigo=…`, sin sesión) y la vuelta al webmail (`https://<webmail>/?_task=mail&_mwllave_alta=1`). |
| `POST /api/portal/llave/alta/opciones` | `{ codigo }` → `{ desafio, opciones }` para registrar la llave de ese buzón. |
| `POST /api/portal/llave/alta` | `{ codigo, desafio, respuesta, nombre? }` → `{ llave, webmail }`. Gasta el código. |

Errores: `401 passkey_invalid` (no se ha podido comprobar), `401 passkey_unknown`
(no registrada en este nombre), `400 passkey_challenge` (desafío caducado o
usado), `400 passkey_host` (nombre que no es del panel o sin https),
`400 passkey_state`, `409 passkey_exists`, `409 passkey_limit` (10 por
persona), `429` (20 fallos por IP cada 10 minutos). Las rutas `/api/portal/llave/alta*`
dan `404 passkey_enrol_invalid` si el código no existe, caducó (10 minutos), ya
se usó o el buzón está suspendido (cuenta como fallo por IP), y
`400 passkey_host` fuera del «Mi buzón» desde el que se pidió. Las rutas `/api/auth/llaves*`
exigen la sesión del panel (`403 session_required` con un token).

### 6.3 Webmail

Roundcube es el webmail de la instancia y una de las dos opciones de cada
cliente: sus webmail propios usan Roundcube o Bulwark, según lo elegido
(sección 7.4, con sus diferencias).

Roundcube, en español, con cambio de contraseña (**Ajustes → Contraseña**),
filtros, reenvío y aviso de ausencia (**Ajustes → Filtros**, por ManageSieve),
carpeta de archivo, carpeta «Spam» con «Marcar como spam» y «No es spam», aviso
en los mensajes de spam (sin imágenes remotas) y «Vaciar Spam»; las
identidades envían solo con la dirección del buzón (`mailway_remitente`). Su
enlace de ayuda lleva a «Mi buzón».

La primera vez que un titular abre su bandeja, Roundcube le muestra una guía
breve sobre la interfaz real (redactar, buscar, ordenar, correo no deseado y
Configuración). Se guarda como vista en sus preferencias de Roundcube y la
puede repetir desde Configuración > Preferencias > Interfaz de usuario o
«Acerca de». Bajo el acceso, al pie de las carpetas y en «Acerca de» aparece
«Ofrecido por nubimio_», con enlace a la web de Nubimio. Cuando Roundcube se
sirve dentro del webmail de Bulwark de un cliente, un enlace discreto «Usar
Bulwark» (acceso, pie de las carpetas y Preferencias) lleva a
`/_mailway/usar-bulwark`; las dos opciones están al mismo nivel y no hay
avisos.

El cambio de contraseña llama al panel por la red interna:

`POST /api/webmail/password` (formulario `user`, `curpass`, `newpass`;
cabecera `X-Mailway-Token` = `MAILWAY_WEBMAIL_TOKEN`) → `200 ok`, o `error`
con `400`, `401`, `403`, `429` o `503`. Sin `MAILWAY_WEBMAIL_TOKEN` la ruta no
existe (`404`) y el webmail oculta la pestaña.

El complemento `mailway_perfil` usa otras dos rutas con el mismo secreto (JSON
o formulario; sin secreto configurado, `404`; secreto incorrecto, `401`):

- `POST /api/webmail/profile` `{ user }` → `{ name, photo }`: el nombre visible
  con el que se crea y se mantiene la identidad del remitente y si hay foto.
  Buzón inexistente: `404`. Como el complemento la llama justo después de
  entrar en el webmail, marca el buzón como configurado.
- `POST /api/webmail/photo` `{ user, email }` → la imagen, **solo si `email`
  es un buzón del mismo cliente que `user`**; si no, `404`. La foto de un
  empleado nunca se muestra a otra empresa alojada en la misma instancia.

El complemento `mailway_llave` (acceso al webmail con una llave de acceso y
su alta desde el propio correo, ver `deploy/roundcube/README.md`) usa estas
rutas con el mismo secreto:

- `GET /api/webmail/llave/portal?host=` → `{ portal }`: origen de «Mi buzón» al
  que mandar al titular desde ese webmail; `404` si el nombre no es un webmail
  Roundcube de la instancia (el botón no aparece). Un webmail propio de un
  cliente con Bulwark también da `404` aquí: Roundcube dentro de Bulwark
  (`/roundcube/`) no ofrece la llave.
- `POST /api/webmail/llave` `{ codigo, recordar?, host? }` → `{ usuario, contrasena, sesion, expira }`:
  canjea el código de un solo uso (2 minutos) de la vuelta desde «Mi buzón»
  por el usuario del motor y una contraseña de aplicación temporal (12 horas
  como mucho; con `recordar: true`, 7 días desde el canje: el titular marcó
  «Recordarme durante 7 días» en la pantalla de acceso del webmail);
  `404 passkey_code_invalid` si no existe, caducó o ya se usó. Con `host`
  (hasta 253 caracteres; Roundcube no lo manda), el código solo vale si es el
  webmail para el que se abrió la sesión (sin distinguir mayúsculas): en otro
  da el mismo `404` y el código **no se gasta**. La Actividad lo anota como
  `webmail.login_passkey` (`{ email, recordar?, webmail? }`, con
  `webmail: "bulwark"` si ese nombre es un webmail de Bulwark).
- `POST /api/webmail/llave/salir` `{ sesion }` → `{ ok }`: retira la contraseña
  temporal (idempotente).
- `POST /api/webmail/llave/estado` `{ host, user }` → `{ ofrecer, tieneLlave, portal }`:
  si ese webmail admite llaves para ese buzón (`portal`, el origen de su
  «Mi buzón», o `null`), si ya tiene alguna allí y si se le ofrece añadir una
  (el aviso desplegable). Un buzón desconocido recibe `{ false, false, null }`.
- `POST /api/webmail/llave/alta` `{ host, user, password }` → `{ url }`: con la
  contraseña de la sesión (comprobada en local), el enlace
  `https://<portal>/mi-buzon/anadir-llave#codigo=…` (10 minutos, un solo uso).
  Errores: `404 passkey_webmail_unavailable`, `403 invalid_password` (cuenta
  fallo), `403 app_password` (de aplicación o la temporal de una sesión con
  llave), `409 password_unverifiable`, `409 passkey_limit`,
  `429 too_many_attempts`, `503 engine_unreachable`.
- `POST /api/webmail/acceso` `{ host, user, webmail? }` → `{ permitido }`: si
  ese buzón (dirección o usuario del motor) puede usar ese webmail. En un
  webmail de marca de un cliente, solo sus buzones; en la dirección general,
  todos. El webmail lo pregunta después de que el motor acepte la contraseña
  y deja pasar si el panel no responde. Lo usan el complemento
  `mailway_acceso` de Roundcube, que añade `webmail: "roundcube"`, y la
  pasarela de Bulwark, que no lo manda. Con `webmail: "roundcube"` y el
  acceso permitido, si el buzón es de un cliente con Bulwark, el
  panel anota que usa Roundcube (ver «Lo cambiado después en
  Roundcube»); anotarlo no cambia la respuesta ni habla con el motor.
- `POST /api/webmail/destino` `{ user }` → `{ correoWeb, usuario }`:
  para el acceso único de la dirección general, qué correo web (`bulwark` o
  `roundcube`) usa el cliente de ese buzón y el usuario con el que entra en el
  motor. Responde igual para una dirección que no existe (Roundcube y la misma
  dirección); la pasarela solo enseña el destino con la contraseña buena.
- `POST /api/webmail/bienvenida` `{ host, user, repaso? }` →
  `{ mostrar, marca: { nombre, logoClaro, logoOscuro }, funciones, miBuzonUrl }`:
  la bienvenida de Bulwark (solo la pasarela de Bulwark, con el
  usuario que Bulwark acaba de comprobar). `mostrar` solo es `true` para un
  buzón que ya existía cuando su cliente pasó de Roundcube y que aún no la ha
  cerrado; los logotipos (los del servicio, no los del cliente) van como data
  URL. Sin logotipo propio, `marca` es `{ nombre: 'Nubimio', logoClaro: null,
  logoOscuro: null }` y el script pinta «Mailway» con el símbolo de Nubimio. Con `repaso: true` (la
  «Guía del correo» de Configuración), `mostrar` es `true` para cualquier
  buzón de un cliente con Bulwark, aunque ya la cerrara.
  `miBuzonUrl` (https: el «Mi buzón» del panel de marca activo del cliente o
  el general; `null` si no es https) llega siempre para los buzones de un
  cliente con Bulwark, también con `mostrar: false`: es el
  enlace «Cambiar contraseña» de Configuración.
  `POST /api/webmail/bienvenida/vista` `{ host, user }` →
  `{ ok, marcada }`: no se vuelve a mostrar en ningún dispositivo.

**Llave de acceso en Bulwark.** La pasarela de Bulwark
(`deploy/bulwark/nginx/mailway.js`) usa las mismas rutas con el mismo secreto:

- `GET /api/webmail/llave/portal?host=<nombre>&webmail=bulwark` → `{ portal }`
  si `<nombre>` es un webmail propio activo de un cliente servido ahora por
  Bulwark (el «Mi buzón» de su panel de marca blanca o el de la instancia);
  la dirección general también, mientras Bulwark esté en servicio;
  `404` en cualquier otro caso. `webmail` admite `roundcube` (lo mismo que sin él) o
  `bulwark`; otro valor, `400`.
- El navegador va a
  `${portal}/mi-buzon/correo-web?destino=<nombre>&estado=<estado>&webmail=bulwark`.
  `estado`: de 16 a 64 caracteres base64url (`^[A-Za-z0-9_-]{16,64}$`), que
  la pasarela guarda en ese navegador; `destino`: el nombre, sin puerto.
- Tras la llave, «Mi buzón» devuelve a
  `https://<nombre>/_mailway/llave?codigo=<codigo>&estado=<estado>`
  (`codigo`: 43 caracteres base64url, `^[A-Za-z0-9_-]{43}$`, 2 minutos, un
  solo uso). La pasarela comprueba que el estado es el suyo y canjea el código
  con `POST /api/webmail/llave` `{ codigo, host: "<nombre>", recordar? }`. Al
  salir, `POST /api/webmail/llave/salir`, como Roundcube. En la dirección
  general, si el buzón usa Roundcube, la vuelta lleva además
  `&correo=roundcube` y canjea el código Roundcube.

Las llaves que sirven son las registradas en ese «Mi buzón»: en Bulwark,
«Llaves de acceso» lleva a `${portal}/mi-buzon#llaves-acceso`, la tarjeta de
llaves de «Mi buzón» (tras acceder, si hace falta). El alta desde el propio
correo (`/api/webmail/llave/estado` y `/alta`) es solo de Roundcube.

---

## 7. Marca blanca y rutas de Traefik

### 7.1 Direcciones web propias de los clientes

En **Correo web**, un cliente sirve el webmail en su propio dominio
(`webmail.sucliente.com`) con certificado automático.

Reglas:

- Debe ser un **subdominio de un dominio de correo del mismo cliente cuya
  propiedad esté comprobada** (sección 2.4; `400 hostname_not_owned`,
  `400 domain_not_verified`). Cuenta la propiedad, no que el DNS del dominio
  esté completo. Así nadie puede reclamar el nombre de otra aplicación del
  servidor.
- No puede empezar por `autoconfig.`, `autodiscover.` ni `mta-sts.`, ni ser
  uno de los nombres de la instancia (`400 reserved_hostname`).
- No puede repetir delante un dominio de correo del cliente
  (`webmail.cliente.es.cliente.es`: `400 hostname_repeats_domain`). En el
  panel, si en «Subdominio» se escribe el nombre completo
  (`webmail.cliente.es`), se separa y se elige ese dominio; con puntos y sin
  terminar en un dominio comprobado del cliente, se pide escribir solo el
  subdominio.
- Máximo **5 por cliente** (`400 whitelabel_limit`). La administración debe
  indicar el cliente (`400 client_required`).
- Tipo `webmail` (por defecto) o `panel`; este último requiere conocer el
  contenedor del panel (`400 kind_unavailable`).

Estados: **Pendiente de DNS** (`pending_dns`) → **Emitiendo certificado**
(`issuing`) → **En servicio** (`active`), o `error`. El DNS apunta aquí si es
un CNAME al servidor de correo o si resuelve a la IP de Ajustes o a una de las
IP que tiene ahora el nombre del servidor de correo: tras un cambio de IP, un
CNAME (o un A ya movido a la IP nueva) sigue siendo correcto aunque Ajustes
conserve la anterior, y el webmail de marca blanca no sale de Traefik. Si no
se pueden consultar las IP del servidor de correo, la comprobación no es
concluyente y no cambia el estado. Solo se publican en
Traefik los dominios cuyo DNS ya apunta aquí, y un dominio solo pasa a «En
servicio» cuando responde por HTTPS con un certificado válido y un código 2xx
o 3xx (un 404 o un 5xx indican que la ruta o su destino aún no están bien).

**Webmail automático de cada dominio.** Desactivado de serie: todos acceden
por la dirección general, que lleva a cada buzón a su correo web. Si se
activa, en cuanto un dominio de correo tiene la propiedad
comprobada Mailway da de alta `webmail.<dominio>` como webmail de marca
blanca de su cliente y crea su registro en Cloudflare con proxy (abajo). Vale
para todos los clientes y dominios que se vayan añadiendo, y el vigilante lo
repasa cada hora: prepara los dominios que ya existían y reintenta los
webmail que siguen esperando al DNS. Barandillas:

- Solo si el nombre está libre en Cloudflare (aunque lo responda un comodín)
  o ya apunta a este servidor. Si `webmail.<dominio>` existe y apunta a otro
  sitio (el cliente lo usa para otra cosa), no se toca. Vale la cuenta de
  Cloudflare del operador (la que conecta el instalador) aunque el DNS del
  dominio no se aplicara desde Mailway (sección 4.3). Sin ninguna cuenta que
  vea la zona, solo si su DNS ya apunta aquí.
- Un nombre eliminado a mano no se vuelve a crear; darlo de alta a mano lo
  vuelve a activar.
- Respeta el máximo de 5 direcciones web propias por cliente y los nombres
  reservados.
- **Interruptores.** Uno general, en **Ajustes → Correo web**
  (apagado, no se crea el de ningún dominio, pero no se retiran los que ya
  existen; mientras no se cambie, su valor es el de
  `MAILWAY_WEBMAIL_AUTOMATICO`, desactivado salvo que valga `1`: todos acceden
  por la dirección general), y uno por
  cliente, en **Correo web** de su ficha y en el panel «Correo» del
  proyecto en Skyway (activado por defecto). Desactivar el de un cliente
  retira los webmail que se crearon solos (el panel vuelve al webmail
  general) y borra su registro en Cloudflare si lo escribió Mailway; los
  dados de alta a mano se mantienen. Activarlo los vuelve a crear en el
  momento. Pedir a mano un webmail que se creó solo lo convierte en «pedido»:
  desactivar el automático ya no lo retira.

Cada buzón entra por el webmail de **su propio dominio** si está en servicio
(quien tiene el correo en `b.com`, por `webmail.b.com`); si no, por el
principal del cliente y, si no hay, por el general de la instancia.

**DNS automático y proxy de Cloudflare.** Al dar de alta un dominio de tipo
`webmail`, y al pulsar «Comprobar» mientras espera al DNS, Mailway crea su
registro en Cloudflare si alguna cuenta utilizable ve la zona (sección 4.3,
incluida la excepción de marca blanca): CNAME al servidor de correo **con el
proxy de Cloudflare** (nube naranja), marcado con el comentario de la
instancia. Solo crea: un registro existente no se toca (para activarle el
proxy está «Configurar en Cloudflare» en la ficha). Si no puede, el alta
sigue y quedan las instrucciones.

Con el proxy, el DNS público devuelve IP de Cloudflare: Mailway pregunta a
Cloudflare si el registro de ese nombre es un CNAME al servidor de correo (o
un A a su IP) con proxy y, si lo es, lo da por bueno («apunta a este
servidor a través del proxy de Cloudflare»). Sin una cuenta conectada que vea
la zona no puede saberlo: el detalle pide conectarla o quitar el proxy. Si el
nombre no tiene registro propio y responde el comodín del dominio
(`*.sucliente.com`, normalmente el de la web), el detalle también lo dice.
Mientras tanto no se publica en Traefik (el nombre responde «404 page not
found») y el panel, los enlaces y la API siguen dando el webmail general de
la instancia.

Lo que tiene que cumplir la zona en Cloudflare (lo mismo que ya necesitan las
webs de Skyway con proxy):

- **SSL/TLS en «Completo» o «Completo (estricto)»**, nunca «Flexible»: en
  «Flexible», Cloudflare llega por HTTP, Traefik lo devuelve a HTTPS y la
  página no carga nunca. La comprobación lo detecta («HTTPS redirige a la
  misma dirección») y el dominio no entra en servicio.
- Con «Completo (estricto)», el certificado del servidor tiene que poder
  emitirse: Let's Encrypt lo valida por HTTP en `/.well-known/acme-challenge/`,
  así que, si «Usar siempre HTTPS» está activo, esa ruta necesita una
  excepción. Mientras no hay certificado, Cloudflare responde con un error 526
  y el dominio sigue en «Emitiendo certificado».
- El webmail toma la IP real del visitante de `CF-Connecting-IP`, solo cuando
  la conexión llega de una IP de Cloudflare, para que la sesión y los
  registros (los accesos fallidos, por ejemplo) muestren la del visitante y no
  la del nodo de Cloudflare (deploy/roundcube/README.md). El límite de
  intentos fallidos de Roundcube no depende de la IP: lo lleva por usuario.
- El nombre del servidor de correo (`mail.…`) sigue sin proxy: lo necesitan
  IMAP y SMTP, y es el destino del CNAME del webmail.

**Webmail principal**: si un cliente tiene varios dominios de webmail en
servicio, el marcado como principal (`isPrimary`) es el que usan su inicio y
la API, y el de los buzones de un dominio sin webmail propio en servicio
(datos de conexión, enlaces de configuración y autoconfiguración). Sin elección expresa se usa el primero que entró en
servicio y, si no hay ninguno, la URL general del webmail de la instancia.

| Método y ruta | Descripción |
|---|---|
| `GET /api/whitelabel/domains?clientId=` | `{ domains }`. Cada dominio lleva `automatico` (`true` si lo dio de alta el webmail automático). |
| `GET /api/clients/:id/webmail-automatico` | Acceso al cliente → `{ webmailAutomatico, global, webmailDomains }`: su interruptor, el general y sus webmail. |
| `PUT /api/clients/:id/webmail-automatico` | Acceso al cliente. `{ activo }` → lo mismo que el anterior. Activarlo prepara en el momento el webmail de cada dominio comprobado; desactivarlo retira los que se crearon solos (y su registro en Cloudflare, si lo escribió Mailway). Es el botón de la ficha del cliente y el de Skyway. |
| `GET` · `PUT /api/settings/webmail-automatico` | Solo administración. `{ activo }` → `{ webmailAutomatico }`: el interruptor general. |
| `POST /api/whitelabel/domains` | `{ hostname, kind?, clientId? }` → `{ domain, instructions }` (CNAME recomendado hacia el servidor de correo o A hacia la IP). Si el nombre ya es de ese cliente y del mismo tipo (por ejemplo, porque lo creó el alta automática), devuelve el que hay; de otro cliente o de otro tipo, `409`. |
| `GET /api/whitelabel/domains/:id` · `POST …/:id/verify` · `DELETE …/:id` | Ficha, comprobación y baja. |
| `POST /api/whitelabel/domains/:id/cloudflare` | Crea el registro en Cloudflare (sección 4). |
| `POST /api/whitelabel/domains/:id/primary` | Marca el dominio como webmail principal de su cliente → `{ domain }` (`400 webmail_not_active` si no es de tipo `webmail` o no está en servicio). |

### 7.2 Configuración para Traefik

`GET /api/traefik/config` (cabecera `X-Mailway-Token`; `401` sin ella)
devuelve la configuración dinámica de Traefik: un par de routers por nombre
(`mailway-<id>` en `websecure` con el emisor `le`, y `mailway-<id>-http` que
redirige a HTTPS), los servicios `mailway-webmail` (Roundcube),
`mailway-bulwark` (solo si algún cliente con Bulwark tiene un
webmail en servicio; sección 7.4) y `mailway-panel`, y el *middleware*
`mailway-https`. Los routers de autoconfiguración se llaman
`mailway-autoconfig-<id>`, `mailway-autodiscover-<id>` y `mailway-mtasts-<id>`
(`…-instancia` para los de la instancia). El token es `MAILWAY_TRAEFIK_TOKEN`
o, si no se define, uno generado y guardado. Cada consulta autenticada queda
anotada (`lastPollAt` en la sección 7.3).

### 7.3 Ajustes → Rutas de Traefik

`GET /api/whitelabel/setup` (administración) → `{ token, tokenFromEnv,
certResolver, webmailBackend, bulwarkBackend, panelBackend, panelDomainsAvailable, panelUrl,
underSkyway, providerEndpoint, overrideSnippet, autoconfig: { routingAvailable,
routedHosts }, skywayBridge: { minVersion: "0.34.0", endpoint, note },
lastPollAt, publishedDomains }`. `lastPollAt` es la hora (en milisegundos) de
la última consulta autenticada de Traefik o del puente de Skyway, o `null` si
aún no ha llegado ninguna: si lleva más de 90 segundos sin llegar, Traefik no
está leyendo las rutas. `bulwarkBackend` es el destino de los webmail de los
clientes con Bulwark (`MAILWAY_BULWARK_BACKEND_URL`), o `null` si
no está disponible.

- Con **Skyway 0.34 o posterior** no hay que instalar nada (sección 3.3).
- Con Skyway anterior o un Traefik propio, `overrideSnippet` es el
  `docker-compose.override.yml` exacto que hace que Traefik consulte el panel
  directamente. **No lo instales con Skyway 0.34**: Traefik solo admite un
  proveedor HTTP y el fichero sustituiría al puente.

### 7.4 Correo web: Roundcube y Bulwark

**Roundcube** y **Bulwark** son las dos opciones de correo web de Mailway, en
pie de igualdad. Bulwark ofrece calendario y contactos del servidor,
aplicación instalable y la marca del cliente. Se elige **por cliente** y solo
cambia sus **webmail propios** (sección 7.1): la dirección general del
webmail sigue siendo Roundcube. Los clientes nuevos empiezan con Roundcube
(Ajustes → Correo web puede elegir Bulwark para ellos); los que ya existían
conservan el que tienen hasta que la administración los pasa, en su ficha o
todos a la vez, y nunca cambian solos. Lo que se gana y se pierde frente a Roundcube está en
`deploy/bulwark/README.md` («Frente a Roundcube») y en la propia ficha.

**Requisitos.** Bulwark instalado junto al panel (el instalador lo activa por
defecto con Stalwart 0.16 y `sudo mailway bulwark off|on` lo cambia; ver
[DESPLIEGUE-SKYWAY.md, sección 11.1](DESPLIEGUE-SKYWAY.md#111-bulwark)),
con las tres variables del panel (sin las tres, no está disponible):

| Variable | Qué es |
|---|---|
| `MAILWAY_BULWARK_URL` | Dirección interna de Bulwark para su API de administración (`http://mailway-bulwark:3000`), nunca la pasarela pública. |
| `MAILWAY_BULWARK_ADMIN_PASSWORD` | Su `ADMIN_PASSWORD`. No aparece en respuestas, registros ni actividad. |
| `MAILWAY_BULWARK_BACKEND_URL` | Destino de Traefik para los webmail de sus clientes: la pasarela delante de Bulwark (`http://mailway-bulwark-gw:8080`). |

Y **Stalwart 0.16**: el navegador habla JMAP directamente con el motor. Con
0.15 (o en modo demostración) no se puede elegir, y si el motor vuelve a una
versión anterior los webmail de esos clientes pasan solos a Roundcube.

| Método y ruta | Quién | Descripción |
|---|---|---|
| `GET /api/clients/:id/webmail` | acceso al cliente | `{ motor, enServicio, webmails: [{ hostname, status }], marca }`. `motor` es lo elegido (`roundcube` o `bulwark`); `enServicio`, lo que se sirve de verdad. La administración recibe además `bulwark: { configurado, disponible, motivo, api, motor016 }` (si se puede elegir y, si no, por qué) y `sincronizacion` (como en el resumen, abajo; `null` con Roundcube). |
| `PUT /api/clients/:id/webmail` | administración (también su token de gestión) | `{ motor: 'roundcube' \| 'bulwark' }` → lo mismo que el anterior. |
| `PATCH /api/clients/:id/webmail/marca` | acceso al cliente | `{ nombre?, nombreCorto?, empresa?, privacidadUrl?, avisoLegalUrl?, colorTema?, colorFondo? }` → `{ marca }`. Solo cambian los campos que llegan; un texto vacío vuelve al valor por defecto. |
| `GET /api/settings/correo-web` | administración | Ajustes de toda la instancia: `{ estado: { disponible, motivo, enServicio, motivoServicio }, ajustes: { paraNuevos, calendario, contactos, archivos, relePush }, clientes: { total, conBulwark } }`. |
| `PUT /api/settings/correo-web` | administración | Cualquier parte de `ajustes` → lo mismo. `paraNuevos` es `roundcube` por defecto: los clientes nuevos nacen con Roundcube; solo `bulwark` guardado lo cambia. Elegir `bulwark` exige que se pueda servir ya (`409 bulwark_unavailable`, `409 bulwark_requires_016`) y abre el CORS del motor antes de guardar, como al elegirlo para un cliente; `roundcube` vuelve al valor por defecto. |
| `POST /api/settings/correo-web/todos` | administración | `{ motor: 'roundcube' \| 'bulwark' }` → `{ cambiados, … }`: pasa a todos los clientes de una vez (mismas condiciones que elegirlo para uno). Cada cliente recibe su entrada `client.webmail_changed` en la Actividad y se puede cambiar después en su ficha. |
| `GET\|PUT\|DELETE /api/clients/:id/webmail/marca/imagenes/:hueco` | acceso al cliente | `hueco`: `logoClaro`, `logoOscuro`, `favicon` o `icono`. `GET` devuelve la imagen; `PUT { imagen }` (data URL en base64) → `{ imagen: { tipo, bytes, ancho, alto, actualizada, url } }`; `DELETE` → `{ ok }`. |
| `GET /api/settings/marca-servicio` | administración | Logotipo del servicio (el de quien da el correo, igual para todos los clientes), que firma la bienvenida de Bulwark: `{ nombre, imagenes: { logoClaro, logoOscuro } }`. |
| `GET\|PUT\|DELETE /api/settings/marca-servicio/imagenes/:hueco` | administración | `hueco`: `logoClaro` o `logoOscuro`. Mismas reglas y respuestas que las imágenes de marca de un cliente. |

**Elegir.** Volver a Roundcube se puede siempre. Bulwark exige que
esté disponible (`409 bulwark_unavailable`, con el motivo en `error`) y
Stalwart 0.16 (`409 bulwark_requires_016`); durante la actualización del motor,
`503 engine_maintenance`. Si el CORS del motor está cerrado, elegirlo lo abre
(aplica los ajustes recomendados, sección 2.9) **antes** de guardar la
elección: tarda 15 segundos o más, así que no pongas a esta ruta un tiempo de
espera corto. Si el motor no lo acepta, `502 bulwark_cors_failed` y el cliente
sigue con Roundcube. Cuando ya nadie lo necesita (ningún cliente con Bulwark y
Roundcube para los clientes nuevos), el panel lo cierra en
segundo plano; el vigilante lo vuelve a abrir si hace falta (Bulwark recién
activado, el motor recién migrado). Las rutas de Traefik siguen la elección
en el siguiente sondeo (unos segundos); quien tenga el webmail abierto tendrá
que volver a acceder.

**Clientes nuevos.** `POST /api/clients` y `POST
/api/integrations/clients/ensure` crean el cliente con Roundcube o, si Ajustes → Correo web
ha elegido Bulwark para los nuevos y está disponible con Stalwart 0.16, con
Bulwark. Si nacen con Bulwark, el alta abre antes el CORS del motor, como al
elegirlo, si estaba cerrado (la respuesta puede tardar esos 15 segundos). Si
el motor no lo acepta o está en mantenimiento, el alta no falla: el cliente se crea con
Roundcube, su Actividad lo anota (`client.webmail_fallback`, con el `code`
del motivo) y la administración recibe un aviso («… ha empezado con
Roundcube») que se resuelve al elegirle Bulwark o al pasar a
todos. `client.webmailMotor` en la respuesta dice con cuál ha empezado.

**Traspaso desde Roundcube.** Al pasar un cliente a Bulwark (su
ficha o «todos») se copian al motor en segundo plano, una vez por buzón, su
libreta de Roundcube (con fotos y grupos), sus identidades (nombre,
responder a, CCO) y sus firmas. Repetirlo no duplica nada y lo borrado
después no vuelve; volver a elegir Bulwark reintenta los
fallidos. Si el exportador no responde o el token no coincide, aviso
`roundcube_traspaso` y reintento solo; un buzón que falla 8 veces queda
«fallido» con un aviso en su cliente. Actividad:
`mailbox.roundcube_copied`. Variable opcional del panel:
`MAILWAY_ROUNDCUBE_TRASPASO_URL` (por defecto `http://mailway-webmail:8081`).

**Lo cambiado después en Roundcube.** Lo que el titular crea o cambia en
Roundcube después de la copia (dentro de Bulwark, en `/roundcube/` de su
webmail, o mientras su cliente vuelve a Roundcube) también llega a Bulwark.
Cada acceso a Roundcube de un buzón de un cliente con Bulwark queda anotado, y
volver a elegir Bulwark para un
cliente que venía de Roundcube anota sus buzones ya copiados. Durante los 30
días siguientes al último acceso, el panel pide al exportador, como mucho una
vez por hora y buzón, solo lo cambiado desde la última copia. Lo nuevo se
crea con el mismo identificador fijo (sin repetir un contacto igual a otro
que ya tenga). Lo ya copiado se sustituye por la versión de Roundcube solo si
nadie lo ha cambiado en Bulwark desde la última escritura del
panel, según el motor; si el titular lo cambió, o el motor ya no puede
decirlo, se queda como está, y si cambia sus contactos mientras se escriben,
el panel se para sin escribir encima y lo reintenta a los 5 minutos. Lo que
el titular borró en Bulwark no vuelve, aunque cambie después en
Roundcube, y los borrados en Roundcube no se copian. Un grupo suma los
miembros añadidos y toma el nombre nuevo; quitar un miembro en Roundcube no
se copia, porque Roundcube no deja rastro. En una identidad cambian el
nombre, las firmas, responder a y CCO, nunca la dirección. Sin intentos ni
avisos: lo que falla se vuelve a mirar en una hora. Solo deja actividad si
copia algo (`mailbox.roundcube_copied`, con «lo cambiado después en
Roundcube» y los recuentos de creados y actualizados). Límites: en los
buzones que copió una versión anterior, lo copiado entonces ya no se
actualiza (solo lo creado después), y si el titular borró en Bulwark
alguno de los últimos elementos de esa copia y después lo cambió en
Roundcube, puede volver. Un contacto que coincidió con uno que el titular ya
tenía no se sigue. Stalwart no admite encadenar las identidades al estado
del motor, así que un cambio del titular en el mismo instante en que escribe
el panel podría perderse.

**Remitente y ajustes.** El nombre del remitente (la identidad JMAP de cada
buzón) sigue al nombre visible del panel al cambiarlo y al pasar el cliente
a Bulwark, con la regla de `mailway_perfil`: lo que el titular
escribió en el correo web se respeta. Tras actualizar dispositivos en un
cambio de dominio, el panel traslada los ajustes y plantillas de Bulwark del
usuario anterior al nuevo (Actividad: `mailbox.webmail_settings_moved`)
mientras la dirección anterior siga en la cuenta.

**Bienvenida.** Al pasar un cliente de Roundcube a Bulwark se anota
cuándo (`bulwark_desde`; elegirlo otra vez no mueve la fecha). Cada buzón que
ya existía entonces ve, la primera vez que accede, una guía («Hemos renovado
tu correo web»): redactar, buscar, ordenar, calendario y contactos si la
política los deja, los atajos de teclado (en el ordenador) y Configuración
(firma, ausencia, tema). Los demás buzones ven la misma guía con «Te damos la
bienvenida a tu correo», en lugar del aviso de Bulwark, que queda oculto. Se
muestra una sola vez por buzón (cerrarla o terminarla cuenta) y la firma el
logotipo del servicio, que se sube en Ajustes → Correo web; sin uno propio,
«Mailway» con el símbolo de Nubimio, que el script lleva en vector.
Cualquier buzón puede repasarla desde Configuración → «Guía del correo», que
no la anota otra vez.

**Sesión.** Como en Roundcube, Bulwark cierra la sesión con un
aviso cuando la contraseña deja de valer (cambiada en «Mi buzón» o buzón
suspendido), en todas las pestañas y sin reintentar con la anterior, y tras
30 minutos sin actividad si no se marcó «Recordarme». Un navegador en un
idioma que Bulwark no tiene lo ve en español.

**Nubimio en Bulwark.** Bajo el formulario de acceso, «Correo
gestionado por» y el logotipo de Nubimio (enlace a nubimio.com). En
Configuración, después de «Acerca de», su bloque: el logotipo (enlace a
nubimio.com) y, uno debajo de otro, «Guía del correo», «Cambiar
contraseña» (abre «Mi buzón» del cliente), «Soporte» (`hola@nubimio.com`) y
«Usar Roundcube». Es igual para todos los clientes: la
marca de cada uno (nombre, logotipos, web y enlaces legales) sigue en su
pantalla de acceso.

**Roundcube dentro de Bulwark.** Los titulares de un cliente con Bulwark
pueden usar también Roundcube desde el mismo nombre: «Usar Roundcube» (en
Configuración y bajo el formulario de acceso) abre
`https://webmail.<dominio>/roundcube/` y lo recuerda en ese navegador. Dentro
de Roundcube, un enlace discreto «Usar Bulwark» devuelve a Bulwark y olvida la
preferencia; no hay ningún aviso. Mismos buzones permitidos que en Bulwark
(solo los del cliente) y misma marca de Roundcube que el resto de webmail. Lo
que se crea o cambia allí (contactos, grupos, identidades y firmas) se importa
después a Bulwark. El cliente sigue con Bulwark elegido en el panel: no hace
falta tocar nada. La administración lo retira para todos con
`sudo mailway bulwark roundcube off` (`MAILWAY_DISENO_ANTERIOR=0`): `/roundcube/`
redirige a Bulwark y los enlaces «Usar Roundcube» desaparecen.

**Marca.** La edita quien gestiona los dominios propios del cliente (la
administración y los usuarios del cliente, como la marca blanca), y se puede
preparar antes de elegir Bulwark. Campos: `nombre` (hasta 60
caracteres; vacío: el nombre del cliente), `nombreCorto` (30, el de la
aplicación instalada), `empresa` (80, firma la pantalla de acceso) y
`privacidadUrl` y `avisoLegalUrl` (`https://`, sin usuario ni contraseña) y
`colorTema` y `colorFondo` (`#rgb` o `#rrggbb`, los de la aplicación
instalada; vacíos, los de Bulwark). El enlace a «Mi buzón» de la pantalla de
acceso lo pone el panel: el de su panel de marca blanca si está en servicio y,
si no, el de la instancia.

**General y por cliente.** Lo que va por cliente es la elección (la
administración) y la marca (la administración y el propio cliente). Lo que va
para toda la instancia está en **Ajustes → Correo web**: el correo web de
los clientes nuevos (`paraNuevos`, Roundcube por defecto; el que nació con uno
lo conserva aunque cambie el general), pasar a todos de una vez y las
**funciones de los usuarios**: calendario y tareas, contactos, archivos (ocupan
el espacio del buzón) y un relé propio para las notificaciones (`https://`;
vacío, el que aloja Bulwark). Las funciones son para todos porque Bulwark tiene
una sola política para la instancia, no una por dominio.

**Imágenes.** PNG, JPEG o WebP, comprobados por su contenido (no por la
extensión ni el tipo declarado), de hasta 512 KB y entre 16 y 4096 píxeles por
lado. **SVG no**: en el origen del correo web sería código, no una imagen.
Errores: `400 invalid_image`, `400 image_too_large`, `400 image_dimensions`,
`404 brand_slot_not_found` (hueco desconocido) y `404 brand_image_not_found`
(`GET` de un hueco vacío). El panel las sube a Bulwark con un nombre que sale
de su contenido (`domain__mw-<hash>__<hueco>.<ext>`, servido por Bulwark en
`/api/admin/branding/`): cada versión tiene su dirección, así que ni el
navegador ni Bulwark se quedan con la anterior, y la que ya no se usa se
retira.

**Sincronización con Bulwark.** El panel deja en Bulwark la marca de cada
webmail en servicio de esos clientes y la política de Mailway (sin
complementos, temas de usuario, apps propias en la barra ni depuración; con
las funciones de Ajustes → Correo web: por defecto, calendario y
contactos sí y archivos no). Se lanza en segundo plano al elegir el correo web,
al cambiar la marca o una imagen y cuando un webmail del cliente entra en
servicio o sale; ninguna ruta la espera. Solo escribe si algo difiere de lo
guardado (si la huella de lo deseado no ha cambiado no se conecta, salvo una
revisión cada 6 horas que repone la marca si alguien la ha tocado) y usa una
sola sesión de administración para todo el proceso, porque Bulwark limita los
inicios de sesión. Si falla, el vigilante la reintenta con espera creciente
(de 1 a 30 minutos, o lo que pida Bulwark) y, al tercer fallo seguido, abre el
aviso `bulwark_marca`; mientras tanto esos webmail muestran la marca de la
instancia. Un cliente cuya marca Bulwark descartaría se queda con la de la
instancia sin afectar a los demás. La actividad (`bulwark.synced`) anota solo
recuentos (webmail, imágenes subidas y retiradas), nunca nombres ni
direcciones.

**Rutas de Traefik.** Cada webmail propio de un cliente con el correo web
nuevo va al servicio `mailway-bulwark` (`MAILWAY_BULWARK_BACKEND_URL`) mientras
Bulwark esté disponible y el motor sea 0.16 (la última versión que el panel
ha visto responder); si no, a `mailway-webmail` (Roundcube), como los de los
demás clientes: un nombre nunca se queda sin destino.

**Vigilancia.** En cada vuelta del vigilante (cada minuto), salvo durante el
mantenimiento del motor, el panel comprueba `GET /api/health` de Bulwark: dos fallos seguidos abren el
aviso crítico `bulwark_salud` (una instalación a medias, con alguna variable
sin poner, lo abre como advertencia), que se cierra solo al responder.
`GET /api/dashboard/admin` incluye `bulwark`: `null` si no está configurado y,
si lo está, `{ disponible, motivo, enServicio, salud: { ok, detalle },
clientes, sincronizacion: { pendiente, aplicadaEn, error, reintentarDesde,
clavesFijadas } }`. `clavesFijadas` son ajustes fijados a mano en la
configuración de Bulwark, que tapan los del despliegue.

**Actividad.** `client.webmail_changed` (`{ webmail, previous, corsApplied? }`),
`client.webmail_brand_updated` (`{ fields }`),
`client.webmail_brand_image_updated` (`{ image, type, size }`),
`client.webmail_brand_image_removed` (`{ image }`) y, si se abre o cierra el
CORS, `engine.recommended_applied` con `permissiveCors`.

---

## 8. Otras plataformas

Cualquier aplicación (Railway, Vercel, un VPS, un script) puede enviar correo
con Mailway de dos formas:

- **SMTP** con una contraseña de aplicación del buzón remitente:
  `SMTP_HOST=mail.miempresa.com`, `SMTP_PORT=587` (STARTTLS) o `465`
  (SSL/TLS), usuario = dirección completa del buzón.
- **API HTTP** con una clave `mw_…`:
  `POST https://panel.miempresa.com/v1/send` ([API.md](API.md)).

En los dos casos, al crear la credencial el panel entrega el `.env` y el código
de Node, Laravel y Django listos para copiar (sección 2.6 y
[API.md](API.md#21-variables-listas-para-copiar)), con los mismos nombres de
variables que Skyway.

Y cualquier sistema puede **gestionar** el correo con un token de gestión y
las rutas de la sección 2. Flujo típico de una integración que da correo a sus
propios clientes:

```bash
BASE=https://panel.miempresa.com; AUTH="Authorization: Bearer $TOKEN"
# 1. Cliente idempotente por referencia externa
curl -s -H "$AUTH" -H 'Content-Type: application/json' -X POST "$BASE/api/integrations/clients/ensure" \
  -d '{"externalRef":"crm:cuenta:4821","name":"Acme S.L."}'
# 2. Dominio (con DNS automático si hay cuenta de Cloudflare)
curl -s -H "$AUTH" -H 'Content-Type: application/json' -X POST "$BASE/api/domains" \
  -d '{"clientId":"cli_…","domain":"acme.es","autoDns":true}'
# 3. Cuando la propiedad esté comprobada: buzón y enlace de configuración
curl -s -H "$AUTH" -H 'Content-Type: application/json' -X POST "$BASE/api/mailboxes" \
  -d '{"domainId":"dom_…","localPart":"ana","displayName":"Ana Pérez"}'
curl -s -H "$AUTH" -H 'Content-Type: application/json' -X POST "$BASE/api/mailboxes/mbx_…/setup-links" \
  -d '{"ttlHours":72}'
```

---

## 9. Formularios de contacto para webs estáticas

Una web estática (sin servidor propio: Netlify, GitHub Pages, un HTML en
cualquier alojamiento) puede tener un formulario de contacto sin guardar
ninguna clave secreta: el cliente crea un **formulario** en el panel
(**Formularios**) y pega en su web un fragmento HTML con una **clave pública**
`mwf_…`. Cada envío llega a un buzón del propio cliente.

### 9.1 Gestión (panel o token de gestión)

| Método y ruta | Descripción |
|---|---|
| `GET /api/forms?clientId=` | `{ forms }`. Un usuario de cliente solo ve los suyos (el filtro `clientId` solo lo usa la administración). |
| `POST /api/forms` | `{ name (2–60), recipientMailboxId, allowedOrigins (1–10), subject? (1–150), turnstileSiteKey?, turnstileSecret?, clientId? }` → `{ form }`. |
| `PATCH /api/forms/:id` | `{ name?, allowedOrigins?, subject?, enabled?, turnstileSiteKey?, turnstileSecret? }` → `{ form }`. Con `turnstileSiteKey: null` (o `turnstileSecret: null`) se retira Turnstile; un secreto omitido se conserva. El buzón destinatario no cambia: para otro buzón, crea otro formulario. |
| `DELETE /api/forms/:id` | Elimina el formulario y retira su credencial SMTP del motor → `{ ok }`. |

`form`: `{ id, clientId, name, publicKey, recipientMailboxId, recipientEmail,
allowedOrigins, subject, turnstile: { siteKey } | null, enabled,
submissionsCount, lastSubmissionAt, createdAt, updatedAt, endpoint,
embedHtml }`. `endpoint` es `<panel>/forms/<publicKey>` y `embedHtml`, el
fragmento listo para pegar; los dos se pueden volver a consultar cuando se
quiera (la clave es pública). El secreto de Turnstile no se devuelve nunca.

Reglas del alta:

- El **buzón destinatario** debe ser del mismo cliente
  (`400 recipient_other_client`), estar activo (`400 mailbox_suspended`) y
  estar en un dominio con la **propiedad comprobada**
  (`409 domain_ownership_pending`), también para la administración: los
  mensajes salen con el remitente de ese dominio.
- **Orígenes permitidos**: de 1 a 10, solo `https://` y sin comodines
  (`400 invalid_origin`). Se guardan como los envía el navegador en la
  cabecera `Origin`: `https://www.acme.es/contacto` se queda en
  `https://www.acme.es`, y se puede escribir sin el esquema. `www.acme.es` y
  `acme.es` son orígenes distintos y el servidor no amplía la lista por su
  cuenta; el panel propone añadir la otra variante («¿Añadir también
  https://www.acme.es?») cuando solo figura una.
- **Turnstile** (opcional): la clave de sitio y la secreta, las dos o
  ninguna (`400 turnstile_incomplete`). El secreto se guarda cifrado.
- Máximo **20 formularios por cliente** (`409 form_limit`); las altas del
  mismo cliente van en fila, así que las simultáneas no superan el máximo.
- Cliente suspendido: `400 client_suspended`.
- Cada formulario envía con una **contraseña de aplicación propia** del buzón
  (como las claves de API), que no cuenta para el máximo de 25 del titular y
  se retira al eliminarlo. Un buzón que recibe formularios no se puede
  eliminar (`409 mailbox_in_use`).
- Actividad: `form.created`, `form.updated` y `form.deleted`, con el cliente
  afectado y sin secretos (de Turnstile solo consta `configurado` o
  `retirado`).

### 9.2 El fragmento para la web

```html
<form action="https://panel.miempresa.com/forms/mwf_…" method="post" data-mailway-form="mwf_…">
  <p>
    <label for="mw-nombre-x">Nombre</label>
    <input id="mw-nombre-x" name="nombre" type="text" autocomplete="name" required maxlength="200">
  </p>
  <p>
    <label for="mw-email-x">Correo electrónico</label>
    <input id="mw-email-x" name="email" type="email" autocomplete="email" required maxlength="254">
  </p>
  <p>
    <label for="mw-mensaje-x">Mensaje</label>
    <textarea id="mw-mensaje-x" name="mensaje" rows="6" required maxlength="5000"></textarea>
  </p>
  <!-- Campo trampa: las personas no lo ven; si llega relleno, el envío se descarta. -->
  <div aria-hidden="true" style="position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden">
    <label for="mw-web-x">No rellenes este campo</label>
    <input id="mw-web-x" name="mw_web" type="text" tabindex="-1" autocomplete="off">
  </div>
  <button type="submit">Enviar</button>
  <p data-mailway-estado role="status" aria-live="polite"></p>
</form>
<script src="https://panel.miempresa.com/forms/widget.js" data-form="mwf_…" defer></script>
```

- Los textos, el diseño y los campos se pueden cambiar: **todos los campos**
  llegan en el mensaje (hasta 30, de hasta 5000 caracteres cada uno). Los
  campos `email` (o `correo`) y `nombre` (o `name`) se usan para «Responder a».
- Con Turnstile, el fragmento incluye además
  `<div class="cf-turnstile" data-sitekey="…" data-language="es"></div>` y el
  script `https://challenges.cloudflare.com/turnstile/v0/api.js`.
- **`/forms/widget.js`** (sin dependencias, ES5): envía el formulario sin
  recargar la página (`application/x-www-form-urlencoded`, sin cookies),
  desactiva el botón mientras tanto, escribe el resultado en la región
  `role="status"` y vacía el formulario al terminar. Muestra en español el
  motivo de los errores (`400`) o un texto según el código (`403`, `404`,
  `413`, `429`, red). Tras cada intento reinicia Turnstile (cada token sirve una
  vez). Si el navegador no tiene `fetch`, no hace nada y el formulario se envía
  de forma nativa.
- **Sin JavaScript**: el envío nativo recibe una página en español con el
  resultado y un enlace para volver a la web.

### 9.3 Ruta pública `POST /forms/:clave`

Admite `application/x-www-form-urlencoded` (el de un formulario HTML; no
`multipart/form-data`), `application/json` y JSON en `text/plain`. Con
`Accept: application/json` responde `{ ok: true }`; si el navegador pide
HTML, una página.

Por orden:

1. Límite general: 60 peticiones por minuto e IP.
2. La clave debe existir (`404 form_not_found`) y la cabecera `Origin` estar en
   la lista del formulario (`403 origin_not_allowed`; sin `Origin`, también).
3. Formulario desactivado: `403 form_disabled`; cliente o buzón suspendidos:
   `403 form_unavailable`.
4. Tamaño máximo de 32 KB (`413`), 30 campos (`400 too_many_fields`) de
   5000 caracteres (`400 field_too_long`), una dirección de correo válida si
   se indica (`400 invalid_email`) y algún contenido (`400 empty_submission`).
   Estos errores no gastan el cupo de la IP.
5. Límite por IP: **5 envíos cada 10 minutos** en cada formulario
   (`429 rate_limited`).
6. **Campo trampa** `mw_web` relleno: responde `200 { ok: true }` sin enviar
   nada (el robot no aprende que lo han descartado).
7. **Turnstile**, si está configurado: el token (`cf-turnstile-response`) es
   obligatorio (`400 turnstile_required`) y se comprueba con Cloudflare,
   incluido que el `hostname` que devuelve sea el de un origen permitido
   (`400 turnstile_failed`). Si Cloudflare no responde,
   `503 turnstile_unavailable`.
8. Límite por formulario: **20 mensajes por hora** (`429 rate_limited`) y
   **200 al día** (UTC; `429 daily_limit_reached`, con un texto para el
   visitante sin detalles del plan). Ese cupo diario es **propio de cada
   formulario y no gasta el de la API del plan**: el `Origin` se falsea con
   curl, y si los formularios gastaran el cupo de `/v1/send`, cualquiera
   podría dejar al cliente sin sus envíos transaccionales (códigos de un solo
   uso, recuperación de contraseña) hasta el día siguiente. Con el máximo de
   20 formularios, acota lo que puede llegar a los buzones del cliente.
9. Envío al buzón destinatario. Si el servidor de correo lo rechaza,
   `502 send_failed` (el intento queda en el historial y cuenta para el cupo
   del formulario).

**CORS solo en esta ruta**: la respuesta (también la de error, para que la web
lea el motivo) lleva `Access-Control-Allow-Origin` con el origen de la
petición si está en la lista, y `Vary: Origin`; la petición previa (`OPTIONS`)
responde `204` con `POST`, `Content-Type` y `Accept`, o `403` a un origen no
permitido. El resto de la API no responde con CORS.

### 9.4 El mensaje que recibe el cliente

- **De**: el propio buzón destinatario, con el nombre «<formulario> (formulario
  web)». Nunca la dirección que escribe el visitante: sería suplantarla y el
  mensaje no pasaría SPF ni DMARC. Así sale firmado con el DKIM del dominio.
- **Para**: el buzón destinatario. No se puede enviar a otras direcciones.
- **Responder a**: la dirección del visitante, si es válida (sin saltos de
  línea, comas ni comillas), con su nombre saneado.
- **Asunto**: el del formulario; el visitante no lo elige.
- **Cuerpo**: solo texto, con cada campo en una línea (o en un bloque si tiene
  varias), el origen y la hora en UTC. Sin los campos de control (trampa y
  Turnstile). Cabecera `X-Web-Form: mwf_…` para filtrar.
- Queda en el historial de envíos (`GET /api/messages`, con
  `source: "form"`, que se conserva aunque el formulario se elimine, y
  `formId`) y suma en el contador del formulario.

---

## 10. Cambio de dominio

Un cliente pasa de `@dominio.es` a `@dominio2.es` en tres pasos: **preparar**
dominio2.es, **pasar** a él y, cuando el operador quiera, **dar de baja**
dominio.es. Hasta la baja siempre se puede **volver**; antes de pasar, se puede
**cancelar**. Se conserva todo: el correo, las contraseñas, las contraseñas de
aplicación, las claves de API, los formularios, los alias y, en el webmail,
los contactos, las firmas y las preferencias. Dentro del motor el buzón no se
copia: solo cambian sus direcciones y, al actualizar los dispositivos, su
usuario.

### 10.1 Cómo funciona

- **Preparar.** Se crea el cambio (y dominio2.es, si no existía). En cuanto se
  prueba la propiedad de dominio2.es (TXT `_mailway`, MX hacia aquí o
  escritura en una zona activa de Cloudflare: la propiedad no se hereda nunca),
  cada buzón y alias recibe también `local@dominio2.es` y se recarga el
  directorio del motor (**pre-recepción**): desde ese momento lo que llega a
  cualquiera de las dos direcciones entra en el mismo buzón, así que el MX de
  dominio2.es puede cambiarse cuando se quiera. Si el cliente tenía un webmail
  con su marca en el dominio viejo (`webmail.dominio.es`), se crea el mismo
  nombre en el nuevo. La preparación avanza sola (vigilante, cada 2 minutos)
  y con `POST …/check`.
- **Pasar.** El correo sale ya como `@dominio2.es` (la dirección nueva pasa a
  ser la principal) y la vieja sigue recibiendo. Las filas de buzones y alias
  se mudan al dominio nuevo; los alias se renombran en el motor. Los buzones
  conservan su **usuario del motor** anterior (`login`), así que los móviles
  siguen conectando: quedan «Pendiente de actualizar dispositivos»
  (`loginPending`). Los destinos de los alias de toda la instancia y los
  orígenes de los formularios (se añaden los de dominio2.es) se actualizan, y
  el webmail nuevo pasa a ser el principal en cuanto está activo. Los alias que
  reenvían a un buzón que se muda se vuelven a escribir en el motor con el
  buzón como miembro (por id): un reenvío que el motor guardaba por dirección
  (creado cuando dominio.es aún no tenía la propiedad comprobada, p. ej. desde
  otro cliente) saldría a Internet tras la baja.
- **Actualizar dispositivos.** Cada persona cambia su usuario a la dirección
  nueva con un toque desde «Mi buzón», desde su enlace de configuración o desde
  el panel (`POST /api/mailboxes/:id/login-update`). La contraseña no cambia.
- **Volver.** Las direcciones vuelven a dominio.es como principal. Quien ya
  actualizó sus dispositivos sigue entrando con su usuario nuevo: no se rompe
  ningún dispositivo. En los destinos de los alias solo se deshace lo que
  escribió «Pasar» (y lo que se creó después con la dirección nueva de un buzón
  del cambio): un reenvío que ya apuntaba a `ana@dominio2.es` antes de pasar se
  queda como estaba. Si el MX de dominio.es apuntaba aquí al pasar y desde
  entonces se ha llevado a otro sitio (el paso previo a la baja), volver
  responde `409 migration_old_mx_elsewhere`: el correo saldría otra vez como
  `@dominio.es` y las respuestas no llegarían a estos buzones. Se vuelve a
  apuntar el MX aquí y se repite.
- **Dar de baja.** A quien no actualizó se le cambia el usuario (sus
  dispositivos dejarán de conectar hasta que lo cambien), se quitan las
  direcciones `@dominio.es`, el dominio y sus claves DKIM salen del motor y la
  fila y el webmail viejo, del panel. Exige que el MX de dominio.es ya no
  apunte a este servidor (sección 10.4). Mantén dominio.es registrado al menos
  uno o dos años: quien lo registrara recibiría el correo que aún se envíe a las
  direcciones antiguas.

Mientras dura el cambio no se crean buzones ni alias en dominio.es, ni en
dominio2.es hasta pasar (`409 domain_migrating`): el conjunto que se muda es
fijo desde la creación. Ningún dominio puede estar en dos cambios abiertos, y
un cambio abierto no se borra con `DELETE /api/domains/:id`.

**Con Stalwart 0.16** el comportamiento es el mismo, con dos diferencias que
no cambian la API: la dirección principal de un buzón es el nombre de su
cuenta, así que tras «Pasar» la principal en el motor (la que usa, por
ejemplo, para las identidades de JMAP) sigue siendo la anterior hasta
actualizar los dispositivos, aunque la nueva ya recibe y se puede usar como
remitente; y los destinos de los alias son direcciones,
de modo que al quitar una dirección (la baja) los alias que la tenían pasan a
la nueva. Tras actualizar los dispositivos, la 0.16 sigue aceptando el
usuario anterior hasta la baja, porque es un alias de la misma cuenta con la
misma parte local. La recepción en otro proveedor todavía no se escribe en
la 0.16 (el panel lo avisa).

**Con el motor en mantenimiento** (su cambio de versión) no se crea ningún
cambio ni se pasa, se vuelve, se cancela o se da de baja, y no se actualiza
ningún usuario: `503 engine_maintenance`. `POST …/check` devuelve el estado
sin avanzar. A la inversa, el motor no se puede migrar de versión con un
cambio sin terminar o con buzones que siguen con el usuario anterior: el
instalador lo explica y no empieza.

### 10.2 Estados

```
preparando ⇄ listo ──Pasar──▶ pasando ──▶ pasado ──Dar de baja──▶ dando_de_baja ──▶ dado_de_baja
     └──Cancelar──▶ cancelada               └──Volver──▶ volviendo ──▶ listo
```

- `listo` = las compuertas que bloquean están bien en la última evaluación;
  «Pasar» las vuelve a medir siempre.
- `pasando`, `volviendo` y `dando_de_baja` se guardan antes de empezar. Si algo
  falla, queda `error` y la acción se repite tal cual («Reintentar»): todas son
  idempotentes. Ningún estado con error se queda sin salida: desde `pasando` o
  `volviendo` con error se puede volver **o cancelar** (cancelar vuelve antes a
  dominio.es), y desde `dando_de_baja` con error se repite la baja
  (`puedeDarDeBaja`). Si el panel se reinicia a mitad, el cambio queda con el
  error «Interrumpido por un reinicio del panel. Pulsa «Reintentar».» y no se
  reanuda solo. Si el reinicio corta la creación mientras se da de alta
  dominio2.es, el cambio queda sin destino y con un error que lo explica:
  crearlo otra vez con el mismo origen y destino lo termina (`200`), o se
  cancela.
- Una cancelación que falla a mitad (o que corta un reinicio) deja el cambio
  en `preparando`, con `error` y sin la pre-recepción dada por hecha
  (`recepcionPreparada: false`): la preparación la rehace en su siguiente
  vuelta y «Cancelar» se puede repetir.
- Finales: `dado_de_baja` y `cancelada`.

**Compuertas para pasar** (`compuertas[]` de la vista): `motor` (el servidor de
correo responde), `cliente` (no está suspendido), `propiedad` (de dominio2.es),
`recepcion` (pre-recepción hecha) y `dns` (dominio2.es activo: MX hacia aquí,
SPF y DKIM) bloquean; `webmail` (el webmail nuevo activo) solo informa y solo
aparece si había webmail con la marca en el dominio viejo.

### 10.3 Rutas

Todas exigen acceso al cliente del cambio. `?soloCliente=1` limita las cuentas
de Cloudflare a las del cliente y aplica sus reservas, igual que
`POST /api/domains`. Las acciones de un cambio creado por Skyway
(`origen: "skyway"`) solo se hacen con el token de gestión de la
administración, que es el que usa Skyway; con la sesión del panel o con un
token creado por un usuario del cliente: `409 migration_managed_externally`.
Las de las personas (actualizar dispositivos) se permiten siempre.

Crear otra vez el mismo cambio (mismo origen y destino) lo devuelve con `200`,
pero Skyway (`origen: "skyway"`) solo recupera el suyo: si el cambio abierto se
lleva desde el panel, o es de otro proyecto (otra `referenciaExterna`), `409
migration_exists`. El panel podría pasarlo por su cuenta y dejar a Skyway sin
salida. Con el token de la administración, el plan ya da ese bloqueo para un
cambio que se lleva desde el panel.

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `POST /api/domain-migrations/plan` | `{ fromDomainId, toDomain }` | `PlanCambioDominio`, sin efectos |
| `POST /api/domain-migrations` | `{ fromDomainId, toDomain, autoDns? (true), origen? (panel\|skyway, skyway solo con el token de la administración), referenciaExterna? (≤ 200) }` | `201` con la vista; `200` si ya había un cambio abierto con el mismo origen y destino (Skyway reintenta; si un reinicio cortó la creación, la termina) |
| `GET /api/domain-migrations?clientId=&domainId=` | — | `{ migraciones: CambioDominioVista[] }` (un cliente, solo los suyos) |
| `GET /api/domain-migrations/:id` | — | Vista |
| `POST /api/domain-migrations/:id/check` | `{}` | Mide dominio2.es, avanza la preparación y devuelve la vista |
| `POST /api/domain-migrations/:id/mx` | `{}` | Con Cloudflare y la pre-recepción hecha: reemplaza el MX de dominio2.es por el de este servidor y crea a la vez el SPF y el DMARC que Cloudflare aplaza mientras el correo está en otro proveedor (como «Hacer el cambio» en la ficha del dominio); el resto de conflictos se conserva |
| `POST /api/domain-migrations/:id/switch` | `{}` | Pasar (desde `listo`, o `pasando` para reintentar; en `pasado` no hace nada) |
| `POST /api/domain-migrations/:id/rollback` | `{}` | Volver (desde `pasado`, o desde `pasando`/`volviendo` con error). Desde `pasado`, `409 migration_old_mx_elsewhere` si el MX de dominio.es se ha llevado a otro sitio desde que se pasó |
| `POST /api/domain-migrations/:id/cancel` | `{}` | Cancelar (desde `preparando` o `listo`, o desde `pasando`/`volviendo` con error: antes vuelve a dominio.es) |
| `POST /api/domain-migrations/:id/retire` | `{ confirm: "dominio.es" }` | Dar de baja (desde `pasado`, o `dando_de_baja` para reintentar) |
| `POST /api/domain-migrations/:id/setup-links` | `{}` | `{ enlaces: [{ mailboxId, email, url, expiresAt }] }`: un enlace de configuración de 7 días, sin contraseña, por persona pendiente («Mensaje para tu equipo»); los buzones que usa una aplicación de Skyway no llevan enlace (los actualiza Skyway) |
| `POST /api/mailboxes/:id/login-update` | `{}` | `{ mailbox }`: el usuario del buzón pasa a ser su dirección (idempotente). Con contraseñas de aplicación `skyway:*`, solo con el token de gestión de la administración |

Al crear con `autoDns` (por defecto) y una zona de Cloudflare utilizable, se
crea **solo lo que falta** en dominio2.es: el MX únicamente si no había ninguno
(un dominio sin MX no recibe correo de nadie, y la pre-recepción llega en la
misma petición). Si dominio2.es ya recibe correo en otro proveedor
(`hacia.recibeEnOtroProveedor`), el MX se cambia aparte, después de la
pre-recepción: `POST …/mx` o, sin Cloudflare, a mano. Los A, AAAA y CNAME que
el cambio crea en Cloudflare se devuelven en `nombresCloudflare` (Skyway los
reserva para el proyecto). La lista puede crecer después de crear el cambio (el
CNAME del webmail nuevo al probarse la propiedad, `POST …/mx`): quien la
reserve tiene que volver a leerla en cada `GET` o `check`.

`PlanCambioDominio`: `{ desde: { domainId, domain }, hacia: { domain, existe,
domainId }, buzones: [{ id, de, a, usadoPorApps, appsManuales }], alias: [{ id,
de, a }], formularios: [{ id, name, origenesNuevos }], webmail: { viejo, nuevo
}, avisos, bloqueos, propiedad }`. Con `bloqueos` no vacío, la creación responde con el código del
primero. `propiedad` es el TXT (`{ type, name, content }`) que falta para
demostrar que dominio2.es es del cliente (bloqueos `domain_ownership_required` o
`domain_ownership_unchecked`), o `null`. En cada buzón, `usadoPorApps` son los nombres de sus contraseñas de
aplicación activas `skyway:*` y `appsManuales`, los de las demás activas
(creadas a mano en el panel, en «Mi buzón» o por un programa con un token),
por fecha de creación; las revocadas no aparecen, y en `appsManuales`
tampoco las que dejó sin valor una actualización del motor (`invalidatedAt`,
sección 2.6: hay que crearlas de nuevo de todos modos). Avisos: `apps_smtp`
(buzones con contraseñas de aplicación `skyway:*`), `apps_manuales` (buzones
con contraseñas creadas a mano: tras actualizar su usuario o dar de baja
dominio.es, las aplicaciones que las usan tienen que entrar con la dirección
nueva, y nadie las pone al día; no bloquea), `whitelabel_limit` (no cabe el
webmail nuevo) y `domain_hosts_instance` (el dominio viejo aloja la instancia
y no se podrá dar de baja desde aquí).

`CambioDominioVista`: `{ id, clientId, origen, referenciaExterna, desde: {
domainId, domain }, hacia: { domainId, domain, cloudflare,
recibeEnOtroProveedor }, estado, paso, error, recepcionPreparada, compuertas,
puedePasar, puedeVolver, puedeCancelar, puedeDarDeBaja, bloqueosBaja, buzones:
{ total, pendientes, lista: [{ id, email, login, pendiente, usadoPorApps,
appsManuales }] }, alias: { total }, webmail: { viejo, nuevo },
nombresCloudflare, avisos, fechas: { creado, listo, pasado, terminado },
creoDestino }`. `bloqueosBaja` dice, sin consultar la red, lo que impide la
baja (apps SMTP pendientes e instancia); el MX se mide al pulsar. `usadoPorApps`
y `appsManuales`, como en el plan. En `avisos`, mientras el cambio no esté
dado de baja ni cancelado: `apps_smtp` y `apps_manuales` cuentan solo los
buzones pendientes (`pendiente`: su usuario del motor, `login`, no es su
dirección); un buzón ya actualizado sigue nombrando sus `appsManuales` en la
lista, porque sus aplicaciones también tienen que entrar ya con la dirección
nueva. Un pendiente entra con su usuario de dominio.es tras «Pasar», o con
el de dominio2.es si lo actualizaron antes de un «Volver», y `apps_manuales`
lo dice en cada sentido: tras «Pasar», que al actualizar su usuario o en la
baja sus aplicaciones tienen que entrar con la dirección nueva; tras un
«Volver», que siguen funcionando, que cancelar o actualizar su usuario las
obliga a volver a la dirección de dominio.es y que volver a pasar no cambia
nada. `apps_manuales` no bloquea la baja ni cambia `puedeDarDeBaja`: Skyway
pone al día las de sus servicios si las encuentra en sus variables, y las de
fuera las cambia quien las configuró. `creoDestino` indica que dominio2.es lo
dio de alta este cambio: cancelar lo elimina si no tiene buzones ni alias
propios.

### 10.4 Condiciones de la baja y de la cancelación

**Dar de baja** (`POST …/retire`):

- `confirm` tiene que ser exactamente dominio.es (`400 confirm_mismatch`);
- ningún buzón pendiente puede tener contraseñas de aplicación `skyway:*`
  activas (`409 mailbox_used_by_app`): una aplicación de Skyway envía con el
  usuario anterior, y es Skyway quien lo actualiza, cambia sus variables y la
  vuelve a desplegar. Las creadas a mano no bloquean (aviso `apps_manuales`):
  tras la baja, quien las use tiene que entrar con la dirección nueva;
- dominio.es no puede alojar el servidor de correo, el panel ni el webmail de
  la instancia (`409 domain_hosts_instance`);
- el MX de dominio.es, medido en ese momento, no puede apuntar a este servidor
  (`409 migration_old_mx_here`); sin MX, tampoco su A o AAAA. Un MX nulo
  («0 .») o un MX a otro sitio dejan continuar. Si el DNS no se puede consultar:
  `503 dns_unknown`. Si acabas de cambiar el MX, espera al menos un día: algunos
  servidores tardan en ver el cambio.

**Cancelar** (`POST …/cancel`): si los buzones ya tienen sus direcciones de
dominio2.es (pre-recepción) y su MX apunta aquí, `409 migration_new_mx_here`,
tanto si el cambio creó dominio2.es como si ya existía: quitar las direcciones
haría rechazar el correo que ya llega. Sin DNS, `503 dns_unknown`. Si un
buzón con contraseñas de aplicación `skyway:*` entra con su usuario de
dominio2.es (se actualizó antes de un «Volver»), cancelar lo devolvería a
dominio.es y la aplicación dejaría de enviar: solo se cancela con el token de
gestión de la administración (Skyway, que después actualiza sus variables y la
vuelve a desplegar); con la sesión del panel, `409 mailbox_used_by_app` (se
revocan antes esas contraseñas y la aplicación se vuelve a conectar después).
Estas comprobaciones no cambian nada del cambio.

Las contraseñas de aplicación con nombre `skyway:…` son de Skyway: el panel y
«Mi buzón» no las crean (`400 app_password_name_reserved`); con un token, sí.

### 10.5 Reserva del dominio dado de baja

Tras la baja, el TXT de verificación y quizá el MX de dominio.es siguen en su
DNS, y bastarían para que otro cliente «probara» la propiedad. Por eso un
dominio dado de baja en un cambio de dominio queda **reservado a su cliente**:
solo él o la administración (sin `soloCliente`) pueden volver a darlo de alta;
otro cliente recibe `409 domain_reserved`.

### 10.6 Códigos de error

| Código | Cuándo |
|---|---|
| `409 migration_exists` | El origen o el destino ya están en otro cambio abierto, o Skyway pide el mismo cambio y no es suyo |
| `400 migration_same_domain` | El dominio nuevo es el mismo |
| `400 migration_related_domains` | Uno de los dos dominios es subdominio del otro |
| `409 migration_destination_in_use` | dominio2.es ya es del cliente y tiene buzones o alias |
| `409 migration_state` | La acción no está disponible en el estado actual |
| `409 migration_not_ready` | Al pasar, alguna compuerta que bloquea no se cumple (el mensaje dice cuál) |
| `409 migration_collision` | Una parte local ya existe en dominio2.es |
| `409 migration_managed_externally` | Cambio de Skyway pedido sin el token de gestión de la administración |
| `409 migration_old_mx_here` / `409 migration_new_mx_here` | MX que apunta aquí (baja / cancelación) |
| `409 migration_old_mx_elsewhere` | Al volver, el MX de dominio.es ya no apunta aquí (y al pasar sí) |
| `503 dns_unknown` | No se pudo consultar el DNS para comprobar el MX |
| `409 domain_migrating` | Alta de buzón o alias, o borrado del dominio, durante el cambio |
| `409 domain_hosts_instance` | El dominio viejo aloja la instancia |
| `409 mailbox_used_by_app` | Buzón usado por una aplicación de Skyway: al actualizarlo sin el token de la administración, al cancelar sin él si entra con su usuario de dominio2.es, y en la baja siempre que esté pendiente (también con token: Skyway lo actualiza antes) |
| `400 app_password_name_reserved` | Contraseña de aplicación `skyway:…` creada desde el panel o «Mi buzón» |
| `409 mailbox_login_updating` | Hay un cambio de usuario del buzón a medias; vuelve a intentarlo en unos minutos |
| `503 engine_maintenance` | El motor está cambiando de versión: crear, pasar, volver, cancelar, dar de baja y actualizar un usuario esperan a que termine |
| `400 confirm_mismatch` | `confirm` no coincide con el dominio |
| `403 token_required` | `origen: "skyway"` sin el token de gestión de la administración |

También se reutilizan `domain_exists`, `domain_reserved`, `domain_www`,
`plan_limit_reached`, `ownership_required`, `domain_ownership_required`,
`domain_ownership_unchecked`, `client_suspended`,
`mailbox_exists`, `cloudflare_unavailable`, `cloudflare_error` (Cloudflare no
acepta el MX en `POST …/mx`) y los `engine_*` (con `503 engine_unreachable` si
el motor no responde); en las acciones (pasar, volver, cancelar y dar de baja),
un fallo del motor deja el cambio con `error`.
