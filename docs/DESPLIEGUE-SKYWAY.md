# Desplegar Mailway en producción

Guía para dejar Mailway funcionando en un servidor propio, junto a Skyway
(recomendado) o de forma autónoma. Al terminar dispondrás de:

- el **panel de Mailway** en `https://panel.<tu dominio>`, desplegado desde
  GitHub por Skyway y con actualización automática;
- el **motor de correo** (Stalwart 1.x; las instalaciones anteriores siguen
  en la 0.16 o en la 0.15 hasta que se migran, sección 8.3) y el
  **webmail** (Roundcube)
  en un docker-compose junto a Skyway, con certificado válido para IMAP y
  SMTP;
- la **conexión con Skyway** para gestionar el correo de cada proyecto desde
  su botón «Correo».

La forma recomendada es el instalador (`deploy/instalar.sh`, sección 2): junto
a Skyway lo deja todo emparejado, sin tokens que copiar ni asistentes que
completar (sección 2.6). La sección 6 describe el mismo proceso a mano.

> **Por qué hay dos piezas.** Skyway publica un solo puerto por servicio, y un
> servidor de correo necesita varios (25, 465, 587, 993 y 4190). Por eso el
> motor va en un compose propio con los puertos directos al host, mientras que
> el panel, que es una web normal, se despliega y actualiza con Skyway. Ambos
> se comunican por la red Docker `skyway-edge`.

```
                    ┌──────────────────────────── servidor ─────────────────────────────┐
  :80 / :443 ─────► │ Traefik de Skyway (skyway-traefik)                                │
                    │   ├─ panel.<dominio>    → skyway-mailway-panel:4100  (Skyway)     │
                    │   ├─ webmail.<dominio>  → mailway-webmail:80         (compose)    │
                    │   ├─ mail.<dominio>     → mailway-mail:8080 (JMAP, autoconfig.)   │
                    │   └─ autoconfig., autodiscover., mta-sts., webmail de clientes    │
                    │        → rutas que publica Mailway a través del puente de Skyway  │
  :25 :465 :587 ──► │ mailway-mail (Stalwart 1.x, o 0.16/0.15 si no se ha migrado)      │
  :993 :4190        │   ▲ http://mailway-mail:8080 (API de gestión; no se publica)      │
                    │   └── el panel la usa por skyway-edge; el webmail usa IMAP/SMTP   │
                    │       por mailway-internal (10.203.53.0/24)                       │
                    └───────────────────────────────────────────────────────────────────┘
```

---

## 1. Requisitos previos

1. **Servidor dedicado o VPS** con Docker y Docker Compose v2 (`docker compose
   version`). Con Skyway: Skyway en marcha (contenedores `skyway` y
   `skyway-traefik`, red `skyway-edge`) y con correo de Let's Encrypt
   configurado en **Skyway → Ajustes → Dominios**; sin él, Traefik no emite
   certificados.
2. **Un dominio para la plataforma** (p. ej. `miempresa.com`) cuyo DNS puedas
   editar. Se usan tres nombres:
   - `mail.miempresa.com`: nombre del servidor de correo;
   - `panel.miempresa.com`: panel de Mailway;
   - `webmail.miempresa.com`: webmail.
3. **Puerto 25 de salida abierto.** Muchos proveedores (Hetzner, OVH, AWS,
   DigitalOcean…) lo bloquean por defecto: solicita el desbloqueo indicando que
   vas a operar un servidor de correo. Sin él no se entrega correo a otros
   servidores. Compruébalo desde el servidor:
   ```bash
   timeout 5 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25' && echo ABIERTO || echo BLOQUEADO
   ```
4. **DNS inverso (PTR).** En el panel del proveedor del servidor (no en tu
   DNS), configura el registro inverso de la IP para que devuelva
   `mail.miempresa.com`. Gmail y Outlook rechazan servidores sin PTR coherente.
5. **Puertos de correo libres**: 25, 465, 587, 993 y 4190. Si el sistema trae
   Postfix o Exim, desactívalos.
6. **Opcional, pero recomendado:**
   - un **token de API de Cloudflare** si el DNS del dominio está en
     Cloudflare, con los permisos *Zona → Zona → Leer* y *Zona → DNS →
     Editar*. El instalador crea con él los registros de la plataforma y se
     lo pasa al panel y a Skyway (sección 2.7); con Stalwart 0.15, además,
     el motor obtenía su certificado por DNS;
   - solo si Skyway **no** corre en este mismo servidor: un **token de API de
     Skyway** de administrador (`sky_…`, en Skyway → Mi perfil → Tokens de
     API) para que el instalador despliegue el panel. Si Skyway corre aquí
     (contenedor `skyway`), el instalador crea uno temporal por sí mismo.

---

## 2. Instalación con el instalador (recomendada)

### 2.1 Ejecutar

```bash
git clone https://github.com/NkrowOne/Mailway.git
cd Mailway
sudo bash deploy/instalar.sh
```

El instalador es **idempotente**: se puede ejecutar tantas veces como haga
falta. Guarda la configuración y los secretos en `deploy/.env` (permisos 600)
y los reutiliza en las ejecuciones siguientes; nunca regenera la contraseña de
un motor que ya tiene datos.

### 2.2 Qué pregunta

| Pregunta | Valor por defecto | Variable para responderla sin preguntar |
|---|---|---|
| Dominio base de la plataforma | el de una ejecución anterior | `MAILWAY_DOMINIO` |
| Nombre del servicio en el webmail | `Webmail` | `MAILWAY_MARCA` |
| Correo de contacto para Let's Encrypt | `postmaster@<dominio>` | `LETSENCRYPT_EMAIL` |
| Correo de la cuenta de administración del panel (junto a Skyway) | el de Let's Encrypt | `MAILWAY_ADMIN_EMAIL` |
| IPv4 pública del servidor | la de una ejecución anterior si coincide con la detectada, si sigue siendo de una interfaz del servidor (se conserva con un aviso) o si no se puede detectar ninguna; si no, con terminal se propone la detectada y sin terminal el instalador se detiene (sección 8.4) | `MAILWAY_IP` |
| Token de API de Cloudflare (Intro para omitir) | — | `CLOUDFLARE_API_TOKEN` |
| Token de API de Skyway (solo si Skyway no corre en este servidor; Intro para omitir) | — | `SKYWAY_TOKEN` |
| ¿Configurar el Traefik de Skyway para los dominios de los clientes? | sí | `MAILWAY_TRAEFIK_PROVEEDOR` |

Los nombres `mail.`, `webmail.` y `panel.` cuelgan del dominio base; se
pueden cambiar con `MAILWAY_MAIL_HOST`, `MAILWAY_WEBMAIL_HOST` y
`MAILWAY_PANEL_HOST`. El del servidor de correo tiene que ser un subdominio
directo del dominio base (su MX, su PTR y su certificado van con él); el del
webmail y el del panel pueden estar en otro dominio (sección 8.5). Si
los nombres resultantes no son los de la ejecución anterior (otro dominio
base, por ejemplo), el instalador resume lo que supone y pide confirmación
antes de tocar nada; sin terminal hace falta `MAILWAY_CAMBIAR_NOMBRES=1`
(sección 8.4).

Si el motor ya tiene datos y `deploy/.env` no guarda su contraseña, el
instalador la pide (o la toma de `STALWART_ADMIN_PASSWORD`).

### 2.3 Qué hace, en orden

1. **Comprobaciones previas**: Docker y Compose v2, contenedor
   `skyway-traefik` y red `skyway-edge` (salvo con `--sin-skyway`), puertos de
   correo libres y puerto 25 de salida.
2. **Datos**: dominio, nombres, marca, correo de Let's Encrypt (rechaza los
   de `example.com`, que Let's Encrypt no admite) e IP. Si los nombres
   cambian respecto a la ejecución anterior, pide confirmación; si la IP
   guardada no es la de este servidor, la propone o se detiene (sección
   8.4). Comprueba que la
   subred interna no se solapa con otra red de Docker ni con una ruta del
   servidor (VPN, red privada del proveedor). Con Skyway, detecta el volumen
   de certificados de su Traefik y la carpeta de Skyway, y avisa si su
   Traefik no tiene un correo válido para Let's Encrypt.
3. **Migración**: si detecta una instalación anterior a la 1.0, reutiliza sus
   volúmenes (sección 8.2).
4. **Secretos**: genera los que falten (`MAILWAY_SECRET`,
   `ROUNDCUBE_DES_KEY`, `MAILWAY_TRAEFIK_TOKEN`, `MAILWAY_SETUP_TOKEN`,
   `MAILWAY_WEBMAIL_TOKEN` y la contraseña del motor) y, solo con Bulwark
   activo, los suyos (`BULWARK_SESSION_SECRET` y `BULWARK_ADMIN_PASSWORD`,
   sección 11.1).
5. **`deploy/.env`**: lo escribe con permisos 600 y los valores entre
   comillas simples (Compose no interpreta `$`, `#` ni los espacios). Guarda
   el modo de instalación (`MAILWAY_INSTALACION`), conserva las claves que se
   hayan añadido a mano y guarda la versión con la que empezó la ejecución
   como `.env.anterior` (también con permisos 600).
6. **DNS en Cloudflare** (si hay token): verifica el token (también los
   tokens de cuenta) y crea o corrige, sin proxy, los registros A de `mail.`,
   `webmail.` y `panel.` hacia la IP, y los CNAME `autoconfig.` y
   `autodiscover.` del dominio base hacia `mail.`. Si un nombre ya existe
   con otro valor o con el proxy de Cloudflare, pregunta antes de cambiarlo.
   En `autoconfig.` y `autodiscover.`, que pueden estar sirviendo a otro
   proveedor (por ejemplo, Microsoft 365), la respuesta por defecto es no
   cambiarlos. Sin terminal (ejecución desatendida o `--actualizar`) no
   modifica ningún registro existente: lo informa como conflicto y sigue;
   con `MAILWAY_DNS_REEMPLAZAR=1` cambia los A de `mail.`, `webmail.` y
   `panel.`, nunca los CNAME de autoconfiguración. Un A que ya apunta a la
   IP con la que sale el servidor no se devuelve a otra sin preguntar (por
   defecto, no), ni siquiera con esa variable.
7. **Propagación**: espera (hasta `MAILWAY_ESPERA_DNS` segundos, 300 por
   defecto) a que los tres nombres resuelvan a la IP. Así Traefik no pide
   certificados que Let's Encrypt rechazaría.
8. **PTR**: comprueba el DNS inverso en dos resolutores (Cloudflare y
   Google) y lo incluye en el resumen; si ninguno responde, lo da por «sin
   comprobar», no por «sin configurar».
9. **Motor y webmail**: elige el motor (`MAILWAY_MOTOR` en `deploy/.env`):
   el que ya diga `deploy/.env`; si no lo dice, el de los datos que ya hay
   (una instalación con Stalwart 0.15 o 0.16 sigue en su serie) y, en una
   instalación nueva, **Stalwart 1.x**. Una actualización nunca cambia de
   motor (eso es `--migrar-motor`, sección 8.3). Con `--actualizar` descarga
   antes las imágenes; si no puede (límite de Docker Hub, sin conexión),
   avisa de que siguen las anteriores y lo deja en el resumen. Levanta el
   resolutor DNS del motor (`mailway-dns`, sección 12.2) y
   `mailway-mail`, espera a que esté sano y después la pasarela del motor
   (`mailway-mail-gw`, sección 4.4), `mailway-webmail` y, con Bulwark activo,
   `mailway-bulwark` y su pasarela (sección 11.1). Con la 1.x y la 0.16, el
   primer arranque se completa solo: el instalador fija el nombre del
   servidor, deja el registro de eventos en `docker logs mailway-mail`, no
   pide certificado ni claves DKIM al motor (los pone Mailway), lo reinicia y
   retira la cuenta `admin@<servidor>` que crea el motor (Mailway usa su
   administrador de recuperación, con la contraseña de `deploy/.env`). Con la
   0.15, en núcleos sin IPv6, cambia el motor a IPv4.
10. **Ajustes del motor**:
    - Con **Stalwart 1.x y 0.16**: el certificado es siempre el de Traefik, que
      lleva al motor el extractor del perfil `tls` (sección 5.2); el
      instalador espera a que lo confirme servido en 993 y 465. Con el
      panel en marcha y su puesta en marcha hecha (junto a Skyway la hace
      el emparejado, así que este paso va después de él; en la instalación
      autónoma, el asistente del navegador), le pide sus ajustes
      (`motor.js provisionar`, la herramienta del motor del panel): nombre
      del servidor, IP real detrás de Traefik, exención de la red interna,
      envío por 587 con STARTTLS (que la 0.16 y la 1.x ya no crean por defecto) y sin
      el autoservicio del motor. El 587 solo se abre al reiniciar el motor:
      si el panel lo pide, o si sigue cerrado, el instalador lo reinicia y
      repite. Nada de esto interrumpe la instalación; lo pendiente queda en
      el resumen y se completa con `sudo mailway update -y --reaplicar` (en
      la autónoma, después del asistente del navegador).
    - Con **Stalwart 0.15**: fija `server.hostname`,
      `http.use-x-forwarded` y la exención de la red interna (los mismos
      ajustes que «Aplicar ajustes recomendados» del panel) y configura el
      certificado: con Cloudflare, ACME del propio motor por DNS-01 (sección
      5.1); sin Cloudflare, el de Traefik con el extractor (sección 5.2).

    Si el nombre del servidor ha cambiado, lleva el certificado al nombre
    nuevo (sección 8.4). En la instalación autónoma, tras un cambio de
    nombres o de IP confirmado, el panel adopta los valores nuevos y, con un
    token de Cloudflare y el panel sano, se lo pasa como cuenta de la
    instancia (sección 2.7).
11. **Panel en Skyway**: sin `SKYWAY_TOKEN`, si Skyway corre en este
    servidor (contenedor `skyway`), crea un token de API temporal con la
    herramienta de terminal de Skyway (caduca en 60 minutos y se revoca al
    terminar, también si la instalación falla); si no, lo pide. Si la API de
    Skyway no responde en `http://127.0.0.1:4000` (un compose propio que no
    publica el puerto), prueba la IP del contenedor `skyway`; si tampoco
    responde y el token era el temporal, lo revoca, avisa y sigue sin
    desplegar el panel (con un `SKYWAY_TOKEN` indicado, se detiene). Con él crea
    (o reutiliza) el proyecto `mailway` y su servicio `panel` desde GitHub,
    con puerto 4100, dominio, volumen `/data`, comprobación `/api/health` y
    todas las variables, sin perder los volúmenes, dominios ni variables que
    se hayan añadido a mano; lanza el despliegue y espera a que termine. Después enlaza el webmail con
    el contenedor real del panel (`MAILWAY_PANEL_INTERNAL_URL`). Si el motor
    ya tiene certificado, retira `MAILWAY_SMTP_ALLOW_SELF_SIGNED` de las
    variables del panel (sección 5.4). Con Bulwark activo le añade sus tres
    variables y, desactivado, las retira (sección 11.1).
12. **Traefik**: con Skyway 0.34 o posterior no instala nada, porque el
    puente ya viene incluido (sección 4.2); si encuentra un
    `docker-compose.override.yml` de Mailway (el que generó una versión
    anterior del instalador o el copiado a mano de Ajustes → Marca blanca),
    ofrece retirarlo (lo conserva como
    `docker-compose.override.yml.mailway-retirado`) y recrear Traefik, y
    solo da el paso por bueno si Traefik corre después con el puente. Con
    Skyway anterior a 0.34, si su Traefik no consulta todavía ningún
    proveedor HTTP, ofrece crear ese fichero en la carpeta de Skyway
    (sección 4.3).
13. **Emparejado con Skyway** (sección 2.6): tras un cambio de nombres o de
    IP confirmado, el panel adopta antes los valores nuevos (sección 8.4); si
    no puede (el panel en marcha aún tiene los anteriores), no se empareja y
    el resumen dice que se repita `--actualizar`. Con el panel desplegado y
    sano,
    crea su cuenta de administración si aún no existe, completa su puesta en
    marcha y conecta Skyway con un token de gestión, sin pasos manuales. Se
    hace en cada ejecución, así que repetir el instalador completa lo que
    hubiera quedado pendiente (por ejemplo, el motor si no respondía); solo
    se salta si Skyway está conectado con **otro** panel de Mailway. Si algo
    falla, avisa y la instalación sigue: se repite con `--emparejar`. Con un
    token de Cloudflare (paso 6), después del emparejado, y aunque este no se
    haga o falle, se lo pasa al panel sano como cuenta de la instancia y, a
    continuación, a Skyway (sección 2.7).
14. **Resumen**: dirección del panel, estado del DNS, del PTR, del puerto 25,
    del certificado, de las imágenes (con `--actualizar`), de la identidad en
    el panel (tras un cambio), del emparejado y de las cuentas de Cloudflare que han
    quedado conectadas en el panel y en Skyway, el comando de copia de seguridad del
    correo y los de diagnóstico (sección 13.1). Con el emparejado hecho,
    muestra la cuenta de administración del panel y, si se acaba de crear, su
    contraseña: **una sola vez**, porque no se guarda en ningún sitio. Sin
    emparejado, muestra en su lugar la dirección de la puesta en marcha con
    su token. «Siguientes pasos» incluye pedir al proveedor el puerto 25 si
    está bloqueado y, tras cambiar el nombre del servidor, el MX de los
    dominios de los clientes y los programas de correo que hay que
    reconfigurar.

### 2.4 Opciones

| Opción | Efecto |
|---|---|
| `--sin-skyway` | Instalación autónoma con `docker-compose.standalone.yml`: panel, motor y webmail, y un Traefik propio en 80/443 si esos puertos están libres (sección 7). |
| `--sin-cloudflare` | No usa la API de Cloudflare: los registros DNS se crean manualmente. |
| `--actualizar` | Reaplica la configuración de `deploy/.env` sin preguntas: descarga imágenes, recrea contenedores, reaplica los ajustes del motor y, con Skyway, actualiza las variables y vuelve a desplegar el panel. Mantiene el modo de la instalación (junto a Skyway o autónoma). Ejecuta antes `git pull`. |
| `--comprobar` | Diagnóstico de solo lectura: contenedores (también el del panel), ajustes y certificado del motor, certificado servido en 993 y 465, conexión IMAP y SMTP desde el webmail, enlace del webmail con el panel, estado del extractor, rutas de Traefik (junto a Skyway), DNS público de los tres nombres, PTR y puerto 25 de salida (sección 13.1). Termina con código 1 si algo falla. |
| `--probar-acceso` | Pide la dirección y la contraseña de un buzón, sin mostrarla ni guardarla, y accede con ellas desde el webmail con un único intento (sección 13.1). |
| `--emparejar` | Repite solo el emparejado con Skyway (sección 2.6) con la configuración de `deploy/.env`, sin preguntas. Renueva siempre el token de gestión «Skyway». Termina con código 1 si no se completa. |
| `--migrar-motor` | Pasa el motor a la serie siguiente, de Stalwart 0.16 a 1.x (o de 0.15 a 0.16), con vuelta atrás automática si algo falla (sección 8.3). Pide confirmación. |
| `--revertir-motor` | Vuelve a la serie anterior (de la 1.x a la 0.16, o de la 0.16 a la 0.15) tras una migración terminada (sección 8.3). Pide confirmación. |
| `--retirar-motor-anterior` | Borra los volúmenes del motor anterior que conserva la migración (sección 8.3). Pide escribir el nombre del de datos. |
| `--activar-bulwark`, `--desactivar-bulwark` | Activa o desactiva Bulwark (sección 11.1), y aplica como `--actualizar`. Con Stalwart 0.16 o 1.x ya está activo salvo que se haya desactivado; activarlo exige una de las dos y desactivarlo no borra sus datos. |
| `--ofrecer-roundcube`, `--retirar-roundcube` | Ofrece o retira Roundcube dentro del webmail de Bulwark (`webmail.<dominio>/roundcube/`, sección 11.1). Es lo que hace `sudo mailway bulwark roundcube on\|off`. |
| `--estado-bulwark` | Estado de Bulwark, de solo lectura: contenedores, volúmenes, secretos (sin mostrarlos) y si el panel tiene sus variables. |
| `-y` | Sin confirmación en las tres órdenes del motor (en `--retirar-motor-anterior`, además `MAILWAY_RETIRAR_VOLUMEN=<volumen>`). |
| `--ayuda` | Muestra la ayuda con todas las variables. |

### 2.5 Ejecución desatendida

Sin terminal interactiva (por ejemplo, desde un script de aprovisionamiento)
el instalador no pregunta: usa estas variables o los valores por defecto.

| Variable | Uso |
|---|---|
| `MAILWAY_DOMINIO` | Dominio base (`mail.`, `webmail.` y `panel.` son sus subdominios). **Obligatoria** en la primera ejecución. |
| `MAILWAY_MAIL_HOST`, `MAILWAY_WEBMAIL_HOST`, `MAILWAY_PANEL_HOST` | Nombres concretos (por defecto `mail.`, `webmail.` y `panel.` del dominio). El del servidor de correo, siempre bajo el dominio base; el webmail y el panel, en cualquier dominio (sección 8.5). |
| `MAILWAY_WEBMAIL_ANTERIOR` | `0` retira la redirección del nombre anterior del webmail (`WEBMAIL_HOSTNAME_ANTERIOR` de `deploy/.env`) al terminar la transición (sección 8.5). |
| `MAILWAY_IP` | IPv4 pública. Sin ella se detecta y se compara con la de `deploy/.env`: si no coinciden y la guardada no es de ninguna interfaz del servidor, una ejecución desatendida se detiene y dice qué valor indicar (sección 8.4). |
| `MAILWAY_CAMBIAR_NOMBRES` | `1` confirma, sin terminal, que cambian los nombres de la plataforma (otro `MAILWAY_DOMINIO` o `MAILWAY_*_HOST` distintos de los de `deploy/.env`). Sin ella, una ejecución desatendida que los cambiaría se detiene sin tocar nada (sección 8.4). |
| `MAILWAY_MARCA` | Nombre del servicio en el webmail (por defecto `Webmail`). |
| `LETSENCRYPT_EMAIL` | Correo de contacto para Let's Encrypt. |
| `CLOUDFLARE_API_TOKEN` | Token de Cloudflare. Vacío = sin Cloudflare. Se guarda también en el panel (cuenta de la instancia) y en Skyway (sección 2.7); nunca en `deploy/.env`. |
| `MAILWAY_EMPAREJADO_NOMBRE` | Nombre del token de gestión del Skyway de este servidor (por defecto, «Skyway»). Solo si el correo está en un servidor aparte y otro Skyway lleva los clientes (sección 2.6). Se guarda en `deploy/.env`. |
| `MAILWAY_ADMIN_EMAIL` | Correo de la cuenta de administración del panel que crea el emparejado (por defecto, el de Let's Encrypt). Se comprueba al principio con las mismas reglas que el panel (sin `%`, sin `..` ni un punto al principio o al final de la parte local). Se guarda en `deploy/.env`; la contraseña, no. |
| `SKYWAY_TOKEN` | Token de API de Skyway (`sky_…`). Sin él, si Skyway corre en este servidor, se crea uno temporal; si no, no se despliega el panel. |
| `SKYWAY_URL` | API de Skyway (por defecto `http://127.0.0.1:4000`; si ahí no responde, se prueba la IP del contenedor `skyway`). |
| `SKYWAY_DIR` | Carpeta de Skyway (se detecta a partir de su Traefik). |
| `MAILWAY_PROYECTO` | Proyecto de Skyway para el panel nuevo (por defecto `mailway`). Si Skyway ya despliega un panel, se actualiza ese (sección 8.2). |
| `MAILWAY_PANEL_SERVICIO` | Identificador del servicio de Skyway del panel existente: lo actualiza sin preguntar. `ninguno`: no adopta ningún panel. Hace falta sin terminal, o si Skyway despliega más de uno (sección 8.2). |
| `MAILWAY_REPO`, `MAILWAY_RAMA` | Repositorio y rama del panel (por defecto `https://github.com/NkrowOne/Mailway`, `main`). |
| `MAILWAY_TRAEFIK_PROVEEDOR` | `1` ajusta el Traefik de Skyway sin preguntar (paso 12); `0` no lo toca. |
| `STALWART_ADMIN_PASSWORD` | Contraseña del motor existente, si `deploy/.env` se perdió. |
| `MAILWAY_INTERNAL_SUBNET`, `MAILWAY_MAIL_INTERNAL_IP` | Red interna (por defecto `10.203.53.0/24` y `10.203.53.10`). |
| `MAILWAY_ESPERA_DNS` | Segundos máximos de espera a la propagación del DNS (por defecto 300). |
| `MAILWAY_DNS_REEMPLAZAR` | `1` permite cambiar, sin terminal, los registros A de `mail.`, `webmail.` y `panel.` que ya existan en Cloudflare con otra IP o con el proxy (paso 6). Sin ella, una ejecución desatendida no modifica ningún registro existente. |
| `MAILWAY_ENV_FILE` | Ruta alternativa del fichero de configuración (por defecto `deploy/.env`). |
| `MAILWAY_COMPOSE_EXTRA` | Fichero de Compose adicional que se aplica sobre el del instalador (ajustes locales; lo usa la prueba de la pila en la CI, sección 16). |
| `MAILWAY_MOTOR` | Motor de una instalación **nueva**: `stalwart-1` (por defecto), `stalwart-0.16` o `stalwart-0.15`. En una que ya existe manda `deploy/.env`; pedir otro se rechaza (para cambiar, `--migrar-motor`). |
| `MAILWAY_MIGRACION_COLA_MAX`, `MAILWAY_MIGRACION_MINUTOS`, `MAILWAY_MIGRACION_DIR`, `MAILWAY_MIGRACION_CONSERVAR`, `MAILWAY_RETIRAR_VOLUMEN` | Órdenes del motor (sección 8.3). |
| `MAILWAY_COMPROBAR_SOLO_MOTOR` | `1` limita `--comprobar` al motor, el webmail y el extractor, sin el panel, Traefik ni las comprobaciones desde Internet (la usa la prueba de la pila en la CI, sección 16). |

Ejemplo, con el token leído sin mostrarlo y exportado (nunca escrito en la
orden):

```bash
cd /ruta/a/Mailway
read -rs -p 'Token de Cloudflare: ' CLOUDFLARE_API_TOKEN; echo
export CLOUDFLARE_API_TOKEN
sudo --preserve-env=CLOUDFLARE_API_TOKEN \
     MAILWAY_DOMINIO=miempresa.com LETSENCRYPT_EMAIL=sistemas@miempresa.com \
     MAILWAY_ADMIN_EMAIL=admin@miempresa.com MAILWAY_TRAEFIK_PROVEEDOR=1 \
     bash deploy/instalar.sh < /dev/null
unset CLOUDFLARE_API_TOKEN
```

En una sesión de root (`sudo -i`), la misma orden sin
`sudo --preserve-env=CLOUDFLARE_API_TOKEN`. Desde un script de
aprovisionamiento que ya corre como root, carga los secretos de un fichero
solo legible por root (`set -a; . /root/mailway.secretos; set +a`) en vez de
leerlos con `read`.

> **Los secretos (`CLOUDFLARE_API_TOKEN`, `SKYWAY_TOKEN`,
> `STALWART_ADMIN_PASSWORD`) nunca se escriben en la orden.** Escritos delante
> de `sudo` (`sudo CLOUDFLARE_API_TOKEN=… bash …`) son argumentos del proceso
> `sudo`, que sigue en marcha mientras dura la instalación: cualquier usuario
> del servidor los ve con `ps`, no solo en el historial de la terminal.
> Exportados y con `--preserve-env`, llegan al instalador por el entorno, que
> los demás usuarios del servidor no pueden leer. Sin `CLOUDFLARE_API_TOKEN`,
> el instalador interactivo pregunta el token sin mostrarlo. Si guardas la
> salida del instalador en un fichero, ten en cuenta que el resumen incluye la
> contraseña del administrador del panel cuando la crea.

### 2.6 Emparejado con Skyway

Al final de la instalación junto a Skyway, el panel y Skyway quedan
conectados sin copiar tokens ni completar el asistente. Lo hacen dos
herramientas de terminal, que solo puede usar quien ya es root en el
servidor; ninguna abre un puerto ni recibe nada por la red:

1. **En el panel** (`node server/dist/tools/emparejar.js --email <correo>`,
   dentro de su contenedor y como el usuario `node`):
   - si el panel no tiene cuenta de administración, la crea con el correo
     indicado (`MAILWAY_ADMIN_EMAIL`) y una contraseña aleatoria; si ya la
     tiene, usa la que tiene ese correo o, si no, la primera que se creó;
   - completa la puesta en marcha con las variables del panel, con los mismos
     pasos que el asistente: identidad del servidor (lo que falte y lo que el
     instalador haya cambiado desde la última vez; lo que se haya cambiado en
     el panel no se pisa y se avisa, sección 8.4), motor de correo (`STALWART_*`)
     si aún no hay ninguno conectado y ajustes recomendados del motor. Si el
     motor no responde, lo avisa: la puesta en marcha queda abierta y el
     asistente continúa en ese paso al entrar;
   - crea el token de gestión de administración «Skyway», sin caducidad, y
     revoca el que hubiera activo con ese nombre (de cualquier
     administrador; nunca el de un usuario de cliente).

   Imprime una línea JSON (`adminEmail`, `adminPassword` solo si acaba de
   crear la cuenta, y `token`). La cuenta y el token se crean juntos, en el
   último paso: si algo falla antes, no queda una cuenta cuya contraseña no
   se ha mostrado. Lo que no puede completar (un motor que no responde, una
   variable del entorno no válida, que se descarta sin repetir su valor) lo
   avisa sin fallar, y el instalador lo resume como «completada con avisos».
   La auditoría anota cada paso como «Sistema», sin ningún secreto.
2. **En Skyway** (`node server/dist/tools/mailway.js conectar`, en el
   contenedor `skyway`): recibe el token **por la entrada estándar** (nunca
   como argumento, que quedaría a la vista en la lista de procesos), lo
   prueba como «Probar conexión» y lo guarda como **Ajustes → Correo
   (Mailway)**, con el servicio del panel y su URL pública.

El instalador lo ejecuta en el paso 13 de la sección 2.3, en cada ejecución:
así, repetir la instalación (o `--actualizar`) completa lo que hubiera
quedado pendiente de la puesta en marcha, y el token «Skyway» se renueva y se
guarda en Skyway en el mismo paso. Si Skyway está conectado con **otro**
panel de Mailway, no lo toca: avisa y solo lo cambia `--emparejar`.

Para repetir solo el emparejado (por ejemplo, tras un aviso del instalador o
si se ha revocado el token «Skyway»):

```bash
sudo bash deploy/instalar.sh --emparejar
```

Toma de `deploy/.env` el correo de la cuenta de administración
(`MAILWAY_ADMIN_EMAIL`, o el de Let's Encrypt), la URL del panel y su
contenedor (`MAILWAY_PANEL_INTERNAL_URL`); el servicio y el proyecto de
Skyway salen de las etiquetas del contenedor. No necesita token de Skyway.

El emparejado no se hace mientras el panel no haya adoptado un cambio de
nombres o de IP confirmado (`MAILWAY_ADOPCION_PENDIENTE` en `deploy/.env`):
aplicaría en el motor los ajustes del panel, que aún tiene la identidad
anterior. Tanto la instalación como `--emparejar` intentan antes esa
adopción y solo emparejan si se completa (sección 8.4).

**El correo en un servidor aparte.** Mailway admite dos Skyway conectados a la
vez: el que lleva los clientes y el de su propio servidor, que lo despliega, le
da los certificados y hace las copias. Para que no se quiten el puesto, el del
servidor de correo se empareja con otro nombre:

```bash
sudo MAILWAY_EMPAREJADO_NOMBRE="Skyway (correo)" bash deploy/instalar.sh
```

La variable va en la **primera** ejecución del instalador en ese servidor: sin
ella, el primer emparejado ya revoca el token del Skyway de los clientes. Lo
mismo si `deploy/.env` llega de una copia del servidor anterior, que no lleva
esa línea.

Ese Skyway recibe su propio token de gestión, no revoca el «Skyway» del otro y
no se presenta como la cuenta Nubimio, que sigue llevando el de los clientes.
El nombre se guarda en `deploy/.env` antes de emitir el token, así que las
actualizaciones siguientes lo conservan. Con `MAILWAY_EMPAREJADO_NOMBRE=Skyway`
vuelve a ser el principal y a llevar la cuenta. Necesita un Skyway que admita
`mailway.js conectar --cuenta`; con uno anterior, el instalador avisa antes de
renovar ningún token.

A mano, el mismo emparejado es (con `jq` instalado en el servidor):

```bash
# Contenedor del panel: skyway-<proyecto>-<servicio> (p. ej. skyway-mailway-panel).
# La salida (el token y, si se acaba de crear la cuenta, su contraseña) se
# queda en una variable: nunca se escribe en la orden, así que no acaba en el
# historial del shell ni a la vista en «ps».
salida=$(docker exec -i -u node skyway-mailway-panel node server/dist/tools/emparejar.js \
  --email admin@miempresa.com </dev/null)
# Contraseña de la cuenta de administración (solo si se acaba de crear):
printf '%s' "$salida" | jq -r '.adminPassword // "La cuenta ya existía: usa su contraseña."'
# El token mwt_…, por la entrada estándar de la herramienta de Skyway:
printf '%s' "$salida" | jq -r .token | docker exec -i skyway node server/dist/tools/mailway.js conectar \
  --servicio panel --proyecto mailway --url https://panel.miempresa.com
unset salida
```

`printf` es una orden interna de bash: el token no aparece como argumento de
ningún proceso. Nunca pegues el token ni la contraseña dentro de la orden
(`printf '%s' 'mwt_…'`): quedarían en `~/.bash_history`.

Requiere un panel y un Skyway con estas herramientas; con versiones
anteriores, el instalador lo avisa y la conexión se hace a mano (sección 4.1).

### 2.7 El token de Cloudflare en el panel y en Skyway

El token de Cloudflare que das al instalador (`CLOUDFLARE_API_TOKEN` o la
pregunta del paso 6) sirve también para que, desde entonces, los dominios que
**tú, como administrador**, das de alta configuren su DNS en Cloudflare solos:
los de correo en el panel (también el primer dominio del alta de un cliente)
o desde Skyway, y los de los servicios en Skyway, también en proyectos de tus
clientes. Se crea lo que falta sin modificar los registros existentes (ni
siquiera para completar un SPF o quitar un proxy: eso se revisa y se aplica
desde la ficha del dominio); un registro que choca se informa y no se toca.
Para ello el instalador guarda el token:

1. **En el panel**, como cuenta de Cloudflare **de la instancia**
   («Instalador de Mailway» en Conexiones → Cloudflare), con su herramienta de
   terminal y el panel ya sano: junto a Skyway, al final de la instalación,
   después del emparejado y aunque este no se haga (Skyway conectado con otro
   panel, sin su herramienta o con un fallo); en la instalación autónoma, en
   cuanto `mailway-panel` está sano.

   ```bash
   printf '%s' "$CF_TOKEN" | docker exec -i -u node <contenedor del panel> \
     node server/dist/tools/cloudflare.js conectar --nombre "Instalador de Mailway"
   ```

2. **En Skyway**, con su herramienta equivalente, si la versión de Skyway la
   incluye (si no, lo avisa y sigue):

   ```bash
   printf '%s' "$CF_TOKEN" | docker exec -i skyway node server/dist/tools/cloudflare.js conectar
   ```

Reglas:

- El token va siempre por la **entrada estándar** (`printf` es una orden
  interna de bash): nunca como argumento, que quedaría a la vista en `ps`, ni
  en `deploy/.env`, ni en los registros. Las herramientas rechazan un token en
  sus argumentos y no lo repiten en sus mensajes; en el panel queda cifrado.
  Al instalador le llega igual: por su pregunta, que no lo muestra, o
  exportado en el entorno (sección 2.5), nunca escrito delante de `sudo`.
- Es **solo para el administrador**: las acciones de un cliente (un usuario de
  un cliente en el panel, o un propietario o miembro de un espacio de trabajo
  en Skyway, que llega al panel con `?soloCliente=1`) nunca usan esa cuenta,
  ni siquiera en un dominio cuyo DNS aplicó antes el administrador. Un cliente
  que quiera el DNS automático conecta su propia cuenta (docs/INTEGRACIONES.md,
  sección 4.3).
- **Nada de esto interrumpe la instalación**: un panel o un Skyway sin la
  herramienta, o un fallo de Cloudflare, quedan como aviso y en el resumen,
  que en ese caso indica que la conectes a mano en **Conexiones → Cloudflare**
  con el ámbito «Toda la instancia».
- Es **idempotente**: repetir la instalación con el mismo token no duplica la
  cuenta.
- **Para cambiar el token**, ejecuta `--actualizar` con el nuevo en
  `CLOUDFLARE_API_TOKEN`, exportado y con `sudo --preserve-env` como en el
  ejemplo de la sección 2.5 (nunca `sudo CLOUDFLARE_API_TOKEN=…`, que lo deja
  a la vista en `ps`): la herramienta del panel lo verifica y lo
  **sustituye** en la cuenta «Instalador de Mailway» (no añade otra, y los
  dominios asociados a ella lo siguen estando); Skyway también sustituye el
  suyo. Si conectas el nuevo a mano en Conexiones → Cloudflare, se añade como
  otra cuenta: elimina después la antigua.
- `--actualizar` sin `CLOUDFLARE_API_TOKEN` y `--emparejar` (que nunca lo
  usa, aunque exista esa variable: no pasa por el paso 6) **no tienen el
  token** (no se guarda en `deploy/.env`) y no lo piden: no tocan la cuenta
  que hubiera conectada, y como no saben si la hay, el resumen pide
  comprobarlo en Conexiones → Cloudflare. Para conectarlo o cambiarlo sin
  reinstalar, usa `--actualizar` con `CLOUDFLARE_API_TOKEN` (sección 2.5).

---

## 3. Puesta en marcha del panel

Junto a Skyway, el emparejado (sección 2.6) ya deja creada la cuenta de
administración y la puesta en marcha completa: entra en
`https://panel.miempresa.com` con el correo y la contraseña del resumen del
instalador. Si el motor no respondía al emparejar, al entrar con esa cuenta
el asistente continúa en el paso del motor.

Sin emparejado (instalación autónoma, Skyway en otro servidor), abre la
dirección que muestra el instalador:
`https://panel.miempresa.com/setup?token=<MAILWAY_SETUP_TOKEN>`. El token de
puesta en marcha evita que el primer visitante de un panel recién publicado
se quede con la instancia; también está en `deploy/.env`. Sin él, el paso 1
responde `403 setup_token_invalid`.

El asistente tiene cuatro pasos:

1. **Administrador**: tu cuenta del panel (no es la del motor).
2. **Motor de correo**: con las variables del instalador, «Usar el motor
   configurado en el servidor» lo conecta sin que su contraseña pase por el
   navegador. Al conectar, el panel aplica en el motor los ajustes
   recomendados.
3. **Servidor**: marca, nombre del servidor de correo, IP pública (botón
   «Detectar»), URL del webmail y URL del panel.
4. **Comprobación**: DNS de la plataforma, PTR, certificado del motor y los
   siguientes pasos.

Después, en el panel:

- **Conexiones → Cloudflare**: si diste un token al instalador, la cuenta de
  la instancia («Instalador de Mailway») ya está conectada (sección 2.7); si
  no, conecta una con el ámbito «Toda la instancia» si vas a usar Cloudflare
  para el certificado o para los dominios de tus clientes. **DNS de la
  plataforma** crea los registros del propio servidor si aún faltan.
- **Ajustes → Servidor de correo**: comprueba el nombre del servidor, los
  ajustes recomendados y el certificado (sección 5).
- **Avisos → Canales de aviso**: configura al menos un canal (sección 10).

---

## 4. Conectar Skyway

### 4.1 Skyway 0.34 o posterior

Skyway gestiona el correo de cada proyecto a través de la API de Mailway.
Con el instalador, el emparejado (sección 2.6) hace esta conexión solo; los
pasos siguientes son la **alternativa manual** (Skyway en otro servidor, o
versiones de Skyway o del panel sin las herramientas de emparejado):

1. En Mailway, con la cuenta de administración: **Conexiones → Tokens de
   gestión → Crear token** (p. ej. «Skyway», sin caducidad). Copia el token
   `mwt_…`: solo se muestra una vez.
2. En Skyway: **Ajustes → Correo (Mailway)**. Selecciona el servicio de Skyway
   que ejecuta el panel de Mailway (Skyway le hablará por la red interna) o
   escribe su URL pública, pega el token y pulsa **Probar conexión**. Skyway
   avisa si el token no es de administrador. Guarda.
3. El botón **Correo** aparece en la cabecera de cada proyecto. Para los
   usuarios de Skyway que no son administradores, el plan de su cuenta debe
   incluir el módulo **Correo** (`mail`): los planes creados antes de la 0.34
   no lo incluyen y hay que activarlo en Skyway.

El uso del botón «Correo» (activar, dominios, buzones, conectar un servicio)
se describe en [INTEGRACIONES.md](INTEGRACIONES.md#3-skyway).

### 4.2 Rutas de Traefik: el puente de Skyway

Mailway necesita que Traefik sirva, además del panel y el webmail, los nombres
de autoconfiguración (`autoconfig.`, `autodiscover.`, `mta-sts.` de cada
dominio) y los webmails de marca blanca de los clientes. Mailway publica esas
rutas en `GET /api/traefik/config`.

Con **Skyway 0.34 o posterior no hay que instalar nada**: el Traefik de Skyway
arranca con `--providers.http.endpoint=http://skyway:4000/api/traefik/mailway`,
y Skyway obtiene las rutas de Mailway con el token de gestión, las **filtra**
(solo reglas `Host()` hacia contenedores de Mailway, nunca un dominio que ya
sirve Skyway) y, si Mailway no responde, conserva la última configuración
válida. Basta con haber conectado Mailway (sección 4.1).

Para comprobarlo:

```bash
docker inspect -f '{{json .Config.Cmd}}' skyway-traefik | grep -o 'providers.http.endpoint=[^"]*'
curl -s http://127.0.0.1:4000/api/traefik/mailway | head -c 400; echo
```

El estado de la sincronización (rutas publicadas y descartadas) aparece en
Skyway → Ajustes → Correo (Mailway); en Mailway, en **Ajustes →
Traefik** y **Ajustes → Autoconfiguración**.

> Si actualizas Skyway desde una versión anterior y tenías un
> `docker-compose.override.yml` para Mailway en la carpeta de Skyway,
> **elimínalo** y ejecuta `docker compose up -d traefik` en esa carpeta: el
> fichero sustituye los parámetros de Traefik de la 0.34 (Traefik solo admite
> un proveedor HTTP) y dejaría sin efecto el puente. `deploy/instalar.sh
> --actualizar` lo retira por ti, también si lo copiaste a mano de Ajustes →
> Marca blanca (sección 8.2).

### 4.3 Skyway anterior a 0.34 o Traefik propio

Traefik debe consultar el panel directamente. El instalador lo configura solo
(paso 12 de la sección 2.3). A mano:

1. En Mailway, **Ajustes → Rutas de Traefik** muestra el bloque exacto
   (`docker-compose.override.yml`) con su token y el destino del panel. Hay
   una plantilla comentada en `deploy/skyway-traefik-override.yml`.
2. Cópialo a la carpeta de Skyway como `docker-compose.override.yml` y
   aplícalo: `cd /ruta/a/Skyway && docker compose up -d traefik`.

Compose **reemplaza** `command` entero, no lo fusiona: el bloque repite los
parámetros que ya traía Traefik. Si actualizas Skyway y cambian, compáralos
con `docker inspect -f '{{json .Config.Cmd}}' skyway-traefik`.

### 4.4 La pasarela HTTP del motor

Traefik no llega al motor directamente: las rutas del nombre del servidor de
correo (las etiquetas de `deploy/motor/<motor>/compose.yml`: JMAP, DAV,
autoconfiguración y, con la 0.15, su web) van a **`mailway-mail-gw`**, un
nginx entre Traefik y `mailway-mail:8080`, con las dos series del motor. El
servicio está en `deploy/docker-compose.mail.yml` (y en el autónomo), solo en
la red de Traefik, sin puertos publicados (en la instalación autónoma, el
`127.0.0.1:8080` es el suyo), con la raíz en solo lectura y sin
capacidades. Su configuración es `deploy/motor/pasarela/nginx.conf`.

**Por qué.** El motor, detrás de Traefik, toma la IP del cliente de la
**primera** dirección de `X-Forwarded-For`, y esa la escribe quien hace la
petición si Traefik conserva la cabecera que le llega, como hace cuando
confía en los rangos de Cloudflare (`forwardedHeaders.trustedIPs`). Una
petición enviada a través de Cloudflare con `X-Forwarded-For: 10.203.53.20`
se haría pasar por la red interna, exenta del bloqueo automático, y podría
probar contraseñas sin límite. La pasarela calcula la IP real como la de
Bulwark (el último salto que no es un proxy de confianza: las redes de
Docker y los rangos de Cloudflare) y el motor recibe **solo** esa, sin
`Forwarded`, `CF-Connecting-IP` ni `True-Client-IP`. El cálculo y su tabla,
en [SEGURIDAD.md](SEGURIDAD.md#7-el-motor-de-correo).

Todo lo demás pasa tal cual: rutas, métodos de DAV, cuerpos sin guardarlos
(adjuntos de JMAP), respuestas sin búfer (el push de JMAP por EventSource),
WebSocket y conexiones de hasta una hora. Qué rutas se publican lo siguen
decidiendo las etiquetas del motor en Traefik (con la 0.16 y la 1.x, la
administración y el autoservicio dan 403). Con la 1.x la pasarela sigue
haciendo falta: sin ella, el motor tomaría la IP del último salto (un nodo de
Cloudflare, si Traefik confía en ellos) y bloquearía a todos los que llegan
por él.

- **Registro**: `docker logs mailway-mail-gw`, una línea JSON por cada
  respuesta de error (4xx y 5xx) con la IP real (`ip`) y quién conectó
  (`par`, Traefik). Solo la ruta, sin la cadena de consulta ni cabeceras.
- **Rangos de Cloudflare**: `deploy/bulwark/cloudflare/rangos.txt` es la
  fuente única de las dos pasarelas; `bash deploy/bulwark/cloudflare/generar.sh`
  regenera sus `cloudflare.conf` y `--comprobar` dice si están al día. Una
  actualización recrea la pasarela cuando cambia su carpeta (etiqueta
  `mailway.mail-gw-config` con su huella).
- **Si no está sana**, `https://mail.<dominio>` responde 502 o 504 (IMAP y
  SMTP no pasan por ella): `docker logs mailway-mail-gw`, y `sudo mailway
  update -y --reaplicar` la recrea.
- **Migración del motor**: se para en la ventana sin correo, con la 0.15
  (los motores temporales llevan el nombre `mailway-mail`), y la vuelve a
  levantar el motor definitivo o la vuelta atrás (sección 8.3).

`deploy/prueba-pasarela.sh` la ensaya con contenedores reales y cada motor
(sección 16).

### 4.5 Bots y servicios que envían correo en un cambio de dominio

Cuando un cliente cambia de dominio (dominio.es → dominio2.es, desde
«Cambiar de dominio» en Skyway o desde el panel), sus servicios siguen
enviando durante la transición: al pasar, el remitente pasa a ser la dirección
nueva y el buzón sigue entrando con su usuario anterior hasta que se actualiza
(«Actualizar ahora», «Actualizar mis dispositivos» o la baja, que actualiza a
todos los pendientes). Lo que tiene que cambiar depende de cómo envía cada
servicio:

- **Con clave de API** (`MAILWAY_API_URL` y `MAILWAY_API_KEY`): nada. Mailway
  entra en cada envío con el usuario vigente del buzón. Es el modo
  recomendado para bots y workers ([API.md](API.md#4-bots-y-workers)).
- **Por SMTP con la credencial de Skyway** (contraseña de aplicación
  `skyway:*`): `SMTP_USER` es el usuario del motor. Skyway actualiza el
  usuario en Mailway, reescribe las variables del servicio y lo vuelve a
  desplegar con la imagen en marcha, desde «Actualizar ahora» en «Cambiar de
  dominio» o en la baja. Mailway no deja actualizar esos buzones desde el
  panel ni darlos de baja sin Skyway (`409 mailbox_used_by_app`).
- **Por SMTP con una contraseña creada a mano y pegada en las variables de un
  servicio de Skyway**, también con nombres propios (`TG_SMTP_LOGIN`,
  `BOT_SMTP_USER`…) o dentro de una `SMTP_URL`: Skyway las encuentra en sus
  variables, las muestra en «Servicios que envían con un usuario que cambia»
  y las pone al día con «Actualizar y desplegar» y en la baja. Si el
  despliegue falla dos veces, abre una alerta crítica
  (`mail_login_deploy_failed`) y el servicio se reintenta con «Reintentar
  este servicio». Un Skyway anterior solo pone al día los servicios con la
  credencial `skyway:*`.
- **Aplicaciones de fuera de Skyway** (un n8n, un bot en otro servidor, un
  programa de escritorio) con contraseñas de aplicación creadas a mano: nadie
  las pone al día. Mailway las nombra en el plan y en la vista del cambio
  (`appsManuales`, aviso `apps_manuales`, que no bloquea la baja) y el panel
  lo repite bajo cada persona pendiente y al confirmar «Actualizar ahora».
  Tras actualizar el usuario del buzón, o tras la baja, quien las configuró
  tiene que cambiar su usuario a la dirección nueva; la contraseña no cambia.
  Si el cambio vuelve a dominio.es («Volver») con el buzón ya actualizado,
  esas aplicaciones siguen entrando con el usuario de dominio2.es: lo que las
  obliga a volver a la dirección de dominio.es es cancelar el cambio o
  actualizar el usuario, y el aviso lo dice así. Las contraseñas que dejó sin
  valor una actualización del motor no se cuentan: hay que crearlas de nuevo.
  Skyway muestra estas contraseñas en los buzones que no usa ningún servicio
  del proyecto.

Con Stalwart 0.15, el usuario anterior deja de entrar en cuanto se actualiza el
del buzón; con la 0.16 y la 1.x, en la baja. Cada intento que un programa haga después
con el usuario anterior cuenta para el bloqueo automático de IPs del motor:
cambia su usuario (o detenlo) justo después. Los webhooks de los bots que
reciben en un nombre que cambia (Telegram, Stripe…) y el despliegue de los
servicios son cosa de Skyway (su `docs/FUNCIONALIDAD.md`, §6.1).

---

## 5. Certificado TLS de IMAP y SMTP

Los programas de correo exigen un certificado válido en los puertos 993, 465 y
587.

- Con **Stalwart 1.x y 0.16** (las instalaciones nuevas y las migradas) hay
  una sola vía: el certificado que Traefik obtiene para `mail.<dominio>`, que
  lleva al motor el extractor (sección 5.2). El ACME propio del motor
  obligaría a darle la gestión automática del DNS de un dominio; no se usa.
- Con **Stalwart 0.15** hay dos; elige una: el ACME del propio motor con
  Cloudflare (sección 5.1) o el mismo extractor (5.2). Al migrar a la 0.16,
  el certificado pasa al extractor.

### 5.1 ACME del propio motor con Cloudflare (solo Stalwart 0.15)

El motor pide y renueva su certificado a Let's Encrypt con el reto DNS-01 en
Cloudflare. No depende de Traefik ni del puerto 80, renueva 30 días antes de
caducar y sirve para IMAP y SMTP.

- **Con el instalador**: si indicaste un token de Cloudflare, ya está hecho.
- **Desde el panel**: conecta en **Conexiones → Cloudflare** una cuenta con el
  ámbito «Toda la instancia» cuyo token vea la zona de `mail.<dominio>`. En
  **Ajustes → Servidor de correo**, elige esa cuenta, indica el correo de
  contacto y emite el certificado. Solo se admiten cuentas de la instancia
  (`400 cloudflare_account_not_instance` con la de un cliente).
- **Por API**: `POST /api/engine/acme` con
  `{"cloudflareAccountId":"cf_…","email":"sistemas@miempresa.com"}` y un token
  de administrador.

La emisión tarda unos minutos. **Ajustes → Servidor de correo** muestra el
emisor, los días de validez y la cuenta de Cloudflare cuyo token usa el motor
para renovar (también si la configuró el instalador, que copia el token en el
motor: se reconoce por el token). El botón de recarga (`POST
/api/engine/reload-certificate`) hace que el motor use el certificado nuevo.

**No revoques el token que usa el motor.** Al eliminar una cuenta de
Cloudflare de la instancia, el diálogo comprueba
(`GET /api/engine/acme/accounts/:id` → `{ inUse }`, solo administración) si el
motor renueva con su token y, en ese caso, avisa de que no se revoque en
Cloudflare: la siguiente renovación fallaría y, al caducar el certificado, los
programas de correo dejarían de conectar. Para dejar de usarlo, emite antes
el certificado con otra cuenta. El aviso del vigilante sobre un certificado que
caduca recuerda comprobar ese token.

### 5.2 El certificado de Traefik, con el extractor

Traefik ya obtiene un certificado para `mail.<dominio>` (la web del motor va
por Traefik). El **extractor del certificado** lo lleva al motor: es el
servicio `certs-dumper` del perfil `tls` (contenedor `mailway-certs-dumper`,
código en `deploy/tls/extractor.py`). Con Stalwart 0.16 y 1.x, el instalador lo
activa siempre; con la 0.15, cuando no hay token de Cloudflare. Averigua en
cada pasada qué versión del motor tiene delante (sirve igual antes y después
de migrar). Cada 30 segundos:

1. Lee el `acme.json` de Traefik **en solo lectura**.
2. Elige para `MAIL_HOSTNAME` el certificado exacto o comodín que caduca más
   tarde. El par que ya está en uso también compite: nunca lo cambia por otro
   que caduca antes.
3. Lo valida antes de escribir nada: vigente, válido para `MAIL_HOSTNAME` y
   con la clave privada que corresponde al certificado.
4. Escribe **solo ese par**, de forma atómica, en el volumen de certificados
   del motor: `/opt/stalwart/certs/<MAIL_HOSTNAME>/cert.pem` y `key.pem`.
   Esa ruta es un enlace a una versión inmutable dentro de `.mailway-tls/`,
   así que el motor nunca ve el certificado de un par y la clave de otro.
   Con la 0.15 son las rutas de `certificate.mailway`. Con la 0.16 y la 1.x, que
   corre como el usuario 2000, los ficheros quedan con ese grupo (la clave,
   `0640`; por eso el extractor tiene la capacidad `CHOWN`) y el propio
   extractor crea en el motor, por JMAP, un certificado de tipo «File» con
   esas rutas y lo deja como el certificado por defecto.
5. Si el par cambió, pide al motor que recargue sus certificados y comprueba
   el que sirve en 993 y 465 (cadena, nombre y huella). Si no es el nuevo,
   vuelve al anterior; el renovado no se reintenta hasta pasadas 6 horas.
   Con todo en orden, repite la comprobación cada 10 minutos.

Si el motor obtiene su propio certificado por ACME (sección 5.1), el extractor
no hace nada. Si además conserva `certificate.mailway`, mantiene esos ficheros
al día sin recargar el motor, porque el motor los vuelve a cargar en cada
recarga de certificados. Si `certificate.mailway` apunta al par de otro
nombre (el anterior a cambiar `MAIL_HOSTNAME`), ya no es «nada que hacer»: ese
par no lo renueva nadie, así que el extractor deja listo el del nombre actual
y su estado lo señala hasta que el instalador traslada `certificate.mailway`.

Tras cambiar `MAIL_HOSTNAME`, `certificate.mailway` sigue apuntando al par del
nombre anterior hasta que el instalador lo traslada (sección 8.4). Mientras
tanto, el extractor no retira ese par ni la versión a la que apunta, aunque
sea de otro nombre: si lo hiciera, la siguiente recarga o el siguiente
arranque dejarían al motor sin certificado. Si la API del motor no responde y
no se sabe qué usa, no retira ningún enlace. Su estado lo indica («El motor aún
usa el certificado de …»).

> **Seguridad.** Hasta ahora el perfil `tls` usaba `traefik-certs-dumper`,
> que copiaba al volumen del motor las claves privadas de **todos** los
> dominios de Traefik, también las de las demás webs de Skyway. El extractor
> no decodifica siquiera las entradas de otros dominios y, al arrancar,
> retira del volumen esas copias; la carpeta que dejaba el volcado para
> `MAIL_HOSTNAME` pasa a ser una versión propia, con las mismas rutas.
> `deploy/instalar.sh --actualizar` hace el cambio sin tocar la configuración
> del motor. Si el motor seguía con el `certificate.default` de la guía 0.x,
> el instalador lo pasa a `certificate.mailway` (sección 8.2).

Para recargar los certificados usa la contraseña **vigente** del
administrador del motor (`STALWART_ADMIN_PASSWORD` de `deploy/.env`). Si el
motor la rechaza (401) o el usuario no tiene permiso (403), no reintenta hasta
pasada una hora y lo explica en su registro: cada contraseña incorrecta
cuenta para el bloqueo automático del motor. Corre solo en
`mailway-internal`, la red exenta de ese bloqueo, sin capacidades del núcleo y
con el sistema de ficheros en solo lectura. Nunca registra secretos.

A mano (con la 0.16 y la 1.x bastan los pasos 1, 2 y 4: el extractor crea él mismo el
certificado en el motor):

```bash
cd /ruta/a/Mailway
# 1) Nombre real del volumen de certificados de Skyway (<carpeta>_traefik-letsencrypt):
docker volume ls | grep letsencrypt
#    Si no es skyway_traefik-letsencrypt, ajusta TRAEFIK_ACME_VOLUME en deploy/.env.

# 2) Arrancar el extractor:
docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml --profile tls up -d certs-dumper
docker exec mailway-mail ls -l /opt/stalwart/certs/   # mail.miempresa.com -> .mailway-tls/…

# 3) Solo con Stalwart 0.15: indicar al motor (una sola vez) que use esos
#    ficheros. El puerto 8080 del motor no está publicado: se usa un
#    contenedor efímero en la red interna. Sustituye mail.miempresa.com por
#    el nombre de tu servidor.
read -rsp 'Contraseña del motor (STALWART_ADMIN_PASSWORD): ' PASS; echo
docker run --rm --network mailway-internal curlimages/curl:8.11.1 -sS -u "admin:$PASS" \
  -X POST http://mailway-mail:8080/api/settings -H 'Content-Type: application/json' \
  -d '[{"type":"insert","prefix":null,"assert_empty":false,"values":[
        ["certificate.mailway.cert","%{file:/opt/stalwart/certs/mail.miempresa.com/cert.pem}%"],
        ["certificate.mailway.private-key","%{file:/opt/stalwart/certs/mail.miempresa.com/key.pem}%"],
        ["certificate.mailway.default","true"],
        ["certificate.mailway.subjects.0","mail.miempresa.com"]]}]'
docker run --rm --network mailway-internal curlimages/curl:8.11.1 -sS -u "admin:$PASS" \
  http://mailway-mail:8080/api/reload/certificate
unset PASS

# 4) Estado: en el minuto siguiente debe confirmar el certificado servido.
docker exec mailway-certs-dumper python /app/extractor.py estado
```

El campo `assert_empty` es obligatorio en la API de ajustes de Stalwart 0.15
(la 0.16 y la 1.x ya no tienen esa API):
sin él, la petición falla. `certificate.mailway.subjects.0` hace que el motor
sustituya el certificado al recargar aunque el nuevo sea un comodín; sin él,
conservaría en memoria el exacto anterior hasta reiniciarse. El instalador lo
añade también a las instalaciones existentes.

El registro del extractor (`docker logs mailway-certs-dumper`) explica cada
cambio y cada problema en una línea, sin repetirla. Sus tiempos se pueden
ajustar con variables de entorno (por ejemplo, en un fichero de
`MAILWAY_COMPOSE_EXTRA`):

| Variable | Por defecto | Uso |
|---|---|---|
| `MAILWAY_TLS_INTERVALO` | `30` | Segundos entre lecturas de `acme.json`. |
| `MAILWAY_TLS_COMPROBACION` | `600` | Segundos entre comprobaciones completas cuando todo está en orden. |
| `MAILWAY_TLS_ESPERA_AUTH` | `3600` | Espera tras un 401 o 403 del motor antes de volver a intentarlo. |
| `MAILWAY_TLS_ESPERA_RECHAZO` | `21600` | Espera antes de reintentar un certificado que el motor no llegó a servir. |

### 5.3 Comprobar

```bash
openssl s_client -connect mail.miempresa.com:993 -servername mail.miempresa.com </dev/null 2>/dev/null \
  | openssl x509 -noout -issuer -enddate
```

Debe indicar Let's Encrypt (lo mismo con `-connect mail.miempresa.com:465` y,
para el 587, `-connect mail.miempresa.com:587 -starttls smtp`). Desde el
propio servidor, `sudo bash deploy/instalar.sh --comprobar` verifica el
certificado de 993 y 465 desde el webmail, con el nombre público, sin depender
de que el servidor se alcance a sí mismo por su IP pública (sección 13.1).

El vigilante comprueba el certificado a diario y abre un aviso (`engine_tls`)
si quedan menos de 20 días, si quedan menos de 7 (crítico), si ha caducado, si
es autofirmado, si no corresponde al nombre del servidor o si la cadena no es
de confianza.

### 5.4 El SMTP interno de la API de envío

La API de envío entrega al motor por la red interna (`mailway-mail:587`). El
panel verifica su certificado contra el nombre público del servidor
(`mail.<dominio>`), así que funciona en cuanto el certificado es válido. El
instalador no desactiva esa verificación. Solo mientras el motor no tenga un
certificado válido (por ejemplo, sin Cloudflare y con el certificado de
Traefik aún pendiente), `MAILWAY_SMTP_ALLOW_SELF_SIGNED=1` acepta el
autofirmado: en las variables del panel (en Skyway, pestaña Variables) o, en
la instalación autónoma, en `deploy/.env`. Una vez emitido el certificado,
**elimínala** y vuelve a desplegar; `deploy/instalar.sh --actualizar` la
retira de las variables del panel en Skyway si el certificado ya está
configurado.

---

## 6. Instalación manual (sin instalador)

Mismo resultado que la sección 2, paso a paso.

### 6.1 DNS de la plataforma

| Tipo | Nombre | Valor |
|---|---|---|
| A | `mail.miempresa.com` | IP del servidor |
| A | `panel.miempresa.com` | IP del servidor |
| A | `webmail.miempresa.com` | IP del servidor |
| CNAME | `autoconfig.miempresa.com` | `mail.miempresa.com` |
| CNAME | `autodiscover.miempresa.com` | `mail.miempresa.com` |

Sin proxy de Cloudflare (nube gris). Espera a que propaguen:
`dig +short mail.miempresa.com` debe devolver la IP.

### 6.2 Configuración (`deploy/.env`)

```bash
git clone https://github.com/NkrowOne/Mailway.git
cd Mailway
cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
nano deploy/.env
```

Rellena al menos: `MAIL_HOSTNAME`, `WEBMAIL_HOSTNAME`, `PANEL_HOSTNAME`,
`MAILWAY_PUBLIC_IP`, `LETSENCRYPT_EMAIL`, `STALWART_ADMIN_PASSWORD`
(`openssl rand -hex 24`), `ROUNDCUBE_DES_KEY` (`openssl rand -hex 12`: 24
caracteres), `MAILWAY_PANEL_URL`, `MAILWAY_WEBMAIL_URL` y los secretos
compartidos con el panel `MAILWAY_SECRET`, `MAILWAY_SETUP_TOKEN`,
`MAILWAY_TRAEFIK_TOKEN` y `MAILWAY_WEBMAIL_TOKEN` (`openssl rand -hex 24`).
El fichero explica cada variable.

### 6.3 Motor y webmail

```bash
docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml up -d
docker ps --format '{{.Names}}\t{{.Status}}' | grep mailway   # mailway-mail (healthy) y mailway-webmail
```

El proyecto de Compose se llama siempre `mailway`, con independencia de la
carpeta: contenedores `mailway-mail`, `mailway-mail-gw` (la pasarela del
motor, sección 4.4), `mailway-dns` (su resolutor DNS, sección 12.2) y
`mailway-webmail`, volúmenes
`mailway-stalwart1-etc` y `mailway-stalwart1-data` (Stalwart 1.x; con la
0.16, `mailway-stalwart-etc` y `mailway-stalwart-data`; con la 0.15,
`mailway-mail-data`), `mailway-mail-certs` y `mailway-webmail-db`, y red
`mailway-internal`. Tras una migración, los del motor son los que tienen fecha
y anota `deploy/.env` (`MAILWAY_STALWART1_*_VOLUME` o
`MAILWAY_STALWART_*_VOLUME`).

El motor lo elige `MAILWAY_MOTOR` en `deploy/.env` (`stalwart-1` en una
instalación nueva; sin valor, la 0.15): `deploy/docker-compose.mail.yml`
incorpora al servicio `mailway-mail` el fichero
`deploy/motor/<motor>/compose.yml` (imagen, volúmenes, credenciales, rutas de
Traefik y comprobación de salud). Las versiones van fijadas: nunca cambies la
imagen a mano entre series (0.15, 0.16 y 1.x), porque cambian la gestión o
el formato de los datos; de una a otra se pasa con la migración (sección 8.3).

Con **Stalwart 1.x y 0.16**, el primer arranque deja el motor en modo «bootstrap»
(solo responde en el 8080 de la red interna) hasta que se completa. El
instalador lo hace solo (sección 2.3, paso 9); a mano, con la contraseña de
`deploy/.env` y sin escribirla en la orden:

```bash
read -rsp 'Contraseña del motor (STALWART_ADMIN_PASSWORD): ' PASS; echo
printf 'user = "admin:%s"\n' "$PASS" | docker run --rm -i --network mailway-internal curlimages/curl:8.11.1 \
  -sS -K - -H 'Content-Type: application/json' http://mailway-mail:8080/jmap -d '{
    "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
    "methodCalls": [["x:Bootstrap/set", {"update": {"singleton": {
      "serverHostname": "mail.miempresa.com", "defaultDomain": "mail.miempresa.com",
      "requestTlsCertificate": false, "generateDkimKeys": false,
      "tracer": {"@type": "Stdout", "ansi": false, "buffered": false}}}}, "b"]]}' >/dev/null
unset PASS
docker restart mailway-mail
```

La respuesta (que se descarta) trae la contraseña de una cuenta
`admin@<servidor>` con todos los permisos que crea el motor y que Mailway no
usa: bórrala en cuanto el panel esté conectado (el instalador lo hace solo).
El dominio por defecto es el propio nombre del servidor, reservado: así
ningún dominio de un cliente queda como el del sistema. Con la 1.x, el nombre
del servidor es `defaultHostname` en lugar de `serverHostname` (con el otro,
el motor responde `invalidProperties`).

### 6.4 Panel en Skyway

En Skyway:

1. **Nuevo proyecto** `mailway`.
2. **Nuevo servicio → Repositorio de GitHub** `NkrowOne/Mailway`, rama
   `main`, puerto interno `4100`, nombre `panel`. Skyway construye con el
   `Dockerfile` del repositorio y, con el despliegue automático activado,
   vuelve a desplegar cuando cambia la rama.
3. **Dominio**: `panel.miempresa.com` (así, además, el contenedor queda en la
   red `skyway-edge`, por la que llega al motor).
4. **Volumen** en `/data` (base de datos y clave del panel) y comprobación de
   salud `/api/health`.
5. **Variables** (las mismas que genera el instalador; los secretos, iguales
   que en `deploy/.env`):
   ```
   STALWART_URL=http://mailway-mail:8080
   STALWART_ADMIN_USER=admin
   STALWART_ADMIN_PASSWORD=<la de deploy/.env>
   STALWART_SMTP_HOST=mailway-mail
   STALWART_SMTP_PORT=587
   MAILWAY_SECRET=<el de deploy/.env>
   MAILWAY_SETUP_TOKEN=<el de deploy/.env>
   MAILWAY_TRAEFIK_TOKEN=<el de deploy/.env>
   MAILWAY_WEBMAIL_TOKEN=<el de deploy/.env>
   MAILWAY_MAIL_HOSTNAME=mail.miempresa.com
   MAILWAY_PUBLIC_IP=<IP del servidor>
   MAILWAY_WEBMAIL_URL=https://webmail.miempresa.com
   MAILWAY_PANEL_URL=https://panel.miempresa.com
   MAILWAY_ENGINE_TRUSTED_NETWORK=10.203.53.0/24
   ```
6. Despliegue. El contenedor se llamará `skyway-<proyecto>-<servicio>`
   (`skyway-mailway-panel` con los nombres de arriba). Mailway lo deduce solo
   de las variables `SKYWAY_PROJECT` y `SKYWAY_SERVICE` que inyecta Skyway, y
   su URL pública de `PUBLIC_URL` si no se define `MAILWAY_PANEL_URL`.

### 6.5 Enlazar el webmail con el panel

La pestaña **Ajustes → Contraseña** del webmail cambia la contraseña a través
del panel, por la red interna. Indica el contenedor real del panel en
`deploy/.env` y recrea el webmail:

```bash
docker ps --format '{{.Names}}' | grep '^skyway-.*panel'      # p. ej. skyway-mailway-panel
# En deploy/.env: MAILWAY_PANEL_INTERNAL_URL=http://skyway-mailway-panel:4100
docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml up -d mailway-webmail
```

### 6.6 Puesta en marcha, rutas y certificado

1. Empareja el panel con Skyway con las dos herramientas de terminal de la
   sección 2.6 (o con `sudo bash deploy/instalar.sh --emparejar`, que solo
   necesita `deploy/.env`). Si no puedes, abre
   `https://panel.miempresa.com/setup?token=<MAILWAY_SETUP_TOKEN>`, completa
   el asistente (sección 3) y conecta Skyway a mano (sección 4.1). Al
   conectar el motor se aplican los ajustes recomendados; si fallan,
   repítelos en **Ajustes → Servidor de correo**. Con Stalwart 0.16 y 1.x, el
   envío por 587 que crean esos ajustes solo se abre al reiniciar el motor
   (`docker restart mailway-mail`; el panel lo indica). El instalador hace
   todo esto con `sudo mailway update -y --reaplicar`.
2. Comprueba las rutas de Traefik (sección 4.2).
3. Configura el certificado (sección 5; con la 0.16, el extractor del perfil
   `tls`).

---

## 7. Sin Skyway (instalación autónoma)

`deploy/docker-compose.standalone.yml` levanta panel, motor y webmail en un
solo proyecto de Compose. Con el perfil `proxy` añade un Traefik propio
(`mailway-proxy`) en 80/443 con Let's Encrypt, que consulta las rutas del
panel directamente.

```bash
sudo bash deploy/instalar.sh --sin-skyway
# o a mano, con deploy/.env relleno (incluido LETSENCRYPT_EMAIL):
docker compose --env-file deploy/.env -f deploy/docker-compose.standalone.yml --profile proxy up -d --build
```

Sin el perfil `proxy` (por ejemplo, si 80/443 ya los usa otro servidor web),
el panel (`127.0.0.1:4100`), el webmail (`127.0.0.1:8000`) y la web del motor
(`127.0.0.1:8080`, a través de su pasarela, sección 4.4) escuchan **solo en
local**: coloca delante de ellos un proxy con TLS (Caddy, Nginx…). Nunca los publiques
en HTTP hacia Internet: por ellos viajan contraseñas. Con Stalwart 0.16 y 1.x,
publica de la web del motor solo las rutas que deja pasar Traefik (las
etiquetas de `deploy/motor/stalwart-0.16/compose.yml` y
`deploy/motor/stalwart-1/compose.yml`): su administración y
su autoservicio no deben llegar a Internet. Ese proxy debe escribir la IP del
visitante en `X-Forwarded-For`; la pasarela solo la cree si llega por una red
de Docker o desde el propio servidor. Bulwark (sección 11.1) necesita el
Traefik del perfil `proxy`: el panel publica allí sus nombres.

El certificado de IMAP/SMTP se obtiene igual que en la sección 5: con
Stalwart 0.16 y 1.x, el extractor del certificado que obtiene `mailway-proxy`
(perfil `tls`, sección 5.2), así que **sin el perfil `proxy` el motor no tiene
certificado válido** (el instalador lo avisa, y `--migrar-motor` no empieza);
con la 0.15, también el ACME del motor con Cloudflare desde **Ajustes →
Servidor de correo**.

Con Stalwart 0.16 y 1.x, la primera instalación autónoma termina con los ajustes
del motor «INCOMPLETOS»: la herramienta del motor del panel necesita su
puesta en marcha, que aquí se hace en el navegador. Después del asistente,
`sudo mailway update -y --reaplicar` los completa y reinicia el motor para
abrir el 587 (sección 2.3, paso 10).

---

## 8. Actualizar y migrar

### 8.1 Actualizar

- **Panel con Skyway**: se actualiza solo al cambiar la rama desplegada.
- **Motor, webmail y configuración**: el instalador deja la orden `mailway`
  en `/usr/local/bin`. Trae lo nuevo de GitHub, enseña qué cambia y lo
  aplica:
  ```bash
  mailway update        # pregunta antes de aplicar
  mailway update -y     # sin preguntar
  ```
  Equivale a:
  ```bash
  cd /ruta/a/Mailway
  git pull
  sudo bash deploy/instalar.sh --actualizar
  ```
  Si aún no tienes la orden (instalaciones anteriores a la 1.3), créala una
  vez con `sudo bash /ruta/a/Mailway/deploy/mailway.sh update -y`. Se niega a
  seguir si hay cambios hechos a mano en ficheros del repositorio (no cuenta
  `deploy/.env`) o si ya hay otra actualización en curso. Al avanzar, muestra
  la versión anterior y la orden para volver a ella. Con las copias externas
  de Skyway configuradas (sección 13.4), antes de traer el código copia el
  correo; si esa copia falla, pregunta si seguir (con `-y`, sigue).
  Con el correo trasladado a otro servidor (`skyway mudanza`), las órdenes que
  lo arrancarían aquí (`update`, `reiniciar`, `migrar-motor`, `revertir-motor`,
  `bulwark` y `traslado`) no hacen nada y dicen en cuál está.
  `mailway comprobar` y `mailway probar-acceso` son `--comprobar` y
  `--probar-acceso` del instalador.
  O a mano: `docker compose --env-file deploy/.env -f
  deploy/docker-compose.mail.yml pull && docker compose --env-file deploy/.env
  -f deploy/docker-compose.mail.yml up -d`. Los volúmenes no se tocan.
  Junto a Skyway, `--actualizar` también actualiza las variables del panel y
  lo vuelve a desplegar (con `SKYWAY_TOKEN` o, si Skyway corre en este
  servidor, con un token temporal), y empareja de nuevo solo si Skyway no
  está ya conectado con el panel.
  Todas las imágenes van con su versión exacta (p. ej. Stalwart `v1.3.1`,
  `roundcube/roundcubemail:1.7.5-apache`, `python:3.14.8-alpine`): `pull`
  nunca trae una versión que no se haya probado. Las versiones nuevas llegan
  con Dependabot (más abajo). Si no se pueden descargar las imágenes (límite
  de descargas de Docker Hub, sin conexión), el instalador lo avisa y lo deja
  en el resumen: el motor y el webmail siguen con las anteriores, que pueden
  no tener los últimos parches. Repite `--actualizar` cuando se resuelva.
- **Motor de correo**: ninguna actualización cambia de motor. Un servidor
  con Stalwart 0.15 sigue en la 0.15 (con sus parches 0.15.x) y `mailway
  update` le recuerda que **deja de recibir parches de seguridad el 1 de
  diciembre de 2026** y cómo migrar; lo mismo dicen `--comprobar` y el aviso
  de la actualización automática. Para pasar a la 0.16 (y, otro día, a la
  1.x): `sudo mailway migrar-motor` (sección 8.3). Un servidor con la 0.16
  sigue en la 0.16 hasta que lo migras a la 1.x con la misma orden.
- **Bulwark** (sección 11.1): con Stalwart 0.16 o 1.x, la primera actualización
  lo activa si nunca se ha elegido (`MAILWAY_BULWARK` sin valor en
  `deploy/.env`); con `MAILWAY_BULWARK=0` lo deja desactivado y retira sus
  contenedores si quedara alguno. Con él activo, lo mantiene (recrea su
  pasarela cuando cambia su configuración). Nunca cambia el correo web de
  los clientes que ya existen.
- **Extractor del certificado** (perfil `tls`): `--actualizar` lo recrea con
  el código nuevo. A mano: `docker compose --env-file deploy/.env -f
  deploy/docker-compose.mail.yml --profile tls up -d --force-recreate
  certs-dumper`. Si la instalación venía de `traefik-certs-dumper`, el
  extractor lo sustituye con las mismas rutas y retira del volumen del motor
  las claves de los demás dominios de Traefik (sección 5.2).
- **Liberar espacio desde Skyway es seguro**: `docker image prune -f` y
  `docker builder prune -f` solo borran imágenes huérfanas y caché de
  compilación, nunca volúmenes ni imágenes en uso. Las de la versión anterior
  se conservan (no son huérfanas), así que la vuelta atrás automática no
  tiene que descargarlas.

#### Actualización automática (parches probados, con vuelta atrás)

Una vez por servidor:

```bash
sudo mailway auto-update on               # cada día a las 01:30, con margen antes de la copia externa de Skyway (03:30)
sudo mailway auto-update on --hora 02:15  # a otra hora
sudo mailway auto-update status           # si está activa, próxima ejecución, último resultado y registro
sudo mailway auto-update off              # la retira
```

Crea un temporizador de systemd (`mailway-auto-update.timer`, con hasta 5
minutos de margen y que se pone al día si el servidor estaba apagado) que
ejecuta `mailway update --auto`:

La hora por defecto era las 03:00 hasta la 1.15.0. Un temporizador con esa
hora pasa a las 01:30 en su siguiente ejecución, salvo que se eligiera con
`--hora`: las horas elegidas se conservan, también al repetir `auto-update on`.

1. Trae lo nuevo de GitHub. **Si no hay nada nuevo, termina sin tocar ningún
   contenedor**: nada se reinicia cada noche.
2. Con una versión nueva, si hay una copia externa o una restauración de
   Skyway en curso, espera a que termine (una hora como máximo; después, avisa
   y lo deja para la noche siguiente). Antes de tocar nada comprueba que el servidor está
   sano: `instalar.sh --comprobar` (contenedores, ajustes y certificado del
   motor, IMAP y SMTP con TLS desde el webmail, por la red interna exenta
   del bloqueo automático) más `/api/health` del panel y, junto a Skyway, su
   Traefik. Si ya fallaba, no aplica nada y avisa.
3. Con las copias externas de Skyway configuradas (sección 13.4), copia el
   correo (motivo `antes-de-actualizar`); si esa copia falla, lo avisa en el
   panel y sigue, porque no puede frenar los parches de seguridad. Guarda la
   versión anterior (el commit) en `deploy/.actualizacion`, avanza
   la copia (solo avance rápido) y aplica con `instalar.sh --actualizar`.
   Los secretos que el resumen del instalador enseña a quien instala a mano
   (token de puesta en marcha, contraseña de una cuenta nueva) se tapan en el
   registro.
4. Repite la comprobación cada 15 segundos durante 3 minutos.
5. Si no la supera, o si el instalador falla, **vuelve sola a la versión
   anterior** (`git reset --hard` al commit guardado e `instalar.sh
   --actualizar`, con las imágenes exactas de antes) y la comprueba igual.
   Nunca toca los volúmenes ni restaura bases de datos: los parches de
   Stalwart (0.15.x o 0.16.x, cada servidor en su serie) no migran los datos
   del motor —por eso solo los parches llegan solos— y el panel anterior
   funciona sobre las migraciones nuevas, que solo añaden. Nunca cambia de
   motor.
6. Avisa a la administración con la herramienta del panel
   (`tools/avisar.js`; sección 10): una línea por los canales (Discord,
   Telegram o webhook) cuando actualiza, una incidencia en **Avisos** (y por
   los canales) si vuelve atrás o no puede actualizar, y una crítica si la
   vuelta atrás también falla. Sin el panel en marcha, queda solo en el
   registro.

| Código | Significado |
|---|---|
| 0 | Actualizado y comprobado, o nada que hacer. |
| 1 | No se ha aplicado (el servidor ya fallaba, cambios a mano en la copia, sin conexión con GitHub…) o se ha vuelto a la versión anterior, que funciona. |
| 2 | La versión nueva falló y la vuelta atrás también: revísalo con `sudo mailway comprobar`. |

Una versión que falla se reintenta una sola vez más (la noche siguiente, por
si fue algo pasajero); después no se insiste hasta que llegue otra versión o
se aplique a mano con `sudo mailway update -y`. Una actualización
interrumpida (apagado, tiempo agotado) se retoma en la siguiente ejecución, y
nunca coinciden dos a la vez. El registro de cada ejecución está en `sudo
mailway auto-update status` (o `journalctl -u mailway-auto-update`) y el
código en `systemctl status mailway-auto-update`.

**Reiniciar la pila de correo.** `sudo mailway reiniciar` para y arranca el
motor, el webmail, el resolutor DNS y Bulwark en orden, sin cambiar de versión
ni recrear nada, y repite la comprobación de arriba (alrededor de un minuto sin
correo; lo que llegue se reintenta solo). Se niega, y lo dice, si hay una
actualización en curso, si el motor está en mantenimiento (un cambio de motor o
una copia) o si el panel no puede confirmar que no lo está. Avisa a la
administración del resultado.

**Desde el panel de Skyway.** Skyway 0.49 o posterior puede lanzar en el servidor
`mailway update --auto` y `mailway reiniciar --auto` a petición de un
administrador, si se han activado con `sudo skyway ordenes on`. Lo hace el host,
en la terminal: Mailway no abre ninguna ruta ni llama a Skyway. Con
`ACTUALIZAR_SOLO=<commit>` en el entorno, `update --auto` solo aplica ese commit,
el que Skyway ha comprobado.

**Qué llega solo y qué no.** Cada lunes, Dependabot propone en GitHub las
versiones nuevas de npm, de las imágenes (Node, Roundcube, Python, Traefik y
Stalwart) y de las acciones. Solo los **parches** (x.y.Z), y en npm las correcciones
de seguridad que son versión menor, se fusionan solos
(`.github/workflows/parches-automaticos.yml`), y únicamente cuando han pasado
todas las comprobaciones de su commit: la CI, la imagen del panel construida
y arrancada y, si cambian los compose, la pila de correo real con Stalwart y
Roundcube (sección 16). Las versiones menores y mayores (Roundcube 1.8,
Node 24, Traefik 3.8…) llegan como PR que revisa una persona. Los parches de
Stalwart llegan por separado para cada serie (`deploy/motor/stalwart-0.15`,
`stalwart-0.16` y `stalwart-1`) y, además de lo anterior, tienen que pasar las
pruebas con los motores reales: el panel contra Stalwart de verdad, la pila
con cada motor y las migraciones (de la 0.15 a la 0.16 y de la 0.16 a la 1.x)
con sus vueltas atrás. Un parche de la 0.16 exige además un stalwart-migrate
que lo lea (`MIGRAR_1_DESDE` en `deploy/instalar.sh`; la CI lo comprueba).
**Stalwart nunca cambia de serie solo** (ni de la 0.15 a la 0.16, ni de la
0.16 a la 1.x, ni a una 2.x): se pasa con `sudo mailway migrar-motor`. **Bulwark** solo recibe sus
parches, en un PR propio que nunca se fusiona solo: cada versión pasa por la
lista «Actualizar Bulwark» de `deploy/bulwark/README.md`, y la CI la ensaya
con su pasarela.

**Con Skyway, el panel** lo sigue desplegando Skyway desde GitHub: la
comprobación incluye su `/api/health`, pero la vuelta atrás de `mailway
update --auto` devuelve a su versión anterior el motor, el webmail y su
configuración, no el panel.

**Parches del sistema operativo.** Junto a Skyway, los gestiona `sudo skyway
auto-update on --sistema`: solo actualizaciones de seguridad y, si un parche
lo exige, un reinicio una hora después de la actualización de Skyway (05:30
por defecto), cuando la de Mailway (01:30) ya ha terminado. En una
instalación autónoma, activa `unattended-upgrades` del sistema.

### 8.2 Migrar desde una versión 0.x

Hasta la 1.0, el proyecto de Compose tomaba el nombre de la carpeta (`deploy`)
y los volúmenes se llamaban `deploy_mailway-mail-data`,
`deploy_mailway-webmail-db` y `deploy_mailway-panel-data`. La 1.0 usa el
proyecto fijo `mailway` y una red interna con subred fija.

**Con el instalador** (recomendado): `git pull` y `sudo bash
deploy/instalar.sh`. Detecta la instalación anterior (también si sus
contenedores ya se borraron, por los volúmenes `deploy_*`), fija los volúmenes
antiguos en `deploy/.env`, retira los contenedores anteriores (conservando
los volúmenes) y recrea la red `mailway-internal` con su subred. No copia
datos: el correo sigue en el mismo volumen.

Si el panel se creó a mano en Skyway con la guía anterior (con cualquier
nombre de proyecto y de servicio), el instalador lo encuentra (por su
contenedor o, si está parado, por el repositorio que despliega), te pregunta
si es el de esta instalación y, si respondes que sí, **actualiza ese panel**
sin crear otro:

- No pregunta por el panel que ya nombra `deploy/.env` (su contenedor o su
  dominio). Ignora los paneles de los proyectos de clientes: en un Skyway
  con clientes, otro puede desplegar también un Mailway.
- Conserva su clave maestra. En esas instalaciones vive en el volumen `/data`
  del panel y no en sus variables: el instalador la lee de ahí para
  `deploy/.env` y no la añade a sus variables. Con otra clave, el panel
  perdería sus secretos cifrados, los tokens de gestión y las claves de API
  dejarían de valer y cambiaría el TXT `_mailway` de los dominios ya
  verificados. Si el panel está parado y no se puede leer, `deploy/.env` no
  guarda ninguna.
- Conserva también su token de Traefik, que esos paneles guardan en su base
  de datos.
- Propone el dominio, los nombres y la IP que ya usa el panel cuando
  `deploy/.env` no los tiene. Usa la contraseña del motor del panel solo si
  el motor ya tiene datos. Conserva las variables y el dominio que se
  añadieron a mano.
- Sin terminal (`--actualizar` o ejecución desatendida), no pregunta: se
  detiene sin tocar nada y pide `MAILWAY_PANEL_SERVICIO=<id del servicio>`
  para actualizarlo o `MAILWAY_PANEL_SERVICIO=ninguno` para no tocarlo. Lo
  mismo si Skyway despliega varios paneles.

El instalador también resuelve lo que dejaba configurado la guía anterior:

- **Certificado de IMAP y SMTP.** La guía 0.x arrancaba `traefik-certs-dumper`
  y apuntaba `certificate.default` a los ficheros que volcaba
  (`/opt/stalwart/certs/<servidor de correo>/cert.pem` y `key.pem`). La
  migración retira ese volcador, y sin él nadie renovaría el certificado. Por
  eso el instalador lo pasa a `certificate.mailway`, con las mismas rutas, y
  borra `certificate.default`. Después arranca el extractor (sección 5.2),
  que lo renueva y retira del volumen las claves privadas de los demás
  dominios que había copiado el volcador. Si el motor emite su propio
  certificado por ACME (con Cloudflare o configurado antes), solo borra
  `certificate.default` y limpia el volumen. Un certificado propio con otras
  rutas no se toca.
- **Webmail.** El webmail anterior se conectaba al motor por su nombre público
  (`ssl://<servidor de correo>`); el de la 1.0 entra por la red interna
  (`ssl://mailway-mail`). Roundcube identifica a cada usuario por su
  dirección y por ese servidor (`users.mail_host`). Sin más, cada titular
  vería el webmail vacío: sin contactos, identidades, firmas ni
  preferencias, aunque siguen en la base. El instalador cambia ese servidor
  en la base del webmail con el contenedor antiguo ya retirado y antes de
  levantar el nuevo. El usuario que ya hubiera entrado con la 1.0 conserva
  ese usuario y el instalador lo indica. Si los contenedores ya los trasladó
  el instalador de la 1.0.x, que no hacía este cambio, repetir la instalación
  lo hace con el webmail en marcha (es idempotente y sin cambios no dice
  nada). Si el cambio falla, avisa y la instalación sigue: hazlo a mano
  (abajo).
- **Override de Traefik.** Con la guía 0.x, el bloque de Ajustes → Marca
  blanca se copiaba a `docker-compose.override.yml` en la carpeta de Skyway.
  Con Skyway 0.34 o posterior, ese fichero deja sin efecto el puente de
  Skyway (sección 4.2). El instalador lo reconoce aunque se copiara a mano
  (lleva `/api/traefik/config` o `X-Mailway-Token`), ofrece retirarlo (lo
  conserva como `docker-compose.override.yml.mailway-retirado`) y recrea
  Traefik. Solo confirma el resultado si Traefik corre después con el
  proveedor de Skyway (`api/traefik/mailway`); si no, avisa. Si añadiste
  otros ajustes a ese fichero, recupéralos de la copia. Con Skyway anterior
  a la 0.34, si el panel guarda su propio token de Traefik, no genera el
  fichero: copia el bloque de Ajustes → Rutas de Traefik del panel (sección
  4.3).

**A mano:**

```bash
docker volume ls | grep mailway                         # localiza los volúmenes deploy_*
# En deploy/.env:
#   MAILWAY_MAIL_VOLUME=deploy_mailway-mail-data
#   MAILWAY_WEBMAIL_DB_VOLUME=deploy_mailway-webmail-db
#   MAILWAY_PANEL_VOLUME=deploy_mailway-panel-data      # solo en la instalación autónoma
#   ROUNDCUBE_DES_KEY, MAILWAY_WEBMAIL_TOKEN, MAILWAY_PANEL_INTERNAL_URL… (ver .env.example)
docker rm -f mailway-webmail mailway-certs-dumper mailway-mail   # los volúmenes se conservan
#   (en la instalación autónoma, retira también mailway-panel y usa docker-compose.standalone.yml)
docker network rm mailway-internal                               # se recrea con la subred fija

# Usuarios del webmail: del servidor público al interno, con el webmail parado.
# Sustituye mail.miempresa.com por el nombre de tu servidor de correo. La
# imagen, la del compose (lleva su versión exacta).
IMAGEN_WEBMAIL=$(grep -o 'roundcube/roundcubemail:[^[:space:]]*' deploy/docker-compose.mail.yml)
docker run --rm -v deploy_mailway-webmail-db:/var/roundcube/db --entrypoint php \
  "$IMAGEN_WEBMAIL" -r '
    $db = new PDO("sqlite:/var/roundcube/db/sqlite.db", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $q = $db->prepare("UPDATE OR IGNORE users SET mail_host = ? WHERE lower(mail_host) = ?");
    $q->execute(["mailway-mail", $argv[1]]);
    echo $q->rowCount(), " usuarios trasladados\n";' mail.miempresa.com

docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml up -d
```

Si el motor usaba el certificado del volcador (`certificate.default` con las
rutas de `/opt/stalwart/certs/`), sigue los pasos 2 a 4 de la sección 5.2 y,
antes de recargar los certificados, borra `certificate.default`:

```bash
docker run --rm --network mailway-internal curlimages/curl:8.11.1 -sS -u "admin:$PASS" \
  -X POST http://mailway-mail:8080/api/settings -H 'Content-Type: application/json' \
  -d '[{"type":"clear","prefix":"certificate.default."}]'
```

Con Skyway 0.34 o posterior, retira el override de Traefik de la guía 0.x:

```bash
cd /ruta/a/Skyway
mv docker-compose.override.yml docker-compose.override.yml.mailway-retirado
docker compose up -d traefik
docker inspect -f '{{json .Config.Cmd}}' skyway-traefik | grep -o 'api/traefik/mailway'
```

Después, en el panel, **Ajustes → Servidor de correo → Aplicar ajustes
recomendados** (nombre del servidor, proxy y exención de la red interna), y
añade al servicio del panel en Skyway las variables nuevas de la sección 6.4
(`MAILWAY_WEBMAIL_TOKEN`, `MAILWAY_ENGINE_TRUSTED_NETWORK`,
`MAILWAY_SETUP_TOKEN`…). Estas instalaciones siguen con Stalwart 0.15: para
pasar a la 0.16 y a la 1.x, la sección 8.3.

### 8.3 Cambiar de motor: de Stalwart 0.15 a 0.16 y de 0.16 a 1.x

Las instalaciones nuevas usan Stalwart 1.x. Las anteriores siguen en su serie
hasta que se migran con una orden explícita, `sudo mailway migrar-motor`, que
avanza una serie cada vez: de la 0.15 a la 0.16 y, otro día, de la 0.16 a la
1.x (mejor cuando la 0.16 lleve unos días sin problemas). Las dos migraciones
comprueban todo antes de abrir los puertos del motor nuevo, vuelven solas
atrás si algo falla, nunca modifican los datos del motor anterior y se pueden
deshacer después (`sudo mailway revertir-motor`) hasta que se retira el
anterior (`sudo mailway retirar-motor-anterior`). Una vez confirmadas, el
corte de la sesión SSH no las detiene (siguen hasta el final) y Ctrl+C las
lleva a la vuelta atrás, que ni otro Ctrl+C ni la terminal perdida cortan: el
registro de la orden se sigue escribiendo hasta el final.

#### De la 0.15 a la 0.16

La 0.15 **deja de recibir parches de seguridad el 1 de diciembre de 2026**. La migración convierte los datos
con las herramientas oficiales de Stalwart, lo comprueba todo antes de abrir
los puertos de la 0.16 y, si algo falla, vuelve sola a la 0.15. **El volumen
de la 0.15 nunca se modifica**: es a la vez la copia de seguridad y la vuelta
atrás.

**Antes de empezar**

- Actualiza Mailway (`sudo mailway update -y`) y, junto a Skyway, deja que
  despliegue el panel: la migración necesita su herramienta del motor
  (`server/dist/tools/motor.js`) y lo comprueba.
- El certificado de IMAP y SMTP de la 0.16 es el de Traefik (sección 5.2):
  junto a Skyway, su volumen de certificados (`TRAEFIK_ACME_VOLUME`, que
  detecta el instalador); en la instalación autónoma, el Traefik propio
  (perfil `proxy`). Si la 0.15 usaba su propio ACME con Cloudflare, no hace
  falta nada más: Traefik ya obtiene el certificado de `mail.<dominio>`.
- Espacio libre para una copia de los datos de la 0.15 y algo de margen (lo
  comprueba).
- Un momento tranquilo: el correo se detiene unos minutos. Una copia de
  seguridad previa (sección 13) nunca está de más, aunque la migración no
  toque el volumen de la 0.15.
- Ningún cambio de dominio de un cliente a medias: con uno sin terminar, o
  con buzones que siguen con el usuario del dominio anterior, la migración no
  empieza (el panel dice cuáles). Termina el cambio dando de baja el dominio
  anterior (o cancélalo) y actualiza esos usuarios desde la ficha del buzón.

```bash
sudo mailway migrar-motor        # explica lo que va a pasar y pide confirmación
sudo mailway migrar-motor -y     # sin preguntar (desatendida)
```

Equivale a `sudo bash deploy/instalar.sh --migrar-motor`. Comparte el cerrojo
de `mailway update`: la actualización automática no se cruza con ella. Una
vez confirmada, si la sesión SSH se corta sigue sola (o vuelve atrás) y lo
deja todo en su registro; aun así, mejor lanzarla dentro de `tmux` o
`screen`.

**Qué hace, en orden**

1. **Comprobaciones, sin cambiar nada**: la 0.15 en marcha y sana y su
   contraseña (una sola petición: cada intento fallido cuenta para su
   bloqueo automático), la cola de salida (con más de 50 mensajes no
   empieza: suele ser un problema de entrega que conviene resolver antes;
   `MAILWAY_MIGRACION_COLA_MAX` lo cambia), el panel y su herramienta, que
   no haya un cambio de dominio a medias, lo que la comprobación del paso 7
   exige y no depende del motor (el contenedor del panel sano y que el
   webmail llega a él, junto a Skyway su Traefik con las rutas de Mailway, y
   ninguna identidad del servidor pendiente de adoptar en el panel: si ya
   falla, la migración pararía el correo para acabar volviendo atrás), el
   origen del certificado, el espacio, las imágenes, el script oficial de
   Stalwart (`migrate_v016.py`, fijado a su versión y comprobado con su
   sha256) y sus dependencias, y el certificado que sirve la 0.15.
2. **Panel en mantenimiento** (120 minutos que se prolongan en cada paso
   largo; caduca solo si la orden no termina): mientras dura, ni el panel,
   ni las integraciones, ni el vigilante cambian nada del motor. El panel copia el hash de la contraseña de cada buzón: la 0.16 ya
   no lo devuelve, y el panel lo usa para «Mi buzón» y el webmail.
3. **Volcado y conversión** con el script oficial, con la 0.15 aún en marcha.
4. **Ventana sin correo**: se paran el webmail, el extractor, la pasarela del
   motor (sección 4.4) y la 0.15, y sus
   datos (montados en solo lectura) se copian a dos volúmenes nuevos con la
   fecha (`mailway-stalwart-etc-<fecha>` y `mailway-stalwart-data-<fecha>`).
   Se comprueba que la copia tiene los mismos ficheros y bytes.
5. **La 0.16 en modo recuperación**, solo en la red interna: prepara los
   datos de la 0.15 y `stalwart-cli apply` crea dominios, buzones (con su
   contraseña), alias y firmas DKIM. Tiene que terminar con 0 fallos.
6. **Primer arranque normal, aún sin puertos públicos**: el panel aplica sus
   ajustes (también vuelve a suspender los buzones suspendidos, que el script
   oficial no conserva) y se reinicia el motor si hace falta; el extractor
   pone el certificado; y se comprueba que la 0.16 tiene todos los dominios,
   buzones, alias y firmas DKIM de la 0.15, sus escuchas y su nombre, y que
   sirve en 993, 465 y 587 el mismo certificado válido (si la 0.15 servía
   uno).
7. **El motor definitivo**, con los puertos públicos (`MAILWAY_MOTOR` y los
   volúmenes nuevos quedan en `deploy/.env`), el webmail y el extractor, y la
   comprobación de `--comprobar`. En ella, el DNS público, el PTR y el puerto
   25 de salida solo avisan: no dependen de la versión del motor y volver
   atrás por ellos no arreglaría nada (corrígelos después y repite `sudo
   mailway comprobar`). El motor, el webmail, el panel y Traefik sí cuentan.
8. **Tareas del panel**: renueva en la 0.16 la credencial interna de las
   claves de API y los formularios, marca las contraseñas de aplicación que
   dejan de valer, avisa a la administración y a cada titular afectado y sale
   del mantenimiento.

**Si algo falla** antes de que pase la comprobación del paso 7 (también con
Ctrl+C), vuelve sola a la 0.15 y termina con código 1: `deploy/.env` como
estaba, la 0.15 sobre su volumen de siempre, el webmail y el extractor como
estaban y el panel fuera de mantenimiento. Lo que creó el intento se queda en
sus volúmenes con fecha, para revisarlo (la orden dice cómo borrarlos), y una
migración nueva nunca los reutiliza. Si el fallo llega con la 0.16 ya
abierta (paso 7), el correo recibido desde ese momento queda en el volumen de
la 0.16: lo avisa, con la hora. Si tampoco puede volver del todo (código 2),
dice qué falta; el volumen de la 0.15 está intacto: con
`MAILWAY_MOTOR='stalwart-0.15'` en `deploy/.env`, `sudo bash
deploy/instalar.sh --actualizar` y `sudo mailway comprobar`.

**Cuánto dura.** El correo se detiene del paso 4 al 7. Lo más largo es la
copia de los datos (depende del disco) y la preparación de la 0.16; en un
servidor pequeño, unos minutos. Los servidores remitentes reintentan, así que
el correo que llega mientras tanto no se pierde: llega con retraso. La cola de
salida pasa a la 0.16, que la sigue reintentando.

**Qué notan los usuarios**

- Las contraseñas de los buzones no cambian, ni la configuración de los
  programas de correo (servidores, puertos, autoconfiguración).
- Las **contraseñas de aplicación** de dispositivos y servicios dejan de
  valer: la 0.16 no conserva las de la 0.15. El panel avisa a cada titular
  por correo y en «Mi buzón», donde las crea de nuevo, y a la administración
  con la lista de buzones afectados.
- **Skyway** vuelve a conectar solo los servicios que las usaban.
- Las **claves de API** y los formularios siguen funcionando: el panel
  renueva su credencial interna en el paso 8.
- La web del motor (`https://mail.<dominio>/admin`) ya no se publica: la
  0.16 se administra desde el panel.

**Registro.** `deploy/.migracion-motor/migracion-motor-<fecha>/registro.log`,
sin secretos, y `sin-migrar.txt`: los ajustes de la 0.15 que el script
oficial no migra (los que necesita Mailway los vuelve a aplicar el panel). El
volcado y el plan, que llevan contraseñas cifradas y claves DKIM, se borran al
terminar (`MAILWAY_MIGRACION_CONSERVAR=1` los conserva, con permisos 600).

**Volver a la 0.15 después** (`sudo mailway revertir-motor`, con la migración
terminada): para la 0.16 y arranca la 0.15 sobre su volumen; el panel
reaplica sus ajustes (y dice lo que se creó después y no está en la 0.15) y
renueva las credenciales internas. El correo recibido desde la migración se
queda en el volumen de la 0.16 y no se ve con la 0.15; lo creado o cambiado en
el panel desde entonces no está en la 0.15, y las contraseñas de aplicación de
la 0.16 no valen allí. Los volúmenes de la 0.16 se conservan; para volver a la
0.16, se migra de nuevo (a volúmenes nuevos). Si Bulwark estaba activo, queda
desactivado (con sus datos): necesita la 0.16. Tras migrar de nuevo, `sudo
mailway bulwark on`.

**Retirar la 0.15** (`sudo mailway retirar-motor-anterior`), cuando lleves unos
días sin problemas: borra solo el volumen de la 0.15 (`mailway-mail-data`, o
el de `MAILWAY_MAIL_VOLUME`) y solo si ningún contenedor lo usa. Pide escribir
su nombre (sin terminal: `-y` y `MAILWAY_RETIRAR_VOLUMEN=<nombre>`) y antes
enseña la orden para guardar una copia. Sin él ya no hay vuelta a la 0.15.
Dice también, sin borrarlos, los volúmenes de los intentos que volvieron
atrás.

#### De la 0.16 a la 1.x

Los datos los copia **stalwart-migrate**, la herramienta oficial de Stalwart
(su imagen, con versión exacta, en `deploy/motor/stalwart-1/compose.yml`), de
los volúmenes de la 0.16, que solo lee, a unos nuevos con fecha, en dos
pasadas: la larga con la 0.16 en marcha y la definitiva con ella parada.
**Los volúmenes de la 0.16 nunca se modifican**: son la vuelta atrás
automática. stalwart-migrate se ejecuta en contenedores efímeros sin red ni
capacidades, con el usuario del motor: lee y escribe los almacenes
directamente y nunca recibe la contraseña del motor.

**Antes de empezar**

- La 0.16 tiene que estar en la versión que lee stalwart-migrate, la que
  fija `deploy/motor/stalwart-0.16/compose.yml` (con stalwart-migrate 1.1.0,
  la 0.16.27). Si el servidor tiene otra, la migración no empieza y lo dice:
  `sudo mailway update -y --reaplicar` la pone al día.
- El panel desplegado en la versión actual: la migración pide a su
  herramienta del motor que distinga la 0.16 de la 1.x (las dos tienen la
  misma API) y no empieza si no sabe.
- Lo mismo que de la 0.15 a la 0.16: el certificado de Traefik, espacio para
  una copia de los datos de la 0.16 y margen, un momento tranquilo y ningún
  cambio de dominio a medias.

```bash
sudo mailway migrar-motor        # en un servidor con la 0.16: pasa a la 1.x
sudo mailway migrar-motor -y     # sin preguntar (desatendida)
```

**Qué hace, en orden**

1. **Comprobaciones, sin cambiar nada**: la 0.16 en marcha, sana y en la
   versión que lee stalwart-migrate; su contraseña y su cola de salida en una
   sola petición (con más de 50 mensajes no empieza;
   `MAILWAY_MIGRACION_COLA_MAX` lo cambia); el panel, que ve la 0.16 y no
   tiene un cambio de dominio a medias; lo que la comprobación final exige y
   no depende del motor (como de la 0.15 a la 0.16); el origen del
   certificado, las imágenes, el espacio y el certificado que sirve la 0.16.
2. **Panel en mantenimiento**, como de la 0.15 a la 0.16.
3. **Primera copia, con la 0.16 en marcha**: se anota lo que tiene
   (dominios, buzones, alias y firmas DKIM), se crean los volúmenes nuevos
   (`mailway-stalwart1-etc-<fecha>`, `mailway-stalwart1-data-<fecha>` y el
   estado de stalwart-migrate, `mailway-stalwart-migrate-<fecha>`),
   `stalwart-migrate prepare` revisa los ajustes de la 0.16 con las respuestas
   de Mailway (sin preguntar nada) y la primera pasada copia los datos.
4. **Ventana sin correo**: se paran el webmail, Bulwark, el extractor, la
   pasarela del motor y la 0.16; la pasada definitiva vigila 30 segundos que
   la 0.16 no cambia, copia lo que ha cambiado desde la primera y verifica
   cada cuenta. Si no lo confirma, vuelve atrás.
5. **Primer arranque de la 1.x, aún sin puertos públicos**: el panel aplica
   sus ajustes (también las suspensiones), el extractor pone el certificado y
   se comprueba que la 1.x tiene todo lo anotado en el paso 3, sus escuchas y
   su nombre, y que sirve el mismo certificado válido (si la 0.16 servía uno).
6. **El motor definitivo**, con los puertos públicos (`MAILWAY_MOTOR=stalwart-1`
   y los volúmenes nuevos quedan en `deploy/.env`), el webmail, Bulwark y el
   extractor, y la comprobación de `--comprobar` (el DNS público, el PTR y el
   puerto 25 de salida solo avisan).
7. **El panel** confirma que ve la 1.x y sale del mantenimiento. No hay nada
   que renovar: la API es la misma.

**Las respuestas de Mailway** a las preguntas de `prepare` (el fichero
`answers.toml` de su estado): todas las categorías de datos, también la cola
de salida; la IP del cliente, de `X-Forwarded-For` con un salto (delante del
motor solo están la pasarela o Traefik: la 1.x cuenta los saltos desde la
derecha y el cliente ya no elige su IP); los permisos nuevos de la 1.x para
los roles que tenían los equivalentes; los valores por defecto que
recomienda Stalwart; y lo que propone para el registro de clientes OAuth
(Mailway no usa OAuth con el motor; Bulwark tampoco).

**Si algo falla** antes de que pase la comprobación del paso 6 (también con
Ctrl+C), vuelve sola a la 0.16 y termina con código 1: `deploy/.env` como
estaba, la 0.16 sobre sus volúmenes de siempre, el webmail, Bulwark y el
extractor como estaban, el panel con sus ajustes confirmados en la 0.16 y
fuera de mantenimiento. Los volúmenes del intento se conservan para
revisarlos (la orden dice cómo borrarlos) y una migración nueva nunca los
reutiliza. Si el fallo llega con la 1.x ya abierta (paso 6), lo que tiene,
también el correo recibido desde que abrió, vuelve a la 0.16 con
`stalwart-migrate rollback`, como al volver después (más abajo; tampoco
vuelve su cola de salida): a unos volúmenes nuevos de la 0.16 que se
comprueban sin puertos públicos antes de abrirlos; `deploy/.env` queda como
estaba salvo esos dos volúmenes. Si eso no se puede, la 0.16 vuelve sobre sus
volúmenes de siempre y avisa, con la hora, de que lo recibido desde entonces
está en el volumen de la 1.x. Si tampoco puede volver del todo (código 2),
dice qué falta: con
`MAILWAY_MOTOR='stalwart-0.16'` en `deploy/.env`, `sudo bash
deploy/instalar.sh --actualizar` y `sudo mailway comprobar`.

**Cuánto dura.** La ventana sin correo es la pasada definitiva (30 segundos
de vigilancia y lo que haya cambiado desde la primera) y el primer arranque
de la 1.x: en un servidor pequeño, unos minutos.

**Qué notan los usuarios.** Nada: las contraseñas de los buzones, las
contraseñas de aplicación (stalwart-migrate copia las credenciales), las
claves de API, los formularios y la configuración de los programas de correo
siguen igual, y también Roundcube y Bulwark.

**Registro.** `deploy/.migracion-motor/migracion-motor-<fecha>/` (permisos
700): `registro.log` y la salida completa de cada orden de stalwart-migrate
(`stalwart-migrate-*.log`), que enmascara los secretos en sus informes. De
esas salidas, la orden muestra (y copia en `registro.log`) solo el resumen y,
si falla, las últimas líneas, y antes tapa cualquier valor con aspecto de
secreto (contraseñas, tokens, claves). Su informe de `prepare`
(`prepare-report.txt`) queda en el volumen del estado.

**Los permisos nuevos de los roles.** La 1.x añade a sus roles por defecto los
permisos de sus últimas versiones al arrancar
(`STALWART_UPDATE_ROLE_PERMISSIONS`), y stalwart-migrate ya no sabe devolver a
la 0.16 un motor que lo ha hecho. Por eso, mientras se puede volver,
`deploy/.env` lleva `MAILWAY_STALWART_PERMISOS_ROLES=false` (no lo cambies a
mano) y `retirar-motor-anterior` lo quita y reinicia la 1.x con los permisos
nuevos. Una instalación nueva con la 1.x los tiene desde el principio.

**Volver a la 0.16 después** (`sudo mailway revertir-motor`): `stalwart-migrate
rollback` copia lo que tiene la 1.x, también el correo recibido y lo cambiado
desde la migración, a unos volúmenes nuevos de la 0.16
(`mailway-stalwart-etc-<fecha>` y `mailway-stalwart-data-<fecha>`) con los
ajustes que tenía la 0.16, que guarda el estado de la migración. El correo se
detiene mientras dura. No vuelven la cola de salida de la 1.x ni lo que solo
existe en la 1.x, y los clientes de calendario y contactos vuelven a
descargar sus datos. En orden:

1. **La cola de salida de la 1.x**, que tiene que estar vacía: si tiene
   mensajes, no empieza (espera a que salgan, o
   `MAILWAY_MIGRACION_COLA_MAX=<n>` para volver sin ellos). Con la 1.x
   parada o sin estar sana no se puede mirar, y no empieza salvo que se
   indique `MAILWAY_MIGRACION_COLA_MAX` (con `0`, para volver igualmente).
2. **Lo que tiene la 1.x** (dominios, buzones, alias y firmas DKIM), anotado
   antes de pararla. Sin una 1.x sana, lo que tenía la 0.16 al migrar (si
   sigue su carpeta de trabajo) o, si no, solo sus escuchas y su nombre.
3. **Se paran el webmail, Bulwark, el extractor y la pasarela del motor**, se
   mira la cola otra vez y, solo si sigue vacía, la 1.x. Si mientras tanto ha
   entrado algún mensaje, no la para y vuelve a arrancar lo demás.
4. **`stalwart-migrate rollback`** copia y verifica las cuentas.
5. **La 0.16 devuelta arranca sin puertos públicos** y se comprueba que tiene
   todo lo anotado en el paso 2, sus escuchas y su nombre. Solo entonces
   cambia `deploy/.env` y abre los puertos.

Si algo falla (también si a la 0.16 devuelta le falta algo o no arranca),
vuelve sola a la 1.x sobre sus volúmenes, que solo se han leído, con
`deploy/.env` como estaba. Se conservan los volúmenes de la 1.x y el estado
de su migración, y los de la 0.16 de antes de migrar (la orden dice cómo
borrarlos). Para pasar otra vez a la 1.x, se migra de nuevo.

**Retirar la 0.16** (`sudo mailway retirar-motor-anterior`), cuando lleves
unos días sin problemas: borra los volúmenes de la 0.16 y el estado de
stalwart-migrate, solo si ningún contenedor los usa, quita
`MAILWAY_STALWART_PERMISOS_ROLES` y reinicia la 1.x para que sus roles
reciban los permisos nuevos. Pide escribir el nombre del volumen de datos de
la 0.16 (sin terminal: `-y` y `MAILWAY_RETIRAR_VOLUMEN=<nombre>`). Sin ellos
ya no hay vuelta a la 0.16. Dice también, sin borrarlos, los volúmenes de
los intentos anteriores. Si se corta después de borrarlos, la misma orden lo
termina sin pedir nada (el resumen del instalador lo recuerda).

| Variable | Por defecto | Uso |
|---|---|---|
| `MAILWAY_MIGRACION_COLA_MAX` | `50` (`0` al volver de la 1.x a la 0.16) | Mensajes en la cola de salida a partir de los cuales no empieza. Al volver de la 1.x, indicarla permite además seguir sin una 1.x sana (sin mirar su cola). |
| `MAILWAY_MIGRACION_MINUTOS` | `120` | Duración máxima del mantenimiento del panel (se retira al terminar). |
| `MAILWAY_MIGRACION_DIR` | `deploy/.migracion-motor` | Carpeta de trabajo y registros (permisos 700). |
| `MAILWAY_MIGRACION_CONSERVAR` | — | `1` conserva el volcado y el plan de la migración de la 0.15 para revisarlos. |
| `MAILWAY_RETIRAR_VOLUMEN` | — | Nombre del volumen que se retira (el de la 0.15, o el de datos de la 0.16), para `retirar-motor-anterior -y`. |

---

### 8.4 Cambiar el dominio o la IP de la plataforma

El instalador compara los nombres y la IP con los de la ejecución anterior
(`deploy/.env` o, sin él, el panel que ya despliega Skyway) antes de escribir
nada.

**Otro dominio base u otros nombres** (`MAILWAY_DOMINIO`, `MAILWAY_*_HOST`):
resume lo que cambia y lo que supone, y pide confirmación (por defecto, no);
sin terminal, se detiene salvo que se indique `MAILWAY_CAMBIAR_NOMBRES=1`.

```bash
cd /ruta/a/Mailway
git pull
sudo MAILWAY_DOMINIO=nuevo.com MAILWAY_CAMBIAR_NOMBRES=1 bash deploy/instalar.sh --actualizar
```

Con el cambio confirmado, el instalador:

- escribe los nombres nuevos en `deploy/.env` y en las variables del panel,
  y con Cloudflare crea los registros A que falten;
- fija el nombre nuevo en el motor y le lleva el certificado:
  - **ACME del motor** sin token en esta ejecución: pasa
    `acme.mailway.domains.0` al nombre nuevo con el token que ya guarda el
    motor si el nombre nuevo está en la misma zona de Cloudflare. Si está en
    otra, ese token puede no tener acceso: lo deja como estaba, lo avisa y
    hay que repetir con `CLOUDFLARE_API_TOKEN` (permisos en la zona nueva) o
    emitirlo en Ajustes → Servidor de correo → certificado automático. Con
    `CLOUDFLARE_API_TOKEN`, lo configura entero para la zona nueva. Si el
    motor conserva además `certificate.mailway` en el par del extractor del
    nombre anterior (instalaciones que empezaron con el extractor y
    añadieron después un token de Cloudflare), ese par ya no lo renueva
    nadie: pasa al del nombre nuevo como con el extractor (abajo). Con el
    ACME en otra zona, es además el certificado que el motor presenta para
    el nombre nuevo;
  - **extractor**: arranca con el nombre nuevo, espera a que Traefik tenga su
    certificado y entonces cambia `certificate.mailway` (certificado, clave y
    sujeto) en una sola operación. Hasta entonces el motor conserva el par
    del nombre anterior, que el extractor no retira mientras el motor lo use
    (sección 5.2). Si el DNS aún no apunta aquí, el resumen lo dice y basta
    con repetir `--actualizar` más tarde;
  - **certificado propio**: no lo toca, pero pide comprobar que cubre el
    nombre nuevo;
- hace que el panel adopte los nombres nuevos en Ajustes → Identidad del
  servidor (nombre del servidor, URL del webmail y URL del panel) aunque se
  hubieran cambiado a mano, y le aplica al motor los ajustes recomendados con
  el nombre nuevo, antes del emparejado (`server/dist/tools/identidad.js`).

**Si algo queda a medias.** Lo que el panel aún no ha adoptado se guarda en
`deploy/.env` (`MAILWAY_ADOPCION_PENDIENTE`, con un comentario) desde la
primera escritura, y cada ejecución (también `--emparejar`) lo retoma hasta
lograrlo; después se borra. Así, si la ejecución se interrumpe después de
escribir `deploy/.env` (un error de Skyway o de Cloudflare, Ctrl-C), basta con
repetir `sudo bash deploy/instalar.sh --actualizar`, aunque `deploy/.env` ya
tenga los nombres nuevos. Antes de adoptar, el instalador comprueba que el
panel en marcha arranca ya con los valores nuevos: si el despliegue en
Skyway ha fallado o sigue en curso, el contenedor que corre es el anterior,
con el entorno anterior. En ese caso, y siempre que la adopción quede
pendiente, **no empareja** (el emparejado aplica en el motor los ajustes del
panel y lo devolvería al nombre anterior) y el resumen dice que se repita
`--actualizar` cuando el panel esté desplegado y en marcha. `--comprobar`
también lo señala. Para descartar lo pendiente sin adoptarlo, borra esa línea
de `deploy/.env`.

Lo que el instalador no puede hacer por ti, y recuerda en «Siguientes pasos»:

- cambiar el **MX** (y la autoconfiguración) de los dominios de los clientes
  al nombre nuevo: la ficha de cada dominio muestra los registros o los
  aplica en Cloudflare; hasta entonces figuran como pendientes de DNS;
- volver a configurar los programas de correo que usaban el nombre anterior
  (sus enlaces de configuración ya llevan el nuevo);
- pedir al proveedor el **PTR** de la IP hacia el nombre nuevo.

El webmail sigue respondiendo en el nombre anterior con una redirección
temporal al nuevo (`WEBMAIL_HOSTNAME_ANTERIOR` en `deploy/.env`, sección 8.5)
mientras su registro A apunte a este servidor, salvo que ese nombre pase a ser
el del servidor de correo o el del panel. Junto a Skyway, el panel conserva su
nombre anterior además del nuevo; en la instalación autónoma, el anterior deja
de responder.

**Otra IP** (mudanza, IP nueva del proveedor): si la IP guardada no es la de
este servidor y ninguna de sus interfaces la tiene, con terminal se propone la
detectada y sin terminal el instalador se detiene y dice qué indicar:
`MAILWAY_IP=<nueva>` si el servidor ha cambiado de IP, o `MAILWAY_IP=<guardada>`
si sale a Internet por otra IP y la guardada es la correcta. Con la IP nueva
confirmada, el panel la adopta, y con Cloudflare los A pasan a ella
(preguntando, o sin terminal con `MAILWAY_DNS_REEMPLAZAR=1`); un A que ya
apunta a la IP con la que sale el servidor nunca se devuelve a la anterior
sin confirmación. Revisa el PTR de la IP nueva y el SPF de los dominios que
incluyan la anterior de forma explícita.

**Qué adopta el panel solo.** El panel guarda el último valor que le dio el
instalador de cada campo de la identidad. Al arrancar (el instalador recrea
su contenedor o Skyway lo vuelve a desplegar) y al emparejar, lo que nadie
ha cambiado en Ajustes pasa al valor nuevo. Lo que la administración cambió
a mano se conserva, y la diferencia se dice en la salida del emparejado y en
el registro del panel. Si es el nombre del servidor o la IP, se abre además
el aviso «Ajustes y el instalador no coinciden en …», con los dos valores: si
el correcto es el del instalador, cámbialo en Ajustes → Identidad del
servidor (el aviso se cierra al guardar); si es el de Ajustes, repite el
instalador con ese valor. Las URL del webmail y del panel no abren aviso:
una propia que funcione es legítima y, si el webmail no responde, ya avisa
el vigilante. Un panel anterior a este registro solo adopta valores nuevos
cuando el instalador lo pide tras una confirmación. Hasta entonces, como no
consta si lo guardado vino del instalador o se cambió en el panel, el aviso
lo dice así y solo aparece en la campana del panel, sin enviarse a los
canales de aviso: al cambiar el dominio de un panel de antes de este
registro, se abre en su primer arranque y el instalador lo cierra segundos
después.

### 8.5 Paneles en mailway.nubimio.com y webmail.nubimio.com

Caso concreto de la sección 8.4: el panel y el webmail pasan a un dominio
distinto del del servidor de correo, sin tocar el servidor de correo. En lo
que sigue, `ejemplo.com` es el dominio base actual (el servidor de correo es
`mail.ejemplo.com`, el webmail `webmail.ejemplo.com` y el panel
`panel.ejemplo.com`) y `203.0.113.7` es la IP del servidor: sustitúyelos por
los tuyos (están en `deploy/.env`: `MAIL_HOSTNAME`, `WEBMAIL_HOSTNAME`,
`PANEL_HOSTNAME` y `MAILWAY_PUBLIC_IP`).

**Qué cambia y qué no.**

- Cambian la dirección del panel (y con ella «Mi buzón», los enlaces de
  configuración y el acceso de un solo uso desde el Área de clientes) y la del
  webmail general.
- No cambian el servidor de correo ni su certificado, el MX de los dominios de
  los clientes, la autoconfiguración, el PTR ni los programas de correo ya
  configurados. Tampoco los webmails de marca de los clientes.
- El nombre del servicio del webmail pasa a «Nubimio» (`MAILWAY_MARCA`).

**1. DNS.** En la zona de `nubimio.com`, crea dos registros, sin proxy si la
zona está en Cloudflare:

| Tipo | Nombre | Valor |
|---|---|---|
| A | `mailway.nubimio.com` | `203.0.113.7` |
| A | `webmail.nubimio.com` | `203.0.113.7` |

El instalador no los crea: solo escribe en la zona del dominio base (con
`CLOUDFLARE_API_TOKEN`, avisa de que están fuera de ella). No borres los A de
`panel.ejemplo.com` ni de `webmail.ejemplo.com`: son los que mantienen la
redirección y los enlaces antiguos. Comprueba que ya resuelven:

```bash
dig +short A mailway.nubimio.com
dig +short A webmail.nubimio.com
```

**2. Órdenes, en el servidor y en este orden.**

```bash
cd /ruta/a/Mailway
git pull
sudo MAILWAY_WEBMAIL_HOST=webmail.nubimio.com MAILWAY_PANEL_HOST=mailway.nubimio.com MAILWAY_MARCA=Nubimio MAILWAY_CAMBIAR_NOMBRES=1 bash deploy/instalar.sh --actualizar
sudo bash deploy/instalar.sh --comprobar
```

Sin `MAILWAY_DOMINIO`: el dominio base sigue siendo `ejemplo.com`. Antes de
escribir nada, el instalador resume el cambio («Webmail: webmail.ejemplo.com →
webmail.nubimio.com», «Panel: panel.ejemplo.com → mailway.nubimio.com») sin
ninguna línea de «Servidor de correo». Si aparece, detén la orden: falta o
sobra alguna variable. Después:

- escribe los nombres nuevos en `deploy/.env` y guarda
  `WEBMAIL_HOSTNAME_ANTERIOR='webmail.ejemplo.com'`;
- recrea el webmail, que responde en `webmail.nubimio.com` y redirige
  `webmail.ejemplo.com` a él;
- añade `mailway.nubimio.com` a los dominios del servicio del panel en Skyway
  (conserva `panel.ejemplo.com`) y le pasa las URL nuevas;
- hace que el panel adopte las dos URL nuevas en Ajustes → Identidad del
  servidor y vuelve a emparejar con Skyway.

**3. En el panel**, ya en `https://mailway.nubimio.com`:

- Ajustes → Identidad del servidor → «Nombre del servicio»: `Nubimio`. Es la
  firma de los correos que envía el panel («Ofrecido por Nubimio») y el nombre
  que muestran los gestores de llaves de acceso.
- Opcional: Ajustes → Correo web → «Logotipo del servicio» (PNG, JPEG o WebP),
  el que Bulwark muestra a los clientes sin logotipo propio.

**4. Cómo comprobar que ha ido bien.**

```bash
# El panel nuevo responde con su certificado:
curl -sS https://mailway.nubimio.com/api/health
# El webmail nuevo responde (200):
curl -sSI https://webmail.nubimio.com/ | head -n 1
# El anterior redirige al nuevo con la misma ruta (302 y Location):
curl -sSI 'https://webmail.ejemplo.com/?_task=mail' | grep -iE '^(HTTP|location)'
# El servidor de correo no ha cambiado de certificado:
openssl s_client -connect mail.ejemplo.com:993 -servername mail.ejemplo.com </dev/null 2>/dev/null | openssl x509 -noout -subject
```

La última debe seguir diciendo `CN = mail.ejemplo.com`. En el panel, Ajustes →
Identidad del servidor muestra `https://webmail.nubimio.com` y
`https://mailway.nubimio.com`. El acceso a `https://webmail.nubimio.com`
muestra «Nubimio» y no lleva «Ofrecido por»: el webmail general ya es el de
Nubimio. Los webmails de marca de los clientes lo siguen llevando.

**Qué cambia para los usuarios.**

- **Webmail.** Los marcadores y enlaces a `webmail.ejemplo.com` llevan al
  nuevo, también con la ruta y los parámetros. Las sesiones abiertas no pasan
  de un nombre a otro: hay que volver a acceder una vez.
- **Panel y «Mi buzón».** Junto a Skyway, `panel.ejemplo.com` sigue
  respondiendo (Skyway conserva sus dominios), así que los marcadores y los
  enlaces de configuración ya enviados siguen funcionando. Los que se generen
  a partir de ahora llevan `mailway.nubimio.com`. En la instalación autónoma,
  `panel.ejemplo.com` deja de responder: los enlaces de configuración
  pendientes se reenvían desde el panel.
- **Llaves de acceso.** Cada llave queda ligada al nombre en el que se
  registró. Las de `panel.ejemplo.com` siguen sirviendo allí mientras ese
  nombre lleve al panel, pero en `mailway.nubimio.com` no existen: el gestor
  de contraseñas no las ofrece. Cada persona accede una vez con su contraseña
  en la dirección nueva, añade una llave de acceso nueva y, cuando ya no use
  la anterior, la elimina. Lo mismo vale para la entrada en Roundcube con
  llave, que pasa por «Mi buzón». En la instalación autónoma, las llaves
  anteriores dejan de servir al dejar de responder `panel.ejemplo.com`.
- **Programas de correo.** Nada: siguen con `mail.ejemplo.com`.

**Terminar la transición** (cuando ya nadie use el nombre anterior del
webmail):

```bash
sudo MAILWAY_WEBMAIL_ANTERIOR=0 bash deploy/instalar.sh --actualizar
```

Quita `WEBMAIL_HOSTNAME_ANTERIOR` de `deploy/.env` y la redirección. Después
se puede borrar el A de `webmail.ejemplo.com`. El dominio
`panel.ejemplo.com` del panel se retira en Skyway, en el servicio del panel,
y con él dejan de servir las llaves registradas allí.

**Volver atrás.**

```bash
cd /ruta/a/Mailway
sudo MAILWAY_WEBMAIL_HOST=webmail.ejemplo.com MAILWAY_PANEL_HOST=panel.ejemplo.com MAILWAY_CAMBIAR_NOMBRES=1 bash deploy/instalar.sh --actualizar
```

El panel y el webmail vuelven a sus nombres anteriores y el panel los adopta;
`webmail.nubimio.com` pasa a redirigir a `webmail.ejemplo.com` (retíralo con
`MAILWAY_WEBMAIL_ANTERIOR=0`). Las llaves registradas en
`panel.ejemplo.com` vuelven a servir allí; las de `mailway.nubimio.com`, solo
mientras ese nombre siga en Skyway. Para devolver además el nombre del
servicio, añade `MAILWAY_MARCA=Webmail` (o el que hubiera) a la orden y
cambia «Nombre del servicio» en Ajustes.

## 9. Primer cliente

En el panel (`https://panel.miempresa.com`):

1. **Clientes → Alta de cliente**: nombre y plan, y opcionalmente el usuario con
   el que el cliente entrará en su panel (la contraseña generada se muestra
   una sola vez). Los planes se editan en **Planes**.
2. El cliente (o tú en su nombre) sigue la lista de puesta en marcha:
   - **Dominios → Añadir dominio**. Si lo hace el cliente, el panel le pide
     antes un registro TXT en el DNS del dominio, que demuestra que es suyo
     (no hace falta si su cuenta de Cloudflare contiene la zona). Si una cuenta de Cloudflare conectada
     contiene la zona, la casilla «Configurar el DNS automáticamente en
     Cloudflare» lo deja listo en un paso. Si no, el asistente muestra los
     registros exactos (MX, SPF, DKIM, DMARC, verificación y recomendados)
     con botón de copiar, un fichero de zona para importar y **Comprobar el DNS ahora**.
   - **Propiedad del dominio**: hasta comprobarla no se pueden crear buzones
     ni alias. Si lo ha dado de alta la administración, se comprueba
     automáticamente cuando el MX apunta a este servidor o cuando existe el TXT `_mailway.<dominio>` que indica la ficha del dominio (útil
     para preparar los buzones antes de mover el correo desde otro proveedor).
   - **Buzones → Crear buzón** (o **Alta masiva** para una lista). La
     contraseña se muestra una vez; **Conectar dispositivos** genera el enlace
     de configuración para el titular.
   - **API de envío**: claves para envíos automatizados ([API.md](API.md)).
3. Envía a los titulares la [guía para titulares](GUIA-TITULARES.md) junto con
   su enlace de configuración.

---

## 10. Avisos

El vigilante del panel comprueba cada minuto el motor, el webmail y la cola de
salida (50 mensajes pendientes, o uno retenido más de una hora sin el puerto
25 comprobado como abierto); el DNS de los
dominios cada 10 minutos mientras se espera un cambio (48 horas tras aplicar
el DNS o 7 días tras el alta) y cada hora después; la marca blanca cada 10
minutos; la autoconfiguración y la caducidad de los tokens de gestión cada
hora (avisa 14 días antes de que caduque uno en uso); las listas negras, el
certificado del motor, el puerto 25 de salida (cada hora mientras está
bloqueado) y la IP pública una vez al día; el filtro de correo no deseado del
motor, cada hora (sección 12.2). Cuando algo falla abre una
incidencia en **Avisos** y la envía por los canales configurados, sin repetir
el mismo aviso y con mensaje de recuperación. De un cliente suspendido no se
avisa por su DNS ni por su webmail: puede haberse llevado el dominio a otro
proveedor, y corregirlo le quitaría el correo.

En **Avisos → Canales de aviso** configura al menos uno:

- **Discord**: Ajustes del canal → Integraciones → Webhooks → Copiar URL.
- **Telegram**: crea un bot con [@BotFather](https://t.me/BotFather) e indica
  su token y el ID del chat.
- **Webhook genérico**: recibe un JSON (útil para n8n o un sistema propio).

Pulsa **Enviar aviso de prueba**. Skyway no vigila estos contenedores: el
vigilante de Mailway es lo que cubre el correo. La actualización automática
(sección 8.1) avisa por el mismo camino, desde el servidor, con la
herramienta de terminal del panel:

```bash
docker exec -u node skyway-mailway-panel node server/dist/tools/avisar.js \
  --nivel aviso --clave copias:fallida --titulo "La copia de seguridad ha fallado" \
  --mensaje "Detalle…" --remedio "Qué hacer…"
```

`--nivel` es `info` (solo se envía por los canales y cierra las incidencias
abiertas de su familia, lo que va antes del primer «:» de la clave), `aviso`
o `critico` (abren una incidencia en **Avisos**, que no se repite mientras
siga abierta con la misma clave). Sin canales configurados termina bien y no
muestra nunca sus URL ni sus tokens.

Además, al arrancar el panel, al emparejarlo y al guardar Ajustes → Identidad
del servidor, se compara la identidad con la que fijó el instalador: si el
nombre del servidor o la IP se cambiaron a mano y no coinciden, se abre
«Ajustes y el instalador no coinciden en …», con los dos valores (sección
8.4).

---

## 11. Marca blanca y autoconfiguración

- **Autoconfiguración**: con el DNS de la plataforma de la sección 6.1,
  Thunderbird configura cualquier dominio cuyo MX sea este servidor sin
  registros adicionales. Los nombres `autoconfig.`, `autodiscover.` y
  `mta-sts.` de cada dominio se publican en Traefik solo cuando su DNS ya
  apunta aquí. Estado en **Ajustes → Autoconfiguración**.
- **Marca blanca**: en **Correo web**, el cliente añade
  `webmail.sucliente.com` (debe ser un subdominio de uno de sus dominios de
  correo con la propiedad comprobada), crea el CNAME que se le indica (o pulsa «Configurar
  en Cloudflare») y pulsa **Comprobar**. El dominio pasa por *Pendiente de DNS →
  Emitiendo certificado → En servicio*. Mailway solo publica los dominios cuyo
  DNS ya apunta aquí: publicar uno que no resuelve haría fallar la validación
  de Let's Encrypt y acabaría en un bloqueo temporal por reintentos.
- **Webmail principal**: si un cliente tiene varios dominios de webmail en
  servicio, **Usar como principal** elige el que verán sus usuarios. Sin una
  elección expresa se usa el primero que entró en servicio y, si ninguno lo
  está, la URL general del webmail (**Ajustes → Correo web**). El inicio del cliente, los
  datos de conexión de los buzones, los enlaces de configuración y la
  autoconfiguración usan siempre ese mismo webmail; los servidores IMAP y SMTP
  conservan el nombre del servidor de correo.
- **Comprobación**: un dominio solo cuenta como en servicio cuando responde
  por HTTPS con un certificado válido y un código 2xx o 3xx (un 404 o un 5xx
  indican que la ruta o su destino aún no están bien). **Ajustes → Rutas de
  Traefik** muestra cuándo consultó Traefik las rutas por última vez
  (directamente o a través de Skyway): si nunca lo ha hecho o lleva más de 90
  segundos sin hacerlo, revisa la conexión (sección 4).

Detalle y reglas en [INTEGRACIONES.md](INTEGRACIONES.md).

### 11.1 Bulwark

**Bulwark**, un correo web JMAP con calendario y contactos, y **Roundcube**
son dos opciones equivalentes de los webmail propios de cada cliente, que se
elige cliente a cliente; Roundcube sigue siendo el webmail de la instancia.
Bulwark solo funciona con **Stalwart 0.16 o 1.x** (el navegador habla JMAP
con el motor), y con ellas el instalador lo **activa por defecto** en la
instalación y en la primera actualización si nunca se ha elegido, para que la
administración pueda elegirlo. Los clientes nuevos empiezan con Roundcube,
salvo que Ajustes → Correo web diga Bulwark; los que ya existían no cambian
hasta que la administración los pasa, en su ficha o todos a la vez desde
Ajustes (cómo, en [INTEGRACIONES.md](INTEGRACIONES.md#74-correo-web-roundcube-y-bulwark)).
Con la 0.15 queda desactivado y todos los clientes usan Roundcube.

```bash
sudo mailway bulwark on       # o: sudo bash deploy/instalar.sh --activar-bulwark
sudo mailway bulwark status   # o: --estado-bulwark (no cambia nada)
sudo mailway bulwark off      # o: --desactivar-bulwark
```

- **Activo por defecto**: con la 0.16 o la 1.x y `MAILWAY_BULWARK` sin valor en
  `deploy/.env`, la instalación o la actualización lo activa y deja
  `MAILWAY_BULWARK=1`; con `MAILWAY_BULWARK=0` no lo vuelve a activar
  nunca. Con la 0.15 lo deja sin valor y avisa: se activará en la primera
  actualización tras migrar el motor.
- **`on`** deja `MAILWAY_BULWARK=1` en `deploy/.env` y aplica como
  `--actualizar`. Con la 0.15 se niega sin cambiar nada y remite a `sudo
  mailway migrar-motor` (sección 8.3). La primera vez genera sus dos
  secretos, que se guardan en `deploy/.env` y nunca se muestran:
  `BULWARK_SESSION_SECRET` (64 caracteres hexadecimales; cifra las sesiones
  y los ajustes de los usuarios) y `BULWARK_ADMIN_PASSWORD` (la de su
  administración, que solo usa el panel).
- **Dos contenedores** (perfil `bulwark` de los compose; el instalador lo
  añade a cada orden de Compose solo mientras está activo), sin puertos
  publicados, con la raíz en solo lectura y sin capacidades:

  | Contenedor | Redes | Qué es |
  |---|---|---|
  | `mailway-bulwark` | `mailway-internal` y la de Traefik | Bulwark (Next.js, puerto 3000). El panel llega a su API de administración directamente, sin pasar por la pasarela; comprueba las contraseñas en el 443 interno del motor (`https://MAIL_HOSTNAME`, que en el contenedor apunta a la IP interna), exento del bloqueo automático. |
  | `mailway-bulwark-gw` | la de Traefik | Su pasarela (nginx, puerto 8080): el destino de Traefik para los webmail de los clientes con Bulwark. Bloquea lo que no debe llegar a Internet (su administración, entre otras rutas), limita las comprobaciones de contraseña por IP real y pasa la marca de cada cliente. |

  Volúmenes: `mailway-bulwark-ajustes` (ajustes sincronizados de los
  usuarios), `mailway-bulwark-admin` (marca, política y la administración;
  el panel sube ahí las imágenes de cada cliente) y `mailway-bulwark-estado`.
- **Tres variables del panel**: sin las tres, el panel no ofrece Bulwark.
  Junto a Skyway, el instalador las pone en las variables del servicio del
  panel y lo vuelve a desplegar; en la instalación autónoma llegan por el
  compose:

  | Variable del panel | Valor |
  |---|---|
  | `MAILWAY_BULWARK_URL` | `http://mailway-bulwark:3000` (su API de administración, nunca la pasarela) |
  | `MAILWAY_BULWARK_ADMIN_PASSWORD` | la de `BULWARK_ADMIN_PASSWORD` de `deploy/.env`; solo vive en el entorno del panel |
  | `MAILWAY_BULWARK_BACKEND_URL` | `http://mailway-bulwark-gw:8080` (destino de Traefik) |

  Si el instalador no despliega el panel (Skyway en otro servidor, o sin su
  API), ponlas a mano con esos valores: el resumen lo recuerda.
- **Rutas**: el panel publica los webmail de esos clientes hacia
  `mailway-bulwark-gw:8080` (servicio `mailway-bulwark` de sus rutas), y el
  puente de Skyway lo admite como cualquier destino `mailway-*`. En la
  instalación autónoma hace falta el Traefik del perfil `proxy`.
- **El motor**: el panel aplica en la 0.16 y la 1.x lo que Bulwark necesita con sus
  ajustes recomendados: el CORS (abierto mientras algún cliente usa Bulwark
  o los clientes nuevos vayan a empezar con él; el alta lo abre antes de
  crear el cliente y el vigilante lo reabre si hace falta) y que los bloqueos
  automáticos de direcciones IP caduquen a la hora (el vigilante lo aplica
  también en las instalaciones que ya existían). El certificado del 443
  interno es el de `MAIL_HOSTNAME` que pone el extractor (sección 5.2).
- **`off`** deja `MAILWAY_BULWARK=0` (las actualizaciones lo respetan),
  quita las tres variables del panel (sus clientes, y los nuevos, pasan a
  Roundcube) y retira los dos contenedores. **No borra
  nada**: los volúmenes y los secretos se conservan, y un `on` posterior lo
  recupera todo. El CORS del motor que hubiera abierto el panel sigue
  abierto hasta volver a aplicar los ajustes recomendados; Ajustes lo
  muestra pendiente.
- **Roundcube dentro de Bulwark**: la pasarela sirve también Roundcube en
  `https://webmail.<dominio>/roundcube/`. Los titulares pasan de uno a otro con
  «Usar Roundcube» (en el acceso y en Configuración de Bulwark) y «Usar
  Bulwark» (un enlace discreto en Roundcube). Se ofrece por defecto
  (`MAILWAY_DISENO_ANTERIOR=1`); `sudo mailway bulwark roundcube off`
  (`--retirar-roundcube`) lo retira (`MAILWAY_DISENO_ANTERIOR=0`: `/roundcube/`
  redirige a Bulwark y los enlaces desaparecen) y `sudo mailway bulwark
  roundcube on` (`--ofrecer-roundcube`) lo vuelve a ofrecer.
- **Actualizaciones**: lo activan solo si nunca se ha elegido (sección
  8.1). Volver a la 0.15 (`sudo mailway revertir-motor`) lo desactiva
  (`MAILWAY_BULWARK=0`), con sus datos.
- **Diagnóstico**: `--comprobar` revisa, con Bulwark activo, sus dos
  contenedores, su salud a través de la pasarela, el certificado que ve en el
  443 interno del motor, que el motor escucha ahí;
  `sudo mailway bulwark status`, además, si el panel tiene las tres
  variables (sin mostrarlas). Registros: `docker logs mailway-bulwark` y
  `docker logs mailway-bulwark-gw` (una línea JSON por cada petición
  rechazada, con la IP real).
- **Copias de seguridad**: sus tres volúmenes y `deploy/.env` (sección 13).

Pasarela, marca, política, riesgos conocidos y cómo se actualiza, en
[deploy/bulwark/README.md](../deploy/bulwark/README.md); su modelo de
seguridad, en [SEGURIDAD.md](SEGURIDAD.md#bulwark).

### 11.2 Traslado del correo de otro proveedor

Los titulares pueden traer desde «Mi buzón» el correo de su proveedor
anterior. Está **desactivado de serie** y las actualizaciones no lo activan:

```bash
sudo mailway traslado on       # o: sudo bash deploy/instalar.sh --activar-traslado
sudo mailway traslado status   # o: --estado-traslado (no cambia nada)
sudo mailway traslado off      # o: --desactivar-traslado (con --con-abiertos, cierra los que haya)
```

- **`on`** deja `MAILWAY_TRASLADO=1` en `deploy/.env`, genera el secreto
  `MAILWAY_TRASLADO_TOKEN` (nunca se muestra), se lo da al panel y levanta
  `mailway-traslado` y `mailway-traslado-salida` (perfil `traslado`), sin puertos
  publicados. Aplica como `--actualizar`. Si el instalador no despliega el panel
  (Skyway en otro servidor, o sin su API), pon esa variable a mano en el panel
  con el valor de `deploy/.env`.
- **`off`** quita el secreto de los dos sitios y retira los contenedores. Los
  mensajes ya copiados se quedan. **Con traslados abiertos no hace nada**: dice
  cuántos hay, para esperar a que terminen o avisar a sus titulares (en
  Actividad, «Traslado del correo anterior solicitado»). Con `--con-abiertos` se
  desactiva igualmente y el panel los cierra y elimina sus contraseñas: «Mi
  buzón» deja de enseñar el traslado y el titular ya no podría cancelarlo. Si
  después se vuelve a activar, el secreto es nuevo.
- **Una copia cada vez**, con 1 GB de memoria y un núcleo como máximo. No empieza
  ninguna durante una copia de seguridad externa ni con el motor en
  mantenimiento.
- **Salida a Internet**: el servidor tiene que poder abrir conexiones al puerto
  993 de otros servidores.
- **Diagnóstico**: `--comprobar` revisa los dos contenedores;
  `docker logs mailway-traslado` muestra el inicio, el resultado y las cifras
  de cada copia, sin datos del titular.

Cómo funciona, en [deploy/traslado/README.md](../deploy/traslado/README.md); su
modelo de seguridad, en [SEGURIDAD.md](SEGURIDAD.md), sección 12 ter.

---

## 12. Entregabilidad

En **Entregabilidad** el panel comprueba PTR, registro A y listas negras
(Spamhaus, SpamCop, Barracuda) y ordena las tareas pendientes. Antes de enviar
en volumen:

- **Calienta la IP**: si es nueva, empieza con decenas de envíos al día y
  aumenta de forma gradual durante 2–4 semanas.
- **DMARC en `p=quarantine` o `p=reject`** cuando SPF y DKIM lleven unos días
  correctos.
- Prueba con [mail-tester.com](https://www.mail-tester.com) desde un buzón y
  desde la API; el objetivo es 10/10.
- Si Spamhaus aparece como «no concluyente», consulta manualmente en
  [check.spamhaus.org](https://check.spamhaus.org): rechaza las consultas
  hechas a través de resolutores públicos.

### 12.1 Lista de salida a producción

Que los contenedores respondan no significa que el servicio de correo esté
listo. Antes de aceptar clientes reales, deja comprobados **todos** estos
puntos y anota la fecha de la prueba:

- [ ] El panel solo se publica por HTTPS y `/api/health` devuelve `ok: true`.
- [ ] El volumen `/data` del panel es persistente y una copia de prueba se ha
  restaurado en otro directorio. Se copian juntos `mailway.db`,
  `trafico.db` (datos de tráfico, 12 meses por ley), sus ficheros WAL/SHM si
  existen, y `.secret`.
- [ ] Los puertos 25 (de entrada **y de salida**), 465, 587 y 993 son
  accesibles desde fuera; el 8080 del motor no se publica en el host.
- [ ] El PTR devuelve `MAIL_HOSTNAME` y el registro A de ese nombre vuelve a
  la misma IP (FCrDNS).
- [ ] `openssl s_client` confirma un certificado público vigente en 465 y 993
  (sección 5.3); el autofirmado no se usa fuera de la red interna.
- [ ] `sudo bash deploy/instalar.sh --comprobar` termina sin incidencias y
  `--probar-acceso` abre la bandeja de entrada de un buzón de prueba desde el
  webmail (sección 13.1).
- [ ] Un dominio piloto muestra MX, SPF, DKIM y DMARC verificados en Mailway.
- [ ] Se han probado la recepción, el envío SMTP autenticado y `POST /v1/send`
  en ambos sentidos con Gmail u Outlook; no basta con probar dentro del
  dominio.
- [ ] Hay al menos un canal de avisos configurado y el aviso de prueba llega
  (sección 10).
- [ ] Las copias externas están activas (`sudo skyway copias estado`; sin
  Skyway, la copia a mano de la sección 13.4) y se ha ensayado una
  restauración de los volúmenes del motor y del panel, por ejemplo con
  `restaurar.sh` en un servidor de pruebas: una copia que nunca se ha
  restaurado no se considera verificada.
- [ ] Se han acordado el calentamiento de la IP y límites bajos para el primer
  cliente; no se inicia un envío masivo desde una IP nueva.

**Criterio de decisión:** el software puede desplegarse cuando pasan la
compilación, las pruebas y esta lista. La disponibilidad, la reputación, el
PTR, el cortafuegos, el TLS y la restauración dependen del servidor final y no
se pueden validar desde el repositorio. Mientras quede una casilla sin
comprobar, trata la instalación como preproducción.

### 12.2 Correo no deseado

El correo que llega lo filtra el propio motor con el filtro de Stalwart, que
el panel completa y mantiene solo en las dos series (0.15 y 0.16), también en
las instalaciones que ya existían: basta con `sudo mailway update -y`. El
vigilante lo comprueba y lo aplica cada hora (el primero, al minuto de
arrancar el panel) y deja lo que falle en **Avisos**.

- **Reglas de Stalwart.** Con Stalwart 0.15 se fija la versión 2.0.5 de sus
  reglas, la última que admite esa serie: la dirección que trae de serie
  (`releases/latest`) ya no tiene el fichero de la 0.15, y sin esto el motor
  no tenía ninguna regla y dejaba pasar todo. Con la 0.16 y la 1.x el panel le pide
  la actualización una vez por semana. El motor las descarga de `github.com`
  por HTTPS: si no puede, el resto se aplica igual y el aviso lo dice.
- **Reglas de Mailway.** Suplantación de bancos y marcas: el nombre visible
  dice ser CaixaBank, BBVA, Santander, Correos, Hacienda, PayPal… y el
  dominio del remitente no es el suyo (6 puntos, basta para ir a correo no
  deseado). Frases de phishing en español («Confirma tus datos», «tu cuenta
  ha sido bloqueada», «en un plazo de 24 horas»…) sin DMARC válido (2
  puntos, que se suman a lo demás). El phishing de ejemplo «CaixaBank
  <lauren@web.sendat.com>» pasa de 4,1 a 11,1 puntos.
- **Venta no pedida y estafas** (en español y en inglés, desde #315). Las
  reglas de Stalwart no puntúan lo que dice un mensaje: una oferta de
  posicionamiento enviada desde Gmail llegaba con 0 puntos. Se apartan las
  ofertas de SEO, enlaces, webs, aplicaciones, seguidores o reseñas de quien
  escribe en frío (6,5 puntos), la venta de listas de correos (6,5) y las
  estafas conocidas: préstamos, herencias, loterías, chantajes, dinero fácil,
  la contraseña que caduca y se puede conservar, y el registro de dominios
  chino (7). Cada estafa exige algo que no dice quien escribe de verdad: la
  herencia que lleva un despacho, la financiación de un proveedor o el aviso
  de la informática de una empresa no puntúan. Una oferta sin
  más señales solo suma 2 y sigue llegando. Nunca cuentan en una respuesta a
  un correo propio, en un reenvío ni si habla quien compra o cuenta lo que ha
  recibido (`HABLA_QUIEN_COMPRA`): «quiero salir en Google» no puntúa. Los mensajes de prueba están en
  `server/test/fixtures/spam/muestras.ts`; antes de cambiar una frase, añade
  el caso allí. Ningún mensaje bueno puede apartarse.
- **Listas de bloqueo.** Spamhaus, URIBL y SURBL no responden a los
  resolutores públicos (Google, Cloudflare, Quad9): el motor les pregunta
  a través de su propio resolutor, `mailway-dns` (abajo). Las listas que
  daban por listada cualquier respuesta (Spam Eating Monkey, SpamCop,
  Barracuda y blocklist.de; en 0.15, también SURBL y URIBL) se sustituyen
  por versiones que solo cuentan el código de listado: una respuesta de
  bloqueo nunca suma puntos.
- **Dónde acaba.** Con 5 puntos o más, en la carpeta «Junk Mail» de cada
  buzón, con las cabeceras `X-Spam-Status` y `X-Spam-Score`.
- **Aprendizaje.** El clasificador de cada buzón aprende de lo que su
  titular mueve a «Junk Mail» (correo no deseado) o saca de ella (correo
  bueno), desde cualquier programa de correo y desde el webmail con
  «Marcar como spam» y «No es spam».
- **Informes automáticos.** Los informes de DMARC y de TLS que otros
  servidores (Google, Microsoft…) envían cada día a `postmaster@` de un
  dominio se quedan en el servidor de correo y no llegan a ningún buzón. Un
  mensaje normal a `postmaster@` sigue llegando a quien eligió el cliente.
  Hace falta Stalwart 0.16 o 1.x: con 0.15 se siguen entregando hasta migrar
  el motor (`sudo mailway migrar-motor`) o hasta quitar `rua=` del DMARC del
  dominio.
- **Estado.** En **Ajustes → Servidor de correo → Correo no deseado**:
  filtro activo y umbral, reglas de Stalwart, reglas de Mailway, listas de
  bloqueo, remitente propio, borrado de Spam a los 30 días e informes
  automáticos. «Aplicar y actualizar reglas» lo aplica en el momento.
- **Ajustes propios.** Mailway solo reescribe lo suyo (las reglas y listas
  que empiezan por `MAILWAY_`, las listas de serie que sustituye y, en 0.15,
  la dirección de las reglas). El umbral y el resto de reglas del motor se
  pueden cambiar en su administración y se conservan.

**Resolutor DNS del motor (`mailway-dns`).** Unbound recursivo
(`deploy/dns/unbound.conf`) en la red interna, sin puertos publicados, sin
privilegios y con la raíz en solo lectura. El motor le pregunta primero y,
si no responde o falla, a dos resolutores de respaldo: el correo se sigue
entregando aunque `mailway-dns` se caiga (cada consulta tarda entonces unos 4
s más). El instalador pone como respaldo los resolutores del servidor y, si
no encuentra ninguno, `1.1.1.1` y `8.8.8.8`. Se guardan en `deploy/.env`:

| Variable | Por defecto |
|---|---|
| `MAILWAY_DNS_INTERNAL_IP` | La `.53` de la red del motor (`10.203.53.53`) |
| `MAILWAY_DNS_RESPALDO` | El primer resolutor del servidor, o `1.1.1.1` |
| `MAILWAY_DNS_RESPALDO_2` | El segundo, o `8.8.8.8` |

Necesita salir a Internet por el puerto 53 (UDP y TCP). `sudo mailway
comprobar` revisa que el motor lo usa y pregunta a Spamhaus por su dirección
de prueba:

- «Spamhaus responde a este servidor»: las listas funcionan.
- «Spamhaus no atiende las consultas de este servidor (respuesta
  127.255.255.x)»: la IP de salida es compartida o supera el uso gratuito de
  Spamhaus. No es una incidencia de la instalación: el filtro sigue con las
  demás listas y reglas. Mailway aún no integra la clave gratuita de
  Spamhaus DQS, que lo resolvería.
- «El resolutor DNS no obtiene respuesta de Spamhaus»: el servidor no sale
  por el puerto 53; mientras, el motor usa los resolutores de respaldo.

---

## 13. Operación y copias de seguridad

- **Copias de seguridad**: junto a Skyway, `sudo skyway copias` copia todo
  el servidor, también el correo, cifrado y fuera de él, y lo restaura todo o
  por partes (sección 13.4). Sin Skyway, la misma sección explica la copia a
  mano.
- **Datos que respaldar** (para la copia a mano, sin Skyway):
  - volumen `/data` del panel (SQLite y clave maestra; en Skyway, el volumen
    del servicio, que se puede programar desde Skyway);
  - los volúmenes del motor, con todo el correo y su configuración: con
    Stalwart 1.x, `mailway-stalwart1-etc` y `mailway-stalwart1-data` (en una
    instalación migrada, los de `MAILWAY_STALWART1_ETC_VOLUME` y
    `MAILWAY_STALWART1_DATA_VOLUME` de `deploy/.env`); con la 0.16,
    `mailway-stalwart-etc` y `mailway-stalwart-data` (o los de
    `MAILWAY_STALWART_ETC_VOLUME` y `MAILWAY_STALWART_DATA_VOLUME`); con la 0.15,
    `mailway-mail-data` (o el de `MAILWAY_MAIL_VOLUME`, en una instalación
    que viene de la 0.x);
  - volumen `mailway-webmail-db` (ajustes de los usuarios del webmail);
  - con Bulwark (sección 11.1), sus volúmenes `mailway-bulwark-ajustes`,
    `mailway-bulwark-admin` y `mailway-bulwark-estado` (los ajustes de los
    usuarios solo se leen con el `BULWARK_SESSION_SECRET` de `deploy/.env`);
  - `deploy/.env` (secretos; guárdalo cifrado).
  ```bash
  # Se detiene el motor unos segundos: copiar su base de datos en marcha
  # puede dejarla incoherente. Stalwart 0.16 (con los nombres de deploy/.env
  # si la instalación se migró; con la 1.x, mailway-stalwart1-etc y
  # mailway-stalwart1-data):
  docker stop mailway-mail
  docker run --rm -v mailway-stalwart-etc:/origen/etc:ro -v mailway-stalwart-data:/origen/datos:ro \
    -v /root/copias:/destino alpine tar czf /destino/mailway-correo-$(date +%F).tar.gz -C /origen .
  docker start mailway-mail
  # Stalwart 0.15: -v mailway-mail-data:/origen:ro en lugar de los dos volúmenes.

  # Bulwark (se detiene unos segundos):
  docker stop mailway-bulwark
  docker run --rm -v mailway-bulwark-ajustes:/origen/ajustes:ro -v mailway-bulwark-admin:/origen/admin:ro \
    -v mailway-bulwark-estado:/origen/estado:ro -v /root/copias:/destino \
    alpine tar czf /destino/mailway-bulwark-$(date +%F).tar.gz -C /origen .
  docker start mailway-bulwark
  ```
  El resumen del instalador muestra la orden exacta para cada servidor.
- **Registros del motor**: `docker logs -f mailway-mail` (con la 0.16 y la 1.x, todo
  su registro de eventos; con la 0.15, además, `docker exec mailway-mail ls
  /opt/stalwart/logs`).
- **Cola de salida**: visible en **Resumen → Tu servicio** (panel de administración).
- **Acceso de la administración sin Skyway**: quien ya accede con su cuenta
  Nubimio no usa la contraseña de este panel. Si Skyway no responde, o para
  crear un token de gestión o cambiar la conexión con el motor:
  ```bash
  sudo mailway acceso correo@ejemplo.com
  ```
  Muestra un enlace de un solo uso (10 minutos) que abre una sesión de 2 horas.
- **Contraseña de administración del panel olvidada** (solo si aún no accedes
  con la cuenta Nubimio; si no, se recupera en Skyway): en el contenedor del
  panel (con Skyway, `skyway-<proyecto>-<servicio>`; en la instalación
  autónoma, `mailway-panel`), sin escribir la contraseña en la orden:
  ```bash
  # Genera una contraseña aleatoria y la muestra una sola vez:
  docker exec -u node skyway-mailway-panel node server/dist/tools/reset-password.js correo@ejemplo.com
  # O, para elegirla, por la entrada estándar («read -rs» no la muestra ni la guarda en el historial):
  read -rs -p 'Contraseña nueva: ' CLAVE; echo
  printf '%s\n' "$CLAVE" | docker exec -i -u node skyway-mailway-panel \
    node server/dist/tools/reset-password.js correo@ejemplo.com -
  unset CLAVE
  ```
  La contraseña debe tener entre 10 y 200 caracteres; se cierran las sesiones
  de ese usuario, se quita el bloqueo por intentos fallidos del inicio de
  sesión (se entra en el acto) y la Actividad lo anota como «Sistema». Si el
  correo no existe, la orden dice cuáles son los de administración. Para
  encontrar el contenedor del panel:
  `docker ps --filter label=skyway.service=<id del servicio> --format '{{.Names}}'`. Escrita como
  argumento también se admite, con un aviso: quedaría en el historial del
  shell y, mientras se ejecuta, a la vista de cualquier usuario del servidor
  con `ps`.

### 13.1 Diagnóstico y prueba de acceso

```bash
sudo bash deploy/instalar.sh --comprobar       # no cambia nada
sudo bash deploy/instalar.sh --probar-acceso   # un inicio de sesión real
```

**`--comprobar`** revisa, con los datos de `deploy/.env` y sin preguntar nada:

- que `mailway-mail`, su pasarela (`mailway-mail-gw`), su resolutor DNS
  (`mailway-dns`), `mailway-webmail` y el panel (`mailway-panel` en la
  instalación autónoma; junto a Skyway, el contenedor que nombra
  `MAILWAY_PANEL_INTERNAL_URL`) están en marcha y sanos;
- en el motor: el nombre del servidor, la exención de la red interna y qué
  certificado usa (ACME propio, el de Traefik con el extractor o uno a mano).
  Con Stalwart 0.16 y 1.x, además, que toma la IP real de `X-Forwarded-For`
  (en la 1.x, de su último salto), que
  el 587 con STARTTLS está configurado **y escucha**, y su certificado por
  defecto; con la 0.15, recuerda su fin de soporte. Hace **una sola**
  petición autenticada a su API: si la contraseña de `deploy/.env` no es la
  vigente, lo dice y no reintenta;
- que el motor pregunta primero a `mailway-dns` y si Spamhaus le responde
  (que no responda solo avisa; sección 12.2);
- el certificado que sirve el motor en 993 y 465, verificado como lo haría
  un programa de correo (cadena de confianza, nombre y vigencia). Se
  comprueba desde el webmail, por la red interna y con el nombre público;
- la conexión IMAP y SMTP del webmail con el motor, con la configuración
  efectiva de Roundcube (`imap_conn_options` y `smtp_conn_options` de
  `deploy/roundcube/mailway.php`) y sin credenciales;
- que el webmail llega al panel por la dirección interna con la que cambia
  las contraseñas (`/api/health`), y la versión del panel;
- el estado del extractor del certificado, si está en marcha;
- con Bulwark activo (sección 11.1): sus dos contenedores, sus secretos, su
  salud a través de su pasarela, que el motor sirve HTTPS en su 443 interno
  con el certificado de `MAIL_HOSTNAME` (verificado desde Bulwark);
- con Stalwart 0.16 o 1.x, si los bloqueos automáticos de direcciones IP del
  motor caducan (solo como aviso: lo corrige el panel);
- si queda pendiente que el panel adopte los nombres o la IP nuevos de un
  cambio confirmado (`MAILWAY_ADOPCION_PENDIENTE` en `deploy/.env`, sección
  8.4);
- junto a Skyway, que su Traefik lee las rutas de Mailway (webmail de marca
  blanca y autoconfiguración de los dominios de los clientes);
- desde Internet: que `mail.`, `webmail.` y `panel.` resuelven a la IP de
  `deploy/.env` en los resolutores públicos, el DNS inverso (PTR) de esa IP
  y el puerto 25 de salida. Lo que no se puede consultar (resolutores
  filtrados) se indica, pero no cuenta como incidencia.

Termina con código 0 si todo es correcto y 1 si algo falla. No cubre los
puertos de entrada vistos desde Internet, las listas negras ni la entrega a
otros servidores: eso sigue en la lista de la sección 12.1 y en
Entregabilidad. `MAILWAY_COMPROBAR_SOLO_MOTOR=1` lo limita al motor, el
webmail y el extractor (lo usa la prueba de la pila de la CI, sin panel ni
DNS público).

**`--probar-acceso`** pide la dirección y la contraseña de un buzón (la
contraseña no se muestra, no se guarda y no aparece en la lista de procesos)
e inicia sesión desde el webmail con la biblioteca IMAP de Roundcube; después
abre la bandeja de entrada. Hace **un único intento** por ejecución: cada
contraseña incorrecta cuenta para el bloqueo automático del motor. Sin
terminal (por ejemplo, en un script), lee la dirección y la contraseña de dos
líneas de la entrada estándar.

Las dos opciones usan `deploy/roundcube/diagnostico/comprobar.php`, que los
compose montan en el webmail en `/opt/mailway` (fuera de la raíz web) y que
solo funciona por línea de órdenes.

### 13.2 Cambio de IP del servidor

Tras una mudanza o si el proveedor cambia la IP, Ajustes conserva la IP
anterior hasta que alguien la corrige (lo guardado en el panel manda sobre el
entorno). Mientras tanto:

- El webmail de marca blanca de los clientes **sigue en servicio** si su
  dominio es un CNAME al servidor de correo o un A ya movido a la IP nueva:
  la comprobación acepta las IP que tiene en ese momento el nombre del
  servidor de correo, no solo la de Ajustes.
- El vigilante compara a diario la IP de salida con la de Ajustes y, si el
  nombre del servidor de correo ya no apunta a la guardada, abre el aviso «La
  IP pública del servidor ha cambiado». Un servidor con varias IP cuyo nombre
  sigue en la guardada no recibe el aviso.
- En **Ajustes → Identidad del servidor**, con la misma regla, «Usar esta IP»
  propone la IP detectada; guarda los cambios para aplicarla (el aviso se
  cierra al guardar). Hasta entonces, Entregabilidad comprueba el PTR y las
  listas negras de la IP anterior y «DNS de la plataforma» propone registros A
  hacia ella.

Recuerda también el PTR de la IP nueva (panel del proveedor) y el SPF de los
dominios que incluyan la IP de forma explícita.

### 13.3 Cambio del nombre del servidor de correo

El nombre del servidor (`mail.<dominio>`) no hace falta cambiarlo al cambiar
de marca: los titulares no lo ven más allá de sus datos de conexión. Si se
cambia, al guardarlo en **Ajustes → Identidad del servidor** el panel muestra
antes lo que arrastra:

- los datos de conexión de los titulares (portal, perfiles, enlaces de
  configuración) cambian al momento;
- al aplicarlo en el motor («Aplicar ajustes recomendados», que también pide
  confirmación), **todos los dominios** pasan a exigir el MX hacia el nombre
  nuevo y figuran como pendientes de DNS hasta cambiarlo;
- el nombre nuevo necesita su registro A, el PTR de la IP y un certificado
  que lo cubra;
- las rutas de Traefik, el certificado del extractor y `MAIL_HOSTNAME` de
  `deploy/.env` solo los actualiza el instalador:
  `sudo MAILWAY_MAIL_HOST=<nombre> bash deploy/instalar.sh --actualizar`
  (con `MAILWAY_DOMINIO=<dominio>` delante si el nombre nuevo cuelga de otro
  dominio base que el `MAIL_HOSTNAME` actual, lo que traslada también el
  webmail y el panel).

### 13.4 Copias de seguridad

Junto a Skyway, las copias de Mailway las hace Skyway con las suyas: `sudo
skyway copias` copia todo el servidor (Skyway, sus proyectos y Mailway) en un
almacenamiento S3 externo (Backblaze B2 u otro compatible), cada noche y
cifrado (sin su contraseña nadie puede leerlo), y lo restaura todo o por partes,
eligiendo la fecha, aunque Skyway o Mailway no funcionen. Qué hay que copiar
de Mailway lo declara Mailway en `deploy/copias.sh`: cuando una versión nueva
añade un volumen, entra en las copias sin hacer nada (la CI de Mailway no
deja publicar un volumen sin su regla).

```bash
sudo skyway copias configurar               # S3 y contraseña de las copias; comprueba el bucket
sudo skyway copias activar                  # copia diaria
sudo skyway copias estado                   # última copia, la próxima y sus avisos
sudo skyway copias copia --alcance correo   # una copia del correo ahora
sudo mailway copias estado                  # lo mismo desde «mailway»: pasa a «skyway copias»
```

Guarda la contraseña de las copias y los datos de recuperación (`sudo skyway
copias datos-recuperacion`) fuera del servidor: sin ellos, una copia cifrada
no se puede leer.

**Qué se copia de Mailway.** `sudo bash deploy/copias.sh inventario` lo
muestra (una línea JSON, sin secretos):

| Qué | Volumen o fichero | Cómo se copia |
|---|---|---|
| Correo, cuentas y ajustes del motor (también las claves DKIM) | Stalwart 1.x: `mailway-stalwart1-data` y `mailway-stalwart1-etc` (en una instalación migrada, los de `MAILWAY_STALWART1_*_VOLUME` de `deploy/.env`); 0.16: `mailway-stalwart-data` y `mailway-stalwart-etc` (o los de `MAILWAY_STALWART_*_VOLUME`); 0.15: `mailway-mail-data` (o el de `MAILWAY_MAIL_VOLUME`) | con el motor parado unos segundos |
| La vuelta atrás de una migración del motor | los volúmenes de la serie anterior que se conservan al migrar (la 0.15 al pasar a la 0.16; la 0.16 y el estado de stalwart-migrate, `MAILWAY_MIGRACION_ESTADO_VOLUME`, al pasar a la 1.x), hasta `mailway retirar-motor-anterior`, y los de la 0.16 o la 1.x de un intento que volvió atrás o de una serie que se dejó al volver atrás. Los estados de stalwart-migrate que ya no se usan no se copian: no guardan correo | en caliente: no los usa ningún motor |
| Webmail: contactos, identidades, firmas y preferencias | `mailway-webmail-db` (SQLite de Roundcube) | con el webmail en pausa |
| Bulwark (sección 11.1), también desactivado | `mailway-bulwark-ajustes`, `mailway-bulwark-admin` y `mailway-bulwark-estado` | con Bulwark en pausa (desactivado, en caliente) |
| Panel (instalación autónoma) | `mailway-panel-data` (o el de `MAILWAY_PANEL_VOLUME`) | con el panel en pausa |
| Certificados del Traefik propio (instalación autónoma) | `mailway-letsencrypt` | con Traefik en pausa |
| Configuración y código | `deploy/.env` (con los secretos) y la copia de git de Mailway | — |

No se copian `mailway-mail-certs` (lo rehace el extractor desde el acme.json
de Traefik) ni, junto a Skyway, el volumen de certificados de su Traefik, que
Skyway copia como suyo. Junto a Skyway, el panel de Mailway es un servicio de
Skyway: Skyway reconoce su contenedor (`panel.contenedor` del inventario) y
copia sus datos (`/data`, con su base de datos y su clave maestra) con el
correo, en pausa, y también en las copias de solo el correo.

**El motor se detiene unos segundos y no se pierde correo.** Cada volumen se
copia dos veces seguidas: la primera en caliente y la segunda, que solo lee
lo que ha cambiado desde la primera, con sus contenedores en pausa (`docker
pause`: las bases SQLite quedan quietas) o, en el caso del motor, parados: su
base de datos (RocksDB) solo se copia íntegra con ella cerrada. Como la
segunda pasada es corta, el motor solo está parado unos segundos, y en ese
tiempo no se pierde correo: los servidores que envían reintentan la entrega
durante horas o días cuando el puerto 25 no responde (el mensaje llega unos
minutos más tarde), el motor guarda su cola de salida en su base de datos y
la retoma al arrancar, y los programas de correo y el webmail vuelven a
conectar solos (un envío que coincida con la parada da un error y se repite).

**Copia previa a las actualizaciones.** Con las copias configuradas, `mailway
update` y la actualización automática copian el correo justo antes de
aplicar una versión nueva (motivo `antes-de-actualizar`; sección 8.1). Si esa
copia falla, la automática lo avisa en el panel y aplica la versión
igualmente, para no frenar los parches de seguridad; a mano se pregunta si
seguir.

**Restaurar solo el correo**, en el mismo servidor:

```bash
sudo skyway copias lista                                # copias disponibles
sudo skyway copias restaurar correo --fecha 2026-10-12  # o --ejecucion <id>
```

Detiene la pila de correo (`deploy/copias.sh parar`), devuelve sus volúmenes
y `deploy/.env` a los de la copia y la vuelve a levantar. Con una copia de
antes de un cambio de motor (o de sus volúmenes), los contenedores ya no
corresponden a ese `deploy/.env`: `deploy/copias.sh arrancar` no arranca un
motor sobre otros datos (termina con 3) y la configuración se aplica con
`sudo bash deploy/copias.sh reaplicar` (Skyway lo hace solo al restaurar).
Junto a Skyway, los datos del panel vuelven con el correo, del mismo momento:
el panel (los clientes, dominios y buzones que conoce) y el motor quedan
coherentes. Mientras la copia tiene el motor parado, el panel pasa unos
segundos a modo mantenimiento (`deploy/copias.sh mantenimiento on|off`) para
que su vigilante no avise de una caída.

**Correo eliminado.** La copia puede además quitar de los ficheros los buzones ya
eliminados, en tres pasos: `deploy/copias.sh almacen preparar` antes de copiar,
`almacen rehacer` con el motor parado y sus volúmenes ya copiados, y `almacen
terminar` con el motor otra vez en marcha. Sin nada eliminado no hacen nada. El
espacio libre necesario es el triple de lo que ocupa el correo. Qué se borra y cómo
se comprueba, y cuándo hace falta `almacen volver`: [SEGURIDAD.md](SEGURIDAD.md), «Borrado real».

**Restaurar en otro servidor** (el anterior no arranca, una mudanza): en un
servidor nuevo, sin nada instalado, con `restaurar.sh` (está en cada kit y en
`scripts/copias/` del repositorio de Skyway):

```bash
sudo bash restaurar.sh                  # pide los datos de recuperación y la copia
sudo bash restaurar.sh --kit kit.zip    # o desde un kit descargado
```

Restaura Skyway, sus proyectos y Mailway (su código, `deploy/.env` y sus
volúmenes) y aplica la configuración de Mailway con `deploy/copias.sh
reaplicar --ip <IP nueva>`, que es `instalar.sh --actualizar` con la IP del
servidor nuevo (el panel la adopta). Después:

- **El nombre del servidor de correo no cambia**: `MAIL_HOSTNAME` (p. ej.
  `mail.miempresa.com`) tiene que seguir siendo el mismo, porque a él apuntan
  los MX de los dominios de todos los clientes y los programas de correo
  configurados. Lo que cambia es su registro A, que pasa a la IP nueva, igual
  que los de `webmail.` y `panel.` (con Cloudflare, Skyway puede pasar en
  bloque a la IP nueva los registros A que apuntaban a la anterior).
- **El PTR (DNS inverso) de la IP nueva** debe devolver `MAIL_HOSTNAME`: se
  pide en el panel del proveedor del servidor (sección 12.1). Revisa también
  el SPF de los dominios que incluyan la IP anterior de forma explícita y
  calienta la IP nueva si no tiene historial (sección 12).
- **Las claves DKIM viajan en el volumen del motor**: las firmas de los
  dominios son las mismas y sus registros DNS no cambian.

**El kit.** `sudo skyway copias kit correo [--fecha AAAA-MM-DD]` (o `kit
todo`) prepara un ZIP para guardar fuera del servidor (también se pide y se
descarga desde el panel de Skyway): lleva la copia cifrada, `restaurar.sh` y
lo necesario para descodificarla en un ordenador (`descodificar.sh` en Linux
y macOS, `descodificar.bat` en Windows) con la contraseña de las copias.
Descodificado, deja cada volumen legible en
`descodificado/volumenes/<volumen>/`: la base del webmail es un fichero
SQLite que se abre con cualquier visor; los datos del motor son su base de
datos (RocksDB), no mensajes sueltos: para consultar ese correo hay que
restaurarlo en un motor, por ejemplo con `restaurar.sh --kit` en un servidor
de pruebas.

**Sin Skyway** (instalación autónoma) no hay `skyway copias`: copia a mano los
volúmenes del inventario, con la pila parada unos segundos para que todo
quede coherente, y `deploy/.env` (guárdalo cifrado: lleva los secretos). Las
dos primeras órdenes necesitan `jq`.

```bash
cd /ruta/a/Mailway
sudo bash deploy/copias.sh inventario | jq -r '.volumenes[] | "\(.nombre)  \(.descripcion)"'
VOLUMENES=$(sudo bash deploy/copias.sh inventario | jq -r '.volumenes[].nombre')
sudo bash deploy/copias.sh parar
for v in $VOLUMENES; do
  sudo docker run --rm -v "$v:/origen:ro" -v /root/copias:/destino alpine \
    tar czf "/destino/$v-$(date +%F).tar.gz" -C /origen .
done
sudo bash deploy/copias.sh arrancar
sudo install -m 600 deploy/.env "/root/copias/mailway-env-$(date +%F)"
```

Para restaurar, con la pila parada (`deploy/copias.sh parar`), vuelca cada
fichero en su volumen vacío (`sudo docker run --rm -v <volumen>:/destino -v
/root/copias:/origen alpine tar xzf /origen/<fichero> -C /destino`) y
levántala con `deploy/copias.sh arrancar`. En otro servidor, vuelca primero
los volúmenes igual y, con el código de Mailway en la misma versión y
`deploy/.env` en su sitio, crea los contenedores con `sudo bash
deploy/copias.sh reaplicar --ip <IP nueva>`. Lleva las copias fuera del
servidor y ensaya la restauración.

---

## 14. Variables de entorno del panel

Los valores de motor e identidad son **iniciales**: tras la puesta en marcha
se guardan en la base de datos y se cambian en **Ajustes**.

| Variable | Por defecto | Uso |
|---|---|---|
| `PORT`, `HOST` | `4100`, `0.0.0.0` | Dirección de escucha. |
| `MAILWAY_DATA_DIR` | `/data` en la imagen | Base de datos y clave maestra. |
| `MAILWAY_SECRET` | se genera en `/data/.secret` | Clave maestra: firma sesiones, cifra secretos y deriva los TXT de verificación de propiedad. Mínimo 16 caracteres. **No la cambies** en una instalación en uso ([SEGURIDAD.md](SEGURIDAD.md#6-secretos)). |
| `MAILWAY_SETUP_TOKEN` | — | Exige este token para crear el primer administrador. |
| `MAILWAY_ADMIN_EMAIL`, `MAILWAY_ADMIN_PASSWORD`, `MAILWAY_ADMIN_NAME` | —, —, `Administración` | Contraseña de administración fijada en las variables del panel (10–200 caracteres). Mientras `MAILWAY_ADMIN_PASSWORD` exista, **es siempre la contraseña de esa cuenta**: se aplica en cada arranque (si cambia, se cierran sus sesiones), vale al entrar aunque la de la base se haya cambiado después (la pone al día) y ni «Mi cuenta» ni `reset-password.js` la cambian; para cambiarla se edita la variable y se vuelve a desplegar el panel. `MAILWAY_ADMIN_EMAIL` dice de qué cuenta es; sin él, se aplica al único administrador (con varios, o ninguno, hace falta). Con un correo que no existe, crea ese administrador: sirve para recuperar el acceso sin terminal. Si quitas la variable, la contraseña vuelve a gestionarse desde el panel. No abre el panel a quien ya accede con su cuenta Nubimio. |
| `STALWART_URL`, `STALWART_ADMIN_USER`, `STALWART_ADMIN_PASSWORD` | —, `admin`, — | Motor que el asistente conecta con «Usar el motor configurado en el servidor», sin que la contraseña pase por el navegador. |
| `STALWART_SMTP_HOST`, `STALWART_SMTP_PORT` | host de `STALWART_URL`, `587` | SMTP interno de la API de envío. |
| `MAILWAY_SMTP_ALLOW_SELF_SIGNED` | — | `1` desactiva la verificación TLS del SMTP interno (solo hasta tener certificado). |
| `MAILWAY_MAIL_HOSTNAME`, `MAILWAY_PUBLIC_IP` | — | Nombre del servidor de correo e IP pública iniciales. |
| `MAILWAY_WEBMAIL_URL`, `MAILWAY_PANEL_URL` | —, `PUBLIC_URL` | URL públicas del webmail y del panel. |
| `MAILWAY_WEBMAIL_TOKEN` | — | Secreto compartido con el webmail para el cambio de contraseña. Sin él, `/api/webmail/password` no existe. |
| `MAILWAY_ROUNDCUBE_TRASPASO_URL` | `http://mailway-webmail:8081` | Exportador interno de Roundcube del que el panel copia contactos, identidades y firmas al pasar un cliente a Bulwark (usa `MAILWAY_WEBMAIL_TOKEN`). |
| `MAILWAY_TRAEFIK_TOKEN` | se genera | Token de `/api/traefik/config` (cabecera `X-Mailway-Token`). |
| `MAILWAY_PANEL_BACKEND_URL` | `http://skyway-<SKYWAY_PROJECT>-<SKYWAY_SERVICE>:<PORT>` | Contenedor del panel para Traefik (autoconfiguración y dominios de tipo panel). |
| `MAILWAY_WEBMAIL_BACKEND_URL` | `http://mailway-webmail:80` | Contenedor del webmail para Traefik (marca blanca). |
| `MAILWAY_BULWARK_URL`, `MAILWAY_BULWARK_ADMIN_PASSWORD`, `MAILWAY_BULWARK_BACKEND_URL` | — | Bulwark (sección 11.1): su API de administración (`http://mailway-bulwark:3000`), su contraseña de administración (la `BULWARK_ADMIN_PASSWORD` de `deploy/.env`) y el destino de Traefik para sus webmail (`http://mailway-bulwark-gw:8080`). Hacen falta las tres; las pone y las quita el instalador. |
| `MAILWAY_TRASLADO_TOKEN` | — | Secreto compartido con el contenedor que copia el correo de otro proveedor (sección 11.2; 32 caracteres como mínimo). Lo pone `mailway traslado on`. Sin él no se ofrece el traslado. |
| `MAILWAY_TRAEFIK_CERTRESOLVER` | `le` | Nombre del emisor de certificados de Traefik. |
| `MAILWAY_WEBMAIL_AUTOMATICO` | — | Valor inicial del interruptor general del webmail de marca automático de cada dominio (`webmail.<dominio>`): desactivado, salvo que valga `1`. Después manda lo que se elija en **Ajustes** (docs/INTEGRACIONES.md, sección 7.1). |
| `MAILWAY_ENGINE_TRUSTED_NETWORK` | `10.203.53.0/24` | Rangos que el motor exime de su bloqueo automático (separados por comas; vacío lo desactiva). Debe coincidir con `MAILWAY_INTERNAL_SUBNET`. |
| `MAILWAY_TRUST_PROXY` | `1` | Proxies de confianza delante del panel: número de saltos, `true`/`false` o lista de IP/CIDR. |
| `MAILWAY_DNS_RESOLVERS` | `1.1.1.1,8.8.8.8` | Resolutores para verificar el DNS de los dominios. |
| `MAILWAY_SESSION_TTL_HOURS` | `168` | Duración de las sesiones del panel. |
| `MAILWAY_WATCHDOG_INTERVAL`, `MAILWAY_WATCHDOG_DISABLED` | `60`, — | Intervalo del vigilante en segundos (mínimo 30); `1` lo desactiva. |
| `MAILWAY_CLIENTES_PROPIOS` | — | Id de las cuentas de quien da el servicio, separados por comas. De sus envíos por la API se guarda el texto 30 días (docs/SEGURIDAD.md). Sin la variable, de ninguna. |
| `MAILWAY_DEMO` | — | `1` activa el motor de demostración (sin servidor de correo real). |
| `LOG_LEVEL` | `info` | Nivel de registro. |
| `SKYWAY_PROJECT`, `SKYWAY_SERVICE`, `PUBLIC_URL` | los inyecta Skyway | Nombre del contenedor y URL pública del panel. |

---

## 15. Problemas frecuentes

| Síntoma | Causa probable | Solución |
|---|---|---|
| `engine_unreachable` al conectar el motor | El compose del correo no está en marcha, o el panel no está en la red `skyway-edge` | `docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml up -d`. En Skyway, el servicio del panel necesita un dominio para quedar conectado a `skyway-edge`. |
| El paso 1 del asistente responde «El token de puesta en marcha no es correcto» | Falta `?token=` o no coincide con `MAILWAY_SETUP_TOKEN` | Usa la dirección que imprime el instalador o copia el valor de `deploy/.env`. |
| `mailway-mail` nunca llega a *healthy* | Con la 0.15: núcleo sin IPv6, o puertos ocupados. Con la 0.16 y la 1.x: casi siempre lo explica su registro | 0.16 y 1.x: `docker logs mailway-mail`. 0.15: vuelve a ejecutar el instalador (cambia el motor a IPv4) y revisa `docker exec mailway-mail ls /opt/stalwart/logs`. |
| El instalador dice que el motor no ha completado su primer arranque | El volumen de datos del motor (0.16 o 1.x) ya tenía otra instalación, o la contraseña de `deploy/.env` no es la de ese motor | `docker logs mailway-mail`. El instalador no toca un volumen con datos: revisa `MAILWAY_STALWART_*_VOLUME` (o `MAILWAY_STALWART1_*_VOLUME`) y `STALWART_ADMIN_PASSWORD` en `deploy/.env`. |
| `--comprobar`: «El 587 está en los ajustes del motor, pero no escucha» | La 0.16 y la 1.x abren una escucha nueva solo al reiniciarse | `docker restart mailway-mail` (o `sudo mailway update -y --reaplicar`, que lo hace solo). |
| `https://mail.<dominio>` responde 502 o 504 | La pasarela del motor (`mailway-mail-gw`) no está en marcha o no llega al motor | `docker logs mailway-mail-gw` y `sudo mailway update -y --reaplicar` (sección 4.4). IMAP y SMTP no dependen de ella. |
| `https://mail.<dominio>/admin` (o `/account`, `/login`) responde 403 | Con Stalwart 0.16 y 1.x, Traefik solo publica en ese nombre lo que necesitan los programas de correo | Es lo esperado: el motor se administra desde el panel. Por la red interna sigue en `http://mailway-mail:8080`. |
| `mailway migrar-motor` no empieza | Lo dice el motivo: cola de salida grande, panel sin la herramienta del motor, un cambio de dominio sin terminar, el webmail que no llega al panel, el Traefik de Skyway sin las rutas de Mailway, una identidad pendiente de adoptar en el panel, sin el certificado de Traefik, sin espacio… De la 0.16 a la 1.x, además: una 0.16 que no es la que lee stalwart-migrate (la de `MIGRAR_1_DESDE`) o un panel que no distingue la 0.16 de la 1.x | Resuélvelo y repite: hasta ese punto no ha cambiado nada (sección 8.3). Con otra 0.16, `sudo mailway update -y --reaplicar` la pone en la versión fijada. |
| `mailway migrar-motor` ha vuelto a la 0.15 (o a la 0.16) | Un paso no ha superado su comprobación | El motivo está en la salida y en `deploy/.migracion-motor/migracion-motor-<fecha>/registro.log` (de la 0.16 a la 1.x, también en los `stalwart-migrate-*.log` de esa carpeta). El motor anterior sigue con sus datos de siempre; repite cuando esté resuelto (sección 8.3). |
| `sudo mailway bulwark on` responde que Bulwark necesita Stalwart 0.16 o 1.x | El servidor sigue con la 0.15 | Migra el motor (`sudo mailway migrar-motor`, sección 8.3) y repite. No se ha cambiado nada. |
| El panel no deja elegir Bulwark para un cliente | Al panel le falta alguna de sus tres variables, o Bulwark no está sano | `sudo mailway bulwark status` dice qué falta; `sudo mailway update -y --reaplicar` se las vuelve a dar (sección 11.1). |
| Aviso «… se ha creado con Roundcube» tras dar de alta un cliente | Al crearlo, el servidor de correo no pudo abrir el CORS que necesita Bulwark (motor sin respuesta, en mantenimiento o recarga fallida); el motivo está en el aviso y en la Actividad del cliente | Cuando el motor responda, elige Bulwark en la tarjeta «Correo web» de su ficha (abre el CORS antes de guardar) o pasa a todos desde Ajustes. El cliente funciona con Roundcube mientras tanto. |
| `--comprobar`: «Bulwark no puede verificar el certificado de mail.… en el 443 interno del motor» | El motor aún no tiene el certificado de Traefik, o no escucha HTTPS en su 443 | El acceso sigue funcionando (el navegador comprueba la contraseña por su cuenta), pero sin la red exenta. El certificado lo pone el extractor (sección 5.2); `docker logs mailway-certs-dumper`. |
| Un usuario de Bulwark no puede entrar tras cambiar su contraseña | Una pestaña abierta con la contraseña anterior ha hecho que el motor bloquee su IP | El bloqueo caduca a la hora; antes, elimínalo como se indica más abajo («Una IP legítima…»). |
| Gmail rechaza con «PTR record» | DNS inverso sin configurar | Panel del proveedor del servidor → DNS inverso → `mail.<dominio>` (sección 1). |
| No llega correo de fuera | Puerto 25 de entrada cerrado o MX incorrecto | `dig MX tu-dominio.com`; abre el 25 de entrada en el cortafuegos del proveedor. |
| No sale correo hacia Gmail u Outlook | Puerto 25 de salida bloqueado | Solicítalo al proveedor (sección 1). Entregabilidad lo mide y el vigilante abre «El puerto 25 de salida está bloqueado». |
| Aviso «La IP pública del servidor ha cambiado» | Mudanza o IP nueva del proveedor, con Ajustes aún en la anterior | Ajustes → Identidad del servidor → «Usar esta IP» y guardar (sección 13.2). |
| Aviso «El token de gestión «Skyway» caduca el …» | Token creado a mano con caducidad | `sudo bash deploy/instalar.sh --emparejar` crea uno sin caducidad y lo configura en Skyway, o crea otro en Conexiones → Tokens de gestión. |
| Thunderbird o el iPhone avisan del certificado | Certificado de IMAP/SMTP sin configurar o autofirmado | Sección 5; estado en Ajustes → Servidor de correo o con `deploy/instalar.sh --comprobar`. |
| `mailway-certs-dumper` no está sano y su registro dice «El motor rechaza la contraseña de administración (HTTP 401)» | `STALWART_ADMIN_PASSWORD` de `deploy/.env` no es la contraseña vigente del motor | Corrígela y recrea el extractor (`docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml --profile tls up -d --force-recreate certs-dumper`). No reintenta antes de una hora para no alimentar el bloqueo automático. |
| El extractor dice «Traefik aún no tiene un certificado válido para mail.…» | El DNS de `mail.` aún no apunta aquí, los puertos 80/443 están cerrados o Traefik no tiene correo de Let's Encrypt | Sección 1; `docker logs skyway-traefik`. El motor conserva mientras tanto el certificado que tenga. |
| El extractor dice que el motor no sirve el certificado aunque se le pidió recargarlo | El motor conserva en memoria otro certificado para ese nombre | Reinicia el motor (`docker restart mailway-mail`) y comprueba que existe `certificate.mailway.subjects.0` (sección 5.2). |
| `--probar-acceso` dice que el motor rechazó el inicio de sesión | Contraseña incorrecta, o buzón inexistente o desactivado | Revisa el buzón en el panel antes de repetir: cada intento fallido cuenta para el bloqueo automático. |
| Un envío por API devuelve `status: "failed"` con un error de certificado | El SMTP interno no puede verificar el certificado | Emite el certificado (sección 5) o, solo mientras tanto, `MAILWAY_SMTP_ALLOW_SELF_SIGNED=1` en las variables del panel. |
| No se puede acceder desde el webmail | El motor no está sano o la IP del webmail está bloqueada | `docker ps`; comprueba en Ajustes → Servidor de correo que la exención de la red interna está aplicada. |
| El webmail no muestra «Contraseña» o no la cambia | Falta `MAILWAY_WEBMAIL_TOKEN` (en `deploy/.env` y en el panel, con el mismo valor) o `MAILWAY_PANEL_INTERNAL_URL` no apunta al contenedor real del panel | Sección 6.5; recrea `mailway-webmail`. |
| Una IP legítima no puede conectar al motor (bloqueo automático) | Stalwart bloquea una IP tras demasiados fallos de contraseña, destinatarios que no existen o conexiones de escáner: durante una hora con Stalwart 0.16 y 1.x, para siempre con 0.15 | Stalwart 0.15: `docker run --rm --network mailway-internal curlimages/curl:8.11.1 -sS -u "admin:$PASS" -X DELETE http://mailway-mail:8080/api/settings/server.blocked-ip.<IP>` y después `…/api/reload/server.blocked-ip`. Stalwart 0.16 y 1.x: es un objeto `x:BlockedIp`; para no esperar a que caduque, búscalo con `x:BlockedIp/get`, elimínalo con `x:BlockedIp/set` (`destroy`) y aplica el cambio con la acción `ReloadBlockedIps` (`x:Action/set`; `ReloadSettings` no lo levanta), por JMAP en `http://mailway-mail:8080/jmap` y con la contraseña por la entrada estándar de curl (`-K -`, como en la sección 6.3). |
| No se pueden crear buzones: `domain_ownership_pending` | La propiedad del dominio no está comprobada | Apunta el MX a este servidor o crea el TXT `_mailway.<dominio>` de la ficha del dominio y pulsa «Comprobar el DNS ahora». |
| Los nombres `autoconfig.` o la marca blanca dan 404 de Traefik | El DNS aún no apunta aquí (Mailway no los publica), o Traefik no consulta las rutas de Mailway | Pulsa «Comprobar» cuando el DNS esté listo. Con Skyway 0.34, comprueba que Mailway está conectado en Skyway (sección 4.2); en versiones anteriores, el override (sección 4.3). |
| Ajustes → Rutas de Traefik indica «Destino del panel: Sin detectar» | El panel no se desplegó con Skyway y no define `MAILWAY_PANEL_BACKEND_URL` | Define `MAILWAY_PANEL_BACKEND_URL=http://<contenedor del panel>:4100`. Sin él no se publican los nombres de autoconfiguración ni los dominios de tipo panel. |
| Un dominio de marca blanca se queda en «Emitiendo certificado» | Traefik no consulta el panel, o el puerto 80 está cerrado | Revisa la sección 4. Let's Encrypt valida por el puerto 80: debe estar abierto. |
| Tras actualizar Skyway a 0.34 las rutas de Mailway no se actualizan | Sigue el `docker-compose.override.yml` antiguo en la carpeta de Skyway | Elimínalo y ejecuta `docker compose up -d traefik` en la carpeta de Skyway (sección 4.2). |
| El botón «Correo» no aparece en un proyecto de Skyway | Mailway no está conectado en Skyway, o el plan de la cuenta no incluye el módulo «Correo» | `sudo bash deploy/instalar.sh --emparejar` (sección 2.6) o sección 4.1. |
| El instalador se detiene: «deploy/.env no menciona ese panel» | Se ejecutó sin terminal (`--actualizar` o desatendido) y encontró un panel que no conoce | Repite desde una terminal y confirma, o indica `MAILWAY_PANEL_SERVICIO=<id>` (actualizarlo) o `MAILWAY_PANEL_SERVICIO=ninguno` (no tocarlo). |
| El instalador se detiene: «El panel detectado es de un proyecto de un cliente» | En Skyway, el proyecto del panel tiene asignado un cliente (workspace), y sus miembros verían sus variables | Si el cliente eres tú: `MAILWAY_PANEL_SERVICIO=<id> mailway update -y --reaplicar` (el instalador muestra la orden con el id). Si es de otra persona, quítale el cliente al proyecto en Skyway y repite. |
| El instalador se detiene porque Skyway despliega varios paneles de Mailway | Hay más de un servicio con el panel (p. ej. una copia de prueba) | Repite con `MAILWAY_PANEL_SERVICIO=<id>` y el servicio que corresponde (el instalador los lista). |
| El instalador avisa de que el emparejado ha quedado pendiente | Panel aún no sano, Skyway en otro servidor o versiones sin las herramientas de emparejado | Resuelve el motivo del aviso y ejecuta `sudo bash deploy/instalar.sh --emparejar`; si no es posible, conecta a mano (sección 4.1). |
| Se ha perdido la contraseña del administrador que mostró el instalador | No se guarda en ningún sitio | Sin terminal: en las variables del servicio del panel pon `MAILWAY_ADMIN_PASSWORD` (y `MAILWAY_ADMIN_EMAIL` si hay más de un administrador) y vuelve a desplegarlo (sección 14); mientras la dejes, es la contraseña de esa cuenta. Ojo: `STALWART_ADMIN_PASSWORD` es la del motor, no la del panel. Con terminal: `docker exec -u node skyway-mailway-panel node server/dist/tools/reset-password.js <correo>` genera una nueva y la muestra una vez (sección 13; para elegirla, por la entrada estándar con `-`). Si ya accede con su cuenta Nubimio: `sudo mailway acceso <correo>`. |
| No llegan los avisos | Ningún canal configurado, o token o URL incorrectos | Avisos → «Enviar aviso de prueba»; el panel indica qué canal falla. |
| Aviso «Actualización automática detenida» o «pendiente» | Cambios hechos a mano en la copia de Mailway, sin conexión con GitHub, o el servidor ya no superaba la comprobación antes de actualizar | `sudo mailway auto-update status` muestra el motivo; resuélvelo (`git -C /ruta/a/Mailway stash`, `sudo mailway comprobar`) y la siguiente ejecución sigue sola. |
| Aviso «Actualización automática revertida» | La versión nueva no superó la comprobación y el servidor volvió a la anterior | El detalle está en `sudo mailway auto-update status`. Se reintenta una vez más; después, cuando lo hayas revisado, `sudo mailway update -y` la aplica a mano. |
| Aviso «El webmail no está disponible» | El contenedor del webmail está parado o no arranca | `docker logs mailway-webmail`; en la carpeta de Mailway, `sudo bash deploy/instalar.sh --comprobar` y, si hace falta, `--actualizar`, que lo levanta con el compose de la instalación (junto a Skyway o autónoma). |
| El instalador se detiene: «La IP guardada (…) no es la de este servidor» | Mudanza, IP nueva del proveedor o un servidor que sale a Internet por otra IP | `MAILWAY_IP=<detectada>` si ha cambiado de IP; `MAILWAY_IP=<guardada>` si la guardada es la correcta (sección 8.4). |
| El instalador se detiene: «Los nombres de la plataforma cambiarían» | `MAILWAY_DOMINIO` o `MAILWAY_*_HOST` distintos de los de `deploy/.env`, sin terminal | Si es lo que quieres, repite con `MAILWAY_CAMBIAR_NOMBRES=1`; si no, sin esas variables (sección 8.4). |
| Aviso «Ajustes y el instalador no coinciden en …» | El nombre del servidor o la IP de Ajustes → Identidad del servidor, cambiados a mano, no son los que fijó el instalador | Si el correcto es el del instalador, cámbialo en Ajustes; si es el de Ajustes, repite el instalador con ese valor (sección 8.4). |
| El extractor dice «El motor aún usa el certificado de …» | Ha cambiado `MAIL_HOSTNAME` y el motor sigue con el par del nombre anterior | `sudo bash deploy/instalar.sh --actualizar` lo traslada cuando Traefik tenga el certificado del nombre nuevo, también si el motor usa además su propio ACME (sección 8.4). |
| Resumen del instalador: «Identidad en el panel: pendiente» y «sin emparejar: el panel aún no ha adoptado la identidad nueva» | Tras un cambio de nombres o de IP, el panel en marcha aún arranca con los valores anteriores (despliegue fallido o en curso en Skyway), no está sano o no tiene `identidad.js` | Resuelve el despliegue en Skyway (o despliega la versión actual) y repite `sudo bash deploy/instalar.sh --actualizar`: retoma la adopción y el emparejado (sección 8.4). |

---

## 16. Pruebas automáticas del despliegue

Además de `ci.yml` (compilación y pruebas del panel, y la imagen del panel
construida con su `Dockerfile` y arrancada hasta que responde en
`/api/health`), el workflow `.github/workflows/stack.yml` prueba el despliegue
en cada PR que cambia `deploy/` (también en los de Dependabot que suben una
imagen de los compose o de un motor), el driver del motor o la herramienta del
motor del panel, a mano y cada semana (una misma etiqueta puede volver a
publicarse con arreglos de su sistema base). Al fusionar no se repite:
`pila-noche.yml` la lanza sobre `main` de noche, antes de la actualización del
servidor, solo si hay cambios sin probar. Lo mira a dos horas distintas, porque
GitHub puede retrasar varias horas una tarea programada. `parches-automaticos.yml` solo fusiona un
parche de Dependabot cuando todo esto ha terminado bien en su commit (sección
8.1):

1. **Sin contenedores**: pruebas unitarias del extractor
   (`python3 -m unittest discover -s deploy/tls`, con un motor de laboratorio
   y certificados generados con openssl) y del ayudante de la migración
   (`deploy/motor`, con un motor JMAP de laboratorio y un script oficial
   simulado), sintaxis de Python, PHP, JavaScript y Bash, `shellcheck`
   (también de `deploy/bulwark/`), `nginx -t` de las dos pasarelas (con sus
   rangos de Cloudflare al día) y `docker compose config` de los dos compose
   con cada motor, con y sin los perfiles `tls` y `bulwark` (sin
   `MAILWAY_MOTOR`, la imagen sigue siendo la 0.15; la cabecera `Forwarded`
   se quita en todos los routers del motor, que llevan a su pasarela; Bulwark
   solo existe con su perfil, y todas las imágenes van fijadas por digest).
   `deploy/prueba-motor016.sh` carga las funciones del instalador con
   `docker`, Compose, el motor y la herramienta del motor del panel
   simulados y comprueba la elección del motor (la 1.x en las instalaciones
   nuevas, y que una actualización nunca lo cambia), el aviso del fin de
   soporte de la 0.15, el primer arranque de la 0.16 y de la 1.x (sin
   mostrar la contraseña que devuelve el motor, y sin la cuenta `admin@` que
   crea el de la 1.x), «provisionar» con su reinicio, el diagnóstico de las
   dos, Bulwark (se
   niega con la 0.15; genera sus secretos una sola vez y sin mostrarlos; su
   perfil solo mientras está activo; desactivarlo conserva secretos y
   volúmenes, y volver a la 0.15 lo desactiva) y la migración:
   el orden de los pasos, que el panel no toca el motor en modo
   recuperación, y la vuelta atrás según dónde falle (`deploy/.env` como
   estaba, la 0.15 sobre su volumen, ningún volumen borrado y la contraseña
   del motor nunca en los argumentos de un proceso), además de
   `--revertir-motor` y `--retirar-motor-anterior`, también cuando se
   niegan. Lo mismo de la 0.16 a la 1.x con stalwart-migrate simulado: sus
   órdenes en orden, sin red ni capacidades, con los volúmenes de la 0.16 en
   solo lectura y sin la contraseña del motor en sus argumentos; las
   respuestas de `prepare`; lo que la detiene antes de empezar (otra versión
   de la 0.16, un panel que no distingue la 1.x, un cambio de dominio a
   medias, la cola); la vuelta atrás según dónde falle; los roles sin los
   permisos nuevos mientras se puede volver; la vuelta atrás con la 1.x ya
   abierta (lo que tiene vuelve a la 0.16 con `stalwart-migrate rollback`,
   y si no se puede, la 0.16 de antes con el aviso); `--revertir-motor` (con
   `stalwart-migrate rollback`, la cola mirada otra vez antes de parar la
   1.x, sin una 1.x sana solo con `MAILWAY_MIGRACION_COLA_MAX`, y de vuelta a
   la 1.x si a la 0.16 devuelta le falta algo o no arranca) y
   `--retirar-motor-anterior` con la 1.x (también terminar una retirada
   cortada). Con el registro de verdad (su `tee`) y la orden en su propio
   grupo de procesos, como en una terminal: Ctrl+C con el motor parado (de
   la 0.15 y de la 0.16) o durante la vuelta atrás, el corte de la sesión
   SSH y Ctrl+C en `--revertir-motor` no dejan nada parado. Además, `deploy/prueba-emparejado.sh` carga las funciones
   del instalador con `docker` y la API de Skyway simulados y comprueba el
   emparejado (correo de la cuenta, avisos de la puesta en marcha, que se
   repite con Skyway ya conectado y no toca otro panel), el paso del token de
   Cloudflare (llega por la entrada estándar al panel y a Skyway y nunca
   aparece en los argumentos de `docker` ni en `deploy/.env`; sin la
   herramienta en Skyway, avisa y sigue; sin token, no llama a ninguna) y el
   paso «Panel en Skyway» cuando su API no responde (token temporal revocado, IP del
   contenedor, sin interrumpir la instalación) y con un panel que Skyway ya
   despliega (se actualiza sin duplicarlo ni cambiar su clave maestra), con
   las tres variables de Bulwark solo mientras está activo. Solo
   necesita bash y `jq`. `deploy/prueba-migracion.sh`, igual, comprueba la
   migración desde la 0.x (sección 8.2): el certificado del volcador pasa al
   extractor, los usuarios del webmail cambian de servidor sobre una base
   SQLite con el esquema de Roundcube (necesita php con `pdo_sqlite`) y el
   override de Traefik copiado a mano se retira; y también que no cambia un
   certificado propio, un webmail que ya usaba `mailway-mail` ni un override
   ajeno. Las dos comprueban además el cambio de dominio y de IP de la
   plataforma (sección 8.4: confirmación, certificado del motor al nombre
   nuevo, identidad adoptada en el panel, registros A), el PTR consultado en
   dos resolutores, el aviso de las imágenes no descargadas, los «Siguientes
   pasos» del resumen y lo que revisa `--comprobar`.
   `deploy/prueba-actualizacion.sh` prueba `mailway update --auto` y
   `mailway auto-update` con git de verdad sobre repositorios locales y
   `docker`, `systemctl`, la espera y el instalador simulados: sin nada nuevo
   no se toca nada; una versión que funciona se aplica una vez (con
   reintentos si tarda en estar sana) y se tapan los secretos del resumen;
   una que falla la comprobación, que no se puede aplicar o que deja el panel
   sin responder vuelve a la anterior (código 1), y si la vuelta atrás falla
   termina con 2; una versión fallida se reintenta una vez y después no; con
   el servidor ya enfermo, sin el Traefik de Skyway, con cambios a mano o con
   otra actualización en curso no se toca nada; una interrumpida se retoma;
   `auto-update on/off/status` escribe y retira las unidades de systemd;
   `mailway bulwark on/off/status` llama a la opción del instalador que
   corresponde; con la 0.15, `update` avisa de su fin de soporte sin
   migrar nunca; y la copia previa con las copias de Skyway (simulado) se
   hace justo antes de aplicar una versión nueva, sin Skyway o sin copias
   configuradas se sigue, y si falla la automática avisa y aplica igual.
   `deploy/prueba-copias.sh` prueba `deploy/copias.sh` con `docker` y el
   instalador simulados: el inventario con cada configuración (0.15, 0.16
   nueva y migrada con la 0.15 conservada, vuelta a la 0.15, Bulwark,
   instalación autónoma y anterior a la 1.0, con y sin Docker), siempre una
   línea de JSON con los campos acordados con Skyway y sin ningún secreto;
   `parar` y `arrancar` con el compose y los perfiles del instalador (sin
   arrancar un motor que no corresponde a `deploy/.env`) y `reaplicar`. Y la
   **cobertura**: todo volumen de los compose (y de `deploy/motor/*`) debe
   tener su regla en `deploy/copias.sh`; si no, la prueba dice cuál y qué
   hacer, y con `docker compose config` comprueba que no se le escapa
   ninguno.
   El aviso al panel (`tools/avisar.js`) se prueba en
   `server/test/avisar.test.ts`.
2. **El panel contra los motores reales**: el driver de Stalwart 0.16 y 1.x
   (`server/test/motor016-real.test.ts`) y el panel de extremo a extremo
   (`server/test/panel-motor-real.test.ts`) contra Stalwart 1.x, 0.16 y 0.15
   de verdad, con las imágenes de `deploy/motor/*/compose.yml` (las que sube
   Dependabot), incluido el cambio de dominio de un cliente
   ([INTEGRACIONES.md](INTEGRACIONES.md#10-cambio-de-dominio)): direcciones
   nuevas, renombrado del buzón, inicio de sesión con el usuario anterior y
   baja del dominio viejo.
3. **La pila con contenedores reales** (`deploy/prueba-stack.py --motor
   stalwart-1`, `--motor stalwart-0.16` y `--motor stalwart-0.15`): monta con `deploy/instalar.sh
   --actualizar` el motor, Roundcube y el extractor con la topología de
   producción (subred interna fija, un Skyway simulado con certificados de
   laboratorio y credenciales desechables) y comprueba el TLS de 993 y 465
   (y el 587 con STARTTLS), el inicio de sesión IMAP desde el webmail y
   directo, la autenticación SMTP en 465 y 587 (sin enviar correo), la
   renovación y el paso a un comodín, `--comprobar` (con
   `MAILWAY_COMPROBAR_SOLO_MOTOR=1`: no hay panel ni DNS público) y
   `--probar-acceso`. Con
   la 0.15, además, que el extractor sustituye al volcado antiguo sin dejar
   claves de otros dominios. Con la 1.x y la 0.16, el primer arranque, los
   ajustes de Mailway (con los nombres de cada serie) con la herramienta del
   motor del panel (simulada en
   `deploy/prueba-panel-motor.js`, con el contrato de la real), que una
   actualización no repite el primer arranque ni reinicia el motor y, con un
   Traefik real, las rutas del nombre
   del servidor de correo (403 en la administración y el autoservicio del
   motor). Con todos los motores, que Traefik llega al motor por su pasarela y
   que un `X-Forwarded-For` o un `Forwarded` falsos no llegan al motor; con
   la 0.15, además, que `--activar-bulwark` se niega sin cambiar nada.
4. **La migración con contenedores reales** (`deploy/prueba-stack.py
   --migracion`): una 0.15 con dos dominios con DKIM, buzones con su
   contraseña, uno suspendido, un alias con un destino externo y un correo
   entregado; una migración que no empieza porque falta algo que la
   comprobación final exige y no depende del motor (una identidad pendiente
   de adoptar en el panel), sin cambiar nada; un intento de migración que
   falla a propósito (vuelve solo a la
   0.15 sin tocar `deploy/.env` ni perder nada); la migración, con el script
   oficial y el CLI de Stalwart de verdad (el mismo correo se lee por IMAP con
   la misma contraseña, el suspendido no entra, el alias conserva su destino
   externo y las firmas DKIM son las mismas); `--revertir-motor`; otra
   migración; y `--retirar-motor-anterior`, tras el que una actualización no
   vuelve a crear el volumen de la 0.15. La migración y `--revertir-motor`
   terminan con la comprobación completa de `--comprobar`, sin
   `MAILWAY_COMPROBAR_SOLO_MOTOR`: el panel simulado responde en
   `/api/health` y el Traefik simulado tiene los parámetros del de Skyway
   0.34.
   El Skyway simulado no tiene el contenedor `skyway` ni panel desplegado:
   la prueba recorre el camino en el que el instalador no despliega el panel
   ni empareja, y comprueba que eso no interrumpe la instalación. El
   emparejado se prueba en `deploy/prueba-emparejado.sh` (el instalador),
   `server/test/emparejar.test.ts` (la herramienta del panel) y las pruebas
   de las herramientas de Skyway.
   `deploy/prueba-stack.py --migracion-1` hace lo mismo de la 0.16 a la 1.x
   con stalwart-migrate de verdad: una 0.16 con dos dominios con DKIM
   automático, buzones, uno suspendido, una contraseña de aplicación, un
   alias con un destino externo y un correo entregado; una migración que no
   empieza (sin cambiar nada); un intento que falla a propósito y vuelve
   solo a la 0.16, sin tocar sus volúmenes y conservando los del intento;
   otro que falla con la 1.x ya abierta y devuelve lo que tiene a unos
   volúmenes nuevos de la 0.16, comprobados antes de abrirlos; la
   migración (el mismo correo con la misma contraseña y con la de
   aplicación, el suspendido sin entrar, el alias y las firmas DKIM iguales,
   y los roles sin los permisos nuevos); `--revertir-motor`, que devuelve a
   la 0.16 también el correo recibido con la 1.x y la comprueba antes de
   abrirla; otra migración; y
   `--retirar-motor-anterior`, que borra los volúmenes de la 0.16 y el estado
   de la migración y reinicia la 1.x con los permisos nuevos.
5. **Bulwark con contenedores reales**: `deploy/prueba-stack.py --bulwark`
   (con `--motor stalwart-1`, el de por defecto, o `--motor stalwart-0.16`)
   lo activa con el instalador sobre la pila con ese motor y un panel simulado
   y comprueba sus dos contenedores (sanos, en sus redes, sin puertos, en
   solo lectura), que su administración solo responde por la red interna (404
   por la pasarela), que comprueba contraseñas por la red exenta y el 443 del
   motor, `--comprobar` y `bulwark status`, que una actualización no lo
   recrea y que desactivarlo conserva volúmenes y secretos. En los PR que
   cambian `deploy/bulwark/`, sus compose o `server/src/modules/bulwark.ts`,
   además, el ensayo `deploy/bulwark/prueba.sh` (el correo web de verdad
   contra una 0.16, con su pasarela, la marca, la política y el panel).
   El traslado del correo de otro proveedor tiene su prueba,
   `deploy/prueba-traslado.py`: de un Dovecot a un Stalwart 1.x, con el panel y
   sus dos contenedores de verdad.
6. **La pasarela del motor** (`deploy/prueba-pasarela.sh --motor
   stalwart-1`, `--motor stalwart-0.16` y `--motor stalwart-0.15`): con un Traefik real que confía
   en los rangos de Cloudflare y una red que hace de Cloudflare, comprueba la
   IP que recibe el motor en cada caso de la tabla de
   [SEGURIDAD.md](SEGURIDAD.md#7-el-motor-de-correo) (directo, por
   Cloudflare, con `X-Forwarded-For`, `Forwarded` o `CF-Connecting-IP`
   falsos), que el motor bloquea la IP real tras los fallos de contraseña,
   también con un `X-Forwarded-For` falso que dice ser de la red interna, y
   que todo lo demás funciona igual que sin ella: sesión y descubrimiento de
   JMAP, subidas grandes, push por EventSource, WebSocket, DAV y
   autoconfiguración. Con la 1.x, además, que sin la pasarela el motor
   tomaría el último salto (el nodo de Cloudflare) y lo bloquearía a él.
7. **El cambio de dominio de un cliente con contenedores reales**
   (`deploy/prueba-cambio-dominio.py`): un Stalwart 0.15 desechable recibe
   las mismas peticiones que el driver (direcciones nuevas, paso de la
   principal, renombrado y baja del dominio viejo) y comprueba que el correo
   entra por los dos dominios, que el usuario anterior ya envía como la
   dirección nueva, que renombrar conserva el correo y las contraseñas y que
   la baja solo borra las claves DKIM del dominio viejo. El complemento
   `mailway_cuentas` de Roundcube se prueba con la imagen real del webmail.
   Con la 0.16 y la 1.x, lo mismo lo cubre el punto 2.

Las pruebas unitarias se ejecutan en cualquier equipo con Python 3 y openssl.
La prueba de la pasarela usa nombres propios (`mwp-`, o los de
`MWP_PREFIJO`) y no toca nada de Mailway. La prueba de la pila crea y borra
contenedores, redes y volúmenes con los nombres de Mailway: solo se ejecuta con `MAILWAY_PRUEBA_DESECHABLE=1`, se
niega si encuentra restos de Mailway o de Skyway y nunca debe lanzarse en un
servidor con datos. Para ejecutarla en un equipo de desarrollo sin tocar su
Docker, sirve un Docker aislado (Docker dentro de Docker): con `DOCKER_HOST`
apuntando a él y `MAILWAY_PRUEBA_DIRECCION` a la dirección por la que se
alcanzan sus puertos. Con `MAILWAY_PRUEBA_PANEL_IMAGEN=<imagen del panel>`,
la prueba usa el panel de verdad en lugar del simulado (su puesta en marcha,
con `emparejar.js`, como el emparejado).
