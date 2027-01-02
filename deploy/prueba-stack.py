#!/usr/bin/env python3
"""Prueba de la pila de correo con contenedores reales (CI, máquina desechable).

Monta con el instalador (deploy/instalar.sh --actualizar) el motor, Roundcube
y el extractor del certificado (perfil «tls») con la topología de
deploy/docker-compose.mail.yml: red interna con subred fija, red skyway-edge y
un Traefik de Skyway simulado del que solo se usa su volumen de certificados
(acme.json con certificados de laboratorio). Modos:

  --motor stalwart-0.15   la pila con Stalwart 0.15 (las instalaciones de
                          antes de la 0.16): además, el extractor sustituye al
                          volcado antiguo (migra su carpeta, retira las claves
                          de otros dominios y deja solo el par del servidor).
  --motor stalwart-0.16   una instalación con Stalwart 0.16: primer
                          arranque («bootstrap»), ajustes de Mailway con la
                          herramienta del motor del panel (simulada:
                          deploy/prueba-panel-motor.js), sin la cuenta admin@
                          del primer arranque, registro en docker logs, el 587
                          con STARTTLS y, con un Traefik real, las rutas del
                          nombre del servidor de correo (solo lo que necesitan
                          los programas de correo; la administración y el
                          autoservicio del motor, 403).
  --motor stalwart-1      lo mismo con Stalwart 1.x, el motor de las
                          instalaciones nuevas (sus ajustes con los nombres de
                          la 1.x: la IP real por X-Forwarded-For con un salto y
                          el TLS implícito de cada escucha).
  --bulwark               la de --motor (stalwart-1 si no se indica, o
                          stalwart-0.16) con Bulwark, que la instalación activa
                          sola (activo por defecto con la 0.16 y la 1.x)
                          y «instalar.sh --activar-bulwark» deja igual: sus dos contenedores
                          sanos, solo en las redes internas y sin puertos
                          publicados; la API de administración solo por dentro
                          (404 por la pasarela); el acceso con un buzón por la
                          red exenta y el certificado del 443 interno; los
                          secretos generados una vez y nunca a la vista;
                          --comprobar y --estado-bulwark; una actualización no
                          lo recrea; desactivarlo conserva volúmenes y secretos
                          y activarlo de nuevo recupera la misma administración.
  --migracion             un servidor con Stalwart 0.15 y datos (dos dominios
                          con DKIM, buzones con su contraseña, uno suspendido,
                          un alias con un destino externo y un correo
                          entregado) pasa a la 0.16 con
                          «instalar.sh --migrar-motor -y»: primero uno que no
                          empieza (la identidad pendiente en el panel, que la
                          comprobación final exige), después un intento
                          que falla a propósito (vuelve solo a la 0.15 sin
                          perder nada), después la migración (el mismo correo
                          se lee por IMAP con la misma contraseña; alias,
                          firmas DKIM y suspensión intactos), --revertir-motor,
                          otra migración y --retirar-motor-anterior. La
                          migración y --revertir-motor terminan con la
                          comprobación completa de --comprobar (el panel y el
                          Traefik simulados responden como los de verdad).
  --migracion-1           un servidor con Stalwart 0.16 y datos (los mismos,
                          con firmas DKIM automáticas y una contraseña de
                          aplicación) pasa a la 1.x con stalwart-migrate
                          («instalar.sh --migrar-motor -y»): uno que no empieza,
                          uno que falla a propósito y vuelve solo a la 0.16,
                          otro que falla con la 1.x ya abierta (lo que tiene
                          vuelve a la 0.16 con stalwart-migrate rollback, a
                          volúmenes nuevos comprobados antes de abrirlos), la
                          migración (el mismo correo con la misma contraseña y
                          la contraseña de aplicación; alias, DKIM y suspensión
                          intactos; los roles sin los permisos nuevos mientras
                          se puede volver), --revertir-motor (con el correo
                          recibido en la 1.x), otra migración y
                          --retirar-motor-anterior (los roles reciben entonces
                          los permisos nuevos).

Con todos los motores, además, Traefik (proveedor Docker, con las etiquetas de
verdad) llega al motor por su pasarela (mailway-mail-gw): el servicio de
Traefik apunta a ella, las respuestas salen de ella y un X-Forwarded-For o un
Forwarded falsos no le llegan al motor (la pasarela anota la IP real).

En los dos primeros modos se comprueban además el certificado servido en 993 y
465 (cadena, nombre y huella), el inicio de sesión IMAP desde el webmail
(biblioteca de Roundcube) y desde fuera, la autenticación SMTP en 465 y 587
(STARTTLS) sin enviar correo, la pantalla de acceso del webmail, la renovación
y el paso a un certificado comodín aplicados por el extractor, y
deploy/instalar.sh --comprobar y --probar-acceso.

Credenciales desechables y dominios .test: nunca toca nada de producción. Se
niega a ejecutarse si encuentra restos de Mailway o de Skyway y exige
MAILWAY_PRUEBA_DESECHABLE=1 (lo define .github/workflows/stack.yml).

    MAILWAY_PRUEBA_DESECHABLE=1 python3 deploy/prueba-stack.py --motor stalwart-0.16

MAILWAY_PRUEBA_DIRECCION (127.0.0.1 por defecto) es la dirección en la que la
prueba encuentra los puertos publicados: otra permite ejecutarla contra un
Docker aislado (Docker dentro de Docker), cuyos puertos no están en el host.

MAILWAY_PRUEBA_PANEL_IMAGEN=<imagen del panel> usa el panel de verdad en lugar
del simulado y hace su puesta en marcha con emparejar.js, como el emparejado.
Su base no conoce los buzones de la prueba, así que en la migración no se
prueban ni el intento que falla ni la suspensión.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import http.client
import imaplib
import json
import os
import re
import secrets
import smtplib
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

DEPLOY = Path(__file__).resolve().parent
sys.path.insert(0, str(DEPLOY / 'tls'))
import extractor  # noqa: E402
from laboratorio import Laboratorio, acme_json  # noqa: E402

MOTOR_015 = 'stalwart-0.15'
MOTOR_016 = 'stalwart-0.16'
MOTOR_1 = 'stalwart-1'
# Los que se gestionan por JMAP (la misma API con algunos nombres distintos).
MOTORES_JMAP = (MOTOR_016, MOTOR_1)
# Serie de cada uno, como la informa el panel (`serie` de su herramienta del motor).
SERIE = {MOTOR_016: '0.16', MOTOR_1: '1'}
NOMBRE_SERIE = {MOTOR_015: 'Stalwart 0.15', MOTOR_016: 'Stalwart 0.16', MOTOR_1: 'Stalwart 1.x'}
DOMINIO = 'mailway.test'
MAIL = f'mail.{DOMINIO}'
BUZON = f'prueba@{DOMINIO}'
OTRO = 'web.otra-empresa.test'
VOLUMEN_ACME = 'mailway-prueba-acme'
SUBRED = '10.203.53.0/24'
PANEL = 'skyway-mailway-panel'
TRAEFIK_RUTAS = 'mailway-prueba-traefik'
TEMPORALES = ('mailway-mail-016-recuperacion', 'mailway-mail-016-previo', 'mailway-mail-1-previo')
# Datos de la migración: un segundo dominio, un buzón suspendido y un alias
# con un destino externo.
DOMINIO_2 = 'segundo.test'
SEGUNDO = f'eva@{DOMINIO_2}'
SUSPENDIDO = f'suspendido@{DOMINIO}'
ALIAS = f'ventas@{DOMINIO}'
EXTERNO = 'fuera@ejemplo.org'
# --comprobar, solo en el motor, el webmail y el extractor: sus comprobaciones
# desde Internet (el DNS público de nombres .test, el PTR de una IP de
# documentación y el puerto 25 de salida del ejecutor) no pueden pasar aquí y
# cuentan como incidencias. La migración y --revertir-motor, en cambio, hacen
# su comprobación completa (en la final de la migración, esas tres solo
# avisan: no dependen del motor), con el panel y el Traefik simulados
# respondiendo como los de verdad. Así se prueba que esas órdenes leen de
# deploy/.env todo lo que la comprobación necesita: cuando no lo hacían, con
# esta variable aquí nadie lo vio.
COMPROBAR_SOLO_MOTOR = {'MAILWAY_COMPROBAR_SOLO_MOTOR': '1'}
# Panel simulado: responde en /api/health como el de verdad (el webmail lo
# llama por dentro) y tiene su comprobación de salud (la del Dockerfile).
SERVIDOR_PANEL = ("require('node:http').createServer((p, r) => { const ok = p.url === '/api/health'; "
                  "r.writeHead(ok ? 200 : 404, {'content-type': 'application/json'}); "
                  "r.end(ok ? JSON.stringify({ok: true, name: 'mailway', version: 'prueba'}) : '{}'); }).listen(4100);")
SALUD_PANEL = ('node -e "fetch(\'http://127.0.0.1:4100/api/health\')'
               '.then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"')
# Traefik simulado: los parámetros del de Skyway 0.34, que lee las rutas de
# Mailway a través de Skyway (lo que mira --comprobar).
ARGUMENTOS_TRAEFIK = ('traefik', '--providers.http.endpoint=http://skyway:4000/api/traefik/mailway')

DIRECCION = os.environ.get('MAILWAY_PRUEBA_DIRECCION', '127.0.0.1')
PANEL_REAL = os.environ.get('MAILWAY_PRUEBA_PANEL_IMAGEN', '')
# Los puertos de la prueba se publican en 127.0.0.1, salvo que se llegue a
# ellos por otra dirección (un Docker aislado): entonces, en todas las suyas.
PUBLICAR = '127.0.0.1' if DIRECCION.startswith('127.') else '0.0.0.0'
API = f'http://{DIRECCION}:18080'
PUERTO_TRAEFIK = 18443


def imagen_de(fichero: str, patron: str) -> str:
    """Imagen con su versión exacta, leída de donde la mantiene Dependabot."""
    encontradas = re.findall(patron, (DEPLOY.parent / fichero).read_text(encoding='utf-8'), re.MULTILINE)
    if not encontradas:
        raise SystemExit(f'No se encuentra la imagen en {fichero}.')
    return encontradas[-1]


# La misma imagen que el extractor: una sola descarga para las tareas
# auxiliares. El panel simulado usa la imagen de Node del panel, y la prueba
# de las rutas, el Traefik del compose autónomo.
IMAGEN_AUX = imagen_de('deploy/docker-compose.mail.yml', r'^\s*image:\s*(python:\S+)\s*$')
IMAGEN_NODE = imagen_de('Dockerfile', r'^FROM\s+(node:\S+)')
IMAGEN_TRAEFIK = imagen_de('deploy/docker-compose.standalone.yml', r'^\s*image:\s*(traefik:\S+)\s*$')
SECRETOS: list = []


def registrar(texto: str) -> None:
    for secreto in SECRETOS:
        texto = texto.replace(secreto, '***')
    print(texto, flush=True)


def ocultar(*valores: str) -> None:
    SECRETOS.extend(valores)
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        for valor in valores:
            print(f'::add-mask::{valor}', flush=True)


def docker(*argumentos: str, entrada: str | None = None, comprobar: bool = True,
           entorno: dict | None = None) -> subprocess.CompletedProcess:
    resultado = subprocess.run(['docker', *argumentos], input=entrada, text=True, capture_output=True,
                               env={**os.environ, **(entorno or {})})
    if comprobar and resultado.returncode != 0:
        raise AssertionError(f'docker {argumentos[0]} falló ({resultado.returncode}): '
                             f'{(resultado.stderr or resultado.stdout).strip()[-600:]}')
    return resultado


class NoReintentar(AssertionError):
    """Fallo que no se repite: p. ej. una contraseña rechazada, que cuenta para el bloqueo automático."""


def esperar(funcion, que: str, segundos: float = 120, pausa: float = 3):
    """Repite la función hasta que devuelve algo verdadero."""
    limite = time.monotonic() + segundos
    ultimo = None
    while True:
        try:
            resultado = funcion()
            if resultado:
                return resultado
        except NoReintentar:
            raise
        except Exception as error:  # noqa: BLE001 — se reintenta y se informa al final
            ultimo = error
        if time.monotonic() > limite:
            raise AssertionError(f'Tiempo agotado esperando {que}' + (f': {ultimo}' if ultimo else '.'))
        time.sleep(pausa)


def comprobar_entorno() -> None:
    if os.environ.get('MAILWAY_PRUEBA_DESECHABLE') != '1':
        sys.exit('Esta prueba crea y BORRA contenedores, redes y volúmenes de Docker con los nombres de Mailway. '
                 'Solo se ejecuta en una máquina desechable (la CI): define MAILWAY_PRUEBA_DESECHABLE=1.')
    contenedores = docker('ps', '-a', '--format', '{{.Names}}').stdout.split()
    volumenes = docker('volume', 'ls', '--format', '{{.Name}}').stdout.split()
    redes = docker('network', 'ls', '--format', '{{.Name}}').stdout.split()
    restos = ([c for c in contenedores if c.startswith(('mailway-', 'skyway-'))]
              + [v for v in volumenes if v.startswith(('mailway-', 'deploy_mailway')) or 'letsencrypt' in v]
              + [r for r in redes if r in ('mailway-internal', 'skyway-edge', 'mailway-edge')])
    if restos:
        sys.exit(f'Hay restos de Mailway o de Skyway en este Docker ({", ".join(restos)}): la prueba no se ejecuta.')


def linea_de_clave(par) -> str:
    return par.clave.decode().splitlines()[2]


def cifrar(clave: str) -> str:
    """Hash $6$ (sha512-crypt), como los que guarda el panel en el motor."""
    return subprocess.run(['openssl', 'passwd', '-6', '-stdin'], input=clave, text=True, capture_output=True,
                          check=True).stdout.strip()


def carpetas_imap(sesion: imaplib.IMAP4) -> list[str]:
    """Nombres de todas las carpetas del buzón (respuesta a LIST), sin comillas."""
    _, lineas = sesion.list()
    nombres = []
    for linea in lineas or []:
        if not isinstance(linea, bytes):
            continue
        m = re.match(r'\([^)]*\) (?:"(?:[^"\\]|\\.)*"|NIL) (.+)$', linea.decode())
        if not m:
            continue
        nombre = m.group(1).strip()
        if len(nombre) >= 2 and nombre.startswith('"') and nombre.endswith('"'):
            nombre = re.sub(r'\\(.)', r'\1', nombre[1:-1])
        nombres.append(nombre)
    return nombres or ['INBOX']


def comillas_imap(valor: str) -> str:
    return '"' + valor.replace('\\', '\\\\').replace('"', '\\"') + '"'


def basica(usuario: str, clave: str) -> str:
    return 'Basic ' + base64.b64encode(f'{usuario}:{clave}'.encode()).decode()


class Pila:
    VACIO_015 = {'quota': 0, 'urls': [], 'memberOf': [], 'lists': [], 'members': [], 'enabledPermissions': [],
                 'disabledPermissions': [], 'externalMembers': []}

    def __init__(self, carpeta: Path, motor: str, con_panel: bool, con_bulwark: bool = False):
        self.carpeta = carpeta
        self.motor = motor
        self.con_panel = con_panel
        self.lab = Laboratorio(carpeta / 'pki')
        dia = dt.timedelta(days=1)
        self.antiguo = self.lab.emitir('antiguo', [MAIL], hasta=10 * dia)
        self.primero = self.lab.emitir('primero', [MAIL], hasta=40 * dia)
        self.renovado = self.lab.emitir('renovado', [MAIL], hasta=80 * dia, tipo='rsa')
        self.comodin = self.lab.emitir('comodin', [f'*.{DOMINIO}'], hasta=85 * dia)
        self.otro = self.lab.emitir('otro', [OTRO], hasta=90 * dia)
        self.clave_admin = secrets.token_hex(24)
        self.clave_buzon = 'Prueba ' + secrets.token_urlsafe(18)
        self.clave_segundo = 'Segundo ' + secrets.token_urlsafe(18)
        self.clave_suspendido = 'Suspendido ' + secrets.token_urlsafe(18)
        # La contraseña de aplicación la genera el motor (0.16 y 1.x).
        self.clave_aplicacion = ''
        self.asunto = ''
        self.dkim_antes: set = set()
        valores = {
            'MAILWAY_INSTALACION': 'skyway',
            'MAILWAY_MOTOR': motor,
            'MAIL_HOSTNAME': MAIL,
            'WEBMAIL_HOSTNAME': f'webmail.{DOMINIO}',
            'PANEL_HOSTNAME': f'panel.{DOMINIO}',
            'MAILWAY_PUBLIC_IP': '192.0.2.10',
            'MAILWAY_BRAND': 'Webmail',
            'LETSENCRYPT_EMAIL': f'sistemas@{DOMINIO}',
            'STALWART_ADMIN_PASSWORD': self.clave_admin,
            'ROUNDCUBE_DES_KEY': secrets.token_hex(12),
            'MAILWAY_PANEL_URL': f'https://panel.{DOMINIO}',
            'MAILWAY_WEBMAIL_URL': f'https://webmail.{DOMINIO}',
            'MAILWAY_PANEL_INTERNAL_URL': f'http://{PANEL}:4100',
            'MAILWAY_SECRET': secrets.token_hex(32),
            'MAILWAY_SETUP_TOKEN': secrets.token_hex(16),
            'MAILWAY_TRAEFIK_TOKEN': secrets.token_hex(24),
            'MAILWAY_WEBMAIL_TOKEN': secrets.token_hex(24),
            'MAILWAY_INTERNAL_SUBNET': SUBRED,
            'MAILWAY_MAIL_INTERNAL_IP': '10.203.53.10',
        }
        # Con la 0.16 y la 1.x, Bulwark se activa solo si deploy/.env no dice
        # nada: las pilas que no lo prueban lo desactivan a mano, como quien no
        # lo quiere.
        if not con_bulwark:
            valores['MAILWAY_BULWARK'] = '0'
        ocultar(self.clave_admin, self.clave_buzon, self.clave_segundo, self.clave_suspendido, *(valores[k] for k in (
            'ROUNDCUBE_DES_KEY', 'MAILWAY_SECRET', 'MAILWAY_SETUP_TOKEN', 'MAILWAY_TRAEFIK_TOKEN',
            'MAILWAY_WEBMAIL_TOKEN')))
        self.env = carpeta / 'mailway.env'
        self.env.write_text(''.join(f"{clave}='{valor}'\n" for clave, valor in valores.items()))
        self.env.chmod(0o600)
        # Solo para la prueba: la CA de laboratorio para el extractor y el
        # diagnóstico del webmail, la API del motor publicada y un extractor
        # que mira el acme.json cada 3 segundos.
        ca = self.lab.ca
        self.extra = carpeta / 'compose.prueba.yml'
        self.extra.write_text(f"""services:
  mailway-mail:
    ports:
      - '{PUBLICAR}:18080:8080'
  mailway-webmail:
    environment:
      MAILWAY_TLS_CA_FILE: /prueba/ca.pem
    volumes:
      - {ca}:/prueba/ca.pem:ro
  certs-dumper:
    environment:
      MAILWAY_TLS_CA_FILE: /prueba/ca.pem
      MAILWAY_TLS_INTERVALO: '3'
    volumes:
      - {ca}:/prueba/ca.pem:ro
    healthcheck:
      interval: 5s
      start_period: 20s
  mailway-bulwark:
    environment:
      NODE_EXTRA_CA_CERTS: /prueba/ca.pem
    volumes:
      - {ca}:/prueba/ca.pem:ro
""")
        self.contexto = ssl.create_default_context(cafile=str(ca))
        self.estado_panel = carpeta / 'panel' / 'estado.json'
        self.migraciones = carpeta / 'migracion'
        # Se quitan (no se vacían) las variables que el instalador o Compose
        # tomarían del entorno antes que de deploy/.env: Compose da prioridad
        # al entorno, y una contraseña vacía haría fallar la interpolación.
        self.entorno = {clave: valor for clave, valor in os.environ.items() if clave not in (
            'STALWART_ADMIN_PASSWORD', 'SKYWAY_TOKEN', 'CLOUDFLARE_API_TOKEN', 'LETSENCRYPT_EMAIL', 'MAILWAY_DOMINIO',
            'MAILWAY_MAIL_HOST', 'MAILWAY_WEBMAIL_HOST', 'MAILWAY_PANEL_HOST', 'MAILWAY_IP', 'MAIL_HOSTNAME',
            'MAILWAY_MOTOR', 'MAILWAY_RETIRAR_VOLUMEN')}
        # La migración verifica también el certificado contra la CA de
        # laboratorio y deja su carpeta de trabajo con la prueba. La IP de
        # deploy/.env es de documentación (192.0.2.10): sin MAILWAY_IP, el
        # instalador la compararía con la de salida del ejecutor y, sin
        # terminal, se detendría.
        self.entorno.update({'MAILWAY_ENV_FILE': str(self.env), 'MAILWAY_COMPOSE_EXTRA': str(self.extra),
                             'MAILWAY_ESPERA_DNS': '0', 'MAILWAY_TRAEFIK_PROVEEDOR': '0',
                             'MAILWAY_TLS_CA_FILE': str(ca), 'MAILWAY_MIGRACION_DIR': str(self.migraciones),
                             'MAILWAY_IP': valores['MAILWAY_PUBLIC_IP']})

    # -- preparación

    def escribir_acme(self, *entradas) -> None:
        (self.carpeta / 'acme.json').write_text(acme_json(list(entradas)))
        docker('run', '--rm', '-v', f'{VOLUMEN_ACME}:/le', '-v', f'{self.carpeta}:/fuente:ro', IMAGEN_AUX, 'sh', '-c',
               'cp /fuente/acme.json /le/.acme.json.tmp && chmod 600 /le/.acme.json.tmp '
               '&& mv /le/.acme.json.tmp /le/acme.json')

    def preparar(self, volcado_antiguo: bool) -> None:
        # Skyway simulado: su red y un «Traefik» que solo aporta el volumen.
        docker('network', 'create', 'skyway-edge')
        docker('volume', 'create', VOLUMEN_ACME)
        self.escribir_acme((self.otro, [OTRO]), (self.primero, [MAIL]))
        docker('run', '-d', '--name', 'skyway-traefik', '--network', 'skyway-edge',
               '-v', f'{VOLUMEN_ACME}:/letsencrypt', IMAGEN_AUX, 'sh', '-c', 'exec sleep 86400', *ARGUMENTOS_TRAEFIK)
        if volcado_antiguo:
            # Lo que dejaba traefik-certs-dumper en el volumen del motor: una
            # carpeta por dominio de Traefik, con su clave privada.
            volcado = self.carpeta / 'volcado'
            for nombre, par in ((MAIL, self.antiguo), (OTRO, self.otro)):
                (volcado / nombre).mkdir(parents=True)
                (volcado / nombre / 'cert.pem').write_bytes(par.cadena)
                (volcado / nombre / 'key.pem').write_bytes(par.clave)
            docker('volume', 'create', '--label', 'com.docker.compose.project=mailway',
                   '--label', 'com.docker.compose.volume=mailway-mail-certs', 'mailway-mail-certs')
            docker('run', '--rm', '-v', 'mailway-mail-certs:/output', '-v', f'{volcado}:/fuente:ro', IMAGEN_AUX,
                   'sh', '-c', 'cp -R /fuente/. /output/')
            registrar('OK: preparado un Skyway simulado y el volcado antiguo (con la clave de otro dominio).')
        else:
            registrar('OK: preparado un Skyway simulado.')
        if self.con_panel:
            self.arrancar_panel()

    def arrancar_panel(self) -> None:
        """El panel de Skyway, simulado: Node con la herramienta del motor de prueba en su sitio."""
        self.estado_panel.parent.mkdir()
        self.estado_panel.parent.chmod(0o777)
        self.guardar_estado_panel({'dominios': [], 'buzones': [], 'alias': [], 'suspendidos': []})
        if PANEL_REAL:
            # El de verdad, con su base vacía y el motor del entorno.
            clave = secrets.token_hex(32)
            ocultar(clave)
            docker('run', '-d', '--name', PANEL, '--network', 'skyway-edge',
                   '-e', 'STALWART_URL=http://mailway-mail:8080', '-e', 'STALWART_ADMIN_USER=admin',
                   '-e', 'STALWART_ADMIN_PASSWORD', '-e', 'STALWART_SMTP_HOST=mailway-mail',
                   '-e', 'STALWART_SMTP_PORT=587', '-e', f'MAILWAY_MAIL_HOSTNAME={MAIL}',
                   '-e', f'MAILWAY_ENGINE_TRUSTED_NETWORK={SUBRED}', '-e', 'MAILWAY_SECRET',
                   '-v', 'mailway-prueba-panel:/data', PANEL_REAL,
                   entorno={'STALWART_ADMIN_PASSWORD': self.clave_admin, 'MAILWAY_SECRET': clave})
            registrar(f'OK: panel de verdad en marcha ({PANEL_REAL}).')
            return
        docker('run', '-d', '--name', PANEL, '--network', 'skyway-edge', '-w', '/app',
               '-e', 'STALWART_URL=http://mailway-mail:8080', '-e', 'STALWART_ADMIN_PASSWORD',
               '-e', f'MAILWAY_MAIL_HOSTNAME={MAIL}', '-e', f'MAILWAY_ENGINE_TRUSTED_NETWORK={SUBRED}',
               '-e', 'MAILWAY_PRUEBA_ESTADO=/app/datos/estado.json',
               '--health-cmd', SALUD_PANEL, '--health-interval', '5s', '--health-start-period', '10s',
               '-v', f'{DEPLOY / "prueba-panel-motor.js"}:/app/server/dist/tools/motor.js:ro',
               '-v', f'{DEPLOY / "prueba-panel-traslado.js"}:/app/server/dist/tools/traslado.js:ro',
               '-v', f'{self.estado_panel.parent}:/app/datos', IMAGEN_NODE, 'node', '-e', SERVIDOR_PANEL,
               entorno={'STALWART_ADMIN_PASSWORD': self.clave_admin})
        registrar('OK: panel simulado en marcha (herramienta del motor de prueba).')

    def poner_en_marcha_panel(self) -> None:
        """Con el panel de verdad: su puesta en marcha con el motor del entorno, la que hace el emparejado."""
        r = docker('exec', '-u', 'node', PANEL, 'node', 'server/dist/tools/emparejar.js', '--email',
                   f'sistemas@{DOMINIO}', comprobar=False)
        try:
            datos = json.loads(r.stdout.strip().splitlines()[-1])
        except (IndexError, ValueError):
            raise AssertionError(f'emparejar.js no ha respondido: {r.stderr.strip()[-600:]}') from None
        ocultar(*[v for v in (datos.get('adminPassword'), datos.get('token')) if v])
        registrar(r.stderr.strip())
        assert r.returncode == 0, 'emparejar.js ha fallado'
        registrar('OK: puesta en marcha del panel de verdad (emparejar.js), con el motor del entorno.')

    def guardar_estado_panel(self, estado: dict) -> None:
        # Con un temporal y un renombrado, como la herramienta simulada: el
        # fichero que deja ella es del usuario node del contenedor y, si la
        # prueba no corre como root (la CI), no se puede sobrescribir, pero sí
        # sustituir (la carpeta es 777).
        temporal = self.estado_panel.with_name('estado.json.prueba')
        temporal.write_text(json.dumps(estado, indent=2))
        temporal.chmod(0o666)
        os.replace(temporal, self.estado_panel)

    def leer_estado_panel(self) -> dict:
        return json.loads(self.estado_panel.read_text())

    def instalador(self, *argumentos: str, entorno: dict | None = None, codigo: int = 0) -> str:
        """Ejecuta deploy/instalar.sh (su salida, a la vista) y comprueba su código; devuelve lo que muestra."""
        registrar('== deploy/instalar.sh ' + ' '.join(argumentos))
        lineas = []
        with subprocess.Popen(['bash', str(DEPLOY / 'instalar.sh'), *argumentos], stdin=subprocess.DEVNULL,
                              env={**self.entorno, **(entorno or {})}, text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT) as proceso:
            for linea in proceso.stdout:
                lineas.append(linea)
                registrar(linea.rstrip('\n'))
        if proceso.returncode != codigo:
            raise AssertionError(f'instalar.sh {" ".join(argumentos)} terminó con {proceso.returncode} '
                                 f'(se esperaba {codigo})')
        return ''.join(lineas)

    def instalar(self) -> str:
        return self.instalador('--actualizar')

    # -- utilidades

    def leer_env(self) -> dict:
        valores = {}
        for linea in self.env.read_text().splitlines():
            if '=' in linea and not linea.startswith('#'):
                clave, valor = linea.split('=', 1)
                valores[clave] = valor.strip("'\"")
        return valores

    def peticion(self, metodo: str, ruta: str, cuerpo=None, espera: float = 30):
        peticion = urllib.request.Request(
            API + ruta, method=metodo, data=None if cuerpo is None else json.dumps(cuerpo).encode(),
            headers={'Authorization': basica('admin', self.clave_admin), 'Content-Type': 'application/json'})
        # Sin el proxy del entorno: los puertos de la prueba son locales.
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(peticion, timeout=espera) as r:
            return json.load(r)

    def api(self, metodo: str, ruta: str, cuerpo=None):
        """API REST de gestión de Stalwart 0.15."""
        datos = self.peticion(metodo, ruta, cuerpo)
        if not isinstance(datos, dict) or 'data' not in datos:
            raise AssertionError(f'La API del motor respondió {datos}')
        return datos['data']

    def jmap(self, llamadas: list) -> dict:
        """Gestión de Stalwart 0.16 y 1.x (JMAP): las respuestas por su identificador."""
        datos = self.peticion('POST', '/jmap', {'using': ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'],
                                                'methodCalls': llamadas}, espera=60)
        resultado = {}
        for nombre, argumentos, ident in datos['methodResponses']:
            if nombre == 'error':
                raise AssertionError(f'JMAP {ident}: {argumentos}')
            resultado[ident] = argumentos
        return resultado

    def lista_016(self, objeto: str, propiedades: list | None = None) -> list:
        return self.jmap([[f'x:{objeto}/get', {'ids': None, 'properties': propiedades}, 'g']])['g'].get('list') or []

    def servido(self, puerto: int) -> str:
        sondeo = extractor.sondear(DIRECCION, puerto, MAIL, self.contexto)
        if not sondeo.verificado:
            raise AssertionError(f'{puerto}: {sondeo.error}')
        return sondeo.huella

    def servido_587(self) -> str:
        """Certificado que sirve el 587 tras STARTTLS (verificado: cadena y nombre)."""
        with socket.create_connection((DIRECCION, 587), timeout=15) as conexion:
            lector = conexion.makefile('rb')
            assert lector.readline().startswith(b'220'), 'el 587 no saluda con 220'
            conexion.sendall(b'EHLO prueba.mailway.test\r\n')
            while True:
                linea = lector.readline()
                if not linea or linea[3:4] != b'-':
                    break
            conexion.sendall(b'STARTTLS\r\n')
            assert lector.readline().startswith(b'220'), 'el 587 no admite STARTTLS'
            with self.contexto.wrap_socket(conexion, server_hostname=MAIL) as segura:
                return hashlib.sha256(segura.getpeercert(binary_form=True)).hexdigest()

    def sirve(self, par, que: str, con_587: bool = False) -> None:
        def comprobar():
            return all(self.servido(p) == par.huella for p in (993, 465)) and (
                not con_587 or self.servido_587() == par.huella)
        puertos = '993, 465 y 587' if con_587 else '993 y 465'
        esperar(comprobar, f'que el motor sirva {que} en {puertos}', segundos=150)
        registrar(f'OK: el motor sirve {que} en {puertos} (cadena, nombre y huella).')

    def extractor_correcto(self, par) -> None:
        """Espera a que el extractor dé por bueno ESE par (su estado muestra el principio de la huella)."""
        def comprobar():
            r = docker('exec', 'mailway-certs-dumper', 'python', '/app/extractor.py', 'estado', comprobar=False)
            return r.stdout.strip() if r.returncode == 0 and par.huella[:16] in r.stdout else None
        registrar('OK: extractor → ' + esperar(comprobar, 'que el extractor dé el certificado por bueno').splitlines()[0])

    def acceso_webmail(self, clave: str):
        return docker('exec', '-i', '-u', 'www-data', 'mailway-webmail', 'php', '/opt/mailway/comprobar.php', 'acceso',
                      entrada=f'{BUZON}\n{clave}\n', comprobar=False)

    def imap(self, usuario: str, clave: str) -> imaplib.IMAP4_SSL:
        """Sesión IMAP en 993 con el certificado verificado; lanza IMAP4.error si el motor no deja entrar."""
        contexto = self.contexto

        class Imap(imaplib.IMAP4_SSL):
            def _create_socket(self, timeout):
                conexion = socket.create_connection((DIRECCION, self.port), timeout)
                return contexto.wrap_socket(conexion, server_hostname=MAIL)

        sesion = Imap(MAIL, 993, ssl_context=contexto, timeout=20)
        try:
            sesion.login(usuario, clave)
        except BaseException:
            sesion.shutdown()
            raise
        return sesion

    # -- comprobaciones

    def comprobar_volumen(self) -> None:
        listado = docker('exec', 'mailway-mail', 'ls', '-A', '/opt/stalwart/certs').stdout.split()
        assert sorted(listado) == sorted([extractor.PRIVADO, MAIL]), f'contenido inesperado del volumen: {listado}'
        docker('exec', 'mailway-mail', 'test', '-L', f'/opt/stalwart/certs/{MAIL}')
        ficheros = docker('exec', 'mailway-mail', 'find', '/opt/stalwart/certs/', '-type', 'f').stdout.split()
        assert len(ficheros) == 2, f'se esperaba solo cert.pem y key.pem: {ficheros}'
        contenido = docker('exec', 'mailway-mail', 'cat', *ficheros).stdout
        assert linea_de_clave(self.otro) not in contenido, 'la clave de otro dominio sigue en el volumen'
        assert linea_de_clave(self.antiguo) not in contenido, 'el par antiguo no se retiró tras comprobar el nuevo'
        registrar('OK: el volumen del motor solo contiene el par del servidor (sin claves de otros dominios ni el '
                  'par antiguo).')

    def crear_buzon(self) -> None:
        if self.motor in MOTORES_JMAP:
            self.crear_buzon_jmap(BUZON, self.clave_buzon, self.crear_dominio_jmap(DOMINIO))
        else:
            self.crear_dominio_015(DOMINIO)
            self.crear_buzon_015(BUZON, self.clave_buzon)
        registrar(f'OK: buzón de prueba {BUZON} creado en el motor.')

    def crear_dominio_jmap(self, dominio: str) -> str:
        """Como lo crea el panel (driver de la 0.16 y la 1.x): DKIM automático, el resto a mano."""
        r = self.jmap([['x:Domain/set', {'create': {'d': {
            'name': dominio, 'description': 'Prueba', 'dkimManagement': {'@type': 'Automatic'},
            'dnsManagement': {'@type': 'Manual'}, 'certificateManagement': {'@type': 'Manual'},
            'subAddressing': {'@type': 'Enabled'}}}}, 'd']])
        ident = ((r['d'].get('created') or {}).get('d') or {}).get('id')
        assert ident, f'el motor no creó el dominio {dominio}: {r["d"]}'
        return ident

    def crear_buzon_jmap(self, email: str, clave: str, dominio: str, suspendido: bool = False) -> str:
        """Como lo crea el panel; suspendido, sin el permiso de autenticarse (recibe correo, no entra)."""
        permisos = ({'@type': 'Merge', 'enabledPermissions': {}, 'disabledPermissions': {'authenticate': True}}
                    if suspendido else {'@type': 'Inherit'})
        r = self.jmap([['x:Account/set', {'create': {'a': {
            '@type': 'User', 'name': email.split('@')[0], 'domainId': dominio, 'description': f'Buzón {email}',
            'credentials': {'0': {'@type': 'Password', 'secret': cifrar(clave)}},
            'quotas': {}, 'roles': {'@type': 'User'}, 'permissions': permisos, 'aliases': {},
            'encryptionAtRest': {'@type': 'Disabled'}, 'memberGroupIds': {}}}}, 'a']])
        ident = ((r['a'].get('created') or {}).get('a') or {}).get('id')
        assert ident, f'el motor no creó el buzón {email}: {r["a"]}'
        return ident

    def crear_dominio_015(self, dominio: str) -> None:
        self.api('POST', '/api/principal', {'type': 'domain', 'name': dominio, 'description': 'Prueba',
                                            'secrets': [], 'emails': [], 'roles': [], **self.VACIO_015})

    def crear_buzon_015(self, email: str, clave: str, suspendido: bool = False) -> None:
        # Suspendido como lo deja el panel con la 0.15: sin los permisos de
        # autenticarse y con el rol «user», que es el que le deja recibir correo.
        sin_permisos = ['authenticate', 'authenticate-oauth'] if suspendido else []
        self.api('POST', '/api/principal', {'type': 'individual', 'name': email, 'description': f'Buzón {email}',
                                            'secrets': [cifrar(clave)], 'emails': [email], 'roles': ['user'],
                                            **self.VACIO_015, 'disabledPermissions': sin_permisos})

    def comprobar_imap_webmail(self) -> None:
        def entrar():
            r = self.acceso_webmail(self.clave_buzon)
            if r.returncode != 0 and 'rechazó' in r.stdout:
                raise NoReintentar(r.stdout.strip())
            return r.stdout.strip() if r.returncode == 0 else None
        registrar('OK: webmail → ' + esperar(entrar, 'el inicio de sesión desde el webmail', segundos=60))

    def comprobar_tema_webmail(self) -> None:
        """La pantalla de acceso, pedida dentro del contenedor, sale con Elastic y la marca de Mailway."""
        def pagina():
            r = docker('exec', 'mailway-webmail', 'php', '-r', 'echo @file_get_contents("http://127.0.0.1/");',
                       comprobar=False)
            return r.stdout if r.returncode == 0 and 'rcmloginuser' in r.stdout else None
        html = esperar(pagina, 'la pantalla de acceso del webmail', segundos=60)
        for marca, que in (('skins/elastic/styles/', 'la hoja de estilos de Elastic'),
                           ('plugins/mailway_theme/mailway.css', 'la capa visual de Mailway'),
                           ('plugins/mailway_theme/editor.js', 'el editor (modo oscuro e idioma)'),
                           ('plugins/mailway_theme/logo.svg', 'el logotipo de Mailway'),
                           ('plugins/mailway_theme/favicon.svg', 'el icono de Mailway'),
                           ('plugins/mailway_theme/aplicacion.json', 'la ficha para instalarlo como aplicación'),
                           ('id="mailway-portada"', 'la portada del acceso')):
            assert marca in html, f'falta {que} en la pantalla de acceso del webmail'
        # El español del editor HTML (editor.js lo carga en la redacción): va
        # dentro de la carpeta del tema, que el compose monta entera, y se sirve
        # por static.php como el resto de los ficheros de los complementos.
        r = docker('exec', 'mailway-webmail', 'php', '-r',
                   'echo @file_get_contents("http://127.0.0.1/static.php/plugins/mailway_theme/tinymce/es.js");',
                   comprobar=False)
        assert "tinymce.addI18n('es'," in r.stdout, 'el webmail no sirve plugins/mailway_theme/tinymce/es.js'
        r = docker('exec', 'mailway-webmail', 'php', '-r',
                   'echo @file_get_contents("http://127.0.0.1/static.php/plugins/mailway_theme/aplicacion.json");',
                   comprobar=False)
        assert '"start_url": "/"' in r.stdout, 'el webmail no sirve la ficha para instalarlo como aplicación'
        registrar('OK: el webmail usa Elastic con la capa, el logotipo, el icono, la portada y el español del editor de Mailway.')
        # Las cabeceras de Apache (roundcube/cabeceras.conf), en la página y en un
        # fichero de static.php, que no lee mailway.php: HSTS solo sobre HTTPS y
        # sin repetirla detrás de la pasarela de Bulwark.
        for ruta in ('', 'static.php/plugins/mailway_theme/logo.svg'):
            for pedidas, hsts in (('X-Forwarded-Proto: https', ['max-age=31536000']), ('X-Forwarded-Proto: http', []),
                                  ('X-Forwarded-Proto: https\\r\\nX-Mailway-Diseno: anterior', [])):
                r = docker('exec', 'mailway-webmail', 'php', '-r',
                           f'echo json_encode(get_headers("http://127.0.0.1/{ruta}", false, '
                           f'stream_context_create(["http" => ["header" => "{pedidas}"]])));', comprobar=False)
                cabeceras = [c.partition(': ') for c in json.loads(r.stdout)]
                assert [v for n, _, v in cabeceras if n.lower() == 'strict-transport-security'] == hsts, r.stdout
                assert not [n for n, _, _ in cabeceras if n.lower() == 'x-powered-by'], r.stdout
        registrar('OK: el webmail obliga a volver por HTTPS y no dice la versión de PHP.')

    def comprobar_contrasena_incorrecta(self) -> None:
        r = self.acceso_webmail('contraseña-incorrecta')
        assert r.returncode == 1 and 'rechazó' in r.stdout, r.stdout + r.stderr
        registrar('OK: el webmail rechaza una contraseña incorrecta (un solo intento).')

    def comprobar_imap_y_smtp_directos(self) -> None:
        contexto = self.contexto
        with self.imap(BUZON, self.clave_buzon) as sesion:
            tipo, _ = sesion.select('INBOX')
            assert tipo == 'OK', tipo
        registrar('OK: inicio de sesión IMAP en 993 y apertura de la bandeja de entrada.')

        class SmtpSsl(smtplib.SMTP_SSL):
            def _get_socket(self, host, port, timeout):
                conexion = socket.create_connection((DIRECCION, port), timeout)
                return contexto.wrap_socket(conexion, server_hostname=MAIL)

        class SmtpLocal(smtplib.SMTP):
            def _get_socket(self, host, port, timeout):
                return socket.create_connection((DIRECCION, port), timeout)

        with SmtpSsl(MAIL, 465, context=contexto, timeout=20) as smtp:
            smtp.ehlo()
            smtp.login(BUZON, self.clave_buzon)
        with SmtpLocal(MAIL, 587, timeout=20) as smtp:
            smtp.ehlo()
            smtp.starttls(context=contexto)
            smtp.ehlo()
            smtp.login(BUZON, self.clave_buzon)
        registrar('OK: autenticación SMTP en 465 (TLS) y 587 (STARTTLS), sin enviar correo.')

    def comprobar_instalador(self) -> None:
        self.instalador('--comprobar', entorno=COMPROBAR_SOLO_MOTOR)
        registrar('== deploy/instalar.sh --probar-acceso')
        resultado = subprocess.run(['bash', str(DEPLOY / 'instalar.sh'), '--probar-acceso'],
                                   input=f'{BUZON}\n{self.clave_buzon}\n', text=True, capture_output=True,
                                   env=self.entorno)
        registrar(resultado.stdout + resultado.stderr)
        assert resultado.returncode == 0, 'instalar.sh --probar-acceso falló'
        assert self.clave_buzon not in resultado.stdout + resultado.stderr

    # -- Stalwart 0.16 y 1.x

    def comprobar_ajustes_jmap(self, motor: str) -> None:
        """Lo que dejan el primer arranque (o la migración), el instalador y la herramienta del panel.

        Con los nombres de cada serie: la IP real por X-Forwarded-For
        (useXForwarded en la 0.16; clientIpSource y forwardedHops en la 1.x)
        y el TLS implícito de las escuchas (tlsImplicit o implicitTls). Un
        /get omite la propiedad que la serie no conoce: se piden las dos y la
        que llega dice la serie.
        """
        implicito = 'implicitTls' if motor == MOTOR_1 else 'tlsImplicit'
        r = self.jmap([
            ['x:SystemSettings/get', {'ids': ['singleton'], 'properties': ['defaultHostname', 'defaultCertificateId']},
             's'],
            ['x:Http/get', {'ids': ['singleton'], 'properties': ['useXForwarded', 'clientIpSource', 'forwardedHops']},
             'h'],
            ['x:AllowedIp/get', {'ids': None, 'properties': ['address']}, 'a'],
            ['x:NetworkListener/get', {'ids': None, 'properties': ['protocol', 'bind', implicito]}, 'l'],
            ['x:Tracer/get', {'ids': None}, 't'],
            ['x:Account/get', {'ids': None, 'properties': ['emailAddress']}, 'c'],
        ])
        sistema = r['s']['list'][0]
        assert sistema.get('defaultHostname') == MAIL, sistema
        assert sistema.get('defaultCertificateId'), 'el motor no tiene certificado por defecto'
        http = r['h']['list'][0]
        if motor == MOTOR_1:
            assert 'useXForwarded' not in http, f'el motor no es la 1.x: {http}'
            assert http.get('clientIpSource') == 'xForwardedFor' and http.get('forwardedHops', 1) == 1, http
        else:
            assert 'clientIpSource' not in http, f'el motor no es la 0.16: {http}'
            assert http.get('useXForwarded') is True, http
        assert any(ip.get('address') == SUBRED for ip in r['a']['list']), r['a']
        escuchas = {(e.get('protocol'), int(b.rsplit(':', 1)[1]), bool(e.get(implicito)))
                    for e in r['l']['list'] for b in (e.get('bind') or {})}
        for esperada in (('smtp', 25, False), ('smtp', 465, True), ('smtp', 587, False), ('imap', 993, True),
                         ('http', 8080, False)):
            assert esperada in escuchas, f'falta la escucha {esperada}: {sorted(escuchas)}'
        assert any(t.get('@type') == 'Stdout' and t.get('enable') is not False for t in r['t']['list']), r['t']
        cuentas = [c.get('emailAddress') for c in r['c']['list']]
        assert f'admin@{MAIL}' not in cuentas, f'sigue la cuenta del primer arranque: {cuentas}'
        registros = docker('logs', '--tail', '300', 'mailway-mail', comprobar=False)
        assert 'auth.success' in registros.stdout + registros.stderr, 'el motor no deja su registro en docker logs'
        registrar(f'OK: {NOMBRE_SERIE[motor]} con su nombre, el certificado, X-Forwarded-For, la red interna '
                  'exenta, el 587 con STARTTLS, el registro en docker logs y sin la cuenta admin@ del primer arranque.')

    def comprobar_rutas(self) -> None:
        """Con un Traefik real (proveedor Docker y las etiquetas de verdad): el motor, por su pasarela.

        Con la 0.16 y la 1.x, además, en el nombre del servidor de correo solo
        lo de los programas. Traefik conserva aquí el X-Forwarded-For que le llega
        (forwardedHeaders.insecure), como cuando confía en Cloudflare: la
        primera dirección la escribe el cliente y la pasarela no debe creerla.
        """
        carpeta = self.carpeta / 'traefik'
        carpeta.mkdir()
        (carpeta / 'cert.pem').write_bytes(self.primero.cadena)
        (carpeta / 'key.pem').write_bytes(self.primero.clave)
        (carpeta / 'tls.yml').write_text('tls:\n  stores:\n    default:\n      defaultCertificate:\n'
                                         '        certFile: /dinamico/cert.pem\n        keyFile: /dinamico/key.pem\n')
        for fichero in carpeta.iterdir():
            fichero.chmod(0o644)
        # El emisor «le» existe (las rutas lo nombran) pero no llega a ninguna
        # CA: Traefik sirve el certificado de laboratorio por defecto. Su API,
        # solo dentro del contenedor, para ver adónde lleva cada servicio.
        docker('run', '-d', '--name', TRAEFIK_RUTAS, '--network', 'skyway-edge',
               '-v', '/var/run/docker.sock:/var/run/docker.sock:ro', '-v', f'{carpeta}:/dinamico:ro',
               '-p', f'{PUBLICAR}:{PUERTO_TRAEFIK}:443', IMAGEN_TRAEFIK,
               '--entrypoints.web.address=:80', '--entrypoints.websecure.address=:443',
               '--entrypoints.websecure.forwardedHeaders.insecure=true', '--api.insecure=true',
               '--providers.docker=true', '--providers.docker.exposedbydefault=false',
               '--providers.docker.network=skyway-edge', '--providers.file.directory=/dinamico',
               f'--certificatesresolvers.le.acme.email=sistemas@{DOMINIO}',
               '--certificatesresolvers.le.acme.storage=/tmp/acme.json',
               '--certificatesresolvers.le.acme.caserver=https://127.0.0.1:9/directory',
               '--certificatesresolvers.le.acme.tlschallenge=true')

        def pedir(ruta: str, cuerpo: str | None = None, cabeceras: dict | None = None):
            conexion = http.client.HTTPSConnection(MAIL, PUERTO_TRAEFIK, context=self.contexto, timeout=10)
            # A la dirección de la prueba, con el nombre del servidor (SNI y Host).
            conexion.sock = self.contexto.wrap_socket(
                socket.create_connection((DIRECCION, PUERTO_TRAEFIK), timeout=10), server_hostname=MAIL)
            try:
                conexion.request('GET' if cuerpo is None else 'POST', ruta, body=cuerpo,
                                 headers={'Host': MAIL, 'Content-Type': 'application/json', **(cabeceras or {})})
                respuesta = conexion.getresponse()
                respuesta.read()
                return respuesta.status, {k.lower(): v for k, v in respuesta.getheaders()}
            finally:
                conexion.close()

        def codigo(ruta: str, cuerpo: str | None = None, cabeceras: dict | None = None) -> int:
            return pedir(ruta, cuerpo, cabeceras)[0]

        esperar(lambda: codigo('/healthz/live') == 200, 'que Traefik publique el motor', segundos=90)
        servicio = json.loads(docker('exec', TRAEFIK_RUTAS, 'wget', '-qO-',
                                     'http://127.0.0.1:8080/api/http/services/mailway-mail@docker').stdout)
        destinos = [s.get('url') for s in (servicio.get('loadBalancer') or {}).get('servers') or []]
        assert destinos == ['http://mailway-mail-gw:8080'], f'el servicio del motor en Traefik va a {destinos}'
        _, cabeceras = pedir('/healthz/live')
        assert cabeceras.get('server') == 'nginx', f'la respuesta no sale de la pasarela: {cabeceras}'
        registrar('OK: el servicio del motor en Traefik (etiquetas de verdad) es su pasarela, mailway-mail-gw, y '
                  'las respuestas salen de ella.')

        if self.motor in MOTORES_JMAP:
            for ruta in ('/', '/admin', '/admin/', '/account', '/login', '/api/principal'):
                assert codigo(ruta) == 403, f'{ruta} no está bloqueada (HTTP {codigo(ruta)})'
            # JMAP pasa, pero sin credenciales el motor no hace nada.
            sin_credenciales = codigo('/jmap', '{"using":["urn:ietf:params:jmap:core"],"methodCalls":[]}')
            assert sin_credenciales == 401, f'POST /jmap sin credenciales: HTTP {sin_credenciales}'
            for ruta in ('/jmap/session', '/.well-known/jmap', '/.well-known/mta-sts.txt',
                         f'/mail/config-v1.1.xml?emailaddress={BUZON}', '/dav/card'):
                assert codigo(ruta) != 403, f'{ruta} está bloqueada'
            registrar('OK: Traefik deja pasar JMAP, los .well-known, DAV, la autoconfiguración y la salud del motor, '
                      'y responde 403 a su administración y a su autoservicio.')

        # Un cliente que dice venir de la red interna (exenta del bloqueo
        # automático) con X-Forwarded-For y con Forwarded (que el motor lee
        # antes). Traefik conserva su X-Forwarded-For y añade la IP real; la
        # pasarela entrega al motor solo esa (y la anota, al ser un acceso
        # rechazado). Un solo fallo: cuenta para el bloqueo de esa IP.
        falsa = '10.203.53.250'
        rechazo = codigo('/jmap/session', None, {'Authorization': basica('nadie@' + DOMINIO, 'mala'),
                                                 'X-Forwarded-For': falsa, 'Forwarded': f'for={falsa}'})
        assert rechazo == 401, f'acceso con una contraseña mala: HTTP {rechazo}'

        def anotado_en_pasarela():
            lineas = [json.loads(linea) for linea in docker('logs', 'mailway-mail-gw', comprobar=False).stdout.splitlines()
                      if linea.startswith('{') and '"/jmap/session"' in linea and '"estado":401' in linea]
            return lineas[-1] if lineas else None
        linea = esperar(anotado_en_pasarela, 'que la pasarela anote el acceso rechazado', segundos=30, pausa=1)
        traefik = docker('inspect', '-f', '{{(index .NetworkSettings.Networks "skyway-edge").IPAddress}}',
                         TRAEFIK_RUTAS).stdout.strip()
        assert linea['par'] == traefik, f'la pasarela no recibe la petición de Traefik: {linea}'
        assert linea['ip'] != falsa and not linea['ip'].startswith('10.203.53.'), \
            f'la pasarela ha creído el X-Forwarded-For del cliente: {linea}'
        registrar(f'OK: con un X-Forwarded-For y un Forwarded falsos, la pasarela entrega al motor la IP real '
                  f'({linea["ip"]}), no la de la red exenta.')

        if self.motor in MOTORES_JMAP:
            # El motor anota el acceso correcto con la IP de quien conecta: la
            # pasarela, nunca Traefik (la IP reenviada solo aparece en sus
            # bloqueos; la de cada caso la prueba deploy/prueba-pasarela.sh).
            pasarela = docker('inspect', '-f', '{{(index .NetworkSettings.Networks "skyway-edge").IPAddress}}',
                              'mailway-mail-gw').stdout.strip()
            desde = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S')
            sesion = codigo('/jmap', '{"using":["urn:ietf:params:jmap:core"],"methodCalls":[]}',
                            {'Authorization': basica(BUZON, self.clave_buzon), 'Forwarded': f'for={falsa}'})
            assert sesion == 200, f'POST /jmap con el buzón de prueba: HTTP {sesion}'

            def anotado():
                r = docker('logs', '--since', desde, 'mailway-mail', comprobar=False)
                lineas = [linea for linea in (r.stdout + r.stderr).splitlines()
                          if 'auth.success' in linea and BUZON in linea]
                return lineas[-1] if lineas else None
            linea = esperar(anotado, 'que el motor anote el inicio de sesión', segundos=30, pausa=1)
            vista = re.search(r'remoteIp = ([0-9a-fA-F.:]+)', linea)
            assert vista and vista.group(1) == pasarela, f'el motor no recibe la conexión de la pasarela: {linea}'
            registrar(f'OK: el motor recibe las conexiones de la pasarela ({pasarela}), no de Traefik.')

    # -- Bulwark

    def en_red(self, red: str, guion: str, entorno: dict | None = None) -> dict:
        """Un guion de Python en un contenedor efímero en esa red; los secretos, por el entorno. Devuelve su JSON."""
        nombres = [arg for nombre in (entorno or {}) for arg in ('-e', nombre)]
        r = docker('run', '--rm', '-i', '--network', red, *nombres, IMAGEN_AUX, 'python', '-I', '-', entrada=guion,
                   entorno=entorno)
        return json.loads(r.stdout.strip().splitlines()[-1])

    def admin_bulwark(self) -> dict:
        """Como el panel: por la red de Traefik, directo a la API de administración (sin la pasarela)."""
        return self.en_red('skyway-edge', r"""
import json, os, urllib.request, urllib.error
abrir = urllib.request.build_opener(urllib.request.ProxyHandler({})).open
def pedir(metodo, ruta, cuerpo=None, galleta=None):
    peticion = urllib.request.Request('http://mailway-bulwark:3000' + ruta, method=metodo,
        data=None if cuerpo is None else json.dumps(cuerpo).encode(),
        headers={'Content-Type': 'application/json', **({'Cookie': galleta} if galleta else {})})
    try:
        with abrir(peticion, timeout=20) as r:
            return r.status, r.headers.get('Set-Cookie') or '', r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, '', e.read().decode()
estado, galleta, _ = pedir('POST', '/api/admin/auth', {'password': os.environ['CLAVE']})
config = pedir('GET', '/api/admin/config', galleta=galleta.split(';')[0])[0] if estado == 200 else 0
print(json.dumps({'acceso': estado, 'config': config}))
""", {'CLAVE': self.leer_env()['BULWARK_ADMIN_PASSWORD']})

    def subir_marca_bulwark(self) -> dict:
        """Como el panel: sube una imagen de marca (multipart) a la API de administración, sin la pasarela."""
        return self.en_red('skyway-edge', r"""
import hashlib, json, os, struct, urllib.request, urllib.error, uuid, zlib
abrir = urllib.request.build_opener(urllib.request.ProxyHandler({})).open
def trozo(tipo, datos):
    return struct.pack('>I', len(datos)) + tipo + datos + struct.pack('>I', zlib.crc32(tipo + datos))
# Un PNG de 16 x 16 de verdad (Bulwark lo sirve tal cual).
filas = b''.join(b'\x00' + b'\x0f\x76\x6e' * 16 for _ in range(16))
png = (b'\x89PNG\r\n\x1a\n' + trozo(b'IHDR', struct.pack('>IIBBBBB', 16, 16, 8, 2, 0, 0, 0))
       + trozo(b'IDAT', zlib.compress(filas)) + trozo(b'IEND', b''))
host = 'mw-' + hashlib.sha256(png).hexdigest()[:32]
def pedir(metodo, ruta, datos=None, tipo='application/json', galleta=None):
    peticion = urllib.request.Request('http://mailway-bulwark:3000' + ruta, method=metodo, data=datos,
        headers={'Content-Type': tipo, **({'Cookie': galleta} if galleta else {})})
    try:
        with abrir(peticion, timeout=20) as r:
            return r.status, r.headers.get('Set-Cookie') or '', r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, '', e.read().decode()
estado, galleta, _ = pedir('POST', '/api/admin/auth', json.dumps({'password': os.environ['CLAVE']}).encode())
subida = 0
if estado == 200:
    limite = uuid.uuid4().hex
    partes = []
    for nombre, valor in (('slot', 'faviconUrl'), ('host', host)):
        partes.append(f'--{limite}\r\nContent-Disposition: form-data; name="{nombre}"\r\n\r\n{valor}\r\n'.encode())
    partes.append(f'--{limite}\r\nContent-Disposition: form-data; name="file"; filename="favicon.png"\r\n'
                  'Content-Type: image/png\r\n\r\n'.encode() + png + b'\r\n')
    partes.append(f'--{limite}--\r\n'.encode())
    subida = pedir('POST', '/api/admin/branding', b''.join(partes), f'multipart/form-data; boundary={limite}',
                   galleta.split(';')[0])[0]
print(json.dumps({'acceso': estado, 'subida': subida, 'fichero': f'domain__{host}__faviconUrl.png',
                  'sha256': hashlib.sha256(png).hexdigest()}))
""", {'CLAVE': self.leer_env()['BULWARK_ADMIN_PASSWORD']})

    def marca_por_pasarela(self, fichero: str) -> dict:
        """Lo que haría un navegador por Traefik: la imagen de marca subida, por la pasarela de Bulwark."""
        return self.en_red('skyway-edge', r"""
import hashlib, json, os, urllib.request, urllib.error
abrir = urllib.request.build_opener(urllib.request.ProxyHandler({})).open
ruta = 'http://mailway-bulwark-gw:8080/api/admin/branding/' + os.environ['FICHERO']
def pedir(metodo, datos=None):
    peticion = urllib.request.Request(ruta, method=metodo, data=datos,
        headers={'Host': 'webmail.mailway.test', 'X-Forwarded-Proto': 'https'})
    try:
        with abrir(peticion, timeout=20) as r:
            return r.status, r.headers.get('Content-Type') or '', r.read()
    except urllib.error.HTTPError as e:
        return e.code, '', e.read()
estado, tipo, datos = pedir('GET')
print(json.dumps({'estado': estado, 'tipo': tipo, 'sha256': hashlib.sha256(datos).hexdigest(),
                  'cabeza': pedir('HEAD')[0], 'borrar': pedir('DELETE')[0], 'subir': pedir('POST', b'x')[0]}))
""", {'FICHERO': fichero})

    def por_pasarela_bulwark(self, clave: str) -> dict:
        """Lo que haría Traefik: a la pasarela de Bulwark con el nombre de un webmail."""
        return self.en_red('skyway-edge', r"""
import json, os, urllib.request, urllib.error
abrir = urllib.request.build_opener(urllib.request.ProxyHandler({})).open
def pedir(metodo, ruta, cuerpo=None):
    peticion = urllib.request.Request('http://mailway-bulwark-gw:8080' + ruta, method=metodo,
        data=None if cuerpo is None else json.dumps(cuerpo).encode(),
        headers={'Host': 'webmail.mailway.test', 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json',
                 'Origin': 'https://webmail.mailway.test'})
    try:
        with abrir(peticion, timeout=30) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()
verifica = lambda clave: json.loads(pedir('POST', '/api/auth/verify', {
    'serverUrl': 'https://' + os.environ['MAIL'], 'username': os.environ['BUZON'], 'password': clave})[1]).get('result')
print(json.dumps({
    'salud': pedir('GET', '/api/health')[1],
    'admin': pedir('GET', '/api/admin/config')[0],
    'acceso_admin': pedir('POST', '/api/admin/auth', {'password': 'x'})[0],
    'buena': verifica(os.environ['CLAVE']),
    'mala': verifica('no-es-esta'),
}))
""", {'CLAVE': clave, 'MAIL': MAIL, 'BUZON': BUZON})

    def bulwark_sano(self) -> None:
        for contenedor in ('mailway-bulwark', 'mailway-bulwark-gw'):
            esperar(lambda c=contenedor: docker('inspect', '-f', '{{.State.Health.Status}}', c,
                                                comprobar=False).stdout.strip() == 'healthy',
                    f'que {contenedor} esté sano', segundos=180)

    def comprobar_bulwark(self) -> None:
        salida = self.instalador('--activar-bulwark')
        env = self.leer_env()
        sesion, admin = env.get('BULWARK_SESSION_SECRET', ''), env.get('BULWARK_ADMIN_PASSWORD', '')
        ocultar(*[v for v in (sesion, admin) if v])
        assert env.get('MAILWAY_BULWARK') == '1', env.get('MAILWAY_BULWARK')
        assert len(sesion) >= 32 and len(admin) >= 32, 'faltan los secretos de Bulwark en deploy/.env'
        assert sesion not in salida and admin not in salida, 'el instalador muestra un secreto de Bulwark'
        assert env.get('MAILWAY_BULWARK_URL') == 'http://mailway-bulwark:3000', env.get('MAILWAY_BULWARK_URL')
        assert env.get('MAILWAY_BULWARK_BACKEND_URL') == 'http://mailway-bulwark-gw:8080'
        self.bulwark_sano()
        registrar('OK: --activar-bulwark: Bulwark y su pasarela sanos, con sus dos secretos generados (sin '
                  'mostrarlos) y las direcciones del panel en deploy/.env.')

        def redes(contenedor: str) -> set:
            return set(json.loads(docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', contenedor).stdout))

        def publicados(contenedor: str) -> str:
            return docker('inspect', '-f', '{{json .HostConfig.PortBindings}}', contenedor).stdout.strip()
        assert redes('mailway-bulwark') == {'mailway-internal', 'skyway-edge'}, redes('mailway-bulwark')
        assert redes('mailway-bulwark-gw') == {'skyway-edge'}, redes('mailway-bulwark-gw')
        for contenedor in ('mailway-bulwark', 'mailway-bulwark-gw'):
            assert publicados(contenedor) in ('{}', 'null'), f'{contenedor} publica puertos: {publicados(contenedor)}'
            assert docker('inspect', '-f', '{{.HostConfig.ReadonlyRootfs}}', contenedor).stdout.strip() == 'true'
        huella = docker('inspect', '-f', '{{index .Config.Labels "mailway.bulwark-gw-config"}}',
                        'mailway-bulwark-gw').stdout.strip()
        assert re.fullmatch(r'[0-9a-f]{16}', huella), f'sin la huella de la configuración de la pasarela: {huella!r}'
        registrar('OK: Bulwark solo en la red interna y la de Traefik, su pasarela solo en la de Traefik, sin '
                  'puertos publicados, con la raíz en solo lectura y la huella de su configuración.')

        datos = self.admin_bulwark()
        assert datos == {'acceso': 200, 'config': 200}, f'API de administración por dentro: {datos}'
        datos = self.por_pasarela_bulwark(self.clave_buzon)
        assert '"healthy"' in datos['salud'], datos
        assert datos['admin'] == 404 and datos['acceso_admin'] == 404, f'administración por la pasarela: {datos}'
        assert datos['buena'] == 'ok' and datos['mala'] == 'unauthorized', f'acceso con el buzón: {datos}'
        registrar('OK: la API de administración de Bulwark responde directamente (como al panel) y da 404 '
                  'por la pasarela; Bulwark comprueba el buzón por la red exenta y el 443 interno del motor '
                  '(contraseña buena «ok», mala «unauthorized»).')

        # La marca de cada cliente: el panel sube sus imágenes a /app/data/admin
        # (volumen mailway-bulwark-admin, escribible con la raíz en solo
        # lectura) y el navegador las lee por la pasarela, que no deja cambiarlas.
        marca = self.subir_marca_bulwark()
        assert marca['acceso'] == 200 and marca['subida'] == 200, f'subida de una imagen de marca: {marca}'
        leida = self.marca_por_pasarela(marca['fichero'])
        assert leida['estado'] == 200 and leida['tipo'].startswith('image/png') and leida['sha256'] == marca['sha256'], \
            f'la imagen de marca por la pasarela: {leida}'
        assert leida['cabeza'] == 200 and leida['borrar'] == 404 and leida['subir'] == 404, \
            f'métodos de la marca por la pasarela: {leida}'
        registrar('OK: el panel sube una imagen de marca a Bulwark (volumen de administración escribible) y la '
                  'pasarela la sirve con GET y HEAD, sin dejar borrarla ni sustituirla.')

        salida = self.instalador('--comprobar', entorno=COMPROBAR_SOLO_MOTOR)
        for texto in ('Bulwark responde a través de su pasarela', 'Bulwark verifica el certificado de',
                      'El motor sirve HTTPS en su 443 interno'):
            assert texto in salida, f'--comprobar no dice «{texto}»'
        salida = self.instalador('--estado-bulwark', codigo=1)
        assert 'mailway-bulwark: en marcha y sano' in salida and 'mailway-bulwark-gw: en marcha y sano' in salida
        # El Skyway simulado no despliega el panel: no tiene sus variables, y se dice.
        assert 'no tiene las tres variables de Bulwark' in salida, '--estado-bulwark no mira el panel'
        registrar('OK: --comprobar revisa Bulwark (salud, certificado del 443 interno) y --estado-bulwark dice qué '
                  'falta en el panel.')

        antes = docker('inspect', '-f', '{{.Id}}', 'mailway-bulwark').stdout.strip()
        self.instalar()
        assert docker('inspect', '-f', '{{.Id}}', 'mailway-bulwark').stdout.strip() == antes, \
            'una actualización sin cambios recrea Bulwark'
        env = self.leer_env()
        assert (env.get('BULWARK_SESSION_SECRET'), env.get('BULWARK_ADMIN_PASSWORD')) == (sesion, admin), \
            'una actualización cambia los secretos de Bulwark'
        registrar('OK: una actualización conserva Bulwark (mismo contenedor) y sus secretos.')

        self.instalador('--desactivar-bulwark')
        for contenedor in ('mailway-bulwark', 'mailway-bulwark-gw'):
            assert docker('inspect', contenedor, comprobar=False).returncode != 0, f'{contenedor} sigue tras desactivarlo'
        for volumen in ('mailway-bulwark-ajustes', 'mailway-bulwark-admin', 'mailway-bulwark-estado'):
            assert docker('volume', 'inspect', volumen, comprobar=False).returncode == 0, f'se ha borrado {volumen}'
        env = self.leer_env()
        assert env.get('MAILWAY_BULWARK') == '0' and 'MAILWAY_BULWARK_URL' not in env, env.get('MAILWAY_BULWARK')
        assert (env.get('BULWARK_SESSION_SECRET'), env.get('BULWARK_ADMIN_PASSWORD')) == (sesion, admin)
        self.instalar()
        assert docker('inspect', 'mailway-bulwark', comprobar=False).returncode != 0, \
            'una actualización vuelve a levantar Bulwark desactivado'
        registrar('OK: --desactivar-bulwark retira sus contenedores y las direcciones del panel, y conserva sus '
                  'volúmenes y sus secretos; una actualización no lo vuelve a levantar.')

        self.instalador('--activar-bulwark')
        self.bulwark_sano()
        datos = self.admin_bulwark()
        assert datos == {'acceso': 200, 'config': 200}, f'API de administración tras reactivarlo: {datos}'
        leida = self.marca_por_pasarela(marca['fichero'])
        assert leida['estado'] == 200 and leida['sha256'] == marca['sha256'], f'la marca tras reactivarlo: {leida}'
        registrar('OK: activado de nuevo, Bulwark conserva su administración (la misma contraseña), la marca '
                  'subida y sus secretos.')

    # -- migración

    def sembrar_015(self) -> None:
        """Lo que tendría un servidor real: dos dominios con DKIM, buzones, uno suspendido y un alias externo."""
        self.crear_dominio_015(DOMINIO_2)
        for dominio in (DOMINIO, DOMINIO_2):
            for algoritmo in ('Ed25519', 'Rsa'):
                self.api('POST', '/api/dkim', {'id': None, 'algorithm': algoritmo, 'domain': dominio, 'selector': None})
        self.crear_buzon_015(SEGUNDO, self.clave_segundo)
        self.crear_buzon_015(SUSPENDIDO, self.clave_suspendido, suspendido=True)
        self.api('POST', '/api/principal', {'type': 'list', 'name': ALIAS, 'description': 'Alias', 'secrets': [],
                                            'emails': [ALIAS], 'roles': [],
                                            **{**self.VACIO_015, 'members': [BUZON], 'externalMembers': [EXTERNO]}})
        self.guardar_estado_panel({**self.leer_estado_panel(), 'dominios': [DOMINIO, DOMINIO_2],
                                   'buzones': [BUZON, SEGUNDO, SUSPENDIDO], 'alias': [ALIAS],
                                   'suspendidos': [SUSPENDIDO]})
        self.dkim_antes = self.dkim_015()
        assert len(self.dkim_antes) == 4, f'firmas DKIM de la 0.15: {sorted(self.dkim_antes)}'
        registrar(f'OK: 0.15 con {DOMINIO} y {DOMINIO_2} (4 firmas DKIM), 3 buzones (uno suspendido) y el alias '
                  f'{ALIAS} con un destino externo.')

    def dkim_015(self) -> set:
        items = self.api('GET', '/api/settings/list?prefix=signature&limit=1000').get('items') or {}
        if isinstance(items, list):
            items = {i.get('key'): i.get('value') for i in items}
        firmas: dict = {}
        for clave, valor in items.items():
            identificador, _, campo = clave.rpartition('.')
            if campo in ('domain', 'selector'):
                firmas.setdefault(identificador, {})[campo] = valor
        return {(f['domain'], f['selector']) for f in firmas.values() if 'domain' in f and 'selector' in f}

    def dkim_016(self) -> set:
        dominios = {d['id']: d.get('name') for d in self.lista_016('Domain', ['name'])}
        return {(dominios.get(f.get('domainId')), f.get('selector'))
                for f in self.lista_016('DkimSignature', ['domainId', 'selector'])}

    def entregar(self) -> None:
        """Un correo de fuera, por el 25, al buzón de prueba."""
        self.asunto = 'Migracion ' + secrets.token_hex(6)

        class SmtpLocal(smtplib.SMTP):
            def _get_socket(self, host, port, timeout):
                return socket.create_connection((DIRECCION, port), timeout)

        with SmtpLocal(MAIL, 25, timeout=120) as smtp:
            smtp.ehlo('remitente.example')
            smtp.sendmail('alguien@remitente.example', [BUZON],
                          f'From: alguien@remitente.example\r\nTo: {BUZON}\r\nSubject: {self.asunto}\r\n'
                          f'Message-ID: <{self.asunto.replace(" ", ".")}@remitente.example>\r\n\r\n'
                          f'Cuerpo de {self.asunto}\r\n')
        esperar(self.correo_entregado, 'que el correo llegue al buzón', segundos=90)
        registrar(f'OK: correo «{self.asunto}» entregado por el 25 y leído por IMAP.')

    def correo_entregado(self) -> bool:
        # En todas las carpetas, no solo INBOX: con salida a Internet (la CI)
        # el filtro de spam del motor lleva el mensaje de prueba, de un
        # remitente sin SPF, DKIM ni DMARC, a la de correo no deseado, y lo que
        # se comprueba es que llegó al buzón.
        with self.imap(BUZON, self.clave_buzon) as sesion:
            for carpeta in carpetas_imap(sesion):
                tipo, _ = sesion.select(comillas_imap(carpeta), readonly=True)
                if tipo != 'OK':
                    continue
                _, encontrados = sesion.search(None, 'SUBJECT', f'"{self.asunto}"')
                if not encontrados[0].split():
                    continue
                _, partes = sesion.fetch(encontrados[0].split()[0], '(BODY.PEEK[TEXT])')
                if f'Cuerpo de {self.asunto}' in partes[0][1].decode():
                    return True
            return False

    def comprobar_datos(self, que: str) -> None:
        """El mismo correo con la misma contraseña, el otro dominio, y el suspendido sin poder entrar."""
        assert self.correo_entregado(), f'{que}: el correo no está en el buzón'
        with self.imap(SEGUNDO, self.clave_segundo):
            pass
        if self.clave_aplicacion:
            # La contraseña de aplicación creada en la 0.16 sigue valiendo
            # (stalwart-migrate copia las credenciales).
            with self.imap(BUZON, self.clave_aplicacion):
                pass
            registrar(f'OK: {que}: la contraseña de aplicación del buzón sigue valiendo.')
        if PANEL_REAL:
            # El panel de verdad no conoce los buzones de la prueba: no puede
            # volver a suspender el que el script oficial no conserva.
            registrar(f'OK: {que}: el correo se lee por IMAP con la misma contraseña y el otro dominio funciona.')
            return
        try:
            self.imap(SUSPENDIDO, self.clave_suspendido).logout()
        except imaplib.IMAP4.error:
            pass
        else:
            raise AssertionError(f'{que}: el buzón suspendido puede entrar')
        registrar(f'OK: {que}: el correo se lee por IMAP con la misma contraseña, el otro dominio funciona y el '
                  'buzón suspendido no entra.')

    def motor_sano(self) -> str:
        esperar(lambda: docker('inspect', '-f', '{{.State.Health.Status}}', 'mailway-mail').stdout.strip() == 'healthy',
                'que el motor esté sano', segundos=180)
        return docker('inspect', '-f', '{{.Config.Image}}', 'mailway-mail').stdout.strip()

    def carpetas(self, orden: str) -> list:
        return sorted(self.migraciones.glob(f'{orden}-*')) if self.migraciones.exists() else []

    def comprobar_trabajo(self, carpeta: Path) -> None:
        """El registro no lleva secretos y lo que los lleva ya no está."""
        for fichero in sorted(carpeta.glob('*.log')):
            registro = fichero.read_text(errors='replace')
            for secreto in SECRETOS:
                assert secreto not in registro, f'un secreto aparece en {fichero}'
        for fichero in ('settings.json', 'principals.json', 'export.json', 'env-antes', 'migrate_v016.py'):
            assert not (carpeta / fichero).exists(), f'queda {fichero} en {carpeta}'
        assert not (carpeta / 'dependencias').exists(), f'quedan las dependencias en {carpeta}'

    def sin_mantenimiento(self, motor: str | None = None) -> None:
        """Lo que dice la herramienta del motor del panel (la simulada o la de verdad); con motor, también su serie."""
        r = docker('exec', '-u', 'node', PANEL, 'node', 'server/dist/tools/motor.js', 'estado', comprobar=False)
        estado = json.loads(r.stdout.strip().splitlines()[-1])
        assert estado['mantenimiento']['activo'] is False, f'el panel sigue en mantenimiento: {estado}'
        if motor in SERIE:
            assert estado.get('serie') == SERIE[motor], f'el panel no ve {NOMBRE_SERIE[motor]}: {estado}'

    def migrar_sin_requisitos(self, imagen: str = 'stalwart:v0.15') -> None:
        """Lo que la comprobación final exige sin depender del motor se mira antes: si falla, no empieza."""
        # El paso anterior puede haber reiniciado el motor: con él aún
        # arrancando, la migración se negaría por eso y no por lo que se prueba.
        self.motor_sano()
        antes = self.env.read_bytes()
        volumenes = set(docker('volume', 'ls', '-q').stdout.split())
        self.env.write_bytes(antes + b"MAILWAY_ADOPCION_PENDIENTE='servidor'\n")
        salida = self.instalador('--migrar-motor', '-y', codigo=1)
        for texto in ('MAILWAY_ADOPCION_PENDIENTE', 'Antes de migrar, corrige lo indicado arriba', 'No se ha cambiado nada'):
            assert texto in salida, f'la migración que no empieza no dice «{texto}»'
        assert 'Vuelta atrás' not in salida, 'ha llegado a cambiar algo'
        assert imagen in self.motor_sano(), f'el motor ya no es {imagen}'
        assert set(docker('volume', 'ls', '-q').stdout.split()) == volumenes, 'ha creado o borrado volúmenes'
        self.sin_mantenimiento()
        self.env.write_bytes(antes)
        # La carpeta de trabajo lleva la hora al segundo (migracion-motor-AAAAMMDD-HHMMSS) y esta orden
        # termina en menos de un segundo: sin esperar, la siguiente migración puede empezar en el mismo
        # segundo, encontrarse la carpeta ya creada y parar antes de llegar a la vuelta atrás.
        time.sleep(1)
        registrar('OK: con algo que la comprobación final exige y no depende del motor (la identidad pendiente en '
                  'el panel), la migración no empieza y no cambia nada.')

    def migrar_con_fallo(self) -> None:
        antes = self.env.read_bytes()
        self.guardar_estado_panel({**self.leer_estado_panel(), 'fallar': {'provisionar': True}})
        salida = self.instalador('--migrar-motor', '-y', codigo=1)
        assert 'Vuelta atrás: Stalwart 0.15' in salida, 'no se ve la vuelta atrás'
        assert 'stalwart:v0.15' in self.motor_sano(), 'el motor no ha vuelto a la 0.15'
        assert self.env.read_bytes() == antes, 'deploy/.env ha cambiado tras la vuelta atrás'
        self.sin_mantenimiento()
        self.comprobar_trabajo(self.carpetas('migracion-motor')[-1])
        self.comprobar_datos('tras la vuelta atrás automática')
        self.sirve(self.primero, 'el certificado de Traefik (de nuevo con la 0.15)')
        estado = self.leer_estado_panel()
        estado.pop('fallar')
        self.guardar_estado_panel(estado)
        registrar('OK: la migración que falla vuelve sola a la 0.15 sin cambiar deploy/.env ni perder datos.')

    def comprobacion_completa(self, salida: str, que: str) -> None:
        """La comprobación de --comprobar entera: también el panel, Traefik y lo de Internet."""
        assert 'unbound variable' not in salida, f'a {que} le falta una variable de deploy/.env'
        for texto in (f'{PANEL}: en marcha y sano', 'El webmail llega al panel', 'Traefik lee las rutas de Mailway',
                      '== DNS público, PTR y puerto 25 de salida =='):
            assert texto in salida, f'{que} no dice «{texto}»'

    def migrar(self) -> None:
        salida = self.instalador('--migrar-motor', '-y')
        self.comprobacion_completa(salida, 'la comprobación final de la migración')
        assert 'stalwart:v0.16' in self.motor_sano(), 'el motor no es la 0.16'
        env = self.leer_env()
        assert env.get('MAILWAY_MOTOR') == MOTOR_016, env.get('MAILWAY_MOTOR')
        assert re.fullmatch(r'mailway-stalwart-data-\d{8}-\d{6}', env.get('MAILWAY_STALWART_DATA_VOLUME', '')), \
            env.get('MAILWAY_STALWART_DATA_VOLUME')
        assert env.get('MAILWAY_MOTOR_MIGRADO'), 'falta MAILWAY_MOTOR_MIGRADO'
        self.sin_mantenimiento()
        self.comprobar_trabajo(self.carpetas('migracion-motor')[-1])
        self.comprobar_datos('tras migrar')
        listas = [lista for lista in self.lista_016('MailingList') if lista.get('emailAddress') == ALIAS]
        assert listas and EXTERNO in json.dumps(listas), f'el alias {ALIAS} no está con su destino externo: {listas}'
        despues = {f for f in self.dkim_016() if f[0] != MAIL}
        assert despues == self.dkim_antes, f'firmas DKIM: antes {sorted(self.dkim_antes)}, después {sorted(despues)}'
        self.sirve(self.primero, 'el certificado de Traefik con la 0.16', con_587=True)
        self.comprobar_ajustes_jmap(MOTOR_016)
        registrar(f'OK: migración a la 0.16, con el alias y su destino externo y las {len(despues)} firmas DKIM '
                  'de antes.')

    def revertir(self) -> None:
        salida = self.instalador('--revertir-motor', '-y')
        self.comprobacion_completa(salida, 'la comprobación de --revertir-motor')
        assert 'stalwart:v0.15' in self.motor_sano(), 'el motor no ha vuelto a la 0.15'
        env = self.leer_env()
        assert env.get('MAILWAY_MOTOR') == MOTOR_015 and not env.get('MAILWAY_MOTOR_MIGRADO'), env
        self.sin_mantenimiento()
        self.comprobar_datos('tras revertir')
        self.sirve(self.primero, 'el certificado de Traefik (de nuevo con la 0.15)')
        registrar('OK: --revertir-motor vuelve a la 0.15 con sus datos.')

    def retirar(self) -> None:
        self.instalador('--retirar-motor-anterior', '-y', entorno={'MAILWAY_RETIRAR_VOLUMEN': 'otro-volumen'},
                        codigo=1)
        assert docker('volume', 'inspect', 'mailway-mail-data', comprobar=False).returncode == 0, \
            'se ha borrado el volumen de la 0.15 con un nombre que no coincide'
        salida = self.instalador('--retirar-motor-anterior', '-y',
                                 entorno={'MAILWAY_RETIRAR_VOLUMEN': 'mailway-mail-data'})
        assert docker('volume', 'inspect', 'mailway-mail-data', comprobar=False).returncode != 0, \
            'el volumen de la 0.15 sigue ahí'
        assert 'intentos de migración' in salida, 'no se dicen los volúmenes de los intentos que volvieron atrás'
        # La actualización siguiente no vuelve a crear el volumen de la 0.15.
        self.instalar()
        assert docker('volume', 'inspect', 'mailway-mail-data', comprobar=False).returncode != 0, \
            'la actualización ha vuelto a crear el volumen de la 0.15'
        assert 'stalwart:v0.16' in self.motor_sano()
        self.comprobar_datos('tras retirar la 0.15 y actualizar')
        registrar('OK: --retirar-motor-anterior borra solo el volumen de la 0.15, y solo con su nombre; la '
                  'actualización siguiente no lo vuelve a crear.')

    # -- migración de la 0.16 a la 1.x

    def sembrar_016(self) -> None:
        """Como sembrar_015, en la 0.16 y como lo hace el panel: DKIM automático y una contraseña de aplicación."""
        dominio_2 = self.crear_dominio_jmap(DOMINIO_2)
        self.crear_buzon_jmap(SEGUNDO, self.clave_segundo, dominio_2)
        self.crear_buzon_jmap(SUSPENDIDO, self.clave_suspendido, self.id_dominio_jmap(DOMINIO), suspendido=True)
        r = self.jmap([['x:MailingList/set', {'create': {'l': {
            'name': ALIAS.split('@')[0], 'domainId': self.id_dominio_jmap(DOMINIO), 'description': 'Alias',
            'recipients': {BUZON: True, EXTERNO: True}}}}, 'l']])
        assert 'l' in (r['l'].get('created') or {}), f'el motor no creó el alias: {r["l"]}'
        # La contraseña de aplicación la genera el motor y solo la da aquí.
        cuenta = next(c['id'] for c in self.lista_016('Account', ['emailAddress']) if c.get('emailAddress') == BUZON)
        r = self.jmap([['x:AppPassword/set', {'accountId': cuenta, 'create': {'k': {
            'description': 'Prueba de la migración', 'permissions': {'@type': 'Inherit'}, 'allowedIps': {}}}}, 'k']])
        creada = (r['k'].get('created') or {}).get('k') or {}
        assert creada.get('secret'), f'el motor no creó la contraseña de aplicación: {r["k"]}'
        self.clave_aplicacion = creada['secret']
        ocultar(self.clave_aplicacion)
        with self.imap(BUZON, self.clave_aplicacion):
            pass
        self.guardar_estado_panel({**self.leer_estado_panel(), 'dominios': [DOMINIO, DOMINIO_2],
                                   'buzones': [BUZON, SEGUNDO, SUSPENDIDO], 'alias': [ALIAS],
                                   'suspendidos': [SUSPENDIDO]})
        # Las claves DKIM las crea el motor en una tarea (Ed25519 y RSA por dominio).
        self.dkim_antes = esperar(lambda: (lambda f: f if len(f) >= 4 else None)(
            {f for f in self.dkim_016() if f[0] in (DOMINIO, DOMINIO_2)}), 'las firmas DKIM automáticas', segundos=120)
        registrar(f'OK: 0.16 con {DOMINIO} y {DOMINIO_2} ({len(self.dkim_antes)} firmas DKIM), 3 buzones (uno '
                  f'suspendido), una contraseña de aplicación y el alias {ALIAS} con un destino externo.')

    def id_dominio_jmap(self, dominio: str) -> str:
        return next(d['id'] for d in self.lista_016('Domain', ['name']) if d.get('name') == dominio)

    def permisos_de_roles(self) -> str:
        """STALWART_UPDATE_ROLE_PERMISSIONS del motor en marcha (el compose la toma de MAILWAY_STALWART_PERMISOS_ROLES)."""
        entorno = docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', 'mailway-mail').stdout
        return next((linea.split('=', 1)[1] for linea in entorno.splitlines()
                     if linea.startswith('STALWART_UPDATE_ROLE_PERMISSIONS=')), '')

    def migrar_1_con_fallo(self) -> None:
        antes = self.env.read_bytes()
        volumenes = set(docker('volume', 'ls', '-q').stdout.split())
        self.guardar_estado_panel({**self.leer_estado_panel(), 'fallar': {'provisionar': True}})
        salida = self.instalador('--migrar-motor', '-y', codigo=1)
        assert 'Vuelta atrás: Stalwart 0.16' in salida, 'no se ve la vuelta atrás'
        assert 'stalwart:v0.16' in self.motor_sano(), 'el motor no ha vuelto a la 0.16'
        assert self.env.read_bytes() == antes, 'deploy/.env ha cambiado tras la vuelta atrás'
        # Los volúmenes del intento se conservan (nunca se borra uno) y los de la 0.16 siguen.
        nuevos = set(docker('volume', 'ls', '-q').stdout.split()) - volumenes
        assert volumenes <= set(docker('volume', 'ls', '-q').stdout.split()), 'falta un volumen de antes'
        assert any(re.fullmatch(r'mailway-stalwart1-data-\d{8}-\d{6}', v) for v in nuevos), nuevos
        self.sin_mantenimiento(MOTOR_016)
        self.comprobar_trabajo(self.carpetas('migracion-motor')[-1])
        self.comprobar_datos('tras la vuelta atrás automática a la 0.16')
        self.sirve(self.primero, 'el certificado de Traefik (de nuevo con la 0.16)', con_587=True)
        estado = self.leer_estado_panel()
        estado.pop('fallar')
        self.guardar_estado_panel(estado)
        registrar('OK: la migración a la 1.x que falla vuelve sola a la 0.16 sin cambiar deploy/.env ni perder datos, '
                  'y conserva los volúmenes del intento.')

    def migrar_1_con_fallo_abierto(self) -> None:
        """Falla con la 1.x definitiva ya abierta: lo que tiene vuelve a la 0.16 con stalwart-migrate rollback,
        a unos volúmenes nuevos, comprobados antes de abrirlos."""
        antes = self.leer_env()
        volumenes = set(docker('volume', 'ls', '-q').stdout.split())
        self.guardar_estado_panel({**self.leer_estado_panel(), 'fallar': {'provisionar': 2}, 'provisionados': 0})
        salida = self.instalador('--migrar-motor', '-y', codigo=1)
        for texto in ('Stalwart 1.x en marcha con los puertos de correo', 'Vuelta atrás: Stalwart 0.16',
                      'verificados por stalwart-migrate', 'En la 0.16 devuelta está todo', 'con lo que recibió la 1.x'):
            assert texto in salida, f'la vuelta atrás con la 1.x abierta no dice «{texto}»'
        assert 'stalwart:v0.16' in self.motor_sano(), 'el motor no ha vuelto a la 0.16'
        env = self.leer_env()
        assert env.get('MAILWAY_MOTOR') == MOTOR_016, env.get('MAILWAY_MOTOR')
        for clave, patron in (('MAILWAY_STALWART_DATA_VOLUME', r'mailway-stalwart-data-\d{8}-\d{6}'),
                              ('MAILWAY_STALWART_ETC_VOLUME', r'mailway-stalwart-etc-\d{8}-\d{6}')):
            assert re.fullmatch(patron, env.get(clave, '')) and env[clave] != antes.get(clave), f'{clave}={env.get(clave)}'
        # Lo demás, como estaba (sin nada de la 1.x).
        quitar = ('MAILWAY_STALWART_DATA_VOLUME', 'MAILWAY_STALWART_ETC_VOLUME')
        assert {k: v for k, v in env.items() if k not in quitar} == {k: v for k, v in antes.items() if k not in quitar}, \
            'deploy/.env ha cambiado algo más que los volúmenes de la 0.16'
        # Nunca se borra un volumen: siguen los de antes y los de la 1.x del intento.
        despues = set(docker('volume', 'ls', '-q').stdout.split())
        assert volumenes <= despues, f'falta un volumen de antes: {volumenes - despues}'
        assert any(re.fullmatch(r'mailway-stalwart1-data-\d{8}-\d{6}', v) for v in despues - volumenes), despues - volumenes
        self.sin_mantenimiento(MOTOR_016)
        self.comprobar_trabajo(self.carpetas('migracion-motor')[-1])
        self.comprobar_datos('tras la vuelta atrás con la 1.x ya abierta')
        self.sirve(self.primero, 'el certificado de Traefik (de nuevo con la 0.16)', con_587=True)
        self.comprobar_ajustes_jmap(MOTOR_016)
        estado = self.leer_estado_panel()
        for clave in ('fallar', 'provisionados'):
            estado.pop(clave)
        self.guardar_estado_panel(estado)
        registrar('OK: la migración a la 1.x que falla con la 1.x ya abierta devuelve lo que tiene a unos volúmenes '
                  'nuevos de la 0.16, comprobados antes de abrirlos, sin perder datos.')

    def migrar_1(self) -> None:
        salida = self.instalador('--migrar-motor', '-y')
        self.comprobacion_completa(salida, 'la comprobación final de la migración a la 1.x')
        for texto in ('Every question has an answer', 'verify: ', 'El panel trabaja ya con Stalwart 1.x'):
            assert texto in salida, f'la migración a la 1.x no dice «{texto}»'
        assert 'stalwart:v1.' in self.motor_sano(), 'el motor no es la 1.x'
        env = self.leer_env()
        assert env.get('MAILWAY_MOTOR') == MOTOR_1, env.get('MAILWAY_MOTOR')
        for clave, patron in (('MAILWAY_STALWART1_DATA_VOLUME', r'mailway-stalwart1-data-\d{8}-\d{6}'),
                              ('MAILWAY_STALWART1_ETC_VOLUME', r'mailway-stalwart1-etc-\d{8}-\d{6}'),
                              ('MAILWAY_MIGRACION_ESTADO_VOLUME', r'mailway-stalwart-migrate-\d{8}-\d{6}')):
            assert re.fullmatch(patron, env.get(clave, '')), f'{clave}={env.get(clave)}'
            assert docker('volume', 'inspect', env[clave], comprobar=False).returncode == 0, f'no existe {env[clave]}'
        assert env.get('MAILWAY_MOTOR_MIGRADO_1'), 'falta MAILWAY_MOTOR_MIGRADO_1'
        # Mientras se puede volver a la 0.16, los roles sin los permisos nuevos
        # de la 1.x (con ellos, stalwart-migrate rollback no lee sus datos).
        assert env.get('MAILWAY_STALWART_PERMISOS_ROLES') == 'false', env.get('MAILWAY_STALWART_PERMISOS_ROLES')
        assert self.permisos_de_roles() == 'false', self.permisos_de_roles()
        self.sin_mantenimiento(MOTOR_1)
        self.comprobar_trabajo(self.carpetas('migracion-motor')[-1])
        self.comprobar_datos('tras migrar a la 1.x')
        listas = [lista for lista in self.lista_016('MailingList', ['emailAddress', 'recipients'])
                  if lista.get('emailAddress') == ALIAS]
        assert listas and EXTERNO in json.dumps(listas), f'el alias {ALIAS} no está con su destino externo: {listas}'
        despues = {f for f in self.dkim_016() if f[0] in (DOMINIO, DOMINIO_2)}
        assert despues == self.dkim_antes, f'firmas DKIM: antes {sorted(self.dkim_antes)}, después {sorted(despues)}'
        self.sirve(self.primero, 'el certificado de Traefik con la 1.x', con_587=True)
        self.comprobar_ajustes_jmap(MOTOR_1)
        registrar(f'OK: migración a la 1.x, con el alias y su destino externo, las {len(despues)} firmas DKIM de '
                  'antes y los roles sin los permisos nuevos mientras se puede volver.')

    def revertir_1(self) -> None:
        env_antes = self.leer_env()
        salida = self.instalador('--revertir-motor', '-y')
        self.comprobacion_completa(salida, 'la comprobación de --revertir-motor a la 0.16')
        # Lo que tiene la 1.x, anotado antes de pararla y exigido a la 0.16 devuelta antes de abrirla.
        for texto in ('En la 1.x: dominios:', 'verificados por stalwart-migrate', 'En la 0.16 devuelta está todo'):
            assert texto in salida, f'--revertir-motor no dice «{texto}»'
        assert 'stalwart:v0.16' in self.motor_sano(), 'el motor no ha vuelto a la 0.16'
        env = self.leer_env()
        assert env.get('MAILWAY_MOTOR') == MOTOR_016, env
        for clave in ('MAILWAY_MOTOR_MIGRADO_1', 'MAILWAY_MIGRACION_ESTADO_VOLUME', 'MAILWAY_STALWART1_DATA_VOLUME',
                      'MAILWAY_STALWART_PERMISOS_ROLES'):
            assert not env.get(clave), f'{clave} sigue en deploy/.env: {env.get(clave)}'
        assert re.fullmatch(r'mailway-stalwart-data-\d{8}-\d{6}', env.get('MAILWAY_STALWART_DATA_VOLUME', '')), \
            env.get('MAILWAY_STALWART_DATA_VOLUME')
        # Lo de la 1.x se conserva (nunca se borra un volumen).
        for clave in ('MAILWAY_STALWART1_ETC_VOLUME', 'MAILWAY_STALWART1_DATA_VOLUME', 'MAILWAY_MIGRACION_ESTADO_VOLUME'):
            assert docker('volume', 'inspect', env_antes[clave], comprobar=False).returncode == 0, \
                f'se ha borrado {env_antes[clave]}'
        self.sin_mantenimiento(MOTOR_016)
        self.comprobar_trabajo(self.carpetas('revertir-motor')[-1])
        # self.asunto es el correo entregado con la 1.x: vuelve con lo demás.
        self.comprobar_datos('tras revertir a la 0.16 (con el correo recibido en la 1.x)')
        self.sirve(self.primero, 'el certificado de Traefik (de nuevo con la 0.16)', con_587=True)
        self.comprobar_ajustes_jmap(MOTOR_016)
        registrar('OK: --revertir-motor vuelve a la 0.16 con sus datos y lo recibido en la 1.x, en volúmenes nuevos.')

    def retirar_1(self) -> None:
        env = self.leer_env()
        datos_016, etc_016 = env['MAILWAY_STALWART_DATA_VOLUME'], env['MAILWAY_STALWART_ETC_VOLUME']
        estado = env['MAILWAY_MIGRACION_ESTADO_VOLUME']
        self.instalador('--retirar-motor-anterior', '-y', entorno={'MAILWAY_RETIRAR_VOLUMEN': 'otro-volumen'},
                        codigo=1)
        for volumen in (datos_016, etc_016, estado):
            assert docker('volume', 'inspect', volumen, comprobar=False).returncode == 0, \
                f'se ha borrado {volumen} con un nombre que no coincide'
        salida = self.instalador('--retirar-motor-anterior', '-y', entorno={'MAILWAY_RETIRAR_VOLUMEN': datos_016})
        for volumen in (datos_016, etc_016, estado):
            assert docker('volume', 'inspect', volumen, comprobar=False).returncode != 0, f'{volumen} sigue ahí'
        assert 'permisos nuevos' in salida, 'no dice que los roles reciben los permisos nuevos'
        env = self.leer_env()
        for clave in ('MAILWAY_STALWART_PERMISOS_ROLES', 'MAILWAY_MIGRACION_ESTADO_VOLUME'):
            assert not env.get(clave), f'{clave} sigue en deploy/.env: {env.get(clave)}'
        assert 'stalwart:v1.' in self.motor_sano(), 'el motor no es la 1.x'
        assert self.permisos_de_roles() == 'true', f'los roles sin los permisos nuevos: {self.permisos_de_roles()}'
        # La actualización siguiente no vuelve a crear los volúmenes retirados.
        self.instalar()
        for volumen in (datos_016, etc_016):
            assert docker('volume', 'inspect', volumen, comprobar=False).returncode != 0, \
                f'la actualización ha vuelto a crear {volumen}'
        assert 'stalwart:v1.' in self.motor_sano()
        self.comprobar_datos('tras retirar la 0.16 y actualizar')
        registrar('OK: --retirar-motor-anterior con la 1.x borra los volúmenes de la 0.16 y el estado de la migración, '
                  'solo con su nombre, y los roles reciben los permisos nuevos; la actualización siguiente no los '
                  'vuelve a crear.')

    # -- diagnóstico y limpieza

    def diagnostico(self) -> None:
        registrar('== Diagnóstico')
        registrar(docker('ps', '-a', comprobar=False).stdout)
        for contenedor in ('mailway-mail', 'mailway-mail-gw', 'mailway-dns', 'mailway-webmail', 'mailway-certs-dumper',
                           'mailway-bulwark', 'mailway-bulwark-gw', *TEMPORALES, TRAEFIK_RUTAS):
            r = docker('logs', '--tail', '80', contenedor, comprobar=False)
            registrar(f'--- docker logs {contenedor}\n{r.stdout}{r.stderr}')
        for registro in sorted(self.migraciones.glob('*/stalwart-migrate-*.log')) if self.migraciones.exists() else []:
            lineas = [linea for linea in registro.read_text(errors='replace').splitlines() if 'hickory' not in linea]
            registrar(f'--- {registro}\n' + '\n'.join(lineas[-40:]))
        if 'v0.15' in docker('inspect', '-f', '{{.Config.Image}}', 'mailway-mail', comprobar=False).stdout:
            r = docker('exec', 'mailway-mail', 'sh', '-c', 'tail -n 80 /opt/stalwart/logs/stalwart.log.*',
                       comprobar=False)
            registrar(f'--- registro de Stalwart 0.15\n{r.stdout}{r.stderr}')

    def limpiar(self) -> None:
        for motor in (MOTOR_1, MOTOR_016, MOTOR_015):
            subprocess.run(['docker', 'compose', '--env-file', str(self.env), '-f',
                            str(DEPLOY / 'docker-compose.mail.yml'), '-f', str(self.extra), '--profile', 'tls',
                            '--profile', 'bulwark', '--profile', 'traslado', 'down', '-v', '--remove-orphans', '--timeout', '5'],
                           capture_output=True, env={**os.environ, 'MAILWAY_MOTOR': motor})
        if PANEL_REAL:
            r = docker('logs', '--tail', '40', PANEL, comprobar=False)
            registrar(f'--- docker logs {PANEL} (final)\n{r.stdout}{r.stderr}')
        docker('rm', '-f', 'skyway-traefik', PANEL, TRAEFIK_RUTAS, *TEMPORALES, comprobar=False)
        docker('network', 'rm', 'skyway-edge', comprobar=False)
        # La prueba empieza sin volúmenes de Mailway (comprobar_entorno): los
        # que quedan son suyos, también los de cada intento de migración.
        volumenes = [v for v in docker('volume', 'ls', '-q', comprobar=False).stdout.split() if v.startswith('mailway-')]
        if volumenes:
            docker('volume', 'rm', '-f', *volumenes, comprobar=False)


def renovacion(pila: Pila) -> None:
    # Renovación: Traefik sustituye el certificado en acme.json.
    pila.escribir_acme((pila.otro, [OTRO]), (pila.renovado, [MAIL]))
    pila.sirve(pila.renovado, 'el certificado renovado')
    pila.extractor_correcto(pila.renovado)
    pila.comprobar_imap_webmail()
    # Un comodín que caduca más tarde: el extractor lo prefiere y el motor lo
    # sirve sin reiniciarse.
    pila.escribir_acme((pila.otro, [OTRO]), (pila.renovado, [MAIL]), (pila.comodin, [f'*.{DOMINIO}']))
    pila.sirve(pila.comodin, 'el certificado comodín')
    pila.extractor_correcto(pila.comodin)
    pila.comprobar_volumen()
    pila.comprobar_imap_y_smtp_directos()


def prueba_015(pila: Pila) -> None:
    pila.preparar(volcado_antiguo=True)
    pila.instalar()
    pila.extractor_correcto(pila.primero)
    pila.comprobar_volumen()
    pila.sirve(pila.primero, 'el certificado de Traefik')
    pila.crear_buzon()
    pila.comprobar_imap_webmail()
    pila.comprobar_tema_webmail()
    pila.comprobar_contrasena_incorrecta()
    pila.comprobar_imap_y_smtp_directos()
    pila.comprobar_rutas()
    renovacion(pila)
    pila.comprobar_instalador()
    # Bulwark necesita la 0.16: con la 0.15, activarlo se niega sin tocar nada.
    antes = pila.env.read_bytes()
    salida = pila.instalador('--activar-bulwark', codigo=1)
    assert 'Bulwark necesita Stalwart 0.16' in salida, 'no explica por qué no se activa Bulwark'
    assert pila.env.read_bytes() == antes, 'deploy/.env ha cambiado al negarse a activar Bulwark'
    assert docker('inspect', 'mailway-bulwark', comprobar=False).returncode != 0, 'hay un contenedor de Bulwark'
    registrar('OK: con Stalwart 0.15, --activar-bulwark se niega sin cambiar nada.')


def prueba_jmap(pila: Pila) -> None:
    """Una instalación nueva con Stalwart 0.16 o 1.x."""
    pila.preparar(volcado_antiguo=False)
    pila.instalar()
    if PANEL_REAL:
        # Junto a Skyway, el instalador empareja el panel (su puesta en marcha)
        # y después le pide sus ajustes del motor; aquí no hay Skyway: se hace
        # con su herramienta y se repite la instalación.
        pila.poner_en_marcha_panel()
        pila.instalar()
    pila.extractor_correcto(pila.primero)
    pila.comprobar_volumen()
    pila.sirve(pila.primero, 'el certificado de Traefik', con_587=True)
    pila.comprobar_ajustes_jmap(pila.motor)
    if pila.motor == MOTOR_1:
        # Sin nada que volver a la 0.16, los roles llevan los permisos nuevos de la 1.x.
        assert not pila.leer_env().get('MAILWAY_STALWART_PERMISOS_ROLES'), 'una instalación nueva sin los permisos nuevos'
        assert pila.permisos_de_roles() == 'true', f'STALWART_UPDATE_ROLE_PERMISSIONS={pila.permisos_de_roles()}'
    pila.crear_buzon()
    pila.comprobar_imap_webmail()
    pila.comprobar_tema_webmail()
    pila.comprobar_contrasena_incorrecta()
    pila.comprobar_imap_y_smtp_directos()
    pila.comprobar_rutas()
    renovacion(pila)
    pila.comprobar_instalador()
    # Una actualización sobre lo instalado: sin primer arranque ni reinicio.
    salida = pila.instalar()
    assert 'Primer arranque de Stalwart' not in salida, 'la actualización repite el primer arranque'
    assert 'necesita reiniciarse' not in salida, 'la actualización vuelve a pedir un reinicio del motor'
    pila.comprobar_imap_y_smtp_directos()
    registrar(f'OK: una actualización sobre {NOMBRE_SERIE[pila.motor]} instalada no repite el primer arranque ni '
              'reinicia el motor.')
    comprobar_traslado(pila)


def comprobar_traslado(pila: Pila) -> None:
    """El instalador activa y retira el traslado del correo de otro proveedor.

    La copia en sí, de un servidor a otro, la prueba deploy/prueba-traslado.py.
    """
    contenedores = ('mailway-traslado', 'mailway-traslado-salida')

    def existentes() -> list:
        return [c for c in contenedores if docker('inspect', '--type', 'container', c, comprobar=False).returncode == 0]

    assert not existentes(), 'el traslado está en marcha sin haberlo activado'
    salida = pila.instalador('--activar-traslado')
    entorno = pila.leer_env()
    secreto = entorno.get('MAILWAY_TRASLADO_TOKEN', '')
    assert entorno.get('MAILWAY_TRASLADO') == '1' and len(secreto) == 48, 'deploy/.env no lleva el traslado activo'
    assert secreto not in salida, 'el instalador enseña el secreto del traslado'
    ocultar(secreto)
    for contenedor in contenedores:
        esperar(lambda c=contenedor: docker('inspect', '-f', '{{.State.Health.Status}}', c).stdout.strip() == 'healthy',
                f'que {contenedor} esté sano', 150)
    red = docker('inspect', '-f', '{{.HostConfig.NetworkMode}}', 'mailway-traslado').stdout.strip()
    assert red == 'none', f'mailway-traslado tiene red ({red})'
    antes = docker('inspect', '-f', '{{.Id}}', *contenedores).stdout
    pila.instalar()
    assert docker('inspect', '-f', '{{.Id}}', *contenedores).stdout == antes, 'una actualización recrea el traslado'
    assert pila.leer_env().get('MAILWAY_TRASLADO_TOKEN') == secreto, 'una actualización cambia el secreto del traslado'
    if not PANEL_REAL:
        # Con uno abierto, desactivarlo dejaría a su titular a medias.
        pila.guardar_estado_panel({**pila.leer_estado_panel(), 'traslados': 1})
        salida = pila.instalador('--desactivar-traslado', codigo=1)
        assert 'Traslados abiertos: 1.' in salida, 'no dice que hay un traslado abierto'
        assert docker('inspect', '-f', '{{.Id}}', *contenedores).stdout == antes, 'lo retira con un traslado abierto'
        assert pila.leer_env().get('MAILWAY_TRASLADO_TOKEN') == secreto, 'quita el secreto con un traslado abierto'
        pila.guardar_estado_panel({**pila.leer_estado_panel(), 'traslados': 0})
    pila.instalador('--desactivar-traslado')
    entorno = pila.leer_env()
    assert not existentes(), 'desactivar el traslado no retira sus contenedores'
    assert 'MAILWAY_TRASLADO' not in entorno and 'MAILWAY_TRASLADO_TOKEN' not in entorno, \
        'desactivar el traslado deja su secreto en deploy/.env'
    registrar('OK: --activar-traslado levanta sus dos contenedores (el que copia, sin red) con un secreto que no se '
              'enseña; una actualización no los toca y --desactivar-traslado lo retira todo, salvo con uno abierto.')


def prueba_bulwark(pila: Pila) -> None:
    pila.preparar(volcado_antiguo=False)
    salida = pila.instalar()
    # Activo por defecto: con la 0.16 o la 1.x y deploy/.env sin decir nada,
    # la instalación lo activa y lo deja anotado.
    assert 'Bulwark:             activo;' in salida, 'el resumen no dice que Bulwark está activo'
    assert pila.leer_env().get('MAILWAY_BULWARK') == '1', 'la instalación no anota MAILWAY_BULWARK=1'
    pila.bulwark_sano()
    registrar(f'OK: una instalación nueva con {NOMBRE_SERIE[pila.motor]} activa Bulwark.')
    pila.extractor_correcto(pila.primero)
    pila.crear_buzon()
    pila.comprobar_bulwark()
    pila.comprobar_imap_webmail()


def prueba_migracion(pila: Pila) -> None:
    pila.preparar(volcado_antiguo=False)
    pila.instalar()
    # Como un servidor instalado antes de la 0.16: deploy/.env sin MAILWAY_MOTOR.
    pila.env.write_text(''.join(linea for linea in pila.env.read_text().splitlines(keepends=True)
                                if not linea.startswith('MAILWAY_MOTOR=')))
    if PANEL_REAL:
        pila.poner_en_marcha_panel()
    pila.extractor_correcto(pila.primero)
    pila.sirve(pila.primero, 'el certificado de Traefik')
    pila.crear_buzon()
    pila.sembrar_015()
    pila.entregar()
    pila.comprobar_datos('con la 0.15')
    pila.migrar_sin_requisitos()
    if PANEL_REAL:
        registrar('(Con el panel de verdad no se provoca el fallo: la vuelta atrás se prueba con el simulado.)')
    else:
        pila.migrar_con_fallo()
    pila.migrar()
    pila.comprobar_imap_webmail()
    pila.comprobar_imap_y_smtp_directos()
    pila.comprobar_instalador()
    pila.revertir()
    pila.migrar()
    pila.retirar()


def prueba_migracion_1(pila: Pila) -> None:
    """Un servidor con la 0.16 y datos pasa a la 1.x con stalwart-migrate, con sus vueltas atrás."""
    pila.preparar(volcado_antiguo=False)
    pila.instalar()
    if PANEL_REAL:
        pila.poner_en_marcha_panel()
        pila.instalar()
    pila.extractor_correcto(pila.primero)
    pila.sirve(pila.primero, 'el certificado de Traefik', con_587=True)
    pila.crear_buzon()
    pila.sembrar_016()
    pila.entregar()
    pila.comprobar_datos('con la 0.16')
    pila.migrar_sin_requisitos('stalwart:v0.16')
    if PANEL_REAL:
        registrar('(Con el panel de verdad no se provoca el fallo: la vuelta atrás se prueba con el simulado.)')
    else:
        pila.migrar_1_con_fallo()
        # Los volúmenes llevan la hora al segundo: el intento siguiente, en otro.
        time.sleep(1)
        pila.migrar_1_con_fallo_abierto()
        time.sleep(1)
    pila.migrar_1()
    pila.motor = MOTOR_1
    pila.comprobar_imap_webmail()
    pila.comprobar_imap_y_smtp_directos()
    pila.comprobar_instalador()
    # Un correo recibido ya con la 1.x: --revertir-motor se lo lleva a la 0.16.
    pila.entregar()
    pila.revertir_1()
    pila.motor = MOTOR_016
    time.sleep(1)
    pila.migrar_1()
    pila.motor = MOTOR_1
    pila.retirar_1()


def main() -> int:
    argumentos = argparse.ArgumentParser(description='Prueba de la pila de correo con contenedores reales.')
    argumentos.add_argument('--motor', choices=(MOTOR_015, MOTOR_016, MOTOR_1),
                            help='motor de la instalación (por defecto, stalwart-0.15; con --bulwark, stalwart-1)')
    modo = argumentos.add_mutually_exclusive_group()
    modo.add_argument('--migracion', action='store_true', help='de Stalwart 0.15 a 0.16, con sus vueltas atrás')
    modo.add_argument('--migracion-1', action='store_true', help='de Stalwart 0.16 a 1.x, con sus vueltas atrás')
    modo.add_argument('--bulwark', action='store_true', help='Bulwark activado y desactivado (con la 0.16 o la 1.x)')
    opciones = argumentos.parse_args()
    if opciones.migracion or opciones.migracion_1:
        if opciones.motor:
            argumentos.error('--motor no se combina con --migracion ni con --migracion-1: el motor de partida es fijo')
        motor = MOTOR_015 if opciones.migracion else MOTOR_016
    elif opciones.bulwark:
        motor = opciones.motor or MOTOR_1
        if motor not in MOTORES_JMAP:
            argumentos.error('Bulwark necesita Stalwart 0.16 o 1.x: --motor stalwart-0.16 o stalwart-1')
    else:
        motor = opciones.motor or MOTOR_015
    comprobar_entorno()
    with tempfile.TemporaryDirectory(prefix='mailway-pila-') as temporal:
        carpeta = Path(temporal)
        carpeta.chmod(0o755)
        pila = Pila(carpeta, motor, con_panel=opciones.migracion or motor in MOTORES_JMAP,
                    con_bulwark=opciones.bulwark)
        try:
            if opciones.migracion:
                prueba_migracion(pila)
                registrar('OK: migración de Stalwart 0.15 a 0.16 comprobada con contenedores reales.')
            elif opciones.migracion_1:
                prueba_migracion_1(pila)
                registrar('OK: migración de Stalwart 0.16 a 1.x comprobada con contenedores reales.')
            elif opciones.bulwark:
                prueba_bulwark(pila)
                registrar(f'OK: Bulwark activado y desactivado por el instalador con {NOMBRE_SERIE[motor]}, '
                          'comprobado con contenedores reales.')
            elif motor in MOTORES_JMAP:
                prueba_jmap(pila)
                registrar(f'OK: pila de correo con {NOMBRE_SERIE[motor]} comprobada con contenedores reales.')
            else:
                prueba_015(pila)
                registrar('OK: pila de correo con Stalwart 0.15 comprobada con contenedores reales.')
            return 0
        except BaseException as error:
            registrar(f'FALLO: {type(error).__name__}: {error}')
            pila.diagnostico()
            return 1
        finally:
            pila.limpiar()


if __name__ == '__main__':
    sys.exit(main())
