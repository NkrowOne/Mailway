#!/usr/bin/env bash
# ============================================================================
# Instalador de Mailway
# ----------------------------------------------------------------------------
# Deja en marcha el motor de correo (Stalwart), el webmail (Roundcube) y, si
# se dispone de Skyway, el panel de Mailway desplegado desde GitHub. Es
# idempotente: puede ejecutarse tantas veces como haga falta y reutiliza la
# configuración y los secretos de deploy/.env.
#
# Uso:
#   sudo bash deploy/instalar.sh                 # junto a Skyway (recomendado)
#   sudo bash deploy/instalar.sh --sin-skyway    # todo en un compose propio
#   sudo bash deploy/instalar.sh --actualizar    # reaplicar sin preguntas
#   sudo bash deploy/instalar.sh --comprobar     # diagnóstico de solo lectura
#   sudo bash deploy/instalar.sh --probar-acceso # abrir un buzón desde el webmail
#   sudo bash deploy/instalar.sh --emparejar     # repetir solo el emparejado con Skyway
#   sudo bash deploy/instalar.sh --migrar-motor  # Stalwart 0.16 → 1.x, o 0.15 → 0.16 (con vuelta atrás)
#   sudo bash deploy/instalar.sh --activar-bulwark     # Bulwark (activo por defecto con Stalwart 0.16 y 1.x)
#   sudo bash deploy/instalar.sh --desactivar-bulwark  # sin borrar sus datos
#   sudo bash deploy/instalar.sh --estado-bulwark      # solo lectura
#   sudo bash deploy/instalar.sh --activar-traslado  # traer el correo de otro proveedor desde «Mi buzón»
#   sudo bash deploy/instalar.sh --desactivar-traslado  # con --con-abiertos, cierra los que haya
#   sudo bash deploy/instalar.sh --retirar-roundcube  # sin Roundcube en /roundcube/ de los webmail con Bulwark
#   bash deploy/instalar.sh --ayuda
#
# Ejecución desatendida: todas las preguntas se pueden responder con
# variables de entorno (ver --ayuda). Sin terminal interactiva, el
# instalador no pregunta y usa esas variables o los valores por defecto.
# ============================================================================
# Los «$t» y «$n» entre comillas simples son variables de jq, no de bash.
# shellcheck disable=SC2016
set -euo pipefail

VERSION_INSTALADOR="1.17.1"
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_DIR="$RAIZ/deploy"
ENV_FILE="${MAILWAY_ENV_FILE:-$DEPLOY_DIR/.env}"
COMPOSE_MAIL="$DEPLOY_DIR/docker-compose.mail.yml"
COMPOSE_SOLO="$DEPLOY_DIR/docker-compose.standalone.yml"
IMAGEN_CURL="curlimages/curl:8.11.1"
# Huella de la configuración de Roundcube: la etiqueta del webmail en los
# compose la usa para que Compose lo recree cuando cambia mailway.php, el
# sitio de Apache del traspaso a Bulwark o sus cabeceras (montados como fichero).
MAILWAY_ROUNDCUBE_CONFIG_HASH=$(cat "$DEPLOY_DIR/roundcube/mailway.php" "$DEPLOY_DIR/roundcube/traspaso/apache.conf" "$DEPLOY_DIR/roundcube/cabeceras.conf" 2>/dev/null | sha256sum | cut -c1-16 || true)
export MAILWAY_ROUNDCUBE_CONFIG_HASH
# Huella de una carpeta (nombres y contenido de sus ficheros) para las
# etiquetas de los compose: las pasarelas (nginx) no releen su configuración
# y Bulwark (Next.js) solo sirve los ficheros de su marca que había al
# arrancar. Si cambia tras un «git pull», Compose recrea el contenedor.
huella_carpeta() {
  { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum) 2>/dev/null || true; } |
    sha256sum | cut -c1-16
}
MAILWAY_MAIL_GW_HASH=$(huella_carpeta "$DEPLOY_DIR/motor/pasarela")
MAILWAY_BULWARK_GW_HASH=$(huella_carpeta "$DEPLOY_DIR/bulwark/nginx")
MAILWAY_BULWARK_MARCA_HASH=$(huella_carpeta "$DEPLOY_DIR/bulwark/marca/mailway")
# El resolutor DNS del motor (unbound) tampoco relee la suya.
MAILWAY_DNS_HASH=$(huella_carpeta "$DEPLOY_DIR/dns")
# Ni los dos contenedores del traslado, sus programas.
MAILWAY_TRASLADO_HASH=$(huella_carpeta "$DEPLOY_DIR/traslado")
export MAILWAY_MAIL_GW_HASH MAILWAY_BULWARK_GW_HASH MAILWAY_BULWARK_MARCA_HASH MAILWAY_DNS_HASH MAILWAY_TRASLADO_HASH
IMAGEN_JQ="ghcr.io/jqlang/jq:1.7.1"
# Motor de correo (MAILWAY_MOTOR en deploy/.env): elige el fichero
# motor/<motor>/compose.yml que completa el servicio mailway-mail.
MOTOR_015="stalwart-0.15"
MOTOR_016="stalwart-0.16"
MOTOR_1="stalwart-1"
MOTOR=""
COMPOSE_MOTOR_016="$DEPLOY_DIR/motor/stalwart-0.16/compose.yml"
COMPOSE_MOTOR_1="$DEPLOY_DIR/motor/stalwart-1/compose.yml"
# La única versión de la 0.16 que lee stalwart-migrate (la herramienta oficial
# que pasa los datos a la 1.x; su imagen, en deploy/motor/stalwart-1/compose.yml):
# con otra se niega. Cambia con la herramienta (lo dice su README).
MIGRAR_1_DESDE="v0.16.27"
# Último día con parches de seguridad de Stalwart 0.15 (SECURITY.md de la 0.16).
FIN_SOPORTE_015="2026-12-01"
FIN_SOPORTE_015_TEXTO="1 de diciembre de 2026"
# Diagnóstico del webmail: deploy/roundcube/diagnostico, que los compose montan en /opt/mailway.
COMPROBAR_PHP="/opt/mailway/comprobar.php"
# Bulwark, uno de los dos correos web de los clientes con Roundcube (perfil «bulwark»
# de los compose, deploy/bulwark/README.md): lo que recibe el panel mientras está activo
# (MAILWAY_BULWARK_URL y MAILWAY_BULWARK_BACKEND_URL; contrato con el panel,
# server/src/config.ts) y sus volúmenes.
BULWARK_URL_PANEL="http://mailway-bulwark:3000"
BULWARK_DESTINO_TRAEFIK="http://mailway-bulwark-gw:8080"
BULWARK_VOLUMENES=(mailway-bulwark-ajustes mailway-bulwark-admin mailway-bulwark-estado)
LE_DIRECTORIO="https://acme-v02.api.letsencrypt.org/directory"

CON_SKYWAY=1
CON_CLOUDFLARE=1
ACTUALIZAR=0
COMPROBAR=0
PROBAR_ACCESO=0
EMPAREJAR=0
MIGRAR_MOTOR=0
REVERTIR_MOTOR=0
RETIRAR_MOTOR_ANTERIOR=0
# --activar-bulwark, --desactivar-bulwark, --estado-bulwark,
# --ofrecer-roundcube o --retirar-roundcube: activar, desactivar, estado,
# ofrecer-roundcube o retirar-roundcube.
BULWARK_ORDEN=""
# --activar-traslado, --desactivar-traslado o --estado-traslado.
TRASLADO_ORDEN=""
# --con-abiertos: desactivarlo aunque algún titular tenga un traslado abierto.
TRASLADO_CON_ABIERTOS=0
# -y: sin confirmación en las órdenes del motor (las demás no preguntan nada
# que no se pueda responder con variables de entorno).
SIN_CONFIRMAR=0
INTERACTIVO=0
if [ -t 0 ] && [ -t 1 ]; then INTERACTIVO=1; fi

# Resultado de la última petición HTTP (ver peticion_http).
RESP_CODE=""
RESP_BODY=""

# Estado para el resumen final.
RESUMEN_CERT="pendiente"
RESUMEN_PTR="sin comprobar"
RESUMEN_P25="sin comprobar"
RESUMEN_DNS="sin comprobar"
RESUMEN_AJUSTES=""
RESUMEN_SKYWAY="no se ha desplegado el panel"
# Solo con --actualizar (ver descargar_imagenes); vacío = no se ha intentado.
RESUMEN_IMAGENES=""
# Identidad del servidor en el panel tras un cambio de nombres o de IP
# confirmado (ver adoptar_identidad_en_panel); vacío = no hacía falta.
RESUMEN_IDENTIDAD=""
MIGRAR_CONTENEDORES=0
ENV_COPIADO=0
# Resolutor DNS del motor y los de respaldo (elegir_resolutor).
DNS_INTERNAL_IP=""
DNS_RESPALDO=""
DNS_RESPALDO_2=""
CERT_CONFIGURADO=0
SKYWAY_VERSION=""
PANEL_CONTENEDOR=""
CF_TOKEN=""
CF_ZONA_ID=""
CF_ZONA_NOMBRE=""
# Qué ha pasado con la cuenta de Cloudflare del operador en el panel y en
# Skyway (ver conectar_cloudflare_en_panel); vacío = no se ha intentado.
RESUMEN_CF_PANEL=""
RESUMEN_CF_SKYWAY=""
CF_PANEL_CONECTADA=0

# Emparejado con Skyway (ver emparejar_con_skyway).
ADMIN_EMAIL=""
PANEL_SERVICIO_ID=""
PANEL_PROYECTO_ID=""
# Panel que Skyway ya despliega (ver detectar_panel_existente): servicio,
# contenedor, nombre público y lo que interesa de su entorno en ejecución.
PANEL_EXISTENTE_SERVICIO=""
PANEL_EXISTENTE_CONTENEDOR=""
PANEL_EXISTENTE_HOST=""
declare -A PANEL_EXISTENTE_ENV=()
# Servicio de Skyway que se actualiza en lugar de crear otro: «proyecto
# slug-del-proyecto servicio slug-del-servicio» (ver localizar_panel_en_skyway).
PANEL_ADOPTADO=""
# 1 si quien instala ha dicho que el panel detectado no es el de esta instalación,
# y el servicio de Skyway de ese panel (no se reutiliza por su nombre).
PANEL_SIN_ADOPCION=0
PANEL_RECHAZADO=""
# 1 si SKYWAY_URL la fijó preparar_api_skyway_en_silencio (no la indicó nadie).
SKYWAY_URL_AUTOMATICA=0
# 1 si deploy/.env guarda el MAILWAY_TRAEFIK_TOKEN que usa el panel. Un panel
# anterior a la 1.0 lo tiene en su base de datos, no en sus variables: el del
# instalador no le sirve (ver la fusión de variables en desplegar_en_skyway).
TRAEFIK_TOKEN_PROPIO=1
SKY_TOKEN_TEMPORAL_ID=""
RESUMEN_EMPAREJADO="sin emparejar: no se ha desplegado el panel"
EMPAREJADO_OK=0
EMPAREJADO_ADMIN_EMAIL=""
# La contraseña del administrador que crea el emparejado: solo vive en esta
# variable hasta que el resumen la muestra (una vez) y la borra.
EMPAREJADO_ADMIN_PASSWORD=""
# Nombre del token con el que el Skyway de este servidor gestiona el panel. Vacío:
# «Skyway», y es el que lleva la cuenta Nubimio. Con otro nombre, el correo vive
# en un servidor aparte: el Skyway de aquí solo lo cuida, y el que lleva los
# clientes conserva su token y la cuenta (ver nombre_del_emparejado).
EMPAREJADO_NOMBRE=""
# Ficheros temporales que hay que borrar al salir, pase lo que pase.
ENV_TMP=""
ERR_TMP=""
# ¿Escribió avisos la última herramienta de terminal? (ver mostrar_errores_herramienta)
HERRAMIENTA_CON_AVISOS=0
# Cambio de los nombres o de la IP de la plataforma confirmado por quien
# instala (ver confirmar_cambio_de_nombres y elegir_ip): lo que el panel debe
# adoptar aunque se cambiara a mano («servidor,webmail,panel,ip»), y el nombre
# anterior del servidor de correo. Lo que el panel aún no ha adoptado queda en
# deploy/.env (MAILWAY_ADOPCION_PENDIENTE) y se retoma en cada ejecución.
ADOPTAR_EN_PANEL=""
COMENTARIO_ADOPCION="# Cambio de nombres o de IP confirmado que el panel aún no ha adoptado: el instalador lo retoma en cada ejecución."
MAIL_HOSTNAME_ANTERIOR=""
# Nombre anterior del webmail general que sigue respondiendo con una
# redirección al nuevo (WEBMAIL_HOSTNAME_ANTERIOR de deploy/.env; ver
# confirmar_cambio_de_nombres y las rutas «mailway-webmail-anterior» de los
# compose). WEBMAIL_ANTERIOR_DECIDIDO=1 cuando esta ejecución ya lo ha
# decidido (recoger_datos); si no, escribir_env conserva el de deploy/.env.
WEBMAIL_ANTERIOR=""
WEBMAIL_ANTERIOR_DECIDIDO=0
# IP con la que el servidor sale a Internet (vacía si no se ha detectado).
IP_DETECTADA=""

# ------------------------------------------------------------------ salida --

if [ -t 1 ]; then
  C_TIT=$'\033[1m'; C_OK=$'\033[32m'; C_AV=$'\033[33m'; C_ER=$'\033[31m'; C_0=$'\033[0m'
else
  C_TIT=""; C_OK=""; C_AV=""; C_ER=""; C_0=""
fi

titulo() { printf '\n%s== %s ==%s\n' "$C_TIT" "$*" "$C_0"; }
info() { printf '   %s\n' "$*"; }
ok() { printf '   %s[ok]%s %s\n' "$C_OK" "$C_0" "$*"; }
aviso() { printf '   %s[aviso]%s %s\n' "$C_AV" "$C_0" "$*" >&2; }
fallo() {
  printf '\n   %s[error]%s %s\n' "$C_ER" "$C_0" "$*" >&2
  exit 1
}

ayuda() {
  cat <<'AYUDA'
Instalador de Mailway

Uso: sudo bash deploy/instalar.sh [opciones]

Opciones:
  --sin-skyway      Instala panel, motor y webmail con docker-compose.standalone.yml,
                    con un Traefik propio en 80/443 si esos puertos están libres.
  --sin-cloudflare  No usa la API de Cloudflare: los registros DNS se crean manualmente.
  --actualizar      Reaplica la configuración existente (deploy/.env) sin preguntas:
                    descarga imágenes, recrea contenedores, reaplica los ajustes del
                    motor y, con Skyway, actualiza las variables y redespliega el panel.
                    Mantiene el modo de la instalación (junto a Skyway o autónoma).
                    Ejecuta antes «git pull» en la carpeta de Mailway.
  --comprobar       Diagnóstico de solo lectura: contenedores (también el del panel), ajustes
                    y certificado del motor (993 y 465; con la 0.16 y la 1.x, también el 587), conexión
                    IMAP y SMTP desde el webmail, enlace del webmail con el panel, extractor del
                    certificado, rutas de Traefik (junto a Skyway), DNS público de los tres
                    nombres, DNS inverso (PTR) y puerto 25 de salida. No cambia nada. Código de
                    salida 1 si algo falla.
  --probar-acceso   Pide la dirección y la contraseña de un buzón (sin mostrarla ni
                    guardarla) y accede con ellas desde el webmail: un único intento, porque
                    cada contraseña incorrecta cuenta para el bloqueo automático del motor.
  --emparejar       Repite solo el emparejado del panel con Skyway con la configuración de
                    deploy/.env: crea el administrador del panel si aún no existe, completa su
                    puesta en marcha y conecta Skyway con un token de gestión nuevo.
  --migrar-motor    Pasa el motor a la serie siguiente (las instalaciones nuevas ya usan la
                    1.x): de Stalwart 0.16 a 1.x, o de 0.15 a 0.16 (después, la misma orden
                    lleva a la 1.x). Comprueba antes, copia los datos con las herramientas
                    oficiales a volúmenes nuevos, verifica antes de abrir los puertos y, si
                    algo falla, vuelve sola al motor anterior, cuyos volúmenes no se tocan.
                    Pide confirmación. Unos minutos sin correo. De 0.16 a 1.x todo sigue
                    valiendo; de 0.15 a 0.16, las contraseñas de aplicación hay que crearlas
                    de nuevo (sección 8.3 de docs/DESPLIEGUE-SKYWAY.md).
  --revertir-motor  Vuelve al motor anterior tras una migración terminada. De la 1.x a la
                    0.16 se lleva lo recibido y cambiado desde entonces (stalwart-migrate
                    rollback, a volúmenes nuevos); de la 0.16 a la 0.15, el correo recibido
                    desde entonces permanece en el volumen de la 0.16. Pide confirmación.
  --retirar-motor-anterior
                    Borra los volúmenes del motor anterior que la migración conserva como
                    vuelta atrás (los de la 0.16 y el estado de stalwart-migrate, o el de la
                    0.15). Pide escribir el nombre del de sus datos. Sin vuelta atrás.
  --activar-bulwark Activa Bulwark, uno de los dos correos web de los clientes (el otro es
                    Roundcube). Con Stalwart 0.16 o 1.x ya está activo salvo que se haya
                    desactivado: esta opción lo vuelve a activar. Con la 0.15 termina sin
                    cambiar nada. Genera una vez sus dos secretos, pone en marcha Bulwark y su
                    pasarela (perfil «bulwark») y da al panel sus variables; el resto, como
                    --actualizar.
  --desactivar-bulwark
                    Lo desactiva y así sigue en las actualizaciones (MAILWAY_BULWARK=0):
                    retira sus contenedores y las variables del panel (sus clientes vuelven a
                    Roundcube). Conserva sus volúmenes y sus secretos.
  --estado-bulwark  Si está activo, sus contenedores, sus volúmenes y lo que recibe el panel.
                    No cambia nada.
  --retirar-roundcube
                    Quita Roundcube (webmail.<dominio>/roundcube/) de los webmail con Bulwark
                    (MAILWAY_DISENO_ANTERIOR=0): el enlace «Usar Roundcube» desaparece y quien
                    lo usaba pasa a Bulwark. El resto, como --actualizar.
  --ofrecer-roundcube
                    Lo vuelve a ofrecer (es lo predeterminado).
  --activar-traslado
                    Permite traer el correo de otro proveedor desde «Mi buzón»: pone en marcha
                    los dos contenedores que lo copian (perfil «traslado») y da al panel su
                    secreto. Desactivado de serie. El resto, como --actualizar.
  --desactivar-traslado
                    Retira sus contenedores y su secreto. No lo hace mientras algún titular
                    tenga un traslado abierto; con --con-abiertos, los cierra.
  --estado-traslado Si está activo, sus contenedores, si el panel tiene el secreto y cuántos
                    traslados hay abiertos. No cambia nada.
  -y, --si          Sin confirmación en --migrar-motor y --revertir-motor (en
                    --retirar-motor-anterior, además MAILWAY_RETIRAR_VOLUMEN=<volumen>).
  --ayuda           Muestra esta ayuda.

Junto a Skyway, el instalador termina emparejando el panel con Skyway: crea la cuenta de
administración del panel (su contraseña se muestra una sola vez en el resumen), completa
la puesta en marcha y conecta Skyway → Ajustes → Correo (Mailway) sin pasos manuales.
Si el emparejado falla, la instalación no se interrumpe: repítelo con --emparejar.

Con un token de Cloudflare, el instalador lo pasa también al panel (como cuenta de la
instancia) y a Skyway por la entrada estándar de sus herramientas: los dominios que da de
alta el administrador configuran su DNS automáticamente, sin modificar los registros existentes. Las
acciones de los clientes nunca usan esa cuenta. El token no se guarda en deploy/.env:
--actualizar sin CLOUDFLARE_API_TOKEN y --emparejar (que nunca lo usa, ni con esa variable)
no lo tienen y no tocan la cuenta que hubiera conectada; con un token nuevo en
CLOUDFLARE_API_TOKEN, --actualizar lo sustituye en esa cuenta.

Los secretos (CLOUDFLARE_API_TOKEN, SKYWAY_TOKEN, STALWART_ADMIN_PASSWORD) nunca se escriben en
la orden: delante de sudo («sudo CLOUDFLARE_API_TOKEN=… bash …») quedan a la vista en «ps»
mientras dura la instalación. Léelos sin mostrarlos y pásalos por el entorno:
  read -rs CLOUDFLARE_API_TOKEN; export CLOUDFLARE_API_TOKEN
  sudo --preserve-env=CLOUDFLARE_API_TOKEN bash deploy/instalar.sh --actualizar

Variables de entorno (ejecución desatendida):
  MAILWAY_DOMINIO           Dominio base (mail., webmail. y panel. son sus subdominios).
  MAILWAY_MAIL_HOST         Nombre del servidor de correo (por defecto mail.<dominio>).
  MAILWAY_WEBMAIL_HOST      Nombre del webmail (por defecto webmail.<dominio>).
  MAILWAY_PANEL_HOST        Nombre del panel (por defecto panel.<dominio>).
  MAILWAY_IP                IPv4 pública del servidor. Sin ella se detecta y se compara con la de
                            deploy/.env: si no coinciden (mudanza, IP nueva del proveedor), con terminal
                            se propone la detectada y sin terminal el instalador se detiene.
  MAILWAY_CAMBIAR_NOMBRES   1 = sin terminal, confirma que cambian los nombres de la plataforma
                            (otro dominio base o MAILWAY_*_HOST distintos de los de deploy/.env).
                            Sin ella, una ejecución desatendida que los cambiaría se detiene sin tocar nada.
  MAILWAY_MARCA             Nombre del servicio en el webmail (por defecto «Webmail»).
  LETSENCRYPT_EMAIL         Correo de contacto para Let's Encrypt.
  CLOUDFLARE_API_TOKEN      Token de Cloudflare (Zona: Lectura y DNS: Edición). Vacío = sin Cloudflare.
                            Además del DNS de la plataforma, se guarda en el panel (cuenta de la
                            instancia) y en Skyway para que el DNS de los dominios que da de alta el
                            administrador se configure automáticamente. Nunca se escribe en deploy/.env.
  MAILWAY_ADMIN_EMAIL       Correo de la cuenta de administración del panel que crea el emparejado
                            con Skyway (por defecto, el de Let's Encrypt).
  MAILWAY_EMPAREJADO_NOMBRE Nombre del token de gestión del Skyway de este servidor (por defecto,
                            «Skyway»). Solo si el correo está en un servidor aparte y otro Skyway lleva
                            los clientes: con otro nombre, no sustituye su token ni la cuenta Nubimio.
  SKYWAY_TOKEN              Token de API de Skyway (sky_…). Si falta y Skyway corre en este servidor
                            (contenedor «skyway»), se crea uno temporal (60 min) que se revoca al
                            terminar. Sin él ni Skyway en este servidor, no se despliega el panel.
  SKYWAY_URL                API de Skyway (por defecto http://127.0.0.1:4000; si ahí no responde,
                            se prueba la IP del contenedor «skyway»).
  SKYWAY_DIR                Carpeta de Skyway (se detecta a partir de su Traefik).
  MAILWAY_PROYECTO          Proyecto de Skyway para el panel (por defecto «mailway»).
  MAILWAY_REPO              Repositorio del panel (por defecto https://github.com/NkrowOne/Mailway).
  MAILWAY_RAMA              Rama a desplegar (por defecto main).
  MAILWAY_TRAEFIK_PROVEEDOR 1 para ajustar el Traefik de Skyway sin preguntar, 0 para no tocarlo.
                            Con Skyway 0.34 o posterior no se instala ningún fichero: su Traefik ya
                            lee las rutas de Mailway a través de Skyway (Ajustes → Correo (Mailway)).
  STALWART_ADMIN_PASSWORD   Contraseña del motor existente, si se ha perdido deploy/.env.
  MAILWAY_INTERNAL_SUBNET   Subred de la red interna (por defecto 10.203.53.0/24). Cámbiala si
                            se solapa con otra red del servidor.
  MAILWAY_MAIL_INTERNAL_IP  IP del motor en esa red (por defecto 10.203.53.10).
  MAILWAY_DNS_INTERNAL_IP   IP del resolutor DNS del motor (mailway-dns) en esa red (por defecto
                            la .53 de la del motor).
  MAILWAY_DNS_RESPALDO      Resolutores DNS que usa el motor si mailway-dns no responde (por defecto
  MAILWAY_DNS_RESPALDO_2    los del servidor y, si no los hay, 1.1.1.1 y 8.8.8.8).
  MAILWAY_ESPERA_DNS        Segundos máximos de espera a que propague el DNS (por defecto 300).
  MAILWAY_DNS_REEMPLAZAR    1 = sin terminal, permite cambiar los registros A de mail., webmail. y
                            panel. que ya existan con otra IP o con el proxy de Cloudflare. Sin ella,
                            una ejecución desatendida no modifica ningún registro existente.
  MAILWAY_ENV_FILE          Fichero de configuración con los secretos (por defecto deploy/.env).
  MAILWAY_COMPOSE_EXTRA     Fichero de Compose adicional que se aplica sobre el del instalador
                            (ajustes locales; lo usa la prueba de la pila en la CI).
  MAILWAY_CLOUDFLARE_API    Base de la API de Cloudflare (solo para pruebas).
  MAILWAY_MOTOR             Motor de una instalación NUEVA: stalwart-1 (por defecto),
                            stalwart-0.16 o stalwart-0.15. En una que ya existe manda deploy/.env:
                            para cambiar de motor, --migrar-motor.
  MAILWAY_MIGRACION_DIR     Carpeta de trabajo y registro de --migrar-motor (por defecto
                            deploy/.migracion-motor).
  MAILWAY_MIGRACION_COLA_MAX
                            Mensajes en la cola de salida a partir de los cuales --migrar-motor no
                            empieza (por defecto 50): pasan al motor nuevo, pero una cola grande
                            suele ser un problema de entrega que conviene resolver antes. Al
                            volver de la 1.x a la 0.16 (por defecto 0): esos mensajes no vuelven,
                            se quedan sin enviar en el volumen de la 1.x.
  MAILWAY_MIGRACION_MINUTOS Duración máxima del mantenimiento del panel durante --migrar-motor
                            (por defecto 120; se retira al terminar y caduca automáticamente).
  MAILWAY_MIGRACION_CONSERVAR
                            1 = no borra de la carpeta de trabajo el volcado y el plan de la
                            migración (llevan contraseñas cifradas y claves DKIM): para revisarlos.
  MAILWAY_RETIRAR_VOLUMEN   Con --retirar-motor-anterior -y: el nombre del volumen de la 0.15 o,
                            con la 1.x, el de los datos de la 0.16.
  MAILWAY_TLS_CA_FILE       CA adicional para verificar el certificado del motor al migrar (solo
                            para pruebas con certificados de laboratorio).
  MAILWAY_COMPROBAR_SOLO_MOTOR
                            1 = --comprobar revisa solo el motor, el webmail y el extractor, sin el
                            panel, Traefik ni las comprobaciones desde Internet (prueba de la pila de la CI).

Los nombres del servidor de correo, del webmail y del panel son subdominios
directos del dominio base (un solo nivel: correo.miempresa.com, no a.b.miempresa.com).
AYUDA
}

while [ $# -gt 0 ]; do
  case "$1" in
    --sin-skyway) CON_SKYWAY=0 ;;
    --sin-cloudflare) CON_CLOUDFLARE=0 ;;
    --actualizar) ACTUALIZAR=1 ;;
    --comprobar) COMPROBAR=1 ;;
    --probar-acceso) PROBAR_ACCESO=1 ;;
    --emparejar) EMPAREJAR=1 ;;
    --migrar-motor) MIGRAR_MOTOR=1 ;;
    --revertir-motor) REVERTIR_MOTOR=1 ;;
    --retirar-motor-anterior) RETIRAR_MOTOR_ANTERIOR=1 ;;
    --activar-bulwark) BULWARK_ORDEN=activar ;;
    --desactivar-bulwark) BULWARK_ORDEN=desactivar ;;
    --estado-bulwark) BULWARK_ORDEN=estado ;;
    --activar-traslado) TRASLADO_ORDEN=activar ;;
    --desactivar-traslado) TRASLADO_ORDEN=desactivar ;;
    --estado-traslado) TRASLADO_ORDEN=estado ;;
    --con-abiertos) TRASLADO_CON_ABIERTOS=1 ;;
    --ofrecer-roundcube) BULWARK_ORDEN="ofrecer-roundcube" ;;
    --retirar-roundcube) BULWARK_ORDEN="retirar-roundcube" ;;
    -y | --si | --yes) SIN_CONFIRMAR=1 ;;
    --ayuda | -h | --help)
      ayuda
      exit 0
      ;;
    *) fallo "Opción desconocida: $1 (usa --ayuda)." ;;
  esac
  shift
done

ORDEN_BULWARK=0
if [ -n "$BULWARK_ORDEN" ]; then ORDEN_BULWARK=1; fi
ORDEN_TRASLADO=0
if [ -n "$TRASLADO_ORDEN" ]; then ORDEN_TRASLADO=1; fi
if [ "$((ACTUALIZAR + COMPROBAR + PROBAR_ACCESO + EMPAREJAR + MIGRAR_MOTOR + REVERTIR_MOTOR + RETIRAR_MOTOR_ANTERIOR + ORDEN_BULWARK + ORDEN_TRASLADO))" -gt 1 ]; then
  fallo "Las opciones --actualizar, --comprobar, --probar-acceso, --emparejar, --migrar-motor, --revertir-motor, --retirar-motor-anterior y las de Bulwark y del traslado no se combinan: usa una."
fi
if [ "$SIN_CONFIRMAR" = 1 ] && [ "$((MIGRAR_MOTOR + REVERTIR_MOTOR + RETIRAR_MOTOR_ANTERIOR))" = 0 ]; then
  fallo "-y solo sirve con --migrar-motor, --revertir-motor o --retirar-motor-anterior."
fi
if [ "$TRASLADO_CON_ABIERTOS" = 1 ] && [ "$TRASLADO_ORDEN" != desactivar ]; then
  fallo "--con-abiertos solo sirve con --desactivar-traslado."
fi
if [ "$EMPAREJAR" = 1 ] && [ "$CON_SKYWAY" = 0 ]; then
  fallo "El emparejado solo existe junto a Skyway: --emparejar no se combina con --sin-skyway."
fi
# Activar o desactivar Bulwark (o Roundcube dentro de él) es una actualización
# con ese cambio en deploy/.env: tampoco pregunta nada.
case "$BULWARK_ORDEN" in activar | desactivar | ofrecer-roundcube | retirar-roundcube) ACTUALIZAR=1 ;; esac
case "$TRASLADO_ORDEN" in activar | desactivar) ACTUALIZAR=1 ;; esac
# --emparejar usa lo que ya está en deploy/.env: no pregunta nada.
if [ "$ACTUALIZAR" = 1 ] || [ "$EMPAREJAR" = 1 ]; then INTERACTIVO=0; fi
if [ -n "${MAILWAY_COMPOSE_EXTRA:-}" ] && [ ! -f "$MAILWAY_COMPOSE_EXTRA" ]; then
  fallo "No existe el fichero de MAILWAY_COMPOSE_EXTRA: $MAILWAY_COMPOSE_EXTRA."
fi

# -------------------------------------------------------------- utilidades --

tiene() { command -v "$1" >/dev/null 2>&1; }

# Al salir, también tras un fallo o una interrupción: sin ficheros temporales,
# sin el token temporal de Skyway y sin perder la contraseña del administrador
# que acaba de crear el emparejado (si el resumen no llegó a mostrarla).
# Con una migración del motor a medias (--migrar-motor), además, la vuelta
# atrás: a la 0.15 si ya se había parado (código 1, o 2 si tampoco se puede
# volver), o solo el fin del mantenimiento si aún no se había tocado nada.
al_salir() {
  local codigo=$?
  # Una salida rota (el tee del registro de una orden del motor, si algo lo
  # ha terminado) no puede cortar lo que queda: sin SIGPIPE, escribir en ella
  # solo falla.
  trap '' PIPE
  if [ -n "$ENV_TMP" ]; then rm -f "$ENV_TMP"; fi
  if [ -n "$ERR_TMP" ]; then rm -f "$ERR_TMP"; fi
  case "${MIG_FASE:-}" in
    parado | abierto)
      # El motor del que se migraba (MIG_ORIGEN): la 0.15 o la 0.16.
      if [ "${MIG_ORIGEN:-}" = "$MOTOR_016" ]; then
        if volver_a_016; then codigo=1; else codigo=2; fi
      elif volver_a_015; then codigo=1; else codigo=2; fi
      ;;
    revirtiendo)
      # --revertir-motor desde la 1.x que no ha llegado a dejar la 0.16 en
      # marcha: de vuelta a la 1.x, cuyos volúmenes solo se han leído.
      if volver_a_1; then codigo=1; else codigo=2; fi
      ;;
    preparada)
      MIG_FASE=""
      set +e
      desactivar_mantenimiento
      limpiar_trabajo_migracion
      info "No se ha cambiado nada del motor: sigue $(nombre_motor "${MIG_ORIGEN:-$MOTOR_015}")."
      if [ -n "${MIG_ETC:-}" ] && docker volume inspect "$MIG_ETC" >/dev/null 2>&1; then
        info "Lo que este intento llegó a crear se conserva (volúmenes $MIG_ETC $MIG_DATOS${MIG_ESTADO:+ $MIG_ESTADO}) y nunca se reutiliza. Para eliminarlo: docker volume rm $MIG_ETC $MIG_DATOS${MIG_ESTADO:+ $MIG_ESTADO}"
      fi
      ;;
    '')
      # Otra orden del motor que no termina (o una comprobación previa que
      # falla): sin mantenimiento que dure de más ni descargas sueltas.
      if [ -n "${MIG_DIR:-}" ] && [ "$codigo" != 0 ]; then
        set +e
        desactivar_mantenimiento
        limpiar_trabajo_migracion
      fi
      ;;
  esac
  revocar_token_temporal_skyway || true
  if [ -n "$EMPAREJADO_ADMIN_PASSWORD" ]; then
    printf '\n'
    info "Cuenta de administración del panel creada por el emparejado (la contraseña se muestra solo esta vez):"
    info "  Correo:     $EMPAREJADO_ADMIN_EMAIL"
    info "  Contraseña: $EMPAREJADO_ADMIN_PASSWORD"
    EMPAREJADO_ADMIN_PASSWORD=""
  fi
  exit "$codigo"
}
trap al_salir EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Pregunta con valor por defecto. Sin terminal, devuelve el valor por defecto.
preguntar() {
  local __var=$1 __texto=$2 __def=${3:-} __resp=""
  if [ "$INTERACTIVO" = 1 ]; then
    if [ -n "$__def" ]; then
      read -r -p "   $__texto [$__def]: " __resp || true
    else
      read -r -p "   $__texto: " __resp || true
    fi
  fi
  if [ -z "$__resp" ]; then __resp=$__def; fi
  printf -v "$__var" '%s' "$__resp"
}

# Pregunta sin eco (tokens). Sin terminal, devuelve el valor por defecto.
preguntar_secreto() {
  local __var=$1 __texto=$2 __def=${3:-} __resp=""
  if [ "$INTERACTIVO" = 1 ]; then
    read -r -s -p "   $__texto: " __resp || true
    printf '\n'
  fi
  if [ -z "$__resp" ]; then __resp=$__def; fi
  printf -v "$__var" '%s' "$__resp"
}

# confirmar "texto" s|n → 0 si la respuesta es sí.
confirmar() {
  local texto=$1 def=${2:-n} resp=""
  if [ "$INTERACTIVO" = 1 ]; then
    if [ "$def" = s ]; then
      read -r -p "   $texto [S/n]: " resp || true
    else
      read -r -p "   $texto [s/N]: " resp || true
    fi
  fi
  if [ -z "$resp" ]; then resp=$def; fi
  case "$resp" in s | S | si | sí | Si | Sí | SI | y | Y) return 0 ;; *) return 1 ;; esac
}

# Hexadecimal aleatorio de $1 bytes. od lee exactamente N bytes, así que no
# hay tuberías cortadas (con pipefail, «tr </dev/urandom | head» aborta).
aleatorio_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

# Lee CLAVE de deploy/.env sin ejecutarlo (quita comillas envolventes).
leer_env() {
  local linea valor
  [ -f "$ENV_FILE" ] || return 0
  linea=$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 || true)
  valor=${linea#*=}
  case "$valor" in
    \'*\') valor=${valor:1:${#valor}-2} ;;
    \"*\") valor=${valor:1:${#valor}-2} ;;
  esac
  printf '%s' "$valor"
}

# Escapa un texto para una línea «clave = "valor"» de configuración de curl.
# Un salto de línea sin escapar terminaría la línea y el resto se leería
# como otra opción de curl: se convierten en sus secuencias de escape.
escapar_curl() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  printf '%s' "$s"
}

# Escapa un texto para una cadena JSON. Los demás caracteres de control no
# tienen cabida en ningún valor del instalador y se descartan.
json_escape() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  s=${s//[[:cntrl:]]/}
  printf '%s' "$s"
}

# ¿Casa el texto ENTERO con la expresión regular extendida? Con «grep» bastaría
# con que casara una de sus líneas: un valor con un salto de línea pasaría.
coincide() { [[ $1 =~ $2 ]]; }

# Dirección de correo razonable (la validación completa la hace quien la usa).
correo_valido() { coincide "$1" '^[A-Za-z0-9._%+-]+@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$'; }

# Correo de la cuenta de administración del panel: además, nada de lo que el
# panel rechaza (zod .email(): «%», «..» o un punto al principio o al final
# de la parte local). Así un valor que el panel no admite falla aquí, al
# principio, y no en el emparejado del final de la instalación.
correo_admin_valido() {
  correo_valido "$1" || return 1
  case "$1" in *%* | *..* | .* | *.@*) return 1 ;; esac
  [ "${#1}" -le 254 ]
}

# ¿Tiene el texto caracteres de control (saltos de línea incluidos)?
tiene_control() { case "$1" in *[[:cntrl:]]*) return 0 ;; *) return 1 ;; esac; }

# Nombre de host en minúsculas (RFC 1123, con al menos un punto). Es lo que
# acaba en las reglas Host(`…`) de Traefik y en deploy/.env.
host_valido() {
  coincide "$1" '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' &&
    [ "${#1}" -le 253 ]
}

ipv4_valida() {
  local IFS=. octeto
  case "$1" in '' | *[!0-9.]*) return 1 ;; esac
  # shellcheck disable=SC2086 # se separa por puntos a propósito
  set -- $1
  [ $# -eq 4 ] || return 1
  for octeto in "$@"; do
    case "$octeto" in '' | *[!0-9]*) return 1 ;; esac
    [ "${#octeto}" -le 3 ] && [ "$((10#$octeto))" -le 255 ] || return 1
  done
}

# IPv4 como entero (para comparar rangos).
ipv4_num() {
  local IFS=. a b c d
  # shellcheck disable=SC2086
  set -- $1
  a=$((10#$1)) b=$((10#$2)) c=$((10#$3)) d=$((10#$4))
  printf '%s' "$(((a << 24) | (b << 16) | (c << 8) | d))"
}

# Rango IPv4 en notación CIDR (cualquier prefijo).
cidr_formato() {
  local ip=${1%/*} bits=${1#*/}
  if [ "$ip" = "$1" ] || ! ipv4_valida "$ip"; then return 1; fi
  case "$bits" in '' | *[!0-9]*) return 1 ;; esac
  [ "$bits" -le 32 ]
}

# Subred utilizable para la red interna: ni enorme ni sin sitio para el motor.
cidr_valido() {
  cidr_formato "$1" && [ "${1#*/}" -ge 8 ] && [ "${1#*/}" -le 29 ]
}

# ¿Se solapan dos rangos IPv4 en notación CIDR?
cidr_solapan() {
  local a=$1 b=$2 ma mb m
  ma=${a#*/}
  mb=${b#*/}
  m=$((ma < mb ? ma : mb))
  [ "$(($(ipv4_num "${a%/*}") >> (32 - m)))" = "$(($(ipv4_num "${b%/*}") >> (32 - m)))" ]
}

# ¿Está la IP dentro del rango?
ip_en_cidr() { cidr_solapan "$1/32" "$2"; }

# Línea CLAVE='valor' de deploy/.env. Entre comillas simples, Compose no
# interpreta «$», «#» ni espacios; a cambio, el valor no puede contener una
# comilla simple ni saltos de línea (no hay forma de escaparlos).
linea_env() {
  case "$2" in
    *\'*) fallo "El valor de $1 contiene una comilla simple, que deploy/.env no admite." ;;
  esac
  if tiene_control "$2"; then fallo "El valor de $1 contiene caracteres de control."; fi
  printf "%s='%s'\n" "$1" "$2"
}

# jq del sistema o, si no está instalado, el de su imagen oficial.
jqr() {
  if tiene jq; then
    jq "$@"
  else
    docker run --rm -i "$IMAGEN_JQ" "$@"
  fi
}

# Petición HTTP con las credenciales por la entrada estándar (-K -): ni el
# token ni la contraseña aparecen en la lista de procesos.
#   peticion_http <cabecera de autorización> <método> <url> [cuerpo JSON]
peticion_http() {
  local auth=$1 metodo=$2 url=$3 cuerpo=${4:-} salida
  salida=$(
    {
      if [ -n "$auth" ]; then printf 'header = "%s"\n' "$(escapar_curl "$auth")"; fi
      if [ -n "$cuerpo" ]; then
        printf 'header = "Content-Type: application/json"\n'
        printf 'data = "%s"\n' "$(escapar_curl "$cuerpo")"
      fi
    } | curl -sS --max-time 30 -X "$metodo" -w '\n%{http_code}' -K - "$url" 2>/dev/null
  ) || {
    RESP_CODE="000"
    RESP_BODY=""
    return 0
  }
  RESP_CODE=${salida##*$'\n'}
  RESP_BODY=${salida%$'\n'*}
}

cf_api() { peticion_http "Authorization: Bearer $CF_TOKEN" "$1" "${MAILWAY_CLOUDFLARE_API:-https://api.cloudflare.com/client/v4}$2" "${3:-}"; }
sky_api() { peticion_http "Authorization: Bearer $SKYWAY_TOKEN" "$1" "$SKYWAY_URL$2" "${3:-}"; }

# API de gestión del motor desde un contenedor efímero en la red interna: el
# puerto 8080 del motor no está publicado en el host.
motor_api() {
  local metodo=$1 ruta=$2 cuerpo=${3:-}
  {
    printf 'user = "admin:%s"\n' "$(escapar_curl "$STALWART_ADMIN_PASSWORD")"
    if [ -n "$cuerpo" ]; then
      printf 'header = "Content-Type: application/json"\n'
      printf 'data = "%s"\n' "$(escapar_curl "$cuerpo")"
    fi
  } | docker run -i --rm --network mailway-internal "$IMAGEN_CURL" \
    -sS --max-time 30 -X "$metodo" -K - "http://mailway-mail:8080$ruta"
}

# Operación «insert» de /api/settings con los pares clave valor indicados.
motor_op_insertar() {
  local valores="" primero=1
  while [ $# -gt 1 ]; do
    if [ "$primero" = 0 ]; then valores+=","; fi
    primero=0
    valores+=$(printf '["%s","%s"]' "$(json_escape "$1")" "$(json_escape "$2")")
    shift 2
  done
  printf '{"type":"insert","prefix":null,"values":[%s],"assert_empty":false}' "$valores"
}

# Inserta ajustes (pares clave valor) en el motor y lo recarga. Devuelve 1 si
# el motor informa de errores.
motor_ajustes() { motor_cambios "[$(motor_op_insertar "$@")]"; }

# Aplica en el motor una lista JSON de operaciones de /api/settings (las
# procesa en orden y se detiene en la primera que falla) y lo recarga.
# Devuelve 1 si el motor informa de errores.
motor_cambios() {
  local respuesta errores
  respuesta=$(motor_api POST /api/settings "$1") || return 1
  if ! printf '%s' "$respuesta" | grep -q '"data"'; then
    # El motor no repite los valores en sus errores, pero el token de
    # Cloudflare nunca debe acabar en pantalla: se tapa por si acaso.
    if [ -n "$CF_TOKEN" ]; then respuesta=${respuesta//"$CF_TOKEN"/•••}; fi
    aviso "El motor ha rechazado los ajustes: $respuesta"
    return 1
  fi
  respuesta=$(motor_api GET /api/reload) || return 1
  errores=$(printf '%s' "$respuesta" | jqr -r '(.data.errors // {}) | to_entries | map("\(.key): \(.value)") | join("; ")' 2>/dev/null || true)
  if [ -n "$CF_TOKEN" ]; then errores=${errores//"$CF_TOKEN"/•••}; fi
  if [ -n "$errores" ]; then
    aviso "El motor se ha recargado con errores: $errores"
    return 1
  fi
  return 0
}

# Cuerpo de una petición de gestión de Stalwart 0.16 (JMAP en /jmap) con las
# llamadas $1, una lista JSON. Sin la capacidad urn:stalwart:jmap en «using»,
# los métodos x:… no existen.
jmap_cuerpo() { printf '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":%s}' "$1"; }

# Petición JMAP a la gestión del motor 0.16, como motor_api: desde un
# contenedor efímero en la red interna y con la credencial por la entrada
# estándar de curl. Deja la respuesta en RESP_CODE y RESP_BODY. Los errores
# de cada llamada llegan con HTTP 200 (RFC 8620): hay que mirar el cuerpo.
#   jmap_motor <cuerpo> [host del motor en la red interna]
jmap_motor() {
  local salida
  salida=$(
    {
      printf 'user = "admin:%s"\n' "$(escapar_curl "$STALWART_ADMIN_PASSWORD")"
      printf 'header = "Content-Type: application/json"\n'
      printf 'data = "%s"\n' "$(escapar_curl "$1")"
    } | docker run -i --rm --network mailway-internal "$IMAGEN_CURL" \
      -sS --max-time 60 -X POST -w '\n%{http_code}' -K - "http://${2:-mailway-mail}:8080/jmap" 2>/dev/null
  ) || {
    RESP_CODE="000"
    RESP_BODY=""
    return 0
  }
  RESP_CODE=${salida##*$'\n'}
  RESP_BODY=${salida%$'\n'*}
}

# Primer error de una respuesta JMAP (de la petición o de una llamada), o nada.
jmap_error() {
  if [ "$RESP_CODE" != 200 ]; then
    printf 'HTTP %s' "$RESP_CODE"
    return 0
  fi
  campo_json 'first((.methodResponses // [])[] | select(.[0] == "error") | .[1] | "\(.type)\(if .description then ": \(.description)" else "" end)") // empty'
}

# Imagen (con su versión exacta) de un compose: la que mantiene Dependabot.
#   imagen_compose <fichero> <inicio de la imagen, p. ej. python:>
imagen_compose() {
  sed -n -E "s#^[[:space:]]*image:[[:space:]]*($2[^[:space:]]+)[[:space:]]*\$#\1#p" "$1" | head -n 1
}

# Cambia (o añade) claves de deploy/.env sin tocar las demás: lo usan las
# órdenes del motor, que no tienen todos los datos de una instalación para
# reescribirlo entero. Un valor vacío quita la clave. Se escribe aparte y se
# renombra: un corte a medias no deja un fichero roto.
#   fijar_en_env CLAVE valor [CLAVE valor…]
fijar_en_env() {
  local tmp linea clave umask_previa i
  local -a pares=("$@")
  umask_previa=$(umask)
  umask 077
  tmp=$(mktemp "$(dirname "$ENV_FILE")/.env.XXXXXX")
  ENV_TMP=$tmp
  {
    while IFS= read -r linea || [ -n "$linea" ]; do
      clave=${linea%%=*}
      for ((i = 0; i < ${#pares[@]}; i += 2)); do
        if [ "$clave" = "${pares[i]}" ]; then continue 2; fi
      done
      printf '%s\n' "$linea"
    done <"$ENV_FILE"
    for ((i = 0; i < ${#pares[@]}; i += 2)); do
      if [ -n "${pares[i + 1]}" ]; then linea_env "${pares[i]}" "${pares[i + 1]}"; fi
    done
  } >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  ENV_TMP=""
  umask "$umask_previa"
}

# Estado de salud (o de ejecución, si no tiene healthcheck) de un contenedor.
# Estado de un contenedor (healthy, running, exited…) o «ausente» si no existe.
# Por un objeto que no encuentra, Docker escribe una línea vacía además del
# error: «ausente» va por el código de salida y nunca detrás de esa salida (con
# «… || printf ausente» quedaba «\nausente», que nadie reconocía, y la
# comprobación revisaba un extractor que no existe y fallaba).
estado_contenedor() {
  local estado
  estado=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null) ||
    estado=""
  estado=${estado//[[:space:]]/}
  printf '%s' "${estado:-ausente}"
}

# ¿Está sano el motor? Si acaba de arrancar (su comprobación de salud aún
# dice «starting»: tras una actualización o un reinicio), espera a que
# termine, como mucho 2 minutos, antes de darlo por enfermo.
motor_sano_tras_arrancar() {
  local t=0
  while [ "$(estado_contenedor mailway-mail)" = starting ] && [ "$t" -lt 120 ]; do
    sleep 3
    t=$((t + 3))
  done
  [ "$(estado_contenedor mailway-mail)" = healthy ]
}

esperar_sano() {
  local contenedor=$1 max=$2 t=0 estado
  while [ "$t" -lt "$max" ]; do
    estado=$(estado_contenedor "$contenedor")
    case "$estado" in
      healthy) return 0 ;;
      running) return 0 ;;
    esac
    sleep 3
    t=$((t + 3))
  done
  return 1
}

# ¿Resuelve el nombre a la IP en los resolutores públicos? (DNS sobre HTTPS)
# Un resolutor que no contesta (red filtrada) no cuenta; los que contestan
# deben dar todos la IP esperada, y al menos uno tiene que contestar.
# Devuelve 0 si es así, 1 si uno da otra cosa (sus IP quedan en DNS_LEIDAS) y
# 2 si no contesta ninguno.
DNS_LEIDAS=""
resuelve_a() {
  local nombre=$1 ip=$2 servidor respuesta contestados=0
  DNS_LEIDAS=""
  for servidor in "https://cloudflare-dns.com/dns-query" "https://dns.google/resolve"; do
    respuesta=$(curl -fsS --max-time 8 -H 'accept: application/dns-json' "$servidor?name=$nombre&type=A" 2>/dev/null) ||
      continue
    contestados=$((contestados + 1))
    if ! printf '%s' "$respuesta" | grep -Fq "\"data\":\"$ip\""; then
      DNS_LEIDAS=$(printf '%s' "$respuesta" | grep -o '"data":"[0-9.]*"' | sed 's/^"data":"//; s/"$//' | tr '\n' ' ' || true)
      DNS_LEIDAS=${DNS_LEIDAS% }
      return 1
    fi
  done
  [ "$contestados" -gt 0 ] || return 2
}

# ¿Sale el servidor a Internet por el puerto 25? (Muchos proveedores lo
# bloquean por defecto, y sin él no se entrega correo a otros servidores.)
puerto25_abierto() { timeout 6 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null; }

# Compose da prioridad al entorno sobre --env-file: sin quitarla, una
# LETSENCRYPT_EMAIL exportada para responder al instalador ganaría al valor
# elegido y guardado en deploy/.env. Por lo mismo, el motor (MAILWAY_MOTOR,
# que elige motor/<motor>/compose.yml) se pasa siempre: es el que ha decidido
# el instalador, nunca uno que llegue exportado. MAILWAY_COMPOSE_EXTRA añade
# un fichero que se aplica encima (ajustes locales; la prueba de la pila de la
# CI lo usa para la CA de laboratorio). Con Bulwark activo (y solo entonces),
# el perfil «bulwark», y lo mismo con el traslado: así cualquier «up» lo levanta y ninguno lo crea sin
# que se haya pedido.
compose() {
  local ficheros=(-f "$COMPOSE_MAIL")
  if [ "$CON_SKYWAY" = 0 ]; then ficheros=(-f "$COMPOSE_SOLO"); fi
  if [ -n "${MAILWAY_COMPOSE_EXTRA:-}" ]; then ficheros+=(-f "$MAILWAY_COMPOSE_EXTRA"); fi
  if bulwark_activo; then ficheros+=(--profile bulwark); fi
  if traslado_activo; then ficheros+=(--profile traslado); fi
  env -u LETSENCRYPT_EMAIL MAILWAY_MOTOR="${MOTOR:-$MOTOR_015}" docker compose --env-file "$ENV_FILE" "${ficheros[@]}" "$@"
}

# Compose sin su barra de progreso; la salida completa solo si falla.
compose_q() {
  local salida
  if ! salida=$(compose "$@" 2>&1); then
    printf '%s\n' "$salida" >&2
    return 1
  fi
}

puerto_ocupado_por_otro() {
  local puerto=$1 duenos
  tiene ss || return 1
  if [ -z "$(ss -ltnH "sport = :$puerto" 2>/dev/null)" ]; then return 1; fi
  # Ocupado por un contenedor de Mailway (reinstalación): no es un conflicto.
  duenos=$(docker ps --filter "publish=$puerto" --format '{{.Names}}' 2>/dev/null || true)
  if [ -n "$duenos" ] && ! printf '%s\n' "$duenos" | grep -qv '^mailway-'; then return 1; fi
  return 0
}

# ------------------------------------------------------------ comprobaciones --

comprobaciones_previas() {
  titulo "Comprobaciones previas"
  local falta=""
  for cmd in docker curl od grep sed awk timeout; do
    if ! tiene "$cmd"; then falta+=" $cmd"; fi
  done
  if [ -n "$falta" ]; then fallo "Faltan herramientas:$falta. Instálalas y vuelve a ejecutar el instalador."; fi
  docker info >/dev/null 2>&1 || fallo "No se puede conectar con Docker. Ejecuta la orden como root (sudo) o con un usuario del grupo docker."
  docker compose version >/dev/null 2>&1 || fallo "Falta Docker Compose v2 («docker compose»). Instala el plugin docker-compose-plugin."
  ok "Docker y Docker Compose v2 disponibles."

  if [ "$CON_SKYWAY" = 1 ]; then
    if [ "$(docker inspect -f '{{.State.Running}}' skyway-traefik 2>/dev/null || true)" != "true" ]; then
      fallo "No está en marcha el Traefik de Skyway (contenedor skyway-traefik). Arranca Skyway o usa --sin-skyway."
    fi
    docker network inspect skyway-edge >/dev/null 2>&1 ||
      fallo "No existe la red skyway-edge de Skyway. Arranca Skyway o usa --sin-skyway."
    ok "Skyway detectado (Traefik y red skyway-edge)."
    # Let's Encrypt rechaza los contactos de example.com: con el valor por
    # defecto del compose de Skyway, Traefik no obtiene ningún certificado
    # (tampoco los del webmail y del servidor de correo).
    # Sin el flag (configuración por fichero) no se puede saber: no se avisa.
    local correo_le
    correo_le=$(docker inspect -f '{{json .Config.Cmd}}' skyway-traefik 2>/dev/null |
      grep -o 'acme\.email=[^",]*' | head -n 1 || true)
    if [ -n "$correo_le" ]; then
      correo_le=${correo_le#acme.email=}
      case "$correo_le" in
        '' | *@example.com | *@example.org | *@example.net)
          aviso "El Traefik de Skyway no tiene un correo válido para Let's Encrypt («${correo_le:-vacío}»): no obtendrá certificados."
          aviso "Define LETSENCRYPT_EMAIL en el fichero .env de Skyway y ejecuta «docker compose up -d traefik» en su carpeta."
          ;;
      esac
    fi
  fi

  local puerto ocupados=""
  for puerto in 25 465 587 993 4190; do
    if puerto_ocupado_por_otro "$puerto"; then ocupados+=" $puerto"; fi
  done
  if [ -n "$ocupados" ]; then
    fallo "Puertos de correo ocupados por otro programa:$ocupados. Libéralos (p. ej. postfix o exim del sistema) y vuelve a ejecutar el instalador."
  fi
  if tiene ss; then ok "Puertos 25, 465, 587, 993 y 4190 libres."; else aviso "Sin «ss» no se pueden comprobar los puertos."; fi

  if puerto25_abierto; then
    RESUMEN_P25="abierto"
    ok "Puerto 25 de salida abierto."
  else
    RESUMEN_P25="BLOQUEADO"
    aviso "El puerto 25 de salida parece bloqueado: sin él no se entrega correo a otros servidores. Solicita al proveedor que lo desbloquee."
  fi
}

# -------------------------------------------------------------- configuración --

detectar_ip() {
  local ip=""
  ip=$(curl -4 -fsS --max-time 8 https://api.ipify.org 2>/dev/null || true)
  if ! ipv4_valida "$ip"; then
    ip=$(curl -4 -fsS --max-time 8 https://ipv4.icanhazip.com 2>/dev/null | tr -d '[:space:]' || true)
  fi
  if ipv4_valida "$ip"; then printf '%s' "$ip"; fi
}

# Nombre de un servicio de la plataforma: el indicado (variable o deploy/.env)
# o, sin él, <prefijo>.<dominio>. El servidor de correo cuelga directamente
# del dominio base (un solo nivel: el panel deduce de él el dominio de la
# autoconfiguración, y su MX, su PTR y su certificado van con él). El webmail
# y el panel pueden estar en otro dominio (webmail.nubimio.com y
# mailway.nubimio.com con el servidor en mail.otrodominio.es): nada se deduce
# de sus nombres; solo tienen que ser nombres válidos. El de la ejecución
# anterior se conserva si cuelga del dominio base o de otro dominio; si
# colgaba del dominio base anterior (<dominio anterior>) y este cambia, pasa
# al nuevo con los demás.
#   elegir_host <variable> <prefijo> <indicado> <nombre de la variable> <anterior> [<dominio anterior>]
elegir_host() {
  local __var=$1 prefijo=$2 indicado=$3 variable=$4 previo=$5 dominio_prev=${6:-} host
  if [ -z "$indicado" ] && [ "$prefijo" != mail ] && [ -n "$dominio_prev" ] && [ "$dominio_prev" != "$DOMINIO" ]; then
    case "$previo" in "$dominio_prev" | *".$dominio_prev") previo="" ;; esac
  fi
  host=$(printf '%s' "${indicado:-$previo}" | tr '[:upper:]' '[:lower:]')
  if [ -n "$host" ] && ! host_valido "$host"; then
    if [ -n "$indicado" ]; then aviso "Se ignora $variable=«$indicado»: no es un nombre válido."; fi
    host=""
  elif [ "$prefijo" = mail ] && [ -n "$host" ] && [ "${host#*.}" != "$DOMINIO" ]; then
    if [ -n "$indicado" ]; then
      aviso "Se ignora $variable=«$indicado»: debe ser un nombre directamente bajo $DOMINIO."
    fi
    host=""
  fi
  printf -v "$__var" '%s' "${host:-$prefijo.$DOMINIO}"
}

recoger_datos() {
  titulo "Datos de la instalación"
  if [ "$ACTUALIZAR" = 1 ] && [ ! -f "$ENV_FILE" ]; then
    fallo "No existe $ENV_FILE: no hay nada que actualizar. Ejecuta el instalador sin --actualizar."
  fi

  retomar_adopcion_pendiente

  local mail_prev dominio_def
  mail_prev=$(leer_env MAIL_HOSTNAME)
  # Sin deploy/.env (panel creado a mano en Skyway), los nombres que ya usa.
  mail_prev=${mail_prev:-$(valor_panel MAILWAY_MAIL_HOSTNAME)}
  dominio_def=${MAILWAY_DOMINIO:-}
  # Los nombres cuelgan de un solo nivel bajo el dominio base: quitar la
  # primera etiqueta lo recupera también con un nombre propio (correo.x.com).
  if [ -z "$dominio_def" ] && [ -n "$mail_prev" ]; then dominio_def=${mail_prev#*.}; fi
  preguntar DOMINIO "Dominio base de la plataforma (p. ej. miempresa.com)" "$dominio_def"
  DOMINIO=$(printf '%s' "$DOMINIO" | tr '[:upper:]' '[:lower:]' | sed 's/^[.]*//; s/[.]*$//')
  host_valido "$DOMINIO" ||
    fallo "Dominio no válido: «$DOMINIO». Indica un dominio como miempresa.com (variable MAILWAY_DOMINIO)."

  local webmail_prev panel_prev
  webmail_prev=$(leer_env WEBMAIL_HOSTNAME)
  webmail_prev=${webmail_prev:-$(host_de_url "$(valor_panel MAILWAY_WEBMAIL_URL)")}
  panel_prev=$(leer_env PANEL_HOSTNAME)
  panel_prev=${panel_prev:-$PANEL_EXISTENTE_HOST}
  elegir_host MAIL_HOSTNAME mail "${MAILWAY_MAIL_HOST:-}" MAILWAY_MAIL_HOST "$mail_prev"
  elegir_host WEBMAIL_HOSTNAME webmail "${MAILWAY_WEBMAIL_HOST:-}" MAILWAY_WEBMAIL_HOST "$webmail_prev" "${mail_prev#*.}"
  elegir_host PANEL_HOSTNAME panel "${MAILWAY_PANEL_HOST:-}" MAILWAY_PANEL_HOST "$panel_prev" "${mail_prev#*.}"
  if [ -n "$PANEL_EXISTENTE_HOST" ] && [ "$PANEL_HOSTNAME" != "$PANEL_EXISTENTE_HOST" ]; then
    info "El panel también se publicará en $PANEL_HOSTNAME (hoy está en $PANEL_EXISTENTE_HOST, que se conserva)."
  fi
  if [ "$MAIL_HOSTNAME" = "$WEBMAIL_HOSTNAME" ] || [ "$MAIL_HOSTNAME" = "$PANEL_HOSTNAME" ] ||
    [ "$WEBMAIL_HOSTNAME" = "$PANEL_HOSTNAME" ]; then
    fallo "El servidor de correo, el webmail y el panel necesitan tres nombres distintos."
  fi
  info "Servidor de correo: $MAIL_HOSTNAME"
  info "Webmail:            $WEBMAIL_HOSTNAME"
  info "Panel:              $PANEL_HOSTNAME"
  elegir_webmail_anterior
  confirmar_cambio_de_nombres "$mail_prev" "$webmail_prev" "$panel_prev"

  local marca_def
  marca_def=${MAILWAY_MARCA:-$(leer_env MAILWAY_BRAND)}
  preguntar MARCA "Nombre del servicio que verán los usuarios del webmail" "${marca_def:-Webmail}"
  # Sin comillas, «$», barras ni caracteres de control: el valor acaba en
  # deploy/.env (que interpreta Compose) y en la configuración del webmail.
  MARCA=$(printf '%s' "$MARCA" | tr -d "'\"\$\\\\\`" | tr -d '[:cntrl:]')
  MARCA=${MARCA:0:60}
  MARCA=${MARCA:-Webmail}

  local correo_def
  correo_def=${LETSENCRYPT_EMAIL:-$(leer_env LETSENCRYPT_EMAIL)}
  preguntar LE_EMAIL "Correo de contacto para Let's Encrypt" "${correo_def:-postmaster@$DOMINIO}"
  correo_valido "$LE_EMAIL" || fallo "Correo no válido: «$LE_EMAIL» (variable LETSENCRYPT_EMAIL)."
  case "$LE_EMAIL" in
    *@example.com | *@example.org | *@example.net) fallo "Let's Encrypt rechaza los correos de ${LE_EMAIL#*@}: indica uno real (variable LETSENCRYPT_EMAIL)." ;;
  esac
  if [ "$CON_SKYWAY" = 1 ]; then elegir_correo_admin "$LE_EMAIL"; fi

  elegir_ip

  INTERNAL_SUBNET=${MAILWAY_INTERNAL_SUBNET:-$(leer_env MAILWAY_INTERNAL_SUBNET)}
  INTERNAL_SUBNET=${INTERNAL_SUBNET:-10.203.53.0/24}
  MAIL_INTERNAL_IP=${MAILWAY_MAIL_INTERNAL_IP:-$(leer_env MAILWAY_MAIL_INTERNAL_IP)}
  MAIL_INTERNAL_IP=${MAIL_INTERNAL_IP:-10.203.53.10}
  comprobar_subred
  elegir_resolutor

  if [ "$CON_SKYWAY" = 1 ]; then
    TRAEFIK_ACME_VOLUME=$(docker inspect skyway-traefik \
      -f '{{range .Mounts}}{{if eq .Destination "/letsencrypt"}}{{.Name}}{{end}}{{end}}' 2>/dev/null || true)
    SKYWAY_DIR=${SKYWAY_DIR:-$(docker inspect skyway-traefik \
      -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)}
    if [ -n "$TRAEFIK_ACME_VOLUME" ]; then ok "Volumen de certificados de Traefik: $TRAEFIK_ACME_VOLUME"; fi
    if [ -n "$SKYWAY_DIR" ]; then ok "Carpeta de Skyway: $SKYWAY_DIR"; fi
  else
    TRAEFIK_ACME_VOLUME=""
    SKYWAY_DIR=""
  fi
}

# El nombre anterior del webmail general que aún se redirige al nuevo (de
# deploy/.env). Se olvida si ya no sirve: es el nombre actual (se ha vuelto
# atrás), coincide con otro de la plataforma o no es válido. Con
# MAILWAY_WEBMAIL_ANTERIOR=0 se retira a propósito (fin de la transición).
elegir_webmail_anterior() {
  WEBMAIL_ANTERIOR_DECIDIDO=1
  WEBMAIL_ANTERIOR=$(leer_env WEBMAIL_HOSTNAME_ANTERIOR | tr '[:upper:]' '[:lower:]')
  if [ "${MAILWAY_WEBMAIL_ANTERIOR:-}" = 0 ]; then
    if [ -n "$WEBMAIL_ANTERIOR" ]; then info "Se retira la redirección de $WEBMAIL_ANTERIOR (MAILWAY_WEBMAIL_ANTERIOR=0)."; fi
    WEBMAIL_ANTERIOR=""
  fi
  case "$WEBMAIL_ANTERIOR" in
    "" | "$WEBMAIL_HOSTNAME" | "$MAIL_HOSTNAME" | "$PANEL_HOSTNAME") WEBMAIL_ANTERIOR="" ;;
    *) host_valido "$WEBMAIL_ANTERIOR" || WEBMAIL_ANTERIOR="" ;;
  esac
}

# Añade un campo a lo que el panel debe adoptar del entorno (identidad.js).
anadir_adopcion() {
  case ",$ADOPTAR_EN_PANEL," in
    *",$1,"*) ;;
    *) ADOPTAR_EN_PANEL="${ADOPTAR_EN_PANEL:+$ADOPTAR_EN_PANEL,}$1" ;;
  esac
}

# Un cambio de nombres o de IP confirmado en una ejecución anterior que el
# panel no llegó a adoptar (falló algo después de escribir deploy/.env, el
# despliegue del panel no terminó…). deploy/.env ya tiene los valores nuevos,
# así que esta ejecución no vería ningún cambio: sin esto, el panel se
# quedaba con los anteriores y el emparejado devolvía el motor al nombre viejo.
retomar_adopcion_pendiente() {
  local pendiente parte partes=()
  pendiente=$(leer_env MAILWAY_ADOPCION_PENDIENTE)
  [ -n "$pendiente" ] || return 0
  IFS=, read -ra partes <<<"$pendiente"
  for parte in "${partes[@]}"; do
    case "$parte" in servidor | webmail | panel | ip) anadir_adopcion "$parte" ;; esac
  done
  if [ -n "$ADOPTAR_EN_PANEL" ]; then
    info "Pendiente de una ejecución anterior: que el panel adopte los valores nuevos ($ADOPTAR_EN_PANEL)."
  fi
}

# El panel ya ha adoptado los valores nuevos: se borra lo pendiente de
# deploy/.env sin tocar nada más (también con --emparejar, que no lo vuelve a
# escribir entero). Mismo cuidado que escribir_env: copia con permisos 600 y
# sustitución atómica.
olvidar_adopcion_pendiente() {
  local tmp linea umask_previa
  ADOPTAR_EN_PANEL=""
  if [ ! -f "$ENV_FILE" ] || ! grep -q '^MAILWAY_ADOPCION_PENDIENTE=' "$ENV_FILE"; then return 0; fi
  umask_previa=$(umask)
  umask 077
  tmp=$(mktemp "$(dirname "$ENV_FILE")/.env.XXXXXX")
  ENV_TMP=$tmp
  while IFS= read -r linea || [ -n "$linea" ]; do
    case "$linea" in
      MAILWAY_ADOPCION_PENDIENTE=* | "$COMENTARIO_ADOPCION") ;;
      *) printf '%s\n' "$linea" ;;
    esac
  done <"$ENV_FILE" >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  ENV_TMP=""
  umask "$umask_previa"
}

# Los nombres de la plataforma cambian respecto a los de la ejecución
# anterior (deploy/.env o, sin él, el panel que ya despliega Skyway): otro
# dominio base o MAILWAY_*_HOST distintos. Es una operación con consecuencias
# para todos los clientes, así que se resume y se pide confirmación expresa:
# con terminal se pregunta (por defecto, no) y sin terminal hace falta
# MAILWAY_CAMBIAR_NOMBRES=1. Se pregunta antes de escribir nada.
#   confirmar_cambio_de_nombres <correo anterior> <webmail anterior> <panel anterior>
confirmar_cambio_de_nombres() {
  local mail_prev webmail_prev panel_prev cambia_mail=0 cambia_webmail=0 cambia_panel=0
  # Las variables de un panel creado a mano pueden llevar mayúsculas.
  mail_prev=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  webmail_prev=$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')
  panel_prev=$(printf '%s' "$3" | tr '[:upper:]' '[:lower:]')
  if [ -n "$mail_prev" ] && [ "$mail_prev" != "$MAIL_HOSTNAME" ]; then cambia_mail=1; fi
  if [ -n "$webmail_prev" ] && [ "$webmail_prev" != "$WEBMAIL_HOSTNAME" ]; then cambia_webmail=1; fi
  if [ -n "$panel_prev" ] && [ "$panel_prev" != "$PANEL_HOSTNAME" ]; then cambia_panel=1; fi
  if [ "$((cambia_mail + cambia_webmail + cambia_panel))" = 0 ]; then return 0; fi

  titulo "Cambio de los nombres de la plataforma"
  if [ "$cambia_mail" = 1 ]; then info "Servidor de correo: $mail_prev → $MAIL_HOSTNAME"; fi
  if [ "$cambia_webmail" = 1 ]; then info "Webmail:            $webmail_prev → $WEBMAIL_HOSTNAME"; fi
  if [ "$cambia_panel" = 1 ]; then info "Panel:              $panel_prev → $PANEL_HOSTNAME"; fi
  info "Lo que supone:"
  if [ "$cambia_mail" = 1 ]; then
    info "  - El motor pasa a anunciarse como $MAIL_HOSTNAME y su certificado de IMAP y SMTP, a ese nombre."
    info "  - Los dominios de correo de todos los clientes tendrán que apuntar su MX (y su autoconfiguración)"
    info "    a $MAIL_HOSTNAME: el panel los mostrará pendientes de DNS hasta que se cambien."
    info "  - Los programas de correo configurados con $mail_prev dejarán de aceptar el certificado: hay que"
    info "    volver a configurarlos (los enlaces de configuración del panel ya llevarán el nombre nuevo)."
    info "  - El DNS inverso (PTR) de la IP debe pasar a $MAIL_HOSTNAME (panel del proveedor del servidor)."
  fi
  if [ "$cambia_webmail" = 1 ]; then
    if [ "$webmail_prev" = "$MAIL_HOSTNAME" ] || [ "$webmail_prev" = "$PANEL_HOSTNAME" ]; then
      info "  - El webmail pasa a $WEBMAIL_HOSTNAME."
    else
      info "  - El webmail pasa a $WEBMAIL_HOSTNAME y $webmail_prev sigue respondiendo con una redirección al nuevo"
      info "    (mientras su registro A apunte aquí; se retira con MAILWAY_WEBMAIL_ANTERIOR=0)."
    fi
  fi
  if [ "$cambia_panel" = 1 ]; then
    if [ "$CON_SKYWAY" = 1 ]; then
      info "  - El panel se publica también en $PANEL_HOSTNAME ($panel_prev se conserva en Skyway)."
    else
      info "  - El panel pasa a $PANEL_HOSTNAME y $panel_prev deja de responder."
    fi
  fi
  info "  - Los nombres nuevos necesitan su registro A hacia la IP del servidor (con Cloudflare, se crea automáticamente)."
  info "  - Ajustes del panel adopta los nombres nuevos, también si se han cambiado manualmente."
  if [ "$INTERACTIVO" = 1 ]; then
    confirmar "¿Cambiar los nombres de la plataforma?" n ||
      fallo "No se ha cambiado nada. Para conservar los nombres actuales, vuelve a ejecutar el instalador y acepta el dominio propuesto."
  elif [ "${MAILWAY_CAMBIAR_NOMBRES:-0}" != 1 ]; then
    fallo "Los nombres de la plataforma cambiarían (detalle arriba) y no se ha cambiado nada. Si es lo que quieres, repite con MAILWAY_CAMBIAR_NOMBRES=1; si no, sin MAILWAY_DOMINIO ni MAILWAY_*_HOST."
  fi
  if [ "$cambia_mail" = 1 ]; then
    MAIL_HOSTNAME_ANTERIOR=$mail_prev
    anadir_adopcion servidor
  fi
  if [ "$cambia_webmail" = 1 ]; then
    anadir_adopcion webmail
    # El nombre de antes sigue respondiendo y lleva al nuevo (compose,
    # «mailway-webmail-anterior»), salvo que lo ocupe otro servicio.
    if [ "$webmail_prev" != "$MAIL_HOSTNAME" ] && [ "$webmail_prev" != "$PANEL_HOSTNAME" ] && host_valido "$webmail_prev"; then
      WEBMAIL_ANTERIOR=$webmail_prev
    fi
  fi
  if [ "$cambia_panel" = 1 ]; then anadir_adopcion panel; fi
  ok "Se cambian los nombres de la plataforma."
}

# ¿Tiene el servidor esa IP en alguna de sus interfaces? (Varias IP: puede
# salir a Internet por otra y la guardada seguir siendo suya.)
ip_local() {
  tiene ip || return 1
  ip -4 -o addr show 2>/dev/null | awk -v ip="$1" '{ split($4, a, "/"); if (a[1] == ip) hay = 1 } END { exit !hay }'
}

# IPv4 pública. La guardada (deploy/.env o, sin él, la del panel) se compara
# con la detectada: tras una mudanza o si el proveedor cambia la IP, reutilizar
# la guardada en silencio dejaba el DNS, el PTR y el panel con la de otro
# servidor. Con terminal se propone la detectada; sin terminal el instalador
# se detiene, salvo que MAILWAY_IP la indique. Una IP guardada que sigue
# siendo de una interfaz del servidor no se cambia (solo se avisa).
elegir_ip() {
  local guardada def
  guardada=$(leer_env MAILWAY_PUBLIC_IP)
  guardada=${guardada:-$(valor_panel MAILWAY_PUBLIC_IP)}
  if [ -n "${MAILWAY_IP:-}" ]; then
    def=$MAILWAY_IP
  else
    IP_DETECTADA=$(detectar_ip)
    def=${guardada:-$IP_DETECTADA}
    if [ -z "$IP_DETECTADA" ]; then
      if [ -n "$guardada" ]; then info "No se ha podido detectar la IP pública: se usa la guardada ($guardada)."; fi
    elif [ -n "$guardada" ] && [ "$guardada" != "$IP_DETECTADA" ]; then
      if ip_local "$guardada"; then
        aviso "El servidor sale a Internet con $IP_DETECTADA, no con $guardada (que sigue siendo suya): el PTR y el SPF deben ser los de la IP de salida."
      elif [ "$INTERACTIVO" = 1 ]; then
        aviso "La IP guardada ($guardada) no es la de este servidor, que sale a Internet con $IP_DETECTADA."
        info "Si el servidor ha cambiado de IP (mudanza, IP nueva del proveedor), usa la detectada."
        def=$IP_DETECTADA
      else
        fallo "La IP guardada ($guardada) no es la de este servidor, que sale a Internet con $IP_DETECTADA. No se ha cambiado nada: si el servidor ha cambiado de IP, repite con MAILWAY_IP=$IP_DETECTADA; si sale a Internet por otra IP y $guardada es la correcta, con MAILWAY_IP=$guardada."
      fi
    fi
  fi
  preguntar IP_PUBLICA "IPv4 pública del servidor" "$def"
  ipv4_valida "$IP_PUBLICA" || fallo "IPv4 no válida: «$IP_PUBLICA» (variable MAILWAY_IP)."
  if ip_en_cidr "$IP_PUBLICA" 10.0.0.0/8 || ip_en_cidr "$IP_PUBLICA" 172.16.0.0/12 ||
    ip_en_cidr "$IP_PUBLICA" 192.168.0.0/16 || ip_en_cidr "$IP_PUBLICA" 100.64.0.0/10 ||
    ip_en_cidr "$IP_PUBLICA" 127.0.0.0/8; then
    aviso "$IP_PUBLICA es una IP privada: el DNS, el SPF y el PTR necesitan la IP pública con la que el servidor sale a Internet."
  fi
  if [ -n "$guardada" ] && [ "$IP_PUBLICA" != "$guardada" ]; then
    info "La IP cambia de $guardada a $IP_PUBLICA: el panel la adopta y los registros A pasan a ella (con Cloudflare,"
    info "confirmándolo). Revisa el PTR de la IP nueva y el SPF de los dominios que incluyan la anterior de forma explícita."
    anadir_adopcion ip
  fi
  ok "IP pública: $IP_PUBLICA"
}

# Correo de la cuenta de administración del panel que crea el emparejado con
# Skyway (solo si el panel aún no tiene ninguna). Por defecto, el de Let's
# Encrypt ($1) o el de una ejecución anterior.
elegir_correo_admin() {
  local def
  def=${MAILWAY_ADMIN_EMAIL:-$(leer_env MAILWAY_ADMIN_EMAIL)}
  preguntar ADMIN_EMAIL "Correo de la cuenta de administración del panel" "${def:-$1}"
  ADMIN_EMAIL=$(printf '%s' "$ADMIN_EMAIL" | tr '[:upper:]' '[:lower:]')
  correo_admin_valido "$ADMIN_EMAIL" || fallo "Correo no válido: «$ADMIN_EMAIL» (variable MAILWAY_ADMIN_EMAIL)."
}

# La red interna tiene subred fija (el motor la exime de su bloqueo
# automático). Si se solapa con otra red de Docker o con una ruta del
# servidor (VPN, red privada del proveedor), Docker no puede crearla o el
# tráfico hacia esa otra red se desviaría: se comprueba antes de tocar nada.
comprobar_subred() {
  cidr_valido "$INTERNAL_SUBNET" ||
    fallo "Subred interna no válida: «$INTERNAL_SUBNET» (variable MAILWAY_INTERNAL_SUBNET, p. ej. 10.203.53.0/24)."
  if ! { ipv4_valida "$MAIL_INTERNAL_IP" && ip_en_cidr "$MAIL_INTERNAL_IP" "$INTERNAL_SUBNET"; }; then
    fallo "La IP interna del motor «$MAIL_INTERNAL_IP» no pertenece a $INTERNAL_SUBNET (variable MAILWAY_MAIL_INTERNAL_IP)."
  fi
  case "$MAIL_INTERNAL_IP" in *.0 | *.1 | *.255)
    fallo "La IP interna del motor «$MAIL_INTERNAL_IP» está reservada (red, puerta de enlace o difusión). Usa p. ej. la .10." ;;
  esac

  # «nombre subred» de cada red de Docker con IPv4.
  local redes red subred ruta conflictos=""
  redes=$(docker network ls -q 2>/dev/null |
    xargs -r docker network inspect -f '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null |
    awk '{for (i = 2; i <= NF; i++) if ($i ~ /^[0-9.]+\/[0-9]+$/) print $1, $i}' || true)
  while read -r red subred; do
    if [ -z "$subred" ] || [ "$red" = "mailway-internal" ] || ! cidr_formato "$subred"; then continue; fi
    if cidr_solapan "$subred" "$INTERNAL_SUBNET"; then conflictos+=" red de Docker «$red» ($subred);"; fi
  done <<<"$redes"

  # Rutas del servidor que no son de una red de Docker (VPN, red privada).
  if tiene ip; then
    local subredes_docker
    subredes_docker=$(awk '{print $2}' <<<"$redes")
    while read -r ruta; do
      case "$ruta" in default | '' | */0) continue ;; esac
      [ "${ruta#*/}" = "$ruta" ] && ruta="$ruta/32"
      cidr_formato "$ruta" || continue
      if grep -Fqx "$ruta" <<<"$subredes_docker"; then continue; fi
      if cidr_solapan "$ruta" "$INTERNAL_SUBNET"; then conflictos+=" ruta del servidor $ruta;"; fi
    done < <(ip -4 route show 2>/dev/null | awk '{print $1}')
  fi

  if [ -n "$conflictos" ]; then
    fallo "La subred interna $INTERNAL_SUBNET se solapa con:${conflictos%;}. Elige otra libre con MAILWAY_INTERNAL_SUBNET y MAILWAY_MAIL_INTERNAL_IP (p. ej. 10.231.87.0/24 y 10.231.87.10)."
  fi
  ok "Subred interna $INTERNAL_SUBNET libre (motor en $MAIL_INTERNAL_IP)."
}

# IP del resolutor del motor si deploy/.env no la dice: la .53 de la red del
# motor o, si no cabe en la subred, la siguiente a la del motor.
ip_resolutor_por_defecto() {
  local base=${MAIL_INTERNAL_IP%.*} ultimo=${MAIL_INTERNAL_IP##*.} c
  for c in "$base.53" "$base.$((ultimo + 1))"; do
    case "$c" in *.0 | *.1 | *.255) continue ;; esac
    if [ "$c" != "$MAIL_INTERNAL_IP" ] && ipv4_valida "$c" && ip_en_cidr "$c" "$INTERNAL_SUBNET"; then
      printf '%s' "$c"
      return 0
    fi
  done
  printf '%s' "$base.53"
}

# Resolutores DNS del servidor (los que usaba el motor a través de Docker
# antes de tener el suyo): los de systemd-resolved, si los hay, sin los de
# 127.x (el propio servidor, que un contenedor no alcanza).
resolutores_del_servidor() {
  local f ip
  for f in /run/systemd/resolve/resolv.conf /etc/resolv.conf; do
    if [ -r "$f" ]; then awk '$1 == "nameserver" {print $2}' "$f"; fi
  done | awk '!/^127\./ && !visto[$0]++' | while read -r ip; do
    if ipv4_valida "$ip"; then printf '%s\n' "$ip"; fi
  done
}

# Resolutor DNS del motor (servicio mailway-dns, dns/unbound.conf): unbound
# recursivo en la red interna, para que las listas de bloqueo del filtro de
# correo no deseado respondan (bloquean a los resolutores públicos). El
# motor le pregunta primero y, si no responde o falla, a los dos de respaldo:
# los que usaba hasta ahora (los del servidor) y, si no hay, públicos.
elegir_resolutor() {
  local candidatos
  DNS_INTERNAL_IP=${MAILWAY_DNS_INTERNAL_IP:-$(leer_env MAILWAY_DNS_INTERNAL_IP)}
  DNS_INTERNAL_IP=${DNS_INTERNAL_IP:-$(ip_resolutor_por_defecto)}
  if ! { ipv4_valida "$DNS_INTERNAL_IP" && ip_en_cidr "$DNS_INTERNAL_IP" "$INTERNAL_SUBNET"; }; then
    fallo "La IP interna del resolutor DNS «$DNS_INTERNAL_IP» no pertenece a $INTERNAL_SUBNET (variable MAILWAY_DNS_INTERNAL_IP)."
  fi
  case "$DNS_INTERNAL_IP" in *.0 | *.1 | *.255)
    fallo "La IP interna del resolutor DNS «$DNS_INTERNAL_IP» está reservada (red, puerta de enlace o difusión). Usa p. ej. la .53." ;;
  esac
  if [ "$DNS_INTERNAL_IP" = "$MAIL_INTERNAL_IP" ]; then
    fallo "El resolutor DNS y el motor no pueden tener la misma IP interna ($MAIL_INTERNAL_IP): cambia MAILWAY_DNS_INTERNAL_IP."
  fi
  candidatos=$(resolutores_del_servidor; printf '%s\n' 1.1.1.1 8.8.8.8)
  DNS_RESPALDO=${MAILWAY_DNS_RESPALDO:-$(leer_env MAILWAY_DNS_RESPALDO)}
  DNS_RESPALDO=${DNS_RESPALDO:-$(sed -n 1p <<<"$candidatos")}
  DNS_RESPALDO_2=${MAILWAY_DNS_RESPALDO_2:-$(leer_env MAILWAY_DNS_RESPALDO_2)}
  DNS_RESPALDO_2=${DNS_RESPALDO_2:-$(grep -vxF -- "$DNS_RESPALDO" <<<"$candidatos" | sed -n 1p)}
  ipv4_valida "$DNS_RESPALDO" || fallo "Resolutor DNS de respaldo no válido: «$DNS_RESPALDO» (variable MAILWAY_DNS_RESPALDO)."
  ipv4_valida "$DNS_RESPALDO_2" || fallo "Resolutor DNS de respaldo no válido: «$DNS_RESPALDO_2» (variable MAILWAY_DNS_RESPALDO_2)."
  ok "Resolutor DNS del motor: mailway-dns ($DNS_INTERNAL_IP); de respaldo, $DNS_RESPALDO y $DNS_RESPALDO_2."
}

# ------------------------------------------------------- motor de correo --

nombre_motor() {
  case "$1" in
    "$MOTOR_1") printf 'Stalwart 1.x' ;;
    "$MOTOR_016") printf 'Stalwart 0.16' ;;
    *) printf 'Stalwart 0.15' ;;
  esac
}

# ¿Motor con la gestión por JMAP (0.16 o 1.x)? Los dos arrancan, se configuran
# y se comprueban igual (el panel traduce lo que cambia de nombre) y los dos
# admiten Bulwark. Sin argumento, el de la instalación (MOTOR).
motor_jmap() {
  case "${1-${MOTOR:-}}" in
    "$MOTOR_016" | "$MOTOR_1") return 0 ;;
    *) return 1 ;;
  esac
}

# Volúmenes de cada motor: el de la 0.15 (MAILWAY_MAIL_VOLUME, que también fija
# la detección de las instalaciones anteriores a la 1.0), los dos de la 0.16 y
# los dos de la 1.x (los que fija cada migración, o los de una instalación
# nueva). La 1.x no lee los de la 0.16: tiene los suyos.
volumen_015() { printf '%s' "${MAILWAY_MAIL_VOLUME:-mailway-mail-data}"; }
volumen_016_etc() { printf '%s' "${MAILWAY_STALWART_ETC_VOLUME:-mailway-stalwart-etc}"; }
volumen_016_datos() { printf '%s' "${MAILWAY_STALWART_DATA_VOLUME:-mailway-stalwart-data}"; }
volumen_1_etc() { printf '%s' "${MAILWAY_STALWART1_ETC_VOLUME:-mailway-stalwart1-etc}"; }
volumen_1_datos() { printf '%s' "${MAILWAY_STALWART1_DATA_VOLUME:-mailway-stalwart1-data}"; }
# Los del motor de la instalación (0.16 o 1.x).
volumen_etc_motor() { if [ "${MOTOR:-}" = "$MOTOR_1" ]; then volumen_1_etc; else volumen_016_etc; fi; }
volumen_datos_jmap() { if [ "${MOTOR:-}" = "$MOTOR_1" ]; then volumen_1_datos; else volumen_016_datos; fi; }

# Variables de deploy/.env de los motores con JMAP que solo cambian las
# órdenes del motor (y que escribir_env conserva): volúmenes de cada serie,
# fecha de cada migración, el estado de stalwart-migrate (la vuelta atrás de
# la 1.x a la 0.16) y si la 1.x añade los permisos nuevos a sus roles.
leer_env_motor() {
  MAILWAY_STALWART_ETC_VOLUME=$(leer_env MAILWAY_STALWART_ETC_VOLUME)
  MAILWAY_STALWART_DATA_VOLUME=$(leer_env MAILWAY_STALWART_DATA_VOLUME)
  MAILWAY_STALWART1_ETC_VOLUME=$(leer_env MAILWAY_STALWART1_ETC_VOLUME)
  MAILWAY_STALWART1_DATA_VOLUME=$(leer_env MAILWAY_STALWART1_DATA_VOLUME)
  MAILWAY_MOTOR_MIGRADO=$(leer_env MAILWAY_MOTOR_MIGRADO)
  MAILWAY_MOTOR_MIGRADO_1=$(leer_env MAILWAY_MOTOR_MIGRADO_1)
  MAILWAY_MIGRACION_ESTADO_VOLUME=$(leer_env MAILWAY_MIGRACION_ESTADO_VOLUME)
  MAILWAY_STALWART_PERMISOS_ROLES=$(leer_env MAILWAY_STALWART_PERMISOS_ROLES)
}

# Las fechas ISO se comparan como texto.
aviso_fin_soporte_015() {
  if [[ $(date -u +%F) < "$FIN_SOPORTE_015" ]]; then
    aviso "Stalwart 0.15 deja de recibir parches de seguridad el $FIN_SOPORTE_015_TEXTO. Para pasar a la 0.16 (y después a la 1.x), con vuelta atrás si algo falla: sudo mailway migrar-motor (sección 8.3 de docs/DESPLIEGUE-SKYWAY.md)."
  else
    aviso "Stalwart 0.15 ya no recibe parches de seguridad (desde el $FIN_SOPORTE_015_TEXTO). Pasa a la 0.16 (y después a la 1.x) cuanto antes, con vuelta atrás si algo falla: sudo mailway migrar-motor (sección 8.3 de docs/DESPLIEGUE-SKYWAY.md)."
  fi
}

# Serie de una imagen de Stalwart (vacío si no es ninguna conocida).
serie_de_imagen() {
  case "$1" in
    *stalwart:v0.15*) printf '%s' "$MOTOR_015" ;;
    *stalwart:v0.16*) printf '%s' "$MOTOR_016" ;;
    *stalwart:v1.*) printf '%s' "$MOTOR_1" ;;
  esac
}

# Motor de la instalación según deploy/.env. Sin valor (instalaciones de antes
# de la 0.16), el del contenedor del motor y, si no lo hay, la 0.15: la que
# tenían todas.
motor_configurado() {
  local m
  m=$(leer_env MAILWAY_MOTOR)
  case "$m" in
    "$MOTOR_015" | "$MOTOR_016" | "$MOTOR_1") printf '%s' "$m" ;;
    *)
      m=$(serie_de_imagen "$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail 2>/dev/null || true)")
      printf '%s' "${m:-$MOTOR_015}"
      ;;
  esac
}

# Elige el motor al instalar o actualizar:
#   1. El de deploy/.env, si lo dice (una actualización nunca lo cambia).
#   2. Si no, el de los datos que ya hay: un motor 0.15 (su volumen o su
#      contenedor) sigue en la 0.15; uno 0.16, en la 0.16, y uno 1.x, en la
#      1.x.
#   3. Sin datos de ningún motor, la instalación es nueva: la 1.x, salvo que
#      MAILWAY_MOTOR pida otro.
# MAILWAY_MOTOR solo elige en una instalación nueva: en una que ya existe,
# pedir otro motor se rechaza (el cambio es --migrar-motor, que copia los
# datos y vuelve atrás si falla).
elegir_motor() {
  local guardado entorno=${MAILWAY_MOTOR:-} hay015=0 hay016=0 hay1=0 series
  leer_env_motor
  case "$entorno" in
    '' | "$MOTOR_015" | "$MOTOR_016" | "$MOTOR_1") ;;
    *) fallo "MAILWAY_MOTOR debe ser $MOTOR_1, $MOTOR_016 o $MOTOR_015 (no «$entorno»)." ;;
  esac
  guardado=$(leer_env MAILWAY_MOTOR)
  case "$guardado" in
    '') ;;
    "$MOTOR_015" | "$MOTOR_016" | "$MOTOR_1") MOTOR=$guardado ;;
    *) fallo "MAILWAY_MOTOR no es válido en $ENV_FILE («$guardado»): debe ser $MOTOR_1, $MOTOR_016 o $MOTOR_015." ;;
  esac
  if [ -z "$MOTOR" ]; then
    case "$(serie_de_imagen "$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail 2>/dev/null || true)")" in
      "$MOTOR_015") hay015=1 ;;
      "$MOTOR_016") hay016=1 ;;
      "$MOTOR_1") hay1=1 ;;
    esac
    if docker volume inspect "$(volumen_015)" >/dev/null 2>&1; then hay015=1; fi
    if docker volume inspect "$(volumen_016_datos)" >/dev/null 2>&1; then hay016=1; fi
    if docker volume inspect "$(volumen_1_datos)" >/dev/null 2>&1; then hay1=1; fi
    if [ $((hay015 + hay016 + hay1)) -gt 1 ]; then
      series=""
      if [ "$hay015" = 1 ]; then series+=" MAILWAY_MOTOR='$MOTOR_015'"; fi
      if [ "$hay016" = 1 ]; then series+=" MAILWAY_MOTOR='$MOTOR_016'"; fi
      if [ "$hay1" = 1 ]; then series+=" MAILWAY_MOTOR='$MOTOR_1'"; fi
      fallo "Hay datos de más de un motor (${series# }) y $ENV_FILE no dice cuál usa esta instalación: indícalo con una de esas líneas en $ENV_FILE."
    elif [ "$hay015" = 1 ]; then
      MOTOR=$MOTOR_015
    elif [ "$hay016" = 1 ]; then
      MOTOR=$MOTOR_016
    elif [ "$hay1" = 1 ]; then
      MOTOR=$MOTOR_1
    else
      MOTOR=${entorno:-$MOTOR_1}
    fi
  fi
  if [ -n "$entorno" ] && [ "$entorno" != "$MOTOR" ]; then
    fallo "Esta instalación usa $(nombre_motor "$MOTOR") y MAILWAY_MOTOR pide $(nombre_motor "$entorno"). Una actualización nunca cambia de motor: para pasar a la serie siguiente (de la 0.15 a la 0.16, o de la 0.16 a la 1.x), sudo bash deploy/instalar.sh --migrar-motor"
  fi
  ok "Motor de correo: $(nombre_motor "$MOTOR")."
  if [ "$MOTOR" = "$MOTOR_015" ]; then aviso_fin_soporte_015; fi
}

# Volumen con los datos del motor elegido, si ya existe (lo fija la detección
# de instalaciones anteriores, que se ejecuta antes).
volumen_datos_motor() {
  local v
  case "$MOTOR" in
    "$MOTOR_1") v=$(volumen_1_datos) ;;
    "$MOTOR_016") v=$(volumen_016_datos) ;;
    *) v=$(volumen_015) ;;
  esac
  if docker volume inspect "$v" >/dev/null 2>&1; then printf '%s' "$v"; fi
  return 0
}

preparar_secretos() {
  titulo "Secretos"
  MAILWAY_SECRET=$(leer_env MAILWAY_SECRET)
  ROUNDCUBE_DES_KEY=$(leer_env ROUNDCUBE_DES_KEY)
  MAILWAY_TRAEFIK_TOKEN=$(leer_env MAILWAY_TRAEFIK_TOKEN)
  MAILWAY_SETUP_TOKEN=$(leer_env MAILWAY_SETUP_TOKEN)
  MAILWAY_WEBMAIL_TOKEN=$(leer_env MAILWAY_WEBMAIL_TOKEN)
  local generar_clave=1
  if [ -n "$PANEL_EXISTENTE_CONTENEDOR" ]; then
    # Panel que Skyway ya despliega (confirmado en detectar_panel_existente):
    # lo que usa él manda sobre deploy/.env, empezando por su clave maestra.
    local clave
    clave=$(clave_maestra_del_panel)
    if [ -n "$clave" ]; then
      MAILWAY_SECRET=$clave
      ok "Se conserva la clave maestra del panel."
    else
      # No se puede saber (contenedor parado): deploy/.env no guarda ninguna,
      # para que nadie copie al panel una clave que no es la suya.
      MAILWAY_SECRET=""
      generar_clave=0
      aviso "No se ha podido leer la clave maestra del panel (puede que su contenedor esté detenido): sigue en su volumen /data y no se cambia."
    fi
    # Un panel anterior a la 1.0 guarda el token de Traefik en su base de
    # datos: uno nuevo en sus variables lo sustituiría y dejaría sin acceso a
    # quien ya consulta las rutas con el antiguo.
    if [ -n "$(valor_panel MAILWAY_TRAEFIK_TOKEN)" ]; then
      MAILWAY_TRAEFIK_TOKEN=$(valor_panel MAILWAY_TRAEFIK_TOKEN)
    else
      MAILWAY_TRAEFIK_TOKEN=""
      TRAEFIK_TOKEN_PROPIO=0
    fi
    if [ -z "$MAILWAY_SETUP_TOKEN" ]; then MAILWAY_SETUP_TOKEN=$(valor_panel MAILWAY_SETUP_TOKEN); fi
    if [ -z "$MAILWAY_WEBMAIL_TOKEN" ]; then MAILWAY_WEBMAIL_TOKEN=$(valor_panel MAILWAY_WEBMAIL_TOKEN); fi
  fi
  if [ -z "$MAILWAY_SECRET" ] && [ "$generar_clave" = 1 ]; then MAILWAY_SECRET=$(aleatorio_hex 32); fi
  if [ -z "$ROUNDCUBE_DES_KEY" ]; then ROUNDCUBE_DES_KEY=$(aleatorio_hex 12); fi
  if [ -z "$MAILWAY_TRAEFIK_TOKEN" ] && [ "$TRAEFIK_TOKEN_PROPIO" = 1 ]; then MAILWAY_TRAEFIK_TOKEN=$(aleatorio_hex 24); fi
  if [ -z "$MAILWAY_SETUP_TOKEN" ]; then MAILWAY_SETUP_TOKEN=$(aleatorio_hex 16); fi
  if [ -z "$MAILWAY_WEBMAIL_TOKEN" ]; then MAILWAY_WEBMAIL_TOKEN=$(aleatorio_hex 24); fi

  # Con Stalwart 0.15 la contraseña del motor solo se aplica en su PRIMER
  # arranque; con la 0.16 y la 1.x se aplica en cada uno, pero el panel guarda la que
  # usa. En los dos casos, si ya hay datos del motor, generar otra dejaría al
  # panel sin acceso: se reutiliza la guardada o se pide. La del panel solo
  # sirve para un motor que ya existe (es la que el panel usa con él); un
  # motor nuevo estrena la suya.
  local previa volumen
  volumen=$(volumen_datos_motor)
  previa=${STALWART_ADMIN_PASSWORD:-$(leer_env STALWART_ADMIN_PASSWORD)}
  if [ -z "$previa" ] && [ -n "$volumen" ]; then previa=$(valor_panel STALWART_ADMIN_PASSWORD); fi
  if [ -n "$previa" ]; then
    STALWART_ADMIN_PASSWORD=$previa
    ok "Se reutiliza la contraseña del motor existente."
  elif [ -n "$volumen" ]; then
    aviso "El motor ya tiene datos (volumen $volumen), pero deploy/.env no guarda su contraseña."
    preguntar_secreto STALWART_ADMIN_PASSWORD "Contraseña actual del administrador del motor" ""
    [ -n "$STALWART_ADMIN_PASSWORD" ] ||
      fallo "Sin la contraseña actual del motor no se puede continuar (variable STALWART_ADMIN_PASSWORD)."
  else
    STALWART_ADMIN_PASSWORD=$(aleatorio_hex 24)
    ok "Contraseña del motor generada."
  fi
}

# Instalaciones anteriores a la 1.0: proyecto de Compose «deploy» (o el
# nombre de la carpeta desde la que se lanzó), volúmenes <proyecto>_* y red
# interna sin subred fija. Se reutilizan los datos sin copiarlos. Va antes que
# los secretos: la contraseña del motor depende de si ya hay datos.
migrar_instalacion_anterior() {
  local proyecto="" par nombre var candidato
  proyecto=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' mailway-mail 2>/dev/null || true)
  MAILWAY_MAIL_VOLUME=$(leer_env MAILWAY_MAIL_VOLUME)
  MAILWAY_WEBMAIL_DB_VOLUME=$(leer_env MAILWAY_WEBMAIL_DB_VOLUME)
  MAILWAY_PANEL_VOLUME=$(leer_env MAILWAY_PANEL_VOLUME)

  # Para cada volumen sin fijar: si el de la 1.0 no existe pero sí el del
  # proyecto anterior (aunque sus contenedores ya se hayan borrado), se usa ese.
  for par in mailway-mail-data:MAILWAY_MAIL_VOLUME mailway-webmail-db:MAILWAY_WEBMAIL_DB_VOLUME \
    mailway-panel-data:MAILWAY_PANEL_VOLUME; do
    nombre=${par%%:*}
    var=${par#*:}
    [ -z "${!var}" ] || continue
    docker volume inspect "$nombre" >/dev/null 2>&1 && continue
    for candidato in "${proyecto:+${proyecto}_$nombre}" "deploy_$nombre"; do
      if [ -n "$candidato" ] && docker volume inspect "$candidato" >/dev/null 2>&1; then
        printf -v "$var" '%s' "$candidato"
        break
      fi
    done
  done

  if [ -n "$MAILWAY_MAIL_VOLUME" ] && [ "$MAILWAY_MAIL_VOLUME" != "$(leer_env MAILWAY_MAIL_VOLUME)" ]; then
    info "Se reutiliza el correo de una instalación anterior (volumen $MAILWAY_MAIL_VOLUME)."
  fi

  if [ -n "$proyecto" ] && [ "$proyecto" != "mailway" ]; then
    titulo "Migración de una instalación anterior"
    info "Los contenedores actuales pertenecen al proyecto de Compose «$proyecto»; la 1.0 usa «mailway»."
    confirmar "Se detendrán y recrearán los contenedores de Mailway conservando el correo. ¿Continuar?" s ||
      fallo "Migración cancelada."
    MIGRAR_CONTENEDORES=1
    info "Se reutilizarán los volúmenes (${MAILWAY_MAIL_VOLUME:-sin volumen de correo}); los contenedores se recrean al poner en marcha el servicio."
  fi
}

# Justo antes de levantar el servicio (para que el correo esté parado el menor
# tiempo posible): retira los contenedores del proyecto anterior y recrea la
# red interna si no tiene la subred fija, que el motor exime de su bloqueo.
retirar_contenedores_anteriores() {
  local c servidor_webmail="" imagen_webmail=""
  if [ "$MIGRAR_CONTENEDORES" = 1 ]; then
    # Antes de retirar el webmail: el servidor por el que entraba al motor y
    # su imagen (ya descargada y con php y SQLite), para trasladar sus usuarios.
    if docker inspect --type container mailway-webmail >/dev/null 2>&1; then
      servidor_webmail=$(servidor_webmail_anterior)
      imagen_webmail=$(docker inspect --type container -f '{{.Image}}' mailway-webmail 2>/dev/null || true)
    fi
    for c in mailway-webmail mailway-certs-dumper mailway-mail mailway-panel; do
      if docker inspect "$c" >/dev/null 2>&1; then docker rm -f "$c" >/dev/null; fi
    done
    ok "Contenedores de la instalación anterior retirados; los volúmenes se conservan."
    migrar_usuarios_webmail "$servidor_webmail" "$imagen_webmail"
  elif docker inspect --type container mailway-webmail >/dev/null 2>&1; then
    # Contenedores ya en el proyecto «mailway» pero quizá trasladados por un
    # instalador sin este paso (la 1.0): la base puede conservar usuarios con
    # el nombre público. Se trasladan con el webmail en marcha (la escritura
    # espera a su bloqueo); sin filas que cambiar, no dice nada.
    migrar_usuarios_webmail "$MAIL_HOSTNAME" \
      "$(docker inspect --type container -f '{{.Image}}' mailway-webmail 2>/dev/null || true)"
  fi

  if docker network inspect mailway-internal >/dev/null 2>&1; then
    local subred proyecto_red conectados
    subred=$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' mailway-internal)
    proyecto_red=$(docker network inspect -f '{{index .Labels "com.docker.compose.project"}}' mailway-internal)
    if [ "$subred" != "$INTERNAL_SUBNET" ] || [ "$proyecto_red" != "mailway" ]; then
      conectados=$(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' mailway-internal)
      for c in $conectados; do
        case "$c" in
          mailway-*) docker rm -f "$c" >/dev/null ;;
          *) fallo "La red mailway-internal tiene conectado «$c», que no es de Mailway. Desconéctalo y vuelve a ejecutar el instalador." ;;
        esac
      done
      docker network rm mailway-internal >/dev/null
      ok "Red mailway-internal recreada con la subred $INTERNAL_SUBNET."
    fi
  fi
}

# Servidor IMAP del webmail de la 1.0 (ROUNDCUBEMAIL_DEFAULT_HOST de los dos
# compose, ssl://mailway-mail), como lo guarda Roundcube: sin esquema ni puerto.
SERVIDOR_WEBMAIL="mailway-mail"

# Servidor IMAP del webmail actual (ROUNDCUBEMAIL_DEFAULT_HOST), como lo
# guarda Roundcube en users.mail_host: sin esquema ni puerto y en minúsculas.
# Se lee con bash: el entorno del contenedor lleva secretos.
servidor_webmail_anterior() {
  local linea
  while IFS= read -r linea; do
    case "$linea" in
      ROUNDCUBEMAIL_DEFAULT_HOST=*)
        host_de_url "${linea#*=}"
        return 0
        ;;
    esac
  done <<<"$(entorno_contenedor mailway-webmail)"
}

# Cambia en la base SQLite de Roundcube (MAILWAY_RC_BASE) el servidor de los
# usuarios de MAILWAY_RC_ANTERIOR a MAILWAY_RC_NUEVO. «OR IGNORE»: el índice
# único es (username, mail_host), y el usuario que ya entró con el servidor
# nuevo conserva esa fila. Escribe «<cambiados> <pendientes>»; sin base, «0 0»
# (abrirla con PDO la crearía vacía).
PHP_MIGRAR_WEBMAIL='$base = getenv("MAILWAY_RC_BASE");
if (!is_file($base)) { echo "0 0\n"; exit(0); }
$db = new PDO("sqlite:" . $base, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 30]);
$antes = getenv("MAILWAY_RC_ANTERIOR");
$cambio = $db->prepare("UPDATE OR IGNORE users SET mail_host = ? WHERE lower(mail_host) = ?");
$cambio->execute([getenv("MAILWAY_RC_NUEVO"), $antes]);
$quedan = $db->prepare("SELECT COUNT(*) FROM users WHERE lower(mail_host) = ?");
$quedan->execute([$antes]);
echo $cambio->rowCount(), " ", $quedan->fetchColumn(), "\n";'

# El webmail anterior a la 1.0 entraba al motor por su nombre público
# (ssl://<MAIL_HOSTNAME>); el de la 1.0, por la red interna (ssl://mailway-mail).
# Roundcube identifica a cada usuario por su dirección y por ese servidor
# (users.mail_host): sin trasladarlos, cada titular entraría en un usuario
# nuevo y vacío, sin sus contactos, identidades, firmas ni preferencias,
# aunque sigan en la base. Se hace con el webmail antiguo ya retirado y antes
# de levantar el nuevo (o, al repetir la instalación, con el actual en
# marcha), en un contenedor efímero sin red. Si falla, avisa y la
# instalación sigue.
#   migrar_usuarios_webmail <servidor del webmail anterior> <su imagen>
migrar_usuarios_webmail() {
  local anterior=$1 imagen=$2 volumen=${MAILWAY_WEBMAIL_DB_VOLUME:-mailway-webmail-db}
  local salida="" resultado cambiados pendientes re='^([0-9]+) ([0-9]+)$'
  if [ -z "$anterior" ] || [ "$anterior" = "$SERVIDOR_WEBMAIL" ]; then return 0; fi
  if [ "$anterior" != "$MAIL_HOSTNAME" ]; then
    info "El webmail anterior se conectaba al motor por $anterior, que no es $MAIL_HOSTNAME: sus usuarios no se trasladan."
    return 0
  fi
  if [ -z "$imagen" ] || ! docker volume inspect "$volumen" >/dev/null 2>&1; then return 0; fi
  # Como root (el usuario de la imagen): la base puede ser de root, según
  # quién la creara. Sin secretos: los valores pueden ir en el entorno.
  if salida=$(docker run --rm --network none -v "$volumen:/var/roundcube/db" \
    -e MAILWAY_RC_BASE=/var/roundcube/db/sqlite.db -e "MAILWAY_RC_ANTERIOR=$anterior" \
    -e "MAILWAY_RC_NUEVO=$SERVIDOR_WEBMAIL" --entrypoint php "$imagen" -r "$PHP_MIGRAR_WEBMAIL" 2>&1); then
    resultado=${salida##*$'\n'}
  else
    resultado=""
  fi
  if ! [[ $resultado =~ $re ]]; then
    aviso "No se ha podido trasladar a los usuarios del webmail al servidor $SERVIDOR_WEBMAIL: ${salida:0:300}"
    aviso "Mientras no se trasladen, los titulares verán el webmail sin sus contactos ni preferencias (sección 8.2 de docs/DESPLIEGUE-SKYWAY.md)."
    return 0
  fi
  cambiados=${BASH_REMATCH[1]}
  pendientes=${BASH_REMATCH[2]}
  if [ "$cambiados" -gt 0 ]; then
    ok "Usuarios del webmail trasladados de $anterior a $SERVIDOR_WEBMAIL: $cambiados. Conservan sus contactos, identidades y preferencias."
  fi
  if [ "$pendientes" -gt 0 ]; then
    aviso "Usuarios del webmail que ya habían accedido por $SERVIDOR_WEBMAIL y conservan ese usuario: $pendientes. Sus datos anteriores siguen en la base."
  fi
  return 0
}

escribir_env() {
  titulo "Configuración (deploy/.env)"
  local tmp claves clave linea umask_previa webmail_anterior=$WEBMAIL_ANTERIOR
  # Sin recoger_datos en esta ejecución, el que ya hubiera en deploy/.env.
  if [ "$WEBMAIL_ANTERIOR_DECIDIDO" = 0 ]; then webmail_anterior=$(leer_env WEBMAIL_HOSTNAME_ANTERIOR); fi
  # Sin elegir_resolutor en esta ejecución, se conservan los de deploy/.env.
  DNS_INTERNAL_IP=${DNS_INTERNAL_IP:-$(leer_env MAILWAY_DNS_INTERNAL_IP)}
  DNS_RESPALDO=${DNS_RESPALDO:-$(leer_env MAILWAY_DNS_RESPALDO)}
  DNS_RESPALDO_2=${DNS_RESPALDO_2:-$(leer_env MAILWAY_DNS_RESPALDO_2)}
  nombre_del_emparejado
  umask_previa=$(umask)
  umask 077
  tmp=$(mktemp "$(dirname "$ENV_FILE")/.env.XXXXXX")
  # Si algo falla a medias, no queda una copia parcial con secretos (al_salir).
  ENV_TMP=$tmp
  {
    printf '# Generado por deploy/instalar.sh %s el %s. Contiene secretos: permisos 600.\n' \
      "$VERSION_INSTALADOR" "$(date -u '+%Y-%m-%d %H:%M UTC')"
    printf '# Se puede volver a ejecutar el instalador: reutiliza estos valores.\n\n'
    if [ "$CON_SKYWAY" = 1 ]; then linea_env MAILWAY_INSTALACION skyway; else linea_env MAILWAY_INSTALACION autonoma; fi
    linea_env MAIL_HOSTNAME "$MAIL_HOSTNAME"
    linea_env WEBMAIL_HOSTNAME "$WEBMAIL_HOSTNAME"
    if [ -n "$webmail_anterior" ]; then
      printf '# Nombre anterior del webmail: redirige a WEBMAIL_HOSTNAME. Para retirarlo: MAILWAY_WEBMAIL_ANTERIOR=0 con --actualizar.\n'
      linea_env WEBMAIL_HOSTNAME_ANTERIOR "$webmail_anterior"
    fi
    linea_env PANEL_HOSTNAME "$PANEL_HOSTNAME"
    linea_env MAILWAY_PUBLIC_IP "$IP_PUBLICA"
    linea_env MAILWAY_BRAND "$MARCA"
    linea_env LETSENCRYPT_EMAIL "$LE_EMAIL"
    if [ -n "$ADMIN_EMAIL" ]; then linea_env MAILWAY_ADMIN_EMAIL "$ADMIN_EMAIL"; fi
    if [ -n "$EMPAREJADO_NOMBRE" ]; then
      printf '# Token propio del Skyway de este servidor, que solo cuida el correo. Sin esta línea sustituiría al que lleva los clientes.\n'
      linea_env MAILWAY_EMPAREJADO_NOMBRE "$EMPAREJADO_NOMBRE"
    fi
    printf '\n# Motor de correo (%s). Para pasar a la serie siguiente (de la 0.15 a la 0.16, o de la 0.16 a la 1.x):\n' "$(nombre_motor "$MOTOR")"
    printf '# sudo mailway migrar-motor. Los volúmenes, las fechas y el estado de cada migración los escriben sus órdenes.\n'
    if [ -n "$MOTOR" ]; then linea_env MAILWAY_MOTOR "$MOTOR"; fi
    if [ -n "${MAILWAY_STALWART_ETC_VOLUME:-}" ]; then linea_env MAILWAY_STALWART_ETC_VOLUME "$MAILWAY_STALWART_ETC_VOLUME"; fi
    if [ -n "${MAILWAY_STALWART_DATA_VOLUME:-}" ]; then linea_env MAILWAY_STALWART_DATA_VOLUME "$MAILWAY_STALWART_DATA_VOLUME"; fi
    if [ -n "${MAILWAY_STALWART1_ETC_VOLUME:-}" ]; then linea_env MAILWAY_STALWART1_ETC_VOLUME "$MAILWAY_STALWART1_ETC_VOLUME"; fi
    if [ -n "${MAILWAY_STALWART1_DATA_VOLUME:-}" ]; then linea_env MAILWAY_STALWART1_DATA_VOLUME "$MAILWAY_STALWART1_DATA_VOLUME"; fi
    if [ -n "${MAILWAY_MOTOR_MIGRADO:-}" ]; then linea_env MAILWAY_MOTOR_MIGRADO "$MAILWAY_MOTOR_MIGRADO"; fi
    if [ -n "${MAILWAY_MOTOR_MIGRADO_1:-}" ]; then linea_env MAILWAY_MOTOR_MIGRADO_1 "$MAILWAY_MOTOR_MIGRADO_1"; fi
    if [ -n "${MAILWAY_MIGRACION_ESTADO_VOLUME:-}" ]; then linea_env MAILWAY_MIGRACION_ESTADO_VOLUME "$MAILWAY_MIGRACION_ESTADO_VOLUME"; fi
    if [ -n "${MAILWAY_STALWART_PERMISOS_ROLES:-}" ]; then
      printf '# false mientras se puede volver a la 0.16: la 1.x no añade a sus roles los permisos nuevos (ver motor/stalwart-1).\n'
      linea_env MAILWAY_STALWART_PERMISOS_ROLES "$MAILWAY_STALWART_PERMISOS_ROLES"
    fi
    printf '# Contraseña VIGENTE del administrador del motor (la usan el panel, el instalador y el\n'
    printf '# extractor). Stalwart 0.16 y 1.x la toman de aquí en cada arranque; la 0.15, solo en el primero:\n'
    printf '# si la cambias en el motor, cámbiala también aquí.\n'
    linea_env STALWART_ADMIN_PASSWORD "$STALWART_ADMIN_PASSWORD"
    printf '\n# Webmail\n'
    linea_env ROUNDCUBE_DES_KEY "$ROUNDCUBE_DES_KEY"
    linea_env MAILWAY_PANEL_URL "https://$PANEL_HOSTNAME"
    linea_env MAILWAY_WEBMAIL_URL "https://$WEBMAIL_HOSTNAME"
    linea_env MAILWAY_PANEL_INTERNAL_URL "$PANEL_INTERNAL_URL"
    printf '\n# Secretos compartidos con el panel (sus variables en Skyway llevan los mismos).\n'
    # Vacías cuando el panel las guarda él mismo (anterior a la 1.0): aquí no
    # se escribe una que no es la suya.
    if [ -n "$MAILWAY_SECRET" ]; then
      linea_env MAILWAY_SECRET "$MAILWAY_SECRET"
    else
      printf '# MAILWAY_SECRET: el panel la guarda en su volumen /data.\n'
    fi
    linea_env MAILWAY_SETUP_TOKEN "$MAILWAY_SETUP_TOKEN"
    if [ -n "$MAILWAY_TRAEFIK_TOKEN" ]; then
      linea_env MAILWAY_TRAEFIK_TOKEN "$MAILWAY_TRAEFIK_TOKEN"
    else
      printf '# MAILWAY_TRAEFIK_TOKEN: el panel lo guarda en su base de datos (Ajustes → Rutas de Traefik).\n'
    fi
    linea_env MAILWAY_WEBMAIL_TOKEN "$MAILWAY_WEBMAIL_TOKEN"
    printf '\n# Red interna (subred fija que el motor exime de su bloqueo automático).\n'
    linea_env MAILWAY_INTERNAL_SUBNET "$INTERNAL_SUBNET"
    linea_env MAILWAY_MAIL_INTERNAL_IP "$MAIL_INTERNAL_IP"
    if [ -n "$DNS_INTERNAL_IP" ]; then
      printf '\n# Resolutor DNS del motor (mailway-dns) y los que usa si no responde.\n'
      linea_env MAILWAY_DNS_INTERNAL_IP "$DNS_INTERNAL_IP"
      if [ -n "$DNS_RESPALDO" ]; then linea_env MAILWAY_DNS_RESPALDO "$DNS_RESPALDO"; fi
      if [ -n "$DNS_RESPALDO_2" ]; then linea_env MAILWAY_DNS_RESPALDO_2 "$DNS_RESPALDO_2"; fi
    fi
    if [ -n "$TRAEFIK_ACME_VOLUME" ]; then linea_env TRAEFIK_ACME_VOLUME "$TRAEFIK_ACME_VOLUME"; fi
    if [ -n "$MAILWAY_MAIL_VOLUME" ]; then linea_env MAILWAY_MAIL_VOLUME "$MAILWAY_MAIL_VOLUME"; fi
    if [ -n "$MAILWAY_WEBMAIL_DB_VOLUME" ]; then linea_env MAILWAY_WEBMAIL_DB_VOLUME "$MAILWAY_WEBMAIL_DB_VOLUME"; fi
    if [ -n "$MAILWAY_PANEL_VOLUME" ]; then linea_env MAILWAY_PANEL_VOLUME "$MAILWAY_PANEL_VOLUME"; fi
    escribir_env_bulwark
    escribir_env_traslado
    if [ -n "$ADOPTAR_EN_PANEL" ]; then
      printf '\n%s\n' "$COMENTARIO_ADOPCION"
      linea_env MAILWAY_ADOPCION_PENDIENTE "$ADOPTAR_EN_PANEL"
    fi
  } >"$tmp"

  # Las claves añadidas a mano se conservan.
  claves=" MAILWAY_EMPAREJADO_NOMBRE MAILWAY_INSTALACION MAIL_HOSTNAME WEBMAIL_HOSTNAME WEBMAIL_HOSTNAME_ANTERIOR PANEL_HOSTNAME MAILWAY_PUBLIC_IP MAILWAY_BRAND LETSENCRYPT_EMAIL"
  claves+=" MAILWAY_ADMIN_EMAIL MAILWAY_MOTOR MAILWAY_STALWART_ETC_VOLUME MAILWAY_STALWART_DATA_VOLUME MAILWAY_MOTOR_MIGRADO"
  claves+=" MAILWAY_STALWART1_ETC_VOLUME MAILWAY_STALWART1_DATA_VOLUME MAILWAY_MOTOR_MIGRADO_1 MAILWAY_MIGRACION_ESTADO_VOLUME"
  claves+=" MAILWAY_STALWART_PERMISOS_ROLES"
  claves+=" STALWART_ADMIN_PASSWORD ROUNDCUBE_DES_KEY MAILWAY_PANEL_URL MAILWAY_WEBMAIL_URL MAILWAY_PANEL_INTERNAL_URL"
  claves+=" MAILWAY_SECRET MAILWAY_SETUP_TOKEN MAILWAY_TRAEFIK_TOKEN MAILWAY_WEBMAIL_TOKEN MAILWAY_INTERNAL_SUBNET"
  claves+=" MAILWAY_MAIL_INTERNAL_IP TRAEFIK_ACME_VOLUME MAILWAY_MAIL_VOLUME MAILWAY_WEBMAIL_DB_VOLUME MAILWAY_PANEL_VOLUME"
  claves+=" MAILWAY_BULWARK BULWARK_SESSION_SECRET BULWARK_ADMIN_PASSWORD MAILWAY_BULWARK_URL MAILWAY_BULWARK_BACKEND_URL"
  claves+=" MAILWAY_DISENO_ANTERIOR MAILWAY_TRASLADO MAILWAY_TRASLADO_TOKEN "
  claves+=" MAILWAY_ADOPCION_PENDIENTE MAILWAY_DNS_INTERNAL_IP MAILWAY_DNS_RESPALDO MAILWAY_DNS_RESPALDO_2 "
  if [ -f "$ENV_FILE" ]; then
    local extra=""
    while IFS= read -r linea || [ -n "$linea" ]; do
      case "$linea" in '' | '#'*) continue ;; esac
      clave=${linea%%=*}
      case "$claves" in *" $clave "*) ;; *) extra+="$linea"$'\n' ;; esac
    done <"$ENV_FILE"
    if [ -n "$extra" ]; then
      printf '\n# Conservado de la versión anterior de este fichero.\n%s' "$extra" >>"$tmp"
    fi
    # Copia de la versión con la que empezó esta ejecución (una sola vez:
    # la segunda escritura, tras desplegar el panel, no debe pisarla).
    if [ "$ENV_COPIADO" = 0 ]; then
      cp -p "$ENV_FILE" "$ENV_FILE.anterior"
      chmod 600 "$ENV_FILE.anterior"
      ENV_COPIADO=1
    fi
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  ENV_TMP=""
  umask "$umask_previa"
  ok "Escrito $ENV_FILE (permisos 600)."
}

# Bloque de Bulwark de deploy/.env. Los secretos se escriben siempre que
# existan (también desactivado: activarlo de nuevo recupera las sesiones, los
# ajustes de los usuarios y la administración); si esta ejecución no los ha
# leído, los de deploy/.env, para no perderlos nunca. Las dos direcciones del
# panel, solo mientras está activo: el compose autónomo se las pasa al panel
# (vacías, el panel no ofrece Bulwark).
escribir_env_bulwark() {
  local pedido=${MAILWAY_BULWARK-$(leer_env MAILWAY_BULWARK)} sesion admin anterior
  anterior=$(leer_env MAILWAY_DISENO_ANTERIOR)
  sesion=${BULWARK_SESSION_SECRET:-$(leer_env BULWARK_SESSION_SECRET)}
  admin=${BULWARK_ADMIN_PASSWORD:-$(leer_env BULWARK_ADMIN_PASSWORD)}
  [ -n "$pedido$sesion$admin$anterior" ] || return 0
  printf '\n# Bulwark, uno de los dos correos web (necesita Stalwart 0.16 o 1.x). Activo salvo MAILWAY_BULWARK=0: sudo mailway bulwark on|off.\n'
  printf '# Desactivarlo conserva estos secretos y sus volúmenes. Cambiar BULWARK_SESSION_SECRET cierra las\n'
  printf '# sesiones y deja ilegibles los ajustes sincronizados; BULWARK_ADMIN_PASSWORD la comparte el panel.\n'
  if [ -n "$pedido" ]; then linea_env MAILWAY_BULWARK "$pedido"; fi
  if [ -n "$anterior" ]; then
    printf '# Roundcube dentro de los webmail con Bulwark (webmail.<dominio>/roundcube/): 0 lo retira. sudo mailway bulwark roundcube on|off.\n'
    linea_env MAILWAY_DISENO_ANTERIOR "$anterior"
  fi
  if [ -n "$sesion" ]; then linea_env BULWARK_SESSION_SECRET "$sesion"; fi
  if [ -n "$admin" ]; then linea_env BULWARK_ADMIN_PASSWORD "$admin"; fi
  if [ "$pedido" = 1 ] && motor_jmap; then
    printf '# Lo que recibe el panel mientras Bulwark está activo (las escribe el instalador).\n'
    linea_env MAILWAY_BULWARK_URL "$BULWARK_URL_PANEL"
    linea_env MAILWAY_BULWARK_BACKEND_URL "$BULWARK_DESTINO_TRAEFIK"
  fi
}

# ------------------------------------------------------------------- DNS --

cf_primer_error() {
  printf '%s' "$RESP_BODY" | jqr -r '(.errors // [])[0] | if . then "\(.message) (código \(.code))" else "HTTP '"$RESP_CODE"'" end' 2>/dev/null ||
    printf 'HTTP %s' "$RESP_CODE"
}

# Campo de la última respuesta JSON (vacío si no es JSON o no existe).
campo_json() { printf '%s' "$RESP_BODY" | jqr -r "$@" 2>/dev/null || true; }

# Comprueba que el token existe y está activo. Los tokens de cuenta (cfat_…)
# no se pueden verificar en /user/tokens/verify (responden «Invalid API
# Token»): se verifican en su cuenta, que se deduce de las zonas visibles.
cf_verificar_token() {
  case "$CF_TOKEN" in
    cfk_*) fallo "Has indicado la clave global de Cloudflare. Crea un token de API con los permisos Zona: Lectura y DNS: Edición." ;;
  esac
  coincide "$CF_TOKEN" '^[A-Za-z0-9_-]{20,200}$' ||
    fallo "El token de Cloudflare no tiene un formato válido (variable CLOUDFLARE_API_TOKEN)."

  local estado="" cuenta
  if [ "${CF_TOKEN#cfat_}" = "$CF_TOKEN" ]; then
    cf_api GET /user/tokens/verify
    if [ "$RESP_CODE" = "200" ]; then estado=$(campo_json '.result.status // empty'); fi
  fi
  if [ -z "$estado" ]; then
    cf_api GET "/zones?per_page=50"
    [ "$RESP_CODE" = "200" ] ||
      fallo "Cloudflare ha rechazado el token: $(cf_primer_error). Comprueba que está activo y tiene los permisos Zona: Lectura y DNS: Edición."
    cuenta=$(campo_json '(.result // [])[0].account.id // empty')
    coincide "$cuenta" '^[A-Za-z0-9]{1,64}$' ||
      fallo "El token de Cloudflare no da acceso a ninguna zona. Añade la zona de $DOMINIO a sus permisos."
    cf_api GET "/accounts/$cuenta/tokens/verify"
    if [ "$RESP_CODE" = "200" ]; then estado=$(campo_json '.result.status // empty'); fi
  fi
  [ "$estado" = "active" ] ||
    fallo "El token de Cloudflare no está activo (estado: ${estado:-no verificable; $(cf_primer_error)})."
  ok "Token de Cloudflare verificado."
}

configurar_cloudflare() {
  titulo "DNS en Cloudflare"
  if [ "$CON_CLOUDFLARE" = 0 ]; then
    info "Omitido (--sin-cloudflare)."
    return 0
  fi
  if [ "$ACTUALIZAR" = 1 ] && [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
    info "Omitido: sin CLOUDFLARE_API_TOKEN en la actualización."
    return 0
  fi
  if [ "$INTERACTIVO" = 1 ] && [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
    info "Con un token de Cloudflare (permisos Zona: Lectura y DNS: Edición) se crean los registros"
    info "del servidor y el motor obtiene su certificado de Let's Encrypt por DNS. Intro para omitir."
  fi
  preguntar_secreto CF_TOKEN "Token de API de Cloudflare" "${CLOUDFLARE_API_TOKEN:-}"
  if [ -z "$CF_TOKEN" ]; then
    info "Sin token: crea manualmente los registros A de $MAIL_HOSTNAME, $WEBMAIL_HOSTNAME y $PANEL_HOSTNAME hacia $IP_PUBLICA."
    return 0
  fi
  cf_verificar_token

  # La zona se busca del nombre más largo al más corto (admite subdominios
  # delegados). Una zona que el token no ve responde con una lista vacía.
  local candidato="$DOMINIO" estado_zona
  while :; do
    cf_api GET "/zones?name=$candidato&per_page=5"
    [ "$RESP_CODE" = "200" ] || fallo "No se han podido consultar las zonas de Cloudflare: $(cf_primer_error)."
    CF_ZONA_ID=$(campo_json '(.result // [])[0].id // empty')
    if [ -n "$CF_ZONA_ID" ]; then
      coincide "$CF_ZONA_ID" '^[A-Za-z0-9]{1,64}$' || fallo "Cloudflare ha devuelto un identificador de zona inesperado. Vuelve a ejecutar el instalador."
      CF_ZONA_NOMBRE=$candidato
      estado_zona=$(campo_json '(.result // [])[0].status // empty')
      break
    fi
    case "$candidato" in *.*.*) candidato=${candidato#*.} ;; *) break ;; esac
  done
  if [ -z "$CF_ZONA_ID" ]; then
    fallo "El token no tiene acceso a la zona de $DOMINIO en Cloudflare. Añade la zona a los permisos del token."
  fi
  ok "Zona de Cloudflare: $CF_ZONA_NOMBRE"
  if [ "$estado_zona" = "pending" ]; then
    aviso "La zona $CF_ZONA_NOMBRE aún está pendiente en Cloudflare: los registros no se publican hasta que el dominio"
    aviso "use estos servidores de nombres: $(campo_json '(.result // [])[0].name_servers // [] | join(", ")')."
  fi

  local nombre
  for nombre in "$MAIL_HOSTNAME" "$WEBMAIL_HOSTNAME" "$PANEL_HOSTNAME"; do
    # El webmail y el panel pueden estar en otro dominio (elegir_host): su
    # registro se crea en la zona de ese dominio, que este token puede no ver.
    case "$nombre" in
      "$CF_ZONA_NOMBRE" | *".$CF_ZONA_NOMBRE") cf_registro A "$nombre" "$IP_PUBLICA" s ;;
      *) aviso "$nombre no está en la zona $CF_ZONA_NOMBRE: crea a mano su registro A hacia $IP_PUBLICA (sin proxy)." ;;
    esac
  done
  # Autoconfiguración de programas de correo para el propio dominio base.
  # Suelen existir ya (p. ej. autodiscover hacia Microsoft 365): sin
  # confirmación expresa no se cambian.
  for nombre in "autoconfig.$DOMINIO" "autodiscover.$DOMINIO"; do
    cf_registro CNAME "$nombre" "$MAIL_HOSTNAME" n
  done
}

# Crea o corrige un registro sin proxy (el proxy de Cloudflare rompe SMTP/IMAP
# y la validación de certificados). Lo que falta se crea siempre; lo que ya
# existe con otro valor o con el proxy activado solo se modifica con permiso:
# con terminal, preguntando (<s|n> es la respuesta por defecto si apunta a otro
# sitio); sin terminal (ejecución desatendida, --actualizar), nunca, salvo con
# MAILWAY_DNS_REEMPLAZAR=1 y solo en los registros cuya respuesta por defecto
# es «s» (los A de la plataforma): un autodiscover hacia Microsoft 365 no se
# cambia nunca sin preguntar.
#   cf_registro <tipo> <nombre> <contenido> <s|n>
cf_registro() {
  local tipo=$1 nombre=$2 contenido=$3 cambiar_def=$4 existente id actual proxied otro cuerpo total
  cf_api GET "/zones/$CF_ZONA_ID/dns_records?name=$nombre&per_page=100"
  [ "$RESP_CODE" = "200" ] || fallo "No se han podido leer los registros de $nombre: $(cf_primer_error)."
  existente=$(campo_json --arg t "$tipo" 'first((.result // [])[] | select(.type == $t)) | "\(.id) \(.content) \(.proxied)"')
  total=$(campo_json --arg t "$tipo" '[(.result // [])[] | select(.type == $t)] | length')
  # Un CNAME no convive con ningún otro registro del mismo nombre; un A solo
  # choca con un CNAME (un AAAA puede acompañarlo).
  if [ "$tipo" = "CNAME" ]; then
    otro=$(campo_json 'first((.result // [])[] | select(.type != "CNAME")) | .type')
  else
    otro=$(campo_json 'first((.result // [])[] | select(.type == "CNAME")) | .type')
  fi
  cuerpo=$(printf '{"type":"%s","name":"%s","content":"%s","ttl":1,"proxied":false,"comment":"Mailway"}' \
    "$tipo" "$(json_escape "$nombre")" "$(json_escape "$contenido")")

  if [ -n "$otro" ]; then
    aviso "$nombre ya tiene un registro $otro: no se crea el $tipo. Revísalo en Cloudflare."
    return 0
  fi
  if [ "$tipo" = "A" ] && [ -n "$(campo_json 'first((.result // [])[] | select(.type == "AAAA")) | .content')" ]; then
    aviso "$nombre tiene además un registro AAAA (IPv6): comprueba que apunta a este servidor o bórralo."
  fi
  if [ -z "$existente" ]; then
    cf_api POST "/zones/$CF_ZONA_ID/dns_records" "$cuerpo"
    [ "$RESP_CODE" = "200" ] || fallo "No se ha podido crear $tipo $nombre: $(cf_primer_error)."
    ok "Creado $tipo $nombre → $contenido"
    return 0
  fi
  if [ "${total:-1}" -gt 1 ] 2>/dev/null; then
    aviso "$nombre tiene $total registros $tipo: solo se ajusta el primero. Elimina los demás en Cloudflare."
  fi
  read -r id actual proxied <<<"$existente"
  coincide "$id" '^[A-Za-z0-9]{1,64}$' || fallo "Cloudflare ha devuelto un identificador de registro inesperado. Vuelve a ejecutar el instalador."
  if [ "$actual" = "$contenido" ] && [ "$proxied" = "false" ]; then
    ok "$tipo $nombre → $contenido (ya correcto)"
    return 0
  fi
  # Sin terminal decide la respuesta por defecto que pasó quien llama:
  # MAILWAY_DNS_REEMPLAZAR solo abre los A de la plataforma («s»), nunca los
  # CNAME de autoconfiguración, tampoco cuando solo cambiaría su proxy.
  local que="apunta a $actual" pregunta="¿Cambiarlo a $contenido (sin proxy)?" def_desatendida=$cambiar_def
  if [ "$tipo" = A ] && [ -n "$IP_DETECTADA" ] && [ "$actual" = "$IP_DETECTADA" ] && [ "$contenido" != "$IP_DETECTADA" ]; then
    # Ya apunta a la IP con la que sale este servidor: devolverlo a otra (la
    # guardada de una instalación anterior) nunca se propone por defecto ni
    # se hace sin terminal, tampoco con MAILWAY_DNS_REEMPLAZAR=1.
    que="apunta a $actual, la IP con la que este servidor sale a Internet"
    cambiar_def=n
    def_desatendida=n
  elif [ "$actual" = "$contenido" ]; then
    que="tiene el proxy de Cloudflare activado, que impide el correo y la validación del certificado"
    pregunta="¿Desactivar el proxy («Solo DNS»)?"
    # Con el mismo destino, quitar el proxy es lo único que se haría: con
    # terminal se propone por defecto.
    cambiar_def=s
  fi
  if [ "$INTERACTIVO" = 1 ]; then
    if ! confirmar "$nombre $que. $pregunta" "$cambiar_def"; then
      aviso "$nombre se deja como está ($que)."
      return 0
    fi
  elif [ "${MAILWAY_DNS_REEMPLAZAR:-0}" != 1 ] || [ "$def_desatendida" != s ]; then
    # Sin nadie a quien preguntar, un registro existente es un conflicto: se
    # informa y no se toca.
    local pista="Cámbialo en Cloudflare o repite la instalación con terminal"
    # MAILWAY_DNS_REEMPLAZAR solo sirve para lo que cambiaría por defecto.
    if [ "$def_desatendida" = s ]; then pista+=" (o con MAILWAY_DNS_REEMPLAZAR=1)"; fi
    aviso "$nombre $que: no se modifica sin confirmación. $pista."
    return 0
  fi
  cf_api PUT "/zones/$CF_ZONA_ID/dns_records/$id" "$cuerpo"
  [ "$RESP_CODE" = "200" ] || fallo "No se ha podido actualizar $tipo $nombre: $(cf_primer_error)."
  ok "Actualizado $tipo $nombre → $contenido (sin proxy)"
}

# Traefik pide los certificados en cuanto ve las rutas: si el DNS aún no
# apunta aquí, Let's Encrypt falla la validación y aplica esperas por reintento.
esperar_dns() {
  titulo "Propagación del DNS"
  local nombre pendientes t=0 max=${MAILWAY_ESPERA_DNS:-300}
  case "$max" in '' | *[!0-9]*) fallo "MAILWAY_ESPERA_DNS debe ser un número de segundos." ;; esac
  while :; do
    pendientes=""
    for nombre in "$MAIL_HOSTNAME" "$WEBMAIL_HOSTNAME" "$PANEL_HOSTNAME"; do
      if ! resuelve_a "$nombre" "$IP_PUBLICA"; then pendientes+=" $nombre"; fi
    done
    if [ -z "$pendientes" ]; then
      RESUMEN_DNS="correcto"
      ok "Los tres nombres resuelven a $IP_PUBLICA."
      return 0
    fi
    if [ -z "$CF_TOKEN" ] && [ "$INTERACTIVO" = 1 ] && [ "$t" = 0 ]; then
      info "Pendientes:$pendientes"
      info "Crea los registros A hacia $IP_PUBLICA en tu proveedor de DNS (sin proxy)."
      if ! confirmar "¿Esperar a que se propaguen?" s; then break; fi
    fi
    if [ "$t" -ge "$max" ]; then break; fi
    if [ "$t" = 0 ]; then info "Esperando a que propague:$pendientes (hasta $((max / 60)) min)…"; fi
    sleep 10
    t=$((t + 10))
  done
  RESUMEN_DNS="pendiente:$pendientes"
  aviso "Sin propagar:$pendientes. Se continúa; Traefik reintentará los certificados cuando el DNS esté listo."
}

# DNS inverso (PTR) de una IP por DNS sobre HTTPS, en dos resolutores: si uno
# no responde (DoH filtrado) se prueba el otro. Deja en PTR_LEIDOS los nombres
# en minúsculas y sin el punto final, y devuelve 1 si ninguno ha respondido:
# no poder consultarlo no es lo mismo que no tenerlo.
PTR_LEIDOS=""
consultar_ptr() {
  local inverso servidor respuesta estado
  PTR_LEIDOS=""
  inverso=$(printf '%s' "$1" | awk -F. '{print $4"."$3"."$2"."$1".in-addr.arpa"}')
  for servidor in "https://cloudflare-dns.com/dns-query" "https://dns.google/resolve"; do
    respuesta=$(curl -fsS --max-time 8 -H 'accept: application/dns-json' "$servidor?name=$inverso&type=PTR" 2>/dev/null) ||
      continue
    # 0: respuesta, con o sin PTR; 3: el nombre no existe (sin PTR). Lo demás
    # (SERVFAIL, REFUSED…) no dice nada del PTR: se prueba el otro resolutor.
    estado=$(printf '%s' "$respuesta" | jqr -r '.Status // empty' 2>/dev/null || true)
    case "$estado" in 0 | 3) ;; *) continue ;; esac
    # Solo los PTR (tipo 12): una delegación sin clases (RFC 2317) trae antes un CNAME.
    PTR_LEIDOS=$(printf '%s' "$respuesta" |
      jqr -r '[(.Answer // [])[] | select(.type == 12) | .data | ascii_downcase | rtrimstr(".")] | join(" ")' 2>/dev/null || true)
    return 0
  done
  return 1
}

comprobar_ptr() {
  if ! consultar_ptr "$IP_PUBLICA"; then
    RESUMEN_PTR="sin comprobar: ningún resolutor ha respondido (compruébalo con «dig -x $IP_PUBLICA»: debe dar $MAIL_HOSTNAME)"
  elif [[ " $PTR_LEIDOS " == *" $MAIL_HOSTNAME "* ]]; then
    RESUMEN_PTR="correcto ($IP_PUBLICA → $MAIL_HOSTNAME)"
  elif [ -n "$PTR_LEIDOS" ]; then
    RESUMEN_PTR="INCORRECTO: $IP_PUBLICA → ${PTR_LEIDOS// /, } (debe ser $MAIL_HOSTNAME; se cambia en el panel del proveedor del servidor)"
  else
    RESUMEN_PTR="SIN CONFIGURAR: pide al proveedor del servidor el DNS inverso $IP_PUBLICA → $MAIL_HOSTNAME"
  fi
}

# ---------------------------------------------------------------- Bulwark --
#
# Bulwark (deploy/bulwark/README.md) es, con Roundcube, uno de los dos correos
# web de los clientes (cada cliente usa el que se elija). Lo decide MAILWAY_BULWARK en
# deploy/.env: 1 activo, 0 desactivado y nada (nunca elegido) activo con
# Stalwart 0.16 o 1.x, así que una instalación nueva o una actualización que
# nunca lo eligió lo activa y lo deja escrito (1). Un 0 solo lo cambia
# --activar-bulwark (sudo mailway bulwark on); --desactivar-bulwark (sudo
# mailway bulwark off) lo deja en 0 para las actualizaciones siguientes.
# Necesita Stalwart 0.16 o 1.x: con la 0.15, --activar-bulwark se niega, un 1 queda
# en 0 y nada sigue sin elegir (se activa en la primera actualización tras
# migrar el motor). Desactivarlo retira sus contenedores y las variables del
# panel, pero conserva sus volúmenes y sus secretos.

# ¿Activo y posible? Se lee deploy/.env en cada llamada: las órdenes del motor
# cambian MOTOR y deploy/.env sobre la marcha.
bulwark_activo() { motor_jmap && [ "$(leer_env MAILWAY_BULWARK)" = 1 ]; }

# Lo que pide deploy/.env, comprobado contra el motor, y sus dos secretos
# (generados una sola vez; nunca se muestran). Con la 0.15, o sin secretos
# válidos, queda desactivado y lo dice: escribir_env guarda el resultado.
preparar_bulwark() {
  local por_defecto=0
  MAILWAY_BULWARK=$(leer_env MAILWAY_BULWARK)
  BULWARK_SESSION_SECRET=$(leer_env BULWARK_SESSION_SECRET)
  BULWARK_ADMIN_PASSWORD=$(leer_env BULWARK_ADMIN_PASSWORD)
  case "$MAILWAY_BULWARK" in
    1) ;;
    0) return 0 ;;
    '')
      # Nunca elegido: activo con la 0.16 y la 1.x (se escribe 1 en
      # deploy/.env). Con la 0.15 sigue sin elegir, para activarse cuando el
      # motor pase a la 0.16.
      if ! motor_jmap; then
        titulo "Bulwark"
        aviso "Bulwark necesita Stalwart 0.16 o 1.x y este servidor usa la 0.15: queda desactivado y los clientes siguen con Roundcube. Se activará en la primera actualización tras migrar el motor (sudo mailway migrar-motor)."
        return 0
      fi
      MAILWAY_BULWARK=1
      por_defecto=1
      ;;
    *)
      aviso "MAILWAY_BULWARK no es válido en $ENV_FILE (1 lo activa y 0 lo desactiva): Bulwark queda desactivado."
      MAILWAY_BULWARK=0
      return 0
      ;;
  esac
  titulo "Bulwark"
  if ! motor_jmap; then
    aviso "Bulwark necesita Stalwart 0.16 o 1.x y este servidor usa la 0.15: queda desactivado (MAILWAY_BULWARK=0). Tras migrar el motor (sudo mailway migrar-motor), actívalo con sudo mailway bulwark on."
    MAILWAY_BULWARK=0
    return 0
  fi
  if [ -z "$BULWARK_SESSION_SECRET" ]; then
    # Cifra las sesiones y los ajustes sincronizados: uno nuevo deja
    # ilegibles los que hubiera.
    if volumen_con_datos mailway-bulwark-ajustes; then
      aviso "$ENV_FILE no guarda BULWARK_SESSION_SECRET y Bulwark ya tiene ajustes de usuarios: con el secreto nuevo, esos ajustes no se podrán leer y las sesiones abiertas se cierran."
    fi
    BULWARK_SESSION_SECRET=$(aleatorio_hex 32)
    ok "Secreto de sesión de Bulwark generado (se guarda en $ENV_FILE)."
  elif [ "${#BULWARK_SESSION_SECRET}" -lt 32 ] || tiene_control "$BULWARK_SESSION_SECRET"; then
    aviso "BULWARK_SESSION_SECRET de $ENV_FILE tiene menos de 32 caracteres: Bulwark queda desactivado. Define uno de al menos 32 caracteres (openssl rand -hex 32) y repite con sudo mailway bulwark on (cambiarlo cierra las sesiones y deja ilegibles los ajustes sincronizados)."
    MAILWAY_BULWARK=0
    return 0
  fi
  if [ -z "$BULWARK_ADMIN_PASSWORD" ]; then
    # La del panel, si ya la tiene (Bulwark guarda su hash en el primer
    # arranque y después ignora la variable).
    BULWARK_ADMIN_PASSWORD=$(valor_panel MAILWAY_BULWARK_ADMIN_PASSWORD)
    if [ -n "$BULWARK_ADMIN_PASSWORD" ]; then
      ok "Se reutiliza la contraseña de administración de Bulwark que ya usa el panel."
    else
      BULWARK_ADMIN_PASSWORD=$(aleatorio_hex 24)
      ok "Contraseña de administración de Bulwark generada (solo la conocen el panel y Bulwark)."
      olvidar_admin_bulwark
    fi
  fi
  ok "Bulwark activo: lo pone en marcha el perfil «bulwark» y el panel recibe sus variables."
  if [ "$por_defecto" = 1 ]; then
    info "Bulwark se activa por defecto con Stalwart 0.16 y 1.x (MAILWAY_BULWARK=1 en $ENV_FILE). El correo web de los clientes nuevos se elige en el panel (Ajustes → Correo web); los que ya existían siguen con Roundcube hasta que se cambian en el panel. Para desactivarlo: sudo mailway bulwark off"
  fi
}

# ¿Existe el volumen y tiene algo dentro? (Se mira desde un contenedor
# efímero sin red: el volumen es de root.)
volumen_con_datos() {
  docker volume inspect "$1" >/dev/null 2>&1 || return 1
  [ -n "$(docker run --rm --network none -v "$1:/v:ro" "$(imagen_compose "$COMPOSE_MAIL" 'python:')" \
    find /v -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]
}

# Con una contraseña de administración nueva, el admin.json que guardó Bulwark
# en su primer arranque (con el hash de la anterior) se retira: si no, Bulwark
# seguiría con la anterior y el panel no entraría (bulwark_credenciales).
olvidar_admin_bulwark() {
  docker volume inspect mailway-bulwark-admin >/dev/null 2>&1 || return 0
  if docker run --rm --network none -v mailway-bulwark-admin:/a "$(imagen_compose "$COMPOSE_MAIL" 'python:')" \
    sh -c 'if [ -f /a/admin.json ]; then rm -f /a/admin.json && echo retirado; fi' 2>/dev/null | grep -q retirado; then
    info "Retirado el admin.json anterior de Bulwark: al arrancar tomará la contraseña nueva."
  fi
  return 0
}

# Bulwark desactivado (o con Stalwart 0.15): fuera sus contenedores, si los
# hay, sin tocar sus volúmenes.
retirar_bulwark() {
  local c hay=0
  for c in mailway-bulwark mailway-bulwark-gw; do
    if docker inspect --type container "$c" >/dev/null 2>&1; then hay=1; fi
  done
  [ "$hay" = 1 ] || return 0
  if compose_q --profile bulwark rm -s -f mailway-bulwark mailway-bulwark-gw; then
    ok "Bulwark desactivado: contenedores retirados; sus volúmenes (${BULWARK_VOLUMENES[*]}) y sus secretos se conservan."
  else
    aviso "No se han podido retirar los contenedores de Bulwark. Retíralos manualmente: docker rm -f mailway-bulwark mailway-bulwark-gw"
  fi
}

# --------------------------------------------------------------- traslado --
#
# Traer el correo de otro proveedor desde «Mi buzón» (deploy/traslado/README.md):
# dos contenedores del perfil «traslado» y un secreto que comparten con el
# panel. Desactivado de serie: solo lo cambian --activar-traslado y
# --desactivar-traslado (sudo mailway traslado on|off). Sin el secreto, el panel
# no lo ofrece: por eso deploy/.env solo lo guarda mientras está activo.

traslado_activo() { [ "$(leer_env MAILWAY_TRASLADO)" = 1 ]; }

# El secreto (generado una vez; nunca se muestra), si está activo.
preparar_traslado() {
  MAILWAY_TRASLADO_TOKEN=""
  traslado_activo || return 0
  MAILWAY_TRASLADO_TOKEN=$(leer_env MAILWAY_TRASLADO_TOKEN)
  # El panel no acepta uno de menos de 32 caracteres (trasladoDisponible).
  if [ "${#MAILWAY_TRASLADO_TOKEN}" -lt 32 ] || tiene_control "$MAILWAY_TRASLADO_TOKEN"; then
    MAILWAY_TRASLADO_TOKEN=$(aleatorio_hex 24)
  fi
}

escribir_env_traslado() {
  traslado_activo || return 0
  printf '\n# Traer el correo de otro proveedor desde «Mi buzón»: sudo mailway traslado on|off.\n'
  linea_env MAILWAY_TRASLADO 1
  linea_env MAILWAY_TRASLADO_TOKEN "${MAILWAY_TRASLADO_TOKEN:-$(leer_env MAILWAY_TRASLADO_TOKEN)}"
}

# Traslados abiertos según el panel $1 (server/dist/tools/traslado.js), en
# TRASLADOS_ABIERTOS; falla si no lo puede decir.
contar_traslados() {
  local salida
  TRASLADOS_ABIERTOS=""
  salida=$(timeout 60 docker exec -i -u node "$1" node server/dist/tools/traslado.js </dev/null 2>/dev/null) || return 1
  TRASLADOS_ABIERTOS=$(printf '%s\n' "$salida" | sed -n '$p' | jqr -r 'select(.ok) | .abiertos' 2>/dev/null) || return 1
  [[ $TRASLADOS_ABIERTOS =~ ^[0-9]+$ ]]
}

# Al desactivar se cierran los traslados abiertos: quien lo ha pedido se
# quedaría a medias sin saberlo.
exigir_sin_traslados_abiertos() {
  local panel
  panel=$(contenedor_panel_conocido)
  if ! contar_traslados "$panel"; then
    fallo "No se ha podido comprobar en el panel ($panel) si hay traslados abiertos: no se ha cambiado nada. Para desactivarlo sin comprobarlo: sudo mailway traslado off --con-abiertos"
  fi
  [ "$TRASLADOS_ABIERTOS" = 0 ] ||
    fallo "Traslados abiertos: $TRASLADOS_ABIERTOS. No se ha cambiado nada: espera a que terminen o avisa a sus titulares (están en Actividad, «Traslado del correo anterior solicitado»). Para cerrarlos y desactivarlo: sudo mailway traslado off --con-abiertos"
}

# --activar-traslado y --desactivar-traslado: el cambio en deploy/.env; lo
# aplica a continuación la actualización de siempre.
cambiar_traslado() {
  [ -f "$ENV_FILE" ] || fallo "No existe $ENV_FILE: Mailway no está instalado aquí (sudo bash deploy/instalar.sh)."
  tomar_cerrojo_motor
  if [ "$1" = activar ]; then
    fijar_en_env MAILWAY_TRASLADO 1
    info "Activando el traslado del correo de otro proveedor (MAILWAY_TRASLADO=1 en $ENV_FILE); a continuación se aplica como --actualizar."
  else
    if traslado_activo && [ "$TRASLADO_CON_ABIERTOS" = 0 ]; then exigir_sin_traslados_abiertos; fi
    fijar_en_env MAILWAY_TRASLADO "" MAILWAY_TRASLADO_TOKEN ""
    info "Desactivando el traslado del correo de otro proveedor; a continuación se aplica como --actualizar."
  fi
}

# Desactivado: fuera sus contenedores, si los hay. No guardan nada.
retirar_traslado() {
  local c hay=0
  for c in mailway-traslado mailway-traslado-salida; do
    if docker inspect --type container "$c" >/dev/null 2>&1; then hay=1; fi
  done
  [ "$hay" = 1 ] || return 0
  if compose_q --profile traslado rm -s -f mailway-traslado mailway-traslado-salida; then
    ok "Traslado de correo desactivado: contenedores retirados."
  else
    aviso "No se han podido retirar los contenedores del traslado. Retíralos manualmente: docker rm -f mailway-traslado mailway-traslado-salida"
  fi
}

# --estado-traslado: solo lectura.
estado_traslado() {
  local c panel fallos=0 tiene=0
  titulo "Traslado del correo de otro proveedor"
  if ! traslado_activo; then
    info "Desactivado. Para activarlo: sudo mailway traslado on"
  else
    ok "Activo (MAILWAY_TRASLADO=1)."
    for c in mailway-traslado mailway-traslado-salida; do
      comprobar_contenedor "$c" || fallos=$((fallos + 1))
    done
  fi
  panel=$(contenedor_panel_conocido)
  if ! en_marcha "$panel"; then
    info "El panel ($panel) no está en marcha en este servidor: no se comprueba su secreto."
    return "$fallos"
  fi
  if grep -qE '^MAILWAY_TRASLADO_TOKEN=.' <<<"$(entorno_contenedor "$panel")"; then tiene=1; fi
  if traslado_activo && [ "$tiene" = 0 ]; then
    aviso "El panel ($panel) no tiene el secreto: no ofrece el traslado. Repite sudo mailway update -y --reaplicar."
    fallos=$((fallos + 1))
  elif traslado_activo; then
    ok "El panel ($panel) tiene el secreto."
  elif [ "$tiene" = 1 ]; then
    aviso "El panel ($panel) aún tiene el secreto y ofrece el traslado: repite sudo mailway update -y --reaplicar."
    fallos=$((fallos + 1))
  fi
  if contar_traslados "$panel"; then
    info "Traslados abiertos: $TRASLADOS_ABIERTOS."
  else
    aviso "El panel ($panel) no ha podido decir cuántos traslados hay abiertos."
  fi
  return "$fallos"
}

# Espera a los dos contenedores del traslado, si está activo.
comprobar_traslado_levantado() {
  traslado_activo || return 0
  if esperar_sano mailway-traslado-salida 120 && esperar_sano mailway-traslado 120; then
    ok "Traslado del correo de otro proveedor en marcha (mailway-traslado y mailway-traslado-salida)."
  else
    aviso "El traslado del correo de otro proveedor aún no está sano. Revisa: docker logs mailway-traslado y docker logs mailway-traslado-salida"
  fi
}

# Espera a que Bulwark y su pasarela estén sanos, si está activo.
comprobar_bulwark_levantado() {
  bulwark_activo || return 0
  if esperar_sano mailway-bulwark 180 && esperar_sano mailway-bulwark-gw 60; then
    ok "Bulwark en marcha (mailway-bulwark y su pasarela, mailway-bulwark-gw)."
  else
    aviso "Bulwark aún no está sano. Revisa: docker logs mailway-bulwark y docker logs mailway-bulwark-gw"
  fi
}

# --activar-bulwark y --desactivar-bulwark: el cambio en deploy/.env y, a
# continuación, la actualización de siempre (--actualizar), que levanta o
# retira los contenedores y pone o quita las variables del panel. Con la 0.15,
# activarlo se niega sin cambiar nada. --ofrecer-roundcube y
# --retirar-roundcube, igual con MAILWAY_DISENO_ANTERIOR: la
# actualización recrea la pasarela de Bulwark, que es quien lo lee.
cambiar_bulwark() {
  [ -f "$ENV_FILE" ] || fallo "No existe $ENV_FILE: Mailway no está instalado aquí (sudo bash deploy/instalar.sh)."
  tomar_cerrojo_motor
  MOTOR=$(motor_configurado)
  if [ "$1" = ofrecer-roundcube ]; then
    fijar_en_env MAILWAY_DISENO_ANTERIOR 1
    info "Ofreciendo Roundcube en los webmail con Bulwark (MAILWAY_DISENO_ANTERIOR=1 en $ENV_FILE); a continuación se aplica como --actualizar."
  elif [ "$1" = retirar-roundcube ]; then
    fijar_en_env MAILWAY_DISENO_ANTERIOR 0
    info "Retirando Roundcube de los webmail con Bulwark (MAILWAY_DISENO_ANTERIOR=0 en $ENV_FILE): quien lo usaba pasa a Bulwark; a continuación se aplica como --actualizar."
  elif [ "$1" = activar ]; then
    if ! motor_jmap; then
      fallo "Bulwark necesita Stalwart 0.16 o 1.x y este servidor usa la 0.15: no se ha cambiado nada. Pasa antes a la 0.16 (con vuelta atrás si algo falla) con sudo mailway migrar-motor y después activa Bulwark con sudo mailway bulwark on."
    fi
    fijar_en_env MAILWAY_BULWARK 1
    info "Activando Bulwark (MAILWAY_BULWARK=1 en $ENV_FILE); a continuación se aplica como --actualizar."
  else
    fijar_en_env MAILWAY_BULWARK 0
    info "Desactivando Bulwark (MAILWAY_BULWARK=0 en $ENV_FILE): sus clientes vuelven a Roundcube; sus volúmenes y sus secretos se conservan."
  fi
  MOTOR=""
}

# --estado-bulwark: solo lectura.
estado_bulwark() {
  local pedido c estado panel v vols="" fallos=0
  pedido=$(leer_env MAILWAY_BULWARK)
  titulo "Bulwark"
  if bulwark_activo; then
    ok "Activo (MAILWAY_BULWARK=1, $(nombre_motor "$MOTOR"))."
  elif [ "$pedido" = 1 ]; then
    aviso "MAILWAY_BULWARK=1, pero el motor es $(nombre_motor "$MOTOR"): Bulwark necesita la 0.16 o la 1.x."
    fallos=$((fallos + 1))
  elif [ -z "$pedido" ] && motor_jmap; then
    info "Aún sin activar: lo activa la próxima actualización, o ya con sudo mailway bulwark on"
  elif [ -z "$pedido" ]; then
    info "Desactivado: necesita Stalwart 0.16 o 1.x. Se activará en la primera actualización tras migrar el motor (sudo mailway migrar-motor)."
  else
    info "Desactivado (MAILWAY_BULWARK=0). Para activarlo (con Stalwart 0.16 o 1.x): sudo mailway bulwark on"
  fi
  if [ "$(leer_env MAILWAY_DISENO_ANTERIOR)" = 0 ]; then
    info "Roundcube en los webmail con Bulwark: retirado (MAILWAY_DISENO_ANTERIOR=0). Para ofrecerlo de nuevo: sudo mailway bulwark roundcube on"
  else
    info "Roundcube en los webmail con Bulwark: disponible en webmail.<dominio>/roundcube/. Para retirarlo: sudo mailway bulwark roundcube off"
  fi
  for c in mailway-bulwark mailway-bulwark-gw; do
    estado=$(estado_contenedor "$c")
    if bulwark_activo; then
      if [ "$estado" = healthy ]; then ok "$c: en marcha y sano."; else
        aviso "$c: $estado. Revisa: docker logs $c"
        fallos=$((fallos + 1))
      fi
    elif [ "$estado" != ausente ]; then
      aviso "$c: $estado, con Bulwark desactivado. Lo retira sudo mailway update -y --reaplicar."
    fi
  done
  for v in "${BULWARK_VOLUMENES[@]}"; do
    if docker volume inspect "$v" >/dev/null 2>&1; then vols+=" $v"; fi
  done
  if [ -n "$vols" ]; then info "Volúmenes:$vols"; else info "Sin volúmenes de Bulwark."; fi
  if [ -n "$(leer_env BULWARK_SESSION_SECRET)" ] && [ -n "$(leer_env BULWARK_ADMIN_PASSWORD)" ]; then
    info "Secretos: en $ENV_FILE (BULWARK_SESSION_SECRET y BULWARK_ADMIN_PASSWORD)."
  elif bulwark_activo; then
    aviso "Faltan sus secretos en $ENV_FILE: repite sudo mailway bulwark on."
    fallos=$((fallos + 1))
  fi
  # Qué tiene el panel (solo si las variables están, nunca sus valores).
  panel=$(contenedor_panel_conocido)
  if en_marcha "$panel"; then
    v=$(entorno_contenedor "$panel" | grep -cE '^MAILWAY_BULWARK_(URL|ADMIN_PASSWORD|BACKEND_URL)=.' || true)
    if bulwark_activo && [ "$v" != 3 ]; then
      aviso "El panel ($panel) no tiene las tres variables de Bulwark: no lo ofrece. Repite sudo mailway update -y --reaplicar (junto a Skyway, redespliega el panel)."
      fallos=$((fallos + 1))
    elif bulwark_activo; then
      ok "El panel ($panel) tiene las variables de Bulwark."
    elif [ "$v" != 0 ]; then
      aviso "El panel ($panel) aún tiene variables de Bulwark: repite sudo mailway update -y --reaplicar."
    fi
  else
    info "El panel ($panel) no está en marcha en este servidor: no se comprueban sus variables."
  fi
  return "$fallos"
}

# ------------------------------------------------------------ contenedores --

# Una sola vez, antes de volver a crear el motor: conserva 12 meses el registro
# de su contenedor, que Docker elimina con él. El almacén de tráfico del panel
# (Ley 25/2007) existe desde la 1.16; de lo anterior no hay otra copia. La
# carpeta es la constancia de que ya se ha hecho: una instalación nueva la crea
# vacía. Si no se puede guardar, no se sigue: aún no se ha tocado el motor.
CARPETA_REGISTROS_MOTOR="$DEPLOY_DIR/.registros-motor"
conservar_registro_motor() {
  local carpeta=$CARPETA_REGISTROS_MOTOR nueva="$CARPETA_REGISTROS_MOTOR.parcial"
  if [ -d "$carpeta" ]; then
    # Vencido el plazo, se elimina.
    find "$carpeta" -maxdepth 1 -type f -name 'mailway-motor-*.log.gz' -mtime +365 -delete
    return 0
  fi
  rm -rf "$nueva"
  (umask 077 && mkdir "$nueva") || fallo "No se ha podido crear $nueva."
  if docker inspect --type container mailway-mail >/dev/null 2>&1; then
    # En un subshell con pipefail: un registro a medias no cuenta como guardado.
    if ! (set -o pipefail; umask 077; docker logs mailway-mail 2>&1 | gzip -c >"$nueva/mailway-motor-$(date -u +%Y%m%d-%H%M%S).log.gz"); then
      rm -rf "$nueva"
      fallo "No se ha podido guardar el registro del motor (¿espacio en disco?). No se ha cambiado nada en el motor: libera espacio y repite la actualización."
    fi
    ok "Registro anterior del motor guardado en $carpeta (12 meses; solo lo lee root)."
  fi
  mv "$nueva" "$carpeta"
}

levantar_servicios() {
  titulo "Motor de correo y webmail"
  conservar_registro_motor
  retirar_contenedores_anteriores
  local perfiles=()
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 1 ]; then perfiles+=(--profile proxy); fi

  if [ "$ACTUALIZAR" = 1 ]; then descargar_imagenes ${perfiles[@]+"${perfiles[@]}"}; fi
  if [ "$CON_SKYWAY" = 0 ]; then
    info "Compilando el panel (la primera vez tarda unos minutos)…"
    compose_q ${perfiles[@]+"${perfiles[@]}"} build mailway-panel
  fi
  # Primero su resolutor DNS, para que el motor arranque ya con él (si no
  # arranca, el motor usa los de respaldo y lo dice --comprobar); después el
  # motor: el webmail (y el panel) esperan a que esté sano.
  compose_q ${perfiles[@]+"${perfiles[@]}"} up -d mailway-dns ||
    aviso "El resolutor DNS del motor (mailway-dns) no arranca: el motor usará los de respaldo. Revisa: docker logs mailway-dns"
  compose_q ${perfiles[@]+"${perfiles[@]}"} up -d --remove-orphans mailway-mail
  if motor_jmap; then
    preparar_motor_016
  elif ! esperar_sano mailway-mail 150; then
    # Núcleos sin IPv6: la configuración por defecto escucha en [::] y
    # Stalwart no abre ningún puerto. Se pasa a IPv4.
    if docker exec mailway-mail sh -c 'grep -qs "Address family not supported" /opt/stalwart/logs/*' 2>/dev/null; then
      aviso "El núcleo no admite IPv6: el motor pasa a escuchar solo en IPv4."
      docker exec mailway-mail sed -i 's/"\[::\]:/"0.0.0.0:/' /opt/stalwart/etc/config.toml
      docker restart mailway-mail >/dev/null
      esperar_sano mailway-mail 90 || fallo "El motor no arranca. Revisa: docker exec mailway-mail tail -n 50 /opt/stalwart/logs/stalwart.log.$(date -u +%F)"
    else
      fallo "El motor no arranca. Revisa: docker logs mailway-mail y docker exec mailway-mail ls /opt/stalwart/logs"
    fi
  fi
  ok "Motor en marcha (mailway-mail, $(nombre_motor "$MOTOR"))."
  compose_q ${perfiles[@]+"${perfiles[@]}"} up -d --remove-orphans
  if esperar_sano mailway-mail-gw 60; then
    ok "Pasarela del motor en marcha (mailway-mail-gw): Traefik llega al motor por ella."
  else
    aviso "La pasarela del motor aún no está sana: sin ella, https://$MAIL_HOSTNAME no responde. Revisa: docker logs mailway-mail-gw"
  fi
  if esperar_sano mailway-webmail 180; then
    ok "Webmail en marcha (mailway-webmail)."
  else
    aviso "El webmail aún no está sano. Revisa: docker logs mailway-webmail"
  fi
  comprobar_bulwark_levantado
  comprobar_traslado_levantado
  if [ "$CON_SKYWAY" = 0 ]; then
    if esperar_sano mailway-panel 120; then ok "Panel en marcha (mailway-panel)."; else aviso "El panel aún no está sano. Revisa: docker logs mailway-panel"; fi
  fi
}

# ------------------------------------------------ Stalwart 0.16 y 1.x --
#
# Las dos series con la gestión por JMAP arrancan, se configuran y se
# comprueban igual: estas funciones (con «016» en el nombre, la primera que
# lo hizo) valen para las dos. Lo poco que cambia de nombre en la 1.x se
# resuelve aquí (el arranque inicial, las comprobaciones) o en el panel.

# ¿Responde el motor (0.16 o 1.x) en /healthz/<live|ready>? Desde dentro de su
# contenedor (la imagen trae curl), sin credenciales. La cabecera evita que
# la 0.16, que confía en X-Forwarded-For detrás de Traefik, anote cada
# consulta como una petición sin ella; es la IP del propio motor en la red
# interna porque la 1.x rechaza (400) una de bucle local.
#   motor_responde <contenedor> [live|ready]
motor_responde() {
  docker exec "$1" curl -fsS -o /dev/null --max-time 5 -H "X-Forwarded-For: ${MAIL_INTERNAL_IP:-10.203.53.10}" \
    "http://127.0.0.1:8080/healthz/${2:-live}" >/dev/null 2>&1
}

# ¿Acepta conexiones el motor en ese puerto? Dentro de su contenedor, sin
# credenciales: una escucha nueva de la 0.16 o la 1.x (el 587) solo se abre al
# reiniciarlo, aunque ya figure en sus ajustes.
#   puerto_abierto_motor <contenedor> <puerto>
puerto_abierto_motor() {
  docker exec "$1" bash -c "exec 3<>/dev/tcp/127.0.0.1/$2" >/dev/null 2>&1
}

# Espera a que el motor (0.16 o 1.x) responda; se rinde antes si su contenedor se para
# (un arranque que aborta no se arregla esperando).
#   esperar_motor_016 <contenedor> <segundos> [live|ready]
esperar_motor_016() {
  local contenedor=$1 max=$2 punto=${3:-live} t=0
  while [ "$t" -lt "$max" ]; do
    if motor_responde "$contenedor" "$punto"; then return 0; fi
    if ! en_marcha "$contenedor"; then return 1; fi
    sleep 3
    t=$((t + 3))
  done
  return 1
}

# Motor 0.16 o 1.x recién levantado por Compose: si aún no tiene configuración
# (/etc/stalwart/config.json), es su primer arranque y está en modo
# «bootstrap» (solo el puerto 8080); se completa y se reinicia. Con ella, solo
# se espera a que esté sano.
preparar_motor_016() {
  esperar_motor_016 mailway-mail 120 live ||
    fallo "El motor no arranca. Revisa: docker logs mailway-mail"
  if ! docker exec mailway-mail test -f /etc/stalwart/config.json; then
    arranque_inicial_016
  fi
  if ! { esperar_motor_016 mailway-mail 150 ready && esperar_sano mailway-mail 150; }; then
    fallo "El motor no arranca. Revisa: docker logs mailway-mail"
  fi
}

# Primer arranque de una instalación nueva con Stalwart 0.16 o 1.x, sin asistente:
# el objeto Bootstrap por JMAP, con el administrador de recuperación
# (STALWART_RECOVERY_ADMIN, la contraseña de deploy/.env). Nombre del
# servidor; como dominio por defecto, uno reservado con ese mismo nombre (así
# ningún dominio de un cliente queda como el del sistema, que el motor no deja
# borrar); sin certificado ni DKIM propios del motor (el certificado lo lleva
# el extractor desde Traefik; las claves DKIM de cada dominio, el panel) y el
# registro de eventos en la salida estándar (docker logs). El motor escribe
# config.json, pero no se reinicia solo. El nombre del servidor es
# serverHostname en la 0.16 y defaultHostname en la 1.x (con el otro, el
# motor responde invalidProperties).
arranque_inicial_016() {
  local cuerpo detalle nombre=serverHostname
  if [ "$MOTOR" = "$MOTOR_1" ]; then nombre=defaultHostname; fi
  info "Primer arranque de $(nombre_motor "$MOTOR"): nombre del servidor $MAIL_HOSTNAME y registro en «docker logs mailway-mail»…"
  docker image inspect "$IMAGEN_CURL" >/dev/null 2>&1 || docker pull -q "$IMAGEN_CURL" >/dev/null
  cuerpo=$(jmap_cuerpo "[[\"x:Bootstrap/set\",{\"update\":{\"singleton\":{\"$nombre\":\"$MAIL_HOSTNAME\",\"defaultDomain\":\"$MAIL_HOSTNAME\",\"requestTlsCertificate\":false,\"generateDkimKeys\":false,\"tracer\":{\"@type\":\"Stdout\",\"ansi\":false,\"buffered\":false}}}},\"b\"]]")
  jmap_motor "$cuerpo"
  # Si va bien, la respuesta trae la contraseña de una cuenta de
  # administración que crea el motor (admin@<nombre>): no se muestra ni se
  # guarda, y la cuenta se retira después (Mailway usa la de recuperación).
  if [ "$RESP_CODE" != 200 ] || [ -z "$(campo_json '.methodResponses[0][1].updated.singleton // empty | keys | join(",")')" ]; then
    detalle=$(jmap_error)
    if [ -z "$detalle" ]; then
      detalle=$(campo_json '.methodResponses[0][1].notUpdated.singleton // empty | "\(.type)\(if .description then ": \(.description)" else "" end)"')
    fi
    RESP_BODY=""
    if [ "$RESP_CODE" = 401 ]; then
      fallo "El motor rechaza la contraseña de $ENV_FILE (STALWART_ADMIN_PASSWORD) en su primer arranque."
    fi
    fallo "El motor no ha completado su primer arranque (${detalle:-sin detalle}). Si su volumen ya tenía datos de otra instalación, no se toca: revisa docker logs mailway-mail."
  fi
  RESP_BODY=""
  docker restart mailway-mail >/dev/null
  esperar_motor_016 mailway-mail 150 ready || fallo "El motor no vuelve tras su primer arranque. Revisa: docker logs mailway-mail"
  ok "$(nombre_motor "$MOTOR") configurado: $MAIL_HOSTNAME, sin certificado ni claves DKIM propios y registro en docker logs."
  retirar_admin_del_arranque
}

# El primer arranque crea admin@<nombre del servidor> con rol de
# administración y una contraseña aleatoria que nadie guarda: una cuenta con
# todos los permisos que no usa nadie. Se borra (aún vacía), solo si es la
# única cuenta del motor. Si no se puede, se avisa y se sigue.
retirar_admin_del_arranque() {
  local ids
  jmap_motor "$(jmap_cuerpo '[["x:Account/query",{},"q"],["x:Account/get",{"#ids":{"resultOf":"q","name":"x:Account/query","path":"/ids"},"properties":["emailAddress","roles"]},"g"]]')"
  ids=$(campo_json --arg a "admin@$MAIL_HOSTNAME" '(.methodResponses[1][1].list // []) as $l | if ($l | length) == 1 then ($l[] | select(.emailAddress == $a and .roles["@type"] == "Admin") | .id) else empty end')
  if [ -z "$ids" ] || ! id_simple "$ids"; then return 0; fi
  jmap_motor "$(jmap_cuerpo "[[\"x:Account/set\",{\"destroy\":[\"$ids\"]},\"d\"]]")"
  if [ -n "$(campo_json --arg i "$ids" '.methodResponses[0][1].destroyed // [] | map(select(. == $i)) | .[0] // empty')" ]; then
    ok "Retirada la cuenta admin@$MAIL_HOSTNAME que crea el primer arranque (Mailway usa el administrador de recuperación)."
  else
    aviso "No se ha podido retirar la cuenta admin@$MAIL_HOSTNAME que crea el primer arranque del motor ($(jmap_error)): no tiene uso y nadie conoce su contraseña."
  fi
}

# Ajustes del motor 0.16 o 1.x que dependen del instalador: el certificado. Lo demás
# (nombre del servidor, X-Forwarded-For, exención de la red interna, envío por
# 587…) lo aplica el panel con su herramienta en cuanto está en marcha
# (aplicar_ajustes_mailway). El certificado de IMAP/SMTP es siempre el que
# Traefik obtiene para el nombre del servidor de correo: el ACME propio de la
# 0.16 y la 1.x obligaría a darle la gestión automática del DNS de un dominio.
configurar_motor_016() {
  if [ -n "$CF_TOKEN" ]; then
    info "Con $(nombre_motor "$MOTOR") el certificado de IMAP/SMTP es el de Traefik: el token de Cloudflare sirve para el DNS y para el panel."
  fi
  if [ "$CON_SKYWAY" = 1 ] && [ -z "$TRAEFIK_ACME_VOLUME" ]; then
    RESUMEN_CERT="SIN CERTIFICADO: no se encuentra el volumen de certificados de Traefik (TRAEFIK_ACME_VOLUME en deploy/.env)"
    aviso "No se ha encontrado el volumen de certificados de Traefik: sin él, el motor no tiene certificado para IMAP y SMTP. Indica TRAEFIK_ACME_VOLUME en deploy/.env y repite con --actualizar."
    return 0
  fi
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 0 ]; then
    RESUMEN_CERT="SIN CERTIFICADO: sin el Traefik propio (puertos 80/443 ocupados), el motor no tiene de dónde obtenerlo"
    aviso "Sin el Traefik propio (80/443 ocupados), el motor no tiene certificado para IMAP y SMTP: los programas de correo avisarán. Libera 80/443 y repite con --actualizar (sección 7 de docs/DESPLIEGUE-SKYWAY.md)."
    return 0
  fi
  info "Extrayendo el certificado que obtiene Traefik para $MAIL_HOSTNAME…"
  CERT_CONFIGURADO=1
  aplicar_extractor
}

# Descarga las imágenes nuevas (--actualizar). Si no se puede (límite de
# descargas de Docker Hub, sin conexión), el motor y el webmail siguen con
# las anteriores, que pueden no tener los últimos parches de seguridad (la del
# webmail es una etiqueta que los recibe): se avisa y queda en el resumen.
#   descargar_imagenes [perfiles de compose]
descargar_imagenes() {
  info "Descargando imágenes…"
  if compose "$@" pull --quiet --ignore-buildable 2>/dev/null || compose "$@" pull --quiet; then
    RESUMEN_IMAGENES="descargadas las últimas versiones"
    return 0
  fi
  RESUMEN_IMAGENES="NO DESCARGADAS: el motor y el webmail siguen con las imágenes anteriores"
  aviso "No se han podido descargar las imágenes nuevas: el motor y el webmail siguen con las anteriores, que pueden no tener los últimos parches de seguridad."
  aviso "El motivo está arriba (por ejemplo, el límite de descargas de Docker Hub o la falta de conexión). Cuando se resuelva, repite con --actualizar."
}

configurar_motor() {
  titulo "Ajustes del motor"
  if motor_jmap; then
    configurar_motor_016
    return 0
  fi
  docker image inspect "$IMAGEN_CURL" >/dev/null 2>&1 || docker pull -q "$IMAGEN_CURL" >/dev/null
  # Nombre del servidor, confianza en el proxy y exención de la red interna:
  # lo mismo que aplica el panel con «Aplicar ajustes recomendados».
  if motor_ajustes \
    server.hostname "$MAIL_HOSTNAME" \
    http.use-x-forwarded true \
    "server.allowed-ip.$INTERNAL_SUBNET" ""; then
    ok "Nombre del servidor ($MAIL_HOSTNAME), proxy y exención de $INTERNAL_SUBNET aplicados."
  else
    aviso "No se han podido aplicar todos los ajustes; el panel permite repetirlo en Ajustes → Servidor de correo."
  fi

  # Lo ya configurado (por el panel o por una ejecución anterior) se respeta,
  # salvo el nombre al que se emite si ha cambiado. Sin acme.mailway.secret:
  # es el token de Cloudflare y no debe pasar por aquí.
  local existentes con_volcado=0 volcado_antiguo=0 anterior="" acme=0
  existentes=$(motor_api GET '/api/settings/keys?keys=acme.mailway.directory,acme.mailway.domains.0,acme.mailway.origin,certificate.mailway.cert,certificate.mailway.private-key,certificate.mailway.subjects.0,certificate.default.cert,certificate.default.private-key' 2>/dev/null || true)
  if printf '%s' "$existentes" | grep -q '"certificate.mailway.cert"'; then con_volcado=1; fi
  if certificado_del_volcado_antiguo "$existentes"; then volcado_antiguo=1; fi
  if [ -z "$CF_TOKEN" ] && printf '%s' "$existentes" | grep -q '"acme.mailway.directory"'; then
    acme_al_nombre_actual "$existentes" || acme=$?
    if [ "$acme" = 0 ]; then
      CERT_CONFIGURADO=1
      RESUMEN_CERT="Let's Encrypt emitido por el propio motor (configurado antes)"
      ok "El motor ya emite su certificado con Let's Encrypt."
    elif [ "$acme" = 2 ]; then
      CERT_CONFIGURADO=1
      RESUMEN_CERT="Let's Encrypt emitido por el propio motor, ahora para $MAIL_HOSTNAME (tarda unos minutos)"
    fi
    if [ "$volcado_antiguo" = 1 ]; then retirar_certificado_antiguo; fi
    extractor_con_acme "$con_volcado" "$volcado_antiguo"
    certificado_mailway_al_nombre_actual "$con_volcado" "$existentes"
    return 0
  fi
  if [ -z "$CF_TOKEN" ] && [ "$volcado_antiguo" = 1 ]; then
    pasar_volcado_antiguo_al_extractor
    return 0
  fi
  if [ -z "$CF_TOKEN" ] && printf '%s' "$existentes" | grep -q '"certificate.default.cert"'; then
    CERT_CONFIGURADO=1
    RESUMEN_CERT="certificado propio configurado manualmente en el motor"
    ok "El motor ya tiene un certificado configurado manualmente; no se modifica."
    if [ -n "$MAIL_HOSTNAME_ANTERIOR" ]; then
      RESUMEN_CERT+=" (comprueba que cubre $MAIL_HOSTNAME)"
      aviso "Con el nombre nuevo, comprueba que ese certificado cubre $MAIL_HOSTNAME: Ajustes → Servidor de correo o deploy/instalar.sh --comprobar."
    fi
    return 0
  fi
  if [ -z "$CF_TOKEN" ] && [ "$con_volcado" = 1 ]; then
    anterior=$(certificado_de_otro_nombre "$existentes")
  fi
  if [ -z "$CF_TOKEN" ] && [ "$con_volcado" = 1 ] && [ -z "$anterior" ]; then
    # Instalación que ya usa el certificado de Traefik: mismas rutas, ahora
    # con el extractor. El nombre del servidor como sujeto explícito hace que
    # el motor lo sustituya al recargar aunque el certificado nuevo sea un
    # comodín (sin él, conservaría en memoria el exacto anterior).
    if ! printf '%s' "$existentes" | grep -q '"certificate.mailway.subjects.0"'; then
      motor_ajustes certificate.mailway.subjects.0 "$MAIL_HOSTNAME" ||
        aviso "No se ha podido añadir $MAIL_HOSTNAME como sujeto del certificado; el extractor funciona igualmente."
    fi
    CERT_CONFIGURADO=1
    aplicar_extractor
    return 0
  fi
  if [ -n "$anterior" ]; then
    # MAIL_HOSTNAME ha cambiado: el motor sigue con el par del nombre anterior
    # (el extractor ya no lo retira mientras el motor lo use) y pasa al nuevo
    # más abajo, en una sola operación, en cuanto el extractor lo tenga.
    info "El motor usa el certificado de $anterior: pasa al de $MAIL_HOSTNAME en cuanto el extractor lo tenga, y mientras tanto conserva el anterior."
  fi

  if [ -n "$CF_TOKEN" ] && [ -n "$CF_ZONA_NOMBRE" ]; then
    # Vía preferida: el motor pide y renueva su certificado por DNS-01. El
    # certificate.default de la guía 0.x se retira en la misma petición: si
    # apunta a ficheros que ya no existen, haría fallar la recarga que activa
    # el ACME (y cualquier recarga posterior).
    local ops
    ops="[$(motor_op_insertar \
      acme.mailway.directory "$LE_DIRECTORIO" \
      acme.mailway.challenge dns-01 \
      acme.mailway.provider cloudflare \
      acme.mailway.secret "$CF_TOKEN" \
      acme.mailway.contact.0 "$LE_EMAIL" \
      acme.mailway.domains.0 "$MAIL_HOSTNAME" \
      acme.mailway.origin "$CF_ZONA_NOMBRE" \
      acme.mailway.renew-before 30d \
      acme.mailway.default true)"
    if [ "$volcado_antiguo" = 1 ]; then ops+=",$OP_RETIRAR_CERT_ANTIGUO"; fi
    ops+="]"
    if motor_cambios "$ops"; then
      CERT_CONFIGURADO=1
      RESUMEN_CERT="Let's Encrypt emitido por el propio motor (DNS-01 en Cloudflare); tarda unos minutos"
      ok "Certificado de IMAP/SMTP solicitado a Let's Encrypt por DNS-01."
      if [ "$volcado_antiguo" = 1 ]; then
        ok "Retirado certificate.default, el certificado de la instalación anterior: el motor pasa a usar el de Let's Encrypt."
      fi
      extractor_con_acme "$con_volcado" "$volcado_antiguo"
      certificado_mailway_al_nombre_actual "$con_volcado" "$existentes"
    else
      aviso "No se ha podido configurar la emisión del certificado; puede repetirse en Ajustes → Servidor de correo."
    fi
    return 0
  fi

  # Sin Cloudflare: el extractor lleva al motor el certificado que Traefik
  # obtiene para el nombre del servidor de correo (y solo ese).
  if [ "$CON_SKYWAY" = 1 ] && [ -z "$TRAEFIK_ACME_VOLUME" ]; then
    aviso "No se ha encontrado el volumen de certificados de Traefik: emite el certificado desde Ajustes → Servidor de correo."
    return 0
  fi
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 0 ]; then
    aviso "Sin proxy propio ni Cloudflare, el certificado de IMAP/SMTP se emite desde Ajustes → Servidor de correo."
    return 0
  fi
  info "Extrayendo el certificado que obtiene Traefik para $MAIL_HOSTNAME…"
  if ! arrancar_extractor; then
    aviso "No se ha podido arrancar el extractor del certificado. Revisa: docker logs mailway-certs-dumper"
    return 0
  fi
  local ruta="/opt/stalwart/certs/$MAIL_HOSTNAME"
  if ! esperar_par_del_extractor; then
    RESUMEN_CERT="pendiente: Traefik aún no tiene el certificado de $MAIL_HOSTNAME (vuelve a ejecutar con --actualizar)"
    if [ -n "$anterior" ]; then
      RESUMEN_CERT="pendiente: el motor sigue con el certificado de $anterior; Traefik aún no tiene el de $MAIL_HOSTNAME (vuelve a ejecutar con --actualizar)"
    fi
    aviso "Traefik aún no tiene el certificado de $MAIL_HOSTNAME. Cuando el DNS apunte aquí, ejecuta de nuevo con --actualizar."
    return 0
  fi
  if motor_ajustes \
    certificate.mailway.cert "%{file:$ruta/cert.pem}%" \
    certificate.mailway.private-key "%{file:$ruta/key.pem}%" \
    certificate.mailway.default true \
    certificate.mailway.subjects.0 "$MAIL_HOSTNAME"; then
    motor_api GET /api/reload/certificate >/dev/null || true
    CERT_CONFIGURADO=1
    comprobar_extractor
  else
    aviso "No se ha podido configurar el certificado de Traefik en el motor; revisa Ajustes → Servidor de correo."
  fi
}

# Espera (hasta 3 minutos) a que el extractor deje en el volumen del motor el
# par de MAIL_HOSTNAME: Traefik puede tardar en obtenerlo.
esperar_par_del_extractor() {
  local t=0 ruta="/opt/stalwart/certs/$MAIL_HOSTNAME"
  while [ "$t" -lt 180 ]; do
    if docker exec mailway-mail test -s "$ruta/cert.pem" 2>/dev/null; then return 0; fi
    sleep 5
    t=$((t + 5))
  done
  docker exec mailway-mail test -s "$ruta/cert.pem" 2>/dev/null
}

# Con el ACME del motor, certificate.mailway puede seguir apuntando al par del
# extractor de OTRO nombre: el de antes de cambiar MAIL_HOSTNAME, en una
# instalación que empezó con el extractor y añadió después un token de
# Cloudflare. El extractor solo mantiene el par del nombre actual, así que
# ese par caducaría sin que nada lo avisara (y suele ser el certificado por
# defecto). Pasa al del nombre actual en cuanto el extractor lo tiene, con el
# certificado, la clave y el sujeto en una sola operación; hasta entonces se
# conserva el anterior, y cada --actualizar lo vuelve a intentar.
#   certificado_mailway_al_nombre_actual <con certificate.mailway: 0|1> <respuesta de /api/settings/keys>
certificado_mailway_al_nombre_actual() {
  local anterior ruta="/opt/stalwart/certs/$MAIL_HOSTNAME"
  [ "$1" = 1 ] || return 0
  anterior=$(certificado_de_otro_nombre "$2")
  [ -n "$anterior" ] || return 0
  if [ "$CON_SKYWAY" = 1 ] && [ -z "$TRAEFIK_ACME_VOLUME" ]; then
    aviso "certificate.mailway usa el certificado de $anterior, que nadie renueva, y sin el volumen de certificados de Traefik no hay extractor que lo pase a $MAIL_HOSTNAME: bórralo en la web del motor (Settings → TLS → Certificates)."
    return 0
  fi
  info "certificate.mailway usa el certificado de $anterior, que ya nadie renueva: pasa al de $MAIL_HOSTNAME en cuanto el extractor lo tenga."
  if ! esperar_par_del_extractor; then
    RESUMEN_CERT+="; certificate.mailway sigue con el de $anterior hasta que Traefik tenga el de $MAIL_HOSTNAME (vuelve a ejecutar con --actualizar)"
    aviso "Traefik aún no tiene el certificado de $MAIL_HOSTNAME: certificate.mailway sigue con el de $anterior. Cuando el DNS apunte aquí, ejecuta de nuevo con --actualizar."
    return 0
  fi
  if ! motor_ajustes \
    certificate.mailway.cert "%{file:$ruta/cert.pem}%" \
    certificate.mailway.private-key "%{file:$ruta/key.pem}%" \
    certificate.mailway.subjects.0 "$MAIL_HOSTNAME"; then
    RESUMEN_CERT+="; certificate.mailway sigue con el de $anterior, que nadie renueva (vuelve a ejecutar con --actualizar)"
    aviso "No se ha podido pasar certificate.mailway al certificado de $MAIL_HOSTNAME: sigue con el de $anterior, que nadie renueva. Repite con --actualizar."
    return 0
  fi
  motor_api GET /api/reload/certificate >/dev/null || true
  # Con el ACME de otra zona, el motor sigue emitiendo para el nombre
  # anterior, pero ya tiene un certificado válido para el nuevo: este.
  CERT_CONFIGURADO=1
  RESUMEN_CERT+="; certificate.mailway, con el de Traefik para $MAIL_HOSTNAME que mantiene el extractor"
  ok "certificate.mailway pasa del certificado de $anterior al de $MAIL_HOSTNAME, que mantiene el extractor."
}

# Valor de un ajuste en la respuesta de /api/settings/keys, sin espacios
# alrededor (la web del motor los deja al editar) y en minúsculas.
#   valor_ajuste <respuesta> <clave>
valor_ajuste() {
  printf '%s' "$1" | jqr -r --arg k "$2" '.data[$k] // "" | gsub("^\\s+|\\s+$"; "") | ascii_downcase' 2>/dev/null || true
}

# Nombre al que apunta certificate.mailway si son las rutas del extractor de
# OTRO nombre (/opt/stalwart/certs/<nombre>/cert.pem y key.pem): el de antes
# de cambiar MAIL_HOSTNAME. Nada si es el actual o si son otras rutas.
certificado_de_otro_nombre() {
  local cert clave re='^%\{file:/opt/stalwart/certs/([^/{}%]+)/(cert|key)\.pem\}%$' nombre
  cert=$(valor_ajuste "$1" certificate.mailway.cert)
  clave=$(valor_ajuste "$1" certificate.mailway.private-key)
  [[ $cert =~ $re ]] && [ "${BASH_REMATCH[2]}" = cert ] || return 0
  nombre=${BASH_REMATCH[1]}
  [[ $clave =~ $re ]] && [ "${BASH_REMATCH[1]}" = "$nombre" ] && [ "${BASH_REMATCH[2]}" = key ] || return 0
  if [ "$nombre" != "$MAIL_HOSTNAME" ] && host_valido "$nombre"; then printf '%s' "$nombre"; fi
}

# El ACME del motor ya configurado emite para acme.mailway.domains.0. Si el
# nombre del servidor ha cambiado, pasa al nuevo con el token que ya guarda
# el motor, siempre que el nombre nuevo esté en la misma zona de Cloudflare
# (acme.mailway.origin): de otra zona, ese token puede no tener acceso y el
# motor se quedaría sin poder renovar. Devuelve 0 si ya emite para el nombre
# actual, 2 si se acaba de pasar a él y 1 si sigue con el anterior.
acme_al_nombre_actual() {
  local dominio zona
  dominio=$(valor_ajuste "$1" acme.mailway.domains.0)
  zona=$(valor_ajuste "$1" acme.mailway.origin)
  zona=${zona%.}
  if [ -z "$dominio" ] || [ "$dominio" = "$MAIL_HOSTNAME" ]; then return 0; fi
  if [ -n "$zona" ] && [ "$MAIL_HOSTNAME" != "$zona" ] && [ "${MAIL_HOSTNAME%".$zona"}" = "$MAIL_HOSTNAME" ]; then
    CERT_CONFIGURADO=0
    RESUMEN_CERT="PENDIENTE: el motor sigue emitiendo para $dominio; $MAIL_HOSTNAME no está en la zona $zona de su token de Cloudflare"
    aviso "El motor emite su certificado para $dominio en la zona $zona de Cloudflare, y $MAIL_HOSTNAME no está en ella: su token puede no tener acceso a la zona nueva."
    aviso "Repite con CLOUDFLARE_API_TOKEN (Zona: Lectura y DNS: Edición en la zona de $MAIL_HOSTNAME) o emítelo en Ajustes → Servidor de correo → certificado automático."
    return 1
  fi
  if motor_ajustes acme.mailway.domains.0 "$MAIL_HOSTNAME"; then
    ok "El motor pasa a emitir su certificado para $MAIL_HOSTNAME (antes, $dominio) con el token de Cloudflare que ya tenía; tarda unos minutos."
    return 2
  fi
  CERT_CONFIGURADO=0
  RESUMEN_CERT="PENDIENTE: no se ha podido pasar el certificado del motor de $dominio a $MAIL_HOSTNAME"
  aviso "No se ha podido pasar el certificado del motor de $dominio a $MAIL_HOSTNAME: emítelo en Ajustes → Servidor de correo → certificado automático."
  return 1
}

# Extractor del certificado de Traefik (servicio certs-dumper, perfil «tls»;
# deploy/tls/extractor.py). Se recrea siempre: así arranca con el código
# actual tras un «git pull» y, en las instalaciones anteriores, sustituye al
# volcado de traefik-certs-dumper, que copiaba al volumen del motor las claves
# privadas de todos los dominios de Traefik (el extractor retira esas copias).
arrancar_extractor() {
  compose_q --profile tls up -d --force-recreate certs-dumper
}

# Espera a que el extractor confirme que el motor sirve el certificado en 993
# y 465. Mientras no lo logra, lo comprueba cada 30 segundos.
esperar_extractor() {
  local t=0 max=${1:-150}
  while [ "$t" -lt "$max" ]; do
    if docker exec mailway-certs-dumper python /app/extractor.py estado >/dev/null 2>&1; then return 0; fi
    sleep 5
    t=$((t + 5))
  done
  return 1
}

comprobar_extractor() {
  info "Esperando a que el extractor compruebe el certificado que sirve el motor en 993 y 465…"
  if esperar_extractor 150; then
    RESUMEN_CERT="el de Traefik, aplicado por el extractor y comprobado en 993 y 465 (renovación automática)"
    ok "El motor sirve en 993 y 465 el certificado de Traefik para $MAIL_HOSTNAME."
  else
    RESUMEN_CERT="el de Traefik, configurado; el extractor aún no lo ha comprobado (deploy/instalar.sh --comprobar)"
    aviso "El extractor aún no ha comprobado el certificado. Estado: docker exec mailway-certs-dumper python /app/extractor.py estado"
  fi
}

# La guía 0.x arrancaba traefik-certs-dumper y apuntaba certificate.default
# a los ficheros que volcaba para el servidor de correo: las mismas rutas en
# las que escribe hoy el extractor. La migración retira ese volcador, así que
# un certificate.default así no es un certificado propio: sin el extractor,
# nadie lo renovaría. Uno con otras rutas sí lo es, y se respeta.
#   certificado_del_volcado_antiguo <respuesta de /api/settings/keys>
certificado_del_volcado_antiguo() {
  local ruta="/opt/stalwart/certs/$MAIL_HOSTNAME" cert clave
  printf '%s' "$1" | grep -q '"certificate.default.cert"' || return 1
  cert=$(printf '%s' "$1" | jqr -r '.data["certificate.default.cert"] // "" | gsub("^\\s+|\\s+$"; "")' 2>/dev/null || true)
  clave=$(printf '%s' "$1" | jqr -r '.data["certificate.default.private-key"] // "" | gsub("^\\s+|\\s+$"; "")' 2>/dev/null || true)
  [ "$cert" = "%{file:$ruta/cert.pem}%" ] && [ "$clave" = "%{file:$ruta/key.pem}%" ]
}

# Borra certificate.default.* (con el punto: no toca otros identificadores
# que empiecen igual).
OP_RETIRAR_CERT_ANTIGUO='{"type":"clear","prefix":"certificate.default."}'

# Instalación de la guía 0.x sin Cloudflare: el mismo certificado pasa a
# certificate.mailway (las rutas que mantiene el extractor, con el nombre del
# servidor como sujeto explícito) y certificate.default se borra en la misma
# petición, después: el motor no se queda sin certificado en ningún momento.
# El extractor sustituye al volcado antiguo y retira del volumen las claves de
# los demás dominios que este copiaba.
pasar_volcado_antiguo_al_extractor() {
  local ruta="/opt/stalwart/certs/$MAIL_HOSTNAME"
  info "El motor usa el certificado que volcaba traefik-certs-dumper (instalación anterior): pasa al extractor, que lo renueva."
  CERT_CONFIGURADO=1
  if ! motor_cambios "[$(motor_op_insertar \
    certificate.mailway.cert "%{file:$ruta/cert.pem}%" \
    certificate.mailway.private-key "%{file:$ruta/key.pem}%" \
    certificate.mailway.default true \
    certificate.mailway.subjects.0 "$MAIL_HOSTNAME"),$OP_RETIRAR_CERT_ANTIGUO]"; then
    RESUMEN_CERT="el de la instalación anterior, SIN RENOVACIÓN: no se ha podido pasar al extractor (repite con --actualizar)"
    aviso "No se ha podido pasar el certificado al extractor: el motor sigue con el de la instalación anterior, que nadie renueva. Repite con --actualizar."
    return 0
  fi
  motor_api GET /api/reload/certificate >/dev/null || true
  ok "Certificado del motor en certificate.mailway; retirado certificate.default."
  aplicar_extractor
}

# Con el ACME del motor, el certificate.default de la guía 0.x sobra: apunta a
# ficheros que ya nadie renueva y competiría con el certificado de ACME.
retirar_certificado_antiguo() {
  if motor_cambios "[$OP_RETIRAR_CERT_ANTIGUO]"; then
    ok "Retirado certificate.default, el certificado de la instalación anterior: el motor pasa a usar el de Let's Encrypt."
  else
    aviso "No se ha podido retirar certificate.default, el certificado de la instalación anterior, que ya nadie renueva. Bórralo en la web del motor (Settings → TLS → Certificates)."
  fi
}

aplicar_extractor() {
  if ! arrancar_extractor; then
    RESUMEN_CERT="el de Traefik, pero el extractor no arranca (docker logs mailway-certs-dumper)"
    aviso "No se ha podido arrancar el extractor del certificado. Revisa: docker logs mailway-certs-dumper"
    return 0
  fi
  comprobar_extractor
}

# Con el ACME del motor, el extractor solo sigue si el motor conserva además
# certificate.mailway: el motor vuelve a cargar esos ficheros en cada recarga
# de certificados y no deben caducar. Si no, se retira y se limpian del
# volumen las claves de otros dominios que dejó el volcado antiguo: también
# sin contenedor del extractor si el motor venía de ese volcado ($2 = 1), ya
# que la migración retira el contenedor de traefik-certs-dumper.
#   extractor_con_acme <con certificate.mailway: 0|1> [con el volcado antiguo: 0|1]
extractor_con_acme() {
  if [ "$1" = 1 ]; then
    if [ "$CON_SKYWAY" = 1 ] && [ -z "$TRAEFIK_ACME_VOLUME" ]; then return 0; fi
    if arrancar_extractor; then
      info "El motor conserva además certificate.mailway: el extractor mantiene esos ficheros al día sin recargar el motor."
    else
      aviso "No se ha podido arrancar el extractor del certificado. Revisa: docker logs mailway-certs-dumper"
    fi
    return 0
  fi
  if docker inspect mailway-certs-dumper >/dev/null 2>&1; then
    docker rm -f mailway-certs-dumper >/dev/null
  elif [ "${2:-0}" != 1 ]; then
    return 0
  fi
  if compose_q --profile tls run --rm --no-deps -T certs-dumper python /app/extractor.py purgar; then
    ok "El motor usa su propio ACME: sin extractor del certificado y con el volumen de certificados limpio."
  else
    aviso "No se ha podido limpiar el volumen de certificados del motor. Límpialo manualmente: docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml --profile tls run --rm --no-deps certs-dumper python /app/extractor.py purgar"
  fi
}

# --------------------------------------------- herramienta del motor (panel) --
#
# El panel trae una herramienta de terminal para el motor (dentro de su
# contenedor y como el usuario «node»): node server/dist/tools/motor.js
# <orden>. Una línea JSON por la salida estándar y el texto para las personas
# por la de errores; código 0 bien, 1 problema (JSON con ok:false y error) y
# 2 uso incorrecto. El instalador la usa para lo que sabe el panel y no el
# motor: los ajustes de Mailway en la 0.16 y la 1.x (provisionar) y, al migrar, el
# modo mantenimiento, las contraseñas guardadas y las tareas de después.

HM_SALIDA=""

# Contenedor del panel según deploy/.env: el autónomo es mailway-panel; junto
# a Skyway, el de MAILWAY_PANEL_INTERNAL_URL (o skyway-mailway-panel).
contenedor_panel_conocido() {
  local interna re='^http://(skyway-[a-z0-9][a-z0-9_.-]*):[0-9]{1,5}$'
  if [ "$CON_SKYWAY" = 0 ]; then
    printf 'mailway-panel'
    return 0
  fi
  interna=$(leer_env MAILWAY_PANEL_INTERNAL_URL)
  if [[ $interna =~ $re ]]; then printf '%s' "${BASH_REMATCH[1]}"; else printf 'skyway-mailway-panel'; fi
}

panel_tiene_herramienta_motor() { docker exec "$1" test -f server/dist/tools/motor.js 2>/dev/null; }

# Ejecuta la herramienta y deja su línea JSON en HM_SALIDA. Su texto (salida
# de errores) se muestra tal cual, como información; las líneas «Aviso:» o
# «Error:», como avisos.
#   herramienta_motor <contenedor del panel> <segundos máximos> <orden> [opciones]
herramienta_motor() {
  local panel=$1 espera=$2 codigo=0 linea
  shift 2
  preparar_errores_herramienta
  HM_SALIDA=$(timeout "$espera" docker exec -i -u node "$panel" node server/dist/tools/motor.js "$@" </dev/null 2>"$ERR_TMP") || codigo=$?
  while IFS= read -r linea || [ -n "$linea" ]; do
    case "$linea" in
      '') ;;
      Aviso:* | Error:*) aviso "${linea#*: }" ;;
      *) info "$linea" ;;
    esac
  done <"$ERR_TMP"
  rm -f "$ERR_TMP"
  ERR_TMP=""
  HM_SALIDA=$(printf '%s\n' "$HM_SALIDA" | sed -n '$p')
  if [ "$codigo" = 124 ]; then aviso "La herramienta del motor del panel no ha terminado en $espera segundos ($1)."; fi
  return "$codigo"
}

# Campo de la última salida de la herramienta (vacío si no es JSON).
hm_campo() { printf '%s' "$HM_SALIDA" | jqr -r "$@" 2>/dev/null || true; }

# Hora (HH:MM) de una marca de tiempo del panel, en milisegundos; «?» si no
# lo es.
hora_de_ms() {
  case "$1" in
    '' | *[!0-9]*) printf '?' ;;
    *) date -d "@$(($1 / 1000))" '+%H:%M' 2>/dev/null || printf '?' ;;
  esac
}

# Explica por qué «provisionar» no ha dejado todo aplicado.
explicar_provisionar() {
  local error errores faltan fallidas
  error=$(hm_campo '.error // empty')
  error=${error%.}
  errores=$(hm_campo '(.errores // []) | map(if type == "string" then . else tostring end) | join("; ")')
  faltan=$(hm_campo '[(.faltan // {}) | to_entries[] | select((.value | length) > 0) | "\(.key): \(.value | join(", "))"] | join("; ")')
  fallidas=$(hm_campo '.suspensiones.fallidas // [] | if type == "array" then join(", ") elif . == 0 then empty else tostring end')
  aviso "El panel no ha dejado el motor con los ajustes de Mailway${error:+: $error}."
  # El error ya dice el primero: la lista, solo si hay más.
  if [ -n "$errores" ] && [ "${errores%.}" != "$error" ]; then aviso "Errores: ${errores:0:600}"; fi
  if [ -n "$faltan" ]; then aviso "Faltan en el motor: ${faltan:0:600}"; fi
  if [ -n "$fallidas" ]; then aviso "Suspensiones sin reaplicar: ${fallidas:0:600}."; fi
}

# Ajustes de Mailway en el motor 0.16 o 1.x con «motor.js provisionar»: nombre del
# servidor, X-Forwarded-For, exención de la red interna, límite de contraseñas
# de aplicación, envío por 587 con STARTTLS y sin autoservicio; además
# reaplica las suspensiones y comprueba que existe en el motor todo lo que el
# panel conoce. Los sockets nuevos (el 587) solo se abren al arrancar: si la
# herramienta lo pide (restartRequired), se reinicia el motor y se repite, y
# la segunda vez ya no debe pedirlo. Devuelve 1 (y lo explica) si no queda
# todo aplicado.
#   provisionar_motor <contenedor del panel> <contenedor del motor>
provisionar_motor() {
  local panel=$1 motor=$2 intento codigo reinicio
  for intento in 1 2; do
    codigo=0
    herramienta_motor "$panel" 900 provisionar || codigo=$?
    if [ "$codigo" != 0 ] || [ "$(hm_campo '.ok')" != true ]; then
      explicar_provisionar
      return 1
    fi
    reinicio=$(hm_campo '(.restartRequired // []) | map(tostring) | join(", ")')
    # Una ejecución anterior pudo crear el 587 sin llegar a reiniciar el
    # motor: la herramienta ya no lo pide, pero el puerto sigue cerrado.
    if [ -z "$reinicio" ] && ! puerto_abierto_motor "$motor" 587; then
      reinicio="el puerto 587 aún no escucha"
    fi
    if [ -z "$reinicio" ]; then
      ok "Ajustes de Mailway aplicados en el motor (suspensiones reaplicadas: $(hm_campo '.suspensiones.reaplicadas // 0'))."
      return 0
    fi
    if [ "$intento" = 2 ]; then
      aviso "El motor sigue pidiendo un reinicio después de reiniciarlo (${reinicio:0:300})."
      return 1
    fi
    info "Se reinicia el motor para que abra los puertos nuevos y se repite el paso."
    docker restart "$motor" >/dev/null
    if ! esperar_motor_016 "$motor" 150 ready; then
      aviso "El motor no vuelve después de reiniciarlo. Revisa: docker logs $motor"
      return 1
    fi
  done
}

# Paso de la instalación y de --actualizar con Stalwart 0.16 o 1.x: con el panel en
# marcha, los ajustes de Mailway en el motor. Nunca interrumpe la instalación:
# lo que quede pendiente va al resumen, --comprobar lo señala y repetir
# --actualizar lo completa (es idempotente).
#   aplicar_ajustes_mailway <contenedor del panel>
aplicar_ajustes_mailway() {
  local panel=$1
  titulo "Ajustes de Mailway en el motor"
  if [ -z "$panel" ] || ! en_marcha "$panel" || ! esperar_sano "$panel" 180; then
    RESUMEN_AJUSTES="pendientes: el panel no está en marcha (repite con sudo mailway update -y --reaplicar)"
    aviso "El panel${panel:+ ($panel)} no está en marcha: el motor sigue sin los ajustes de Mailway (entre ellos, el envío por 587 y la exención de la red interna). Repite cuando lo esté: sudo mailway update -y --reaplicar"
    return 0
  fi
  if ! panel_tiene_herramienta_motor "$panel"; then
    RESUMEN_AJUSTES="pendientes: el panel desplegado no tiene la herramienta del motor"
    aviso "El panel desplegado ($panel) no tiene la herramienta del motor (server/dist/tools/motor.js): despliega la versión actual de Mailway y repite con sudo mailway update -y --reaplicar."
    return 0
  fi
  if provisionar_motor "$panel" mailway-mail; then
    RESUMEN_AJUSTES="aplicados por el panel"
  else
    # Lo más común: el panel aún no ha hecho su puesta en marcha (la
    # instalación autónoma la hace en el navegador) y su herramienta todavía
    # no tiene motor.
    RESUMEN_AJUSTES="INCOMPLETOS (detalle arriba): completa la puesta en marcha del panel si falta y repite con sudo mailway update -y --reaplicar"
  fi
}

# ----------------------------------------------------------------- Skyway --

# Mensaje de error de la última respuesta de Skyway (o su código HTTP).
sky_error() {
  local mensaje
  mensaje=$(campo_json '.error // empty')
  printf '%s' "${mensaje:-HTTP $RESP_CODE}"
}

# Identificadores de Skyway: van en rutas de la API, así que se exigen simples.
id_simple() { coincide "$1" '^[A-Za-z0-9_-]{1,100}$'; }

# ¿Es la versión $1 igual o posterior a $2?
version_ge() {
  coincide "$1" '^[0-9]+(\.[0-9]+){1,2}' || return 1
  [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n 1)" = "$2" ]
}

# Si la API de Skyway no responde en la dirección por defecto, se prueba la IP
# del contenedor «skyway» en cada una de sus redes (puerto 4000): un compose
# propio puede no publicar el puerto en el host. Deja SKYWAY_URL en la que
# responde; si ninguna, la deja como estaba y devuelve 1.
skyway_por_ip_del_contenedor() {
  local original=$SKYWAY_URL ip
  en_marcha skyway || return 1
  for ip in $(docker inspect --type container -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' skyway 2>/dev/null || true); do
    ipv4_valida "$ip" || continue
    SKYWAY_URL="http://$ip:4000"
    sky_api GET /api/health
    if [ "$RESP_CODE" = "200" ]; then return 0; fi
  done
  SKYWAY_URL=$original
  RESP_CODE="000"
  return 1
}

# ------------------------------------------------- panel que ya está en Skyway --
#
# Antes de la 1.0, el panel se creaba a mano en Skyway (con el nombre de
# proyecto y de servicio que cada uno eligiera) y su clave maestra se generaba
# sola en su volumen /data. El instalador tiene que actualizar ESE panel: crear
# otro lo duplicaría, y darle otra MAILWAY_SECRET le haría perder sus secretos
# cifrados (Cloudflare, motor), invalidaría tokens de gestión, claves de API y
# sesiones y cambiaría el TXT _mailway con el que se verificaron los dominios.

# Entorno de un contenedor, una variable por línea.
entorno_contenedor() {
  docker inspect --type container -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null || true
}

# ¿Es un panel de Mailway? Su imagen fija MAILWAY_DATA_DIR desde la primera
# versión: no depende de las variables que se pusieran a mano. Se comprueba
# con bash, sin pasar el entorno (con secretos) a otro programa.
es_panel_mailway() {
  local entorno
  entorno=$'\n'$(entorno_contenedor "$1")
  [[ $entorno == *$'\nMAILWAY_DATA_DIR='* ]]
}

# Guarda en PANEL_EXISTENTE_ENV las variables del panel en ejecución que el
# instalador reutiliza (secretos, nombres e IP).
leer_entorno_panel() {
  local linea clave
  PANEL_EXISTENTE_ENV=()
  while IFS= read -r linea; do
    clave=${linea%%=*}
    case "$clave" in
      MAILWAY_SECRET | MAILWAY_TRAEFIK_TOKEN | MAILWAY_WEBMAIL_TOKEN | MAILWAY_SETUP_TOKEN | \
        STALWART_ADMIN_PASSWORD | MAILWAY_MAIL_HOSTNAME | MAILWAY_WEBMAIL_URL | MAILWAY_PANEL_URL | MAILWAY_PUBLIC_IP | \
        MAILWAY_DATA_DIR)
        if [ "$clave" != "$linea" ]; then PANEL_EXISTENTE_ENV[$clave]=${linea#*=}; fi
        ;;
    esac
  done <<<"$(entorno_contenedor "$1")"
}

# Con qué tapa Skyway el valor de un secreto (VALOR_TAPADO en su API).
SKYWAY_VALOR_TAPADO='•••'

# Valor de una variable del panel existente (vacío si no hay panel o no la tiene).
valor_panel() { printf '%s' "${PANEL_EXISTENTE_ENV[$1]:-}"; }

# Como config.ts del panel: una clave maestra solo cuenta con 16 caracteres o
# más, sin los espacios de los extremos. Escribe la clave limpia o nada.
clave_maestra_valida() {
  local c=$1
  c=${c#"${c%%[![:space:]]*}"}
  c=${c%"${c##*[![:space:]]}"}
  if [ "${#c}" -ge 16 ]; then printf '%s' "$c"; fi
}

# Clave maestra con la que arranca el panel existente (contenedor $1, por
# defecto el detectado): la de su entorno si vale y, si no, la de su volumen
# (<MAILWAY_DATA_DIR>/.secret), que es la que usa. Vacía si no se puede saber
# (contenedor parado). Se lee con bash: solo pasa por el «cat» del propio
# contenedor, nunca por argumentos.
clave_maestra_del_panel() {
  local contenedor=${1:-$PANEL_EXISTENTE_CONTENEDOR} clave dir
  clave=$(clave_maestra_valida "$(valor_panel MAILWAY_SECRET)")
  if [ -z "$clave" ] && [ -n "$contenedor" ] && en_marcha "$contenedor"; then
    dir=$(valor_panel MAILWAY_DATA_DIR)
    dir=${dir:-/data}
    if coincide "$dir" '^/[A-Za-z0-9._/-]*$'; then
      clave=$(clave_maestra_valida "$(docker exec "$contenedor" cat "$dir/.secret" 2>/dev/null || true)")
    fi
  fi
  printf '%s' "$clave"
}

# Nombre de una URL (https://Panel.x.com:443/ruta → panel.x.com).
host_de_url() {
  local resto=${1#*://}
  resto=${resto%%/*}
  resto=${resto%%:*}
  printf '%s' "$resto" | tr '[:upper:]' '[:lower:]'
}

# Primer Host(`…`) de las reglas de Traefik de un contenedor: el dominio con
# el que Skyway publica el panel.
host_traefik_contenedor() {
  local etiquetas linea re='Host\(`([^`]+)`\)'
  etiquetas=$(docker inspect --type container \
    -f '{{range $k, $v := .Config.Labels}}{{$k}}={{$v}}{{println}}{{end}}' "$1" 2>/dev/null || true)
  while IFS= read -r linea; do
    case "$linea" in traefik.http.routers.*.rule=*) ;; *) continue ;; esac
    if [[ $linea =~ $re ]]; then
      printf '%s' "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]'
      return 0
    fi
  done <<<"$etiquetas"
}

# Contenedores que despliega Skyway (con -a, también los parados).
contenedores_skyway() {
  docker ps "$@" --filter label=skyway.service --format '{{.Names}}' 2>/dev/null || true
}

# Servicio de Skyway del panel que ya conoce deploy/.env (una ejecución
# anterior de la 1.0 guarda su contenedor en MAILWAY_PANEL_INTERNAL_URL).
servicio_del_panel_conocido() {
  local url c servicio re='^http://([a-z0-9][a-z0-9_.-]*):[0-9]{1,5}$'
  url=$(leer_env MAILWAY_PANEL_INTERNAL_URL)
  [[ $url =~ $re ]] || return 0
  c=${BASH_REMATCH[1]}
  servicio=$(docker inspect --type container -f '{{index .Config.Labels "skyway.service"}}' "$c" 2>/dev/null || true)
  if id_simple "$servicio"; then printf '%s' "$servicio"; fi
}

# Acceso a la API de Skyway antes de tiempo y sin preguntar (token temporal y
# dirección que responde), para saber de quién es un panel antes de usar
# nada suyo. Devuelve 1 si aún no se puede; desplegar_en_skyway lo resuelve
# después como siempre.
preparar_api_skyway_en_silencio() {
  if [ -n "${SKYWAY_URL:-}" ] && ! coincide "$SKYWAY_URL" '^https?://[][A-Za-z0-9.:-]+(/[A-Za-z0-9._~/-]*)?$'; then
    return 1
  fi
  if [ -z "${SKYWAY_TOKEN:-}" ]; then
    crear_token_temporal_skyway >/dev/null 2>&1 || return 1
    ok "Token temporal de Skyway creado (caduca en 60 minutos y se revoca al terminar)."
  fi
  if [ -z "${SKYWAY_URL:-}" ]; then SKYWAY_URL_AUTOMATICA=1; fi
  SKYWAY_URL=${SKYWAY_URL:-http://127.0.0.1:4000}
  SKYWAY_URL=${SKYWAY_URL%/}
  sky_api GET /api/health
  [ "$RESP_CODE" = "200" ] || skyway_por_ip_del_contenedor
}

# ¿Es de un proyecto de un cliente (workspace) el contenedor $1? Solo se sabe
# si la API de Skyway responde; si no, o si no existe, devuelve 1.
contenedor_de_cliente() {
  local proyecto
  proyecto=$(docker inspect --type container -f '{{index .Config.Labels "skyway.project"}}' "$1" 2>/dev/null || true)
  id_simple "$proyecto" || return 1
  preparar_api_skyway_en_silencio || return 1
  sky_api GET "/api/projects/$proyecto"
  [ "$RESP_CODE" = "200" ] && [ -n "$(campo_json '.project.workspace_id // empty')" ]
}

# Busca el panel entre los contenedores de Skyway antes de preguntar nada,
# para proponer sus nombres y conservar su clave y sus secretos. Primero los
# que están en marcha; si no hay ninguno, también los parados.
#   - MAILWAY_PANEL_SERVICIO=<id> lo indica a mano; =ninguno, no se adopta nada.
#   - El que nombra deploy/.env (MAILWAY_PANEL_INTERNAL_URL) es el de siempre.
#   - Si no, se ignoran los de proyectos de clientes (workspaces) y, antes de
#     usar nada del que queda, se pregunta si es el de esta instalación: en
#     un Skyway con clientes, otro puede desplegar también un Mailway.
detectar_panel_existente() {
  [ "$CON_SKYWAY" = 1 ] || return 0
  local forzado=${MAILWAY_PANEL_SERVICIO:-} conocido="" c servicio vistos=" " par
  local -a encontrados=() propios=()
  if [ "$forzado" = ninguno ]; then
    PANEL_SIN_ADOPCION=1
    return 0
  fi
  if [ -n "$forzado" ] && ! id_simple "$forzado"; then
    fallo "MAILWAY_PANEL_SERVICIO no es un identificador de servicio de Skyway válido."
  fi
  if [ -z "$forzado" ]; then conocido=$(servicio_del_panel_conocido); fi
  for par in en-marcha todos; do
    while IFS= read -r c; do
      [ -n "$c" ] || continue
      servicio=$(docker inspect --type container -f '{{index .Config.Labels "skyway.service"}}' "$c" 2>/dev/null || true)
      id_simple "$servicio" || continue
      # Las réplicas y los contenedores de un despliegue anterior son el mismo servicio.
      case "$vistos" in *" $servicio "*) continue ;; esac
      vistos+="$servicio "
      if [ -n "$forzado$conocido" ]; then
        [ "$servicio" = "${forzado:-$conocido}" ] || continue
      else
        es_panel_mailway "$c" || continue
      fi
      encontrados+=("$servicio $c")
    done < <(if [ "$par" = en-marcha ]; then contenedores_skyway; else contenedores_skyway -a; fi)
    [ "${#encontrados[@]}" -eq 0 ] || break
  done
  if [ "${#encontrados[@]}" -eq 0 ]; then
    # Indicado pero sin contenedor (parado y retirado): se localiza por la API.
    PANEL_EXISTENTE_SERVICIO=$forzado
    return 0
  fi
  titulo "Panel existente en Skyway"

  if [ -z "$forzado$conocido" ] && preparar_api_skyway_en_silencio; then
    for par in "${encontrados[@]}"; do
      sky_api GET "/api/services/${par%% *}"
      if [ "$RESP_CODE" = "200" ] && [ -n "$(campo_json '.project.workspace_id // empty')" ]; then
        info "Se ignora el panel de Mailway del contenedor ${par#* }: es de un proyecto de un cliente."
        continue
      fi
      propios+=("$par")
    done
    encontrados=(${propios[@]+"${propios[@]}"})
    if [ "${#encontrados[@]}" -eq 0 ]; then return 0; fi
  fi
  if [ "${#encontrados[@]}" -gt 1 ]; then
    aviso "Skyway despliega varios paneles de Mailway:"
    for par in "${encontrados[@]}"; do info "servicio ${par%% *} (contenedor ${par#* })"; done
    fallo "Indica el de esta instalación con MAILWAY_PANEL_SERVICIO=<servicio> y vuelve a ejecutar el instalador."
  fi

  servicio=${encontrados[0]%% *}
  c=${encontrados[0]#* }
  leer_entorno_panel "$c"
  PANEL_EXISTENTE_HOST=$(host_de_url "$(valor_panel MAILWAY_PANEL_URL)")
  if ! host_valido "$PANEL_EXISTENTE_HOST"; then
    PANEL_EXISTENTE_HOST=$(host_traefik_contenedor "$c")
    host_valido "$PANEL_EXISTENTE_HOST" || PANEL_EXISTENTE_HOST=""
  fi
  if [ -z "$forzado$conocido" ] && { [ -z "$PANEL_EXISTENTE_HOST" ] || [ "$PANEL_EXISTENTE_HOST" != "$(leer_env PANEL_HOSTNAME)" ]; }; then
    info "Skyway despliega un panel de Mailway: contenedor $c${PANEL_EXISTENTE_HOST:+, https://$PANEL_EXISTENTE_HOST}."
    if [ "$INTERACTIVO" != 1 ]; then
      fallo "deploy/.env no menciona ese panel. Para actualizarlo, indica MAILWAY_PANEL_SERVICIO=$servicio; para no tocarlo, MAILWAY_PANEL_SERVICIO=ninguno."
    fi
    if ! confirmar "¿Es el panel de esta instalación? Se actualizará ese, sin crear otro, conservando su clave maestra y sus datos." s; then
      PANEL_EXISTENTE_ENV=()
      PANEL_EXISTENTE_HOST=""
      PANEL_SIN_ADOPCION=1
      PANEL_RECHAZADO=$servicio
      info "No se toca ese panel."
      return 0
    fi
  fi
  PANEL_EXISTENTE_SERVICIO=$servicio
  PANEL_EXISTENTE_CONTENEDOR=$c
  ok "Se actualiza el panel que ya despliega Skyway (contenedor $c${PANEL_EXISTENTE_HOST:+, $PANEL_EXISTENTE_HOST}), sin crear otro."
}

# Repositorio de GitHub normalizado para compararlo (https://github.com/A/B.git,
# github.com/a/b y A/B son el mismo).
NORMALIZAR_REPO='def norm: ascii_downcase | sub("^\\s+"; "") | sub("\\s+$"; "") | sub("^git@github\\.com:"; "")
  | sub("^[a-z+]+://"; "") | sub("^www\\."; "") | sub("^github\\.com/"; "") | sub("/+$"; "") | sub("\\.git$"; "");'

# Decide qué servicio de Skyway es el panel y lo deja en PANEL_ADOPTADO:
#   1. el detectado por su contenedor (o indicado con MAILWAY_PANEL_SERVICIO);
#   2. si no, el único servicio git de cualquier proyecto que despliega el
#      repositorio de Mailway ($1), se llame como se llame.
# Si no hay ninguno, PANEL_ADOPTADO queda vacío y se usa (o crea) el proyecto
# «mailway» con el servicio «panel». Necesita el token de Skyway.
localizar_panel_en_skyway() {
  local repo=$1 proyectos id coincidencias="" n
  PANEL_ADOPTADO=""
  if [ "$PANEL_SIN_ADOPCION" = 1 ]; then return 0; fi
  if [ -n "$PANEL_EXISTENTE_SERVICIO" ]; then
    sky_api GET "/api/services/$PANEL_EXISTENTE_SERVICIO"
    case "$RESP_CODE" in
      200) ;;
      401) fallo "Skyway ha rechazado el token: no existe, ha caducado o se ha revocado." ;;
      *) fallo "No se ha podido leer el servicio del panel en Skyway ($PANEL_EXISTENTE_SERVICIO): $(sky_error)." ;;
    esac
    # Red de seguridad: detectar_panel_existente ya descarta los de clientes
    # cuando la API responde a tiempo. Solo se acepta si se indicó a mano.
    if [ -n "$(campo_json '.project.workspace_id // empty')" ] && [ -z "${MAILWAY_PANEL_SERVICIO:-}" ]; then
      # Pasa si en Skyway se asigna el proyecto del panel a un cliente: sus
      # miembros verían sus variables (clave maestra, tokens). Se dice cuál y
      # cómo seguir, con la orden lista para copiar.
      local cliente_panel
      cliente_panel=$(campo_json '.project.client // empty')
      aviso "El proyecto «$(campo_json '.project.name // empty')» del panel está asignado a ${cliente_panel:+«$cliente_panel», }un cliente de Skyway."
      info "Si ese cliente eres tú (nadie más accede a él), sigue con:"
      info "  MAILWAY_PANEL_SERVICIO=$PANEL_EXISTENTE_SERVICIO mailway update -y --reaplicar"
      info "Si es de otra persona, quítale el cliente al proyecto en Skyway y repite «mailway update -y --reaplicar»."
      fallo "El panel detectado es de un proyecto de un cliente y no se toca. Si realmente es el de esta instalación, indícalo con MAILWAY_PANEL_SERVICIO=$PANEL_EXISTENTE_SERVICIO."
    fi
    PANEL_ADOPTADO=$(campo_json '"\(.project.id) \(.project.slug) \(.service.id) \(.service.slug)"')
    return 0
  fi

  # Sin contenedor (parado y retirado): el único servicio git que despliega el
  # repositorio de Mailway en un proyecto propio (no de un cliente).
  sky_api GET /api/projects
  case "$RESP_CODE" in
    200) ;;
    401) fallo "Skyway ha rechazado el token: no existe, ha caducado o se ha revocado." ;;
    *) fallo "No se han podido leer los proyectos de Skyway: $(sky_error)." ;;
  esac
  proyectos=$(campo_json '(.projects // [])[] | select((.workspace_id // "") == "") | .id')
  for id in $proyectos; do
    id_simple "$id" || continue
    sky_api GET "/api/projects/$id"
    [ "$RESP_CODE" = "200" ] || continue
    # $(…) quita los saltos de línea finales: se añade uno por proyecto.
    coincidencias+=$(campo_json --arg r "$repo" "$NORMALIZAR_REPO"'
      .project as $p | (.services // [])[]
      | select(.type == "git" and ((.config.repoUrl // "") | norm) == ($r | norm))
      | "\($p.id) \($p.slug) \(.id) \(.slug)"')$'\n'
  done
  n=$(printf '%s' "$coincidencias" | grep -c . || true)
  if [ "$n" -gt 1 ]; then
    aviso "Hay varios servicios en Skyway que despliegan $repo:"
    printf '%s' "$coincidencias" | while read -r _ proyecto id servicio; do
      if [ -n "$id" ]; then info "servicio «$servicio» del proyecto «$proyecto» (id $id)"; fi
    done
    fallo "Indica el del panel con MAILWAY_PANEL_SERVICIO=<id del servicio> y vuelve a ejecutar el instalador."
  fi
  [ "$n" = 1 ] || return 0

  # Antes de tocarlo: es el que nombra deploy/.env (contenedor o dominio), o
  # lo confirma quien instala.
  local candidato p_slug s_id s_slug
  candidato=$(printf '%s' "$coincidencias" | grep -m 1 .)
  read -r _ p_slug s_id s_slug <<<"$candidato"
  id_simple "$s_id" || fallo "Respuesta inesperada de Skyway al leer los servicios."
  sky_api GET "/api/services/$s_id"
  [ "$RESP_CODE" = "200" ] || fallo "No se ha podido leer el servicio del panel en Skyway ($s_id): $(sky_error)."
  if [ "http://skyway-$p_slug-$s_slug:4100" != "$(leer_env MAILWAY_PANEL_INTERNAL_URL)" ] &&
    [ -z "$(campo_json --arg d "$(leer_env PANEL_HOSTNAME)" '(.service.config.domains // [])[] | select(. == $d and $d != "")')" ]; then
    info "Skyway despliega $repo en el servicio «$(campo_json '.service.name // empty')» del proyecto «$(campo_json '.project.name // empty')»."
    if [ "$INTERACTIVO" != 1 ]; then
      fallo "deploy/.env no menciona ese servicio. Para actualizarlo, indica MAILWAY_PANEL_SERVICIO=$s_id; para no tocarlo, MAILWAY_PANEL_SERVICIO=ninguno."
    fi
    if ! confirmar "¿Es el panel de esta instalación? Se actualizará ese, sin crear otro, conservando su clave maestra y sus datos." s; then
      PANEL_SIN_ADOPCION=1
      PANEL_RECHAZADO=$s_id
      info "No se toca ese servicio."
      return 0
    fi
  fi
  PANEL_ADOPTADO=$candidato
  return 0
}

desplegar_en_skyway() {
  titulo "Panel en Skyway"
  local url_indicada=${SKYWAY_URL:+1}
  if [ "$SKYWAY_URL_AUTOMATICA" = 1 ]; then url_indicada=""; fi
  SKYWAY_URL=${SKYWAY_URL:-http://127.0.0.1:4000}
  SKYWAY_URL=${SKYWAY_URL%/}
  coincide "$SKYWAY_URL" '^https?://[][A-Za-z0-9.:-]+(/[A-Za-z0-9._~/-]*)?$' ||
    fallo "SKYWAY_URL no es una dirección válida: «$SKYWAY_URL» (p. ej. http://127.0.0.1:4000)."
  # Sin token: si Skyway corre en este servidor, uno temporal creado desde su
  # terminal (caduca en 60 minutos y se revoca al terminar). Si no, se pide.
  # El token temporal puede existir ya (lo crea detectar_panel_existente para
  # saber de quién es un panel): entonces no se pregunta nada.
  if [ -z "$SKY_TOKEN_TEMPORAL_ID" ] && { [ -n "${SKYWAY_TOKEN:-}" ] || ! crear_token_temporal_skyway; }; then
    if [ "$INTERACTIVO" = 1 ] && [ -z "${SKYWAY_TOKEN:-}" ]; then
      info "Con un token de API de Skyway (Mi perfil → Tokens de API, «sky_…») se despliega el panel"
      info "desde GitHub con su dominio, volumen y variables. Intro para omitirlo y crearlo manualmente después."
    fi
    preguntar_secreto SKYWAY_TOKEN "Token de API de Skyway" "${SKYWAY_TOKEN:-}"
  fi
  if [ -z "$SKYWAY_TOKEN" ]; then
    info "Omitido. Variables del panel para crearlo manualmente: consulta el final de deploy/.env.example."
    return 0
  fi
  coincide "$SKYWAY_TOKEN" '^sky_[A-Za-z0-9_-]{8,200}$' ||
    fallo "El token de Skyway no es válido: debe empezar por «sky_» (Mi perfil → Tokens de API)."

  sky_api GET /api/health
  if [ "$RESP_CODE" != "200" ] && [ -z "$url_indicada" ] && skyway_por_ip_del_contenedor; then
    info "Skyway no publica su API en 127.0.0.1:4000: se usa la de su contenedor ($SKYWAY_URL)."
  fi
  if [ "$RESP_CODE" != "200" ]; then
    # Con el token temporal nadie ha pedido desplegar el panel: como sin
    # token, se omite y la instalación sigue (motor y webmail ya están en
    # marcha). Con un token indicado, sí es un error.
    if [ -n "$SKY_TOKEN_TEMPORAL_ID" ]; then
      revocar_token_temporal_skyway
      RESUMEN_SKYWAY="omitido: Skyway no responde en $SKYWAY_URL"
      aviso "Skyway no responde en $SKYWAY_URL: no se despliega el panel. Indica su API con SKYWAY_URL y repite con --actualizar, o crea el panel manualmente (variables al final de deploy/.env.example)."
      return 0
    fi
    fallo "Skyway no responde en $SKYWAY_URL (variable SKYWAY_URL)."
  fi
  SKYWAY_VERSION=$(campo_json '.version // empty')
  ok "Skyway ${SKYWAY_VERSION:-(versión desconocida)} en $SKYWAY_URL"

  local repo rama
  repo=${MAILWAY_REPO:-https://github.com/NkrowOne/Mailway}
  rama=${MAILWAY_RAMA:-main}
  if tiene_control "$repo$rama"; then fallo "MAILWAY_REPO o MAILWAY_RAMA contienen caracteres de control."; fi

  # El panel que Skyway ya despliega (aunque se creara a mano con otro nombre)
  # se actualiza; solo sin él se usa o crea el proyecto «mailway».
  local proyecto proyecto_id proyecto_slug servicio="" servicio_id servicio_slug
  localizar_panel_en_skyway "$repo"
  if [ -n "$PANEL_ADOPTADO" ]; then
    read -r proyecto_id proyecto_slug servicio_id servicio_slug <<<"$PANEL_ADOPTADO"
    if ! id_simple "$proyecto_id" || ! id_simple "$proyecto_slug" || ! id_simple "$servicio_id" ||
      ! id_simple "$servicio_slug"; then
      fallo "Respuesta inesperada de Skyway al leer el servicio del panel."
    fi
    servicio="$servicio_id $servicio_slug"
    ok "Se actualiza el panel que ya despliega Skyway (servicio «$servicio_slug» del proyecto «$proyecto_slug»)."
  else
    local nombre_proyecto
    nombre_proyecto=${MAILWAY_PROYECTO:-mailway}
    if tiene_control "$nombre_proyecto" || [ "${#nombre_proyecto}" -gt 60 ]; then
      fallo "Nombre de proyecto no válido (variable MAILWAY_PROYECTO): hasta 60 caracteres, sin caracteres de control."
    fi
    sky_api GET /api/projects
    [ "$RESP_CODE" = "200" ] || fallo "No se han podido leer los proyectos de Skyway: $(sky_error)."
    proyecto=$(campo_json --arg n "$nombre_proyecto" \
      'first((.projects // [])[] | select((.workspace_id // "") == "" and (.slug == $n or .name == $n))) | "\(.id) \(.slug)"')
    if [ -z "$proyecto" ]; then
      sky_api POST /api/projects "{\"name\":\"$(json_escape "$nombre_proyecto")\"}"
      [ "$RESP_CODE" = "201" ] || [ "$RESP_CODE" = "200" ] ||
        fallo "No se ha podido crear el proyecto en Skyway: $(sky_error). Usa un token de un administrador o propietario."
      proyecto=$(campo_json '.project | "\(.id) \(.slug)"')
      ok "Proyecto «$nombre_proyecto» creado en Skyway."
    else
      ok "Proyecto «$nombre_proyecto» ya existe en Skyway."
    fi
    read -r proyecto_id proyecto_slug <<<"$proyecto"
    if ! id_simple "$proyecto_id" || ! id_simple "$proyecto_slug"; then
      fallo "Respuesta inesperada de Skyway al leer el proyecto."
    fi
    sky_api GET "/api/projects/$proyecto_id"
    [ "$RESP_CODE" = "200" ] || fallo "No se ha podido leer el proyecto de Skyway: $(sky_error)."
    # Un proyecto de un cliente nunca: se busca, y se vuelve a comprobar aquí.
    [ -z "$(campo_json '.project.workspace_id // empty')" ] ||
      fallo "El proyecto «$nombre_proyecto» de Skyway es de un cliente: elige otro con MAILWAY_PROYECTO=<nombre>."
    servicio=$(campo_json 'first((.services // [])[] | select(.name == "panel" and .type == "git")) | "\(.id) \(.slug)"')
    if [ -n "$servicio" ]; then
      if [ "${servicio%% *}" = "$PANEL_RECHAZADO" ]; then
        fallo "El servicio «panel» del proyecto «$nombre_proyecto» es el que has indicado que no es de esta instalación: elige otro proyecto con MAILWAY_PROYECTO=<nombre>."
      fi
      [ -n "$(campo_json --arg r "$repo" "$NORMALIZAR_REPO"'(.services // [])[] | select(.name == "panel" and .type == "git" and ((.config.repoUrl // "") | norm) == ($r | norm)) | .id')" ] ||
        fallo "El servicio «panel» del proyecto «$nombre_proyecto» no despliega $repo: elige otro proyecto con MAILWAY_PROYECTO=<nombre>."
    fi
  fi

  # Sin MAILWAY_SMTP_ALLOW_SELF_SIGNED: el panel verifica el certificado del
  # SMTP interno contra el nombre del servidor de correo.
  local variables
  variables=$(env_json \
    "STALWART_URL=http://mailway-mail:8080" \
    "STALWART_ADMIN_USER=admin" \
    "STALWART_ADMIN_PASSWORD=$STALWART_ADMIN_PASSWORD" \
    "STALWART_SMTP_HOST=mailway-mail" \
    "STALWART_SMTP_PORT=587" \
    "MAILWAY_SECRET=$MAILWAY_SECRET" \
    "MAILWAY_SETUP_TOKEN=$MAILWAY_SETUP_TOKEN" \
    "MAILWAY_TRAEFIK_TOKEN=$MAILWAY_TRAEFIK_TOKEN" \
    "MAILWAY_WEBMAIL_TOKEN=$MAILWAY_WEBMAIL_TOKEN" \
    "MAILWAY_MAIL_HOSTNAME=$MAIL_HOSTNAME" \
    "MAILWAY_PUBLIC_IP=$IP_PUBLICA" \
    "MAILWAY_WEBMAIL_URL=https://$WEBMAIL_HOSTNAME" \
    "MAILWAY_PANEL_URL=https://$PANEL_HOSTNAME" \
    "MAILWAY_ENGINE_TRUSTED_NETWORK=$INTERNAL_SUBNET")
  [ -n "$variables" ] || fallo "No se han podido preparar las variables del panel."
  # Bulwark: sus tres variables mientras está activo; desactivado, se quitan
  # (el panel deja de ofrecerlo y sus clientes vuelven a Roundcube).
  local bulwark=false
  if bulwark_activo; then
    bulwark=true
    variables=$(printf '%s\n%s' "$variables" "$(env_json "MAILWAY_BULWARK_URL=$BULWARK_URL_PANEL" \
      "MAILWAY_BULWARK_ADMIN_PASSWORD=${BULWARK_ADMIN_PASSWORD:-$(leer_env BULWARK_ADMIN_PASSWORD)}" \
      "MAILWAY_BULWARK_BACKEND_URL=$BULWARK_DESTINO_TRAEFIK")" | jqr -s -c 'add' 2>/dev/null || true)
    [ -n "$variables" ] || fallo "No se han podido preparar las variables de Bulwark para el panel."
  fi
  # Traslado: su secreto mientras está activo; desactivado, se quita.
  local traslado=false
  if traslado_activo; then
    traslado=true
    variables=$(printf '%s\n%s' "$variables" "$(env_json \
      "MAILWAY_TRASLADO_TOKEN=${MAILWAY_TRASLADO_TOKEN:-$(leer_env MAILWAY_TRASLADO_TOKEN)}")" | jqr -s -c 'add' 2>/dev/null || true)
    [ -n "$variables" ] || fallo "No se ha podido preparar el secreto del traslado para el panel."
  fi

  local despliegue_inicial
  if [ -z "$servicio" ]; then
    local cuerpo
    cuerpo=$(printf '{"type":"git","name":"panel","repoUrl":"%s","branch":"%s","port":4100,"domains":["%s"],"autoDeploy":true,"env":%s}' \
      "$(json_escape "$repo")" "$(json_escape "$rama")" "$PANEL_HOSTNAME" "$variables")
    sky_api POST "/api/projects/$proyecto_id/services" "$cuerpo"
    [ "$RESP_CODE" = "201" ] || [ "$RESP_CODE" = "200" ] ||
      fallo "No se ha podido crear el servicio del panel: $(sky_error)."
    servicio=$(campo_json '.service | "\(.id) \(.slug)"')
    despliegue_inicial=$(campo_json '.deployment.id // empty')
    # El alta despliega al instante, aún sin volumen: ese despliegue se
    # cancela y se repite con /data persistente.
    if id_simple "$despliegue_inicial"; then sky_api POST "/api/deployments/$despliegue_inicial/cancel"; fi
    ok "Servicio «panel» creado (repositorio $repo, rama $rama)."
  else
    # Variables: se fusionan con las existentes (PUT reemplaza la lista entera).
    read -r servicio_id servicio_slug <<<"$servicio"
    id_simple "$servicio_id" || fallo "Respuesta inesperada de Skyway al leer el servicio del panel."
    sky_api GET "/api/services/$servicio_id/env"
    [ "$RESP_CODE" = "200" ] || fallo "No se han podido leer las variables del panel: $(sky_error)."
    local fusion retirar=false
    # Instalaciones anteriores desactivaban la verificación del certificado
    # del SMTP interno; con el certificado ya configurado deja de hacer falta.
    if [ "$CERT_CONFIGURADO" = 1 ]; then retirar=true; fi
    # La clave maestra y el token de Traefik de un panel que ya existe no se
    # tocan nunca: si están en sus variables se conservan, y si no (un panel
    # anterior a la 1.0 los guarda en /data y en su base de datos) no se
    # añaden. Con otra clave perdería sus secretos y sus tokens; con otro
    # token, quien consulta sus rutas de Traefik dejaría de tener acceso.
    fusion=$(printf '%s\n%s' "$RESP_BODY" "$variables" | jqr -s -c --argjson retirar "$retirar" --argjson bulwark "$bulwark" --argjson traslado "$traslado" \
      '(.[0].vars // {}) as $antes | {vars: (reduce ("MAILWAY_SECRET", "MAILWAY_TRAEFIK_TOKEN") as $k
        ($antes + .[1] | if $retirar then del(.MAILWAY_SMTP_ALLOW_SELF_SIGNED) else . end
          | if $bulwark then . else del(.MAILWAY_BULWARK_URL, .MAILWAY_BULWARK_ADMIN_PASSWORD, .MAILWAY_BULWARK_BACKEND_URL) end
          | if $traslado then . else del(.MAILWAY_TRASLADO_TOKEN) end;
          if ($antes | has($k)) then .[$k] = $antes[$k] else del(.[$k]) end))}' \
      2>/dev/null || true)
    [ -n "$fusion" ] || fallo "Respuesta inesperada de Skyway al leer las variables del panel."
    # deploy/.env debe guardar lo que de verdad usa el panel (o nada), no un
    # valor propio que alguien podría copiar después a sus variables.
    local clave_real token_real cambios=0
    clave_real=$(clave_maestra_valida "$(campo_json '.vars.MAILWAY_SECRET // empty')")
    if [ -z "$clave_real" ]; then clave_real=$(clave_maestra_del_panel "skyway-$proyecto_slug-$servicio_slug"); fi
    if [ "$clave_real" != "$MAILWAY_SECRET" ]; then
      if [ -n "$clave_real" ] && [ -n "$MAILWAY_SECRET" ]; then
        aviso "La clave maestra del panel no coincide con la de deploy/.env: se conserva la del panel."
      fi
      MAILWAY_SECRET=$clave_real
      cambios=1
    fi
    token_real=$(campo_json '.vars.MAILWAY_TRAEFIK_TOKEN // empty')
    # Skyway tapa los secretos al leer con un token («•••») y conserva el que
    # tiene si se le devuelve tapado. El de verdad se lee del contenedor del
    # panel; si no se puede, se deja el de deploy/.env.
    if [ "$token_real" = "$SKYWAY_VALOR_TAPADO" ]; then
      token_real=$(valor_panel MAILWAY_TRAEFIK_TOKEN)
      token_real=${token_real:-$MAILWAY_TRAEFIK_TOKEN}
    fi
    if [ -n "$token_real" ]; then TRAEFIK_TOKEN_PROPIO=1; else TRAEFIK_TOKEN_PROPIO=0; fi
    if [ "$token_real" != "$MAILWAY_TRAEFIK_TOKEN" ]; then
      MAILWAY_TRAEFIK_TOKEN=$token_real
      cambios=1
    fi
    if [ "$retirar" = true ] && [ -n "$(campo_json '.vars.MAILWAY_SMTP_ALLOW_SELF_SIGNED // empty')" ]; then
      info "Se retira MAILWAY_SMTP_ALLOW_SELF_SIGNED: el motor ya tiene certificado y el panel lo verifica."
    fi
    if [ "$bulwark" = false ] && [ -n "$(campo_json '.vars | keys[] | select(startswith("MAILWAY_BULWARK_"))')" ]; then
      info "Se retiran las variables de Bulwark del panel (desactivado): sus clientes vuelven a Roundcube."
    elif [ "$bulwark" = true ]; then
      info "El panel recibe las variables de Bulwark (MAILWAY_BULWARK_URL, MAILWAY_BULWARK_ADMIN_PASSWORD y MAILWAY_BULWARK_BACKEND_URL)."
    fi
    sky_api PUT "/api/services/$servicio_id/env" "$fusion"
    [ "$RESP_CODE" = "200" ] || fallo "No se han podido actualizar las variables del panel: $(sky_error)."
    ok "Servicio «$servicio_slug» ya existe: variables actualizadas."
    if [ "$cambios" = 1 ]; then escribir_env; fi
  fi
  read -r servicio_id servicio_slug <<<"$servicio"
  if ! id_simple "$servicio_id" || ! id_simple "$servicio_slug"; then
    fallo "Respuesta inesperada de Skyway al leer el servicio del panel."
  fi
  PANEL_CONTENEDOR="skyway-$proyecto_slug-$servicio_slug"
  PANEL_SERVICIO_ID=$servicio_id
  PANEL_PROYECTO_ID=$proyecto_id

  # Volumen /data (sin él, la base de datos del panel se perdería en cada
  # despliegue), comprobación de salud y dominio. Se parte de la
  # configuración actual: PATCH sustituye listas enteras y no deben perderse
  # volúmenes o dominios que se hayan añadido a mano. domainsBase son los
  # dominios leídos: si cambian entre la lectura y el PATCH, Skyway no
  # devuelve los quitados (y solo así aplica su DNS automático a los nuevos).
  local parche
  sky_api GET "/api/services/$servicio_id"
  [ "$RESP_CODE" = "200" ] || fallo "No se ha podido leer el servicio del panel: $(sky_error)."
  parche=$(campo_json -c --arg d "$PANEL_HOSTNAME" '.service.config as $c | {config: {
      volumes: (($c.volumes // []) | map({containerPath}) | if any(.[]; .containerPath == "/data") then . else . + [{containerPath: "/data"}] end),
      healthcheckPath: ($c.healthcheckPath // "/api/health"),
      domains: (($c.domains // []) | if any(.[]; . == $d) then . else . + [$d] end)
    }, domainsBase: ($c.domains // [])}')
  [ -n "$parche" ] || fallo "Respuesta inesperada de Skyway al leer el servicio del panel."
  sky_api PATCH "/api/services/$servicio_id" "$parche"
  [ "$RESP_CODE" = "200" ] || fallo "No se ha podido configurar el volumen del panel: $(sky_error)."
  ok "Volumen /data, comprobación /api/health y dominio $PANEL_HOSTNAME configurados."

  sky_api GET /api/domains/config
  if [ "$RESP_CODE" = "200" ] && [ "$(campo_json '.tls')" != "true" ]; then
    aviso "Skyway no tiene correo de Let's Encrypt: el panel no tendrá HTTPS. Configúralo en Skyway → Ajustes → Dominios."
  fi

  sky_api POST "/api/services/$servicio_id/deploy" '{}'
  [ "$RESP_CODE" = "202" ] || [ "$RESP_CODE" = "200" ] || fallo "No se ha podido lanzar el despliegue del panel: $(sky_error)."
  local despliegue estado t=0
  despliegue=$(campo_json '.deployment.id // empty')
  id_simple "$despliegue" || fallo "Respuesta inesperada de Skyway al lanzar el despliegue."
  info "Desplegando el panel (compila desde GitHub; puede tardar varios minutos)…"
  while [ "$t" -lt 1500 ]; do
    sleep 10
    t=$((t + 10))
    sky_api GET "/api/deployments/$despliegue"
    estado=$(campo_json '.deployment.status // empty')
    case "$estado" in
      success)
        RESUMEN_SKYWAY="desplegado ($PANEL_CONTENEDOR)"
        ok "Panel desplegado ($PANEL_CONTENEDOR)."
        return 0
        ;;
      failed | canceled)
        RESUMEN_SKYWAY="despliegue fallido: revisa el registro en Skyway"
        aviso "El despliegue del panel ha terminado en «$estado». Revisa el registro del despliegue en Skyway (por ejemplo, si Skyway tiene acceso al repositorio de GitHub)."
        return 0
        ;;
    esac
  done
  RESUMEN_SKYWAY="desplegando (consulta Skyway)"
  aviso "El despliegue sigue en curso; consulta su estado en Skyway."
}

env_json() {
  local primero=1 par
  printf '{'
  for par in "$@"; do
    if [ "$primero" = 0 ]; then printf ','; fi
    primero=0
    printf '"%s":"%s"' "${par%%=*}" "$(json_escape "${par#*=}")"
  done
  printf '}'
}

# ------------------------------------------------------ emparejado con Skyway --
#
# El panel y Skyway se emparejan con dos herramientas de terminal, sin red de
# entrada y sin que ningún secreto pase por argumentos: quien ejecuta esto ya
# es root en el servidor.
#   - Skyway: node server/dist/tools/token.js (token sky_ temporal) y
#     node server/dist/tools/mailway.js conectar (lee el token mwt_ por la
#     entrada estándar y lo guarda igual que Ajustes → Correo (Mailway)).
#   - Panel: node server/dist/tools/emparejar.js (administrador, puesta en
#     marcha y token de gestión «Skyway»).
#   - Cloudflare: node server/dist/tools/cloudflare.js conectar, en el panel y
#     en Skyway (lee el token de Cloudflare por la entrada estándar).

# Las capturas de =~ quedan en BASH_REMATCH: tras extraer un secreto, una
# coincidencia inocua las sustituye (hasta bash 5.1 no se puede vaciar a mano).
olvidar_coincidencias() { coincide x x; }

# ¿Existe y está en marcha ese contenedor? (--type: una imagen o una red con
# el mismo nombre no cuentan).
en_marcha() { [ "$(docker inspect --type container -f '{{.State.Running}}' "$1" 2>/dev/null || true)" = "true" ]; }

# Muestra como avisos lo que una herramienta escribió en su salida de errores
# y lo deja anotado en HERRAMIENTA_CON_AVISOS.
mostrar_errores_herramienta() {
  local linea
  [ -n "$ERR_TMP" ] && [ -f "$ERR_TMP" ] || return 0
  while IFS= read -r linea || [ -n "$linea" ]; do
    linea=${linea#Aviso: }
    if [ -n "$linea" ]; then
      aviso "$linea"
      HERRAMIENTA_CON_AVISOS=1
    fi
  done <"$ERR_TMP"
  rm -f "$ERR_TMP"
  ERR_TMP=""
}

# Fichero para la salida de errores de una herramienta (no lleva secretos).
preparar_errores_herramienta() {
  ERR_TMP=$(mktemp)
  HERRAMIENTA_CON_AVISOS=0
}

# Token de API temporal de Skyway, creado con su herramienta de terminal si
# Skyway corre en este servidor (contenedor «skyway»). Caduca en 60 minutos y
# al_salir lo revoca al terminar, también si la instalación falla.
crear_token_temporal_skyway() {
  local salida="" id="" token="" re_id='"id":"([A-Za-z0-9_-]{1,100})"' re_token='"token":"(sky_[A-Za-z0-9_-]{8,200})"'
  en_marcha skyway || return 1
  if ! docker exec skyway test -f server/dist/tools/token.js 2>/dev/null; then
    info "Esta versión de Skyway no crea tokens desde el servidor: indica uno de Mi perfil → Tokens de API (o actualiza Skyway)."
    return 1
  fi
  preparar_errores_herramienta
  if ! salida=$(docker exec skyway node server/dist/tools/token.js crear \
    --nombre "Instalador de Mailway" --caduca-min 60 </dev/null 2>"$ERR_TMP"); then
    mostrar_errores_herramienta
    aviso "Skyway no ha podido crear un token temporal."
    return 1
  fi
  mostrar_errores_herramienta
  # Se extrae con bash: el JSON lleva el token y no pasa por ningún otro programa.
  if [[ $salida =~ $re_id ]]; then id=${BASH_REMATCH[1]}; fi
  if [[ $salida =~ $re_token ]]; then token=${BASH_REMATCH[1]}; fi
  salida=""
  olvidar_coincidencias
  if [ -z "$id" ] || [ -z "$token" ]; then
    aviso "Respuesta inesperada de la herramienta de tokens de Skyway."
    return 1
  fi
  SKY_TOKEN_TEMPORAL_ID=$id
  SKYWAY_TOKEN=$token
  ok "Token temporal de Skyway creado (caduca en 60 minutos y se revoca al terminar)."
}

revocar_token_temporal_skyway() {
  [ -n "$SKY_TOKEN_TEMPORAL_ID" ] || return 0
  local id=$SKY_TOKEN_TEMPORAL_ID
  SKY_TOKEN_TEMPORAL_ID=""
  SKYWAY_TOKEN=""
  if docker exec skyway node server/dist/tools/token.js revocar --id "$id" </dev/null >/dev/null 2>&1; then
    ok "Token temporal de Skyway revocado."
  else
    aviso "No se ha podido revocar el token temporal de Skyway «Instalador de Mailway»: caduca en una hora, o revócalo en Skyway → Mi perfil → Tokens de API."
  fi
}

# Deja constancia de por qué no se ha emparejado y de cómo repetirlo.
aviso_emparejado() {
  RESUMEN_EMPAREJADO="pendiente: $1"
  aviso "$1"
  aviso "Cuando esté resuelto, repite solo el emparejado: sudo bash deploy/instalar.sh --emparejar"
}

# ¿Está Skyway conectado con OTRO panel de Mailway? Entonces no se toca: eso
# solo lo cambia --emparejar. Con este panel (o sin conexión) se empareja
# siempre: la herramienta del panel retoma lo que hubiera quedado pendiente de
# la puesta en marcha (el motor, si no respondía en la ejecución anterior) y
# renovar el token no hace daño, porque «conectar» guarda el nuevo. Necesita
# el token de Skyway (se consulta su API); sin él, se empareja.
skyway_con_otro_panel() {
  [ -n "${SKYWAY_TOKEN:-}" ] || return 1
  local servicio url
  sky_api GET /api/mailway/config
  if [ "$RESP_CODE" != "200" ] || [ "$(campo_json '.configured')" != "true" ]; then return 1; fi
  servicio=$(campo_json '.serviceId // empty')
  url=$(campo_json '.baseUrl // empty' | tr -d '[:cntrl:]')
  if [ "$servicio" = "$PANEL_SERVICIO_ID" ] || [ "${url%/}" = "https://$PANEL_HOSTNAME" ]; then return 1; fi
  titulo "Emparejado del panel con Skyway"
  RESUMEN_EMPAREJADO="sin cambios: Skyway ya está conectado con otro panel de Mailway"
  aviso "Skyway ya está conectado con otro panel de Mailway (${url:-otro servicio}): no se cambia."
  aviso "Para conectarlo con este panel: sudo bash deploy/instalar.sh --emparejar"
  return 0
}

# ------------------------------------------ cuenta de Cloudflare del operador --
#
# El token de Cloudflare que se da al instalar se guarda también en el panel,
# como cuenta de la INSTANCIA, y en Skyway: desde entonces, los dominios que
# da de alta el administrador (de correo en el panel o desde Skyway, y de
# servicios en Skyway) configuran su DNS solos, sin modificar los registros
# que ya existan. Nunca lo usa una acción de un cliente. El token va siempre
# por la entrada estándar de la herramienta de cada uno: como argumento se
# vería en «ps» y en el registro de Docker. No se escribe en deploy/.env, así
# que --actualizar y --emparejar no lo tienen y conservan lo ya conectado.

# Sin token en esta ejecución: lo que haya conectado se conserva.
cloudflare_sin_token() {
  [ -z "$CF_TOKEN" ] || return 1
  if [ "$ACTUALIZAR" = 1 ] || [ "$EMPAREJAR" = 1 ]; then
    RESUMEN_CF_PANEL="sin cambios: esta ejecución no tiene el token (no se guarda en deploy/.env); si el panel ya tenía una cuenta conectada, la conserva"
    info "Cloudflare: esta ejecución no tiene el token; si el panel ya tenía una cuenta conectada, la conserva."
    # --emparejar no pasa por el paso de Cloudflare (no verifica el token ni
    # toca el DNS): quien lo exporta espera que se use, y se le dice dónde.
    if [ "$EMPAREJAR" = 1 ] && [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
      info "--emparejar no usa CLOUDFLARE_API_TOKEN: para conectar o cambiar el token de Cloudflare, repite con --actualizar."
    fi
  fi
  return 0
}

# Guarda el token como cuenta de Cloudflare de la instancia en el panel (que
# debe estar sano). Nunca interrumpe la instalación: un fallo queda en el
# resumen y se explica cómo conectarla a mano.
#   conectar_cloudflare_en_panel <contenedor del panel>
conectar_cloudflare_en_panel() {
  local contenedor=$1 salida="" etiqueta="" zonas="" creada="" sustituida=""
  local re_etiqueta='"label":"([^"\\[:cntrl:]]{1,80})"' re_zonas='"zones":([0-9]{1,6})' re_creada='"creada":(true|false)'
  local re_sustituida='"sustituida":(true|false)'
  local a_mano="conéctala en el panel, en Conexiones → Cloudflare, con el ámbito «Toda la instancia»."
  if cloudflare_sin_token; then return 0; fi
  if ! docker exec "$contenedor" test -f server/dist/tools/cloudflare.js 2>/dev/null; then
    RESUMEN_CF_PANEL="pendiente: el panel desplegado no guarda la cuenta desde el servidor"
    aviso "El panel desplegado no puede guardar la cuenta de Cloudflare desde el servidor: $a_mano"
    return 0
  fi
  # Como el usuario del panel («node»): lo que toque en /data debe seguir siendo suyo.
  preparar_errores_herramienta
  if ! salida=$(printf '%s' "$CF_TOKEN" | docker exec -i -u node "$contenedor" node server/dist/tools/cloudflare.js conectar \
    --nombre "Instalador de Mailway" 2>"$ERR_TMP"); then
    mostrar_errores_herramienta
    RESUMEN_CF_PANEL="pendiente: el panel no ha podido guardar la cuenta"
    aviso "El panel no ha podido guardar la cuenta de Cloudflare: $a_mano"
    return 0
  fi
  mostrar_errores_herramienta
  if [[ $salida =~ $re_etiqueta ]]; then etiqueta=${BASH_REMATCH[1]}; fi
  if [[ $salida =~ $re_zonas ]]; then zonas=${BASH_REMATCH[1]}; fi
  if [[ $salida =~ $re_creada ]]; then creada=${BASH_REMATCH[1]}; fi
  if [[ $salida =~ $re_sustituida ]]; then sustituida=${BASH_REMATCH[1]}; fi
  salida=""
  if [ -z "$creada" ]; then
    RESUMEN_CF_PANEL="pendiente: respuesta inesperada de la herramienta del panel"
    aviso "Respuesta inesperada de la herramienta de Cloudflare del panel: comprueba en Conexiones → Cloudflare que la cuenta está conectada."
    return 0
  fi
  CF_PANEL_CONECTADA=1
  if [ "$creada" = true ]; then
    RESUMEN_CF_PANEL="cuenta de la instancia conectada («${etiqueta:-Cloudflare}», ${zonas:-?} zonas)"
  elif [ "$sustituida" = true ]; then
    RESUMEN_CF_PANEL="token de la cuenta de la instancia sustituido por el nuevo («${etiqueta:-Cloudflare}», ${zonas:-?} zonas)"
  else
    RESUMEN_CF_PANEL="cuenta de la instancia ya conectada («${etiqueta:-Cloudflare}», ${zonas:-?} zonas)"
  fi
  ok "Cloudflare en el panel: $RESUMEN_CF_PANEL. Los dominios que des de alta como administrador configuran su DNS automáticamente."
}

# Instalación autónoma: el panel es mailway-panel y se espera a que esté sano.
conectar_cloudflare_autonoma() {
  titulo "Cuenta de Cloudflare del panel"
  if cloudflare_sin_token; then
    if [ -z "$RESUMEN_CF_PANEL" ]; then info "Sin token de Cloudflare: no hay cuenta que conectar."; fi
    return 0
  fi
  if ! esperar_sano mailway-panel 120; then
    RESUMEN_CF_PANEL="pendiente: el panel no está sano"
    aviso "El panel (mailway-panel) no está sano: conecta la cuenta de Cloudflare en Conexiones → Cloudflare cuando arranque."
    return 0
  fi
  conectar_cloudflare_en_panel mailway-panel
}

# Junto a Skyway: la cuenta del panel no depende del emparejado (que se omite
# si Skyway está conectado con otro panel, si Skyway no tiene su herramienta o
# si la del panel falla): con el panel desplegado y sano, recibe el token
# igual. Va aparte también para no mezclar sus avisos con los de la puesta en
# marcha, que el emparejado resume por su cuenta.
conectar_cloudflare_junto_a_skyway() {
  if cloudflare_sin_token; then return 0; fi
  titulo "Cuenta de Cloudflare del panel"
  if [ -z "$PANEL_CONTENEDOR" ]; then
    RESUMEN_CF_PANEL="pendiente: no se ha localizado el panel desplegado en Skyway"
    aviso "No se ha localizado el panel desplegado en Skyway: conecta la cuenta de Cloudflare en Conexiones → Cloudflare."
    return 0
  fi
  if ! esperar_sano "$PANEL_CONTENEDOR" 180; then
    RESUMEN_CF_PANEL="pendiente: el panel no está sano"
    aviso "El panel ($PANEL_CONTENEDOR) no está sano: conecta la cuenta de Cloudflare en Conexiones → Cloudflare cuando arranque."
    return 0
  fi
  conectar_cloudflare_en_panel "$PANEL_CONTENEDOR"
}

# Guarda el token en Skyway para los dominios de servicios del administrador.
# La herramienta llegó con una versión de Skyway posterior: si no está, se
# avisa y se sigue.
conectar_cloudflare_en_skyway() {
  if [ -z "$CF_TOKEN" ]; then
    if [ "$ACTUALIZAR" = 1 ]; then
      RESUMEN_CF_SKYWAY="sin cambios: esta ejecución no tiene el token; si Skyway ya tenía uno guardado, lo conserva"
    fi
    return 0
  fi
  titulo "Cloudflare en Skyway"
  if ! en_marcha skyway; then
    RESUMEN_CF_SKYWAY="sin cambios: Skyway no corre en este servidor como el contenedor «skyway»"
    info "Skyway no corre en este servidor como el contenedor «skyway»: no se le pasa el token de Cloudflare."
    return 0
  fi
  if ! docker exec skyway test -f server/dist/tools/cloudflare.js 2>/dev/null; then
    RESUMEN_CF_SKYWAY="pendiente: esta versión de Skyway no guarda el token desde el servidor"
    aviso "Esta versión de Skyway no guarda el token de Cloudflare desde el servidor: actualiza Skyway y repite la instalación para que el DNS de los dominios de tus servicios se configure automáticamente."
    return 0
  fi
  preparar_errores_herramienta
  if ! printf '%s' "$CF_TOKEN" | docker exec -i skyway node server/dist/tools/cloudflare.js conectar >/dev/null 2>"$ERR_TMP"; then
    mostrar_errores_herramienta
    RESUMEN_CF_SKYWAY="pendiente: Skyway no ha podido guardar el token"
    aviso "Skyway no ha podido guardar el token de Cloudflare (motivo arriba). El resto de la instalación no se ve afectado."
    return 0
  fi
  mostrar_errores_herramienta
  RESUMEN_CF_SKYWAY="token guardado: los dominios de servicios que des de alta como administrador configuran su DNS automáticamente"
  ok "Token de Cloudflare guardado en Skyway."
}

# ¿Arranca ya el panel con los valores que debe adoptar? Tras un despliegue
# fallido, cancelado o aún en curso sigue en marcha el contenedor anterior,
# con el entorno anterior: identidad.js no vería nada que cambiar (y el
# resumen diría que ya los tenía) y el emparejado devolvería el motor al
# nombre viejo. Se lee con bash: el entorno lleva secretos y no pasa por
# ningún otro programa.
#   panel_con_entorno_nuevo <contenedor del panel>
panel_con_entorno_nuevo() {
  local linea correo="" webmail="" panel="" ip=""
  while IFS= read -r linea; do
    case "$linea" in
      MAILWAY_MAIL_HOSTNAME=*) correo=${linea#*=} ;;
      MAILWAY_WEBMAIL_URL=*) webmail=${linea#*=} ;;
      MAILWAY_PANEL_URL=*) panel=${linea#*=} ;;
      MAILWAY_PUBLIC_IP=*) ip=${linea#*=} ;;
    esac
  done <<<"$(entorno_contenedor "$1")"
  case ",$ADOPTAR_EN_PANEL," in *,servidor,*) [ "${correo,,}" = "$MAIL_HOSTNAME" ] || return 1 ;; esac
  case ",$ADOPTAR_EN_PANEL," in *,webmail,*) [ "$(host_de_url "$webmail")" = "$WEBMAIL_HOSTNAME" ] || return 1 ;; esac
  case ",$ADOPTAR_EN_PANEL," in *,panel,*) [ "$(host_de_url "$panel")" = "$PANEL_HOSTNAME" ] || return 1 ;; esac
  case ",$ADOPTAR_EN_PANEL," in *,ip,*) [ "$ip" = "$IP_PUBLICA" ] || return 1 ;; esac
  return 0
}

# ¿Queda pendiente que el panel adopte la identidad nueva? Mientras tanto no
# se empareja: el emparejado aplica en el motor los ajustes recomendados con
# la identidad que tenga el panel, que aún es la anterior.
identidad_pendiente() { [ "${RESUMEN_IDENTIDAD%%:*}" = pendiente ]; }

# Tras un cambio de nombres o de IP confirmado: el panel adopta los valores
# nuevos de su entorno aunque se hubieran cambiado a mano (o sea anterior al
# registro con el que los adopta solo), y con el nombre nuevo fija los ajustes
# recomendados en el motor. Sin esto, el emparejado devolvía el motor al
# nombre anterior y el panel seguía publicando los nombres viejos. Lo que no
# se logra queda pendiente en deploy/.env para la siguiente ejecución. Nunca
# interrumpe la instalación.
#   adoptar_identidad_en_panel <contenedor del panel>
adoptar_identidad_en_panel() {
  local contenedor=$1 salida="" cambios
  [ -n "$ADOPTAR_EN_PANEL" ] || return 0
  titulo "Identidad del servidor en el panel"
  local a_mano="revísala en el panel, en Ajustes → Identidad del servidor (y aplica los ajustes recomendados en Ajustes → Servidor de correo)."
  local repetir="se retoma al repetir sudo bash deploy/instalar.sh --actualizar"
  if [ -z "$contenedor" ]; then
    RESUMEN_IDENTIDAD="pendiente: no se ha localizado el panel; $repetir, o $a_mano"
    aviso "No se ha localizado el panel: $a_mano"
    return 0
  fi
  if ! esperar_sano "$contenedor" 180; then
    RESUMEN_IDENTIDAD="pendiente: el panel no está sano; $repetir"
    aviso "El panel ($contenedor) no está sano: la identidad nueva se adopta al repetir sudo bash deploy/instalar.sh --actualizar. Revisa: docker logs $contenedor"
    return 0
  fi
  if ! panel_con_entorno_nuevo "$contenedor"; then
    RESUMEN_IDENTIDAD="pendiente: el panel en marcha ($contenedor) aún arranca con los valores anteriores (puede que el despliegue haya fallado o siga en curso); $repetir cuando arranque con los nuevos"
    aviso "El panel en marcha ($contenedor) aún arranca con los valores anteriores (puede que el despliegue haya fallado o siga en curso): no adopta nada ni se empareja con él. Cuando arranque con los nuevos, repite: sudo bash deploy/instalar.sh --actualizar"
    return 0
  fi
  if ! docker exec "$contenedor" test -f server/dist/tools/identidad.js 2>/dev/null; then
    RESUMEN_IDENTIDAD="pendiente: el panel desplegado no adopta la identidad desde el servidor; despliega la versión actual de Mailway y $repetir, o $a_mano"
    aviso "El panel desplegado no adopta la identidad del servidor desde la terminal: despliega la versión actual de Mailway y repite --actualizar, o $a_mano"
    return 0
  fi
  # Como el usuario del panel («node»): lo que toque en /data debe seguir siendo suyo.
  preparar_errores_herramienta
  if ! salida=$(docker exec -u node "$contenedor" node server/dist/tools/identidad.js \
    --adoptar "$ADOPTAR_EN_PANEL" </dev/null 2>"$ERR_TMP"); then
    mostrar_errores_herramienta
    RESUMEN_IDENTIDAD="pendiente: el panel no ha podido adoptarla; $repetir, o $a_mano"
    aviso "El panel no ha podido adoptar la identidad nueva: $a_mano"
    return 0
  fi
  mostrar_errores_herramienta
  olvidar_adopcion_pendiente
  # Nombres, URL e IP: la salida no lleva secretos.
  cambios=$(printf '%s' "$salida" | jqr -r '[(.cambios // [])[] | "\(.antes) → \(.despues)"] | join("; ")' 2>/dev/null | tr -d '[:cntrl:]' || true)
  if [ -n "$cambios" ]; then
    RESUMEN_IDENTIDAD="adoptada en Ajustes del panel ($cambios)"
  else
    RESUMEN_IDENTIDAD="Ajustes del panel ya tenía los valores nuevos"
  fi
  ok "Identidad del servidor: $RESUMEN_IDENTIDAD."
}

# El nombre del token del emparejado: MAILWAY_EMPAREJADO_NOMBRE del entorno o,
# si no, el de deploy/.env. «Skyway» es el de siempre: no se guarda, y con él el
# Skyway de este servidor vuelve a ser el que lleva los clientes y la cuenta.
nombre_del_emparejado() {
  local re='^[A-Za-z0-9][A-Za-z0-9 ._()-]{1,79}$'
  EMPAREJADO_NOMBRE=${MAILWAY_EMPAREJADO_NOMBRE:-$(leer_env MAILWAY_EMPAREJADO_NOMBRE)}
  if [ "$EMPAREJADO_NOMBRE" = Skyway ]; then EMPAREJADO_NOMBRE=""; fi
  [ -z "$EMPAREJADO_NOMBRE" ] || [[ $EMPAREJADO_NOMBRE =~ $re ]] ||
    fallo "MAILWAY_EMPAREJADO_NOMBRE no es válido: usa letras sin acentos, números, espacios y «.», «_», «-» o paréntesis (2 a 80 caracteres)."
}

# Empareja el panel con Skyway: la herramienta del panel crea (si falta) el
# administrador, completa la puesta en marcha y emite el token de gestión
# «Skyway», que pasa por la entrada estándar a la herramienta de Skyway. Nunca
# interrumpe la instalación: si algo falla, avisa y explica cómo repetirlo.
emparejar_con_skyway() {
  titulo "Emparejado del panel con Skyway"
  nombre_del_emparejado
  local -a del_token=() de_la_cuenta=()
  if [ -n "$EMPAREJADO_NOMBRE" ]; then
    del_token=(--nombre-token "$EMPAREJADO_NOMBRE")
    de_la_cuenta=(--cuenta no)
  elif [ "${MAILWAY_EMPAREJADO_NOMBRE:-}" = Skyway ]; then
    # Pedido expresamente: el Skyway de este servidor vuelve a llevar la cuenta.
    de_la_cuenta=(--cuenta si)
  fi
  local salida="" conexion="" token="" correo="" clave="" version marca
  local re_token='"token":"(mwt_[0-9a-f]{8}_[A-Za-z0-9_-]{43})"'
  local re_correo='"adminEmail":"([^"\\]{3,254})"' re_clave='"adminPassword":"([A-Za-z0-9_-]{10,200})"'
  local puesta
  if [ -z "$PANEL_CONTENEDOR" ] || ! id_simple "$PANEL_SERVICIO_ID" || ! id_simple "$PANEL_PROYECTO_ID"; then
    aviso_emparejado "No se conoce el servicio del panel en Skyway."
    return 0
  fi
  if ! en_marcha skyway; then
    aviso_emparejado "Skyway no corre en este servidor como el contenedor «skyway»: conecta Mailway en Skyway → Ajustes → Correo (Mailway) (sección 4.1 de docs/DESPLIEGUE-SKYWAY.md)."
    return 0
  fi
  if ! docker exec skyway test -f server/dist/tools/mailway.js 2>/dev/null; then
    aviso_emparejado "Esta versión de Skyway no conecta Mailway desde el servidor: actualiza Skyway o conéctalo en Ajustes → Correo (Mailway)."
    return 0
  fi
  # Antes de renovar el token: un Skyway que rechazara la opción se quedaría con el anterior, ya revocado.
  if [ "${#de_la_cuenta[@]}" -gt 0 ] && ! docker exec skyway grep -q -e --cuenta server/dist/tools/mailway.js 2>/dev/null; then
    aviso_emparejado "Esta versión de Skyway no admite que la cuenta Nubimio la lleve otro Skyway: actualízalo («sudo skyway update»). No se ha cambiado nada."
    return 0
  fi
  info "Esperando a que el panel ($PANEL_CONTENEDOR) esté sano…"
  if ! esperar_sano "$PANEL_CONTENEDOR" 180; then
    aviso_emparejado "El panel ($PANEL_CONTENEDOR) no está en marcha y sano. Revisa: docker logs $PANEL_CONTENEDOR"
    return 0
  fi
  if ! docker exec "$PANEL_CONTENEDOR" test -f server/dist/tools/emparejar.js 2>/dev/null; then
    aviso_emparejado "El panel desplegado no incluye la herramienta de emparejado: despliega la versión actual de Mailway en Skyway."
    return 0
  fi

  # El nombre queda en deploy/.env antes de emitir el token: la siguiente
  # actualización, también la automática, tiene que emparejar igual.
  if [ -f "$ENV_FILE" ] && [ "$(leer_env MAILWAY_EMPAREJADO_NOMBRE)" != "$EMPAREJADO_NOMBRE" ]; then
    fijar_en_env MAILWAY_EMPAREJADO_NOMBRE "$EMPAREJADO_NOMBRE"
  fi

  # Como el usuario del panel («node»): lo que toque en /data debe seguir siendo suyo.
  preparar_errores_herramienta
  if ! salida=$(docker exec -i -u node "$PANEL_CONTENEDOR" node server/dist/tools/emparejar.js \
    --email "$ADMIN_EMAIL" ${del_token[@]+"${del_token[@]}"} </dev/null 2>"$ERR_TMP"); then
    mostrar_errores_herramienta
    aviso_emparejado "La herramienta de emparejado del panel ha fallado."
    return 0
  fi
  mostrar_errores_herramienta
  # Se extrae con bash: el JSON lleva secretos y no pasa por ningún otro programa.
  if [[ $salida =~ $re_token ]]; then token=${BASH_REMATCH[1]}; fi
  if [[ $salida =~ $re_correo ]]; then correo=${BASH_REMATCH[1]}; fi
  if [[ $salida =~ $re_clave ]]; then clave=${BASH_REMATCH[1]}; fi
  salida=""
  olvidar_coincidencias
  # El correo no se vuelve a validar como dirección: es el de una cuenta que
  # el panel ya admitió (puede llevar, por ejemplo, un apóstrofo) y, a estas
  # alturas, el token anterior de ese nombre ya está revocado. La expresión ya
  # excluye comillas y barras; basta con que se pueda mostrar.
  if [ -z "$token" ] || [ -z "$correo" ] || tiene_control "$correo"; then
    token=""
    aviso_emparejado "Respuesta inesperada de la herramienta de emparejado del panel."
    return 0
  fi
  # Desde aquí la cuenta existe: su contraseña (si es nueva) se muestra en el
  # resumen aunque lo siguiente falle, porque no hay otra forma de saberla.
  EMPAREJADO_ADMIN_EMAIL=$correo
  EMPAREJADO_ADMIN_PASSWORD=$clave
  clave=""
  if [ -n "$EMPAREJADO_ADMIN_PASSWORD" ]; then
    ok "Cuenta de administración del panel creada ($correo); la contraseña aparece en el resumen."
  else
    ok "El panel ya tenía cuenta de administración ($correo)."
  fi
  # Los avisos de la herramienta (arriba) dicen qué ha quedado pendiente: el
  # asistente del panel lo retoma al entrar y --emparejar lo vuelve a intentar.
  if [ "$HERRAMIENTA_CON_AVISOS" = 1 ]; then
    puesta="puesta en marcha del panel con avisos"
    aviso "Puesta en marcha del panel completada con avisos (arriba) y token de gestión «${EMPAREJADO_NOMBRE:-Skyway}» emitido. Lo pendiente se retoma al acceder al panel o al repetir: sudo bash deploy/instalar.sh --emparejar"
  else
    puesta=""
    ok "Puesta en marcha del panel completada con el entorno y token de gestión «${EMPAREJADO_NOMBRE:-Skyway}» emitido."
  fi

  preparar_errores_herramienta
  if ! conexion=$(printf '%s' "$token" | docker exec -i skyway node server/dist/tools/mailway.js conectar \
    --servicio "$PANEL_SERVICIO_ID" --proyecto "$PANEL_PROYECTO_ID" --url "https://$PANEL_HOSTNAME" \
    ${de_la_cuenta[@]+"${de_la_cuenta[@]}"} 2>"$ERR_TMP"); then
    token=""
    mostrar_errores_herramienta
    aviso_emparejado "Skyway no ha podido guardar la conexión con el panel."
    return 0
  fi
  token=""
  mostrar_errores_herramienta
  version=$(printf '%s' "$conexion" | jqr -r '.version // empty' 2>/dev/null | tr -d '[:cntrl:]' || true)
  marca=$(printf '%s' "$conexion" | jqr -r '.brandName // empty' 2>/dev/null | tr -d '[:cntrl:]' || true)
  EMPAREJADO_OK=1
  RESUMEN_EMPAREJADO="Skyway conectado con el panel (Mailway ${version:-?}${marca:+, «$marca»})"
  ok "$RESUMEN_EMPAREJADO."
  if [ -n "$puesta" ]; then RESUMEN_EMPAREJADO+="; $puesta"; fi
}

# Paso final de la instalación junto a Skyway: solo si el panel se ha
# desplegado y Skyway no está conectado con otro panel de Mailway.
emparejar_al_terminar() {
  if [ -z "$PANEL_CONTENEDOR" ]; then return 0; fi
  if identidad_pendiente; then
    aviso_identidad_sin_emparejar
    return 0
  fi
  if skyway_con_otro_panel; then return 0; fi
  emparejar_con_skyway
}

aviso_identidad_sin_emparejar() {
  RESUMEN_EMPAREJADO="sin emparejar: el panel aún no ha adoptado la identidad nueva"
  aviso "No se empareja Skyway con el panel hasta que adopte la identidad nueva: el emparejado aplica en el motor los ajustes del panel, que aún tiene la anterior. Se retoma al repetir el instalador (--actualizar o --emparejar)."
}

# --emparejar: repite solo el emparejado con la configuración de deploy/.env.
# El contenedor del panel sale de MAILWAY_PANEL_INTERNAL_URL y su servicio y
# proyecto, de las etiquetas que Skyway pone a sus contenedores.
emparejar_solo() {
  [ -f "$ENV_FILE" ] || fallo "No existe $ENV_FILE: Mailway no está instalado aquí (sudo bash deploy/instalar.sh)."
  tiene docker || fallo "Falta Docker."
  docker info >/dev/null 2>&1 || fallo "No se puede conectar con Docker. Ejecuta la orden como root (sudo) o con un usuario del grupo docker."
  if [ "$(leer_env MAILWAY_INSTALACION)" = autonoma ]; then
    fallo "Esta instalación es autónoma (sin Skyway): no hay nada que emparejar."
  fi
  PANEL_HOSTNAME=$(leer_env PANEL_HOSTNAME)
  host_valido "$PANEL_HOSTNAME" || fallo "PANEL_HOSTNAME no es válido en $ENV_FILE."
  local le interna re_panel='^http://(skyway-[a-z0-9][a-z0-9_.-]*):[0-9]{1,5}$'
  le=$(leer_env LETSENCRYPT_EMAIL)
  elegir_correo_admin "$le"
  interna=$(leer_env MAILWAY_PANEL_INTERNAL_URL)
  PANEL_CONTENEDOR=skyway-mailway-panel
  if [[ $interna =~ $re_panel ]]; then PANEL_CONTENEDOR=${BASH_REMATCH[1]}; fi
  docker inspect --type container "$PANEL_CONTENEDOR" >/dev/null 2>&1 ||
    fallo "No existe el contenedor del panel ($PANEL_CONTENEDOR). Despliégalo con el instalador completo: sudo bash deploy/instalar.sh"
  PANEL_SERVICIO_ID=$(docker inspect --type container -f '{{index .Config.Labels "skyway.service"}}' "$PANEL_CONTENEDOR" 2>/dev/null || true)
  PANEL_PROYECTO_ID=$(docker inspect --type container -f '{{index .Config.Labels "skyway.project"}}' "$PANEL_CONTENEDOR" 2>/dev/null || true)
  if ! id_simple "$PANEL_SERVICIO_ID" || ! id_simple "$PANEL_PROYECTO_ID"; then
    fallo "El contenedor $PANEL_CONTENEDOR no lo gestiona Skyway (le faltan sus etiquetas skyway.service y skyway.project)."
  fi
  info "Panel: $PANEL_CONTENEDOR (https://$PANEL_HOSTNAME)"
  # Un cambio de nombres o de IP que el panel no llegó a adoptar va antes:
  # emparejar con la identidad anterior devolvería el motor al nombre viejo.
  retomar_adopcion_pendiente
  if [ -n "$ADOPTAR_EN_PANEL" ]; then
    MAIL_HOSTNAME=$(leer_env MAIL_HOSTNAME)
    WEBMAIL_HOSTNAME=$(leer_env WEBMAIL_HOSTNAME)
    IP_PUBLICA=$(leer_env MAILWAY_PUBLIC_IP)
    adoptar_identidad_en_panel "$PANEL_CONTENEDOR"
  fi
  if identidad_pendiente; then
    aviso_identidad_sin_emparejar
  else
    emparejar_con_skyway
  fi
  conectar_cloudflare_junto_a_skyway
  titulo "Resumen"
  printf '\n'
  if [ -n "$RESUMEN_IDENTIDAD" ]; then info "Identidad en el panel: $RESUMEN_IDENTIDAD"; fi
  info "Emparejado con Skyway: $RESUMEN_EMPAREJADO"
  if [ -n "$RESUMEN_CF_PANEL" ]; then info "Cloudflare (panel): $RESUMEN_CF_PANEL"; fi
  resumen_administrador
  [ "$EMPAREJADO_OK" = 1 ]
}

# Comillas simples de YAML y «$» doblado (Compose interpola los dólares).
yaml_literal() {
  local s=$1
  s=${s//\'/\'\'}
  s=${s//\$/\$\$}
  printf "'%s'" "$s"
}

# Primera línea de los ficheros de la carpeta de Skyway que genera este
# instalador: así se reconocen al actualizar.
MARCA_OVERRIDE="# Generado por el instalador de Mailway"

confirmar_traefik() { [ "${MAILWAY_TRAEFIK_PROVEEDOR:-}" = 1 ] || confirmar "$1" s; }

# ¿Es de Mailway el override de Traefik de la carpeta de Skyway? El que genera
# este instalador lleva MARCA_OVERRIDE en la primera línea. El que se copiaba
# a mano de Ajustes → Marca blanca con la guía 0.x («# docker-compose.override.yml
# — en la carpeta de Skyway.») no la lleva, pero sí el proveedor HTTP del
# panel (/api/traefik/config) o su cabecera X-Mailway-Token.
override_de_mailway() {
  [[ $(head -n 1 "$1") == "$MARCA_OVERRIDE"* ]] || grep -Eq '/api/traefik/config|X-Mailway-Token' "$1"
}

# Parámetros con los que corre ahora el Traefik de Skyway (JSON).
# Sin el contenedor, «[]» (y no la línea vacía que Docker escribe por él).
argumentos_traefik() {
  local argumentos
  argumentos=$(docker inspect -f '{{json .Config.Cmd}}' skyway-traefik 2>/dev/null) || argumentos=""
  printf '%s' "${argumentos:-[]}"
}

recrear_traefik() {
  local salida
  # Sin la LETSENCRYPT_EMAIL del instalador: Traefik debe tomar la del .env
  # de Skyway.
  if ! salida=$(cd "$SKYWAY_DIR" && env -u LETSENCRYPT_EMAIL docker compose up -d traefik 2>&1); then
    printf '%s\n' "$salida" >&2
    aviso "No se ha podido recrear Traefik. Ejecuta «docker compose up -d traefik» en $SKYWAY_DIR."
    return 1
  fi
}

# Proveedor HTTP de Traefik: sirve las rutas de los dominios de los clientes
# (webmail de marca blanca y autoconfiguración de dispositivos).
configurar_proveedor_traefik() {
  titulo "Dominios de los clientes en Traefik"
  if [ "${MAILWAY_TRAEFIK_PROVEEDOR:-}" = 0 ]; then
    info "Omitido (MAILWAY_TRAEFIK_PROVEEDOR=0)."
    return 0
  fi
  local argumentos override="" compose_skyway=""
  argumentos=$(argumentos_traefik)
  if [ -n "$SKYWAY_DIR" ] && [ -f "$SKYWAY_DIR/docker-compose.yml" ]; then
    compose_skyway="$SKYWAY_DIR/docker-compose.yml"
    override="$SKYWAY_DIR/docker-compose.override.yml"
  fi
  if [ -z "$SKYWAY_VERSION" ]; then
    SKYWAY_VERSION=$(curl -fsS --max-time 5 "${SKYWAY_URL:-http://127.0.0.1:4000}/api/health" 2>/dev/null |
      jqr -r '.version // empty' 2>/dev/null || true)
  fi

  # Skyway 0.34 o posterior trae en su propio compose el proveedor HTTP que
  # lee las rutas de Mailway a través de Skyway (que las filtra). Instalar
  # además el fichero de Mailway sustituiría el «command» de Traefik por uno
  # con los flags antiguos: no se instala nada.
  if { [ -n "$compose_skyway" ] && grep -q 'api/traefik/mailway' "$compose_skyway"; } ||
    printf '%s' "$argumentos" | grep -q 'api/traefik/mailway' || version_ge "$SKYWAY_VERSION" 0.34.0; then
    traefik_con_puente "$argumentos" "$compose_skyway" "$override"
    return 0
  fi

  if printf '%s' "$argumentos" | grep -q 'providers.http.endpoint'; then
    ok "El Traefik de Skyway ya consulta un proveedor HTTP."
    return 0
  fi
  if [ -z "$compose_skyway" ]; then
    aviso "No se ha encontrado la carpeta de Skyway: configura el proveedor con deploy/skyway-traefik-override.yml."
    return 0
  fi
  if [ -f "$override" ]; then
    aviso "Ya existe $override y no se modifica. Añade manualmente las líneas de deploy/skyway-traefik-override.yml."
    return 0
  fi
  # El panel de una instalación anterior guarda su propio token de Traefik en
  # su base de datos: con el de deploy/.env, Traefik recibiría un 401 en cada
  # consulta. El bloque con el token bueno lo muestra el propio panel.
  if [ "${TRAEFIK_TOKEN_PROPIO:-1}" = 0 ]; then
    aviso "El panel usa su propio token de Traefik, que el instalador no conoce: no se genera $override."
    aviso "Copia el bloque de Ajustes → Rutas de Traefik del panel (antes, Ajustes → Marca blanca) en $override y ejecuta «docker compose up -d traefik» en $SKYWAY_DIR."
    return 0
  fi
  confirmar_traefik "¿Configurar el Traefik de Skyway para los dominios de los clientes? Traefik se reinicia unos segundos." ||
    { info "Omitido."; return 0; }

  # Skyway anterior a la 0.34: Traefik consulta directamente al panel, con
  # el token de Traefik del panel.
  local endpoint cabecera umask_previa
  endpoint="http://${PANEL_CONTENEDOR:-skyway-mailway-panel}:4100/api/traefik/config"
  cabecera="--providers.http.headers.X-Mailway-Token=$MAILWAY_TRAEFIK_TOKEN"
  umask_previa=$(umask)
  umask 077
  {
    printf '%s el %s.\n' "$MARCA_OVERRIDE" "$(date -u '+%Y-%m-%d')"
    printf '# Compose REEMPLAZA «command»: se repiten los flags actuales de Traefik y se\n'
    printf '# añade el proveedor HTTP de Mailway. Solo para Skyway anterior a la 0.34: al\n'
    printf '# actualizar Skyway, ejecuta deploy/instalar.sh --actualizar y este fichero se\n'
    printf '# retirará (Skyway 0.34 ya lee por sí mismo las rutas de Mailway).\n'
    printf 'services:\n  traefik:\n    command:\n'
    printf '%s' "$argumentos" | jqr -r '.[]' | while IFS= read -r arg; do
      printf '      - %s\n' "$(yaml_literal "$arg")"
    done
    printf '      - %s\n' "$(yaml_literal "--providers.http.endpoint=$endpoint")"
    printf '      - %s\n' "'--providers.http.pollInterval=15s'"
    printf '      - %s\n' "'--providers.http.pollTimeout=10s'"
    printf '      - %s\n' "$(yaml_literal "$cabecera")"
  } >"$override"
  chmod 600 "$override"
  umask "$umask_previa"
  if ! recrear_traefik; then
    fallo "Traefik no ha arrancado con $override. Elimínalo y ejecuta «docker compose up -d traefik» en $SKYWAY_DIR."
  fi
  ok "Traefik consulta $endpoint."
}

# Skyway con el puente de Mailway: solo hay que retirar el override de
# Mailway que dejó una instalación anterior (el del instalador o el copiado a
# mano con la guía 0.x) y asegurarse de que Traefik corre con la
# configuración de Skyway. El «ok» final sale de los parámetros con los que
# corre Traefik, no de que se haya recreado.
traefik_con_puente() {
  local argumentos=$1 compose_skyway=$2 override=$3 queda_override=0
  if [ -n "$override" ] && [ -f "$override" ]; then
    if override_de_mailway "$override"; then
      if confirmar_traefik "Skyway ya lee las rutas de Mailway y $override (de una instalación anterior de Mailway) sobra. ¿Retirarlo y recrear Traefik?"; then
        mv "$override" "$override.mailway-retirado"
        ok "Retirado $override (se conserva como $override.mailway-retirado)."
        if [[ $(head -n 1 "$override.mailway-retirado") != "$MARCA_OVERRIDE"* ]]; then
          info "Si habías añadido en él otros ajustes propios, recupéralos de esa copia."
        fi
        recrear_traefik || return 0
        argumentos=$(argumentos_traefik)
      else
        queda_override=1
        aviso "Se mantiene $override: fija los flags antiguos de Traefik y deja sin efecto el puente de Skyway. Bórralo cuando puedas."
      fi
    elif grep -q 'command' "$override"; then
      aviso "$override redefine opciones de Traefik: comprueba que no sustituye el «command» de Skyway ni añade otro proveedor HTTP."
    fi
  fi
  # Recrear Traefik con el override de Mailway aún en su sitio no cambiaría nada.
  if [ "$queda_override" = 0 ] && ! printf '%s' "$argumentos" | grep -q 'api/traefik/mailway' &&
    [ -n "$compose_skyway" ] && grep -q 'api/traefik/mailway' "$compose_skyway" &&
    confirmar_traefik "El Traefik de Skyway aún no usa la configuración actual de Skyway. ¿Recrearlo ahora?"; then
    recrear_traefik || return 0
    argumentos=$(argumentos_traefik)
  fi
  if ! printf '%s' "$argumentos" | grep -q 'api/traefik/mailway'; then
    aviso "El Traefik de Skyway no lee las rutas de Mailway: sus parámetros no incluyen el proveedor de Skyway (api/traefik/mailway)."
    if [ -n "$override" ] && [ -f "$override" ] && grep -q 'command' "$override"; then
      aviso "Los sustituye el «command» de $override: retíralo y ejecuta «docker compose up -d traefik» en $SKYWAY_DIR."
    else
      aviso "Ejecuta «docker compose up -d traefik» en la carpeta de Skyway y comprueba que Skyway es la 0.34 o posterior."
    fi
    return 0
  fi
  ok "Skyway sirve a Traefik las rutas de Mailway: no es necesario ningún fichero adicional."
  info "Las lee a través de la conexión con el panel que deja el emparejado (siguiente paso)."
}

# ---------------------------------------------------------------- resumen --

# Cuenta de administración del panel que ha dejado el emparejado. La
# contraseña (solo si se acaba de crear) se muestra aquí una vez y se olvida:
# no está en deploy/.env ni en ningún registro.
resumen_administrador() {
  [ -n "$EMPAREJADO_ADMIN_EMAIL" ] || return 0
  info "Administración del panel: $EMPAREJADO_ADMIN_EMAIL"
  if [ -n "$EMPAREJADO_ADMIN_PASSWORD" ]; then
    info "Contraseña:          $EMPAREJADO_ADMIN_PASSWORD"
    info "  Se muestra solo esta vez y no se guarda en ningún sitio: guárdala en un lugar seguro"
    info "  o cámbiala al acceder al panel (Mi cuenta → Cambiar contraseña)."
    EMPAREJADO_ADMIN_PASSWORD=""
  fi
}

resumen() {
  titulo "Resumen"
  local copia volumen paso=0
  if motor_jmap; then
    # La configuración (config.json) y los datos van en dos volúmenes: los dos
    # en la misma copia, con el motor parado.
    copia="docker stop mailway-mail && docker run --rm -v $(volumen_etc_motor):/origen/etc:ro -v $(volumen_datos_jmap):/origen/datos:ro -v /root/copias:/destino alpine tar czf /destino/mailway-correo-\$(date +%F).tar.gz -C /origen . ; docker start mailway-mail"
  else
    volumen=$(volumen_015)
    copia="docker stop mailway-mail && docker run --rm -v $volumen:/origen:ro -v /root/copias:/destino alpine tar czf /destino/mailway-correo-\$(date +%F).tar.gz -C /origen . ; docker start mailway-mail"
  fi
  printf '\n'
  # Con la cuenta de administración ya creada, el enlace de puesta en marcha
  # (y su token) no sirven de nada: no se muestran.
  if [ -n "$EMPAREJADO_ADMIN_EMAIL" ]; then
    info "Panel:               https://$PANEL_HOSTNAME"
  else
    info "Panel:               https://$PANEL_HOSTNAME/setup?token=$MAILWAY_SETUP_TOKEN"
  fi
  info "Webmail:             https://$WEBMAIL_HOSTNAME"
  if motor_jmap; then
    # En el nombre público, Traefik solo deja pasar lo que usan los programas
    # de correo: la administración y el autoservicio del motor no se publican.
    info "Motor de correo:     $(nombre_motor "$MOTOR"); se administra desde el panel (su web no se publica en $MAIL_HOSTNAME)"
  else
    info "Web del motor:       https://$MAIL_HOSTNAME (usuario admin; contraseña en deploy/.env)"
  fi
  if [ -z "$EMPAREJADO_ADMIN_EMAIL" ]; then info "Token de puesta en marcha: $MAILWAY_SETUP_TOKEN"; fi
  if [ "$CON_SKYWAY" = 1 ]; then
    info "Panel en Skyway:     $RESUMEN_SKYWAY"
    info "Emparejado con Skyway: $RESUMEN_EMPAREJADO"
  fi
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 0 ]; then
    info "Sin proxy propio:    panel en 127.0.0.1:4100 y webmail en 127.0.0.1:8000; coloca delante de ellos un proxy con TLS."
  fi
  info "DNS de la plataforma: $RESUMEN_DNS"
  if [ -n "$RESUMEN_CF_PANEL" ]; then info "Cloudflare (panel):  $RESUMEN_CF_PANEL"; fi
  if [ "$CON_SKYWAY" = 1 ] && [ -n "$RESUMEN_CF_SKYWAY" ]; then info "Cloudflare (Skyway): $RESUMEN_CF_SKYWAY"; fi
  info "DNS inverso (PTR):   $RESUMEN_PTR"
  info "Puerto 25 de salida: $RESUMEN_P25"
  info "Certificado IMAP/SMTP: $RESUMEN_CERT"
  if motor_jmap && [ -n "$RESUMEN_AJUSTES" ]; then info "Ajustes de Mailway en el motor: $RESUMEN_AJUSTES"; fi
  if bulwark_activo; then
    info "Bulwark:             activo; el correo web de cada cliente (Bulwark o Roundcube) se elige en el panel (Ajustes → Correo web)"
    if [ "$CON_SKYWAY" = 1 ] && [ -z "$PANEL_CONTENEDOR" ]; then
      # Sin el despliegue del panel, nadie le ha dado sus variables.
      info "                     el panel necesita sus tres variables (sin ellas no lo ofrece): MAILWAY_BULWARK_URL y"
      info "                     MAILWAY_BULWARK_BACKEND_URL de deploy/.env, y MAILWAY_BULWARK_ADMIN_PASSWORD = BULWARK_ADMIN_PASSWORD"
    fi
  elif motor_jmap; then
    info "Bulwark:             desactivado; los clientes usan Roundcube (sudo mailway bulwark on para activar Bulwark)"
  fi
  if [ -n "$RESUMEN_IMAGENES" ]; then info "Imágenes:            $RESUMEN_IMAGENES"; fi
  if [ -n "$RESUMEN_IDENTIDAD" ]; then info "Identidad en el panel: $RESUMEN_IDENTIDAD"; fi
  printf '\n'
  if [ "$MOTOR" = "$MOTOR_015" ]; then
    info "Motor de correo: Stalwart 0.15, que deja de recibir parches de seguridad el $FIN_SOPORTE_015_TEXTO."
    info "  Para pasar a la 0.16 (unos minutos sin correo; vuelve atrás automáticamente si algo falla): sudo mailway migrar-motor"
    printf '\n'
  elif [ "$MOTOR" = "$MOTOR_016" ]; then
    info "Motor de correo: Stalwart 0.16. Las instalaciones nuevas usan ya la 1.x."
    info "  Para pasar a la 1.x (unos minutos sin correo; vuelve atrás automáticamente si algo falla): sudo mailway migrar-motor"
    printf '\n'
  elif [ -n "$(leer_env MAILWAY_MIGRACION_ESTADO_VOLUME)" ]; then
    if docker volume inspect "$(leer_env MAILWAY_MIGRACION_ESTADO_VOLUME)" >/dev/null 2>&1; then
      info "Motor de correo: Stalwart 1.x, migrado desde la 0.16 ($(leer_env MAILWAY_MOTOR_MIGRADO_1)). Hasta que se"
      info "  retire la 0.16 (sudo mailway retirar-motor-anterior), se puede volver a ella: sudo mailway revertir-motor"
    else
      info "Motor de correo: Stalwart 1.x. La retirada de la 0.16 no terminó (ya no se puede volver a ella):"
      info "  termínala con sudo mailway retirar-motor-anterior"
    fi
    printf '\n'
  fi
  if [ "$CERT_CONFIGURADO" = 0 ]; then
    info "Mientras el motor no tenga un certificado válido para $MAIL_HOSTNAME, la API de envío del panel"
    info "(que lo verifica) y los programas de correo mostrarán errores de certificado."
    printf '\n'
  fi
  if [ "$CON_SKYWAY" = 1 ]; then
    # Las copias externas de Skyway copian todo lo que declara deploy/copias.sh.
    info "Copias de seguridad: Skyway copia todo el servidor, también el correo, cifrado y en un S3 externo:"
    info "  sudo skyway copias configurar   (sección 13.4 de docs/DESPLIEGUE-SKYWAY.md)"
    info "Sin ellas, copia del correo a mano (detiene el motor unos segundos: copiar su base de datos en marcha"
    info "puede dejarla incoherente):"
  else
    info "Copia de seguridad del correo (sección 13.4 de docs/DESPLIEGUE-SKYWAY.md; detiene el motor unos segundos:"
    info "copiar su base de datos en marcha puede dejarla incoherente):"
  fi
  info "  $copia"
  if bulwark_activo || docker volume inspect mailway-bulwark-admin >/dev/null 2>&1; then
    # Ajustes de los usuarios (cifrados con BULWARK_SESSION_SECRET, que está
    # en deploy/.env: guárdalo con la copia), administración y marca.
    info "Copia de Bulwark (sus tres volúmenes; detiene Bulwark unos segundos):"
    info "  docker stop mailway-bulwark; docker run --rm -v mailway-bulwark-ajustes:/origen/ajustes:ro -v mailway-bulwark-admin:/origen/admin:ro -v mailway-bulwark-estado:/origen/estado:ro -v /root/copias:/destino alpine tar czf /destino/mailway-bulwark-\$(date +%F).tar.gz -C /origen . ; docker start mailway-bulwark"
  fi
  printf '\n'
  info "Actualizar Mailway (git pull y reaplicar):        mailway update -y"
  info "Parches probados cada noche, con vuelta atrás:     sudo mailway auto-update on"
  info "Diagnóstico en cualquier momento (no cambia nada): mailway comprobar"
  info "Prueba de acceso a un buzón desde el webmail:      mailway probar-acceso"
  printf '\n'
  if [ -n "$EMPAREJADO_ADMIN_EMAIL" ]; then
    resumen_administrador
    printf '\n'
  fi
  info "Siguientes pasos:"
  if [ -n "$EMPAREJADO_ADMIN_EMAIL" ]; then
    info "  $((paso += 1)). Accede al panel con la cuenta de administración de arriba."
  else
    info "  $((paso += 1)). Abre el panel con el enlace de arriba y completa la puesta en marcha."
  fi
  # Con la cuenta conectada en esta ejecución, no se manda conectarla a mano.
  # Sin el token (--actualizar), esta ejecución no sabe si la hay: se pide
  # comprobarlo, sin darla por hecha.
  if [ "$CF_PANEL_CONECTADA" = 0 ]; then
    case "$RESUMEN_CF_PANEL" in
      pendiente*) info "  $((paso += 1)). En Conexiones → Cloudflare, conecta la cuenta de la instancia (ámbito «Toda la instancia»)." ;;
      "sin cambios"*) info "  $((paso += 1)). En Conexiones → Cloudflare, comprueba que hay una cuenta conectada para publicar el DNS de los dominios de los clientes (si no, conéctala)." ;;
      *) info "  $((paso += 1)). En Conexiones → Cloudflare, conecta una cuenta para publicar el DNS de los dominios de los clientes." ;;
    esac
  fi
  info "  $((paso += 1)). En Ajustes → Servidor de correo, comprueba el certificado y el nombre del servidor."
  if [ "$RESUMEN_P25" = BLOQUEADO ]; then
    info "  $((paso += 1)). Pide al proveedor del servidor que desbloquee el puerto 25 de salida: sin él no se entrega"
    info "     correo a otros servidores (muchos lo bloquean por defecto; OVH, Hetzner y AWS, entre ellos)."
  fi
  if [ -n "$MAIL_HOSTNAME_ANTERIOR" ]; then
    info "  $((paso += 1)). Cambia a $MAIL_HOSTNAME el MX (y la autoconfiguración) de los dominios de los clientes: la ficha"
    info "     de cada dominio en el panel muestra los registros nuevos o los aplica en Cloudflare."
    info "  $((paso += 1)). Vuelve a configurar los programas de correo que usaban $MAIL_HOSTNAME_ANTERIOR (los enlaces de"
    info "     configuración del panel ya llevan $MAIL_HOSTNAME)."
  fi
  if [ "${RESUMEN_IMAGENES%%:*}" = "NO DESCARGADAS" ]; then
    info "  $((paso += 1)). Repite sudo bash deploy/instalar.sh --actualizar cuando haya conexión con Docker Hub."
  fi
  if identidad_pendiente; then
    local y_emparejado=""
    if [ "$CON_SKYWAY" = 1 ]; then y_emparejado=" y se empareja con Skyway"; fi
    info "  $((paso += 1)). Cuando el panel esté desplegado y en marcha, repite sudo bash deploy/instalar.sh --actualizar: el panel"
    info "     adopta los nombres y la IP nuevos$y_emparejado. Mientras, compruébalos en Ajustes → Identidad del servidor."
  fi
  if [ "$CON_SKYWAY" = 1 ] && [ "$EMPAREJADO_OK" = 0 ] && [ -n "$PANEL_CONTENEDOR" ] && ! identidad_pendiente; then
    info "  $((paso += 1)). Empareja Skyway con el panel: sudo bash deploy/instalar.sh --emparejar"
    info "     (o manualmente, en Skyway → Ajustes → Correo (Mailway): sección 4.1 de docs/DESPLIEGUE-SKYWAY.md)."
  fi
}

# ------------------------------ cambio de motor (0.15 → 0.16 → 1.x) --
#
# --migrar-motor pasa el motor a la serie siguiente: de la 0.16 a la 1.x
# (migrar_motor_1, más abajo) o, desde la 0.15, a la 0.16 (de ahí, la misma
# orden lleva a la 1.x). Lo que sigue es el paso de la 0.15.
#
# --migrar-motor pasa un servidor de Stalwart 0.15 a la 0.16 con el
# procedimiento oficial de Stalwart (UPGRADING/v0_16.md) adaptado a Mailway:
# una ventana corta sin correo y sin tocar nunca el volumen de la 0.15, que es
# a la vez la copia de seguridad y la vuelta atrás.
#   1. Comprobaciones, sin cambiar nada: el panel y su herramienta del motor,
#      la 0.15 sana y su contraseña (una sola petición), la cola de salida, el
#      espacio en disco, las imágenes, el script oficial (con su sha256) y el
#      compose con la 0.16.
#   2. Panel en mantenimiento (no cambia nada del motor mientras dura) y copia
#      en el panel del hash de la contraseña de cada buzón: la 0.16 ya no los
#      devuelve y el panel las comprueba en local.
#   3. Volcado y conversión con el script oficial, con la 0.15 aún en marcha.
#   4. Ventana sin correo: se paran el webmail, el extractor y la 0.15, y sus
#      datos se copian a dos volúmenes nuevos, con fecha, para la 0.16.
#   5. La 0.16 en modo recuperación (solo el 8080, sin puertos públicos):
#      «stalwart-cli apply» del plan, exigiendo 0 fallos, y su registro de
#      eventos en la salida estándar.
#   6. Primer arranque normal, aún sin puertos públicos: el panel aplica los
#      ajustes de Mailway (también las suspensiones) y, si hace falta, se
#      reinicia y se repite; el extractor pone el certificado y se comprueba
#      todo: dominios, buzones, alias, DKIM, escuchas y el certificado
#      servido en 993, 465 y 587.
#   7. El motor definitivo con los puertos públicos (MAILWAY_MOTOR=stalwart-0.16
#      en deploy/.env), el webmail y el extractor, y la comprobación de
#      --comprobar.
#   8. Tareas del panel tras migrar y fin del mantenimiento.
# Cualquier fallo antes de que pase la comprobación del paso 7 vuelve solo a la
# 0.15 (volver_a_015): su volumen está como estaba. Lo de la 0.16 se queda en
# sus volúmenes con fecha, para revisarlo, y una migración nueva nunca los
# reutiliza: crea otros.
#
# En modo recuperación no se aplica ningún ajuste: si allí se crea una escucha,
# el registro de eventos o los ajustes de autenticación, el primer arranque
# normal ya no crea los suyos por defecto (se queda sin escuchar en 8080, 25,
# 465 ni 993, o sin los roles de los usuarios). Por eso los ajustes de Mailway
# llegan con el motor ya arrancado, en el paso 6, salvo el registro de
# eventos, que se crea a propósito para que no se cree el de /var/log.

# Script oficial de conversión de Stalwart, fijado al commit de la v0.16.25 y
# comprobado con su sha256. Su licencia (AGPL-3.0 o SEL) no deja incluirlo en
# el repositorio: se descarga al migrar. Sus dependencias (requests y las
# suyas) van igual: ruedas de Python puro, fijadas y con su sha256, que el
# ayudante importa directamente del .whl (sin pip ni red dentro del
# contenedor). Formato: «URL sha256».
MIGRAR016_SCRIPT="https://raw.githubusercontent.com/stalwartlabs/stalwart/3f657330c0f49a015a3a372fb59669b5cccbca6d/resources/scripts/migrate_v016.py ebc7c2cc8b3d9378476523ee5fd76c39b1bc0e788a890ff17b507b03c0757458"
MIGRAR016_DEPENDENCIAS=(
  "https://files.pythonhosted.org/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl 2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0"
  "https://files.pythonhosted.org/packages/92/9d/c4e665119135114480843e7ab388fa94d8480650450e6f8e26b70d323a4c/urllib3-2.8.0-py3-none-any.whl 0cf3cae568d36aa9576b28dfb35f11328f1cb974ca7647d9475ebb86c75ac6e3"
  "https://files.pythonhosted.org/packages/0b/a7/71ac2cff56fec219ed242bb11b8efb69fcc4bec75db06fb7bfe35de520e6/certifi-2026.7.22-py3-none-any.whl 62f22742b58a1a33014a2b6b706588a8d7e2a88ae7bd1a6ebe8c992928483775"
  "https://files.pythonhosted.org/packages/58/a2/bb081bab032533a855d44de1d56f8e8426114ff1ba5d1f07a438a0a654f8/idna-3.20-py3-none-any.whl ab7ae7122974553370f0bdb919e1a960b2cd1bc1ef0276416d896db81c14582c"
  "https://files.pythonhosted.org/packages/cc/61/d01fc49b8dea277640b55a9e15960dbca9fdc8c9fde18e572d39c59f4019/charset_normalizer-3.5.1-py3-none-any.whl 6df0ec430f9a831772c23ca5a224cba36517a58a84bb32c32bb59a9fa67c47f6"
)

# Contenedores temporales de la migración: comparten con el motor la IP fija
# y el alias mailway-mail en la red interna (y el alias en la de Traefik),
# para que el panel, el extractor y las herramientas lo encuentren donde
# siempre, pero no publican ningún puerto en el host.
CONTENEDOR_RECUPERACION="mailway-mail-016-recuperacion"
CONTENEDOR_PREVIO="mailway-mail-016-previo"
CONTENEDOR_PREVIO_1="mailway-mail-1-previo"

# Estado de la migración en curso, para la vuelta atrás (ver al_salir):
#   ""         sin migración, o terminada;
#   preparada  aún no se ha parado nada (basta con quitar el mantenimiento);
#   parado     el motor anterior está parado: hay que volver a él;
#   abierto    el nuevo ya tiene los puertos públicos: también hay que volver;
#   revirtiendo --revertir-motor de la 1.x a la 0.16 con la 1.x parada y la
#              0.16 aún sin arrancar: hay que volver a la 1.x.
# MIG_ORIGEN es el motor del que se migra (la 0.15 o la 0.16).
MIG_FASE=""
MIG_ORIGEN=""
MIG_SELLO=""
MIG_DIR=""
MIG_REGISTRO=""
MIG_ETC=""
MIG_DATOS=""
# Estado de stalwart-migrate (migración de la 0.16 a la 1.x y su vuelta).
MIG_ESTADO=""
MIG_ENV_ANTES=""
MIG_ENV_CONSERVAR=0
MIG_EXTRACTOR=0
MIG_MANTENIMIENTO=0
MIG_CERT_015=0
MIG_CERT_016=0
# Montajes de stalwart-migrate (ver herramienta_migrar).
MONTAJES_MIGRAR=()
# Con 1, la comprobación final de la migración no cuenta como incidencia el
# certificado de IMAP y SMTP: el motor anterior tampoco servía uno válido, y
# migrar no lo empeora (lo dice igualmente).
TOLERAR_CERTIFICADO=0
# Con 1, la comprobación final de la migración muestra los fallos del DNS
# público, del PTR y del puerto 25 de salida como avisos, sin contarlos como
# incidencias: no dependen de la versión del motor (con la 0.15 eran los
# mismos) y volver atrás por ellos pararía otra vez el correo sin arreglar
# nada. El motor, el webmail, el panel y Traefik siguen contando. Ni
# --comprobar ni --revertir-motor la usan: dicen lo de siempre.
INTERNET_SOLO_AVISOS=0
MIG_HORA_PARADA=""
MIG_HORA_APERTURA=""
PANEL_MOTOR=""
RED_BORDE=""
IMAGEN_016=""
IMAGEN_CLI=""
IMAGEN_PYTHON=""
IMAGEN_1=""
IMAGEN_MIGRAR=""

# Lo que necesitan las órdenes del motor, leído de deploy/.env sin preguntar:
# lo común con el diagnóstico (cargar_datos_instalacion, que incluye todo lo
# que usa la comprobación con la que terminan) y lo propio del cambio de motor.
cargar_instalacion_motor() {
  cargar_datos_instalacion
  docker compose version >/dev/null 2>&1 || fallo "Falta Docker Compose v2 («docker compose»)."
  STALWART_ADMIN_PASSWORD=$(leer_env STALWART_ADMIN_PASSWORD)
  [ -n "$STALWART_ADMIN_PASSWORD" ] || fallo "$ENV_FILE no guarda STALWART_ADMIN_PASSWORD, la contraseña del motor."
  MAIL_INTERNAL_IP=$(leer_env MAILWAY_MAIL_INTERNAL_IP)
  MAIL_INTERNAL_IP=${MAIL_INTERNAL_IP:-10.203.53.10}
  TRAEFIK_ACME_VOLUME=$(leer_env TRAEFIK_ACME_VOLUME)
  MAILWAY_MAIL_VOLUME=$(leer_env MAILWAY_MAIL_VOLUME)
  leer_env_motor
  PANEL_MOTOR=$(contenedor_panel_conocido)
  if [ "$CON_SKYWAY" = 1 ]; then
    RED_BORDE=skyway-edge
    USAR_PROXY_PROPIO=0
  else
    RED_BORDE=mailway-edge
    USAR_PROXY_PROPIO=0
    if docker inspect --type container mailway-proxy >/dev/null 2>&1; then USAR_PROXY_PROPIO=1; fi
  fi
  IMAGEN_016=$(imagen_compose "$COMPOSE_MOTOR_016" 'stalwartlabs/stalwart:')
  IMAGEN_CLI=$(imagen_compose "$COMPOSE_MOTOR_016" 'stalwartlabs/cli:')
  IMAGEN_PYTHON=$(imagen_compose "$COMPOSE_MAIL" 'python:')
  IMAGEN_1=$(imagen_compose "$COMPOSE_MOTOR_1" 'stalwartlabs/stalwart:')
  IMAGEN_MIGRAR=$(imagen_compose "$COMPOSE_MOTOR_1" 'stalwartlabs/stalwart-migrate:')
  if [ -z "$IMAGEN_016" ] || [ -z "$IMAGEN_CLI" ] || [ -z "$IMAGEN_PYTHON" ] || [ -z "$IMAGEN_1" ] || [ -z "$IMAGEN_MIGRAR" ]; then
    fallo "No se encuentran las imágenes de los motores 0.16 y 1.x, de sus herramientas o de Python en los compose de deploy/."
  fi
}

# La misma cerradura que «mailway update»: ni la actualización automática ni
# otra orden del motor pueden cruzarse con esta. Sin flock, se sigue sin ella.
tomar_cerrojo_motor() {
  tiene flock || return 0
  { exec 9>>"$DEPLOY_DIR/.actualizacion.lock"; } 2>/dev/null || return 0
  flock -n 9 || fallo "Hay una actualización de Mailway u otra orden del motor en curso: espera a que termine y vuelve a intentarlo."
}

# Carpeta de trabajo (permisos 700) y registro de la orden: todo lo que se
# muestra va también al fichero. Nada de lo que se muestra lleva secretos; el
# volcado y el plan sí, y se quedan en la carpeta con permisos 600 solo
# mientras hacen falta (ver limpiar_trabajo_migracion).
#   preparar_registro_motor <nombre de la orden>
preparar_registro_motor() {
  local base=${MAILWAY_MIGRACION_DIR:-$DEPLOY_DIR/.migracion-motor} umask_previa
  umask_previa=$(umask)
  umask 077
  mkdir -p "$base" || fallo "No se puede crear la carpeta de trabajo $base."
  chmod 700 "$base"
  MIG_SELLO=$(date -u +%Y%m%d-%H%M%S)
  MIG_DIR="$base/$1-$MIG_SELLO"
  mkdir "$MIG_DIR" || fallo "No se puede crear la carpeta de trabajo $MIG_DIR."
  umask "$umask_previa"
  MIG_REGISTRO="$MIG_DIR/registro.log"
  # tee está en el grupo de procesos de la orden: Ctrl+C (INT) y una sesión
  # SSH que se corta (HUP) le llegan a él también. Si terminara, la vuelta
  # atrás escribiría en una tubería sin lector y SIGPIPE la cortaría a medias,
  # con el motor parado. Las ignora desde que nace (y las sigue ignorando tras
  # exec); termina cuando la orden cierra su salida. INT, además, con su
  # propio -i: con bash 5.3 y el tee de uutils (Ubuntu 26.04) el INT ignorado
  # no llegaba a tee y lo terminaba (comprobado en deploy/prueba-motor016.sh).
  # Si la terminal desaparece, sigue escribiendo el registro
  # (--output-error=warn).
  if tee --output-error=warn </dev/null >/dev/null 2>&1; then
    exec > >(trap '' INT TERM HUP; exec tee -i -a --output-error=warn "$MIG_REGISTRO") 2>&1
  else
    exec > >(trap '' INT TERM HUP; exec tee -i -a "$MIG_REGISTRO") 2>&1
  fi
  # Sin colores: el registro se lee después con cualquier editor.
  C_TIT=""
  C_OK=""
  C_AV=""
  C_ER=""
  C_0=""
  info "Registro: $MIG_REGISTRO"
}

# Al empezar una vuelta atrás (desde al_salir): ni Ctrl+C, ni otra señal, ni
# una salida rota la cortan. Si la salida ya no admite escritura (el tee del
# registro ha terminado), lo que queda va directamente al registro.
proteger_vuelta_atras() {
  trap '' INT TERM HUP PIPE
  set +e
  if ! { printf '\n'; } 2>/dev/null && [ -n "${MIG_REGISTRO:-}" ]; then
    exec >>"$MIG_REGISTRO" 2>&1
    printf '\n'
  fi
}

# Borra de la carpeta de trabajo lo que lleva secretos (volcado, plan, copia de
# deploy/.env y dependencias): se queda el registro, el resumen y lo que el
# script no pudo migrar. MAILWAY_MIGRACION_CONSERVAR=1 lo deja todo.
limpiar_trabajo_migracion() {
  [ -n "$MIG_DIR" ] && [ -d "$MIG_DIR" ] || return 0
  if [ "${MAILWAY_MIGRACION_CONSERVAR:-0}" = 1 ]; then
    aviso "Se conservan en $MIG_DIR el volcado y el plan, con contraseñas cifradas y claves DKIM: bórralos cuando ya no hagan falta."
    return 0
  fi
  rm -rf "$MIG_DIR/dependencias"
  rm -f "$MIG_DIR/settings.json" "$MIG_DIR/principals.json" "$MIG_DIR/export.json" "$MIG_DIR/migrate_v016.py"
  # La copia de deploy/.env se queda si la vuelta atrás no pudo restaurarla.
  if [ "$MIG_ENV_CONSERVAR" = 0 ]; then rm -f "$MIG_DIR/env-antes"; fi
}

# Ayudante de la migración (deploy/motor/migracion.py) en un contenedor
# efímero con la imagen de Python de los compose: en la red interna, sin
# capacidades y con todo en solo lectura salvo la carpeta de trabajo. La
# contraseña del motor va por su entrada estándar. Su línea JSON queda en
# HM_SALIDA (se lee con hm_campo) y su texto (también el del script oficial)
# se muestra como información. Corre con el mismo usuario que la orden: la
# carpeta de trabajo es suya (700, ficheros 600) y, sin capacidades, ni el
# root del contenedor puede leerla si no es su dueño (con sudo, los dos son
# root; con un usuario del grupo docker, como en la CI, no).
#   ayudante <orden> [opciones]
ayudante() {
  local codigo=0 linea
  local -a extra=()
  if [ -n "${MAILWAY_TLS_CA_FILE:-}" ]; then extra=(-v "$MAILWAY_TLS_CA_FILE:/prueba/ca.pem:ro"); fi
  preparar_errores_herramienta
  HM_SALIDA=$(printf '%s\n' "$STALWART_ADMIN_PASSWORD" | docker run --rm -i --network mailway-internal \
    --read-only --tmpfs /tmp:size=64m --cap-drop ALL --security-opt no-new-privileges \
    --user "$(id -u):$(id -g)" \
    -v "$MIG_DIR:/trabajo" -v "$DEPLOY_DIR/motor:/mailway:ro" ${extra[@]+"${extra[@]}"} \
    "$IMAGEN_PYTHON" python -I -B /mailway/migracion.py "$@" 2>"$ERR_TMP") || codigo=$?
  while IFS= read -r linea || [ -n "$linea" ]; do
    if [ -n "$linea" ]; then info "${linea#Aviso: }"; fi
  done <"$ERR_TMP"
  rm -f "$ERR_TMP"
  ERR_TMP=""
  HM_SALIDA=$(printf '%s\n' "$HM_SALIDA" | sed -n '$p')
  return "$codigo"
}

# Descarga una URL fijada y comprueba su sha256 antes de dejarla en su sitio.
#   descargar_verificado <url> <sha256> <destino>
descargar_verificado() {
  local suma intento
  # Un corte momentáneo de la conexión no debe parar una migración. «curl
  # --retry» no repite tras un fallo de TLS, y su --retry-all-errors falta en
  # las versiones anteriores a la 7.71.
  for intento in 1 2 3 4; do
    if curl -fsSL --max-time 180 -o "$3.parcial" "$1"; then break; fi
    rm -f "$3.parcial"
    if [ "$intento" = 4 ]; then
      fallo "No se ha podido descargar $1. Comprueba la conexión del servidor y vuelve a intentarlo."
    fi
    sleep "$((intento * 2))"
  done
  suma=$(sha256sum "$3.parcial" | cut -d' ' -f1)
  if [ "$suma" != "$2" ]; then
    rm -f "$3.parcial"
    fallo "$1 no es el fichero esperado (sha256 $suma, se esperaba $2): no se usa."
  fi
  mv "$3.parcial" "$3"
}

# Últimas líneas del registro de un motor, sin colores (no llevan secretos).
mostrar_registro_motor() {
  local linea
  while IFS= read -r linea; do
    info "  $linea"
  done < <(docker logs --tail "${2:-20}" "$1" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | cut -c1-300 || true)
}

# Con MAILWAY_TLS_CA_FILE (solo pruebas), el ayudante verifica también contra
# esa CA (la monta en /prueba/ca.pem).
CA_PRUEBAS=()

# Lo que la comprobación final de la migración (comprobar_instalacion) exige y
# no depende de la versión del motor: el contenedor del panel sano, que el
# webmail llega a él, junto a Skyway su Traefik con las rutas de Mailway, y
# que el panel haya adoptado la identidad del servidor. Si ya falla ahora,
# fallaría también al final, y la migración pararía el correo para acabar
# volviendo al motor anterior: se mira antes de cambiar nada, con las mismas
# comprobaciones y avisos que --comprobar. En la instalación autónoma no hay
# Traefik que mirar (la comprobación final tampoco lo revisa, y sin el proxy
# propio comprobaciones_migracion ya se niega). --revertir-motor no lo
# necesita: su comprobación del final solo informa y nunca deshace nada.
# Devuelve el número de incidencias.
comprobar_previas_ajenas_al_motor() {
  local incidencias=0 panel
  panel=$(panel_de_la_comprobacion)
  if [ -z "$panel" ]; then
    aviso_sin_contenedor_del_panel
    incidencias=$((incidencias + 1))
  else
    comprobar_contenedor "$panel" || incidencias=$((incidencias + 1))
  fi
  # El enlace se mira desde el webmail, como en --comprobar.
  if [ "$(estado_contenedor mailway-webmail)" = healthy ]; then
    comprobar_enlace_panel || incidencias=$((incidencias + 1))
  else
    aviso "El webmail (mailway-webmail) no está en marcha y sano: no se puede comprobar que llega al panel. Revisa: docker logs mailway-webmail"
    incidencias=$((incidencias + 1))
  fi
  if [ "$CON_SKYWAY" = 1 ]; then comprobar_traefik || incidencias=$((incidencias + 1)); fi
  comprobar_identidad_adoptada || incidencias=$((incidencias + 1))
  return "$incidencias"
}

comprobaciones_migracion() {
  titulo "Comprobaciones previas (no cambian nada)"
  if [ -n "${MAILWAY_TLS_CA_FILE:-}" ]; then CA_PRUEBAS=(--ca /prueba/ca.pem); fi
  local cmd cola datos libre necesario linea imagen dep url suma bloqueo
  local maximo=${MAILWAY_MIGRACION_COLA_MAX:-50}
  for cmd in curl sha256sum timeout; do
    tiene "$cmd" || fallo "Falta $cmd en el servidor."
  done
  case "$maximo" in '' | *[!0-9]*) fallo "MAILWAY_MIGRACION_COLA_MAX debe ser un número de mensajes." ;; esac

  # Motor 0.15 en marcha y sano, y su contraseña: UNA sola petición
  # autenticada (cada contraseña incorrecta cuenta para el bloqueo
  # automático), la de la cola de salida, que hace falta igualmente.
  case "$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail 2>/dev/null || true)" in
    *stalwart:v0.15*) ;;
    *) fallo "El contenedor mailway-mail no ejecuta Stalwart 0.15: no hay nada que migrar (o la migración está incompleta; revisa sudo mailway comprobar)." ;;
  esac
  motor_sano_tras_arrancar ||
    fallo "El motor 0.15 no está en marcha y sano: corrígelo antes de migrar (sudo mailway comprobar)."
  docker image inspect "$IMAGEN_CURL" >/dev/null 2>&1 || docker pull -q "$IMAGEN_CURL" >/dev/null ||
    fallo "No se ha podido descargar la imagen $IMAGEN_CURL."
  RESP_BODY=$(motor_api GET '/api/queue/messages?page=1&limit=1&values=1' 2>/dev/null || true)
  cola=$(campo_json '.data.total // empty')
  if [ -z "$cola" ]; then
    if printf '%s' "$RESP_BODY" | grep -Eq '"status": *40[13]'; then
      fallo "El motor 0.15 rechaza la contraseña de $ENV_FILE (STALWART_ADMIN_PASSWORD). No se reintenta: cada intento cuenta para su bloqueo automático."
    fi
    fallo "La gestión del motor 0.15 no responde por la red interna. Revisa: docker logs mailway-mail"
  fi
  RESP_BODY=""
  ok "Stalwart 0.15 en marcha y sano; la contraseña de $ENV_FILE es la vigente."
  if [ "$cola" -gt "$maximo" ]; then
    fallo "Hay $cola mensajes en la cola de salida: suele ser un problema de entrega que conviene resolver antes (Resumen → Tu servicio en el panel). Pasan a la 0.16, pero para migrar igualmente: MAILWAY_MIGRACION_COLA_MAX=$cola."
  elif [ "$cola" -gt 0 ]; then
    info "Hay $cola mensajes en la cola de salida: pasan a la 0.16, que los sigue reintentando."
  else
    ok "Cola de salida vacía."
  fi

  # El panel y su herramienta del motor.
  en_marcha "$PANEL_MOTOR" || fallo "El panel ($PANEL_MOTOR) no está en marcha: la migración lo necesita (mantenimiento, contraseñas y ajustes de la 0.16)."
  panel_tiene_herramienta_motor "$PANEL_MOTOR" ||
    fallo "El panel desplegado ($PANEL_MOTOR) no tiene la herramienta del motor (server/dist/tools/motor.js): despliega antes la versión actual de Mailway (sudo mailway update -y)."
  herramienta_motor "$PANEL_MOTOR" 120 estado || fallo "La herramienta del motor del panel ha fallado: $(hm_campo '.error // "sin detalle"')."
  [ "$(hm_campo '.ok')" = true ] || fallo "La herramienta del motor del panel ha respondido algo inesperado."
  case "$(hm_campo '.api // empty')" in
    rest015) ;;
    *) fallo "El panel no ve un Stalwart 0.15 en el motor (ve «$(hm_campo '.api // "nada"')»): no se puede migrar así." ;;
  esac
  ok "Buzones en el panel: $(hm_campo '.buzones.total // "?"'); con su contraseña ya copiada: $(hm_campo '.buzones.conHash // "?"')."
  # Un cambio de dominio a medias (o buzones con el usuario del dominio
  # anterior): la migración convierte cada cuenta por su nombre y el panel no
  # sabría con qué usuario queda cada buzón. Lo explica el panel.
  bloqueo=$(hm_campo '.bloqueo // empty')
  [ -z "$bloqueo" ] || fallo "$bloqueo No se ha cambiado nada."
  if [ "$(hm_campo '.mantenimiento.activo')" = true ]; then
    aviso "El panel ya estaba en mantenimiento (posiblemente por una migración interrumpida): se renueva y se retira al terminar."
  fi
  comprobar_previas_ajenas_al_motor ||
    fallo "Antes de migrar, corrige lo indicado arriba: la comprobación final lo exige y no depende del motor, así que la migración pararía el correo para acabar volviendo a la 0.15. No se ha cambiado nada (sudo mailway comprobar lo revisa)."

  # Certificado: con la 0.16 sale siempre del Traefik (con el extractor).
  if [ "$CON_SKYWAY" = 1 ] && { [ -z "$TRAEFIK_ACME_VOLUME" ] || ! docker volume inspect "$TRAEFIK_ACME_VOLUME" >/dev/null 2>&1; }; then
    fallo "Con Stalwart 0.16 el certificado de IMAP y SMTP sale del Traefik de Skyway y no se encuentra su volumen (TRAEFIK_ACME_VOLUME en $ENV_FILE). Corrígelo con sudo mailway update -y --reaplicar y vuelve a intentarlo."
  fi
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 0 ]; then
    fallo "Con Stalwart 0.16 el certificado de IMAP y SMTP sale del Traefik propio (perfil proxy), y esta instalación no lo tiene: la 0.16 serviría un certificado autofirmado. Sección 7 de docs/DESPLIEGUE-SKYWAY.md."
  fi
  if en_marcha mailway-certs-dumper; then MIG_EXTRACTOR=1; fi

  # Espacio: una copia de los datos de la 0.15 y margen (la 0.16 reorganiza
  # parte de la base de datos al arrancar).
  for imagen in "$IMAGEN_PYTHON" "$IMAGEN_016" "$IMAGEN_CLI"; do
    docker image inspect "$imagen" >/dev/null 2>&1 || docker pull -q "$imagen" >/dev/null ||
      fallo "No se ha podido descargar la imagen $imagen."
  done
  ok "Imágenes descargadas: $IMAGEN_016, $IMAGEN_CLI y $IMAGEN_PYTHON."
  linea=$(docker run --rm --network none -v "$(volumen_015):/v:ro" "$IMAGEN_PYTHON" \
    sh -c 'du -sk /v/data | cut -f1; df -Pk /v | awk "NR == 2 {print \$4}"' 2>/dev/null | tr '\n' ' ' || true)
  read -r datos libre <<<"$linea"
  case "$datos$libre" in '' | *[!0-9]*) fallo "No se ha podido medir el volumen de la 0.15 ($(volumen_015)). Comprueba que existe y que tiene la carpeta data." ;; esac
  necesario=$((datos * 12 / 10 + 1048576))
  if [ "$libre" -lt "$necesario" ]; then
    fallo "No hay espacio suficiente: los datos de la 0.15 ocupan $((datos / 1024)) MiB y la copia necesita unos $((necesario / 1024)) MiB libres; hay $((libre / 1024)) MiB."
  fi
  ok "Espacio: datos de $((datos / 1024)) MiB y $((libre / 1024)) MiB libres."

  # Script oficial y dependencias, fijados y con su sha256.
  mkdir -p "$MIG_DIR/dependencias"
  read -r url suma <<<"$MIGRAR016_SCRIPT"
  descargar_verificado "$url" "$suma" "$MIG_DIR/migrate_v016.py"
  for dep in "${MIGRAR016_DEPENDENCIAS[@]}"; do
    read -r url suma <<<"$dep"
    descargar_verificado "$url" "$suma" "$MIG_DIR/dependencias/${url##*/}"
  done
  ok "Script oficial de conversión y sus dependencias descargados y comprobados (sha256)."

  # Volúmenes nuevos de la 0.16 (con fecha: nunca se reutiliza uno anterior)
  # y el compose de la 0.16 con ellos.
  MIG_ETC="mailway-stalwart-etc-$MIG_SELLO"
  MIG_DATOS="mailway-stalwart-data-$MIG_SELLO"
  if docker volume inspect "$MIG_ETC" >/dev/null 2>&1 || docker volume inspect "$MIG_DATOS" >/dev/null 2>&1; then
    fallo "Ya existen los volúmenes $MIG_ETC o $MIG_DATOS: espera un segundo y vuelve a intentarlo."
  fi
  MOTOR=$MOTOR_016 MAILWAY_STALWART_ETC_VOLUME=$MIG_ETC MAILWAY_STALWART_DATA_VOLUME=$MIG_DATOS compose config -q ||
    fallo "El compose con Stalwart 0.16 no es válido (arriba el motivo): no se ha cambiado nada."

  # El certificado que sirve ahora la 0.15: si es válido, la 0.16 tendrá que
  # servir uno igual de válido antes de abrir los puertos.
  if ayudante tls --host mailway-mail --nombre "$MAIL_HOSTNAME" ${CA_PRUEBAS[@]+"${CA_PRUEBAS[@]}"}; then
    MIG_CERT_015=1
    ok "La 0.15 sirve un certificado válido para $MAIL_HOSTNAME en 993, 465 y 587: la 0.16 tendrá que servirlo igual."
  else
    aviso "La 0.15 no sirve ahora un certificado válido para $MAIL_HOSTNAME en 993, 465 y 587 ($(hm_campo '[.puertos // {} | to_entries[] | select(.value.ok | not) | "\(.key): \(.value.error)"] | join("; ")')): no se le exigirá a la 0.16."
  fi
}

confirmar_migracion() {
  titulo "Qué va a pasar"
  info "1. El panel pasa a modo mantenimiento y copia la contraseña de cada buzón (la 0.15 sigue en marcha)."
  info "2. Se vuelcan y convierten los datos del motor con el script oficial de Stalwart."
  info "3. Ventana sin correo (unos minutos; la copia de los datos es lo más largo): se paran el webmail"
  info "   y la 0.15, cuyo volumen ($(volumen_015)) no se toca: es la copia de seguridad y la vuelta atrás."
  info "   El correo que llegue mientras tanto no se pierde: los servidores remitentes lo reintentan."
  info "4. La 0.16 arranca primero sin puertos públicos; se aplican los ajustes de Mailway, el certificado"
  info "   y se comprueba todo. Solo entonces se abren los puertos y se repite la comprobación."
  info "5. Si algo falla antes de terminar, vuelve automáticamente a la 0.15."
  info "Después: las contraseñas de aplicación de dispositivos y servicios dejan de valer y hay que crearlas"
  info "de nuevo (el panel avisa a los titulares; Skyway vuelve a conectar sus servicios automáticamente); las claves"
  info "de API del panel siguen funcionando."
  if [ "$SIN_CONFIRMAR" = 1 ]; then return 0; fi
  [ "$INTERACTIVO" = 1 ] || fallo "Sin terminal no se puede confirmar: añade -y (sudo mailway migrar-motor -y)."
  confirmar "¿Migrar ahora a Stalwart 0.16?" n || fallo "Migración cancelada: no se ha cambiado nada."
}

activar_mantenimiento() {
  herramienta_motor "$PANEL_MOTOR" 120 mantenimiento on --minutos "${MAILWAY_MIGRACION_MINUTOS:-120}" ||
    fallo "El panel no ha podido pasar a modo mantenimiento: $(hm_campo '.error // "sin detalle"'). No se ha cambiado nada."
  [ "$(hm_campo '.activo')" = true ] || fallo "El panel no confirma el modo mantenimiento. No se ha cambiado nada."
  MIG_MANTENIMIENTO=1
  ok "Panel en mantenimiento: mientras dura, nada del panel cambia el motor. Se retira al terminar; si la orden se interrumpe, caduca automáticamente (ahora, a las $(hora_de_ms "$(hm_campo '.hasta // empty')"))."
}

# Prolonga el mantenimiento al empezar cada paso largo: con muchos datos, la
# migración puede durar más que el plazo con el que se activó, y al caducar
# el panel volvería a cambiar el motor (también el temporal). Si no puede, lo
# dice y sigue: el plazo inicial suele bastar.
renovar_mantenimiento() {
  [ "$MIG_MANTENIMIENTO" = 1 ] || return 0
  herramienta_motor "$PANEL_MOTOR" 120 mantenimiento on --minutos "${MAILWAY_MIGRACION_MINUTOS:-120}" >/dev/null 2>&1 ||
    aviso "No se ha podido prolongar el mantenimiento del panel (caduca a la hora prevista)."
  return 0
}

# Quita el mantenimiento del panel si lo puso esta orden. Devuelve 1 si no
# puede (lo explica: caduca solo, pero mejor quitarlo).
desactivar_mantenimiento() {
  [ "$MIG_MANTENIMIENTO" = 1 ] || return 0
  # Un solo intento: si falla, se explica cómo quitarlo a mano.
  MIG_MANTENIMIENTO=0
  if herramienta_motor "$PANEL_MOTOR" 120 mantenimiento off && [ "$(hm_campo '.activo')" = false ]; then
    ok "Panel fuera de mantenimiento."
    return 0
  fi
  aviso "El panel sigue en mantenimiento (caduca automáticamente). Para retirarlo ahora: docker exec -u node $PANEL_MOTOR node server/dist/tools/motor.js mantenimiento off"
  return 1
}

capturar_contrasenas() {
  local codigo=0 fallidos
  info "Copiando en el panel la contraseña (hash) de cada buzón, que la 0.16 ya no devuelve…"
  herramienta_motor "$PANEL_MOTOR" 3600 capturar || codigo=$?
  fallidos=$(hm_campo '(.fallidos // []) | length')
  if [ "$codigo" != 0 ] || [ "$(hm_campo '.ok')" != true ] || [ "${fallidos:-0}" != 0 ]; then
    # Sin buzones fallidos, el motivo es otro (p. ej. un cambio de dominio sin
    # terminar): lo dice el panel.
    if [ "${fallidos:-0}" = 0 ] && [ -n "$(hm_campo '.error // empty')" ]; then
      fallo "$(hm_campo '.error') No se ha cambiado nada del motor."
    fi
    fallo "El panel no ha podido copiar la contraseña de todos los buzones (${fallidos:-?} sin copiar: $(hm_campo '(.fallidos // []) | map(if type == "string" then . else (.email // .buzon // tostring) end) | join(", ")' | cut -c1-300)): sin ellas no podría comprobarlas con la 0.16. No se ha cambiado nada del motor."
  fi
  ok "Contraseñas copiadas en el panel (nuevas: $(hm_campo '.capturados // 0'); ya estaban: $(hm_campo '.yaEstaban // 0'))."
}

volcar_y_convertir() {
  titulo "Volcado y conversión (la 0.15 sigue en marcha)"
  ayudante volcar --url http://mailway-mail:8080 ||
    fallo "El volcado del motor 0.15 ha fallado: $(hm_campo '.error // "sin detalle"'). No se ha cambiado nada del motor."
  ok "Volcado de la 0.15 (dominios: $(hm_campo '.dominios'); buzones: $(hm_campo '.buzones'), suspendidos: $(hm_campo '.suspendidos'); alias: $(hm_campo '.alias'); firmas DKIM: $(hm_campo '.dkim'))."
  ayudante convertir --nombre "$MAIL_HOSTNAME" ||
    fallo "La conversión ha fallado: $(hm_campo '.error // "sin detalle"'). No se ha cambiado nada del motor."
  ok "Plan de la 0.16 (operaciones: $(hm_campo '.operaciones'); $(hm_campo '.crear // {} | to_entries | map("\(.key): \(.value)") | join(", ")'))."
  if [ -s "$MIG_DIR/sin-migrar.txt" ]; then
    info "Ajustes de la 0.15 que el script no migra (los de Mailway los vuelve a aplicar el panel): $MIG_DIR/sin-migrar.txt"
  fi
}

parar_015() {
  titulo "Ventana sin correo: parada de la 0.15"
  # Desde aquí, cualquier fallo vuelve a la 0.15 (al_salir).
  MIG_FASE=parado
  MIG_HORA_PARADA=$(date '+%H:%M')
  if en_marcha mailway-webmail; then docker stop -t 30 mailway-webmail >/dev/null; fi
  if en_marcha mailway-certs-dumper; then docker stop -t 30 mailway-certs-dumper >/dev/null; fi
  # La pasarela del motor busca «mailway-mail» por su nombre, y los motores
  # temporales lo llevan (en la red de Traefik, para el panel): parada, ningún
  # visitante llega a ellos. La recuperan el motor definitivo o la vuelta atrás.
  if en_marcha mailway-mail-gw; then docker stop -t 10 mailway-mail-gw >/dev/null; fi
  # Con tiempo: RocksDB debe quedar cerrada limpia antes de copiarla.
  docker stop -t 120 mailway-mail >/dev/null
  ok "Webmail, extractor, pasarela y motor 0.15 parados ($MIG_HORA_PARADA)."
}

# Copia de los datos de la 0.15 a los volúmenes nuevos de la 0.16 (la 0.15 se
# monta en solo lectura) y config.json propio: RocksDB en /var/lib/stalwart,
# la misma ruta que una instalación nueva. El del script copia la ruta de la
# 0.15 (…/data), que no coincidiría con la copia. Todo para el usuario 2000,
# con el que corre la 0.16. Se comprueba que la copia tiene los mismos ficheros
# y bytes que el original.
copiar_datos_015() {
  local par
  titulo "Copia de los datos para la 0.16"
  # Con las etiquetas de Compose del proyecto y del volumen que sustituyen:
  # así Compose los usa como suyos, sin avisar de que ya existían.
  for par in "mailway-stalwart-etc $MIG_ETC" "mailway-stalwart-data $MIG_DATOS"; do
    docker volume create --label com.docker.compose.project=mailway \
      --label "com.docker.compose.volume=${par% *}" "${par#* }" >/dev/null ||
      fallo "No se ha podido crear el volumen ${par#* }."
  done
  info "Copiando $(volumen_015) a $MIG_DATOS…"
  docker run --rm --network none -v "$(volumen_015):/origen:ro" -v "$MIG_DATOS:/destino" -v "$MIG_ETC:/etc-destino" \
    "$IMAGEN_PYTHON" sh -euc '
      cp -a /origen/data/. /destino/
      chown -R 2000:2000 /destino
      printf "%s\n" "{\"@type\":\"RocksDb\",\"path\":\"/var/lib/stalwart\"}" >/etc-destino/config.json
      chown 2000:2000 /etc-destino /etc-destino/config.json
      chmod 0640 /etc-destino/config.json
      python - <<"PY"
import os
def medir(raiz):
    n = b = 0
    for carpeta, _, ficheros in os.walk(raiz):
        for f in ficheros:
            n += 1
            b += os.lstat(os.path.join(carpeta, f)).st_size
    return n, b
o, d = medir("/origen/data"), medir("/destino")
print("origen", *o, "copia", *d)
raise SystemExit(0 if o == d else 1)
PY' >"$MIG_DIR/copia.txt" 2>&1 ||
    fallo "La copia de los datos ha fallado: $(tr '\n' ' ' <"$MIG_DIR/copia.txt" | cut -c1-300)"
  ok "Datos copiados y comprobados (ficheros: $(cut -d' ' -f2 "$MIG_DIR/copia.txt")); config.json propio en $MIG_ETC."
}

# Arranca un motor temporal (la 0.16 o, con su imagen, la 1.x) sobre los
# volúmenes nuevos (MIG_ETC y MIG_DATOS, u otros), sin puertos publicados, en
# la red interna con la IP y el alias del motor. No sale nunca (también lo usa
# la vuelta atrás automática): devuelve 1 si no lo consigue, después de decirlo.
#   arrancar_motor_temporal <nombre> <recuperacion|previo> [imagen] [volumen etc] [volumen datos]
arrancar_motor_temporal() {
  local nombre=$1 modo=$2 imagen=${3:-$IMAGEN_016} etc=${4:-$MIG_ETC} datos=${5:-$MIG_DATOS}
  local -a extra=()
  docker rm -f "$nombre" >/dev/null 2>&1 || true
  if [ "$modo" = recuperacion ]; then
    extra=(-e STALWART_RECOVERY_MODE=1)
  else
    # Con la 1.x, sin añadir los permisos nuevos a sus roles: con ellos,
    # stalwart-migrate rollback ya no puede leer sus datos (la 0.16 lo ignora).
    extra=(-v mailway-mail-certs:/opt/stalwart/certs:ro -e STALWART_UPDATE_ROLE_PERMISSIONS=false)
  fi
  if ! STALWART_RECOVERY_ADMIN="admin:$STALWART_ADMIN_PASSWORD" docker run -d --name "$nombre" --hostname "$MAIL_HOSTNAME" \
    -e STALWART_RECOVERY_ADMIN "${extra[@]}" \
    -v "$etc:/etc/stalwart" -v "$datos:/var/lib/stalwart" \
    --network mailway-internal --ip "$MAIL_INTERNAL_IP" --network-alias mailway-mail \
    --label "mailway.migracion=$modo" "$imagen" >/dev/null; then
    aviso "No se ha podido arrancar el motor temporal ($nombre, $imagen)."
    return 1
  fi
  # El panel (junto a Skyway) llega al motor por la red de Traefik.
  if ! docker network connect --alias mailway-mail "$RED_BORDE" "$nombre" >/dev/null 2>&1; then
    aviso "No se ha podido conectar $nombre a la red $RED_BORDE."
    return 1
  fi
}

recuperacion_016() {
  local codigo=0 linea
  titulo "Stalwart 0.16 en modo recuperación (sin puertos de correo)"
  arrancar_motor_temporal "$CONTENEDOR_RECUPERACION" recuperacion || fallo "La 0.16 no puede preparar los datos sin su motor temporal (arriba el motivo)."
  # Al arrancar prepara los datos de la 0.15 (borra lo que ya no vale, migra
  # el modelo del antispam): no responde hasta terminar. Si el contenedor se
  # para, no se espera más.
  if ! esperar_motor_016 "$CONTENEDOR_RECUPERACION" 1800 live; then
    mostrar_registro_motor "$CONTENEDOR_RECUPERACION" 30
    fallo "La 0.16 no ha terminado de preparar los datos de la 0.15 (registro arriba)."
  fi
  ok "La 0.16 ha preparado los datos de la 0.15 (modo recuperación)."
  info "Aplicando el plan con stalwart-cli apply…"
  STALWART_PASSWORD=$STALWART_ADMIN_PASSWORD docker run --rm -i --network mailway-internal \
    -e STALWART_URL=http://mailway-mail:8080 -e STALWART_USER=admin -e STALWART_PASSWORD \
    "$IMAGEN_CLI" apply --stdin --no-color <"$MIG_DIR/export.json" >"$MIG_DIR/apply.log" 2>&1 || codigo=$?
  while IFS= read -r linea; do info "  $linea"; done < <(cut -c1-300 "$MIG_DIR/apply.log")
  if [ "$codigo" != 0 ] || ! grep -q '(0 failed)' "$MIG_DIR/apply.log"; then
    # Nunca se borra una cuenta para repetirlo: borraría su correo. Lo creado
    # se queda en los volúmenes de este intento.
    fallo "stalwart-cli apply no ha terminado sin fallos (código $codigo)."
  fi
  ok "Directorio de la 0.16 creado: dominios, buzones (con su contraseña), alias y firmas DKIM."
  ayudante recuperacion --url http://mailway-mail:8080 ||
    fallo "No se ha podido dejar el registro de eventos del motor en la salida estándar: $(hm_campo '.error // "sin detalle"')."
  docker stop -t 60 "$CONTENEDOR_RECUPERACION" >/dev/null || true
  docker rm -f "$CONTENEDOR_RECUPERACION" >/dev/null 2>&1 || true
}

# Primer arranque normal, sin puertos publicados: la 0.16 crea sus escuchas y
# roles por defecto; el panel aplica los ajustes de Mailway (suspensiones
# incluidas: antes de abrir ningún puerto); el extractor, el certificado; y se
# comprueba todo antes de abrir.
previo_016() {
  titulo "Primer arranque de la 0.16, aún sin puertos públicos"
  arrancar_motor_temporal "$CONTENEDOR_PREVIO" previo || fallo "La 0.16 no puede arrancar sin puertos públicos (arriba el motivo)."
  if ! esperar_motor_016 "$CONTENEDOR_PREVIO" 300 ready; then
    mostrar_registro_motor "$CONTENEDOR_PREVIO" 30
    fallo "La 0.16 no arranca con los datos migrados (registro arriba)."
  fi
  ok "Stalwart 0.16 en marcha con los datos migrados."
  titulo "Ajustes de Mailway en la 0.16"
  provisionar_motor "$PANEL_MOTOR" "$CONTENEDOR_PREVIO" ||
    fallo "El panel no ha dejado la 0.16 con los ajustes de Mailway (detalle arriba)."

  titulo "Certificado de IMAP y SMTP en la 0.16"
  info "Llevando a la 0.16, con el extractor, el certificado de Traefik para $MAIL_HOSTNAME…"
  compose_q --profile tls up -d --no-deps --force-recreate certs-dumper ||
    fallo "No se ha podido arrancar el extractor del certificado."
  if esperar_extractor 240; then
    ok "El extractor confirma el certificado servido por la 0.16."
  elif [ "$MIG_CERT_015" = 1 ]; then
    fallo "El extractor no ha conseguido que la 0.16 sirva el certificado. Estado: $(docker exec mailway-certs-dumper python /app/extractor.py estado 2>&1 | head -n 3 | tr '\n' ' ')"
  else
    aviso "El extractor aún no confirma el certificado (la 0.15 tampoco servía uno válido)."
  fi
  if ayudante tls --host mailway-mail --nombre "$MAIL_HOSTNAME" ${CA_PRUEBAS[@]+"${CA_PRUEBAS[@]}"}; then
    ok "La 0.16 sirve en 993, 465 y 587 (STARTTLS) el mismo certificado válido para $MAIL_HOSTNAME."
  elif [ "$MIG_CERT_015" = 1 ]; then
    fallo "La 0.16 no sirve un certificado válido para $MAIL_HOSTNAME en 993, 465 y 587: $(hm_campo '[.puertos // {} | to_entries[] | select(.value.ok | not) | "\(.key): \(.value.error)"] | join("; ")') $(hm_campo '.error // empty')"
  else
    aviso "La 0.16 no sirve un certificado válido en 993, 465 y 587 (tampoco la 0.15): revísalo después con sudo mailway comprobar."
  fi

  titulo "Comprobación de los datos migrados"
  ayudante comprobar --url http://mailway-mail:8080 --nombre "$MAIL_HOSTNAME" ||
    fallo "La 0.16 no tiene todo lo de la 0.15: $(hm_campo '((.problemas // []) | join(" ")) + (.error // "")' | cut -c1-600)"
  ok "En la 0.16 está todo lo de la 0.15 (dominios: $(hm_campo '.recuento.dominios'); buzones: $(hm_campo '.recuento.buzones'); alias: $(hm_campo '.recuento.alias'); firmas DKIM: $(hm_campo '.recuento.dkim')), con sus escuchas y el nombre del servidor."
  docker stop -t 60 "$CONTENEDOR_PREVIO" >/dev/null || true
  docker rm -f "$CONTENEDOR_PREVIO" >/dev/null 2>&1 || true
}

definitivo_016() {
  titulo "Stalwart 0.16 con los puertos públicos"
  MIG_ENV_ANTES="$MIG_DIR/env-antes"
  cp -p "$ENV_FILE" "$MIG_ENV_ANTES"
  MAILWAY_STALWART_ETC_VOLUME=$MIG_ETC
  MAILWAY_STALWART_DATA_VOLUME=$MIG_DATOS
  MAILWAY_MOTOR_MIGRADO=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  fijar_en_env MAILWAY_MOTOR "$MOTOR_016" MAILWAY_STALWART_ETC_VOLUME "$MIG_ETC" \
    MAILWAY_STALWART_DATA_VOLUME "$MIG_DATOS" MAILWAY_MOTOR_MIGRADO "$MAILWAY_MOTOR_MIGRADO"
  MOTOR=$MOTOR_016
  MIG_FASE=abierto
  MIG_HORA_APERTURA=$(date '+%H:%M')
  compose_q up -d mailway-mail || fallo "Compose no ha podido arrancar el motor 0.16."
  if ! { esperar_motor_016 mailway-mail 300 ready && esperar_sano mailway-mail 180; }; then
    fallo "El motor 0.16 definitivo no arranca. Revisa: docker logs mailway-mail"
  fi
  ok "Stalwart 0.16 en marcha con los puertos de correo ($MIG_HORA_APERTURA)."
  provisionar_motor "$PANEL_MOTOR" mailway-mail || fallo "El panel no confirma los ajustes de Mailway en el motor definitivo."
  compose_q up -d --remove-orphans || fallo "Compose no ha podido arrancar el webmail."
  compose_q --profile tls up -d certs-dumper || fallo "No se ha podido arrancar el extractor del certificado."
  esperar_sano mailway-webmail 180 || fallo "El webmail no vuelve a estar sano. Revisa: docker logs mailway-webmail"
  # La pasarela arranca con el «up» de arriba: hasta que su comprobación de
  # salud pasa, la comprobación final la daría por caída y volvería atrás.
  esperar_sano mailway-mail-gw 60 || fallo "La pasarela del motor no arranca. Revisa: docker logs mailway-mail-gw"
  titulo "Comprobación final (la de sudo mailway comprobar)"
  if [ "$MIG_CERT_015" = 0 ]; then TOLERAR_CERTIFICADO=1; fi
  INTERNET_SOLO_AVISOS=1
  comprobar_instalacion || fallo "La comprobación final no pasa (detalle arriba)."
  TOLERAR_CERTIFICADO=0
  INTERNET_SOLO_AVISOS=0
}

# Vuelta atrás automática (desde al_salir, ante cualquier fallo con la 0.15
# parada): fuera los motores temporales y el 0.16, deploy/.env como estaba,
# la 0.15 sobre su volumen de siempre, el webmail y el extractor como estaban
# y el panel fuera de mantenimiento. No se interrumpe con Ctrl+C. Devuelve 1
# si no lo consigue todo (lo explica).
volver_a_015() {
  local fallos=0 abierto=0
  proteger_vuelta_atras
  if [ "$MIG_FASE" = abierto ]; then abierto=1; fi
  MIG_FASE=""
  titulo "Vuelta atrás: Stalwart 0.15"
  docker rm -f "$CONTENEDOR_RECUPERACION" "$CONTENEDOR_PREVIO" >/dev/null 2>&1
  if [ -n "$MIG_ENV_ANTES" ] && [ -f "$MIG_ENV_ANTES" ]; then
    if cp -p "$MIG_ENV_ANTES" "$ENV_FILE.vuelta" && mv "$ENV_FILE.vuelta" "$ENV_FILE"; then
      ok "deploy/.env como estaba antes de migrar."
    else
      aviso "No se ha podido devolver deploy/.env a como estaba: su copia está en $MIG_ENV_ANTES (cópiala a $ENV_FILE)."
      MIG_ENV_CONSERVAR=1
      fallos=$((fallos + 1))
    fi
  fi
  MOTOR=$MOTOR_015
  MAILWAY_STALWART_ETC_VOLUME=$(leer_env MAILWAY_STALWART_ETC_VOLUME)
  MAILWAY_STALWART_DATA_VOLUME=$(leer_env MAILWAY_STALWART_DATA_VOLUME)
  if [ "$abierto" = 1 ]; then docker stop -t 60 mailway-mail >/dev/null 2>&1; fi
  if compose_q up -d mailway-mail && esperar_sano mailway-mail 240 && [ "$(estado_contenedor mailway-mail)" = healthy ]; then
    ok "Stalwart 0.15 en marcha sobre su volumen de siempre ($(volumen_015))."
  else
    aviso "La 0.15 no vuelve a estar sana. Revisa: docker logs mailway-mail"
    fallos=$((fallos + 1))
  fi
  compose_q up -d --remove-orphans || fallos=$((fallos + 1))
  if [ "$MIG_EXTRACTOR" = 1 ]; then
    compose_q --profile tls up -d --force-recreate certs-dumper || fallos=$((fallos + 1))
  else
    # Antes de migrar no estaba (la 0.15 usaba su propio ACME): fuera.
    docker rm -f mailway-certs-dumper >/dev/null 2>&1
  fi
  if esperar_sano mailway-webmail 180; then ok "Webmail en marcha."; else aviso "El webmail aún no está sano. Revisa: docker logs mailway-webmail"; fi
  esperar_sano mailway-mail-gw 60 || aviso "La pasarela del motor aún no está sana. Revisa: docker logs mailway-mail-gw"
  desactivar_mantenimiento || fallos=$((fallos + 1))
  limpiar_trabajo_migracion
  printf '\n'
  if [ "$abierto" = 1 ]; then
    aviso "La 0.16 ha llegado a abrir los puertos a las $MIG_HORA_APERTURA: el correo que haya llegado desde entonces está en su volumen ($MIG_DATOS), no en la 0.15."
  fi
  info "Lo creado por este intento se conserva para revisarlo (volúmenes $MIG_ETC y $MIG_DATOS) y nunca se reutiliza."
  info "Para eliminarlo cuando ya no sea necesario: docker volume rm $MIG_ETC $MIG_DATOS"
  info "Registro completo: $MIG_REGISTRO"
  if [ "$fallos" = 0 ]; then
    aviso "La migración no se ha completado y el servidor ha vuelto a Stalwart 0.15, con sus datos de siempre (motivo arriba)."
    return 0
  fi
  aviso "La migración no se ha completado y la vuelta a la 0.15 tampoco del todo ($fallos incidencias arriba)."
  aviso "El volumen de la 0.15 está intacto. Completa la vuelta atrás manualmente: sudo bash deploy/instalar.sh --actualizar (con MAILWAY_MOTOR=$MOTOR_015 en deploy/.env) y sudo mailway comprobar."
  return 1
}

migrar_motor() {
  cargar_instalacion_motor
  case "$MOTOR" in
    "$MOTOR_015") ;;
    "$MOTOR_016")
      migrar_motor_1
      return 0
      ;;
    *) fallo "Este servidor ya usa Stalwart 1.x, la serie más reciente: no hay nada que migrar." ;;
  esac
  MIG_ORIGEN=$MOTOR_015
  tomar_cerrojo_motor
  preparar_registro_motor migracion-motor
  titulo "Cambio de motor: Stalwart 0.15 → 0.16"
  comprobaciones_migracion
  confirmar_migracion
  # Confirmada, una sesión SSH que se corta ya no la interrumpe: sigue (o
  # vuelve atrás) sola, con todo en el registro.
  trap '' HUP
  MIG_FASE=preparada
  titulo "Panel"
  activar_mantenimiento
  capturar_contrasenas
  volcar_y_convertir
  parar_015
  copiar_datos_015
  renovar_mantenimiento
  recuperacion_016
  renovar_mantenimiento
  previo_016
  renovar_mantenimiento
  definitivo_016
  MIG_FASE=""
  titulo "Tareas del panel tras migrar"
  if herramienta_motor "$PANEL_MOTOR" 3600 tras-migrar && [ "$(hm_campo '.ok')" = true ]; then
    ok "Credenciales internas renovadas: $(hm_campo '.credencialesInternas.renovadas // 0'); contraseñas de aplicación invalidadas: $(hm_campo '.contrasenasInvalidadas // 0'); titulares avisados: $(hm_campo '.avisados // 0')."
  else
    aviso "Las tareas del panel tras migrar no han terminado: el motor ya está migrado y funciona. Repítelas (son idempotentes): docker exec -u node $PANEL_MOTOR node server/dist/tools/motor.js tras-migrar"
  fi
  desactivar_mantenimiento || true
  limpiar_trabajo_migracion
  titulo "Migración terminada"
  ok "Stalwart 0.16 en marcha desde las $MIG_HORA_APERTURA (sin correo desde las $MIG_HORA_PARADA)."
  info "El volumen de la 0.15 ($(volumen_015)) sigue intacto: es la vuelta atrás (sudo mailway revertir-motor)."
  info "Cuando lleves unos días sin problemas, retíralo para liberar espacio: sudo mailway retirar-motor-anterior"
  info "Los titulares tienen que crear de nuevo sus contraseñas de aplicación (el panel les avisa)."
  if [ -z "$(leer_env MAILWAY_BULWARK)" ]; then
    info "Bulwark ya se puede activar: lo activa la próxima actualización, o ya con sudo mailway bulwark on"
  fi
  info "El paso siguiente, a Stalwart 1.x, es la misma orden (sudo mailway migrar-motor), mejor cuando la 0.16 lleve unos días sin problemas."
  info "Registro: $MIG_REGISTRO"
}

# --revertir-motor: de vuelta a la 0.15 tras una migración terminada. Los
# volúmenes de la 0.16 no se tocan (se puede volver a migrar después, a unos
# nuevos). Con el panel: mantenimiento mientras dura, sus ajustes y la
# comprobación de lo que conoce («provisionar», que también reaplica las
# suspensiones) y sus tareas de cambio de motor («tras-migrar»: renueva en la
# 0.15 las credenciales SMTP internas de las claves de API y los formularios
# creadas con la 0.16).
revertir_motor() {
  local vol panel_listo=0
  cargar_instalacion_motor
  if [ "$MOTOR" = "$MOTOR_1" ]; then
    revertir_motor_1
    return 0
  fi
  [ "$MOTOR" = "$MOTOR_016" ] || fallo "Este servidor usa Stalwart 0.15: no hay nada que revertir."
  [ -n "$MAILWAY_MOTOR_MIGRADO" ] ||
    fallo "Esta instalación no viene de una migración (empezó con Stalwart 0.16): no hay una 0.15 a la que volver."
  vol=$(volumen_015)
  docker volume inspect "$vol" >/dev/null 2>&1 ||
    fallo "Ya no existe el volumen de la 0.15 ($vol): se ha retirado y no se puede volver a ella."
  tomar_cerrojo_motor
  preparar_registro_motor revertir-motor
  titulo "Vuelta a Stalwart 0.15"
  aviso "El correo recibido desde la migración ($MAILWAY_MOTOR_MIGRADO) permanece en el volumen de la 0.16 ($(volumen_016_datos)): con la 0.15 no se verá."
  aviso "Lo que se haya creado o cambiado en el panel desde entonces (buzones, alias, contraseñas, cambios de dominio) no está en la 0.15; las contraseñas de aplicación de la 0.16 no valen allí y las anteriores vuelven a valer."
  if [ "$SIN_CONFIRMAR" = 0 ]; then
    [ "$INTERACTIVO" = 1 ] || fallo "Sin terminal no se puede confirmar: añade -y (sudo mailway revertir-motor -y)."
    confirmar "¿Volver a Stalwart 0.15?" n || fallo "Cancelado: no se ha cambiado nada."
  fi
  trap '' HUP
  if en_marcha "$PANEL_MOTOR" && panel_tiene_herramienta_motor "$PANEL_MOTOR"; then
    panel_listo=1
    if herramienta_motor "$PANEL_MOTOR" 120 mantenimiento on --minutos 60 && [ "$(hm_campo '.activo')" = true ]; then
      MIG_MANTENIMIENTO=1
    else
      aviso "El panel no ha pasado a modo mantenimiento: se sigue igualmente."
    fi
  else
    aviso "El panel ($PANEL_MOTOR) no está en marcha o no tiene la herramienta del motor: al terminar, repite con él en marcha «provisionar» y «tras-migrar» (docker exec -u node <panel> node server/dist/tools/motor.js …)."
  fi
  if en_marcha mailway-webmail; then docker stop -t 30 mailway-webmail >/dev/null; fi
  if en_marcha mailway-certs-dumper; then docker stop -t 30 mailway-certs-dumper >/dev/null; fi
  docker stop -t 120 mailway-mail >/dev/null 2>&1 || true
  fijar_en_env MAILWAY_MOTOR "$MOTOR_015"
  MOTOR=$MOTOR_015
  if ! { compose_q up -d mailway-mail && esperar_sano mailway-mail 240 && [ "$(estado_contenedor mailway-mail)" = healthy ]; }; then
    fallo "La 0.15 no arranca. Revisa: docker logs mailway-mail. Para seguir con la 0.16 (sus volúmenes no se han tocado): MAILWAY_MOTOR=$MOTOR_016 en $ENV_FILE y sudo mailway update -y --reaplicar."
  fi
  fijar_en_env MAILWAY_MOTOR_MIGRADO ""
  MAILWAY_MOTOR_MIGRADO=""
  ok "Stalwart 0.15 en marcha sobre su volumen ($vol)."
  # Bulwark necesita la 0.16 o la 1.x: queda desactivado, con sus volúmenes y
  # secretos. El panel lo deja de ofrecer solo (el motor ya no es la 0.16); en la
  # instalación autónoma, el «up» de abajo lo recrea sin sus variables.
  if [ "$(leer_env MAILWAY_BULWARK)" = 1 ] || docker inspect --type container mailway-bulwark >/dev/null 2>&1; then
    fijar_en_env MAILWAY_BULWARK 0 MAILWAY_BULWARK_URL "" MAILWAY_BULWARK_BACKEND_URL ""
    retirar_bulwark
    aviso "Bulwark necesita Stalwart 0.16 o 1.x: queda desactivado (sus volúmenes y sus secretos se conservan). Tras migrar de nuevo, sudo mailway bulwark on."
  fi
  compose_q up -d --remove-orphans || aviso "Compose no ha podido arrancar el webmail."
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 0 ]; then
    :
  elif [ "$CON_SKYWAY" = 1 ] && [ -z "$TRAEFIK_ACME_VOLUME" ]; then
    :
  else
    # Si la 0.15 usa su propio ACME, el extractor no hace nada.
    arrancar_extractor || aviso "No se ha podido arrancar el extractor del certificado."
  fi
  esperar_sano mailway-webmail 180 || aviso "El webmail aún no está sano. Revisa: docker logs mailway-webmail"
  esperar_sano mailway-mail-gw 60 || aviso "La pasarela del motor aún no está sana. Revisa: docker logs mailway-mail-gw"
  if [ "$panel_listo" = 1 ]; then
    titulo "Panel"
    if herramienta_motor "$PANEL_MOTOR" 900 provisionar && [ "$(hm_campo '.ok')" = true ]; then
      ok "El panel ha aplicado sus ajustes y confirma que la 0.15 tiene todo lo que él conoce."
    else
      explicar_provisionar
      aviso "Lo creado en el panel después de migrar no está en la 0.15: hay que darlo de alta de nuevo."
    fi
    if herramienta_motor "$PANEL_MOTOR" 3600 tras-migrar && [ "$(hm_campo '.ok')" = true ]; then
      ok "Credenciales internas renovadas en la 0.15: $(hm_campo '.credencialesInternas.renovadas // 0'); contraseñas de aplicación de la 0.16 invalidadas: $(hm_campo '.contrasenasInvalidadas // 0'); de la 0.15 que vuelven a valer: $(hm_campo '.contrasenasRecuperadas // 0')."
    else
      aviso "Las tareas del panel tras volver no han terminado. Repítelas (son idempotentes): docker exec -u node $PANEL_MOTOR node server/dist/tools/motor.js tras-migrar"
    fi
  fi
  desactivar_mantenimiento || true
  titulo "Comprobación"
  comprobar_instalacion || aviso "La comprobación tiene incidencias (arriba)."
  info "Los volúmenes de la 0.16 se conservan ($(volumen_016_etc), $(volumen_016_datos)). Para volver a la 0.16, migra de nuevo: sudo mailway migrar-motor"
  info "Registro: $MIG_REGISTRO"
}

# --retirar-motor-anterior: borra los volúmenes del motor anterior, que la
# migración conserva como vuelta atrás: con la 1.x, los de la 0.16 y el estado
# de stalwart-migrate (retirar_016_anterior); con la 0.16, o con la 1.x una
# vez retirados esos, el de la 0.15. Exige escribir el nombre del de los
# datos (o, sin terminal, -y y MAILWAY_RETIRAR_VOLUMEN con ese nombre).
retirar_motor_anterior() {
  local vol usado tamano respuesta="" restos
  cargar_instalacion_motor
  [ "$MOTOR" != "$MOTOR_015" ] || fallo "Este servidor sigue con Stalwart 0.15: su volumen es el que usa el motor."
  if [ "$MOTOR" = "$MOTOR_1" ] && quedan_volumenes_016; then
    retirar_016_anterior
    listar_restos_migraciones
    return 0
  fi
  if [ "$MOTOR" = "$MOTOR_1" ] && retirada_016_a_medias; then
    tomar_cerrojo_motor
    titulo "Retirar Stalwart 0.16: lo que quedó incompleto"
    info "Ya no queda ningún volumen de la 0.16, pero deploy/.env aún los nombra: una retirada anterior no terminó. Se termina."
    terminar_retirada_016
    listar_restos_migraciones
    return 0
  fi
  vol=$(volumen_015)
  if ! docker volume inspect "$vol" >/dev/null 2>&1; then
    info "No queda ningún volumen de la 0.15 ($vol)."
  else
    usado=$(docker ps -a --filter "volume=$vol" --format '{{.Names}}') ||
      fallo "No se puede preguntar a Docker qué contenedores usan $vol: no se borra."
    [ -z "$usado" ] || fallo "El volumen $vol lo usa el contenedor $(printf '%s' "$usado" | tr '\n' ' '): no se borra."
    tamano=$(docker run --rm --network none -v "$vol:/v:ro" "$IMAGEN_PYTHON" du -sh /v 2>/dev/null | cut -f1 || true)
    titulo "Retirar el volumen de Stalwart 0.15"
    info "Volumen: $vol (${tamano:-tamaño desconocido}). Migración a la 0.16: ${MAILWAY_MOTOR_MIGRADO:-sin fecha registrada}."
    info "Sin él ya no se puede volver a la 0.15. Si quieres guardar antes una copia:"
    info "  docker run --rm -v $vol:/origen:ro -v /root/copias:/destino alpine tar czf /destino/mailway-0.15-\$(date +%F).tar.gz -C /origen ."
    if [ "$SIN_CONFIRMAR" = 1 ]; then
      [ "${MAILWAY_RETIRAR_VOLUMEN:-}" = "$vol" ] ||
        fallo "Con -y hay que indicar también el volumen: MAILWAY_RETIRAR_VOLUMEN=$vol"
    else
      [ "$INTERACTIVO" = 1 ] || fallo "Sin terminal no se puede confirmar: añade -y y MAILWAY_RETIRAR_VOLUMEN=$vol."
      read -r -p "   Escribe el nombre del volumen para borrarlo ($vol): " respuesta || true
      [ "$respuesta" = "$vol" ] || fallo "No coincide: no se ha borrado nada."
    fi
    docker volume rm "$vol" >/dev/null || fallo "Docker no ha podido borrar $vol."
    fijar_en_env MAILWAY_MAIL_VOLUME ""
    ok "Volumen de Stalwart 0.15 retirado ($vol)."
  fi
  listar_restos_migraciones
}

# Intentos de migración que volvieron atrás (y, tras --revertir-motor, lo de
# la serie que se dejó): se dicen, no se borran. Los que usa la instalación
# no cuentan.
listar_restos_migraciones() {
  local restos
  restos=$(docker volume ls -q |
    grep -E '^mailway-stalwart1?-(etc|data)-[0-9]{8}-[0-9]{6}$|^mailway-stalwart-(migrate|rollback)-[0-9]{8}-[0-9]{6}$' |
    grep -vx -e "$(volumen_016_etc)" -e "$(volumen_016_datos)" -e "$(volumen_1_etc)" -e "$(volumen_1_datos)" \
      -e "${MAILWAY_MIGRACION_ESTADO_VOLUME:-ninguno}" | paste -sd ' ' - || true)
  if [ -n "$restos" ]; then
    info "Quedan volúmenes de intentos de migración que volvieron atrás o de un motor que se dejó: $restos"
    info "  Cuando ya no hagan falta: docker volume rm $restos"
  fi
}

# ------------------------------------------- de Stalwart 0.16 a la 1.x --
#
# La 1.x guarda los datos de otra forma: los pasa stalwart-migrate, la
# herramienta oficial (imagen fijada en deploy/motor/stalwart-1/compose.yml,
# perfil «herramientas»), de los volúmenes de la 0.16, que solo lee, a unos
# nuevos con fecha. En dos pasadas: la larga con la 0.16 en marcha y la
# definitiva con ella parada, que solo copia lo que ha cambiado y verifica cada
# cuenta. Los volúmenes de la 0.16 quedan intactos: son la vuelta atrás
# automática si algo falla antes de terminar. Después, --revertir-motor usa el
# estado de stalwart-migrate (su volumen, MAILWAY_MIGRACION_ESTADO_VOLUME) para
# devolver a la 0.16, en unos volúmenes nuevos, lo que tenga entonces la 1.x.
# Las contraseñas, las contraseñas de aplicación y las claves de API siguen
# valiendo (stalwart-migrate copia las credenciales), y la API de gestión es
# la misma: el panel no tiene nada que renovar.

# Respuestas de Mailway a las preguntas de «stalwart-migrate prepare»
# (answers.toml en su estado), para que no pregunte nada:
# - todas las categorías de datos, también la cola de salida;
# - la IP del cliente, de X-Forwarded-For con un salto: delante del motor solo
#   está la pasarela o Traefik, como con useXForwarded en la 0.16 (la 1.x
#   cuenta los saltos desde la derecha y el cliente ya no elige su IP);
# - los permisos nuevos de la 1.x, para los roles que tenían los equivalentes
#   (como en una instalación nueva);
# - los valores por defecto que cambian, los que recomienda Stalwart;
# - el registro de clientes OAuth de la 1.x: Mailway no usa OAuth con el
#   motor (Bulwark tampoco: OAUTH_ENABLED=false).
respuestas_migracion_1() {
  cat <<'TOML'
version = 1

[global.categories]
include = ["settings", "principals", "mail", "calendars", "contacts", "files", "sieve", "identities", "push_subscriptions", "spam_samples", "reports", "archive", "spam_model", "queue", "tasks", "telemetry"]

[global.new_permissions]
action = "grant"

[global.changed_defaults]
policy = "recommended"

[instance.http_forwarded."x:Http"]
source = "xForwardedFor"
hops = 1

[instance.oauth_registration."x:OidcProvider"]
action = "accept"
TOML
}

# Montajes de stalwart-migrate en la ida: los volúmenes de la 0.16 en solo
# lectura, los nuevos de la 1.x y su estado.
montajes_ida_1() {
  MONTAJES_MIGRAR=(
    -v "$(volumen_016_etc):/etc/stalwart:ro" -v "$(volumen_016_datos):/var/lib/stalwart:ro"
    -v "$MIG_ETC:/etc/stalwart-v1:ro" -v "$MIG_DATOS:/var/lib/stalwart-v1"
    -v "$MIG_ESTADO:/var/lib/stalwart-migrate"
  )
}

# Tapa lo que parezca un secreto en las líneas de stalwart-migrate que se
# muestran (y pasan al registro de la orden): el valor de una clave cuyo nombre
# habla de contraseñas, tokens, claves o credenciales, y cualquier clave
# privada PEM. stalwart-migrate ya tapa los secretos de sus informes; esto es
# por si un error repite un ajuste (un relé con su contraseña, por ejemplo).
# Su salida completa se queda en la carpeta de trabajo (700).
tapar_secretos() {
  sed -E \
    -e 's/((secret|password|passwd|token|credential|api[_-]?key|private[_-]?key|auth[a-z_]*)[a-z_]*[]"]?[[:space:]]*[:=][[:space:]]*)("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:],;)}]+)/\1•••/Ig' \
    -e 's/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/••• (clave privada)/'
}

# stalwart-migrate en un contenedor efímero sin red ni capacidades, con los
# montajes de MONTAJES_MIGRAR (corre con el usuario 2000, el del motor, dueño
# de los volúmenes). No necesita la contraseña del motor: lee y escribe los
# almacenes directamente. Su salida va a la carpeta de trabajo; se muestran
# sus líneas de resumen y, si falla, las últimas (sin secretos).
#   herramienta_migrar <nombre del registro> <orden> [opciones]
herramienta_migrar() {
  local nombre=$1 codigo=0 linea registro
  shift
  registro="$MIG_DIR/stalwart-migrate-$nombre.log"
  docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
    "${MONTAJES_MIGRAR[@]}" "$IMAGEN_MIGRAR" --log-format text "$@" >"$registro" 2>&1 || codigo=$?
  while IFS= read -r linea; do
    info "  $linea"
  done < <(grep -E '^(run [0-9]+:|verify:|rollback[^ ]*:|Summary:|Every question)' "$registro" | tapar_secretos | cut -c1-240 || true)
  if [ "$codigo" != 0 ]; then
    aviso "stalwart-migrate ha terminado con el código $codigo. Sus últimas líneas:"
    while IFS= read -r linea; do
      info "  $linea"
    done < <(grep -v -e hickory -e '^[[:space:]]*$' "$registro" | tail -n 25 | tapar_secretos | cut -c1-300 || true)
    info "Su salida completa: $registro"
  fi
  return "$codigo"
}

comprobaciones_migracion_1() {
  titulo "Comprobaciones previas (no cambian nada)"
  if [ -n "${MAILWAY_TLS_CA_FILE:-}" ]; then CA_PRUEBAS=(--ca /prueba/ca.pem); fi
  local actual version cola datos libre necesario linea imagen vol bloqueo serie error
  local maximo=${MAILWAY_MIGRACION_COLA_MAX:-50}
  tiene timeout || fallo "Falta timeout en el servidor."
  case "$maximo" in '' | *[!0-9]*) fallo "MAILWAY_MIGRACION_COLA_MAX debe ser un número de mensajes." ;; esac

  # La 0.16 en marcha, sana y en la versión que lee stalwart-migrate.
  actual=$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail 2>/dev/null || true)
  [ "$(serie_de_imagen "$actual")" = "$MOTOR_016" ] ||
    fallo "El contenedor mailway-mail no ejecuta Stalwart 0.16: no hay nada que migrar (o la migración está incompleta; revisa sudo mailway comprobar)."
  version=${actual%@*}
  version=${version##*:}
  if [ "$version" != "$MIGRAR_1_DESDE" ]; then
    if [ "${IMAGEN_016##*:}" = "$MIGRAR_1_DESDE" ]; then
      fallo "La 0.16 en marcha es la $version y stalwart-migrate ${IMAGEN_MIGRAR##*:} solo migra la $MIGRAR_1_DESDE, la que fija deploy/motor/stalwart-0.16/compose.yml: actualízala (sudo mailway update -y --reaplicar) y vuelve a intentarlo. No se ha cambiado nada."
    fi
    fallo "La 0.16 en marcha es la $version y stalwart-migrate ${IMAGEN_MIGRAR##*:} solo migra la $MIGRAR_1_DESDE: esta versión de Mailway aún no sabe pasarla a la 1.x. Actualiza Mailway (sudo mailway update -y) y vuelve a intentarlo. No se ha cambiado nada."
  fi
  motor_sano_tras_arrancar ||
    fallo "El motor 0.16 no está en marcha y sano: corrígelo antes de migrar (sudo mailway comprobar)."
  # UNA sola petición autenticada (cada contraseña incorrecta cuenta para el
  # bloqueo automático), la de la cola de salida, que hace falta igualmente.
  docker image inspect "$IMAGEN_CURL" >/dev/null 2>&1 || docker pull -q "$IMAGEN_CURL" >/dev/null ||
    fallo "No se ha podido descargar la imagen $IMAGEN_CURL."
  jmap_motor "$(jmap_cuerpo '[["x:QueuedMessage/query",{"calculateTotal":true,"limit":1},"q"]]')"
  case "$RESP_CODE" in
    401 | 403) fallo "El motor 0.16 rechaza la contraseña de $ENV_FILE (STALWART_ADMIN_PASSWORD). No se reintenta: cada intento cuenta para su bloqueo automático." ;;
  esac
  error=$(jmap_error)
  cola=$(campo_json '.methodResponses[0][1].total // empty')
  RESP_BODY=""
  case "$error$cola" in
    '' | *[!0-9]*) fallo "La gestión del motor 0.16 no responde como se esperaba por la red interna (${error:-sin el total de la cola}). Revisa: docker logs mailway-mail" ;;
  esac
  ok "Stalwart 0.16 ($version) en marcha y sano; la contraseña de $ENV_FILE es la vigente."
  if [ "$cola" -gt "$maximo" ]; then
    fallo "Hay $cola mensajes en la cola de salida: suele ser un problema de entrega que conviene resolver antes (Resumen → Tu servicio en el panel). Pasan a la 1.x, pero para migrar igualmente: MAILWAY_MIGRACION_COLA_MAX=$cola."
  elif [ "$cola" -gt 0 ]; then
    info "Hay $cola mensajes en la cola de salida: pasan a la 1.x, que los sigue reintentando."
  else
    ok "Cola de salida vacía."
  fi

  # El panel y su herramienta del motor, en una versión que distingue la 0.16
  # de la 1.x (las dos tienen la misma API, jmap016).
  en_marcha "$PANEL_MOTOR" || fallo "El panel ($PANEL_MOTOR) no está en marcha: la migración lo necesita (mantenimiento y ajustes de la 1.x)."
  panel_tiene_herramienta_motor "$PANEL_MOTOR" ||
    fallo "El panel desplegado ($PANEL_MOTOR) no tiene la herramienta del motor (server/dist/tools/motor.js): despliega antes la versión actual de Mailway (sudo mailway update -y)."
  herramienta_motor "$PANEL_MOTOR" 120 estado || fallo "La herramienta del motor del panel ha fallado: $(hm_campo '.error // "sin detalle"')."
  [ "$(hm_campo '.ok')" = true ] || fallo "La herramienta del motor del panel ha respondido algo inesperado."
  [ "$(hm_campo '.api // empty')" = jmap016 ] ||
    fallo "El panel no ve un Stalwart 0.16 en el motor (ve «$(hm_campo '.api // "nada"')»): no se puede migrar así."
  # Sin el campo, un panel anterior a la 1.x; con él vacío (null), el panel no
  # ha podido preguntar al motor en este momento.
  serie=$(hm_campo 'if has("serie") then (.serie // "?") else "" end')
  case "$serie" in
    0.16) ;;
    '') fallo "El panel desplegado ($PANEL_MOTOR) no distingue Stalwart 0.16 de la 1.x: despliega antes la versión actual de Mailway (sudo mailway update -y)." ;;
    '?') fallo "El panel no ha podido averiguar la serie del motor: revisa docker logs mailway-mail y vuelve a intentarlo. No se ha cambiado nada." ;;
    *) fallo "El panel ve en el motor la serie «$serie», no la 0.16: no se puede migrar así." ;;
  esac
  ok "Buzones en el panel: $(hm_campo '.buzones.total // "?"')."
  # Como de la 0.15 a la 0.16: con un cambio de dominio a medias (o buzones
  # con el usuario del dominio anterior) el panel no sabría con qué usuario
  # queda cada buzón. Lo explica el panel.
  bloqueo=$(hm_campo '.bloqueo // empty')
  [ -z "$bloqueo" ] || fallo "$bloqueo No se ha cambiado nada."
  if [ "$(hm_campo '.mantenimiento.activo')" = true ]; then
    aviso "El panel ya estaba en mantenimiento (posiblemente por una migración interrumpida): se renueva y se retira al terminar."
  fi
  comprobar_previas_ajenas_al_motor ||
    fallo "Antes de migrar, corrige lo indicado arriba: la comprobación final lo exige y no depende del motor, así que la migración pararía el correo para acabar volviendo a la 0.16. No se ha cambiado nada (sudo mailway comprobar lo revisa)."

  # Certificado: con la 1.x, como con la 0.16, sale del Traefik (con el extractor).
  if [ "$CON_SKYWAY" = 1 ] && { [ -z "$TRAEFIK_ACME_VOLUME" ] || ! docker volume inspect "$TRAEFIK_ACME_VOLUME" >/dev/null 2>&1; }; then
    fallo "Con Stalwart 1.x el certificado de IMAP y SMTP sale del Traefik de Skyway y no se encuentra su volumen (TRAEFIK_ACME_VOLUME en $ENV_FILE). Corrígelo con sudo mailway update -y --reaplicar y vuelve a intentarlo."
  fi
  if [ "$CON_SKYWAY" = 0 ] && [ "$USAR_PROXY_PROPIO" = 0 ]; then
    fallo "Con Stalwart 1.x el certificado de IMAP y SMTP sale del Traefik propio (perfil proxy), y esta instalación no lo tiene: la 1.x serviría un certificado autofirmado. Sección 7 de docs/DESPLIEGUE-SKYWAY.md."
  fi
  if en_marcha mailway-certs-dumper; then MIG_EXTRACTOR=1; fi

  # Espacio: una copia de los datos de la 0.16 y margen.
  for imagen in "$IMAGEN_PYTHON" "$IMAGEN_1" "$IMAGEN_MIGRAR"; do
    docker image inspect "$imagen" >/dev/null 2>&1 || docker pull -q "$imagen" >/dev/null ||
      fallo "No se ha podido descargar la imagen $imagen."
  done
  ok "Imágenes descargadas: $IMAGEN_1, $IMAGEN_MIGRAR y $IMAGEN_PYTHON."
  linea=$(docker run --rm --network none -v "$(volumen_016_datos):/v:ro" "$IMAGEN_PYTHON" \
    sh -c 'du -sk /v | cut -f1; df -Pk /v | awk "NR == 2 {print \$4}"' 2>/dev/null | tr '\n' ' ' || true)
  read -r datos libre <<<"$linea"
  case "$datos$libre" in '' | *[!0-9]*) fallo "No se ha podido medir el volumen de datos de la 0.16 ($(volumen_016_datos))." ;; esac
  necesario=$((datos * 12 / 10 + 1048576))
  if [ "$libre" -lt "$necesario" ]; then
    fallo "No hay espacio suficiente: los datos de la 0.16 ocupan $((datos / 1024)) MiB y la copia necesita unos $((necesario / 1024)) MiB libres; hay $((libre / 1024)) MiB."
  fi
  ok "Espacio: datos de $((datos / 1024)) MiB y $((libre / 1024)) MiB libres."

  # Volúmenes nuevos de la 1.x y del estado de stalwart-migrate (con fecha:
  # nunca se reutiliza uno anterior) y el compose de la 1.x con ellos.
  MIG_ETC="mailway-stalwart1-etc-$MIG_SELLO"
  MIG_DATOS="mailway-stalwart1-data-$MIG_SELLO"
  MIG_ESTADO="mailway-stalwart-migrate-$MIG_SELLO"
  for vol in "$MIG_ETC" "$MIG_DATOS" "$MIG_ESTADO"; do
    if docker volume inspect "$vol" >/dev/null 2>&1; then
      fallo "Ya existe el volumen $vol: espera un segundo y vuelve a intentarlo."
    fi
  done
  MOTOR=$MOTOR_1 MAILWAY_STALWART1_ETC_VOLUME=$MIG_ETC MAILWAY_STALWART1_DATA_VOLUME=$MIG_DATOS compose config -q ||
    fallo "El compose con Stalwart 1.x no es válido (arriba el motivo): no se ha cambiado nada."

  # El certificado que sirve ahora la 0.16: si es válido, la 1.x tendrá que
  # servir uno igual de válido antes de abrir los puertos.
  if ayudante tls --host mailway-mail --nombre "$MAIL_HOSTNAME" ${CA_PRUEBAS[@]+"${CA_PRUEBAS[@]}"}; then
    MIG_CERT_016=1
    ok "La 0.16 sirve un certificado válido para $MAIL_HOSTNAME en 993, 465 y 587: la 1.x tendrá que servirlo igual."
  else
    aviso "La 0.16 no sirve ahora un certificado válido para $MAIL_HOSTNAME en 993, 465 y 587 ($(hm_campo '[.puertos // {} | to_entries[] | select(.value.ok | not) | "\(.key): \(.value.error)"] | join("; ")')): no se le exigirá a la 1.x."
  fi
}

confirmar_migracion_1() {
  local web="el webmail"
  if bulwark_activo; then web="el webmail, Bulwark"; fi
  titulo "Qué va a pasar"
  info "1. El panel pasa a modo mantenimiento."
  info "2. stalwart-migrate, la herramienta oficial de Stalwart, revisa los ajustes de la 0.16 con las respuestas"
  info "   de Mailway y copia los datos a unos volúmenes nuevos de la 1.x (la 0.16 sigue en marcha)."
  info "3. Ventana sin correo (unos minutos): se paran $web y la 0.16; stalwart-migrate copia lo que ha cambiado"
  info "   desde la primera pasada y verifica cada cuenta. Los volúmenes de la 0.16 ($(volumen_016_etc), $(volumen_016_datos))"
  info "   no se tocan: son la vuelta atrás. El correo que llegue mientras tanto no se pierde: los servidores remitentes lo reintentan."
  info "4. La 1.x arranca primero sin puertos públicos; se aplican los ajustes de Mailway y el certificado y se comprueba"
  info "   todo. Solo entonces se abren los puertos y se repite la comprobación."
  info "5. Si algo falla antes de terminar, vuelve automáticamente a la 0.16."
  info "Después: las contraseñas, las contraseñas de aplicación y las claves de API siguen valiendo. Hasta que se retire"
  info "la 0.16 (sudo mailway retirar-motor-anterior) se puede volver a ella, con lo recibido entretanto: sudo mailway revertir-motor."
  if [ "$SIN_CONFIRMAR" = 1 ]; then return 0; fi
  [ "$INTERACTIVO" = 1 ] || fallo "Sin terminal no se puede confirmar: añade -y (sudo mailway migrar-motor -y)."
  confirmar "¿Migrar ahora a Stalwart 1.x?" n || fallo "Migración cancelada: no se ha cambiado nada."
}

# Lo que tiene la 0.16 (para exigirlo después en la 1.x), los volúmenes nuevos
# con config.json y las respuestas, «prepare» y la primera pasada de la copia,
# todo con la 0.16 en marcha.
preparar_copia_1() {
  local par
  titulo "Primera copia (la 0.16 sigue en marcha)"
  ayudante resumir --url http://mailway-mail:8080 ||
    fallo "No se ha podido anotar lo que tiene la 0.16: $(hm_campo '.error // "sin detalle"'). No se ha cambiado nada del motor."
  ok "En la 0.16: dominios: $(hm_campo '.dominios'); buzones: $(hm_campo '.buzones'); alias: $(hm_campo '.alias'); firmas DKIM: $(hm_campo '.dkim'). La 1.x tendrá que tenerlo todo."
  # Los de la 1.x, con las etiquetas de Compose del proyecto y del volumen que
  # sustituyen: así Compose los usa como suyos, sin avisar de que ya existían.
  for par in "mailway-stalwart1-etc $MIG_ETC" "mailway-stalwart1-data $MIG_DATOS"; do
    docker volume create --label com.docker.compose.project=mailway \
      --label "com.docker.compose.volume=${par% *}" "${par#* }" >/dev/null ||
      fallo "No se ha podido crear el volumen ${par#* }."
  done
  docker volume create --label mailway.migracion=estado "$MIG_ESTADO" >/dev/null ||
    fallo "No se ha podido crear el volumen $MIG_ESTADO."
  # config.json de la 1.x: RocksDB en /var/lib/stalwart, como una instalación
  # nueva (stalwart-migrate la ve en /var/lib/stalwart-v1 con --target-path-map).
  # Con la barra final: distinta de la de cualquier 0.16 (ver devolver_a_016).
  respuestas_migracion_1 | docker run --rm -i --network none \
    -v "$MIG_ETC:/etc-1" -v "$MIG_DATOS:/datos-1" -v "$MIG_ESTADO:/estado" "$IMAGEN_PYTHON" sh -euc '
      cat >/estado/answers.toml
      printf "%s\n" "{\"@type\":\"RocksDb\",\"path\":\"/var/lib/stalwart/\"}" >/etc-1/config.json
      chown 2000:2000 /etc-1 /etc-1/config.json /datos-1 /estado /estado/answers.toml
      chmod 0640 /etc-1/config.json
      chmod 0600 /estado/answers.toml' ||
    fallo "No se han podido preparar los volúmenes nuevos de la 1.x."
  montajes_ida_1
  herramienta_migrar prepare prepare --non-interactive --source /etc/stalwart/config.json --state /var/lib/stalwart-migrate ||
    fallo "stalwart-migrate no acepta las respuestas de Mailway para los ajustes de esta 0.16 (detalle arriba; su informe, prepare-report.txt, está en el volumen $MIG_ESTADO). No se ha cambiado nada del motor."
  ok "stalwart-migrate ha revisado los ajustes de la 0.16 y tiene todas las respuestas."
  info "Primera pasada de la copia, con la 0.16 en marcha (la más larga)…"
  herramienta_migrar run run --source /etc/stalwart/config.json --target /etc/stalwart-v1/config.json \
    --target-path-map /var/lib/stalwart=/var/lib/stalwart-v1 --state /var/lib/stalwart-migrate --progress-interval 0 ||
    fallo "La primera pasada de stalwart-migrate ha fallado (detalle arriba). No se ha cambiado nada del motor."
  ok "Primera pasada hecha: la definitiva, con la 0.16 parada, solo copia lo que cambie desde ahora."
}

parar_016() {
  local c parados=""
  titulo "Ventana sin correo: parada de la 0.16"
  # Desde aquí, cualquier fallo vuelve a la 0.16 (al_salir).
  MIG_FASE=parado
  MIG_HORA_PARADA=$(date '+%H:%M')
  # Bulwark habla con el motor por JMAP y la pasarela del motor lo busca por
  # su nombre, que lleva el motor temporal: parados, ningún visitante llega a
  # él. Los recuperan el motor definitivo o la vuelta atrás.
  for c in mailway-webmail mailway-bulwark-gw mailway-bulwark mailway-certs-dumper mailway-mail-gw; do
    if en_marcha "$c"; then
      docker stop -t 30 "$c" >/dev/null
      parados+="$c, "
    fi
  done
  # Con tiempo: RocksDB debe quedar cerrada limpia antes de la copia final.
  docker stop -t 120 mailway-mail >/dev/null
  ok "Parados ($MIG_HORA_PARADA): ${parados}mailway-mail (la 0.16)."
}

copia_final_1() {
  titulo "Copia definitiva para la 1.x"
  info "stalwart-migrate vigila 30 segundos que la 0.16 no cambia, copia lo que ha cambiado desde la primera pasada y verifica cada cuenta…"
  montajes_ida_1
  herramienta_migrar final run --final --yes --source /etc/stalwart/config.json --target /etc/stalwart-v1/config.json \
    --target-path-map /var/lib/stalwart=/var/lib/stalwart-v1 --state /var/lib/stalwart-migrate --progress-interval 0 ||
    fallo "La copia definitiva de stalwart-migrate no ha terminado bien (detalle arriba)."
  grep -Eq '^verify: .*\(ok\)$' "$MIG_DIR/stalwart-migrate-final.log" ||
    fallo "stalwart-migrate no confirma la verificación de las cuentas (detalle en $MIG_DIR/stalwart-migrate-final.log)."
  ok "Copia definitiva hecha y verificada por stalwart-migrate."
}

# Primer arranque de la 1.x sin puertos publicados: el panel aplica los ajustes
# de Mailway (suspensiones incluidas), el extractor lleva el certificado y se
# comprueba que está todo lo de la 0.16 antes de abrir.
previo_1() {
  titulo "Primer arranque de la 1.x, aún sin puertos públicos"
  arrancar_motor_temporal "$CONTENEDOR_PREVIO_1" previo "$IMAGEN_1" || fallo "La 1.x no puede arrancar sin puertos públicos (arriba el motivo)."
  if ! esperar_motor_016 "$CONTENEDOR_PREVIO_1" 600 ready; then
    mostrar_registro_motor "$CONTENEDOR_PREVIO_1" 30
    fallo "La 1.x no arranca con los datos migrados (registro arriba)."
  fi
  ok "Stalwart 1.x en marcha con los datos migrados."
  titulo "Ajustes de Mailway en la 1.x"
  provisionar_motor "$PANEL_MOTOR" "$CONTENEDOR_PREVIO_1" ||
    fallo "El panel no ha dejado la 1.x con los ajustes de Mailway (detalle arriba)."

  titulo "Certificado de IMAP y SMTP en la 1.x"
  info "Llevando a la 1.x, con el extractor, el certificado de Traefik para $MAIL_HOSTNAME…"
  compose_q --profile tls up -d --no-deps --force-recreate certs-dumper ||
    fallo "No se ha podido arrancar el extractor del certificado."
  if esperar_extractor 240; then
    ok "El extractor confirma el certificado servido por la 1.x."
  elif [ "$MIG_CERT_016" = 1 ]; then
    fallo "El extractor no ha conseguido que la 1.x sirva el certificado. Estado: $(docker exec mailway-certs-dumper python /app/extractor.py estado 2>&1 | head -n 3 | tr '\n' ' ')"
  else
    aviso "El extractor aún no confirma el certificado (la 0.16 tampoco servía uno válido)."
  fi
  if ayudante tls --host mailway-mail --nombre "$MAIL_HOSTNAME" ${CA_PRUEBAS[@]+"${CA_PRUEBAS[@]}"}; then
    ok "La 1.x sirve en 993, 465 y 587 (STARTTLS) el mismo certificado válido para $MAIL_HOSTNAME."
  elif [ "$MIG_CERT_016" = 1 ]; then
    fallo "La 1.x no sirve un certificado válido para $MAIL_HOSTNAME en 993, 465 y 587: $(hm_campo '[.puertos // {} | to_entries[] | select(.value.ok | not) | "\(.key): \(.value.error)"] | join("; ")') $(hm_campo '.error // empty')"
  else
    aviso "La 1.x no sirve un certificado válido en 993, 465 y 587 (tampoco la 0.16): revísalo después con sudo mailway comprobar."
  fi

  titulo "Comprobación de los datos migrados"
  ayudante comprobar --url http://mailway-mail:8080 --nombre "$MAIL_HOSTNAME" --resumen resumen-016.json ||
    fallo "La 1.x no tiene todo lo de la 0.16: $(hm_campo '((.problemas // []) | join(" ")) + (.error // "")' | cut -c1-600)"
  ok "En la 1.x está todo lo de la 0.16 (dominios: $(hm_campo '.recuento.dominios'); buzones: $(hm_campo '.recuento.buzones'); alias: $(hm_campo '.recuento.alias'); firmas DKIM: $(hm_campo '.recuento.dkim')), con sus escuchas y el nombre del servidor."
  docker stop -t 60 "$CONTENEDOR_PREVIO_1" >/dev/null || true
  docker rm -f "$CONTENEDOR_PREVIO_1" >/dev/null 2>&1 || true
}

definitivo_1() {
  titulo "Stalwart 1.x con los puertos públicos"
  MIG_ENV_ANTES="$MIG_DIR/env-antes"
  cp -p "$ENV_FILE" "$MIG_ENV_ANTES"
  MAILWAY_STALWART1_ETC_VOLUME=$MIG_ETC
  MAILWAY_STALWART1_DATA_VOLUME=$MIG_DATOS
  MAILWAY_MOTOR_MIGRADO_1=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  MAILWAY_MIGRACION_ESTADO_VOLUME=$MIG_ESTADO
  # Hasta que se retire la 0.16, sin los permisos nuevos de los roles: la
  # vuelta atrás de stalwart-migrate no entiende los roles que los llevan
  # (ver deploy/motor/stalwart-1/compose.yml).
  MAILWAY_STALWART_PERMISOS_ROLES=false
  fijar_en_env MAILWAY_MOTOR "$MOTOR_1" MAILWAY_STALWART1_ETC_VOLUME "$MIG_ETC" \
    MAILWAY_STALWART1_DATA_VOLUME "$MIG_DATOS" MAILWAY_MOTOR_MIGRADO_1 "$MAILWAY_MOTOR_MIGRADO_1" \
    MAILWAY_MIGRACION_ESTADO_VOLUME "$MIG_ESTADO" MAILWAY_STALWART_PERMISOS_ROLES false
  MOTOR=$MOTOR_1
  MIG_FASE=abierto
  MIG_HORA_APERTURA=$(date '+%H:%M')
  compose_q up -d mailway-mail || fallo "Compose no ha podido arrancar el motor 1.x."
  if ! { esperar_motor_016 mailway-mail 300 ready && esperar_sano mailway-mail 180; }; then
    fallo "El motor 1.x definitivo no arranca. Revisa: docker logs mailway-mail"
  fi
  ok "Stalwart 1.x en marcha con los puertos de correo ($MIG_HORA_APERTURA)."
  provisionar_motor "$PANEL_MOTOR" mailway-mail || fallo "El panel no confirma los ajustes de Mailway en el motor definitivo."
  compose_q up -d --remove-orphans || fallo "Compose no ha podido arrancar el webmail."
  compose_q --profile tls up -d certs-dumper || fallo "No se ha podido arrancar el extractor del certificado."
  esperar_sano mailway-webmail 180 || fallo "El webmail no vuelve a estar sano. Revisa: docker logs mailway-webmail"
  # Las pasarelas arrancan con el «up» de arriba: hasta que su comprobación de
  # salud pasa, la comprobación final las daría por caídas y volvería atrás.
  esperar_sano mailway-mail-gw 60 || fallo "La pasarela del motor no arranca. Revisa: docker logs mailway-mail-gw"
  if bulwark_activo; then
    { esperar_sano mailway-bulwark 180 && esperar_sano mailway-bulwark-gw 60; } ||
      fallo "Bulwark no vuelve a estar sano. Revisa: docker logs mailway-bulwark"
  fi
  titulo "Comprobación final (la de sudo mailway comprobar)"
  if [ "$MIG_CERT_016" = 0 ]; then TOLERAR_CERTIFICADO=1; fi
  INTERNET_SOLO_AVISOS=1
  comprobar_instalacion || fallo "La comprobación final no pasa (detalle arriba)."
  TOLERAR_CERTIFICADO=0
  INTERNET_SOLO_AVISOS=0
}

# deploy/.env como estaba antes de la orden (su copia, MIG_ENV_ANTES), sin
# salir nunca: lo usan las vueltas atrás. Devuelve 1 si no puede (lo dice y
# conserva la copia).
#   restaurar_env_antes <migrar|revertir>
restaurar_env_antes() {
  [ -n "$MIG_ENV_ANTES" ] && [ -f "$MIG_ENV_ANTES" ] || return 0
  if cp -p "$MIG_ENV_ANTES" "$ENV_FILE.vuelta" && mv "$ENV_FILE.vuelta" "$ENV_FILE"; then
    ok "deploy/.env como estaba antes de $1."
    return 0
  fi
  aviso "No se ha podido devolver deploy/.env a como estaba: su copia está en $MIG_ENV_ANTES (cópiala a $ENV_FILE)."
  MIG_ENV_CONSERVAR=1
  return 1
}

# Volúmenes nuevos de la 0.16 a los que stalwart-migrate rollback devuelve lo
# que tiene la 1.x, con el sello de la orden: nunca se reutiliza uno.
VUELTA_ETC=""
VUELTA_DATOS=""
VUELTA_ESTADO=""
nombres_vuelta_016() {
  VUELTA_ETC="mailway-stalwart-etc-$MIG_SELLO"
  VUELTA_DATOS="mailway-stalwart-data-$MIG_SELLO"
  VUELTA_ESTADO="mailway-stalwart-rollback-$MIG_SELLO"
}

# stalwart-migrate rollback: copia lo que tiene la 1.x (también lo recibido
# desde la migración) a unos volúmenes nuevos de la 0.16 (VUELTA_ETC y
# VUELTA_DATOS, con su estado en VUELTA_ESTADO), con los ajustes de la 0.16 que
# guarda el estado de la ida. La 1.x tiene que estar parada; sus volúmenes y
# el estado de la ida solo se leen. No vuelven la cola de salida de la 1.x ni
# lo que solo existe en ella. No sale nunca (también lo usa la vuelta atrás
# automática): devuelve 1 si algo falla, después de decirlo.
#   devolver_a_016 <volumen etc de la 1.x> <volumen de datos de la 1.x> <estado de la ida>
devolver_a_016() {
  local etc_1=$1 datos_1=$2 estado_ida=$3 v
  nombres_vuelta_016
  for v in "$VUELTA_ETC" "$VUELTA_DATOS" "$VUELTA_ESTADO"; do
    if docker volume inspect "$v" >/dev/null 2>&1; then
      aviso "Ya existe el volumen $v: no se reutiliza."
      return 1
    fi
  done
  for v in "mailway-stalwart-etc $VUELTA_ETC" "mailway-stalwart-data $VUELTA_DATOS"; do
    if ! docker volume create --label com.docker.compose.project=mailway \
      --label "com.docker.compose.volume=${v% *}" "${v#* }" >/dev/null; then
      aviso "No se ha podido crear el volumen ${v#* }."
      return 1
    fi
  done
  if ! docker volume create --label mailway.migracion=estado "$VUELTA_ESTADO" >/dev/null; then
    aviso "No se ha podido crear el volumen $VUELTA_ESTADO."
    return 1
  fi
  # Destino nuevo y vacío, fuera de /var/lib/stalwart (donde la ida dejó la
  # 0.16, que el estado recuerda); config.json, después, con la ruta de siempre.
  if ! docker run --rm --network none -v "$VUELTA_ETC:/etc-016" -v "$VUELTA_DATOS:/datos-016" -v "$VUELTA_ESTADO:/estado" \
    "$IMAGEN_PYTHON" sh -euc '
      printf "%s\n" "{\"@type\":\"RocksDb\",\"path\":\"/var/lib/stalwart-rollback/\"}" >/etc-016/config-rollback.json
      chown 2000:2000 /etc-016 /etc-016/config-rollback.json /datos-016 /estado'; then
    aviso "No se han podido preparar los volúmenes nuevos de la 0.16."
    return 1
  fi
  MONTAJES_MIGRAR=(
    -v "$etc_1:/etc/stalwart-v1:ro" -v "$datos_1:/var/lib/stalwart-v1:ro"
    -v "$VUELTA_ETC:/etc/stalwart-rollback:ro" -v "$VUELTA_DATOS:/var/lib/stalwart-rollback"
    -v "$VUELTA_ESTADO:/var/lib/stalwart-migrate" -v "$estado_ida:/var/lib/stalwart-migrate-ida:ro"
  )
  info "stalwart-migrate vigila 30 segundos que la 1.x no cambia, copia sus datos y verifica las cuentas…"
  if ! herramienta_migrar rollback rollback --yes --source /etc/stalwart-v1/config.json --path-map /var/lib/stalwart=/var/lib/stalwart-v1 \
    --target /etc/stalwart-rollback/config-rollback.json --state /var/lib/stalwart-migrate \
    --forward-state /var/lib/stalwart-migrate-ida --progress-interval 0; then
    aviso "stalwart-migrate no ha podido devolver los datos a la 0.16 (detalle arriba)."
    return 1
  fi
  if ! grep -Eq '^verify: .*\(ok\)$' "$MIG_DIR/stalwart-migrate-rollback.log"; then
    aviso "stalwart-migrate no confirma la verificación de las cuentas devueltas (detalle en $MIG_DIR/stalwart-migrate-rollback.log)."
    return 1
  fi
  # Sin la barra final, como la de una 0.16 migrada desde la 0.15: nunca igual
  # que la de la 1.x (con ella). stalwart-migrate rollback se niega si la 1.x
  # tiene la misma definición del almacén que la 0.16 de la que se migró («the
  # rollback source is the v0.16 store the migration read from»): con la
  # misma, volver otra vez a la 0.16 tras migrar de nuevo ya no sería posible.
  if ! docker run --rm --network none -v "$VUELTA_ETC:/etc-016" "$IMAGEN_PYTHON" sh -euc '
      printf "%s\n" "{\"@type\":\"RocksDb\",\"path\":\"/var/lib/stalwart\"}" >/etc-016/config.json
      chown 2000:2000 /etc-016/config.json
      chmod 0640 /etc-016/config.json'; then
    aviso "No se ha podido escribir la configuración de la 0.16."
    return 1
  fi
  ok "Datos de la 1.x copiados a la 0.16 ($VUELTA_DATOS) y verificados por stalwart-migrate."
}

# Antes de abrirle los puertos: la 0.16 devuelta arranca sin puertos públicos
# (en la red interna, con la IP y el alias del motor) y el ayudante comprueba
# que tiene todo lo anotado en el resumen ($1, en la carpeta de trabajo), sus
# escuchas y el nombre del servidor. No sale nunca: devuelve 1 si no, después
# de decirlo.
#   comprobar_016_devuelta <resumen-016.json|resumen-1.json>
comprobar_016_devuelta() {
  local codigo=0
  titulo "La 0.16 devuelta, aún sin puertos públicos"
  arrancar_motor_temporal "$CONTENEDOR_PREVIO" previo "$IMAGEN_016" "$VUELTA_ETC" "$VUELTA_DATOS" || codigo=1
  if [ "$codigo" = 0 ] && ! esperar_motor_016 "$CONTENEDOR_PREVIO" 600 ready; then
    mostrar_registro_motor "$CONTENEDOR_PREVIO" 30
    aviso "La 0.16 no arranca con los datos devueltos (registro arriba)."
    codigo=1
  fi
  if [ "$codigo" = 0 ]; then
    if ayudante comprobar --url http://mailway-mail:8080 --nombre "$MAIL_HOSTNAME" --resumen "$1"; then
      ok "En la 0.16 devuelta está todo (dominios: $(hm_campo '.recuento.dominios'); buzones: $(hm_campo '.recuento.buzones'); alias: $(hm_campo '.recuento.alias'); firmas DKIM: $(hm_campo '.recuento.dkim')), con sus escuchas y el nombre del servidor."
    else
      aviso "A la 0.16 devuelta le falta algo: $(hm_campo '((.problemas // []) | join(" ")) + (.error // "")' | cut -c1-600)"
      codigo=1
    fi
  fi
  docker stop -t 60 "$CONTENEDOR_PREVIO" >/dev/null 2>&1 || true
  docker rm -f "$CONTENEDOR_PREVIO" >/dev/null 2>&1 || true
  return "$codigo"
}

# La 0.16 definitiva (Compose, con los puertos públicos) en marcha y sana.
arrancar_016_definitiva() {
  compose_q up -d mailway-mail && esperar_motor_016 mailway-mail 300 ready && esperar_sano mailway-mail 240 &&
    [ "$(estado_contenedor mailway-mail)" = healthy ]
}

# Vuelta atrás automática (desde al_salir, ante cualquier fallo con la 0.16
# parada): fuera el motor temporal y la 1.x, deploy/.env como estaba, la 0.16
# sobre sus volúmenes (stalwart-migrate solo los ha leído), lo demás como
# estaba y el panel con sus ajustes y fuera de mantenimiento. Si la 1.x ya
# había abierto los puertos, lo que haya recibido entretanto vuelve con
# stalwart-migrate rollback a unos volúmenes nuevos de la 0.16, comprobados
# antes de abrirlos; si no se puede, la 0.16 vuelve sobre los de antes y se
# dice dónde se queda ese correo. No la cortan Ctrl+C ni una salida rota.
# Devuelve 1 si no lo consigue todo (lo explica).
volver_a_016() {
  local fallos=0 abierto=0 devuelta=0 etc_antes datos_antes restos v
  proteger_vuelta_atras
  if [ "$MIG_FASE" = abierto ]; then abierto=1; fi
  MIG_FASE=""
  titulo "Vuelta atrás: Stalwart 0.16"
  docker rm -f "$CONTENEDOR_PREVIO_1" "$CONTENEDOR_PREVIO" >/dev/null 2>&1
  restaurar_env_antes migrar || fallos=$((fallos + 1))
  MOTOR=$MOTOR_016
  leer_env_motor
  etc_antes=$(volumen_016_etc)
  datos_antes=$(volumen_016_datos)
  if [ "$abierto" = 1 ]; then
    # Con tiempo: RocksDB cerrada limpia antes de que stalwart-migrate la lea.
    docker stop -t 120 mailway-mail >/dev/null 2>&1
    info "La 1.x ha abierto los puertos a las $MIG_HORA_APERTURA: lo que haya recibido desde entonces vuelve a la 0.16 con stalwart-migrate rollback, a unos volúmenes nuevos."
    if devolver_a_016 "$MIG_ETC" "$MIG_DATOS" "$MIG_ESTADO" && comprobar_016_devuelta resumen-016.json; then
      fijar_en_env MAILWAY_STALWART_ETC_VOLUME "$VUELTA_ETC" MAILWAY_STALWART_DATA_VOLUME "$VUELTA_DATOS"
      leer_env_motor
      devuelta=1
    else
      aviso "No se ha podido devolver a la 0.16 lo que tiene la 1.x: vuelve sobre sus volúmenes de antes de migrar."
    fi
  fi
  if arrancar_016_definitiva; then
    ok "Stalwart 0.16 en marcha sobre sus volúmenes ($(volumen_016_etc), $(volumen_016_datos))."
  elif [ "$devuelta" = 1 ]; then
    aviso "La 0.16 no arranca con los datos devueltos: vuelve sobre sus volúmenes de antes de migrar. Revisa: docker logs mailway-mail"
    devuelta=0
    docker stop -t 60 mailway-mail >/dev/null 2>&1
    restaurar_env_antes migrar || fallos=$((fallos + 1))
    leer_env_motor
    if arrancar_016_definitiva; then
      ok "Stalwart 0.16 en marcha sobre sus volúmenes de siempre ($etc_antes, $datos_antes)."
    else
      aviso "La 0.16 no vuelve a estar sana. Revisa: docker logs mailway-mail"
      fallos=$((fallos + 1))
    fi
  else
    aviso "La 0.16 no vuelve a estar sana. Revisa: docker logs mailway-mail"
    fallos=$((fallos + 1))
  fi
  compose_q up -d --remove-orphans || fallos=$((fallos + 1))
  if [ "$MIG_EXTRACTOR" = 1 ]; then
    compose_q --profile tls up -d --force-recreate certs-dumper || fallos=$((fallos + 1))
  else
    # Antes de migrar no estaba en marcha: como estaba.
    docker rm -f mailway-certs-dumper >/dev/null 2>&1
  fi
  if esperar_sano mailway-webmail 180; then ok "Webmail en marcha."; else aviso "El webmail aún no está sano. Revisa: docker logs mailway-webmail"; fi
  esperar_sano mailway-mail-gw 60 || aviso "La pasarela del motor aún no está sana. Revisa: docker logs mailway-mail-gw"
  if bulwark_activo; then
    esperar_sano mailway-bulwark-gw 120 || aviso "Bulwark aún no está sano. Revisa: docker logs mailway-bulwark"
  fi
  # El panel ha visto la 1.x (el motor temporal): que vuelva a ver la 0.16 y
  # confirme sus ajustes en ella. Es idempotente; si no puede, lo dice.
  if [ "$(estado_contenedor mailway-mail)" = healthy ] && en_marcha "$PANEL_MOTOR"; then
    provisionar_motor "$PANEL_MOTOR" mailway-mail ||
      aviso "Repite los ajustes de Mailway en la 0.16 cuando puedas: sudo mailway update -y --reaplicar"
  fi
  desactivar_mantenimiento || fallos=$((fallos + 1))
  limpiar_trabajo_migracion
  printf '\n'
  restos="$MIG_ETC $MIG_DATOS $MIG_ESTADO"
  if [ "$devuelta" = 1 ]; then
    ok "Lo que la 1.x recibió desde las $MIG_HORA_APERTURA está en la 0.16 ($VUELTA_DATOS)."
    info "Salvo su cola de salida, que no vuelve: lo que la 1.x no hubiera llegado a enviar permanece en su volumen ($MIG_DATOS)."
    info "Los volúmenes de la 0.16 de antes de migrar ($etc_antes, $datos_antes) ya no se usan: se conservan."
    info "  Cuando ya no hagan falta: docker volume rm $etc_antes $datos_antes"
    restos+=" $VUELTA_ESTADO"
  elif [ "$abierto" = 1 ]; then
    aviso "La 1.x ha llegado a abrir los puertos a las $MIG_HORA_APERTURA: el correo que haya llegado desde entonces está en su volumen ($MIG_DATOS), no en la 0.16."
    for v in "$VUELTA_ETC" "$VUELTA_DATOS" "$VUELTA_ESTADO"; do
      if [ -n "$v" ] && docker volume inspect "$v" >/dev/null 2>&1; then restos+=" $v"; fi
    done
  fi
  info "Lo creado por este intento se conserva para revisarlo (volúmenes $restos) y nunca se reutiliza."
  info "Para eliminarlo cuando ya no sea necesario: docker volume rm $restos"
  info "Registro completo: $MIG_REGISTRO"
  if [ "$fallos" = 0 ] && [ "$devuelta" = 1 ]; then
    aviso "La migración no se ha completado y el servidor ha vuelto a Stalwart 0.16, con lo que recibió la 1.x (motivo arriba)."
    return 0
  elif [ "$fallos" = 0 ]; then
    aviso "La migración no se ha completado y el servidor ha vuelto a Stalwart 0.16, con sus datos de siempre (motivo arriba)."
    return 0
  fi
  aviso "La migración no se ha completado y la vuelta a la 0.16 tampoco del todo ($fallos incidencias arriba)."
  aviso "Los volúmenes de la 0.16 están intactos. Completa la vuelta atrás manualmente: sudo bash deploy/instalar.sh --actualizar (con MAILWAY_MOTOR=$MOTOR_016 en deploy/.env) y sudo mailway comprobar."
  return 1
}

migrar_motor_1() {
  MIG_ORIGEN=$MOTOR_016
  tomar_cerrojo_motor
  preparar_registro_motor migracion-motor
  titulo "Cambio de motor: Stalwart 0.16 → 1.x"
  comprobaciones_migracion_1
  confirmar_migracion_1
  # Confirmada, una sesión SSH que se corta ya no la interrumpe: sigue (o
  # vuelve atrás) sola, con todo en el registro.
  trap '' HUP
  MIG_FASE=preparada
  titulo "Panel"
  activar_mantenimiento
  preparar_copia_1
  renovar_mantenimiento
  parar_016
  copia_final_1
  renovar_mantenimiento
  previo_1
  renovar_mantenimiento
  definitivo_1
  MIG_FASE=""
  # Con la misma API, el panel no tiene nada que renovar: solo se confirma
  # que ve la 1.x.
  if herramienta_motor "$PANEL_MOTOR" 600 tras-migrar && [ "$(hm_campo '.ok')" = true ] && [ "$(hm_campo '.serie // empty')" = 1 ]; then
    ok "El panel trabaja ya con Stalwart 1.x."
  else
    aviso "El panel no confirma que vea la 1.x: el motor ya está migrado y funciona. Repite (es idempotente): docker exec -u node $PANEL_MOTOR node server/dist/tools/motor.js tras-migrar"
  fi
  desactivar_mantenimiento || true
  limpiar_trabajo_migracion
  titulo "Migración terminada"
  ok "Stalwart 1.x en marcha desde las $MIG_HORA_APERTURA (sin correo desde las $MIG_HORA_PARADA)."
  info "Las contraseñas, las contraseñas de aplicación y las claves de API siguen valiendo."
  info "Los volúmenes de la 0.16 ($(volumen_016_etc), $(volumen_016_datos)) siguen intactos y el estado de stalwart-migrate ($MIG_ESTADO)"
  info "permite volver a ella con lo recibido desde ahora: sudo mailway revertir-motor"
  info "Mientras tanto, la 1.x no añade a sus roles los permisos de sus últimas versiones (la vuelta atrás no los entiende)."
  info "Cuando lleves unos días sin problemas, retira la 0.16 para liberar espacio (también añade esos permisos): sudo mailway retirar-motor-anterior"
  info "Registro: $MIG_REGISTRO"
}

# Mensajes en la cola de salida de la 1.x (en COLA_1), por su gestión. Sale
# con fallo si no se puede saber (con la 1.x ya en parte parada, al_salir lo
# vuelve a arrancar todo).
COLA_1=""
cola_salida_1() {
  local error
  jmap_motor "$(jmap_cuerpo '[["x:QueuedMessage/query",{"calculateTotal":true,"limit":1},"q"]]')"
  case "$RESP_CODE" in
    401 | 403) fallo "La 1.x rechaza la contraseña de $ENV_FILE (STALWART_ADMIN_PASSWORD). No se reintenta: cada intento cuenta para su bloqueo automático." ;;
  esac
  error=$(jmap_error)
  COLA_1=$(campo_json '.methodResponses[0][1].total // empty')
  RESP_BODY=""
  case "$error$COLA_1" in
    '' | *[!0-9]*) fallo "La gestión de la 1.x no responde como se esperaba (${error:-sin el total de la cola}): no se puede saber si su cola de salida está vacía. Revisa: docker logs mailway-mail" ;;
  esac
}

# --revertir-motor con la 1.x: stalwart-migrate rollback copia lo que tiene la
# 1.x (también lo recibido desde la migración) a unos volúmenes nuevos de la
# 0.16, con los ajustes de la 0.16 que guarda el estado de la migración, y la
# 0.16 devuelta se comprueba sin puertos públicos (con lo anotado de la 1.x
# antes de pararla) antes de abrirla. Los volúmenes de la 1.x y los de la 0.16
# de antes de migrar no se tocan. No vuelven la cola de salida de la 1.x (se
# exige vacía, también justo antes de pararla, con el webmail, Bulwark y la
# pasarela ya parados) ni lo que solo existe en la 1.x.
revertir_motor_1() {
  local panel_listo=0 datos libre necesario linea imagen v c estado_ida etc_antes datos_antes etc_1 datos_1 resumen_ida
  local maximo=${MAILWAY_MIGRACION_COLA_MAX:-0} sana_1=0
  [ -n "$MAILWAY_MOTOR_MIGRADO_1" ] && [ -n "$MAILWAY_MIGRACION_ESTADO_VOLUME" ] ||
    fallo "Esta instalación no viene de una migración desde la 0.16 (empezó con Stalwart 1.x), o ya se retiró la 0.16: no hay una 0.16 a la que volver."
  estado_ida=$MAILWAY_MIGRACION_ESTADO_VOLUME
  docker volume inspect "$estado_ida" >/dev/null 2>&1 ||
    fallo "Ya no existe el estado de la migración a la 1.x ($estado_ida): sin él no se puede volver a la 0.16. Si la retirada quedó incompleta, termínala: sudo mailway retirar-motor-anterior"
  case "$maximo" in '' | *[!0-9]*) fallo "MAILWAY_MIGRACION_COLA_MAX debe ser un número de mensajes." ;; esac
  etc_antes=$(volumen_016_etc)
  datos_antes=$(volumen_016_datos)
  etc_1=$(volumen_1_etc)
  datos_1=$(volumen_1_datos)
  MIG_ORIGEN=$MOTOR_1
  tomar_cerrojo_motor
  preparar_registro_motor revertir-motor
  titulo "Vuelta a Stalwart 0.16"

  # La cola de salida se queda en la 1.x: con mensajes, se perderían. Sin la
  # 1.x sana no se puede mirar: solo se sigue si se ha dicho cuántos se aceptan.
  if [ "$(estado_contenedor mailway-mail)" = healthy ]; then
    sana_1=1
    docker image inspect "$IMAGEN_CURL" >/dev/null 2>&1 || docker pull -q "$IMAGEN_CURL" >/dev/null ||
      fallo "No se ha podido descargar la imagen $IMAGEN_CURL."
    cola_salida_1
    if [ "$COLA_1" -gt "$maximo" ]; then
      fallo "Hay $COLA_1 mensajes en la cola de salida de la 1.x y la vuelta a la 0.16 no se los lleva. Espera a que salgan (Resumen → Tu servicio en el panel) o, para volver igualmente sin ellos: MAILWAY_MIGRACION_COLA_MAX=$COLA_1."
    fi
    ok "Cola de salida de la 1.x: $COLA_1 mensajes."
  elif [ -n "${MAILWAY_MIGRACION_COLA_MAX:-}" ]; then
    aviso "La 1.x no está en marcha y sana: no se puede consultar su cola de salida, que no vuelve a la 0.16. Se sigue porque se ha indicado MAILWAY_MIGRACION_COLA_MAX."
  else
    fallo "La 1.x no está en marcha y sana: no se puede consultar su cola de salida, que no vuelve a la 0.16 (lo que contenga permanecería en ella). Corrígelo antes (sudo mailway comprobar) o, para volver igualmente sin consultarla: MAILWAY_MIGRACION_COLA_MAX=0. No se ha cambiado nada."
  fi
  for imagen in "$IMAGEN_PYTHON" "$IMAGEN_016" "$IMAGEN_MIGRAR"; do
    docker image inspect "$imagen" >/dev/null 2>&1 || docker pull -q "$imagen" >/dev/null ||
      fallo "No se ha podido descargar la imagen $imagen."
  done
  # Solo un volumen que existe: medir uno que no existe lo crearía vacío.
  docker volume inspect "$datos_1" >/dev/null 2>&1 ||
    fallo "No existe el volumen de datos de la 1.x ($datos_1): revisa MAILWAY_STALWART1_DATA_VOLUME en $ENV_FILE."
  linea=$(docker run --rm --network none -v "$datos_1:/v:ro" "$IMAGEN_PYTHON" \
    sh -c 'du -sk /v | cut -f1; df -Pk /v | awk "NR == 2 {print \$4}"' 2>/dev/null | tr '\n' ' ' || true)
  read -r datos libre <<<"$linea"
  case "$datos$libre" in '' | *[!0-9]*) fallo "No se ha podido medir el volumen de datos de la 1.x ($datos_1)." ;; esac
  necesario=$((datos * 12 / 10 + 1048576))
  if [ "$libre" -lt "$necesario" ]; then
    fallo "No hay espacio suficiente: los datos de la 1.x ocupan $((datos / 1024)) MiB y la copia necesita unos $((necesario / 1024)) MiB libres; hay $((libre / 1024)) MiB."
  fi
  nombres_vuelta_016
  for v in "$VUELTA_ETC" "$VUELTA_DATOS" "$VUELTA_ESTADO"; do
    if docker volume inspect "$v" >/dev/null 2>&1; then
      fallo "Ya existe el volumen $v: espera un segundo y vuelve a intentarlo."
    fi
  done
  MOTOR=$MOTOR_016 MAILWAY_STALWART_ETC_VOLUME=$VUELTA_ETC MAILWAY_STALWART_DATA_VOLUME=$VUELTA_DATOS compose config -q ||
    fallo "El compose con Stalwart 0.16 no es válido (arriba el motivo): no se ha cambiado nada."

  info "stalwart-migrate copia a unos volúmenes nuevos de la 0.16 lo que tiene ahora la 1.x, también el correo recibido desde la migración ($MAILWAY_MOTOR_MIGRADO_1), con los ajustes que tenía la 0.16."
  aviso "No vuelven: la cola de salida de la 1.x ni lo que solo existe en ella (ajustes nuevos de la 1.x). Los clientes de calendario y contactos vuelven a descargar sus datos."
  info "Ventana sin correo mientras dura la copia y se comprueba la 0.16 devuelta. Los volúmenes de la 1.x ($etc_1, $datos_1) solo se leen."
  if [ "$SIN_CONFIRMAR" = 0 ]; then
    [ "$INTERACTIVO" = 1 ] || fallo "Sin terminal no se puede confirmar: añade -y (sudo mailway revertir-motor -y)."
    confirmar "¿Volver a Stalwart 0.16?" n || fallo "Cancelado: no se ha cambiado nada."
  fi
  trap '' HUP
  if en_marcha "$PANEL_MOTOR" && panel_tiene_herramienta_motor "$PANEL_MOTOR"; then
    panel_listo=1
    if herramienta_motor "$PANEL_MOTOR" 120 mantenimiento on --minutos "${MAILWAY_MIGRACION_MINUTOS:-120}" && [ "$(hm_campo '.activo')" = true ]; then
      MIG_MANTENIMIENTO=1
    else
      aviso "El panel no ha pasado a modo mantenimiento: se sigue igualmente."
    fi
  else
    aviso "El panel ($PANEL_MOTOR) no está en marcha o no tiene la herramienta del motor: al terminar, repite con él en marcha sudo mailway update -y --reaplicar."
  fi

  # Lo que tiene la 1.x, para exigirlo a la 0.16 devuelta antes de abrirla.
  # Sin la 1.x sana, lo que tenía la 0.16 al migrar (el resumen de la ida, si
  # sigue en su carpeta de trabajo) o, si no, solo sus escuchas y su nombre.
  if [ "$sana_1" = 1 ]; then
    ayudante resumir --url http://mailway-mail:8080 --salida resumen-1.json ||
      fallo "No se ha podido anotar lo que tiene la 1.x: $(hm_campo '.error // "sin detalle"'). No se ha cambiado nada del motor."
    ok "En la 1.x: dominios: $(hm_campo '.dominios'); buzones: $(hm_campo '.buzones'); alias: $(hm_campo '.alias'); firmas DKIM: $(hm_campo '.dkim'). La 0.16 devuelta tendrá que tenerlo todo."
  else
    resumen_ida="$(dirname "$MIG_DIR")/migracion-motor-${estado_ida#mailway-stalwart-migrate-}/resumen-016.json"
    if [ -f "$resumen_ida" ] && cp "$resumen_ida" "$MIG_DIR/resumen-1.json"; then
      aviso "Sin la 1.x sana no se puede anotar lo que tiene: la 0.16 devuelta tendrá que tener al menos lo que tenía al migrar a la 1.x."
    else
      printf '{"parcial":true,"dominios":[],"buzones":[],"alias":[],"dkim":[],"nombre":"%s"}\n' "$MAIL_HOSTNAME" >"$MIG_DIR/resumen-1.json"
      aviso "Sin la 1.x sana no se puede anotar lo que tiene: de la 0.16 devuelta solo se comprueba que arranca con sus escuchas y el nombre del servidor."
    fi
  fi

  titulo "Ventana sin correo: copia de la 1.x a la 0.16"
  # Desde aquí, cualquier fallo vuelve a la 1.x (al_salir).
  MIG_ENV_ANTES="$MIG_DIR/env-antes"
  cp -p "$ENV_FILE" "$MIG_ENV_ANTES"
  MIG_FASE=revirtiendo
  if en_marcha mailway-certs-dumper; then MIG_EXTRACTOR=1; fi
  # Primero lo que envía correo con la 1.x desde la web (webmail, Bulwark y la
  # pasarela); después, con la cola mirada otra vez justo antes, la 1.x, que
  # hasta entonces acepta envíos por 465 y 587.
  for c in mailway-webmail mailway-bulwark-gw mailway-bulwark mailway-certs-dumper mailway-mail-gw; do
    if en_marcha "$c"; then docker stop -t 30 "$c" >/dev/null; fi
  done
  if [ "$sana_1" = 1 ]; then
    cola_salida_1
    if [ "$COLA_1" -gt "$maximo" ]; then
      fallo "Mientras se preparaba la vuelta han entrado mensajes en la cola de salida de la 1.x ($COLA_1): no se para. Espera a que salgan y vuelve a intentarlo (o, para volver igualmente sin ellos: MAILWAY_MIGRACION_COLA_MAX=$COLA_1)."
    fi
  fi
  docker stop -t 120 mailway-mail >/dev/null 2>&1 || true
  ok "Webmail, pasarelas y motor 1.x parados ($(date '+%H:%M')); cola de salida de la 1.x: ${COLA_1:-sin mirar}."
  devolver_a_016 "$etc_1" "$datos_1" "$estado_ida" ||
    fallo "No se han podido devolver los datos de la 1.x a la 0.16 (arriba el motivo)."
  comprobar_016_devuelta resumen-1.json ||
    fallo "La 0.16 devuelta no arranca o no tiene todo lo de la 1.x (arriba el motivo): no se abre."

  fijar_en_env MAILWAY_MOTOR "$MOTOR_016" MAILWAY_STALWART_ETC_VOLUME "$VUELTA_ETC" MAILWAY_STALWART_DATA_VOLUME "$VUELTA_DATOS" \
    MAILWAY_STALWART1_ETC_VOLUME "" MAILWAY_STALWART1_DATA_VOLUME "" MAILWAY_MOTOR_MIGRADO_1 "" \
    MAILWAY_MIGRACION_ESTADO_VOLUME "" MAILWAY_STALWART_PERMISOS_ROLES ""
  MOTOR=$MOTOR_016
  leer_env_motor
  # Desde aquí la 0.16 tiene los puertos públicos: si aún falla, la vuelta a
  # la 1.x dice desde qué hora (lo recibido se queda en sus volúmenes).
  MIG_HORA_APERTURA=$(date '+%H:%M')
  if ! arrancar_016_definitiva; then
    mostrar_registro_motor mailway-mail 30
    fallo "La 0.16 no arranca con los datos devueltos (registro arriba)."
  fi
  MIG_FASE=""
  ok "Stalwart 0.16 en marcha sobre los volúmenes nuevos ($VUELTA_ETC, $VUELTA_DATOS) desde las $MIG_HORA_APERTURA."
  compose_q up -d --remove-orphans || aviso "Compose no ha podido arrancar el webmail."
  if [ "$MIG_EXTRACTOR" = 1 ]; then arrancar_extractor || aviso "No se ha podido arrancar el extractor del certificado."; fi
  esperar_sano mailway-webmail 180 || aviso "El webmail aún no está sano. Revisa: docker logs mailway-webmail"
  esperar_sano mailway-mail-gw 60 || aviso "La pasarela del motor aún no está sana. Revisa: docker logs mailway-mail-gw"
  if bulwark_activo; then
    esperar_sano mailway-bulwark-gw 120 || aviso "Bulwark aún no está sano. Revisa: docker logs mailway-bulwark"
  fi
  if [ "$panel_listo" = 1 ]; then
    titulo "Panel"
    provisionar_motor "$PANEL_MOTOR" mailway-mail ||
      aviso "Repite los ajustes de Mailway en la 0.16 cuando puedas: sudo mailway update -y --reaplicar"
  fi
  desactivar_mantenimiento || true
  limpiar_trabajo_migracion
  titulo "Comprobación"
  comprobar_instalacion || aviso "La comprobación tiene incidencias (arriba)."
  info "Se conservan, sin tocarlos: los volúmenes de la 1.x ($etc_1, $datos_1) y el estado de su migración ($estado_ida),"
  info "los de la 0.16 de antes de migrar ($etc_antes, $datos_antes) y el estado de esta vuelta ($VUELTA_ESTADO)."
  info "Para pasar otra vez a la 1.x, migra de nuevo (a unos volúmenes nuevos): sudo mailway migrar-motor"
  info "Cuando ya no hagan falta: docker volume rm $etc_1 $datos_1 $estado_ida $etc_antes $datos_antes $VUELTA_ESTADO"
  info "Registro: $MIG_REGISTRO"
}

# Vuelta atrás de --revertir-motor (desde al_salir, ante cualquier fallo con
# la 1.x parada o a punto de pararse y la 0.16 aún sin confirmar): fuera la
# 0.16 (la temporal o la definitiva), deploy/.env como estaba y la 1.x sobre
# sus volúmenes, que solo se han leído; lo demás como estaba. Si la 0.16 llegó
# a abrir los puertos, lo dice con la hora: lo que recibiera se queda en sus
# volúmenes nuevos. No la cortan Ctrl+C ni una salida rota. Devuelve 1 si no lo
# consigue todo (lo explica).
volver_a_1() {
  local fallos=0 restos="" v
  proteger_vuelta_atras
  MIG_FASE=""
  titulo "Vuelta atrás: Stalwart 1.x"
  docker rm -f "$CONTENEDOR_PREVIO" >/dev/null 2>&1
  restaurar_env_antes revertir || fallos=$((fallos + 1))
  MOTOR=$MOTOR_1
  leer_env_motor
  if [ -n "$MIG_HORA_APERTURA" ]; then docker stop -t 120 mailway-mail >/dev/null 2>&1; fi
  if compose_q up -d mailway-mail && esperar_motor_016 mailway-mail 300 ready && esperar_sano mailway-mail 240 &&
    [ "$(estado_contenedor mailway-mail)" = healthy ]; then
    ok "Stalwart 1.x en marcha sobre sus volúmenes ($(volumen_1_etc), $(volumen_1_datos))."
  else
    aviso "La 1.x no vuelve a estar sana. Revisa: docker logs mailway-mail"
    fallos=$((fallos + 1))
  fi
  compose_q up -d --remove-orphans || fallos=$((fallos + 1))
  if [ "$MIG_EXTRACTOR" = 1 ]; then
    compose_q --profile tls up -d --force-recreate certs-dumper || fallos=$((fallos + 1))
  fi
  if esperar_sano mailway-webmail 180; then ok "Webmail en marcha."; else aviso "El webmail aún no está sano. Revisa: docker logs mailway-webmail"; fi
  esperar_sano mailway-mail-gw 60 || aviso "La pasarela del motor aún no está sana. Revisa: docker logs mailway-mail-gw"
  if bulwark_activo; then
    esperar_sano mailway-bulwark-gw 120 || aviso "Bulwark aún no está sano. Revisa: docker logs mailway-bulwark"
  fi
  desactivar_mantenimiento || fallos=$((fallos + 1))
  limpiar_trabajo_migracion
  printf '\n'
  if [ -n "$MIG_HORA_APERTURA" ]; then
    aviso "La 0.16 ha llegado a abrir los puertos a las $MIG_HORA_APERTURA: el correo que haya llegado desde entonces está en su volumen ($VUELTA_DATOS), no en la 1.x."
  fi
  for v in "$VUELTA_ETC" "$VUELTA_DATOS" "$VUELTA_ESTADO"; do
    if [ -n "$v" ] && docker volume inspect "$v" >/dev/null 2>&1; then restos+=" $v"; fi
  done
  if [ -n "$restos" ]; then
    info "Lo creado por este intento se conserva para revisarlo (volúmenes${restos}) y nunca se reutiliza."
    info "Para eliminarlo cuando ya no sea necesario: docker volume rm${restos}"
  fi
  info "Registro completo: $MIG_REGISTRO"
  if [ "$fallos" = 0 ]; then
    aviso "La vuelta a la 0.16 no se ha completado y el servidor sigue con Stalwart 1.x, con sus datos (motivo arriba)."
    return 0
  fi
  aviso "La vuelta a la 0.16 no se ha completado y la 1.x tampoco ha vuelto del todo ($fallos incidencias arriba)."
  aviso "Los volúmenes de la 1.x están intactos. Complétalo manualmente: sudo bash deploy/instalar.sh --actualizar (con MAILWAY_MOTOR=$MOTOR_1 en deploy/.env) y sudo mailway comprobar."
  return 1
}

# ¿Quedan, con la 1.x, los volúmenes de la 0.16 o el estado de la migración?
quedan_volumenes_016() {
  local v
  for v in "$(volumen_016_etc)" "$(volumen_016_datos)" ${MAILWAY_MIGRACION_ESTADO_VOLUME:+"$MAILWAY_MIGRACION_ESTADO_VOLUME"}; do
    if docker volume inspect "$v" >/dev/null 2>&1; then return 0; fi
  done
  return 1
}

# ¿Una retirada de la 0.16 que no terminó? Con la 1.x, deploy/.env aún nombra
# lo de la 0.16 (sus volúmenes, el estado de la migración o los roles sin los
# permisos nuevos), pero ya no queda ninguno de sus volúmenes.
retirada_016_a_medias() {
  [ -n "${MAILWAY_STALWART_ETC_VOLUME}${MAILWAY_STALWART_DATA_VOLUME}${MAILWAY_MIGRACION_ESTADO_VOLUME}${MAILWAY_STALWART_PERMISOS_ROLES}" ] &&
    ! quedan_volumenes_016
}

# Lo que sigue a borrar los volúmenes de la 0.16: deploy/.env sin ellos ni la
# vuelta atrás, y la 1.x reiniciada para que sus roles reciban los permisos
# nuevos. Se puede repetir: si un corte lo deja a medias (los volúmenes ya
# borrados), la misma orden lo termina.
terminar_retirada_016() {
  fijar_en_env MAILWAY_STALWART_ETC_VOLUME "" MAILWAY_STALWART_DATA_VOLUME "" MAILWAY_MIGRACION_ESTADO_VOLUME "" \
    MAILWAY_STALWART_PERMISOS_ROLES ""
  leer_env_motor
  info "Se reinicia la 1.x para que sus roles reciban los permisos nuevos…"
  if compose_q up -d mailway-mail && esperar_motor_016 mailway-mail 300 ready && esperar_sano mailway-mail 180; then
    ok "Stalwart 1.x en marcha, con los permisos nuevos en sus roles."
  else
    aviso "La 1.x no vuelve a estar sana tras reiniciarla. Revisa: docker logs mailway-mail y sudo mailway comprobar"
  fi
  if docker volume inspect "$(volumen_015)" >/dev/null 2>&1; then
    info "Queda también el volumen de la 0.15 ($(volumen_015)): la misma orden lo retira."
  fi
}

# --retirar-motor-anterior con la 1.x: borra los volúmenes de la 0.16 y el
# estado de stalwart-migrate (sin ellos ya no se puede volver a la 0.16) y
# reinicia la 1.x para que sus roles reciban los permisos nuevos, que no
# llevaban mientras se podía volver atrás.
retirar_016_anterior() {
  local v usado tamano="" respuesta="" datos
  local -a lista=()
  datos=$(volumen_016_datos)
  for v in "$(volumen_016_etc)" "$datos" ${MAILWAY_MIGRACION_ESTADO_VOLUME:+"$MAILWAY_MIGRACION_ESTADO_VOLUME"}; do
    if docker volume inspect "$v" >/dev/null 2>&1; then lista+=("$v"); fi
  done
  if [ "${#lista[@]}" = 0 ]; then
    info "No queda ningún volumen de la 0.16."
    return 0
  fi
  for v in "${lista[@]}"; do
    usado=$(docker ps -a --filter "volume=$v" --format '{{.Names}}') ||
      fallo "No se puede preguntar a Docker qué contenedores usan $v: no se borra nada."
    [ -z "$usado" ] || fallo "El volumen $v lo usa el contenedor $(printf '%s' "$usado" | tr '\n' ' '): no se borra nada."
  done
  tomar_cerrojo_motor
  # Solo si existe: montar uno que no existe lo crearía vacío.
  if docker volume inspect "$datos" >/dev/null 2>&1; then
    tamano=$(docker run --rm --network none -v "$datos:/v:ro" "$IMAGEN_PYTHON" du -sh /v 2>/dev/null | cut -f1 || true)
  fi
  titulo "Retirar Stalwart 0.16"
  info "Volúmenes: ${lista[*]} (datos: ${tamano:-tamaño desconocido}). Migración a la 1.x: ${MAILWAY_MOTOR_MIGRADO_1:-sin fecha registrada}."
  info "Sin ellos ya no se puede volver a la 0.16. Si quieres guardar antes una copia de los datos:"
  info "  docker run --rm -v $datos:/origen:ro -v /root/copias:/destino alpine tar czf /destino/mailway-0.16-\$(date +%F).tar.gz -C /origen ."
  if [ "$SIN_CONFIRMAR" = 1 ]; then
    [ "${MAILWAY_RETIRAR_VOLUMEN:-}" = "$datos" ] ||
      fallo "Con -y hay que indicar también el volumen de datos: MAILWAY_RETIRAR_VOLUMEN=$datos"
  else
    [ "$INTERACTIVO" = 1 ] || fallo "Sin terminal no se puede confirmar: añade -y y MAILWAY_RETIRAR_VOLUMEN=$datos."
    read -r -p "   Escribe el nombre del volumen de datos para borrarlos ($datos): " respuesta || true
    [ "$respuesta" = "$datos" ] || fallo "No coincide: no se ha borrado nada."
  fi
  docker volume rm "${lista[@]}" >/dev/null || fallo "Docker no ha podido borrar todos los volúmenes (${lista[*]})."
  ok "Stalwart 0.16 retirado (${lista[*]})."
  terminar_retirada_016
}

# ------------------------------------------------------------ diagnóstico --

# Lo común al diagnóstico y a las órdenes del motor, leído de deploy/.env sin
# preguntar nada: el modo de la instalación, los nombres, la IP pública, la
# red interna, el motor y la dirección del panel. Es todo lo que usa
# comprobar_instalacion (salvo la contraseña del motor, que cada uno lee a su
# manera), y con ella terminan también --migrar-motor y --revertir-motor:
# cuando solo la leía --comprobar, a la comprobación final de la migración le
# faltaban PANEL_INTERNAL_URL y compañía, «set -u» la cortaba y la migración
# volvía a la 0.15 aunque la 0.16 funcionara.
cargar_datos_instalacion() {
  [ -f "$ENV_FILE" ] || fallo "No existe $ENV_FILE: Mailway no está instalado aquí (sudo bash deploy/instalar.sh)."
  tiene docker || fallo "Falta Docker."
  docker info >/dev/null 2>&1 || fallo "No se puede conectar con Docker. Ejecuta la orden como root (sudo) o con un usuario del grupo docker."
  case "$(leer_env MAILWAY_INSTALACION)" in
    autonoma) CON_SKYWAY=0 ;;
    '') if docker inspect --type container mailway-panel >/dev/null 2>&1; then CON_SKYWAY=0; fi ;;
  esac
  MAIL_HOSTNAME=$(leer_env MAIL_HOSTNAME)
  host_valido "$MAIL_HOSTNAME" || fallo "MAIL_HOSTNAME no es válido en $ENV_FILE."
  INTERNAL_SUBNET=$(leer_env MAILWAY_INTERNAL_SUBNET)
  INTERNAL_SUBNET=${INTERNAL_SUBNET:-10.203.53.0/24}
  MOTOR=$(motor_configurado)
  WEBMAIL_HOSTNAME=$(leer_env WEBMAIL_HOSTNAME)
  PANEL_HOSTNAME=$(leer_env PANEL_HOSTNAME)
  IP_PUBLICA=$(leer_env MAILWAY_PUBLIC_IP)
  PANEL_INTERNAL_URL=$(leer_env MAILWAY_PANEL_INTERNAL_URL)
  if [ "$CON_SKYWAY" = 0 ]; then PANEL_INTERNAL_URL=${PANEL_INTERNAL_URL:-http://mailway-panel:4100}; fi
  if ! coincide "$PANEL_INTERNAL_URL" '^http://[a-z0-9][a-z0-9_.-]*:[0-9]{1,5}$'; then PANEL_INTERNAL_URL=""; fi
}

# Datos que necesita el diagnóstico. La contraseña del motor del entorno, si
# la hay, va antes que la de deploy/.env (por si este se perdió; ver --ayuda).
preparar_diagnostico() {
  cargar_datos_instalacion
  STALWART_ADMIN_PASSWORD=${STALWART_ADMIN_PASSWORD:-$(leer_env STALWART_ADMIN_PASSWORD)}
}

# Contenedor del panel, según la dirección por la que lo llama el webmail
# (MAILWAY_PANEL_INTERNAL_URL): con Skyway, skyway-<proyecto>-<servicio>.
contenedor_del_panel() {
  local re='^http://([a-z0-9][a-z0-9_.-]*):[0-9]{1,5}$'
  if [[ $PANEL_INTERNAL_URL =~ $re ]] && [ "${BASH_REMATCH[1]}" != panel-pendiente.invalid ]; then
    printf '%s' "${BASH_REMATCH[1]}"
  fi
}

# Contenedor del panel que revisa la comprobación: el de la instalación
# autónoma o, junto a Skyway, el de MAILWAY_PANEL_INTERNAL_URL (nada si no lo
# indica).
panel_de_la_comprobacion() {
  if [ "$CON_SKYWAY" = 0 ]; then printf 'mailway-panel'; else contenedor_del_panel; fi
}

aviso_sin_contenedor_del_panel() {
  aviso "deploy/.env no indica el contenedor del panel (MAILWAY_PANEL_INTERNAL_URL). Repite: sudo bash deploy/instalar.sh --actualizar"
}

# ¿Está el contenedor en marcha y sano? Lo dice con el formato de --comprobar.
comprobar_contenedor() {
  local estado
  estado=$(estado_contenedor "$1")
  case "$estado" in
    healthy) ok "$1: en marcha y sano." ;;
    ausente)
      aviso "$1: no existe. Vuelve a ejecutar el instalador (sudo bash deploy/instalar.sh --actualizar)."
      return 1
      ;;
    *)
      aviso "$1: $estado. Revisa: docker logs $1"
      return 1
      ;;
  esac
}

# Respuesta de Spamhaus a su dirección de prueba (127.0.0.2: responde a este
# servidor), preguntada desde el resolutor del motor. Con tiempo límite: sin
# salida al puerto 53, unbound tarda en rendirse.
consultar_spamhaus() {
  timeout 20 docker exec mailway-dns drill -Q @127.0.0.1 2.0.0.127.zen.spamhaus.org A 2>/dev/null || true
}

# El motor pregunta primero a mailway-dns y Spamhaus le responde. Solo cuenta
# como incidencia que el motor no lo use (falta repetir --actualizar): que
# Spamhaus no responda a este servidor no depende de la instalación, y el
# filtro sigue funcionando con el resto de comprobaciones.
comprobar_resolutor() {
  local ip dns respuesta
  ip=$(leer_env MAILWAY_DNS_INTERNAL_IP)
  if [ -z "$ip" ]; then
    MAIL_INTERNAL_IP=${MAIL_INTERNAL_IP:-$(leer_env MAILWAY_MAIL_INTERNAL_IP)}
    MAIL_INTERNAL_IP=${MAIL_INTERNAL_IP:-10.203.53.10}
    ip=$(ip_resolutor_por_defecto)
  fi
  if [ "$(estado_contenedor mailway-mail)" != ausente ]; then
    dns=$(docker inspect --type container -f '{{json .HostConfig.Dns}}' mailway-mail 2>/dev/null || true)
    if [[ $dns != *"\"$ip\""* ]]; then
      aviso "El motor no usa su resolutor DNS ($ip): las listas de bloqueo no le responden. Repite sudo mailway update -y --reaplicar."
      return 1
    fi
    ok "El motor pregunta primero a su resolutor DNS (mailway-dns, $ip) y, si no responde, a los de respaldo."
  fi
  if [ "$(estado_contenedor mailway-dns)" != healthy ]; then
    info "El resolutor DNS no está en marcha: no se consulta a Spamhaus (el motor usa los de respaldo)."
    return 0
  fi
  respuesta=$(consultar_spamhaus)
  case "$respuesta" in
    *127.0.0.2*) ok "Spamhaus responde a este servidor: las listas de bloqueo funcionan." ;;
    *127.255.255.*)
      aviso "Spamhaus no atiende las consultas de este servidor (respuesta ${respuesta//$'\n'/ }): su IP de salida es compartida o supera su uso gratuito. El filtro sigue funcionando con las demás listas y reglas, sin Spamhaus (docs/DESPLIEGUE-SKYWAY.md, «Correo no deseado»)."
      ;;
    *)
      aviso "El resolutor DNS no obtiene respuesta de Spamhaus: comprueba que el servidor puede salir a Internet por el puerto 53 (UDP y TCP). Mientras, el motor usa los resolutores de respaldo."
      ;;
  esac
  return 0
}

# ¿Ha adoptado ya el panel los nombres o la IP de un cambio confirmado?
comprobar_identidad_adoptada() {
  [ -n "$(leer_env MAILWAY_ADOPCION_PENDIENTE)" ] || return 0
  aviso "El panel aún no ha adoptado los nombres o la IP nuevos de deploy/.env (MAILWAY_ADOPCION_PENDIENTE): cuando esté desplegado y en marcha, repite sudo bash deploy/instalar.sh --actualizar."
  return 1
}

# El webmail llama al panel por dentro para cambiar contraseñas: se comprueba
# desde el propio webmail, con la misma dirección, y se muestra la versión.
comprobar_enlace_panel() {
  local salida version="" re='"version":"([0-9A-Za-z.+-]{1,40})"'
  if [ -z "$PANEL_INTERNAL_URL" ]; then
    aviso "deploy/.env no indica cómo llega el webmail al panel (MAILWAY_PANEL_INTERNAL_URL): el cambio de contraseña desde el webmail no funciona. Repite: sudo bash deploy/instalar.sh --actualizar"
    return 1
  fi
  if ! salida=$(docker exec mailway-webmail curl -fsS --max-time 8 "$PANEL_INTERNAL_URL/api/health" 2>/dev/null); then
    aviso "El webmail no llega al panel en $PANEL_INTERNAL_URL: el cambio de contraseña desde el webmail falla. Revisa el contenedor del panel (docker logs) o repite: sudo bash deploy/instalar.sh --actualizar"
    return 1
  fi
  if [[ $salida =~ $re ]]; then version=${BASH_REMATCH[1]}; fi
  ok "El webmail llega al panel ($PANEL_INTERNAL_URL): Mailway ${version:-de versión desconocida}."
}

# Junto a Skyway: ¿lee su Traefik las rutas de Mailway (webmail de marca
# blanca y autoconfiguración de los dominios de los clientes)? Solo lectura:
# los parámetros con los que corre.
comprobar_traefik() {
  local argumentos
  if [ "$(estado_contenedor skyway-traefik)" = ausente ]; then
    aviso "No existe el Traefik de Skyway (skyway-traefik): ni el panel ni el webmail se publican. Arranca Skyway."
    return 1
  fi
  argumentos=$(argumentos_traefik)
  if printf '%s' "$argumentos" | grep -q 'api/traefik/mailway'; then
    ok "Traefik lee las rutas de Mailway a través de Skyway (dominios de los clientes)."
  elif printf '%s' "$argumentos" | grep -q 'providers.http.endpoint'; then
    ok "Traefik consulta un proveedor HTTP de rutas (Skyway anterior a la 0.34)."
  else
    aviso "El Traefik de Skyway no lee las rutas de Mailway: el webmail de marca blanca y la autoconfiguración de los dominios de los clientes no se publican. Repite: sudo bash deploy/instalar.sh --actualizar"
    return 1
  fi
}

# DNS público de los tres nombres, PTR y puerto 25 de salida: las causas
# habituales de que no salga o no llegue el correo en un servidor nuevo. Lo
# que no se puede consultar (resolutores filtrados) se dice, pero no cuenta
# como incidencia. Deja el número de incidencias en INCIDENCIAS_INTERNET.
INCIDENCIAS_INTERNET=0
comprobar_desde_internet() {
  local nombre r incidencias=0
  if ! ipv4_valida "$IP_PUBLICA"; then
    aviso "deploy/.env no guarda la IP pública (MAILWAY_PUBLIC_IP): no se comprueban el DNS ni el PTR. Vuelve a ejecutar el instalador."
    incidencias=$((incidencias + 1))
  else
    for nombre in "$MAIL_HOSTNAME" "$WEBMAIL_HOSTNAME" "$PANEL_HOSTNAME"; do
      host_valido "$nombre" || continue
      r=0
      resuelve_a "$nombre" "$IP_PUBLICA" || r=$?
      case "$r" in
        0) ok "$nombre → $IP_PUBLICA." ;;
        1)
          if [ -n "$DNS_LEIDAS" ]; then
            aviso "$nombre apunta a $DNS_LEIDAS, no a $IP_PUBLICA (la IP de deploy/.env): corrige su registro A (sin proxy)."
          else
            aviso "$nombre no tiene registro A: créalo hacia $IP_PUBLICA (sin proxy)."
          fi
          incidencias=$((incidencias + 1))
          ;;
        *) info "$nombre: ningún resolutor público ha respondido; no se ha podido comprobar su DNS." ;;
      esac
    done
    comprobar_ptr
    case "$RESUMEN_PTR" in
      correcto*) ok "DNS inverso (PTR) $RESUMEN_PTR." ;;
      "sin comprobar"*) info "DNS inverso (PTR) $RESUMEN_PTR." ;;
      *)
        aviso "DNS inverso (PTR) $RESUMEN_PTR."
        incidencias=$((incidencias + 1))
        ;;
    esac
  fi
  if puerto25_abierto; then
    ok "Puerto 25 de salida abierto."
  else
    aviso "El puerto 25 de salida parece bloqueado: sin él no se entrega correo a otros servidores. Pide al proveedor del servidor que lo desbloquee."
    incidencias=$((incidencias + 1))
  fi
  INCIDENCIAS_INTERNET=$incidencias
}

# Muestra la salida de una comprobación hecha dentro de un contenedor con el
# formato del instalador: «OK: …» → [ok], «FALLO: …» → [aviso].
mostrar_resultado() {
  local linea
  while IFS= read -r linea; do
    case "$linea" in
      'OK: '*) ok "${linea#OK: }" ;;
      'FALLO: '*) aviso "${linea#FALLO: }" ;;
      '') ;;
      *) info "$linea" ;;
    esac
  done
}

# Ejecuta una comprobación, muestra su resultado y devuelve su código.
ejecutar_comprobacion() {
  local salida codigo=0
  salida=$("$@" 2>&1) || codigo=$?
  printf '%s\n' "$salida" | mostrar_resultado
  return "$codigo"
}

# Ajustes del motor 0.16 o 1.x que necesita Mailway, con UNA sola petición JMAP
# autenticada (cada contraseña incorrecta cuenta para el bloqueo automático):
# nombre del servidor, X-Forwarded-For, exención de la red interna, la escucha
# del 587 con STARTTLS, el certificado y la caducidad de los bloqueos
# automáticos; con Bulwark, además, el HTTPS interno (443). Devuelve el número
# de incidencias.
# Lo que cambia de nombre en la 1.x se pide con los dos nombres (una
# propiedad que no conoce, el motor la omite sin error): useXForwarded es
# clientIpSource (xForwardedFor) con forwardedHops, y tlsImplicit, implicitTls.
comprobar_motor_016() {
  local incidencias=0 nombre certificado
  jmap_motor "$(jmap_cuerpo '[["x:SystemSettings/get",{"ids":["singleton"],"properties":["defaultHostname","defaultCertificateId"]},"s"],["x:Http/get",{"ids":["singleton"],"properties":["useXForwarded","clientIpSource","forwardedHops"]},"h"],["x:AllowedIp/query",{},"aq"],["x:AllowedIp/get",{"#ids":{"resultOf":"aq","name":"x:AllowedIp/query","path":"/ids"},"properties":["address"]},"a"],["x:NetworkListener/query",{},"lq"],["x:NetworkListener/get",{"#ids":{"resultOf":"lq","name":"x:NetworkListener/query","path":"/ids"},"properties":["protocol","bind","tlsImplicit","implicitTls"]},"l"],["x:Certificate/query",{},"cq"],["x:Certificate/get",{"#ids":{"resultOf":"cq","name":"x:Certificate/query","path":"/ids"},"properties":["subjectAlternativeNames","notValidAfter"]},"c"],["x:Security/get",{"ids":["singleton"],"properties":["authBanPeriod","abuseBanPeriod","loiterBanPeriod","scanBanPeriod"]},"g"]]')"
  case "$RESP_CODE" in
    200) ;;
    401 | 403)
      aviso "El motor rechaza la contraseña de administración de $ENV_FILE (STALWART_ADMIN_PASSWORD). No se reintenta."
      return 1
      ;;
    *)
      aviso "La gestión del motor no responde por la red interna (HTTP $RESP_CODE). Revisa: docker logs mailway-mail"
      return 1
      ;;
  esac
  if [ -n "$(jmap_error)" ]; then
    aviso "El motor ha rechazado la consulta de sus ajustes: $(jmap_error)."
    return 1
  fi
  nombre=$(campo_json '.methodResponses[0][1].list[0].defaultHostname // empty')
  if [ "$nombre" = "$MAIL_HOSTNAME" ]; then
    ok "Nombre del servidor: $MAIL_HOSTNAME."
  else
    aviso "El motor se identifica como «${nombre:-sin nombre}», no como $MAIL_HOSTNAME: faltan los ajustes de Mailway (sudo mailway update -y --reaplicar)."
    incidencias=$((incidencias + 1))
  fi
  if [ -n "$(campo_json --arg r "$INTERNAL_SUBNET" '(.methodResponses[3][1].list // [])[] | select(.address == $r) | .address')" ]; then
    ok "La red interna $INTERNAL_SUBNET está exenta del bloqueo automático."
  else
    aviso "Falta la exención de $INTERNAL_SUBNET: los fallos de contraseña del webmail acabarían bloqueándolo. Aplica los ajustes de Mailway (sudo mailway update -y --reaplicar)."
    incidencias=$((incidencias + 1))
  fi
  if [ "$(campo_json '.methodResponses[1][1].list[0] | .useXForwarded == true or (.clientIpSource == "xForwardedFor" and ((.forwardedHops // 1) == 1))')" = true ]; then
    ok "El motor toma la IP real de X-Forwarded-For (detrás de Traefik)."
  else
    aviso "El motor no usa X-Forwarded-For: un escáner que pase por Traefik bloquearía la IP de Traefik. Aplica los ajustes de Mailway (sudo mailway update -y --reaplicar)."
    incidencias=$((incidencias + 1))
  fi
  if [ -n "$(campo_json '(.methodResponses[5][1].list // [])[] | select(.protocol == "smtp" and ((.implicitTls // .tlsImplicit) | not) and ((.bind // {}) | keys | any(endswith(":587")))) | .protocol')" ]; then
    if puerto_abierto_motor mailway-mail 587; then
      ok "Envío por 587 con STARTTLS disponible."
    else
      aviso "El 587 está en los ajustes del motor, pero no escucha hasta reiniciarlo: docker restart mailway-mail"
      incidencias=$((incidencias + 1))
    fi
  else
    aviso "El motor no escucha en 587 (STARTTLS), que usan la API de envío, Skyway y los programas de correo. Aplica los ajustes de Mailway (sudo mailway update -y --reaplicar)."
    incidencias=$((incidencias + 1))
  fi
  # Un comodín (*.dominio) también cubre el nombre del servidor.
  certificado=$(campo_json --arg n "$MAIL_HOSTNAME" '(.methodResponses[0][1].list[0].defaultCertificateId // "") as $d | (.methodResponses[7][1].list // [])[] | select(.id == $d) | ((.subjectAlternativeNames // {}) | if type == "object" then keys else . end | any(. as $s | $s == $n or (($s | startswith("*.")) and ($s[2:] == ($n | sub("^[^.]+[.]"; "")))))) as $cubre | "\(if $cubre then "para \($n)" else "de otro nombre" end), válido hasta \(.notValidAfter)"')
  if [ -n "$certificado" ]; then
    info "Certificado: el de Traefik, que mantiene el extractor (perfil tls); $certificado."
  else
    aviso "El motor no tiene certificado por defecto y sirve uno autofirmado: lo pone el extractor del certificado (perfil tls; sección 5.2 de docs/DESPLIEGUE-SKYWAY.md)."
    if [ "$TOLERAR_CERTIFICADO" = 1 ]; then
      info "No impide la migración: el motor anterior tampoco servía un certificado válido."
    else
      incidencias=$((incidencias + 1))
    fi
  fi
  if bulwark_activo; then
    # Bulwark comprueba las contraseñas en https://MAIL_HOSTNAME por la red
    # interna: el 443 del motor (con su certificado; lo mira comprobar_instalacion).
    if [ -n "$(campo_json '(.methodResponses[5][1].list // [])[] | select(.protocol == "http" and (.implicitTls // .tlsImplicit) == true and ((.bind // {}) | keys | any(endswith(":443")))) | .protocol')" ]; then
      ok "El motor sirve HTTPS en su 443 interno, el que usa Bulwark para comprobar contraseñas."
    else
      aviso "El motor no escucha HTTPS en su 443 interno: Bulwark no puede comprobar las contraseñas por la red exenta (sus comprobaciones dan «inconclusive»)."
      incidencias=$((incidencias + 1))
    fi
  fi
  # Sin fecha de fin, 36 mensajes a direcciones que no existen cierran para
  # siempre la IP de quien los envía (un servidor de Google, por ejemplo). La
  # pone el panel al arrancar y la revisa cada hora: recién actualizado puede
  # faltar unos minutos, así que no se cuenta como incidencia.
  if [ "$(campo_json '.methodResponses[8][1].list[0] | [.authBanPeriod, .abuseBanPeriod, .loiterBanPeriod, .scanBanPeriod] | all(. != null)')" = true ]; then
    ok "Los bloqueos automáticos de direcciones IP del motor caducan."
  else
    aviso "Los bloqueos automáticos de direcciones IP del motor no tienen fecha de fin. El panel la añade automáticamente en su próxima revisión (cada hora). Si este aviso continúa, revisa Avisos en el panel."
  fi
  return "$incidencias"
}

# --comprobar: diagnóstico de solo lectura. Hace una sola petición
# autenticada a la API del motor: cada contraseña incorrecta cuenta para su
# bloqueo automático.
comprobar_instalacion() {
  local fallos=0 c extractor respuesta nombre serie contenedores=(mailway-mail mailway-mail-gw mailway-dns mailway-webmail) panel="" solo_motor=0 avisos
  if [ "${MAILWAY_COMPROBAR_SOLO_MOTOR:-0}" = 1 ]; then solo_motor=1; fi
  if [ "$solo_motor" = 0 ]; then
    panel=$(panel_de_la_comprobacion)
    if [ -n "$panel" ]; then contenedores+=("$panel"); fi
  fi
  if bulwark_activo; then contenedores+=(mailway-bulwark mailway-bulwark-gw); fi
  if traslado_activo; then contenedores+=(mailway-traslado-salida mailway-traslado); fi

  titulo "Contenedores"
  if [ "$solo_motor" = 0 ] && [ -z "$panel" ]; then
    aviso_sin_contenedor_del_panel
    fallos=$((fallos + 1))
  fi
  for c in "${contenedores[@]}"; do
    comprobar_contenedor "$c" || fallos=$((fallos + 1))
  done
  extractor=$(estado_contenedor mailway-certs-dumper)
  if [ "$extractor" = ausente ]; then
    info "Extractor del certificado (perfil tls): no está en marcha; solo hace falta si el motor usa el certificado de Traefik."
  fi

  titulo "Motor de correo ($(nombre_motor "$MOTOR"))"
  serie=$(serie_de_imagen "$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail 2>/dev/null || true)")
  if [ -n "$serie" ] && [ "$serie" != "$MOTOR" ]; then
    aviso "deploy/.env dice $(nombre_motor "$MOTOR"), pero el contenedor mailway-mail ejecuta $(nombre_motor "$serie"): repite sudo mailway update -y --reaplicar."
    fallos=$((fallos + 1))
  fi
  if [ "$MOTOR" = "$MOTOR_015" ]; then aviso_fin_soporte_015; fi
  if motor_jmap; then
    if [ "$(estado_contenedor mailway-mail)" = healthy ]; then
      comprobar_motor_016 || fallos=$((fallos + $?))
    else
      info "El motor no está sano: no se consulta su API."
    fi
  elif [ "$(estado_contenedor mailway-mail)" = healthy ]; then
    respuesta=$(motor_api GET "/api/settings/keys?keys=server.hostname,server.allowed-ip.$INTERNAL_SUBNET,acme.mailway.directory,certificate.mailway.cert,certificate.default.cert" 2>/dev/null || true)
    if ! printf '%s' "$respuesta" | grep -q '"data"'; then
      if printf '%s' "$respuesta" | grep -Eq '"status": *40[13]'; then
        aviso "El motor rechaza la contraseña de administración de $ENV_FILE (STALWART_ADMIN_PASSWORD). No se reintenta."
      else
        aviso "La API de gestión del motor no responde por la red interna. Revisa: docker logs mailway-mail"
      fi
      fallos=$((fallos + 1))
    else
      nombre=$(printf '%s' "$respuesta" | jqr -r '.data["server.hostname"] // empty' 2>/dev/null || true)
      if [ "$nombre" = "$MAIL_HOSTNAME" ]; then
        ok "Nombre del servidor: $MAIL_HOSTNAME."
      else
        aviso "El motor se identifica como «${nombre:-sin nombre}», no como $MAIL_HOSTNAME: aplica los ajustes recomendados (Ajustes → Servidor de correo)."
        fallos=$((fallos + 1))
      fi
      if printf '%s' "$respuesta" | grep -Fq "\"server.allowed-ip.$INTERNAL_SUBNET\""; then
        ok "La red interna $INTERNAL_SUBNET está exenta del bloqueo automático."
      else
        aviso "Falta la exención de $INTERNAL_SUBNET: los fallos de contraseña del webmail acabarían bloqueándolo. Aplica los ajustes recomendados."
        fallos=$((fallos + 1))
      fi
      if printf '%s' "$respuesta" | grep -q '"acme.mailway.directory"'; then
        info "Certificado: Let's Encrypt emitido por el propio motor (ACME)."
      elif printf '%s' "$respuesta" | grep -q '"certificate.mailway.cert"'; then
        info "Certificado: el de Traefik, que mantiene el extractor (perfil tls)."
      elif printf '%s' "$respuesta" | grep -q '"certificate.default.cert"'; then
        info "Certificado: configurado manualmente en el motor."
      else
        aviso "El motor no tiene ningún certificado configurado y sirve uno autofirmado (sección 5 de docs/DESPLIEGUE-SKYWAY.md)."
        fallos=$((fallos + 1))
      fi
    fi
  else
    info "El motor no está sano: no se consulta su API."
  fi

  titulo "Resolutor DNS del motor (filtro de correo no deseado)"
  comprobar_resolutor || fallos=$((fallos + 1))

  titulo "Certificado público de IMAP y SMTP"
  if [ "$(estado_contenedor mailway-webmail)" = healthy ]; then
    # Se verifica desde el webmail, por la red interna y con el nombre público
    # (SNI): es el mismo certificado que ven los programas de correo.
    if ! ejecutar_comprobacion docker exec -u www-data mailway-webmail php "$COMPROBAR_PHP" certificado "$MAIL_HOSTNAME"; then
      if [ "$TOLERAR_CERTIFICADO" = 1 ]; then
        info "No impide la migración: el motor anterior tampoco servía un certificado válido."
      else
        fallos=$((fallos + 1))
      fi
    fi
    titulo "Webmail"
    ejecutar_comprobacion docker exec -u www-data mailway-webmail php "$COMPROBAR_PHP" conexion ||
      fallos=$((fallos + 1))
    info "Prueba de acceso real con un buzón: sudo bash deploy/instalar.sh --probar-acceso"
    if [ "$solo_motor" = 0 ]; then
      titulo "Panel"
      comprobar_enlace_panel || fallos=$((fallos + 1))
    fi
  else
    info "Se comprueba desde el webmail, que no está en marcha."
  fi

  if [ "$extractor" != ausente ]; then
    titulo "Extractor del certificado (perfil tls)"
    if ! ejecutar_comprobacion docker exec mailway-certs-dumper python /app/extractor.py estado; then
      if [ "$TOLERAR_CERTIFICADO" = 1 ]; then
        info "No impide la migración: el motor anterior tampoco servía un certificado válido."
      else
        fallos=$((fallos + 1))
      fi
    fi
  fi

  comprobar_bulwark_diagnostico || fallos=$((fallos + $?))
  if [ "$solo_motor" = 0 ] && [ -n "$(leer_env MAILWAY_ADOPCION_PENDIENTE)" ]; then
    titulo "Identidad del servidor"
    comprobar_identidad_adoptada || fallos=$((fallos + 1))
  fi
  if [ "$solo_motor" = 0 ]; then
    if [ "$CON_SKYWAY" = 1 ]; then
      titulo "Traefik de Skyway"
      comprobar_traefik || fallos=$((fallos + 1))
    fi
    titulo "DNS público, PTR y puerto 25 de salida"
    comprobar_desde_internet
    if [ "$INTERNET_SOLO_AVISOS" = 0 ]; then
      fallos=$((fallos + INCIDENCIAS_INTERNET))
    elif [ "$INCIDENCIAS_INTERNET" -gt 0 ]; then
      info "No impiden la migración: no dependen de la versión del motor."
    fi
  fi

  titulo "Resultado"
  if [ "$fallos" = 0 ]; then
    if [ "$solo_motor" = 1 ]; then
      ok "Todo correcto en el motor, el webmail y el extractor (MAILWAY_COMPROBAR_SOLO_MOTOR=1: sin el panel, Traefik ni las comprobaciones desde Internet)."
    elif [ "$INTERNET_SOLO_AVISOS" = 1 ] && [ "$INCIDENCIAS_INTERNET" -gt 0 ]; then
      if [ "$INCIDENCIAS_INTERNET" = 1 ]; then avisos="Queda 1 aviso"; else avisos="Quedan $INCIDENCIAS_INTERNET avisos"; fi
      ok "Todo correcto en el motor, el webmail, el panel y Traefik. $avisos del DNS público, el PTR o el puerto 25 (arriba), que no dependen del motor: corrígelos y repite sudo mailway comprobar."
    else
      ok "Todo correcto. Quedan fuera los puertos de entrada vistos desde Internet, las listas negras y la entrega a otros servidores (sección 12.1 de docs/DESPLIEGUE-SKYWAY.md)."
    fi
    return 0
  fi
  if [ "$fallos" = 1 ]; then
    aviso "1 comprobación con incidencias (detalle arriba)."
  else
    aviso "$fallos comprobaciones con incidencias (detalle arriba)."
  fi
  return 1
}

# Parte de --comprobar sobre Bulwark (solo si está activo; sin credenciales):
# la salud a través de su pasarela, el certificado de MAIL_HOSTNAME que ve en
# el 443 interno del motor y sus secretos. Devuelve el número de incidencias.
comprobar_bulwark_diagnostico() {
  local incidencias=0 salida sesion
  if ! bulwark_activo; then
    if docker inspect --type container mailway-bulwark >/dev/null 2>&1; then
      titulo "Bulwark"
      aviso "Bulwark está desactivado, pero su contenedor sigue: lo retira sudo mailway update -y --reaplicar."
    fi
    return 0
  fi
  titulo "Bulwark"
  sesion=$(leer_env BULWARK_SESSION_SECRET)
  if [ "${#sesion}" -lt 32 ] || [ -z "$(leer_env BULWARK_ADMIN_PASSWORD)" ]; then
    aviso "Faltan los secretos de Bulwark en $ENV_FILE (o BULWARK_SESSION_SECRET tiene menos de 32 caracteres): repite sudo mailway bulwark on."
    incidencias=$((incidencias + 1))
  fi
  if [ "$(estado_contenedor mailway-bulwark-gw)" = healthy ] && [ "$(estado_contenedor mailway-bulwark)" = healthy ]; then
    if salida=$(docker exec mailway-bulwark-gw wget -qO- -T 10 http://127.0.0.1:8080/api/health 2>&1) &&
      [[ $salida == *'"healthy"'* ]]; then
      ok "Bulwark responde a través de su pasarela."
    else
      aviso "Bulwark no responde a través de su pasarela (${salida:0:200}). Revisa: docker logs mailway-bulwark-gw"
      incidencias=$((incidencias + 1))
    fi
    # El certificado del 443 interno del motor, verificado como lo hace Bulwark
    # (con sus CA y por el nombre público, que apunta a la IP interna).
    if salida=$(docker exec -e MW_NOMBRE="$MAIL_HOSTNAME" mailway-bulwark node -e '
const tls = require("tls"); const n = process.env.MW_NOMBRE;
const s = tls.connect({ host: n, port: 443, servername: n, timeout: 8000 }, () => {
  if (s.authorized) { console.log("OK"); } else { console.log("FALLO: " + s.authorizationError); process.exitCode = 1; }
  s.end();
});
s.on("timeout", () => { console.log("FALLO: sin respuesta"); process.exit(1); });
s.on("error", (e) => { console.log("FALLO: " + e.message); process.exit(1); });' 2>&1) && [ "$salida" = OK ]; then
      ok "Bulwark verifica el certificado de $MAIL_HOSTNAME en el 443 interno del motor."
    else
      aviso "Bulwark no puede verificar el certificado de $MAIL_HOSTNAME en el 443 interno del motor (${salida:0:200}): sus comprobaciones de contraseña dan «inconclusive». Lo pone el extractor (perfil tls)."
      incidencias=$((incidencias + 1))
    fi
  fi
  return "$incidencias"
}

# --probar-acceso: un inicio de sesión real desde el webmail, con la
# biblioteca IMAP de Roundcube, y la apertura de la bandeja de entrada.
probar_acceso() {
  titulo "Prueba de acceso a un buzón desde el webmail"
  if [ "$(estado_contenedor mailway-webmail)" != healthy ]; then
    fallo "El webmail (mailway-webmail) no está en marcha y sano. Revisa: sudo bash deploy/instalar.sh --comprobar"
  fi
  local correo="" clave="" salida codigo=0
  if [ -t 0 ]; then
    info "Se hace un único intento: cada contraseña incorrecta cuenta para el bloqueo automático del"
    info "motor. La contraseña no se muestra, no se guarda y no queda en el historial."
    read -r -p "   Dirección del buzón: " correo || true
    IFS= read -r -s -p "   Contraseña: " clave || true
    printf '\n'
  else
    # Sin terminal (p. ej. la CI): dirección y contraseña en dos líneas.
    IFS= read -r correo || true
    IFS= read -r clave || true
  fi
  correo=$(printf '%s' "$correo" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
  coincide "$correo" '^[^@[:space:][:cntrl:]]+@[a-z0-9.-]+\.[a-z0-9-]{2,}$' ||
    fallo "«$correo» no es una dirección de correo."
  [ -n "$clave" ] || fallo "No se ha indicado la contraseña."
  if tiene_control "$clave"; then
    clave=""
    fallo "La contraseña contiene caracteres de control."
  fi
  # La contraseña viaja por la entrada estándar del contenedor: printf es
  # interno de bash, así que no aparece en la lista de procesos ni en argumentos.
  salida=$(printf '%s\n%s\n' "$correo" "$clave" |
    docker exec -i -u www-data mailway-webmail php "$COMPROBAR_PHP" acceso 2>&1) || codigo=$?
  clave=""
  printf '%s\n' "$salida" | mostrar_resultado
  return "$codigo"
}

# ------------------------------------------------------------------ main --

main() {
  printf '%sInstalador de Mailway %s%s\n' "$C_TIT" "$VERSION_INSTALADOR" "$C_0"
  if [ "$MIGRAR_MOTOR" = 1 ]; then
    migrar_motor
    exit 0
  fi
  if [ "$REVERTIR_MOTOR" = 1 ]; then
    revertir_motor
    exit 0
  fi
  if [ "$RETIRAR_MOTOR_ANTERIOR" = 1 ]; then
    retirar_motor_anterior
    exit 0
  fi
  if [ "$EMPAREJAR" = 1 ]; then
    info "Emparejado del panel con Skyway (configuración de deploy/.env)."
    if emparejar_solo; then exit 0; fi
    exit 1
  fi
  if [ "$BULWARK_ORDEN" = estado ]; then
    preparar_diagnostico
    if estado_bulwark; then exit 0; fi
    exit 1
  fi
  if [ -n "$BULWARK_ORDEN" ]; then cambiar_bulwark "$BULWARK_ORDEN"; fi
  if [ "$TRASLADO_ORDEN" = estado ]; then
    preparar_diagnostico
    if estado_traslado; then exit 0; fi
    exit 1
  fi
  if [ -n "$TRASLADO_ORDEN" ]; then cambiar_traslado "$TRASLADO_ORDEN"; fi
  if [ "$COMPROBAR" = 1 ] || [ "$PROBAR_ACCESO" = 1 ]; then
    preparar_diagnostico
    if [ "$CON_SKYWAY" = 1 ]; then info "Modo: junto a Skyway."; else info "Modo: instalación autónoma (sin Skyway)."; fi
    if [ "$COMPROBAR" = 1 ]; then
      if comprobar_instalacion; then exit 0; fi
    elif probar_acceso; then
      exit 0
    fi
    exit 1
  fi
  # La actualización mantiene el modo con el que se instaló. Los deploy/.env
  # anteriores a la 1.0 no lo guardan: solo la instalación autónoma tiene el
  # contenedor mailway-panel (con Skyway, el panel es skyway-<proyecto>-panel).
  if [ "$ACTUALIZAR" = 1 ]; then
    case "$(leer_env MAILWAY_INSTALACION)" in
      autonoma) CON_SKYWAY=0 ;;
      '') if docker inspect mailway-panel >/dev/null 2>&1; then CON_SKYWAY=0; fi ;;
    esac
  fi
  if [ "$CON_SKYWAY" = 1 ]; then info "Modo: junto a Skyway."; else info "Modo: instalación autónoma (sin Skyway)."; fi
  if [ "$ACTUALIZAR" = 1 ]; then info "Actualización: se reutiliza deploy/.env sin preguntas."; fi

  comprobaciones_previas
  detectar_panel_existente
  recoger_datos
  migrar_instalacion_anterior
  elegir_motor
  preparar_secretos
  preparar_bulwark
  preparar_traslado

  USAR_PROXY_PROPIO=0
  if [ "$CON_SKYWAY" = 0 ]; then
    if puerto_ocupado_por_otro 80 || puerto_ocupado_por_otro 443; then
      aviso "Los puertos 80/443 están ocupados: no se pone en marcha el Traefik propio."
    else
      USAR_PROXY_PROPIO=1
    fi
  fi

  PANEL_INTERNAL_URL=$(leer_env MAILWAY_PANEL_INTERNAL_URL)
  if ! coincide "$PANEL_INTERNAL_URL" '^http://[a-z0-9][a-z0-9_.-]*:[0-9]{1,5}$'; then PANEL_INTERNAL_URL=""; fi
  if [ "$CON_SKYWAY" = 0 ]; then PANEL_INTERNAL_URL="http://mailway-panel:4100"; fi
  if [ -z "$PANEL_INTERNAL_URL" ] && [ -n "$PANEL_EXISTENTE_CONTENEDOR" ]; then
    PANEL_INTERNAL_URL="http://$PANEL_EXISTENTE_CONTENEDOR:4100"
  fi
  # El nombre por defecto puede ser el de un cliente (un proyecto suyo con el
  # slug «mailway»): el webmail le mandaría las contraseñas que se cambian
  # hasta que desplegar_en_skyway lo corrija. Mientras, a ninguna parte.
  if [ -z "$PANEL_INTERNAL_URL" ] && [ "$CON_SKYWAY" = 1 ] && contenedor_de_cliente skyway-mailway-panel; then
    PANEL_INTERNAL_URL="http://panel-pendiente.invalid:4100"
  fi
  PANEL_INTERNAL_URL=${PANEL_INTERNAL_URL:-http://skyway-mailway-panel:4100}

  escribir_env
  configurar_cloudflare
  esperar_dns
  comprobar_ptr
  levantar_servicios
  configurar_motor
  if [ "$CON_SKYWAY" = 0 ]; then
    # El panel adopta antes los nombres o la IP nuevos de deploy/.env: los
    # ajustes del motor se aplican con el nombre que tenga el panel.
    adoptar_identidad_en_panel mailway-panel
    if motor_jmap; then aplicar_ajustes_mailway mailway-panel; fi
    conectar_cloudflare_autonoma
  fi

  if [ "$CON_SKYWAY" = 1 ]; then
    desplegar_en_skyway
    # El complemento de contraseña del webmail llama al panel por dentro.
    if [ -n "$PANEL_CONTENEDOR" ] && [ "http://$PANEL_CONTENEDOR:4100" != "$PANEL_INTERNAL_URL" ]; then
      PANEL_INTERNAL_URL="http://$PANEL_CONTENEDOR:4100"
      escribir_env
      compose_q up -d mailway-webmail
      if traslado_activo; then compose_q up -d mailway-traslado-salida; fi
      ok "Webmail enlazado con el panel ($PANEL_INTERNAL_URL)."
    fi
    configurar_proveedor_traefik
    # Antes del emparejado: aplica en el motor los ajustes recomendados con
    # el nombre que tenga el panel, que debe ser ya el nuevo.
    adoptar_identidad_en_panel "$PANEL_CONTENEDOR"
    # Lo último que puede fallar: así la contraseña del administrador que
    # crea el emparejado llega al resumen sin que nada la interrumpa.
    emparejar_al_terminar
    # Con Stalwart 0.16, los ajustes de Mailway en el motor los aplica el
    # panel con su herramienta del motor, que necesita la puesta en marcha
    # del panel: la hace el emparejado. Nunca interrumpe la instalación.
    if motor_jmap; then aplicar_ajustes_mailway "${PANEL_CONTENEDOR:-$(contenedor_panel_conocido)}"; fi
    conectar_cloudflare_junto_a_skyway
    conectar_cloudflare_en_skyway
    revocar_token_temporal_skyway
  fi
  # Bulwark desactivado: fuera sus contenedores, si quedan, cuando el panel
  # ya no lo ofrece (autónoma: recreado sin sus variables al levantar los
  # servicios; junto a Skyway, redesplegado arriba).
  if ! bulwark_activo; then retirar_bulwark; fi
  if ! traslado_activo; then retirar_traslado; fi

  # Orden «mailway» (update, comprobar…) en el PATH para las próximas veces.
  bash "$DEPLOY_DIR/mailway.sh" instalar-comando || true

  resumen
}

main
