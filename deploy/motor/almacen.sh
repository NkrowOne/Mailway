#!/bin/sh
# ============================================================================
# Almacén de Stalwart 1.x: exportarlo y volver a crearlo sin lo ya eliminado
# ----------------------------------------------------------------------------
# No se ejecuta en el servidor: «deploy/copias.sh almacen» lo pasa a un
# contenedor con la imagen del motor, su usuario, sus dos volúmenes y sin red.
# Solo sh y las utilidades de esa imagen.
#
#   rehacer <sello>  (motor parado) crea el almacén en una carpeta nueva del
#                    volumen de datos, lo compara y cambia a él config.json
#   estado           «cambiado» si config.json ya apunta al nuevo y el anterior
#                    sigue ahí; «a-medias» si el cambio se cortó justo antes;
#                    «cerrado» si no hay nada pendiente
#   confirmar        elimina el almacén anterior
#   volver           vuelve al anterior y aparta el nuevo, sin eliminarlo: puede
#                    tener correo recibido después del cambio
#
# config.json dice dónde está el almacén y se sustituye con un solo cambio de
# nombre: un corte en cualquier momento deja en uso uno de los dos, entero. El
# anterior no se modifica hasta «confirmar».
#
# Antes de cambiar se arranca el motor, sin red, con otra copia del almacén: así
# se sabe que arranca sin que llegue a recibir correo en el nuevo.
# ============================================================================
set -eu

DATOS=/var/lib/stalwart
CONFIG=/etc/stalwart/config.json
ANTERIOR="$CONFIG.anterior"
TRABAJO="$DATOS/.rehacer"

fallo() {
  echo "$*" >&2
  exit 1
}

# Ruta del almacén de un config.json, sin la barra final. Solo RocksDB dentro
# del volumen de datos: con cualquier otro no se toca nada.
ruta_de() {
  grep -q '"@type" *: *"RocksDb"' "$1" || fallo "El motor no guarda sus datos en RocksDB."
  ruta=$(sed -n 's/.*"path" *: *"\([^"]*\)".*/\1/p' "$1")
  ruta=${ruta%/}
  case "$ruta" in
    "$DATOS" | "$DATOS"/almacen-[0-9]*) printf '%s' "$ruta" ;;
    *) fallo "La ruta del almacén no es la esperada." ;;
  esac
}

# En la raíz del volumen, solo los ficheros de RocksDB: ahí está también la
# carpeta del almacén en uso.
quitar() {
  if [ "$1" = "$DATOS" ]; then
    find "$DATOS" -maxdepth 1 -type f \( -name '*.sst' -o -name '*.blob' -o -name '*.log' -o -name '*.dbtmp' -o -name 'MANIFEST-*' \
      -o -name 'OPTIONS-*' -o -name 'LOG.old*' -o -name LOG -o -name LOCK -o -name CURRENT -o -name IDENTITY \) -delete
  else
    rm -rf "$1"
  fi
}

motor() {
  stalwart "$@" >"$TRABAJO/registro" 2>&1 || {
    tail -n 5 "$TRABAJO/registro" >&2
    fallo "El motor no ha completado «$3»."
  }
}

# Con su propia copia, que se tira: al arrancar, el motor escribe en ella.
probar_arranque() {
  sed "s#\(\"path\" *: *\"\)[^\"]*\"#\1$TRABAJO/prueba/\"#" "$CONFIG" >"$TRABAJO/prueba.json"
  mkdir "$TRABAJO/prueba"
  motor --config "$TRABAJO/prueba.json" --import "$TRABAJO/antes"
  stalwart --config "$TRABAJO/prueba.json" >"$TRABAJO/registro" 2>&1 &
  pid=$!
  espera=0
  until curl -fsS -o /dev/null http://127.0.0.1:8080/healthz/ready 2>/dev/null; do
    espera=$((espera + 1))
    if [ "$espera" -gt "${ESPERA_ARRANQUE:-120}" ] || ! kill -0 "$pid" 2>/dev/null; then
      tail -n 5 "$TRABAJO/registro" >&2
      fallo "El motor no arranca con el almacén rehecho."
    fi
    sleep 1
  done
  kill "$pid"
  wait "$pid" || true
  rm -rf "$TRABAJO/prueba"
}

# Lo que hay en un almacén, con tamaño y fecha: cambia en cuanto el motor lo abre
# para escribir. Sin las carpetas propias, que están en la misma raíz.
huella() { find "$1" -mindepth 1 -maxdepth 1 ! -name 'almacen-*' ! -name .rehacer -printf '%f %s %T@\n' | sort; }

rehacer() {
  # Con un cambio sin cerrar, el anterior se perdería de vista con lo eliminado dentro.
  [ ! -e "$ANTERIOR" ] || fallo "El cambio de almacén anterior sigue sin cerrar."
  [ -z "$(ls -d "$DATOS"/almacen-*.apartado 2>/dev/null)" ] || fallo "Hay un almacén apartado: hay que revisarlo y retirarlo antes."
  nuevo="$DATOS/almacen-$1"
  actual=$(ruta_de "$CONFIG")
  [ ! -e "$nuevo" ] || fallo "Ya existe $nuevo."
  # Restos de un intento cortado; nunca el almacén en uso.
  rm -rf "$TRABAJO"
  for resto in "$DATOS"/almacen-*; do
    if [ -d "$resto" ] && [ "$resto" != "$actual" ]; then rm -rf "$resto"; fi
  done
  usado=$(du -sk "$actual" | cut -f1)
  libre=$(df -Pk "$DATOS" | awk 'NR == 2 { print $4 }')
  [ "$libre" -ge $((usado * 3)) ] || fallo "Falta espacio: se necesitan $((usado * 3 / 1024)) MB libres y hay $((libre / 1024))."

  hecho=0
  trap 'rm -rf "$TRABAJO"; [ "$hecho" = 1 ] || rm -rf "$nuevo"' EXIT
  mkdir -p "$TRABAJO/antes" "$TRABAJO/despues" "$nuevo"
  sed "s#\(\"path\" *: *\"\)[^\"]*\"#\1$nuevo/\"#" "$CONFIG" >"$TRABAJO/config.json"
  [ "$(ruta_de "$TRABAJO/config.json")" = "$nuevo" ] || fallo "No se ha podido preparar config.json."
  motor --config "$CONFIG" --export "$TRABAJO/antes"
  antes=$(huella "$actual")
  [ -n "$antes" ] || fallo "No se ha podido leer el almacén en uso."
  [ -n "$(ls "$TRABAJO/antes")" ] || fallo "La exportación está vacía."
  probar_arranque
  motor --config "$TRABAJO/config.json" --import "$TRABAJO/antes"
  # Lo que cuenta es lo que se lee del almacén nuevo: se exporta y se compara.
  motor --config "$TRABAJO/config.json" --export "$TRABAJO/despues"
  diff -rq "$TRABAJO/antes" "$TRABAJO/despues" >/dev/null || fallo "El almacén nuevo no es igual que el anterior."

  # Si algo ha arrancado el motor mientras tanto, puede haber correo que no está en el nuevo.
  [ "$(huella "$actual")" = "$antes" ] || fallo "El motor ha usado su almacén mientras se rehacía: no se cambia."
  cp "$CONFIG" "$ANTERIOR"
  cp "$TRABAJO/config.json" "$CONFIG.nuevo"
  chmod 0640 "$CONFIG.nuevo"
  sync
  hecho=1
  mv "$CONFIG.nuevo" "$CONFIG"
  sync
}

estado() {
  if [ ! -f "$ANTERIOR" ]; then
    echo cerrado
    return 0
  fi
  actual=$(ruta_de "$CONFIG")
  viejo=$(ruta_de "$ANTERIOR")
  if [ "$viejo" = "$actual" ]; then echo a-medias; else echo cambiado; fi
}

confirmar() {
  [ -f "$ANTERIOR" ] || return 0
  actual=$(ruta_de "$CONFIG")
  viejo=$(ruta_de "$ANTERIOR")
  if [ "$viejo" != "$actual" ]; then quitar "$viejo"; fi
  rm -f "$ANTERIOR"
  sync
}

volver() {
  [ -f "$ANTERIOR" ] || return 0
  nuevo=$(ruta_de "$CONFIG")
  viejo=$(ruta_de "$ANTERIOR")
  mv "$ANTERIOR" "$CONFIG"
  sync
  if [ "$viejo" != "$nuevo" ]; then mv "$nuevo" "$nuevo.apartado"; fi
  sync
}

case "${1:-}" in
  rehacer) rehacer "$2" ;;
  estado) estado ;;
  confirmar) confirmar ;;
  volver) volver ;;
  *) fallo "Orden desconocida." ;;
esac
