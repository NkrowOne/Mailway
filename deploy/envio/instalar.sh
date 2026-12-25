#!/usr/bin/env bash
# ============================================================================
# Servidor de envío: una máquina pequeña que solo envía los correos personales
# a negocios, aparte del servidor donde están los clientes.
# ----------------------------------------------------------------------------
# Ubuntu 24.04 recién instalado, como root:
#   sudo bash deploy/envio/instalar.sh
#
# Se puede repetir: conserva la clave DKIM, la clave de envío y el estado.
# Queda SIN activar: no envía nada hasta «sudo envio activar».
#
# Variables opcionales: ENVIO_NOMBRE, ENVIO_REMITENTE, ENVIO_IP y
# ENVIO_SIN_PUERTO_25=1 (instalar aunque el proveedor aún no lo haya abierto).
# Diseño, seguridad y uso: deploy/envio/README.md
# ============================================================================
set -euo pipefail
umask 022

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG=/etc/envio/envio.json
LIB=/usr/local/lib/envio
SELECTOR=envio1

titulo() { printf '\n== %s ==\n' "$*"; }
fallo() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
trap 'printf "\nERROR: la instalación se ha detenido en la línea %s. Se puede repetir la misma orden.\n" "$LINENO" >&2' ERR

[ "$(id -u)" = 0 ] || fallo 'Ejecuta la orden con sudo.'
# shellcheck disable=SC1091
. /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = 24.04 ] || fallo "Hace falta Ubuntu 24.04 y este servidor tiene ${PRETTY_NAME:-otro sistema}."

# Al repetir la instalación mandan los valores guardados, salvo que se indiquen otros.
guardado() { [ -f "$CONFIG" ] && python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2],""))' "$CONFIG" "$1" || true; }
NOMBRE="${ENVIO_NOMBRE:-$(guardado nombre)}"; NOMBRE="${NOMBRE:-envio.nubimio.com}"
REMITENTE="${ENVIO_REMITENTE:-$(guardado remitente)}"; REMITENTE="${REMITENTE:-hola@web.nubimio.com}"
HOST_RE='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$'
[[ $NOMBRE =~ $HOST_RE ]] || fallo "El nombre «$NOMBRE» no es válido."
DOMINIO="${REMITENTE#*@}"
[[ ${REMITENTE%%@*} =~ ^[a-z0-9._-]+$ && $DOMINIO =~ $HOST_RE ]] || fallo "El remitente «$REMITENTE» no es válido."

# Solo en una máquina vacía: no se toca una web ni un correo que ya estén en marcha.
if [ ! -f "$CONFIG" ]; then
  OCUPADOS="$(ss -Hltn '( sport = :25 or sport = :80 or sport = :443 )' | awk '{print $4}' | tr '\n' ' ')"
  [ -z "$OCUPADOS" ] || fallo "Ya hay algo en marcha en los puertos de correo o web ($OCUPADOS). Este script es para un servidor vacío."
fi

titulo 'Paquetes'
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
APT=(apt-get -o DPkg::Lock::Timeout=300 -qq)
"${APT[@]}" update
"${APT[@]}" install -y --no-install-recommends ca-certificates curl python3 bind9-dnsutils iproute2 tzdata >/dev/null
echo '   Herramientas de comprobación instaladas.'

titulo 'Comprobaciones previas'
IP="$(python3 -I "$AQUI/envio.py" ip)"
echo "   IP pública: $IP"
IP_LOCAL="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)"
[ "$IP_LOCAL" = "$IP" ] || echo "   [aviso] La máquina sale con $IP pero tiene la dirección ${IP_LOCAL:-desconocida}: confirma que esa IP es fija y solo tuya."
if ! python3 -I "$AQUI/envio.py" inicio "$IP" "$NOMBRE"; then
  # Hay proveedores que abren el 25 semanas después. Activar lo sigue exigiendo.
  [ "${ENVIO_SIN_PUERTO_25:-}" = 1 ] || fallo 'Sin el puerto 25 este servidor no puede enviar correo. No se ha instalado nada más.'
  echo '   [aviso] Se instala con el puerto 25 cerrado: no se podrá activar hasta que se abra.'
fi

titulo 'Instalación'
# Postfix pregunta su configuración al instalarse; la buena se escribe después.
# Sin arrancar los servicios hasta tenerla: el Postfix de fábrica escucha en Internet.
printf 'postfix postfix/main_mailer_type select No configuration\n' | debconf-set-selections
if [ ! -e /usr/sbin/policy-rc.d ]; then
  printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d
  chmod 755 /usr/sbin/policy-rc.d
  trap 'rm -f /usr/sbin/policy-rc.d' EXIT
fi
"${APT[@]}" install -y --no-install-recommends postfix opendkim opendkim-tools nginx-light certbot ufw fail2ban python3-systemd unattended-upgrades logrotate >/dev/null
rm -f /usr/sbin/policy-rc.d
echo '   Programas instalados.'

id envio >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin envio
install -d -m 0755 /etc/envio "$LIB" /var/www/envio
install -d -m 0750 -o envio -g envio /var/lib/envio
install -d -m 0750 -o root -g adm /var/log/envio
install -d -m 0750 -o opendkim -g opendkim /etc/envio/dkim
install -m 0755 "$AQUI/envio.py" "$LIB/envio.py"
install -m 0755 "$AQUI/certificado.sh" "$LIB/certificado.sh"
ln -sfn "$LIB/envio.py" /usr/local/sbin/envio

if [ ! -s "/etc/envio/dkim/$SELECTOR.private" ]; then
  opendkim-genkey -b 2048 -h sha256 -d "$DOMINIO" -s "$SELECTOR" -D /etc/envio/dkim
fi
chown opendkim:opendkim /etc/envio/dkim/"$SELECTOR".*
chmod 0600 /etc/envio/dkim/"$SELECTOR".private

python3 -I - "$CONFIG" "$NOMBRE" "$REMITENTE" "$IP" "$SELECTOR" <<'PY'
import json, os, secrets, sys
ruta, nombre, remitente, ip, selector = sys.argv[1:]
c = json.load(open(ruta)) if os.path.exists(ruta) else {}
dominio = remitente.split('@')[1]
c.update(nombre=nombre, remitente=remitente, ip=ip, selector=selector)
c.setdefault('nombre_visible', 'Nubimio')
c.setdefault('permiso', 'https://skyway.nubimio.com/api/public/envio-comercial')
c.setdefault('secreto', secrets.token_hex(32))
# A los buzones propios se les puede escribir más de una vez, para probar.
c['dominios_de_prueba'] = sorted({dominio, dominio.split('.', 1)[1] if dominio.count('.') > 1 else dominio})
with os.fdopen(os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640), 'w') as f:
    json.dump(c, f, indent=2)
PY
chown root:envio "$CONFIG"
chmod 0640 "$CONFIG"

# --- OpenDKIM: firma lo que sale de esta máquina con el dominio del remitente.
cat >/etc/opendkim.conf <<CONF
Syslog yes
UMask 007
UserID opendkim
Mode s
Canonicalization relaxed/relaxed
SignatureAlgorithm rsa-sha256
OversignHeaders From
Domain $DOMINIO
Selector $SELECTOR
KeyFile /etc/envio/dkim/$SELECTOR.private
Socket inet:8891@127.0.0.1
PidFile /run/opendkim/opendkim.pid
CONF

# --- Postfix: solo envío. Escucha en 127.0.0.1 y no entrega nada en local.
[ -f /etc/postfix/master.cf ] || cp /usr/share/postfix/master.cf.dist /etc/postfix/master.cf
cat >/etc/postfix/main.cf <<CONF
compatibility_level = 3.8
myhostname = $NOMBRE
myorigin = $DOMINIO
mydestination =
local_recipient_maps =
local_transport = error:este servidor no recibe correo
alias_maps =
alias_database =
inet_interfaces = 127.0.0.1
# Solo IPv4: es la IP que tiene DNS inverso y SPF.
inet_protocols = ipv4
mynetworks = 127.0.0.1/32
relayhost =
smtpd_relay_restrictions = permit_mynetworks, reject
smtpd_recipient_limit = 1
disable_vrfy_command = yes
message_size_limit = 20971520
smtp_helo_name = $NOMBRE
smtp_tls_security_level = may
smtp_tls_CApath = /etc/ssl/certs
smtp_tls_loglevel = 1
# Sin la firma no sale nada: el mensaje espera a que OpenDKIM vuelva.
smtpd_milters = inet:127.0.0.1:8891
milter_default_action = tempfail
# De uno en uno. Lo que no se entrega en un día vuelve al remitente.
default_destination_concurrency_limit = 1
default_destination_rate_delay = 20s
maximal_queue_lifetime = 1d
bounce_queue_lifetime = 1d
delay_warning_time = 0h
notify_classes =
maillog_file = /var/log/envio/correo.log
CONF

cat >/etc/logrotate.d/envio <<'CONF'
/var/log/envio/correo.log {
  daily
  rotate 14
  missingok
  notifempty
  compress
  delaycompress
  postrotate
    postfix reload >/dev/null 2>&1 || true
  endscript
}
CONF

# --- La API, con su usuario y sin más permisos que su carpeta.
cat >/etc/systemd/system/envio.service <<CONF
[Unit]
Description=API del servidor de envío
After=network-online.target postfix.service
Wants=network-online.target

[Service]
User=envio
ExecStart=/usr/bin/python3 -I $LIB/envio.py servir
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_UNIX
RestrictSUIDSGID=yes
LockPersonality=yes
CapabilityBoundingSet=
ReadWritePaths=/var/lib/envio
MemoryMax=512M

[Install]
WantedBy=multi-user.target
CONF
cat >/etc/systemd/system/envio-vigilar.service <<CONF
[Unit]
Description=Vigilancia del servidor de envío

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I $LIB/envio.py vigilar
CONF
cat >/etc/systemd/system/envio-vigilar.timer <<'CONF'
[Unit]
Description=Vigilancia del servidor de envío cada cinco minutos

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
CONF

# --- Calentamiento: desactivado hasta «envio calentar activar».
cat >/etc/systemd/system/envio-calentar.service <<CONF
[Unit]
Description=Correos de calentamiento a direcciones conocidas
After=network-online.target postfix.service opendkim.service

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I $LIB/envio.py calentar hoy
CONF
cat >/etc/systemd/system/envio-calentar.timer <<'CONF'
[Unit]
Description=Calentamiento, tres tandas al día

[Timer]
OnCalendar=*-*-* 10,14,18:30 Europe/Madrid
RandomizedDelaySec=30min

[Install]
WantedBy=timers.target
CONF

# --- Web: por ahora solo el puerto 80, para el certificado. El 443 lo abre
# certificado.sh al activar, cuando el nombre ya apunta aquí.
rm -f /etc/nginx/sites-enabled/default
cat >/etc/nginx/conf.d/envio-comun.conf <<'CONF'
server_tokens off;
limit_req_zone $binary_remote_addr zone=envio:1m rate=30r/m;
# La herramienta entiende 429 como «no ha salido»; con 503 quedaría en duda.
limit_req_status 429;
CONF
cat >/etc/nginx/sites-enabled/envio-http <<CONF
server {
  listen 80 default_server;
  server_name $NOMBRE;
  location /.well-known/acme-challenge/ { root /var/www/envio; }
  location / { return 404; }
}
CONF
if [ -e "/etc/letsencrypt/live/$NOMBRE/fullchain.pem" ]; then
  "$LIB/certificado.sh" "$NOMBRE" --solo-web
else
  rm -f /etc/nginx/sites-enabled/envio-https
fi

# --- Actualizaciones de seguridad automáticas, con reinicio de madrugada.
cat >/etc/apt/apt.conf.d/52envio <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
CONF

titulo 'Cortafuegos'
# Antes de cerrar nada, el puerto por el que se administra la máquina.
# Con ssh.socket, «sshd -T» falla si nadie ha entrado aún y falta esta carpeta:
# sin ella se abriría el 22 en lugar del puerto real.
install -d -m 0755 /run/sshd
PUERTOS_SSH="$( { sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }'; ss -Hltnp 2>/dev/null | awk '/"sshd"/ { n = split($4, a, ":"); print a[n] }'; } | sort -un)"
PUERTOS_SSH="${PUERTOS_SSH:-22}"
for p in $PUERTOS_SSH; do ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw --force enable >/dev/null
echo "   Abiertos: SSH (${PUERTOS_SSH//$'\n'/, }), 80 y 443. El resto, cerrado."

titulo 'Arranque'
systemctl daemon-reload
# Si el calentamiento ya estaba en marcha, que tome el horario nuevo.
systemctl try-restart envio-calentar.timer
nginx -t -q
postfix check
for s in opendkim postfix nginx envio fail2ban; do
  systemctl enable -q "$s"
  systemctl restart "$s"
done
# Los de los paquetes no han arrancado al instalarse (policy-rc.d): sin ellos no
# se renueva el certificado, no se borran los registros ni llegan los parches.
systemctl enable -q --now envio-vigilar.timer certbot.timer logrotate.timer apt-daily.timer apt-daily-upgrade.timer unattended-upgrades
for _ in $(seq 20); do
  if curl -fsS --noproxy '*' --max-time 3 http://127.0.0.1:8025/salud >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS --noproxy '*' --max-time 3 http://127.0.0.1:8025/salud >/dev/null || fallo 'La API no arranca. Consulta: journalctl -u envio'
if grep -qv '^127.0.0.1:25$' <<<"$(ss -Hltn 'sport = :25' | awk '{print $4}')"; then fallo 'Postfix escucha en Internet y no debería. Consulta /etc/postfix/main.cf'; fi
echo '   Todo en marcha.'

titulo 'Instalación terminada'
envio dns
cat <<'FIN'
No se ha enviado ningún correo y todavía no se puede enviar.
Cuando el DNS esté puesto:

   sudo envio activar

FIN
