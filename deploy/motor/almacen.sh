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
#   cambiado         0 si config.json ya apunta al nuevo y el anterior sigue ahí
#   confirmar        elimina el almacén anterior
#   volver           vuelve al almacén anterior y elimina el nuevo
#
# config.json dice dónde está el almacén y se sustituye con un solo cambio de
# nombre: un corte en cualquier momento deja en uso uno de los dos, entero. El
# anterior no se modifica hasta «confirmar».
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

rehacer() {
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
  [ -n "$(ls "$TRABAJO/antes")" ] || fallo "La exportación está vacía."
  motor --config "$TRABAJO/config.json" --import "$TRABAJO/antes"
  # Lo que cuenta es lo que se lee del almacén nuevo: se exporta y se compara.
  motor --config "$TRABAJO/config.json" --export "$TRABAJO/despues"
  diff -rq "$TRABAJO/antes" "$TRABAJO/despues" >/dev/null || fallo "El almacén nuevo no es igual que el anterior."

  cp "$CONFIG" "$ANTERIOR"
  cp "$TRABAJO/config.json" "$CONFIG.nuevo"
  chmod 0640 "$CONFIG.nuevo"
  sync
  hecho=1
  mv "$CONFIG.nuevo" "$CONFIG"
  sync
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
  if [ "$viejo" != "$nuevo" ]; then quitar "$nuevo"; fi
}

case "${1:-}" in
  rehacer) rehacer "$2" ;;
  cambiado) [ -f "$ANTERIOR" ] && [ "$(ruta_de "$ANTERIOR")" != "$(ruta_de "$CONFIG")" ] ;;
  confirmar) confirmar ;;
  volver) volver ;;
  *) fallo "Orden desconocida." ;;
esac
