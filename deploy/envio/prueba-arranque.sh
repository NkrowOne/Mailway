#!/usr/bin/env bash
# ============================================================================
# Prueba de arranque.yaml: cloud-init de verdad en un Ubuntu 24.04 limpio, con
# el puerto 25 cerrado, y entrada por SSH desde otra máquina.
#   sudo bash deploy/envio/prueba-arranque.sh   # unos minutos; necesita Docker
# ============================================================================
set -euo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRABAJO="$(mktemp -d)"
RED=envio-arranque
S=envio-arranque-servidor
C=envio-arranque-cliente
IMAGEN=envio-arranque:24.04
limpiar() {
  local c=$?
  [ "$c" = 0 ] || docker exec "$S" tail -40 /var/log/cloud-init-output.log 2>&1 || true
  docker rm -f "$S" "$C" >/dev/null 2>&1 || true
  docker network rm "$RED" >/dev/null 2>&1 || true
  rm -rf "$TRABAJO"
  exit "$c"
}
docker rm -f "$S" "$C" >/dev/null 2>&1 || true
docker network rm "$RED" >/dev/null 2>&1 || true
trap limpiar EXIT
ok() { echo "  ok  $*"; }
mal() { echo "  MAL $*" >&2; exit 1; }

docker build -q -t "$IMAGEN" - >/dev/null <<'DOCKER'
FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv iproute2 cloud-init openssh-server git >/dev/null && rm -f /etc/ssh/ssh_host_*
RUN printf 'datasource_list: [NoCloud]\n' >/etc/cloud/cloud.cfg.d/99-prueba.cfg && systemctl enable ssh.socket
CMD ["/sbin/init"]
DOCKER

# El repositorio de la prueba es esta carpeta, con su commit.
mkdir -p "$TRABAJO/repo/deploy" "$TRABAJO/semilla"
cp -R "$AQUI" "$TRABAJO/repo/deploy/envio"
git -C "$TRABAJO/repo" init -q -b main
git -C "$TRABAJO/repo" add -A
git -C "$TRABAJO/repo" -c user.name=prueba -c user.email=prueba@localhost commit -qm prueba
ssh-keygen -q -t ed25519 -N '' -f "$TRABAJO/clave"
sed -e "s|@CLAVE_PUBLICA@|$(cat "$TRABAJO/clave.pub")|" -e "s|@COMMIT@|$(git -C "$TRABAJO/repo" rev-parse HEAD)|" \
  -e 's|https://github.com/NkrowOne/Mailway|/repo|' \
  -e 's|ENVIO_SIN_PUERTO_25=1|ENVIO_SIN_PUERTO_25=1 ENVIO_IP=192.0.2.10 ENVIO_DESTINOS_25=nadie.invalid|' \
  "$AQUI/arranque.yaml" >"$TRABAJO/semilla/user-data"
printf 'instance-id: prueba\nlocal-hostname: vps\n' >"$TRABAJO/semilla/meta-data"
docker run --rm -v "$TRABAJO/semilla:/s:ro" "$IMAGEN" cloud-init schema -c /s/user-data >/dev/null || mal 'arranque.yaml no es válido'
ok 'arranque.yaml cumple el esquema de cloud-init'

docker network create "$RED" >/dev/null
docker run -d --name "$S" --hostname vps --network "$RED" --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp \
  -v "$TRABAJO/semilla:/var/lib/cloud/seed/nocloud:ro" -v "$TRABAJO/repo:/repo:ro" "$IMAGEN" >/dev/null
sleep 3
docker exec "$S" git config --system --add safe.directory '*'
docker exec "$S" cloud-init status --wait >/dev/null 2>&1 || true
docker exec "$S" grep -q 'Instalación terminada' /var/log/cloud-init-output.log || mal 'la instalación no ha terminado'
ok 'instala con el puerto 25 cerrado'

docker run -d --name "$C" --network "$RED" -v "$TRABAJO/clave:/clave:ro" "$IMAGEN" sleep infinity >/dev/null
SSH=(docker exec "$C" ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -o ConnectTimeout=5 -i /clave)
[ "$("${SSH[@]}" -p 49222 "root@$S" id -un 2>/dev/null)" = root ] || mal 'no se entra por el 49222 con la clave'
ok 'se entra por el 49222 con la clave'
if "${SSH[@]}" -p 22 "root@$S" true 2>/dev/null; then mal 'el 22 sigue abierto'; fi
ok 'el 22 está cerrado'
M=$(docker exec "$C" ssh -o StrictHostKeyChecking=no -o BatchMode=yes -o PubkeyAuthentication=no -p 49222 "root@$S" true 2>&1 || true)
grep -q 'Permission denied (publickey)' <<<"$M" || mal "admite algo que no es la clave: $M"
ok 'sin la clave no se entra, tampoco con contraseña'
docker exec "$S" sh -c 'ufw status | grep -q "^49222/tcp" && ! ufw status | grep -q "^22/tcp"' || mal "cortafuegos: $(docker exec "$S" ufw status 2>&1)"
docker exec "$S" fail2ban-client get sshd actions >/dev/null || mal 'fail2ban no vigila el SSH'
docker exec "$S" envio activar >/dev/null 2>&1 && mal 'activa sin el puerto 25'
ok 'cortafuegos y fail2ban en el 49222; sin el 25 no se activa'
