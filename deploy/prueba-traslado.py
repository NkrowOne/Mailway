#!/usr/bin/env python3
"""Traslado del correo de otro proveedor con contenedores reales (CI, máquina desechable).

Un Dovecot hace de proveedor anterior, con una dirección pública y su
certificado; el destino es Stalwart 1.x, el motor de las instalaciones nuevas.
El panel es el de este repositorio (server/dist) y los dos contenedores del
traslado, los del perfil «traslado» de deploy/docker-compose.standalone.yml tal
y como están allí. El titular lo pide como en «Mi buzón». Comprueba:

  1. aislamiento: el contenedor que copia no tiene red, ni Docker, ni datos del
     panel, y por su salida solo alcanza direcciones públicas;
  2. la copia: todos los mensajes, su contenido, sus marcas y sus fechas, en
     carpetas con acentos y con otro nombre en el destino, también los que no
     llevan identificador;
  3. el origen queda igual: ni un mensaje menos ni una marca distinta;
  4. otra copia solo trae lo nuevo, sin repetir nada;
  5. cancelar a mitad detiene la copia: no llega ni un mensaje más, y la
     contraseña de aplicación temporal desaparece;
  6. un certificado de otro nombre y una contraseña rechazada dan su motivo;
  7. las dos contraseñas no aparecen en los argumentos de ningún proceso, en su
     entorno, en los ficheros temporales ni en ningún registro.

Credenciales desechables y dominios .test y .example. Se niega a ejecutarse sin
MAILWAY_PRUEBA_DESECHABLE=1 o si ya existe alguno de sus contenedores, y los
retira siempre al terminar. Necesita docker (con compose), openssl y el servidor
compilado (npm ci && npm run build).

    MAILWAY_PRUEBA_DESECHABLE=1 python3 deploy/prueba-traslado.py
"""
from __future__ import annotations

import collections
import hashlib
import http.cookiejar
import imaplib
import json
import os
import re
import secrets
import ssl
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request

DEPLOY = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(DEPLOY)
COMPOSE = os.path.join(DEPLOY, 'docker-compose.standalone.yml')

MOTOR = 'mw-prueba-traslado-motor'
PANEL = 'mw-prueba-traslado-panel'
ORIGEN = 'mw-prueba-traslado-origen'
COPIA, SALIDA = 'mailway-traslado', 'mailway-traslado-salida'
RED_INTERNA = 'mailway-internal'
# El origen necesita una dirección que no sea privada: la salida rechaza las
# demás. Esta /29 es de Cloudflare, la misma que usa prueba-pasarela.sh.
RED_ORIGEN, SUBRED_ORIGEN, IP_ORIGEN = 'mw-prueba-traslado-internet', '131.0.74.240/29', '131.0.74.242'
IP_PROPIA = '131.0.74.243'
PUERTO_PANEL = 14100
HOST, HOST_MALO = 'imap.origen.example', 'otro.origen.example'

CLAVE_ORIGEN = f' Clave-del-proveedor-{secrets.token_hex(8)} ñ'
TOKEN = secrets.token_hex(24)
imaplib._MAXLINE = 50_000_000
MARCAS = {b'\\Seen', b'\\Answered', b'\\Flagged', b'\\Draft'}
fallos = 0


def comprobar(que: str, bien: bool, detalle: object = '') -> None:
    global fallos
    print(('  ✓ ' if bien else '  ✗ ') + que + ('' if bien else f' — {detalle}'), flush=True)
    fallos += not bien


def ejecutar(*orden: str, entrada: str | None = None, falla: bool = True, entorno: dict | None = None) -> str:
    r = subprocess.run(orden, input=entrada, capture_output=True, text=True, env={**os.environ, **(entorno or {})})
    if falla and r.returncode != 0:
        raise RuntimeError(f'{" ".join(orden[:4])}…: {r.stderr.strip() or r.stdout.strip()}')
    return r.stdout + r.stderr


def docker(*args: str, **kw) -> str:
    return ejecutar('docker', *args, **kw)


def esperar(fn, segundos: int, que: str):
    limite = time.time() + segundos
    while time.time() < limite:
        valor = fn()
        if valor:
            return valor
        time.sleep(1)
    raise RuntimeError(f'No llega a tiempo: {que}')


# ------------------------------------------------------------------ IMAP --


def conectar(ip: str, puerto: int, usuario: str, clave: str) -> imaplib.IMAP4_SSL:
    m = imaplib.IMAP4_SSL(ip, puerto, ssl_context=ssl._create_unverified_context(), timeout=60)
    m._encoding = 'utf-8'
    m.login(usuario, clave)
    return m


def origen(usuario: str) -> imaplib.IMAP4_SSL:
    return conectar(IP_ORIGEN, 993, usuario, CLAVE_ORIGEN)


def carpetas(m: imaplib.IMAP4_SSL) -> list[str]:
    fuera = []
    for linea in m.list()[1]:
        r = re.match(rb'\((.*?)\) (?:"."|NIL) (.+)$', linea)
        if r and b'\\noselect' not in r[1].lower():
            fuera.append(r[2].decode().strip('"'))
    return sorted(fuera)


def leer(m: imaplib.IMAP4_SSL, carpeta: str) -> collections.Counter:
    """(huella del contenido, marcas, fecha) de cada mensaje. Solo lee."""
    ok, n = m.select(f'"{carpeta}"', readonly=True)
    if ok != 'OK':
        return collections.Counter()
    mensajes: collections.Counter = collections.Counter()
    if n[0] == b'0':
        return mensajes
    actual = None
    for d in m.fetch('1:*', '(FLAGS INTERNALDATE BODY.PEEK[])')[1]:
        if isinstance(d, tuple):
            # imapsync añade un identificador a los que no lo llevan.
            cuerpo = re.sub(rb'(?m)^Message-Id: <\d+@imapsync>\n', b'', d[1].replace(b'\r\n', b'\n'), count=1)
            actual = [hashlib.sha256(cuerpo.rstrip()).hexdigest(), d[0]]
            continue
        # Stalwart puede devolver las marcas detrás del cuerpo.
        datos = actual[1] + b' ' + (d or b'')
        marcas = tuple(sorted(MARCAS & set(re.search(rb'FLAGS \((.*?)\)', datos)[1].split())))
        fecha = imaplib.Internaldate2tuple(b'INTERNALDATE ' + re.search(rb'INTERNALDATE (".*?")', datos)[1])
        mensajes[(actual[0], marcas, time.mktime(fecha))] += 1
    return mensajes


def buzon(m: imaplib.IMAP4_SSL) -> dict[str, collections.Counter]:
    return {c: leer(m, c) for c in carpetas(m)}


def cuantos(todo: dict[str, collections.Counter]) -> int:
    return sum(sum(c.values()) for c in todo.values())


def mensaje(i: int, asunto: str = 'Mensaje', con_id: bool = True, relleno: int = 0) -> bytes:
    cabecera = f'From: Remitente <uno@remite.example>\r\nTo: ana@origen.example\r\nSubject: {asunto} {i}\r\n'
    if con_id:
        cabecera += f'Message-ID: <{asunto.lower()}-{i}@remite.example>\r\n'
    cabecera += 'Date: Mon, 02 Mar 2026 10:00:00 +0100\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n'
    lineas = ''.join(secrets.token_hex(36) + '\r\n' for _ in range(relleno // 74))
    return (cabecera + f'Cuerpo del mensaje {i}, con acentos: ñ, á.\r\n' + lineas).encode()


def poner(m: imaplib.IMAP4_SSL, carpeta: str, crudo: bytes, marcas: str = '', dia: int = 1) -> None:
    fecha = imaplib.Time2Internaldate(1_770_000_000 + dia * 86_400)
    ok, r = m.append(f'"{carpeta}"', marcas, fecha, crudo)
    if ok != 'OK':
        raise RuntimeError(f'El origen no admite el mensaje: {r}')


# ----------------------------------------------------------------- panel --


class Sesion:
    def __init__(self) -> None:
        self.abrir = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        ).open

    def __call__(self, metodo: str, ruta: str, cuerpo: object = None, esperado: int = 200) -> dict:
        peticion = urllib.request.Request(
            f'http://127.0.0.1:{PUERTO_PANEL}{ruta}',
            method=metodo,
            data=None if cuerpo is None else json.dumps(cuerpo).encode(),
            headers={} if cuerpo is None else {'Content-Type': 'application/json'},
        )
        try:
            with self.abrir(peticion, timeout=60) as r:
                estado, texto = r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            estado, texto = e.code, e.read().decode()
        if estado != esperado:
            raise RuntimeError(f'{metodo} {ruta}: {estado} {texto}')
        return json.loads(texto)


def en_panel(js: str) -> str:
    return docker('exec', '-w', '/app', PANEL, 'node', '-e',
                  f"const db=new (require('better-sqlite3'))('/data/mailway.db');{js}").strip()


def traslado(titular: Sesion, estados: tuple, segundos: int = 240) -> dict:
    def mirar():
        t = titular('GET', '/api/portal/traslado')['traslado']
        return t if t['status'] in estados else None

    return esperar(mirar, segundos, f'traslado en {estados}')


# ----------------------------------------------------------- preparación --

# El panel consulta los nombres en DNS públicos: estos dos solo existen aquí.
DNS_FALSO = f"""
const dns = require('node:dns/promises');
const zona = {json.dumps({HOST: [IP_ORIGEN], HOST_MALO: [IP_ORIGEN]})};
const falta = () => Object.assign(new Error('ENOTFOUND'), {{ code: 'ENOTFOUND' }});
dns.Resolver.prototype.resolve4 = async (n) => {{ if (zona[n]) return zona[n]; throw falta(); }};
for (const m of ['resolve6', 'resolveMx', 'resolveTxt', 'resolveCname', 'resolveSrv', 'resolveCaa', 'reverse'])
  dns.Resolver.prototype[m] = async () => {{ throw falta(); }};
"""

DOVECOT = f"""
mail_home=/srv/mail/%Lu
mail_location=sdbox:~/Mail
mail_uid=1000
mail_gid=1000
first_valid_uid=1000
last_valid_uid=1000
protocols=imap
mail_max_userip_connections=50
passdb {{
  driver=passwd-file
  args=scheme=PLAIN /etc/dovecot/usuarios
}}
userdb {{
  driver=static
  args=uid=1000 gid=1000 home=/srv/mail/%Lu
}}
ssl=required
ssl_cert=</etc/dovecot/cert.pem
ssl_key=</etc/dovecot/key.pem
namespace inbox {{
  inbox=yes
  separator=/
  mailbox Sent {{
    special_use=\\Sent
  }}
}}
listen=*
log_path=/dev/stdout
"""


def preparar(tmp: str) -> tuple[Sesion, dict]:
    def escribir(nombre: str, texto: str) -> str:
        ruta = os.path.join(tmp, nombre)
        with open(ruta, 'w', encoding='utf-8') as f:
            f.write(texto)
        os.chmod(ruta, 0o644)
        return ruta

    os.chmod(tmp, 0o755)
    ca, clave_ca = os.path.join(tmp, 'ca.pem'), os.path.join(tmp, 'ca.key')
    ejecutar('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=CA de la prueba',
             '-keyout', clave_ca, '-out', ca)
    ejecutar('openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-subj', f'/CN={HOST}',
             '-keyout', f'{tmp}/key.pem', '-out', f'{tmp}/origen.csr')
    ejecutar('openssl', 'x509', '-req', '-days', '2', '-in', f'{tmp}/origen.csr', '-CA', ca, '-CAkey', clave_ca,
             '-CAcreateserial', '-extfile', escribir('san', f'subjectAltName=DNS:{HOST}\n'), '-out', f'{tmp}/cert.pem')
    for f in (ca, f'{tmp}/key.pem', f'{tmp}/cert.pem'):
        os.chmod(f, 0o644)

    entorno = escribir('.env', '\n'.join([
        'MAIL_HOSTNAME=mail.mailway.test', 'WEBMAIL_HOSTNAME=webmail.mailway.test', 'PANEL_HOSTNAME=panel.mailway.test',
        'STALWART_ADMIN_PASSWORD=no-se-usa', 'ROUNDCUBE_DES_KEY=0123456789abcdef01234567', f'MAILWAY_PUBLIC_IP={IP_PROPIA}',
        f'MAILWAY_TRASLADO_TOKEN={TOKEN}', '']))
    # Lo único distinto de producción: la CA de la prueba y la red donde está el origen.
    extra = escribir('extra.yml', f"""
services:
  mailway-traslado:
    environment:
      SSL_CERT_FILE: /ca.pem
    volumes: ['{ca}:/ca.pem:ro']
  mailway-traslado-salida:
    networks: [mailway-internal, origen]
networks:
  origen: {{name: {RED_ORIGEN}, external: true}}
""")
    docker('network', 'create', '--subnet', SUBRED_ORIGEN, RED_ORIGEN)
    docker('run', '-d', '--name', ORIGEN, '--network', RED_ORIGEN, '--ip', IP_ORIGEN,
           '-v', f'{escribir("dovecot.conf", DOVECOT)}:/etc/dovecot/dovecot.conf:ro',
           '-v', f'{tmp}/cert.pem:/etc/dovecot/cert.pem:ro', '-v', f'{tmp}/key.pem:/etc/dovecot/key.pem:ro',
           '-v', escribir('usuarios', ''.join(f'{u}@origen.example:{CLAVE_ORIGEN}::::::\n' for u in ('ana', 'eva')))
           + ':/etc/dovecot/usuarios:ro', 'dovecot/dovecot:2.3.21')

    with open(os.path.join(DEPLOY, 'motor/stalwart-1/compose.yml'), encoding='utf-8') as f:
        imagen = re.search(r'image:\s*(stalwartlabs/stalwart:\S+)', f.read())[1]
    motor = dict(re.findall(r"export (\w+)='(.*)'", ejecutar(
        os.path.join(RAIZ, 'server/test/motor016-arrancar.sh'),
        entorno={'MOTOR016_IMAGEN': imagen, 'MOTOR016_CONTENEDOR': MOTOR, 'MOTOR016_HOSTNAME': 'mail.mailway.test'})))

    compose = ['docker', 'compose', '--env-file', entorno, '-f', COMPOSE, '-f', extra, '--profile', 'traslado']
    solo = {'MAILWAY_MOTOR': 'stalwart-1'}
    ejecutar(*compose, 'create', 'mailway-traslado-salida', 'mailway-traslado', entorno=solo)
    docker('network', 'connect', '--ip', '10.203.53.10', '--alias', 'mailway-mail', RED_INTERNA, MOTOR)
    with open(os.path.join(RAIZ, 'Dockerfile'), encoding='utf-8') as f:
        node = re.search(r'^FROM (node:\S+)', f.read(), re.M)[1]
    docker('run', '-d', '--name', PANEL, '--network', RED_INTERNA, '--network-alias', 'mailway-panel',
           '-p', f'127.0.0.1:{PUERTO_PANEL}:4100', '-w', '/app', '--tmpfs', '/data',
           '-v', f'{RAIZ}:/app:ro', '-v', f'{escribir("dns.js", DNS_FALSO)}:/dns.js:ro',
           '-e', 'NODE_OPTIONS=--require=/dns.js', '-e', 'MAILWAY_DATA_DIR=/data', '-e', 'PORT=4100',
           '-e', 'STALWART_URL=http://mailway-mail:8080', '-e', 'STALWART_ADMIN_USER=admin',
           '-e', f'STALWART_ADMIN_PASSWORD={motor["MAILWAY_TEST_MOTOR_PASSWORD"]}',
           '-e', 'MAILWAY_ENGINE_TRUSTED_NETWORK=10.203.53.0/24', '-e', f'MAILWAY_TRASLADO_TOKEN={TOKEN}',
           '-e', 'MAILWAY_MAIL_HOSTNAME=mail.mailway.test', '-e', f'MAILWAY_PUBLIC_IP={IP_PROPIA}',
           node, 'node', 'server/dist/index.js')

    admin = Sesion()

    def vivo():
        try:
            return admin('GET', '/api/health')
        except (OSError, RuntimeError):
            return None

    esperar(vivo, 60, 'el panel')
    ejecutar(*compose, 'start', 'mailway-traslado-salida', 'mailway-traslado', entorno=solo)
    esperar(lambda: 'en marcha' in docker('logs', SALIDA), 30, 'la salida del traslado')
    return admin, motor


def alta(admin: Sesion) -> str:
    admin('POST', '/api/setup/admin', {'email': 'admin@mailway.test', 'name': 'Admin', 'password': secrets.token_hex(12)})
    admin('POST', '/api/setup/engine', {'useEnvDefaults': True})
    admin('POST', '/api/setup/instance', {'brandName': 'Prueba', 'mailHostname': 'mail.mailway.test', 'publicIp': IP_PROPIA})
    plan = admin('GET', '/api/plans')['plans'][0]['id']
    cliente = admin('POST', '/api/clients', {'name': 'Prueba', 'planId': plan})['client']['id']
    dominio = admin('POST', '/api/domains', {'domain': 'destino.test', 'clientId': cliente})['domain']['id']
    # La propiedad se comprueba por DNS, que aquí no existe.
    en_panel(f"db.prepare('UPDATE domains SET owner_verified_at = ? WHERE id = ?').run(Date.now(), '{dominio}')")
    return dominio


def titular(admin: Sesion, dominio: str, nombre: str) -> tuple[Sesion, str, str]:
    r = admin('POST', '/api/mailboxes', {'domainId': dominio, 'localPart': nombre})
    s = Sesion()
    s('POST', '/api/portal/login', {'email': r['mailbox']['email'], 'password': r['password']})
    return s, r['mailbox']['email'], r['password']


def temporales() -> int:
    return int(en_panel("console.log(db.prepare(\"SELECT COUNT(*) c FROM app_passwords WHERE name LIKE 'Traslado%'\").get().c)"))


# --------------------------------------------------------------- pruebas --


def aislamiento() -> None:
    print('Aislamiento del contenedor que copia')
    datos = json.loads(docker('inspect', COPIA))[0]
    comprobar('sin red', datos['HostConfig']['NetworkMode'] == 'none', datos['HostConfig']['NetworkMode'])
    interfaces = docker('exec', COPIA, 'ls', '/sys/class/net').split()
    comprobar('solo tiene el bucle local', interfaces == ['lo'], interfaces)
    montajes = sorted(m['Destination'] for m in datos['Mounts'])
    comprobar('sin Docker ni datos del panel', montajes == ['/ca.pem', '/opt/traslado', '/run/traslado'], montajes)
    salida = json.loads(docker('inspect', SALIDA))[0]
    comprobar('ninguno publica puertos', not datos['HostConfig']['PortBindings'] and not salida['HostConfig']['PortBindings'])

    def probar(destino: str) -> bool:
        perl = ('use IO::Socket::UNIX; my $s=IO::Socket::UNIX->new(Peer=>"/run/traslado/internet.sock") or die;'
                'syswrite $s,"$ARGV[0]\\n"; alarm 25; my $r=<$s>; print defined $r ? $r : "NO";')
        return docker('exec', COPIA, 'perl', '-e', perl, destino, falla=False).strip() == 'OK'

    comprobar('llega a una dirección pública por el 993', probar(IP_ORIGEN))
    for destino in ('10.203.53.10', '127.0.0.1', '172.17.0.1', '169.254.169.254', '::1', '::ffff:10.203.53.10',
                    'fd00::1', '2002:0acb:350a::1', IP_PROPIA, 'mailway-mail', f'{IP_ORIGEN}:25', f'{IP_ORIGEN} 25'):
        comprobar(f'no llega a {destino}', not probar(destino))
    token_visible = docker('exec', COPIA, 'sh', '-c', "cat /proc/[0-9]*/cmdline | tr '\\0' ' '", falla=False)
    comprobar('el secreto del panel no está en los argumentos', TOKEN not in token_visible)


def llenar() -> None:
    m = origen('ana@origen.example')
    # «Facturación» y «Año 2026/Enero», en UTF-7 modificado, como las crea un programa de correo.
    for c in ('Sent', 'Facturaci&APM-n', 'A&APE-o 2026', 'A&APE-o 2026/Enero', 'Vac&AO0-a'):
        m.create(f'"{c}"')
    for i in range(1, 41):
        poner(m, 'INBOX', mensaje(i), '\\Seen' if i % 2 else '', i % 20)
    for i in range(1, 11):
        poner(m, 'Sent', mensaje(i, 'Enviado'), '\\Seen \\Answered', i)
        poner(m, 'Facturaci&APM-n', mensaje(i, 'Factura'), '\\Flagged' if i % 3 else '', i)
    for i in range(1, 6):
        poner(m, 'A&APE-o 2026/Enero', mensaje(i, 'SinId', con_id=False), '', i)
    poner(m, 'INBOX', mensaje(1, 'Adjunto', relleno=15_000_000), '', 3)
    m.logout()


def copia_completa(admin: Sesion, dominio: str, motor: dict) -> None:
    print('Copia completa')
    llenar()
    t, email, clave = titular(admin, dominio, 'ana')
    ma = origen('ana@origen.example')
    antes = buzon(ma)
    t('POST', '/api/portal/traslado', {'servidor': HOST, 'usuario': 'ana@origen.example', 'clave': CLAVE_ORIGEN})
    r = traslado(t, ('copiado', 'fallo'))
    comprobar('termina bien', r['status'] == 'copiado', r)
    n = cuantos(antes)
    comprobar(f'las cifras cuadran ({n} mensajes)',
              (r['sourceMessages'], r['copiedMessages'], r['failedMessages']) == (n, n, 0), r)

    mb = conectar('127.0.0.1', int(motor['MAILWAY_TEST_MOTOR_IMAPS']), email, clave)
    nombres = {'Sent': 'Sent Items'}
    despues = buzon(mb)
    for c, mensajes in antes.items():
        en_destino = despues.get(nombres.get(c, c))
        comprobar(f'{c}: mismo contenido, marcas y fechas ({sum(mensajes.values())})', en_destino == mensajes,
                  None if en_destino is None else (len(mensajes - en_destino), len(en_destino - mensajes)))
    comprobar('no hay nada más en el destino', cuantos(despues) == n, cuantos(despues))
    comprobar('el origen no ha cambiado', buzon(ma) == antes)
    comprobar('sin contraseñas temporales', temporales() == 0, temporales())

    print('Segunda copia')
    for i in (101, 102):
        poner(ma, 'INBOX', mensaje(i, 'Nuevo'))
    t('POST', '/api/portal/traslado/repetir')
    r = traslado(t, ('copiado', 'fallo'))
    comprobar('termina bien', r['status'] == 'copiado' and r['passes'] == 2, r)
    comprobar('las cifras cuadran', (r['sourceMessages'], r['copiedMessages'], r['failedMessages']) == (n + 2, n + 2, 0), r)
    mb.logout()
    mb = conectar('127.0.0.1', int(motor['MAILWAY_TEST_MOTOR_IMAPS']), email, clave)
    comprobar('solo llega lo nuevo, sin repetir', cuantos(buzon(mb)) == n + 2, cuantos(buzon(mb)))
    t('POST', '/api/portal/traslado/terminar')
    fila = en_panel("console.log(JSON.stringify(db.prepare('SELECT servidor,usuario,clave_cifrada,turno FROM traslados_correo').all()))")
    comprobar('al terminar no quedan datos de acceso', set(json.loads(fila)[0].values()) == {None}, fila)


def fallos_del_origen(admin: Sesion, dominio: str) -> None:
    print('Fallos del origen')
    t, _, _ = titular(admin, dominio, 'fallos')
    for que, datos, motivo in (
        ('un certificado de otro nombre', {'servidor': HOST_MALO, 'clave': CLAVE_ORIGEN}, 'certificado'),
        ('una contraseña rechazada', {'servidor': HOST, 'clave': f'{CLAVE_ORIGEN}-mal'}, 'credenciales'),
    ):
        t('POST', '/api/portal/traslado', {'usuario': 'ana@origen.example', **datos})
        r = traslado(t, ('copiado', 'fallo'))
        comprobar(que, (r['status'], r['failure']) == ('fallo', motivo), r)
    docker('stop', '-t', '2', ORIGEN)
    t('POST', '/api/portal/traslado/repetir')
    r = traslado(t, ('copiado', 'fallo'))
    comprobar('un servidor que no responde', (r['status'], r['failure']) == ('fallo', 'conexion'), r)
    docker('start', ORIGEN)
    comprobar('sin contraseñas temporales', temporales() == 0, temporales())


def cancelar(admin: Sesion, dominio: str, motor: dict) -> None:
    print('Cancelar a mitad de la copia')
    m = esperar(lambda: intentar(lambda: origen('eva@origen.example')), 30, 'el origen')
    for i in range(400):
        poner(m, 'INBOX', mensaje(i, 'Grande', relleno=400_000))
    t, email, clave = titular(admin, dominio, 'eva')
    t('POST', '/api/portal/traslado', {'servidor': HOST, 'usuario': 'eva@origen.example', 'clave': CLAVE_ORIGEN})
    mb = conectar('127.0.0.1', int(motor['MAILWAY_TEST_MOTOR_IMAPS']), email, clave)

    def llegados() -> int:
        return int(mb.select('INBOX', readonly=True)[1][0])

    esperar(lambda: llegados() > 5, 90, 'los primeros mensajes')
    # Con la copia en marcha: las contraseñas no se ven desde fuera del proceso.
    rastro = docker('exec', COPIA, 'sh', '-c',
                    "cat /proc/[0-9]*/cmdline /proc/[0-9]*/environ 2>/dev/null | tr '\\0' ' '; "
                    'find /tmp /var/tmp /run/traslado -type f -exec cat {} + 2>/dev/null', falla=False)
    comprobar('hay una copia en marcha', 'imapsync' in rastro)
    comprobar('la contraseña del origen no está en los argumentos, el entorno ni los ficheros',
              CLAVE_ORIGEN.strip() not in rastro)
    comprobar('la contraseña temporal tampoco', 'app_' not in rastro)
    t('POST', '/api/portal/traslado/cancelar')
    esperar(lambda: 'imapsync' not in docker('top', COPIA, '-eo', 'pid,args'), 40, 'que se detenga imapsync')
    parado = llegados()
    comprobar(f'se detiene a mitad ({parado} de 400)', parado < 400, parado)
    time.sleep(20)
    comprobar('no llega ninguno más', llegados() == parado, llegados())
    r = t('GET', '/api/portal/traslado')['traslado']
    comprobar('sigue cancelado', r['status'] == 'cancelado' and r['server'] is None, r)
    comprobar('sin contraseñas temporales', temporales() == 0, temporales())


def intentar(fn):
    try:
        return fn()
    except (OSError, imaplib.IMAP4.error):
        return None


def registros() -> None:
    print('Registros')
    for c in (COPIA, SALIDA, PANEL, MOTOR):
        texto = docker('logs', c)
        malos = [x for x in (CLAVE_ORIGEN.strip(), TOKEN) if x in texto]
        if c in (COPIA, SALIDA):
            malos += [x for x in ('origen.example', 'destino.test', IP_ORIGEN, 'Factura', 'app_') if x in texto]
        comprobar(f'{c}: sin contraseñas ni datos del titular', not malos, malos)
    comprobar('los dos contenedores están sanos', all(
        docker('inspect', '-f', '{{.RestartCount}} {{.State.Running}}', c).strip() == '0 true' for c in (COPIA, SALIDA)))


def retirar() -> None:
    docker('rm', '-f', '-v', COPIA, SALIDA, PANEL, MOTOR, ORIGEN, falla=False)
    docker('network', 'rm', RED_ORIGEN, RED_INTERNA, falla=False)
    docker('volume', 'rm', 'mailway-traslado-enlace', falla=False)


def main() -> int:
    if os.environ.get('MAILWAY_PRUEBA_DESECHABLE') != '1':
        sys.exit('Solo en una máquina desechable: define MAILWAY_PRUEBA_DESECHABLE=1.')
    existentes = docker('ps', '-a', '--format', '{{.Names}}').split()
    ya = [c for c in (COPIA, SALIDA, PANEL, MOTOR, ORIGEN) if c in existentes]
    if ya:
        sys.exit(f'Ya existen {", ".join(ya)}: no se toca nada.')
    with tempfile.TemporaryDirectory(prefix='mw-traslado-') as tmp:
        try:
            admin, motor = preparar(tmp)
            dominio = alta(admin)
            aislamiento()
            copia_completa(admin, dominio, motor)
            fallos_del_origen(admin, dominio)
            cancelar(admin, dominio, motor)
            registros()
        except Exception:  # noqa: BLE001 - se enseñan los registros antes de retirar nada
            traceback.print_exc()
            for c in (COPIA, SALIDA, PANEL, ORIGEN):
                print(f'--- {c}\n{docker("logs", "--tail", "40", c, falla=False)}', file=sys.stderr)
            comprobar('la prueba llega al final', False)
        finally:
            if os.environ.get('MAILWAY_PRUEBA_CONSERVAR') != '1':
                retirar()
    print(f'{fallos} fallos.' if fallos else 'Todo bien.')
    return 1 if fallos else 0


if __name__ == '__main__':
    sys.exit(main())
