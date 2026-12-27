# Servidor de envío

Una máquina pequeña que solo envía los correos personales de Nubimio a
negocios. Está aparte del servidor de los clientes: si un proveedor la bloquea,
el correo y las webs de los clientes no se ven afectados. No es un Mailway: no
tiene panel, buzones ni webmail.

## Instalar

Ubuntu 24.04 vacío:

```bash
sudo apt-get update && sudo apt-get install -y git && sudo git clone --depth 1 https://github.com/NkrowOne/Mailway /opt/mailway && sudo bash /opt/mailway/deploy/envio/instalar.sh
```

1. El script comprueba antes de nada el sistema, la IP y el puerto 25 de
   salida. Si el puerto está cerrado, se detiene sin instalar el correo. Si
   falta el DNS inverso, avisa y sigue.
2. Al terminar muestra los registros DNS. Se crean en Cloudflare, el A sin proxy.
   El DNS inverso lo pone quien da el servidor: `envio.nubimio.com`.
3. `sudo envio activar` repite todas las comprobaciones, obtiene el certificado
   y muestra la clave de envío una sola vez. Hasta entonces no sale ningún correo.
4. `sudo envio prueba direccion@…` envía un mensaje a una dirección propia, para
   ver si llega a la bandeja de entrada de Gmail y de Outlook.

Se puede repetir la instalación: conserva las claves y el estado. Para
actualizar, `sudo git -C /opt/mailway pull` y otra vez `instalar.sh`. Cuando el
repositorio sea privado, se copia la carpeta `deploy/envio`: a esta máquina no se
le da ninguna clave del repositorio.

## Instalar sin entrar en el servidor

`arranque.yaml` es el `user_data` de cloud-init para un Ubuntu 24.04 que se
reinstala desde el panel o la API del proveedor. Deja el SSH en el puerto 49222,
solo con clave, y ejecuta `instalar.sh` aunque el puerto 25 siga cerrado. Antes
de usarlo se sustituyen `@CLAVE_PUBLICA@` y `@COMMIT@` (un commit revisado).
`sudo bash deploy/envio/prueba-arranque.sh` lo prueba en un Ubuntu limpio.

## Cómo funciona

`herramientas/maquetas` (Nubimio) → HTTPS → `envio.py` → Postfix → destino.

La API acepta el mismo `POST /v1/send` que Mailway, así que la herramienta solo
cambia `MAILWAY_API_URL` y `MAILWAY_API_KEY`. Un `from` distinto del
remitente responde `403 sender_mismatch`, como en Mailway. OpenDKIM firma como
`web.nubimio.com` con una clave propia (selector `envio1`). Las respuestas y los
correos devueltos llegan a los buzones de `web.nubimio.com` del servidor
principal, porque su MX no cambia. El 25 no se abre a Internet.

## Qué impide

- Más de un destinatario por correo, copias, correos sin `List-Unsubscribe`,
  respuestas dirigidas a un buzón ajeno y un segundo correo a la misma dirección.
- Pasar del máximo: 10 al día y 20 por semana de fábrica. El de la semana sube
  por escalones (5, 10, 20, 40, 60 y 90) y solo cuentan las semanas con envíos.
- Escribir a un negocio si Skyway tiene detenido el envío o no responde. Antes de
  cada correo pide `permiso` (en `/etc/envio/envio.json`), sin clave, y solo
  acepta `200 {"estado":"en_marcha"}`. Las direcciones de `nubimio.com` y
  `web.nubimio.com` quedan fuera de esta regla y de la de un solo correo.

La vigilancia corre cada cinco minutos:

| Señal | Qué hace |
|---|---|
| Rechazo por reputación, contenido o normas (`5.7.x`) | Pausa |
| Dos devueltos entre los últimos cuarenta | Pausa |
| Retraso de un proveedor (`4xx`, salvo la espera habitual de un remitente nuevo) | Nada más ese día y la mitad hasta el final de la semana siguiente |
| Falla la comprobación diaria: puerto 25, DNS inverso, SPF, DKIM, DMARC o Spamhaus | Pausa |

De una pausa solo se sale con `sudo envio activar`.

## La máquina es de un tercero

Quien la administra puede leer todo lo que hay en ella. Por eso:

- No guarda claves de Skyway, de Mailway ni de Cloudflare. La clave de envío
  solo sirve aquí y se guarda su huella.
- No guarda la lista de negocios, las bajas ni el contenido. Los envíos se
  anotan con un resumen cifrado de la dirección. Postfix borra cada mensaje al
  entregarlo o, si no puede, lo devuelve al cabo de un día.
- El registro de Postfix sí lleva las direcciones: se borra a los 14 días.
- No entra en las copias externas. Si se pierde, se instala otra vez; Skyway
  sigue sabiendo a quién se ha escrito.
- La clave DKIM es solo suya. Para anularla: borrar
  `envio1._domainkey.web.nubimio.com` y la IP del SPF. Con el DMARC de
  `nubimio.com` relajado, esa clave valdría también para sus remitentes: por eso
  `envio activar` y la comprobación diaria exigen `adkim=s; aspf=s` en
  `_dmarc.nubimio.com`, que se publica antes que la clave.
- El servicio que atiende a Internet no es root, y root no abre su carpeta como
  root (`como_servicio`): un enlace dejado allí no lleva a ningún fichero ajeno.

## Calentamiento

`sudo envio calentar activar DIR…` programa correos a cuentas propias y a
personas que han aceptado, como mucho doce, del 26-12-2026 al 3-1-2027: a cada
dirección, 2 al día (26 a 28 y 1-1) o 3 (el resto), en tandas a las 10:30, las
14:30 y las 18:30. No cuentan en los límites de los negocios y no salen a nadie
que no esté en la lista. Se para si un proveedor rechaza uno, si la IP entra en
una lista de bloqueo o con `envio calentar parar`; con el envío en pausa,
espera. `añadir`, `quitar` y `estado` completan la orden.

## Órdenes

`sudo envio estado | dns | activar | pausar | prueba | limites | calentar | clave`

## Probar

`sudo bash deploy/envio/prueba.sh` monta un Ubuntu 24.04 limpio, un DNS, un
servidor de correo y una autoridad de certificados de laboratorio. Ningún correo
sale de esa red.
