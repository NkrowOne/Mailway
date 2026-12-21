# Stalwart 1.x: lo que cambia para Mailway

Investigación del 18 de diciembre de 2026 para la fase 2 de
[EXPLORACION-CORREO.md](../EXPLORACION-CORREO.md) (paso de Stalwart 0.16 a
1.x). No cambia código. Fuentes: `stalwart-migrate` (README,
`SCHEMA_CHANGES.md`, `CHANGELOG.md` y binario v1.1.0), el código de Stalwart
v1.3.1, su registro de cambios y la imagen
`stalwartlabs/stalwart:v1.3.1` arrancada y probada (también una migración
real de 0.16.27 a 1.3.1 con la herramienta). Las líneas citadas son de
`server/src/engine/stalwart016.ts` en esa fecha, salvo que se diga otra cosa.

## 0. Resumen

- **No se puede subir en sitio**: 1.x cambia el formato del almacén (`schema.rs`: «created by a Stalwart version prior to 1.0 … cannot be opened»).
  Se copia a un almacén nuevo con `stalwart-migrate`. **Probado de punta a punta** (0.16.27 real → herramienta v1.1.0 → 1.3.1 real): ids de
  cuentas y dominios, contraseñas `$6$`, contraseña de aplicación, alias, claves DKIM (mismos ids y selectores), reglas/listas/etiquetas de spam,
  guion Sieve del sistema, escucha 587, roles con `disabledPermissions` y suspensión pasan intactos. Cero errores.
- El **driver 0.16 no funciona tal cual** con 1.3.1: hay 4 cambios que rompen (tabla 1.1) y el **detector toma un 1.x por «0.16»** (apartado 3).
- La **herramienta de migración exige origen 0.16.27** (el compose del motor ya fija la 0.16.27) y destino ≥ 1.2.3 (probado con 1.3.1).
- Bulwark: la 1.23.0 exige Stalwart ≥ 1.0.3 y deja de soportar 0.16; la 1.18–1.22.2 sirve con ambos. Mailway pasa a la 1.22.2 en la fase 1, que funciona con las dos series.
- Exchange (EWS/ActiveSync/MAPI/OAB) es AGPL, va en el binario por defecto y es un interruptor (`x:Exchange.enable`); solo HTTP, autenticación Basic. Hay que añadir rutas a Traefik.

## 1. Cambios del esquema de gestión 0.16 → 1.x que afectan a Mailway

Fuente principal: `SCHEMA_CHANGES.md` (`https://raw.githubusercontent.com/stalwartlabs/stalwart-migrate/main/SCHEMA_CHANGES.md`, secciones citadas
entre paréntesis) y, cuando digo «comprobado», lo he ejecutado contra 1.3.1. Las líneas son de `server/src/engine/stalwart016.ts` salvo que se diga otra cosa.

### 1.1 Rompen el driver (comprobado en 1.3.1)

| Objeto.campo 0.16 | En 1.x | Dónde lo usa el driver | Efecto en 1.3.1 |
|---|---|---|---|
| `Http.useXForwarded` (bool) (3.2, 3.4) | `Http.clientIpSource` (`peer`\|`xForwardedFor`\|`forwarded`, por defecto `peer`) + `Http.forwardedHops` (1..16, por defecto 1) | 297, 1164 (lectura), 1336 (escritura `useXForwarded = true`), 1526 (`forwardedHeaders`) | La lectura devuelve el objeto sin el campo (lo ignora en silencio) y la escritura da `invalidPatch: Invalid property`. Equivalente para Mailway: `clientIpSource: 'xForwardedFor', forwardedHops: 1` (la pasarela nginx deja un solo salto en `X-Forwarded-For` y quita `Forwarded`; en 1.x se cuenta **desde la derecha**, `crates/common/src/network/forwarded.rs`). Es lo que propone la herramienta de migración por defecto. |
| `NetworkListener.tlsImplicit` (3.1) | `NetworkListener.implicitTls` (`useTls` sigue igual) | 177-178 (`ESCUCHA_587`), 315, 1167 (lectura), 1189 (¿hay 587 STARTTLS?), 1397 (alta) | Alta con `tlsImplicit` → `invalidPatch: Invalid key for object` (el 587 no se crea). La lectura devuelve `implicitTls`, así que `e.tlsImplicit` queda siempre `undefined`. |
| `EmailAlias.enabled` (alias de `Account`) (3.1) | `EmailAlias.enable` | 242 (`AliasJmap.enabled`), 1957 (`alias.enabled === false` detecta alias desactivados), 2041 (`{ enabled: true, name, domainId }` al crear alias) | Alta de alias con `enabled` → `invalidPatch` en `aliases`; con `enable` va bien. Un alias desactivado no se detectaría. |
| `Bootstrap.serverHostname` (3.1) | `Bootstrap.defaultHostname` | `deploy/instalar.sh:2322` (arranque inicial), `server/test/motor016-arrancar.sh:105` | `invalidProperties: ["serverHostname"]`. Con `defaultHostname` el arranque funciona. |

### 1.2 No rompen pero conviene saberlo

| Cambio | Detalle / fuente |
|---|---|
| `Action` pierde `get/update/destroy/query` (1.4) | El driver solo hace `x:Action/set create` (1469, 1579): sigue valiendo. En 1.x `ReloadSettings` devuelve `{warnings: {...}}` (2.3/2.4); comprobado: `created.r.warnings`. Si hay un objeto inválido, `ReloadSettings` falla con `validationFailed` (me pasó con un segundo Tracer de consola: «Only one console tracer is allowed»). |
| `Domain.enable` (antes `isEnabled`) | El driver no lo usa. 1.3.1 corrige que desactivar el dominio no tenía efecto (CHANGELOG 1.3.1). `Domain.dkimManagement` por defecto pasa a `Automatic` (3.6); comprobado: `dkimManagement: Automatic` crea Ed25519 + RSA solo, igual que en 0.16. `dnsZoneFile` sigue existiendo. |
| `DataRetention.archiveDeletedItemsFor` → `archiveDeletedEmailsFor` (+ `…Contacts/Events/Files/ScriptsFor`) (1.9; CHANGELOG 1.2.3) | El driver **no** lo usa (solo `expungeTrashAfter`, que sigue igual, 1903). Una escritura con el nombre viejo da `invalidPatch`. |
| `MtaStageData.dkimSignDomain` | Antes en `SenderAuth` (2.3). No se usa. |
| `Role` | `disabledPermissions/<permiso>` sigue valiendo; los 7 permisos de `PERMISOS_AUTOSERVICIO` (162-170), `authenticate`, `authenticateWithAlias`, `impersonate`, `emailReceive` existen en 1.3.1. Permisos nuevos: ver 1.3. |
| `Task` | Desaparecen `IndexDocument/UnindexDocument/IndexTrace`; `DkimManagement` y `SpamFilterMaintenance` (`updateRules`) siguen y se probaron (835-845, 1844). 1.x crea sola una tarea `updateRules` al arrancar. |
| `Security.authBanPeriod`, `Authentication.maxAppPasswords/defaultUserRoleIds`, `SystemSettings.defaultHostname/defaultDomainId/defaultCertificateId`, `AllowedIp`, `Tracer` (`Stdout`), `Certificate`, `AcmeProvider`, `SpamSettings.enable/scoreSpam`, `SpamRule`/`SpamDnsblServer`/`SpamTag`, `SieveSystemScript`, `MtaStageData.script`, `MtaStageAuth.mustMatchSender`, `QueuedMessage`, `AppPassword` (con `accountId` de otra cuenta), `MailingList`, `DkimSignature`, `Identity/get` y `Identity/set` | **Sin cambios de nombre**: probados con los payloads reales del driver (`reglas016()`, `listas016()`, `guionRemitente016()` ejecutados con Node sobre `antispam.ts`). `x:Account/set` con hash `$6$`, `roles {@type:User}`, `permissions Inherit/Merge`, `encryptionAtRest Disabled` también. |
| `x:SpamDnsblServer.zone/tag` y `SpamRule.condition` | Siguen siendo expresiones. 1.x añade la variable `spam_probability` y quita `reverse_ip` (3.7); las expresiones de Mailway compilan. |
| Cambios de comportamiento | `Http` limita ahora peticiones sin `X-Forwarded-For`: el motor registra un `WARN` (`http.x-forwarded-missing`) por cada petición directa al 8080 sin cabecera (las que hace el panel por `http://mailway-mail:8080` y el healthcheck del compose, que sí la lleva). Hay que ver si el panel/arranque debe enviar `X-Forwarded-For` o aceptar el ruido. Un `127.0.0.1` en la cabecera cuenta como «reclamo de loopback» y se ignora (`is_loopback_claim`). |

### 1.3 Novedades 1.1–1.3 que tocan operación

| Novedad | Fuente | Acción |
|---|---|---|
| `STALWART_UPDATE_ROLE_PERMISSIONS=true` | CHANGELOG 1.0.3, 1.1.0, 1.2.4, 1.3.0 (`crates/common/src/manager/defaults.rs:586`) | Los roles por defecto solo se crean en la primera instalación: **cada actualización que añade permisos (1.1, 1.2.4, 1.3.0) exige arrancar una vez con esta variable**. Leído el código: solo añade permisos posteriores a 1.0.0 que no estén ya en `enabledPermissions` **ni** en `disabledPermissions`, así que respeta lo que Mailway desactiva (puede dejarse puesta siempre). Los roles de una instalación nueva 1.3.1 ya los traen. |
| Interfaz web: paquete v2 | CHANGELOG 1.0.0; log de 1.3.1 | El motor baja `https://github.com/stalwartlabs/webui/releases/download/v2/webui.zip` al arrancar (en la prueba falló por la red; solo afecta a la UI de administración). 1.3.0/1.2.4 piden WebUI 2.3.0/2.2.0 para las pantallas nuevas. |
| `Encryption`, `OAuthGrant`, `Passkey`, `Exchange`, `BlockedSender/SafeSender/MailRule`, `CalendarSettings`, `Booking*`, `Poll*`, `Branding` | CHANGELOG 1.0–1.3, 2.1 | Objetos nuevos; ninguno obliga a nada en el driver. `Domain.branding` (marca por dominio del motor) existe. |
| Tokens OAuth de 0.16 no se migran | README migrate, «Migration scope» | Quien use OAuth contra el motor (Bulwark con SSO) vuelve a iniciar sesión. IMAP/SMTP con contraseña no cambia. |

## 2. Cómo se migra 0.16 → 1.x

Fuentes: README de `stalwart-migrate` (`main`; coincide con `v1.1.0`), `CHANGELOG.md` del repo, binario `v1.1.0` descargado de
`https://github.com/stalwartlabs/stalwart-migrate/releases/download/v1.1.0/stalwart-migrate-x86_64-unknown-linux-gnu.tar.xz` y ejecutado.

| Pregunta | Respuesta |
|---|---|
| ¿Qué es? | Binario Rust `stalwart-migrate` (releases de GitHub: glibc/musl x86_64, aarch64, armv7, macOS) o imagen `stalwartlabs/stalwart-migrate:<versión>` (Docker Hub y `ghcr.io/stalwartlabs/stalwart-migrate`, usuario 2000, volúmenes `/etc/stalwart`, `/var/lib/stalwart`, `/etc/stalwart-v1`, `/var/lib/stalwart-v1`, `/var/lib/stalwart-migrate`). Última versión: **1.1.0** (2026-12-03). Su `--help` aún dice «to v1.0», pero su CHANGELOG 1.1.0 dice «writes stores for Stalwart v1.2.3, which it now requires». |
| Copia, no en sitio | Abre el almacén 0.16 **solo en lectura**, copia a un almacén 1.x **nuevo y vacío**. El origen queda intacto. |
| Origen | Debe ser **0.16.27** exacta («Earlier 0.16 releases must be upgraded to 0.16.27 first»). Cualquier instalación Mailway en 0.16.25 debe pasar antes por 0.16.27 (el compose del motor ya fija la 0.16.27). |
| Entradas | `--source` = `config.json` del motor 0.16 (`{"@type":"RocksDb","path":"/var/lib/stalwart/",…}`), `--target` = `config.json` nuevo (`{"@type":"RocksDb","path":"…"}`), `--state` = carpeta de estado (fuera de ambos almacenes), `--path-map` / `--target-path-map` / `--owner 2000:2000` para rutas de volúmenes. Funciona con RocksDB, SQLite, PostgreSQL, MySQL, FoundationDB. |
| Órdenes | `prepare` (interactivo, necesita terminal; guarda `answers.toml`), `run` (incremental, repetible), `run --final [--yes]` (con el 0.16 **parado**: espera 30 s a que los contadores no se muevan, copia lo último, finaliza y verifica una muestra), `verify [--full]`, `status`, `report`, `rollback`. |
| ¿Exige el motor parado? | Solo `run --final`. Las pasadas anteriores pueden hacerse con el 0.16 sirviendo. En la prueba: 61 objetos de ajustes + 3 cuentas en ~30 s (casi todo es la ventana de observación). |
| Preguntas de `prepare` que afectan a Mailway | «Client address behind a reverse proxy» (con `useXForwarded` pregunta cabecera y saltos; por defecto `xForwardedFor` y 1, **lo que Mailway necesita**), «New permissions» (`grant`), «OAuth client registration», «Changed defaults» (política «recommended»). Se contestó todo con Intro. Se puede preparar con `answers.toml` y `prepare --non-interactive` (sin terminal) para automatizar. |
| Contraseñas | Conservadas: probado con `$6$` real: `ana@cliente.test` con su contraseña → 200, mal → 401, por alias → 200; la contraseña de aplicación (`app_…`) creada en 0.16 vale en 1.3.1; el buzón suspendido (`disabledPermissions.authenticate`) sigue sin entrar (403). |
| DKIM | Conservado: mismas dos firmas por dominio (`Dkim1RsaSha256`, `Dkim1Ed25519Sha256`), mismos ids, selectores y mismo registro de zona (huella idéntica). `dkimManagement` sigue `Automatic`/`Manual`. |
| Cola y Sieve | Cola de salida (`queue`), tareas (`tasks`), informes DMARC/TLS: categorías «final run only» (se copian en `run --final`; solo con el 0.16 parado para no entregar dos veces). Sieve: se convierte (guion del sistema `mailway-remitente` intacto, activo; sin vacaciones en la prueba). Respuestas de vacaciones pasan al guion gestionado `managed` de 1.2 (si el documento 0 ya tenía otro guion, se copia sin cambios con aviso). Los **guiones de usuario** de Mailway (si los hay) no se han probado. |
| Ids | Se conservan ids de cuenta/documento, UIDs y UIDVALIDITY de IMAP, ids de hilo e historial de cambios: los clientes IMAP no re-descargan. Comprobado: dominios `b/c`, cuentas `b/c/d`, listas `b`, roles `b..e` iguales antes y después. |
| Lo que cambia | Tokens OAuth no migrados; el índice de búsqueda no se copia (1.x lo reconstruye: búsquedas incompletas un rato); clientes CalDAV/CardDAV/WebDAV vuelven a bajar datos (cambian los ETag); etiquetas de spam: se añaden las `AI_*`, `DKIM2_*`… de serie (en la prueba la lista de etiquetas pasó de 2 a decenas) y se renombra `DISPOSABLE_REPLYTO`; los roles reciben permisos nuevos y se pierden los que ya no existen (avisos `dropped`). `Pyzor` queda activo como en 0.16 (pinned) y falla en un servidor sin DNS (`SpamPyzor … Invalid address`, error de entorno, no de migración). |
| Informe | `state/final-report.txt` + `report --severity error`. En la prueba: `errors 0`, 107 avisos/`issues`, `verify: 3 accounts checked, 0 mismatches`. |
| ¿Vuelta atrás? | Sí, dos niveles. (a) **Antes de arrancar 1.x** el almacén 0.16 no se ha tocado: basta arrancar el 0.16 con sus volúmenes (README, «Rolling back»); con un almacén de blobs compartido deja de ser cierto porque `run --final` sobrescribe los modelos de spam en el blob store compartido (`spam_model`); en el motor de Mailway los blobs van en RocksDB (se copian siempre), así que no aplica. (b) **Después de que 1.x haya servido correo**: `stalwart-migrate rollback --source <1.x> --target <0.16 nuevo> --state <nuevo> --forward-state <estado de ida>` copia a un almacén 0.16.27 nuevo (con 1.x parado; la cola y las tareas no vuelven; los datos solo de 1.x se pierden y se avisa). Guardar la carpeta de estado de la ida hasta retirar el 0.16. `rollback` no se ejecutó. |

### 2.1 Guía oficial `upgrade-0-16` (no encontrada)

`https://stalw.art` está bloqueado por el proxy (403) y el repositorio público `stalwartlabs/stalwart` (tag v1.3.1) **no contiene** esa guía
(solo `UPGRADING/v0_04.md … v0_16.md`; el CHANGELOG 1.0.0 la enlaza como `https://stalw.art/docs/migration/upgrade-0-16/`). Probé
`stalwartlabs/{website,docs,stalwart-docs,docs-site,doc,site,stalwart-webui}`: no existen o son privados (solo existe `stalwartlabs/webui`, que es la interfaz).
Lo que sale en la guía queda cubierto por el README del migrador (más completo: los mismos pasos con downtime, mínimo downtime, verificación, rollback).

## 3. Arranque de una instalación nueva en 1.x (comprobado con 1.3.1)

| Punto | Resultado |
|---|---|
| Sin `config.json` | Modo **bootstrap** (aviso `server.bootstrap-mode`, solo escucha el 8080), igual que 0.16. Con `STALWART_RECOVERY_ADMIN=admin:<clave>` esa clave vale para Basic en `/jmap/`; sin la variable genera una aleatoria y la imprime en el log (`crates/store/src/build/registry.rs`). |
| `x:Bootstrap` | **Sigue existiendo**, singleton `singleton`. Propiedades: `defaultHostname` (antes `serverHostname`), `defaultDomain`, `requestTlsCertificate`, `generateDkimKeys`, `tracer`, `dataStore`, `blobStore`, `searchStore`, `inMemoryStore`, `directory`, `dnsServer`, **`publishMx`** (nuevo), y de solo lectura `username`/`secret`. `x:Bootstrap/set` con el cuerpo del instalador (cambiando solo `serverHostname`→`defaultHostname`) responde `updated.singleton.{username: admin@<host>, secret}`, escribe `/etc/stalwart/config.json` (`{"@type":"RocksDb","path":"/var/lib/stalwart/",…}`) y **hay que reiniciar** el contenedor, exactamente como en 0.16. Tras reiniciar: `/healthz/live` y `/healthz/ready` → 200 (sin necesidad de `X-Forwarded-For`). El `retirar_admin_del_arranque` del instalador sigue aplicando (crea `admin@<host>` con rol de administración). |
| Recuperación | `STALWART_RECOVERY_MODE`, `STALWART_RECOVERY_MODE_BIND/PORT/LOG_LEVEL` y `STALWART_RECOVERY_ADMIN` siguen (`crates/store/src/registry/local.rs`). Con `STALWART_RECOVERY_ADMIN` fuera del modo de recuperación 1.x imprime un aviso en cada arranque (CHANGELOG 1.2.x: «bypasses two-factor authentication»); el administrador de recuperación sigue pudiendo suplantar (`AppPassword/set accountId=<otra>` y `Identity/get` de otra cuenta funcionan). |
| Imagen | `stalwartlabs/stalwart:v1.3.1`: usuario `stalwart` (uid 2000), entrypoint `/usr/local/bin/stalwart`, `--config /etc/stalwart/config.json`, volúmenes `/etc/stalwart` y `/var/lib/stalwart` (igual que 0.16), curl presente (el healthcheck del compose vale). No existe `/opt/stalwart` (el compose monta ahí los certificados: es solo un punto de montaje, la ruta la fija el objeto `Certificate`). |
| Capacidad JMAP | **La misma `urn:stalwart:jmap`** (`crates/jmap-proto/src/request/capability.rs:100`) y en el mismo sitio que 0.16.25: no está en `capabilities` del servidor, sí en `primaryAccounts` y en `accounts.<id>.accountCapabilities`. `GET /jmap/session` en 1.3.1: `capabilities` sin ella, `primaryAccounts["urn:stalwart:jmap"]="d333333"`. |
| **Problema para el detector** | `anunciaGestion016()` (`detector.ts:67-79`) devuelve true y `detectarApiStalwart` contesta `'jmap016'`: **un 1.x se identifica como 0.16**. La cadena `implementation: "Stalwart v1.0.0"` de la capacidad Sieve está fija en el código de las dos series (0.16.27 y 1.3.1), no sirve. Discriminador que he comprobado: `x:Http/get {ids:['singleton'], properties:['clientIpSource','useXForwarded']}` → 1.x devuelve `clientIpSource` (y nunca `useXForwarded`); 0.16 devuelve `useXForwarded`. Alternativa: `x:Exchange/get` (existe desde 1.2; en 0.16 `unknownMethod`) o `x:Metadata`/`x:IndexQueueStatus` (1.0+). Otra: añadir el discriminador por «versión exacta de la serie» al `apiconocida.ts`. |
| Errores de propiedad | `/get` con propiedades inexistentes **no falla** (las omite); `/set` falla con `invalidPatch`/`invalidProperties`. Ojo: el driver 0.16 contra un 1.x leería sin queja y fallaría al escribir. |
| Escuchas de serie | `smtp 25`, `submissions 465` (TLS implícito), `imaps 993`, `pop3s 995`, `sieve 4190`, `https 443`, `http 8080`. No hay 587 (el driver lo sigue creando él). |
| Ids de roles de serie | `b` User, `c` Group, `d` Tenant Administrator, `e` System Administrator (igual que 0.16). |

## 4. Imagen probada

- `docker pull mirror.gcr.io/stalwartlabs/stalwart:v1.3.1` → OK (digest `sha256:da0483a0799aee8ceba5233e85c89ca7aff26ad07c4b14aeab4c56a2e37d402a`, 636 MB). También `…:v0.16.27`.
- Arranque inicial como el del instalador y sondeo de cada objeto por JMAP:

| Objeto del driver | `get`/`query` en 1.3.1 | Notas |
|---|---|---|
| Account, Domain, MailingList, AppPassword (`accountId` ajeno), DkimSignature, Task, QueuedMessage, SystemSettings, Authentication, Security, Role, AllowedIp, Certificate, AcmeProvider, SpamSettings, SpamTag, SpamRule, SpamDnsblServer, SieveSystemScript, Tracer, MtaStageData, MtaStageAuth, DataRetention, Action (`set create`) | **OK** | Todos con los campos que lee/escribe el driver, salvo los de la tabla 1.1. |
| Http | OK con `clientIpSource`/`forwardedHops`/`redirectRoot`/`usePermissiveCors`; `useXForwarded` no existe | tabla 1.1 |
| NetworkListener | OK con `implicitTls`; `tlsImplicit` no existe | tabla 1.1 |
| Account.aliases | OK con `enable`; `enabled` da `invalidPatch` | tabla 1.1 |
| Action get/query | `unknownMethod` (esperado, 1.4) | el driver solo crea |
| Bootstrap/get | `notFound` tras el arranque (el singleton solo existe en modo bootstrap) | como en 0.16 |
| Exchange | `x:Exchange/get` OK (`enable:false` por defecto) | apartado 5 |

Otros datos de la prueba de escritura: `Domain/set` crea `dkimManagement.Automatic` con Ed25519+RSA2048 (`rsaKeySize: "rsa2048"`, `rotateAfter` 90 d, `retireAfter` 7 d, `deleteAfter` 30 d) en ~4 s;
`Account/set` con segunda credencial `Password` → «Only one password credential is allowed» (la API ya lo hacía así: el driver sustituye `credentials/<id>`, no añade).

## 5. Exchange (1.2+)

Fuente: `crates/common/src/config/exchange.rs`, `crates/http/src/request.rs:687-960`, `crates/exchange/src/…`, schema `x:Exchange`, y prueba en 1.3.1.

- **Interruptor único**: `x:Exchange/set {update:{singleton:{enable:true}}}` + `x:Action/set {create:{r:{@type:'ReloadSettings'}}}`. Sin reinicio, sin puertos nuevos ni escucha aparte: todo va por el HTTP/HTTPS normal. Otros ajustes: `ewsVersion` (por defecto `exchange2016`), `maxDevices` 16, `maxHeartbeat` 3 540 000 ms (59 min), `maxObjectSize` 262 144, `maxRequestSize` 52 428 800 (50 MB). Permisos de administración: `sysExchangeGet/Update`.
- Está en el binario por defecto (`crates/main/Cargo.toml:54`: `["rocks","enterprise","keep","exchange"]`) y su código es **AGPL-3.0** (no SEL).
- **Rutas HTTP** (primer segmento sin distinguir mayúsculas; comprobado: todas responden `401 WWW-Authenticate: Basic realm="Stalwart Server"` con Exchange activado):

| Protocolo | Ruta |
|---|---|
| EWS | `/EWS/Exchange.asmx` (y `/EWS/Services.wsdl`) |
| ActiveSync | `/Microsoft-Server-ActiveSync` |
| MAPI sobre HTTP (Outlook clásico) | `/mapi/emsmdb`, `/mapi/nspi` |
| Libreta de direcciones sin conexión | `/OAB/` |
| Autodiscover | `/autodiscover/autodiscover.xml` (POX) y `/autodiscover/autodiscover.json` (v2); aceptan `autodiscover`, `Autodiscover`, `AutoDiscover` |

- Autenticación: **Basic** (y Bearer si el cliente lo presenta). Contraseña de aplicación y contraseña principal valen; no hay NTLM/Negotiate.
- **Traefik hoy** (`deploy/motor/stalwart-0.16/compose.yml`, regla `mailway-mail-secure`): solo `/jmap`, `/.well-known/`, `/dav/`, `/mail/config-v1.1.xml`, `/autodiscover/` (3 grafías), `/healthz/`, `/robots.txt`. Falta añadir `PathPrefix(/EWS)`, `/ews`, `/Microsoft-Server-ActiveSync`, `/mapi/`, `/OAB/` (el `PathPrefix` de Traefik distingue mayúsculas: añadir las grafías canónicas de los clientes, que son las de la tabla). La regla de bloqueo de baja prioridad (`127.0.0.1/32`) deja cerrado todo lo demás.
- La **pasarela nginx** (`deploy/motor/pasarela/nginx.conf`) ya sirve: `client_max_body_size 0`, `proxy_buffering off`, `proxy_read_timeout 3600s` (cubre los 59 min de `maxHeartbeat` de los Ping de ActiveSync y la suscripción EWS por streaming; `proxy_send_timeout 300s`) y `location /` general.
- **Autodiscover de cada dominio**: Mailway sirve hoy `autodiscover.<dominio>` él mismo (`autoconfig.ts`, `whitelabel.ts:1233`, documento Autodiscover POX de IMAP/SMTP). Con Exchange activo, Stalwart responde a `/autodiscover/autodiscover.xml` con Exchange (EWS/EAS/MAPI) en vez del POX de correo clásico. Decisión de producto pendiente: o `autodiscover.<dominio>` se queda en Mailway (Outlook sigue con IMAP, sin Exchange) o se pasa a Stalwart (clientes Outlook/Apple por Exchange). No se pueden tener ambos en el mismo nombre; Mailway podría proxiar solo el POST de `autodiscover.xml` a Stalwart y dejar el resto.
- La web de administración de 1.x también muestra «Exchange» (WebUI ≥ 2.1). Clientes de prueba que cita el CHANGELOG: Apple Mail/Calendar/Contacts por EWS, Outlook clásico por MAPI, Outlook para Mac por EWS, iOS/Android/Nine por ActiveSync, Thunderbird (EWS), DavMail.

## 6. Coordinación

El trabajo de 1.x vive casi todo en ficheros nuevos o en `server/src/engine/`,
`deploy/motor/` y `docs/`. Hay que hacerlo encima del trabajo de seguridad
que tocaba la capa del motor (límite de envío por buzón), para que el driver
1.x lo herede, y cuidar la versión de Mailway (`config.version`, los
`package.json`, `VERSION_INSTALADOR` y `docs/PLAN.md`) y `bulwark.ts` si se
sube Bulwark a 1.23.

## 7. Trabajo para el driver 1.x (`server/src/engine/stalwart1.ts` nuevo, copia del 016)

1. Fichero/driver nuevo `stalwart1` (conviene no mezclar series dentro de `stalwart016.ts`; el 99 % es común: extraer base o heredar). Nueva etiqueta `'jmap1'` en `ApiStalwart`, `FabricaDrivers`, `apiconocida.ts`, `webmailmotor.ts`, `cambiomotor.ts`, `engineops`, etc. (todo lo que distingue `jmap016`).
2. **Detector**: tras `anunciaGestion016`, distinguir serie con `x:Http/get` (`clientIpSource` presente → 1.x; `useXForwarded` → 0.16) o `x:Exchange/get`; ajustar `detector.test` y las fixtures.
3. `Http`: leer/escribir `clientIpSource: 'xForwardedFor'` + `forwardedHops: 1` en vez de `useXForwarded` (297, 1164, 1336, 1526 → `forwardedHeaders` = `clientIpSource !== 'peer'`).
4. `NetworkListener`: `implicitTls` por `tlsImplicit` (177-178, 315, 1167, 1189, 1397) y comprobación de «ya hay 587 STARTTLS».
5. Alias de cuenta: `enable` por `enabled` (242, 1957, 2041).
6. `DataRetention`: ninguna acción (solo `expungeTrashAfter`); si se añade archivo de borrados, usar `archiveDeletedEmailsFor`.
7. `Action ReloadSettings`: tratar `warnings` de la respuesta (opcional: mostrarlos como avisos del motor).
8. Aviso/ruido `http.x-forwarded-missing`: decidir si el panel y el instalador (`jmap_motor`, `curl`) envían `X-Forwarded-For` (p. ej. la IP del panel) para no inundar el log, y comprobar que no cuenta para el bloqueo de IPs.
9. Pruebas: fixtures `server/test/fixtures/motor016/*.json` (`useXForwarded`, `tlsImplicit`), `motor016-unidad.test.ts`, `motor016-real.test.ts`, `prueba-motor016.sh`/`motor016-arrancar.sh:105` (`serverHostname`→`defaultHostname`): duplicar para 1.x y ejecutar contra `stalwartlabs/stalwart:v1.3.1` real (la imagen baja por `mirror.gcr.io`).
10. Opcional según producto: `x:Exchange` (activar por cliente/instancia, ajustes y estado en el panel), `Domain.branding`, `rsaKeySize` DKIM.
11. Documentación (`docs/PLAN.md`, `docs/SEGURIDAD.md`, `CLAUDE.md`: «Motor Stalwart con versión exacta por serie»).

## 8. Trabajo para la migración (`mailway migrar-motor` 0.16 → 1.x)

1. Nuevo compose del motor `deploy/motor/stalwart-1.x/compose.yml` (imagen `stalwartlabs/stalwart:v1.3.1`, mismos volúmenes `/etc/stalwart` y `/var/lib/stalwart`, healthcheck igual; añadir `STALWART_UPDATE_ROLE_PERMISSIONS=true`, que es inocuo) y `MAILWAY_MOTOR` para la serie; en `instalar.sh`: `arranque_inicial` con `defaultHostname`.
2. Ayudante de migración: orden previa `0.16.25 → 0.16.27` (`stalwart-migrate` exige 0.16.27); luego: parar paneles/escrituras → `prepare` automatizado con `answers.toml` (`Http` → `xForwardedFor`, 1 salto; permisos nuevos `grant`; registro OAuth `accept`; defaults `recommended`) → `run` previo opcional → parar el 0.16 → `run --final --yes` → arrancar el 1.x sobre el almacén nuevo → comprobar (equivalente a `migracion.py comprobar`: dominios, buzones, alias, selectores DKIM, escuchas, login con el hash, contraseña de aplicación) → panel de vuelta. Ejecutar la herramienta como binario fijado por versión y sha256 (la imagen `stalwart-migrate:1.1.0` no la pude bajar: ver «No comprobado») con `--owner 2000:2000`.
3. **Vuelta atrás**: antes de arrancar 1.x basta volver a levantar el compose 0.16 con sus volúmenes (se conservan, como ya hace `--revertir-motor`); después de servir correo, `stalwart-migrate rollback --forward-state` a un volumen 0.16.27 nuevo. Conservar la carpeta de estado (`answers.toml`, `state.sqlite`) hasta retirar el 0.16 (`--retirar-motor-anterior`).
4. Tras migrar: `mailway-mail-secure` de Traefik, `ajustes recomendados` (587, XFF, roles, trazador) y `engineops` se reaplican con el driver 1.x; Bulwark pasa a ≥1.18 antes (≤1.22.2 funciona con 0.16 y 1.x) y a ≥1.23 solo después (exige Stalwart ≥1.0.3); los tokens OAuth de Bulwark SSO caducan (usuarios vuelven a entrar; mantener la URL pública igual, aviso de Bulwark en su CHANGELOG 1.18).
5. El índice de búsqueda se reconstruye solo: avisar de búsquedas incompletas un rato; clientes DAV re-descargan.
6. Mailway guarda en `Mailway` (SQLite) ids de cuenta/dominio del motor: se conservan (comprobado: mismos ids), así que no hay que conciliar.
7. `stalwart-cli` (`stalwartlabs/cli:1.0.14` en el compose 0.16, perfil `herramientas`): comprobar qué CLI corresponde a 1.x (no comprobado).

## 9. Sin comprobar

- **Guía oficial `upgrade-0-16`**: `stalw.art` bloqueado y su fuente no está en GitHub público (apartado 2.1).
- **Imagen `stalwartlabs/stalwart-migrate:1.1.0`**: `docker pull` falla por 429 (mirror.gcr.io, cuota) y por 403 del proxy a `pkg-containers.githubusercontent.com` (ghcr). Se usó el binario de la release de GitHub, que sí descarga; falta decidir binario o imagen para el instalador y fijar su digest/sha256.
- **Migración con datos reales de Mailway**: probé con 3 cuentas sin correo, sin cola, sin guiones de usuario ni almacenes externos; no medí tiempos ni uso de disco con buzones grandes, ni la copia de la cola de salida, ni el `rollback`.
- **IMAP/SMTP/POP3 de 1.x** (solo JMAP/HTTP): el login se comprobó por `/jmap/session` con Basic.
- **Reglas de spam de serie y `updateRules`** en 1.x: el contenedor no tiene salida a GitHub (la tarea queda en `Retry`); no pude ver la interacción entre las reglas `MAILWAY_*` creadas antes y la descarga de las reglas oficiales.
- **Certificado `File`**, ACME propio, claves DKIM manuales (`Manual`) y `Domain.dnsManagement` automático en 1.x: no probados (el driver solo los lee/crea como `Manual`).
- **Exchange real con clientes** (Outlook, iOS, Thunderbird) y detrás de Traefik: solo comprobé que las rutas responden 401 Basic en el 8080; no las probé con credenciales ni a través de Traefik/nginx.
- **CLI de Stalwart** para 1.x y la imagen `stalwartlabs/cli`.
- Cómo se comporta Bulwark ≥1.18 contra 1.x en esta pila (solo leí su CHANGELOG).
