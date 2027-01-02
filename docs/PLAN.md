# Mailway — Plan técnico y decisiones de arquitectura

> Versión de este documento: 1.17.1. Si el código y este documento discrepan,
> gana el código (`server/src/`, `deploy/`, `web/src/`).

Este documento recoge las decisiones de arquitectura y su porqué, el modelo
de datos y el estado del proyecto. Es la referencia para cualquier persona (o
agente) que vaya a modificar Mailway. El despliegue se describe en
[DESPLIEGUE-SKYWAY.md](DESPLIEGUE-SKYWAY.md), la API en [API.md](API.md) e
[INTEGRACIONES.md](INTEGRACIONES.md) y la seguridad en
[SEGURIDAD.md](SEGURIDAD.md).

## 1. Qué es

Mailway convierte un servidor propio en un **servicio de correo comercial
multi-cliente**:

- El **administrador** (dueño del servidor) da de alta clientes y les asigna
  un plan con límites (dominios, buzones, alias, cuota, envíos por API).
- Cada **cliente** tiene su panel: dominios con DNS guiado o aplicado en
  Cloudflare, buzones hasta el máximo de su plan, alias, contraseñas de
  aplicación, claves de API, marca blanca y actividad.
- Cada **titular** de un buzón configura sus dispositivos con un enlace de
  configuración o desde «Mi buzón», sin cuenta en el panel.
- **Integraciones**: tokens de gestión para scripts y agentes, y Skyway, que
  gestiona el correo de cada proyecto.
- Un **asesor de entregabilidad** y un **vigilante** explican en español qué
  falta y avisan cuando algo se rompe.

## 2. Arquitectura

```
┌──────────────────────────────────── servidor ───────────────────────────────────┐
│ Traefik de Skyway :80/:443                                                      │
│   ├─ panel.<d>      → skyway-mailway-panel:4100   (Node, desplegado por Skyway) │
│   ├─ webmail.<d>    → mailway-webmail:80          (Roundcube, compose)          │
│   ├─ mail.<d>       → mailway-mail:8080           (JMAP, autoconfig., salud)    │
│   └─ autoconfig./autodiscover./mta-sts./marca blanca                            │
│        → rutas dinámicas: Mailway /api/traefik/config → puente de Skyway        │
│                                                                                 │
│ panel ──HTTP──► mailway-mail:8080 (API de gestión)       red skyway-edge        │
│   │  SQLite /data                                                               │
│   └─SMTP 587 (API de envío) ─► mailway-mail              red skyway-edge        │
│ webmail ─IMAP 993 / SMTP 465 / Sieve 4190─► mailway-mail red mailway-internal   │
│                                                          (10.203.53.0/24)       │
│ mailway-mail: Stalwart 1.x (0.16/0.15 hasta migrar) — :25 :465 :587 :993 :4190  │
└─────────────────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué es | Cómo se despliega | Por qué separada |
|---|---|---|---|
| Panel (`server/` + `web/`) | Fastify + React; toda la lógica multi-cliente | Skyway desde GitHub (o `docker-compose.standalone.yml`) | Es una web normal: un puerto, TLS de Traefik, despliegue por cambio de rama |
| Motor (Stalwart 1.x; 0.16 o 0.15 en las instalaciones sin migrar) | SMTP, IMAP, ManageSieve, antispam, DKIM | `deploy/docker-compose.mail.yml` con `deploy/motor/<motor>/compose.yml` | Necesita cinco puertos del host; Skyway publica uno por servicio |
| Webmail (Roundcube 1.7) | Cliente web IMAP en español | Mismo compose | Imagen oficial con parches de seguridad activos |
| Pasarela HTTP del motor (nginx) | Calcula la IP real (redes de Docker y rangos de Cloudflare) y se la pasa al motor como única dirección | Mismo compose (`deploy/motor/pasarela`), con los dos motores | Traefik puede confiar en Cloudflare sin que el cliente elija la IP que ve el motor |
| Resolutor DNS del motor (unbound) | Resolutor recursivo, solo en la red interna, para las listas de bloqueo del filtro de correo no deseado | Mismo compose (`deploy/dns`), con los dos motores | Spamhaus, URIBL y SURBL no responden a los resolutores públicos; si se cae, el motor pregunta a los de respaldo |
| Bulwark 1.22, una de las dos opciones de correo web (junto a Roundcube) | Webmail JMAP con calendario, contactos y la marca de cada cliente, con el diseño «Mountain View» de partida y el acento petróleo de Mailway; se elige por cliente, y los clientes nuevos empiezan con Roundcube salvo que Ajustes diga Bulwark | Perfil `bulwark` del mismo compose con su pasarela nginx, activo por defecto con Stalwart 0.16 y 1.x (`sudo mailway bulwark off` lo desactiva; `deploy/bulwark/README.md`) | Solo funciona con Stalwart 0.16 y 1.x (la 1.22 es la última que funciona con la 0.16); el panel lo configura por su API de administración |

El servidor se organiza en `server/src/modules/` (un módulo por área),
`server/src/engine/` (drivers del motor) y `server/src/core/` (base de datos,
cifrado, DNS, Cloudflare, cerrojos, errores, avisos). La web, en
`web/src/pages/` (panel), `web/src/pages/portal/` (titular) y `web/src/ui/`
(kit).

## 3. Decisiones y su porqué

### 3.1 Motor y datos

1. **Stalwart como motor, con la versión exacta de cada serie.** Un solo
   contenedor con SMTP, IMAP, antispam, DKIM y API de gestión, sin pegamento
   Postfix + Dovecot + Rspamd. Las instalaciones nuevas usan la **1.x**
   (gestión por JMAP, como la 0.16); las anteriores siguen en la **0.16** o
   en la **0.15** (API REST) hasta que se migran, una serie cada vez
   (decisiones 31 y 44). Cada serie vive en su fichero
   (`deploy/motor/stalwart-0.15/compose.yml`, `stalwart-0.16/compose.yml` y
   `stalwart-1/compose.yml`: imagen, volúmenes, credenciales, rutas de
   Traefik y salud) y
   `MAILWAY_MOTOR` de `deploy/.env` elige cuál incorpora el servicio
   `mailway-mail` con `extends`. Sin ese valor, la 0.15: una instalación
   anterior resuelve exactamente la misma configuración que antes.
2. **Driver de motor intercambiable.** Las rutas nunca hablan con Stalwart:
   usan `MailEngine` (`server/src/engine/types.ts`) mediante `getEngine()`.
   Drivers: `stalwart` (la URL del motor es la misma con las dos versiones:
   averigua qué API habla, 0.15 o 0.16, y usa el driver de esa) y `demo`
   (todo el panel funciona sin motor real).
   **Suspender** un buzón le quita el permiso de autenticarse y le deja el rol
   `user`, que es el que da `email-receive`: no entra por ningún protocolo y el
   correo le sigue llegando. En 0.15 se quitan `authenticate` y
   `authenticate-oauth`, y el rol se añade con `addItem`, nunca con `set`:
   roles, listas y grupos son una misma relación y `set roles` saca al buzón
   de todos sus alias. En 0.16 basta `authenticate`, que el motor exige con
   cualquier credencial (también un token OAuth o una clave de API). Las
   versiones anteriores suspendían con `roles: []` (el correo se devolvía al
   remitente y el buzón salía de sus alias); lo que dejaron lo corrige una
   sola vez `modules/suspensiones.ts` al arrancar (o el vigilante, si el motor
   no respondía): vuelve a suspender así los buzones suspendidos y fija de
   nuevo los destinos de todos los alias.
3. **Semántica de errores del motor.** Stalwart 0.15 devuelve los errores de
   gestión con **HTTP 200** y un cuerpo sin `data`
   (`{"error":"notFound"|"fieldAlreadyExists"|"other"|…}`). El driver los
   traduce a `HttpError` 502 con código `engine_not_found`, `engine_exists` o
   `engine_error`; sin esa traducción, un alta duplicada o un borrado de algo
   inexistente pasarían por éxitos. Un **HTTP 404 real** no significa «no
   existe», sino una ruta de gestión desconocida (URL del motor mal puesta, un
   proxy con otro prefijo o un motor sin esta API): se traduce a `engine_error`,
   porque tomarlo por `engine_not_found` haría que los borrados «tuvieran
   éxito» sin hacer nada y los buzones siguieran recibiendo correo. Los fallos
   de red son `engine_unreachable`. Las altas **adoptan** lo que ya existe en
   el motor (un huérfano de un borrado interrumpido): el panel es la fuente de
   verdad.
4. **Contraseñas hasheadas en el panel.** La API de Stalwart no hashea lo que
   recibe: Mailway genera `$6$` (sha512-crypt, probado contra los vectores
   oficiales en `server/src/core/sha512crypt.ts`) y nunca envía ni guarda
   contraseñas de buzón en claro.
5. **Contraseñas de aplicación nativas.** Las del titular, las de Skyway y la
   credencial SMTP de cada clave de API son secretos `$app$<etiqueta>$<hash>`
   del motor: se revocan una a una, no tocan la contraseña principal, y
   cambiar la principal las conserva (`addItem` de un secreto normal solo
   sustituye la principal).
6. **SQLite (better-sqlite3).** Mismo criterio que Skyway: un servidor, sin
   dependencias pesadas, copia de seguridad = copiar un fichero. El correo vive
   en el motor (RocksDB en su volumen). Las transacciones nunca contienen un
   `await`.
7. **Secretos cifrados en reposo** con AES-256-GCM (credenciales del motor,
   tokens de Cloudflare, contraseñas de enlaces, credencial SMTP de las
   claves). La clave maestra se genera en el primer arranque en `/data/.secret`
   o viene de `MAILWAY_SECRET`. Lo que no hay que recuperar (tokens de gestión,
   claves de API, sesiones, enlaces) solo existe como hash HMAC.

### 3.2 Límites, concurrencia y propiedad

8. **Los límites del plan se imponen en el servidor.** `assertWithinLimit()`
   antes de crear dominios, buzones y alias; el frontend solo los pinta. El
   plan de un cliente se lee con `planDe()`, que aplica los buzones que tiene
   contratados si son menos que los del plan (INTEGRACIONES.md, sección 3.6).
9. **Cerrojos por cliente.** Las altas comprueban el plan, esperan al motor e
   insertan: sin serializarlas, peticiones simultáneas pasarían todas la
   comprobación. `withLock(clientLockKey(clientId))` (`core/locks.ts`) encadena
   las altas de buzones y alias de cada cliente, y `altas:dominios` las de
   dominios (dos clientes no pueden dar de alta el mismo dominio a la vez).
   Mailway es un único proceso, así que basta con una cadena de promesas por
   clave. Si pese a ello una alta choca con otra en la base (índice único),
   responde `409` (`domain_exists`, `mailbox_exists`, `alias_exists`) y no
   deshace en el motor lo que creó la otra: ese principal es el suyo. Las
   contraseñas de aplicación de un mismo buzón van en fila por la misma razón
   (`contrasenas-app:<buzón>`).
10. **Límites de la API por cliente.** Los envíos por minuto (memoria) y por
    día (SQLite) del plan se cuentan por cliente, sumando todas sus claves:
    crear más claves no amplía el plan. El límite diario de una clave solo
    puede acotar el del plan. El cupo se reserva de forma atómica antes de
    enviar. Los formularios web tienen su propio cupo diario por formulario
    y no gastan el de la API: los rellena cualquiera desde Internet.
11. **Verificación de la propiedad de los dominios.** Sin ella, un cliente
    podría dar de alta `gmail.com`, crear `victima@gmail.com` y el motor
    entregaría en local el correo que otros clientes del servidor envían a ese
    dominio. Nadie (tampoco la administración ni un token, así Skyway queda
    cubierto) crea buzones ni alias hasta probar la propiedad: un MX que apunta
    al servidor de la instancia, o el TXT `_mailway.<dominio>` =
    `mailway-verificacion=<token>`, con `token` = primeros 32 hexadecimales de
    HMAC-SHA256(clave maestra, `propiedad:<dominio>:<cliente>`; sin el cliente
    en los dominios anteriores a #244 y en las altas de la administración). Es
    estable, no se guarda y no se puede adivinar. Se comprueba al medir el DNS (también lo
    hace el vigilante mientras está pendiente); una vez probada no se pierde, y
    una consulta que falla no cuenta como «no». Cloudflare crea el TXT al
    aplicar el DNS y, si la zona está activa, la propiedad queda probada al
    instante; una zona pendiente de activación no prueba nada, porque cualquiera
    puede añadir un dominio ajeno a su cuenta. La API lo expone en cada dominio
    (`ownershipVerifiedAt`, `ownershipRecord`) y en la tabla de registros con
    la categoría `verificacion`; sin propiedad, crear buzones o alias responde
    `409 domain_ownership_pending`.

    **Un cliente la demuestra antes del alta** (desde #244). Exigirla solo antes
    del primer buzón llegaba tarde: con dar de alta el dominio de otra empresa
    bastaba para que el correo que le enviaran los demás clientes del servidor
    no saliera. `propiedadprevia.ts` pide el TXT de ese cliente, una zona
    activa en su cuenta de Cloudflare o que cuelgue de un dominio suyo ya
    comprobado; el MX no vale, porque pudo dejarlo así un cliente anterior. A
    la administración no se le exige: responde del servidor entero y Skyway
    hace antes su propia comprobación.

    **El dominio existe en el motor desde su alta.** Con Stalwart 0.16 sus
    claves DKIM y los registros que hay que publicar (con los que también se
    comprueba la propiedad) solo existen con el dominio creado, así que el
    alta lo crea con su DKIM, como en la 1.4; cada buzón o alias lo vuelve a
    asegurar (`asegurarDominioEnMotor`, idempotente). La rama del cambio de
    dominio lo retrasaba hasta el primer buzón o alias (con una tarea única que
    retiraba del motor los dominios sin propiedad), porque para Stalwart un
    dominio que existe es local para todo el servidor; eso solo funcionaba con
    la 0.15 y no se ha integrado (límites conocidos).

    **Recepción en otro proveedor.** Con la propiedad probada por el TXT y el
    MX todavía en otro sitio (un traslado en preparación, o solo el envío en
    Mailway), el dominio ya existe en el motor y volvería a ser local. Cada
    medición anota si el MX público apunta a otro servidor
    (`domains.recepcion_externa`) y Mailway escribe en el motor
    (`session.rcpt.directory`, `queue.strategy.route` y
    `queue.strategy.schedule`) una regla para esa lista: lo que se envía desde
    aquí sale por el MX público, como el resto de Internet, y lo que llega de
    Internet se entrega en local (así no hay bucles tras el cambio de MX). Se
    verificó contra una 0.15.5 real. Si el administrador del motor ha
    personalizado esas claves, no se tocan y se avisa
    (`modules/recepcion.ts`, `engine/recepcion.ts`).

    **Recepción cerrada.** Suspender un cliente cierra el acceso, no la
    entrega. Cuando termina su contrato y pasa el plazo de descarga,
    `clients.recepcion_cerrada_at` hace que el motor rechace cada mensaje para
    sus dominios. Lo rechaza un guion de Sieve en la fase RCPT y no el propio
    motor: quitar el permiso de recibir acepta el mensaje y lo devuelve
    después, y quitar el dominio cuenta como destinatario fallido, con lo que
    Stalwart bloquea la IP de quien envía. Comprobado con 0.15.5, 0.16.27 y
    1.3.1 (`modules/recepcioncerrada.ts`, `engine/recepcioncerrada.ts`).
12. **Marca blanca solo sobre dominios de correo del mismo cliente con la
    propiedad comprobada.** Traefik enruta cualquier nombre que se le
    publique: sin esta regla un cliente podría reclamar el nombre de otra
    aplicación del servidor. Cuenta la propiedad, no que el dominio esté
    activo.

### 3.3 DNS y Cloudflare

13. **DNS con verificación en vivo.** El motor dicta los registros exactos
    (`/api/dns/records/{dominio}`); Mailway descarta los SRV de puertos que no
    se publican, TLSA y nombres de otras zonas, y los compara contra
    resolutores públicos (`MAILWAY_DNS_RESOLVERS`, por defecto 1.1.1.1 y
    8.8.8.8). Un fallo de consulta (`unknown`) no degrada un dominio ya
    verificado: solo un fallo definitivo (`missing`/`mismatch`) lo hace. Las
    listas negras se consultan con el resolutor del sistema (Spamhaus rechaza
    los públicos; su respuesta 127.255.255.x se trata como «no concluyente»).
14. **Cloudflare en un clic, sin romper nada.** Plan previo (crear, actualizar,
    conservar, conflicto), un solo lote transaccional y, si el lote falla,
    aplicación uno a uno. Todo sin proxy; SPF fusionado (sin pasar de 10
    consultas DNS); DMARC existente respetado; MX ajenos solo con
    confirmación, que se elige conflicto a conflicto («Hacer el cambio de
    proveedor» marca solo el MX y lo que va con él) y que se puede deshacer:
    antes de borrar nada se guarda una copia (`cloudflare_copias`, 30 días por
    reemplazo). Mientras el correo llegue a otro proveedor, el SPF y el DMARC
    de un dominio que no los tenía no se crean hasta el cambio, y solo junto
    con el MX: romperían el envío que hoy funciona.

    **Lo que se propone no es siempre lo del motor.** SPF `v=spf1
    a:<servidor> ~all` (autoriza a este servidor antes y después del cambio de
    MX, con una sola consulta), DMARC `p=none` con informes solo si existe
    `dmarc@` o `postmaster@` (con Stalwart 0.15, solo `dmarc@`: decisión 43),
    y nunca el CNAME `mail.<dominio>`, que Mailway no usa y que adelantaría
    la llegada de los dispositivos sin reconfigurar.
15. **Cuentas de Cloudflare de la instancia solo para la administración.** Un
    cliente usa sus propias cuentas y nunca una de la instancia, ni siquiera
    la que quedó asociada a su dominio porque la administración aplicó su DNS
    con ella (hasta la 1.0 sí podía, y eso le permitía reescribir una zona del
    operador con solo dar de alta un subdominio suyo). `soloCliente=1` fuerza
    esta regla aunque la petición llegue con un token de administración
    (Skyway actuando por un usuario que no lo es), en el plan y la aplicación
    del DNS de un dominio, en el alta con `autoDns`, en el DNS de un dominio de
    marca blanca, en el listado, la conexión y el borrado de cuentas y en las
    rutas que solo usan la cuenta de la instancia (DNS de la plataforma y
    ACME del motor), que lo rechazan.

    **El token de Cloudflare del instalador es la cuenta de la instancia.** El
    instalador lo pasa al panel con `tools/cloudflare.js conectar` (y a Skyway
    con su herramienta equivalente) por la entrada estándar, nunca como
    argumento ni en `deploy/.env`. Desde entonces, las altas de dominios del
    administrador (panel, alta de cliente con dominio o Skyway con `autoDns`
    explícito) configuran el DNS solas: **solo crean** lo que falta (ni
    completan el SPF, ni quitan un proxy, ni actualizan un registro; eso queda
    para «Aplicar» tras revisar el plan). `POST /api/domains` sin `autoDns`
    sigue sin tocar Cloudflare: quien llama decide. Repetir el instalador con
    otro token sustituye el de su cuenta en vez de añadir otra.

    **Lo que la administración escribe en una zona del operador queda
    reservado.** Los registros de un dominio (MX, TXT de verificación) siguen
    en la zona aunque el dominio se borre, y bastarían a otro cliente para
    probar la propiedad. Por eso, si se escribieron con una cuenta de la
    instancia, el dominio queda reservado al cliente para el que se
    escribieron (`cloudflare_reservas`): otro cliente, o Skyway con
    `soloCliente=1`, recibe `409 domain_reserved`; la administración puede
    darlo de alta para otro cliente, y la reserva pasa a ese cliente.

    **Registros propios con la huella de la instancia.** Mailway marca lo que
    crea con `Mailway (instancia <huella>)` (HMAC del secreto, que no lo
    revela) y solo actualiza sin confirmación los registros con exactamente
    ese comentario: los de otra instalación que gestione la misma zona son
    conflictos.

### 3.4 Autoconfiguración y Traefik

16. **La autoconfiguración la sirve el panel, no Stalwart.** Stalwart sirve su
    propio autoconfig, pero anuncia todos sus *listeners* (también los que el
    compose no publica, como 143, 110 o 995) y marca como `TLS` puertos con
    TLS implícito. El panel genera Thunderbird *clientConfig*, Autodiscover
    POX y v2, perfiles de Apple con UUID deterministas y MTA-STS
    (`modules/connection.ts`), así el panel, el portal, los enlaces y las rutas
    públicas dicen exactamente lo mismo. Thunderbird busca
    `autoconfig.<dominio del MX>`: servir `autoconfig.<dominio base>` cubre a
    todos los clientes sin DNS propio.
17. **Autodiscover responde siempre 200 y nunca lee `Authorization`.**
    Thunderbird envía ahí la contraseña real por Basic: un 401 le haría
    pedirla de nuevo, y registrarla sería una fuga.
18. **Rutas de Traefik por proveedor HTTP.** Mailway publica en
    `/api/traefik/config` los nombres que necesita (webmails de marca blanca y
    `autoconfig.`/`autodiscover.`/`mta-sts.`), **solo cuando su DNS ya apunta
    aquí**: uno que no resuelve haría fallar Let's Encrypt y acabaría en un
    bloqueo por reintentos. Cada nombre lleva su propio par de routers, sin
    puntos en el nombre, para que un filtro intermedio pueda descartar uno sin
    perder los demás.
19. **Puente de Skyway (≥ 0.34).** El Traefik de Skyway no consulta a Mailway
    directamente, sino a Skyway (`/api/traefik/mailway`), que ya conoce la
    dirección y el token de Mailway, **filtra** lo publicado (solo `Host()`
    hacia contenedores de Mailway, nunca un dominio de Skyway) y conserva la
    última configuración buena. Un Mailway comprometido no puede secuestrar el
    tráfico de otras aplicaciones. Sin Skyway o con una versión anterior, un
    `docker-compose.override.yml` hace que Traefik consulte el panel con
    `X-Mailway-Token`.

### 3.5 Titulares y contraseñas

20. **Verificación local de contraseñas de buzón.** El portal, los enlaces y el
    webmail comprueban la contraseña leyendo el principal del motor y
    comparando su hash `$6$` en el panel (`engine.verifyCredentials`), nunca
    pidiendo al motor que autentique: Stalwart bloquea **para siempre** una IP
    tras 100 fallos al día (`server.auto-ban.auth.rate`), y detrás de Traefik o
    del webmail todas las peticiones comparten IP. Los fallos se cuentan en el
    panel (5 por buzón y 20 por IP cada 15 minutos).
21. **Una contraseña de aplicación no gestiona el buzón.** Sirve para IMAP y
    SMTP, pero no para entrar en «Mi buzón» ni cambiar la principal. Cada
    buzón admite hasta 25 activas (`409 app_password_limit`): lo comprueba
    `createAppPassword`, junto con el cliente y el buzón suspendidos, para que
    el panel, «Mi buzón» y las integraciones no puedan saltárselo.
22. **Cambio de contraseña desde el webmail por el panel.** El complemento
    `password` de Roundcube (driver `httpapi`) llama a `/api/webmail/password`
    por la red interna con un secreto compartido. No se usa
    `/api/account/auth` de Stalwart porque borra las contraseñas de
    aplicación.
23. **Enlaces de configuración con contraseña de corta vida.** El token (256
    bits) solo existe como hash; la contraseña va cifrada y se borra al
    caducar, al revocar, al marcar «Ya lo he configurado» o al cambiar la
    contraseña del buzón. Al crear el enlace, la contraseña se comprueba antes
    de guardarla; para que esa comprobación no sirva de oráculo, cada fallo
    cuenta por buzón (5 en 15 minutos → `429 rate_limited`) y, si el motor no
    responde, no se guarda nada (`503 engine_unreachable`).

### 3.6 Motor detrás del proxy

24. **Ajustes recomendados del motor** (asistente, instalador y
    `POST /api/engine/recommended`): `server.hostname` (sin él, Stalwart
    anuncia el ID del contenedor en su DNS), `http.use-x-forwarded=true`
    (sin él, un escáner que pide `/wp-login.php` por Traefik banea la IP de
    Traefik) y `server.allowed-ip.<red interna>` (exime del bloqueo solo al
    webmail y, en la instalación autónoma, al panel). Con la 0.16, los mismos
    ajustes (más el 587 con STARTTLS, que ya no viene por defecto, y sin el
    autoservicio del motor) los aplica el panel también desde el instalador,
    con su herramienta de terminal (`motor.js provisionar`): el instalador
    no duplica esa lógica, y reinicia el motor cuando una escucha nueva lo
    pide. Traefik quita la cabecera `Forwarded` antes del motor, que la
    leería antes que `X-Forwarded-For`.
25. **Red interna con subred fija** (`10.203.53.0/24`, motor en
    `10.203.53.10`). Poco común para no chocar con redes de Docker ni VPN, y
    fija para que la exención cubra solo al webmail. El webmail fija
    `mailway-mail` a esa IP (`extra_hosts`) para no entrar por la red del
    proxy.
26. **Certificado del motor.** Con la 0.16, siempre el de Traefik con el
    extractor propio (perfil `tls`, `deploy/tls/extractor.py`): toma de
    Traefik solo el certificado del servidor de correo, lo valida antes de
    usarlo, lo da al motor (con la 0.16, un certificado de tipo «File» que
    crea por JMAP), comprueba 993/465 y vuelve al anterior si falla. El ACME
    de la 0.16 exigiría darle la gestión automática del DNS de un dominio.
    Con la 0.15, además, el ACME del propio Stalwart con DNS-01 en
    Cloudflare. El vigilante recarga los certificados a diario y avisa si
    caducan.

### 3.7 Seguridad del panel

27. **CSRF y proxy.** Las peticiones mutantes con cookie que el navegador marca
    como de otro sitio se rechazan (`403 cross_site_request`): `SameSite=Lax`
    no basta cuando otra aplicación del mismo servidor comparte sitio.
    `MAILWAY_TRUST_PROXY` (1 salto por defecto) evita que el cliente falsee su
    IP con `X-Forwarded-For` y esquive los límites de intentos.
28. **Tokens de gestión con los permisos de su usuario**, verificados en cada
    petición (sin caché); crearlos exige sesión de navegador, igual que cambiar
    la contraseña del panel y conectar, cambiar o probar el motor
    (`requireSession` y `requireAdminSession`): de otro modo, un token
    filtrado podría desviar la contraseña del motor a otro servidor. Con
    `Bearer` no se lee la cookie.

Detalle en [SEGURIDAD.md](SEGURIDAD.md).

### 3.8 Actualizaciones

29. **Parches automáticos, pero probados.** Todas las imágenes llevan su
    versión exacta (Dockerfile y compose): nada cambia en un servidor sin
    haber pasado la CI. Dependabot agrupa cada lunes los parches de npm, de
    las imágenes y de las acciones, y `parches-automaticos.yml` fusiona un
    grupo solo cuando han terminado bien todas las comprobaciones de su
    commit, incluida la imagen del panel arrancada y, si cambian los compose,
    la pila con Stalwart y Roundcube reales; sin ejecutar nunca el código del
    PR con permisos de escritura. Solo parches (en seguridad, también menores), y los de Stalwart, cada
    serie por su lado (una carpeta por motor) y solo si pasan además las
    pruebas con los motores reales (el panel contra cada uno, la pila con
    cada uno y la migración): un parche no migra los datos del motor; un
    cambio de serie sí, y nunca llega solo (decisión 31).
30. **Actualización del servidor con vuelta atrás.** `mailway update --auto`
    (`deploy/mailway.sh`, cada noche con `mailway auto-update on`) no toca
    nada sin versión nueva; con ella, exige que el servidor supere antes
    `instalar.sh --comprobar` y `/api/health` del panel, guarda el commit
    anterior en `deploy/.actualizacion`, aplica, comprueba durante tres
    minutos y, si falla, vuelve al commit anterior con sus imágenes exactas
    y lo comprueba (códigos 0, 1 y 2). No restaura bases de datos: las
    migraciones del panel solo añaden y el panel anterior ignora las que no
    conoce. Una versión que falla se reintenta una vez; una actualización
    interrumpida se retoma. Avisa a la administración con `tools/avisar.js`
    (Avisos y sus canales). Junto a Skyway, el panel lo sigue desplegando
    Skyway desde GitHub y no se vuelve atrás desde aquí. Nunca cambia de
    motor: con la 0.15 recuerda su fin de soporte (1 de diciembre de 2026) y
    cómo migrar. Con las copias externas de Skyway configuradas, antes de
    aplicar una versión nueva copia el correo (lo que se copia de Mailway lo
    declara `deploy/copias.sh`, y su prueba exige una regla para cada volumen
    de los compose); si esa copia falla, avisa y sigue.

### 3.9 Stalwart 0.16

31. **Migración explícita, comprobada antes de abrir y con vuelta atrás.**
    `instalar.sh --migrar-motor` (`sudo mailway migrar-motor`) sigue el
    procedimiento oficial de Stalwart con el script oficial (descargado de
    un commit fijo y comprobado con su sha256: su licencia no permite
    incluirlo) y `stalwart-cli apply`, y lo adapta a Mailway: comprobaciones
    sin cambiar nada; panel en mantenimiento y copia de los hashes de las
    contraseñas (la 0.16 ya no los devuelve); copia de los datos de la 0.15
    (montados en solo lectura) a volúmenes nuevos **con fecha**; modo
    recuperación solo para `apply`; un primer arranque **sin puertos
    públicos** para los ajustes del panel (también las suspensiones, que el
    script no conserva), el certificado y la comparación con el volcado; y
    solo entonces el motor definitivo. Cualquier fallo antes de su
    comprobación (la de `--comprobar`) vuelve a la 0.15 sola; en ella, el DNS
    público, el PTR y el puerto 25 de salida solo avisan: no dependen del
    motor, y volver atrás por ellos pararía otra vez el correo sin arreglar
    nada. El volumen de la 0.15 nunca se
    escribe: es la copia de seguridad, la vuelta atrás (`--revertir-motor`)
    y solo se borra con una orden aparte que pide su nombre
    (`--retirar-motor-anterior`). Una migración nueva nunca reutiliza los
    volúmenes de un intento: nada hay que borrar para repetirla.
32. **En modo recuperación no se aplica ningún ajuste.** Si allí se crea una
    escucha, los ajustes de autenticación o un registro de eventos, el
    primer arranque normal ya no crea los suyos por defecto (se queda sin
    escuchar en 25, 465 y 993, o con los roles de usuario vacíos). Por eso
    el panel provisiona con el motor ya arrancado normalmente; la única
    excepción es el registro de eventos en la salida estándar, que se crea a
    propósito para que no se cree el de `/var/log/stalwart` (que la imagen no
    tiene).
33. **Administrador de recuperación como única credencial.** La 0.16 acepta
    `STALWART_RECOVERY_ADMIN` en cada arranque (también fuera del modo de
    recuperación), y sale de la misma `STALWART_ADMIN_PASSWORD` de
    `deploy/.env`. La cuenta `admin@<servidor>` que crea el primer arranque
    se borra (aún vacía). El dominio por defecto del sistema es el propio
    nombre del servidor, reservado: así ningún dominio de un cliente queda
    como el del sistema (el motor no deja borrarlo).
34. **En `mail.<dominio>`, solo lo que necesitan los programas de correo.**
    La 0.16 sirve una web de administración y otra de autoservicio desde las
    que un titular podría cambiar su contraseña o crearse contraseñas de
    aplicación a espaldas de Mailway: Traefik publica una lista de rutas
    permitidas (JMAP, `.well-known`, DAV, autoconfiguración, salud) y
    responde 403 a todo lo demás, también a lo que añada un parche.

### 3.10 Correo web: Roundcube y Bulwark

35. **Dos opciones equivalentes, por cliente y solo en sus webmail
    propios.** Los clientes nuevos nacen con Roundcube (Ajustes → Correo web
    puede elegir Bulwark para ellos); los que ya existían conservan el suyo
    hasta que la administración los pasa, en su ficha o todos a la vez, y
    nunca cambian solos: cambia lo que ven todos sus usuarios. La
    dirección general es una sola para todos: con Bulwark activo, lleva a cada
    buzón a su correo web; sin él, es Roundcube. Bulwark exige estar instalado (las tres variables
    `MAILWAY_BULWARK_*`; el instalador lo activa por defecto con Stalwart
    0.16 y respeta `MAILWAY_BULWARK=0`) y Stalwart 0.16, porque el navegador
    habla JMAP directamente con el motor. Las rutas de Traefik eligen el destino
    nombre a nombre (`mailway-bulwark` o `mailway-webmail`) y vuelven solas a
    Roundcube si Bulwark deja de estar disponible o el motor no es 0.16. Para
    decidirlo sin esperar al motor en cada sondeo de Traefik, el panel guarda
    la última versión que lo ha visto responder (`engine/apiconocida.ts`).
36. **CORS del motor solo mientras hace falta, y bloqueos que caducan.**
    Todo lo que manda a alguien a Bulwark (elegirlo para un
    cliente, pasar a todos, elegirlo para los clientes nuevos y el alta de
    un cliente que nace con él, si Ajustes lo ha elegido para los nuevos) abre `Http.usePermissiveCors` **antes** de
    guardarlo, bajo el mismo cerrojo que lo cierra (nunca hay un cliente
    servido por Bulwark con el CORS cerrado). Si el alta no puede abrirlo
    (motor caído, mantenimiento, recarga fallida), el cliente nace con
    Roundcube, con una entrada en su Actividad y un aviso para la
    administración. El vigilante lo reabre si hace falta (Bulwark recién
    activado, el motor recién migrado o reinstalado) y se cierra cuando ya
    nadie lo necesita: ni clientes con Bulwark ni clientes nuevos que vayan
    a nacer con él.
    Los bloqueos automáticos de direcciones IP del motor caducan a la hora (por
    defecto, nunca): con Bulwark los usuarios llegan al motor desde su IP real
    y una pestaña abierta tras cambiar la contraseña sigue reintentando con la
    antigua, lo que bloquearía para siempre una oficina entera tras NAT; y 36
    mensajes de un servidor ajeno a direcciones que no existen dejarían sin su
    correo a todos los clientes. Lo mantiene el vigilante, también en las
    instalaciones anteriores (`docs/SEGURIDAD.md`, «Bloqueos automáticos de
    direcciones IP»). «Mi buzón» pide además cerrar el correo web tras el
    cambio.
37. **Imágenes de marca subidas a Bulwark, con nombre por contenido.** El
    panel las guarda (es la fuente de verdad) y las sube a Bulwark
    (`POST /api/admin/branding`), en lugar de servirlas él: así se ven en el
    mismo origen del correo web, con las cabeceras de Bulwark, sin depender
    del panel en cada pantalla de acceso, y Bulwark puede generar con ellas el
    icono de la aplicación, que solo genera a partir de ficheros propios. Como Bulwark
    nombra el fichero por nombre de host y hueco, y el navegador (una hora) y
    Bulwark (en memoria, el icono) guardan cada dirección, el panel sube cada
    imagen con un «host» sacado de su sha256 (`mw-<32 hex>`): cada versión
    tiene su dirección, la misma imagen en varios webmail se sube una vez y la
    que deja de usarse se retira. Solo PNG, JPEG o WebP comprobados por su
    contenido (y sus dimensiones leídas de la cabecera, sin decodificar),
    nunca SVG: en el origen del correo web sería código.
38. **Sincronización idempotente con una sola sesión.** Bulwark limita los
    inicios de sesión de administración (también los buenos), así que el
    panel usa un único cliente de su API para todo el proceso y reutiliza la
    sesión. Guarda la huella de lo último aplicado: si no cambia, no se
    conecta (salvo una revisión cada 6 horas que repone lo que alguien haya
    tocado o un volumen perdido), y si cambia solo escribe lo que difiere. Va
    en segundo plano, bajo el cerrojo `bulwark`, sin bloquear ninguna ruta;
    los fallos se reintentan con espera creciente (o la que pida Bulwark) y
    avisan al tercero seguido.

### 3.11 Cambio de dominio

39. **El usuario del motor no es siempre la dirección.** Tras «Pasar», el
    correo de cada buzón ya va a la dirección nueva, pero los dispositivos
    siguen entrando con el usuario anterior hasta que su titular los
    actualiza (o hasta la baja del dominio anterior, que lo hace por él).
    `mailboxes.usuario_motor` guarda ese usuario solo cuando no coincide con
    la dirección, y todo lo que habla con el motor por un buzón pasa por
    `loginParaMotor()` (contraseñas, contraseñas de aplicación, suspensión,
    nombre visible, credenciales internas, migración del motor) y, para los
    destinos de los alias, por `nombreEnMotor()`. Un renombrado sin
    respuesta deja `usuario_cambiando_a`: hasta que el conciliador sabe cuál
    de los dos nombres existe, lo que necesita el motor responde 409
    `mailbox_login_updating`, y la contraseña se sigue comprobando con la
    copia local (decisión de la 1.4), que no depende del nombre.
40. **Mismo contrato con los dos motores.** El cambio se expresa con
    `getPrincipal`, `setAddresses`, `renamePrincipal`, `reloadDirectory` y
    `removeDkim`. En 0.15 el «nombre» es el del principal y las direcciones,
    su lista `emails`. En 0.16 el nombre es la dirección principal de la
    cuenta o la lista y las demás son sus `aliases`: la principal no se puede
    quitar ni mover con `setAddresses` (lo hace `renamePrincipal`, que cambia
    nombre, dominio y alias en una sola escritura y conserva el id, el correo
    y las credenciales), las listas tienen las direcciones de sus destinos y
    se redirigen a la nueva cuando se quita una, y no hay caché que recargar.
    La 0.16 admite el inicio de sesión por un alias con la misma parte local,
    así que tras renombrar el usuario anterior sigue entrando hasta la baja.
41. **No se cambia de versión el motor a mitad de un cambio de dominio.** La
    migración oficial convierte cada cuenta por su nombre y sus direcciones:
    con un cambio abierto o con buzones que siguen con el usuario anterior,
    el panel no sabría con qué usuario queda cada uno. La herramienta del
    motor lo dice en su estado (`bloqueo`), el instalador no empieza y
    `capturar` se niega. A la inversa, mientras el motor está en
    mantenimiento ningún cambio de dominio escribe en él.
42. **Lo que la 1.4 crea alrededor de un dominio sigue al cambio.** El
    webmail de marca del dominio anterior se crea en el nuevo con el mismo
    nombre (automático si lo era) y pasa a principal cuando funciona; Bulwark
    lo recoge al entrar en servicio, porque su marca es del cliente. La baja
    retira antes la cuenta oculta `configuration@` del dominio anterior.

### 3.12 Correo no deseado

43. **El filtro de Stalwart, completo y vigilado por el panel.** Se usa el
    del motor y no Rspamd: ya puntúa, aprende de cada buzón y mueve a
    «Junk Mail», y otro servicio duplicaría eso con su propia integración.
    Le faltaba esto (comprobado con 0.15.5 y 0.16 reales):
    - Reglas. La 0.15 las descarga de `releases/latest`, que desde la v3
      (solo para 0.16) no tiene su fichero: ningún 0.15 de Mailway tenía
      reglas y todo llegaba con 0 puntos. Se fija la v2.0.5, la última
      compatible. La 0.16 solo las descarga en su primer arranque: el panel
      le pide la actualización cada semana.
    - Suplantación. Con las reglas, el phishing que dice ser un banco en el
      nombre visible («CaixaBank <lauren@web.sendat.com>») se quedaba en
      4,1 puntos (el umbral es 5). Dos reglas de Mailway: la marca en el
      nombre visible con un dominio que no es suyo (6 puntos) y las frases
      de phishing en español sin DMARC válido (2). El ejemplo sube a 11,1 en
      las dos series, y el correo legítimo de prueba (también el de un banco
      desde su dominio y el de una persona apellidada Santander) no cambia.
    - Venta no pedida y estafas. Con todo lo anterior, ninguno de 22
      mensajes de ejemplo llegaba a Spam (Stalwart 1.3.1, remitente bien
      autenticado). Tres reglas más, por lo que dice el texto: con ellas se
      apartan 39 de 49, y ninguno de los 64 buenos. De los 12 escritos sin
      volver a tocar las reglas, 5: una lista de frases no generaliza, y el
      resto depende del clasificador, que aprende de cada buzón. Se
      prefirió eso a bajar el umbral, que apartaría correo bueno.
    - Listas de bloqueo. No responden a los resolutores públicos: el motor
      pregunta a `mailway-dns` (unbound recursivo en la red interna) y, si no
      responde, a dos de respaldo, así que su caída no deja al motor sin DNS.
      Las listas de serie que cuentan cualquier respuesta como listado se
      desactivan y se sustituyen por otras que solo aceptan 127.0.0.2: una
      respuesta de bloqueo que llegue por el respaldo nunca suma.
    - Remitente propio: guion Sieve de sistema en DATA (From igual a MAIL
      FROM) y Spam borrado a los 30 días, aplicados con el filtro.
    - Informes automáticos: los agregados de DMARC y los de TLS que otros
      servidores envían a `postmaster@` se quedan en el motor (los analiza y
      los guarda 30 días) y no se entregan en ningún buzón; un mensaje normal
      a `postmaster@` sigue llegando a quien eligió el cliente. Con 0.16 y
      1.x (`x:ReportSettings`, `engine/informes.ts`). Stalwart 0.15 no
      distingue un informe de un mensaje normal y retenerlos sería descartar
      todo lo que va a `postmaster@`: allí no se toca y el DMARC propuesto
      solo pide informes a `dmarc@`.
    `engine/antispam.ts` lo define para las dos series y el vigilante lo
    aplica cada hora (`modules/antispam.ts`), también en las instalaciones
    que ya existían. No entra en los ajustes recomendados: depende de que el
    motor llegue a GitHub y no debe parar la puesta en marcha ni la
    migración. Lo que sale mal queda en Avisos y en Ajustes → Servidor de
    correo.

    **Límite de envío por buzón.** La cuota de envío era solo de la API: un
    buzón que entra por SMTP con su contraseña enviaba sin tope. Cada plan
    dice cuántos destinatarios al día admite cada buzón (`smtpDailyLimit`) y
    el motor lo aplica con un limitador por usuario autenticado, evaluado en
    cada destinatario; el tope de cada dominio va en una búsqueda en memoria
    del motor, porque los limitadores son reglas globales. El tope del motor
    es el del plan más el cupo diario de la API del plan: `/v1/send` se
    autentica como el buzón y el motor no distingue sus envíos.
    `engine/limiteenvio.ts` lo define para las dos series y
    `modules/limiteenvio.ts` lo concilia al arrancar, tras cada cambio de
    plan o de dominio y desde el vigilante. Tampoco entra en los ajustes
    recomendados: depende de los planes y de los dominios, no de la
    instalación. Detalle en [SEGURIDAD.md](SEGURIDAD.md#límite-de-envío-por-buzón).

### 3.13 Stalwart 1.x

44. **La 1.x se migra con `stalwart-migrate`, como la 0.16.**
    `sudo mailway migrar-motor` en un servidor con la 0.16 la lleva a la 1.x
    con la herramienta oficial (`stalwart-migrate`, imagen con versión
    exacta), que solo admite una 0.16 concreta (`MIGRAR_1_DESDE`): un parche
    de la 0.16 va con un `stalwart-migrate` que lo lea, y la CI falla si no
    coinciden. Misma forma que la decisión 31: comprobaciones sin cambiar
    nada, mantenimiento, copia en caliente y copia final con la 0.16 parada
    a volúmenes nuevos con fecha, un primer arranque sin puertos públicos
    para los ajustes del panel y las comprobaciones, y vuelta atrás sola si
    algo falla. `stalwart-migrate` corre sin red, sin privilegios y con los
    volúmenes de la 0.16 en solo lectura. La copia conserva contraseñas,
    contraseñas de aplicación, suspensiones, DKIM y roles: no se invalida
    nada. `--revertir-motor` usa su `rollback --forward-state`, que se lleva
    a la 0.16 lo recibido con la 1.x.
45. **Permisos nuevos de los roles, solo al retirar la 0.16.** Cada versión
    de la 1.x añade permisos a sus roles por defecto con
    `STALWART_UPDATE_ROLE_PERMISSIONS=true`, pero con ellos el `rollback` de
    `stalwart-migrate` ya no puede leer los datos. Mientras se puede volver
    a la 0.16 la variable queda en `false`; `--retirar-motor-anterior` la
    pone en `true` y recrea el motor.
46. **Un driver, dos dialectos.** 0.16 y 1.x se gestionan igual por JMAP: la
    API sigue siendo `jmap016` (así una migración no invalida credenciales
    que `stalwart-migrate` copia) y `stalwart016.ts` traduce los ajustes que
    cambian de nombre (`useXForwarded` → `clientIpSource` y
    `forwardedHops`, `tlsImplicit` → `implicitTls`, `enabled` → `enable`
    en los alias). La serie se lee del propio motor en cada comprobación
    (`x:Http/get`, y si no basta, `x:Exchange/get`) y solo cambia lo que se
    escribe y lo que se enseña («Stalwart 1.x (JMAP)»). La pasarela del
    motor sigue haciendo falta: la 1.x también toma el último salto de
    `X-Forwarded-For`.
47. **Bulwark 1.22 mientras quede alguna 0.16.** La imagen de Bulwark es la
    misma para todas las instalaciones y la 1.23 exige Stalwart 1.0.3 o
    posterior; la 1.22.2 funciona con las dos series.

## 4. Modelo de datos

SQLite en `/data/mailway.db`. Migraciones incrementales en
`server/src/core/db.ts`: cada una se ejecuta una vez, en orden, y nunca se
edita una ya publicada. Las dos bases (`mailway.db` y `trafico.db`) guardan con
`synchronous = FULL`: lo que el panel confirma está en el disco y un corte de luz
no se lo lleva.

| Migración | Contenido |
|---|---|
| `001-esquema-inicial` | Tablas base (abajo). |
| `002-marca-blanca-y-alertas` | `client_domains`, `alerts`. |
| `003-integraciones-y-portal` | `management_tokens`, `cloudflare_accounts`, `setup_links`, `mailbox_sessions`, `app_passwords`; columnas `domains.cloudflare_account_id`, `domains.cloudflare_zone_id`, `domains.dns_applied_at`, `mailboxes.used_bytes`, `mailboxes.usage_checked_at`, `clients.external_ref` (índice único parcial). |
| `004-propiedad-de-dominios` | `domains.owner_verified_at`. Los dominios anteriores ya verificados o con buzones o alias se marcan como comprobados, para no romper nada. |
| `005-idempotencia-de-envios` | `send_idempotency`: respuesta de cada envío con `Idempotency-Key`, 24 h por clave de API. |
| `006-formularios-web` | `forms` (formularios de contacto para webs estáticas) y `messages.form_id`. |
| `007-origen-de-los-envios` | `messages.source` (`api` o `form`, se conserva al eliminar el formulario) e índice por formulario: el cupo de la API solo cuenta `api` y cada formulario tiene el suyo. |
| `008-reservas-de-cloudflare` | `cloudflare_reservas`: dominios cuyo DNS escribió la administración con una cuenta de la instancia, con el cliente para el que se escribió (sin claves foráneas: sobrevive al dominio y al cliente). Rellena las de la 1.0: dominios con `dns_applied_at` y la zona anotada cuya cuenta es de la instancia o ya no existe. |
| `009-perfil-de-buzones` | `mailbox_photos`: foto de cada buzón (tipo comprobado por su firma, bytes y fecha para invalidar la caché), aparte de `mailboxes` para que los listados no carguen imágenes. |
| `010-enlaces-recuperables` | `setup_links.token_enc`: token del enlace cifrado con la clave maestra para que la administración pueda volver a enviarlo; se vacía al caducar o revocar. |
| `011-invitaciones-de-clientes` | `client_invites`: enlaces de bienvenida de cada cliente (correo y nombre del contacto, hash y copia cifrada del token, caducidad, apertura, aceptación con el usuario creado, o el que ya existía en el cliente, y revocación). |
| `013-webmail-automatico` | `webmail_descartados`: nombres de webmail de marca eliminados a mano, que el alta automática de `webmail.<dominio>` no vuelve a crear (darlo de alta a mano lo saca de la lista); `clients.webmail_automatico` (interruptor del cliente, activado por defecto) y `client_domains.automatico` (lo dio de alta el webmail automático: es lo que se retira al desactivarlo). |
| `012-entrega-de-la-configuracion` | `mailboxes.configured_at` (primer momento en que el titular demostró tener acceso, o marcado a mano; se vacía cuando el panel le cambia la contraseña o reinicia la configuración), `remitentes_configuracion` (cuenta oculta `configuration@` de cada dominio, con la contraseña cifrada) y `envios_configuracion` (correos de configuración enviados o fallidos: destinatario, enlace, quién y cuándo; sirven para el último envío y los límites por hora). |
| `014-credenciales-locales` | `credenciales_buzon`: copia cifrada del hash `$6$` de la contraseña principal de cada buzón (Stalwart 0.16 enmascara los secretos); columnas de `app_passwords` (`verifier`, `engine_api`, `invalidated_at`, `invalidation_notified_at`) y de la credencial SMTP de `api_keys` y `forms` (`smtp_engine_api`, `smtp_invalidated_at`) para el cambio de versión del motor. |
| `015-correo-web-por-cliente` | `clients.webmail_motor` (`roundcube` por defecto o `bulwark`), `webmail_marca` (nombre, nombre corto, empresa y enlaces de la marca de Bulwark) y `webmail_marca_imagenes` (logotipos e iconos: tipo comprobado, bytes, sha256 y dimensiones; aparte para no leer los bytes al comparar). |
| `016-recepcion-externa-y-copias-dns` | `domains.recepcion_externa` (el MX público apunta a otro servidor: lo enviado desde aquí sale por ese MX) y `cloudflare_copias`: lo que borraron los reemplazos en Cloudflare (una fila por dominio que acumula los reemplazos; cada entrada lleva su fecha y se puede deshacer durante 30 días). Tolera un esquema que ya lo tenga (ver más abajo). |
| `019-llaves-de-acceso` | `user_passkeys` y `mailbox_passkeys` (llaves de acceso de los usuarios del panel y de los titulares: id de la credencial, nombre en el que funciona, clave pública, contador, AAGUID, sincronizada, nombre y fechas; se borran con su usuario o su buzón), `webauthn_challenges` (desafíos de un solo uso, 5 minutos) y `webmail_passkey_sessions` (sesiones de Roundcube abiertas con llave: hash del código de un solo uso, contraseña de aplicación temporal del motor, cifrada solo hasta que se canjea, caducidad y retirada). |
| `020-colores-del-correo-web` | `webmail_marca.color_tema` y `webmail_marca.color_fondo`: colores de la aplicación instalada de Bulwark de cada cliente (vacío: los de Bulwark). |
| `021-columnas-del-webmail-automatico` | Añade `clients.webmail_automatico` y `client_domains.automatico` solo si faltan: la primera versión publicada de `013-webmail-automatico` (en la rama del webmail automático) no las creaba, y una base que la ejecutó tenía 013 marcada sin ellas. En el resto de bases no cambia nada. |
| `022-bienvenida-del-correo-web` | `clients.bulwark_desde` (cuándo pasó el cliente de Roundcube a Bulwark), `mailboxes.bienvenida_correo_web_at` (cuándo cerró el titular la bienvenida «Hemos renovado tu correo web»: solo se muestra una vez y a los buzones que ya existían al cambiar) y `servicio_marca_imagenes` (logotipo del servicio que la firma). |
| `023-correo-web-nuevo-principal` | Los ajustes de correo web guardados con `paraNuevos: roundcube` (que entonces se escribía al guardar cualquier ajuste) pasan una vez a `bulwark`. Los clientes que ya existen no cambian. El valor predeterminado actual, sin nada guardado, es `roundcube`; solo un `bulwark` guardado lo cambia. |
| `028-accesos-de-un-solo-uso` | `sso_accesos`: accesos de un solo uso al panel de un cliente para el «Abrir mi correo» del Área de clientes (usuario, cliente, hash del token, quién lo pidió, creación, caducidad a 120 s y uso). Las filas duran una hora: cuentan para el tope de 30 por usuario y hora. |
| `029-destinatarios-de-los-envios` | `messages.recipients`: destinatarios de cada envío (`to` + `cc` + `bcc`), que es lo que cuenta el cupo diario de `/v1/send`. Los envíos anteriores cuentan 1. |
| `030-limite-de-envio-por-buzon` | `plans.smtp_daily_limit`: destinatarios al día que el motor admite a cada buzón del plan por SMTP y correo web (1000 por defecto). Los planes que ya existían reciben 1000, salvo los que tienen la API sin límite diario, que reciben 1 000 000 (el máximo del motor) para no cortar sus envíos por API. |
| `038-propiedad-por-cliente` | `domains.propiedad_ref`: el cliente con el que se calcula el TXT de verificación. Los dominios pendientes pasan a tener el de su cliente; los ya comprobados quedan como estaban (`NULL`, el TXT sin cliente). |
| `039-buzones-contratados` | `clients.buzones_contratados`: buzones que paga el cliente cuando se cobran por unidades; los pone Skyway. `NULL` en todos los que ya existían: manda el máximo del plan. |
| `040-recepcion-cerrada` | `clients.recepcion_cerrada_at`: cuándo dejaron de recibir correo los buzones de un cliente suspendido. `NULL`, lo reciben. |
| `017-cambio-de-dominio` | `domain_migrations` (cambio de dominio de un cliente: origen, destino, estado, paso, error, origen panel o Skyway, lo que creó el cambio y fechas; un dominio en un solo cambio abierto, como origen o como destino) y `domain_migration_items` (buzones y alias que se mudan); en `mailboxes`, `usuario_motor` (usuario del motor cuando no es la dirección: pendiente de actualizar dispositivos; único), `usuario_cambiando_a` (cambio de usuario en curso), `login_anterior` (el webmail traslada su fila) y `semilla_perfil` (dirección con la que nació el perfil de Apple). Tolera un esquema que ya lo tenga. |

Las migraciones 016 y 017 son las de la rama del cambio de dominio, que las
publicó antes de la 1.4 como `009-recepcion-externa-y-copias-dns` y
`011-cambio-de-dominio`; al integrarla en la 1.5 se renumeraron al final
(nunca se edita una publicada, y 009 a 015 ya eran otras). Un servidor que
llegó a ejecutar esa rama tiene ya sus tablas y columnas y conserva esos ids
en `_migrations`: por eso 016 y 017 son código (`aplicar`), no SQL fijo, y
crean solo lo que falta (`CREATE TABLE IF NOT EXISTS`, una columna solo si
`PRAGMA table_info` no la tiene). Los ids antiguos se quedan como están y no
se vuelven a ejecutar.

```
plans              límites por plan (dominios, buzones, alias, cuota, API/día, API/minuto,
                   envíos por buzón al día)
clients            cliente → plan, suspensión, notas internas (solo la administración),
                   external_ref (p. ej. skyway:project:<id>), webmail_motor
                   (roundcube | bulwark), buzones_contratados (NULL = los del plan)
users              usuarios del panel: admin (todo) | client (su cliente); deshabilitables
sessions           sesiones del panel (hash del token, caducidad, IP, agente)
management_tokens  tokens de gestión: prefijo, hash, caducidad, último uso, revocación
domains            dominio → cliente, selector DKIM, último informe DNS (JSON), estado,
                   cuenta y zona de Cloudflare, dns_applied_at, owner_verified_at,
                   recepcion_externa
cloudflare_copias  copia de lo reemplazado en Cloudflare (para deshacerlo, 30 días por reemplazo)
mailboxes          buzón → dominio (local_part único por dominio), cuota, estado, ocupación,
                   configured_at (el titular ya lo tiene configurado), usuario_motor
                   (usuario del motor si no es la dirección), usuario_cambiando_a,
                   login_anterior, semilla_perfil
domain_migrations  cambios de dominio de un cliente (origen, destino, estado y paso)
domain_migration_items  buzones y alias de cada cambio
aliases            alias → destinos (JSON: buzones del cliente o externos)
app_passwords      contraseñas de aplicación: secreto tal como está en el motor, revocación
setup_links        enlaces de configuración: hash del token, contraseña cifrada opcional
envios_configuracion  correos de configuración a los titulares: destinatario, estado, enlace
remitentes_configuracion  cuenta oculta configuration@ de cada dominio (contraseña cifrada)
client_invites     enlaces de bienvenida de los clientes: contacto, hash y token cifrado, estado
sso_accesos        accesos de un solo uso al panel de un cliente (hash del token, 120 s, usado)
mailbox_sessions   sesiones de «Mi buzón»
user_passkeys      llaves de acceso de los usuarios del panel (WebAuthn; nombre en el que funcionan)
mailbox_passkeys   llaves de acceso de los titulares en «Mi buzón»
webauthn_challenges  desafíos de WebAuthn (un solo uso, 5 minutos)
webmail_passkey_sessions  sesiones del webmail abiertas con llave (contraseña temporal del motor)
mailbox_photos     foto de cada buzón (tipo comprobado, bytes, fecha para la caché)
api_keys           claves de envío: prefijo, hash, remitente, credencial SMTP cifrada,
                   límite diario opcional, revocación
messages           registro de cada envío por API o formulario (estado, error, message-id,
                   tamaño, source api|form, form_id, recipients: destinatarios que cuentan
                   para el cupo diario)
forms              formularios de contacto: clave pública mwf_, buzón destinatario,
                   orígenes permitidos, asunto, credencial SMTP cifrada, Turnstile
                   (secreto cifrado), activo, contador
api_usage          contador diario de destinatarios por clave
send_idempotency   Idempotency-Key de /v1/send: hash del valor y del cuerpo, respuesta
                   guardada 24 h por clave de API
cloudflare_accounts  cuentas de Cloudflare (token cifrado; client_id NULL = instancia)
client_domains     dominios de marca blanca (webmail | panel) y su estado
webmail_marca      marca de Bulwark de cada cliente (textos y enlaces)
webmail_marca_imagenes  sus logotipos e iconos (PNG, JPEG o WebP; sha256 y dimensiones)
traslados_correo   traslado del correo de otro proveedor: estado y cifras; servidor, usuario y
                   contraseña cifrada solo mientras está abierto (uno por buzón); turno y
                   última señal de la copia en curso
credenciales_buzon copia cifrada del hash $6$ de la contraseña principal de cada buzón
alerts             incidencias del vigilante (una abierta por dedupe_key, índice parcial)
audit_log          quién hizo qué, cuándo, desde qué IP y con qué token (el cliente no ve
                   la IP ni el correo de la administración)
login_attempts     intentos fallidos (panel por IP y correo; portal por buzón e IP;
                   enlaces con contraseña por buzón; token de puesta en marcha por IP)
settings           ajustes de instancia y motor, estado de autoconfiguración, cachés
```

Reglas de integridad que protegen al usuario:

- No se borra un plan en uso ni el último plan, un cliente con dominios, un
  buzón remitente de una clave activa ni un buzón que recibe formularios.
- Borrar un dominio con buzones o con dominios de marca blanca exige escribir
  su nombre; se limpia primero el motor y después el panel, buzón a buzón, de
  modo que un fallo a mitad deja el panel coherente y repetir completa el
  borrado. La respuesta cuenta las claves de API que dejan de funcionar con
  sus buzones, las direcciones de los alias de otros dominios que se
  actualizan o se eliminan y los nombres de marca blanca que se eliminan con
  él.
- Borrar un buzón lo retira antes de los alias que reenvían a él.
- Contraseñas, tokens y claves se muestran **una sola vez**.

## 5. Frontend

Interfaz clara y sobria (contrato completo en [DESIGN.md](../DESIGN.md)):
fondo gris verdoso claro, tarjetas blancas con esquinas suaves, un único color
de identidad (verde petróleo) para la acción principal y la navegación, y
colores de estado solo para calificar datos. Cada comprobación se presenta con
su valor, lo esperado y su estado (`Medida`), y cada estado vacío con el icono
de la vista y el siguiente paso (`Vacio`). Interfaz en español profesional y
neutro, que trata al lector de tú, operable con teclado, con estados de carga,
vacío y error en todas las vistas y sin desplazamiento horizontal en móvil. El
portal del titular (`/conectar/<token>`, `/mi-buzon`) usa el mismo sistema con
controles táctiles de 44 px y un paso a la vez.

## 6. Estado y hoja de ruta

### Hecho en la 1.0

- Clientes, planes con editor, usuarios de cliente, suspensión propagada al
  motor.
- Dominios con DNS guiado, fichero de zona, verificación en vivo y
  **verificación de propiedad**.
- **Cloudflare**: DNS de dominios, de marca blanca y de la plataforma en un
  clic; certificado del motor por DNS-01.
- Buzones con ocupación real, altas masivas, alias con destinos externos,
  **contraseñas de aplicación**.
- **Autoconfiguración** (Thunderbird, Outlook, Apple, MTA-STS), **enlaces de
  configuración** con QR y portal **«Mi buzón»**.
- Webmail en español con cambio de contraseña, filtros y aviso de ausencia.
- **Tokens de gestión**, API de integraciones y **Skyway** (correo por
  proyecto y puente de Traefik).
- API de envío con límites por cliente, historial, **adjuntos** (lista cerrada
  de tipos con firma comprobada) e **`Idempotency-Key`**; al crear una clave o
  una contraseña de aplicación, **variables listas para copiar** (.env, Node,
  Laravel, Django) con los mismos nombres que Skyway.
- **Formularios de contacto** para webs estáticas: clave pública, orígenes
  permitidos, campo trampa, límites, Turnstile opcional y `widget.js`.
- Vigilante (motor, cola, webmail, DNS, marca blanca, autoconfiguración,
  listas negras, certificado, puerto 25 de salida, IP pública y caducidad de
  los tokens de gestión) con avisos por Discord, Telegram o webhook.
- Instalador idempotente con modo desatendido y migración desde 0.x.

### Hecho en la 1.1

- El token de Cloudflare del instalador queda conectado en el panel como
  cuenta de la instancia (herramienta `tools/cloudflare.js`, por la entrada
  estándar) y en Skyway: las altas de dominios del administrador configuran
  el DNS solas, sin modificar registros existentes.
- El alta de un cliente con su primer dominio admite el DNS automático.
- Cierre de la vía por la que un cliente (o `soloCliente=1`) usaba la cuenta de
  la instancia asociada a su dominio (decisión 15).

### Hecho en la 1.3

- **Reiniciar la configuración** de un buzón (`POST
  /api/mailboxes/:id/setup-reset`): tras probarlo, contraseña nueva, fuera
  enlaces, sesiones de «Mi buzón», bloqueos y (opcional) contraseñas de
  aplicación, y un enlace de configuración nuevo para el titular.
- **Enlace de bienvenida del cliente**: la persona de contacto crea su acceso
  y hace la **puesta en marcha** de toda la suite (dominio y DNS, buzones del
  equipo de una vez con su enlace de configuración y sus dispositivos).
  postmaster@ y abuse@ las crea el vigilante hacia el primer buzón del dominio
  y no cuentan para el límite de alias.
- **Volver a enviar** un enlace de configuración activo (solo la
  administración) y **favicon** con el logotipo de Mailway en el panel, el
  portal y el webmail.
- **Perfil del buzón**: el titular pone su nombre visible y su foto en el
  onboarding y en «Mi buzón» (y la administración en la ficha); el webmail los
  usa para la identidad del remitente y como avatar entre buzones del mismo
  cliente (complemento `mailway_perfil`).
- El cliente como centro del panel de administración: su ficha agrupa en
  pestañas dominios, buzones, alias, usuarios, correo web, API de envío,
  formularios y actividad.
- Webmail con aspecto actual (capa `mailway_theme` sobre Elastic), también en
  modo oscuro.
- **Entrega de la configuración** en la puesta en marcha: cada buzón sabe si
  su titular ya lo ha configurado (`configuredAt`: terminó el enlace, instaló
  el perfil de Apple, entró en «Mi buzón» o en el webmail, o se marcó a mano)
  y el cliente le envía su enlace por correo, a la dirección que elija, desde
  `configuration@<dominio>` («Configura tu correo»), una cuenta oculta del
  motor por dominio. La dirección queda reservada; el envío reutiliza el
  enlace vigente, tiene límites por hora y no devuelve nunca la URL.
- **Correos propios con la plantilla de marca** (`modules/plantillacorreo.ts`,
  la misma estructura que los de Skyway): configuración, restablecer la
  contraseña del panel y aviso de contraseñas de aplicación invalidadas.
  Cabecera en una sola imagen con el logotipo del servicio para fondo oscuro,
  el tipo de correo y su dibujo; con el logotipo en JPEG va suelto, y en marca
  blanca sin logotipo, el nombre en texto. Siempre incrustada por `cid`.
  Después, el título, la frase que explica el correo, un solo botón
  (`#007e9c`, el mismo en claro y en oscuro) y los datos; el pie, fuera de la
  tarjeta. `core/bandacorreo.ts`, `letrascorreo.ts` y `dibujoscorreo.ts` son
  idénticos a los de Skyway, que tiene sus generadores: se cambian a la vez.
  El porqué está en `docs/AREA-CLIENTES.md` de Skyway, «Correos de marca».
  `npm run capturas-correos -w server --
  <carpeta>` los pinta con datos de ejemplo para revisarlos sin enviar nada.
  Desde la 1.13 tratan de tú a quien los recibe y nunca llevan el nombre
  de una persona: firma el cliente o la marca del servicio.
- **Imágenes en línea en `/v1/send`** (1.13): un adjunto PNG, JPEG o GIF con
  `contentId` sale incrustado (`Content-Disposition: inline`) para usarlo con
  `<img src="cid:…">`; Skyway lo usa para el logotipo de sus correos y lo ve
  en `features.inlineImages`.
- **La configuración se lleva por cliente**: «Reiniciar puesta en marcha»
  (`POST /api/clients/:id/onboarding-reset`, solo administración con sesión
  del panel) deja todos los buzones activos del cliente como en el reinicio de
  un buzón, pero sin enlaces ni contraseñas en la respuesta; salta los
  suspendidos, informa de los fallos del motor sin detenerse y anota un solo
  resumen en la actividad. El enlace de bienvenida admite a un usuario que ya
  existe en el mismo cliente: elige una contraseña nueva en lugar de crear
  otro acceso (nunca para la administración ni para otro cliente).

### Hecho en la 1.4

- **Stalwart 0.16** con su driver por JMAP: el panel averigua solo qué versión
  tiene delante (también si cambia con el panel en marcha) y guarda una copia
  cifrada del hash de cada buzón, que 0.16 ya no da; las contraseñas de
  aplicación que no sobreviven a la migración se marcan, se avisa a cada
  titular y Skyway vuelve a conectar sus servicios.
- **Suspender un buzón** ya no devuelve su correo ni lo saca de sus alias, y
  una corrección única arregla lo que dejó la forma anterior.
- **Actualizaciones automáticas** (`mailway auto-update on`), con comprobación
  y vuelta atrás, y parches de dependencias e imágenes fusionados solos si
  pasan todas las pruebas.
- **Webmail de marca automático** para cada dominio y webmail detrás del
  proxy de Cloudflare cuando su certificado lo cubre.
- Traefik borra la cabecera `Forwarded` antes de llegar al motor.
- Las instalaciones nuevas usan Stalwart 0.16: primer arranque sin asistente,
  ajustes de Mailway con la herramienta del motor del panel, certificado de
  Traefik con el extractor y solo las rutas de los programas de correo en
  `mail.<dominio>` (decisiones 31 a 34).
- `mailway migrar-motor`, `revertir-motor` y `retirar-motor-anterior` para
  las instalaciones con la 0.15; `mailway update` nunca cambia de motor.
- CI con los motores reales: el panel contra la 0.16 y la 0.15, la pila con
  cada motor y la migración con su vuelta atrás.
- **Correo web por cliente**: Roundcube o Bulwark, con la marca
  de cada cliente (textos, logotipos e iconos) aplicada por el panel con su
  política, rutas de Traefik nombre a nombre, CORS del motor solo mientras
  hace falta y bloqueos por fallos que caducan en una hora (decisiones 35 a
  38).

### Hecho en la 1.5

- **Cambio de dominio de un cliente** (`dominio.es` → `dominio2.es`), desde
  el panel o desde Skyway: plan sin efectos, preparación con pre-recepción
  (el correo llega por los dos dominios a los mismos buzones), «Pasar» con
  sus compuertas, «Volver», «Cancelar» y la baja del dominio anterior, con
  el MX de Cloudflare, el webmail de marca y los enlaces para que cada
  persona actualice sus dispositivos (decisiones 39 a 42).
- **Usuario del motor separado de la dirección**, con el conciliador de
  renombrados interrumpidos y «Actualizar el usuario» en la ficha del buzón,
  en «Mi buzón», en el enlace de configuración y para Skyway.
- **Recepción en otro proveedor** mientras se traslada el MX, con copia de
  lo que se reemplaza en Cloudflare para poder deshacerlo (con 0.16 el
  panel avisa: sus reglas aún no se escriben en el motor).
- **Cambio de dominio o de IP de la plataforma** con el instalador: lo
  confirma, lleva el certificado del motor al nombre nuevo, el panel adopta
  la identidad nueva y `--comprobar` revisa también el panel, Traefik, el
  DNS público, el PTR y el puerto 25.
- Los arreglos de la auditoría de la rama sobre la 1.4: una dirección del
  dominio de otro cliente no cuenta como destino interno sin propiedad
  comprobada, las altas respetan un cambio abierto, las contraseñas
  `skyway:…` solo las crea Skyway y el token de gestión dice cuándo caduca.
- Integración sobre la 1.4: el cambio de dominio con Stalwart 0.16, las
  credenciales locales, la suspensión por permisos, el modo mantenimiento,
  Bulwark y el webmail automático; las migraciones de la rama renumeradas
  como 016 y 017, idempotentes.

### Hecho en la 1.9

- **Stalwart 1.x** (1.3.1) en las instalaciones nuevas y `mailway
  migrar-motor` de la 0.16 a la 1.x con vuelta atrás (decisiones 44 a 47).
  El panel funciona igual con las dos series; Ajustes y Skyway (`engine.serie`)
  dicen cuál es.
- **Calendario y contactos en los dispositivos**: el perfil de Apple lleva
  también CalDAV y CardDAV, y las guías de «Mi buzón» explican Android
  (DAVx⁵) y otros programas.
- **Roundcube** con una barra superior (redactar, buscar, ajustes y cuenta)
  y las carpetas primero en el menú del móvil.
- **Bulwark 1.22.2** con «Mountain View» de partida, el acento petróleo de
  Mailway y más rutas cerradas en su pasarela.

### Hecho en la 1.10

- **«Recordarme durante 7 días» en Roundcube**: casilla sin marcar en la
  pantalla de acceso; marcada, la sesión dura 7 días desde el acceso, también
  con el navegador cerrado (con contraseña y con llave de acceso). Sin
  marcarla, nada cambia: 30 minutos sin actividad.
- **Bulwark, más cerca de Roundcube**: «Recordarme durante 7 días» (la
  política fija `organisation.session` a 168 h máximo; antes, 30 días), la
  llave de acceso en su pantalla de acceso (por «Mi buzón» y un código de un
  solo uso, con contraseña de aplicación temporal; añadir llaves sigue siendo
  solo de Roundcube y Configuración enlaza a «Mi buzón»), «Ofrecido por
  nubimio_» al pie de las carpetas, nombre y correo junto al avatar, botón
  «Correo» fuera de la bandeja, «Insertar imagen» en el editor, etiquetas de
  color en español de partida y un modo oscuro más claro y verdoso
  (`tema.css`).

### Límites conocidos

- La cola del motor se muestra agregada (pendientes), sin detalle por mensaje.
- Un solo nivel de administración (no hay roles intermedios de personal).
- `http.use-x-forwarded=true` hace que el motor crea la cabecera
  `X-Forwarded-For`: cualquier contenedor conectado a `skyway-edge` podría
  falsearla al hablar con `mailway-mail:8080`. Es necesario para no banear la
  IP de Traefik; se resolverá con una red dedicada Traefik–Stalwart.
- Stalwart 0.15 deja de recibir parches de seguridad el 1 de diciembre de
  2026: las instalaciones que no se migren a la 0.16 se quedan sin ellos.
- Al migrar a la 0.16 se pierden las contraseñas de aplicación de la 0.15
  (la 0.16 no las conserva): el panel avisa y se crean de nuevo. El correo
  que llega a la 0.16 después de migrar no está en la 0.15 si se vuelve
  atrás.
- MTA-STS se publica en modo `testing`. De la política MTA-STS de otro
  proveedor solo se lee el TXT `_mta-sts`: el fichero de la política no se
  descarga (estaría en un nombre que controla el cliente y podría apuntar a la
  red interna).
- La recepción en otro proveedor sigue a la medición del MX (cada hora en un
  dominio activo, cada 10 minutos en uno reciente; al momento con «Comprobar
  el DNS ahora»). Justo después de mover el MX aquí, lo que se envía desde este
  servidor al dominio sale por MX y vuelve: se entrega en local si el servidor
  llega a su propia IP pública; si no, espera en la cola hasta la siguiente
  medición, que lo entrega en local.
- Con Stalwart 0.16 y 1.x las reglas de la recepción en otro proveedor todavía no
  se escriben en el motor (son expresiones de la 0.15): lo que se envía desde
  este servidor a un dominio cuyo MX apunta a otro proveedor se entrega en
  sus buzones de aquí, y el panel lo avisa mientras haya dominios afectados.
- Un dominio dado de alta existe en el motor aunque su propiedad no esté
  comprobada (decisión de la 1.4, necesaria con Stalwart 0.16): hasta que
  se mide su MX, lo que este servidor envíe a ese dominio se entrega aquí (o
  se rechaza si la dirección no existe), y con Stalwart 0.16 y 1.x también después,
  porque la recepción en otro proveedor aún no se escribe en el motor.
  Desde #244 solo le ocurre a lo que da de alta la administración: un cliente
  demuestra antes que el dominio es suyo. Los servicios de correo públicos
  (gmail.com…) no se pueden dar de alta, y quien integra puede pedir la prueba
  antes de crear el dominio (`GET /api/integrations/propiedad`), como hace
  Skyway.
- Con un cambio de dominio sin terminar, o con buzones que siguen con el
  usuario del dominio anterior, no se puede migrar el motor de la 0.15 a la
  0.16 (decisión 41): antes hay que dar de baja el dominio anterior (o
  cancelar el cambio) y actualizar esos usuarios.

### Hoja de ruta, por orden de valor

1. **Webhooks de estado de envío** (entregado, rebotado) hacia las
   aplicaciones de los clientes.
2. **Plantillas transaccionales** con variables (`{{codigo}}`) y versiones.
3. **Red dedicada Traefik–Stalwart** para no confiar en `X-Forwarded-For` de
   toda la red del proxy.
4. **Passkeys** para el panel (mismo enfoque que Skyway).
5. **Módulo antiabuso**: umbrales de rebote por clave y pausa automática.
6. **Importación y exportación** de buzones (migración desde cPanel y otros).
7. **Detalle de la cola** por mensaje y reintento manual.
8. **MTA-STS en modo `enforce`** cuando el certificado del motor lleve un
   tiempo estable.

## 7. Desarrollo local

```bash
npm install
npm run dev                  # servidor :4100 (tsx watch) + web :5173 (vite)
MAILWAY_DEMO=1 npm run dev   # panel completo sin motor de correo real
npm run typecheck && npm run lint && npm test && npm run build
```

Monorepo con *workspaces* de npm: `server/` (Fastify + better-sqlite3) y `web/`
(React + Vite + Tailwind). Las pruebas (`node --test` con `app.inject()`) usan
el motor de demostración y el modo sin red (`MAILWAY_DNS_OFFLINE=1`).
