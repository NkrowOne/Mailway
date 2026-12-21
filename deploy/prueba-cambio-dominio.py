#!/usr/bin/env python3
"""Cambio de dominio con un Stalwart v0.15.5 y un Roundcube reales (CI, máquina desechable).

Comprueba, con un contenedor desechable de la misma imagen que
deploy/docker-compose.mail.yml y las MISMAS peticiones que el driver de
Mailway (server/src/engine/stalwart.ts: setAddresses, renamePrincipal,
reloadDirectory y removeDkim), que un buzón y un alias pasan de viejo.test a
nuevo.test sin perder nada, tampoco en el webmail:

  1. preparación: viejo.test y viejo.test.ejemplo (la trampa del prefijo de
     las claves DKIM), ana@viejo.test con contraseña y contraseña de
     aplicación, la lista info@viejo.test con ana, y correo en su buzón;
  2. pre-recepción: nuevo.test con DKIM y las direcciones nuevas añadidas; la
     caché del directorio recuerda que ana@nuevo.test no existía hasta que se
     recarga (por eso el driver recarga tras cambiar direcciones);
  3. el correo a las dos direcciones entra en los mismos buzones;
  4. pasar: la dirección nueva es la principal y la lista se renombra;
  5. con el usuario viejo se envía ya como la dirección nueva (no como otra);
  6. webmail antes de actualizar dispositivos: ana entra en Roundcube
     tecleando su dirección nueva (con su usuario del motor, el viejo) y eva,
     un segundo buzón, con la suya de siempre; cada fila de Roundcube queda
     con un contacto y una firma propios;
  7. renombrar el buzón conserva su número, el correo y las contraseñas;
  8. webmail tras actualizar dispositivos (complemento mailway_cuentas): con
     una contraseña errónea no se entra y la base de Roundcube queda idéntica
     (ni se traslada, ni se aparta, ni se crea nada); con la correcta,
     tecleando la dirección anterior (ana) o la nueva (eva), la fila del
     usuario anterior pasa al vigente con su user_id, sus contactos y su
     identidad, la sesión abierta es la de esa fila y la que Roundcube acaba
     de crear queda apartada, sin borrar nada; un segundo acceso no cambia
     nada más;
  9. con el usuario nuevo, cambiar la contraseña conserva la de aplicación;
 10. baja: se quitan las direcciones viejas (la caché sigue aceptando
     ana@viejo.test hasta recargar), se borra el dominio y solo sus claves
     DKIM, la recarga no da errores y viejo.test deja de recibir.

El webmail es la imagen de Roundcube de deploy/docker-compose.mail.yml con lo
que ese compose da al servicio mailway-webmail, leído de él: los mismos
complementos en el mismo orden (ROUNDCUBEMAIL_PLUGINS), sus variables y sus
montajes de deploy/roundcube (mailway.php y los complementos, tal y como
están en el repositorio). Solo cambia lo que es de cada instalación: entra al
motor de la prueba (mailway-mail apunta a él, como hace extra_hosts), la base
SQLite se queda en el contenedor en vez de en el volumen, la clave de sesión
es aleatoria y el panel es un doble mínimo (otro contenedor de la misma
imagen, con el servidor integrado de PHP) que contesta lo que el de verdad
en /api/webmail/cuenta, /api/webmail/acceso y /api/webmail/profile y exige
el mismo X-Mailway-Token. Se entra por HTTP, como un navegador, y se mira la
base de Roundcube (users, identities y contacts).

Credenciales desechables y dominios .test. Se niega a ejecutarse sin
MAILWAY_PRUEBA_DESECHABLE=1 (lo define .github/workflows/stack.yml) o si
alguno de los contenedores de la prueba ya existe, y los retira siempre al
terminar, con sus volúmenes.

En la CI los contenedores arrancan tal cual. Fuera de ella se adapta a dos
entornos de laboratorio habituales: un Docker sin la red «bridge» por defecto
(dockerd --bridge=none), con una red propia temporal, y un núcleo sin IPv6,
en el que la configuración inicial de Stalwart («[::]:puerto») no podría
abrir ningún puerto y se cambia a 0.0.0.0 antes del primer arranque. Si el
puerto 18080 del equipo está ocupado, MOTOR015_PUERTO_API elige otro para la
API de gestión del motor.

    MAILWAY_PRUEBA_DESECHABLE=1 python3 deploy/prueba-cambio-dominio.py
"""
from __future__ import annotations

import base64
import http.cookiejar
import imaplib
import json
import os
import re
import secrets
import shutil
import smtplib
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

CONTENEDOR = 'mw-prueba-cambio'
CONTENEDOR_WEBMAIL = 'mw-prueba-cambio-webmail'
CONTENEDOR_PANEL = 'mw-prueba-cambio-panel'
RED_PROPIA = 'mw-prueba-cambio-red'
DEPLOY = os.path.dirname(os.path.abspath(__file__))


def imagen_015() -> str:
    """La misma imagen que despliega Mailway con la 0.15 (deploy/motor/stalwart-0.15/compose.yml)."""
    compose = os.path.join(DEPLOY, 'motor', 'stalwart-0.15', 'compose.yml')
    with open(compose, encoding='utf-8') as fichero:
        for linea in fichero:
            encontrado = re.match(r'\s*image:\s*(stalwartlabs/stalwart:\S+)', linea)
            if encontrado:
                return encontrado.group(1)
    raise SystemExit(f'No se encuentra la imagen de Stalwart en {compose}.')


def servicio_webmail() -> tuple:
    """El webmail tal y como lo despliega Mailway: (imagen, variables, montajes) de mailway-webmail.

    Leído de deploy/docker-compose.mail.yml para que la prueba use siempre los
    complementos (y su orden), las variables y los montajes de verdad. De las
    variables que dependen de la instalación («${...}») se toma el valor por
    defecto; las que no lo tienen las pone la prueba. Montajes: solo los de
    deploy/roundcube (la base, que en el compose va en un volumen, se queda
    en el contenedor).
    """
    compose = os.path.join(DEPLOY, 'docker-compose.mail.yml')
    with open(compose, encoding='utf-8') as fichero:
        lineas = fichero.read().splitlines()
    try:
        inicio = lineas.index('  mailway-webmail:')
    except ValueError:
        raise SystemExit(f'No se encuentra el servicio mailway-webmail en {compose}.') from None
    bloque: list = []
    for linea in lineas[inicio + 1:]:
        # Dos espacios y algo: el servicio siguiente (o el comentario que lo precede).
        if re.match(r'  \S', linea):
            break
        bloque.append(linea)
    texto = '\n'.join(bloque)
    imagen = re.search(r'^\s*image:\s*(roundcube/roundcubemail:\S+)', texto, re.M)
    variables: dict = {}
    for nombre, valor in re.findall(r'^ {6}([A-Z][A-Z0-9_]*):[ \t]*(.*?)\s*$', texto, re.M):
        valor = valor.strip('\'"')
        instalacion = re.fullmatch(r'\$\{[A-Za-z0-9_]+(?::-([^}]*))?(?::\?[^}]*)?\}', valor)
        if instalacion:
            if instalacion.group(1) is not None:
                variables[nombre] = instalacion.group(1)
        else:
            variables[nombre] = valor
    montajes = re.findall(r'^\s*-\s*\./(roundcube/[^:\s]+):([^:\s]+):ro\s*$', texto, re.M)
    complementos = variables.get('ROUNDCUBEMAIL_PLUGINS', '').split(',')
    if not imagen or 'mailway_cuentas' not in complementos \
            or ('roundcube/mailway_cuentas', '/var/www/html/plugins/mailway_cuentas') not in montajes \
            or ('roundcube/mailway.php', '/var/roundcube/config/mailway.php') not in montajes:
        raise SystemExit(f'No se ha podido leer de {compose} la imagen, los complementos o los montajes de '
                         'mailway-webmail (¿ha cambiado su formato?).')
    return imagen.group(1), variables, montajes


IMAGEN = os.environ.get('MOTOR015_IMAGEN') or imagen_015()
PUERTO_API = int(os.environ.get('MOTOR015_PUERTO_API') or 18080)
API = f'http://127.0.0.1:{PUERTO_API}'
PUERTO_SMTP = 10025
PUERTO_ENVIO = 10587
PUERTO_IMAP = 10993
PUERTO_WEBMAIL = 10080
PUERTO_PANEL = 10081
# Dentro de la red de Docker: el puerto del doble del panel y la base SQLite
# que crea el punto de entrada de la imagen de Roundcube (ROUNDCUBEMAIL_DB_TYPE
# sqlite), en la carpeta donde el compose monta el volumen mailway-webmail-db.
PUERTO_PANEL_INTERNO = 4100
BASE_WEBMAIL = '/var/roundcube/db/sqlite.db'

VIEJO = 'viejo.test'
TRAMPA = 'viejo.test.ejemplo'
NUEVO = 'nuevo.test'
ANA_V, ANA_N = f'ana@{VIEJO}', f'ana@{NUEVO}'
EVA_V, EVA_N = f'eva@{VIEJO}', f'eva@{NUEVO}'
INFO_V, INFO_N = f'info@{VIEJO}', f'info@{NUEVO}'
REMITENTE = 'alguien@remoto.example'

SECRETOS: list = []
# Certificado autofirmado del motor recién creado: aquí no se prueba TLS.
SIN_VERIFICAR = ssl.create_default_context()
SIN_VERIFICAR.check_hostname = False
SIN_VERIFICAR.verify_mode = ssl.CERT_NONE


def registrar(texto: str) -> None:
    for secreto in SECRETOS:
        texto = texto.replace(secreto, '***')
    print(texto, flush=True)


def ocultar(*valores: str) -> None:
    SECRETOS.extend(valores)
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        for valor in valores:
            print(f'::add-mask::{valor}', flush=True)


def docker(*argumentos: str, comprobar: bool = True) -> subprocess.CompletedProcess:
    resultado = subprocess.run(['docker', *argumentos], text=True, capture_output=True)
    if comprobar and resultado.returncode != 0:
        raise AssertionError(f'docker {argumentos[0]} falló ({resultado.returncode}): '
                             f'{(resultado.stderr or resultado.stdout).strip()[-600:]}')
    return resultado


def esperar(funcion, que: str, segundos: float = 90, pausa: float = 2):
    """Repite la función hasta que devuelve algo verdadero."""
    limite = time.monotonic() + segundos
    ultimo = None
    while True:
        try:
            resultado = funcion()
            if resultado:
                return resultado
        except Exception as error:  # noqa: BLE001 — se reintenta y se informa al final
            ultimo = error
        if time.monotonic() > limite:
            raise AssertionError(f'Tiempo agotado esperando {que}' + (f': {ultimo}' if ultimo else '.'))
        time.sleep(pausa)


def cifrar(clave: str) -> str:
    """sha512-crypt ($6$), el formato que el panel guarda en el motor."""
    return subprocess.run(['openssl', 'passwd', '-6', '-stdin'], input=clave, text=True,
                          capture_output=True, check=True).stdout.strip()


def comprobar_entorno() -> None:
    if os.environ.get('MAILWAY_PRUEBA_DESECHABLE') != '1':
        sys.exit('Esta prueba crea y BORRA un contenedor de Docker. Solo se ejecuta en una máquina desechable '
                 '(la CI): define MAILWAY_PRUEBA_DESECHABLE=1.')
    existentes = docker('ps', '-a', '--format', '{{.Names}}').stdout.split()
    for contenedor in (CONTENEDOR, CONTENEDOR_WEBMAIL, CONTENEDOR_PANEL):
        if contenedor in existentes:
            sys.exit(f'Ya existe un contenedor «{contenedor}» en este Docker: la prueba no se ejecuta.')
    if RED_PROPIA in docker('network', 'ls', '--format', '{{.Name}}').stdout.split():
        sys.exit(f'Ya existe una red «{RED_PROPIA}» en este Docker: la prueba no se ejecuta.')


def sin_red_por_defecto() -> bool:
    """dockerd --bridge=none: sin la red «bridge», los puertos publicados no llegan al contenedor."""
    return docker('network', 'inspect', 'bridge', comprobar=False).returncode != 0


def sin_ipv6() -> bool:
    """El núcleo es el mismo dentro del contenedor: si aquí no hay IPv6, allí tampoco."""
    try:
        socket.socket(socket.AF_INET6, socket.SOCK_STREAM).close()
    except OSError:
        return True
    return False


class Motor:
    """API de gestión del motor, con las mismas peticiones que el driver de Mailway."""

    def __init__(self, clave_admin: str):
        self.autorizacion = 'Basic ' + base64.b64encode(f'admin:{clave_admin}'.encode()).decode()
        # Sin proxies: el motor escucha en 127.0.0.1.
        self.abridor = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def api(self, metodo: str, ruta: str, cuerpo=None) -> dict:
        """Respuesta completa: Stalwart 0.15 devuelve los errores de gestión con HTTP 200 y { error }."""
        peticion = urllib.request.Request(
            API + ruta, method=metodo, data=None if cuerpo is None else json.dumps(cuerpo).encode(),
            headers={'Authorization': self.autorizacion, 'Content-Type': 'application/json'})
        try:
            with self.abridor.open(peticion, timeout=20) as respuesta:
                texto = respuesta.read().decode()
        except urllib.error.HTTPError as error:
            raise AssertionError(f'{metodo} {ruta}: HTTP {error.code} {error.read().decode()[:300]}') from None
        datos = json.loads(texto) if texto else {}
        if not isinstance(datos, dict):
            raise AssertionError(f'{metodo} {ruta}: respuesta inesperada {texto[:300]}')
        return datos

    def datos(self, metodo: str, ruta: str, cuerpo=None):
        respuesta = self.api(metodo, ruta, cuerpo)
        if 'error' in respuesta or 'data' not in respuesta:
            raise AssertionError(f'{metodo} {ruta}: el motor respondió {respuesta}')
        return respuesta['data']

    def listo(self) -> bool:
        return isinstance(self.datos('GET', '/api/principal?types=domain&page=1&limit=1'), dict)

    def crear(self, tipo: str, nombre: str, **campos) -> int:
        cuerpo = {'type': tipo, 'name': nombre, 'description': '', 'quota': 0, 'secrets': [], 'emails': [],
                  'urls': [], 'memberOf': [], 'roles': [], 'lists': [], 'members': [], 'enabledPermissions': [],
                  'disabledPermissions': [], 'externalMembers': []}
        cuerpo.update(campos)
        return self.datos('POST', '/api/principal', cuerpo)

    def principal(self, nombre: str) -> dict | None:
        respuesta = self.api('GET', f'/api/principal/{urllib.request.quote(nombre)}')
        if respuesta.get('error') == 'notFound':
            return None
        if 'data' not in respuesta:
            raise AssertionError(f'GET {nombre}: {respuesta}')
        return respuesta['data']

    @staticmethod
    def direcciones(principal: dict) -> list:
        """Como el driver: Stalwart omite el campo vacío o puede darlo como cadena."""
        valor = principal.get('emails')
        lista = valor if isinstance(valor, list) else [valor] if isinstance(valor, str) and valor else []
        return [d.lower() for d in lista]

    def patch(self, nombre: str, cambios: list) -> dict:
        return self.api('PATCH', f'/api/principal/{urllib.request.quote(nombre)}', cambios)

    def ensure_dkim(self, dominio: str) -> None:
        for algoritmo in ('Ed25519', 'Rsa'):
            self.datos('POST', '/api/dkim', {'id': None, 'algorithm': algoritmo, 'domain': dominio, 'selector': None})

    def recargar(self) -> None:
        """reloadDirectory: una recarga con errores no aplica nada y es un fallo."""
        resultado = self.datos('GET', '/api/reload') or {}
        errores = resultado.get('errors') or {}
        assert not errores, f'la recarga devolvió errores: {errores}'

    def set_addresses(self, nombre: str, add=(), remove=(), primary: str | None = None) -> list:
        """setAddresses del driver: lee, fusiona y escribe con UN PATCH «set emails» (nada si no cambia)."""
        actual = self.principal(nombre)
        assert actual is not None, f'{nombre} no existe en el motor'
        actuales = self.direcciones(actual)
        quitar = {d.lower() for d in remove}
        final = [d for d in actuales if d not in quitar]
        for d in add:
            if d.lower() not in final:
                final.append(d.lower())
        if primary:
            final = [primary.lower()] + [d for d in final if d != primary.lower()]
        if final != actuales:
            respuesta = self.patch(nombre, [{'action': 'set', 'field': 'emails', 'value': final}])
            assert 'error' not in respuesta, f'set emails de {nombre}: {respuesta}'
        return final

    def rename_principal(self, desde: str, hacia: str, esperada: str, emails: list | None = None) -> str:
        """renamePrincipal del driver: UN PATCH [set name, set emails?]; idempotente si ya se hizo."""
        cambios = [{'action': 'set', 'field': 'name', 'value': hacia}]
        if emails is not None:
            cambios.append({'action': 'set', 'field': 'emails', 'value': emails})
        respuesta = self.patch(desde, cambios)
        if 'error' not in respuesta:
            return 'renombrado'
        if respuesta.get('error') == 'notFound' and str(respuesta.get('item', '')).lower() == desde:
            destino = self.principal(hacia)
            if destino and esperada in self.direcciones(destino):
                return 'ya_hecho'
        raise AssertionError(f'renombrar {desde} → {hacia}: {respuesta}')

    def claves_firma(self) -> dict:
        return self.datos('GET', '/api/settings/keys?prefixes=signature') or {}

    def remove_dkim(self, dominio: str) -> list:
        """removeDkim del driver: claves exactas del dominio (id más largo que las prefija), delete y recarga."""
        claves = self.claves_firma()
        ids = [k[len('signature.'):-len('.domain')] for k in claves if k.endswith('.domain')]
        propios = {i for i in ids if str(claves.get(f'signature.{i}.domain', '')).lower() == dominio}
        ids.sort(key=len, reverse=True)
        borrar = []
        for clave in claves:
            resto = clave[len('signature.'):]
            dueno = next((i for i in ids if resto == i or resto.startswith(i + '.')), None)
            if dueno in propios:
                borrar.append(clave)
        if borrar:
            self.datos('POST', '/api/settings', [{'type': 'delete', 'keys': sorted(borrar)}])
            self.recargar()
        return sorted(propios)


# -- correo

_ultima_conexion_smtp = 0.0


def conectar_smtp(puerto: int, segundos: float) -> smtplib.SMTP:
    """Conexión SMTP al motor (25 o 587), espaciada de la anterior.

    El limitador de entrada por IP del motor admite 5 conexiones por segundo
    (queue.limiter.inbound.ip.rate = 5/1s) y cierra las demás sin saludo:
    varias consultas seguidas tropezarían con él.
    """
    global _ultima_conexion_smtp
    espera = _ultima_conexion_smtp + 0.35 - time.monotonic()
    if espera > 0:
        time.sleep(espera)
    _ultima_conexion_smtp = time.monotonic()
    return smtplib.SMTP('127.0.0.1', puerto, timeout=segundos)


def imap_total(usuario: str, clave: str) -> int:
    """Inicia sesión y cuenta los mensajes de todas las carpetas (el filtro puede llevar alguno a «Junk Mail»)."""
    with imaplib.IMAP4_SSL('127.0.0.1', PUERTO_IMAP, ssl_context=SIN_VERIFICAR, timeout=20) as imap:
        imap.login(usuario, clave)
        _, carpetas = imap.list()
        total = 0
        for linea in carpetas or []:
            nombre = re.search(rb'"([^"]*)"\s*$', linea) or re.search(rb'(\S+)\s*$', linea)
            if not nombre:
                continue
            tipo, estado = imap.status(b'"' + nombre.group(1) + b'"', '(MESSAGES)')
            if tipo == 'OK' and estado and estado[0]:
                cuenta = re.search(rb'MESSAGES (\d+)', estado[0])
                total += int(cuenta.group(1)) if cuenta else 0
        return total


def imap_rechaza(usuario: str, clave: str) -> bool:
    try:
        with imaplib.IMAP4_SSL('127.0.0.1', PUERTO_IMAP, ssl_context=SIN_VERIFICAR, timeout=20) as imap:
            imap.login(usuario, clave)
    except imaplib.IMAP4.error:
        return True
    return False


def imap_anadir(usuario: str, clave: str, asunto: str) -> None:
    with imaplib.IMAP4_SSL('127.0.0.1', PUERTO_IMAP, ssl_context=SIN_VERIFICAR, timeout=20) as imap:
        imap.login(usuario, clave)
        mensaje = (f'From: {REMITENTE}\r\nTo: {usuario}\r\nSubject: {asunto}\r\n'
                   f'Message-ID: <{secrets.token_hex(8)}@remoto.example>\r\n\r\nHola.\r\n').encode()
        tipo, _ = imap.append('INBOX', None, imaplib.Time2Internaldate(time.time()), mensaje)
        assert tipo == 'OK', f'APPEND en el buzón de {usuario}: {tipo}'


def destinatario(rcpt: str) -> tuple:
    """Código de RCPT TO en el puerto 25, sin enviar nada.

    Cada consulta llena la caché del directorio del motor: recuerda 24 h que
    una dirección de buzón existe y 1 h que no (las listas no se guardan).
    Solo GET /api/reload la vacía.
    """
    with conectar_smtp(PUERTO_SMTP, 20) as smtp:
        smtp.ehlo('mx.remoto.example')
        smtp.mail(REMITENTE)
        codigo, texto = smtp.rcpt(rcpt)
        smtp.rset()
        return codigo, texto.decode(errors='replace')


def entregar(rcpt: str, asunto: str) -> None:
    """Entrega un mensaje por el puerto 25 (como un servidor de fuera); falla si se rechaza."""
    mensaje = (f'From: {REMITENTE}\r\nTo: {rcpt}\r\nSubject: {asunto}\r\n'
               f'Message-ID: <{secrets.token_hex(8)}@remoto.example>\r\n\r\nHola.\r\n')
    with conectar_smtp(PUERTO_SMTP, 30) as smtp:
        smtp.ehlo('mx.remoto.example')
        rechazados = smtp.sendmail(REMITENTE, [rcpt], mensaje)
        assert not rechazados, f'entrega a {rcpt} rechazada: {rechazados}'


def remitente_aceptado(usuario: str, clave: str, remitente: str) -> int:
    """Código de MAIL FROM en el 587 (STARTTLS) tras autenticarse; no envía nada."""
    with conectar_smtp(PUERTO_ENVIO, 20) as smtp:
        smtp.ehlo('cliente.remoto.example')
        smtp.starttls(context=SIN_VERIFICAR)
        smtp.ehlo('cliente.remoto.example')
        smtp.login(usuario, clave)
        codigo, _ = smtp.mail(remitente)
        smtp.rset()
        return codigo


# -- webmail

# El doble del panel: lo que el complemento mailway_cuentas (y los demás que
# preguntan al acceder) necesitan del panel de verdad, con sus mismas
# respuestas (server/src/modules/portal.ts). Qué buzón corresponde a cada cosa
# tecleada lo decide la prueba (PUT /_ensayo/cuentas), que también lee las
# peticiones recibidas (GET /_ensayo/peticiones); del token solo se anota si
# era el bueno. Es PHP porque lo sirve la propia imagen de Roundcube.
DOBLE_DEL_PANEL = r"""<?php
$cuentas = sys_get_temp_dir() . '/doble-cuentas.json';
$peticiones = sys_get_temp_dir() . '/doble-peticiones.jsonl';
$ruta = (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$metodo = $_SERVER['REQUEST_METHOD'];
$cuerpo = (string) file_get_contents('php://input');
$responder = static function (int $estado, array $datos): void {
    http_response_code($estado);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($datos, JSON_UNESCAPED_UNICODE);
};

if ($ruta === '/_ensayo/cuentas' && $metodo === 'PUT') {
    file_put_contents($cuentas, $cuerpo, LOCK_EX);
    return $responder(200, ['ok' => true]);
}
if ($ruta === '/_ensayo/peticiones' && $metodo === 'GET') {
    $lineas = is_file($peticiones) ? file($peticiones, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) : [];
    return $responder(200, ['peticiones' => array_map(static fn (string $l) => json_decode($l, true), $lineas)]);
}

$datos = json_decode($cuerpo, true);
$token = (string) getenv('MAILWAY_WEBMAIL_TOKEN');
$tokenValido = $token !== '' && hash_equals($token, (string) ($_SERVER['HTTP_X_MAILWAY_TOKEN'] ?? ''));
file_put_contents($peticiones, json_encode([
    'metodo' => $metodo,
    'ruta' => $ruta,
    'token' => $tokenValido,
    'user' => is_array($datos) ? ($datos['user'] ?? null) : null,
]) . "\n", FILE_APPEND | LOCK_EX);
if (!$tokenValido) {
    return $responder(401, ['error' => 'El token del webmail no es válido.', 'code' => 'webmail_token_invalid']);
}
$conocidas = json_decode((string) @file_get_contents($cuentas), true) ?: [];
$usuario = is_array($datos) ? mb_strtolower(trim((string) ($datos['user'] ?? ''))) : '';
if ($metodo === 'POST' && $ruta === '/api/webmail/cuenta') {
    if (!isset($conocidas[$usuario])) {
        return $responder(404, ['error' => 'No hay ningún buzón con esa dirección o ese usuario.', 'code' => 'not_found']);
    }
    return $responder(200, $conocidas[$usuario]);
}
if ($metodo === 'POST' && $ruta === '/api/webmail/acceso') {
    return $responder(200, ['permitido' => true]);
}
if ($metodo === 'POST' && $ruta === '/api/webmail/profile') {
    if (!isset($conocidas[$usuario])) {
        return $responder(404, ['error' => 'Buzón no encontrado.', 'code' => 'not_found']);
    }
    return $responder(200, ['name' => 'Titular de prueba', 'photo' => false]);
}
$responder(404, ['error' => 'Ruta no encontrada.', 'code' => 'not_found']);
"""

# Consulta a la base de Roundcube con el PHP del propio contenedor (la imagen
# no trae el cliente sqlite3): consulta y parámetros por la entrada estándar.
PHP_CONSULTA = r"""
$entrada = json_decode(stream_get_contents(STDIN), true);
$base = new PDO('sqlite:' . $argv[1]);
$base->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$base->setAttribute(PDO::ATTR_TIMEOUT, 20);
$consulta = $base->prepare($entrada['sql']);
$consulta->execute($entrada['parametros']);
echo json_encode(['filas' => $consulta->fetchAll(PDO::FETCH_ASSOC), 'id' => (int) $base->lastInsertId()]);
"""


def pedir_http(abridor, url: str, metodo: str = 'GET', datos: bytes | None = None, cabeceras: dict | None = None) -> tuple:
    """(estado, cabeceras, cuerpo) de una petición; un 3xx, 4xx o 5xx es una respuesta, no un error."""
    peticion = urllib.request.Request(url, data=datos, method=metodo, headers=cabeceras or {})
    try:
        with abridor.open(peticion, timeout=30) as respuesta:
            return respuesta.status, respuesta.headers, respuesta.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read().decode('utf-8', 'replace')


class Panel:
    """El doble del panel, visto desde la prueba (su puerto publicado en 127.0.0.1)."""

    def __init__(self):
        self.url = f'http://127.0.0.1:{PUERTO_PANEL}'
        self.abridor = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.vistas = 0

    def peticiones(self) -> list:
        estado, _, cuerpo = pedir_http(self.abridor, f'{self.url}/_ensayo/peticiones')
        assert estado == 200, f'el doble del panel respondió {estado} a /_ensayo/peticiones'
        return json.loads(cuerpo)['peticiones']

    def listo(self) -> bool:
        return isinstance(self.peticiones(), list)

    def cuentas(self, cuentas: dict) -> None:
        """Lo que contestará POST /api/webmail/cuenta a cada cosa tecleada (lo demás, 404)."""
        estado, _, _ = pedir_http(self.abridor, f'{self.url}/_ensayo/cuentas', 'PUT', json.dumps(cuentas).encode())
        assert estado == 200, f'el doble del panel respondió {estado} a /_ensayo/cuentas'

    def consultas_nuevas(self) -> list:
        """Lo tecleado en cada POST /api/webmail/cuenta recibido desde la última llamada, con su token comprobado."""
        todas = self.peticiones()
        nuevas, self.vistas = todas[self.vistas:], len(todas)
        cuenta = [p for p in nuevas if p['metodo'] == 'POST' and p['ruta'] == '/api/webmail/cuenta']
        assert all(p['token'] for p in cuenta), 'el complemento ha preguntado al panel sin el X-Mailway-Token correcto'
        return [p['user'] for p in cuenta]


class SinRedirecciones(urllib.request.HTTPRedirectHandler):
    """El 302 del acceso se comprueba; no se sigue."""

    def redirect_request(self, *argumentos, **opciones):
        return None


class Sesion:
    """Un navegador frente al webmail: sus cookies y lo que ve con ellas."""

    def __init__(self, url: str):
        self.url = url
        self.abridor = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            SinRedirecciones())
        self.estado = 0
        self.destino = ''
        self.token = ''

    def pedir(self, consulta: str, formulario: dict | None = None, cabeceras: dict | None = None) -> tuple:
        datos = None if formulario is None else urllib.parse.urlencode(formulario).encode()
        return pedir_http(self.abridor, f'{self.url}/?{consulta}', 'GET' if datos is None else 'POST', datos, cabeceras)

    def entrar(self, usuario: str, clave: str) -> 'Sesion':
        """El formulario de acceso, como un navegador: la página (cookie y _token) y su envío."""
        estado, _, pagina = self.pedir('_task=login')
        campo = re.search(r'name="_token" value="([^"]+)"', pagina)
        assert estado == 200 and campo, f'la página de acceso del webmail respondió {estado} y sin _token'
        self.estado, cabeceras, _ = self.pedir('_task=login', {
            '_token': campo.group(1), '_task': 'login', '_action': 'login', '_timezone': 'Europe/Madrid',
            '_url': '', '_user': usuario, '_pass': clave})
        self.destino = cabeceras.get('Location') or ''
        # Con el acceso, Roundcube da el token de la sesión nueva en la redirección.
        token = re.search(r'[?&]_token=([A-Za-z0-9]+)', self.destino)
        self.token = token.group(1) if token else ''
        return self

    @property
    def dentro(self) -> bool:
        return self.estado == 302 and '_task=mail' in self.destino

    def contactos(self) -> list:
        """Nombres de la libreta personal que ve la sesión (la lista que pide la página de contactos)."""
        estado, _, cuerpo = self.pedir('_task=addressbook&_action=list&_source=0&_remote=1',
                                       cabeceras={'X-Roundcube-Request': self.token})
        assert estado == 200, f'la libreta de direcciones respondió {estado}'
        ordenes = json.loads(cuerpo).get('exec', '')
        return [json.loads(f'"{nombre}"') for nombre in re.findall(r'add_contact_row\("\d+",\{"name":"((?:[^"\\]|\\.)*)"', ordenes)]

    def identidad(self, identidad: int) -> str:
        """El formulario de una identidad: Roundcube solo lo rellena si es del usuario de la sesión."""
        estado, _, cuerpo = self.pedir(f'_task=settings&_action=edit-identity&_iid={identidad}&_framed=1')
        assert estado == 200, f'el formulario de la identidad respondió {estado}'
        return cuerpo


class Webmail:
    """El Roundcube de la prueba: su puerto publicado y su base de datos."""

    def __init__(self):
        self.url = f'http://127.0.0.1:{PUERTO_WEBMAIL}'

    def listo(self) -> bool:
        estado, _, pagina = Sesion(self.url).pedir('_task=login')
        return estado == 200 and 'name="_token"' in pagina

    def entrar(self, usuario: str, clave: str) -> Sesion:
        return Sesion(self.url).entrar(usuario, clave)

    def sql(self, consulta: str, *parametros) -> dict:
        """Una consulta a la base SQLite de Roundcube: { filas, id (el de la última fila insertada) }."""
        resultado = subprocess.run(
            ['docker', 'exec', '-i', CONTENEDOR_WEBMAIL, 'php', '-r', PHP_CONSULTA, BASE_WEBMAIL],
            input=json.dumps({'sql': consulta, 'parametros': list(parametros)}), text=True, capture_output=True)
        if resultado.returncode != 0:
            raise AssertionError(f'consulta a la base de Roundcube: {(resultado.stderr or resultado.stdout).strip()[-400:]}')
        return json.loads(resultado.stdout)

    def filas(self, consulta: str, *parametros) -> list:
        return self.sql(consulta, *parametros)['filas']

    def usuarios(self) -> dict:
        """{ user_id: username } de la tabla users."""
        return {fila['user_id']: fila['username'] for fila in self.filas('SELECT user_id, username FROM users')}

    def volcado(self, sin: tuple = ()) -> str:
        """users, identities y contacts enteras (menos las columnas de «sin»), para comprobar que nada las ha tocado."""
        tablas = {}
        for tabla, clave in (('users', 'user_id'), ('identities', 'identity_id'), ('contacts', 'contact_id')):
            tablas[tabla] = [{columna: valor for columna, valor in fila.items() if columna not in sin}
                             for fila in self.filas(f'SELECT * FROM {tabla} ORDER BY {clave}')]
        return json.dumps(tablas, ensure_ascii=False, sort_keys=True)


class Prueba:
    def __init__(self):
        self.clave_admin = secrets.token_hex(24)
        self.clave = 'Principal ' + secrets.token_urlsafe(12)
        self.clave_app = 'App ' + secrets.token_urlsafe(12)
        self.clave_nueva = 'Nueva ' + secrets.token_urlsafe(12)
        self.clave_eva = 'Eva ' + secrets.token_urlsafe(12)
        self.clave_erronea = 'Otra ' + secrets.token_urlsafe(12)
        self.token_webmail = secrets.token_hex(24)
        # 24 caracteres, como ROUNDCUBE_DES_KEY.
        self.clave_sesiones = secrets.token_hex(12)
        ocultar(self.clave_admin, self.clave, self.clave_app, self.clave_nueva, self.clave_eva,
                self.clave_erronea, self.token_webmail, self.clave_sesiones)
        self.motor = Motor(self.clave_admin)
        self.panel = Panel()
        self.webmail = Webmail()
        self.mensajes = 0
        self.red_creada = False
        self.carpeta: str | None = None
        # Por titular: su fila de Roundcube (user_id), su identidad, su firma y su contacto.
        self.en_webmail: dict = {}

    def paso(self, texto: str) -> None:
        registrar(f'== {texto}')

    def ok(self, texto: str) -> None:
        registrar(f'OK: {texto}')

    def arrancar(self) -> None:
        self.paso('Contenedor desechable de Stalwart v0.15.5')
        opciones = ['-e', f'STALWART_ADMIN_PASSWORD={self.clave_admin}',
                    '-p', f'127.0.0.1:{PUERTO_API}:8080', '-p', f'127.0.0.1:{PUERTO_SMTP}:25',
                    '-p', f'127.0.0.1:{PUERTO_ENVIO}:587', '-p', f'127.0.0.1:{PUERTO_IMAP}:993']
        if sin_red_por_defecto():
            docker('network', 'create', RED_PROPIA)
            self.red_creada = True
            opciones += ['--network', RED_PROPIA]
            registrar(f'Docker sin la red «bridge» por defecto: se usa la red temporal {RED_PROPIA}.')
        orden: list = []
        if sin_ipv6():
            # Lo mismo que el entrypoint.sh de la imagen, con los puertos en IPv4.
            opciones += ['--entrypoint', '/bin/sh']
            orden = ['-c', '/usr/local/bin/stalwart --init /opt/stalwart'
                           ' && sed -i "s/\\[::\\]/0.0.0.0/" /opt/stalwart/etc/config.toml'
                           ' && exec /usr/local/bin/stalwart --config /opt/stalwart/etc/config.toml']
            registrar('Núcleo sin IPv6: el motor escuchará en 0.0.0.0.')
        docker('run', '-d', '--name', CONTENEDOR, *opciones, IMAGEN, *orden)
        # El webmail tarda en estar listo (copia Roundcube y crea su base): arranca mientras lo hace el motor.
        self.arrancar_webmail()
        # Sin salida a Internet el primer arranque espera a que falle la descarga del webadmin (~1 min).
        esperar(self.motor.listo, 'la API de gestión del motor', segundos=240)
        self.ok('la API de gestión responde.')

    def ip(self, contenedor: str) -> str:
        """IP del contenedor en la red de Docker de la prueba."""
        ip = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', contenedor).stdout.split()
        assert ip, f'el contenedor {contenedor} no tiene IP'
        return ip[0]

    def arrancar_webmail(self) -> None:
        """El doble del panel y el Roundcube de deploy/docker-compose.mail.yml, frente al motor de la prueba."""
        imagen, variables, montajes = servicio_webmail()
        red = ['--network', RED_PROPIA] if self.red_creada else []
        # El doble del panel: el servidor integrado de PHP de la misma imagen, con el guion en un fichero temporal.
        self.carpeta = tempfile.mkdtemp(prefix='mw-prueba-cambio-')
        guion = os.path.join(self.carpeta, 'panel.php')
        with open(guion, 'w', encoding='utf-8') as fichero:
            fichero.write(DOBLE_DEL_PANEL)
        os.chmod(guion, 0o644)
        docker('run', '-d', '--name', CONTENEDOR_PANEL, *red,
               '-e', f'MAILWAY_WEBMAIL_TOKEN={self.token_webmail}',
               '-v', f'{guion}:/ensayo/panel.php:ro', '-p', f'127.0.0.1:{PUERTO_PANEL}:{PUERTO_PANEL_INTERNO}',
               '--entrypoint', 'php', imagen, '-S', f'0.0.0.0:{PUERTO_PANEL_INTERNO}', '/ensayo/panel.php')
        # Lo de cada instalación: la clave de las sesiones, el panel (el doble) y su secreto compartido.
        variables.update({
            'ROUNDCUBEMAIL_DES_KEY': self.clave_sesiones,
            'MAILWAY_PANEL_INTERNAL_URL': f'http://mailway-panel:{PUERTO_PANEL_INTERNO}',
            'MAILWAY_WEBMAIL_TOKEN': self.token_webmail,
        })
        opciones: list = []
        for nombre, valor in variables.items():
            opciones += ['-e', f'{nombre}={valor}']
        for origen, destino in montajes:
            opciones += ['-v', f'{os.path.join(DEPLOY, origen)}:{destino}:ro']
        # Como extra_hosts en el compose: mailway-mail es el motor (aquí, el de la prueba).
        docker('run', '-d', '--name', CONTENEDOR_WEBMAIL, *red,
               '--add-host', f'mailway-mail:{self.ip(CONTENEDOR)}',
               '--add-host', f'mailway-panel:{self.ip(CONTENEDOR_PANEL)}',
               *opciones, '-p', f'127.0.0.1:{PUERTO_WEBMAIL}:80', imagen)
        registrar(f'Webmail: {imagen} con {len(montajes)} montajes de deploy/roundcube y los complementos del compose '
                  f'({variables["ROUNDCUBEMAIL_PLUGINS"]}).')

    def esperar_webmail(self) -> None:
        esperar(self.panel.listo, 'el doble del panel', segundos=60)
        esperar(self.webmail.listo, 'la página de acceso del webmail', segundos=240)

    def esperar_mensajes(self, usuario: str, clave: str, cuantos: int, que: str) -> int:
        def contar():
            total = imap_total(usuario, clave)
            return total if total >= cuantos else None

        total = esperar(contar, f'{cuantos} mensajes en el buzón ({que})')
        assert total == cuantos, f'se esperaban {cuantos} mensajes y hay {total}'
        return total

    # -- 1

    def preparar(self) -> None:
        self.paso('1. Preparación')
        m = self.motor
        for dominio in (VIEJO, TRAMPA):
            m.crear('domain', dominio, description=dominio)
            m.ensure_dkim(dominio)
        m.recargar()
        app = f'$app$movil${cifrar(self.clave_app)}'
        m.crear('individual', ANA_V, secrets=[cifrar(self.clave), app], emails=[ANA_V], roles=['user'])
        m.crear('list', INFO_V, emails=[INFO_V], members=[ANA_V])
        self.id_info = m.principal(INFO_V)['id']
        imap_anadir(ANA_V, self.clave, 'Correo antiguo 1')
        imap_anadir(ANA_V, self.clave, 'Correo antiguo 2')
        entregar(ANA_V, 'Entrante antes del cambio')
        self.mensajes = self.esperar_mensajes(ANA_V, self.clave, 3, 'dos con APPEND y uno por el 25')
        self.ok('viejo.test y viejo.test.ejemplo con DKIM, ana con contraseña y contraseña de aplicación, '
                'la lista info y 3 mensajes en el buzón.')

    # -- 2

    def pre_recepcion(self) -> None:
        self.paso('2. Dominio nuevo y pre-recepción')
        m = self.motor
        m.crear('domain', NUEVO, description=NUEVO)
        m.ensure_dkim(NUEVO)
        m.recargar()
        # Alguien escribe a la dirección nueva antes de tiempo: el motor guarda que no existe.
        codigo, texto = destinatario(ANA_N)
        assert 500 <= codigo < 600, f'RCPT TO:<{ANA_N}> antes de añadirla debería rechazarse: {codigo} {texto}'
        # Los errores en los que se apoya el driver: dominio sin dar de alta y dirección de otro.
        r = m.patch(ANA_V, [{'action': 'set', 'field': 'emails', 'value': [ANA_V, 'ana@otro.test']}])
        assert r.get('error') == 'notFound' and r.get('item') == 'otro.test', r
        r = m.patch(ANA_V, [{'action': 'set', 'field': 'emails', 'value': [ANA_V, INFO_V]}])
        assert r.get('error') == 'fieldAlreadyExists', r
        assert m.direcciones(m.principal(ANA_V)) == [ANA_V], 'un PATCH rechazado no cambia nada'
        assert m.set_addresses(ANA_V, add=[ANA_N]) == [ANA_V, ANA_N]
        assert m.set_addresses(INFO_V, add=[INFO_N]) == [INFO_V, INFO_N]
        # Sin recargar, la caché sigue diciendo que no existe: por eso reloadDirectory.
        codigo, texto = destinatario(ANA_N)
        assert 500 <= codigo < 600, f'sin recargar, la caché debería seguir rechazando {ANA_N}: {codigo} {texto}'
        m.recargar()
        codigo, texto = destinatario(ANA_N)
        assert codigo == 250, f'tras recargar, RCPT TO:<{ANA_N}> debería aceptarse: {codigo} {texto}'
        assert m.direcciones(m.principal(ANA_V)) == [ANA_V, ANA_N]
        self.ok('nuevo.test con DKIM; ana e info tienen las dos direcciones (la principal sigue siendo la vieja) '
                f'y la recarga no da errores. {ANA_N}, consultada antes de añadirla, se rechaza hasta recargar y '
                'después se acepta. Un dominio sin dar de alta da notFound con item y una dirección de otro, '
                'fieldAlreadyExists.')

    # -- 3

    def recibe_en_las_dos(self) -> None:
        self.paso('3. Recibe en las dos direcciones')
        for rcpt in (ANA_N, ANA_V, INFO_N):
            entregar(rcpt, f'Entrante a {rcpt} durante el cambio')
        self.mensajes = self.esperar_mensajes(ANA_V, self.clave, self.mensajes + 3, 'ana@ de los dos dominios e info@nuevo')
        self.ok('las entregas a ana@nuevo.test, ana@viejo.test e info@nuevo.test se aceptan y llegan al buzón de ana.')

    # -- 4

    def pasar(self) -> None:
        self.paso('4. Pasar')
        m = self.motor
        assert m.set_addresses(ANA_V, primary=ANA_N) == [ANA_N, ANA_V]
        extra = [d for d in m.direcciones(m.principal(INFO_V)) if d not in (INFO_N, INFO_V)]
        assert m.rename_principal(INFO_V, INFO_N, INFO_V, [INFO_N, INFO_V, *extra]) == 'renombrado'
        m.recargar()
        assert m.direcciones(m.principal(ANA_V))[0] == ANA_N, 'la dirección nueva es la principal'
        info = m.principal(INFO_N)
        assert info and info['id'] == self.id_info, 'la lista conserva su número'
        assert m.direcciones(info) == [INFO_N, INFO_V]
        assert m.principal(INFO_V) is None
        self.ok('ana tiene [ana@nuevo.test, ana@viejo.test]; la lista es info@nuevo.test con las dos direcciones '
                '(un solo PATCH con nombre y direcciones) y conserva su número.')

    # -- 5

    def envia_como_la_nueva(self) -> None:
        self.paso('5. Con el usuario viejo, remitente nuevo')
        self.mensajes = imap_total(ANA_V, self.clave)
        assert imap_total(ANA_V, self.clave_app) == self.mensajes
        codigo = remitente_aceptado(ANA_V, self.clave, ANA_N)
        assert codigo == 250, f'MAIL FROM:<{ANA_N}> con el usuario viejo: {codigo}'
        codigo = remitente_aceptado(ANA_V, self.clave, f'otra@{NUEVO}')
        assert 500 <= codigo < 600, f'MAIL FROM:<otra@{NUEVO}> debería rechazarse: {codigo}'
        self.ok('IMAP con ana@viejo.test (contraseña y contraseña de aplicación); en el 587 envía como '
                f'{ANA_N} (250) y no como otra@{NUEVO} (5xx).')

    # -- 6

    def webmail_antes(self) -> None:
        self.paso('6. Webmail antes de actualizar dispositivos')
        m, w = self.motor, self.webmail
        self.esperar_webmail()
        # Un segundo buzón para el webmail: el de quien entrará después tecleando su dirección nueva.
        m.crear('individual', EVA_V, secrets=[cifrar(self.clave_eva)], emails=[EVA_V], roles=['user'])
        # Lo que contesta el panel a estas alturas. Ana, a mitad del cambio: su dirección ya es la nueva y su
        # usuario del motor, el de siempre. Eva no ha entrado en el webmail desde antes del cambio.
        ana = {'login': ANA_V, 'email': ANA_N, 'anteriores': [], 'otrasDirecciones': [ANA_V]}
        eva = {'login': EVA_V, 'email': EVA_V, 'anteriores': [], 'otrasDirecciones': []}
        self.panel.cuentas({ANA_V: ana, ANA_N: ana, EVA_V: eva})
        self.panel.consultas_nuevas()
        for quien, tecleado, usuario, clave in (('ana', ANA_N, ANA_V, self.clave), ('eva', EVA_V, EVA_V, self.clave_eva)):
            sesion = w.entrar(tecleado, clave)
            assert sesion.dentro, f'{tecleado} debería entrar en el webmail: {sesion.estado} {sesion.destino}'
            consultas = self.panel.consultas_nuevas()
            assert consultas == [tecleado], f'el complemento debería preguntar al panel una vez por {tecleado}: {consultas}'
            filas = w.filas('SELECT user_id FROM users WHERE username = ?', usuario)
            assert len(filas) == 1, f'Roundcube debería tener una fila de {usuario}: {w.usuarios()}'
            fila = filas[0]['user_id']
            identidades = w.filas('SELECT identity_id FROM identities WHERE user_id = ? AND del = 0', fila)
            assert len(identidades) == 1, f'{usuario} debería tener una identidad: {identidades}'
            identidad = identidades[0]['identity_id']
            # Lo que el titular tiene solo en Roundcube: una firma y un contacto.
            firma, contacto = f'Firma de {quien}, la de siempre', f'Cliente de {quien}'
            correo = f'cliente-de-{quien}@remoto.example'
            w.sql('UPDATE identities SET signature = ? WHERE identity_id = ?', firma, identidad)
            w.sql('INSERT INTO contacts (user_id, changed, del, name, email, firstname, surname, vcard, words)'
                  " VALUES (?, datetime('now'), 0, ?, ?, '', '', ?, ?)", fila, contacto, correo,
                  f'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{contacto}\r\nEMAIL;TYPE=INTERNET:{correo}\r\nEND:VCARD',
                  f'{contacto} {correo}'.lower())
            assert sesion.contactos() == [contacto], f'la sesión de {usuario} debería ver su contacto: {sesion.contactos()}'
            assert firma in sesion.identidad(identidad), f'la sesión de {usuario} debería ver su firma'
            self.en_webmail[quien] = {'fila': fila, 'identidad': identidad, 'firma': firma, 'contacto': contacto}
        ana, eva = self.en_webmail['ana'], self.en_webmail['eva']
        assert w.usuarios() == {ana['fila']: ANA_V, eva['fila']: EVA_V}, w.usuarios()
        correos = {i['identity_id']: i['email'] for i in w.filas('SELECT identity_id, email FROM identities')}
        assert correos == {ana['identidad']: ANA_N, eva['identidad']: EVA_V}, correos
        self.ok(f'tecleando {ANA_N}, ana entra con su usuario del motor ({ANA_V}) y su identidad pasa a la dirección '
                f'nueva; eva entra como {EVA_V}. Cada fila de Roundcube tiene su contacto y su firma, y su sesión los ve.')

    # -- 7

    def renombrar(self) -> None:
        self.paso('7. Renombrar el buzón (actualizar dispositivos)')
        m = self.motor
        antes = m.principal(ANA_V)
        assert m.rename_principal(ANA_V, ANA_N, ANA_N) == 'renombrado'
        despues = m.principal(ANA_N)
        assert despues and despues['id'] == antes['id'], 'el número interno se conserva'
        assert m.principal(ANA_V) is None
        assert imap_total(ANA_N, self.clave) >= self.mensajes, 'el correo se conserva'
        assert imap_total(ANA_N, self.clave_app) >= self.mensajes, 'la contraseña de aplicación se conserva'
        assert imap_rechaza(ANA_V, self.clave), 'el usuario viejo ya no entra'
        codigo = remitente_aceptado(ANA_N, self.clave_app, ANA_V)
        assert codigo == 250, f'MAIL FROM:<{ANA_V}> con el usuario nuevo: {codigo}'
        # Reintento tras una caída: notFound con item = nombre viejo, y el nuevo tiene la dirección.
        r = m.patch(ANA_V, [{'action': 'set', 'field': 'name', 'value': ANA_N}])
        assert r.get('error') == 'notFound' and r.get('item') == ANA_V, r
        assert m.rename_principal(ANA_V, ANA_N, ANA_N) == 'ya_hecho'
        # Nombre ocupado por otro principal.
        r = m.patch(INFO_N, [{'action': 'set', 'field': 'name', 'value': ANA_N}])
        assert r.get('error') == 'fieldAlreadyExists', r
        self.ok('sin recargar, ana@nuevo.test conserva el número y el correo y entra con las dos contraseñas; '
                'ana@viejo.test ya no entra; sigue enviando como ana@viejo.test; repetir el renombrado es '
                'idempotente y un nombre ocupado da fieldAlreadyExists.')

    # -- 8

    def webmail_despues(self) -> None:
        self.paso('8. Webmail tras actualizar dispositivos')
        m, w = self.motor, self.webmail
        ana, eva = self.en_webmail['ana'], self.en_webmail['eva']
        # Eva también actualiza: el mismo renombrado, con las direcciones en el mismo PATCH.
        assert m.rename_principal(EVA_V, EVA_N, EVA_N, [EVA_N]) == 'renombrado'
        # Lo que contesta ahora el panel, se teclee la dirección anterior o la nueva.
        self.panel.cuentas({tecleado: {'login': nuevo, 'email': nuevo, 'anteriores': [viejo], 'otrasDirecciones': [viejo]}
                            for viejo, nuevo in ((ANA_V, ANA_N), (EVA_V, EVA_N)) for tecleado in (viejo, nuevo)})
        self.panel.consultas_nuevas()
        assert w.usuarios() == {ana['fila']: ANA_V, eva['fila']: EVA_V}, \
            f'las filas de Roundcube deberían seguir con el usuario anterior: {w.usuarios()}'

        # Quien conoce la dirección pero no la contraseña no entra ni cambia nada.
        antes = w.volcado()
        for tecleado in (ANA_N, ANA_V):
            sesion = w.entrar(tecleado, self.clave_erronea)
            assert sesion.estado == 401 and not sesion.dentro, \
                f'con una contraseña errónea no se debería entrar (tecleando {tecleado}): {sesion.estado} {sesion.destino}'
            # El complemento sí ha traducido lo tecleado: el intento ha llegado al motor con el usuario vigente.
            consultas = self.panel.consultas_nuevas()
            assert consultas == [tecleado], f'el complemento debería preguntar al panel por {tecleado}: {consultas}'
            assert w.volcado() == antes, \
                (f'con una contraseña errónea (tecleando {tecleado}) la base de Roundcube ha cambiado sin '
                 f'autenticar: las filas de users son ahora {w.usuarios()}')

        # Con la contraseña correcta: ana teclea su dirección anterior; eva, la nueva.
        apartada_ana = self.comprobar_traslado(ana, ANA_V, self.clave, ANA_V, ANA_N)
        apartada_eva = self.comprobar_traslado(eva, EVA_N, self.clave_eva, EVA_V, EVA_N)
        assert w.usuarios() == {ana['fila']: ANA_N, apartada_ana: f'{ANA_N}#apartado-{apartada_ana}',
                                eva['fila']: EVA_N, apartada_eva: f'{EVA_N}#apartado-{apartada_eva}'}, w.usuarios()

        # Un segundo acceso (ahora con la dirección nueva) no cambia nada más: solo la fecha del último acceso.
        antes = w.volcado(sin=('last_login',))
        sesion = w.entrar(ANA_N, self.clave)
        assert sesion.dentro, f'el segundo acceso de ana debería entrar: {sesion.estado} {sesion.destino}'
        assert w.volcado(sin=('last_login',)) == antes, \
            f'el segundo acceso ha cambiado la base de Roundcube: las filas de users son ahora {w.usuarios()}'
        assert sesion.contactos() == [ana['contacto']], f'la sesión del segundo acceso: {sesion.contactos()}'
        registro = docker('logs', CONTENEDOR_WEBMAIL, comprobar=False)
        avisos = [linea for linea in (registro.stdout + registro.stderr).splitlines() if 'mailway_cuentas:' in linea]
        assert not avisos, f'el complemento ha escrito en el registro de errores de Roundcube: {avisos[-3:]}'
        self.ok('con una contraseña errónea (tecleando la dirección nueva o la anterior) no se entra y users, '
                'identities y contacts quedan idénticas. Con la correcta, la fila de ana (tecleando la dirección '
                'anterior) y la de eva (tecleando la nueva) pasan al usuario vigente con su user_id, su contacto, su '
                'firma y la identidad en la dirección vigente; la sesión abierta ve esos datos; la fila que '
                'Roundcube acababa de crear queda apartada (#apartado-<id>) y no se borra nada. Un segundo acceso '
                'no cambia nada más.')

    def comprobar_traslado(self, datos: dict, tecleado: str, clave: str, anterior: str, vigente: str) -> int:
        """Un acceso correcto tras el cambio de usuario; devuelve el user_id de la fila que queda apartada."""
        w = self.webmail
        sin_fecha = lambda fila: {columna: valor for columna, valor in fila.items() if columna != 'changed'}  # noqa: E731
        antes = w.usuarios()
        identidad_antes = w.filas('SELECT * FROM identities WHERE identity_id = ?', datos['identidad'])[0]
        totales_antes = [w.filas(f'SELECT COUNT(*) AS n FROM {tabla}')[0]['n'] for tabla in ('identities', 'contacts')]
        assert antes[datos['fila']] == anterior, antes

        sesion = w.entrar(tecleado, clave)
        assert sesion.dentro, f'{tecleado} debería entrar con la contraseña correcta: {sesion.estado} {sesion.destino}'
        consultas = self.panel.consultas_nuevas()
        assert consultas == [tecleado], f'el complemento debería preguntar al panel una vez por {tecleado}: {consultas}'

        # La fila de siempre lleva ahora el usuario vigente y conserva su user_id.
        despues = w.usuarios()
        assert despues[datos['fila']] == vigente, \
            f'la fila {datos["fila"]} de {anterior} debería llamarse {vigente}: {despues}'
        # La que Roundcube ha creado en este acceso para el usuario vigente queda apartada, no borrada.
        creadas = sorted(set(despues) - set(antes))
        assert len(creadas) == 1 and despues[creadas[0]] == f'{vigente}#apartado-{creadas[0]}', \
            f'la fila creada en este acceso debería quedar apartada: {despues}'
        apartada = creadas[0]
        resto = lambda filas: {fila: nombre for fila, nombre in filas.items() if fila not in (datos['fila'], apartada)}  # noqa: E731
        assert resto(despues) == resto(antes), f'las filas de otros buzones no deberían cambiar: {despues}'
        # Sus datos siguen con ella, y la identidad, ya con la dirección vigente.
        contactos = [c['name'] for c in w.filas('SELECT name FROM contacts WHERE user_id = ? AND del = 0', datos['fila'])]
        assert contactos == [datos['contacto']], f'los contactos de la fila trasladada: {contactos}'
        identidad = w.filas('SELECT * FROM identities WHERE identity_id = ?', datos['identidad'])[0]
        assert sin_fecha(identidad) == dict(sin_fecha(identidad_antes), email=vigente), \
            f'la identidad debería conservarlo todo y tener la dirección vigente: {identidad}'
        assert identidad['user_id'] == datos['fila'] and identidad['signature'] == datos['firma']
        # Nada borrado: la apartada tiene la identidad que le creó Roundcube y ningún contacto.
        totales = [w.filas(f'SELECT COUNT(*) AS n FROM {tabla}')[0]['n'] for tabla in ('identities', 'contacts')]
        assert totales == [totales_antes[0] + 1, totales_antes[1]], f'identidades y contactos: {totales_antes} → {totales}'
        assert w.filas('SELECT COUNT(*) AS n FROM identities WHERE user_id = ?', apartada)[0]['n'] == 1
        # La sesión que se acaba de abrir es la de la fila trasladada: ve su contacto y su identidad.
        vistos = sesion.contactos()
        assert vistos == [datos['contacto']], \
            f'la sesión de {vigente} debería ver el contacto de la fila trasladada y ve {vistos}: se ha quedado en otra fila'
        assert datos['firma'] in sesion.identidad(datos['identidad']), \
            f'la sesión de {vigente} debería ver la identidad de la fila trasladada, con su firma'
        return apartada

    # -- 9

    def cambiar_contrasena(self) -> None:
        self.paso('9. Usuario nuevo y cambio de contraseña')
        m = self.motor
        r = m.patch(ANA_N, [{'action': 'addItem', 'field': 'secrets', 'value': cifrar(self.clave_nueva)}])
        assert 'error' not in r, r
        assert imap_total(ANA_N, self.clave_nueva) >= self.mensajes
        assert imap_total(ANA_N, self.clave_app) >= self.mensajes
        self.ok('entra con la contraseña nueva y la de aplicación sigue valiendo.')

    # -- 10

    def baja(self) -> None:
        self.paso('10. Baja de viejo.test')
        m = self.motor
        # La recarga del paso 4 vació la caché: esta consulta guarda que ana@viejo.test existe.
        codigo, texto = destinatario(ANA_V)
        assert codigo == 250, f'RCPT TO:<{ANA_V}> antes de la baja: {codigo} {texto}'
        assert m.set_addresses(ANA_N, remove=[ANA_V]) == [ANA_N]
        assert m.set_addresses(INFO_N, remove=[INFO_V]) == [INFO_N]
        codigo, texto = destinatario(ANA_V)
        assert codigo == 250, f'sin recargar, la caché debería seguir aceptando {ANA_V}: {codigo} {texto}'
        m.recargar()
        # Con el dominio aún dado de alta: el rechazo es por la dirección quitada, no por el dominio.
        codigo, texto = destinatario(ANA_V)
        assert 500 <= codigo < 600 and 'does not exist' in texto, \
            f'tras quitarla y recargar, RCPT TO:<{ANA_V}> debería rechazarse por no existir: {codigo} {texto}'
        r = m.api('DELETE', f'/api/principal/{VIEJO}')
        assert 'error' not in r, r
        ids = m.remove_dkim(VIEJO)
        assert ids == [f'ed25519-{VIEJO}', f'rsa-{VIEJO}'], ids
        claves = m.claves_firma()
        assert not any(k.startswith((f'signature.rsa-{VIEJO}.', f'signature.ed25519-{VIEJO}.'))
                       and not k.startswith((f'signature.rsa-{TRAMPA}.', f'signature.ed25519-{TRAMPA}.'))
                       for k in claves), 'quedan claves de viejo.test'
        for id_ in (f'rsa-{TRAMPA}', f'ed25519-{TRAMPA}', f'rsa-{NUEVO}', f'ed25519-{NUEVO}'):
            assert claves.get(f'signature.{id_}.domain'), f'se ha borrado {id_}'
            assert claves.get(f'signature.{id_}.private-key'), f'se ha borrado la clave de {id_}'
        m.recargar()
        codigo, texto = destinatario(ANA_V)
        assert 500 <= codigo < 600, f'RCPT TO:<{ANA_V}> debería rechazarse: {codigo} {texto}'
        entregar(INFO_N, 'A la lista tras la baja')
        self.mensajes = self.esperar_mensajes(ANA_N, self.clave_nueva, self.mensajes + 1, 'info@nuevo tras la baja')
        self.ok(f'{ANA_V} se sigue aceptando hasta recargar y después se rechaza por no existir; sin '
                f'direcciones viejas, dominio borrado y solo sus claves DKIM ({", ".join(ids)}); las de '
                f'{TRAMPA} y {NUEVO} siguen y la recarga no da errores. RCPT TO:<{ANA_V}> → {codigo} {texto}; '
                f'ana@nuevo.test entra y la lista le sigue entregando.')

    # -- diagnóstico y limpieza

    def diagnostico(self) -> None:
        r = docker('logs', '--tail', '60', CONTENEDOR, comprobar=False)
        registrar(f'--- docker logs {CONTENEDOR}\n{r.stdout}{r.stderr}')
        # El motor escribe sus eventos (rechazos, límites, bloqueos) en su propio fichero.
        r = docker('exec', CONTENEDOR, 'sh', '-c', 'tail -n 60 /opt/stalwart/logs/*', comprobar=False)
        registrar(f'--- registro del motor\n{r.stdout}{r.stderr}')
        # El webmail escribe su registro de errores (también el de los complementos) en la salida del contenedor.
        r = docker('logs', '--tail', '40', CONTENEDOR_WEBMAIL, comprobar=False)
        registrar(f'--- docker logs {CONTENEDOR_WEBMAIL}\n{r.stdout}{r.stderr}')
        try:
            registrar(f'--- filas de users en Roundcube: {self.webmail.usuarios()}')
            registrar(f'--- últimas peticiones al doble del panel: {self.panel.peticiones()[-12:]}')
        except Exception as error:  # noqa: BLE001 — el diagnóstico no debe tapar el fallo
            registrar(f'--- sin datos del webmail: {error}')

    def limpiar(self) -> None:
        # Con -v: los volúmenes anónimos de los contenedores (el de datos del motor) se van con ellos.
        for contenedor in (CONTENEDOR_WEBMAIL, CONTENEDOR_PANEL, CONTENEDOR):
            docker('rm', '-f', '-v', contenedor, comprobar=False)
        if self.red_creada:
            docker('network', 'rm', RED_PROPIA, comprobar=False)
        if self.carpeta:
            shutil.rmtree(self.carpeta, ignore_errors=True)


def main() -> int:
    comprobar_entorno()
    prueba = Prueba()
    try:
        prueba.arrancar()
        prueba.preparar()
        prueba.pre_recepcion()
        prueba.recibe_en_las_dos()
        prueba.pasar()
        prueba.envia_como_la_nueva()
        prueba.webmail_antes()
        prueba.renombrar()
        prueba.webmail_despues()
        prueba.cambiar_contrasena()
        prueba.baja()
        registrar('OK: cambio de dominio comprobado con Stalwart v0.15.5 y Roundcube reales.')
        return 0
    except BaseException as error:
        lineas = [f.lineno for f in traceback.extract_tb(error.__traceback__) if f.filename == __file__]
        donde = f' (línea {lineas[-1]})' if lineas else ''
        registrar(f'FALLO: {type(error).__name__}: {error}{donde}')
        prueba.diagnostico()
        return 1
    finally:
        prueba.limpiar()


if __name__ == '__main__':
    sys.exit(main())
