# Exploración: correo web a lo Gmail, herramientas y calendario

Estado: **decidido** (18 de diciembre de 2026): Bulwark es el correo web
completo y Mailway pasa a Stalwart 1.x. La fase 1 está en marcha; el resto
del documento recoge el diagnóstico, la propuesta y la hoja de ruta. Las maquetas están en
[`exploracion-correo/maquetas.html`](exploracion-correo/maquetas.html) (se
abren en el navegador; cargan Figtree y los iconos de Lucide de sus CDN).

Alcance: el correo web de los titulares (Roundcube con `mailway_theme` y
Bulwark). El panel de gestión queda fuera.

## Conclusión

1. **Separar los menús.** Cinco menús, cada uno con una sola pregunta y
   siempre en el mismo sitio: carril de apps (¿qué herramienta?), carpetas
   (¿dónde está?), ajustes rápidos en el engranaje (¿cómo se ve?), cuenta en
   el avatar (¿quién soy?) y barra de acción al marcar mensajes (¿qué hago con
   esto?). Hoy el carril de Roundcube mezcla Redactar, Correo, Contactos,
   Configuración, Modo oscuro, Acerca de y Cerrar sesión.
2. **La potencia ya existe en Bulwark.** Conversaciones, acciones al pasar,
   densidad, atajos, deshacer y programar envío, plantillas, darse de baja,
   etiquetas, calendario, invitaciones y suscripción a calendarios por URL.
   Su diseño opcional «Mountain View» (desde 1.14) ya es el de Gmail: barra
   superior con búsqueda ancha, avatar, «Redactar» en píldora y atajos
   `j/k`, `x`, `g`. Falta vestirlo de Mailway y actualizarlo: Mailway fija la
   1.17.2 y la última que funciona con Stalwart 0.16 es la **1.22.2**.
3. **Calendario sin pedir permisos a Google ni a Microsoft.** Invitaciones
   por correo (iMIP), CalDAV/CardDAV en los dispositivos y enlaces de
   suscripción en los dos sentidos. Outlook nativo llega con **Stalwart 1.2**,
   que trae EWS, MAPI sobre HTTP y ActiveSync. La sincronización por API con
   Google Calendar y Microsoft Graph, solo si algún cliente la pide.

## Qué falla hoy

Capturas tomadas con contenedores reales (Roundcube 1.7.7 con
`mailway_theme`; Bulwark 1.17.2 con Stalwart 0.16.25). Bulwark está compilado
del código de su 1.17.2 porque su imagen no se pudo descargar en el entorno de
la exploración.

- **Un carril con muchos trabajos** (Roundcube): cambiar de herramienta,
  ajustar, cambiar el tema y salir pesan lo mismo.
- **La búsqueda está escondida**: un campo dentro de la columna de la lista.
- **Filas de dos líneas sin fragmento** (Roundcube): remitente y asunto, sin
  texto del mensaje ni casilla; al pasar el ratón solo salen el tamaño, la
  bandera y la papelera, encima del asunto.
- **La barra de herramientas siempre llena**: enseña todo aunque no haya
  nada marcado.
- **Sin calendario en Roundcube**: una invitación es un adjunto
  `invitacion.ics`; no se puede responder Sí, Quizá o No.
- **En el móvil, «Redactar» sale dos veces** (cajón y botón flotante).
- **Bulwark con su aspecto propio** (acento azul) y cinco versiones por
  detrás. Su español trata de usted y deja textos en inglés («Inbox»,
  «(No title)», etiquetas de partida «Red», «Orange»…); el calendario se llama
  «Stalwart Calendar (dirección)». El lector enseña solo el último mensaje de
  la conversación (la 1.21 lo cambia).

## Propuesta

### Esqueleto

- **Barra superior**: marca del cliente, búsqueda ancha con botón de
  filtros, Ayuda, Ajustes rápidos y avatar. Nada más.
- **Carril de apps** (72 px): Correo, Calendario, Contactos y Tareas, con
  icono, nombre y recuento. En el móvil, barra inferior.
- **Columna de carpetas**: «Redactar» arriba; Recibidos, Destacados,
  Pospuestos, Enviados, Programados, Borradores, Archivo, Spam, Papelera;
  luego Etiquetas.
- **Lista en tarjeta blanca**: fila de una línea (casilla, estrella,
  remitente, asunto — fragmento, fecha); fichas de adjuntos e invitaciones
  debajo; al pasar el ratón, archivar, eliminar, marcar y posponer en lugar
  de la fecha. Pestañas «Principal» y «Notificaciones».
- **Barra de acción**: al marcar mensajes sustituye a la barra normal.
- **Ajustes rápidos**: panel a la derecha con densidad, panel de lectura,
  tema y conversaciones, y «Ver todos los ajustes».
- **Cuenta**: dirección, foto, nombre, «Gestionar mi buzón» (Mi buzón del
  panel), configurar dispositivos, llaves de acceso, cambiar de correo web y
  cerrar sesión.
- **Móvil**: búsqueda arriba con el menú y el avatar a los lados, barra
  inferior de apps, «Redactar» flotante (no en el cajón), cajón con carpetas
  primero y Ajustes y Ayuda al final.

Todo dentro de `DESIGN.md`: fondo `mesa`, tarjetas blancas, un solo acento
petróleo, Figtree e iconos de Lucide.

### Funciones

| Función | Roundcube 1.7.7 | Bulwark 1.17.2 (hoy) | Bulwark 1.22.2 |
|---|---|---|---|
| Esqueleto a lo Gmail | No | Opcional («Mountain View») | Opcional |
| Conversaciones | Hilos en la lista | Sí | Y la conversación entera al leer |
| Acciones al pasar | Bandera y papelera | Sí | Sí |
| Densidad | No | Sí | Sí |
| Atajos de teclado | Navegación básica | Sí (`j/k`, `e`, `#`, `r`, `c`, `/`) | Sí |
| Deshacer envío | No | Sí (10 s en la política de Mailway) | Sí |
| Programar envío | No | Sí (FUTURERELEASE del motor) | Sí |
| Plantillas | Respuestas | Con variables | Y guardar un mensaje como plantilla |
| Darse de baja en un clic | Sin botón | Sí | Sí |
| Posponer | No | No | No |
| Etiquetas | Solo con complementos | Sí | Sí |
| Búsqueda con filtros | Menú de opciones | Panel de filtros | Y búsquedas guardadas |
| Carpetas favoritas | No | No | Sí |
| Filtros y respuesta automática | Sí (Sieve) | Sí (Sieve) | Sí |
| Avisos de correo nuevo | Con la pestaña abierta | Push | Push |
| Sin conexión | No | No | Sí |
| Calendario | No | Sí | Sí |
| Responder invitaciones | Adjunto `.ics` | Sí | Sí |
| Suscribirse a un calendario por URL | No | Sí, solo lectura | Se actualiza aunque esté cerrado |
| Contactos del servidor | Libreta propia | Sí | Sí |

Posponer no lo tiene nadie: candidato a función propia (fase 2).

### Calendario, de lo más barato a lo más caro

| Opción | Dirección | Al día | Esfuerzo | Necesita |
|---|---|---|---|---|
| Invitaciones por correo (iMIP) | Las dos | Al momento | Bajo | Ya en el motor; en Roundcube, una tarjeta propia |
| CalDAV y CardDAV en los dispositivos | Las dos | Casi al momento | Bajo-medio | Perfil de iPhone y Mac, guía de DAVx⁵, SRV |
| Ver Google u Outlook en Mailway (URL) | Hacia Mailway | Minutos u horas | Bajo | Bulwark (ya lo hace) |
| Ver Mailway en Google u Outlook (URL) | Desde Mailway | Horas (hasta un día en Google) | Bajo-medio | Enlace secreto revocable en el panel |
| Outlook y móviles como cuenta Exchange | Las dos | Al momento | Medio-alto | Stalwart 1.2 o posterior |
| Sincronización por API | Las dos | Segundos | Muy alto | Apps OAuth por operador y motor de sincronización |

- **Invitaciones**: Stalwart procesa las invitaciones entrantes y envía las
  respuestas al organizador, sea Gmail u Outlook. Bulwark enseña los botones.
  En Roundcube, la tarjeta respondería por CalDAV con la sesión del titular,
  para que el motor actualice su copia y envíe la respuesta (no un correo
  suelto, que dejaría su calendario sin cambiar).
- **Suscripción desde Google u Outlook**: el titular pega el enlace privado
  de su calendario. Algunos administradores de Google Workspace o Microsoft
  365 lo tienen desactivado.
- **Enlace de Mailway**: Stalwart exige autenticación en CalDAV, así que el
  panel publicaría un `.ics` por calendario con un token (solo hash en la
  base de datos), revocable desde Mi buzón, con límite de peticiones y sin
  datos privados de los eventos marcados como privados. Google tarda horas
  en refrescar una suscripción por URL.
- **Exchange**: Stalwart 1.2.0 añade EWS, MAPI sobre HTTP (Outlook para
  Windows, también en modo en caché) y ActiveSync (iPhone y la app de Gmail
  en Android, que lleva el calendario a Google Calendar del teléfono), con
  autodiscover. Vienen desactivados por defecto. Es la integración con
  Outlook de verdad.
- **API**: Google exige verificar la app para los ámbitos de calendario (sin
  verificar, tope de 100 usuarios y aviso de app no verificada); en
  Microsoft 365 muchas empresas exigen el consentimiento de su
  administrador. Cada operador tendría que registrar sus apps. Outlook.com y
  Microsoft 365 no ofrecen CalDAV.

## Hoja de ruta

El orden sigue las dos decisiones: primero lo que no toca el motor, después
Stalwart 1.x (que abre Bulwark 1.23 y Exchange) y luego las funciones
propias.

1. **Fase 1, sin tocar el motor** (en marcha)
   - Bulwark 1.17.2 → 1.22.2 (la última para Stalwart 0.16): favoritos,
     búsquedas guardadas, conversación entera al leer, deshacer acciones,
     sin conexión, buzones de equipo.
   - Tema de Mailway en Bulwark (tokens de color, letra y logotipo) y
     «Mountain View» como diseño de partida.
   - Roundcube: barra superior con búsqueda, menú de la cuenta, ajustes
     rápidos y filas de una línea en `mailway_theme`.
   - Perfil de iPhone y Mac con CalDAV y CardDAV
     (`mobileconfigPlist` en `server/src/modules/connection.ts`) y guía de
     DAVx⁵ en Mi buzón.
2. **Fase 2, Stalwart 1.x** (después del trabajo de seguridad en curso, que
   toca la misma capa del motor). Investigación y lista de trabajo en
   [`exploracion-correo/stalwart-1.md`](exploracion-correo/stalwart-1.md): la
   migración se probó de 0.16.27 a 1.3.1 con la herramienta de Stalwart y el
   driver 0.16 necesita cuatro cambios de nombres y un detector que distinga
   las dos series.
   - Driver nuevo junto a `engine/stalwart016.ts` y `mailway migrar-motor`
     0.16 → 1.x con vuelta atrás. La 1.0 cambia la base de datos y no se
     actualiza en el sitio; Stalwart da una herramienta de migración
     (`stalwart-migrate`) y cambia nombres de objetos y campos de los ajustes
     (su `SCHEMA_CHANGES.md`). Las instalaciones nuevas, directamente en 1.x.
   - El driver 1.x hereda lo que la capa del motor tenga entonces, también
     el límite de envío por buzón que prepara el trabajo de seguridad.
   - Bulwark 1.23 o posterior (exige Stalwart 1.0.3): etiquetas y plantillas
     compartidas, páginas de reservas y encuestas de reunión (Stalwart 1.3).
     Las instalaciones que sigan en 0.16 se quedan en Bulwark 1.22.2.
   - Exchange por cliente (Stalwart 1.2: EWS, MAPI y ActiveSync), con su
     autoconfiguración en el panel.
3. **Fase 3, funciones propias**
   - Enlace de suscripción por calendario (Mailway → Google y Outlook).
   - Tarjeta de invitación en Roundcube con Sí, Quizá y No.
   - Posponer: carpeta «Pospuestos» y el vigilante devuelve el mensaje a su
     hora.
   - Registros SRV de CalDAV y CardDAV en el DNS guiado
     (`server/src/modules/zonefile.ts`).
4. **Fase 4, solo con demanda**: conectar Google Calendar o Microsoft 365
   desde Mi buzón con OAuth y sincronizar en los dos sentidos.

## Decisiones (18 de diciembre de 2026)

1. **Bulwark es el correo web completo**: 1.22.2, aspecto de Mailway y
   «Mountain View» de partida; Roundcube recibe solo el esqueleto nuevo. Se
   descartó construir en Roundcube lo que falta, con calendario de
   complementos de terceros poco probados y más riesgo en cada actualización
   de Elastic.
2. **Mailway pasa a Stalwart 1.x**, como fase 2. La serie 0.16 está cerrada
   (0.16.27 es la última), Bulwark 1.23 ya no la admite y Outlook nativo solo
   existe desde Stalwart 1.2.

## Por comprobar antes de implementar

- La clave de la política de Bulwark para poner «Mountain View» como diseño
  de partida (los valores de partida de la política existen desde 1.16).
- Cómo cargar un tema de Mailway en Bulwark con los complementos apagados
  (`pluginsEnabled: false` en `politicaBulwark`).
- Cambios de la API de administración de Bulwark entre 1.17.2 y 1.22.2 que
  afecten a `server/src/modules/bulwark.ts`.
- ~~El descubrimiento de CalDAV en iOS~~: comprobado con un Stalwart 0.16.25
  real. `/.well-known/caldav` y `/.well-known/carddav` redirigen a `/dav/cal`
  y `/dav/card`, y el principal de cada buzón es `/dav/pal/<usuario>/`, con
  el calendario y la libreta debajo. El perfil va al nombre del servidor de
  correo (`MAIL_HOSTNAME`, donde Traefik publica `/dav/` y `/.well-known/`)
  con esa URL de principal, que el Mac exige cuando el perfil no lleva la
  contraseña. Los SRV con el dominio del cliente quedan para la fase 3.
- El calendario que crea el motor se llama «Stalwart Calendar (dirección)»:
  buscar el ajuste para darle un nombre propio.
- Con Exchange: el autodiscover que sirve hoy el panel y el nuevo Outlook
  para Windows.
- ~~Parche de la serie~~: el compose del motor ya fija la 0.16.27, que es
  además la que exige la herramienta de migración a 1.x.

## Fuentes

- Registro de cambios de Bulwark:
  <https://github.com/bulwarkmail/webmail/blob/main/CHANGELOG.md> (1.14:
  «Mountain View»; 1.19 a 1.22.2; 1.23.0 exige Stalwart 1.0.3).
- Documentación de Bulwark: <https://github.com/bulwarkmail/website/tree/main/docs>.
- Registro de cambios de Stalwart:
  <https://github.com/stalwartlabs/stalwart/blob/main/CHANGELOG.md> (1.0.0
  sin actualización en el sitio; 1.2.0: Exchange; 1.3.0: reservas y
  encuestas).
- RCMCardDAV (Roundcube 1.6 y 1.7): <https://github.com/mstilkerich/rcmcarddav>.
- Google Calendar, suscribirse por URL:
  <https://support.google.com/calendar/answer/37100>; verificación de apps
  OAuth: <https://support.google.com/cloud/answer/13463073>.
- Microsoft Graph, cambios de eventos:
  <https://learn.microsoft.com/en-us/graph/delta-query-events>.
- iMIP: [RFC 6047](https://datatracker.ietf.org/doc/html/rfc6047);
  descubrimiento de CalDAV y CardDAV:
  [RFC 6764](https://datatracker.ietf.org/doc/html/rfc6764).
