#!/usr/bin/env bash
# ============================================================================
# Copias externas: la parte de Mailway
# ----------------------------------------------------------------------------
# Las copias de seguridad externas (S3, cifradas) las hace Skyway con
# «sudo skyway copias» (scripts/copias/copias.sh de su repositorio). Skyway
# localiza Mailway por el enlace /usr/local/bin/mailway o por la etiqueta de
# Compose del contenedor mailway-mail y llama a este fichero, que dice qué hay
# que copiar de Mailway y cómo pararlo, arrancarlo y volver a aplicarlo al
# restaurar. Cada repositorio declara lo suyo: cuando Mailway añade un
# volumen, su regla va aquí, y deploy/prueba-copias.sh (en la CI) falla si
# algún volumen de los compose se queda sin ella.
#
#   bash deploy/copias.sh inventario [--env FICHERO]   # qué copiar: una línea JSON, sin secretos
#   bash deploy/copias.sh parar                         # detiene la pila de correo
#   bash deploy/copias.sh arrancar                      # la vuelve a levantar tal cual
#   bash deploy/copias.sh reaplicar [--ip IPv4]         # instalar.sh --actualizar sin preguntas
#   bash deploy/copias.sh mantenimiento on|off          # avisa al panel de que el motor se para un momento
#   bash deploy/copias.sh almacen preparar|rehacer|terminar|volver  # quita de los ficheros del motor el correo ya eliminado
#
# inventario lee deploy/.env (o el de --env) y los compose, sin red y sin
# Docker; si Docker responde, añade lo que ve: los contenedores que existen
# (también el del panel), los volúmenes que faltan, los de intentos de
# migración del motor (0.16 y 1.x), el estado de stalwart-migrate y los del
# proyecto que no tienen regla. De deploy/.env
# solo salen su ruta y nombres de volúmenes: ningún valor secreto. Cada
# volumen lleva su consistencia, lo que hace la copia en su segunda pasada
# (la primera es siempre en caliente; la segunda solo lee lo que ha cambiado):
#   parar        detiene sus contenedores: el motor (RocksDB solo se copia
#                íntegra con la base cerrada);
#   pausar       los congela con «docker pause»: las bases SQLite del
#                webmail, del panel autónomo y de Bulwark, y el acme.json del
#                Traefik propio;
#   en-caliente  nadie lo usa (o solo lo lee).
# La regla de cada volumen está en regla_volumen; la de los que no salen de
# los compose (el estado de stalwart-migrate y los restos de migraciones), en
# volumenes_fuera_de_compose, y los ficheros que se copian, en
# ficheros_con_estado. Los volúmenes salen de docker-compose.mail.yml (o
# del autónomo) y de motor/<serie>/compose.yml de cada serie de Stalwart
# (0.15, 0.16 y 1.x); la pasarela del motor (motor/pasarela) solo monta su
# configuración, que está en git.
#
# parar y arrancar usan el compose, los perfiles y el motor que usa el
# instalador (su función compose), con «stop» y «start»: no recrean ni borran
# ningún contenedor. reaplicar es «instalar.sh --actualizar» desatendido,
# como en «mailway update --auto», con MAILWAY_IP si se indica --ip (al
# restaurar en un servidor con otra IP). mantenimiento pone el panel en su modo
# mantenimiento (tools/motor.js) mientras la copia tiene el motor parado unos
# segundos: así su vigilante no lo toma por una caída.
#
# Códigos de salida:
#   0  hecho;
#   1  no se ha podido (el motivo, en la salida de errores);
#   2  uso incorrecto;
#   3  (arrancar) faltan contenedores o el del motor no corresponde a
#      deploy/.env (p. ej. tras restaurar una copia de antes de migrar el
#      motor): hay que aplicar la configuración con «reaplicar». Si lo que no
#      cuadra es el motor, no se arranca nada; si solo faltan otros, se
#      arranca lo que existe.
#
# Lo poco que comparte con instalar.sh y mailway.sh (leer deploy/.env, el
# modo de la instalación, el motor, el contenedor del panel y la cerradura)
# está repetido aquí a propósito: los dos ejecutan su orden al cargarse y no
# se pueden incluir, y este fichero tiene que funcionar solo y sin Docker. Los
# nombres de los volúmenes y la imagen del motor no se repiten: salen de los
# compose, que son la referencia.
# ============================================================================
set -euo pipefail

SCRIPT="$(readlink -f "${BASH_SOURCE[0]}")"
DEPLOY_DIR="$(cd "$(dirname "$SCRIPT")" && pwd -P)"
RAIZ="$(cd "$DEPLOY_DIR/.." && pwd -P)"
ENV_FILE="${MAILWAY_ENV_FILE:-$DEPLOY_DIR/.env}"
COMPOSE_MAIL="$DEPLOY_DIR/docker-compose.mail.yml"
COMPOSE_SOLO="$DEPLOY_DIR/docker-compose.standalone.yml"
# Nombre fijo de los compose («name: mailway»): el proyecto de Compose de sus
# contenedores y volúmenes.
PROYECTO=mailway
MOTOR_015=stalwart-0.15
MOTOR_016=stalwart-0.16
MOTOR_1=stalwart-1
# Sello de los volúmenes que crean las órdenes del motor (AAAAMMDD-HHMMSS).
SELLO_RE='[0-9]{8}-[0-9]{6}'
# Contenedores de la pila en el orden en que se listan (y se arrancan sus
# servicios): primero el motor, del que dependen los demás, su pasarela y su
# resolutor DNS (mailway-dns), como en la comprobación del instalador.
ORDEN_CONTENEDORES=(mailway-mail mailway-mail-gw mailway-dns mailway-webmail mailway-certs-dumper
  mailway-bulwark mailway-bulwark-gw mailway-traslado-salida mailway-traslado mailway-panel mailway-proxy)

# Estado de la ejecución (ver cargar_configuracion).
CON_DOCKER=0
MODO=""
MOTOR=""
COMPOSE=""
BULWARK_ACTIVO=0
BULWARK_USADO=0
# «nombre|proyecto|oneoff|servicio» de cada contenedor (también los parados)
# y «nombre|proyecto» de cada volumen: una consulta a Docker de cada.
DOCKER_CONTENEDORES=""
DOCKER_VOLUMENES=""
# Volúmenes de los compose (el del modo y los del motor de cada serie): clave
# de «volumes:», nombre con deploy/.env aplicado y fichero del que sale.
CLAVES=()
NOMBRES=()
ORIGENES=()
# Inventario: objetos JSON de los volúmenes (los del motor en uso, primero:
# datos y configuración) y de los ignorados, y los nombres ya clasificados.
VOL_DATOS=()
VOL_CONFIG=()
VOL_RESTO=()
IGNORADOS=()
VISTOS=" "

# ------------------------------------------------------------------ salida --

info() { printf '%s\n' "$*"; }
aviso() { printf 'Aviso: %s\n' "$*" >&2; }
fallo() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
# Sale con 3: hay que aplicar la configuración con «reaplicar».
pide_reaplicar() {
  printf 'Error: %s\n' "$*" >&2
  exit 3
}
USO="Uso: bash deploy/copias.sh inventario [--env FICHERO] | parar | arrancar | reaplicar [--ip IPv4] | mantenimiento on|off | almacen preparar|rehacer|terminar|volver"
mal_uso() {
  printf 'Error: %s\n%s\n' "$1" "$USO" >&2
  exit 2
}

ayuda() {
  cat <<'AYUDA'
Copias externas de Mailway (las hace Skyway: sudo skyway copias)

Uso: bash deploy/copias.sh <orden>

  inventario [--env FICHERO]  Qué copiar de Mailway y cómo, en una línea JSON y sin
                              secretos. Funciona sin Docker; con Docker, añade lo que ve.
  parar                       Detiene la pila de correo (motor, pasarela, resolutor DNS,
                              webmail, extractor y Bulwark; en la instalación autónoma,
                              también el panel y su Traefik) sin borrar ningún contenedor.
  arrancar                    La vuelve a levantar tal cual, sin recrear nada.
  reaplicar [--ip IPv4]       Aplica deploy/.env con instalar.sh --actualizar, sin
                              preguntas (tras restaurar en un servidor nuevo; --ip, con
                              su IP pública).
  mantenimiento on|off        Pone (o quita) el panel en modo mantenimiento mientras la
                              copia para el motor: su vigilante no avisa de una caída.
                              Si ya lo estaba (un cambio de motor), no lo toca.
  almacen preparar|rehacer|terminar|volver
                              Rehace el almacén de Stalwart 1.x para que los buzones
                              eliminados dejen de estar en sus ficheros: antes de copiar,
                              con el motor parado y al arrancarlo. Solo si hace falta.

Códigos de salida: 0 hecho; 1 no se ha podido (el motivo, en la salida de errores);
2 uso incorrecto; 3 (arrancar) faltan contenedores o el del motor no corresponde a
deploy/.env: aplica la configuración con «reaplicar».
AYUDA
}

# ------------------------------------------------------------ deploy/.env --

# Valor de CLAVE en deploy/.env sin ejecutarlo (quita las comillas
# envolventes), como leer_env de instalar.sh y leer_clave de mailway.sh.
leer_env() {
  local linea valor
  [ -r "$ENV_FILE" ] || return 0
  linea=$(grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 || true)
  valor=${linea#*=}
  case "$valor" in
    \'*\') valor=${valor:1:${#valor}-2} ;;
    \"*\") valor=${valor:1:${#valor}-2} ;;
  esac
  printf '%s' "$valor"
}

# ¿Tiene deploy/.env alguna de estas claves con valor? Sin leer el valor:
# algunas son secretos y no hace falta tenerlos en ninguna variable.
#   hay_valor CLAVE [CLAVE…]
hay_valor() {
  local claves
  claves=$(
    IFS='|'
    printf '%s' "$*"
  )
  grep -qE "^($claves)=['\"]?[^'\"[:space:]]" "$ENV_FILE" 2>/dev/null
}

ruta_absoluta() { printf '%s/%s' "$(cd "$(dirname "$1")" && pwd -P)" "$(basename "$1")"; }

# Nombre válido para Docker (volúmenes y contenedores). Es lo que acaba en
# rutas y órdenes de quien copia: nada de barras ni espacios.
nombre_docker_valido() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]+$ ]]; }

# ----------------------------------------------------------------- Docker --

docker_responde() {
  command -v docker >/dev/null 2>&1 || return 1
  if command -v timeout >/dev/null 2>&1; then
    timeout 30 docker info >/dev/null 2>&1
  else
    docker info >/dev/null 2>&1
  fi
}

cargar_docker() {
  DOCKER_CONTENEDORES=$(docker ps -a --format \
    '{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.oneoff"}}|{{.Label "com.docker.compose.service"}}' 2>/dev/null) ||
    fallo "Docker no ha podido listar los contenedores."
  DOCKER_VOLUMENES=$(docker volume ls --format '{{.Name}}|{{.Label "com.docker.compose.project"}}' 2>/dev/null) ||
    fallo "Docker no ha podido listar los volúmenes."
}

existe_contenedor() {
  local nombre
  while IFS='|' read -r nombre _; do
    if [ -n "$nombre" ] && [ "$nombre" = "$1" ]; then return 0; fi
  done <<<"$DOCKER_CONTENEDORES"
  return 1
}

existe_volumen() {
  local nombre
  while IFS='|' read -r nombre _; do
    if [ -n "$nombre" ] && [ "$nombre" = "$1" ]; then return 0; fi
  done <<<"$DOCKER_VOLUMENES"
  return 1
}

# Contenedores del proyecto (sin los de «compose run»), uno por línea.
contenedores_del_proyecto() {
  local nombre proyecto oneoff servicio
  while IFS='|' read -r nombre proyecto oneoff servicio; do
    if [ -n "$nombre" ] && [ "$proyecto" = "$PROYECTO" ] && [ "$oneoff" != True ]; then printf '%s\n' "$nombre"; fi
  done <<<"$DOCKER_CONTENEDORES"
}

# Servicio de Compose de un contenedor del proyecto (vacío si no lo es).
servicio_de() {
  local nombre proyecto oneoff servicio
  while IFS='|' read -r nombre proyecto oneoff servicio; do
    if [ "$nombre" = "$1" ] && [ "$proyecto" = "$PROYECTO" ] && [ "$oneoff" != True ]; then
      printf '%s' "$servicio"
      return 0
    fi
  done <<<"$DOCKER_CONTENEDORES"
}

# ¿Está $1 entre los demás argumentos?
en_lista() {
  local buscado=$1 e
  shift
  for e in "$@"; do
    if [ "$e" = "$buscado" ]; then return 0; fi
  done
  return 1
}

# Los contenedores de la entrada en el orden de ORDEN_CONTENEDORES y, detrás,
# los demás por orden alfabético.
ordenar_contenedores() {
  local -a hay=()
  local c
  mapfile -t hay
  for c in "${ORDEN_CONTENEDORES[@]}"; do
    if en_lista "$c" ${hay[@]+"${hay[@]}"}; then printf '%s\n' "$c"; fi
  done
  while IFS= read -r c; do
    if [ -n "$c" ] && ! en_lista "$c" "${ORDEN_CONTENEDORES[@]}"; then printf '%s\n' "$c"; fi
  done < <(printf '%s\n' ${hay[@]+"${hay[@]}"} | LC_ALL=C sort -u)
}

# ---------------------------------------------------------- configuración --

# Modo de la instalación, como lo decide el instalador: el de deploy/.env y,
# en los anteriores a la 1.0 (sin MAILWAY_INSTALACION), autónoma si existe el
# contenedor mailway-panel.
modo_instalacion() {
  case "$(leer_env MAILWAY_INSTALACION)" in
    autonoma) printf 'autonoma' ;;
    '') if [ "$CON_DOCKER" = 1 ] && existe_contenedor mailway-panel; then printf 'autonoma'; else printf 'skyway'; fi ;;
    *) printf 'skyway' ;;
  esac
}

# Motor de la instalación, como motor_configurado de instalar.sh: el de
# deploy/.env; sin él (instalaciones de antes de la 0.16), el de la imagen
# del contenedor del motor (serie_de_imagen) y, si no lo hay, la 0.15.
motor_configurado() {
  local m
  m=$(leer_env MAILWAY_MOTOR)
  case "$m" in
    "$MOTOR_015" | "$MOTOR_016" | "$MOTOR_1")
      printf '%s' "$m"
      return 0
      ;;
    '') ;;
    *) aviso "MAILWAY_MOTOR de $ENV_FILE no es $MOTOR_1, $MOTOR_016 ni $MOTOR_015: se toma el motor del contenedor (o, sin él, la 0.15), como el instalador." ;;
  esac
  if [ "$CON_DOCKER" = 1 ] && existe_contenedor mailway-mail; then
    case "$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail 2>/dev/null || true)" in
      *stalwart:v0.16*)
        printf '%s' "$MOTOR_016"
        return 0
        ;;
      *stalwart:v1.*)
        printf '%s' "$MOTOR_1"
        return 0
        ;;
    esac
  fi
  printf '%s' "$MOTOR_015"
}

# ¿Motor con la gestión por JMAP (0.16 o 1.x)? Los dos usan el extractor del
# certificado y admiten Bulwark (motor_jmap de instalar.sh).
motor_jmap() { [ "$MOTOR" = "$MOTOR_016" ] || [ "$MOTOR" = "$MOTOR_1" ]; }

# Nombre de la serie para los mensajes.
nombre_serie() {
  case "$1" in
    "$MOTOR_1") printf '1.x' ;;
    "$MOTOR_016") printf '0.16' ;;
    *) printf '0.15' ;;
  esac
}

# Contenedor del panel junto a Skyway, como contenedor_panel_conocido de
# instalar.sh: el de MAILWAY_PANEL_INTERNAL_URL (skyway-<proyecto>-<servicio>)
# o, si falta, skyway-mailway-panel.
contenedor_panel_skyway() {
  local interna re='^http://(skyway-[a-z0-9][a-z0-9_.-]*):[0-9]{1,5}$'
  interna=$(leer_env MAILWAY_PANEL_INTERNAL_URL)
  if [[ $interna =~ $re ]]; then printf '%s' "${BASH_REMATCH[1]}"; else printf 'skyway-mailway-panel'; fi
}

# Imagen (con su versión exacta) de un compose, como imagen_compose de instalar.sh.
#   imagen_compose <fichero> <inicio de la imagen, p. ej. stalwartlabs/stalwart:>
imagen_compose() {
  { sed -n -E "s#^[[:space:]]*image:[[:space:]]*($2[^[:space:]]+)[[:space:]]*\$#\1#p" "$1" 2>/dev/null || true; } | head -n 1
}

# Volúmenes de primer nivel de un compose («volumes:» sin sangría), uno por
# línea: «clave expresión-del-nombre» («-» sin «name:»). Basta con el formato
# de los compose de deploy/ (bloques con dos espacios por nivel); la prueba
# lo contrasta con «docker compose config».
volumenes_compose() {
  awk -v q="'" '
    function soltar() {
      if (clave != "") print clave, (nombre == "" ? "-" : nombre)
      clave = ""
      nombre = ""
    }
    /^[^ \t#]/ {
      soltar()
      seccion = $0
      sub(/:.*/, "", seccion)
      next
    }
    seccion != "volumes" { next }
    /^  [A-Za-z0-9][A-Za-z0-9_.-]*:[ \t]*$/ {
      soltar()
      clave = $0
      sub(/^  /, "", clave)
      sub(/:[ \t]*$/, "", clave)
      next
    }
    clave != "" && /^    name:/ {
      nombre = $0
      sub(/^    name:[ \t]*/, "", nombre)
      sub(/[ \t]+#.*$/, "", nombre)
      sub(/[ \t]+$/, "", nombre)
      gsub("^[\"" q "]|[\"" q "]$", "", nombre)
    }
    END { soltar() }
  ' "$1"
}

# Nombre de un volumen a partir de su «name:» del compose, con las variables
# de deploy/.env (${VAR:-por defecto}, ${VAR} o un nombre fijo).
resolver_nombre() {
  local expr=$1 re='^\$\{([A-Za-z_][A-Za-z0-9_]*)(:?-([^}]*))?\}$' variable defecto valor
  if [[ $expr =~ $re ]]; then
    variable=${BASH_REMATCH[1]}
    defecto=${BASH_REMATCH[3]}
    valor=$(leer_env "$variable")
    printf '%s' "${valor:-$defecto}"
  else
    printf '%s' "$expr"
  fi
}

# Variable de deploy/.env que da nombre al volumen (para los mensajes: su
# valor no se muestra).
variable_de() {
  local re='^\$\{([A-Za-z_][A-Za-z0-9_]*)'
  if [[ $1 =~ $re ]]; then printf '%s' "${BASH_REMATCH[1]}"; fi
}

# Volúmenes con nombre que montan los servicios de un compose (sintaxis
# corta, «- nombre:/ruta»; las carpetas empiezan por «.» o «/»), uno por línea.
volumenes_montados() {
  { sed -n -E 's#^[[:space:]]+-[[:space:]]+([A-Za-z0-9][A-Za-z0-9_.-]*):/.*#\1#p' "$1" 2>/dev/null || true; } | LC_ALL=C sort -u
}

# Añade un volumen a CLAVES, NOMBRES y ORIGENES, si su clave no está ya.
#   agregar_volumen <clave> <expresión del nombre o «-»> <fichero>
agregar_volumen() {
  local clave=$1 expr=$2 origen=$3 nombre variable
  if en_lista "$clave" ${CLAVES[@]+"${CLAVES[@]}"}; then return 0; fi
  if [ "$expr" = - ]; then nombre="${PROYECTO}_$clave"; else nombre=$(resolver_nombre "$expr"); fi
  if ! nombre_docker_valido "$nombre"; then
    variable=$(variable_de "$expr")
    fallo "El volumen «$clave» de ${origen#"$DEPLOY_DIR"/} no tiene un nombre válido para Docker${variable:+ (revisa $variable en $ENV_FILE)}."
  fi
  CLAVES+=("$clave")
  NOMBRES+=("$nombre")
  ORIGENES+=("${origen#"$DEPLOY_DIR"/}")
}

# Los volúmenes del compose del modo y, detrás, los de motor/<serie>/compose.yml
# de cada serie que no declare el del modo. Hoy los del motor se declaran
# todos en los dos compose (Compose no admite un volumen sin declarar en el
# fichero que hace «extends»), pero así uno nuevo de cualquier serie nunca se
# queda fuera del inventario: sin regla, se copia como «sin-regla».
cargar_volumenes_compose() {
  local clave expr motor
  CLAVES=()
  NOMBRES=()
  ORIGENES=()
  [ -f "$COMPOSE" ] || fallo "No existe $COMPOSE."
  while read -r clave expr; do
    if [ -n "$clave" ]; then agregar_volumen "$clave" "$expr" "$COMPOSE"; fi
  done < <(volumenes_compose "$COMPOSE")
  [ "${#CLAVES[@]}" -gt 0 ] || fallo "No se han encontrado los volúmenes de $COMPOSE."
  for motor in "$DEPLOY_DIR"/motor/*/compose.yml; do
    [ -f "$motor" ] || continue
    while read -r clave expr; do
      if [ -n "$clave" ]; then agregar_volumen "$clave" "$expr" "$motor"; fi
    done < <(volumenes_compose "$motor")
    while IFS= read -r clave; do
      if [ -n "$clave" ]; then agregar_volumen "$clave" - "$motor"; fi
    done < <(volumenes_montados "$motor")
  done
}

# Nombre del volumen de una clave del compose del modo.
nombre_volumen() {
  local i
  for i in "${!CLAVES[@]}"; do
    if [ "${CLAVES[i]}" = "$1" ]; then
      printf '%s' "${NOMBRES[i]}"
      return 0
    fi
  done
  return 1
}

# Lo que hace falta en todas las órdenes: deploy/.env, Docker (si responde),
# el modo, el motor, Bulwark y los volúmenes de los compose.
cargar_configuracion() {
  [ -f "$ENV_FILE" ] || fallo "No existe $ENV_FILE: Mailway no está instalado en $RAIZ, o su configuración está en otro fichero (MAILWAY_ENV_FILE; en inventario, también --env)."
  [ -r "$ENV_FILE" ] || fallo "No se puede leer $ENV_FILE (permisos 600): ejecuta como root."
  ENV_FILE=$(ruta_absoluta "$ENV_FILE")
  if docker_responde; then
    CON_DOCKER=1
    cargar_docker
  fi
  MODO=$(modo_instalacion)
  MOTOR=$(motor_configurado)
  if [ "$MODO" = autonoma ]; then COMPOSE=$COMPOSE_SOLO; else COMPOSE=$COMPOSE_MAIL; fi
  # Bulwark activo: lo pide deploy/.env y el motor es la 0.16 o la 1.x
  # (bulwark_activo de instalar.sh). Usado alguna vez: deploy/.env guarda su
  # estado o sus secretos, que la desactivación conserva junto a sus volúmenes.
  if motor_jmap && [ "$(leer_env MAILWAY_BULWARK)" = 1 ]; then BULWARK_ACTIVO=1; fi
  if hay_valor MAILWAY_BULWARK BULWARK_SESSION_SECRET BULWARK_ADMIN_PASSWORD; then BULWARK_USADO=1; fi
  cargar_volumenes_compose
}

# -------------------------------------------------------------------- JSON --

json_texto() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  s=${s//[[:cntrl:]]/}
  printf '"%s"' "$s"
}

json_o_null() { if [ -n "$1" ]; then json_texto "$1"; else printf 'null'; fi; }

json_lista() {
  local primero=1 e
  printf '['
  for e in "$@"; do
    if [ "$primero" = 0 ]; then printf ','; fi
    primero=0
    json_texto "$e"
  done
  printf ']'
}

# Objetos JSON ya formados, en una lista.
unir() {
  local IFS=,
  printf '[%s]' "$*"
}

# ------------------------------------------------------------- inventario --

ya_clasificado() { case "$VISTOS" in *" $1 "*) return 0 ;; esac; return 1; }

# ¿Existe el volumen? Con Docker, lo que diga Docker; sin él, lo que deja ver
# deploy/.env ($2: 1 si lo da por existente).
existe_o_supuesto() {
  if [ "$CON_DOCKER" = 1 ]; then existe_volumen "$1"; else [ "$2" = 1 ]; fi
}

# Un volumen que no se copia, con el motivo.
#   ignorar <nombre> <motivo>
ignorar() {
  ya_clasificado "$1" && return 0
  VISTOS+="$1 "
  IGNORADOS+=("$(printf '{"nombre":%s,"motivo":%s}' "$(json_texto "$1")" "$(json_texto "$2")")")
}

# Un volumen que se copia. Con Docker, solo si existe, y con los contenedores
# que existen; si no lo usa ninguno, la segunda pasada no tiene nada que
# detener: en caliente.
#   copiar <nombre> <rol> <descripción> <consistencia> [contenedores…]
copiar() {
  local nombre=$1 rol=$2 descripcion=$3 consistencia=$4 c
  local -a usan=()
  shift 4
  ya_clasificado "$nombre" && return 0
  if [ "$CON_DOCKER" = 1 ]; then
    if ! existe_volumen "$nombre"; then
      ignorar "$nombre" "No existe en este servidor."
      return 0
    fi
    for c in "$@"; do
      if existe_contenedor "$c"; then usan+=("$c"); fi
    done
  else
    usan=("$@")
  fi
  if [ "${#usan[@]}" -eq 0 ]; then consistencia=en-caliente; fi
  VISTOS+="$nombre "
  local objeto
  objeto=$(printf '{"nombre":%s,"rol":%s,"descripcion":%s,"consistencia":%s,"contenedores":%s}' \
    "$(json_texto "$nombre")" "$(json_texto "$rol")" "$(json_texto "$descripcion")" \
    "$(json_texto "$consistencia")" "$(json_lista ${usan[@]+"${usan[@]}"})")
  case "$rol" in
    motor-datos) VOL_DATOS+=("$objeto") ;;
    motor-config) VOL_CONFIG+=("$objeto") ;;
    *) VOL_RESTO+=("$objeto") ;;
  esac
}

# La regla de cada volumen de los compose, por su clave en «volumes:»: se
# copia (rol, descripción, consistencia y contenedores que lo usan) o se
# ignora (motivo). Un volumen nuevo en los compose (también en los del motor
# de cada serie) necesita su regla aquí: sin ella se copia en caliente como
# «sin-regla» y deploy/prueba-copias.sh falla. Roles: motor-datos y
# motor-config (el motor en uso), motor-anterior (el de otra serie que se
# conserva como vuelta atrás, y el estado de stalwart-migrate que la hace
# posible), motor-intento (Stalwart 0.16 o 1.x de un intento de migración que
# volvió atrás o de una serie que se dejó), webmail, bulwark, panel,
# certificados y sin-regla.
#
# Qué se conserva de cada serie lo decide el instalador (instalar.sh): la
# 0.15 tras pasar a la 0.16 (MAILWAY_MOTOR_MIGRADO), y la 0.16 y el estado de
# stalwart-migrate (MAILWAY_MIGRACION_ESTADO_VOLUME) tras pasar a la 1.x
# (MAILWAY_MOTOR_MIGRADO_1), hasta «mailway retirar-motor-anterior». Al volver
# atrás, la serie que se deja conserva sus volúmenes (con el correo que llegó
# mientras se usó).
#   regla_volumen <clave> <nombre> [fichero del que sale]
regla_volumen() {
  local clave=$1 nombre=$2 origen=${3:-$(basename "$COMPOSE")} supuesto=0 variable descripcion
  case "$clave" in
    mailway-mail-data)
      # Stalwart 0.15. Tras migrar a la 0.16 se conserva intacto como vuelta
      # atrás (y con el correo de antes de migrar) hasta que se retira; con la
      # 1.x, también (la retirada empieza por la 0.16).
      if [ "$MOTOR" = "$MOTOR_015" ]; then
        copiar "$nombre" motor-datos "Correo, cuentas y configuración del motor (Stalwart 0.15)." parar mailway-mail
        return 0
      fi
      if hay_valor MAILWAY_MOTOR_MIGRADO MAILWAY_MAIL_VOLUME; then supuesto=1; fi
      if existe_o_supuesto "$nombre" "$supuesto"; then
        copiar "$nombre" motor-anterior "Correo y configuración de Stalwart 0.15 de antes de pasar a la 0.16: la vuelta atrás (sudo mailway revertir-motor) hasta que se retira." en-caliente
      elif hay_valor MAILWAY_MOTOR_MIGRADO; then
        ignorar "$nombre" "Retirado tras pasar a Stalwart 0.16 (sudo mailway retirar-motor-anterior)."
      elif [ "$supuesto" = 1 ]; then
        ignorar "$nombre" "No existe en este servidor."
      elif [ "$MOTOR" = "$MOTOR_1" ] && ! hay_valor MAILWAY_MOTOR_MIGRADO_1; then
        ignorar "$nombre" "La instalación empezó con Stalwart 1.x: no hay volumen de la 0.15."
      else
        ignorar "$nombre" "La instalación empezó con Stalwart 0.16: no hay volumen de la 0.15."
      fi
      ;;
    mailway-stalwart-etc | mailway-stalwart-data)
      # Stalwart 0.16: config.json (solo dice dónde está la base) y RocksDB,
      # con el correo y todos los ajustes. Con la 1.x se conservan intactos
      # tras migrar (la vuelta atrás) hasta que se retiran. Con la 0.15 solo
      # existen si se volvió atrás tras una migración: guardan el correo que
      # llegó a la 0.16.
      if [ "$clave" = mailway-stalwart-data ]; then variable=MAILWAY_STALWART_DATA_VOLUME; else variable=MAILWAY_STALWART_ETC_VOLUME; fi
      if [ "$MOTOR" = "$MOTOR_016" ]; then
        if [ "$clave" = mailway-stalwart-data ]; then
          copiar "$nombre" motor-datos "Correo, cuentas y ajustes del motor (Stalwart 0.16, base RocksDB)." parar mailway-mail
        else
          copiar "$nombre" motor-config "Configuración de arranque del motor (Stalwart 0.16, config.json)." parar mailway-mail
        fi
        return 0
      fi
      if [ "$MOTOR" = "$MOTOR_1" ]; then
        # Los de la 0.16 de antes de migrar se conservan mientras quede algo
        # de ella (quedan_volumenes_016 de instalar.sh): sus nombres en
        # deploy/.env o, con los nombres por defecto, el estado de la
        # migración.
        if hay_valor "$variable" MAILWAY_MIGRACION_ESTADO_VOLUME; then supuesto=1; fi
        if existe_o_supuesto "$nombre" "$supuesto"; then
          if [ "$clave" = mailway-stalwart-data ]; then
            descripcion="Correo y ajustes de Stalwart 0.16 de antes de pasar a la 1.x: se conservan intactos (la vuelta atrás) hasta que se retiran (sudo mailway retirar-motor-anterior)."
          else
            descripcion="Configuración de arranque de Stalwart 0.16 de antes de pasar a la 1.x: se conserva hasta que se retira (sudo mailway retirar-motor-anterior)."
          fi
          copiar "$nombre" motor-anterior "$descripcion" en-caliente
        elif hay_valor MAILWAY_MOTOR_MIGRADO_1; then
          ignorar "$nombre" "Retirado tras pasar a Stalwart 1.x (sudo mailway retirar-motor-anterior)."
        elif [ "$supuesto" = 1 ]; then
          ignorar "$nombre" "No existe en este servidor."
        else
          ignorar "$nombre" "La instalación empezó con Stalwart 1.x: no hay volumen de la 0.16."
        fi
        return 0
      fi
      if hay_valor "$variable"; then supuesto=1; fi
      if existe_o_supuesto "$nombre" "$supuesto"; then
        if [ "$clave" = mailway-stalwart-data ]; then
          descripcion="Correo y ajustes de Stalwart 0.16 de antes de volver a la 0.15, con el correo que llegó mientras se usó la 0.16."
        else
          descripcion="Configuración de arranque de Stalwart 0.16 de antes de volver a la 0.15."
        fi
        copiar "$nombre" motor-anterior "$descripcion" en-caliente
      elif [ "$supuesto" = 1 ]; then
        ignorar "$nombre" "No existe en este servidor."
      else
        ignorar "$nombre" "Esta instalación usa Stalwart 0.15 y no ha pasado a la 0.16: no hay volumen de la 0.16."
      fi
      ;;
    mailway-stalwart1-etc | mailway-stalwart1-data)
      # Stalwart 1.x: lo mismo que la 0.16, en un formato que la 0.16 no lee.
      # La migración desde la 0.16 crea unos con fecha y los fija en
      # deploy/.env; la vuelta a la 0.16 (revertir-motor) borra esas líneas y
      # los deja como estaban: se listan con los restos de migraciones
      # (volumenes_fuera_de_compose), porque guardan el correo de ese tiempo.
      if [ "$clave" = mailway-stalwart1-data ]; then variable=MAILWAY_STALWART1_DATA_VOLUME; else variable=MAILWAY_STALWART1_ETC_VOLUME; fi
      if [ "$MOTOR" = "$MOTOR_1" ]; then
        if [ "$clave" = mailway-stalwart1-data ]; then
          copiar "$nombre" motor-datos "Correo, cuentas y ajustes del motor (Stalwart 1.x, base RocksDB)." parar mailway-mail
        else
          copiar "$nombre" motor-config "Configuración de arranque del motor (Stalwart 1.x, config.json)." parar mailway-mail
        fi
        return 0
      fi
      if hay_valor "$variable"; then supuesto=1; fi
      if existe_o_supuesto "$nombre" "$supuesto"; then
        if [ "$clave" = mailway-stalwart1-data ]; then
          descripcion="Correo y ajustes de Stalwart 1.x, que no usa el motor de esta instalación (Stalwart $(nombre_serie "$MOTOR")): puede guardar el correo que llegó mientras se usó la 1.x."
        else
          descripcion="Configuración de arranque de Stalwart 1.x, que no usa el motor de esta instalación (Stalwart $(nombre_serie "$MOTOR"))."
        fi
        copiar "$nombre" motor-anterior "$descripcion" en-caliente
      elif [ "$supuesto" = 1 ]; then
        ignorar "$nombre" "No existe en este servidor."
      else
        ignorar "$nombre" "Esta instalación usa Stalwart $(nombre_serie "$MOTOR"): no usa volúmenes de la 1.x."
      fi
      ;;
    mailway-webmail-db)
      copiar "$nombre" webmail "Base de datos del webmail (Roundcube, SQLite): contactos, identidades, firmas y preferencias de los usuarios." pausar mailway-webmail
      ;;
    mailway-mail-certs)
      ignorar "$nombre" "Se rehace solo: guarda el certificado de MAIL_HOSTNAME que el extractor copia del acme.json de Traefik."
      ;;
    mailway-bulwark-ajustes | mailway-bulwark-admin | mailway-bulwark-estado)
      case "$clave" in
        mailway-bulwark-ajustes) descripcion="Ajustes de los usuarios de Bulwark, cifrados con BULWARK_SESSION_SECRET de deploy/.env." ;;
        mailway-bulwark-admin) descripcion="Administración de Bulwark: configuración, política y marca de cada cliente." ;;
        *) descripcion="Estado de la administración de Bulwark (registro de auditoría)." ;;
      esac
      if [ "$BULWARK_ACTIVO" = 1 ]; then
        copiar "$nombre" bulwark "$descripcion" pausar mailway-bulwark
      elif existe_o_supuesto "$nombre" "$BULWARK_USADO"; then
        # Desactivado: sus volúmenes y secretos se conservan para volver a activarlo.
        copiar "$nombre" bulwark "$descripcion Bulwark está desactivado: se conserva para volver a activarlo." en-caliente
      elif [ "$BULWARK_USADO" = 1 ]; then
        ignorar "$nombre" "No existe en este servidor."
      else
        ignorar "$nombre" "Bulwark no se ha activado nunca en este servidor: no hay datos."
      fi
      ;;
    mailway-traslado-enlace)
      ignorar "$nombre" "Está en memoria: solo tiene los sockets entre los dos contenedores del traslado."
      ;;
    traefik-letsencrypt)
      # Junto a Skyway: el volumen externo (TRAEFIK_ACME_VOLUME) de su Traefik.
      ignorar "$nombre" "Lo copia Skyway: son los certificados de su Traefik."
      ;;
    mailway-panel-data)
      # Instalación autónoma. Junto a Skyway, el /data del panel es un volumen
      # de su servicio en Skyway, y lo copia Skyway.
      copiar "$nombre" panel "Datos del panel (base SQLite y clave maestra)." pausar mailway-panel
      ;;
    mailway-letsencrypt)
      copiar "$nombre" certificados "Certificados de Let's Encrypt del Traefik propio (acme.json): al restaurar no hay que volver a pedirlos." pausar mailway-proxy
      ;;
    *)
      copiar "$nombre" sin-regla "Volumen de $origen sin regla en deploy/copias.sh: se copia en caliente." en-caliente
      ;;
  esac
}

# Los volúmenes del motor que no salen de los compose y los del proyecto sin
# regla:
#   - el estado de stalwart-migrate de la migración a la 1.x
#     (MAILWAY_MIGRACION_ESTADO_VOLUME, etiqueta mailway.migracion=estado y no
#     del proyecto): sin él no se puede volver a la 0.16 (revertir-motor), y
#     se copia mientras deploy/.env lo nombra (hasta retirar-motor-anterior).
#     Sin Docker, se da por existente;
#   - con Docker, los restos que lista instalar.sh (listar_restos_migraciones):
#     los de Stalwart 0.16 y 1.x con fecha que no usa el motor (intentos de
#     migración que volvieron atrás o la serie que se dejó al volver atrás:
#     pueden guardar correo, se copian hasta que se borran) y los estados de
#     stalwart-migrate que ya no nombra deploy/.env (los de una migración o una
#     vuelta que terminó o que volvió atrás: no guardan correo y sin los
#     volúmenes de su serie no sirven para nada, se ignoran);
#   - con Docker, el de la configuración de Roundcube de las primeras
#     versiones (mailway-webmail-config, con el prefijo del proyecto de
#     entonces, p. ej. deploy_): ya no lo monta nadie (la configuración sale de
#     deploy/roundcube/mailway.php) y se ignora;
#   - con Docker, cualquier otro del proyecto, que se copia en caliente por si
#     guarda datos.
volumenes_fuera_de_compose() {
  local v proyecto sello serie estado
  local re_motor="^mailway-stalwart(1?)-(etc|data)-($SELLO_RE)\$" re_estado="^mailway-stalwart-(migrate|rollback)-($SELLO_RE)\$"
  local -a usan
  estado=$(leer_env MAILWAY_MIGRACION_ESTADO_VOLUME)
  if [ -n "$estado" ]; then
    nombre_docker_valido "$estado" ||
      fallo "El estado de la migración del motor no tiene un nombre válido para Docker (revisa MAILWAY_MIGRACION_ESTADO_VOLUME en $ENV_FILE)."
    copiar "$estado" motor-anterior "Estado de stalwart-migrate de la migración a Stalwart 1.x: con él, sudo mailway revertir-motor devuelve a la 0.16 lo que tenga la 1.x. Se borra con sudo mailway retirar-motor-anterior." en-caliente
  fi
  [ "$CON_DOCKER" = 1 ] || return 0
  while IFS='|' read -r v proyecto; do
    if [ -z "$v" ] || ! nombre_docker_valido "$v" || ya_clasificado "$v"; then continue; fi
    if [[ $v =~ ^([a-z0-9][a-z0-9_.-]*_)?mailway-webmail-config$ ]]; then
      ignorar "$v" "Configuración de Roundcube de las primeras versiones de Mailway: ya no la usa nadie (la configuración sale de deploy/roundcube/mailway.php). Cuando ya no haga falta: docker volume rm $v"
    elif [[ $v =~ $re_estado ]]; then
      ignorar "$v" "Estado de stalwart-migrate de una migración o una vuelta atrás del motor que ya no está en uso (${BASH_REMATCH[2]}): no guarda correo y ya no sirve para volver atrás. Cuando ya no haga falta: docker volume rm $v"
    elif [ "$proyecto" != "$PROYECTO" ]; then
      continue
    elif [[ $v =~ $re_motor ]]; then
      sello=${BASH_REMATCH[3]}
      if [ -n "${BASH_REMATCH[1]}" ]; then serie=1.x; else serie=0.16; fi
      copiar "$v" motor-intento "Stalwart $serie de un intento de migración que volvió atrás o de una serie que se dejó al volver atrás ($sello): no lo usa ningún motor, pero puede guardar correo. Cuando ya no haga falta: docker volume rm $v" en-caliente
    else
      mapfile -t usan < <(docker ps -a --filter "volume=$v" --format '{{.Names}}' 2>/dev/null || true)
      copiar "$v" sin-regla "Volumen del proyecto $PROYECTO sin regla en deploy/copias.sh: se copia en caliente por si guarda datos." en-caliente ${usan[@]+"${usan[@]}"}
    fi
  done <<<"$DOCKER_VOLUMENES"
}

# Ficheros con estado que no están en un volumen ni en git (con ruta
# absoluta, los que existen): deploy/.env, la configuración y sus secretos, y
# el registro del motor anterior al almacén de tráfico, que se conserva 12
# meses (ver conservar_registro_motor en instalar.sh).
# Un fichero nuevo con estado se añade aquí. No se copian, a propósito, los
# que solo describen esta copia de trabajo: .env.anterior (la versión
# anterior de deploy/.env), .actualizacion (el estado de «mailway update»,
# ligado a sus commits) ni .migracion-motor/ (registros de las órdenes del
# motor).
ficheros_con_estado() {
  if [ -f "$ENV_FILE" ]; then printf '%s\n' "$ENV_FILE"; fi
  local f
  for f in "$DEPLOY_DIR"/.registros-motor/mailway-motor-*.log.gz; do
    if [ -f "$f" ]; then printf '%s\n' "$f"; fi
  done
}

# Contenedores de la pila: con Docker, los del proyecto que existen; sin él,
# los que corresponden a deploy/.env.
contenedores_pila() {
  if [ "$CON_DOCKER" = 1 ]; then
    contenedores_del_proyecto | ordenar_contenedores
    return 0
  fi
  printf '%s\n' mailway-mail mailway-mail-gw mailway-dns mailway-webmail
  if motor_jmap; then printf '%s\n' mailway-certs-dumper; fi
  if [ "$BULWARK_ACTIVO" = 1 ]; then printf '%s\n' mailway-bulwark mailway-bulwark-gw; fi
  if [ "$(leer_env MAILWAY_TRASLADO)" = 1 ]; then printf '%s\n' mailway-traslado-salida mailway-traslado; fi
  if [ "$MODO" = autonoma ]; then printf '%s\n' mailway-panel mailway-proxy; fi
}

# Copia de git de Mailway: commit, rama y origen (sin credenciales). null si
# la carpeta no es una copia de git.
git_json() {
  local superior commit rama origen re='^([A-Za-z][A-Za-z0-9+.-]*://)[^/]*@(.*)$'
  if ! command -v git >/dev/null 2>&1; then
    printf 'null'
    return 0
  fi
  superior=$(git -c safe.directory="$RAIZ" -C "$RAIZ" rev-parse --show-toplevel 2>/dev/null || true)
  if [ -z "$superior" ] || [ "$(cd "$superior" && pwd -P)" != "$RAIZ" ]; then
    printf 'null'
    return 0
  fi
  commit=$(git -c safe.directory="$RAIZ" -C "$RAIZ" rev-parse --verify -q HEAD 2>/dev/null || true)
  rama=$(git -c safe.directory="$RAIZ" -C "$RAIZ" symbolic-ref --short -q HEAD 2>/dev/null || true)
  origen=$(git -c safe.directory="$RAIZ" -C "$RAIZ" config --get remote.origin.url 2>/dev/null || true)
  # https://usuario:token@github.com/… → https://github.com/…
  if [[ $origen =~ $re ]]; then origen="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"; fi
  printf '{"commit":%s,"rama":%s,"origen":%s}' "$(json_o_null "$commit")" "$(json_o_null "$rama")" "$(json_o_null "$origen")"
}

# Aplica su regla a cada volumen: llena VOL_DATOS, VOL_CONFIG, VOL_RESTO e IGNORADOS.
clasificar_volumenes() {
  local i
  for i in "${!CLAVES[@]}"; do regla_volumen "${CLAVES[i]}" "${NOMBRES[i]}" "${ORIGENES[i]}"; done
  volumenes_fuera_de_compose
}

orden_inventario() {
  local version imagen motor_contenedor panel_contenedor="" panel_volumen=""
  local -a contenedores=() ficheros=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --env)
        [ $# -ge 2 ] || mal_uso "Falta el fichero: inventario --env FICHERO"
        ENV_FILE=$2
        shift
        ;;
      --env=*) ENV_FILE=${1#--env=} ;;
      *) mal_uso "Opción desconocida para inventario: $1" ;;
    esac
    shift
  done
  cargar_configuracion

  clasificar_volumenes
  mapfile -t contenedores < <(contenedores_pila)
  mapfile -t ficheros < <(ficheros_con_estado)

  version=$({ sed -n 's/^  "version": "\(.*\)",$/\1/p' "$RAIZ/package.json" 2>/dev/null || true; } | head -n 1)
  imagen=$(imagen_compose "$DEPLOY_DIR/motor/$MOTOR/compose.yml" 'stalwartlabs/stalwart:')
  motor_contenedor=mailway-mail
  if [ "$CON_DOCKER" = 1 ] && ! existe_contenedor mailway-mail; then motor_contenedor=""; fi
  if [ "$MODO" = autonoma ]; then
    panel_contenedor=mailway-panel
    panel_volumen=$(nombre_volumen mailway-panel-data || true)
  elif [ "$CON_DOCKER" = 1 ]; then
    # Junto a Skyway, el panel es un servicio de Skyway: sin Docker no se
    # puede saber si su contenedor sigue siendo el que dice deploy/.env.
    panel_contenedor=$(contenedor_panel_skyway)
  fi
  if [ "$CON_DOCKER" = 1 ] && [ -n "$panel_contenedor" ] && ! existe_contenedor "$panel_contenedor"; then panel_contenedor=""; fi

  printf '{"formato":1,"producto":"mailway","version":%s,"raiz":%s,"git":%s,"instalacion":%s,"env":%s,"ficheros":%s,' \
    "$(json_o_null "$version")" "$(json_texto "$RAIZ")" "$(git_json)" "$(json_texto "$MODO")" \
    "$(json_texto "$ENV_FILE")" "$(json_lista ${ficheros[@]+"${ficheros[@]}"})"
  printf '"motor":{"serie":%s,"imagen":%s,"contenedor":%s},"panel":{"contenedor":%s,"volumen":%s},' \
    "$(json_texto "${MOTOR#stalwart-}")" "$(json_o_null "$imagen")" "$(json_o_null "$motor_contenedor")" \
    "$(json_o_null "$panel_contenedor")" "$(json_o_null "$panel_volumen")"
  printf '"contenedores":%s,"volumenes":%s,"ignorados":%s}\n' \
    "$(json_lista ${contenedores[@]+"${contenedores[@]}"})" \
    "$(unir ${VOL_DATOS[@]+"${VOL_DATOS[@]}"} ${VOL_CONFIG[@]+"${VOL_CONFIG[@]}"} ${VOL_RESTO[@]+"${VOL_RESTO[@]}"})" \
    "$(unir ${IGNORADOS[@]+"${IGNORADOS[@]}"})"
}

# ------------------------------------------------------- parar y arrancar --

# Compose como lo llama el instalador (función compose de instalar.sh): el
# fichero del modo, MAILWAY_COMPOSE_EXTRA si lo hay, el motor de deploy/.env
# (nunca uno que llegue exportado: elige motor/<motor>/compose.yml) y sin la
# LETSENCRYPT_EMAIL del entorno, que ganaría a la de deploy/.env. Con todos
# los perfiles: «stop» y «start» solo ven los servicios de los perfiles
# activos, y así llegan también al extractor (tls), a Bulwark, al traslado y al Traefik
# propio (proxy), que el instalador levanta con el suyo. Un servicio sin
# contenedor no cuenta.
compose_pila() {
  local ficheros=(-f "$COMPOSE") perfiles=(--profile tls --profile bulwark --profile traslado)
  if [ -n "${MAILWAY_COMPOSE_EXTRA:-}" ]; then ficheros+=(-f "$MAILWAY_COMPOSE_EXTRA"); fi
  if [ "$MODO" = autonoma ]; then perfiles+=(--profile proxy); fi
  env -u LETSENCRYPT_EMAIL MAILWAY_MOTOR="$MOTOR" docker compose --env-file "$ENV_FILE" "${ficheros[@]}" "${perfiles[@]}" "$@"
}

preparar_pila() {
  cargar_configuracion
  [ "$CON_DOCKER" = 1 ] || fallo "No se puede hablar con Docker. Ejecuta como root (sudo) o con un usuario del grupo docker."
  docker compose version >/dev/null 2>&1 || fallo "Falta Docker Compose v2 («docker compose»)."
  if [ -n "${MAILWAY_COMPOSE_EXTRA:-}" ] && [ ! -f "$MAILWAY_COMPOSE_EXTRA" ]; then
    fallo "No existe el fichero de MAILWAY_COMPOSE_EXTRA: $MAILWAY_COMPOSE_EXTRA."
  fi
}

orden_parar() {
  [ $# -eq 0 ] || mal_uso "parar no admite opciones."
  preparar_pila
  if [ "$MODO" = autonoma ]; then
    info "Deteniendo Mailway (motor, pasarela, resolutor DNS, webmail, extractor, Bulwark, panel y su Traefik)…"
  else
    info "Deteniendo la pila de correo de Mailway (motor, pasarela, resolutor DNS, webmail, extractor y Bulwark)…"
  fi
  # Con margen para que el motor cierre su base de datos limpia (RocksDB).
  compose_pila stop --timeout 120 ||
    fallo "Compose no ha podido detener la pila de correo. Revisa: docker ps -a --filter label=com.docker.compose.project=$PROYECTO"
  info "Detenida. Los contenedores se conservan: «bash deploy/copias.sh arrancar» la vuelve a levantar."
}

# Lo que no cuadra entre el contenedor del motor y deploy/.env (vacío si
# cuadra): los volúmenes de datos que monta. Con otros (el motor de antes de
# una migración, otros nombres), arrancarlo serviría el correo de antes de
# restaurar.
motor_distinto() {
  local montajes par serie
  local -a esperados
  montajes=" $(docker inspect --type container -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Destination}}={{.Name}} {{end}}{{end}}' mailway-mail 2>/dev/null || true) "
  serie=$(nombre_serie "$MOTOR")
  case "$MOTOR" in
    "$MOTOR_1") esperados=("/var/lib/stalwart=$(nombre_volumen mailway-stalwart1-data)" "/etc/stalwart=$(nombre_volumen mailway-stalwart1-etc)") ;;
    "$MOTOR_016") esperados=("/var/lib/stalwart=$(nombre_volumen mailway-stalwart-data)" "/etc/stalwart=$(nombre_volumen mailway-stalwart-etc)") ;;
    *) esperados=("/opt/stalwart=$(nombre_volumen mailway-mail-data)") ;;
  esac
  for par in "${esperados[@]}"; do
    case "$montajes" in
      *" $par "*) ;;
      *)
        printf 'pide Stalwart %s con el volumen %s en %s, y el contenedor no lo monta' "$serie" "${par#*=}" "${par%%=*}"
        return 0
        ;;
    esac
  done
}

orden_arrancar() {
  local distinto c servicio
  local -a definidos=() servicios=() faltan=() esenciales=(mailway-mail mailway-mail-gw mailway-dns mailway-webmail)
  [ $# -eq 0 ] || mal_uso "arrancar no admite opciones."
  preparar_pila
  existe_contenedor mailway-mail ||
    pide_reaplicar "No existe el contenedor del motor (mailway-mail): no se arranca nada. Crea la pila con «bash deploy/copias.sh reaplicar»."
  distinto=$(motor_distinto)
  if [ -n "$distinto" ]; then
    pide_reaplicar "El contenedor del motor no corresponde a $ENV_FILE, que $distinto: no se arranca nada. Aplica la configuración con «bash deploy/copias.sh reaplicar»."
  fi
  # Solo los servicios de los compose que tienen contenedor, en el orden de la
  # pila: «start» no crea ninguno, y algunas versiones de Compose fallan con
  # uno que no lo tiene (o que ya no existe en el compose).
  mapfile -t definidos < <(compose_pila config --services 2>/dev/null || true)
  [ "${#definidos[@]}" -gt 0 ] || fallo "Compose no ha podido leer $COMPOSE con $ENV_FILE (docker compose config)."
  while IFS= read -r c; do
    servicio=$(servicio_de "$c")
    if [ -n "$servicio" ] && en_lista "$servicio" "${definidos[@]}"; then servicios+=("$servicio"); fi
  done < <(contenedores_del_proyecto | ordenar_contenedores)
  info "Arrancando la pila de correo de Mailway (${servicios[*]})…"
  compose_pila start "${servicios[@]}" ||
    fallo "Compose no ha podido arrancar la pila de correo. Revisa: docker ps -a --filter label=com.docker.compose.project=$PROYECTO y docker logs mailway-mail"
  if [ "$BULWARK_ACTIVO" = 1 ]; then esenciales+=(mailway-bulwark mailway-bulwark-gw); fi
  if [ "$MODO" = autonoma ]; then esenciales+=(mailway-panel); fi
  for c in "${esenciales[@]}"; do
    existe_contenedor "$c" || faltan+=("$c")
  done
  if [ "${#faltan[@]}" -gt 0 ]; then
    pide_reaplicar "Arrancado lo que existe, pero faltan contenedores que pide $ENV_FILE (${faltan[*]}): créalos con «bash deploy/copias.sh reaplicar»."
  fi
  info "Pila de correo en marcha."
}

# -------------------------------------------------------------- reaplicar --

ipv4_valida() {
  local re='^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$' i
  [[ $1 =~ $re ]] || return 1
  for i in 1 2 3 4; do
    [ "$((10#${BASH_REMATCH[i]}))" -le 255 ] || return 1
  done
}

# La cerradura de «mailway update» y de las órdenes del motor
# (deploy/.actualizacion.lock), como tomar_cerrojo de mailway.sh: reaplicar no
# se cruza con ellas. Sin flock, se sigue sin ella. El descriptor 9 queda
# abierto hasta el final y el instalador lo hereda.
tomar_cerrojo() {
  command -v flock >/dev/null 2>&1 || return 0
  { exec 9>>"$DEPLOY_DIR/.actualizacion.lock"; } 2>/dev/null || return 0
  flock -n 9
}

# Lo que el resumen del instalador muestra una vez a quien instala a mano (el
# token de puesta en marcha y la contraseña de una cuenta recién creada) se
# tapa, como en «mailway update --auto» (tapar_secretos de mailway.sh): esta
# salida acaba en el registro de quien restaura.
tapar_secretos() {
  sed -E 's/(setup\?token=)[^[:space:]]+/\1•••/g; s/(Token de puesta en marcha: *)[^[:space:]]+/\1•••/; s/(Contraseña: *)[^[:space:]].*$/\1•••/'
}

orden_reaplicar() {
  local ip="" codigo=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --ip)
        [ $# -ge 2 ] || mal_uso "Falta la IP: reaplicar --ip IPv4"
        ip=$2
        shift
        ;;
      --ip=*) ip=${1#--ip=} ;;
      *) mal_uso "Opción desconocida para reaplicar: $1" ;;
    esac
    shift
  done
  if [ -n "$ip" ] && ! ipv4_valida "$ip"; then mal_uso "IPv4 no válida: «$ip»."; fi
  [ -f "$DEPLOY_DIR/instalar.sh" ] || fallo "No existe $DEPLOY_DIR/instalar.sh."
  tomar_cerrojo ||
    fallo "Hay una actualización de Mailway u otra orden del motor en curso: espera a que termine y vuelve a intentarlo."
  # Sin terminal (no pregunta nada) y como proceso aparte: con pipefail, el
  # código es el del instalador.
  if [ -n "$ip" ]; then
    info "Aplicando $ENV_FILE con instalar.sh --actualizar y la IP pública $ip…"
    MAILWAY_IP=$ip bash "$DEPLOY_DIR/instalar.sh" --actualizar </dev/null 2>&1 | tapar_secretos || codigo=$?
  else
    info "Aplicando $ENV_FILE con instalar.sh --actualizar…"
    bash "$DEPLOY_DIR/instalar.sh" --actualizar </dev/null 2>&1 | tapar_secretos || codigo=$?
  fi
  [ "$codigo" = 0 ] || fallo "instalar.sh --actualizar ha terminado con código $codigo (el motivo está arriba)."
  info "Configuración aplicada."
}

# ---------------------------------------------------------- mantenimiento --

# La segunda pasada de la copia para el motor unos segundos, con su base
# cerrada. Mientras, el panel no debe tomarlo por una caída ni intentar
# escribir en él: su modo mantenimiento para el vigilante y responde 503 a los
# cambios en el motor. Caduca solo a los 15 minutos, por si la copia se corta
# antes de quitarlo. Si ya estaba activo (un cambio de motor en curso), no se
# toca: ni se prolonga ni se quita al terminar. La marca deploy/.copias-mantenimiento
# dice que lo activó la copia.
MINUTOS_MANTENIMIENTO=15
orden_mantenimiento() {
  local modo=${1:-} panel marca="$DEPLOY_DIR/.copias-mantenimiento" estado
  case "$modo" in
    on | off) ;;
    *) mal_uso "Indica «mantenimiento on» o «mantenimiento off»." ;;
  esac
  [ $# -eq 1 ] || mal_uso "mantenimiento no admite más opciones."
  cargar_configuracion
  [ "$CON_DOCKER" = 1 ] || fallo "No se puede hablar con Docker. Ejecuta como root (sudo) o con un usuario del grupo docker."
  if [ "$MODO" = autonoma ]; then panel=mailway-panel; else panel=$(contenedor_panel_skyway); fi
  if [ "$(docker inspect --type container -f '{{.State.Running}}' "$panel" 2>/dev/null || true)" != true ]; then
    rm -f "$marca"
    info "El panel ($panel) no está en marcha: no hay a quién avisar."
    return 0
  fi
  if [ "$modo" = off ]; then
    [ -f "$marca" ] || { info "El mantenimiento no lo activó la copia: no se toca."; return 0; }
    docker exec -u node "$panel" node server/dist/tools/motor.js mantenimiento off >/dev/null ||
      fallo "El panel ($panel) no ha podido quitar el modo mantenimiento del motor."
    rm -f "$marca"
    info "Mantenimiento del motor quitado."
    return 0
  fi
  estado=$(docker exec -u node "$panel" node server/dist/tools/motor.js estado 2>/dev/null || true)
  if grep -q '"mantenimiento":{"activo":true' <<<"$estado"; then
    info "El motor ya estaba en mantenimiento (un cambio de motor): no se toca."
    return 0
  fi
  docker exec -u node "$panel" node server/dist/tools/motor.js mantenimiento on --minutos "$MINUTOS_MANTENIMIENTO" >/dev/null ||
    fallo "El panel ($panel) no ha podido activar el modo mantenimiento del motor."
  : >"$marca"
  info "Mantenimiento del motor activado (caduca solo a los $MINUTOS_MANTENIMIENTO minutos)."
}

# ---------------------------------------------------------------- almacen --

# Borrado real del correo eliminado (server/src/modules/borradoreal.ts). Con
# Stalwart 1.x, un buzón borrado sigue en los ficheros de RocksDB hasta que se
# exporta el almacén y se vuelve a crear, con el motor parado. Lo pide Skyway en
# la copia externa, que ya para el motor, en tres pasos:
#
#   preparar  con el motor en marcha, antes de copiar: quita del correo web los
#             datos de los buzones eliminados; el panel dice si toca rehacer el
#             almacén y limpia lo eliminado. Deja la marca
#             deploy/.almacen-pendiente.
#   rehacer   con el motor parado y sus dos volúmenes ya copiados: exporta,
#             importa en una carpeta nueva del mismo volumen, exporta otra vez
#             y compara las dos exportaciones byte a byte. Solo si son iguales
#             cambia la ruta de config.json, en un único cambio de nombre: un
#             corte en cualquier momento deja un almacén entero en uso.
#   terminar  con el motor otra vez en marcha: si está sano, elimina el almacén
#             anterior; si no, no toca ninguno de los dos y avisa al panel.
#   volver    solo a mano: vuelve al almacén anterior y aparta el nuevo.
#
# Una carpeta y no un volumen nuevo: ni deploy/.env, ni los contenedores, ni las
# reglas de las copias cambian. El almacén anterior no se modifica hasta el
# final. Sin la marca, rehacer y terminar no hacen nada.
MARCA_ALMACEN="$DEPLOY_DIR/.almacen-pendiente"
MINUTOS_REHACER=30
SEGUNDOS_ARRANQUE=${MAILWAY_ALMACEN_ESPERA:-180}

panel_motor() {
  local panel
  if [ "$MODO" = autonoma ]; then panel=mailway-panel; else panel=$(contenedor_panel_skyway); fi
  docker exec -u node "$panel" node server/dist/tools/motor.js "$@"
}

motor_en_marcha() { [ "$(docker inspect --type container -f '{{.State.Running}}' mailway-mail 2>/dev/null || true)" = true ]; }

# deploy/motor/almacen.sh con la imagen, el usuario y los dos volúmenes del
# motor, sin red.
#   en_almacen <segundos> <orden> [argumentos…]
en_almacen() {
  local segundos=$1 imagen
  shift
  imagen=$(docker inspect --type container -f '{{.Config.Image}}' mailway-mail) || return 1
  docker rm -f mailway-almacen >/dev/null 2>&1 || true
  docker run --rm --name mailway-almacen --network none --entrypoint timeout \
    -v "$(nombre_volumen mailway-stalwart1-etc):/etc/stalwart" -v "$(nombre_volumen mailway-stalwart1-data):/var/lib/stalwart" \
    "$imagen" "$segundos" sh -c "$(cat "$DEPLOY_DIR/motor/almacen.sh")" almacen "$@"
}

# Volúmenes con datos de otra serie o de un intento de migración que siguen en
# el servidor: también guardan correo antiguo.
motores_anteriores() {
  local objeto n=0
  for objeto in ${VOL_RESTO[@]+"${VOL_RESTO[@]}"}; do
    case "$objeto" in *'"rol":"motor-anterior"'* | *'"rol":"motor-intento"'*) n=$((n + 1)) ;; esac
  done
  printf '%s' "$n"
}

# Quita del correo web los contactos, firmas y preferencias de los buzones ya
# eliminados, con Roundcube y Bulwark en marcha. Si alguno no puede, no se anota
# nada y la copia siguiente lo repite.
limpiar_webmail() {
  local lista inicio
  lista=$(panel_motor almacen webmail) || return 1
  inicio=$(sed -n 's/.*"inicio":\([0-9]*\).*/\1/p' <<<"$lista")
  [ -n "$inicio" ] || return 1
  if [[ $lista != *'"borrados":[]'* ]]; then
    if existe_volumen "$(nombre_volumen mailway-webmail-db)"; then
      docker exec -i -u www-data mailway-webmail php /opt/mailway/borrar-usuarios.php <<<"$lista" >/dev/null || return 1
    fi
    if existe_volumen "$(nombre_volumen mailway-bulwark-ajustes)"; then
      docker exec -i mailway-bulwark node -e "$(cat "$DEPLOY_DIR/bulwark/borrar-ajustes.js")" <<<"$lista" >/dev/null || return 1
    fi
  fi
  panel_motor almacen webmail-limpio --inicio "$inicio" >/dev/null
}

resultado_almacen() {
  panel_motor almacen resultado "$1" --inicio "$2" >/dev/null || aviso "El panel no ha anotado el resultado."
}

# cerrado | a-medias | cambiado (ver motor/almacen.sh). Si no se sabe, falla.
estado_almacen() {
  local estado
  estado=$(en_almacen 60 estado) || return 1
  case "$estado" in cerrado | a-medias | cambiado) printf '%s' "$estado" ;; *) return 1 ;; esac
}

orden_almacen() {
  local paso=${1:-} salida inicio limite estado
  [ $# -eq 1 ] || mal_uso "Indica «almacen preparar», «almacen rehacer», «almacen terminar» o «almacen volver»."
  case "$paso" in
    preparar | rehacer | terminar | volver) ;;
    *) mal_uso "Indica «almacen preparar», «almacen rehacer», «almacen terminar» o «almacen volver»." ;;
  esac
  preparar_pila
  [ "$MOTOR" = "$MOTOR_1" ] || { info "El motor no es Stalwart 1.x: no hay nada que hacer."; return 0; }
  existe_contenedor mailway-mail || fallo "No existe el contenedor del motor (mailway-mail)."

  if [ "$paso" = preparar ]; then
    limpiar_webmail || aviso "No se han podido quitar del correo web los datos de los buzones eliminados: se repite en la próxima copia."
    # Una copia anterior se cortó entre rehacer y terminar: primero se cierra.
    if [ -f "$MARCA_ALMACEN" ]; then (orden_almacen terminar) || true; fi
    [ ! -f "$MARCA_ALMACEN" ] || fallo "La reconstrucción anterior sigue sin cerrar: no se empieza otra."
    clasificar_volumenes
    salida=$(panel_motor almacen preparar --motores-anteriores "$(motores_anteriores)") ||
      fallo "El panel no ha podido preparar el borrado completo del correo eliminado: $(sed -n 's/.*"error":"\([^"]*\)".*/\1/p' <<<"$salida")"
    inicio=$(sed -n 's/.*"necesario":true.*"inicio":\([0-9]*\).*/\1/p' <<<"$salida")
    [ -n "$inicio" ] || { info "No toca rehacer el almacén del motor."; return 0; }
    # La marca promete que el cambio que venga es el suyo: con otro sin cerrar,
    # «terminar» daría por hecho lo que no se ha rehecho.
    estado=$(estado_almacen) || fallo "No se ha podido comprobar el almacén del motor."
    [ "$estado" = cerrado ] || fallo "Hay un cambio de almacén sin cerrar y sin su marca: hay que revisarlo a mano."
    printf '%s\n' "$inicio" >"$MARCA_ALMACEN"
    info "Correo eliminado limpiado. El almacén del motor se rehace cuando esté parado."
    return 0
  fi

  [ -f "$MARCA_ALMACEN" ] || { info "No hay ninguna reconstrucción pendiente."; return 0; }
  inicio=$(head -n 1 "$MARCA_ALMACEN")
  [[ $inicio =~ ^[0-9]{1,15}$ ]] || fallo "La marca de la reconstrucción ($MARCA_ALMACEN) no es válida: hay que revisarla a mano."

  if [ "$paso" = rehacer ]; then
    ! motor_en_marcha || fallo "El motor está en marcha: solo se rehace su almacén con él parado."
    [ -z "$(motor_distinto)" ] || fallo "El contenedor del motor no corresponde a $ENV_FILE."
    # Una actualización arrancaría el motor a mitad.
    tomar_cerrojo || fallo "Hay una actualización de Mailway en marcha: se intenta en la próxima copia."
    # La copia activó el mantenimiento para unos minutos: aquí puede tardar más.
    panel_motor mantenimiento on --minutos $((MINUTOS_REHACER + 15)) >/dev/null 2>&1 || true
    info "Rehaciendo el almacén del motor sin el correo eliminado…"
    en_almacen $((MINUTOS_REHACER * 60)) rehacer "$(date -u +%Y%m%d%H%M%S)" ||
      fallo "No se ha podido rehacer el almacén: el motor sigue con el que tenía, que no se ha modificado."
    info "Almacén rehecho y comprobado."
    return 0
  fi

  estado=$(estado_almacen) || fallo "No se ha podido comprobar el almacén del motor: se intenta en la próxima copia."

  if [ "$paso" = volver ]; then
    [ "$estado" = cambiado ] || fallo "No hay ningún cambio de almacén que deshacer."
    docker stop -t 120 mailway-mail >/dev/null || fallo "No se ha podido parar el motor."
    en_almacen 600 volver || fallo "No se ha podido volver al almacén anterior."
    docker start mailway-mail >/dev/null || fallo "El motor no arranca: docker logs mailway-mail"
    rm -f "$MARCA_ALMACEN"
    resultado_almacen mal "$inicio"
    aviso "El correo recibido después del cambio está en la carpeta «.apartado» del volumen del motor. Mientras exista, el almacén no se vuelve a rehacer."
    return 0
  fi

  # terminar
  if [ "$estado" != cambiado ]; then
    # «a-medias»: se cortó antes de cambiar. Solo sobra la copia de config.json.
    if [ "$estado" = a-medias ]; then en_almacen 60 confirmar || fallo "No se ha podido cerrar el intento cortado: se repite en la próxima copia."; fi
    rm -f "$MARCA_ALMACEN"
    resultado_almacen mal "$inicio"
    fallo "El almacén del motor no se ha rehecho: se intenta en la próxima copia."
  fi
  limite=$((SECONDS + SEGUNDOS_ARRANQUE))
  while ! docker exec mailway-mail curl -fsS -o /dev/null http://127.0.0.1:8080/healthz/ready 2>/dev/null; do
    if [ "$SECONDS" -ge "$limite" ]; then
      # Nunca se vuelve sin que lo decida una persona: el motor puede haber
      # recibido correo en el almacén nuevo, y en el anterior no está.
      resultado_almacen sin-cerrar "$inicio"
      fallo "El motor no responde con el almacén nuevo. Los dos almacenes se conservan. Si el fallo es del almacén: sudo bash deploy/copias.sh almacen volver"
    fi
    sleep 2
  done
  en_almacen 600 confirmar || fallo "No se ha podido eliminar el almacén anterior: se intenta en la próxima copia."
  rm -f "$MARCA_ALMACEN"
  resultado_almacen bien "$inicio"
  info "Correo eliminado, borrado también de los ficheros del motor."
}

# ------------------------------------------------------------------- main --

main() {
  local orden=${1:-}
  [ $# -eq 0 ] || shift
  case "$orden" in
    inventario) orden_inventario "$@" ;;
    parar) orden_parar "$@" ;;
    arrancar) orden_arrancar "$@" ;;
    reaplicar) orden_reaplicar "$@" ;;
    mantenimiento) orden_mantenimiento "$@" ;;
    almacen) orden_almacen "$@" ;;
    ayuda | --ayuda | -h | --help) ayuda ;;
    '') mal_uso "Falta la orden." ;;
    *) mal_uso "Orden desconocida: $orden" ;;
  esac
}

main "$@"
