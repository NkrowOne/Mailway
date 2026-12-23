"""
Salida del contenedor que copia el correo de otro proveedor (mailway-traslado).

Ese contenedor maneja la contraseña del titular y habla con un servidor que ha
elegido una persona de fuera, así que no tiene red: solo ve tres sockets en una
carpeta compartida con este proceso, y cada uno lleva a un único sitio.

  panel.sock    el panel, por la red interna (recoge trabajo y da cuenta de él)
  motor.sock    el IMAP del motor, por la red interna (el buzón de destino)
  internet.sock una dirección pública de Internet, siempre por el puerto 993

El panel ya ha comprobado la dirección del servidor de origen. Aquí se vuelve a
comprobar: aunque alguien se hiciera con el contenedor que copia, no podría
llegar al motor por otro puerto, a los contenedores de otros clientes ni al
propio servidor. Este proceso no ve ninguna contraseña de correo: el TLS va de
extremo a extremo.
"""

import asyncio
import ipaddress
import os
import sys
from urllib.parse import urlsplit

CARPETA = "/run/traslado"
PUERTO_IMAP = 993
ESPERA_CONEXION = 20
INTERNET_V6 = ipaddress.ip_network("2000::/3")


def direccion_admitida(texto, propia=""):
    """La dirección, si es pública de Internet y no es la de este servidor; si no, None."""
    try:
        ip = ipaddress.ip_address(texto)
    except ValueError:
        return None
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        return None
    # Una IPv6 que lleva dentro una IPv4 (6to4, Teredo) llegaría a donde diga esa IPv4.
    if ip.version == 6 and (ip not in INTERNET_V6 or ip.sixtofour or ip.teredo):
        return None
    if propia and ip == ipaddress.ip_address(propia):
        return None
    return str(ip)


async def pasar(lector, escritor):
    try:
        while datos := await lector.read(65536):
            escritor.write(datos)
            await escritor.drain()
    except (ConnectionError, OSError):
        pass
    finally:
        # Medio cierre: el otro sentido puede seguir enviando lo que le queda.
        try:
            escritor.write_eof()
        except (OSError, RuntimeError):
            pass


async def unir(lector, escritor, destino, puerto, saludo=b""):
    try:
        otro_lector, otro_escritor = await asyncio.wait_for(
            asyncio.open_connection(destino, puerto), ESPERA_CONEXION
        )
    except (OSError, asyncio.TimeoutError):
        escritor.close()
        return
    try:
        if saludo:
            escritor.write(saludo)
        await asyncio.gather(pasar(lector, otro_escritor), pasar(otro_lector, escritor))
    finally:
        otro_escritor.close()
        escritor.close()


def fijo(destino, puerto):
    return lambda lector, escritor: unir(lector, escritor, destino, puerto)


def internet(propia):
    async def atender(lector, escritor):
        try:
            linea = await asyncio.wait_for(lector.readline(), ESPERA_CONEXION)
        except (ValueError, OSError, asyncio.TimeoutError):
            linea = b""
        if not linea:
            # La comprobación de salud conecta y se va.
            escritor.close()
            return
        ip = direccion_admitida(linea.decode("ascii", "replace").strip(), propia)
        if ip is None:
            # Sin la dirección: el registro no dice desde qué proveedor viene nadie.
            print("Dirección de origen rechazada.", flush=True)
            escritor.close()
            return
        await unir(lector, escritor, ip, PUERTO_IMAP, b"OK\n")

    return atender


async def principal():
    panel = urlsplit(os.environ["PANEL_URL"])
    propia = os.environ.get("IP_PUBLICA", "").strip()
    if propia:
        ipaddress.ip_address(propia)
    destinos = {
        "panel": fijo(panel.hostname, panel.port or 80),
        "motor": fijo("mailway-mail", PUERTO_IMAP),
        "internet": internet(propia),
    }
    servidores = []
    for nombre, atender in destinos.items():
        ruta = f"{CARPETA}/{nombre}.sock"
        if os.path.exists(ruta):
            os.unlink(ruta)
        servidores.append(await asyncio.start_unix_server(atender, ruta))
    print("Salida del traslado en marcha.", flush=True)
    await asyncio.gather(*(s.serve_forever() for s in servidores))


if __name__ == "__main__":
    try:
        asyncio.run(principal())
    except KeyboardInterrupt:
        sys.exit(0)
