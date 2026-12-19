# Marca gráfica

## Vigente: Nubimio

El panel, «Mi buzón» y las pantallas de acceso se firman «nubimio_ Mailway»:
la palabra de Nubimio y, al lado, el nombre del producto en texto. Las reglas
completas (color, letra, radios, cómo se firma cada panel) están en
[MARCA-NUBIMIO.md](MARCA-NUBIMIO.md), copia del kit de marca de Nubimio; el
resumen para la interfaz, en [DESIGN.md](../../DESIGN.md).

| Fichero | Uso |
|---|---|
| `nubimio.svg` | Palabra «nubimio_» con letras de tinta (`#131928`), sobre fondo claro. |
| `nubimio-blanco.svg` | La misma, con letras blancas, sobre fondo noche. |
| `nubimio-avatar.svg`, `nubimio-avatar.png` | Círculo noche con la «n» y el guion cian: donde solo cabe un icono. |

El favicon, el icono de la pantalla de inicio y los de 192 y 512 px están en
`web/public/` y salen del mismo dibujo. El componente `Logotipo` de
`web/src/ui/kit.tsx` repite los trazados de `nubimio.svg` en línea, con las
letras en `currentColor`.

## Retirada: el sobre-M de Mailway

`mailway.svg`, `mailway-oscuro.svg` y `mailway-isotipo.svg` son el logotipo
anterior (un sobre en forma de M sobre una tesela verde petróleo, con la
palabra en Outfit). Ya no se usa en el panel. Se conservan mientras
`deploy/roundcube/mailway_theme/` siga usándolos; no los uses en piezas
nuevas.
