import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Search, SlidersHorizontal } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import {
  alPulsar,
  leerOrden,
  opcionActual,
  opcionesDeOrden,
  sentidoDe,
  textoDeOrden,
  type Columna,
  type Orden,
} from '../lib/orden';
import { estiloBoton } from './Button';
import { Input, Select } from './Field';

/*
  Las piezas de cualquier lista: la barra (búsqueda, filtros y orden) y la
  cabecera que ordena. El filtro, la búsqueda y el orden viven en la
  dirección, así una vista se puede enlazar.
*/

/** Filas a partir de las que una lista corta lleva barra. */
export const FILAS_CON_BARRA = 10;

/**
 * Barra de una lista. La búsqueda queda siempre a la vista; hasta 1280 px, los
 * desplegables (`children`) se guardan detrás de «Filtros», que dice cuántos
 * hay puestos: junto al menú lateral no caben con su texto entero. Un filtro
 * puesto no se guarda: se ve qué recorta la lista y se quita ahí mismo.
 */
export function BarraLista({ busqueda, puestos, children }: { busqueda: ReactNode; puestos: number; children: ReactNode }) {
  const [abierta, setAbierta] = useState(false);
  const id = useId();
  return (
    <div className="regla-fila flex flex-wrap items-center gap-2 px-4 py-3 xl:flex-nowrap xl:justify-between">
      {busqueda}
      <button
        type="button"
        aria-expanded={abierta}
        aria-controls={id}
        onClick={() => setAbierta((v) => !v)}
        className={estiloBoton('perfil', '!h-10 shrink-0 xl:hidden')}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden />
        Filtros
        {puestos > 0 && (
          <span className="valor rounded bg-marca px-1.5 text-sm text-white">
            {puestos}
            <span className="sr-only"> en uso</span>
          </span>
        )}
      </button>
      <div
        id={id}
        data-abierta={abierta}
        className={`group/filtros ${abierta || puestos > 0 ? 'grid' : 'hidden'} basis-full gap-3 sm:auto-cols-fr sm:grid-flow-col
          xl:flex xl:shrink-0 xl:basis-auto xl:gap-2`}
      >
        {children}
      </div>
    </div>
  );
}

export function Buscador({
  valor,
  onChange,
  etiqueta,
  marcador,
}: {
  valor: string;
  onChange: (texto: string) => void;
  /** Para lectores de pantalla: qué se busca («Buscar buzones»). */
  etiqueta: string;
  /** Por qué datos se busca («Dirección o nombre»). */
  marcador: string;
}) {
  return (
    <div className="relative min-w-0 grow basis-0 xl:max-w-sm">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-tinta-3" aria-hidden />
      <Input
        label={etiqueta}
        ocultarEtiqueta="siempre"
        type="search"
        value={valor}
        onChange={(e) => onChange(e.target.value)}
        placeholder={marcador}
        className="text-ellipsis pl-9"
      />
    </div>
  );
}

/** Un desplegable sin nada puesto: hasta 1280 px solo se ve al pulsar «Filtros». */
const PLEGADO = 'max-xl:group-data-[abierta=false]/filtros:hidden';

/** Un filtro en un desplegable. Su etiqueta se ve al desplegar «Filtros»; en la barra basta con «Todos los clientes». */
export function SelectorFiltro({
  etiqueta,
  todos,
  valor,
  opciones,
  onChange,
}: {
  etiqueta: string;
  todos: string;
  valor: string;
  opciones: readonly { valor: string; texto: string }[];
  onChange: (valor: string) => void;
}) {
  return (
    <div className={`min-w-0 xl:w-48 ${valor ? '' : PLEGADO}`}>
      <Select label={etiqueta} ocultarEtiqueta="escritorio" className="truncate" value={valor} onChange={(e) => onChange(e.target.value)}>
        <option value="">{todos}</option>
        {opciones.map((o) => (
          <option key={o.valor} value={o.valor}>
            {o.texto}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** «Ordenar por». `soloEstrecha`: con la cabecera a la vista sobra, porque todo orden tiene su columna. */
export function SelectorOrden<T>({
  orden,
  onChange,
  soloEstrecha = false,
}: {
  orden: Orden<T>;
  onChange: (valor: string) => void;
  soloEstrecha?: boolean;
}) {
  return (
    <div className={`min-w-0 xl:w-60 ${PLEGADO} ${soloEstrecha ? 'xl:hidden' : ''}`}>
      <Select label="Ordenar por" ocultarEtiqueta="escritorio" className="truncate" value={opcionActual(orden)} onChange={(e) => onChange(e.target.value)}>
        {opcionesDeOrden(orden).map((o) => (
          <option key={o.valor} value={o.valor}>
            {o.texto}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** Título de columna que ordena la lista. La flecha solo sale en la columna que manda. */
export function ColumnaOrden<T>({
  orden,
  clave,
  onChange,
  className = '',
}: {
  orden: Orden<T>;
  clave: string;
  onChange: (valor: string) => void;
  /** El ancho de la columna, el mismo que el de su dato en las filas. */
  className?: string;
}) {
  const columna = orden.columnas.find((c) => c.clave === clave);
  if (!columna) return null;
  const sentido = sentidoDe(orden, clave);
  const siguiente = alPulsar(orden, clave);
  const Flecha = sentido === 'desc' ? ArrowDown : ArrowUp;
  const destino = `Ordenar por ${textoDeOrden(orden, siguiente)}`;
  return (
    <span className={className}>
      <button
        type="button"
        onClick={() => onChange(siguiente)}
        title={destino}
        aria-label={sentido ? `Ordenado por ${textoDeOrden(orden, opcionActual(orden))}. ${destino}` : destino}
        className={`rotulo inline-flex items-center gap-1 rounded hover:text-tinta ${sentido ? '!text-tinta' : ''}`}
      >
        {columna.texto}
        {sentido && <Flecha className="h-3 w-3" aria-hidden />}
      </button>
    </span>
  );
}

/** Una dirección de correo: si no cabe en una línea, se parte antes por la arroba. */
export function Direccion({ children }: { children: string }) {
  const i = children.lastIndexOf('@') + 1;
  return (
    <span className="[overflow-wrap:anywhere]">
      {children.slice(0, i)}
      <wbr />
      {children.slice(i)}
    </span>
  );
}

/** Un parámetro de la dirección; vacío, se retira. */
export function useParametro(nombre: string): [string, (valor: string) => void] {
  const [params, setParams] = useSearchParams();
  const poner = (valor: string) => {
    const next = new URLSearchParams(params);
    if (valor) next.set(nombre, valor);
    else next.delete(nombre);
    setParams(next, { replace: true });
  };
  return [params.get(nombre) ?? '', poner];
}

/**
 * El texto de la búsqueda, que pasa a la dirección (`?q=`) con una pausa:
 * reescribirla en cada tecla hace trabajar al enrutador sin que nadie llegue a
 * copiar esa dirección. Si la dirección cambia por otro lado (un enlace,
 * «Restablecer filtros»), manda ella.
 */
export function useBusqueda(): [string, (texto: string) => void] {
  const [params, setParams] = useSearchParams();
  const enDireccion = params.get('q') ?? '';
  const [texto, setTexto] = useState(enDireccion);
  const ultima = useRef(enDireccion);
  useEffect(() => {
    if (enDireccion === ultima.current) return;
    ultima.current = enDireccion;
    setTexto(enDireccion);
  }, [enDireccion]);
  useEffect(() => {
    const q = texto.trim();
    if (q === ultima.current) return;
    const t = window.setTimeout(() => {
      ultima.current = q;
      const next = new URLSearchParams(params);
      if (q) next.set('q', q);
      else next.delete('q');
      setParams(next, { replace: true });
    }, 300);
    return () => window.clearTimeout(t);
  }, [texto, params, setParams]);
  return [texto, setTexto];
}

/** El orden de la lista, en la dirección (`?orden=`). */
export function useOrden<T>(columnas: readonly Columna<T>[], inicial: string): [Orden<T>, (valor: string) => void] {
  const [pedido, poner] = useParametro('orden');
  const orden = useMemo(() => leerOrden(pedido, columnas, inicial), [pedido, columnas, inicial]);
  return [orden, (valor) => poner(valor === inicial ? '' : valor)];
}

/**
 * Los datos de una fila en una línea, separados por un punto. El punto lo lleva
 * delante cada dato y se recorta al empezar línea: si no caben en una, ninguna
 * empieza ni acaba con un punto suelto. Los vacíos no salen, y un dato corto
 * (una fecha, un límite) no se parte. Igual que `EnLinea.astro` de Nubimio.
 */
export function EnLinea({ datos }: { datos: readonly ReactNode[] }) {
  return (
    <span className="-ml-[1em] flex flex-wrap [clip-path:inset(0_0_0_1em)]">
      {datos
        .filter((d) => d !== null && d !== undefined && d !== false && d !== '')
        .map((d, i) => (
          <span
            key={i}
            className="relative min-w-0 pl-[1em] [overflow-wrap:anywhere] before:absolute before:left-[0.36em] before:content-['·']"
          >
            {typeof d === 'string' && d.length <= 24 ? d.replace(/ /g, '\u00a0') : d}
          </span>
        ))}
    </span>
  );
}
