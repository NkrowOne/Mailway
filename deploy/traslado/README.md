# Traslado del correo de otro proveedor

El titular de un buzón puede traer desde «Mi buzón» el correo que tiene en otro
proveedor. El panel guarda la solicitud y reparte el trabajo; aquí están los
dos contenedores que hacen la copia. Están en los dos compose con el perfil
`traslado`, **desactivados de serie**.

```bash
sudo mailway traslado on       # o: sudo bash deploy/instalar.sh --activar-traslado
sudo mailway traslado status   # o: --estado-traslado (no cambia nada)
sudo mailway traslado off      # o: --desactivar-traslado (con --con-abiertos, cierra los que haya)
```

`on` genera el secreto que comparten con el panel (`MAILWAY_TRASLADO_TOKEN`, en
`deploy/.env` y en las variables del panel; nunca se muestra) y levanta los
contenedores. `off` retira las dos cosas, salvo que algún titular tenga un
traslado abierto: entonces dice cuántos y no cambia nada. Con `--con-abiertos`
los cierra, con sus contraseñas. Sin el secreto, «Mi buzón» no ofrece el
traslado y las rutas responden 404.

## Piezas

| Pieza | Qué hace |
|---|---|
| `mailway-traslado` (`copiar.pl`, con imapsync) | Pide una copia al panel, la hace y da cuenta de ella con cifras. **No tiene red** (`network_mode: none`): solo ve tres sockets de una carpeta compartida. |
| `mailway-traslado-salida` (`salida.py`) | La salida del anterior. Cada socket lleva a un único sitio: el panel, el IMAP interno del motor o una dirección pública de Internet por el puerto 993. No ve las contraseñas: el TLS va de extremo a extremo. |
| `puente.pl` | Une una conexión local de imapsync con uno de esos sockets. |
| `server/src/modules/trasladocopia.ts` | En el panel: reparte los turnos, recibe las cifras y vigila las copias sin señal. |

El volumen `mailway-traslado-enlace` está en memoria y solo tiene los sockets:
no entra en las copias de seguridad.

## Una copia

1. `copiar.pl` pide trabajo (`POST /api/interno/traslado/turno`). El panel solo
   lo da si no hay otra copia en curso ni el motor está en mantenimiento.
   Vuelve a resolver y a comprobar el servidor de origen, crea en el buzón una
   contraseña de aplicación temporal y entrega un **turno** de un solo uso.
2. Se conecta a la dirección comprobada, no al nombre, y valida el certificado
   con el nombre. Si no es válido, no se envía la contraseña.
3. imapsync copia. En el origen solo se lee: sin `--delete1` ni `--expunge1`, y
   los mensajes no se marcan como leídos. `--addheader` va siempre: sin él, los
   mensajes sin `Message-ID` no se copiarían. `--useuid`, nunca: una segunda
   copia podría repetir mensajes.
4. Cada 15 segundos informa al panel (`…/progreso`). Si el traslado se ha
   cancelado o ha vencido, o el buzón se ha suspendido, el panel responde
   `seguir: false` y la copia se detiene. También se detiene tras 90 segundos
   sin respuesta del panel.
5. Al acabar envía el resultado (`…/resultado`) y el panel revoca la contraseña
   temporal. Un resultado con un turno que ya no es el vigente se descarta.

Con 3 minutos sin señal, el panel da la copia por interrumpida y la repite a
los 5 minutos; a la tercera interrupción, la marca como fallida. Repetir una
copia solo trae lo que falta.

## Contraseñas

Solo están en memoria. imapsync las lee de un fichero sin nombre en `/tmp`
(tmpfs), al que solo llega el proceso que hereda su descriptor: no aparecen en
los argumentos de una orden, en una variable de entorno ni en el registro. Lo
que escriben imapsync y los servidores se lee para sacar cifras y no se guarda,
porque puede llevar nombres de carpetas y repetir la contraseña recibida.

`docker logs mailway-traslado` solo muestra el inicio, el resultado y las
cifras de cada copia, sin decir de qué buzón es.

## Imágenes

- `gilleslamiral/imapsync`, por su huella: el autor no publica una etiqueta por
  versión. Para actualizarla: `docker pull gilleslamiral/imapsync:latest`,
  anotar la huella en los dos compose y pasar la prueba.
- `python`, con versión exacta.

## Prueba

```bash
npm run build
MAILWAY_PRUEBA_DESECHABLE=1 python3 deploy/prueba-traslado.py
```

Con un Dovecot de origen, un Stalwart 1.x y el panel de verdad: compara cada
mensaje (contenido, estado, fecha y carpeta), repite la copia, cancela a mitad,
prueba los fallos, busca las contraseñas en registros, argumentos y ficheros, y
comprueba a qué se puede llegar desde el contenedor. En la CI va en
`.github/workflows/stack.yml`. Solo en un equipo desechable: crea y elimina
contenedores y redes.

El modelo de seguridad está en
[docs/SEGURIDAD.md](../../docs/SEGURIDAD.md), sección 12 ter.
