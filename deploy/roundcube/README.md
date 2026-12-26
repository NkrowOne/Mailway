# Roundcube en Mailway

Nueve complementos propios (`mailway_theme`, `mailway_perfil`,
`mailway_sesion`, `mailway_cuentas`, `mailway_llave`, `mailway_multicuenta`, `mailway_acceso`,
`mailway_adjuntos`, `mailway_remitente` y `mailway_spam`), la
configuración (`mailway.php`), el diagnóstico que usa el instalador y el
exportador del traspaso a Bulwark (`traspaso/`).

## Apariencia (`mailway_theme`)

`mailway_theme` es una capa visual sobre Elastic 1.7, mediante la API de
complementos, que acerca el webmail a un cliente de correo actual y al aspecto
del panel (ver `DESIGN.md`). Los dos ficheros Compose de Mailway montan el
complemento en solo lectura y lo incluyen en `ROUNDCUBEMAIL_PLUGINS`.

Qué cambia:

- Menús separados, cada uno con un trabajo (`esqueleto.js`): el carril
  lleva solo las apps (Correo y Contactos), con la activa en una pastilla
  tenue y el cursor cian de Nubimio a su izquierda; una barra superior, «Redactar» (botón relleno y
  redondeado, del ancho de las carpetas), la búsqueda de la lista, ancha y
  con «Filtros», los ajustes rápidos (engranaje: «Ver todos los ajustes» y
  Modo oscuro) y la cuenta (avatar: foto o iniciales, nombre, dirección,
  «Acerca de» y «Cerrar sesión»). Los menús se abren con el ratón o el
  teclado y se cierran con Escape, con un clic fuera o al salir con el
  tabulador. No sale en las ventanas aparte. En el móvil, el mismo menú en un
  cajón blanco (carpetas, Contactos y, al final, Configuración, Modo oscuro,
  Acerca de y Cerrar sesión) y «Redactar» solo en el botón flotante.
- En pantallas anchas, con la lista de 560 px o más (se puede ensanchar con
  el separador hasta el 40 %), cada mensaje ocupa una sola línea: remitente,
  asunto y fecha.
- Carpetas y secciones de ajustes en pastillas sobre el fondo de papel;
  lista y lectura en paneles blancos de esquinas suaves.
- Iconos de línea (Lucide, los mismos del panel) en barras de botones de
  icono; las etiquetas siguen ahí para lectores de pantalla y en el `title`.
- Lista de mensajes con el no leído claro (punto de tinta, negrita y fecha en
  tinta), bandera y clip discretos y filas más cómodas en pantallas
  táctiles.
- Cabecera del mensaje, adjuntos en fichas, citas con una línea gris y texto
  plano en la letra normal; búsqueda en un campo redondeado.
- Redacción con las cabeceras en filas y los destinatarios en fichas;
  formularios, interruptores, menús, diálogos y avisos con los controles del
  panel; pantalla de acceso con las etiquetas encima de los campos.
- Avisos emergentes como los del panel: tarjeta con un círculo de estado
  (rojo en los errores, ámbar en las advertencias, verde en las
  confirmaciones, como el panel, y tinta en el resto) y el
  texto en el color normal; se cierran con un clic, como en Elastic. Abajo a
  la derecha en el escritorio; en el móvil y la tableta, arriba, donde no los
  tapa el teclado, y debajo de la barra superior, que sigue a mano. No sale
  «No se han encontrado mensajes en este buzón» (`avisos.js`): la lista vacía
  y el pie ya lo dicen. Una búsqueda sin resultados sí avisa.
- En el teléfono, el menú lateral (☰) lleva primero las carpetas, con los
  mensajes sin leer y la carpeta abierta marcada, como en las aplicaciones de
  correo del móvil (`menu.js`); Elastic las dejaba detrás del botón
  «Carpetas». Al pie del menú, «Ofrecido por nubimio_», que en el teléfono
  no se veía (está al pie de las carpetas).
- En la pantalla de acceso, los avisos van dentro de la tarjeta, justo encima
  de «Acceder», como una banda del color del estado: el error se lee junto a
  los campos y no tapa nada. No se cierran solos (`acceso.js`): siguen hasta
  que se vuelve a enviar el formulario o se pulsan. Al enviar, el giro va en
  el botón y no en un aviso «Cargando» que lo movería.
- Campos de texto con fondo propio y borde visible (también De,
  Destinatario y Asunto al redactar), para que se vean aunque estén vacíos;
  al enfocarlos pasan a blanco con borde de tinta.
- Modo oscuro propio y amable (la noche de Nubimio, no casi negro; botones
  principales en papel con texto de tinta; contraste AA) en lugar del gris azulado de
  Elastic. El editor HTML también se ve en oscuro (`editor.js`): Elastic lo
  deja en blanco. Es solo la vista al escribir; el mensaje sale sin colores
  añadidos.
- El panel vacío (sin mensaje abierto) muestra la tesela del panel en vez del
  logotipo de Roundcube, que asomaba aunque hubiera marca blanca.
- El icono de la pestaña es el de Nubimio (`favicon.ico`, `favicon.svg` y
  `apple-touch-icon.png`, los del kit de marca), salvo que el operador haya
  configurado el suyo (`skin_logo` con `[favicon]` o `favicon`).
- El correo web se instala como aplicación en el móvil y en el ordenador:
  `aplicacion.json` es su ficha (nombre «Correo», iconos de Nubimio, ventana
  propia) y se abre en la raíz del dominio. Donde el navegador lo permite
  (Chrome y Edge), los ajustes rápidos y el cajón del teléfono muestran
  «Instalar como aplicación» (`instalar.js`); en el iPhone se añade desde
  Compartir. Con iconos del operador no se declara. Dentro de Bulwark vale lo
  mismo: abre la última opción elegida.
- El logotipo es el avatar de Nubimio (`logo.svg`, la «n» con el cursor) en
  el menú, solo y sin recuadro; en el carril, encima de las apps. En el cajón del teléfono, a su lado, el
  nombre del titular (el de su identidad principal) y su dirección; sin
  nombre, solo la dirección. Si el operador puso su logotipo en `skin_logo`, se
  respeta tal cual (y el acceso queda en su versión sencilla).
- La pantalla de acceso es una portada en dos columnas: panel de marca en
  la noche de Nubimio (la palabra «nubimio_», el nombre del servicio si no es
  «Nubimio» y una bandeja de entrada dibujada, sin textos añadidos) y la tarjeta, con la etiqueta
  «Dirección de correo» y el botón «Acceder» (también la que sale al cerrar
  la sesión); hasta tableta, una sola columna: la marca arriba y la tarjeta
  sobre un cielo que baja de la noche al papel, sin corte (el único
  degradado de la marca, ver `DESIGN.md`, «Webmail»; con «más contraste» o
  colores forzados vuelve la franja lisa). Con la interfaz en español, sus
  avisos usan las mismas palabras y tratan de tú: «La dirección de correo o
  la contraseña no son correctas.», «Tu sesión ha caducado. Vuelve a
  acceder.», «Tu navegador no acepta cookies. Actívalas para acceder.» y «Se
  ha cerrado la sesión.». Lo mismo con los avisos generales que ve un
  titular (conexión, servidor, destinatarios, adjuntos que aún se suben…):
  «No se ha podido conectar con el servidor. Comprueba tu conexión.» en vez
  de «¡Error de conexión (fallo al intentar alcanzar el servidor)!»
  (`AVISOS_ES` en `mailway_theme.php`). Las erratas de su traducción, en `ERRATAS_ES`.
- El enlace de soporte, que `mailway.php` apunta a «Mi buzón», se llama
  «Mi buzón» en lugar de «Obtener soporte» (si el operador cambia
  `support_url`, conserva la etiqueta de Roundcube).

Ficheros:

- `mailway_theme.php`: incluye las hojas de estilo, marca `<html>` con la
  clase `mailway` (para que las reglas valgan igual en claro y en oscuro sin
  `!important`), ajusta `theme-color`, pone los iconos de la pestaña y apunta
  el panel vacío a `vacio.html`. Servido dentro del webmail de Bulwark de un
  cliente, añade el enlace «Usar Bulwark» (ver «Roundcube detrás de
  Bulwark»).
- `mailway.css`: el tema, con la paleta clara y la oscura en variables.
- `iconos.css`: los iconos de Lucide en línea (licencia ISC, aviso incluido)
  y los glifos de los avisos emergentes, los del panel.
- `menu.js`: en el teléfono, el menú lateral (☰) lleva primero las carpetas,
  copiadas de la barra lateral al abrirlo (mismo orden, subcarpetas
  desplegadas, sin leer y la carpeta abierta marcada), y después Contactos,
  Configuración y el resto; «Correo» se oculta allí. En la tableta y el
  escritorio la barra lateral ya está a la vista y no cambia nada.
- `avisos.js`: quita el aviso de la carpeta vacía, que repite lo que dice la
  lista; lo reconoce por el texto de la etiqueta `nomessagesfound`, que
  `mailway_theme.php` pasa al navegador.
- `editor.js`: el editor HTML sigue el modo oscuro (estilo de la vista, no
  del mensaje) y sale en español: Roundcube busca el idioma de TinyMCE como
  `es_ES` o `es` y la imagen solo trae `es_419`, casi todo sin traducir, así
  que con la interfaz en español carga `tinymce/es.js`. En el menú de
  formatos (el desplegable «Párrafo» del móvil), cada opción conserva su
  letra y su color, sin el fondo del área de escritura.
- `tinymce/es.js`: los textos del editor en español (barra, diálogos y
  avisos), de `langs5/es.js` del paquete npm `tinymce-i18n` 26.12.15, con la
  licencia de TinyMCE 5 (LGPL 2.1). Mailway lo pasó a «tú», corrigió los
  avisos de `mailto:` y `http://`, tradujo «Rich Text Area» y «Blockquote»
  y ajustó el menú de formatos («Títulos», «Formato», «Bloques»,
  «Alineación»); al actualizarlo, hay que conservar esos cambios.
- `vacio.html`: el panel vacío, sin texto, válido para cualquier idioma.
- `guia.js` y `guia.css`: la guía del correo, un recorrido sobre la bandeja
  que se muestra una vez a cada buzón (solo se cargan cuando toca).
- `nubimio.svg`: el logotipo de Nubimio (el mismo vector que la bienvenida de
  Bulwark), en línea para que siga el color del texto.

**Ofrecido por Nubimio.** Bajo el formulario de acceso, al pie de la columna
de carpetas, al pie del menú lateral del teléfono, en la presentación de la
guía y en «Acerca de», un enlace
discreto «Ofrecido por nubimio_» a https://www.nubimio.com (otra pestaña,
`rel="noopener noreferrer"`). Sale también con marca blanca: es quien da el
servicio, no la marca del cliente. No sale en el webmail general (el nombre
de `MAILWAY_WEBMAIL_HOST`, que los Compose toman de `WEBMAIL_HOSTNAME`): ese
ya es el de Nubimio (`mailway_webmail_general` en `mailway.php`). Dentro de
Bulwark sale siempre.

**Guía del correo.** La primera vez que un buzón abre la bandeja, una
presentación centrada («Aprende a usar tu correo») y cinco pasos sobre la
interfaz real: redactar, buscar, ordenar (arrastrar a una carpeta), correo no
deseado y Configuración. Funciona en escritorio, tableta y teléfono, en claro
y en oscuro, con teclado (Esc la cierra, las flechas cambian de paso, el foco
no sale del globo y los atajos de Roundcube no se disparan) y respeta
«reducir movimiento». Al omitirla o terminarla se guarda `mailway_guia = 1`
en las preferencias del buzón con la acción `plugin.mailway_guia` (solo POST,
con sesión y con el token en la cabecera `X-Roundcube-Request`) y no vuelve a
salir. «Ver la guía», en Configuración > Preferencias > Interfaz de usuario y
en «Acerca de», la repite (`?_task=mail&_mwguia=1`) sin guardar nada. Nunca se
carga en marcos, en la ventana aparte, al redactar ni fuera de la bandeja.
Sale igual en el webmail general y dentro de Bulwark. Prueba:
`pruebas/mailway_theme.php`:

```sh
docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_theme.php
```

El tema es Elastic, el que trae la imagen de Roundcube (no hay que mantener
una copia). `mailway.php` lo fija para todos (`skin` en `dont_override`):
nadie se queda con un tema que ya no se instala y el selector de temas no
aparece en los ajustes.

No modifica la autenticación, el contenido de los mensajes, los atajos ni la
estructura adaptable de Elastic (escritorio, tableta y móvil), no carga nada
de fuera (letra del sistema e iconos en línea) y no sustituye el logotipo de
marca blanca configurado.

## Nombre y foto del buzón (`mailway_perfil`)

Complemento funcional, aparte de la capa visual. El titular pone su nombre
visible y su foto en el panel (enlace de configuración o «Mi buzón») y el
webmail los usa:

- **Alta en Roundcube** (`user_create`): la identidad del remitente se crea
  con el nombre del panel. Sin el complemento, Roundcube la crearía sin
  nombre y los correos saldrían solo con la dirección.
- **Cada acceso** (`login_after`): el nombre de la identidad de la dirección
  del buzón se pone al día con el del panel solo si está vacío o sigue siendo
  el último que puso el complemento (lo guarda en la preferencia
  `mailway_nombre`). Así un cambio en «Mi buzón» llega en el siguiente acceso
  y uno hecho en los ajustes de Roundcube se respeta. Las identidades de otras
  direcciones no se tocan.
- **Avatares** (`contact_photo`): si las libretas no tienen foto de un
  remitente, se pide al panel, que solo la da si es un buzón del mismo cliente
  (nunca la de otro cliente). Las respuestas, también las negativas, se
  guardan cinco minutos en la caché de Roundcube por usuario.
- **Foto propia**: si el titular tiene foto, `mailway_theme` la muestra junto
  a su dirección, encima de las carpetas.

Consulta `POST /api/webmail/profile` y `POST /api/webmail/photo` del panel por
la red interna, con el mismo token que el cambio de contraseña
(`MAILWAY_WEBMAIL_TOKEN` y `MAILWAY_PANEL_INTERNAL_URL`); sin ellos,
`mailway.php` retira el complemento. Los tiempos de espera son cortos (1 s de
conexión, 2 s en total) y cualquier fallo del panel solo se anota en el
registro de errores de Roundcube: nunca impide entrar ni leer un mensaje. Los
navegadores guardan un día los avatares de los remitentes (lo decide
Roundcube), así que una foto nueva puede tardar en verse en un equipo que ya
mostró la anterior; la propia se renueva en cada acceso.

## Contraseña cambiada con la sesión abierta (`mailway_sesion`)

Roundcube guarda la contraseña en la sesión y vuelve a entrar en IMAP en cada
petición. Si la contraseña del buzón cambia por fuera (el titular la
restablece, la administración reinicia la configuración…), cada refresco
fallaba con errores de conexión confusos. Con este complemento, cuando IMAP
rechaza las credenciales de una sesión ya iniciada (respuesta `NO` sin código
o con `AUTHENTICATIONFAILED`, `AUTHORIZATIONFAILED` o `EXPIRED`), se cierra la
sesión y se vuelve a la pantalla de acceso con el aviso «Tu contraseña ya no es
válida, posiblemente porque ha cambiado, y la sesión se ha cerrado. Vuelve a acceder.»,
también desde las peticiones AJAX y los marcos (refresco de la bandeja, vista
previa), por el mismo camino que una sesión caducada; en la redacción,
Roundcube guarda antes el borrador en el navegador. Un fallo de red, de TLS o
temporal del servidor (IMAP caído, `UNAVAILABLE`) no cierra la sesión, y el
acceso normal fallido sigue igual. No depende del panel. En una sesión iniciada con
llave de acceso, el aviso de la pantalla de acceso lo pone `mailway_llave`
(ver más abajo).

### «Recordarme durante 7 días»

El mismo complemento pone en la pantalla de acceso, entre la contraseña y
«Acceder», la casilla «Recordarme durante 7 días», **sin marcar** (un equipo
compartido no debe quedarse con el correo abierto).

- **Sin marcarla**, nada cambia: la sesión se cierra tras 30 minutos sin
  actividad (`session_lifetime` de `mailway.php`) y sus cookies mueren al
  cerrar el navegador.
- **Marcada**, la sesión dura **7 días desde el acceso** (no 7 días sin
  usarla: una vez por semana se vuelve a escribir la contraseña), también con
  el navegador cerrado. Pasado el plazo, se cierra y la pantalla de acceso
  dice «Tu sesión ha caducado. Vuelve a acceder.», también desde las
  peticiones AJAX y los marcos. Salir la cierra, y una contraseña cambiada o
  un buzón suspendido la cierran en la siguiente petición, como sin la
  casilla.
- **Cómo**, sin tocar Roundcube: `rcube_session` usa una sola duración para
  la caducidad de la fila de la sesión en la base y para las franjas de la
  cookie de autenticación (`roundcube_sessauth`, que vale en la franja actual
  y las dos anteriores, de media duración cada una). En cada petición de una
  sesión recordada, antes de que `index.php` compruebe esa cookie (gancho
  `startup`), se le da la duración de 7 días; al acceder (`login_after`), se
  le da y se vuelve a enviar la cookie con la franja de esa duración. Las
  dos cookies (`roundcube_sessid` y `roundcube_sessauth`) se envían con la
  fecha de caducidad de la sesión y con los mismos atributos que las de
  Roundcube (ruta, dominio, `SameSite`, `Secure`, `HttpOnly`), y se vuelven a
  enviar en cada petición (gancho `ready`): Roundcube renueva la de
  autenticación al cambiar de franja y la manda sin fecha. Un acceso nuevo
  encima de una sesión recordada nace con la duración normal salvo que se
  vuelva a marcar la casilla.
- **Con llave de acceso** el botón es un enlace, no el formulario:
  `mailway_llave.js` le añade `_mwrecordar=1` mientras la casilla está
  marcada, `mailway_llave` lo guarda con el estado del viaje y, a la vuelta,
  pide al panel la contraseña temporal de 7 días (`recordar: true` en el
  canje) y abre la sesión recordada hasta un minuto antes de que caduque.
- **Bulwark** tiene su propio «Recordarme», también de 7 días como máximo (ver
  `deploy/bulwark/README.md`).

La prueba `pruebas/mailway_sesion.php` (imagen real de Roundcube, IMAP falso
y panel simulado) cubre la casilla, las dos duraciones (fila de la base y
cookies), el navegador cerrado, la cookie de autenticación renovada al
cambiar de franja, el cierre a los 7 días (página y AJAX), salir, un acceso
nuevo sin marcar encima de uno recordado, la contraseña cambiada y la
entrada con llave con y sin la casilla:

```bash
docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_sesion.php
```

## Adjuntar archivos e imágenes (`mailway_adjuntos`)

Complemento funcional de la redacción con Elastic, aparte de la capa visual.
Usa la subida de Roundcube (la acción `upload` y su lista de adjuntos) y el
manejador de subidas de TinyMCE, así que los borradores, el envío y las
imágenes en el texto (convertidas en `cid:` al guardar o enviar) siguen el
camino de siempre.

- **Botón «Adjuntar»** en la barra de la redacción, también en el móvil: un
  clic abre el selector de archivos, con varios a la vez.
- **Arrastrar**: al pasar archivos por la ventana aparece «Suelta los
  archivos aquí», con el límite por archivo. Con el editor HTML hay una
  segunda zona, «Insertar en el texto», para las imágenes PNG, JPEG, GIF o
  WebP; el resto se adjunta.
- **Pegar**: una imagen pegada en el editor HTML va al texto (y aparece como
  ficha «En el texto»); en texto sin formato, y cualquier otro archivo, se
  adjunta. Las imágenes pegadas se llaman «imagen-1.png», «imagen-2.png»…
- **«Insertar imagen»** en la barra del editor: «Desde tu ordenador» abre el
  selector sin pasar por el diálogo de la dirección; «Desde una dirección
  web» abre el de Roundcube. Las imágenes del texto no pasan de 640 px de
  ancho.
- **Fichas** encima del texto, en la región «Adjuntos»: miniatura, nombre,
  tamaño, progreso de la subida, «Cancelar» y «Eliminar». Eliminar la ficha de
  una imagen del texto la quita también del texto. Mientras algo se sube, el
  mensaje no se puede enviar.
- **Errores en la propia ficha**, con «Reintentar» y «Eliminar»: «El archivo
  supera el límite de 25 MB.», «Los adjuntos de un mensaje no pueden superar
  25 MB en total.», «No se ha podido subir el archivo. Comprueba la
  conexión.», archivo vacío y carpeta.

Los avisos se leen con lector de pantalla y todo funciona con el teclado
(las fichas van entre el asunto y el texto). El límite por archivo es el
menor entre la subida de PHP (`ROUNDCUBEMAIL_UPLOAD_MAX_FILESIZE`, 25 MB) y
`max_message_size` de `mailway.php` dividido entre 1,33 (la codificación de
los adjuntos): con 34 MB, 25 MB, como Gmail. El total de un mensaje sigue la
misma regla. No depende del panel y no se carga fuera de la redacción.
Prueba: `pruebas/mailway_adjuntos.php`:

```sh
docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_adjuntos.php
```

## Solo con la dirección del buzón (`mailway_remitente`)

Los buzones de todos los clientes comparten el motor. Sin esto, un titular
podía crear en «Identidades» una con la dirección de otra persona (de su
empresa o de otro cliente) y enviar con ella. El motor lo rechaza
(`docs/SEGURIDAD.md`, sección 7); este complemento lo adelanta y lo explica:

- **Identidades**: la dirección no se cambia (`identities_level` 1 en
  `mailway.php`; cualquier otro valor pasa a 1, 3 o 4). Las nuevas nacen con
  la dirección vigente del buzón; el nombre, la firma, «Responder a» y «Cco»
  se siguen cambiando. Al acceder, las que tenían una dirección ajena pasan a
  la del buzón con su nombre y su firma; no se borra ninguna.
- **Envío**: From con una sola dirección, igual a la del sobre y del buzón
  (su dirección vigente o su usuario del motor); Sender, si lo hay, la misma.
  Si no, no sale y se explica; el rechazo del motor se explica igual.
- **«Redirigir»** conserva el From original: se quita del menú de Reenviar y
  no se envía.
- Los acuses de recibo salen con la dirección del buzón en el sobre
  (`mdn_use_from`).

Las direcciones salen de `POST /api/webmail/cuenta`; al acceder se usa la
respuesta que ya recibió `mailway_cuentas` (una sola consulta). Si el panel
no responde, no se toca ninguna identidad, el envío solo exige que From sea
el sobre y se vuelve a preguntar a los cinco minutos. Va detrás de
`mailway_cuentas`. Prueba: `pruebas/mailway_remitente.php` (con la carpeta
`deploy` entera, como `mailway_acceso`).

## Carpeta Spam (`mailway_spam`)

La carpeta del motor («Junk Mail») se llama «Spam» y los botones, «Marcar
como spam» y «No es spam» (en español). Mover un mensaje a Spam o sacarlo
enseña al filtro: una muestra por mensaje (las marcas de markasjunk se
quedan en las de serie; con `$Junk` y `$NotJunk` cada botón dejaría dos o
tres). Al abrir un mensaje de Spam o marcado por el filtro
(`X-Spam-Status: Yes`), un aviso: «Este mensaje está en Spam. No abras
enlaces ni adjuntos si no conoces al remitente.», con la dirección completa
del remitente. En esos mensajes las imágenes remotas no se cargan nunca, ni
con «Permitir», `_safe=1` o la preferencia de cargarlas. En la lista de
Spam, «Los mensajes de Spam se eliminan a los 30 días.»
(`mailway_spam_dias`; el borrado lo hace el motor) y «Vaciar Spam», con
confirmación. Va delante de `markasjunk` (pinta sus botones al iniciarse).
Prueba: `pruebas/mailway_spam.php`.

## Configuración y diagnóstico

`mailway.php` es la configuración de Mailway para Roundcube (servidores,
complemento de contraseña y de perfil, ManageSieve, marca, formato de fecha y
letra del editor); el compose lo monta en `/var/roundcube/config/`.

- **IP real detrás del proxy de Cloudflare**: cuando quien conecta con
  Traefik es una IP de Cloudflare (sus rangos IPv4 e IPv6, fijados en
  `mailway.php`), Roundcube toma la del visitante de `CF-Connecting-IP` para
  la sesión y los registros. Si no, la cabecera se ignora: cualquiera puede
  enviarla conectando directamente con el servidor.

`diagnostico/comprobar.php` es el diagnóstico de línea de órdenes que usan
`deploy/instalar.sh --comprobar` y `--probar-acceso`: abre IMAP y SMTP con la
configuración efectiva de Roundcube, verifica el certificado público del
motor y, con `--probar-acceso`, inicia sesión una sola vez con la biblioteca
IMAP de Roundcube. Los compose montan esa carpeta en `/opt/mailway`, fuera de
la raíz web y de `/var/roundcube/config/` (cuyos `.php` se cargarían como
configuración).

## Cabeceras: `cabeceras.conf`

Apache, que sirve tanto el webmail general como los de marca con Roundcube,
pone `Strict-Transport-Security` de un año (solo si la petición llegó a Traefik
por HTTPS y sin `includeSubDomains`) y retira `X-Powered-By`. No se hace con
etiquetas de Traefik porque las rutas de los webmails de marca salen de
`/api/traefik/config`, donde Skyway solo admite redirecciones. Dentro del
webmail de Bulwark (`/roundcube/`) la pone su pasarela y Apache no la repite.
El fichero activa `mod_headers`, que la imagen trae apagado; con él vale también
el `X-Robots-Tag: noindex, nofollow` del `.htaccess` de Roundcube.

Los compose lo montan en `/etc/apache2/conf-enabled/`. `deploy/prueba-stack.py`
comprueba las respuestas con la imagen real.

## Aplicar los cambios

Después de actualizar el repositorio, aplica los cambios con el instalador
(`sudo bash deploy/instalar.sh --actualizar`) o recrea solo el webmail con el
mismo Compose y el mismo fichero de entorno de siempre:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml up -d --force-recreate mailway-webmail
```

En la instalación autónoma, usa `deploy/docker-compose.standalone.yml`.
Comprueba el acceso, las carpetas, la selección y lectura de mensajes, la
redacción, los adjuntos, los contactos, los ajustes, el teclado, el móvil y el
modo oscuro antes de ofrecerlo a los clientes: la compilación de la web no
valida esta capa PHP/CSS y la prueba requiere una instancia de Roundcube.

Para volver al aspecto original, retira `mailway_theme` de la variable de
complementos y recrea solo el servicio; para dejar de usar el nombre y la
foto del panel, retira `mailway_perfil` (las identidades conservan el nombre
que ya tuvieran); `mailway_sesion`, `mailway_cuentas`, `mailway_llave`,
`mailway_multicuenta`, `mailway_acceso`, `mailway_adjuntos`, `mailway_remitente` y `mailway_spam` se
retiran igual (sin `mailway_remitente`, el motor sigue rechazando un
remitente ajeno, pero Roundcube deja crear identidades ajenas y muestra el
error genérico del SMTP; sin `mailway_acceso`, cualquier buzón vuelve
a poder acceder por el webmail de marca de otro cliente). No hay cambios de
esquema ni de datos.

## Cambio de dominio: `mailway_cuentas`

Cuando un cliente pasa de `@dominio.es` a `@dominio2.es`, el servidor de
correo sigue conociendo cada buzón por su usuario anterior (`ana@dominio.es`)
hasta que su titular pulsa «Actualizar mis dispositivos». El complemento
`mailway_cuentas` hace que el webmail funcione igual mientras tanto:

- **Al acceder** (gancho `authenticate`) pregunta al panel qué usuario
  corresponde a lo que se ha tecleado —la dirección vieja, la nueva o el
  usuario— con `POST <MAILWAY_PANEL_INTERNAL_URL>/api/webmail/cuenta` y la
  cabecera `X-Mailway-Token`, el mismo canal que el complemento de contraseña,
  y accede con ese usuario. Ahí no toca la base de Roundcube: ese gancho se
  ejecuta con cualquier intento, también con una contraseña errónea.
- **Con la contraseña ya comprobada** (gancho `login_after`, que Roundcube
  solo ejecuta cuando el servidor de correo la ha aceptado), si el buzón
  cambió de usuario, traslada al vigente la fila de `users` del anterior: los
  contactos, las identidades, las respuestas y las preferencias van con ella
  porque el `user_id` no cambia. Para entonces Roundcube ya ha creado una
  fila vacía para el usuario vigente, así que el complemento la aparta y pasa
  la sesión a la fila trasladada: el titular ve sus datos desde ese mismo
  acceso.
- **Nunca borra nada.** La fila que ya había con el usuario vigente (la que
  Roundcube acaba de crear, o la de alguien que accedió con él antes) se
  aparta renombrándola a `<usuario>#apartado-<user_id>`: conserva sus datos
  y, si hiciera falta, se recuperan a mano desde esa fila.
- **Después**, en el mismo gancho, pasa a la dirección vigente la identidad
  que aún tenía la anterior, conservando el nombre, la firma y las
  respuestas.

Con una contraseña errónea el complemento no toca la base de Roundcube: no
se traslada ni se aparta ninguna fila, se teclee la dirección que se teclee.
Si el traslado falla, el acceso sigue adelante con la fila que Roundcube
tenía, el error queda en el registro y el siguiente acceso lo vuelve a
intentar.

No necesita configuración propia: lee `MAILWAY_PANEL_INTERNAL_URL` y
`MAILWAY_WEBMAIL_TOKEN`, que los compose ya pasan al webmail. Sin alguna de
las dos no hace nada. Si el panel no responde (espera 2 segundos como
máximo), contesta algo inesperado o no conoce la dirección, se entra como
siempre; los fallos que no son un simple «no existe» quedan en el registro de
errores de Roundcube con el prefijo `mailway_cuentas:`.

Tras «Actualizar mis dispositivos», una sesión del webmail que ya estaba
abierta pide volver a entrar; al hacerlo, el complemento traslada la fila.

La prueba `pruebas/mailway_cuentas.php` usa la biblioteca y el esquema SQLite
de la imagen real de Roundcube, con el panel simulado dentro del mismo
contenedor y sin red. Además de los ganchos por separado, accede por el
`index.php` de la imagen con la configuración `mailway.php` y un IMAP falso,
como lo haría un navegador, y comprueba que una contraseña errónea deja la
tabla `users` idéntica y que la sesión que guarda Roundcube es la de la fila
trasladada:

```sh
docker run --rm -v "$PWD/deploy/roundcube:/opt/mailway-rc:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-rc/pruebas/mailway_cuentas.php
```

`deploy/prueba-cambio-dominio.py` repite lo mismo de punta a punta, con un
Roundcube y un Stalwart 0.15 de verdad: el webmail se levanta con la imagen,
el entorno y los montajes de `docker-compose.mail.yml`, frente a un panel
simulado, y se accede por HTTP antes y después de «Actualizar mis
dispositivos», con la contraseña errónea y con la correcta.

Para desactivarlo, retira `mailway_cuentas` de `ROUNDCUBEMAIL_PLUGINS` y
recrea solo el webmail. No cambia el esquema de Roundcube.

## Acceso con llave de acceso: `mailway_llave`

El titular puede acceder al webmail con una llave de acceso (passkey) en
lugar de su contraseña. Roundcube no comprueba la llave: lo hace «Mi buzón»
del panel, que es quien conoce las llaves del titular.

- **Botón en el acceso** (gancho `loginform_content`): «Usar llave de
  acceso», debajo de «Acceder», como botón secundario (las clases que
  Elastic da al botón de OAuth, con el icono de la llave de `mailway_theme`).
  Solo aparece si el panel dice que el nombre por el que se ha llegado es un
  webmail Roundcube de la instancia (`GET
  <MAILWAY_PANEL_INTERNAL_URL>/api/webmail/llave/portal?host=<nombre>`). La
  respuesta, también la negativa, se recuerda cinco minutos para todos los
  visitantes en la caché compartida de Roundcube (un minuto si el panel
  falla); sin respuesta no hay botón y el acceso es el de siempre.
- **Ida al panel** (acción `plugin.mailway_llave_ir`, la del botón): genera
  un estado aleatorio, lo guarda en la sesión previa al acceso junto con la
  zona horaria del navegador (`mailway_llave.js` la añade al enlace) y lleva
  a `<portal>/mi-buzon/correo-web?destino=<nombre>&estado=<estado>`, donde el
  titular usa su llave.
- **Vuelta** (acción `plugin.mailway_llave`, con `_codigo` y `_estado`): el
  estado tiene que coincidir con el guardado, que vale una sola vez y 15
  minutos. Solo entonces se canjea el código (`POST /api/webmail/llave`) por
  el usuario del motor y una contraseña de aplicación temporal (12 horas como
  mucho; 7 días con «Recordarme», ver `mailway_sesion`) y se entra por el
  camino normal de Roundcube, como con OAuth: purga
  de la sesión previa, `authenticate`, `rcmail::login` contra el mismo IMAP
  que el formulario, id de sesión nuevo, cookie de autenticación, registro del
  acceso, `login_after` y redirección al correo, con la zona horaria del
  navegador. `mailway_cuentas`, `mailway_perfil` y `mailway_sesion` funcionan
  igual que con contraseña. Con una sesión ya iniciada, el enlace lleva al
  correo sin canjear nada.
- **Salida** (gancho `session_destroy`: salir, caducidad, `mailway_sesion` o
  un acceso nuevo encima): pide al panel que retire la contraseña temporal
  (`POST /api/webmail/llave/salir`) con un plazo corto (3 s); si el panel no
  contesta, caduca sola. Una sesión que Roundcube olvida por inactividad (30
  minutos) no pasa por aquí: su contraseña temporal dura hasta que caduca.
- **Caducidad**: un minuto antes de que caduque la contraseña temporal, la
  sesión se cierra y la pantalla de acceso dice «La sesión que iniciaste con
  tu llave de acceso ha caducado. Vuelve a acceder.», también desde las
  peticiones AJAX y los marcos. Si el panel la retira antes (se borra la
  llave, se cambia la contraseña del buzón o se abren demasiadas sesiones), el
  IMAP la rechaza y `mailway_sesion` cierra la sesión; una cookie breve
  (`mailway_llave_fin`) permite a `mailway_llave` cambiar el aviso de
  contraseña cambiada por «La sesión que iniciaste con tu llave de acceso ya
  no es válida y se ha cerrado. Vuelve a acceder.». En una petición AJAX el
  aviso de `mailway_sesion` se ve un instante antes de ir al acceso.
- **Fallos**: un código caducado, gastado o con un estado que no coincide
  vuelve al acceso con «El enlace para acceder con tu llave de acceso ha
  caducado o ya se ha usado. Vuelve a intentarlo.»; si el panel falla o el IMAP
  no acepta la contraseña temporal (que entonces se retira), con «No se ha
  podido acceder con tu llave de acceso…».

### Añadir una llave desde el correo

El titular que entra con su contraseña puede añadir una llave sin ir antes a
«Mi buzón»: el webmail le pide al panel un enlace de un solo uso y lo lleva
allí ya identificado.

- **Aviso en la bandeja** (gancho `ready`): una tarjeta «Accede sin
  contraseña» que entra deslizando desde arriba a la derecha (a lo ancho en
  el móvil), con «Añadir llave de acceso» y «Ahora no». Solo en la página
  completa de la bandeja (nunca en un marco ni en la ventana aparte) y solo
  si el panel lo ofrece (`POST /api/webmail/llave/estado` con `{host,
  user}`: `ofrecer`, `tieneLlave` y `portal`), la sesión no se abrió con una
  llave, el titular no la ha pospuesto y no está en pantalla la guía del
  correo de `mailway_theme`: si la guía sale, el aviso espera a la carga
  siguiente (el servidor repite su condición, la preferencia `mailway_guia` o
  `_mwguia=1`, y el navegador lo comprueba otra vez). En el móvil espera
  también a que se vayan los avisos emergentes, que el tema pone arriba, en
  su mismo sitio. Es un diálogo no modal con nombre y descripción; recibe el
  foco solo si nadie lo tenía, y Escape equivale a «Ahora no». Sigue al tema
  (variables `--mw-*`, modo oscuro, móvil, menos movimiento y alto
  contraste) y queda por debajo de los diálogos, menús y avisos emergentes
  de Roundcube.
- **«Añadir llave de acceso»** (acción `plugin.mailway_llave_alta`): manda la
  contraseña de la sesión (`get_user_password()`) al panel (`POST
  /api/webmail/llave/alta` con `{host, user, password}`) y lleva la pestaña
  entera al enlace que devuelve, tras comprobar que es https, del mismo
  nombre y puerto que el portal, de `/mi-buzon/` y con `#codigo=…`. Si el
  panel no lo da, un aviso lo explica y se sigue en el correo: contraseña de
  aplicación (403 `app_password`: además, en esa sesión ya no se ofrece y
  Preferencias lleva a «Mi buzón»), contraseña no válida (403), demasiados
  intentos (429), máximo de llaves o contraseña que no se puede comprobar
  ahora (409 y 503), llaves no disponibles para ese buzón (404) y cualquier
  otro fallo. Una sesión abierta con llave no manda nunca su contraseña
  temporal: se le dice que hace falta la principal.
- **«Ahora no»** (acción `plugin.mailway_llave_ahora_no`): guarda la fecha en
  la preferencia `mailway_llave_pospuesto` y el aviso no vuelve en 30 días.
- **Vuelta** (`?_task=mail&_mwllave_alta=1`): olvida el estado guardado,
  deja de ofrecer en esa sesión y muestra «Se ha añadido la llave de
  acceso.», salvo que el panel diga que el buzón sigue sin llave (un enlace
  preparado no da una confirmación falsa). El parámetro se quita de la barra
  de direcciones.
- **Configuración > Preferencias > Llaves de acceso** (ganchos
  `preferences_sections_list` y `preferences_list`): «Accede a tu correo con
  la huella, la cara o el PIN de tu dispositivo, sin escribir la
  contraseña.» y «Añadir llave de acceso», o «Ya tienes una llave de acceso
  para este correo.» y «Añadir otra llave». En una sesión abierta con llave
  (o con contraseña de aplicación) explica que hace falta la contraseña
  principal y enlaza con «Mi buzón». Solo aparece si el panel da un portal
  para el buzón; sin él Roundcube quita la sección. No tiene nada que
  guardar, así que se retira el botón «Guardar».

Las dos acciones solo responden a un POST por AJAX con el token de la
sesión en la cabecera `X-Roundcube-Request` (403 en otro caso): Roundcube
no comprueba el token en un POST vacío, así que lo comprueba el complemento.
La respuesta de `/estado` se guarda en la sesión cinco minutos (un minuto si
el panel falla); si el panel no contesta, no hay aviso ni sección y el correo
sigue igual.

**Por qué el estado**: sin él, cualquiera podría usar su propia llave para
conseguir un código y mandar el enlace a otra persona, que entraría sin darse
cuenta en el buzón de quien se lo mandó («login CSRF»). El estado lo genera
el webmail en la sesión de cada navegador, así que un enlace preparado en
otro navegador no sirve: se vuelve al acceso sin canjear el código. Las dos
acciones son GET sin el token de petición de Roundcube porque llegan del
panel por una redirección; las protegen el estado y que el código es de un
solo uso y de dos minutos.

**Orden**: `mailway_llave` va antes que `mailway_cuentas` y `mailway_sesion`
en `ROUNDCUBEMAIL_PLUGINS` (los compose ya lo hacen y la prueba lo
comprueba). Su `authenticate` tiene que poner el usuario del motor antes de
que `mailway_cuentas` lo traduzca, y su aviso tiene que ir antes que el de
`mailway_sesion`.

No necesita configuración propia: lee `MAILWAY_PANEL_INTERNAL_URL` y
`MAILWAY_WEBMAIL_TOKEN`; sin alguna de las dos no hace nada (ni botón, ni
aviso, ni sección en Preferencias). Los
fallos del panel quedan en el registro de errores de Roundcube con el prefijo
`mailway_llave:`, sin códigos ni contraseñas. El código de un solo uso sí
aparece en el registro de accesos del servidor web, porque va en la URL de
vuelta; para entonces ya está gastado o caduca a los dos minutos.

La prueba `pruebas/mailway_llave.php` entra como un navegador por el
`index.php` de la imagen real (configuración `mailway.php`, los complementos
`mailway_*` en el orden de los compose, IMAP falso y el panel simulado dentro
del mismo contenedor, sin red): el botón, el viaje con estado (también el
enlace abierto en otro navegador), la entrada con `mailway_cuentas`
traduciendo el usuario, la sesión regenerada y la zona horaria, salir, la
caducidad (también por AJAX), el cierre por `mailway_sesion` con su aviso y
los fallos del panel. También el alta desde el correo: cuándo sale el aviso
(bandeja, marcos, guía, sesión con llave, «Ahora no» y sus 30 días), las
acciones sin token o por GET, el enlace del panel y los que se rechazan, cada
error con su aviso, la vuelta con y sin llave, la caché del estado y la
sección de Preferencias en sus tres formas. Lee los compose, así que necesita
la carpeta `deploy` entera:

```sh
docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_llave.php
```

Para desactivarlo, retira `mailway_llave` de `ROUNDCUBEMAIL_PLUGINS` y recrea
solo el webmail. No cambia el esquema de Roundcube (usa su tabla
`cache_shared`).

## Varias cuentas en el mismo navegador: `mailway_multicuenta`

El titular añade otros buzones desde el menú de su cuenta (en el móvil, desde
el menú lateral) y cambia de uno a otro sin cerrar la sesión: cinco como mucho,
con el abierto. Las piezas de la pantalla las pinta `mailway_theme`
(`otras_cuentas()`); la lógica está en este complemento.

- **Dónde se guardan**: en la sesión del servidor, con la contraseña cifrada
  como la del buzón abierto. Nada en las tablas de usuarios ni en el panel.
- **Añadir y cambiar** son un acceso completo de Roundcube: `POST` a
  `?_task=login` con el token de la sesión (el mismo límite por IP en la
  pasarela), los ganchos de siempre (`mailway_acceso` comprueba el cliente) y
  sesión y token nuevos: una pestaña abierta con el buzón anterior no puede
  escribir en el siguiente.
- **Si el otro no se abre** (contraseña incorrecta, de otro cliente o el motor
  no responde), se vuelve al de antes con el motivo. Una cuenta guardada cuya
  contraseña ha cambiado sale de la lista.
- **Cerrar sesión** las cierra todas y retira las contraseñas temporales de
  llave de cada una. Un acceso nuevo empieza con la lista vacía.
- **Con «Recordarme»**, cambiar de cuenta conserva el plazo; no lo alarga.
- Los contactos, las firmas y las preferencias siguen siendo de cada buzón.

**Orden** en `ROUNDCUBEMAIL_PLUGINS`: entre `mailway_llave` y `mailway_acceso`.
La prueba es la de `mailway_acceso` (`pruebas/mailway_acceso.php`).

## Cada webmail de marca, solo para su cliente: `mailway_acceso`

El mismo Roundcube atiende la dirección general del webmail de la instancia y
los webmail de marca de los clientes (`webmail.<dominio>` y los demás nombres
propios de tipo «webmail» del cliente). Los clientes son empresas distintas:
el webmail de marca de una solo acepta los buzones de esa misma empresa. La
dirección general sigue abierta a todos; con Bulwark activo, su acceso es la
pantalla única de la pasarela (`deploy/bulwark/README.md`, «Acceso único»), y
aquí la pantalla de acceso de Roundcube lleva a ella. Quién puede acceder por cada nombre
lo decide el panel, que conoce los nombres y los buzones de cada cliente:

```
POST <MAILWAY_PANEL_INTERNAL_URL>/api/webmail/acceso
X-Mailway-Token: <MAILWAY_WEBMAIL_TOKEN>
{"host": "webmail.cliente.es", "user": "<usuario del motor de la sesión>", "webmail": "roundcube"}
→ 200 {"permitido": true | false}
```

`webmail` dice al panel que pregunta Roundcube (la pasarela de Bulwark usa la
misma ruta sin él). Si el buzón es de un cliente que ya usa Bulwark, el
panel anota que usa Roundcube para copiar después a Bulwark lo que cambie aquí
(ver «Traspaso a Bulwark»). No cambia la respuesta.

- **Al acceder** (gancho `login_after`), con la contraseña o con la llave de
  acceso ya aceptadas, pregunta por el nombre por el que se ha llegado y el
  usuario de la sesión. Si el panel responde `"permitido": false`, la sesión
  se cierra y la pantalla de acceso dice «Esta dirección no puede acceder a
  este correo web. Accede a tu correo desde el de tu empresa.».
- **Sesiones ya abiertas** (las de antes de desplegar el complemento, o una
  abierta por otro nombre si se comparte la cookie entre nombres): se
  comprueban una vez, en la primera petición (gancho `ready`, con la sesión
  ya validada por Roundcube). Si no está permitida, el mismo cierre con el
  mismo aviso, también desde las peticiones AJAX y los marcos (refresco de la
  bandeja, vista previa), por el camino de una sesión caducada.
- **Una vez por sesión**: el nombre comprobado queda en la sesión
  (`mailway_acceso`), también si el panel no contestó, y no se vuelve a
  preguntar mientras no cambie el nombre. Así no se añade ninguna espera a
  cada petición.

**Por qué después de la contraseña y no antes** (en `authenticate`): quien no
la conoce recibe el «Error de inicio de sesión» de siempre sin que se
pregunte al panel, así que ni el mensaje ni el tiempo de respuesta le dicen
qué direcciones son buzones de otro cliente. `rcmail::login` ya se ha
ejecutado al llegar aquí: el primer acceso de un buzón a este Roundcube crea
su fila de `users`, como cualquier acceso con la contraseña correcta.

**El nombre**: el de la cabecera `Host`, como en `mailway_llave` (Traefik pasa
el original), en minúsculas y sin puerto, y además sin el punto final de un
nombre completo y sin un puerto vacío: Traefik lleva al router de
`webmail.cliente.es` también `webmail.cliente.es.`, `webmail.cliente.es:` y
`webmail.cliente.es.:443`, y sin normalizarlos no se comprobaría nada. No usa
`rcube_utils::server_name()`, que con `trusted_host_patterns` devolvería
«localhost» para un nombre fuera de la lista. Sin un nombre válido no se
comprueba nada: Traefik solo lleva a Roundcube los nombres de sus reglas.

**Orden**: justo detrás de `mailway_llave` y `mailway_multicuenta` y antes de `mailway_cuentas`,
`mailway_perfil` y `mailway_sesion` en `ROUNDCUBEMAIL_PLUGINS` (los compose ya
lo hacen y la prueba lo comprueba). Roundcube ejecuta los ganchos en el orden
de esa lista:

- Detrás de `mailway_llave`: su `login_after` guarda la sesión de la entrada
  con llave, y al cerrarla aquí su `session_destroy` retira en el panel la
  contraseña temporal (sin esperar a que caduque).
- Antes de los demás: este `login_after` corta la petición, así que no se
  tocan las identidades ni el nombre de quien no debe estar ni se pide su
  perfil al panel (que marca el buzón como configurado).

**Fallo abierto**, como `mailway_cuentas`: el webmail nunca depende del panel.
Sin `MAILWAY_PANEL_INTERNAL_URL` o sin `MAILWAY_WEBMAIL_TOKEN` no hace nada.
Si el panel no responde (2 segundos como máximo), responde 401 (token
rechazado), 404 (sin `MAILWAY_WEBMAIL_TOKEN` en el panel o un panel anterior),
otro error o algo que no es `{"permitido": true | false}`, se deja pasar y se
anota en el registro de errores de Roundcube con el prefijo `mailway_acceso:`.
Solo un `"permitido": false` explícito cierra la sesión, y queda anotado con el
nombre y el dominio del buzón (`@cliente.es`), nunca la dirección completa.
Los mensajes van al registro sin la dirección de la petición, que en la vuelta
de una entrada con llave lleva el código de un solo uso.

La prueba `pruebas/mailway_acceso.php` accede como un navegador por el
`index.php` de la imagen real (configuración `mailway.php`, los complementos
`mailway_*` en el orden de los compose, IMAP falso y el panel simulado dentro
del mismo contenedor, sin red), con un segundo Roundcube sin las variables del
panel que abre las sesiones «de antes del despliegue»: el buzón del cliente en
su webmail de marca y cualquiera en la dirección general; el de otro cliente
sin sesión y con el aviso (también por `Webmail.A.Test.:443`); la contraseña
incorrecta sin preguntar al panel; el panel caído, 401, 404, 500, una
respuesta no válida y sin respuesta en 2 segundos; sin las variables; las
sesiones ya abiertas (página, AJAX y marco, una sola pregunta y otra si cambia
el nombre); la entrada con llave denegada, que retira su contraseña temporal;
las varias cuentas (`mailway_multicuenta`) y los registros. Lee los compose, así
que necesita la carpeta `deploy` entera:

```sh
docker run --rm -v "$PWD/deploy:/opt/mailway-deploy:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-deploy/roundcube/pruebas/mailway_acceso.php
```

Para desactivarlo, retira `mailway_acceso` de `ROUNDCUBEMAIL_PLUGINS` y recrea
solo el webmail. No cambia el esquema de Roundcube.

## Roundcube detrás de Bulwark

Un cliente con Bulwark tiene su `webmail.<dominio>` en la pasarela de
Bulwark. Roundcube y Bulwark son dos opciones equivalentes y los titulares
pasan de una a otra desde el mismo nombre: «Usar Roundcube» (en la pantalla de
acceso y en los ajustes de Bulwark) lleva a
`https://webmail.<dominio>/roundcube/`. La pasarela pasa esas peticiones a este
mismo contenedor sin el prefijo y con la cabecera
`X-Mailway-Diseno: anterior`, que pone siempre ella (la que mande el
navegador se reemplaza). Detalle de la pasarela en
[deploy/bulwark/README.md](../bulwark/README.md).

Con esa cabecera:

- **Rutas y cookies** (`mailway.php`): `request_path` y `session_path` pasan a
  `/roundcube/`. Roundcube no puede deducir el prefijo, que la pasarela quita;
  así las redirecciones (al acceder y al salir) vuelven a `/roundcube/` y sus
  cookies quedan bajo esa ruta, sin mezclarse con las de Bulwark. Del valor de
  la cabecera solo se comprueba si es `anterior`; nunca se copia en la
  configuración. Quien la envíe a mano a la dirección general solo consigue,
  para sí mismo, enlaces que no funcionan y una respuesta sin HSTS.
- **HSTS** (`cabeceras.conf`): la pone la pasarela y Apache no la repite.
- **Enlace «Usar Bulwark»** (`mailway_theme`): un enlace discreto en la
  pantalla de acceso, al pie de las carpetas y en las preferencias, sin avisos
  ni franjas. Lleva a `/_mailway/usar-bulwark`, donde la pasarela olvida la
  preferencia y abre Bulwark.
- **Acceso solo por el formulario** (`mailway_acceso`, gancho
  `authenticate`): la pasarela limita los intentos de acceso por IP y solo los
  reconoce por el método y la dirección (`POST` a `?_task=login`), porque no
  lee el cuerpo. Roundcube toma `_action` también del cuerpo y trata como
  acceso cualquier petición sin sesión, así que un `POST` a `?_task=mail` con
  `_action=login` sería un intento fuera del límite. Ese intento se descarta
  sin consultar al servidor de correo, con el «Error de inicio de sesión» de
  siempre. El formulario de Roundcube envía a `?_task=login` y no nota nada.
  Sin la cabecera, el acceso no cambia.

El resto es como en cualquier webmail de marca: `mailway_acceso` deja acceder
solo a los buzones del cliente del nombre (el panel lo comprueba como
siempre), y lo que el titular crea o cambia en Roundcube se importa a Bulwark
(ver «Traspaso a Bulwark»). La llave de acceso no se ofrece en estos nombres:
el panel no da portal para un cliente con Bulwark.

`pruebas/mailway_acceso.php` lo cubre con la imagen real: el formulario bajo
`/roundcube/`, las cookies con `Path=/roundcube/`, el acceso del buzón del
cliente (que vuelve a `/roundcube/`), el buzón de otro cliente rechazado y el
intento de acceso fuera del formulario rechazado sin preguntar al IMAP.

Para dejar de ofrecer Roundcube dentro de Bulwark:
`sudo mailway bulwark roundcube off` (`MAILWAY_DISENO_ANTERIOR=0`). La pasarela
redirige `/roundcube/` a Bulwark, quita los enlaces «Usar Roundcube» y lleva a
Bulwark a quien aún tuviera elegido Roundcube. `sudo mailway bulwark roundcube
on` lo vuelve a ofrecer.

## Traspaso a Bulwark: `traspaso/`

Cuando la administración pasa un cliente a Bulwark, el
panel copia al servidor de correo, una vez por buzón y en segundo plano, lo
que solo vivía en la base de Roundcube: la libreta de direcciones (con fotos y
grupos), las identidades y sus firmas. Bulwark los lee del motor por JMAP
(tarjetas de contacto e identidades), así que aparecen sin hacer nada más.
Roundcube no cambia: sus datos se quedan donde estaban.

**Cómo llega el panel a la base.** `traspaso/` es un exportador de solo
lectura dentro del propio contenedor del webmail, en un sitio aparte de Apache
en el puerto **8081** (`traspaso/apache.conf`, montado en
`/etc/apache2/conf-enabled/`). Ese puerto no se publica en el host y Traefik
no lo enruta (sus rutas van al 80): el panel lo alcanza por la red interna como
`http://mailway-webmail:8081`, en Skyway por `skyway-edge` y en la instalación
autónoma por la red de Compose. En el puerto 80 no existe. El panel lo cambia
con `MAILWAY_ROUNDCUBE_TRASPASO_URL` si el contenedor tuviera otro nombre.

**Qué comprueba** (`traspaso/publico/exportar.php`), en este orden:

- Sin `MAILWAY_WEBMAIL_TOKEN` en el webmail, `404`: no existe.
- Cualquier cabecera de proxy (`X-Forwarded-*`, `Forwarded`, `X-Real-IP`,
  `CF-Connecting-IP`…), `403`: lo que pasa por un proxy no es el panel.
- `Host` distinto de `mailway-webmail` (con o sin puerto), `403`.
- Solo `POST` (`405`) con `X-Mailway-Token` igual a `MAILWAY_WEBMAIL_TOKEN`
  (`401`, comparación en tiempo constante) y un cuerpo JSON de 16 KB como
  mucho (`413`, `400`).

**Qué devuelve.** Un buzón por petición. El panel manda los usuarios de
Roundcube de ese buzón (su usuario del motor, su dirección y las anteriores de
un cambio de dominio, como `mailway_cuentas`) y el periodo en que cada uno fue
suyo; solo salen las filas de `users` de ese servidor IMAP creadas dentro de
ese periodo. Una fila más antigua es de otra persona que tuvo la misma
dirección (quizá de otro cliente) y nunca sale; las apartadas
(`#apartado-<id>`) tampoco. `resumen` da las filas, sus identidades y grupos;
`contactos`, una página de 200 contactos de una de esas filas (y nada si la
fila no es del buzón). Con `desde` (segundos UTC del reloj de la base de
Roundcube), solo lo cambiado desde entonces según la columna `changed`, que
Roundcube pone al día al crear, cambiar o borrar: los contactos y las
identidades cambiados y los grupos cambiados o con un miembro añadido después
(con todos sus miembros). Cada fila trae además `previos`: el id más alto de
sus contactos, grupos e identidades que no han cambiado desde entonces.
`resumen` devuelve siempre `ahora`, el reloj de la base, desde el que el panel
pide la vez siguiente. Solo lo que se copia, normalizado y con topes: nada de
preferencias, mensajes, direcciones recogidas ni contraseñas. Nunca escribe.

**Qué hace el panel con ello** (`server/src/modules/traspasoroundcube.ts`):
escribe en la cuenta del buzón con la administración del motor (Stalwart 0.16
y 1.x dejan a su administrador actuar sobre cualquier cuenta; con 1.x, las
fotos de los contactos se comparan por su contenido, que el motor guarda
aparte), sin contraseñas del
titular. Cada contacto y grupo lleva un identificador fijo, así que repetirlo
no duplica nada; tampoco se copia un contacto igual a otro que ya tenga
(mismo nombre, correos y teléfonos). Las firmas HTML se rehacen con las
etiquetas y atributos que admite Bulwark (sin scripts, manejadores ni enlaces
`javascript:`; imágenes `https:` o incrustadas PNG, JPEG, GIF o WebP) y con el
tope del motor (2047 bytes; si no cabe, sin las imágenes incrustadas o solo en
texto). Una identidad solo se copia si su dirección es de la cuenta; la que
crea el motor se completa en vez de duplicarla. Lo que el titular borre
después en Bulwark no vuelve, y volver a elegir Bulwark reintenta
los buzones que fallaron. Si el exportador no responde, avisa en el panel y
lo reintenta solo.

**Lo cambiado después.** Si el titular vuelve a usar Roundcube (dentro de
Bulwark, o su cliente vuelve a Roundcube un tiempo),
`mailway_acceso` lo anota en el panel al acceder, y durante 30 días el panel
pide aquí, como mucho una vez por hora y buzón, solo lo cambiado desde la
última copia (`desde`). Lo nuevo se crea con su identificador fijo. Lo ya
copiado se sustituye solo si nadie lo ha cambiado en Bulwark
desde la última escritura del panel: el panel guarda el estado JMAP de la
cuenta tras escribir, le pregunta al motor qué ha cambiado desde entonces y
escribe los contactos con `ifInState`. Lo que falta en el motor con un id que
el panel ya había visto lo borró el titular y no se vuelve a crear; los ids
de Roundcube solo crecen. Por eso no conviene ejecutar `bin/cleandb.sh` de
Roundcube (Mailway no lo hace): al purgar los borrados, SQLite podría
reutilizar un id. Los borrados en Roundcube no se copian, y los grupos solo
suman miembros, porque Roundcube no deja rastro de un miembro quitado.

Tras actualizar, recrea el webmail para que Apache cargue el sitio (el
`.conf` se monta como fichero suelto y Apache lo lee al arrancar):

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.mail.yml up -d --force-recreate mailway-webmail
```

La prueba `pruebas/traspaso.php` usa la biblioteca y el esquema SQLite de la
imagen real: crea filas, contactos (con foto), grupos e identidades con las
clases de Roundcube y comprueba la validación, los periodos, las páginas, el
aislamiento entre filas, lo cambiado desde un momento (`desde`, `previos` y
`ahora`) y la entrada HTTP con el servidor integrado de PHP:

```sh
docker run --rm -v "$PWD/deploy/roundcube:/opt/mailway-rc:ro" \
  roundcube/roundcubemail:1.7.7-apache php /opt/mailway-rc/pruebas/traspaso.php
```
