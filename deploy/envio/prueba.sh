#!/usr/bin/env bash
# ============================================================================
# Prueba de deploy/envio con un Ubuntu 24.04 limpio (systemd de verdad), un DNS
# propio, un servidor de correo de mentira y una autoridad de certificados de
# laboratorio (Pebble). Ningún correo sale de la red de la prueba.
#   sudo bash deploy/envio/prueba.sh        # unos minutos; necesita Docker
#   CONSERVAR=1 …                           # deja los contenedores para mirar
# ============================================================================
set -euo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRABAJO="$(mktemp -d)"
RED=envio-prueba
S=envio-prueba-servidor
D=envio-prueba-dns
M=envio-prueba-sumidero
P=envio-prueba-acme
IP=172.30.9.10
IMAGEN=envio-prueba:24.04
PEBBLE=ghcr.io/letsencrypt/pebble:2.8.0
BIEN=0

limpiar() {
  local c=$?
  if [ "$c" != 0 ]; then
    echo "--- FALLO: registros del servidor"
    docker exec "$S" sh -c 'journalctl -u envio -u envio-vigilar -u postfix -u opendkim -n 40 --no-pager; tail -30 /var/log/envio/correo.log' 2>&1 || true
  fi
  if [ -z "${CONSERVAR:-}" ]; then
    docker rm -f "$S" "$D" "$M" "$P" >/dev/null 2>&1 || true
    docker network rm "$RED" >/dev/null 2>&1 || true
    rm -rf "$TRABAJO"
  fi
  exit "$c"
}
docker rm -f "$S" "$D" "$M" "$P" >/dev/null 2>&1 || true
docker network rm "$RED" >/dev/null 2>&1 || true
trap limpiar EXIT

ok() { BIEN=$((BIEN + 1)); echo "  ok  $*"; }
mal() { echo "  MAL $*" >&2; exit 1; }
en() { docker exec -e ENVIO_DESTINOS_25=mx.negocio.test -e ENVIO_ACME_SERVIDOR=https://pebble:14000/dir -e REQUESTS_CA_BUNDLE=/etc/pebble.pem -e ENVIO_IP="$IP" -e ENVIO_REPETIR=1 "$S" "$@"; }
contiene() { grep -qF -- "$2" <<<"$1" || mal "$3 (no aparece «$2»): $1"; }

echo '== Red de la prueba =='
docker build -q -t "$IMAGEN" - >/dev/null <<'DOCKER'
FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv iproute2 python3 dnsmasq-base openssh-server >/dev/null
CMD ["/sbin/init"]
DOCKER
# El sumidero, además, comprueba firmas DKIM con un programa que no es el que firma.
docker build -q -t "$IMAGEN-sumidero" - >/dev/null <<DOCKER
FROM $IMAGEN
RUN DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3-dkim python3-dnspython >/dev/null
DOCKER
docker network create --subnet 172.30.9.0/24 "$RED" >/dev/null

ESTRICTO=
# Primero sin DNS inverso ni registros, como un servidor recién contratado.
dns() {
  {
    echo 'no-resolv'
    echo 'server=127.0.0.11'
    echo 'local=/negocio.test/'
    echo 'local=/zen.spamhaus.org/'
    echo 'local=/nubimio.com/'
    echo 'local=/30.172.in-addr.arpa/'
    echo 'address=/mx.negocio.test/172.30.9.30'
    echo 'mx-host=negocio.test,mx.negocio.test'
    echo 'mx-host=web.nubimio.com,mx.negocio.test'
    echo 'mx-host=nubimio.com,mx.negocio.test'
    echo 'txt-record=web.nubimio.com,"v=spf1 a:mail.nkrow.com ~all"'
    echo 'txt-record=_dmarc.web.nubimio.com,"v=DMARC1; p=none"'
    echo 'address=/2.0.0.127.zen.spamhaus.org/127.0.0.2'
    echo "txt-record=_dmarc.nubimio.com,\"v=DMARC1; p=none; fo=1$ESTRICTO\""
    cat
  } >"$TRABAJO/dnsmasq.conf"
  docker rm -f "$D" >/dev/null 2>&1 || true
  docker run -d --name "$D" --network "$RED" --ip 172.30.9.53 -v "$TRABAJO/dnsmasq.conf:/c.conf:ro" "$IMAGEN" dnsmasq -k -u root -C /c.conf >/dev/null
  sleep 1
}
dns </dev/null

# Acepta, rechaza por reputación, devuelve o retrasa según la dirección. Guarda lo que recibe.
mkdir "$TRABAJO/correos"
cat >"$TRABAJO/sumidero.py" <<'PY'
import itertools, socketserver
N = itertools.count(1)
class H(socketserver.StreamRequestHandler):
    def di(self, t): self.wfile.write(t.encode() + b'\r\n')
    def handle(self):
        self.di('220 mx.negocio.test ESMTP'); sobre = []
        while (l := self.rfile.readline()):
            o = l.decode().strip(); a = o.upper()
            if a.startswith(('EHLO', 'HELO')): sobre = [o]; self.di('250 mx.negocio.test')
            elif a.startswith('RCPT'):
                r = ('550 5.7.1 Message blocked: spam reputation' if 'reputacion' in o else
                     '550 5.1.1 No such user' if 'noexiste' in o else
                     '451 4.7.0 Temporarily deferred' if 'lento' in o else '250 ok')
                sobre.append(o); self.di(r)
            elif a == 'DATA':
                self.di('354 ok'); d = b''
                while (x := self.rfile.readline()) != b'.\r\n': d += x[1:] if x.startswith(b'..') else x
                n = next(N)
                open(f'/correos/{n}.eml', 'wb').write(d); open(f'/correos/{n}.sobre', 'w').write('\n'.join(sobre))
                self.di('250 ok')
            elif a == 'QUIT': self.di('221 adios'); return
            else: sobre += [o] if a.startswith('MAIL') else []; self.di('250 ok')
class T(socketserver.ThreadingTCPServer): allow_reuse_address = daemon_threads = True
T(('', 25), H).serve_forever()
PY
docker run -d --name "$M" --network "$RED" --ip 172.30.9.30 -v "$TRABAJO/sumidero.py:/s.py:ro" --dns 172.30.9.53 -v "$TRABAJO/correos:/correos" "$IMAGEN-sumidero" python3 /s.py >/dev/null
echo '{"pebble":{"listenAddress":"0.0.0.0:14000","managementListenAddress":"0.0.0.0:15000","certificate":"test/certs/localhost/cert.pem","privateKey":"test/certs/localhost/key.pem","httpPort":80,"tlsPort":443}}' >"$TRABAJO/pebble.json"
docker run -d --name "$P" --network "$RED" --network-alias pebble -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -v "$TRABAJO/pebble.json:/p.json:ro" "$PEBBLE" -config /p.json -dnsserver 172.30.9.53:53 >/dev/null
docker cp "$P:/test/certs/pebble.minica.pem" "$TRABAJO/pebble.pem" >/dev/null
docker run -d --name "$S" --hostname vps --network "$RED" --ip "$IP" --dns 172.30.9.53 --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp \
  -v "$AQUI:/envio:ro" -v "$TRABAJO/pebble.pem:/etc/pebble.pem:ro" "$IMAGEN" >/dev/null
sleep 5
docker exec "$M" sh -c 'echo nameserver 172.30.9.53 >/etc/resolv.conf'
# Sin el DNS de Docker, que contesta por su cuenta al nombre inverso.
docker exec "$S" sh -c 'echo nameserver 172.30.9.53 >/etc/resolv.conf'

echo '== Instalación =='
if S25=$(docker exec -e ENVIO_DESTINOS_25=nadie.negocio.test -e ENVIO_IP="$IP" "$S" bash /envio/instalar.sh 2>&1); then mal 'instala con el puerto 25 cerrado'; fi
contiene "$S25" 'Sin el puerto 25' 'no explica que el 25 está cerrado'
docker exec "$S" test ! -e /usr/sbin/postfix || mal 'ha instalado Postfix con el 25 cerrado'
ok 'puerto 25 cerrado: se detiene y no instala nada'
X=$(en bash /envio/instalar.sh 2>&1) || mal "instalación: $X"
contiene "$X" '[aviso] DNS inverso' 'no avisa del DNS inverso'
contiene "$X" 'v=DMARC1; p=none; fo=1; adkim=s; aspf=s' 'DMARC propuesto'
contiene "$X" 'v=spf1 a:mail.nkrow.com ip4:172.30.9.10 ~all' 'SPF propuesto'
ok 'instalación limpia, con aviso del DNS inverso'
CLAVE_DKIM=$(en sha256sum /etc/envio/dkim/envio1.private)
en bash /envio/instalar.sh >/dev/null 2>&1 || mal 'segunda instalación'
[ "$(en sha256sum /etc/envio/dkim/envio1.private)" = "$CLAVE_DKIM" ] || mal 'repetir la instalación cambia la clave DKIM'
ok 'se puede repetir y conserva la clave DKIM'
for t in envio-vigilar certbot logrotate apt-daily-upgrade; do en systemctl is-active -q "$t.timer" || mal "parado: $t.timer"; done
ok 'en marcha la vigilancia, la renovación del certificado, el borrado de registros y los parches'
# Sin los 20 segundos entre correo y correo, que solo alargan la prueba.
[ "$(en postconf -h default_destination_rate_delay)" = 20s ] || mal 'falta la espera entre correos'
en sh -c 'postconf -e default_destination_rate_delay=0s && postfix reload' >/dev/null 2>&1
# La prueba pide en un minuto lo que la herramienta en semanas.
en sh -c "sed -i 's#30r/m#900r/m#' /etc/nginx/conf.d/envio-comun.conf && systemctl restart nginx"
en mkdir -p /etc/systemd/system/envio-vigilar.service.d
en sh -c 'printf "[Service]\nEnvironment=ENVIO_DESTINOS_25=mx.negocio.test ENVIO_REPETIR=1\n" >/etc/systemd/system/envio-vigilar.service.d/prueba.conf; systemctl daemon-reload; systemctl stop envio-vigilar.timer'
[ "$(en ss -Hltn 'sport = :25' | awk '{print $4}')" = 127.0.0.1:25 ] || mal 'Postfix escucha fuera'
if docker exec "$M" python3 -c "import socket; socket.create_connection(('$IP', 25), 3)" 2>/dev/null; then mal 'el 25 se alcanza desde fuera'; fi
docker exec "$M" python3 -c "import socket; socket.create_connection(('$IP', 22), 3)" || mal 'SSH ha quedado cerrado'
contiene "$(en ufw status)" 'Status: active' 'cortafuegos apagado'
ok 'el 25 no se alcanza desde fuera, SSH sigue abierto y el cortafuegos funciona'

echo '== Activación =='
if A=$(en envio activar 2>&1); then mal 'activa sin DNS'; fi
contiene "$A" 'Falta: DNS inverso, Nombre del servidor, SPF, DKIM, DMARC de nubimio.com' 'motivos'
ok 'sin DNS no se activa y dice qué falta'
DKIM=$(en sh -c "grep -o '\"[^\"]*\"' /etc/envio/dkim/envio1.txt | paste -sd,")
registros() {
  echo "address=/envio.nubimio.com/$IP"
  echo "ptr-record=10.9.30.172.in-addr.arpa,envio.nubimio.com"
  echo "txt-record=envio1._domainkey.web.nubimio.com,$DKIM"
}
publicar() {
  registros | dns
  sed -i 's/a:mail.nkrow.com ~all/a:mail.nkrow.com ip4:172.30.9.10 ~all/' "$TRABAJO/dnsmasq.conf"
  docker restart -t 1 "$D" >/dev/null; sleep 1
}
publicar
if A=$(en envio activar 2>&1); then mal 'activa con el DMARC de nubimio.com relajado'; fi
contiene "$A" 'Falta: DMARC de nubimio.com.' 'DMARC relajado'
ok 'con el DMARC de nubimio.com relajado no se activa'
ESTRICTO='; adkim=s; aspf=s'
publicar
A=$(en envio activar 2>&1) || mal "activar: $A"
CLAVE=$(sed -n 's/.*MAILWAY_API_KEY=//p' <<<"$A")
[ -n "$CLAVE" ] || mal 'no muestra la clave'
ok 'con el DNS puesto, obtiene el certificado y se activa'
if en grep -rqF "$CLAVE" /etc/envio /var/lib/envio /var/log; then mal 'la clave está guardada en claro'; fi
ok 'la clave de envío no queda guardada'

# Lo que podría dejar quien tomara el servicio: la base, como enlace a un sitio de root.
en sh -c 'cp -p /var/lib/envio/estado.db /var/lib/envio/buena && ln -sf /etc/plantado /var/lib/envio/estado.db && chown -h envio:envio /var/lib/envio/estado.db'
en envio estado >/dev/null 2>&1 || true
en systemctl start envio-vigilar.service 2>/dev/null || true
en test ! -e /etc/plantado || mal 'root escribe donde le dice un enlace del servicio'
en sh -c 'ln -sf /etc/envio/dkim/envio1.private /var/lib/envio/estado.db'
en envio estado >/dev/null 2>&1 || true
[ "$(en sha256sum /etc/envio/dkim/envio1.private)" = "$CLAVE_DKIM" ] || mal 'un enlace cambia un fichero de otro usuario'
[ "$(en stat -c %U /etc/envio/dkim/envio1.private)" = opendkim ] || mal 'un enlace cambia el dueño de un fichero'
en mv /var/lib/envio/buena /var/lib/envio/estado.db
[ "$(en stat -c %U /var/lib/envio/estado.db)" = envio ] || mal 'la base no es del servicio'
en systemctl reset-failed envio-vigilar.service 2>/dev/null || true
en systemctl start envio-vigilar.service || mal 'la vigilancia no funciona'
ok 'un enlace en la carpeta del servicio no llega a ningún fichero de root'

echo '== Envío =='
# Llama como la herramienta de Nubimio, por HTTPS desde otra máquina.
cat >"$TRABAJO/pedir.py" <<'PY'
import base64, json, ssl, sys, urllib.request, urllib.error
clave, para, idem, extra = sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
png = base64.b64encode(b'\x89PNG\r\n\x1a\n' + b'0' * 50).decode()
c = {'to': para, 'subject': 'Una web para vosotros: ñandú, el menú de 14\u00a0€', 'html': '<p>Hola, señor <img src="cid:logo-marca@correo"></p>', 'text': 'Hola, señor', 'fromName': 'Eduardo Rubio / Nubimio', 'from': 'hola@web.nubimio.com',
     'replyTo': 'respuestas@web.nubimio.com', 'headers': {'List-Unsubscribe': '<mailto:respuestas@web.nubimio.com?subject=baja>'},
     # Las cuatro imágenes de herramientas/maquetas/correo.ts (Nubimio), con sus identificadores.
     'attachments': [{'filename': n + '.png', 'contentType': 'image/png', 'content': png, 'contentId': i} for n, i in
                     (('logo', 'logo-marca@correo'), ('tipo', 'tipo-correo@correo'), ('fondo', 'fondo-cabecera@correo'), ('logo-pie', 'logo-pie@correo'))]}
c.update(extra); c = {k: v for k, v in c.items() if v is not None}
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE  # autoridad de laboratorio
r = urllib.request.Request('https://envio.nubimio.com/v1/send', json.dumps(c).encode(), {'Authorization': 'Bearer ' + clave, 'Content-Type': 'application/json', 'Idempotency-Key': idem})
try: x = urllib.request.urlopen(r, context=ctx); print(x.status, x.read().decode(), x.headers.get('Idempotent-Replayed', ''))
except urllib.error.HTTPError as e: print(e.code, e.read().decode())
PY
docker cp "$TRABAJO/pedir.py" "$M:/pedir.py" >/dev/null
docker exec "$M" sh -c "echo '$IP envio.nubimio.com' >>/etc/hosts"
pedir() { docker exec "$M" python3 /pedir.py "$@"; }
espera() { for _ in $(seq 40); do if "$@" >/dev/null 2>&1; then return 0; fi; sleep 1; done; return 1; }
# Skyway de mentira: el estado del envío a negocios es el fichero /tmp/estado.
docker exec -d "$M" python3 -c '
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        c, t = open("/tmp/estado").read().split(" ", 1)
        self.send_response(int(c)); self.send_header("Location", "/otra"); self.end_headers(); self.wfile.write(t.encode())
http.server.HTTPServer(("", 8088), H).serve_forever()'
skyway() { docker exec "$M" sh -c "echo '$1' >/tmp/estado"; }
contiene "$(pedir "$CLAVE" uno@negocio.test idem-0)" 'commercial_stopped' 'Skyway sin la ruta'
contiene "$(pedir "$CLAVE" hola@nubimio.com propia-1 2>&1)" '"sent"' 'dirección propia'
en sed -i 's#"permiso": "[^"]*"#"permiso": "http://172.30.9.30:8088/"#' /etc/envio/envio.json
for malo in '200 {"estado":"detenido"}' '302 {"estado":"en_marcha"}' '500 {"estado":"en_marcha"}' '200 en_marcha' '200 []'; do
  skyway "$malo"; contiene "$(pedir "$CLAVE" uno@negocio.test idem-0)" 'commercial_stopped' "Skyway: $malo"
done
ok 'si Skyway dice «detenido», falla o no responde, no sale nada a un negocio'
skyway '200 {"estado":"en_marcha"}'
R=$(pedir "$CLAVE" uno@negocio.test idem-1); contiene "$R" '"status": "sent"' 'envío'
espera test -s "$TRABAJO/correos/2.eml" || mal 'el correo no ha llegado'
C=$(cat "$TRABAJO/correos/2.eml")
contiene "$C" 'From: Eduardo Rubio / Nubimio <hola@web.nubimio.com>' 'remitente'
contiene "$C" 'List-Unsubscribe: <mailto:respuestas@web.nubimio.com?subject=baja>' 'baja'
contiene "$C" 'X-Envio-Ref: idem-1' 'referencia para las quejas'
for i in logo-marca tipo-correo fondo-cabecera logo-pie; do contiene "$C" "Content-ID: <$i@correo>" 'imagen'; done
contiene "$C" 'Reply-To: respuestas@web.nubimio.com' 'respuestas'
contiene "$(cat "$TRABAJO/correos/2.sobre")" 'EHLO envio.nubimio.com' 'nombre con el que se presenta'
docker exec "$M" python3 -c 'import dkim, sys; sys.exit(not dkim.verify(open("/correos/2.eml", "rb").read()))' || mal 'la firma DKIM no es válida'
ok 'llega por HTTPS y sale con remitente, baja, imagen y firma DKIM válida'
contiene "$(pedir "$CLAVE" uno@negocio.test idem-1)" 'true' 'repetición'
contiene "$(pedir "$CLAVE" UNO@negocio.test idem-2)" 'already_contacted' 'segundo correo'
ok 'un solo correo por negocio, también con otra clave de repetición'
contiene "$(pedir mw_aaaaaaaa_0123456789012345678901234 dos@negocio.test i)" '401' 'clave falsa'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"headers":{}}')" 'List-Unsubscribe' 'sin baja'
# La comprobación de herramientas/maquetas: solo destinatario, asunto y un remitente imposible.
contiene "$(pedir "$CLAVE" hola@nubimio.com i '{"from":"comprobacion@nubimio.invalid","html":null,"text":null,"headers":null,"attachments":null,"replyTo":null,"fromName":null}')" 'sender_mismatch' 'remitente ajeno'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"to":["a@negocio.test","b@negocio.test"]}')" '400' 'dos destinatarios'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"replyTo":"otro@negocio.test"}')" '400' 'respuestas a otro buzón'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"bcc":["b@negocio.test"]}')" '400' 'copia oculta'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"subject":"a\nBcc: b@negocio.test"}')" '400' 'salto de línea en el asunto'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"headers":{"List-Unsubscribe":"<x>\r\nBcc: b@negocio.test"}}')" '400' 'salto de línea en una cabecera'
contiene "$(pedir "$CLAVE" dos@negocio.test i '{"attachments":[{"filename":"a.exe","contentType":"application/x","content":"QQ==","contentId":"a"}]}')" '400' 'adjunto'
[ "$(find "$TRABAJO/correos" -name '*.eml' | wc -l)" = 2 ] || mal 'ha salido un correo que no debía'
ok 'rechaza otra clave, copias, saltos de línea, adjuntos ajenos y correos sin baja'
en sh -c '! grep -aq "negocio.test" /var/lib/envio/estado.db' || mal 'la base guarda direcciones'
ok 'la base local no guarda direcciones'

echo '== Límites y paradas =='
for n in 2 3 4; do contiene "$(pedir "$CLAVE" "n$n@negocio.test" "n$n")" '"sent"' "envío $n"; done
contiene "$(pedir "$CLAVE" n6@negocio.test n6)" 'esta semana: 5' 'primer escalón'
ok 'la primera semana, cinco como máximo'
# Tres semanas con envíos ya hechas: se amplía el margen sin esperar de verdad.
docker exec -i "$S" python3 -I - <<'PY'
import sqlite3, time
db = sqlite3.connect('/var/lib/envio/estado.db')
db.execute('UPDATE envios SET creado = creado - 7 * 86400')
for i in (2, 3):
    db.execute("INSERT INTO envios SELECT ?, ?, ?, ?, contenido, estado, message_id, 0 FROM envios LIMIT 1", (f'x{i}', int(time.time()) - 7 * 86400 * i, f'd{i}', f'c{i}'))
db.commit()
PY
contiene "$(en envio estado)" 'Esta semana: 0 de 20' 'cuarto escalón con el máximo fijado'
ok 'los escalones suben con las semanas de envío y respetan el máximo'
contiene "$(pedir "$CLAVE" lento@negocio.test l1)" '"sent"' 'lento'
espera en sh -c "grep -q 'status=deferred' /var/log/envio/correo.log" || mal 'no consta el retraso'
en systemctl start envio-vigilar.service
contiene "$(pedir "$CLAVE" n7@negocio.test n7)" '429' 'frenado'
ok 'un proveedor retrasa un correo: no sale ninguno más ese día'
en python3 -I -c "import sqlite3; db = sqlite3.connect('/var/lib/envio/estado.db'); db.execute(\"DELETE FROM ajustes WHERE clave IN ('frenado_hasta', 'mitad_hasta')\"); db.commit()"
contiene "$(pedir "$CLAVE" reputacion@negocio.test r1)" '"sent"' 'reputación'
espera en sh -c "grep -q 'status=bounced' /var/log/envio/correo.log" || mal 'no consta el rechazo'
en systemctl start envio-vigilar.service
contiene "$(pedir "$CLAVE" n8@negocio.test n8)" 'en pausa' 'pausa'
ok 'un rechazo por reputación detiene el envío'
espera sh -c "grep -l 'message/delivery-status' '$TRABAJO'/correos/*.eml" || mal 'el aviso de devolución no llega'
DSN=$(grep -l 'message/delivery-status' "$TRABAJO"/correos/*.eml | head -1)
contiene "$(cat "${DSN%.eml}.sobre")" 'RCPT TO:<hola@web.nubimio.com>' 'destino de la devolución'
ok 'la devolución llega al buzón hola@web.nubimio.com'
en envio activar >/dev/null || mal 'reanudar'
contiene "$(pedir "$CLAVE" n8@negocio.test n8)" '"sent"' 'tras reanudar'
en sh -c 'logrotate -f /etc/logrotate.d/envio'
en systemctl start envio-vigilar.service
contiene "$(pedir "$CLAVE" n9@negocio.test n9)" '"sent"' 'tras rotar el registro'
espera en sh -c "grep -q 'n9@negocio.test.*status=sent' /var/log/envio/correo.log" || mal 'el registro no sigue tras rotar'
ok 'se reanuda y el registro rota sin perder nada'
# Calentamiento: solo a la lista, una vez al día, y se para con un rechazo.
enviados() { find "$TRABAJO/correos" -name '*.eml' | wc -l; }
calienta() { en env ENVIO_PAUSA=2 ENVIO_FECHA="$1" envio calentar hoy 2>&1; }
contiene "$(en envio calentar activar amigo1@negocio.test amigo2@negocio.test amigo3@negocio.test)" 'En marcha' 'activar el calentamiento'
en systemctl is-active -q envio-calentar.timer || mal 'sin temporizador'
en systemctl stop envio-calentar.timer
N=$(enviados)
contiene "$(calienta 2026-12-26)" 'Enviado 3 de 3' 'primera tanda'
contiene "$(calienta 2026-12-26)" 'Enviado 3 de 3' 'segunda tanda'
contiene "$(calienta 2026-12-26)" 'Ahora no sale nada' 'tercera tanda en un día de dos'
contiene "$(calienta 2026-12-25)" 'Ahora no sale nada' 'fuera del plan'
[ "$(enviados)" = $((N + 6)) ] || mal 'no salen dos por dirección'
[ "$(cat "$TRABAJO/correos"/*.sobre | grep -c 'amigo1@')" = 2 ] || mal 'una dirección no recibe dos'
grep -q '10,14,18:30' <(en systemctl cat envio-calentar.timer) || mal 'sin las tres tandas'
C=$(cat "$TRABAJO/correos/$((N + 1)).eml"); contiene "$C" 'DKIM-Signature' 'sin firma'
contiene "$C" 'From: Eduardo de Nubimio <hola@web.nubimio.com>' 'remitente del calentamiento'
ok 'el calentamiento sale firmado, dos o tres veces al día a cada dirección y solo en sus fechas'
en envio calentar activar noexiste@negocio.test >/dev/null
en systemctl stop envio-calentar.timer
contiene "$(calienta 2026-12-27)" 'Calentamiento parado: un proveedor ha rechazado' 'rechazo'
contiene "$(en envio calentar estado)" 'rechazado' 'estado parado'
if en systemctl is-active -q envio-calentar.timer; then mal 'sigue programado'; fi
ok 'un rechazo para el calentamiento'
en envio calentar activar amigo1@negocio.test >/dev/null
en envio calentar añadir amigo2@negocio.test >/dev/null
contiene "$(en envio calentar estado)" 'amigo1@negocio.test, amigo2@negocio.test' 'añadir'
contiene "$(en envio calentar parar)" 'parado a mano' 'parar'
contiene "$(calienta 2026-12-28)" 'No sale nada' 'parado'
ok 'se añade una dirección y se para con una orden'
# Con la tanda en marcha (tres correos), un «parar», un «quitar» o una pausa la cortan.
tanda() {  # fecha y orden que se da después del primer correo
  en envio calentar activar amigo1@negocio.test amigo2@negocio.test amigo3@negocio.test >/dev/null
  en systemctl stop envio-calentar.timer
  ANTES=$(enviados)
  docker exec -d -e ENVIO_PAUSA=6 -e ENVIO_FECHA="$1" "$S" envio calentar hoy
  espera test -e "$TRABAJO/correos/$((ANTES + 1)).sobre" || mal 'la tanda no empieza'
  eval "$2"
  sleep 16
}
tanda 2026-12-28 'en envio calentar parar >/dev/null'
[ "$(enviados)" = $((ANTES + 1)) ] || mal '«parar» no corta la tanda'
contiene "$(en envio calentar estado)" 'parado a mano' 'la tanda ha pisado el «parar»'
# shellcheck disable=SC2016  # la orden se evalúa dentro de «tanda»
tanda 2026-12-29 'for n in 1 2 3; do grep -q "amigo$n@" "$TRABAJO/correos/$((ANTES + 1)).sobre" || en envio calentar quitar "amigo$n@negocio.test" >/dev/null; done'
[ "$(enviados)" = $((ANTES + 1)) ] || mal '«quitar» no corta la tanda'
[ "$(en envio calentar estado | grep -o '@negocio.test' | wc -l)" = 1 ] || mal 'la tanda ha pisado el «quitar»'
tanda 2026-12-30 'en envio pausar >/dev/null'
[ "$(enviados)" = $((ANTES + 1)) ] || mal '«pausar» no corta la tanda'
en envio activar >/dev/null || mal 'reanudar tras la pausa'
ok 'parar, quitar o pausar cortan también la tanda en curso'
en envio calentar activar amigo1@negocio.test >/dev/null
en systemctl stop envio-calentar.timer
printf 'address=/10.9.30.172.zen.spamhaus.org/127.0.0.3\n' >>"$TRABAJO/dnsmasq.conf"; docker restart -t 1 "$D" >/dev/null; sleep 1
en python3 -I -c "import sqlite3; db = sqlite3.connect('/var/lib/envio/estado.db'); db.execute(\"DELETE FROM ajustes WHERE clave = 'revisado'\"); db.commit()"
en systemctl start envio-vigilar.service
contiene "$(en envio estado)" 'en pausa (la comprobación diaria ha fallado en: Lista de bloqueo' 'lista de bloqueo'
ok 'si la IP entra en una lista de bloqueo, el envío se detiene'
contiene "$(calienta 2026-12-29)" 'lista de bloqueo' 'calentamiento con la IP en una lista'
ok 'y el calentamiento también'
if en envio activar >/dev/null 2>&1; then mal 'activa con la IP en una lista'; fi
ok 'con la IP en una lista no se puede activar'

echo "== $BIEN comprobaciones correctas =="
