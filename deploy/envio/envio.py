#!/usr/bin/env python3
"""Servidor de envío: API de envío, comprobaciones, límites y vigilancia.

Un solo fichero, sin dependencias fuera de la biblioteca estándar: corre en una
máquina de un tercero y cuanto menos haya instalado, menos hay que mantener.
Qué guarda y qué no, en deploy/envio/README.md.
"""

from __future__ import annotations

import base64
import binascii
import fcntl
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import smtplib
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.request
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import datetime, timedelta
from email import policy
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import format_datetime, make_msgid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from zoneinfo import ZoneInfo

CONFIG = os.environ.get('ENVIO_CONFIG', '/etc/envio/envio.json')
ESTADO = os.environ.get('ENVIO_ESTADO', '/var/lib/envio')
REGISTRO = os.environ.get('ENVIO_REGISTRO', '/var/log/envio/correo.log')
MADRID = ZoneInfo('Europe/Madrid')

# Una IP nueva empieza de cero: cada escalón es una semana con envíos
# y nunca se pasa del máximo que fija la administración (`envio limites`).
ESCALONES = (5, 10, 20, 40, 60, 90)
TOPE_SEMANA = 90
TOPE_DIA = 20
MAX_PETICION = 15 * 1024 * 1024
MAX_TEXTO = 2 * 1024 * 1024
MAX_ADJUNTOS = 10 * 1024 * 1024
DESTINOS_25 = ('gmail-smtp-in.l.google.com', 'outlook-com.olc.protection.outlook.com', 'mx1.mail.icloud.com')

CORREO = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}")
FIRMAS = {
    'image/png': (b'\x89PNG\r\n\x1a\n', ('png',)),
    'image/jpeg': (b'\xff\xd8\xff', ('jpg', 'jpeg')),
    'image/gif': (b'GIF8', ('gif',)),
}
# Las que la herramienta puede añadir. Una lista cerrada: el resto las pone el servidor.
CABECERAS = {'list-unsubscribe': 'List-Unsubscribe', 'list-unsubscribe-post': 'List-Unsubscribe-Post'}


class Rechazo(Exception):
    """Petición que no se admite: seguro que no ha salido ningún correo."""

    def __init__(self, estado: int, codigo: str, mensaje: str):
        super().__init__(mensaje)
        self.estado, self.codigo = estado, codigo


# ---------------------------------------------------------------- configuración y estado


def leer_config() -> dict:
    with open(CONFIG, encoding='utf-8') as f:
        return json.load(f)


@contextmanager
def como_servicio() -> Iterator[None]:
    """Deja de ser root mientras se toca la carpeta del servicio, que atiende a Internet.

    Quien tomara el servicio podría dejar ahí un enlace a un fichero del sistema:
    con sus permisos no llega a ninguno que no fuera ya suyo.
    """
    if os.geteuid() != 0:
        yield
        return
    dueno, grupo, grupos = os.stat(ESTADO), os.getegid(), os.getgroups()
    if dueno.st_uid == 0:
        raise SystemExit(f'{ESTADO} no es del usuario del servicio. Repite la instalación.')
    os.setgroups([])
    os.setegid(dueno.st_gid)
    os.seteuid(dueno.st_uid)
    try:
        yield
    finally:
        os.seteuid(0)
        os.setegid(grupo)
        os.setgroups(grupos)


@contextmanager
def abrir_db() -> Iterator[sqlite3.Connection]:
    with como_servicio(), closing(conectar()) as db:
        yield db


def conectar() -> sqlite3.Connection:
    db = sqlite3.connect(os.path.join(ESTADO, 'estado.db'), timeout=15, isolation_level=None)
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS ajustes (clave TEXT PRIMARY KEY, valor TEXT NOT NULL);
        -- Sin dirección, asunto ni texto: solo resúmenes con la clave local.
        CREATE TABLE IF NOT EXISTS envios (
          id TEXT PRIMARY KEY, creado INTEGER NOT NULL, destinatario TEXT NOT NULL,
          idempotencia TEXT UNIQUE, contenido TEXT NOT NULL,
          estado TEXT NOT NULL, message_id TEXT NOT NULL, repetible INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS envios_destinatario ON envios (destinatario);
        CREATE TABLE IF NOT EXISTS devueltos (cola TEXT PRIMARY KEY, creado INTEGER NOT NULL);
        """
    )
    return db


def ajuste(db: sqlite3.Connection, clave: str, defecto: str = '') -> str:
    fila = db.execute('SELECT valor FROM ajustes WHERE clave = ?', (clave,)).fetchone()
    return fila[0] if fila else defecto


def poner(db: sqlite3.Connection, clave: str, valor: object) -> None:
    db.execute('INSERT INTO ajustes VALUES (?, ?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor', (clave, str(valor)))


def ahora() -> datetime:
    t = datetime.now(MADRID)
    dia = os.environ.get('ENVIO_FECHA')  # solo para las pruebas
    return t.replace(year=int(dia[:4]), month=int(dia[5:7]), day=int(dia[8:])) if dia else t


def inicio_dia(t: datetime) -> datetime:
    return t.replace(hour=0, minute=0, second=0, microsecond=0)


def inicio_semana(t: datetime) -> datetime:
    return inicio_dia(t) - timedelta(days=t.weekday())


def limites(db: sqlite3.Connection, t: datetime) -> tuple[int, int]:
    """Máximo de hoy y de esta semana, con el escalón que toca."""
    dia = int(ajuste(db, 'max_dia', '10'))
    techo = int(ajuste(db, 'max_semana', '20'))
    # Se sube por semanas con envíos, no por calendario: una IP parada no gana reputación.
    lunes = inicio_semana(t)
    previos = db.execute('SELECT creado FROM envios WHERE repetible = 0 AND creado < ?', (int(lunes.timestamp()),))
    semanas = len({inicio_semana(datetime.fromtimestamp(c, MADRID)) for (c,) in previos})
    semana = min(techo, ESCALONES[min(semanas, len(ESCALONES) - 1)])
    if t.timestamp() < float(ajuste(db, 'mitad_hasta', '0')):
        semana, dia = max(1, semana // 2), max(1, dia // 2)
    return dia, semana


class SinRedirecciones(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_: object) -> None:
        return None


def permitido(config: dict) -> bool:
    """Pregunta a Skyway si el envío a negocios está en marcha. Ante cualquier duda, no.

    Sin clave: esta máquina es de un tercero y no guarda credenciales de Skyway.
    """
    abridor = urllib.request.build_opener(SinRedirecciones, urllib.request.ProxyHandler({}))
    try:
        with abridor.open(config['permiso'], timeout=5) as r:
            respuesta = json.loads(r.read(1000))
        return r.status == 200 and isinstance(respuesta, dict) and respuesta.get('estado') == 'en_marcha'
    except (OSError, ValueError, RecursionError):
        return False


def contar(db: sqlite3.Connection, desde: datetime) -> int:
    return db.execute('SELECT count(*) FROM envios WHERE creado >= ?', (int(desde.timestamp()),)).fetchone()[0]


def pausar(db: sqlite3.Connection, motivo: str) -> None:
    if ajuste(db, 'estado') != 'pausado':
        poner(db, 'estado', 'pausado')
        poner(db, 'motivo', motivo[:300])
        print(f'Envío en pausa: {motivo}', flush=True)


# ---------------------------------------------------------------- mensaje


def sin_espacios_fijos(texto: object) -> object:
    """El espacio de «14 €» no cuenta como imprimible para Python, pero es un espacio."""
    return re.sub('[\u00a0\u202f]', ' ', texto) if isinstance(texto, str) else texto


def validar(cuerpo: object, config: dict) -> dict:
    """Comprueba la petición. Mismos campos que `/v1/send` de Mailway, con más límites."""

    def mal(texto: str) -> Rechazo:
        return Rechazo(400, 'validation', texto)

    if not isinstance(cuerpo, dict):
        raise Rechazo(400, 'bad_request', 'El cuerpo debe ser un objeto JSON.')
    # Como Mailway: antes que nada, porque la herramienta lo comprueba con un remitente
    # imposible y sin contenido. El «From» lo pone siempre este servidor.
    de = cuerpo.get('from')
    if de is not None and (not isinstance(de, str) or de.lower() != config['remitente'].lower()):
        raise Rechazo(403, 'sender_mismatch', f'Este servidor solo envía como {config["remitente"]}.')
    sobran = set(cuerpo) - {'to', 'subject', 'html', 'text', 'from', 'fromName', 'replyTo', 'headers', 'attachments'}
    if sobran:
        raise mal(f'Campos que este servidor no admite: {", ".join(sorted(map(str, sobran)))[:200]}.')
    para = cuerpo.get('to')
    if isinstance(para, list) and len(para) == 1:
        para = para[0]
    if not isinstance(para, str) or len(para) > 254 or not CORREO.fullmatch(para):
        raise mal('«to» debe ser una sola dirección de correo.')
    asunto = sin_espacios_fijos(cuerpo.get('subject'))
    if not isinstance(asunto, str) or not 1 <= len(asunto) <= 300 or not asunto.isprintable():
        raise mal('«subject» debe tener de 1 a 300 caracteres, sin saltos de línea.')
    textos = {}
    for campo in ('html', 'text'):
        valor = cuerpo.get(campo)
        if valor is not None and not isinstance(valor, str):
            raise mal(f'«{campo}» debe ser texto.')
        try:
            if valor and (len(valor.encode()) > MAX_TEXTO or '\x00' in valor):
                raise mal(f'«{campo}» es demasiado largo o tiene caracteres nulos.')
        except UnicodeEncodeError:
            raise mal(f'«{campo}» tiene caracteres que no son válidos.') from None
        textos[campo] = valor or ''
    if not textos['text']:
        raise mal('Falta «text»: todo correo lleva su versión en texto.')
    nombre = sin_espacios_fijos(cuerpo.get('fromName')) or config['nombre_visible']
    if not isinstance(nombre, str) or len(nombre) > 80 or not nombre.isprintable():
        raise mal('«fromName» debe tener 80 caracteres como máximo, sin saltos de línea.')
    responder = cuerpo.get('replyTo')
    if responder is not None and (not isinstance(responder, str) or not CORREO.fullmatch(responder)):
        raise mal('«replyTo» no es una dirección de correo.')
    # Con la clave robada, nadie podría llevarse las respuestas a otro buzón.
    if responder and responder.lower().rsplit('@', 1)[1] not in config['dominios_de_prueba']:
        raise mal('«replyTo» debe ser un buzón propio.')
    pedidas = cuerpo.get('headers') or {}
    if not isinstance(pedidas, dict):
        raise mal('«headers» debe ser un objeto.')
    cabeceras = {}
    for clave, valor in pedidas.items():
        propia = CABECERAS.get(str(clave).lower())
        if not propia or not isinstance(valor, str) or not re.fullmatch(r'[\x20-\x7e]{1,500}', valor):
            raise mal('«headers» solo admite List-Unsubscribe y List-Unsubscribe-Post.')
        cabeceras[propia] = valor
    if 'List-Unsubscribe' not in cabeceras:
        raise mal('Falta la cabecera List-Unsubscribe: ningún correo sale de aquí sin ella.')
    return {
        'to': para, 'subject': asunto, 'fromName': nombre, 'replyTo': responder,
        'headers': cabeceras, 'attachments': validar_adjuntos(cuerpo.get('attachments') or []), **textos,
    }


def validar_adjuntos(lista: object) -> list[dict]:
    if not isinstance(lista, list) or len(lista) > 5:
        raise Rechazo(400, 'validation', '«attachments» admite 5 imágenes como máximo.')
    salida, total = [], 0
    for a in lista:
        if not isinstance(a, dict):
            raise Rechazo(400, 'validation', 'Cada adjunto debe ser un objeto.')
        tipo, nombre, cid, datos = (a.get(k) for k in ('contentType', 'filename', 'contentId', 'content'))
        if tipo not in FIRMAS or not isinstance(cid, str) or not re.fullmatch(r'[A-Za-z0-9._@-]{1,100}', cid):
            raise Rechazo(400, 'attachment_type_not_allowed', 'Solo se admiten imágenes PNG, JPEG o GIF dentro del correo, con «contentId».')
        firma, extensiones = FIRMAS[tipo]
        if not isinstance(nombre, str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,120}', nombre) or nombre.rsplit('.', 1)[-1].lower() not in extensiones:
            raise Rechazo(400, 'attachment_type_not_allowed', 'El nombre de la imagen no corresponde a su tipo.')
        try:
            contenido = base64.b64decode(datos, validate=True) if isinstance(datos, str) else b''
        except (binascii.Error, ValueError):
            contenido = b''
        if not contenido.startswith(firma):
            raise Rechazo(400, 'attachment_invalid', 'El contenido de una imagen no es válido.')
        total += len(contenido)
        if total > MAX_ADJUNTOS:
            raise Rechazo(413, 'attachments_too_large', 'Las imágenes superan 10 MB.')
        salida.append({'tipo': tipo, 'nombre': nombre, 'cid': cid, 'datos': contenido})
    return salida


def componer(m: dict, config: dict) -> EmailMessage:
    usuario, dominio = config['remitente'].split('@')
    # Todo en 7 bits: si el destino no admite 8, Postfix recodifica después de
    # firmar y la firma DKIM deja de valer.
    msg = EmailMessage(policy=policy.SMTP.clone(cte_type='7bit', refold_source='none'))
    msg['From'] = Address(m['fromName'], usuario, dominio)
    msg['To'] = m['to']
    msg['Subject'] = m['subject']
    msg['Date'] = format_datetime(ahora())
    msg['Message-ID'] = make_msgid(domain=dominio)
    if m['replyTo']:
        msg['Reply-To'] = m['replyTo']
    for clave, valor in m['headers'].items():
        msg[clave] = valor
    msg.set_content(m['text'])
    if m['html']:
        msg.add_alternative(m['html'], subtype='html')
        html = msg.get_payload()[1]
        for a in m['attachments']:
            html.add_related(
                a['datos'], maintype='image', subtype=a['tipo'].split('/')[1],
                cid=f"<{a['cid']}>", filename=a['nombre'], disposition='inline',
            )
    return msg


def entregar(msg: EmailMessage, config: dict, para: str) -> None:
    """Deja el mensaje en Postfix, que lo firma con DKIM y lo entrega."""
    with smtplib.SMTP('127.0.0.1', int(config.get('smtp_puerto', 25)), local_hostname=config['nombre'], timeout=60) as s:
        s.send_message(msg, from_addr=config['remitente'], to_addrs=[para])


# ---------------------------------------------------------------- API

CERROJO = threading.Lock()


def enviar(cuerpo: object, idempotencia: str | None, config: dict) -> tuple[dict, bool]:
    m = validar(cuerpo, config)
    if not idempotencia or not re.fullmatch(r'[\x21-\x7e]{1,200}', idempotencia):
        raise Rechazo(400, 'invalid_idempotency_key', 'Falta Idempotency-Key o no es válida.')
    secreto = bytes.fromhex(config['secreto'])

    def resumen(texto: str) -> str:
        return hmac.new(secreto, texto.encode('utf-8', 'surrogatepass'), hashlib.sha256).hexdigest()

    destinatario = resumen('para:' + m['to'].lower())
    clave = resumen('clave:' + idempotencia)
    contenido = resumen('cuerpo:' + json.dumps(cuerpo, sort_keys=True))
    prueba = m['to'].lower().rsplit('@', 1)[1] in config['dominios_de_prueba']
    msg = componer(m, config)
    # El informe de quejas de Microsoft no trae la dirección, pero sí las cabeceras
    # «X-»: con esta, Skyway sabe de qué propuesta es y a quién dar de baja.
    # Con set_raw viaja tal cual: una clave larga no se parte ni se codifica.
    msg.set_raw('X-Envio-Ref', idempotencia)
    t = ahora()
    ident = secrets.token_hex(12)

    with CERROJO, abrir_db() as db:
        previo = db.execute('SELECT id, contenido, estado, message_id FROM envios WHERE idempotencia = ?', (clave,)).fetchone()
        if previo:
            if previo[1] != contenido:
                raise Rechazo(409, 'idempotency_conflict', 'Esa Idempotency-Key ya se usó con otro mensaje.')
            if previo[2] != 'enviado':
                raise Rechazo(409, 'idempotency_in_progress', 'No se sabe si el primer intento salió. Consulta «envio estado» en el servidor.')
            return {'id': previo[0], 'status': 'sent', 'messageId': previo[3]}, True
        estado = ajuste(db, 'estado', 'sin_activar')
        if estado == 'pausado':
            raise Rechazo(403, 'sender_suspended', f'El envío está en pausa: {ajuste(db, "motivo")}')
        if estado != 'activo':
            raise Rechazo(403, 'sender_suspended', 'El servidor aún no está activado.')
        if t.timestamp() < float(ajuste(db, 'frenado_hasta', '0')):
            raise Rechazo(429, 'daily_limit_reached', 'Un proveedor ha retrasado un correo: no se envía más hoy.')
        if not prueba and db.execute('SELECT 1 FROM envios WHERE destinatario = ? AND repetible = 0', (destinatario,)).fetchone():
            raise Rechazo(403, 'already_contacted', 'A esa dirección ya se le envió un correo. Solo se envía uno por negocio.')
        dia, semana = limites(db, t)
        if contar(db, inicio_dia(t)) >= dia:
            raise Rechazo(429, 'daily_limit_reached', f'Se ha alcanzado el máximo de hoy: {dia}.')
        if contar(db, inicio_semana(t)) >= semana:
            raise Rechazo(429, 'daily_limit_reached', f'Se ha alcanzado el máximo de esta semana: {semana}.')
        if not prueba and not permitido(config):
            raise Rechazo(403, 'commercial_stopped', 'Skyway tiene detenido el envío a negocios o no responde.')
        # Se anota antes de entregar: si la máquina se apaga a mitad, el correo
        # queda en duda y no se repite. Uno de menos es mejor que uno repetido.
        db.execute(
            'INSERT INTO envios VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            (ident, int(t.timestamp()), destinatario, clave, contenido, 'en_curso', msg['Message-ID'], int(prueba)),
        )
        try:
            entregar(msg, config, m['to'])
        except (smtplib.SMTPResponseException, smtplib.SMTPRecipientsRefused, ConnectionRefusedError) as e:
            # Postfix lo ha rechazado: seguro que no ha salido, así que no cuenta.
            db.execute('DELETE FROM envios WHERE id = ?', (ident,))
            print(f'El servidor de correo local ha rechazado el envío {ident}: {type(e).__name__}', flush=True)
            return {'id': ident, 'status': 'failed', 'error': 'El servidor de correo local ha rechazado el mensaje.'}, False
        db.execute("UPDATE envios SET estado = 'enviado' WHERE id = ?", (ident,))
    return {'id': ident, 'status': 'sent', 'messageId': msg['Message-ID']}, False


class Api(BaseHTTPRequestHandler):
    server_version, sys_version = 'envio', ''
    protocol_version = 'HTTP/1.1'
    timeout = 60

    def log_message(self, *_: object) -> None:  # nginx ya anota las peticiones
        pass

    def responder(self, estado: int, cuerpo: dict, extra: dict | None = None) -> None:
        datos = json.dumps(cuerpo, ensure_ascii=False).encode()
        self.send_response(estado)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(datos)))
        self.send_header('Connection', 'close')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(datos)
        self.close_connection = True

    def do_GET(self) -> None:
        if self.path == '/salud':
            return self.responder(200, {'ok': True})
        self.responder(405 if self.path == '/v1/send' else 404, {'error': 'No disponible.', 'code': 'method_not_allowed'})

    def do_POST(self) -> None:
        try:
            if self.path != '/v1/send':
                raise Rechazo(404, 'not_found', 'No disponible.')
            config = leer_config()
            dada = re.fullmatch(r'Bearer (mw_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{20,100})', self.headers.get('Authorization', ''))
            huella = hashlib.sha256((dada[1] if dada else '').encode()).hexdigest()
            if not dada or not config.get('clave_sha256') or not hmac.compare_digest(huella, config['clave_sha256']):
                raise Rechazo(401, 'invalid_api_key', 'La clave no es válida.')
            largo = self.headers.get('Content-Length', '')
            if not re.fullmatch(r'[0-9]{1,9}', largo) or int(largo) > MAX_PETICION:
                raise Rechazo(413, 'bad_request', 'La petición es demasiado grande o no indica su tamaño.')
            try:
                cuerpo = json.loads(self.rfile.read(int(largo)))
            except (ValueError, RecursionError):
                raise Rechazo(400, 'bad_request', 'El cuerpo no es JSON válido.') from None
            respuesta, repetida = enviar(cuerpo, self.headers.get('Idempotency-Key'), config)
            self.responder(200, respuesta, {'Idempotent-Replayed': 'true'} if repetida else None)
        except Rechazo as e:
            self.responder(e.estado, {'error': str(e), 'code': e.codigo})
        except Exception as e:  # noqa: BLE001 - la herramienta lo trata como «dudoso»
            print(f'Error interno: {type(e).__name__}', flush=True)
            self.responder(500, {'error': 'Error interno.', 'code': 'internal'})


# ---------------------------------------------------------------- comprobaciones


def dig(nombre: str, tipo: str) -> list[str]:
    r = subprocess.run(['dig', '+short', '+time=4', '+tries=2', nombre, tipo], capture_output=True, text=True, check=False)
    return [x.strip() for x in r.stdout.splitlines() if x.strip() and not x.startswith(';')]


def txt(nombre: str) -> list[str]:
    # Un TXT largo llega en trozos entre comillas que hay que unir.
    return [''.join(re.findall(r'"((?:[^"\\]|\\.)*)"', x)) for x in dig(nombre, 'TXT')]


def mirar_25() -> tuple[bool, str]:
    destinos = os.environ.get('ENVIO_DESTINOS_25', '').split() or DESTINOS_25
    for host in destinos:
        try:
            with socket.create_connection((host, 25), timeout=8) as s:
                s.settimeout(8)
                if s.recv(200).startswith(b'220'):
                    return True, f'abierto ({host} responde)'
        except OSError:
            continue
    return False, 'cerrado: ningún servidor de correo responde. Pide a quien te da el servidor que abra el puerto 25 de salida'


def mirar_ptr(ip: str, nombre: str) -> tuple[bool, str]:
    inversos = [x.rstrip('.').lower() for x in dig(ipaddress.ip_address(ip).reverse_pointer, 'PTR')]
    if inversos == [nombre.lower()]:
        return True, nombre
    return False, f'dice «{", ".join(inversos) or "nada"}» y tiene que decir «{nombre}». Lo cambia quien te da el servidor, para la IP {ip}'


def clave_dkim(config: dict) -> str:
    with open(f"/etc/envio/dkim/{config['selector']}.txt", encoding='utf-8') as f:
        return ''.join(re.findall(r'"([^"]*)"', f.read()))


def spf_propuesto(dominio: str, ip: str) -> str:
    """El SPF que ya hay, con la IP nueva delante del «all»: el servidor actual sigue valiendo."""
    actual = next((x for x in txt(dominio) if x.lower().startswith('v=spf1')), 'v=spf1 ~all')
    if f'ip4:{ip}' in actual.split():
        return actual
    partes = actual.split()
    sitio = next((i for i, p in enumerate(partes) if re.fullmatch(r'[+?~-]?all', p)), len(partes))
    return ' '.join([*partes[:sitio], f'ip4:{ip}', *partes[sitio:]])


def mirar_lista(ip: str) -> tuple[bool | None, str]:
    """None: Spamhaus no contesta a este resolutor (pasa con los públicos)."""
    respuesta = dig('.'.join(reversed(ip.split('.'))) + '.zen.spamhaus.org', 'A')
    if any(x.startswith('127.0.0.') for x in respuesta):
        return False, f'la IP está en una lista de bloqueo ({", ".join(respuesta)}). Consulta https://check.spamhaus.org'
    # Dirección de prueba que siempre está en la lista: si no sale, la consulta no vale.
    if '127.0.0.2' not in dig('2.0.0.127.zen.spamhaus.org', 'A'):
        return None, f'sin comprobar. Consulta la IP {ip} en https://check.spamhaus.org'
    return True, 'la IP no está en las listas de Spamhaus'


def dmarc_estricto(registros: list[str]) -> bool:
    etiquetas = {x.replace(' ', '').lower() for r in registros for x in r.split(';')}
    return len(registros) == 1 and {'adkim=s', 'aspf=s'} <= etiquetas


def leer_dmarc(dominio: str) -> list[str]:
    return [x for x in txt(f'_dmarc.{dominio}') if x.lower().startswith('v=dmarc1')]


def ip_publica() -> str:
    dada = os.environ.get('ENVIO_IP', '').strip()
    if dada:
        return str(ipaddress.IPv4Address(dada))
    for url in ('https://checkip.amazonaws.com', 'https://api.ipify.org'):
        r = subprocess.run(['curl', '-4fsS', '--max-time', '10', url], capture_output=True, text=True, check=False)
        try:
            return str(ipaddress.IPv4Address(r.stdout.strip()))
        except ValueError:
            continue
    raise SystemExit('No se ha podido averiguar la IP pública del servidor. Repite la orden o indícala con ENVIO_IP.')


def comprobar(config: dict) -> list[tuple[str, bool | None, str]]:
    ip, nombre = config['ip'], config['nombre']
    dominio = config['remitente'].split('@')[1]
    direcciones = dig(nombre, 'A')
    spf = [x for x in txt(dominio) if x.lower().startswith('v=spf1')]
    publicada = ''.join(txt(f"{config['selector']}._domainkey.{dominio}")).replace(' ', '')
    # Esta máquina firma como un subdominio. Sin el modo estricto en el dominio de
    # arriba, su clave valdría también para un remitente de ese dominio.
    arriba = [(f'DMARC de {d}', dmarc_estricto(leer_dmarc(d)), f'_dmarc.{d} debe llevar adkim=s y aspf=s') for d in config['dominios_de_prueba'] if d != dominio]
    return [
        ('Puerto 25 de salida', *mirar_25()),
        ('DNS inverso', *mirar_ptr(ip, nombre)),
        ('Nombre del servidor', direcciones == [ip], f'{nombre} apunta a {", ".join(direcciones) or "nada"}; debe ser {ip}'),
        ('SPF', len(spf) == 1 and f'ip4:{ip}' in spf[0].split(), f'{dominio}: {" | ".join(spf) or "sin SPF"}'),
        ('DKIM', publicada == clave_dkim(config).replace(' ', ''), f"{config['selector']}._domainkey.{dominio}"),
        ('DMARC', len(leer_dmarc(dominio)) == 1, f'_dmarc.{dominio}'),
        *arriba,
        ('Lista de bloqueo', *mirar_lista(ip)),
    ]


def ensenar(filas: list[tuple[str, bool | None, str]]) -> None:
    for que, bien, detalle in filas:
        print(f"   [{'ok' if bien else 'aviso' if bien is None else 'FALLA'}] {que}: {detalle}")


# ---------------------------------------------------------------- vigilancia

ENTREGA = re.compile(r'postfix/smtp\[\d+\]: ([0-9A-Za-z]+): to=<([^>]*)>.*?dsn=([\d.]+), status=(\w+) \((.*)\)')
REPUTACION = re.compile(r'spam|black ?list|block ?list|blocked|reputation|spamhaus|policy|unsolicited|abuse', re.IGNORECASE)


def lineas_nuevas(marca: str) -> tuple[list[str], str]:
    """Lo escrito en el registro desde la marca, también si ha rotado entre medias, y la marca nueva."""
    inodo, posicion = (int(x) for x in marca.split())
    trozos = []
    for ruta in (REGISTRO + '.1', REGISTRO):
        try:
            with open(ruta, 'rb') as f:
                este = os.fstat(f.fileno()).st_ino
                if ruta != REGISTRO and este != inodo:
                    continue
                f.seek(posicion if este == inodo else 0)
                datos = f.read()
                # Una línea a medio escribir se deja para la vuelta siguiente.
                entero = datos[: datos.rfind(b'\n') + 1]
                trozos.append(entero.decode('utf-8', 'replace'))
                if ruta == REGISTRO:
                    marca = f'{este} {f.tell() - len(datos) + len(entero)}'
        except FileNotFoundError:
            continue
    return ''.join(trozos).splitlines(), marca


def vigilar(config: dict) -> None:
    """Cada cinco minutos: frena o detiene el envío ante la primera señal de un proveedor."""
    t = ahora()
    # El registro solo lo lee root: antes de abrir la base, que se abre sin serlo.
    with abrir_db() as db:
        marca = ajuste(db, 'registro', '0 0')
    lineas, marca = lineas_nuevas(marca)
    with abrir_db() as db:
        propios = config['dominios_de_prueba']
        poner(db, 'registro', marca)
        for linea in lineas:
            m = ENTREGA.search(linea)
            if not m or m[2].lower().rsplit('@', 1)[-1] in propios:
                continue
            cola, _, dsn, estado, detalle = m.groups()
            if estado == 'bounced':
                if dsn.startswith('5.7') or REPUTACION.search(detalle):
                    pausar(db, f'un proveedor ha rechazado un correo por reputación o contenido (código {dsn}).')
                db.execute('INSERT OR IGNORE INTO devueltos VALUES (?, ?)', (cola, int(t.timestamp())))
            elif estado == 'deferred' and ' said: 4' in detalle and not re.search('gr[ae]y', detalle, re.IGNORECASE):
                manana = inicio_dia(t) + timedelta(days=1)
                poner(db, 'frenado_hasta', int(manana.timestamp()))
                poner(db, 'mitad_hasta', int((inicio_semana(t) + timedelta(days=14)).timestamp()))
                print(f'Un proveedor ha retrasado un correo (código {dsn}): no se envía más hoy.', flush=True)
        # Solo cuentan los posteriores a la última activación o reanudación.
        desde = int(ajuste(db, 'reanudado', '0'))
        ultimos = db.execute('SELECT creado FROM envios WHERE repetible = 0 ORDER BY creado DESC LIMIT 1 OFFSET 39').fetchone()
        desde = max(desde, ultimos[0] if ultimos else 0)
        if db.execute('SELECT count(*) FROM devueltos WHERE creado > ?', (desde,)).fetchone()[0] >= 2:
            pausar(db, 'dos correos devueltos entre los últimos cuarenta.')
        db.execute('DELETE FROM devueltos WHERE creado < ?', (int((t - timedelta(days=400)).timestamp()),))
        hoy = str(t.date())
        if ajuste(db, 'estado') != 'activo' or ajuste(db, 'revisado') == hoy:
            return
    fallos = [que for que, bien, _ in comprobar(config) if bien is False]
    # Un fallo suelto del DNS no detiene nada: se repite antes de decidir.
    if fallos:
        time.sleep(float(os.environ.get('ENVIO_REPETIR', '60')))
        fallos = [que for que, bien, _ in comprobar(config) if bien is False]
    with abrir_db() as db:
        poner(db, 'revisado', hoy)
        if fallos:
            pausar(db, f'la comprobación diaria ha fallado en: {", ".join(fallos)}.')


# ---------------------------------------------------------------- calentamiento
#
# Unos pocos correos al día a cuentas propias y a personas que han aceptado, para
# que la IP nueva no estrene reputación con un negocio. Solo root toca la lista y
# nada de esto cuenta en los límites de los negocios.

CALENTAR = os.environ.get('ENVIO_CALENTAR', '/etc/envio/calentar.json')
TEMPORIZADOR = 'envio-calentar.timer'
MAX_CONOCIDOS = 12
# Correos a CADA dirección en cada fecha, uno por tanda. Fuera de estas fechas no sale nada.
PLAN = {
    '2026-12-26': 2, '2026-12-27': 2, '2026-12-28': 2, '2026-12-29': 3, '2026-12-30': 3,
    '2026-12-31': 3, '2027-01-01': 2, '2027-01-02': 3, '2027-01-03': 3,
}
ASUNTOS = (
    'Una pregunta sobre el correo', 'Te llega bien esto', 'Planes para enero', 'Me echas un cable',
    'Probando la nueva cuenta', 'Un saludo rápido', 'Dos minutos de tu tiempo', 'Agenda de la semana',
    'Comprobando la firma', 'Antes de que acabe el mes',
)
MENSAJES = (
    'Estoy estrenando una cuenta de correo de Nubimio. Cuando lo veas, respóndeme y dime si te ha llegado a la bandeja de entrada.',
    '¿Te llega bien este mensaje? Si lo ves en no deseado, márcalo como correo normal y contéstame, por favor.',
    'Quiero organizar la primera semana de enero. ¿Qué día te viene mejor para hablar un rato?',
    'Necesito una segunda opinión: ¿se lee bien este correo en tu móvil? Con un sí o un no me vale.',
    'Sigo ajustando el correo nuevo. Contéstame con cualquier frase y así compruebo la ida y la vuelta.',
    'Solo paso a saludarte. Si te apetece, cuéntame qué plan tienes para estos días.',
    '¿Con qué programa lees el correo, Gmail, Outlook u otro? Me ayuda para las pruebas.',
    'Estoy preparando la agenda de la semana. Si tienes algo pendiente conmigo, respóndeme aquí.',
    'Una comprobación rápida: responde a este mensaje y dime la hora a la que lo has visto.',
    'Antes de cerrar el mes: ¿queda algo que te deba? Respóndeme y lo apunto.',
)


def leer_calentar() -> dict:
    try:
        with open(CALENTAR, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return {'destinos': [], 'parado': 'sin activar', 'hecho': '', 'tandas': 0, 'marca': '0 0'}


def guardar_calentar(datos: dict) -> None:
    with os.fdopen(os.open(CALENTAR + '.nuevo', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf-8') as f:
        json.dump(datos, f, indent=2)
    os.replace(CALENTAR + '.nuevo', CALENTAR)


@contextmanager
def cerrojo_calentar() -> Iterator[None]:
    """La tanda del día tarda minutos: mientras, puede llegar un «parar» o un «quitar»."""
    with open(CALENTAR + '.cerrojo', 'w', encoding='utf-8') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def anotar_calentar(**cambios: object) -> None:
    """Cambia solo estos campos sobre lo que haya ahora en el fichero."""
    with cerrojo_calentar():
        datos = leer_calentar()
        datos.update(cambios)
        guardar_calentar(datos)


def temporizador(accion: str) -> None:
    subprocess.run(['systemctl', accion, '--now', '--quiet', TEMPORIZADOR], check=False)


def fin_del_registro() -> str:
    try:
        datos = os.stat(REGISTRO)
    except FileNotFoundError:
        return '0 0'
    return f'{datos.st_ino} {datos.st_size}'


def rechazo_en_registro(datos: dict) -> str:
    """El primer rechazo a una dirección de la lista desde la marca; la marca avanza."""
    lineas, datos['marca'] = lineas_nuevas(datos['marca'])
    conocidos = {d.lower() for d in datos['destinos']}
    for linea in lineas:
        m = ENTREGA.search(linea)
        if not m or m[2].lower() not in conocidos:
            continue
        _, _, dsn, estado, detalle = m.groups()
        if estado == 'bounced' or (estado != 'sent' and REPUTACION.search(detalle)):
            return f'un proveedor ha rechazado un correo (código {dsn}).'
    return ''


def parar_calentar(motivo: str) -> None:
    anotar_calentar(parado=motivo)
    temporizador('disable')
    print(f'Calentamiento parado: {motivo}', flush=True)


def calentar_hoy(config: dict) -> None:
    datos, t = leer_calentar(), ahora()
    if datos['parado']:
        print(f"No sale nada: {datos['parado']}")
        return
    hoy = str(t.date())
    motivo = rechazo_en_registro(datos)
    if not motivo and mirar_lista(config['ip'])[0] is False:
        motivo = 'la IP está en una lista de bloqueo.'
    if not motivo and hoy > max(PLAN):
        motivo = 'plan terminado.'
    anotar_calentar(marca=datos['marca'])
    if motivo:
        parar_calentar(motivo)
        return
    tanda = datos.get('tandas', 1) if datos['hecho'] == hoy else 0
    cuantos = len(datos['destinos'])
    if not se_puede_enviar() or not cuantos or tanda >= PLAN.get(hoy, 0):
        print('Ahora no sale nada: servidor sin activar o en pausa, retraso de un proveedor, ya enviado o sin nada previsto.')
        return
    # Antes de enviar: si algo se corta a medias, esta tanda no se repite.
    anotar_calentar(hecho=hoy, tandas=tanda + 1)
    dia = t.timetuple().tm_yday
    giro = (dia + tanda) % cuantos
    for i, para in enumerate(datos['destinos'][giro:] + datos['destinos'][:giro]):
        ahora_en_fichero = leer_calentar()
        if ahora_en_fichero['parado'] or not se_puede_enviar():
            print('Tanda interrumpida: calentamiento parado o envío en pausa.')
            return
        if para not in ahora_en_fichero['destinos']:
            continue
        # A una misma dirección le toca un texto distinto en cada tanda del día.
        n = dia * 3 + tanda + datos['destinos'].index(para) * 3
        msg = componer({
            'to': para, 'subject': ASUNTOS[(n + dia) % len(ASUNTOS)], 'fromName': 'Eduardo de Nubimio', 'replyTo': None,
            'headers': {}, 'attachments': [], 'html': '',
            'text': f'Hola.\n\n{MENSAJES[n % len(MENSAJES)]}\n\nUn saludo,\nEduardo\n',
        }, config)
        entregar(msg, config, para)
        print(f'Enviado {i + 1} de {cuantos}.', flush=True)
        time.sleep(float(os.environ.get('ENVIO_PAUSA', '90')))
        # La pausa de la vigilancia o un rechazo cortan también esta tanda.
        motivo = rechazo_en_registro(datos)
        anotar_calentar(marca=datos['marca'])
        if motivo:
            parar_calentar(motivo)
            return


def se_puede_enviar() -> bool:
    with abrir_db() as db:
        return ajuste(db, 'estado') == 'activo' and ahora().timestamp() >= float(ajuste(db, 'frenado_hasta', '0'))


def cambiar_lista(orden: str, resto: list[str]) -> int:
    datos = leer_calentar()
    if not all(CORREO.fullmatch(d) for d in resto) or (orden != 'activar' and len(resto) != 1):
        print('Alguna dirección no es válida. Uso: envio calentar activar DIR… | añadir DIR | quitar DIR')
        return 2
    lista = [] if orden == 'activar' and resto else list(datos['destinos'])
    if orden == 'quitar':
        lista = [d for d in lista if d not in resto]
    else:
        lista = list(dict.fromkeys([*lista, *resto]))
    if len(lista) > MAX_CONOCIDOS:
        print(f'Como mucho {MAX_CONOCIDOS} direcciones: es un calentamiento, no un envío.')
        return 2
    datos['destinos'] = lista
    if orden != 'activar':
        guardar_calentar(datos)
        print('Direcciones: ' + (', '.join(lista) or 'ninguna'))
        return 0
    if not lista:
        print('Indica al menos una dirección.')
        return 2
    datos.update(parado='', marca=fin_del_registro())
    guardar_calentar(datos)
    temporizador('enable')
    print(f"En marcha: de 2 a 3 correos al día a cada dirección (10:30, 14:30 y 18:30), hasta el {max(PLAN)}. Direcciones: {len(lista)}.")
    return 0


def orden_calentar(config: dict, args: list[str]) -> int:
    orden, resto = (args[0] if args else 'estado'), [d.lower() for d in args[1:]]
    if orden == 'hoy':  # lo llama el temporizador
        calentar_hoy(config)
    elif orden == 'parar':
        parar_calentar('parado a mano.')
    elif orden == 'estado':
        datos = leer_calentar()
        print(f"Calentamiento: {datos['parado'] or 'en marcha, hasta el ' + max(PLAN)}")
        print('Direcciones: ' + (', '.join(datos['destinos']) or 'ninguna'))
        print(f"Último envío: {datos['hecho'] or 'ninguno'}")
    elif orden in ('activar', 'añadir', 'quitar'):
        with cerrojo_calentar():
            return cambiar_lista(orden, resto)
    else:
        print('Uso: envio calentar activar DIR… | añadir DIR | quitar DIR | parar | estado')
        return 2
    return 0


# ---------------------------------------------------------------- órdenes


def guardar_config(config: dict) -> None:
    """Con los permisos que ya tenía: la lee el servicio, solo la escribe root."""
    antes = os.stat(CONFIG)
    temporal = CONFIG + '.nuevo'
    with os.fdopen(os.open(temporal, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf-8') as f:
        json.dump(config, f, indent=2)
    os.chown(temporal, antes.st_uid, antes.st_gid)
    os.chmod(temporal, antes.st_mode & 0o777)
    os.replace(temporal, CONFIG)


def orden_clave(config: dict) -> None:
    clave = f'mw_{secrets.token_hex(4)}_{secrets.token_urlsafe(32)}'
    config['clave_sha256'] = hashlib.sha256(clave.encode()).hexdigest()
    guardar_config(config)
    print('\nClave de envío. Se muestra una sola vez; la anterior deja de funcionar.')
    print('No la escribas en ningún chat.\n')
    print(f"   MAILWAY_API_URL=https://{config['nombre']}\n   MAILWAY_API_KEY={clave}\n")


def orden_dns(config: dict) -> None:
    dominio = config['remitente'].split('@')[1]
    print('Registros DNS (no son secretos: puedes copiarlos en el chat). El orden importa:\n')
    arriba = []
    for d in config['dominios_de_prueba']:
        actual = leer_dmarc(d)
        if d != dominio and not dmarc_estricto(actual):
            partes = [p.strip() for p in (actual[0] if actual else 'v=DMARC1; p=none').split(';') if p.strip()]
            partes = [p for p in partes if not re.match(r'a(dkim|spf)\s*=', p, re.IGNORECASE)]
            arriba.append(('TXT', f'_dmarc.{d}', '; '.join([*partes, 'adkim=s', 'aspf=s']) + '   (sustituye al actual, antes que los demás)'))
    for tipo, nombre, valor in (
        *arriba,
        ('A', config['nombre'], config['ip'] + '   (solo DNS, sin proxy)'),
        ('TXT', config['nombre'], f"v=spf1 ip4:{config['ip']} -all"),
        ('TXT', dominio, spf_propuesto(dominio, config['ip']) + '   (sustituye al SPF actual)'),
        ('TXT', f"{config['selector']}._domainkey.{dominio}", clave_dkim(config)),
    ):
        print(f'   {tipo:<4}{nombre}\n       {valor}\n')
    print(f"DNS inverso, lo pone quien te da el servidor:\n\n   {config['ip']}  →  {config['nombre']}\n")


def orden_activar(config: dict, args: list[str]) -> int:
    print('Comprobaciones:')
    filas = comprobar(config)
    ensenar(filas)
    malas = [que for que, bien, _ in filas if bien is False]
    if any(bien is None for _, bien, _ in filas) and '--lista-consultada' not in args:
        malas.append('Lista de bloqueo')
        print('\nSi la IP está limpia en https://check.spamhaus.org, añade --lista-consultada a la orden.')
    if malas:
        print(f'\nNo se ha activado. Falta: {", ".join(malas)}. Un cambio de DNS puede tardar unos minutos.')
        return 1
    # El certificado, aquí y no al instalar: hasta ahora el nombre podía no apuntar a esta máquina.
    if subprocess.run(['/usr/local/lib/envio/certificado.sh', config['nombre']], check=False).returncode:
        print('\nNo se ha activado: no se ha podido obtener el certificado. Comprueba que el puerto 80 está abierto y repite la orden.')
        return 1
    with abrir_db() as db:
        momento = int(time.time())
        poner(db, 'estado', 'activo')
        poner(db, 'motivo', '')
        poner(db, 'reanudado', momento)
        poner(db, 'revisado', str(ahora().date()))
    print('\nServidor activado. No ha salido ningún correo.')
    os.makedirs('/run/sshd', mode=0o755, exist_ok=True)  # con ssh.socket puede no existir
    ssh = subprocess.run(['sshd', '-T'], capture_output=True, text=True, check=False).stdout.lower().splitlines()
    if 'passwordauthentication yes' in ssh:
        print('[aviso] El SSH de esta máquina admite contraseña. Es más seguro acceder solo con clave; no se ha cambiado nada.')
    if not config.get('clave_sha256'):
        orden_clave(config)
    return 0


def orden_estado(config: dict) -> None:
    t = ahora()
    with abrir_db() as db:
        estado = {'activo': 'activo', 'pausado': 'en pausa'}.get(ajuste(db, 'estado'), 'sin activar')
        motivo = ajuste(db, 'motivo')
        dia, semana = limites(db, t)
        print(f"Estado: {estado}{f' ({motivo})' if motivo else ''}")
        print(f'Hoy: {contar(db, inicio_dia(t))} de {dia}. Esta semana: {contar(db, inicio_semana(t))} de {semana}.')
        print(f"Máximo fijado: {ajuste(db, 'max_semana', '20')} por semana y {ajuste(db, 'max_dia', '10')} al día.")
        if t.timestamp() < float(ajuste(db, 'frenado_hasta', '0')):
            print('Un proveedor ha retrasado un correo: hoy no sale ninguno más.')
        print(f"Envío a negocios en Skyway: {'en marcha' if permitido(config) else 'detenido o sin respuesta'}.")
        dudosos = db.execute("SELECT creado, message_id FROM envios WHERE estado = 'en_curso'").fetchall()
        for creado, mid in dudosos:
            print(f'En duda: {datetime.fromtimestamp(creado, MADRID):%d-%m-%Y %H:%M} {mid}. Búscalo en {REGISTRO}.')
    cola = subprocess.run(['postqueue', '-j'], capture_output=True, text=True, check=False).stdout.splitlines()
    print(f'Correos en espera de entrega: {len(cola)}.')
    print('Comprobaciones:')
    ensenar(comprobar(config))


def orden_limites(args: list[str]) -> int:
    valores = dict(zip(args[::2], args[1::2]))
    if len(args) % 2 or not valores or set(valores) - {'--semana', '--dia'} or not all(re.fullmatch(r'[0-9]{1,3}', v) for v in valores.values()):
        print(f'Uso: envio limites --semana N --dia N (hasta {TOPE_SEMANA} por semana y {TOPE_DIA} al día)')
        return 2
    for nombre, tope in (('semana', TOPE_SEMANA), ('dia', TOPE_DIA)):
        if not 1 <= int(valores.get(f'--{nombre}', 1)) <= tope:
            print(f'El máximo admitido es {TOPE_SEMANA} por semana y {TOPE_DIA} al día.')
            return 2
    with abrir_db() as db:
        for nombre in ('semana', 'dia'):
            if f'--{nombre}' in valores:
                poner(db, f'max_{nombre}', int(valores[f'--{nombre}']))
    print('Guardado. El máximo semanal se alcanza por escalones: ' + ', '.join(map(str, ESCALONES)) + '.')
    return 0


def orden_prueba(config: dict, args: list[str]) -> int:
    if len(args) != 1 or not CORREO.fullmatch(args[0]):
        print('Uso: envio prueba direccion@ejemplo.com (una dirección tuya)')
        return 2
    with abrir_db() as db:
        if ajuste(db, 'estado') != 'activo':
            print('Activa antes el servidor: sudo envio activar')
            return 1
    msg = componer({
        'to': args[0], 'subject': 'Prueba del servidor de envío', 'fromName': config['nombre_visible'], 'replyTo': None,
        'headers': {}, 'attachments': [], 'html': '',
        'text': 'Este mensaje comprueba que el servidor de envío entrega bien el correo.\n\nNo hace falta responder.\n',
    }, config)
    entregar(msg, config, args[0])
    print(f'Enviado a {args[0]}. Comprueba si ha llegado a la bandeja de entrada o a correo no deseado.')
    return 0


AYUDA = """Uso: sudo envio <orden>

  estado       qué está activo, cuántos correos han salido y las comprobaciones
  dns          registros DNS que hacen falta y nombre del DNS inverso
  activar      comprueba todo, obtiene el certificado y permite enviar
  pausar       detiene el envío de inmediato (se reanuda con «activar»)
  prueba DIR   envía un mensaje de prueba a una dirección tuya
  limites      cambia los máximos: envio limites --semana 40 --dia 10
  calentar     correos a conocidos, varios al día: envio calentar activar DIR… | añadir DIR | parar | estado
  clave        genera otra clave de envío y anula la anterior
"""


def main(args: list[str]) -> int:
    orden, resto = (args[0] if args else 'ayuda'), args[1:]
    if orden == 'ip':
        print(ip_publica())
        return 0
    if orden == 'inicio':  # lo usa el instalador, antes de que haya configuración
        ip, nombre = resto
        puerto, inverso = mirar_25(), mirar_ptr(ip, nombre)
        ensenar([('Puerto 25 de salida', *puerto), ('DNS inverso', inverso[0] or None, inverso[1])])
        return 0 if puerto[0] else 1
    if orden == 'servir':
        ThreadingHTTPServer.daemon_threads = True
        ThreadingHTTPServer(('127.0.0.1', 8025), Api).serve_forever()
    if orden not in ('estado', 'dns', 'activar', 'pausar', 'prueba', 'limites', 'clave', 'vigilar', 'calentar'):
        print(AYUDA)
        return 0 if orden in ('ayuda', '--ayuda', '-h', '--help') else 2
    config = leer_config()
    if orden == 'activar':
        return orden_activar(config, resto)
    if orden == 'limites':
        return orden_limites(resto)
    if orden == 'prueba':
        return orden_prueba(config, resto)
    if orden == 'calentar':
        return orden_calentar(config, resto)
    if orden == 'pausar':
        with abrir_db() as db:
            pausar(db, ' '.join(resto) or 'pausado a mano.')
        return 0
    {'estado': orden_estado, 'dns': orden_dns, 'clave': orden_clave, 'vigilar': vigilar}[orden](config)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
