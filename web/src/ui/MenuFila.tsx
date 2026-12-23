import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { estiloBoton } from './Button';

export interface AccionFila {
  texto: string;
  icono?: ReactNode;
  onClick: () => void;
  /** Elimina o retira algo: en rojo. */
  peligro?: boolean;
}

/** Las dos acciones que comparte casi toda lista. */
export function accionesDeFila({ editar, eliminar }: { editar: () => void; eliminar: () => void }): AccionFila[] {
  return [
    { texto: 'Editar', icono: <Pencil className="h-4 w-4 text-tinta-3" aria-hidden />, onClick: editar },
    { texto: 'Eliminar', icono: <Trash2 className="h-4 w-4" aria-hidden />, onClick: eliminar, peligro: true },
  ];
}

/** Separación entre el botón y su menú, y margen con el borde de la ventana. */
const HUECO = 6;

/**
 * Las acciones poco frecuentes de una fila, detrás de «…». Lo que destruye
 * algo no se repite en cada fila de la lista, y no se pulsa por error.
 *
 * El menú se pinta en el <body>, con posición fija: dentro de la tarjeta lo
 * recortaría su `overflow`, y en la última fila no cabría.
 */
export function MenuFila({ de, acciones, className = '' }: {
  /** De qué son las acciones, con su preposición («de ventas@…», «del plan Básico»), para lectores de pantalla. */
  de: string;
  acciones: AccionFila[];
  className?: string;
}) {
  const [abierto, setAbierto] = useState(false);
  const [sitio, setSitio] = useState<{ top: number; right: number } | null>(null);
  const boton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const cerrar = useCallback((devolverFoco: boolean) => {
    setAbierto(false);
    setSitio(null);
    if (devolverFoco) boton.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!abierto || !boton.current || !menu.current) return;
    const ancla = boton.current.getBoundingClientRect();
    const alto = menu.current.offsetHeight;
    const cabeDebajo = window.innerHeight - ancla.bottom >= alto + HUECO * 2;
    setSitio({
      top: cabeDebajo || ancla.top < alto + HUECO * 2 ? ancla.bottom + HUECO : ancla.top - alto - HUECO,
      right: Math.max(HUECO, document.documentElement.clientWidth - ancla.right),
    });
  }, [abierto]);

  // El foco entra al colocarse: antes el menú aún está oculto y no lo admite.
  useEffect(() => {
    if (sitio) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [sitio]);

  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: PointerEvent) => {
      const destino = e.target as Node;
      if (!menu.current?.contains(destino) && !boton.current?.contains(destino)) cerrar(false);
    };
    // Con posición fija, el menú no sigue a su fila: al desplazarse, se cierra.
    const alMover = () => cerrar(false);
    window.addEventListener('pointerdown', fuera, true);
    window.addEventListener('scroll', alMover, true);
    window.addEventListener('resize', alMover);
    return () => {
      window.removeEventListener('pointerdown', fuera, true);
      window.removeEventListener('scroll', alMover, true);
      window.removeEventListener('resize', alMover);
    };
  }, [abierto, cerrar]);

  function alTeclear(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      cerrar(true);
      return;
    }
    const entradas = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const actual = entradas.indexOf(document.activeElement as HTMLElement);
    const destino = { ArrowDown: actual + 1, ArrowUp: actual - 1, Home: 0, End: -1 }[e.key];
    if (destino === undefined || entradas.length === 0) return;
    e.preventDefault();
    entradas.at(destino % entradas.length)?.focus();
  }

  return (
    <>
      <button
        ref={boton}
        type="button"
        aria-label={`Más acciones ${de}`}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-controls={abierto ? id : undefined}
        onClick={() => (abierto ? cerrar(false) : setAbierto(true))}
        className={estiloBoton('plano', `zona-tactil w-9 shrink-0 !px-0 aria-expanded:bg-hoja-3 aria-expanded:text-tinta ${className}`)}
      >
        <Ellipsis className="h-4 w-4" aria-hidden />
      </button>
      {abierto &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={`Acciones ${de}`}
            onKeyDown={alTeclear}
            style={sitio ?? { top: 0, right: 0, visibility: 'hidden' }}
            className="menu-entrada fixed z-50 min-w-48 rounded-xl border border-regla bg-hoja p-1 shadow-flotante"
          >
            {acciones.map((a) => (
              <button
                key={a.texto}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  // El foco vuelve al botón antes de abrir el diálogo, que al cerrarse se lo devuelve.
                  cerrar(true);
                  a.onClick();
                }}
                className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-base -outline-offset-2
                  transition-colors duration-100 [@media(pointer:coarse)]:min-h-11 ${
                    a.peligro ? 'text-fuera hover:bg-fuera-fondo focus-visible:bg-fuera-fondo' : 'text-tinta hover:bg-hoja-2 focus-visible:bg-hoja-2'
                  }`}
              >
                {a.icono}
                {a.texto}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
