# Kit de marca de Nubimio para los paneles (Skyway y Mailway)

Fuente de verdad: repo Nubimio (`src/components/sitio/Marca.astro`, `src/styles/global.css`, `DESIGN.md`).
Dirección vigente: v14 «Papel y cursor».

## Ficheros de esta carpeta

- `nubimio.svg`: palabra «nubimio_» (viewBox `0 0 4137 874`), letras `#131928`, guion `#0bb5d8`.
  Para un componente React, copia los `d` de los `<path>` y pinta las letras con `fill="currentColor"`;
  el guion es `<rect x="3667" y="741" width="470" height="133" fill="#0bb5d8"/>` SIN radio.
- `nubimio-blanco.svg`: igual con letras blancas (para fondos noche).
- `nubimio-avatar.svg` / `favicon.svg`: círculo noche con la «n» blanca y el guion cian (iconos, favicon).
- `favicon.ico`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`.


## Letra

Figtree variable, del paquete npm `@fontsource-variable/figtree` versión exacta `5.3.0`
(OFL 1.1, «2022 The Figtree Project Authors»). Alojada en la propia app (nada de Google Fonts).
`font-family: 'Figtree Variable', system-ui, sans-serif`.
Pesos: 700 titulares, 600 botones, 500 etiquetas y enlaces, 400 texto. Sin mayúsculas forzadas ni
espaciado entre letras.

## Color (valores exactos)

| Uso | Valor |
|---|---|
| Papel (fondo de página) | `#f4f4f7` |
| Blanco (tarjetas) | `#ffffff` |
| Pozo (hundido, pastillas de estado) | `#e9eaf0` |
| Raya (líneas) | `#dcdfe6` |
| Tinta (texto, botón principal) | `#131928` |
| Tinta 2 (texto secundario) | `#4b5264` |
| Tinta 3 (texto terciario) | `#5f6676` |
| Borde de campo | `#7a8193` |
| Botón encima (hover del botón de tinta) | `#2a3349` |
| Noche (fondos oscuros de software) | `#131928`, `#1b2234`, `#242c41`; raya `#2d364b`; texto `#f4f4f7` y `#a7aebe` |
| Cursor (cian) | `#0bb5d8` |
| Error | `#b42318` (sobre noche `#ff7a6e`) |

Reglas:

1. El cian `#0bb5d8` es SOLO el cursor: el guion del logo y la marca de «aquí estás / lo elegido»
   (por ejemplo, la entrada activa del menú). Sobre fondo claro nunca es color de texto ni la única
   señal (contraste 2,2:1). Pocos a la vista.
2. El botón principal es tinta (`#131928`) con texto blanco; al pasar, `#2a3349`. Peso 600.
3. Plano: separa por tono y espacio; sin degradados ni cristal.
4. Radios: campos y ventanas 12 px, filas 16 px, tarjetas 20 px, pastillas 999 px. El guion del
   logo nunca lleva radio.
5. Foco visible siempre; objetivos táctiles de 44 px; movimiento solo `transform`/`opacity` y
   respetando `prefers-reduced-motion`.
6. `translate="no"` en «Nubimio», «Skyway» y «Mailway».

## Cómo se firma cada panel

Logotipo «nubimio_» + nombre del producto al lado, en texto, peso 500, color tinta 2:
«nubimio_  Skyway» y «nubimio_  Mailway». El nombre accesible es «Nubimio Skyway» / «Nubimio Mailway».
El título del navegador: «Skyway · Nubimio» / «Mailway · Nubimio».
