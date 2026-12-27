---
name: Mailway
description: Panel de correo multi-cliente cercano y sobrio, con el menú en el verde de Mailway, aspecto claro y oscuro, el cian de Nubimio solo como cursor y estados fáciles de entender.
colors:
  mesa: "rgb(244 244 247)"
  hoja: "rgb(255 255 255)"
  hoja-2: "rgb(249 249 251)"
  hoja-3: "rgb(233 234 240)"
  tinta: "rgb(19 25 40)"
  tinta-2: "rgb(75 82 100)"
  tinta-3: "rgb(95 102 118)"
  marca: "rgb(19 25 40)"
  marca-hondo: "rgb(42 51 73)"
  marca-claro: "rgb(233 234 240)"
  cursor: "rgb(11 181 216)"
  menu: "rgb(219 240 228)"
  icono: "rgb(10 110 68)"
  menu-activo: "rgb(255 255 255)"
  menu-oscuro: "rgb(27 54 48)"
  normal: "rgb(10 110 68)"
  vigilar: "rgb(138 79 0)"
  fuera: "rgb(180 35 24)"
  curso: "rgb(31 79 163)"
  normal-fondo: "rgb(227 243 234)"
  vigilar-fondo: "rgb(252 240 220)"
  fuera-fondo: "rgb(253 236 235)"
  curso-fondo: "rgb(228 237 251)"
  regla: "#dcdfe6"
  regla-fuerte: "#b4bac8"
  campo: "#7a8193"
typography:
  titulo-pagina:
    fontFamily: "Figtree Variable, system-ui, sans-serif"
    fontSize: "24px (28px desde sm)"
    lineHeight: "1.2"
    fontWeight: 650
    letterSpacing: "-0.018em"
  titulo-tarjeta:
    fontFamily: "Figtree Variable, system-ui, sans-serif"
    fontSize: "16px"
    lineHeight: "24px"
    fontWeight: 600
  cuerpo:
    fontFamily: "Figtree Variable, system-ui, sans-serif"
    fontSize: "15px"
    lineHeight: "23px"
    fontWeight: 400
  secundario:
    fontFamily: "Figtree Variable, system-ui, sans-serif"
    fontSize: "13px"
    lineHeight: "19px"
    fontWeight: 400
  rotulo:
    fontFamily: "Figtree Variable, system-ui, sans-serif"
    fontSize: "13px"
    lineHeight: "18px"
    fontWeight: 500
  codigo:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "0.93em"
    fontWeight: 400
rounded:
  control: "10px"
  tarjeta: "16px"
  portada: "16px"
  tesela: "16px"
  circulo: "9999px"
spacing:
  fila: "14px 16px"
  tarjeta: "16px"
  entre-tarjetas: "16px"
  pagina: "16px (32px desde sm, 48px desde xl)"
  cabecera-pagina: "24px por debajo (28px desde sm)"
components:
  boton-principal:
    backgroundColor: "{colors.marca}"
    textColor: "{colors.hoja}"
    rounded: "{rounded.control}"
    height: "36px"
  boton-principal-hover:
    backgroundColor: "{colors.marca-hondo}"
  boton-perfil:
    backgroundColor: "{colors.hoja}"
    textColor: "{colors.tinta}"
    border: "1px {colors.regla-fuerte}"
    rounded: "{rounded.control}"
    height: "36px"
  boton-plano:
    textColor: "{colors.tinta-2}"
    rounded: "{rounded.control}"
    height: "36px"
  boton-peligro:
    backgroundColor: "{colors.hoja}"
    textColor: "{colors.fuera}"
    border: "1px rgb(180 35 24 / 0.35)"
    rounded: "{rounded.control}"
    height: "36px"
  control:
    backgroundColor: "{colors.hoja}"
    border: "1px {colors.campo}"
    rounded: "{rounded.control}"
    height: "40px"
  control-foco:
    border: "1px {colors.marca}"
    ring: "3px rgb(19 25 40 / 0.15)"
  tarjeta:
    backgroundColor: "{colors.hoja}"
    border: "1px {colors.regla}"
    rounded: "{rounded.tarjeta}"
    shadow: "sombra-suave"
  tesela:
    backgroundColor: "{colors.marca-claro}"
    textColor: "{colors.marca}"
    rounded: "{rounded.tesela}"
    size: "48px"
  logotipo:
    textColor: "{colors.tinta}"
    height: "22px (30px en grande)"
  navegacion-activa:
    backgroundColor: "{colors.menu-activo}"
    textColor: "{colors.normal}"
    marca-de-aqui-estas: "{colors.cursor}"
  dialogo:
    backgroundColor: "{colors.hoja}"
    rounded: "{rounded.tarjeta}"
    shadow: "sombra-flotante"
---

# Design System: Mailway

Contrato visual del panel, del portal del titular («Mi buzón» y enlaces de
configuración) y de la capa de Roundcube. Tokens en `web/src/styles.css` y
`web/tailwind.config.js`; primitivas en `web/src/ui/`; marco en
`web/src/shell/AppShell.tsx`. Los encabezados de sección van en inglés porque
son el contrato de formato de DESIGN.md; el resto, en español, como el producto.

## Overview

Mailway es una herramienta de trabajo para alguien que no es experto en
correo. Tiene que transmitir calma y orden: qué está bien, qué falta y cuál es
el siguiente paso. La referencia es el software sobrio hecho por equipos de
diseño —un panel de facturación, un cliente de correo de pago—, no un
instrumento de medida ni una página de producto.

- **Menú verde noche** (`#0a2f22`, con la letra en blanco) e icono cuadrado con «m_»: distinguen el panel del de
  Nubimio (noche) y de Skyway (azul). Decisión de Eduardo, 27-12-2026.
- **Dos aspectos**, claro y oscuro (ver «Oscuro»). Lo que sigue describe el claro.
- **Papel frío** (`mesa`, `#f4f4f7`) y **tarjetas blancas** (`Hoja`) con
  borde fino, esquinas de 12 px y una sombra casi imperceptible.
- **Un solo color de identidad**, la tinta azul noche de Nubimio (`marca`,
  `#131928`), para la acción principal, la navegación activa, el foco, los
  enlaces y las teselas de icono. El cian de la marca (`cursor`) no es un
  color de la interfaz: solo es el cursor (ver «Colors»).
- **Colores de estado** (verde, ámbar, rojo, azul y gris) solo para calificar un
  dato: «Correcto», «Revisar», «Necesita atención», «En curso». Nunca para decorar.
- **Una sola familia de letra** (Figtree) para todo el texto; la
  monoespaciada (IBM Plex Mono) solo para lo que se copia tal cual.
- **Un único motivo gráfico**: la tesela, un icono de línea dentro de un
  cuadrado redondeado en tinta tenue. Lo llevan los estados vacíos (con el
  icono de lo que falta). La firma del panel es aparte: la marca de Mailway.

**Anti-referencias.** Se rechazan expresamente: la estética de laboratorio del
diseño anterior (reglas con marcas, cuadrículas de fondo, versalitas espaciadas,
monoespaciada decorativa, «midiendo», «fuera de rango»), las cabeceras oscuras
con degradado, las ilustraciones 3D brillantes y todo lo que delata una
interfaz generada: degradados morados o azules, brillos, cristal esmerilado,
bordes con degradado, iconos de chispa, emojis decorativos, titulares
grandilocuentes y saludos del tipo «¡Bienvenido a…!».

## Colors

Un solo acento y el verde del menú. El contraste de esta sección está calculado sobre blanco.

### Primary

La paleta es la de Nubimio (dirección «Papel y cursor»); el kit completo está
en `docs/marca/MARCA-NUBIMIO.md`.

- **Marca** (`marca`, `#131928`, 17,4:1): relleno del botón principal, texto e
  icono de la navegación activa, enlaces (siempre subrayados, porque en tinta
  ya no se distinguen del texto por el color), borde del campo enfocado,
  anillo de foco (2 px, separado 2 px), `caret-color` y `accent-color`.
- **Marca hondo** (`marca-hondo`, `#2a3349`): solo el hover del botón principal.
- **Marca tenue** (`marca-claro`, `#e9eaf0`, el pozo de Nubimio): fondo de la
  navegación activa, de la pestaña seleccionada, de las teselas de icono y de
  los números de paso. La tinta sobre él sigue pasando AA con holgura.
- **Cursor** (`cursor`, `#0bb5d8`, 2,2:1 sobre claro): el guion del logotipo y
  la marca de «aquí estás» (el mismo guion, de 9 × 3 px y sin radio, tras el
  nombre del elemento activo del menú, «Buzones_», y bajo la pestaña activa). Nunca es color de texto
  ni la única señal de un estado sobre claro: el fondo y el peso ya lo dicen.
  Pocos a la vista, y nunca en un degradado.
- **Verde de Mailway** (`[data-tema='mailway']`). Es el de la ficha «Activo», `#0a6e44`, en
  el icono, y el mismo tono con mucha menos luz en el menú, «verde noche» (`#0a2f22`, y `#154a36`
  en la sección abierta); en oscuro, `#0a271d` y `#143d2e`. Eduardo descartó un verde vivo
  (`#0b5f3c`), uno botella grisáceo, uno oliva y uno pastel (26 y 27-12-2026). Va en el menú lateral, la barra superior del móvil y el icono de la pestaña. Dentro cambian
  los tokens (`tinta`, `tinta-2`, `tinta-3`, `regla`), y las piezas son las de
  siempre. Nunca en botones, enlaces ni estados. No lo llevan «Mi buzón», los
  enlaces de configuración, el correo web ni los correos: firman como Nubimio.
- Fondo de la pantalla de acceso del panel: el verde del menú, plano, con la ilustración
  encima.

### Secondary — Estados

Una sola escala en toda Nubimio (decisión de Eduardo, 25-12: «es necesario que
todo tenga un estado CLARO Y CONCISO»). Un estado es **siempre una ficha** de 6 px de
radio con su fondo suave, su icono vivo (`*-vivo`) y su palabra en peso 600, también en las tablas y en el móvil: nunca un
punto ni texto suelto. Un dato que no es un estado (rol, tipo, contador) no
lleva color de estado.

| Veredicto | Cuándo | Texto / fondo | Icono |
|---|---|---|---|
| `vigilar` (ámbar) | Espera algo de quien lo lee: uso del plan al 80 % o más, «Falta configurar», «Pendiente de DNS» | `#8a4f00` / `#fcf0dc` (5,8:1) | triángulo |
| `fuera` (rojo) | Límite superado, registro que no coincide, IP listada, cliente suspendido, errores | `#b42318` / `#fdeceb` (5,7:1) | octógono |
| `curso` (azul) | Avanza o espera a otra persona: enlace enviado, copia en marcha, certificado | `#1f4fa3` / `#e4edfb` (6,6:1) | reloj |
| `normal` (verde) | Terminado o funcionando | `#0a6e44` / `#e3f3ea` (5,5:1) | círculo con marca |
| `sin-dato` (gris) | Solo inactivo, archivado, anulado, sin empezar o que no se ha podido comprobar | `#4b5264` / `#e9eaf0` (6,5:1) | círculo con guion |

- El tono depende de quién lo lee: «Enviado» es azul para quien lo envía.
- El botón destructivo y los mensajes de error usan el rojo (`fuera`).
- Una fila que necesita atención o revisión se tiñe entera (`.fila-fuera`,
  `.fila-vigilar`) para que se vea de un vistazo entre las demás. En «Avisos»
  no: todas la necesitan, y basta la etiqueta de gravedad.
- `server/test/web-estados.test.ts` comprueba los tonos y el contraste.

### Oscuro

`[data-tema='noche']` en `web/src/styles.css`: los mismos nombres con los tonos de
la noche de Nubimio (fondo `#131928`, tarjeta `#1b2234`, texto `#f4f4f7`) y el botón
principal claro con texto de tinta (`sobre-marca`). Por defecto se usa el del
dispositivo; lo cambia el botón del menú y se vuelve a «Automático» en «Mi cuenta →
Aspecto» (`web/src/lib/tema.ts`). Un color escrito a mano no cambia de aspecto: usa
siempre un token. `bg-noche` es para lo que va de noche en los dos aspectos.

### Neutral

- `mesa` (papel): fondo de la aplicación. `hoja`: tarjetas, diálogos. `hoja-2`: bloques embutidos (`Muestra`), cabecera
  de columnas, hover de filas. `hoja-3` (pozo): pista de las barras, hover de botones
  planos, avatar.
- `tinta` (texto principal), `tinta-2` (secundario, 7,6:1) y `tinta-3`
  (metadatos, 5,9:1; es el tono más tenue admitido para texto).
- `regla` (`#dcdfe6`) separa filas y rodea tarjetas; `regla-fuerte`
  (`#b4bac8`) rodea los botones secundarios; `campo` (`#7a8193`, 3,8:1) rodea
  los campos de formulario.

### Named Rules

- **Un acento, un verde en el menú y un cursor.** No se introduce ningún otro color de marca. Si algo necesita
  destacar y no es la acción principal ni un estado, se resuelve con peso,
  tamaño o posición.
- **Nada de degradados.** Ni en fondos, ni en cabeceras, ni en botones, ni en el logotipo.
  Una sola excepción, en el acceso al webmail (ver «Webmail»): hasta tableta,
  el cielo que baja de la noche al papel; en el ordenador, la luz tenue detrás
  del correo dibujado del acceso único. Siempre en los tonos de la noche y sin
  el cian.

## Typography

- **Figtree Variable** (`@fontsource-variable/figtree`) para todo: cercana,
  legible y sin rasgos técnicos. Cuerpo de 15 px con interlineado de 23 px.
- **IBM Plex Mono** 400/500 (`@fontsource/ibm-plex-mono`) solo en `.codigo`,
  `code` y `pre`: registros DNS, claves, tokens, contraseñas generadas,
  comandos y ejemplos de código. Distingue l, I y 1 u O y 0 cuando hay que
  copiar o teclear.
- `.valor` ya no cambia de familia: solo activa las cifras de ancho fijo para
  que cifras, fechas y recuentos no bailen en columna.

### Hierarchy

| Rol | Clase | Tamaño | Peso |
|---|---|---|---|
| Título de página | `.titular text-2xl sm:text-3xl` | 24 / 28 px | 650 |
| Título de diálogo | `text-lg` | 18 px | 600 |
| Título de tarjeta | `text-md` | 16 px | 600 |
| Cuerpo | `text-base` | 15 px | 400 |
| Secundario, ayudas | `text-sm` | 13 px | 400 |
| Etiqueta de campo o de columna | `.rotulo` | 13 px | 500, `tinta-2` |
| Cifra destacada | `.valor text-2xl` | 24 px | 600 |

### Named Rules

- **Frases, no versalitas.** Etiquetas, grupos de navegación y cabeceras de
  columna van en minúscula inicial y sin espaciado extra.
- **La monoespaciada se gana.** Solo para lo que el usuario copia o teclea.
  Correos, fechas, nombres y cifras van en Figtree.

## Layout

- Escritorio (≥ 1024 px): barra lateral verde fija de 240 px (64 px plegada); contenido a la derecha, con un ancho máximo de 72 rem y márgenes de
  32 px (48 px desde xl).
- Móvil: barra superior verde y fija con la marca y, a la derecha, el botón de menú; la navegación se abre en un cajón modal. Margen
  lateral de 16 px y nunca desplazamiento horizontal.
- Cada vista: cabecera de página (`Membrete`) → tarjetas (`Hoja`) en una o dos
  columnas, separadas 16 px. La búsqueda general y la ayuda son del marco
  (menú lateral y, en el móvil, barra superior), no de la vista.
- Las tablas se construyen con flex (nunca `<table>`): filas de 14 px de
  relleno vertical separadas por `regla`. En móvil las celdas secundarias se
  apilan llevándose su etiqueta; el identificador no se trunca.

### Named Rules

- **La página empieza por lo que es.** El título de página no va dentro de
  una caja ni sobre un fondo de color.
- **Un paso a la vez en el portal.** Columna estrecha (48 rem) y controles de
  44 px de alto en el móvil (`TACTIL`).

## Elevation & Depth

Dos niveles y nada más:

- `shadow-suave` (tarjetas, campos y botones secundarios a través de
  `shadow-boton`): separa del fondo sin que se note.
- `shadow-flotante`: lo que flota sobre la página (diálogo, cajón móvil,
  avisos emergentes).

### Shadow Vocabulary

- `--sombra-suave`: `0 1px 2px / 4 %` + `0 1px 3px / 3 %`.
- `--sombra-boton`: `0 1px 2px / 6 %`.
- `--sombra-flotante`: `0 12px 32px -8px / 18 %` + `0 2px 6px / 6 %`.

### Named Rules

- **Sin brillos ni cristal.** Nada de `backdrop-blur`, resplandores ni sombras
  de color.

## Shapes

- Controles y botones: 10 px (`rounded-lg`, `--radio-campo`). Tarjetas, portada de acceso y
  teselas: 16 px (`rounded-2xl`). Diálogos: 20 px. Lo común a todos los productos, en
  `docs/DISENO.md` del repositorio `NkrowOne/Nubimio`.
- Estados (`MarcaFondo`), etiquetas y contadores (`Contador`): 6 px (`rounded-chip`). Números de paso y avatar: círculo.
- Los iconos de estado son los rellenos de la escala única, de 14 px.

## Components

### Buttons

`Button` y, para enlaces con aspecto de botón, `estiloBoton(variante)` (nunca
un `<button>` dentro de un `<a>`). Altura de un campo (40 px con el ratón,
44 con el dedo), texto de 15 px en peso 500.

- `principal`: relleno de tinta (`marca`) con texto blanco. Una sola por zona (cabecera de página,
  diálogo o tarjeta con formulario).
- `perfil`: blanco con borde. Acciones secundarias.
- `plano`: solo texto. Terciarias y «Cerrar sesión».
- `peligro`: blanco con texto y borde rojos; se rellena de rojo tenue al pasar.

### Cards / Containers — `Hoja`

Tarjeta blanca con cabecera opcional (título de 16 px, contexto en `tinta-3`
y acciones a la derecha) separada por una línea `regla`. `flush` quita el
relleno para listas que van de borde a borde.

### Listas — `BarraLista` y `ColumnaOrden`

Toda lista (`ui/listas.tsx`) lleva dentro de su `Hoja` la barra, desde diez
filas: la búsqueda siempre a la vista y, a su derecha, los filtros y el orden,
que hasta 1280 px se guardan detrás de «Filtros» con el número de los que hay
puestos; un filtro puesto sigue a la vista, para ver qué recorta la lista y
quitarlo ahí mismo. La cabecera de columnas sale desde 1280 px y ordena al
pulsarla. Por debajo, cada fila se compone en dos o tres líneas: lo que la
identifica, lo que la sitúa y, a la derecha, su estado o su acción. Los datos
que van seguidos se separan con `EnLinea`: cada uno baja entero y ninguna línea
acaba en «·».

Pulsar la fila abre su ficha o la edita. A la vista queda como mucho una
acción, la más frecuente («Conectar», «Código»); las demás, y siempre
eliminar, en el menú «…» (`MenuFila`): lo que destruye algo no se repite en
cada fila. Si la lista va por grupos, lo que comparten (el dominio y su
cliente) está en el encabezado del grupo y no en cada fila. El filtro, la búsqueda y el orden van en la
dirección (`?q=`, `?orden=-alta`). La cabecera de la página solo dice cuántos
hay: la explicación se queda en el estado vacío.

### Inputs / Fields

`Input`, `Select` y `Textarea` (`ui/Field.tsx`): etiqueta `.rotulo` encima,
control de 40 px con el ratón y 44 con el dedo, letra de 15 y 16 px, con borde `regla-fuerte`, foco con borde `marca` y anillo de
3 px al 15 %, ayuda en `text-sm tinta-3` y error en rojo con el borde del
control también en rojo. `mono` pone el valor en `.codigo` para nombres de
servidor, IP o URL.

Los altos, la letra y el radio salen de `web/src/medidas.css` (`h-campo`,
`h-mini`, `min-h-campo`, `text-campo`): son los mismos valores que en la web de
Nubimio y en Skyway (Eduardo, 26-12-2026), y si cambia uno cambian los tres
ficheros. Ninguna pantalla escribe un alto propio en una casilla o un botón: lo
comprueba `server/test/web-medidas.test.ts`.

**La ficha.** Los datos de un formulario van juntos en una hoja, con el rótulo dentro de cada celda y rayas
finas entre ellas (`web/src/ficha.css`), igual que en la web de Nubimio y en Skyway. `FieldWrap` pone la clase
`celda`; una rejilla en la que todo son celdas se une sin hacer nada más. Las casillas con un botón al lado y
los filtros conservan su borde.

**Ninguna caja masiva.** Ni casillas, ni opciones, ni filas de lista con aire de más (Eduardo, 26-12-2026).
Lo mide `scripts/pantallas/cajas.mjs` en cada pantalla, con el mismo fichero en los tres repositorios.

**El tamaño según la pantalla.** Hasta 1920 px, el de siempre; de ahí a 2560 crece sin saltos hasta el
115 %, como con un zoom. Sale de la letra de `html` (`medidas.css`), así que una medida nueva va en `rem`,
nunca en píxeles (salvo bordes, sombras y filetes de hasta 3 px): lo comprueba la misma prueba.

### Navigation

Barra lateral verde: marca (`MarcaMailway`) y búsqueda (Ctrl K) arriba;
las medidas son las de Skyway y el panel de Nubimio (`docs/DISENO.md` de Nubimio, «El menú lateral») y se cambian a la vez;
se pliega a 64 px con el botón de la cabecera, y cada navegador lo recuerda;
grupos con título de 12 px en `tinta-3` (el primero, sin título); elementos de 32 px (40 en el cajón del
móvil) con icono de línea de 16 px en `tinta-3`; el activo con fondo
`marca-claro`, blanco, texto e icono en verde, peso 600 y el cursor tras su nombre; el hover es `mesa`, para no confundirse con
el activo. El recuento de avisos es un `Contador` rojo. Al pie, el panel de Nubimio, nombre, rol, ayuda,
el botón de aspecto y «Cerrar sesión». El logotipo de Nubimio va en la cabecera, tras el nombre: «Mailway / de nubimio_».

La administración se organiza alrededor del cliente: un primer grupo sin título (Resumen, Avisos y Entregabilidad),
«Clientes» (Clientes y Planes), «Todos los clientes» (los mismos listados sin
filtrar, para buscar en toda la instancia) y «Administración». La ficha del
cliente (`/clientes/:id/…`) reúne su trabajo en **pestañas que son rutas**
(`ui/PestanasRuta.tsx`): Resumen, Puesta en marcha, Dominios, Buzones, Alias,
Usuarios, Correo web, API, Formularios y Actividad. Cada pestaña es la vista
completa de siempre con `clienteFijo`, que oculta el selector y la columna de
cliente y cambia el `Membrete` por una línea de recuentos con la acción a la
derecha. Pestañas de 36 px, 8 px de radio; la activa en tinta tenue con
texto de marca, peso 600 y una barra de cursor de 3 px debajo; recuento en `tinta-3`, sin píldora. En el móvil la tira se
desplaza dentro de su marco, nunca la página, y se desvanece por el borde por el que sigue. Mientras se está en la ficha,
«Clientes» sigue activo en la barra lateral.

**Ajustes** usa las mismas pestañas, una por tema (`lib/ajustes.ts`): General,
Servidor de correo, Correo web, Autoconfiguración, Traefik y Datos de tráfico.
Cada una pide solo sus datos y «Buscar en el panel» lleva directamente a ella.
Al salir se oculta sin desmontarse: lo escrito sin guardar sigue ahí al volver. Un
`Dialogo` se retira con su pestaña (`PestanaVisible`).

### Signature Component — `Tesela` y `Vacio`

`Tesela` es el único adorno del sistema: icono de lucide de 22 px (trazo 1.75)
en tinta, dentro de un cuadrado de 48 px y 16 px de radio en tinta tenue. `Vacio` la pone encima del título del estado vacío, con una frase que
orienta al siguiente paso y, si existe, la acción que lo resuelve. `icono` es
obligatorio y cada vista pasa el de lo que falta:

| Vista | Icono |
|---|---|
| Clientes | `Building2` |
| Dominios, «primero se necesita un dominio» | `Globe` |
| Buzones | `Inbox` |
| Alias | `Forward` |
| API de envío (claves) | `KeyRound` |
| Últimos envíos | `Send` |
| Formularios | `FormInput` |
| Correo web (direcciones web propias) | `AppWindow` |
| Tokens de gestión | `Cable` |
| Cuenta de Cloudflare | `Cloud` |
| Planes | `ClipboardList` |
| Actividad | `History` |
| Avisos | `BellRing` |
| Servidor de correo, IP | `Server` |
| Usuarios del cliente | `UserRound` |
| Contraseñas de aplicación (portal) | `Smartphone` |
| Llaves de acceso (panel y portal) | `FingerprintPattern` |
| Búsqueda sin resultados | `SearchX` |
| Comprobación incompleta / sin pendientes | `CircleDashed` / `CircleCheck` |

### Signature Component — `MarcaMailway`

La «m_», «Mailway» en grande y «de Nubimio» debajo. Es la marca del panel de gestión:
menú, barra del móvil, acceso y puesta en marcha. La letra y el guion tienen las medidas
del logotipo «n_» de Nubimio (Eduardo, 26-12-2026), como la «s_» de Skyway. En el menú y en
la barra del móvil van sueltos, en blanco sobre el verde; en el acceso (`grande`), dentro del
cuadrado verde. El icono de la pestaña es la misma «m_» más gruesa, para leerse a 16 px. Se lee
«Mailway, de Nubimio» y lleva `translate="no"`.

### Signature Component — `Logotipo`

La firma de Nubimio, para lo que ve el titular de un buzón: el portal, la
bienvenida y los enlaces de configuración.

La palabra «nubimio_» de Nubimio y, al lado, «Mailway» en texto (peso 500,
`tinta-2`). Las letras van en `currentColor` (tinta; blanco sobre noche) y el
guion, en cian `#0bb5d8` y sin radio. Se
lee «Nubimio Mailway» (`role="img"`) y lleva `translate="no"`.

- **Tamaños**: palabra de 22 px de alto (30 px en `tamano="grande"`, en las
  portadas). `producto={false}` deja solo la palabra.
- **Variante compacta** (`LogotipoAvatar`): círculo noche con la «n» blanca y
  el guion cian, para donde solo cabe un icono; es el mismo dibujo del favicon.
- **Fuente**: los trazados de `docs/marca/nubimio.svg` (`nubimio-blanco.svg`
  para fondos noche, `nubimio-avatar.svg` para el avatar); `docs/marca/README.md`
  dice cuál es el vigente.
- **Nombre de la instancia**: el panel siempre se firma con `MarcaMailway`;
  el nombre de la instancia (`brandName`) se ve en los textos que lo nombran y
  en el título de la pestaña, no junto al logotipo.
- **No se hace**: recolorear el guion, darle radio, separar la palabra del
  guion, añadir sombras, degradados o contornos, ni sustituirlo por iniciales.

### `Membrete` (cabecera de página)

Título de página, una línea de contexto en `tinta-2` y las acciones a la
derecha (debajo en móvil). Sin caja, sin fondo y sin ilustración.

### `Medida` + `CabeceraMedidas`

Fila de comprobación: concepto, valor actual (18 px, peso 600), valor
esperado y estado. La cabecera de columnas (Comprobación · Valor · Esperado ·
Estado) va sobre `hoja-2` y se oculta cuando la tarjeta es estrecha; entonces
cada celda lleva su etiqueta («Esperado: …»). Las filas se ordenan por estado:
lo que necesita atención primero.

### `Escala`

Barra de uso de 8 px con extremos redondeados sobre `hoja-3`: verde hasta el
80 %, ámbar desde el 80 % y roja por encima del límite (o al alcanzarlo con
`limiteEsFuera`). Con `llenoEsNormal` (lo que se paga por unidades) sigue verde
hasta el límite y pasa a ámbar por encima.

### `Muestra` y `BotonCopiar`

Bloque embutido (`hoja-2`, borde `regla`, 8 px) con etiqueta y botón «Copiar»
arriba y el valor debajo en monoespaciada. El botón dice «Copiado» solo si la
copia ha funcionado; si no, deja el texto seleccionado y lo anuncia.
Un registro DNS (`DatosRegistro`) lleva un botón en el nombre y otro en el
valor: el proveedor los pide por separado.

### `Dialogo`

`<dialog>` modal de 520 px (720 px el amplio), 20 px de radio, título de
18 px, aspa a la derecha, velo de tinta al 40 % y botonera fija al pie. Con un
secreto de una sola vez pregunta antes de cerrarse.

### Estados — `Cargando`, `Vacio`, `AvisoError`

- `Cargando`: aro de 24 px que gira (`marca` sobre `marca` al 18 %) con el
  texto de lo que se espera («Cargando tu buzón…»). Aparece con 160 ms de
  retraso para no parpadear.
- `Vacio`: tesela + título + frase con el siguiente paso + acción.
- `AvisoError`: banda roja tenue con borde rojo, el problema en una frase y
  «Reintentar» cuando se puede repetir.
- Avisos emergentes (`ui/toast.tsx`): tarjeta flotante con un círculo de
  estado (marca o aspa) y el texto; abajo a la derecha.

### Motion

Corto y funcional: fundido de 160 ms al cambiar de vista, entrada de 200 ms de
diálogos y avisos, cajón móvil en 220 ms y el giro del aro de carga. Con
`prefers-reduced-motion` todo se detiene.

### Superficies del navegador

Favicon: el cuadrado verde con «m_». El del correo web es el avatar de Nubimio
(`deploy/roundcube/mailway_theme/favicon.svg` y su copia de Bulwark).
`favicon.ico` sale de `web/public/favicon.svg`; `apple-touch-icon.png` e
`icon-192.png` / `icon-512.png`, del logotipo (`MarcaMailway`). Título del
documento: «Mailway · Nubimio».

`theme-color` es el fondo de la página en la portada y el portal, y el verde del
menú dentro del panel, a juego con la barra superior (`colorDeFondo`). Barras de desplazamiento
finas en `tinta` al 24 %.

### Portal del titular

Barra blanca con el logotipo y «Cerrar sesión»; debajo,
título, dirección del buzón y tarjetas en una columna. Selector de
dispositivo con botones de 8 px de radio; pasos numerados con círculos en
tinta tenue.

Las dos entradas viven en la misma dirección y son a propósito distintas,
para que nadie las confunda:

- **Panel de gestión** (`/login`): dos columnas en escritorio, el formulario
  a la izquierda sobre blanco (distintivo «Panel de gestión», «Accede al
  panel») y, a la derecha, un panel de gestión dibujado sobre el verde
  del menú (`IlustracionPanel`); en el móvil, solo el formulario.
  Con la cuenta Nubimio exigida a los clientes, el formulario son hasta
  tres puertas separadas por reglas, de más a menos frecuente, cada una con una
  línea que dice para quién es: el botón `principal` «Accede con tu cuenta
  Nubimio», el enlace con aspecto de botón `perfil` «Accede a tu correo»
  (hacia «Mi buzón») y, plegado en un `<details>` y solo si queda
  alguien que lo use, «Acceso con la contraseña de este panel», con el correo, la contraseña y la llave de
  acceso. Si el servidor responde que ese usuario accede con la cuenta, el
  aviso (banda ámbar) aparece sobre el botón de la cuenta, que recibe el
  foco, y el plegado se cierra.
- **Mi buzón** (`/mi-buzon`): tarjeta centrada de 24 px de radio con un
  ordenador y un móvil dibujados (`IlustracionBuzon`), distintivo «Tu
  correo», título «Mi buzón» y botón «Acceder», sobre el papel.

Cada una enlaza a la otra, las dos dejan ver la contraseña y las
ilustraciones (`components/Portadas.tsx`) son solo formas, sin texto.

### Bienvenida y puesta en marcha

`/bienvenida/:token` sigue el marco del portal (fuera del panel): marca,
saludo con el nombre del cliente, los pasos que vienen en una lista numerada
y la tarjeta «Crea tu acceso». `/puesta-en-marcha` vive dentro del panel del
cliente: lista de pasos a la izquierda desde 1280 px (arriba, una barra
compacta «Paso N de 5» con círculos) y, a la derecha, un paso cada vez con su
porqué en una frase, una acción principal y «Saltar por ahora» donde el paso
es opcional. El estado sale del servidor: se retoma donde se dejó.
«Tu equipo» es también la lista de buzones con el estado de su configuración:
en rojo los que aún no la han recibido ni abierto (y el paso, en el índice),
en ámbar los enviados sin terminar y en verde los configurados. Desde cada
fila se envía la configuración por correo (diálogo con un correo de destino
por persona), se copia el enlace o se marca a mano; «Añadir buzones», en la
cabecera, lleva siempre a ese paso con el alta abierta.

### Webmail

`deploy/roundcube/mailway_theme/` (`mailway.css`, `iconos.css`, `vacio.html`)
traslada a Elastic los tokens del panel, con la marca de Nubimio: fondo de
papel, lista y lectura en paneles blancos de 16 px de radio, carpetas y
secciones en píldora, «Redactar» como botón de tinta con texto blanco, barras
de herramientas solo con iconos de Lucide (los del panel) y el cian solo como
cursor: el guion del logotipo y la marca de «aquí estás» del carril, nunca un
texto ni la única señal. Los campos tienen fondo propio y borde visible
(también al redactar) y el logotipo del menú va en su recuadro, separado de
«Redactar». El modo oscuro usa la paleta «noche» de la marca, con el botón
principal claro y la tinta encima, y el editor HTML también en oscuro. Letra
del sistema; nada se carga de fuera. En el webmail general no aparece
«Ofrecido por», que sí llevan los webmails de marca de los clientes.

La dirección general tiene su propia pantalla (`deploy/bulwark/nginx/acceso/`):
dos columnas, con un correo dibujado más completo (ventana, teléfono y aviso de
mensaje nuevo, sin nada legible), Figtree y el cursor cian en el campo en el que
se escribe. Manda el formulario: el dibujo ocupa un tercio, pequeño y tenue, y
la tarjeta (440 px, relleno de 40) va en el centro exacto de la zona clara, con
«Mi buzón» en su mismo eje. Hasta tableta no lleva dibujo.

En los webmail de marca, el acceso es la misma pantalla en Roundcube y en Bulwark
(`deploy/bulwark/nginx/bienvenida/tema.css`, «Pantalla de acceso»). En
escritorio, dos columnas: un panel con la noche plana, el logotipo «nubimio_»
y una bandeja de entrada dibujada, y la tarjeta del formulario sobre el papel.
Hasta tableta, una columna: la marca arriba y la tarjeta, sin filo, con 24 px
de radio y una sombra larga, sobre un cielo que baja de la noche al papel (a
la mesa de la noche en modo oscuro). Ese cielo
sustituye a la franja oscura cortada en recto, usa solo los tonos de la
noche y nunca el cian. Con «más contraste» o colores forzados desaparece y
queda la superficie lisa.

Al leer un mensaje, el texto seleccionado se pinta en un cian claro con la
tinta encima (un cian hondo con texto blanco en modo oscuro): es «lo elegido»,
y un color opaco se ve igual sobre el papel, sobre la noche y sobre la hoja
blanca de los mensajes HTML. Esa hoja usa siempre la paleta clara, también en
modo oscuro, y los enlaces del cuerpo van subrayados. Las casillas sin marcar
llevan fondo y borde de campo; marcadas, el relleno del botón principal con la
marca en el color contrario.

## Do's and Don'ts

### Do:

- **Do** empezar cada vista con `Membrete` y repartir el contenido en `Hoja`.
- **Do** pasar a `Vacio` el icono de lo que falta y escribir una frase que
  diga cuál es el siguiente paso; si se puede resolver ahí, añadir la acción.
- **Do** declarar carga (`Cargando`), vacío (`Vacio`) y error (`AvisoError`,
  con `onRetry` si se puede repetir) en cada vista.
- **Do** usar `estiloBoton` para los enlaces con aspecto de botón.
- **Do** poner en `.codigo` (o en una `Muestra`) todo lo que se copia o se
  teclea tal cual, y en `.valor` las cifras en columna.
- **Do** escribir en español de España, de tú y con registro profesional:
  «Comprobar de nuevo», «Necesita atención», «Crea una clave para…».
- **Do** mantener el foco visible en tinta y el contraste AA.
- **Do** subrayar los enlaces: la tinta no los distingue del texto.

### Don't:

- **Don't** volver a la estética de laboratorio: reglas con marcas,
  cuadrículas de fondo, versalitas espaciadas, monoespaciada para correos o
  fechas, ni vocabulario de instrumento («medir», «medición», «rango»,
  «midiendo») en la interfaz.
- **Don't** poner cabeceras oscuras, degradados (salvo el cielo del acceso al
  webmail, ver «Webmail»), ilustraciones 3D, brillos, cristal esmerilado,
  bordes con degradado, emojis, iconos de chispa ni titulares
  grandilocuentes.
- **Don't** usar un color distinto de la tinta para destacar, ni el cian como
  texto, relleno de botón o única señal; ni la tinta para calificar un dato.
- **Don't** poner dos acciones principales en la misma zona.
- **Don't** usar `<table>`, recortar identificadores con elipsis en móvil ni
  permitir desplazamiento horizontal.
- **Don't** usar `break-all` en direcciones, dominios o URL dentro de una
  frase: `[overflow-wrap:anywhere]` las corta solo cuando no caben (con
  `break-all` se parten aunque quepan en la línea siguiente, «htt p://»).
- **Don't** escribir un color a mano: el panel tiene dos aspectos y solo los tokens cambian.
- **Don't** usar el verde del menú fuera del menú, la barra del móvil y el icono.
