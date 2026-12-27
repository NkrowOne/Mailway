import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button } from './Button';

/*
  Primitivas del panel.

  Reglas del sistema (DESIGN.md):
  - Tarjetas blancas con borde fino y sombra mínima sobre el fondo claro.
  - La tinta de Nubimio orienta (acción principal, navegación, foco); los
    colores de estado solo califican un dato. Nada de color decorativo.
  - Cifras con ancho fijo (.valor); lo que se copia tal cual, en
    monoespaciada (.codigo).
*/

/* ------------------------------- Hoja ------------------------------------- */

/**
 * Tarjeta de contenido: fondo blanco, borde fino, esquinas suaves y una
 * cabecera con título, contexto y acciones.
 */
export function Hoja({
  title,
  meta,
  actions,
  children,
  className = '',
  flush = false,
}: {
  title?: ReactNode;
  /** Línea de contexto a la derecha del título (fecha de medición, recuento). */
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section
      className={`hoja-panel min-w-0 overflow-hidden rounded-2xl border border-regla bg-hoja ${className}`}
    >
      {(title || actions) && (
        <header className="regla-cabecera flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            {typeof title === 'string' ? (
              <h2 className="text-md font-semibold text-tinta">
                {title}
              </h2>
            ) : (
              title
            )}
            {meta && <span className="min-w-0 text-sm text-tinta-3 [overflow-wrap:anywhere]">{meta}</span>}
          </div>
          {/* Sin shrink-0: en el móvil, si las acciones no caben en una línea,
              se reparten en varias en vez de salirse de la tarjeta. */}
          {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={flush ? '' : 'p-4'}>{children}</div>
    </section>
  );
}

/**
 * La misma tarjeta, plegada: solo se ve su título (y su recuento en `meta`)
 * hasta pulsarla. Con `ancla`, un enlace a `#ancla` o llegar a la página con
 * ese fragmento la abre: nadie va a parar a una tarjeta cerrada.
 */
export function HojaPlegable({
  title,
  meta,
  children,
  flush = false,
  ancla,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  ancla?: string;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!ancla) return;
    const abrir = () => {
      if (ref.current) ref.current.open = true;
    };
    const alCambiar = () => {
      if (window.location.hash === `#${ancla}`) abrir();
    };
    // Si el fragmento ya está en la dirección, el enlace no lanza `hashchange`.
    const alPulsar = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(`a[href$="#${ancla}"]`)) abrir();
    };
    alCambiar();
    window.addEventListener('hashchange', alCambiar);
    document.addEventListener('click', alPulsar);
    return () => {
      window.removeEventListener('hashchange', alCambiar);
      document.removeEventListener('click', alPulsar);
    };
  }, [ancla]);
  return (
    <details ref={ref} className="hoja-panel group min-w-0 overflow-hidden rounded-2xl border border-regla bg-hoja">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 marker:hidden">
        <h2 className="flex min-w-0 grow flex-wrap items-baseline gap-x-3 text-md font-semibold text-tinta">
          {title}
          {meta && <span className="min-w-0 text-sm font-normal text-tinta-3 [overflow-wrap:anywhere]">{meta}</span>}
        </h2>
        <span aria-hidden className="text-tinta-3 transition-transform duration-150 group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className={`border-t border-regla ${flush ? '' : 'p-4'}`}>{children}</div>
    </details>
  );
}

/* ------------------------------ Veredicto --------------------------------- */

export type Veredicto = 'normal' | 'vigilar' | 'fuera' | 'curso' | 'sin-dato';

const veredictoTexto: Record<Veredicto, string> = {
  normal: 'Correcto',
  vigilar: 'Revisar',
  fuera: 'Necesita atención',
  curso: 'En curso',
  'sin-dato': 'Sin datos',
};

/*
 * La escala única de estados (Diseño, 25-12): los mismos tonos, con su icono,
 * que en el resto de Nubimio. El gris queda para lo inactivo, anulado o sin
 * empezar.
 */
const veredictoFondo: Record<Veredicto, string> = {
  normal: 'bg-normal-fondo text-normal',
  vigilar: 'bg-vigilar-fondo text-vigilar',
  fuera: 'bg-fuera-fondo text-fuera',
  curso: 'bg-curso-fondo text-curso',
  'sin-dato': 'bg-hoja-3 text-tinta-2',
};

/** El icono, un paso más vivo que la palabra: es lo que se ve de lejos. */
const veredictoVivo: Record<Veredicto, string> = {
  normal: 'text-normal-vivo',
  vigilar: 'text-vigilar-vivo',
  fuera: 'text-fuera-vivo',
  curso: 'text-curso-vivo',
  'sin-dato': 'text-tinta-3',
};

const veredictoTrazo: Record<Veredicto, string> = {
  normal: 'M8 .75a7.25 7.25 0 1 0 0 14.5A7.25 7.25 0 0 0 8 .75Zm3.9 5.2-4.4 5.1a.9.9 0 0 1-1.3.06L4.1 9.05a.9.9 0 0 1 1.25-1.3l1.43 1.38 3.76-4.36a.9.9 0 0 1 1.36 1.18Z',
  vigilar: 'M6.6 1.7a1.6 1.6 0 0 1 2.8 0l5.8 10.5a1.6 1.6 0 0 1-1.4 2.4H2.2a1.6 1.6 0 0 1-1.4-2.4ZM8 5a.9.9 0 0 0-.9.9v3a.9.9 0 0 0 1.8 0v-3A.9.9 0 0 0 8 5Zm0 5.9a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
  curso: 'M8 .75a7.25 7.25 0 1 0 0 14.5A7.25 7.25 0 0 0 8 .75ZM8 3.6a.9.9 0 0 1 .9.9v3.1l2 1.5a.9.9 0 0 1-1.1 1.45L7.46 8.8a.9.9 0 0 1-.36-.72V4.5A.9.9 0 0 1 8 3.6Z',
  fuera: 'M5.3.9h5.4l4.4 4.4v5.4l-4.4 4.4H5.3L.9 10.7V5.3Zm.5 3.6a.9.9 0 0 0-1.3 1.3L6.7 8l-2.2 2.2a.9.9 0 0 0 1.3 1.3L8 9.3l2.2 2.2a.9.9 0 0 0 1.3-1.3L9.3 8l2.2-2.2a.9.9 0 0 0-1.3-1.3L8 6.7Z',
  'sin-dato': 'M8 .75a7.25 7.25 0 1 0 0 14.5A7.25 7.25 0 0 0 8 .75Zm0 1.8a5.45 5.45 0 1 1 0 10.9 5.45 5.45 0 0 1 0-10.9ZM5.2 7.1h5.6v1.8H5.2Z',
};

/** El icono de la escala: el estado se distingue también sin el color. */
export function IconoEstado({ veredicto, className = 'h-3.5 w-3.5' }: { veredicto: Veredicto; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" fillRule="evenodd" className={`shrink-0 ${className}`} aria-hidden focusable="false">
      <path d={veredictoTrazo[veredicto]} />
    </svg>
  );
}

/**
 * Estado de una fila, una ficha o un dato: siempre una etiqueta con su color, su
 * icono y su palabra, también en las tablas y en el móvil.
 */
export function MarcaFondo({ veredicto, children }: { veredicto: Veredicto; children?: ReactNode }) {
  return (
    <span
      data-estado={veredicto}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-chip py-0.5 pl-1.5 pr-2 text-sm font-semibold
        ${veredictoFondo[veredicto]}`}
    >
      <IconoEstado veredicto={veredicto} className={`h-3.5 w-3.5 ${veredictoVivo[veredicto]}`} />
      {children ?? veredictoTexto[veredicto]}
    </span>
  );
}

/** Una cifra junto a un nombre. Llena de rojo solo si pide atención; por encima de 99, «99+». */
export function Contador({ n, atencion = false, className = '' }: { n: number; atencion?: boolean; className?: string }) {
  return (
    <span
      className={`valor inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded-chip px-1 text-micro font-bold leading-none
        ${atencion ? 'bg-[#d92d20] text-white' : 'bg-marca text-sobre-marca'} ${className}`}
    >
      {n > 99 ? '99+' : n}
    </span>
  );
}

/** El mismo estado junto a un dato medido. */
export const Marca = MarcaFondo;

/* -------------------------------- Medida ---------------------------------- */

/**
 * Fila de indicador: un valor junto a su objetivo y su estado. Sirve igual
 * para el uso del plan, la puntuación de entregabilidad, la cola de salida o
 * un registro DNS.
 */
export function Medida({
  concepto,
  valor,
  unidad,
  referencia,
  veredicto,
  nota,
}: {
  concepto: string;
  valor: ReactNode;
  unidad?: string;
  /** Qué se considera normal. Es lo que convierte un número en un diagnóstico. */
  referencia?: string;
  veredicto: Veredicto;
  nota?: ReactNode;
}) {
  // El estado tiñe la fila entera: lo que necesita atención se ve de un
  // vistazo en lugar de tener que leer la columna de la derecha.
  const fondo =
    veredicto === 'fuera' ? 'fila-fuera' : veredicto === 'vigilar' ? 'fila-vigilar' : '';
  const tinta =
    veredicto === 'fuera'
      ? 'text-fuera'
      : veredicto === 'vigilar'
        ? 'text-vigilar'
        : 'text-tinta';
  // La fila decide su forma por el ancho de SU hoja (consulta de contenedor),
  // no por el de la ventana: en la columna estrecha de Entregabilidad, a
  // 1280 px, las cuatro columnas tampoco caben y deben plegarse como en móvil.
  return (
    <div className={`regla-fila last:border-b-0 [container-type:inline-size] ${fondo}`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3.5">
        <span className="min-w-0 flex-1 basis-40 text-base text-tinta">{concepto}</span>
        {/* Con max-w-full y corte libre, un PTR o un nombre de host largo baja
            de línea en lugar de desbordar la tarjeta a 360 px. */}
        <span
          className={`valor min-w-0 max-w-full shrink-0 text-lg font-semibold leading-tight [overflow-wrap:anywhere] ${tinta}`}
        >
          {valor}
          {unidad && <span className="ml-1.5 text-sm font-normal text-tinta-3">{unidad}</span>}
        </span>
        {referencia && (
          // Plegada y con todo bien, lo esperado no añade nada: solo se ve en su columna.
          <span
            className={`valor shrink-0 text-sm text-tinta-3 [@container(min-width:36rem)]:block [@container(min-width:36rem)]:basis-28 ${
              veredicto === 'normal' ? 'hidden' : ''
            }`}
          >
            {/* Plegada, la cabecera de columnas se oculta: la celda lleva su rótulo. */}
            <span className="mr-1 [@container(min-width:36rem)]:hidden">Esperado:</span>
            {referencia}
          </span>
        )}
        {/* ml-auto: plegada en dos líneas, el veredicto sigue en el margen derecho. */}
        <span className="ml-auto shrink-0 text-right [@container(min-width:36rem)]:basis-32">
          <Marca veredicto={veredicto} />
        </span>
        {nota && <p className="w-full max-w-[75ch] text-sm text-tinta-2">{nota}</p>}
      </div>
    </div>
  );
}

/**
 * Cabecera de las columnas de una tabla de mediciones. Se pone una vez encima
 * de un grupo de <Medida>, para que los números tengan nombre.
 */
export function CabeceraMedidas({
  referencia = true,
}: {
  referencia?: boolean;
}) {
  // Con la hoja estrecha la fila de medición se pliega en dos líneas y los
  // rótulos de columna ya no caen sobre su dato: se ocultan y la referencia
  // lleva el suyo (mismo umbral de contenedor que Medida).
  return (
    <div className="[container-type:inline-size]">
      <div className="regla-cabecera hidden flex-wrap items-baseline gap-x-4 gap-y-1 bg-hoja-2 px-4 py-2 [@container(min-width:36rem)]:flex">
        <span className="rotulo min-w-0 flex-1 basis-40">Comprobación</span>
        <span className="rotulo shrink-0">Valor</span>
        {referencia && <span className="rotulo shrink-0 basis-28">Esperado</span>}
        <span className="rotulo shrink-0 basis-32 text-right">Estado</span>
      </div>
    </div>
  );
}

/* --------------------------------- Barra ---------------------------------- */

/**
 * Barra de uso frente al límite del plan. A partir del 80 % cambia a ámbar
 * para avisar antes de agotarlo.
 *
 * Alcanzar el cupo del plan no es un fallo (un plan de 1 dominio con 1
 * dominio está bien): se vigila, y fuera de rango queda para lo que lo
 * supera. Donde llegar al límite sí rechaza algo (los envíos diarios de una
 * clave), `limiteEsFuera` lo califica como fuera de rango.
 */
export function Escala({
  label,
  usado,
  maximo,
  unidad = '',
  limiteEsFuera = false,
  llenoEsNormal = false,
  soloCifra = false,
}: {
  label: string;
  usado: number;
  maximo: number;
  unidad?: string;
  limiteEsFuera?: boolean;
  /** Se paga por unidades: usarlas todas es lo habitual, y con más de las pagadas nada se detiene: basta con vigilarlo. */
  llenoEsNormal?: boolean;
  /** Sin el nombre a la vista: en una columna ya lo dice la cabecera. */
  soloCifra?: boolean;
}) {
  // Con un máximo de 0 (ningún buzón contratado), tener alguno ya es pasarse.
  const bruto = maximo > 0 ? usado / maximo : usado > 0 ? Infinity : 0;
  const ratio = Math.min(1, bruto);
  const veredicto: Veredicto =
    limiteEsFuera && bruto >= 1
      ? 'fuera'
      : llenoEsNormal
        ? bruto > 1 ? 'vigilar' : 'normal'
        : bruto > 1 ? 'fuera' : bruto >= 0.8 ? 'vigilar' : 'normal';
  const relleno = { normal: 'bg-normal', vigilar: 'bg-vigilar', fuera: 'bg-fuera', 'sin-dato': 'bg-tinta-3' }[
    veredicto
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        {!soloCifra && <span className="min-w-0 text-base text-tinta">{label}</span>}
        <span className={`valor shrink-0 text-tinta ${soloCifra ? 'text-sm' : 'text-base'}`}>
          {usado}
          <span className="text-tinta-3">
            /{maximo}
            {unidad ? ` ${unidad}` : ''}
          </span>
        </span>
      </div>
      <div
        role="meter"
        aria-valuenow={usado}
        aria-valuemin={0}
        aria-valuemax={maximo}
        aria-label={label}
        className="h-2 overflow-hidden rounded-full bg-hoja-3"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${relleno}`}
          style={{ width: `${Math.max(ratio * 100, usado > 0 ? 2 : 0)}%` }}
        />
      </div>
    </div>
  );
}

/* -------------------------------- Muestra --------------------------------- */

/**
 * Bloque de valor exacto que el usuario debe llevarse fuera del sistema
 * (registro DNS, credencial, cadena de conexión): fondo embutido, rótulo y
 * botón de copiar arriba, y el valor debajo.
 */
export function Muestra({
  rotulo,
  children,
  copiar,
  className = '',
}: {
  rotulo: string;
  children: ReactNode;
  /** Texto que se copia al portapapeles. */
  copiar?: string;
  className?: string;
}) {
  const valorRef = useRef<HTMLDivElement>(null);
  return (
    <div
      // Lo que se lleva fuera del panel se copia tal cual: en monoespaciada.
      className={`min-w-0 overflow-hidden rounded-lg border border-regla bg-hoja-2 [&_.valor]:font-codigo ${className}`}
    >
      <div className="flex items-center justify-between gap-3 px-3 pt-2.5">
        <span className="rotulo">{rotulo}</span>
        {copiar !== undefined && <BotonCopiar text={copiar} objetivo={valorRef} />}
      </div>
      <div ref={valorRef} className="min-w-0 px-3 pb-2.5 pt-1">
        {children}
      </div>
    </div>
  );
}

/* ------------------------------- Copiable --------------------------------- */

/**
 * Copia con un área de texto oculta y `execCommand`: es la única vía cuando el
 * panel se sirve por HTTP (sin contexto seguro no existe navigator.clipboard).
 */
function copiarConSeleccion(texto: string, ancla: HTMLElement | null): boolean {
  // Con un <dialog> modal abierto todo lo que queda fuera es inerte: el área
  // auxiliar tiene que vivir dentro del diálogo o no se puede seleccionar.
  const contenedor = ancla?.closest('dialog') ?? document.body;
  const area = document.createElement('textarea');
  area.value = texto;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  Object.assign(area.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '1px',
    height: '1px',
    opacity: '0',
    pointerEvents: 'none',
  });
  const previo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  contenedor.appendChild(area);
  let ok = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, texto.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    contenedor.removeChild(area);
    previo?.focus({ preventScroll: true });
  }
  return ok;
}

/**
 * Copia un texto al portapapeles y dice la verdad: devuelve false si no se
 * pudo, para no anunciar «Copiado» con el portapapeles vacío.
 */
export async function copiarAlPortapapeles(
  texto: string,
  ancla: HTMLElement | null = null,
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(texto);
      return true;
    } catch {
      // Permiso denegado o documento sin foco: se intenta el método clásico.
    }
  }
  return copiarConSeleccion(texto, ancla);
}

/** Deja el texto seleccionado para que el usuario lo copie a mano (Ctrl+C). */
function seleccionarContenido(elemento: HTMLElement | null): boolean {
  const seleccion = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!elemento || !seleccion) return false;
  const rango = document.createRange();
  rango.selectNodeContents(elemento);
  seleccion.removeAllRanges();
  seleccion.addRange(rango);
  return true;
}

type EstadoCopia = 'reposo' | 'copiado' | 'fallo';

export function BotonCopiar({
  text,
  label = 'Copiar',
  sobre,
  objetivo,
}: {
  text: string;
  label?: string;
  /** Qué copia, para el lector de pantalla cuando hay varios botones iguales seguidos: «el nombre». */
  sobre?: string;
  /** Elemento que queda seleccionado si el navegador no permite copiar. */
  objetivo?: RefObject<HTMLElement>;
}) {
  const [estado, setEstado] = useState<EstadoCopia>('reposo');
  const [seleccionado, setSeleccionado] = useState(false);
  const botonRef = useRef<HTMLButtonElement>(null);
  const temporizador = useRef<number>();

  useEffect(() => () => window.clearTimeout(temporizador.current), []);

  async function copiar() {
    const ok = await copiarAlPortapapeles(text, botonRef.current);
    setSeleccionado(ok ? false : seleccionarContenido(objetivo?.current ?? null));
    setEstado(ok ? 'copiado' : 'fallo');
    window.clearTimeout(temporizador.current);
    temporizador.current = window.setTimeout(() => setEstado('reposo'), ok ? 1600 : 5000);
  }

  const tono =
    estado === 'copiado'
      ? 'border-[rgb(var(--normal)/0.45)] text-normal'
      : estado === 'fallo'
        ? 'border-[rgb(var(--fuera)/0.45)] text-fuera'
        : 'border-regla-fuerte text-tinta-2 hover:bg-hoja-2 hover:text-tinta';

  return (
    <>
      <button
        ref={botonRef}
        type="button"
        onClick={() => void copiar()}
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border bg-hoja px-2 text-sm
          font-medium transition-colors duration-100 active:translate-y-px
          ${tono}`}
      >
        <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden>
          {estado === 'copiado' ? (
            <path d="M1.5 6.5L4.5 9.5 10.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          ) : estado === 'fallo' ? (
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.6" />
          ) : (
            <>
              <rect x="4" y="4" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.2" />
              <path d="M8.5 4V1.8a.8.8 0 0 0-.8-.8H1.8a.8.8 0 0 0-.8.8v5.9a.8.8 0 0 0 .8.8H4" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </>
          )}
        </svg>
        {estado === 'copiado' ? 'Copiado' : estado === 'fallo' ? 'No se ha podido copiar' : label}
        {sobre && <span className="sr-only">{` ${sobre}`}</span>}
      </button>
      {/* El cambio de rótulo de un botón no siempre se anuncia: la región sí. */}
      <span className="sr-only" role="status">
        {estado === 'copiado'
          ? 'Copiado al portapapeles.'
          : estado === 'fallo'
            ? seleccionado
              ? 'No se ha podido copiar. El texto queda seleccionado: pulsa Ctrl+C para copiarlo.'
              : 'No se ha podido copiar. Selecciona el texto y cópialo manualmente.'
            : ''}
      </span>
    </>
  );
}

/* ------------------------ Bloqueo del desplazamiento ----------------------- */

let bloqueosActivos = 0;

/**
 * Bloquea el desplazamiento de la página mientras algo flota encima (diálogo,
 * cajón móvil). Es un contador: si se abre un diálogo desde el cajón, cerrar
 * uno no debe desbloquear el otro. `scrollbar-gutter: stable` (styles.css)
 * evita que el contenido salte al desaparecer la barra.
 */
export function useBloqueoDesplazamiento(activo: boolean): void {
  useEffect(() => {
    if (!activo) return;
    bloqueosActivos += 1;
    document.documentElement.classList.add('sin-desplazamiento');
    return () => {
      bloqueosActivos -= 1;
      if (bloqueosActivos === 0) document.documentElement.classList.remove('sin-desplazamiento');
    };
  }, [activo]);
}

/* ------------------------------- Diálogo ---------------------------------- */

const CAMPOS_ENFOCABLES =
  'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

/**
 * Pregunta que se hace antes de cerrar un diálogo que muestra un secreto de
 * una sola vez (contraseña, clave, token): cerrar sin haberlo guardado obliga
 * a generar otro.
 */
export interface ConfirmarCierre {
  /** «¿Has guardado la contraseña?» */
  pregunta: string;
  /** «No se podrá volver a ver.» */
  detalle: string;
}

/**
 * showModal enfoca el primer elemento enfocable, que es el aspa de cerrar: se
 * prefiere el campo marcado, el primer campo o el cuerpo para que se lea.
 */
function enfocarContenido(dialog: HTMLDialogElement, cuerpo: HTMLElement | null) {
  const destino =
    dialog.querySelector<HTMLElement>('[data-autofocus]') ??
    cuerpo?.querySelector<HTMLElement>(CAMPOS_ENFOCABLES) ??
    cuerpo;
  destino?.focus({ preventScroll: true });
}

/**
 * Si la pestaña que contiene el diálogo está a la vista. Un <dialog> modal dentro de una pestaña
 * oculta no se ve, pero deja inerte toda la página: se retira con ella y vuelve al abrirla.
 */
export const PestanaVisible = createContext(true);

export function Dialogo({
  open: pedido,
  onClose,
  title,
  children,
  pie,
  confirmarCierre,
  ancho = 'normal',
  arriba = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /**
   * Botonera fija al pie del diálogo: en el móvil, con un contenido largo, la
   * acción de cierre sigue a la vista sin desplazarse hasta el final.
   */
  pie?: ReactNode;
  /**
   * Si se indica, Escape y el aspa piden confirmación y el clic en el velo se
   * ignora: el diálogo contiene un secreto que no se podrá volver a ver.
   */
  confirmarCierre?: ConfirmarCierre | null;
  /** `amplio` (720 px) para instrucciones largas o listas con varias columnas. */
  ancho?: 'normal' | 'amplio';
  /** Fijo arriba en vez de centrado: para un contenido que cambia de alto mientras se escribe (la búsqueda). */
  arriba?: boolean;
}) {
  const open = useContext(PestanaVisible) && pedido;
  const ref = useRef<HTMLDialogElement>(null);
  const cuerpoRef = useRef<HTMLDivElement>(null);
  const volverRef = useRef<HTMLButtonElement>(null);
  const tituloId = useId();
  const [confirmando, setConfirmando] = useState(false);
  // Estado vivo para los manejadores nativos: el evento `close` llega después
  // del render y no debe leer un `open` o un `onClose` antiguos.
  const abiertoRef = useRef(open);
  const onCloseRef = useRef(onClose);
  const protegidoRef = useRef(Boolean(confirmarCierre));
  const pulsadoEnVelo = useRef(false);
  // El `close` que provoca el propio efecto (el padre ya cerró, o React
  // desmonta/remonta en modo estricto) no es una petición de cierre del usuario.
  const cierreInterno = useRef(false);

  useEffect(() => {
    abiertoRef.current = open;
    onCloseRef.current = onClose;
    protegidoRef.current = Boolean(confirmarCierre);
  });

  // Sin secreto pendiente no hay nada que confirmar.
  const confirmacionVisible = confirmando && Boolean(confirmarCierre) && open;

  useBloqueoDesplazamiento(open);

  /** Escape o aspa: cierra, o pregunta antes si hay un secreto sin guardar. */
  function pedirCierre() {
    if (protegidoRef.current) setConfirmando(true);
    else onCloseRef.current();
  }

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    const previo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    enfocarContenido(dialog, cuerpoRef.current);
    return () => {
      // Al reabrir se empieza siempre por el contenido, no por la pregunta.
      setConfirmando(false);
      if (dialog.open) {
        cierreInterno.current = true;
        dialog.close();
      }
      // El foco vuelve a quien abrió el diálogo, si sigue en la página (la
      // fila que se acaba de borrar, por ejemplo, ya no existe).
      if (previo?.isConnected) previo.focus({ preventScroll: true });
    };
  }, [open]);

  // Cambio de vista dentro del mismo diálogo (del formulario al resultado, de
  // la ficha a una acción): el foco se quedaba en el <body> y el lector de
  // pantalla no anunciaba nada. Se vuelve a colocar al principio del contenido.
  const tituloPrevio = useRef(title);
  useEffect(() => {
    if (tituloPrevio.current === title) return;
    tituloPrevio.current = title;
    const dialog = ref.current;
    if (dialog?.open) enfocarContenido(dialog, cuerpoRef.current);
  }, [title]);

  useEffect(() => {
    if (confirmacionVisible) volverRef.current?.focus({ preventScroll: true });
  }, [confirmacionVisible]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={tituloId}
      onCancel={(e) => {
        // Escape: decide el padre (cambia su estado) y el efecto cierra el
        // <dialog>. Si el navegador ignora el preventDefault, onClose lo cubre.
        e.preventDefault();
        if (confirmacionVisible) setConfirmando(false);
        else pedirCierre();
      }}
      onClose={() => {
        if (cierreInterno.current) {
          cierreInterno.current = false;
          return;
        }
        if (!abiertoRef.current) return;
        // Chrome cierra el diálogo aunque se cancele el Escape si se repite
        // sin interacción entre medias. Con un secreto pendiente se vuelve a
        // abrir y se pregunta, en lugar de perderlo.
        if (protegidoRef.current) {
          const dialog = ref.current;
          if (dialog && !dialog.open) dialog.showModal();
          setConfirmando(true);
          return;
        }
        onCloseRef.current();
      }}
      onMouseDown={(e) => {
        pulsadoEnVelo.current = e.target === ref.current;
      }}
      onClick={(e) => {
        // Solo cierra un clic que empieza y acaba en el velo: arrastrar una
        // selección desde un campo hasta fuera no debe perder el formulario.
        // Con un secreto pendiente el velo no cierra: un toque accidental en
        // el móvil lo perdería.
        if (e.target === ref.current && pulsadoEnVelo.current && !protegidoRef.current) {
          onCloseRef.current();
        }
        pulsadoEnVelo.current = false;
      }}
      // Esquinas redondeadas sin overflow-hidden: el <dialog> modal desplaza su
      // propio contenido (overflow: auto del navegador) y el pie fijo depende de
      // ello; con overflow-hidden un diálogo largo quedaría cortado en el móvil.
      className={`${ancho === 'amplio' ? 'w-[min(45rem,calc(100vw-2rem))]' : 'w-[min(32.5rem,calc(100vw-2rem))]'}
        rounded-[20px] border border-regla-fuerte bg-hoja p-0 text-tinta shadow-flotante
        ${arriba ? 'mb-auto mt-4 max-h-[calc(100dvh-2rem)] sm:mt-[12vh] sm:max-h-[80vh]' : ''}
        backdrop:bg-[rgb(var(--velo)/0.5)] open:animate-aparecer`}
    >
      <div className="regla-cabecera flex items-center justify-between gap-3 px-5 py-3.5">
        <h2
          id={tituloId}
          // Un punto por encima del título de una tarjeta: está en primer plano.
          className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]"
        >
          {title}
        </h2>
        <button
          type="button"
          onClick={pedirCierre}
          aria-label="Cerrar"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tinta-3 hover:bg-hoja-3 hover:text-tinta"
        >
          <svg viewBox="0 0 14 14" className="h-3.5 w-3.5" aria-hidden>
            <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
          </svg>
        </button>
      </div>
      {confirmacionVisible && confirmarCierre && (
        <div
          role="alertdialog"
          aria-labelledby={`${tituloId}-pregunta`}
          aria-describedby={`${tituloId}-detalle`}
          className="flex flex-col gap-4 p-5"
        >
          <div className="rounded-lg border border-[rgb(var(--vigilar)/0.45)] bg-vigilar-fondo px-3 py-2.5">
            <p id={`${tituloId}-pregunta`} className="text-base font-semibold text-tinta">
              {confirmarCierre.pregunta}
            </p>
            <p id={`${tituloId}-detalle`} className="mt-0.5 text-base text-tinta-2">
              {confirmarCierre.detalle}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="peligro"
              onClick={() => {
                setConfirmando(false);
                onCloseRef.current();
              }}
            >
              Cerrar sin guardar
            </Button>
            <Button
              ref={volverRef}
              variant="principal"
              onClick={() => {
                setConfirmando(false);
                if (ref.current) enfocarContenido(ref.current, cuerpoRef.current);
              }}
            >
              Volver
            </Button>
          </div>
        </div>
      )}
      {/* El contenido sigue montado mientras se pregunta: al volver, el
          secreto y el estado de la vista están donde estaban. */}
      <div
        ref={cuerpoRef}
        tabIndex={-1}
        hidden={confirmacionVisible}
        className="p-5 focus-visible:outline-none"
      >
        {children}
      </div>
      {pie && !confirmacionVisible && (
        <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-regla bg-hoja px-5 py-3">
          {pie}
        </div>
      )}
    </dialog>
  );
}

/* ----------------------------- Aviso de error ------------------------------ */

/**
 * Banda roja de error: nombra el problema y, si la operación se puede
 * repetir, ofrece reintentarla ahí mismo. `role="alert"` para anunciarse al
 * aparecer sin que el usuario tenga que buscarla.
 */
export function AvisoError({
  children,
  onRetry,
  retrying = false,
  className = '',
}: {
  children: ReactNode;
  /** Si se indica, la banda incluye el botón «Reintentar». */
  onRetry?: () => void;
  /** Botón ocupado mientras se repite la petición. */
  retrying?: boolean;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={`revelar flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[rgb(var(--fuera)/0.4)]
        bg-fuera-fondo px-3 py-2 text-base text-fuera ${className}`}
    >
      <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">{children}</div>
      {onRetry && (
        <Button
          type="button"
          variant="perfil"
          busy={retrying}
          onClick={onRetry}
          className="!h-mini shrink-0 bg-hoja"
        >
          Reintentar
        </Button>
      )}
    </div>
  );
}

/* ------------------------------- Logotipo --------------------------------- */

// Trazado de la palabra «nubimio» (caja de 4137 × 874), el del kit de marca de
// Nubimio (`docs/marca/`).
const TRAZO_PALABRA =
  'M0 723.2V223.2H123.4L128.5 291.2Q153 252.2 191.2 231.7Q229.5 211.2 279.5 211.2Q339.7 211.2 382.5 235.2Q425.3 259.2 447.8 309.7Q470.2 360.2 470.2 440.2V723.2H339.7V467.2Q339.7 415.2 327.4 385.7Q315.2 356.2 292.7 344.2Q270.3 332.2 240.7 331.2Q187.7 330.2 159.1 363.7Q130.6 397.2 130.6 461.2V723.2Z M760.4 735.2Q700.2 735.2 657.4 711.2Q614.5 687.2 592.1 636.7Q569.6 586.2 569.6 506.2V223.2H700.2V479.2Q700.2 531.2 712.4 560.7Q724.7 590.2 747.1 602.2Q769.6 614.2 798.1 615.2Q851.2 616.2 880.2 582.7Q909.3 549.2 909.3 485.2V223.2H1039.9V723.2H916.4L911.3 655.2Q885.8 693.2 847.6 714.2Q809.3 735.2 760.4 735.2Z M1455.9 735.2Q1402.9 735.2 1362.8 713.2Q1322.8 691.2 1287.4 651.2L1283.3 723.2H1156.4V23.2H1289.5V292.2Q1324.9 253.2 1364.4 232.2Q1403.9 211.2 1455.9 211.2Q1527.7 211.2 1580.2 243.2Q1632.7 275.2 1661.8 334.2Q1691 393.2 1691 473.2Q1691 552.2 1661.8 611.7Q1632.7 671.2 1580.2 703.2Q1527.7 735.2 1455.9 735.2ZM1422.6 618.2Q1460.1 618.2 1489.7 599.2Q1519.4 580.2 1536.5 547.7Q1553.7 515.2 1553.7 473.2Q1553.7 431.2 1537 398.7Q1520.4 366.2 1490.8 347.7Q1461.1 329.2 1423.7 329.2Q1387.3 329.2 1358.7 347.7Q1330.1 366.2 1309.8 398.7Q1289.5 431.2 1289.5 473.2Q1289.5 515.2 1309.8 548.2Q1330.1 581.2 1358.2 599.7Q1386.2 618.2 1422.6 618.2Z M1784.2 723.2V223.2H1914.7V723.2ZM1849.4 161Q1816.1 161 1791.7 137.1Q1767.3 113.2 1767.3 80.5Q1767.3 47.9 1791.7 23.9Q1816.1 0 1849.4 0Q1883.8 0 1907.7 23.9Q1931.6 47.9 1931.6 80.5Q1931.6 113.2 1907.7 137.1Q1883.8 161 1849.4 161Z M2034 723.2V223.2H2151.4L2156.2 289.2Q2178.5 251.2 2213.5 231.2Q2248.4 211.2 2292 211.2Q2350.2 211.2 2390.5 237.2Q2430.7 263.2 2449.2 318.2Q2471.5 266.2 2510.3 238.7Q2549.1 211.2 2599.5 211.2Q2684.9 211.2 2730 266.7Q2775.1 322.2 2774.1 437.2V723.2H2650.9V467.2Q2650.9 415.2 2639.8 385.7Q2628.6 356.2 2609.7 344.2Q2590.8 332.2 2564.6 331.2Q2517.1 330.2 2491.9 363.7Q2466.6 397.2 2466.6 461.2V723.2H2342.5V467.2Q2342.5 415.2 2331.3 385.7Q2320.2 356.2 2301.3 344.2Q2282.3 332.2 2256.1 331.2Q2208.6 330.2 2183.4 363.7Q2158.2 397.2 2158.2 461.2V723.2Z M2885.2 723.2V223.2H3015.8V723.2ZM2950.5 161Q2917.2 161 2892.8 137.1Q2868.4 113.2 2868.4 80.5Q2868.4 47.9 2892.8 23.9Q2917.2 0 2950.5 0Q2984.9 0 3008.7 23.9Q3032.6 47.9 3032.6 80.5Q3032.6 113.2 3008.7 137.1Q2984.9 161 2950.5 161Z M3375.1 735.2Q3297.6 735.2 3237.4 701.7Q3177.2 668.2 3143.1 609.2Q3108.9 550.2 3108.9 473.2Q3108.9 396.2 3142.6 337.2Q3176.2 278.2 3236.4 244.7Q3296.6 211.2 3373.1 211.2Q3451.6 211.2 3511.3 244.7Q3571 278.2 3604.6 337.2Q3638.3 396.2 3638.3 473.2Q3638.3 550.2 3605.1 609.2Q3572 668.2 3512.3 701.7Q3452.6 735.2 3375.1 735.2ZM3375.1 617.2Q3413.9 617.2 3442.9 598.7Q3472 580.2 3488.8 547.7Q3505.7 515.2 3505.7 473.2Q3505.7 431.2 3488.8 398.7Q3472 366.2 3441.9 347.7Q3411.8 329.2 3373.1 329.2Q3335.3 329.2 3305.2 347.7Q3275.2 366.2 3258.8 398.2Q3242.5 430.2 3242.5 473.2Q3242.5 515.2 3259.3 547.7Q3276.2 580.2 3306.3 598.7Q3336.4 617.2 3375.1 617.2Z';

/**
 * Firma de las páginas de los titulares y los clientes: la palabra «nubimio_» de Nubimio y, al lado, el nombre del
 * producto («Mailway») en texto. Las letras van en `currentColor` (tinta, o
 * blanco sobre noche) y el guion, en el cian del cursor y sin radio: es la
 * única pieza de la interfaz que lleva cian. Se lee como «Nubimio Mailway».
 * `producto={false}` deja solo la palabra, para cuando el nombre del producto
 * ya está a la vista (el titular de la página).
 */
export function Logotipo({
  tamano = 'normal',
  producto = true,
  className = '',
}: {
  tamano?: 'normal' | 'grande';
  producto?: boolean;
  className?: string;
}) {
  const grande = tamano === 'grande';
  return (
    <span
      role="img"
      aria-label="Nubimio Mailway"
      translate="no"
      className={`inline-flex shrink-0 items-center text-tinta ${grande ? 'gap-3' : 'gap-2.5'} ${className}`}
    >
      <svg
        aria-hidden
        viewBox="0 0 4137 874"
        className={`w-auto shrink-0 ${grande ? 'h-[1.875rem]' : 'h-[1.375rem]'}`}
        fill="currentColor"
      >
        <path d={TRAZO_PALABRA} />
        <rect x="3667" y="741" width="470" height="133" fill="#0bb5d8" />
      </svg>
      {producto && (
        <span aria-hidden className={`font-medium text-tinta-2 ${grande ? 'text-xl' : 'text-md'}`}>
          Mailway
        </span>
      )}
    </span>
  );
}

/** El logotipo de Nubimio en la cabecera del menú, tras el «de». El mismo alto que en Skyway y en el panel de Nubimio. */
function FirmaNubimio() {
  return (
    <svg viewBox="0 0 4137 874" className="inline-block h-[0.5625rem] w-auto align-[-0.097rem] text-tinta-2" fill="currentColor">
      <path d={TRAZO_PALABRA} />
      <rect x="3667" y="741" width="470" height="133" fill="#0bb5d8" />
    </svg>
  );
}

/** La «m» y el guion, con las medidas del logotipo «n_» de Nubimio (Eduardo, 26-12-2026), en una caja de 512. */
const LETRA_M =
  'M61.4 312V162.7H97.3L98.9 182.3Q106 170.9 116.6 165Q127.2 159.1 140.7 159.1Q158.8 159.1 171.1 166.9Q183.5 174.8 189.1 191Q195.9 175.5 207.8 167.3Q219.8 159.1 235.6 159.1Q261.7 159.1 275.6 175.7Q289.4 192.2 289.3 226.6V312H251.1V235.5Q251.1 219.9 247.7 211.2Q244.4 202.5 238.5 198.8Q232.6 195.1 224.6 194.9Q210 194.6 202.2 204.6Q194.4 214.6 194.4 233.7V312H156.2V235.5Q156.2 219.9 152.9 211.2Q149.5 202.5 143.6 198.8Q137.8 195.1 129.8 194.9Q115.2 194.6 107.4 204.6Q99.6 214.6 99.6 233.7V312Z';

/**
 * Marca del panel: la «m» y el cursor de la casa y, al lado, «Mailway / de
 * Nubimio». Es de la misma familia que la de Skyway (azul, con la «s»). Solo en
 * el panel de gestión: las páginas de los titulares de un buzón llevan la firma
 * de Nubimio (`Logotipo`). En el menú, que ya es verde, la letra va suelta; en el
 * acceso (`grande`), dentro del cuadrado verde. El favicon es otro dibujo, más
 * grueso, para que se lea a 16 px.
 */
export function MarcaMailway({ grande = false, soloLetra = false }: { grande?: boolean; soloLetra?: boolean }) {
  return (
    <span
      role="img"
      aria-label="Mailway, de Nubimio"
      translate="no"
      className={`inline-flex shrink-0 items-center whitespace-nowrap leading-none ${grande ? 'gap-3.5' : 'gap-3'}`}
    >
      <svg
        aria-hidden
        viewBox={grande ? '0 0 512 512' : '60 156 392 198'}
        width={grande ? 56 : soloLetra ? 40 : 48}
        height={grande ? 56 : soloLetra ? 20 : 24}
        className="shrink-0"
      >
        {grande && <rect width="512" height="512" rx="128" fill="#0a6e44" />}
        <path fill="#ffffff" d={LETRA_M} />
        <rect x="313.8" y="316" width="136.8" height="36.9" fill="#0bb5d8" />
      </svg>
      {!soloLetra && (
        <span aria-hidden className="flex flex-col">
          <span className={`font-bold tracking-tight text-tinta ${grande ? 'text-[1.75rem] leading-8' : 'text-[1.1875rem] leading-[1.375rem]'}`}>
            Mailway
          </span>
          <span className={`font-medium text-tinta-3 ${grande ? 'text-sm' : 'text-[0.6875rem] leading-[0.875rem]'}`}>
            de {grande ? 'Nubimio' : <FirmaNubimio />}
          </span>
        </span>
      )}
    </span>
  );
}

/* ------------------------------ Sin resultados ----------------------------- */

/**
 * Icono de una vista dentro de una tesela redondeada en tinta tenue. Es
 * el único motivo gráfico del sistema: lo usan los estados vacíos, con el
 * icono de lo que falta, y la marca de la instancia, con el sobre-M.
 */
export function Tesela({
  icono: Icono,
  tamano = 'normal',
}: {
  icono: LucideIcon;
  tamano?: 'normal' | 'pequena';
}) {
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center bg-marca-claro text-marca ${
        tamano === 'normal' ? 'h-12 w-12 rounded-2xl' : 'h-9 w-9 rounded-xl'
      }`}
    >
      <Icono className={tamano === 'normal' ? 'h-[1.375rem] w-[1.375rem]' : 'h-[1.125rem] w-[1.125rem]'} strokeWidth={1.75} />
    </span>
  );
}

/**
 * Estado vacío: el icono de lo que falta, qué es y el siguiente paso. Cada
 * vista pasa su propio icono (sobre, llave, globo…) para que se reconozca de
 * un vistazo dónde se está.
 */
export function Vacio({
  icono,
  title,
  children,
  action,
}: {
  icono: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center sm:py-12">
      <span className="mb-2">
        <Tesela icono={icono} />
      </span>
      <p className="text-md font-semibold text-tinta">{title}</p>
      {children && <div className="max-w-md text-base text-tinta-2">{children}</div>}
      {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

/* ------------------------------- Cargando --------------------------------- */

/**
 * Carga: un aro pequeño que gira y el texto de lo que se espera. Aparece con
 * un breve retraso (`.entrada-diferida` en styles.css): una petición que
 * tarda 80 ms no debe hacer parpadear la vista.
 */
export function Cargando({ label = 'Cargando…' }: { label?: string }) {
  return (
    <div
      className="entrada-diferida flex flex-col items-center gap-3 px-6 py-12"
      role="status"
      aria-label={label}
    >
      <span
        aria-hidden
        className="girar h-6 w-6 rounded-full border-2 border-[rgb(var(--marca)/0.18)] border-t-[rgb(var(--marca))]"
      />
      <span className="text-center text-sm text-tinta-3">{label}</span>
    </div>
  );
}

/**
 * Nota bajo un botón ocupado cuando la operación tarda de verdad (aplicar
 * los ajustes recomendados en Stalwart 0.16 lleva 15 segundos o más): solo
 * aparece si sigue en marcha pasado un segundo y medio, para que lo rápido no
 * parpadee, y deja claro que no se ha quedado colgada.
 */
export function AvisoEspera({
  activo,
  className = '',
  children,
}: {
  activo: boolean;
  className?: string;
  children: ReactNode;
}) {
  // Montar y desmontar el contenido reinicia la espera en cada operación.
  return activo ? <AvisoEsperaActivo className={className}>{children}</AvisoEsperaActivo> : null;
}

function AvisoEsperaActivo({ className, children }: { className: string; children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const espera = window.setTimeout(() => setVisible(true), 1500);
    return () => window.clearTimeout(espera);
  }, []);
  if (!visible) return null;
  // Sin aro propio: el botón ocupado ya gira; esto solo explica la espera.
  return (
    <p role="status" className={`entrada-diferida text-sm text-tinta-2 ${className}`}>
      {children}
    </p>
  );
}

/* ------------------------------- Membrete --------------------------------- */

/**
 * Cabecera de página: título, una línea de contexto y la acción que la vista
 * espera. Sin caja ni fondo: la página empieza por lo que es.
 */
export function Membrete({
  title,
  meta,
  actions,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 sm:mb-7">
      <div className="min-w-0 max-w-3xl">
        {/* Un dominio largo en el título parte en lugar de desbordar en móvil. */}
        <h1 className="titular text-2xl text-tinta [overflow-wrap:anywhere] sm:text-3xl">{title}</h1>
        {meta && <div className="mt-1.5 text-base text-tinta-2 [overflow-wrap:anywhere]">{meta}</div>}
      </div>
      {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
