# Guía de estilo de los textos de Mailway

Todo texto que ve una persona (el panel, «Mi buzón», el enlace de
configuración, la bienvenida, los correos que envía el panel, el webmail y sus
complementos, los mensajes de error del servidor y las órdenes del servidor)
suena como el software profesional actual en español: claro, neutro, sin
gracias ni metáforas, y tratando al lector de tú. No se aplica a comentarios
del código ni a identificadores.

Parte de la guía de Skyway (`docs/ESTILO-TEXTOS.md` de Skyway) y añade la
terminología de Mailway.

## Registro

- **Tú** en lo que se dirige al lector, con tono profesional: «Comprueba»,
  «Introduce», «Vuelve a intentarlo». Nunca «usted» ni sus formas.
- **También de tú en los correos** que envía el servicio (configuración,
  restablecer la contraseña, avisos): «Abre el enlace», «Tu buzón», «Si no has
  solicitado este cambio». Los botones siguen en infinitivo
  («Elegir contraseña nueva», «Abrir «Mi buzón»»); «Configurar mi correo» se
  queda. Ninguna plantilla lleva nombres de personas: firma el cliente o la
  marca del servicio.
- **También de tú con el titular del buzón**: el enlace de configuración
  («Configura tu correo»), «Mi buzón», sus guías por dispositivo, su ficha de
  nombre y foto, el correo web (Roundcube, y lo que Mailway añade a Bulwark) y
  los mensajes de error de esas páginas. «Accede a tu correo». Es una decisión
  de la dirección de Nubimio (22-12-2026), que manda sobre esta guía y
  sustituye al trato de usted anterior.
- «Tu», «tus», «te», «puedes», «debes» solo cuando se refieren al lector. Si
  se refieren a un tercero (el cliente, el buzón, el titular) se mantienen
  «su», «le», «puede»: «El cliente no tiene acceso a su panel».
- Construcciones **impersonales** cuando no haga falta dirigirse a nadie:
  «No se ha podido guardar», «Se ha enviado el enlace».
- Botones y menús en **infinitivo**, con mayúscula solo en la primera palabra:
  «Guardar cambios», «Añadir buzón», «Usar llave de acceso». Excepción: el
  acceso con algo detrás va en imperativo («Accede al panel», ver «Acceso»).
- Frases completas, con punto en descripciones y mensajes; sin punto en
  etiquetas, botones y títulos.
- Sin primera persona del sistema, sin exclamaciones, sin emojis, sin
  preguntas retóricas, sin muletillas («ojo», «vaya», «sin más», «de golpe»,
  «a mano» se admite solo con su sentido literal), sin diminutivos.
- Sin metáforas ni coloquialismos: «pisar» → «sobrescribir», «tirar» →
  «detener», «colgado» → «sin respuesta», «se come» → «bloquea».
- Puntos suspensivos solo en acciones en curso: «Guardando…».
- Comillas latinas «» para citar elementos de la interfaz: la pestaña
  «Buzones», el botón «Guardar cambios».
- Mensajes de error: qué ha pasado y qué hacer, en ese orden y en dos frases
  como mucho. «No se ha podido comprobar la llave de acceso. Vuelve a
  intentarlo.»

## Vocabulario profesional

El texto dice lo que hace el sistema con la palabra exacta, no con la de andar
por casa.

| En lugar de | Se escribe |
|---|---|
| «se hace solo», «se configura sola», «se envía solo», «se cierra sola», «va solo» | el sustantivo: «Configuración automática», «Envío automático»; o «automáticamente», «de forma automática», «sin intervención manual» |
| «lo hace por ti», «lo hacemos por usted» | «el sistema gestiona el proceso», «nos encargamos de…» |
| «se renueva solo» | «Renovación automática», únicamente si está activada; no implica autorización de cobro ni confirma que el pago se haya realizado |
| «lo pides» | «Solicita [acción]» o «lo solicitas» según el contexto; en botones, «Solicitar [acción]» |
| «Un toque y listo», «en un clic» | «Instalación automática», «Configuración en tres pasos» |
| «a mano», «puesto a mano», «creado a mano» (fuera de su sentido literal) | «manualmente», «configurado manualmente», «manual» |
| «borrar» (suprimir) | «eliminar». «Borrador» no cambia |
| «quitar» | «retirar», «eliminar» o «desactivar», según lo que ocurra |
| «Quitar filtros», «Borrar búsqueda», «Quitar la selección» | «Restablecer filtros», «Limpiar búsqueda», «Anular la selección» |
| «manda», «manda sobre» | «prevalece», «tiene prioridad» |
| «Ojo:», «Cuidado:» | «Aviso:», «Importante:» |
| «Listo,», «Hecho.», «Vale,» al empezar | nada: se dice el resultado («Copia restaurada.») |
| «al día», «poner al día» | «actualizado», «actualizar» |
| «hueco» | «disponibilidad», «hora disponible», «espacio» |
| «apuntar» (anotar) | «registrar». «Apuntar a» en DNS no cambia |
| «mirar» | «consultar», «comprobar», «revisar» |
| «poner», «pon» | «configurar», «establecer», «introducir», «indicar» |
| «sale», «salen» (se ve) | «aparece», «figura», «se muestra» |
| «se queda», «se quedan» | «permanece», «se conserva» |
| «cae» (una fecha), «toca» | «queda», «corresponde» |
| «hace falta», «vale» (es válido) | «es necesario», «es válido» |
| «arreglar» | «corregir», «solucionar» |
| «cosa», «algo» | el nombre concreto: «elemento», «punto», «cambio», «asunto» |
| «a medias», «tal cual», «de siempre» | «incompleto», «literalmente», «habitual» |
| «por si», «sin querer», «si no,» | «ante», «en caso de»; «accidental», «por error»; «en caso contrario,» |
| «te ha dado acceso», «pidió» (en un aviso formal) | «te ha concedido acceso», «solicitó» |
| «No hemos podido…», «Te avisamos…» (habla el sistema) | «No se ha podido…», «Se te notificará…» |
| «arrancar», «parar», «meter», «sacar», «montar» | «iniciar», «detener», «introducir», «obtener», «crear» o «configurar» |

- La primera persona del plural solo se admite cuando habla la empresa a su
  cliente de algo que hace la empresa («Te enviaremos el enlace de
  configuración»). Un error del sistema es siempre impersonal.
- No se nombra la herramienta que hay detrás cuando no aporta nada al lector.
  Los productos que quien administra tiene que reconocer (Cloudflare,
  Stalwart…) sí se nombran. Roundcube y Bulwark siguen su regla (ver
  «Roundcube y Bulwark»).

## Menos «se», «lo» y «para que»

Decisión de Eduardo (22-12-2026). Cada frase lleva un sujeto claro y un verbo directo, o un sustantivo. Solo se
mantienen «se», «lo» y «para que» cuando la alternativa es menos clara o menos natural (por ejemplo, el error
impersonal «No se ha podido…»).

| En lugar de | Se escribe |
|---|---|
| «La app se configura sola» | «Configuración automática» |
| «La factura se envía automáticamente al emitirla» | «Envío automático de facturas» o «El sistema envía la factura» |
| «Al aceptar el presupuesto, se abona el 50 % del alta» | «Al aceptar el presupuesto, abonas el 50 % del alta» |
| «¿Cómo se realiza el pago?» | «¿Cuáles son las formas de pago?» |
| «Lo que pidió», «Lo que incluye el plan», «Lo que ve el cliente» (títulos) | «Petición del cliente», «Servicios incluidos», «Contenido visible para el cliente» |
| «Quién acepta», «Qué hace cada botón», «Cuándo y dónde», «De dónde venían» (títulos) | «Persona que acepta», «Función de cada botón», «Fechas y lugares», «Origen de las visitas» |
| «Lo pendiente», «lo facturado y lo cobrado» | «Asuntos pendientes», «Importes facturado y cobrado» |
| «El dominio lo utiliza otro proyecto» | «Otro proyecto utiliza el dominio» |
| «Las cuentas que lo tienen lo conservan» | «Las cuentas con este producto lo conservan» |
| «El enlace solo se puede usar una vez» | «El enlace es de un solo uso» |
| «Se lo envía Acme» (pie de un correo) | «Enviado por Acme» |
| «Le escribimos para que pueda confirmarlo» | «Confirme los datos en este enlace» |

La prueba `server/test/muletillas.test.ts` falla si un texto de la interfaz, de un correo o de un aviso lleva una de las expresiones más
repetidas. Al añadir una expresión, se añade en los tres repositorios.

## Lo innecesario

- Fuera las frases que repiten lo que ya dice la etiqueta o el título de al
  lado.
- Fuera las coletillas que no ayudan a decidir («Cuanto más concreto sea el
  mensaje, más útil será la respuesta»).
- Fuera las aperturas de relleno («Ten en cuenta que», «Recuerda que»,
  «Listo,»).
- De dos frases que dicen lo mismo, queda una.
- Mejor en positivo: «No se atenderá sin cita previa.» → «Atención solo con
  cita previa.»
- No se quita el aviso de algo irreversible, de dinero, de seguridad o legal,
  ni una instrucción necesaria para terminar la tarea.

## Acceso (regla fija)

- El verbo es **acceder**. Nunca «entrar» ni «iniciar sesión».
  - Solo, en infinitivo, como cualquier botón: **«Acceder»** (el botón de un
    formulario de acceso).
  - Con algo detrás, en imperativo: **«Accede a…»**, **«Accede al…»**,
    **«Accede con…»** (nunca «Acceder a…»). Es la excepción a la regla de los
    botones en infinitivo.
  - Llave de acceso: **«Usar llave de acceso»** (nunca «Entrar con llave de
    acceso»).
  - Ir al correo del titular: **«Accede a tu correo»** (nunca «entrar en el
    correo web», «abrir el webmail»).
  - «Accede al panel», «Accede a «Mi buzón»», «Accede con contraseña».
  - En descripciones: «Accede con tu dirección y tu contraseña», «No se ha
    podido acceder», «Tu sesión ha caducado. Vuelve a acceder.»
- **«Cerrar sesión»** para salir.
- **Llave de acceso** / llaves de acceso (passkey): «Añadir llave de acceso»,
  «Usar llave de acceso», «Renombrar», «Eliminar».

## A quién se habla

- **Titular** (la persona del buzón: «Mi buzón», enlace de configuración,
  webmail, correos de configuración): se habla de **«tu correo»**, «tu buzón»,
  «tu contraseña», «tus dispositivos». Sin términos técnicos que no necesite:
  ni «webmail», ni «Roundcube», ni «Bulwark», ni «motor», ni «IMAP» salvo en
  los datos de conexión y las guías de dispositivos, donde hacen falta.
- **Cliente** (la empresa en su panel) y **administración** (el panel de la
  instancia): pueden aparecer los términos del producto: webmail, **Roundcube**
  y **Bulwark** (siempre por su nombre), servidor
  de correo, registros DNS. Nunca «motor» en la interfaz del cliente: «servidor de
  correo».

## Terminología fija

buzón, alias, dominio, dominio anterior, cambio de dominio, contraseña de
aplicación, clave de API, token de gestión, enlace de configuración, plan,
entregabilidad, correo web, dirección web propia, webmail, Roundcube, Bulwark, llave de acceso,
actualizar dispositivos, usuario del motor (solo en la administración),
servidor de correo, «Mi buzón», Actividad, Avisos, Ajustes.

## Roundcube y Bulwark

Son dos opciones equivalentes del correo web: se llaman siempre «Roundcube» y
«Bulwark». Nunca «correo web nuevo», «el principal», «la alternativa»,
«diseño anterior», «nuevo diseño» ni «viejo». Los botones son «Elegir
Bulwark», «Usar Bulwark», «Usar Roundcube» y «Pasar todos a Bulwark». Al
titular no se le nombran (ver «A quién se habla»), salvo en los enlaces «Usar
Roundcube» y «Usar Bulwark» con que cambia de uno a otro.

## Ejemplos

- ✗ «Entrar con llave de acceso» → ✓ «Usar llave de acceso»
- ✗ «Entrar en el correo web» → ✓ «Accede a tu correo»
- ✗ «Entrar en mi buzón» → ✓ «Acceder»
- ✗ «Acceder al panel» → ✓ «Accede al panel»
- ✗ «Abrir el correo web» (titular) → ✓ «Accede a tu correo»
- ✗ «No se ha podido entrar» → ✓ «No se ha podido acceder»
- ✗ «Inicia sesión en «Mi buzón» para continuar» → ✓ «Accede a «Mi buzón» para continuar»
- ✗ «El envío se reintenta solo.» → ✓ «El envío se reintenta automáticamente.»
- ✗ «Quítalo a mano en tu proveedor de DNS.» → ✓ «Elimínalo manualmente en tu
  proveedor de DNS.»
- ✗ «Hecho. Todo estaba ya al día.» → ✓ «Todo está actualizado.»
- ✓ «Tu sesión ha caducado. Vuelve a acceder.» · «El buzón está suspendido. Ponte en contacto con quien administra tu correo.»
