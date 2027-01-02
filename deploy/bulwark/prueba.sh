#!/usr/bin/env bash
#
# Ensayo con contenedores reales de Bulwark para Mailway: Stalwart 0.16,
# Bulwark, la pasarela (nginx) y Traefik, como en producción pero con
# nombres de prueba. Comprueba:
#   - salud de Bulwark y de la pasarela, HSTS y cabeceras;
#   - 404 en la administración y el asistente para el tráfico público, y que
#     el panel sí llega a la API de administración por la red interna;
#   - la marca por dominio aplicada con el cliente de
#     server/src/modules/bulwark.ts (dos veces: la segunda no escribe) y
#     visible con Host: webmail.cliente.test; la marca de la instancia en un
#     nombre sin marca propia; la política de Mailway;
#   - acceso con un buzón ($6$): contraseña buena y mala; lectura de la
#     bandeja por el mismo camino que el navegador (JMAP con CORS);
#   - IP real: Bulwark recibe UNA sola IP (salto directo, nodo de
#     Cloudflare con CF-Connecting-IP, intentos de falsificarla);
#   - bloqueo automático del motor: un cliente sin exención queda bloqueado;
#     40 accesos fallidos a través de Bulwark no bloquean su IP (red exenta);
#     el motor los cuenta por buzón con la IP de cada visitante;
#   - el límite por IP de /api/auth/stalwart-context (antes, un oráculo de
#     contraseñas) y el de la pasarela;
#   - la cabecera Forwarded que Traefik deja pasar hasta el motor y el
#     middleware que la retira;
#   - CORS del motor para el origen del webmail;
#   - cada webmail solo para su cliente (mailway.js, con un doble del panel):
#     un buzón de otro cliente con la contraseña buena no accede y recibe el
#     motivo (X-Mailway-Acceso); con la mala, la respuesta de siempre; si el
#     panel no responde, se deja pasar;
#   - la bienvenida de Mailway: la cookie firmada de la identidad
#     (atada al nombre, sin aceptar alteraciones), /_mailway/bienvenida (con
#     y sin cookie, la vista desde otro sitio y desde el propio), el script
#     servido y añadido a las páginas, y la CSP que lo admite;
#   - el español cuando el navegador no pide un idioma de Bulwark, y el
#     cierre de la sesión de todas las cuentas que usa bienvenida.js;
#   - varias cuentas: cada ranura con su comprobación, cinco como mucho, solo
#     desde el propio webmail; un acceso normal borra las demás y salir de una
#     no toca las otras; la copia de la lista (/api/account-archive) da 404;
#   - Roundcube: el real (la imagen y los ficheros de deploy/roundcube de los
#     compose, con IMAP y SMTP del motor) en /roundcube/ de cada webmail: la
#     cookie que lo elige y la que lo deja, la raíz con ella, las direcciones
#     de antes (/anterior/ y sus rutas de la pasarela), la pasarela sana sin
#     Roundcube, las cabeceras que le llegan (X-Mailway-Diseno siempre de la
#     pasarela), sus recursos bajo /roundcube/, el acceso y la bandeja, un
#     adjunto de 20 MB, el buzón de otro cliente rechazado (mailway_acceso),
#     el acceso que no llega por el formulario descartado, el límite solo en
#     los envíos del formulario, y una pasarela con Roundcube retirado
#     (MAILWAY_DISENO_ANTERIOR=0);
#   - el acceso único de la dirección general (webmail.mwb.test): la pantalla,
#     la misma respuesta y el mismo tiempo con una contraseña mala exista o no
#     el buzón, cada uno a su correo web (Bulwark o Roundcube) con la buena,
#     también con la llave, y Roundcube si el panel no responde;
#   - con Playwright, un Chromium real (prueba-navegador.cjs: también la
#     bienvenida, el aviso de acceso denegado, «Cambiar contraseña» en
#     Configuración, el idioma, el cierre por inactividad, «Usar Roundcube»
#     desde el acceso y desde Configuración (escritorio y móvil), su «Usar
#     Bulwark», sin enlaces cuando está retirado, una sesión por buzón (sin
#     «Agregar cuenta» en el selector, la barra ni Configuración, y quien ya
#     tenía dos cuentas las sigue usando), el aviso de las notificaciones en
#     una frase y, con pestañas abiertas, el cierre de la sesión al cambiar
#     la contraseña: como mucho dos 401 del motor por navegador;
#     MWB_PESTANA_SEGUNDOS alarga cuánto se mira después).
#
#   bash deploy/bulwark/prueba.sh              # código 1 si alguna comprobación falla
#   bash deploy/bulwark/prueba.sh --conservar  # deja la pila en marcha para mirarla
#   bash deploy/bulwark/prueba.sh --retirar    # retira una pila conservada
#   MWB_PLAYWRIGHT=/ruta/node_modules/playwright bash deploy/bulwark/prueba.sh
#   MWB_IMAGEN_BULWARK=<imagen> …              # ensaya otra imagen (la CI: las de los compose)
#
# Necesita docker, curl, jq, openssl y node ≥ 20 con las dependencias del
# repositorio instaladas (npm ci): la marca se aplica con el cliente del panel.
#
# Solo crea (y borra al terminar) lo suyo: contenedores, redes y volúmenes
# mwb-* con la etiqueta mailway.ensayo=bulwark, y publica únicamente puertos
# de 127.0.0.1:22000-22999. Las subredes se pueden cambiar si chocan con
# otras (MWB_SUBRED_*). El «nodo de Cloudflare» es un contenedor con una IP
# de un rango de Cloudflare (MWB_SUBRED_CF, una /29): mientras dura el
# ensayo, este equipo no llega a esas 8 direcciones reales.

set -uo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RAIZ=$(cd "$AQUI/../.." && pwd)
CONSERVAR=0
[ "${1:-}" = "--conservar" ] && CONSERVAR=1

# Imágenes fijadas (las mismas que el README; las pruebas del servidor lo
# exigen). La CI ensaya las de los compose (MWB_IMAGEN_*), las que se
# despliegan: también en los PR de Dependabot que las suben.
IMAGEN_STALWART=${MWB_IMAGEN_STALWART:-stalwartlabs/stalwart:v0.16.25@sha256:74e5a7d55303ba525d939c6bf97ed4e010df7521f52d80afc22a815b66bd53f3}
IMAGEN_BULWARK=${MWB_IMAGEN_BULWARK:-ghcr.io/bulwarkmail/webmail:1.22.2@sha256:707097284fdb66163c6fc4a6349fb0b82029054097063eb257b017eee2832e83}
IMAGEN_NGINX=${MWB_IMAGEN_NGINX:-nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce}
IMAGEN_TRAEFIK=${MWB_IMAGEN_TRAEFIK:-traefik:v3.7.14@sha256:575fa15b135078fe5e50aa847987d96dbddd7b093c172429618404df73f3fa7c}
# Roundcube, la imagen y los valores de deploy/docker-compose.mail.yml.
COMPOSE_CORREO=$RAIZ/deploy/docker-compose.mail.yml
valor_compose() { sed -n "s/^ *$1: *//p" "$COMPOSE_CORREO" | head -n1 | tr -d "'\""; }
IMAGEN_ROUNDCUBE=${MWB_IMAGEN_ROUNDCUBE:-$(sed -n 's/^ *image: *\(roundcube\/roundcubemail:[^ ]*\)$/\1/p' "$COMPOSE_CORREO" | head -n1)}

ETIQUETA=mailway.ensayo=bulwark
SUBRED_INTERNA=${MWB_SUBRED_INTERNA:-10.222.53.0/24}
SUBRED_BORDE=${MWB_SUBRED_BORDE:-10.222.54.0/24}
SUBRED_ECO=${MWB_SUBRED_ECO:-10.222.55.0/24}
SUBRED_CALLE=${MWB_SUBRED_CALLE:-10.222.56.0/24}
SUBRED_CF=${MWB_SUBRED_CF:-131.0.75.240/29}
PUERTO_MOTOR=${MWB_PUERTO_MOTOR:-22080}
PUERTO_BULWARK=${MWB_PUERTO_BULWARK:-22030}
PUERTO_TRAEFIK=${MWB_PUERTO_TRAEFIK:-22443}
PUERTO_PANEL=${MWB_PUERTO_PANEL:-22041}

# Primeros tres octetos de cada /24 y de la /29 de Cloudflare.
pre() { local s=${1%/*}; echo "${s%.*}"; }
I=$(pre "$SUBRED_INTERNA")
B=$(pre "$SUBRED_BORDE")
E=$(pre "$SUBRED_ECO")
C=$(pre "$SUBRED_CALLE")
CF_BASE=${SUBRED_CF%/*}
CF_PRE=${CF_BASE%.*}
CF_ULTIMO=${CF_BASE##*.}
IP_MOTOR=$I.10
IP_MOTOR_BORDE=$B.10
IP_BULWARK=$I.20
IP_TRAEFIK_BORDE=$B.5
IP_TRAEFIK_ECO=$E.5
IP_TRAEFIK_CALLE=$C.5
IP_TRAEFIK_CF=$CF_PRE.$((CF_ULTIMO + 2))
IP_CF_1=$CF_PRE.$((CF_ULTIMO + 3))
IP_ROUNDCUBE=$I.30

CONTENEDORES=(mwb-stalwart mwb-bulwark mwb-pasarela mwb-pasarela-eco mwb-pasarela-retirada mwb-eco mwb-panel mwb-roundcube mwb-traefik)
REDES=(mwb-interna mwb-borde mwb-eco mwb-calle mwb-cf)
VOLUMENES=(mwb-bulwark-ajustes mwb-bulwark-admin mwb-bulwark-estado mwb-stalwart-datos mwb-stalwart-etc mwb-roundcube-db)

for programa in docker curl jq openssl node; do
  command -v "$programa" >/dev/null 2>&1 || { echo "Falta $programa." >&2; exit 1; }
done
[ -d "$RAIZ/node_modules/tsx" ] || { echo "Faltan las dependencias del repositorio: ejecuta npm ci en $RAIZ." >&2; exit 1; }

TMP=$(mktemp -d)
FALLOS=0
TERMINADA=0

# Solo lo que lleva la etiqueta del ensayo: nunca un contenedor ajeno.
retirar() {
  local nombre
  for nombre in "${CONTENEDORES[@]}"; do
    [ "$(docker inspect -f '{{index .Config.Labels "mailway.ensayo"}}' "$nombre" 2>/dev/null)" = bulwark ] &&
      docker rm -f "$nombre" >/dev/null 2>&1
  done
  for nombre in $(docker ps -aq --filter "label=$ETIQUETA" --filter 'name=^mwb-'); do
    docker rm -f "$nombre" >/dev/null 2>&1
  done
  for nombre in "${REDES[@]}"; do
    [ "$(docker network inspect -f '{{index .Labels "mailway.ensayo"}}' "$nombre" 2>/dev/null)" = bulwark ] &&
      docker network rm "$nombre" >/dev/null 2>&1
  done
  for nombre in "${VOLUMENES[@]}"; do
    [ "$(docker volume inspect -f '{{index .Labels "mailway.ensayo"}}' "$nombre" 2>/dev/null)" = bulwark ] &&
      docker volume rm "$nombre" >/dev/null 2>&1
  done
  return 0
}
al_salir() {
  if [ "$CONSERVAR" = 1 ]; then
    # Traefik y Bulwark montan ficheros de $TMP: se quedan con la pila.
    echo "Pila conservada (--conservar), con sus ficheros en $TMP. Para retirarla: bash $0 --retirar && rm -rf $TMP" >&2
  else
    retirar
    rm -rf "$TMP"
  fi
  [ "$TERMINADA" = 1 ] || echo "FALLO - el ensayo terminó antes de tiempo" >&2
}
if [ "${1:-}" = "--retirar" ]; then
  retirar
  rm -rf "$TMP"
  exit 0
fi
trap al_salir EXIT

ok() { printf 'ok - %s\n' "$1"; }
fallo() {
  printf 'FALLO - %s\n' "$1"
  [ -n "${2:-}" ] && printf '        %s\n' "$2"
  FALLOS=$((FALLOS + 1))
}
# comprobar «descripción» «esperado» «obtenido»
comprobar() {
  if [ "$2" = "$3" ]; then ok "$1"; else fallo "$1" "esperado «$2», obtenido «$3»"; fi
}
# contiene «descripción» «texto» «fragmento»
contiene() {
  if [[ $2 == *"$3"* ]]; then ok "$1"; else fallo "$1" "no aparece «$3» en «${2:0:300}»"; fi
}
no_contiene() {
  if [[ $2 != *"$3"* ]]; then ok "$1"; else fallo "$1" "aparece «$3»"; fi
}
seccion() { printf '\n# %s\n' "$1"; }
detener() {
  echo "$1" >&2
  exit 1
}

# Imagen fijada: del registro y, si Docker Hub limita las descargas, del espejo
# de Google (mismo digest, así que es la misma imagen).
traer() {
  local imagen=$1 espejo id
  docker image inspect "$imagen" >/dev/null 2>&1 && return 0
  docker pull -q "$imagen" >/dev/null 2>&1 && return 0
  case $imagen in
    ghcr.io/*) return 1 ;;
    */*) espejo="mirror.gcr.io/$imagen" ;;
    *) espejo="mirror.gcr.io/library/$imagen" ;;
  esac
  docker pull -q "$espejo" >/dev/null 2>&1 || return 1
  # Con el nombre de Docker Hub, la referencia fijada (nombre:etiqueta@digest)
  # se resuelve en local.
  id=$(docker image inspect -f '{{.Id}}' "$espejo") || return 1
  docker tag "$id" "${imagen%@*}" && docker image inspect "$imagen" >/dev/null 2>&1
}

esperar() { # esperar «qué» «orden…»: hasta 90 s (MWB_ESPERA, en segundos, para otro plazo)
  local que=$1 i
  shift
  for i in $(seq 1 "${MWB_ESPERA:-90}"); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 1
  done
  detener "No responde: $que"
}

# Cliente en una red, con una IP concreta, que resuelve los nombres de la
# prueba hacia Traefik y confía en la CA de prueba. El guion llega por la
# entrada estándar. La imagen del motor trae bash y curl.
cliente() {
  local red=$1 ip=$2 traefik
  shift 2
  case $red in
    mwb-calle) traefik=$IP_TRAEFIK_CALLE ;;
    mwb-cf) traefik=$IP_TRAEFIK_CF ;;
    mwb-eco) traefik=$IP_TRAEFIK_ECO ;;
    *) traefik=$IP_TRAEFIK_BORDE ;;
  esac
  docker run --rm -i --label "$ETIQUETA" --network "$red" --ip "$ip" \
    --add-host "webmail.cliente.test:$traefik" --add-host "webmail.otro.test:$traefik" \
    --add-host "eco.cliente.test:$traefik" --add-host "mail.mwb.test:$traefik" \
    --add-host "mail-crudo.mwb.test:$traefik" --add-host "correo.retirado.test:$traefik" --add-host "webmail.mwb.test:$traefik" \
    -v "$TMP/tls/ca.pem:/ca.pem:ro" "$@" --entrypoint bash "$IMAGEN_STALWART" -s
}

# Llamada JMAP de administración al motor (administrador de recuperación).
jmap() {
  curl -sS -u "admin:$CLAVE_MOTOR" -H 'Content-Type: application/json' \
    "http://127.0.0.1:$PUERTO_MOTOR/jmap" -d "$1"
}
# Igual, pero falla si algún método o elemento devuelve error.
jmap_ok() {
  local respuesta
  respuesta=$(jmap "$1") || return 1
  if [ "$(jq '[.methodResponses[]? | select(.[0] == "error" or (.[1].notCreated // {} | length > 0) or (.[1].notUpdated // {} | length > 0))] | length' <<<"$respuesta" 2>/dev/null)" != 0 ]; then
    echo "$respuesta" >&2
    return 1
  fi
  printf '%s' "$respuesta"
}
USING='"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"]'

retirar

# ---------------------------------------------------------------- Preparar --

seccion 'Imágenes'
[ -n "$IMAGEN_ROUNDCUBE" ] || detener "No se encuentra la imagen de Roundcube en $COMPOSE_CORREO."
for imagen in "$IMAGEN_STALWART" "$IMAGEN_BULWARK" "$IMAGEN_NGINX" "$IMAGEN_TRAEFIK" "$IMAGEN_ROUNDCUBE"; do
  traer "$imagen" || detener "No se ha podido descargar $imagen."
  ok "imagen $imagen"
done

# CA y certificado de prueba para todos los nombres (Traefik y el 443 del motor).
mkdir -p "$TMP/tls" "$TMP/traefik"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 \
  -keyout "$TMP/tls/ca.key" -out "$TMP/tls/ca.pem" -subj '/CN=CA del ensayo de Mailway' >/dev/null 2>&1
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj '/CN=mail.mwb.test' \
  -keyout "$TMP/tls/servidor.key" -out "$TMP/tls/servidor.csr" >/dev/null 2>&1
printf 'subjectAltName=DNS:mail.mwb.test,DNS:mail-crudo.mwb.test,DNS:webmail.cliente.test,DNS:webmail.otro.test,DNS:eco.cliente.test,DNS:correo.retirado.test,DNS:webmail.mwb.test\nextendedKeyUsage=serverAuth\n' >"$TMP/tls/ext.cnf"
openssl x509 -req -in "$TMP/tls/servidor.csr" -CA "$TMP/tls/ca.pem" -CAkey "$TMP/tls/ca.key" -CAcreateserial \
  -days 2 -extfile "$TMP/tls/ext.cnf" -out "$TMP/tls/servidor.pem" >/dev/null 2>&1 || detener 'No se ha podido crear el certificado de prueba.'
chmod 644 "$TMP/tls/"*

seccion 'Redes'
crear_red() {
  docker network create --label "$ETIQUETA" --subnet "$2" "$1" >/dev/null 2>"$TMP/red.err" ||
    detener "No se ha podido crear la red $1 ($2): $(cat "$TMP/red.err"). Cambia MWB_SUBRED_*."
}
crear_red mwb-interna "$SUBRED_INTERNA"
crear_red mwb-borde "$SUBRED_BORDE"
crear_red mwb-eco "$SUBRED_ECO"
crear_red mwb-calle "$SUBRED_CALLE"
crear_red mwb-cf "$SUBRED_CF"
ok "redes mwb-* (exenta $SUBRED_INTERNA, Cloudflare $SUBRED_CF)"

# ------------------------------------------------------------------- Motor --

seccion 'Motor (Stalwart 0.16)'
CLAVE_MOTOR=$(openssl rand -hex 16)
for v in mwb-stalwart-datos mwb-stalwart-etc; do docker volume create --label "$ETIQUETA" "$v" >/dev/null; done
docker run -d --name mwb-stalwart --label "$ETIQUETA" --hostname mail.mwb.test \
  --network mwb-interna --ip "$IP_MOTOR" -p "127.0.0.1:$PUERTO_MOTOR:8080" \
  -v mwb-stalwart-datos:/var/lib/stalwart -v mwb-stalwart-etc:/etc/stalwart \
  -e STALWART_RECOVERY_ADMIN="admin:$CLAVE_MOTOR" "$IMAGEN_STALWART" >/dev/null || detener 'No arranca el motor.'
docker network connect --ip "$IP_MOTOR_BORDE" mwb-borde mwb-stalwart
esperar 'el motor (arranque inicial)' curl -fsS "http://127.0.0.1:$PUERTO_MOTOR/healthz/live"
jmap_ok "{$USING,\"methodCalls\":[[\"x:Bootstrap/set\",{\"update\":{\"singleton\":{\"serverHostname\":\"mail.mwb.test\",\"defaultDomain\":\"mwb.test\",\"requestTlsCertificate\":false,\"generateDkimKeys\":false,\"tracer\":{\"@type\":\"Stdout\"}}}},\"c\"]]}" >/dev/null ||
  detener 'Falla el arranque inicial del motor (x:Bootstrap).'
docker restart mwb-stalwart >/dev/null
esperar 'el motor (tras el arranque inicial)' curl -fsS "http://127.0.0.1:$PUERTO_MOTOR/healthz/ready"
ok 'motor arrancado y configurado (x:Bootstrap y reinicio)'

CLAVE_ANA="Prueba-Ana-$(openssl rand -hex 6)"
HASH_ANA=$(openssl passwd -6 "$CLAVE_ANA")
R=$(jmap_ok "{$USING,\"methodCalls\":[[\"x:Domain/set\",{\"create\":{\"d\":{\"name\":\"cliente.test\"}}},\"a\"]]}") || detener 'No se ha podido crear el dominio.'
DOMINIO=$(jq -r '.methodResponses[0][1].created.d.id' <<<"$R")
jmap_ok "$(jq -n --arg d "$DOMINIO" --arg h "$HASH_ANA" "{$USING,\"methodCalls\":[[\"x:Account/set\",{\"create\":{\"u\":{\"@type\":\"User\",\"name\":\"ana\",\"domainId\":\$d,\"description\":\"Ana de Cliente\",\"credentials\":{\"0\":{\"@type\":\"Password\",\"secret\":\$h}}}}},\"a\"]]}")" >/dev/null ||
  detener 'No se ha podido crear el buzón.'
ok "dominio cliente.test y buzón ana@cliente.test con hash \$6\$ (JMAP)"

# Ajustes que Bulwark necesita del motor: CORS para el origen de cada
# webmail, IP real detrás de Traefik, la red de Bulwark exenta del bloqueo y
# el certificado de MAIL_HOSTNAME en el 443 interno. Umbral de bloqueo bajo
# (10 fallos) para que el ensayo lo alcance.
R=$(jmap_ok "$(jq -n --rawfile c "$TMP/tls/servidor.pem" --rawfile k "$TMP/tls/servidor.key" --arg red "$SUBRED_INTERNA" "{$USING,\"methodCalls\":[
  [\"x:Http/set\",{\"update\":{\"singleton\":{\"usePermissiveCors\":true,\"useXForwarded\":true}}},\"a\"],
  [\"x:AllowedIp/set\",{\"create\":{\"i\":{\"address\":\$red,\"reason\":\"Red interna de Mailway (Bulwark)\"}}},\"b\"],
  [\"x:Security/set\",{\"update\":{\"singleton\":{\"authBanRate\":{\"count\":10,\"period\":86400000}}}},\"c\"],
  [\"x:Certificate/set\",{\"create\":{\"k\":{\"certificate\":{\"@type\":\"Text\",\"value\":\$c},\"privateKey\":{\"@type\":\"Text\",\"secret\":\$k}}}},\"d\"]]}")") ||
  detener 'No se han podido aplicar los ajustes del motor.'
CERTIFICADO=$(jq -r '.methodResponses[3][1].created.k.id' <<<"$R")
jmap_ok "{$USING,\"methodCalls\":[[\"x:SystemSettings/set\",{\"update\":{\"singleton\":{\"defaultCertificateId\":\"$CERTIFICADO\"}}},\"a\"],[\"x:Action/set\",{\"create\":{\"r\":{\"@type\":\"ReloadSettings\"},\"t\":{\"@type\":\"ReloadTlsCertificates\"}}},\"b\"]]}" >/dev/null ||
  detener 'No se han podido recargar los ajustes del motor.'
ok 'motor: CORS permisivo, X-Forwarded, red exenta, umbral de 10 fallos y certificado en el 443'
# Este ensayo es de Bulwark y de su pasarela, no de cuándo aplica el motor una
# recarga: con Internet (la CI), la 0.16 termina de arrancar en segundo plano
# y una recarga recién arrancado puede no llegar a aplicarse (sin CORS en el
# preflight). Se reinicia, como hacen la instalación y la migración tras
# aplicar los ajustes, para que arranque con ellos ya guardados.
docker restart mwb-stalwart >/dev/null
esperar 'el motor (con los ajustes)' curl -fsS "http://127.0.0.1:$PUERTO_MOTOR/healthz/ready"

# Un mensaje en la bandeja de entrada (subida y Email/import como el titular).
dejar_mensaje() { # dejar_mensaje <buzón> <contraseña> <asunto>
  local buzon=$1 clave=$2 asunto=$3 cuenta blob bandeja r
  printf 'From: Remitente <remitente@ejemplo.test>\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@ejemplo.test>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHola.\r\n' \
    "$buzon" "$asunto" "$(date -R)" "$(openssl rand -hex 8)" >"$TMP/mensaje.eml"
  cuenta=$(curl -sS -u "$buzon:$clave" "http://127.0.0.1:$PUERTO_MOTOR/jmap/session" | jq -r '.primaryAccounts["urn:ietf:params:jmap:mail"]')
  blob=$(curl -sS -u "$buzon:$clave" -H 'Content-Type: message/rfc822' --data-binary "@$TMP/mensaje.eml" \
    "http://127.0.0.1:$PUERTO_MOTOR/jmap/upload/$cuenta/" | jq -r .blobId)
  bandeja=$(curl -sS -u "$buzon:$clave" -H 'Content-Type: application/json' "http://127.0.0.1:$PUERTO_MOTOR/jmap" \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:ietf:params:jmap:mail\"],\"methodCalls\":[[\"Mailbox/query\",{\"accountId\":\"$cuenta\",\"filter\":{\"role\":\"inbox\"}},\"a\"]]}" |
    jq -r '.methodResponses[0][1].ids[0]')
  r=$(curl -sS -u "$buzon:$clave" -H 'Content-Type: application/json' "http://127.0.0.1:$PUERTO_MOTOR/jmap" \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:ietf:params:jmap:mail\"],\"methodCalls\":[[\"Email/import\",{\"accountId\":\"$cuenta\",\"emails\":{\"m\":{\"blobId\":\"$blob\",\"mailboxIds\":{\"$bandeja\":true},\"keywords\":{}}}},\"a\"]]}")
  [ "$(jq -r '.methodResponses[0][1].created.m.id // empty' <<<"$r")" != "" ] || detener "No se ha podido dejar el mensaje de prueba: $r"
}
ASUNTO="Prueba de Bulwark $(openssl rand -hex 4)"
dejar_mensaje ana@cliente.test "$CLAVE_ANA" "$ASUNTO"
ok 'mensaje de prueba en la bandeja de entrada de ana'

# Un segundo buzón, limpio, para el navegador (al final del ensayo).
CLAVE_EVA="Prueba-Eva-$(openssl rand -hex 6)"
R=$(jmap_ok "$(jq -n --arg d "$DOMINIO" --arg h "$(openssl passwd -6 "$CLAVE_EVA")" "{$USING,\"methodCalls\":[[\"x:Account/set\",{\"create\":{\"u\":{\"@type\":\"User\",\"name\":\"eva\",\"domainId\":\$d,\"description\":\"Eva de Cliente\",\"credentials\":{\"0\":{\"@type\":\"Password\",\"secret\":\$h}}}}},\"a\"]]}")") ||
  detener 'No se ha podido crear el segundo buzón.'
CUENTA_EVA=$(jq -r '.methodResponses[0][1].created.u.id' <<<"$R")
ASUNTO_EVA="Hola Eva $(openssl rand -hex 4)"
dejar_mensaje eva@cliente.test "$CLAVE_EVA" "$ASUNTO_EVA"
ok 'segundo buzón (eva@cliente.test) con su mensaje'

# Un tercero para Roundcube (y la segunda cuenta del navegador), también limpio.
CLAVE_RITA="Prueba-Rita-$(openssl rand -hex 6)"
jmap_ok "$(jq -n --arg d "$DOMINIO" --arg h "$(openssl passwd -6 "$CLAVE_RITA")" "{$USING,\"methodCalls\":[[\"x:Account/set\",{\"create\":{\"u\":{\"@type\":\"User\",\"name\":\"rita\",\"domainId\":\$d,\"description\":\"Rita de Cliente\",\"credentials\":{\"0\":{\"@type\":\"Password\",\"secret\":\$h}}}}},\"a\"]]}")" >/dev/null ||
  detener 'No se ha podido crear el tercer buzón.'
ASUNTO_RITA="Hola Rita $(openssl rand -hex 4)"
dejar_mensaje rita@cliente.test "$CLAVE_RITA" "$ASUNTO_RITA"
ok 'tercer buzón (rita@cliente.test) con su mensaje, para Roundcube'

# ----------------------------------------------------------------- Bulwark --

seccion 'Bulwark y pasarela'
CLAVE_ADMIN_BULWARK=$(openssl rand -hex 24)
# Marca propia del cliente de prueba, servida por Bulwark en su mismo origen.
# Next.js solo sirve los ficheros de public/ que existen al arrancar: por eso
# se montan antes (en producción, la marca de cada cliente va por https o por
# la subida de la API de administración de Bulwark; ver README).
mkdir -p "$TMP/marca-clientes/cliente"
printf '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#7a2e8c"/></svg>\n' \
  | tee "$TMP/marca-clientes/cliente/logo.svg" >"$TMP/marca-clientes/cliente/favicon.svg"
chmod -R a+rX "$TMP/marca-clientes"
for v in mwb-bulwark-ajustes mwb-bulwark-admin mwb-bulwark-estado; do docker volume create --label "$ETIQUETA" "$v" >/dev/null; done
# Como en producción: raíz en solo lectura, sin capacidades, en la red exenta
# y con el nombre del motor apuntando a su IP interna (las comprobaciones de
# acceso de Bulwark salen desde esa red).
docker run -d --name mwb-bulwark --label "$ETIQUETA" \
  --network mwb-interna --ip "$IP_BULWARK" -p "127.0.0.1:$PUERTO_BULWARK:3000" \
  --add-host "mail.mwb.test:$IP_MOTOR" \
  --read-only --tmpfs /tmp:size=64m --tmpfs /app/.next/cache:size=64m,uid=1001,gid=1001 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --env-file "$AQUI/bulwark.env" \
  -e JMAP_SERVER_URL=https://mail.mwb.test \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e ADMIN_PASSWORD="$CLAVE_ADMIN_BULWARK" \
  -e APP_NAME='Correo Mailway' \
  -e LOGIN_WEBSITE_URL=https://panel.mwb.test/mi-buzon \
  -e NODE_EXTRA_CA_CERTS=/etc/mailway/ca.pem \
  -v "$TMP/tls/ca.pem:/etc/mailway/ca.pem:ro" \
  -v "$AQUI/marca/mailway:/app/public/branding/mailway:ro" \
  -v "$TMP/marca-clientes:/app/public/branding/clientes:ro" \
  -v mwb-bulwark-ajustes:/app/data/settings -v mwb-bulwark-admin:/app/data/admin -v mwb-bulwark-estado:/app/data/admin-state \
  "$IMAGEN_BULWARK" >/dev/null || detener 'No arranca Bulwark.'
docker network connect --alias mailway-bulwark mwb-borde mwb-bulwark
esperar 'Bulwark' curl -fsS "http://127.0.0.1:$PUERTO_BULWARK/api/health"

# Doble del panel: lo que la pasarela (mailway.js) le pregunta, con las mismas
# rutas, el mismo secreto (X-Mailway-Token) y las mismas respuestas que
# server/src/modules/webmailacceso.ts. Cada webmail.<dominio> es de un
# cliente: solo acceden las direcciones de ese dominio; cualquier otro nombre
# es la dirección general, abierta a todos. La bienvenida se muestra una vez
# a los buzones de MWB_BIENVENIDA, firmada por el servicio («Nubimio») con un
# PNG de verdad (el navegador lo cambia por uno dibujado con su texto). Por
# 127.0.0.1:$PUERTO_PANEL, /_ensayo/* deja ver qué le han preguntado, olvidar
# las vistas y cambiar el logotipo. Corre con el node de la imagen de Bulwark.
TOKEN_WEBMAIL=$(openssl rand -hex 24)
mkdir -p "$TMP/panel"
cat >"$TMP/panel/panel.js" <<'EOF'
'use strict';
const http = require('node:http');
const zlib = require('node:zlib');

const TOKEN = process.env.MWB_TOKEN || '';
// La dirección general del correo web (el acceso único) y los buzones cuyo cliente usa Bulwark.
const GENERAL = 'webmail.mwb.test';
const CON_BULWARK = new Set((process.env.MWB_CON_BULWARK || '').split(',').filter(Boolean));
const MOSTRAR = new Set((process.env.MWB_BIENVENIDA || '').split(',').filter(Boolean));
const vistas = new Set();
const llamadas = [];
// Llave de acceso: códigos de un solo uso que prepara el ensayo (/_ensayo/llave)
// como los daría «Mi buzón» tras comprobar la llave, y las sesiones retiradas.
const codigos = new Map();
const retiradas = [];

/** PNG de 96×32 de un solo color: un logotipo propio del servicio (sin él, la bienvenida lleva el de Nubimio). */
function pngSencillo() {
  const trozo = (tipo, datos) => {
    const cabecera = Buffer.alloc(4);
    cabecera.writeUInt32BE(datos.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(tipo), datos])));
    return Buffer.concat([cabecera, Buffer.from(tipo), datos, crc]);
  };
  const [ancho, alto] = [96, 32];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr.set([8, 6], 8);
  const fila = Buffer.alloc(1 + ancho * 4);
  for (let x = 0; x < ancho; x++) fila.set([15, 118, 110, 255], 1 + x * 4);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    trozo('IHDR', ihdr),
    trozo('IDAT', zlib.deflateSync(Buffer.concat(Array(alto).fill(fila)))),
    trozo('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}
const logos = { claro: pngSencillo(), oscuro: null };

http.createServer((peticion, respuesta) => {
  let cuerpo = '';
  peticion.on('data', (trozo) => { cuerpo += trozo; });
  peticion.on('end', () => {
    const responder = (estado, datos) => {
      respuesta.writeHead(estado, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      respuesta.end(JSON.stringify(datos));
    };
    const ruta = peticion.url.split('?')[0];
    let datos = {};
    try { datos = cuerpo ? JSON.parse(cuerpo) : {}; } catch { return responder(400, { error: 'JSON', code: 'bad_request' }); }
    if (ruta === '/_ensayo/estado') return responder(200, { llamadas, vistas: [...vistas], retiradas });
    if (ruta === '/_ensayo/reiniciar') { vistas.clear(); llamadas.length = 0; retiradas.length = 0; return responder(200, { ok: true }); }
    if (ruta === '/_ensayo/llave') {
      const codigo = require('node:crypto').randomBytes(32).toString('base64url');
      codigos.set(codigo, { usuario: datos.usuario, contrasena: datos.contrasena, host: String(datos.host || '').toLowerCase() });
      return responder(200, { codigo });
    }
    // GET /api/webmail/llave/portal: el «Mi buzón» de un webmail Bulwark de cliente.
    if (ruta === '/api/webmail/llave/portal' && peticion.method === 'GET') {
      if (peticion.headers['x-mailway-token'] !== TOKEN) return responder(401, { error: 'El token del webmail no es válido.', code: 'webmail_token_invalid' });
      const q = new URL(peticion.url, 'http://panel').searchParams;
      const h = String(q.get('host') || '').toLowerCase();
      llamadas.push({ ruta, host: h, webmail: q.get('webmail') });
      // La dirección general (el acceso único): el «Mi buzón» de la instancia.
      if (h === GENERAL) return responder(200, { portal: 'https://panel.mwb.test' });
      if (q.get('webmail') !== 'bulwark' || !h.startsWith('webmail.') || h === 'webmail.otro.test') {
        return responder(404, { error: 'Este webmail no admite llaves de acceso.', code: 'not_found' });
      }
      return responder(200, { portal: `https://panel.${h.slice('webmail.'.length)}` });
    }
    if (ruta === '/_ensayo/logo') { logos.claro = datos.claro ?? null; logos.oscuro = datos.oscuro ?? null; return responder(200, { ok: true }); }
    if (peticion.method !== 'POST' || peticion.headers['x-mailway-token'] !== TOKEN) {
      return responder(401, { error: 'El token del webmail no es válido.', code: 'webmail_token_invalid' });
    }
    const host = String(datos.host || '').toLowerCase();
    const usuario = String(datos.user || '').toLowerCase();
    llamadas.push({ ruta, host, usuario, repaso: datos.repaso === true });
    const dominio = host.startsWith('webmail.') && host !== GENERAL ? host.slice('webmail.'.length) : null;
    const permitido = !dominio || usuario.endsWith(`@${dominio}`);
    const clave = `${host} ${usuario}`;
    if (ruta === '/api/webmail/destino') return responder(200, { usuario, correoWeb: CON_BULWARK.has(usuario) ? 'bulwark' : 'roundcube' });
    if (ruta === '/api/webmail/acceso') return responder(200, { permitido });
    if (ruta === '/api/webmail/bienvenida') {
      // Con «repaso» (la guía que se pide desde Ajustes) se ofrece aunque ya se viera.
      const toca = datos.repaso === true ? true : MOSTRAR.has(usuario) && !vistas.has(clave);
      if (!dominio || !permitido) return responder(200, { mostrar: false });
      // Su «Mi buzón», con la bienvenida o sin ella (Configuración → «Cambiar contraseña»).
      const miBuzonUrl = `https://panel.${dominio}/mi-buzon`;
      if (!toca) return responder(200, { mostrar: false, miBuzonUrl });
      return responder(200, {
        mostrar: true,
        marca: { nombre: 'Nubimio', logoClaro: logos.claro, logoOscuro: logos.oscuro },
        funciones: { calendario: true, contactos: true },
        miBuzonUrl,
      });
    }
    if (ruta === '/api/webmail/llave') {
      const entrada = codigos.get(String(datos.codigo || ''));
      llamadas[llamadas.length - 1].recordar = datos.recordar === true;
      // Como el panel: Roundcube no dice el nombre; la pasarela, siempre.
      if (!entrada || (datos.host !== undefined && entrada.host !== String(datos.host).toLowerCase())) {
        return responder(404, { error: 'El código no es válido o ha caducado.', code: 'passkey_code_invalid' });
      }
      codigos.delete(String(datos.codigo));
      const sesion = `wml_${require('node:crypto').randomBytes(6).toString('hex')}`;
      const expira = Date.now() + (datos.recordar === true ? 7 * 24 : 12) * 3600 * 1000;
      return responder(200, { usuario: entrada.usuario, contrasena: entrada.contrasena, sesion, expira });
    }
    if (ruta === '/api/webmail/llave/salir') {
      retiradas.push(String(datos.sesion || ''));
      return responder(200, { ok: true });
    }
    if (ruta === '/api/webmail/bienvenida/vista') {
      const marcada = Boolean(dominio && permitido && !vistas.has(clave));
      if (marcada) vistas.add(clave);
      return responder(200, { ok: true, marcada });
    }
    return responder(404, { error: 'Ruta no encontrada.', code: 'not_found' });
  });
}).listen(4100);
EOF
chmod -R a+rX "$TMP/panel"
docker run -d --name mwb-panel --label "$ETIQUETA" --network mwb-borde --ip "$B.40" -p "127.0.0.1:$PUERTO_PANEL:4100" \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -e MWB_TOKEN="$TOKEN_WEBMAIL" -e MWB_BIENVENIDA=eva@cliente.test -e MWB_CON_BULWARK=ana@cliente.test,eva@cliente.test -v "$TMP/panel:/ensayo:ro" \
  --entrypoint node "$IMAGEN_BULWARK" /ensayo/panel.js >/dev/null || detener 'No arranca el doble del panel.'
esperar 'el doble del panel' curl -fsS "http://127.0.0.1:$PUERTO_PANEL/_ensayo/estado"

# Roundcube, como en deploy/docker-compose.mail.yml: la
# misma imagen, el mismo entorno y los mismos ficheros de deploy/roundcube,
# con IMAP y SMTP del motor por la red exenta y el doble del panel. Al
# principio solo en esa red: la pasarela arranca sin poder llegar a él, y
# después se le da el nombre mailway-webmail en la de Traefik.
RC=$RAIZ/deploy/roundcube
MONTAJES_RC=(-v mwb-roundcube-db:/var/roundcube/db -v "$RC/mailway.php:/var/roundcube/config/mailway.php:ro"
  -v "$RC/diagnostico:/opt/mailway:ro" -v "$RC/traspaso:/opt/mailway-traspaso:ro"
  -v "$RC/traspaso/apache.conf:/etc/apache2/conf-enabled/mailway-traspaso.conf:ro"
  -v "$RC/cabeceras.conf:/etc/apache2/conf-enabled/mailway-cabeceras.conf:ro")
for complemento in mailway_theme mailway_perfil mailway_sesion mailway_cuentas mailway_llave mailway_multicuenta mailway_acceso mailway_adjuntos mailway_remitente mailway_spam; do
  MONTAJES_RC+=(-v "$RC/$complemento:/var/www/html/plugins/$complemento:ro")
done
docker volume create --label "$ETIQUETA" mwb-roundcube-db >/dev/null
docker run -d --name mwb-roundcube --label "$ETIQUETA" --network mwb-interna --ip "$IP_ROUNDCUBE" \
  --add-host "mailway-mail:$IP_MOTOR" \
  -e ROUNDCUBEMAIL_DEFAULT_HOST=ssl://mailway-mail -e ROUNDCUBEMAIL_DEFAULT_PORT=993 \
  -e ROUNDCUBEMAIL_SMTP_SERVER=ssl://mailway-mail -e ROUNDCUBEMAIL_SMTP_PORT=465 \
  -e ROUNDCUBEMAIL_DB_TYPE=sqlite -e ROUNDCUBEMAIL_SKIN=elastic \
  -e ROUNDCUBEMAIL_PLUGINS="$(valor_compose ROUNDCUBEMAIL_PLUGINS)" \
  -e ROUNDCUBEMAIL_UPLOAD_MAX_FILESIZE="$(valor_compose ROUNDCUBEMAIL_UPLOAD_MAX_FILESIZE)" \
  -e ROUNDCUBEMAIL_DES_KEY="$(openssl rand -hex 12)" \
  -e MAILWAY_BRAND='Correo Mailway' -e MAILWAY_PANEL_URL=https://panel.mwb.test -e MAILWAY_WEBMAIL_HOST=webmail.mwb.test \
  -e MAILWAY_PANEL_INTERNAL_URL=http://mwb-panel:4100 -e MAILWAY_WEBMAIL_TOKEN="$TOKEN_WEBMAIL" \
  "${MONTAJES_RC[@]}" "$IMAGEN_ROUNDCUBE" >/dev/null || detener 'No arranca Roundcube.'

# Pasarela de producción (delante de Bulwark, con el doble del panel) y otra
# igual delante de un eco que devuelve las cabeceras recibidas: así se ve
# exactamente lo que le llega.
arrancar_pasarela() {
  docker run -d --name "$1" --label "$ETIQUETA" --network "$2" --ip "$3" \
    --user 101:101 --read-only --tmpfs /tmp:size=64m --cap-drop ALL --security-opt no-new-privileges:true \
    "${@:4}" -v "$AQUI/nginx:/etc/nginx/mailway:ro" "$IMAGEN_NGINX" \
    nginx -c /etc/nginx/mailway/nginx.conf -g 'daemon off;' >/dev/null
}
arrancar_pasarela mwb-pasarela mwb-borde "$B.30" \
  -e MAILWAY_WEBMAIL_HOST=webmail.mwb.test -e MAILWAY_PANEL_URL=https://panel.mwb.test \
  -e MAILWAY_PANEL_INTERNAL_URL=http://mwb-panel:4100 -e MAILWAY_WEBMAIL_TOKEN="$TOKEN_WEBMAIL" ||
  detener 'No arranca la pasarela.'
# El eco hace de Bulwark (3000) y de Roundcube (80) y devuelve además la
# ruta y el método que le llegan.
docker run -d --name mwb-eco --label "$ETIQUETA" --network mwb-eco --ip "$E.40" \
  --network-alias mailway-bulwark --network-alias mailway-webmail --entrypoint node "$IMAGEN_BULWARK" \
  -e "const h=require('http'),f=(q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify(Object.assign({'x-eco-ruta':q.url,'x-eco-metodo':q.method},q.headers)))};h.createServer(f).listen(3000);h.createServer(f).listen(80)" >/dev/null
arrancar_pasarela mwb-pasarela-eco mwb-eco "$E.30" || detener 'No arranca la pasarela de eco.'
# Otra igual, con Roundcube retirado (correo.retirado.test).
arrancar_pasarela mwb-pasarela-retirada mwb-borde "$B.31" -e MAILWAY_DISENO_ANTERIOR=0 \
  -e MAILWAY_PANEL_INTERNAL_URL=http://mwb-panel:4100 -e MAILWAY_WEBMAIL_TOKEN="$TOKEN_WEBMAIL" ||
  detener 'No arranca la pasarela con Roundcube retirado.'

# Traefik como el de Skyway (sin trustedIPs). mail.mwb.test lleva el
# middleware que retira Forwarded; mail-crudo.mwb.test es el mismo motor sin él.
cat >"$TMP/traefik/dinamica.yml" <<EOF
http:
  middlewares:
    mailway-mail-sin-forwarded:
      headers:
        customRequestHeaders:
          Forwarded: ""
  routers:
    webmail:
      rule: Host(\`webmail.cliente.test\`) || Host(\`webmail.otro.test\`) || Host(\`webmail.mwb.test\`)
      entryPoints: [websecure]
      service: pasarela
      tls: {}
    eco:
      rule: Host(\`eco.cliente.test\`)
      entryPoints: [websecure]
      service: pasarela-eco
      tls: {}
    retirado:
      rule: Host(\`correo.retirado.test\`)
      entryPoints: [websecure]
      service: pasarela-retirada
      tls: {}
    motor:
      rule: Host(\`mail.mwb.test\`)
      entryPoints: [websecure]
      service: motor
      middlewares: [mailway-mail-sin-forwarded]
      tls: {}
    motor-crudo:
      rule: Host(\`mail-crudo.mwb.test\`)
      entryPoints: [websecure]
      service: motor
      tls: {}
  services:
    pasarela:
      loadBalancer:
        servers:
          - url: http://mwb-pasarela:8080
    pasarela-eco:
      loadBalancer:
        servers:
          - url: http://mwb-pasarela-eco:8080
    pasarela-retirada:
      loadBalancer:
        servers:
          - url: http://mwb-pasarela-retirada:8080
    motor:
      loadBalancer:
        servers:
          - url: http://mwb-stalwart:8080
tls:
  stores:
    default:
      defaultCertificate:
        certFile: /etc/traefik/tls/servidor.pem
        keyFile: /etc/traefik/tls/servidor.key
EOF
docker run -d --name mwb-traefik --label "$ETIQUETA" --network mwb-borde --ip "$IP_TRAEFIK_BORDE" -p "127.0.0.1:$PUERTO_TRAEFIK:443" \
  -v "$TMP/traefik:/etc/traefik/dinamica:ro" -v "$TMP/tls:/etc/traefik/tls:ro" "$IMAGEN_TRAEFIK" \
  --entrypoints.websecure.address=:443 --providers.file.directory=/etc/traefik/dinamica --log.level=ERROR >/dev/null ||
  detener 'No arranca Traefik.'
docker network connect --ip "$IP_TRAEFIK_ECO" mwb-eco mwb-traefik
docker network connect --ip "$IP_TRAEFIK_CALLE" mwb-calle mwb-traefik
docker network connect --ip "$IP_TRAEFIK_CF" mwb-cf mwb-traefik
sleep 3

# -------------------------------------------------------------- Salud --

seccion 'Salud y cabeceras'
SALIDA=$(cliente mwb-calle "$C.50" <<'EOF'
curl -sS -D - -o /dev/null --cacert /ca.pem https://webmail.cliente.test/api/health
echo "CUERPO $(curl -sS --cacert /ca.pem https://webmail.cliente.test/api/health)"
EOF
)
contiene 'Bulwark sano a través de Traefik y la pasarela' "$SALIDA" '"status":"healthy"'
contiene 'HSTS en las respuestas de la pasarela' "$SALIDA" 'strict-transport-security: max-age=31536000'
no_contiene 'sin X-Powered-By' "${SALIDA,,}" 'x-powered-by'
comprobar 'salud propia de la pasarela (solo dentro del contenedor)' 'ok' \
  "$(docker exec mwb-pasarela wget -qO- http://127.0.0.1:8081/salud 2>/dev/null)"
comprobar 'la pasarela corre sin privilegios (usuario 101)' '101' "$(docker exec mwb-pasarela id -u 2>/dev/null)"

# --------------------------------------------------- Superficies de admin --

seccion 'Administración y asistente'
SALIDA=$(cliente mwb-calle "$C.50" <<'EOF'
for ruta in /admin /admin/ /admin/login /Admin //admin /admin/../admin /es/admin /setup /setup/ \
  /api/admin/auth /api/admin/config /api/admin/%61uth /API/ADMIN/config /api/%61dmin/config \
  /api/admin/plugins /api/admin/themes /api/admin/telemetry /api/admin/version /api/admin/audit \
  /api/setup/status /api/setup/token /api/auth/impersonate /api/account/stalwart/jmap /api/dev-jmap/x; do
  printf '%s %s\n' "$ruta" "$(curl -sS -o /dev/null -w '%{http_code}' --path-as-is --cacert /ca.pem "https://webmail.cliente.test$ruta")"
done
printf 'POST-auth %s\n' "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -H 'content-type: application/json' -d '{"password":"x"}' https://webmail.cliente.test/api/admin/auth)"
printf 'PUT-politica %s\n' "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -X PUT -H 'content-type: application/json' -d '{}' https://webmail.cliente.test/api/admin/policy)"
printf 'GET-politica %s\n' "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem https://webmail.cliente.test/api/admin/policy)"
printf 'Next-Action %s\n' "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -X POST -H 'Next-Action: 0123456789abcdef' -d '[]' https://webmail.cliente.test/es/login)"
# Accesos que no pasan por la comprobación por cliente: tokens del motor,
# inicio de sesión único, vincular un móvil y el traspaso a las aplicaciones
# de Bulwark (1.21+).
for ruta in /api/auth/totp-token-exchange /api/auth/pair/create /api/auth/pair/redeem /api/auth/sso/start /api/auth/reauth/sso \
  '/api/auth/token?slot=0' /API/AUTH/TOTP-TOKEN-EXCHANGE /api/auth/handoff/create /api/auth/handoff/redeem \
  /api/auth/handoff/web-app /api/auth/desktop-handoff/check /api/auth/desktop-handoff/park /api/auth/desktop-oauth \
  /api/auth/discover-server /api/auth/%68andoff/create; do
  printf 'TOKENS %s %s\n' "$ruta" "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -X POST -H 'Origin: https://webmail.cliente.test' \
    -H 'content-type: application/json' -d '{}' "https://webmail.cliente.test$ruta")"
done
printf 'TOKEN-PUT %s\n' "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -X PUT -H 'Origin: https://webmail.cliente.test' 'https://webmail.cliente.test/api/auth/token?slot=0')"
printf 'TOKEN-DELETE %s\n' "$(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -X DELETE -H 'Origin: https://webmail.cliente.test' 'https://webmail.cliente.test/api/auth/token?slot=0')"
EOF
)
BLOQUEADAS=$(awk '$1 !~ /^(PUT|GET|POST|Next|TOKEN)/ && $2 != "404" {print}' <<<"$SALIDA")
if [ -z "$BLOQUEADAS" ] && [ "$(grep -c ' 404$' <<<"$SALIDA")" -ge 24 ]; then
  ok 'administración, asistente, suplantación y paso x: devuelven 404 por la pasarela (también %XX, mayúsculas, // y ..)'
else
  fallo 'administración y asistente bloqueados por la pasarela' "$(tr '\n' ' ' <<<"$BLOQUEADAS")"
fi
comprobar 'acceso de administración: 404 por la pasarela' 'POST-auth 404' "$(grep '^POST-auth' <<<"$SALIDA")"
comprobar 'la política no se puede escribir por la pasarela' 'PUT-politica 404' "$(grep '^PUT-politica' <<<"$SALIDA")"
comprobar 'la política se puede leer (el correo web la necesita)' 'GET-politica 200' "$(grep '^GET-politica' <<<"$SALIDA")"
comprobar 'acciones de servidor de Next.js rechazadas' 'Next-Action 404' "$(grep '^Next-Action' <<<"$SALIDA")"
comprobar 'contraseña a tokens, inicio de sesión único, vincular un móvil y traspaso a las aplicaciones: 404 por la pasarela' '' \
  "$(awk '$1 == "TOKENS" && $3 != "404" {print $2, $3}' <<<"$SALIDA")"
comprobar 'las 15 rutas de acceso sin uso se han probado' '15' "$(grep -c '^TOKENS ' <<<"$SALIDA")"
comprobar 'renovar tokens OAuth: 404' 'TOKEN-PUT 404' "$(grep '^TOKEN-PUT' <<<"$SALIDA")"
comprobar 'cerrar sesión (DELETE /api/auth/token) sigue llegando a Bulwark' 'llega' \
  "$(awk '$1 == "TOKEN-DELETE" {print ($2 != "404" && $2 != "000") ? "llega" : $2}' <<<"$SALIDA")"

# Por dentro (como el panel): la administración existe y responde.
comprobar 'por la red interna: /admin existe' '200' "$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PUERTO_BULWARK/admin")"
comprobar 'por la red interna: la API de administración pide sesión' '401' "$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PUERTO_BULWARK/api/admin/config")"
comprobar 'por la red interna: administración activa solo con contraseña' 'true false' \
  "$(curl -sS "http://127.0.0.1:$PUERTO_BULWARK/api/admin/auth" | jq -r '"\(.enabled) \(.stalwartAutoLogin)"')"

# -------------------------------------------------------- Varias cuentas --

seccion 'Varias cuentas'
SALIDA=$(cliente mwb-calle "$C.51" -e "CLAVE_ANA=$CLAVE_ANA" -e "CLAVE_EVA=$CLAVE_EVA" <<'EOF'
W=https://webmail.cliente.test
c() { curl -sS --path-as-is --cacert /ca.pem "$@"; }
# abre <webmail> <ranura> <buzón> <clave> <página de la que viene> [opciones de curl]
abre() {
  local web=$1 ranura=$2 buzon=$3 clave=$4 pagina=$5
  shift 5
  c -H "Origin: $web" -H "Referer: $web$pagina" -H 'content-type: application/json' "$@" "$web/api/auth/session?slot=$ranura" \
    -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"$buzon\",\"password\":\"$clave\",\"slot\":$ranura}"
}
nombres() { awk '$6 ~ /^jmap_session/ {print $6}' "$1" | sort | tr '\n' ' '; }
echo "PANTALLA $(c -o /dev/null -w '%{http_code}' "$W/es/login?mode=add-account")"
abre $W 0 ana@cliente.test "$CLAVE_ANA" /es/login -c /tmp/g -o /dev/null
abre $W 1 eva@cliente.test "$CLAVE_EVA" '/es/login?mode=add-account' -b /tmp/g -c /tmp/g -o /dev/null
echo "DOS $(nombres /tmp/g)"
echo "DE-QUIEN $(c -b /tmp/g "$W/api/auth/session?slot=0" | grep -o '"username":"[^"]*"') $(c -b /tmp/g "$W/api/auth/session?slot=1" | grep -o '"username":"[^"]*"')"
# El tope y las ranuras que no valen, también repetidas o distintas en el cuerpo.
for consulta in 'slot=5' 'slot=49' 'slot=-1' 'slot=x' 'slot=0&slot=1' 'slo%74=7'; do
  echo "RANURA $consulta $(c -o /dev/null -w '%{http_code}' -b /tmp/g "$W/api/auth/session?$consulta")"
done
echo "CUERPO $(c -o /dev/null -w '%{http_code}' -H "Origin: $W" -H 'content-type: application/json' "$W/api/auth/session?slot=1" -d '{"slot":2}')"
# Desde otra web, sin Origin o sin JSON: ni se añade ni se cierra nada.
for origen in 'Origin: https://atacante.test' 'Origin;'; do
  for ruta in '/api/auth/session?all=true' '/api/auth/token?all=true'; do
    echo "AJENO $(c -o /dev/null -w '%{http_code}' -b /tmp/g -X DELETE -H "$origen" "$W$ruta")"
  done
  echo "AJENO $(c -o /dev/null -w '%{http_code}' -b /tmp/g -X PUT -H "$origen" "$W/api/auth/session?slot=0")"
done
echo "AJENO $(c -o /dev/null -w '%{http_code}' -H "Origin: $W" -H 'content-type: text/plain' "$W/api/auth/session?slot=0" -d '{"slot":0}')"
# Otro cliente: la segunda ranura se comprueba igual que la primera.
echo "OTRO-CLIENTE $(abre https://webmail.otro.test 1 eva@cliente.test "$CLAVE_EVA" '/es/login?mode=add-account' -o /dev/null -c /tmp/otro -w '%{http_code}') $(nombres /tmp/otro)"
# Salir de una no toca la otra.
cp /tmp/g /tmp/una
c -o /dev/null -X DELETE -H "Origin: $W" -b /tmp/una -c /tmp/una "$W/api/auth/session?slot=1"
echo "SALIR-DE-UNA $(nombres /tmp/una)"
# Con las cinco ranuras ocupadas, «añadir» se rechaza ya en verify; el acceso normal, no.
LLENO='jmap_session=x; jmap_session_1=x; jmap_session_2=x; jmap_stalwart_ctx_3=x; jmap_session_4=x'
verifica() { # <cookies> <página>
  c -D - -H "Cookie: $1" -H "Origin: $W" -H "Referer: $W$2" -H 'content-type: application/json' "$W/api/auth/verify" \
    -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"eva@cliente.test\",\"password\":\"$CLAVE_EVA\"}" | tr -d '\r' |
    sed -n 's/^x-mailway-acceso: //Ip; s/.*"result":"\([a-z]*\)".*/\1/p' | tr '\n' ' '
}
echo "LLENO $(verifica "$LLENO" '/es/login?mode=add-account')/ $(verifica "${LLENO%;*}" '/es/login?mode=add-account')/ $(verifica "$LLENO" /es/login)"
# Un acceso normal en el mismo navegador empieza de cero.
abre $W 0 eva@cliente.test "$CLAVE_EVA" /es/login -b /tmp/g -c /tmp/g -o /dev/null
echo "ACCESO-NORMAL $(nombres /tmp/g)"
# La copia de la lista de cuentas en el servidor de Bulwark.
for ruta in /api/account-archive /API/Account-Archive /api/%61ccount-archive //api//account-archive/ \
  /api/account-archive/../account-archive '/api/account-archive?account=x'; do
  echo "COPIA $ruta $(c -w ' %{http_code}' "$W$ruta")"
done
for metodo in PUT DELETE; do
  echo "COPIA-$metodo $(c -w ' %{http_code}' -X "$metodo" -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' -d '{}' \
    "$W/api/account-archive")"
done
EOF
)
comprobar 'la pantalla para añadir otra cuenta se abre' 'PANTALLA 200' "$(grep '^PANTALLA' <<<"$SALIDA")"
comprobar 'dos cuentas, cada una con sus cookies' 'DOS jmap_session jmap_session_1 ' "$(grep '^DOS' <<<"$SALIDA")"
comprobar 'y cada ranura es de su buzón' 'DE-QUIEN "username":"ana@cliente.test" "username":"eva@cliente.test"' "$(grep '^DE-QUIEN' <<<"$SALIDA")"
comprobar 'cinco como mucho: las demás ranuras, 403' '6' "$(grep -c '^RANURA .* 403$' <<<"$SALIDA")"
comprobar 'la ranura del cuerpo tiene que ser la de la consulta' 'CUERPO 403' "$(grep '^CUERPO' <<<"$SALIDA")"
comprobar 'desde otra web, sin Origin o sin JSON no se añade ni se cierra ninguna' '7' "$(grep -c '^AJENO 403$' <<<"$SALIDA")"
comprobar 'el buzón de otro cliente tampoco entra como segunda cuenta' 'OTRO-CLIENTE 403' "$(grep '^OTRO-CLIENTE' <<<"$SALIDA" | sed 's/ *$//')"
comprobar 'salir de una deja la otra' 'SALIR-DE-UNA jmap_session' "$(grep '^SALIR-DE-UNA' <<<"$SALIDA" | sed 's/ *$//')"
comprobar 'con cinco cuentas, la contraseña de la sexta ni se comprueba (con cuatro o en un acceso normal, sí)' 'LLENO tope unauthorized/ ok/ ok' \
  "$(grep '^LLENO' <<<"$SALIDA" | sed 's/ *$//')"
comprobar 'un acceso normal borra las demás cuentas' 'ACCESO-NORMAL jmap_session' "$(grep '^ACCESO-NORMAL' <<<"$SALIDA" | sed 's/ *$//')"
comprobar 'la copia de la lista de cuentas: 404 de la pasarela (también %XX, mayúsculas, // y ..)' '' \
  "$(grep -E '^COPIA(-| )' <<<"$SALIDA" | grep -v ' {"error":"Not found"} 404$')"
comprobar 'las 8 peticiones a la copia se han probado' '8' "$(grep -cE '^COPIA(-| )' <<<"$SALIDA")"

# ------------------------------------------------------------------ Marca --

seccion 'Marca y política (cliente del panel)'
GUION_MARCA=$(cat <<'EOF'
const m = require('./src/modules/bulwark.ts');
(async () => {
  const cliente = new m.ClienteAdminBulwark({ url: process.env.MWB_URL, contrasena: process.env.MWB_CLAVE });
  const deseado = {
    marca: m.marcaPorHostBulwark([{
      host: 'webmail.cliente.test',
      nombre: 'Correo de Cliente',
      empresa: 'Cliente S.L.',
      logoClaroUrl: '/branding/clientes/cliente/logo.svg',
      faviconUrl: '/branding/clientes/cliente/favicon.svg',
      colorTema: '#0d5c5e',
      miBuzonUrl: 'https://panel.cliente.test/mi-buzon',
      paleta: m.PALETA_MAILWAY,
    }]),
    politica: m.politicaBulwark({ miBuzonUrl: 'https://panel.mwb.test/mi-buzon' }),
  };
  const primera = await m.sincronizarBulwark(cliente, deseado);
  const segunda = await m.sincronizarBulwark(cliente, deseado);
  console.log(JSON.stringify({ primera, segunda, huella: m.huellaBulwark(deseado) }));
})().catch((err) => {
  console.error(`${err.code}: ${err.message}`);
  process.exit(1);
});
EOF
)
if SALIDA=$(cd "$RAIZ/server" && MWB_URL="http://127.0.0.1:$PUERTO_BULWARK" MWB_CLAVE="$CLAVE_ADMIN_BULWARK" \
  node --import tsx -e "$GUION_MARCA" 2>&1); then
  comprobar 'primera sincronización: escribe marca y política' 'true true []' \
    "$(jq -r '"\(.primera.marcaCambiada) \(.primera.politicaCambiada) \(.primera.clavesFijadas)"' <<<"$SALIDA")"
  comprobar 'segunda sincronización: no escribe nada (idempotente)' 'false false' \
    "$(jq -r '"\(.segunda.marcaCambiada) \(.segunda.politicaCambiada)"' <<<"$SALIDA")"
  comprobar 'la huella devuelta es la del estado deseado' "$(jq -r .huella <<<"$SALIDA")" "$(jq -r .segunda.huella <<<"$SALIDA")"
else
  fallo 'el cliente del panel aplica la marca' "$SALIDA"
fi
comprobar 'un solo acceso de administración para las dos sincronizaciones' '1' \
  "$(docker exec mwb-bulwark cat /app/data/admin-state/audit.log 2>/dev/null | grep -c '"action":"admin.login",')"

SALIDA=$(cliente mwb-calle "$C.50" <<'EOF'
echo "CLIENTE $(curl -sS --cacert /ca.pem https://webmail.cliente.test/api/config)"
echo "OTRO $(curl -sS --cacert /ca.pem https://webmail.otro.test/api/config)"
curl -sS -o /tmp/acceso.html --cacert /ca.pem -H 'Accept-Language: es' https://webmail.cliente.test/es/login
echo "TITULO $(grep -o '<title>[^<]*</title>' /tmp/acceso.html)"
# La paleta del nombre, en un <style> de la página (Bulwark 1.21+).
echo "PALETA $(grep -o ':root{--brand-primary:[^}]*}' /tmp/acceso.html | head -n1)"
echo "PALETA-OTRO $(curl -sS --cacert /ca.pem -H 'Accept-Language: es' https://webmail.otro.test/es/login | grep -c -- '--brand-primary')"
echo "LOGO $(curl -sS -o /dev/null -w '%{http_code} %{content_type}' --cacert /ca.pem https://webmail.otro.test/branding/mailway/logo.svg)"
echo "LOGO-CLIENTE $(curl -sS -o /dev/null -w '%{http_code} %{content_type}' --cacert /ca.pem https://webmail.cliente.test/branding/clientes/cliente/logo.svg)"
echo "ICONO $(curl -sS -o /dev/null -w '%{http_code} %{content_type}' --cacert /ca.pem https://webmail.cliente.test/api/pwa-icon/192)"
echo "POLITICA $(curl -sS --cacert /ca.pem https://webmail.cliente.test/api/admin/policy)"
# Idioma: el de Accept-Language (el que pase la pasarela). Desde la 1.21.2 la
# dirección no lleva el idioma (la raíz no redirige a /<idioma>): se mira el
# de la página.
for idioma in 'fi-FI,fi;q=0.9' 'fr-FR,fr;q=0.9,en;q=0.8' 'en-US,en;q=0.9' ''; do
  echo "IDIOMA [$idioma] $(curl -sS --cacert /ca.pem -H "Accept-Language: $idioma" https://webmail.cliente.test/ | grep -o '<html lang="[a-z-]*"' | head -n1)"
done
EOF
)
CONFIG_CLIENTE=$(sed -n 's/^CLIENTE //p' <<<"$SALIDA")
CONFIG_OTRO=$(sed -n 's/^OTRO //p' <<<"$SALIDA")
comprobar 'marca del cliente con Host: webmail.cliente.test' \
  'Correo de Cliente|Cliente S.L.|https://panel.cliente.test/mi-buzon|/branding/clientes/cliente/favicon.svg|/branding/clientes/cliente/logo.svg' \
  "$(jq -r '"\(.appName)|\(.loginCompanyName)|\(.loginWebsiteUrl)|\(.faviconUrl)|\(.loginLogoLightUrl)"' <<<"$CONFIG_CLIENTE")"
comprobar 'la pantalla de acceso lleva el nombre del cliente' '<title>Correo de Cliente</title>' "$(sed -n 's/^TITULO //p' <<<"$SALIDA")"
comprobar 'y la paleta de Nubimio (tinta y pozo; en oscuro, papel y noche)' \
  ':root{--brand-primary:#131928;--brand-primary-foreground:#ffffff;--brand-accent:#e9eaf0;--brand-accent-foreground:#131928;--brand-dark-primary:#f4f4f7;--brand-dark-primary-foreground:#131928;--brand-dark-accent:#242c41;--brand-dark-accent-foreground:#f4f4f7}' \
  "$(sed -n 's/^PALETA //p' <<<"$SALIDA")"
comprobar 'un nombre sin marca propia no lleva paleta' '0' "$(sed -n 's/^PALETA-OTRO //p' <<<"$SALIDA")"
comprobar 'otro nombre: marca de la instancia (Mailway), no la de Bulwark' \
  'Correo Mailway|/branding/mailway/favicon.svg|/branding/mailway/logo.svg|https://panel.mwb.test/mi-buzon' \
  "$(jq -r '"\(.appName)|\(.faviconUrl)|\(.loginLogoLightUrl)|\(.loginWebsiteUrl)"' <<<"$CONFIG_OTRO")"
comprobar 'el logotipo montado de la instancia se sirve' '200 image/svg+xml' "$(sed -n 's/^LOGO //p' <<<"$SALIDA")"
comprobar 'y el del cliente, en su mismo origen' '200 image/svg+xml' "$(sed -n 's/^LOGO-CLIENTE //p' <<<"$SALIDA")"
comprobar 'el icono de la aplicación (PWA) del cliente se genera a partir de su favicon' '200 image/png' "$(sed -n 's/^ICONO //p' <<<"$SALIDA")"
comprobar 'Bulwark sin las funciones de cuenta de Stalwart ni JMAP propio' 'false false https://mail.mwb.test' \
  "$(jq -r '"\(.stalwartFeaturesEnabled) \(.allowCustomJmapEndpoint) \(.jmapServerUrl)"' <<<"$CONFIG_CLIENTE")"
comprobar 'navegador en un idioma que Bulwark no tiene (finés) o sin idioma: español; en uno que tiene, el suyo' \
  'fi-FI,fi;q=0.9=/es fr-FR,fr;q=0.9,en;q=0.8=/fr en-US,en;q=0.9=/en =/es' \
  "$(sed -n 's#^IDIOMA \[\(.*\)\] <html lang="\([a-z-]*\)"$#\1=/\2#p' <<<"$SALIDA" | tr '\n' ' ' | sed 's/ $//')"
comprobar 'política de Mailway (parte pública): complementos, archivos, apps propias y depuración desactivados' \
  'false false false false true true' \
  "$(sed -n 's/^POLITICA //p' <<<"$SALIDA" | jq -r '.features | "\(.pluginsEnabled) \(.filesEnabled) \(.sidebarAppsEnabled) \(.debugModeEnabled) \(.calendarEnabled) \(.contactsEnabled)"')"

# ------------------------------------------------------------ Acceso --

seccion 'Acceso con el buzón y lectura de la bandeja'
SALIDA=$(cliente mwb-calle "$C.50" -e "CLAVE=$CLAVE_ANA" -e "ASUNTO=$ASUNTO" <<'EOF'
W=https://webmail.cliente.test
nav=(-H 'Origin: https://webmail.cliente.test' -H 'Sec-Fetch-Site: same-origin' -H 'content-type: application/json')
echo "BUENA $(curl -sS --cacert /ca.pem "${nav[@]}" $W/api/auth/verify -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"password\":\"$CLAVE\"}")"
echo "MALA $(curl -sS --cacert /ca.pem "${nav[@]}" $W/api/auth/verify -d '{"serverUrl":"https://mail.mwb.test","username":"ana@cliente.test","password":"no-es-esta"}')"
echo "OTRO-SITIO $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -H 'Origin: https://atacante.test' -H 'Sec-Fetch-Site: cross-site' -H 'content-type: application/json' $W/api/auth/verify -d '{}')"
AUTH="Basic $(printf 'ana@cliente.test:%s' "$CLAVE" | base64 -w0)"
echo "CONTEXTO $(curl -sS -c /tmp/galletas --cacert /ca.pem "${nav[@]}" $W/api/auth/stalwart-context -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"authHeader\":\"$AUTH\"}")"
echo "POLITICA-COMPLETA $(curl -sS -b /tmp/galletas --cacert /ca.pem $W/api/admin/policy)"
echo "PASO-X $(curl -sS -o /dev/null -w '%{http_code}' -b /tmp/galletas --cacert /ca.pem "${nav[@]}" $W/api/account/stalwart/jmap -d '{}')"
# Lo que hace bienvenida.js al cerrar la sesión: borrar las cookies de «Recordarme» de todas las cuentas.
SALIR=$(curl -sS -o /dev/null -D - -w '%{http_code}' -b /tmp/galletas --cacert /ca.pem -H 'Origin: https://webmail.cliente.test' \
  -X DELETE "$W/api/auth/session?all=true" | tr -d '\r')
echo "SALIR $(tail -n1 <<<"$SALIR") $(grep -ciE '^set-cookie: jmap_session(_[0-9]+)?=;.*1970' <<<"$SALIR") \
$(grep -ciE '^set-cookie: jmap_stalwart_ctx(_[0-9]+)?=;.*1970' <<<"$SALIR") $(grep -ciE '^set-cookie: mw_bienvenida=;.*max-age=0' <<<"$SALIR")"
# El navegador: la URL JMAP de /api/config y JMAP directo al motor con CORS.
JMAP=$(curl -sS --cacert /ca.pem $W/api/config | sed -n 's/.*"jmapServerUrl":"\([^"]*\)".*/\1/p')
SESION=$(curl -sS --cacert /ca.pem -H "Authorization: $AUTH" -H 'Origin: https://webmail.cliente.test' "$JMAP/jmap/session")
CUENTA=$(printf '%s' "$SESION" | sed -n 's/.*"urn:ietf:params:jmap:mail":"\([^"]*\)".*/\1/p' | head -n1)
BANDEJA=$(curl -sS --cacert /ca.pem -H "Authorization: $AUTH" -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' "$JMAP/jmap/" \
  -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:ietf:params:jmap:mail\"],\"methodCalls\":[[\"Mailbox/query\",{\"accountId\":\"$CUENTA\",\"filter\":{\"role\":\"inbox\"}},\"a\"]]}" |
  sed -n 's/.*"ids":\["\([^"]*\)".*/\1/p')
echo "BANDEJA $(curl -sS --cacert /ca.pem -H "Authorization: $AUTH" -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' "$JMAP/jmap/" \
  -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:ietf:params:jmap:mail\"],\"methodCalls\":[[\"Email/query\",{\"accountId\":\"$CUENTA\",\"filter\":{\"inMailbox\":\"$BANDEJA\"}},\"a\"],[\"Email/get\",{\"accountId\":\"$CUENTA\",\"#ids\":{\"resultOf\":\"a\",\"name\":\"Email/query\",\"path\":\"/ids\"},\"properties\":[\"subject\"]},\"b\"]]}")"
EOF
)
comprobar 'contraseña correcta: Bulwark la da por buena' '{"result":"ok"}' "$(sed -n 's/^BUENA //p' <<<"$SALIDA")"
comprobar 'contraseña incorrecta: rechazada' '{"result":"unauthorized"}' "$(sed -n 's/^MALA //p' <<<"$SALIDA")"
comprobar 'petición de otro sitio rechazada por Bulwark tras la pasarela (Host intacto)' '403' "$(sed -n 's/^OTRO-SITIO //p' <<<"$SALIDA")"
comprobar 'sesión de Bulwark creada (contexto del buzón)' '{"ok":true}' "$(sed -n 's/^CONTEXTO //p' <<<"$SALIDA")"
comprobar 'con sesión, la política completa trae «Mi buzón» en la barra lateral' 'Mi buzón https://panel.mwb.test/mi-buzon tab' \
  "$(sed -n 's/^POLITICA-COMPLETA //p' <<<"$SALIDA" | jq -r '.defaultSidebarApps[0] | "\(.name) \(.url) \(.openMode)"')"
comprobar 'con sesión, la política lleva el correo seguro (con candado) y los valores de partida' \
  'ask true exact true false true above_quote 10 mountain-view false' \
  "$(sed -n 's/^POLITICA-COMPLETA //p' <<<"$SALIDA" | jq -r '[.restrictions.externalContentPolicy.value, .restrictions.externalContentPolicy.locked,
    .restrictions.replyIdentityMatch.value, .restrictions.replyIdentityMatch.locked, .restrictions.senderFavicons.value,
    .restrictions.senderFavicons.locked, .defaults.signaturePosition, .defaults.sendDelaySeconds, .defaults.interfaceLayout,
    .features.smimeEnabled] | map(tostring) | join(" ")')"
comprobar 'con sesión, el directorio solo con los dominios propios y sin el remitente de las configuraciones' \
  'true configuration true false' \
  "$(sed -n 's/^POLITICA-COMPLETA //p' <<<"$SALIDA" | jq -r '[.directorySameDomainOnly, (.directoryHiddenLocalparts | join(",")),
    .features.structuredMailEnabled, .features.remoteContentProxyEnabled] | map(tostring) | join(" ")')"
comprobar 'el paso a los métodos x: de Stalwart no existe ni con sesión' '404' "$(sed -n 's/^PASO-X //p' <<<"$SALIDA")"
comprobar 'cerrar la sesión de todas las cuentas (DELETE /api/auth/session?all=true) borra sus cookies y la de la bienvenida' \
  'sí' "$(sed -n 's/^SALIR //p' <<<"$SALIDA" | awk '{print ($1 == 200 && $2 >= 2 && $2 == $3 && $4 == 1) ? "sí" : $0}')"
contiene 'la bandeja de entrada se lee por JMAP desde el origen del webmail' "$(sed -n 's/^BANDEJA //p' <<<"$SALIDA")" "$ASUNTO"

# ------------------------------------------ Acceso por cliente y bienvenida --

seccion 'Cada webmail para su cliente y bienvenida (mailway.js y doble del panel)'
# eva es de cliente.test: accede en webmail.cliente.test, no en
# webmail.otro.test. Siempre con su contraseña buena (sin fallos: el
# navegador la usa después); la mala, con un buzón que no existe y desde otra IP.
SALIDA=$(cliente mwb-calle "$C.90" -e "CLAVE=$CLAVE_EVA" <<'EOF'
verifica() { # verifica <webmail> <buzón> <contraseña> <prefijo>
  curl -sS -D "/tmp/$4.cab" -o "/tmp/$4.cuerpo" -c "/tmp/$4.galletas" --cacert /ca.pem -H "Origin: https://$1" \
    -H 'content-type: application/json' "https://$1/api/auth/verify" \
    -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"$2\",\"password\":\"$3\"}"
  echo "$4 $(cat "/tmp/$4.cuerpo")"
  echo "$4-ACCESO $(tr -d '\r' <"/tmp/$4.cab" | sed -n 's/^x-mailway-acceso: //Ip')"
  echo "$4-GALLETA $(tr -d '\r' <"/tmp/$4.cab" | grep -i '^set-cookie: mw_bienvenida=' | sed 's/^[^=]*=[^;]*//')"
}
verifica webmail.cliente.test eva@cliente.test "$CLAVE" PROPIO
verifica webmail.otro.test eva@cliente.test "$CLAVE" OTRO
B=https://webmail.cliente.test/_mailway/bienvenida
echo "SIN-GALLETA $(curl -sS --cacert /ca.pem $B)"
echo "CON-GALLETA $(curl -sS -D /tmp/b.cab -b /tmp/PROPIO.galletas --cacert /ca.pem $B)"
echo "CACHE $(tr -d '\r' </tmp/b.cab | sed -n 's/^cache-control: //Ip')"
GALLETA=$(awk '$6 == "mw_bienvenida" {print $7}' /tmp/PROPIO.galletas)
echo "EN-OTRO-NOMBRE $(curl -sS --cacert /ca.pem -H "Cookie: mw_bienvenida=$GALLETA" https://webmail.otro.test/_mailway/bienvenida)"
ALTERADA="$(printf 'ana@cliente.test' | base64 | tr '+/' '-_' | tr -d '=').${GALLETA#*.}"
echo "ALTERADA $(curl -sS --cacert /ca.pem -H "Cookie: mw_bienvenida=$ALTERADA" $B)"
echo "VISTA-AJENA $(curl -sS -o /dev/null -w '%{http_code}' -X POST -b /tmp/PROPIO.galletas -H 'Origin: https://atacante.test' --cacert /ca.pem $B)"
echo "VISTA $(curl -sS -o /dev/null -w '%{http_code}' -X POST -b /tmp/PROPIO.galletas -H 'Origin: https://webmail.cliente.test' --cacert /ca.pem $B)"
echo "DESPUES $(curl -sS -b /tmp/PROPIO.galletas --cacert /ca.pem $B)"
echo "REPASO $(curl -sS -b /tmp/PROPIO.galletas --cacert /ca.pem "$B?repaso=1")"
echo "REPASO-SIN-GALLETA $(curl -sS --cacert /ca.pem "$B?repaso=1")"
echo "SCRIPT $(curl -sS -o /tmp/b.js -w '%{http_code} %{content_type}' --cacert /ca.pem https://webmail.cliente.test/_mailway/bienvenida.js) $(wc -c </tmp/b.js)"
echo "TEMA $(curl -sS -o /tmp/t.css -w '%{http_code} %{content_type}' --cacert /ca.pem https://webmail.cliente.test/_mailway/tema.css) $(grep -c ':not(:has(#active-theme))' /tmp/t.css)"
echo "OTRA $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem https://webmail.cliente.test/_mailway/otra)"
# Una página de verdad, como la pide el navegador (comprimida por la pasarela).
curl -sS -D /tmp/p.cab -o /tmp/p.html --compressed --cacert /ca.pem -H 'Sec-Fetch-Dest: document' -H 'Accept-Language: es' \
  https://webmail.cliente.test/es/login
echo "PAGINA $(grep -o '<link rel="stylesheet" href="/_mailway/tema.css"><script src="/_mailway/bienvenida.js" data-diseno-anterior="1" defer></script></head>' /tmp/p.html | wc -l) $(tr -d '\r' </tmp/p.cab | sed -n 's/^content-encoding: //Ip')"
echo "CSP $(tr -d '\r' </tmp/p.cab | sed -n 's/^content-security-policy: .*\(script-src [^;]*\).*/\1/Ip')"
EOF
)
comprobar 'en su webmail, la contraseña buena accede' 'PROPIO {"result":"ok"}' "$(grep '^PROPIO ' <<<"$SALIDA")"
GALLETA=$(sed -n 's/^PROPIO-GALLETA //p' <<<"$SALIDA")
comprobar 'y la pasarela pone la cookie de la bienvenida (solo /_mailway/, Secure, HttpOnly, Strict)' \
  '; Path=/_mailway/; Max-Age=2592000; Secure; HttpOnly; SameSite=Strict' "$GALLETA"
comprobar 'en el webmail de otro cliente, con la contraseña buena, no accede' 'OTRO {"result":"unauthorized"}' "$(grep '^OTRO ' <<<"$SALIDA")"
comprobar 'y se le dice el motivo (X-Mailway-Acceso)' 'OTRO-ACCESO otro-cliente' "$(grep '^OTRO-ACCESO' <<<"$SALIDA")"
comprobar 'sin cookie de la bienvenida para quien no accede' 'OTRO-GALLETA ' "$(grep '^OTRO-GALLETA' <<<"$SALIDA")"
comprobar 'sin cookie, la bienvenida no se muestra' 'SIN-GALLETA {"mostrar":false}' "$(grep '^SIN-GALLETA' <<<"$SALIDA")"
comprobar 'con la cookie, la bienvenida del servicio con su logotipo (PNG) y las funciones' \
  'true Nubimio data:image/png;base64, null true true https://panel.cliente.test/mi-buzon' \
  "$(sed -n 's/^CON-GALLETA //p' <<<"$SALIDA" |
    jq -r '"\(.mostrar) \(.marca.nombre) \(.marca.logoClaro[0:22]) \(.marca.logoOscuro) \(.funciones.calendario) \(.funciones.contactos) \(.miBuzonUrl)"')"
comprobar 'la respuesta de la bienvenida no se guarda en caché' 'CACHE no-store' "$(grep '^CACHE' <<<"$SALIDA")"
comprobar 'la cookie de un webmail no vale en otro' 'EN-OTRO-NOMBRE {"mostrar":false}' "$(grep '^EN-OTRO-NOMBRE' <<<"$SALIDA")"
comprobar 'una cookie alterada (otro usuario) no vale' 'ALTERADA {"mostrar":false}' "$(grep '^ALTERADA' <<<"$SALIDA")"
comprobar 'la vista no se puede anotar desde otro sitio' 'VISTA-AJENA 403' "$(grep '^VISTA-AJENA' <<<"$SALIDA")"
comprobar 'la vista desde el propio webmail: 204' 'VISTA 204' "$(grep '^VISTA ' <<<"$SALIDA")"
comprobar 'el panel la anota una vez, por su usuario y su webmail' '["webmail.cliente.test eva@cliente.test"]' \
  "$(curl -sS "http://127.0.0.1:$PUERTO_PANEL/_ensayo/estado" | jq -c .vistas)"
comprobar 'después de verla, no se vuelve a mostrar, pero sigue el enlace a «Mi buzón» (Configuración)' \
  'DESPUES {"mostrar":false,"miBuzonUrl":"https://panel.cliente.test/mi-buzon"}' "$(grep '^DESPUES' <<<"$SALIDA")"
comprobar 'la guía a petición (?repaso=1) sí, aunque ya se viera' 'true Nubimio' \
  "$(sed -n 's/^REPASO //p' <<<"$SALIDA" | jq -r '"\(.mostrar) \(.marca.nombre)"')"
comprobar 'y sin cookie, tampoco' 'REPASO-SIN-GALLETA {"mostrar":false}' "$(grep '^REPASO-SIN-GALLETA' <<<"$SALIDA")"
comprobar 'la guía no anota nada en el panel' '["webmail.cliente.test eva@cliente.test"]' \
  "$(curl -sS "http://127.0.0.1:$PUERTO_PANEL/_ensayo/estado" | jq -c .vistas)"
contiene 'el script de la bienvenida se sirve como JavaScript' "$(grep '^SCRIPT' <<<"$SALIDA")" 'SCRIPT 200 application/javascript; charset=utf-8'
contiene 'la hoja del modo oscuro se sirve como CSS, y solo sin un tema propio de Bulwark' "$(grep '^TEMA' <<<"$SALIDA")" 'TEMA 200 text/css'
no_contiene 'y la hoja no está vacía de reglas' "$(grep '^TEMA' <<<"$SALIDA")" ' 0'
comprobar 'nada más bajo /_mailway/' 'OTRA 404' "$(grep '^OTRA' <<<"$SALIDA")"
comprobar 'cada página lleva la hoja y el script una sola vez (con Roundcube ofrecido), y la pasarela la comprime' 'PAGINA 1 gzip' "$(grep '^PAGINA' <<<"$SALIDA")"
contiene 'la CSP de Bulwark admite scripts del mismo origen' "$(grep '^CSP' <<<"$SALIDA")" "script-src 'self' 'nonce-"
no_contiene 'sin strict-dynamic (que anularía self)' "$(grep '^CSP' <<<"$SALIDA")" 'strict-dynamic'
# La contraseña mala no recibe el motivo: la misma respuesta que siempre.
SALIDA=$(cliente mwb-calle "$C.91" <<'EOF'
curl -sS -D /tmp/cab --cacert /ca.pem -H 'Origin: https://webmail.otro.test' -H 'content-type: application/json' \
  https://webmail.otro.test/api/auth/verify -d '{"serverUrl":"https://mail.mwb.test","username":"nadie@cliente.test","password":"mala"}'
echo
echo "ACCESO $(tr -d '\r' </tmp/cab | sed -n 's/^x-mailway-acceso: //Ip')"
EOF
)
comprobar 'con la contraseña mala, en el webmail de otro cliente, la respuesta de siempre y sin motivo' \
  '{"result":"unauthorized"} ACCESO' "$(tr '\n' ' ' <<<"$SALIDA" | sed 's/ *$//')"
contiene 'la pasarela anota la denegación (sin contraseña)' "$(docker logs mwb-pasarela 2>&1)" \
  'acceso de un buzón de otro cliente denegado en webmail.otro.test (POST /api/auth/verify)'
# Sin panel, el webmail funciona igual: se deja pasar.
docker stop mwb-panel >/dev/null
SALIDA=$(cliente mwb-calle "$C.92" -e "CLAVE=$CLAVE_EVA" <<'EOF'
curl -sS -w ' %{time_total}' --cacert /ca.pem -H 'Origin: https://webmail.otro.test' -H 'content-type: application/json' \
  https://webmail.otro.test/api/auth/verify -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"eva@cliente.test\",\"password\":\"$CLAVE\"}"
EOF
)
comprobar 'si el panel no responde, se deja pasar (en menos de 5 s)' '{"result":"ok"} sí' \
  "$(awk '{print $1, ($2 < 5 ? "sí" : "no: " $2 " s")}' <<<"$SALIDA")"
docker start mwb-panel >/dev/null
esperar 'el doble del panel (tras pararlo)' curl -fsS "http://127.0.0.1:$PUERTO_PANEL/_ensayo/estado"

# ---------------------------------------------------- Llave de acceso --

seccion 'Llave de acceso (/_mailway/llave y doble del panel)'
# El doble hace de «Mi buzón»: /_ensayo/llave da el código que el panel daría
# tras usar la llave (aquí, con la contraseña de eva en vez de una temporal).
curl -fsS -o /dev/null "http://127.0.0.1:$PUERTO_PANEL/_ensayo/reiniciar"
CODIGO_LLAVE=$(curl -fsS -X POST -H 'content-type: application/json' "http://127.0.0.1:$PUERTO_PANEL/_ensayo/llave" \
  -d "{\"usuario\":\"eva@cliente.test\",\"contrasena\":\"$CLAVE_EVA\",\"host\":\"webmail.cliente.test\"}" | jq -r .codigo)
SALIDA=$(cliente mwb-calle "$C.93" -e "CODIGO=$CODIGO_LLAVE" -e "CLAVE_EVA=$CLAVE_EVA" <<'EOF'
L=https://webmail.cliente.test/_mailway/llave
cabecera() { tr -d '\r' <"$1" | sed -n "s/^$2: //Ip" | head -1; }
estado() { head -1 "$1" | tr -d '\r' | cut -d' ' -f2; }
echo "DISPONIBLE $(curl -sS --cacert /ca.pem "$L?disponible=1")"
echo "DISPONIBLE-OTRO $(curl -sS --cacert /ca.pem 'https://webmail.otro.test/_mailway/llave?disponible=1')"
# Ida: al «Mi buzón» de su cliente, con un estado que solo conoce este navegador.
curl -sS -D /tmp/ida.cab -o /dev/null -c /tmp/llave.galletas --cacert /ca.pem "$L?recordar=1"
UBICACION=$(cabecera /tmp/ida.cab location)
ESTADO=$(sed -n 's/.*[?&]estado=\([^&]*\).*/\1/p' <<<"$UBICACION")
echo "IDA $(estado /tmp/ida.cab) ${UBICACION%%\?*} $(grep -c 'destino=webmail.cliente.test' <<<"$UBICACION") $(grep -c 'webmail=bulwark' <<<"$UBICACION") ${#ESTADO}"
echo "IDA-GALLETA $(tr -d '\r' </tmp/ida.cab | grep -i '^set-cookie: __Host-mw_llave=' | sed 's/^[^=]*=[^;]*//')"
echo "IDA-OTRO $(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --cacert /ca.pem 'https://webmail.otro.test/_mailway/llave')"
# Vuelta con un estado que no es el de este navegador: no canjea el código.
curl -sS -D /tmp/mala.cab -o /dev/null -b /tmp/llave.galletas --cacert /ca.pem "$L?codigo=$CODIGO&estado=AAAAAAAAAAAAAAAAAAAAAA"
echo "ESTADO-AJENO $(estado /tmp/mala.cab) $(cabecera /tmp/mala.cab location)"
# Sin la cookie (otro navegador), tampoco.
curl -sS -D /tmp/sin.cab -o /dev/null --cacert /ca.pem "$L?codigo=$CODIGO&estado=$ESTADO"
echo "SIN-GALLETA $(estado /tmp/sin.cab) $(cabecera /tmp/sin.cab location)"
# Vuelta buena: sesión de Bulwark abierta y a la bandeja.
# En el navegador hay cuentas de otra persona, que no se tienen que quedar.
printf '#HttpOnly_webmail.cliente.test\tFALSE\t/\tTRUE\t0\t%s\tx\n' jmap_session_1 jmap_stalwart_ctx_2 >>/tmp/llave.galletas
curl -sS -D /tmp/vuelta.cab -o /dev/null -b /tmp/llave.galletas -c /tmp/sesion.galletas --cacert /ca.pem "$L?codigo=$CODIGO&estado=$ESTADO"
echo "VUELTA $(estado /tmp/vuelta.cab) $(cabecera /tmp/vuelta.cab location)"
echo "VUELTA-GALLETAS $(tr -d '\r' </tmp/vuelta.cab | sed -n 's/^set-cookie: \([^=]*\)=.*/\1/Ip' | sort | tr '\n' ' ')"
echo "VUELTA-OTRAS $(tr -d '\r' </tmp/vuelta.cab | grep -ciE '^set-cookie: jmap_(session_1|stalwart_ctx_2)=;.*max-age=0') $(grep -cE 'jmap_[a-z_]+_[0-9]' /tmp/sesion.galletas)"
echo "VUELTA-ESTADO $(tr -d '\r' </tmp/vuelta.cab | grep -i '^set-cookie: __Host-mw_llave=;' | grep -ci 'max-age=0')"
echo "VUELTA-RECORDAR $(tr -d '\r' </tmp/vuelta.cab | grep -i '^set-cookie: jmap_session=' | grep -ci 'max-age=\|expires=')"
echo "VUELTA-LLAVE $(tr -d '\r' </tmp/vuelta.cab | grep -i '^set-cookie: mw_llave_sesion=' | sed 's/^[^=]*=[^;]*//')"
echo "SESION $(curl -sS --cacert /ca.pem -b /tmp/sesion.galletas https://webmail.cliente.test/api/auth/session)"
# El código ya se ha usado.
curl -sS -D /tmp/otra.cab -o /dev/null -b /tmp/llave.galletas --cacert /ca.pem "$L?codigo=$CODIGO&estado=$ESTADO"
echo "REPETIDO $(estado /tmp/otra.cab) $(cabecera /tmp/otra.cab location)"
# Quitar otra cuenta del navegador no retira la contraseña temporal de esta.
echo "QUITAR-OTRA $(c1() { curl -sS -D - -o /dev/null -X DELETE -b /tmp/sesion.galletas -H 'Origin: https://webmail.cliente.test' --cacert /ca.pem "$@"; }
c1 'https://webmail.cliente.test/api/auth/session?slot=1' | grep -ci '^set-cookie: mw_llave_sesion=')"
# Un acceso normal encima, también en otra ranura, la retira.
echo "ENCIMA $(curl -sS -D - -o /dev/null -b /tmp/sesion.galletas -H 'Origin: https://webmail.cliente.test' -H 'Referer: https://webmail.cliente.test/es/login' \
  -H 'content-type: application/json' --cacert /ca.pem 'https://webmail.cliente.test/api/auth/session?slot=1' \
  -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"eva@cliente.test\",\"password\":\"$CLAVE_EVA\",\"slot\":1}" |
  tr -d '\r' | grep -ci '^set-cookie: mw_llave_sesion=;.*max-age=0')"
# Cerrar la sesión retira la contraseña temporal.
curl -sS -D /tmp/salir.cab -o /dev/null -X DELETE -b /tmp/sesion.galletas -H 'Origin: https://webmail.cliente.test' \
  --cacert /ca.pem https://webmail.cliente.test/api/auth/session
echo "SALIR $(estado /tmp/salir.cab) $(tr -d '\r' </tmp/salir.cab | grep -ci '^set-cookie: mw_llave_sesion=;.*max-age=0')"
EOF
)
comprobar 'quitar otra cuenta conserva la de la llave' 'QUITAR-OTRA 0' "$(grep '^QUITAR-OTRA' <<<"$SALIDA")"
comprobar 'el acceso ofrece la llave en el webmail Bulwark de un cliente' 'DISPONIBLE {"disponible":true}' "$(grep '^DISPONIBLE ' <<<"$SALIDA")"
comprobar 'y no donde el panel no la admite' 'DISPONIBLE-OTRO {"disponible":false}' "$(grep '^DISPONIBLE-OTRO' <<<"$SALIDA")"
comprobar 'la ida lleva al «Mi buzón» de su cliente, con el nombre del webmail, Bulwark y un estado' \
  'IDA 302 https://panel.cliente.test/mi-buzon/correo-web 1 1 32' "$(grep '^IDA ' <<<"$SALIDA")"
comprobar 'el estado y «Recordarme» viajan en una cookie __Host- (10 min, Secure, HttpOnly, Lax)' \
  'IDA-GALLETA ; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax' "$(grep '^IDA-GALLETA' <<<"$SALIDA")"
comprobar 'donde el panel no la admite, la ida vuelve al acceso con un aviso' \
  'IDA-OTRO 302 https://webmail.otro.test/login?mwllave=error' "$(grep '^IDA-OTRO' <<<"$SALIDA")"
comprobar 'un estado que no es el de este navegador: al acceso con un aviso' \
  'ESTADO-AJENO 302 /login?mwllave=error' "$(grep '^ESTADO-AJENO' <<<"$SALIDA")"
comprobar 'sin la cookie del estado (otro navegador), tampoco' 'SIN-GALLETA 302 /login?mwllave=error' "$(grep '^SIN-GALLETA' <<<"$SALIDA")"
comprobar 'la vuelta buena abre la sesión de Bulwark y lleva a la bandeja' 'VUELTA 302 /' "$(grep '^VUELTA ' <<<"$SALIDA")"
comprobar 'con las cookies de Bulwark, la de la bienvenida y la de la contraseña temporal' \
  'VUELTA-GALLETAS __Host-mw_llave jmap_session jmap_session_1 jmap_stalwart_ctx jmap_stalwart_ctx_2 mw_bienvenida mw_llave_sesion ' "$(grep '^VUELTA-GALLETAS' <<<"$SALIDA")"
comprobar 'las cuentas que hubiera en ese navegador se borran, también en el webmail de un cliente' 'VUELTA-OTRAS 2 0' "$(grep '^VUELTA-OTRAS' <<<"$SALIDA")"
comprobar 'un acceso normal encima retira la contraseña temporal' 'ENCIMA 1' "$(grep '^ENCIMA' <<<"$SALIDA")"
comprobar 'y la del estado, borrada' 'VUELTA-ESTADO 1' "$(grep '^VUELTA-ESTADO' <<<"$SALIDA")"
comprobar 'con «Recordarme», la sesión de Bulwark se recuerda' 'VUELTA-RECORDAR 1' "$(grep '^VUELTA-RECORDAR' <<<"$SALIDA")"
contiene 'la cookie de la contraseña temporal, solo para /api/auth/ y Strict' "$(grep '^VUELTA-LLAVE' <<<"$SALIDA")" \
  '; Path=/api/auth/; Max-Age='
contiene 'Bulwark reconoce la sesión del buzón' "$(grep '^SESION' <<<"$SALIDA")" '"username":"eva@cliente.test"'
comprobar 'el código no vale dos veces' 'REPETIDO 302 /login?mwllave=error' "$(grep '^REPETIDO' <<<"$SALIDA")"
comprobar 'cerrar la sesión borra la cookie de la contraseña temporal' 'SALIR 200 1' "$(grep '^SALIR' <<<"$SALIDA")"
ESTADO_PANEL=$(curl -sS "http://127.0.0.1:$PUERTO_PANEL/_ensayo/estado")
comprobar 'el panel recibe el código ligado al webmail y con «Recordarme» (el estado ajeno ni llega)' \
  '2 [{"host":"webmail.cliente.test","recordar":true}]' \
  "$(jq -c '[.llamadas[] | select(.ruta == "/api/webmail/llave") | {host, recordar}] | "\(length) \(unique | tojson)"' -r <<<"$ESTADO_PANEL")"
comprobar 'y retira la contraseña temporal con el acceso normal y al cerrar la sesión' '2 wml_' \
  "$(jq -r '"\(.retiradas | length) \(.retiradas[0][0:4])"' <<<"$ESTADO_PANEL")"

# ------------------------------------------------------ Deshacer envío --

seccion 'Deshacer envío (la política lo deja en 10 s)'
# Bulwark retiene el envío en el motor (FUTURERELEASE, HOLDFOR) y, al
# deshacerlo, cancela el envío: ana se escribe a sí misma y lo cancela.
jmap_ana() {
  curl -sS -u "ana@cliente.test:$CLAVE_ANA" -H 'Content-Type: application/json' \
    "http://127.0.0.1:$PUERTO_MOTOR/jmap" -d "$1"
}
USING_ANA='"urn:ietf:params:jmap:core","urn:ietf:params:jmap:mail","urn:ietf:params:jmap:submission"'
CUENTA_ANA=$(curl -sS -u "ana@cliente.test:$CLAVE_ANA" "http://127.0.0.1:$PUERTO_MOTOR/jmap/session" |
  jq -r '.primaryAccounts["urn:ietf:params:jmap:submission"]')
comprobar 'el motor ofrece retener envíos (FUTURERELEASE)' 'true' \
  "$(curl -sS -u "ana@cliente.test:$CLAVE_ANA" "http://127.0.0.1:$PUERTO_MOTOR/jmap/session" |
    jq -r --arg c "$CUENTA_ANA" '.accounts[$c].accountCapabilities["urn:ietf:params:jmap:submission"] |
      (.submissionExtensions | has("FUTURERELEASE")) and .maxDelayedSend > 0')"
R=$(jmap_ana "{\"using\":[$USING_ANA],\"methodCalls\":[[\"Mailbox/query\",{\"accountId\":\"$CUENTA_ANA\",\"filter\":{\"role\":\"drafts\"}},\"m\"],[\"Identity/get\",{\"accountId\":\"$CUENTA_ANA\"},\"i\"]]}")
BORRADORES=$(jq -r '.methodResponses[0][1].ids[0]' <<<"$R")
IDENTIDAD=$(jq -r '.methodResponses[1][1].list[0].id' <<<"$R")
ASUNTO_DESHACER="Deshacer $(openssl rand -hex 4)"
R=$(jmap_ana "{\"using\":[$USING_ANA],\"methodCalls\":[[\"Email/set\",{\"accountId\":\"$CUENTA_ANA\",\"create\":{\"c\":{\"mailboxIds\":{\"$BORRADORES\":true},\"keywords\":{\"\$draft\":true},\"from\":[{\"email\":\"ana@cliente.test\"}],\"to\":[{\"email\":\"ana@cliente.test\"}],\"subject\":\"$ASUNTO_DESHACER\",\"textBody\":[{\"partId\":\"t\",\"type\":\"text/plain\"}],\"bodyValues\":{\"t\":{\"value\":\"Hola.\"}}}}},\"e\"],[\"EmailSubmission/set\",{\"accountId\":\"$CUENTA_ANA\",\"create\":{\"s\":{\"identityId\":\"$IDENTIDAD\",\"emailId\":\"#c\",\"envelope\":{\"mailFrom\":{\"email\":\"ana@cliente.test\",\"parameters\":{\"HOLDFOR\":\"10\"}},\"rcptTo\":[{\"email\":\"ana@cliente.test\"}]}}}},\"s\"]]}")
ENVIO=$(jq -r '.methodResponses[1][1].created.s.id // empty' <<<"$R")
comprobar 'un envío retenido 10 s queda pendiente' 'pending' "$(jq -r '.methodResponses[1][1].created.s.undoStatus // .methodResponses[1][1].notCreated' <<<"$R")"
R=$(jmap_ana "{\"using\":[$USING_ANA],\"methodCalls\":[[\"EmailSubmission/set\",{\"accountId\":\"$CUENTA_ANA\",\"update\":{\"$ENVIO\":{\"undoStatus\":\"canceled\"}}},\"u\"],[\"EmailSubmission/get\",{\"accountId\":\"$CUENTA_ANA\",\"ids\":[\"$ENVIO\"],\"properties\":[\"undoStatus\"]},\"g\"]]}")
comprobar 'deshacerlo lo cancela' 'canceled' "$(jq -r '.methodResponses[1][1].list[0].undoStatus' <<<"$R")"
sleep 13
R=$(jmap_ana "{\"using\":[$USING_ANA],\"methodCalls\":[[\"Mailbox/query\",{\"accountId\":\"$CUENTA_ANA\",\"filter\":{\"role\":\"inbox\"}},\"m\"]]}")
ENTRADA=$(jq -r '.methodResponses[0][1].ids[0]' <<<"$R")
R=$(jmap_ana "{\"using\":[$USING_ANA],\"methodCalls\":[[\"Email/query\",{\"accountId\":\"$CUENTA_ANA\",\"filter\":{\"subject\":\"$ASUNTO_DESHACER\",\"inMailbox\":\"$ENTRADA\"}},\"q\"]]}")
comprobar 'y pasado el plazo no llega' '0' "$(jq -r '.methodResponses[0][1].ids | length' <<<"$R")"

# ---------------------------------------------------------------- CORS --

seccion 'CORS del motor'
preflight() {
  cliente mwb-calle "$C.50" <<'EOF'
curl -sS -D - -o /dev/null -X OPTIONS --cacert /ca.pem -H 'Origin: https://webmail.cliente.test' \
  -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: authorization, content-type' \
  https://mail.mwb.test/jmap/ | tr -d '\r' | tr 'A-Z' 'a-z'
EOF
}
SALIDA=$(preflight)
contiene 'preflight desde webmail.cliente.test: origen permitido' "$SALIDA" 'access-control-allow-origin: *'
contiene 'preflight: se permite la cabecera Authorization' "$SALIDA" 'authorization'
no_contiene 'sin Access-Control-Allow-Credentials (el motor no acepta cookies de otro origen)' "$SALIDA" 'allow-credentials'
jmap_ok "{$USING,\"methodCalls\":[[\"x:Http/set\",{\"update\":{\"singleton\":{\"usePermissiveCors\":false}}},\"a\"],[\"x:Action/set\",{\"create\":{\"r\":{\"@type\":\"ReloadSettings\"}}},\"b\"]]}" >/dev/null
no_contiene 'sin usePermissiveCors el navegador no podría (no hay Allow-Origin)' "$(preflight)" 'access-control-allow-origin'
jmap_ok "{$USING,\"methodCalls\":[[\"x:Http/set\",{\"update\":{\"singleton\":{\"usePermissiveCors\":true}}},\"a\"],[\"x:Action/set\",{\"create\":{\"r\":{\"@type\":\"ReloadSettings\"}}},\"b\"]]}" >/dev/null

# ------------------------------------------------------------- IP real --

seccion 'IP real'
eco_ruta() { # eco_ruta <red> <ip> <ruta> [cabeceras curl…]: lo que la pasarela entrega al servicio
  local red=$1 ip=$2 ruta=$3 cabeceras=''
  shift 3
  [ "$#" -gt 0 ] && printf -v cabeceras '%q ' "$@"
  cliente "$red" "$ip" <<EOF
curl -sS --cacert /ca.pem $cabeceras $(printf '%q' "https://eco.cliente.test$ruta")
EOF
}
eco() { # eco <red> <ip> [cabeceras curl…]: lo mismo en una ruta de Bulwark
  local red=$1 ip=$2
  shift 2
  eco_ruta "$red" "$ip" /ruta-de-eco "$@"
}
campos='"\(.["x-forwarded-for"])|\(.["x-real-ip"])|\(.["cf-connecting-ip"] // "-")|\(.forwarded // "-")|\(.["true-client-ip"] // "-")|\(.host)|\(.["x-forwarded-host"])|\(.["x-forwarded-proto"])"'
comprobar 'visitante directo con cabeceras falsas: una sola IP, la suya; nada más pasa' \
  "$C.51|$C.51|-|-|-|eco.cliente.test|eco.cliente.test|https" \
  "$(eco mwb-calle "$C.51" -H 'X-Forwarded-For: 203.0.113.9' -H 'CF-Connecting-IP: 203.0.113.9' -H 'Forwarded: for=203.0.113.9' -H 'True-Client-IP: 203.0.113.9' -H 'X-Real-IP: 203.0.113.9' | jq -r "$campos")"
comprobar 'nodo de Cloudflare con CF-Connecting-IP: la IP del visitante' \
  '203.0.113.10|203.0.113.10|-|-|-|eco.cliente.test|eco.cliente.test|https' \
  "$(eco mwb-cf "$IP_CF_1" -H 'CF-Connecting-IP: 203.0.113.10' -H 'X-Forwarded-For: 198.51.100.66' | jq -r "$campos")"
comprobar 'nodo de Cloudflare sin CF-Connecting-IP: la del nodo, sin inventar nada' \
  "$IP_CF_1|$IP_CF_1|-|-|-|eco.cliente.test|eco.cliente.test|https" \
  "$(eco mwb-cf "$IP_CF_1" | jq -r "$campos")"
comprobar 'IPv6 de CF-Connecting-IP' '2001:db8::7' \
  "$(eco mwb-cf "$IP_CF_1" -H 'CF-Connecting-IP: 2001:db8::7' | jq -r '.["x-forwarded-for"]')"

# Lo que hace Bulwark con esa IP: su presupuesto de comprobaciones fallidas es
# de 5 por IP cada 15 minutos. Agotado para 203.0.113.20, otra IP sigue y un
# visitante directo que dice ser 203.0.113.20 cuenta como sí mismo.
verifica_mala() { # verifica_mala <red> <ip> [cabeceras…]
  local red=$1 ip=$2 cabeceras=''
  shift 2
  [ "$#" -gt 0 ] && printf -v cabeceras '%q ' "$@"
  cliente "$red" "$ip" <<EOF
curl -sS --cacert /ca.pem $cabeceras -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' https://webmail.cliente.test/api/auth/verify -d '{"serverUrl":"https://mail.mwb.test","username":"ana@cliente.test","password":"mala"}' | sed -n 's/.*"result":"\([a-z]*\)".*/\1/p'
EOF
}
RESULTADOS=""
for _ in 1 2 3 4 5 6; do RESULTADOS+="$(verifica_mala mwb-cf "$IP_CF_1" -H 'CF-Connecting-IP: 203.0.113.20') "; done
comprobar 'Bulwark cuenta los fallos por la IP del visitante tras Cloudflare' \
  'unauthorized unauthorized unauthorized unauthorized unauthorized inconclusive ' "$RESULTADOS"
comprobar 'otro visitante tras Cloudflare tiene su propio presupuesto' 'unauthorized' \
  "$(verifica_mala mwb-cf "$IP_CF_1" -H 'CF-Connecting-IP: 203.0.113.21')"
comprobar 'un visitante directo no puede hacerse pasar por otro con CF-Connecting-IP' 'unauthorized' \
  "$(verifica_mala mwb-calle "$C.52" -H 'CF-Connecting-IP: 203.0.113.20')"
REGISTRO=$(docker logs mwb-pasarela 2>/dev/null | grep '"ruta":"/api/auth/verify"')
contiene 'el registro de la pasarela anota la IP del visitante tras Cloudflare' "$REGISTRO" '"ip":"203.0.113.20"'
contiene 'y la del visitante directo que intentó falsearla' "$REGISTRO" "\"ip\":\"$C.52\""

# --------------------------------------------------------------- Roundcube --

seccion 'Roundcube (en /roundcube/)'
# Antes de que la pasarela pueda llegar a Roundcube: sigue sana y /roundcube/
# responde 502 (su nombre se resuelve en cada petición, no al arrancar).
SALIDA=$(cliente mwb-calle "$C.99" <<'EOF'
curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem https://webmail.cliente.test/roundcube/
EOF
)
comprobar 'sin Roundcube, la pasarela arranca, sigue sana y /roundcube/ responde 502' 'ok 502' \
  "$(docker exec mwb-pasarela wget -qO- http://127.0.0.1:8081/salud 2>/dev/null) $SALIDA"
MWB_ESPERA=240 esperar 'Roundcube (primer arranque)' docker exec mwb-roundcube curl -fsS -o /dev/null http://127.0.0.1/
docker network connect --alias mailway-webmail mwb-borde mwb-roundcube
esperar 'Roundcube a través de la pasarela' docker exec mwb-pasarela wget -qO /dev/null --header 'Host: webmail.cliente.test' \
  http://127.0.0.1:8080/roundcube/
ok 'con Roundcube en la red de Traefik, la pasarela llega a él sin reiniciarse'

# Lo que le llega a Roundcube (el eco en su lugar).
campos_roundcube='"\(.["x-eco-metodo"]) \(.["x-eco-ruta"])|\(.["x-mailway-diseno"])|\(.["x-forwarded-for"])|\(.["x-real-ip"])|\(.["cf-connecting-ip"] // "-")|\(.forwarded // "-")|\(.["true-client-ip"] // "-")|\(.["x-forwarded-prefix"] // "-")|\(.host)|\(.["x-forwarded-proto"])|\(.["accept-encoding"] // "-")|\(.["accept-language"] // "-")"'
comprobar 'a Roundcube llega la ruta sin /roundcube/, X-Mailway-Diseno de la pasarela (no la del navegador), una sola IP y la codificación y el idioma del navegador' \
  "GET /?_task=mail&_x=1|anterior|$C.57|$C.57|-|-|-|-|eco.cliente.test|https|gzip, br|fi-FI" \
  "$(eco_ruta mwb-calle "$C.57" '/roundcube/?_task=mail&_x=1' -H 'X-Mailway-Diseno: nuevo' -H 'X-Forwarded-For: 203.0.113.9' \
    -H 'CF-Connecting-IP: 203.0.113.9' -H 'Forwarded: for=203.0.113.9' -H 'True-Client-IP: 203.0.113.9' \
    -H 'X-Forwarded-Prefix: /otro' -H 'Accept-Encoding: gzip, br' -H 'Accept-Language: fi-FI' | jq -r "$campos_roundcube")"
comprobar 'tras Cloudflare, la IP del visitante también para Roundcube' '203.0.113.11|anterior' \
  "$(eco_ruta mwb-cf "$IP_CF_1" '/roundcube/' -H 'CF-Connecting-IP: 203.0.113.11' | jq -r '"\(.["x-forwarded-for"])|\(.["x-mailway-diseno"])"')"

SALIDA=$(cliente mwb-calle "$C.100" -e "CLAVE=$CLAVE_RITA" -e "ASUNTO=$ASUNTO_RITA" <<'EOF'
W=https://webmail.cliente.test
c() { curl -sS --cacert /ca.pem "$@"; }
estado() { tr -d '\r' <"$1" | head -n1 | awk '{print $2}'; }
cabecera() { tr -d '\r' <"$1" | sed -n "s/^$2: //Ip" | head -n1; }
# Una dirección de Roundcube (relativa a /roundcube/, absoluta o completa) como ruta.
ruta() {
  case $1 in
    https://*) printf '/%s' "${1#https://*/}" ;;
    /*) printf '%s' "$1" ;;
    ./*) printf '/roundcube/%s' "${1#./}" ;;
    *) printf '/roundcube/%s' "$1" ;;
  esac
}
# acceder <base> <tarro> <ruta del POST> <buzón> <contraseña> <prefijo>: el formulario de acceso de Roundcube.
acceder() {
  c -c "$2" -b "$2" -o "/tmp/$6.html" "$1/roundcube/"
  local token
  token=$(sed -n 's/.*name="_token" value="\([^"]*\)".*/\1/p' "/tmp/$6.html" | head -n1)
  c -c "$2" -b "$2" -D "/tmp/$6.cab" -o /dev/null "$1$3" --data-urlencode "_token=$token" -d _task=login -d _action=login \
    -d _timezone=Europe/Madrid -d _url= --data-urlencode "_user=$4" --data-urlencode "_pass=$5"
  echo "$6 $(estado "/tmp/$6.cab") $(cabecera "/tmp/$6.cab" location)"
}
# Elegir Roundcube, la raíz con la cookie y volver a Bulwark.
c -D /tmp/e.cab -o /dev/null $W/_mailway/usar-roundcube
echo "ELEGIR $(estado /tmp/e.cab) $(cabecera /tmp/e.cab location)"
echo "ELEGIR-GALLETA $(cabecera /tmp/e.cab set-cookie)"
echo "ELEGIR-CABECERAS $(cabecera /tmp/e.cab cache-control) | $(cabecera /tmp/e.cab strict-transport-security)"
c -D /tmp/r.cab -o /dev/null -H 'Cookie: mw_diseno=anterior; otra=1' $W/
echo "RAIZ-CON $(estado /tmp/r.cab) $(cabecera /tmp/r.cab location) | $(cabecera /tmp/r.cab strict-transport-security)"
echo "RAIZ-SIN $(c -o /dev/null -w '%{http_code} %{redirect_url}' $W/)"
echo "RAIZ-OTRA $(c -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Cookie: mw_diseno=nuevo' $W/)"
echo "PAGINA-CON $(c -o /dev/null -w '%{http_code}' -H 'Cookie: mw_diseno=anterior' -H 'Accept-Language: es' $W/es/login)"
c -D /tmp/n.cab -o /dev/null $W/_mailway/usar-bulwark
echo "BULWARK $(estado /tmp/n.cab) $(cabecera /tmp/n.cab location)"
echo "BULWARK-GALLETA $(cabecera /tmp/n.cab set-cookie)"
echo "SIN-BARRA $(c -o /dev/null -w '%{http_code} %{redirect_url}' $W/roundcube)"
# Las direcciones de antes de llamarse así (marcadores, páginas abiertas).
for ruta in /anterior '/anterior/?_task=mail' /_mailway/diseno-anterior /_mailway/nuevo-diseno; do
  echo "ANTES $ruta $(c -o /dev/null -w '%{http_code} %{redirect_url}' "$W$ruta")"
done
# La pantalla de acceso de Roundcube y todo lo que carga, bajo /roundcube/.
J=/tmp/rita
c -c $J -b $J -D /tmp/a.cab -o /tmp/a.html $W/roundcube/
echo "ACCESO $(estado /tmp/a.cab) $(grep -c 'name="_user"' /tmp/a.html) $(grep -c 'class="mw-usar-bulwark"' /tmp/a.html)"
echo "SEGURAS $(tr -d '\r' </tmp/a.cab | grep -ci '^strict-transport-security: ') $(tr -d '\r' </tmp/a.cab | grep -ci '^x-powered-by: ')"
echo "GALLETAS $(tr -d '\r' </tmp/a.cab | grep -i '^set-cookie: roundcube' | grep -ci 'path=/roundcube/') $(tr -d '\r' </tmp/a.cab | grep -ci '^set-cookie: roundcube')"
echo "FORMULARIO $(grep -o '<form[^>]*name="login-form"[^>]*>' /tmp/a.html | sed -n 's/.*action="\([^"]*\)".*/\1/p' | sed 's/&amp;/\&/g')"
for u in $(grep -oE '(src|href)="[^"#]+"' /tmp/a.html | sed -E 's/^[a-z]+="//; s/"$//; s/&amp;/\&/g' | sort -u); do
  case $u in
    *://*|mailto:*|data:*|javascript:*) echo "EXTERNO $u"; continue ;;
    /_mailway/*) echo "ENLACE $u"; continue ;;
  esac
  r=$(ruta "$u")
  echo "RECURSO $(c -o /dev/null -w '%{http_code}' "$W$r") $r"
done
# Acceso con el buzón y la bandeja, lista por AJAX y POST de la aplicación sin límite.
acceder $W $J '/roundcube/?_task=login' rita@cliente.test "$CLAVE" ENTRA
c -c $J -b $J -o /tmp/m.html "$W/roundcube/?_task=mail&_mbox=INBOX"
echo "BANDEJA $(grep -o '"task":"[a-z]*"' /tmp/m.html | head -n1) $(grep -c 'id="messagelist"' /tmp/m.html) $(grep -c 'class="mw-usar-bulwark"' /tmp/m.html)"
RT=$(grep -o '"request_token":"[^"]*"' /tmp/m.html | head -n1 | cut -d'"' -f4)
echo "LISTA $(c -b $J -H "X-Roundcube-Request: $RT" "$W/roundcube/?_task=mail&_action=list&_mbox=INBOX&_remote=1" | grep -c "$ASUNTO")"
echo "REFRESCOS $(for i in $(seq 1 50); do c -b $J -o /dev/null -w '%{http_code}\n' -H "X-Roundcube-Request: $RT" -d '_mbox=INBOX&_remote=1' \
  "$W/roundcube/?_task=mail&_action=refresh"; done | sort | uniq -c | awk '{print $2 "x" $1}' | tr '\n' ' ')"
# Un adjunto de 20 MB (Roundcube admite 25 MB; la pasarela, 30).
c -c $J -b $J -D /tmp/r.cab -o /dev/null "$W/roundcube/?_task=mail&_action=compose"
REDACTAR=$(cabecera /tmp/r.cab location)
ID=$(sed -n 's/.*[?&]_id=\([^&]*\).*/\1/p' <<<"$REDACTAR")
c -c $J -b $J -o /dev/null "$W$(ruta "$REDACTAR")"
head -c 20000000 /dev/urandom >/tmp/adjunto.bin
echo "ADJUNTO $(c -b $J -H "X-Roundcube-Request: $RT" -F '_attachments[]=@/tmp/adjunto.bin;filename=adjunto.bin;type=application/octet-stream' \
  "$W/roundcube/?_task=mail&_action=upload&_id=$ID&_uploadid=upload1&_from=compose&_remote=1" | grep -o 'add2attachment_list' | head -n1)"
c -b $J -o /tmp/s.html "$W/roundcube/?_task=logout&_token=$RT"
c -b $J -o /tmp/s2.html "$W/roundcube/?_task=mail"
echo "SALIR $(grep -c 'name="_user"' /tmp/s.html) $(grep -o '<form[^>]*name="login-form"[^>]*>' /tmp/s.html | sed -n 's/.*action="\([^"]*\)".*/\1/p') \
$(grep -c 'name="_user"' /tmp/s2.html) $(grep -c 'id="messagelist"' /tmp/s2.html)"
# El buzón de otro cliente, con su contraseña buena: mailway_acceso cierra la sesión.
acceder https://webmail.otro.test /tmp/otro '/roundcube/?_task=login' rita@cliente.test "$CLAVE" OTRO
c -c /tmp/otro -b /tmp/otro -o /tmp/o.html "https://webmail.otro.test/roundcube/?_task=mail"
echo "OTRO-DESPUES $(grep -c 'name="_user"' /tmp/o.html) $(grep -c 'id="messagelist"' /tmp/o.html)"
# La contraseña buena por otro camino que el formulario (_action en el cuerpo): se descarta.
acceder $W /tmp/esquiva '/roundcube/?_task=mail' rita@cliente.test "$CLAVE" ESQUIVA
c -c /tmp/esquiva -b /tmp/esquiva -o /tmp/q.html "$W/roundcube/?_task=mail"
echo "ESQUIVA-DESPUES $(grep -c 'name="_user"' /tmp/q.html) $(grep -c 'id="messagelist"' /tmp/q.html)"
EOF
)
comprobar 'elegir Roundcube: 302 a /roundcube/' 'ELEGIR 302 /roundcube/' "$(grep '^ELEGIR ' <<<"$SALIDA")"
comprobar 'con la cookie que lo recuerda un año (Secure, HttpOnly, Lax)' \
  'ELEGIR-GALLETA mw_diseno=anterior; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax' "$(grep '^ELEGIR-GALLETA' <<<"$SALIDA")"
comprobar 'sin caché y con HSTS' 'ELEGIR-CABECERAS no-store | max-age=31536000' "$(grep '^ELEGIR-CABECERAS' <<<"$SALIDA")"
comprobar 'la raíz con la cookie lleva a /roundcube/ (con HSTS)' 'RAIZ-CON 302 /roundcube/ | max-age=31536000' "$(grep '^RAIZ-CON' <<<"$SALIDA")"
comprobar 'la raíz sin ella, o con otro valor, es Bulwark' 'RAIZ-SIN 200  RAIZ-OTRA 200 ' \
  "$(grep -E '^RAIZ-(SIN|OTRA)' <<<"$SALIDA" | tr '\n' ' ' | sed 's/ $//')"
comprobar 'con la cookie, las páginas de Bulwark se siguen viendo (solo cambia la raíz)' 'PAGINA-CON 200' "$(grep '^PAGINA-CON' <<<"$SALIDA")"
comprobar 'volver a Bulwark: 302 a la raíz' 'BULWARK 302 /' "$(grep '^BULWARK ' <<<"$SALIDA")"
comprobar 'y caduca la cookie' 'BULWARK-GALLETA mw_diseno=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax' "$(grep '^BULWARK-GALLETA' <<<"$SALIDA")"
comprobar '/roundcube sin barra: a /roundcube/' 'SIN-BARRA 302 https://webmail.cliente.test/roundcube/' "$(grep '^SIN-BARRA' <<<"$SALIDA")"
comprobar 'las direcciones de antes (/anterior/, /_mailway/diseno-anterior y /_mailway/nuevo-diseno) llevan a las de ahora' \
  "ANTES /anterior 302 https://webmail.cliente.test/roundcube/ ANTES /anterior/?_task=mail 302 https://webmail.cliente.test/roundcube/ \
ANTES /_mailway/diseno-anterior 302 https://webmail.cliente.test/_mailway/usar-roundcube \
ANTES /_mailway/nuevo-diseno 302 https://webmail.cliente.test/_mailway/usar-bulwark" \
  "$(grep '^ANTES ' <<<"$SALIDA" | tr '\n' ' ' | sed 's/ $//')"
comprobar 'la pantalla de acceso de Roundcube en /roundcube/, con «Usar Bulwark»' 'ACCESO 200 1 1' "$(grep '^ACCESO' <<<"$SALIDA")"
comprobar 'con HSTS una sola vez y sin X-Powered-By' 'SEGURAS 1 0' "$(grep '^SEGURAS' <<<"$SALIDA")"
comprobar 'las cookies de Roundcube, solo bajo /roundcube/' 'sí' \
  "$(sed -n 's/^GALLETAS //p' <<<"$SALIDA" | awk '{print ($1 >= 1 && $1 == $2) ? "sí" : $0}')"
comprobar 'el formulario de acceso envía a /roundcube/?_task=login' 'FORMULARIO /roundcube/?_task=login' \
  "$(grep '^FORMULARIO' <<<"$SALIDA" | sed 's#FORMULARIO \./#FORMULARIO /roundcube/#')"
RECURSOS=$(grep '^RECURSO ' <<<"$SALIDA")
MALOS=$(awk '$2 != "200" || $3 !~ /^\/roundcube\//' <<<"$RECURSOS" | tr '\n' ' ')
comprobar 'todo lo que carga la pantalla de acceso de Roundcube está bajo /roundcube/ y responde 200' 'sí' \
  "$(if [ -n "$MALOS" ]; then echo "no: $MALOS"; elif [ "$(grep -c . <<<"$RECURSOS")" -lt 5 ]; then echo "solo: $RECURSOS"; else echo sí; fi)"
grep '^EXTERNO ' <<<"$SALIDA" | sed 's/^EXTERNO /info - enlace externo en el acceso de Roundcube: /'
comprobar 'el único enlace a /_mailway/ es «Usar Bulwark»' 'ENLACE /_mailway/usar-bulwark' "$(grep '^ENLACE ' <<<"$SALIDA")"
comprobar 'acceso con el buzón: Roundcube lleva al correo bajo /roundcube/' 'sí' \
  "$(grep '^ENTRA ' <<<"$SALIDA" | awk '{print ($2 == "302" && $3 ~ /^(https:\/\/webmail\.cliente\.test)?\/roundcube\/\?_task=mail/) ? "sí" : $0}')"
comprobar 'la bandeja de Roundcube, con «Usar Bulwark»' 'BANDEJA "task":"mail" 1 1' "$(grep '^BANDEJA' <<<"$SALIDA")"
comprobar 'la lista de mensajes por AJAX trae el de la bandeja' 'LISTA 1' "$(grep '^LISTA' <<<"$SALIDA")"
comprobar 'los POST de la aplicación no se limitan (50 seguidos)' 'REFRESCOS 200x50 ' "$(grep '^REFRESCOS' <<<"$SALIDA")"
comprobar 'un adjunto de 20 MB se sube por la pasarela' 'ADJUNTO add2attachment_list' "$(grep '^ADJUNTO' <<<"$SALIDA")"
comprobar 'salir cierra la sesión y vuelve al acceso bajo /roundcube/' 'SALIR 1 /roundcube/?_task=login 1 0' "$(grep '^SALIR' <<<"$SALIDA")"
comprobar 'el buzón de otro cliente, con la contraseña buena, no accede (mailway_acceso)' 'sí' \
  "$(grep '^OTRO ' <<<"$SALIDA" | awk '{print ($2 == "302" && $3 ~ /\/roundcube\/\?_task=login&_mwacceso=1/) ? "sí" : $0}')"
comprobar 'y se queda sin sesión' 'OTRO-DESPUES 1 0' "$(grep '^OTRO-DESPUES' <<<"$SALIDA")"
contiene 'Roundcube pregunta al panel por ese buzón en ese webmail' "$(curl -sS "http://127.0.0.1:$PUERTO_PANEL/_ensayo/estado" | jq -c .llamadas)" \
  '{"ruta":"/api/webmail/acceso","host":"webmail.otro.test","usuario":"rita@cliente.test","repaso":false}'
comprobar 'la contraseña buena con _action=login fuera del formulario (POST a ?_task=mail) no accede' 'ESQUIVA 401 ' "$(grep '^ESQUIVA ' <<<"$SALIDA")"
comprobar 'y no deja sesión' 'ESQUIVA-DESPUES 1 0' "$(grep '^ESQUIVA-DESPUES' <<<"$SALIDA")"

# Límite: solo los envíos del formulario de acceso, por IP real.
SALIDA=$(cliente mwb-calle "$C.101" <<'EOF'
W=https://webmail.cliente.test/roundcube
for i in $(seq 1 60); do
  curl -sS -o /dev/null -w 'ACCESO %{http_code}\n' --cacert /ca.pem -d "_task=login&_action=login&_user=nadie$i@cliente.test&_pass=mala" "$W/?_task=login"
done
for i in $(seq 1 10); do
  curl -sS -o /dev/null -w 'OTRO %{http_code}\n' --cacert /ca.pem -d '_remote=1' "$W/?_task=mail&_action=refresh"
done
EOF
)
LIMITADOS=$(grep -c '^ACCESO 429$' <<<"$SALIDA")
comprobar 'el formulario de acceso de Roundcube se limita por IP (60 seguidos: al menos 41 pasan y el resto, 429)' 'sí' \
  "$([ "$LIMITADOS" -ge 10 ] && [ "$LIMITADOS" -le 19 ] && echo sí || echo "no: $LIMITADOS con 429")"
comprobar 'y desde esa misma IP, el resto de POST de Roundcube sigue sin límite' '' "$(grep '^OTRO 429' <<<"$SALIDA")"

# Roundcube retirado (MAILWAY_DISENO_ANTERIOR=0): nadie se queda en él.
SALIDA=$(cliente mwb-calle "$C.102" <<'EOF'
R=https://correo.retirado.test
c() { curl -sS --cacert /ca.pem "$@"; }
resumen() { # resumen <etiqueta> <curl…>: estado, Location y Set-Cookie de mw_diseno
  local etiqueta=$1
  shift
  c -D /tmp/x.cab -o /dev/null "$@"
  echo "$etiqueta $(tr -d '\r' </tmp/x.cab | head -n1 | awk '{print $2}') $(tr -d '\r' </tmp/x.cab | sed -n 's/^location: //Ip') | $(tr -d '\r' </tmp/x.cab | sed -n 's/^set-cookie: \(mw_diseno=.*\)/\1/Ip')"
}
resumen ELEGIR $R/_mailway/usar-roundcube
resumen ROUNDCUBE "$R/roundcube/?_task=mail"
resumen RAIZ-CON -H 'Cookie: mw_diseno=anterior' $R/
resumen RAIZ-SIN $R/
resumen BULWARK $R/_mailway/usar-bulwark
c -o /tmp/p.html --compressed -H 'Sec-Fetch-Dest: document' -H 'Accept-Language: es' $R/es/login
echo "PAGINA $(grep -o '<script src="/_mailway/bienvenida.js" data-diseno-anterior="[^"]*" defer></script>' /tmp/p.html)"
EOF
)
CADUCADA='mw_diseno=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax'
comprobar 'retirado: elegir Roundcube lleva a la raíz y caduca la cookie' "ELEGIR 302 / | $CADUCADA" "$(grep '^ELEGIR' <<<"$SALIDA")"
comprobar 'retirado: /roundcube/ lleva a la raíz y caduca la cookie' "ROUNDCUBE 302 / | $CADUCADA" "$(grep '^ROUNDCUBE' <<<"$SALIDA")"
comprobar 'retirado: la raíz con la cookie es Bulwark y la caduca' "RAIZ-CON 200  | $CADUCADA" "$(grep '^RAIZ-CON' <<<"$SALIDA")"
comprobar 'retirado: la raíz sin la cookie no toca cookies' 'RAIZ-SIN 200  | ' "$(grep '^RAIZ-SIN' <<<"$SALIDA")"
comprobar 'retirado: volver a Bulwark sigue funcionando' "BULWARK 302 / | $CADUCADA" "$(grep '^BULWARK' <<<"$SALIDA")"
comprobar 'retirado: el script de cada página lo sabe (sin enlaces a Roundcube)' \
  'PAGINA <script src="/_mailway/bienvenida.js" data-diseno-anterior="0" defer></script>' "$(grep '^PAGINA' <<<"$SALIDA")"

# ------------------------------------------------------------ Acceso único --

seccion 'Acceso único (la dirección general, webmail.mwb.test)'
SALIDA=$(cliente mwb-calle "$C.110" -e "CLAVE_EVA=$CLAVE_EVA" -e "CLAVE_RITA=$CLAVE_RITA" <<'EOF'
W=https://webmail.mwb.test
c() { curl -sS --cacert /ca.pem "$@"; }
estado() { tr -d '\r' <"$1" | head -n1 | awk '{print $2}'; }
cabecera() { tr -d '\r' <"$1" | sed -n "s/^$2: //Ip" | head -n1; }
ir() { c -o /dev/null -w '%{http_code} %{redirect_url}' "$@"; }
# entrar <etiqueta> <tarro> <usuario> <contraseña> [curl…]: lo que envía la pantalla.
entrar() {
  local etiqueta=$1 tarro=$2 cuerpo="{\"usuario\":\"$3\",\"contrasena\":\"$4\",\"recordar\":true}"
  shift 4
  c -c "$tarro" -b "$tarro" -D "/tmp/$etiqueta.cab" -o "/tmp/$etiqueta.json" -w '%{time_total}' \
    -H "Origin: ${ORIGEN:-$W}" -H 'Content-Type: application/json' -d "$cuerpo" "$@" $W/_mailway/acceso >"/tmp/$etiqueta.seg"
  echo "$etiqueta $(estado "/tmp/$etiqueta.cab") $(cat "/tmp/$etiqueta.json") $(tr -d '\r' <"/tmp/$etiqueta.cab" | grep -ci '^set-cookie:')"
}
echo "RAIZ $(ir $W/)"
echo "LOGIN $(ir $W/login) $(ir $W/es/login)"
echo "MARCADOR $(ir "$W/?_task=mail&_mbox=INBOX")"
echo "RAIZ-ROUNDCUBE $(ir -H 'Cookie: mw_diseno=anterior' $W/)"
echo "RAIZ-ANTIGUA $(ir -H 'Cookie: roundcube_sessid=abc; roundcube_sessauth=def' $W/)"
echo "ELEGIR $(ir $W/_mailway/usar-roundcube)"
echo "MI-BUZON $(ir $W/_mailway/mi-buzon)"
echo "SOLO-GENERAL $(ir https://webmail.cliente.test/acceso) $(c -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' https://webmail.cliente.test/_mailway/acceso)"
c -D /tmp/p.cab -o /tmp/p.html $W/acceso
echo "PANTALLA $(estado /tmp/p.cab) $(grep -c 'id="formulario"' /tmp/p.html) $(cabecera /tmp/p.cab cache-control) $(cabecera /tmp/p.cab x-frame-options) $(tr -d '\r' </tmp/p.cab | grep -ci '^strict-transport-security')"
echo "PANTALLA-CSP $(cabecera /tmp/p.cab content-security-policy)"
for u in $(grep -oE '(src|href)="/[^"]+"' /tmp/p.html | sed -E 's/^[a-z]+="//; s/"$//' | grep -v 'llave$\|mi-buzon$' | sort -u); do
  echo "RECURSO $(c -o /dev/null -w '%{http_code}' "$W$u") $u"
done
# Desde otra web, o sin JSON, no se comprueba nada.
ORIGEN=https://otra.test entrar AJENO /tmp/x eva@cliente.test "$CLAVE_EVA"
echo "SIN-JSON $(c -o /dev/null -w '%{http_code}' -H "Origin: $W" -d 'usuario=a&contrasena=b' $W/_mailway/acceso)"
echo "GET $(c -o /dev/null -w '%{http_code}' $W/_mailway/acceso)"
# Contraseña mala: lo mismo con Bulwark, con Roundcube y con un buzón que no existe.
entrar MALA-BULWARK /tmp/x eva@cliente.test mala
entrar MALA-ROUNDCUBE /tmp/x rita@cliente.test mala
entrar MALA-NADIE /tmp/x no-existe@cliente.test mala
echo "MALAS-IGUALES $(for e in MALA-BULWARK MALA-ROUNDCUBE MALA-NADIE; do tr -d '\r' <"/tmp/$e.cab" | grep -vi '^date:'; done | sort | uniq -c | awk '$1 % 3 { n++ } END { print n + 0 }')"
echo "MALAS-TIEMPO $(cat /tmp/MALA-BULWARK.seg /tmp/MALA-ROUNDCUBE.seg /tmp/MALA-NADIE.seg | sed 's/\([0-9]\.[0-9]\{6\}\)/\1\n/g' | awk 'NF { n++; if ($1 >= 1 && $1 < 1.4) b++ } END { print b "/" n }')"
# Buzón de un cliente con Bulwark.
entrar BULWARK /tmp/eva "EVA@cliente.test" "$CLAVE_EVA" -b 'roundcube_sessid=vieja; jmap_session_1=otra'
echo "BULWARK-GALLETAS $(tr -d '\r' </tmp/BULWARK.cab | sed -n 's/^set-cookie: \([^=]*\)=\(.\{0,1\}\).*/\1\2/Ip' | sed 's/;$/(borrada)/; s/=.*//' | sed -E 's/^(jmap_session|jmap_stalwart_ctx|mw_bienvenida)[^_(].*/\1/' | sort -u | tr '\n' ' ')"
echo "BULWARK-RAIZ $(ir -b /tmp/eva $W/)"
echo "BULWARK-SESION $(c -b /tmp/eva $W/api/auth/session | grep -o '"username":"[^"]*"')"
echo "AGREGAR $(c -o /dev/null -w '%{http_code}' -b /tmp/eva "$W/es/login?mode=add-account") $(ir "$W/es/login?mode=add-account")"
echo "BULWARK-SIN-ENLACE $(c -b /tmp/eva --compressed -H 'Sec-Fetch-Dest: document' $W/ | grep -o 'data-diseno-anterior="[^"]*"')"
# Buzón de un cliente con Roundcube: su formulario, con su token.
entrar ROUNDCUBE /tmp/rita rita@cliente.test "$CLAVE_RITA"
echo "ROUNDCUBE-GALLETA $(tr -d '\r' </tmp/ROUNDCUBE.cab | grep -ci '^set-cookie: mw_diseno=anterior; ') $(tr -d '\r' </tmp/ROUNDCUBE.cab | grep -ci '^set-cookie: jmap')"
formulario() { # formulario <etiqueta> <tarro> <buzón> <contraseña>
  local token
  token=$(c -c "$2" -b "$2" "$W/roundcube/?_task=login&_mwtoken=1" | sed -n 's/^{"token":"\([A-Za-z0-9]*\)"}$/\1/p')
  c -c "$2" -b "$2" -D "/tmp/$1.cab" -o /dev/null "$W/roundcube/?_task=login" -H "Origin: $W" --data-urlencode "_token=$token" \
    -d _task=login -d _action=login -d _timezone=Europe/Madrid -d _url= --data-urlencode "_user=$3" --data-urlencode "_pass=$4" -d _mwrecordar=1
  echo "$1 ${#token} $(estado "/tmp/$1.cab") $(cabecera "/tmp/$1.cab" location)"
}
formulario ENTRA /tmp/rita rita@cliente.test "$CLAVE_RITA"
echo "ROUNDCUBE-RAIZ $(ir -b /tmp/rita $W/)"
c -c /tmp/rita -b /tmp/rita -o /tmp/m.html "$W/roundcube/?_task=mail&_mbox=INBOX"
echo "BANDEJA $(grep -c 'id="messagelist"' /tmp/m.html) $(grep -c 'class="mw-usar-bulwark"' /tmp/m.html)"
RT=$(grep -o '"request_token":"[^"]*"' /tmp/m.html | head -n1 | cut -d'"' -f4)
echo "SALIR $(ir -c /tmp/rita -b /tmp/rita "$W/roundcube/?_task=logout&_token=$RT")"
echo "SIN-SESION $(ir "$W/roundcube/?_task=mail")"
echo "CLAVE-CAMBIADA $(ir "$W/roundcube/?_task=login&_mwclave=1") $(ir "$W/roundcube/?_task=login&_mwcaducada=1")"
formulario FALLIDA /tmp/fallida no-existe@cliente.test mala
echo "TOKEN-CORS $(c -D - -o /dev/null -H 'Origin: https://otra.test' "$W/roundcube/?_task=login&_mwtoken=1" | grep -ci '^access-control-')"
EOF
)
linea() { grep "^$1 " <<<"$SALIDA"; }
G=https://webmail.mwb.test
comprobar 'la raíz y el acceso de Bulwark llevan a la pantalla única' "RAIZ 302 $G/acceso LOGIN 302 $G/acceso 302 $G/acceso" "$(linea RAIZ) $(linea LOGIN)"
comprobar 'un marcador de cuando era solo Roundcube sigue llevando a él' "MARCADOR 302 $G/roundcube/?_task=mail&_mbox=INBOX" "$(linea MARCADOR)"
comprobar 'quien usa Roundcube vuelve a él desde la raíz, también con una sesión de antes' \
  "RAIZ-ROUNDCUBE 302 $G/roundcube/ RAIZ-ANTIGUA 302 $G/roundcube/" "$(linea RAIZ-ROUNDCUBE) $(linea RAIZ-ANTIGUA)"
comprobar 'añadir otra cuenta: su pantalla con una sesión abierta; sin ella, la única' "AGREGAR 200 302 $G/acceso" "$(linea AGREGAR)"
comprobar 'no se elige a mano: lo decide el panel' "ELEGIR 302 $G/" "$(linea ELEGIR)"
comprobar '«Mi buzón» lleva al del servicio' 'MI-BUZON 302 https://panel.mwb.test/mi-buzon' "$(linea MI-BUZON)"
comprobar 'el webmail de cada cliente no tiene esta pantalla ni esta comprobación' 'SOLO-GENERAL 302 https://webmail.cliente.test/ 404' "$(linea SOLO-GENERAL)"
comprobar 'la pantalla, sin caché, sin marcos y con HSTS' 'PANTALLA 200 1 no-store DENY 1' "$(linea PANTALLA)"
contiene 'con una CSP que solo admite lo propio' "$(linea PANTALLA-CSP)" "default-src 'none'; script-src 'self'; style-src 'self'"
comprobar 'y todo lo que carga responde 200' '' "$(grep '^RECURSO ' <<<"$SALIDA" | grep -v '^RECURSO 200 ')"
comprobar 'desde otra web, sin JSON o con GET no se comprueba nada' 'AJENO 403 {"error":"Forbidden"} 0 SIN-JSON 403 GET 405' \
  "$(linea AJENO) $(linea SIN-JSON) $(linea GET)"
RECHAZO='401 {"error":"credenciales"} 0'
comprobar 'con la contraseña mala, la misma respuesta para Bulwark, Roundcube o un buzón que no existe' \
  "MALA-BULWARK $RECHAZO MALA-ROUNDCUBE $RECHAZO MALA-NADIE $RECHAZO MALAS-IGUALES 0" \
  "$(linea MALA-BULWARK) $(linea MALA-ROUNDCUBE) $(linea MALA-NADIE) $(linea MALAS-IGUALES)"
comprobar 'y en el mismo tiempo (un segundo)' 'MALAS-TIEMPO 3/3' "$(linea MALAS-TIEMPO)"
contiene 'un buzón con Bulwark: contraseña buena, a Bulwark' "$(linea BULWARK)" 'BULWARK 200 {"correoWeb":"bulwark"} '
comprobar 'con su sesión abierta' "BULWARK-RAIZ 200  BULWARK-SESION \"username\":\"eva@cliente.test\"" "$(linea BULWARK-RAIZ) $(linea BULWARK-SESION)"
comprobar 'y sin ofrecer Roundcube' 'BULWARK-SIN-ENLACE data-diseno-anterior="0"' "$(linea BULWARK-SIN-ENLACE)"
contiene 'un buzón con Roundcube: contraseña buena, a Roundcube' "$(linea ROUNDCUBE)" 'ROUNDCUBE 200 {"correoWeb":"roundcube"} '
comprobar 'que se recuerda, sin sesión de Bulwark' 'ROUNDCUBE-GALLETA 1 0' "$(linea ROUNDCUBE-GALLETA)"
comprobar 'su formulario, con el token que da Roundcube, abre la bandeja' 'ENTRA 32 302 /roundcube/?_task=mail' "$(linea ENTRA | sed 's/&.*//')"
comprobar 'la raíz lleva a ella, sin ofrecer Bulwark' "ROUNDCUBE-RAIZ 302 $G/roundcube/ BANDEJA 1 0" "$(linea ROUNDCUBE-RAIZ) $(linea BANDEJA)"
comprobar 'salir de Roundcube lleva a la pantalla única' "SALIR 302 $G/acceso" "$(linea SALIR)"
comprobar 'sin sesión, también; con un cierre, su motivo' \
  "SIN-SESION 302 $G/acceso CLAVE-CAMBIADA 302 $G/acceso?aviso=clave 302 $G/acceso?aviso=caducada" "$(linea SIN-SESION) $(linea CLAVE-CAMBIADA)"
comprobar 'y con la contraseña mala, un error que no dice más' 'FALLIDA 32 302 /acceso?aviso=error' "$(linea FALLIDA)"
comprobar 'el token no lo puede leer otra web' 'TOKEN-CORS 0' "$(linea TOKEN-CORS)"

# La llave: el código lo canjea la pasarela (Bulwark) o Roundcube, con el mismo estado.
curl -fsS -o /dev/null "http://127.0.0.1:$PUERTO_PANEL/_ensayo/reiniciar"
codigo_llave() {
  curl -fsS -X POST -H 'content-type: application/json' "http://127.0.0.1:$PUERTO_PANEL/_ensayo/llave" \
    -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\",\"host\":\"webmail.mwb.test\"}" | jq -r .codigo
}
SALIDA=$(cliente mwb-calle "$C.111" -e "CODIGO_B=$(codigo_llave eva@cliente.test "$CLAVE_EVA")" \
  -e "CODIGO_R=$(codigo_llave rita@cliente.test "$CLAVE_RITA")" <<'EOF'
W=https://webmail.mwb.test
c() { curl -sS --cacert /ca.pem "$@"; }
ir() { c -o /dev/null -w '%{http_code} %{redirect_url}' "$@"; }
ida() { # deja el estado en ESTADO y la cookie en el tarro
  local destino
  destino=$(c -o /dev/null -w '%{redirect_url}' -c "$1" "$W/_mailway/llave?recordar=1&zona=Europe%2FMadrid")
  ESTADO=$(sed -n 's/.*[?&]estado=\([^&]*\).*/\1/p' <<<"$destino")
}
restos() { # cookies de quien usó antes este navegador
  printf 'webmail.mwb.test\tFALSE\t/\tTRUE\t4102444800\t%s\tajena\n' "${@:2}" >>"$1"
}
quedan() { grep -c 'ajena$' "$1"; }
echo "DISPONIBLE $(c "$W/_mailway/llave?disponible=1")"
ida /tmp/b
restos /tmp/b jmap_session_3 jmap_stalwart_ctx_3 roundcube_sessauth
echo "BULWARK $(ir -c /tmp/b -b /tmp/b "$W/_mailway/llave?codigo=$CODIGO_B&estado=$ESTADO")"
echo "BULWARK-RAIZ $(ir -b /tmp/b $W/)"
echo "BULWARK-RESTOS $(quedan /tmp/b)"
ida /tmp/r
restos /tmp/r jmap_session jmap_stalwart_ctx jmap_session_3
echo "AJENA $(ir "$W/_mailway/llave?codigo=$CODIGO_R&estado=$ESTADO&correo=roundcube")"
VUELTA=$(ir -c /tmp/r -b /tmp/r "$W/_mailway/llave?codigo=$CODIGO_R&estado=$ESTADO&correo=roundcube")
echo "ROUNDCUBE ${VUELTA%%&_codigo*}"
echo "ROUNDCUBE-RESTOS $(quedan /tmp/r)"
# Sin la cookie de este navegador, Roundcube tampoco canjea el código.
echo "ROUNDCUBE-AJENA $(ir "${VUELTA#* }")"
echo "ROUNDCUBE-ENTRA $(ir -c /tmp/r -b /tmp/r "${VUELTA#* }" | sed 's/&.*//')"
c -c /tmp/r -b /tmp/r -o /tmp/m.html "$W/roundcube/?_task=mail&_mbox=INBOX"
echo "ROUNDCUBE-BANDEJA $(grep -c 'id="messagelist"' /tmp/m.html) $(grep -c '__Host-mw_llave' /tmp/r)"
EOF
)
comprobar 'la llave de acceso se ofrece y, con Bulwark, abre su sesión' "DISPONIBLE {\"disponible\":true} BULWARK 302 $G/ BULWARK-RAIZ 200 " \
  "$(linea DISPONIBLE) $(linea BULWARK) $(linea BULWARK-RAIZ)"
comprobar 'la llave no deja nada de quien usó antes este navegador, ni de Bulwark ni de Roundcube' \
  'BULWARK-RESTOS 0 ROUNDCUBE-RESTOS 0' "$(linea BULWARK-RESTOS) $(linea ROUNDCUBE-RESTOS)"
comprobar 'sin el estado de este navegador, de vuelta con un aviso' "AJENA 302 $G/acceso?aviso=llave ROUNDCUBE-AJENA 302 $G/roundcube/?_task=login&_mwllave=enlace" \
  "$(linea AJENA) $(linea ROUNDCUBE-AJENA)"
comprobar 'con Roundcube, lo canjea su complemento y abre la bandeja' \
  "ROUNDCUBE 302 $G/roundcube/?_task=login&_action=plugin.mailway_llave ROUNDCUBE-ENTRA 302 $G/roundcube/?_task=mail ROUNDCUBE-BANDEJA 1 0" \
  "$(linea ROUNDCUBE) $(linea ROUNDCUBE-ENTRA) $(linea ROUNDCUBE-BANDEJA)"

# Sin Bulwark o sin el panel no se queda nadie fuera: Roundcube, que vale para todos.
docker pause mwb-panel >/dev/null
SALIDA=$(cliente mwb-calle "$C.112" -e "CLAVE=$CLAVE_EVA" <<'EOF'
W=https://webmail.mwb.test
echo "SIN-PANEL $(curl -sS --cacert /ca.pem -H "Origin: $W" -H 'Content-Type: application/json' \
  -d "{\"usuario\":\"eva@cliente.test\",\"contrasena\":\"$CLAVE\"}" $W/_mailway/acceso)"
EOF
)
docker unpause mwb-panel >/dev/null
comprobar 'sin el panel, Roundcube' 'SIN-PANEL {"correoWeb":"roundcube"}' "$(linea SIN-PANEL)"

# ------------------------------------------------- Bloqueo automático --

seccion 'Bloqueo automático del motor (umbral de prueba: 10 fallos)'
# Presupuestos de Bulwark a cero para contar desde aquí.
docker restart mwb-bulwark >/dev/null
esperar 'Bulwark (reinicio)' curl -fsS "http://127.0.0.1:$PUERTO_BULWARK/api/health"

CONTROL=$(cliente mwb-borde "$B.60" -e "MOTOR=$IP_MOTOR_BORDE" <<'EOF'
for i in $(seq 1 13); do
  curl -sS -o /dev/null -w '%{http_code} ' -u "control@cliente.test:mala$i" "http://$MOTOR:8080/jmap/session" 2>/dev/null || printf 'x '
done
EOF
)
contiene 'control: una IP sin exención queda bloqueada al pasar el umbral' "$CONTROL" '429'

# 40 accesos fallidos a través de Bulwark, de 8 visitantes tras Cloudflare.
# Desde la 1.17, Bulwark manda al motor la IP del visitante en
# X-Forwarded-For (lib/auth/client-address.ts) y el motor la cree: cuenta el
# fallo para esa IP y para el buzón. ana ya pasó el umbral de su buzón con los
# fallos de la sección anterior, así que cada IP nueva cae al primer fallo y
# Bulwark contesta «inconclusive».
RESULTADOS=$(cliente mwb-cf "$IP_CF_1" <<'EOF'
for v in 31 32 33 34 35 36 37 38; do
  for i in 1 2 3 4 5; do
    curl -sS -w '\n' --cacert /ca.pem -H "CF-Connecting-IP: 203.0.113.$v" -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' \
      https://webmail.cliente.test/api/auth/verify \
      -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"password\":\"mala-$v-$i\"}" |
      sed -n 's/.*"result":"\([a-z]*\)".*/\1/p'
  done
done
EOF
)
NO_AUTORIZADOS=$(grep -c '^unauthorized$' <<<"$RESULTADOS")
INCONCLUSOS=$(grep -c '^inconclusive$' <<<"$RESULTADOS")
comprobar '40 fallos por Bulwark: el motor los cuenta por buzón y corta cada IP nueva (inconclusive)' 'sí' \
  "$([ $((NO_AUTORIZADOS + INCONCLUSOS)) -eq 40 ] && [ "$NO_AUTORIZADOS" -lt 10 ] && echo sí || echo "no: $NO_AUTORIZADOS unauthorized, $INCONCLUSOS inconclusive")"

bloqueadas() {
  jmap "{$USING,\"methodCalls\":[[\"x:BlockedIp/query\",{},\"a\"],[\"x:BlockedIp/get\",{\"#ids\":{\"resultOf\":\"a\",\"name\":\"x:BlockedIp/query\",\"path\":\"/ids\"}},\"b\"]]}" |
    jq -r '.methodResponses[1][1].list[]?.address'
}
BLOQUEADAS=$(bloqueadas)
contiene 'el motor bloqueó la IP de control' "$BLOQUEADAS" "$B.60"
no_contiene 'el motor no bloquea a Bulwark (red exenta)' "$BLOQUEADAS" "$IP_BULWARK"
SALIDA=$(cliente mwb-calle "$C.53" -e "CLAVE=$CLAVE_ANA" <<'EOF'
echo "VERIFICA $(curl -sS --cacert /ca.pem -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' https://webmail.cliente.test/api/auth/verify \
  -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"password\":\"$CLAVE\"}")"
AUTH="Basic $(printf 'ana@cliente.test:%s' "$CLAVE" | base64 -w0)"
echo "CONTEXTO $(curl -sS --cacert /ca.pem -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' https://webmail.cliente.test/api/auth/stalwart-context \
  -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"authHeader\":\"$AUTH\"}")"
EOF
)
comprobar 'con el buzón por encima del umbral, la contraseña buena sigue accediendo por Bulwark' \
  'VERIFICA {"result":"ok"}' "$(grep '^VERIFICA' <<<"$SALIDA")"
comprobar 'Bulwark sigue accediendo al motor con la contraseña buena' 'CONTEXTO {"ok":true}' "$(grep '^CONTEXTO' <<<"$SALIDA")"

# /api/auth/stalwart-context comprueba la contraseña desde Bulwark. Hasta la
# 1.13 lo hacía sin límite (un oráculo de contraseñas); desde la 1.17 aplica
# el presupuesto de 5 fallos por IP de /api/auth/verify y contesta 429.
# Directo a Bulwark (sin pasarela), como mucho 5 de 40 reciben un 401. Con
# una IP de documentación en X-Forwarded-For (sin pasarela, Bulwark la cree):
# Bulwark la manda al motor, que la bloquea a ella y no a la de este equipo,
# por la que entra después el navegador.
ORACULO=$(for i in $(seq 1 40); do
  curl -sS -o /dev/null -w '%{http_code}\n' -H 'content-type: application/json' -H 'X-Forwarded-For: 198.51.100.77' \
    "http://127.0.0.1:$PUERTO_BULWARK/api/auth/stalwart-context" \
    -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"authHeader\":\"Basic $(printf 'ana@cliente.test:oraculo%s' "$i" | base64 -w0)\"}"
done | sort | uniq -c | awk '{print $2 "x" $1}' | tr '\n' ' ')
contiene 'Bulwark limita /api/auth/stalwart-context por IP: ya no es un oráculo (429)' "$ORACULO" '429x'
# Un error del motor (502: Bulwark devuelve el intento) no gasta presupuesto.
comprobar 'como mucho 5 de 40 contraseñas erróneas reciben respuesta (401)' 'sí' \
  "$(awk -v RS=' ' -F x '$1 == "401" {n += $2} END {print (n <= 5 ? "sí" : "no: " n)}' <<<"$ORACULO")"
no_contiene 'y el motor tampoco bloquea a Bulwark por ello' "$(bloqueadas)" "$IP_BULWARK"
ORACULO=$(cliente mwb-calle "$C.54" <<'EOF'
for i in $(seq 1 60); do
  curl -sS -o /dev/null -w '%{http_code}\n' --cacert /ca.pem -H 'Origin: https://webmail.cliente.test' -H 'content-type: application/json' https://webmail.cliente.test/api/auth/stalwart-context \
    -d "{\"serverUrl\":\"https://mail.mwb.test\",\"username\":\"ana@cliente.test\",\"authHeader\":\"Basic $(printf 'ana@cliente.test:oraculo%s' "$i" | base64 -w0)\"}"
done | sort | uniq -c | awk '{print $2 "x" $1}' | tr '\n' ' '
EOF
)
contiene 'por la pasarela, el límite por IP corta el oráculo (429)' "$ORACULO" '429x'

# Fallos por buzón: con la IP del visitante que manda Bulwark, el motor cuenta
# los que llegan por Bulwark igual que los directos.
directo() { # directo <ip>: un fallo de ana contra el motor por Traefik (camino del navegador)
  cliente mwb-calle "$1" <<'EOF'
curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -u 'ana@cliente.test:mala-directa' https://mail.mwb.test/jmap/session 2>/dev/null || printf 'x'
EOF
}
comprobar 'los fallos por Bulwark cuentan para el buzón: un fallo directo desde una IP nueva se bloquea al primero' '429' "$(directo "$C.60")"
for ip in "$C.61" "$C.62" "$C.63"; do directo "$ip" >/dev/null; done
for _ in 1 2 3 4 5 6; do directo "$C.64" >/dev/null; done
comprobar 'los fallos directos sí cuentan por buzón: superado el umbral, una IP nueva se bloquea al primer fallo' '429' "$(directo "$C.65")"

# ------------------------------------------------------------ Forwarded --

seccion 'Cabecera Forwarded hasta el motor'
forwarded() { # forwarded <ip> <host>: 12 fallos diciendo ser Bulwark
  cliente mwb-calle "$1" -e "HOST=$2" -e "FALSA=$IP_BULWARK" <<'EOF'
for i in $(seq 1 12); do
  curl -sS -o /dev/null -w '%{http_code} ' --cacert /ca.pem -H "Forwarded: for=$FALSA" -u "nadie@cliente.test:mala$i" "https://$HOST/jmap/session" 2>/dev/null || printf 'x '
done
EOF
}
SALIDA=$(forwarded "$C.70" mail-crudo.mwb.test)
no_contiene 'sin middleware: Traefik deja pasar Forwarded y el motor cree que es la red exenta (nunca bloquea)' "$SALIDA" '429'
SALIDA=$(forwarded "$C.71" mail.mwb.test)
contiene 'con el middleware que retira Forwarded, el atacante queda bloqueado' "$SALIDA" '429'

# --------------------------------------------------------------- Límites --

seccion 'Límites y registro'
SALIDA=$(cliente mwb-calle "$C.80" <<'EOF'
head -c 32000000 /dev/zero >/tmp/grande
echo "GRANDE $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -H 'content-type: application/octet-stream' --data-binary @/tmp/grande https://webmail.cliente.test/api/settings)"
echo "TOKEN $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem 'https://webmail.cliente.test/es/login?token=SECRETO-EN-LA-URL')"
echo "FAVICON $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem 'https://webmail.cliente.test/api/favicon?domain=ejemplo.test')"
echo "TRADUCIR $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem -H 'content-type: application/json' -d '{"text":"hola","target":"en"}' https://webmail.cliente.test/api/translate)"
echo "BIMI $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem 'https://webmail.cliente.test/api/bimi?domain=ejemplo.test')"
echo "REMOTO $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem 'https://webmail.cliente.test/api/remote-content/x')"
echo "VERSION $(curl -sS -o /dev/null -w '%{http_code}' --cacert /ca.pem https://webmail.cliente.test/api/system/update-status)"
EOF
)
comprobar 'cuerpo de más de 30 MB rechazado en la pasarela' 'GRANDE 413' "$(grep '^GRANDE' <<<"$SALIDA")"
comprobar 'sin favicons de remitentes pedidos por el servidor (/api/favicon)' 'FAVICON 404' "$(grep '^FAVICON' <<<"$SALIDA")"
comprobar 'sin traducción a través de terceros (/api/translate)' 'TRADUCIR 404' "$(grep '^TRADUCIR' <<<"$SALIDA")"
comprobar 'sin logotipos BIMI pedidos por el servidor (/api/bimi)' 'BIMI 404' "$(grep '^BIMI' <<<"$SALIDA")"
comprobar 'sin imágenes remotas descargadas por el servidor (/api/remote-content)' 'REMOTO 404' "$(grep '^REMOTO' <<<"$SALIDA")"
comprobar 'estado de versiones sin error con la raíz en solo lectura' 'VERSION 200' "$(grep '^VERSION' <<<"$SALIDA")"
REGISTRO=$(docker logs mwb-pasarela 2>&1)
no_contiene 'el registro de la pasarela no guarda la cadena de consulta' "$REGISTRO" 'SECRETO-EN-LA-URL'
TODO=$(for c in mwb-pasarela mwb-pasarela-retirada mwb-bulwark mwb-stalwart mwb-panel mwb-roundcube; do docker logs "$c" 2>&1; done
  docker exec mwb-roundcube sh -c 'cat /var/www/html/logs/* 2>/dev/null')
no_contiene 'ningún registro contiene la contraseña del buzón' "$TODO" "$CLAVE_ANA"
no_contiene 'ni la del buzón con el que se prueba el acceso por cliente' "$TODO" "$CLAVE_EVA"
no_contiene 'ni la del buzón con el que se prueba Roundcube' "$TODO" "$CLAVE_RITA"
no_contiene 'ni el secreto del webmail que comparten la pasarela y el panel' "$TODO" "$TOKEN_WEBMAIL"
no_contiene 'ningún registro contiene la contraseña de administración de Bulwark' "$TODO" "$CLAVE_ADMIN_BULWARK"

# ------------------------------------------------------------- Navegador --

seccion 'Navegador (Playwright)'
# Opcional: con Playwright y Chromium instalados (MWB_PLAYWRIGHT=ruta del
# módulo si no está en el repositorio). Al final, cambia la contraseña del
# buzón con pestañas abiertas: si el script no cerrase la sesión, los
# reintentos de Bulwark bloquearían la IP del navegador (umbral de prueba).
# MWB_PESTANA_SEGUNDOS (por defecto 20) es cuánto se mira, tras el cierre,
# que no llegue ningún 401 más. Con MWB_CAPTURAS=<carpeta>, guarda ahí
# capturas (Nubimio, Roundcube, el selector de cuentas, Configuración y el
# aviso de las notificaciones).
PLAYWRIGHT=${MWB_PLAYWRIGHT:-playwright}
if (cd "$RAIZ" && node -e "require.resolve(process.argv[1])" "$PLAYWRIGHT") >/dev/null 2>&1; then
  # Los nombres de prueba nunca deben ir por un proxy de salida.
  PROPIOS=webmail.cliente.test,webmail.otro.test,mail.mwb.test,correo.retirado.test,webmail.mwb.test
  (cd "$RAIZ" && no_proxy="${no_proxy:-}${no_proxy:+,}$PROPIOS" NO_PROXY="${NO_PROXY:-}${NO_PROXY:+,}$PROPIOS" \
    MWB_PLAYWRIGHT="$PLAYWRIGHT" MWB_PUERTO_TRAEFIK="$PUERTO_TRAEFIK" MWB_PUERTO_MOTOR="$PUERTO_MOTOR" \
    MWB_PUERTO_PANEL="$PUERTO_PANEL" \
    MWB_ADMIN_MOTOR="$CLAVE_MOTOR" MWB_BUZON=eva@cliente.test MWB_CLAVE="$CLAVE_EVA" MWB_CUENTA_ID="$CUENTA_EVA" \
    MWB_ASUNTO="$ASUNTO_EVA" MWB_PESTANA_SEGUNDOS="${MWB_PESTANA_SEGUNDOS:-0}" \
    MWB_BUZON_ROUNDCUBE=rita@cliente.test MWB_CLAVE_ROUNDCUBE="$CLAVE_RITA" MWB_ASUNTO_ROUNDCUBE="$ASUNTO_RITA" \
    MWB_CAPTURAS="${MWB_CAPTURAS:-}" \
    node "$AQUI/prueba-navegador.cjs") >"$TMP/navegador.log" 2>&1
  cat "$TMP/navegador.log"
  FALLOS=$((FALLOS + $(grep -c '^FALLO' "$TMP/navegador.log")))
else
  echo "omitido - no hay Playwright (MWB_PLAYWRIGHT=ruta del módulo para usar uno instalado aparte)"
fi

# ------------------------------------------------------------- Resumen --

seccion 'No verificado en este ensayo'
cat <<'EOF'
- Redactar y enviar, filtros, «Fuera de la oficina» y notificaciones push en
  el navegador (el acceso y la bandeja sí, con Playwright).
- Cloudflare real (aquí un contenedor con IP de su rango hace de nodo).
- El puente de Traefik de Skyway (aquí, el proveedor de ficheros de Traefik).
EOF

TERMINADA=1
echo
if [ "$FALLOS" -gt 0 ]; then
  echo "$FALLOS comprobaciones fallidas."
  exit 1
fi
echo 'Todas las comprobaciones han pasado.'
