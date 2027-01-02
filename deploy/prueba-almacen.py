#!/usr/bin/env python3
"""Borrado real del correo eliminado, con Stalwart 1.x de verdad.

Comprueba «deploy/copias.sh almacen» (preparar, rehacer y terminar) con un motor
y sus volúmenes desechables: que lo escrito en un buzón borrado deja de estar en
los ficheros, que el otro buzón conserva todos sus mensajes, que se puede repetir
y que ningún corte ni fallo pierde correo ni da por hecho lo que no lo está.

El panel es un contenedor con un motor.js de mentira que pide la reconstrucción y
anota el resultado; la limpieza previa se pide al motor con la misma petición que
el driver (purgeDeletedData de server/src/engine/stalwart016.ts).

Antes comprueba, con las imágenes de Roundcube y Bulwark, que «preparar» quita del
correo web los datos de los buzones eliminados y solo esos.

    sudo python3 deploy/prueba-almacen.py

Necesita Docker con Compose. No puede haber otro Mailway en el equipo: usa sus
nombres de contenedores y volúmenes, y termina sin tocar nada si ya existen.
"""
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

AQUI = os.path.dirname(os.path.abspath(__file__))
CLAVE = 'clave-de-prueba-' + secrets.token_hex(6)
CLAVE_BUZON = 'Clave-larga-de-prueba-88'
VOLUMENES = ('mailway-stalwart1-etc', 'mailway-stalwart1-data', 'mailway-webmail-db', 'mailway-bulwark-ajustes')
CONTENEDORES = ('mailway-mail', 'mailway-panel', 'mailway-almacen', 'mailway-webmail', 'mailway-bulwark')
PANEL = """const fs = require('fs');
const a = process.argv.slice(2).join(' ');
fs.appendFileSync('/tmp/ordenes', a + '\\n');
if (a.startsWith('almacen preparar')) console.log(JSON.stringify({ ok: true, necesario: !fs.existsSync('/tmp/no-toca'), inicio: fs.existsSync('/tmp/no-toca') ? null : 1700000000000, motivo: '' }));
if (a === 'almacen webmail') console.log(fs.existsSync('/tmp/webmail') ? fs.readFileSync('/tmp/webmail', 'utf8') : '{"ok":true,"inicio":1700000000000,"borrados":[]}');
"""
fallos = 0


def orden(*args, entrada=None, admite_fallo=False, entorno=None):
    r = subprocess.run(args, input=entrada, capture_output=True, text=True, errors='replace', env=entorno)
    if r.returncode and not admite_fallo:
        sys.exit(f'Error en {" ".join(args[:6])}: {r.stderr[-600:]}{r.stdout[-300:]}')
    return r


def docker(*args, **kw):
    return orden('docker', *args, **kw).stdout


def comprobar(descripcion, bien, detalle=''):
    global fallos
    print(f'{"ok" if bien else "FALLO"} - {descripcion}{"" if bien else f" ({detalle})"}', flush=True)
    fallos += 0 if bien else 1


def imagen(fichero, inicio):
    with open(os.path.join(AQUI, fichero), encoding='utf-8') as f:
        return re.search(rf'({re.escape(inicio)}\S+)', f.read()).group(1)


def listo(segundos=90):
    for _ in range(segundos):
        if orden('docker', 'exec', 'mailway-mail', 'curl', '-fsSo', '/dev/null', 'http://127.0.0.1:8080/healthz/ready', admite_fallo=True).returncode == 0:
            return
        time.sleep(1)
    sys.exit('El motor no arranca: ' + docker('logs', '--tail', '20', 'mailway-mail'))


def jmap(llamadas, usuario=None):
    cuerpo = json.dumps({'using': ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:stalwart:jmap'], 'methodCalls': llamadas})
    res = docker('exec', '-i', 'mailway-mail', 'curl', '-sS', '-u', usuario or f'admin:{CLAVE}', '-H', 'Content-Type: application/json',
                 '-d', '@-', 'http://127.0.0.1:8080/jmap', entrada=cuerpo)
    return json.loads(res)['methodResponses']


def crear_buzon(nombre, dominio):
    r = jmap([['x:Account/set', {'create': {'a': {
        '@type': 'User', 'name': nombre, 'domainId': dominio, 'credentials': {'0': {'@type': 'Password', 'secret': CLAVE_BUZON}},
        'roles': {'@type': 'User'}, 'permissions': {'@type': 'Inherit'}, 'aliases': {}, 'quotas': {},
        'encryptionAtRest': {'@type': 'Disabled'}, 'memberGroupIds': {}}}}, 'a']])
    return r[0][1]['created']['a']['id']


def llenar(nombre, cuenta, marcas, lotes=3):
    """Mensajes de varios tamaños, cada uno con una marca en el asunto y otra en el cuerpo."""
    usuario = f'{nombre}@prueba.test:{CLAVE_BUZON}'
    buzones = jmap([['Mailbox/get', {'accountId': cuenta, 'ids': None, 'properties': ['role']}, 'm']], usuario)[0][1]['list']
    entrada = next(b['id'] for b in buzones if b['role'] == 'inbox')
    for _ in range(lotes):
        crear = {}
        for i, kb in enumerate((2, 60, 1500, 6000)):
            asunto, cuerpo = secrets.token_hex(16), secrets.token_hex(16)
            marcas += [asunto, cuerpo]
            relleno = os.urandom(kb * 512).hex()
            texto = cuerpo + '\n' + '\n'.join(relleno[z:z + 70] for z in range(0, len(relleno), 70))
            crear[f'e{i}'] = {'mailboxIds': {entrada: True}, 'subject': asunto, 'from': [{'email': 'origen@otro.test'}],
                              'bodyStructure': {'type': 'text/plain', 'partId': '1'}, 'bodyValues': {'1': {'value': texto}}}
        r = jmap([['Email/set', {'accountId': cuenta, 'create': crear}, 'e']], usuario)
        if r[0][1].get('notCreated'):
            sys.exit(f'No se han podido crear los mensajes: {r[0][1]["notCreated"]}')


def mensajes(cuenta):
    return jmap([['Email/query', {'accountId': cuenta, 'calculateTotal': True, 'limit': 1}, 'q']])[0][1]['total']


def legibles(cuenta, marcas):
    """Cuántas marcas devuelve el motor al leer los mensajes del buzón. Para lo
    que se conserva no vale buscarlas en los ficheros: el almacén comprime sus
    bloques y, por azar, una marca puede quedar escrita a trozos."""
    r = jmap([['Email/query', {'accountId': cuenta}, 'q'],
              ['Email/get', {'accountId': cuenta, '#ids': {'resultOf': 'q', 'name': 'Email/query', 'path': '/ids'}, 'properties': ['subject', 'bodyValues', 'textBody'],
                             'fetchTextBodyValues': True, 'maxBodyValueBytes': 64}, 'g']])
    leido = {v for m in r[1][1]['list'] for v in [m['subject'], *(b['value'][:32] for b in m['bodyValues'].values())]}
    return len(leido & set(marcas))


def borrar_y_limpiar(cuenta):
    jmap([['x:Account/set', {'destroy': [cuenta]}, 'd']])
    for tipo in ('purgeData', 'purgeBlob'):
        ahora = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        r = jmap([['x:Task/set', {'create': {'p': {'@type': 'StoreMaintenance', 'maintenanceType': tipo, 'status': {'@type': 'Pending', 'due': ahora}}}}, 't']])
        tarea = r[0][1]['created']['p']['id']
        for _ in range(60):
            if not jmap([['x:Task/get', {'ids': [tarea]}, 't']])[0][1]['list']:
                break
            time.sleep(1)
        else:
            sys.exit(f'El motor no termina {tipo}.')


def en_ficheros(marcas):
    """Cuántas marcas están en algún fichero de los volúmenes del motor."""
    r = orden('docker', 'run', '--rm', '-i', '--network', 'none', '-u', '0', '--entrypoint', 'sh', '-v', f'{VOLUMENES[1]}:/d:ro', '-v', f'{VOLUMENES[0]}:/e:ro',
              '-v', f'{VOLUMENES[2]}:/w:ro', IMAGEN, '-c', 'cat >/tmp/m; grep -rhaoFf /tmp/m /d /e /w | sort -u', entrada='\n'.join(marcas), admite_fallo=True)
    return len(set(r.stdout.split()) & set(marcas))


def ruta():
    return json.loads(docker('run', '--rm', '--network', 'none', '--entrypoint', 'cat', '-v', f'{VOLUMENES[0]}:/e:ro', IMAGEN, '/e/config.json'))['path']


def raiz_del_volumen():
    return docker('run', '--rm', '--network', 'none', '--entrypoint', 'ls', '-v', f'{VOLUMENES[1]}:/d:ro', IMAGEN, '-A', '/d').split()


def almacen(paso, **extra):
    return orden('bash', os.path.join(AQUI, 'copias.sh'), 'almacen', paso, admite_fallo=True, entorno={**os.environ, 'MAILWAY_ENV_FILE': ENV, **extra})


def en_volumenes(guion):
    docker('run', '--rm', '--network', 'none', '--entrypoint', 'sh', '-v', f'{VOLUMENES[0]}:/etc/stalwart', '-v', f'{VOLUMENES[1]}:/var/lib/stalwart', IMAGEN, '-c', guion)


def ordenes_del_panel():
    return docker('exec', 'mailway-panel', 'cat', '/tmp/ordenes')


def probar_webmail():
    """Roundcube y Bulwark con datos de un buzón eliminado, de otro vivo y de una dirección reutilizada."""
    docker('run', '-d', '--name', 'mailway-webmail', '--network', 'none', '--entrypoint', 'sleep', '-v', f'{VOLUMENES[2]}:/var/roundcube/db',
           '-v', f'{AQUI}/roundcube/diagnostico:/opt/mailway:ro', ROUNDCUBE, '3600')
    docker('exec', 'mailway-webmail', 'chown', 'www-data', '/var/roundcube/db')
    docker('run', '-d', '--name', 'mailway-bulwark', '--network', 'none', '--entrypoint', 'sleep', '-e', 'JMAP_SERVER_URL=https://mail.prueba.test',
           '-v', f'{VOLUMENES[3]}:/app/data/settings', BULWARK, '3600')
    # El corte está en 2023-11-14 22:13:20 UTC (1700000000000).
    filas = [('ana@prueba.test', '2023-01-01 00:00:00', 1), ('ana@prueba.test#apartado-9', '2022-01-01 00:00:00', 2), ('viva@prueba.test', '2023-01-01 00:00:00', 3),
             ('reusada@prueba.test', '2023-01-01 00:00:00', 4), ('nueva@prueba.test', '2023-12-01 00:00:00', 5), ('juliana@prueba.test', '2023-01-01 00:00:00', 6)]
    marca = {i: secrets.token_hex(16) for _, _, i in filas}
    sql = ["$db->exec(file_get_contents('/usr/src/roundcubemail/SQL/sqlite.initial.sql'));", "$db->exec('PRAGMA journal_mode = WAL');"]
    for nombre, creado, i in filas:
        sql += [f"$db->exec(\"INSERT INTO users (user_id, username, created) VALUES ({i}, '{nombre}', '{creado}')\");",
                f"for ($n = 0; $n < 40; $n++) $db->exec(\"INSERT INTO contacts (user_id, name, vcard) VALUES ({i}, 'c$n', '{marca[i]}\" . str_repeat('x', 900) . \"')\");",
                f"$db->exec(\"INSERT INTO session (sess_id, vars) VALUES ('s{i}', '\" . base64_encode('language|s:5:\"es_ES\";user_id|i:{i};username|s:3:\"abc\";') . \"')\");"]
    php = ['exec', '-i', '-u', 'www-data', 'mailway-webmail', 'php', '-r']
    abrir = "$db = new PDO('sqlite:/var/roundcube/db/sqlite.db');"
    docker(*php, abrir + ''.join(sql))
    carpeta = '/app/data/settings/'
    huella = lambda t: hashlib.sha256(t.encode()).hexdigest()
    ajustes = {n: carpeta + huella(f'{n}:https://mail.prueba.test') + '.enc' for n in ('ana@prueba.test', 'Ana@prueba.test', 'viva@prueba.test', 'reusada@prueba.test', 'nueva@prueba.test')}
    ajustes['archivo'] = carpeta + 'account-archives/' + huella('["ana@prueba.test","https://mail.prueba.test"]') + '.json'
    docker('exec', 'mailway-bulwark', 'sh', '-c', f'mkdir -p {carpeta}account-archives && touch ' + ' '.join(ajustes.values()) + f' && touch -d "2023-01-01 00:00:00" {ajustes["reusada@prueba.test"]}')
    lista = json.dumps({'ok': True, 'inicio': 1700000000001, 'borrados': [
        {'nombre': 'ana@prueba.test', 'borradoAt': 1700000000000, 'reutilizado': False},
        {'nombre': 'reusada@prueba.test', 'borradoAt': 1700000000000, 'reutilizado': True},
        {'nombre': 'nueva@prueba.test', 'borradoAt': 1700000000000, 'reutilizado': True}]}, separators=(',', ':'))
    docker('exec', '-i', 'mailway-panel', 'sh', '-c', 'cat >/tmp/webmail', entrada=lista)

    docker('stop', '-t', '1', 'mailway-bulwark')
    r = almacen('preparar')
    comprobar('con Bulwark parado no se da por hecho', 'webmail-limpio --inicio 1700000000001' not in ordenes_del_panel() and 'correo web' in r.stderr, r.stderr)
    docker('start', 'mailway-bulwark')
    r = almacen('preparar')
    comprobar('con los dos en marcha, se anota', 'almacen webmail-limpio --inicio 1700000000001' in ordenes_del_panel(), r.stderr)
    quedan = json.loads(docker(*php, abrir + "echo json_encode([$db->query('SELECT user_id FROM users ORDER BY 1')->fetchAll(PDO::FETCH_COLUMN), "
                               "$db->query('SELECT DISTINCT user_id FROM contacts ORDER BY 1')->fetchAll(PDO::FETCH_COLUMN), $db->query('SELECT sess_id FROM session ORDER BY 1')->fetchAll(PDO::FETCH_COLUMN)]);"))
    comprobar('Roundcube: solo quedan los demás, con sus contactos y sesiones', [[int(x) for x in quedan[0]], [int(x) for x in quedan[1]], quedan[2]] == [[3, 5, 6], [3, 5, 6], ['s3', 's5', 's6']], str(quedan))
    comprobar('Roundcube: nada de lo eliminado en los ficheros', en_ficheros([marca[i] for i in (1, 2, 4)]) == 0 and en_ficheros([marca[i] for i in (3, 5, 6)]) == 3)
    hay = docker('exec', 'mailway-bulwark', 'sh', '-c', f'ls {carpeta}*.enc {carpeta}account-archives/* 2>/dev/null; true').split()
    comprobar('Bulwark: solo quedan los demás', sorted(hay) == sorted([ajustes['viva@prueba.test'], ajustes['nueva@prueba.test']]), str(hay))
    docker('exec', 'mailway-panel', 'rm', '/tmp/webmail')


def limpiar():
    orden('docker', 'rm', '-f', *CONTENEDORES, admite_fallo=True)
    orden('docker', 'volume', 'rm', '-f', *VOLUMENES, admite_fallo=True)
    if os.path.exists(MARCA):
        os.remove(MARCA)


MARCA = os.path.join(AQUI, '.almacen-pendiente')
IMAGEN = imagen('motor/stalwart-1/compose.yml', 'stalwartlabs/stalwart:')
NODE = imagen('../Dockerfile', 'node:')
ROUNDCUBE = imagen('docker-compose.mail.yml', 'roundcube/roundcubemail:')
BULWARK = imagen('docker-compose.mail.yml', 'ghcr.io/bulwarkmail/webmail:')
existentes = set(docker('ps', '-a', '--format', '{{.Names}}').split()) & set(CONTENEDORES)
existentes |= set(docker('volume', 'ls', '-q').split()) & set(VOLUMENES)
if existentes:
    sys.exit(f'Ya existen {", ".join(sorted(existentes))}: esta prueba no se ejecuta donde hay un Mailway.')
trabajo = tempfile.mkdtemp(prefix='prueba-almacen-')
ENV = os.path.join(trabajo, '.env')
with open(ENV, 'w', encoding='utf-8') as f:
    f.write("MAILWAY_INSTALACION='autonoma'\nMAILWAY_MOTOR='stalwart-1'\n")
os.makedirs(f'{trabajo}/panel/server/dist/tools')
with open(f'{trabajo}/panel/server/dist/tools/motor.js', 'w', encoding='utf-8') as f:
    f.write(PANEL)
# «docker» que quita curl al contenedor de la reconstrucción: el motor de prueba nunca parece listo.
os.makedirs(f'{trabajo}/bin')
with open(f'{trabajo}/bin/docker', 'w', encoding='utf-8') as f:
    f.write('#!/bin/bash\nreal=REAL\nif [ "$1" = run ] && [[ "$*" == *" rehacer "* ]]; then\n  if [ -n "${PRUEBA_TOCAR:-}" ]; then\n    (until "$real" exec mailway-almacen test -e /var/lib/stalwart/.rehacer/prueba; do sleep 0.1; done; "$real" start mailway-mail) >/dev/null 2>&1 &\n    exec "$real" "$@"\n  fi\n  shift\n  exec "$real" run -e ESPERA_ARRANQUE=5 -v /dev/null:/usr/bin/curl:ro "$@"\nfi\nexec "$real" "$@"\n'.replace('REAL', shutil.which('docker')))
os.chmod(f'{trabajo}/bin/docker', 0o755)
os.chmod(trabajo, 0o755)

try:
    docker('run', '-d', '--name', 'mailway-panel', '--network', 'none', '-u', 'node', '-w', '/app', '-v', f'{trabajo}/panel:/app:ro', NODE, 'sleep', '3600')
    docker('run', '-d', '--name', 'mailway-mail', '--network', 'none', '-e', f'STALWART_RECOVERY_ADMIN=admin:{CLAVE}',
           '-v', f'{VOLUMENES[0]}:/etc/stalwart', '-v', f'{VOLUMENES[1]}:/var/lib/stalwart', IMAGEN)
    listo()
    jmap([['x:Bootstrap/set', {'update': {'singleton': {'defaultHostname': 'mail.prueba.test', 'defaultDomain': 'prueba.test', 'requestTlsCertificate': False,
          'generateDkimKeys': False, 'tracer': {'@type': 'Stdout', 'ansi': False, 'buffered': False}}}}, 'b']])
    docker('restart', 'mailway-mail')
    listo()
    dominio = jmap([['x:Domain/query', {'filter': {'name': 'prueba.test'}}, 'd']])[0][1]['ids'][0]
    borrado, conservado = ['titularborrado'], []
    c_borrado, c_conservado = crear_buzon('titularborrado', dominio), crear_buzon('conservado', dominio)
    llenar('titularborrado', c_borrado, borrado)
    llenar('conservado', c_conservado, conservado)
    total = mensajes(c_conservado)

    print('# Sin nada pendiente o con el motor en marcha, no se toca')
    docker('exec', 'mailway-panel', 'touch', '/tmp/no-toca')
    comprobar('preparar: el panel dice que no toca', almacen('preparar').returncode == 0 and not os.path.exists(MARCA))
    comprobar('rehacer sin nada pendiente no hace nada', almacen('rehacer').returncode == 0 and ruta().rstrip('/') == '/var/lib/stalwart')
    docker('exec', 'mailway-panel', 'rm', '/tmp/no-toca')

    print('# Correo web')
    docker('exec', 'mailway-panel', 'touch', '/tmp/no-toca')
    probar_webmail()
    docker('exec', 'mailway-panel', 'rm', '/tmp/no-toca')

    print('# Reconstrucción tras borrar un buzón')
    borrar_y_limpiar(c_borrado)
    r = almacen('preparar')
    comprobar('preparar deja la marca', r.returncode == 0 and os.path.exists(MARCA), r.stderr)
    comprobar('rehacer se niega con el motor en marcha', almacen('rehacer').returncode == 1)
    docker('stop', '-t', '60', 'mailway-mail')
    antes = en_ficheros(borrado)
    comprobar('antes: lo borrado sigue en los ficheros', antes > len(borrado) // 2, f'{antes} de {len(borrado)}')
    inicio = time.time()
    r = almacen('rehacer')
    print(f'  (rehacer: {time.time() - inicio:.1f} s)')
    comprobar('rehacer termina bien', r.returncode == 0, r.stderr)
    primera = ruta()
    comprobar('config.json apunta al almacén nuevo', re.fullmatch(r'/var/lib/stalwart/almacen-\d{14}/', primera) is not None, primera)
    comprobar('el anterior sigue entero hasta confirmar', 'CURRENT' in raiz_del_volumen())
    docker('start', 'mailway-mail')
    r = almacen('terminar')
    comprobar('terminar termina bien', r.returncode == 0, r.stderr)
    n = en_ficheros(borrado)
    comprobar('de lo borrado no queda nada, tampoco el nombre', n == 0, f'{n} de {len(borrado)}')
    n = legibles(c_conservado, conservado)
    comprobar('lo conservado está entero', n == len(conservado), f'{n} de {len(conservado)}')
    comprobar('y se lee', mensajes(c_conservado) == total)
    comprobar('en el volumen solo queda el almacén nuevo', raiz_del_volumen() == [primera.rstrip('/').rsplit('/', 1)[1]], str(raiz_del_volumen()))
    comprobar('el panel anota el resultado con su inicio', 'almacen resultado bien --inicio 1700000000000' in ordenes_del_panel())
    comprobar('sin marca pendiente', not os.path.exists(MARCA))

    print('# Se repite sobre un almacén ya rehecho, con un reinicio del motor en medio')
    segundo = ['titularsegundo']
    c_segundo = crear_buzon('titularsegundo', dominio)
    llenar('titularsegundo', c_segundo, segundo, lotes=1)
    borrar_y_limpiar(c_segundo)
    almacen('preparar')
    docker('stop', '-t', '60', 'mailway-mail')
    comprobar('rehacer termina bien', almacen('rehacer').returncode == 0)
    docker('start', 'mailway-mail')
    listo()
    # La copia se cortó antes de «terminar»: lo cierra la preparación de la siguiente.
    docker('exec', 'mailway-panel', 'touch', '/tmp/no-toca')
    comprobar('un corte antes de terminar lo cierra la copia siguiente', almacen('preparar').returncode == 0 and not os.path.exists(MARCA))
    docker('exec', 'mailway-panel', 'rm', '/tmp/no-toca')
    comprobar('de lo borrado no queda nada', en_ficheros(segundo) == 0)
    comprobar('lo conservado se lee', mensajes(c_conservado) == total and legibles(c_conservado, conservado) == len(conservado))
    segunda = ruta()
    comprobar('solo queda el último almacén', segunda != primera and raiz_del_volumen() == [segunda.rstrip('/').rsplit('/', 1)[1]], str(raiz_del_volumen()))

    print('# Un día entero con el almacén nuevo sin cerrar: no se pierde el correo de ese día')
    almacen('preparar')
    docker('stop', '-t', '60', 'mailway-mail')
    almacen('rehacer')
    nueva = ruta()
    docker('start', 'mailway-mail')
    listo()
    llenar('conservado', c_conservado, conservado, lotes=1)
    total = mensajes(c_conservado)
    docker('stop', '-t', '60', 'mailway-mail')
    r = almacen('preparar', MAILWAY_ALMACEN_ESPERA='3')
    comprobar('con el motor parado, preparar falla y no vuelve al anterior', r.returncode == 1 and ruta() == nueva and os.path.exists(MARCA), r.stderr)
    comprobar('conserva los dos almacenes', {segunda.rstrip('/').rsplit('/', 1)[1], nueva.rstrip('/').rsplit('/', 1)[1]} <= set(raiz_del_volumen()), str(raiz_del_volumen()))
    comprobar('el panel lo anota sin darlo por bueno', ordenes_del_panel().rstrip().endswith('almacen resultado sin-cerrar --inicio 1700000000000'))
    comprobar('rehacer se niega mientras siga sin cerrar', almacen('rehacer').returncode == 1 and ruta() == nueva)
    docker('start', 'mailway-mail')
    listo()
    comprobar('el correo de ese día sigue', mensajes(c_conservado) == total)

    print('# Un cambio sin cerrar y sin marca: ni se empieza otro ni se da por hecho')
    os.remove(MARCA)
    bien = ordenes_del_panel().count('almacen resultado bien')
    r = almacen('preparar')
    comprobar('preparar falla sin dejar marca', r.returncode == 1 and not os.path.exists(MARCA), r.stderr)
    comprobar('no anota ningún «bien»', ordenes_del_panel().count('almacen resultado bien') == bien)
    with open(MARCA, 'w', encoding='utf-8') as f:
        f.write('1700000000000\n')
    comprobar('con su marca, terminar lo cierra', almacen('terminar').returncode == 0 and raiz_del_volumen() == [nueva.rstrip('/').rsplit('/', 1)[1]], str(raiz_del_volumen()))

    print('# Un corte justo antes de cambiar de almacén')
    almacen('preparar')
    en_volumenes('cp /etc/stalwart/config.json /etc/stalwart/config.json.anterior')
    r = almacen('terminar')
    comprobar('no se da por hecho y queda cerrado', r.returncode == 1 and not os.path.exists(MARCA) and ordenes_del_panel().rstrip().endswith('almacen resultado mal --inicio 1700000000000'), r.stderr)
    comprobar('y se puede volver a empezar', almacen('preparar').returncode == 0 and os.path.exists(MARCA))

    print('# El motor arranca mientras se rehace')
    docker('stop', '-t', '60', 'mailway-mail')
    r = almacen('rehacer', PATH=f'{trabajo}/bin:{os.environ["PATH"]}', PRUEBA_TOCAR='1')
    comprobar('no se cambia de almacén', r.returncode == 1 and ruta() == nueva and 'mientras se rehacía' in r.stderr, r.stderr)

    docker('stop', '-t', '60', 'mailway-mail')

    print('# El almacén rehecho no arranca')
    # Un motor que importa y exporta, pero no llega a estar listo.
    r = almacen('rehacer', PATH=f'{trabajo}/bin:{os.environ["PATH"]}')
    comprobar('rehacer lo ve antes de cambiar', r.returncode == 1 and ruta() == nueva and 'no arranca' in r.stderr, r.stderr)
    comprobar('sin restos', raiz_del_volumen() == [nueva.rstrip('/').rsplit('/', 1)[1]], str(raiz_del_volumen()))
    comprobar('rehacer termina bien después', almacen('rehacer').returncode == 0)
    rota = ruta().rstrip('/')
    en_volumenes(f'for f in {rota}/MANIFEST-*; do echo roto >"$f"; done')
    docker('start', 'mailway-mail')
    comprobar('si se estropea después, terminar no toca nada', almacen('terminar', MAILWAY_ALMACEN_ESPERA='5').returncode == 1 and ruta().rstrip('/') == rota)
    r = almacen('volver')
    comprobar('volver, a mano, termina bien', r.returncode == 0 and ruta() == nueva, r.stderr)
    listo()
    comprobar('sin perder ningún mensaje', mensajes(c_conservado) == total)
    comprobar('el otro queda apartado, no eliminado', f'{rota.rsplit("/", 1)[1]}.apartado' in raiz_del_volumen(), str(raiz_del_volumen()))
    almacen('preparar')
    docker('stop', '-t', '60', 'mailway-mail')
    comprobar('con uno apartado no se rehace', almacen('rehacer').returncode == 1 and ruta() == nueva)
finally:
    limpiar()

print('Todo bien.' if fallos == 0 else f'{fallos} comprobaciones fallidas.')
sys.exit(1 if fallos else 0)
