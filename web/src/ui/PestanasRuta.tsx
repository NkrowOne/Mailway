import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { NavLink, useLocation } from 'react-router-dom';

export interface PestanaRuta {
  /** Ruta relativa a la vista que contiene las pestañas ('' para la primera). */
  to: string;
  label: string;
  /** Recuento junto al nombre («Buzones 12»); sin él, solo el nombre. */
  cuenta?: number;
}

/** Ancho del borde desvanecido, en px. */
const DESVANECIDO = 24;

/**
 * Desvanece el borde por el que la tira sigue. Cortada en seco, la pestaña
 * vecina deja media letra suelta y no se ve que hay más.
 */
function useDesvanecido(tira: RefObject<HTMLElement>): CSSProperties | undefined {
  const [borde, setBorde] = useState('');
  const medir = useCallback(() => {
    const el = tira.current;
    if (!el) return;
    const izquierda = el.scrollLeft > 2;
    const derecha = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setBorde(`${izquierda ? 'i' : ''}${derecha ? 'd' : ''}`);
  }, [tira]);

  useEffect(() => {
    const el = tira.current;
    if (!el) return;
    el.addEventListener('scroll', medir, { passive: true });
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    return () => {
      el.removeEventListener('scroll', medir);
      observador.disconnect();
    };
  }, [tira, medir]);

  // Sin lista de dependencias: los recuentos llegan después, ensanchan el
  // contenido y ningún observador avisa de eso. Si no cambia, no repinta.
  useEffect(medir);

  if (!borde) return undefined;
  const inicio = borde.includes('i') ? `transparent, #000 ${DESVANECIDO}px` : '#000';
  const fin = borde.includes('d') ? `#000 calc(100% - ${DESVANECIDO}px), transparent` : '#000';
  const mascara = `linear-gradient(to right, ${inicio}, ${fin})`;
  return { maskImage: mascara, WebkitMaskImage: mascara };
}

/**
 * Pestañas que son rutas: cada sección tiene su dirección, se puede enlazar
 * y el botón «Atrás» vuelve a la anterior. Por eso son enlaces dentro de un
 * <nav> (con `aria-current`) y no un `tablist`, que es para paneles que se
 * alternan sin cambiar de página (ver `Pestanas`).
 *
 * En el móvil la tira se desplaza en horizontal dentro de su propio marco,
 * nunca la página; desde `sm` las pestañas que no caben pasan a otra línea.
 */
export function PestanasRuta({ pestanas, etiqueta }: { pestanas: PestanaRuta[]; etiqueta: string }) {
  const tira = useRef<HTMLUListElement>(null);
  const { pathname } = useLocation();
  const desvanecido = useDesvanecido(tira);

  // La pestaña activa siempre a la vista: al llegar por un enlace a la última
  // sección, en el móvil quedaría fuera del borde de la tira.
  useEffect(() => {
    const ul = tira.current;
    const activa = ul?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!ul || !activa || ul.scrollWidth <= ul.clientWidth) return;
    const inicio = activa.offsetLeft;
    const fin = inicio + activa.offsetWidth;
    // Con el margen del desvanecido, que si no taparía parte de su nombre.
    const margen = DESVANECIDO + 4;
    if (inicio < ul.scrollLeft + margen) ul.scrollLeft = Math.max(0, inicio - margen);
    else if (fin > ul.scrollLeft + ul.clientWidth - margen) ul.scrollLeft = fin - ul.clientWidth + margen;
  }, [pathname]);

  return (
    <nav aria-label={etiqueta} className="mb-5 border-b border-regla pb-2 sm:mb-6">
      {/* El relleno de 4 px deja sitio al anillo de foco, que el desplazamiento recortaría. */}
      <ul ref={tira} style={desvanecido} className="relative -mx-1 flex gap-0.5 overflow-x-auto p-1 sm:flex-wrap sm:overflow-visible">
        {pestanas.map((p) => (
          <li key={p.to} className="shrink-0">
            <NavLink
              to={p.to}
              end
              className={({ isActive }) =>
                `relative flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-base transition-colors duration-150 ${
                  isActive
                    ? 'bg-marca-claro font-semibold text-marca'
                    : 'text-tinta-2 hover:bg-hoja-3 hover:text-tinta'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {/* «Aquí estás»: el cursor de la marca bajo la pestaña, sin radio. */}
                  {isActive && <span aria-hidden className="absolute inset-x-2.5 bottom-0 h-[0.1875rem] bg-cursor" />}
                  {p.label}
                  {p.cuenta !== undefined && (
                    <span className="valor text-sm font-normal text-tinta-3">{p.cuenta}</span>
                  )}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
