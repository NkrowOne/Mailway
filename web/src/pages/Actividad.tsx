import { History } from 'lucide-react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, ApiError, type Client, type User } from '../lib/api';
import { formatDate } from '../lib/format';
import {
  autorAnotacion,
  detalleAnotacion,
  tokenDeAnotacion,
  type AnotacionActividad,
  type PaginaActividad,
} from '../lib/tokens';
import { Button } from '../ui/Button';
import { AvisoError, Hoja, Cargando, Vacio } from '../ui/kit';
import { Direccion, EnLinea, SelectorFiltro, useParametro } from '../ui/listas';
import { CabeceraVista } from '../components/gestion/comun';

/** Anotaciones por página: suficiente para una jornada sin cargar el registro entero. */
const POR_PAGINA = 50;

function mensajeDe(err: unknown, porDefecto: string): string {
  return err instanceof ApiError ? err.message : porDefecto;
}

/**
 * Registro de auditoría: quién hizo qué, cuándo y, si fue una integración, con qué token.
 *
 * `clienteFijo`: la misma vista dentro de la ficha de un cliente (pestaña
 * «Actividad»): solo lo que afecta a ese cliente, sin selector ni columna de
 * cliente y con una cabecera compacta.
 */
export default function Actividad({ clienteFijo }: { clienteFijo?: string } = {}) {
  // El usuario ya está en la caché desde el arranque; aquí solo se lee su rol.
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<{ user: User | null }>('/api/auth/me'),
  });
  const isAdmin = me.data?.user?.role === 'admin';
  const [clienteFiltro, setClienteFiltro] = useParametro('cliente');
  const elegible = isAdmin && !clienteFijo;

  const clientes = useQuery({
    queryKey: ['clients'],
    queryFn: () => api.get<{ clients: Client[] }>('/api/clients'),
    enabled: elegible,
  });

  const filtro = clienteFijo ?? (isAdmin ? clienteFiltro : '');
  // Clave propia: ['audit'] a secas la usa el parte del administrador con otra forma de datos.
  const registro = useInfiniteQuery({
    queryKey: ['audit', 'actividad', filtro],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(POR_PAGINA) });
      if (pageParam !== undefined) params.set('before', String(pageParam));
      if (filtro) params.set('clientId', filtro);
      return api.get<PaginaActividad>(`/api/audit?${params.toString()}`);
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (ultima) => ultima.nextBefore ?? undefined,
  });

  const anotaciones = registro.data?.pages.flatMap((p) => p.entries) ?? [];
  // Si falla una página posterior, lo ya leído se conserva y el error va junto a «Cargar más».
  const errorInicial = registro.isError && anotaciones.length === 0;
  const verCliente = isAdmin && !filtro;

  return (
    <>
      <CabeceraVista title="Actividad" enPestana={Boolean(clienteFijo)} />

      <Hoja flush>
        {elegible && (
          <div className="regla-fila px-4 py-3">
            <div className="sm:max-w-xs">
              <SelectorFiltro
                etiqueta="Cliente"
                todos="Todos los clientes"
                valor={clienteFiltro}
                opciones={(clientes.data?.clients ?? [])
                  .map((c) => ({ valor: c.id, texto: c.name }))
                  .sort((a, b) => a.texto.localeCompare(b.texto, 'es'))}
                onChange={setClienteFiltro}
              />
            </div>
          </div>
        )}
        {registro.isPending ? (
          <Cargando label="Cargando la actividad…" />
        ) : errorInicial ? (
          <div className="px-4 py-4">
            <AvisoError onRetry={() => void registro.refetch()} retrying={registro.isFetching}>
              No se ha podido cargar la actividad.{' '}
              {mensajeDe(registro.error, 'Comprueba la conexión y vuelve a intentarlo.')}
            </AvisoError>
          </div>
        ) : anotaciones.length === 0 ? (
          <Vacio icono={History} title="Todavía no hay actividad">
            {filtro
              ? 'No hay acciones registradas sobre este cliente.'
              : 'Las acciones sobre clientes, dominios, buzones y claves aparecerán aquí a medida que se realicen.'}
          </Vacio>
        ) : (
          <>
            <div className="regla-cabecera hidden items-baseline gap-x-4 bg-hoja-2 px-4 py-2 xl:flex">
              <span className="rotulo w-32 shrink-0">Fecha</span>
              <span className="rotulo min-w-0 grow basis-0">Acción</span>
              <span className="rotulo shrink-0 basis-44">Autor</span>
              {verCliente && <span className="rotulo shrink-0 basis-36">Cliente</span>}
            </div>

            <ul>
              {anotaciones.map((anotacion) => (
                <FilaActividad key={anotacion.id} anotacion={anotacion} verCliente={verCliente} />
              ))}
            </ul>

            {(registro.hasNextPage || registro.isFetchNextPageError) && (
              <div className="flex flex-col items-start gap-3 border-t border-regla px-4 py-3">
                {registro.isFetchNextPageError && (
                  <AvisoError className="w-full">
                    No se han podido cargar más anotaciones.{' '}
                    {mensajeDe(registro.error, 'Vuelve a intentarlo.')}
                  </AvisoError>
                )}
                <Button
                  variant="perfil"
                  busy={registro.isFetchingNextPage}
                  onClick={() => registro.fetchNextPage()}
                >
                  Cargar más
                </Button>
              </div>
            )}
          </>
        )}
      </Hoja>
    </>
  );
}

function FilaActividad({
  anotacion,
  verCliente,
}: {
  anotacion: AnotacionActividad;
  verCliente: boolean;
}) {
  const detalle = detalleAnotacion(anotacion.detail);
  const token = tokenDeAnotacion(anotacion.detail);
  const autor = autorAnotacion(anotacion);
  const cliente = anotacion.clientName ?? 'Instancia';
  const nombreAutor = autor.correo ? <Direccion>{autor.correo}</Direccion> : autor.texto;
  return (
    <li
      className="regla-fila grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5
        transition-colors duration-100 last:border-b-0 hover:bg-hoja-2 xl:flex xl:gap-x-4"
    >
      <span className="valor shrink-0 text-sm text-tinta-3 max-xl:order-2 xl:w-32">{formatDate(anotacion.createdAt)}</span>
      {/* La acción identifica la anotación: nunca truncada. */}
      <p className="min-w-0 text-base text-tinta [overflow-wrap:anywhere] max-xl:order-1 xl:hidden">
        {anotacion.label ?? anotacion.action}
      </p>
      <div className="min-w-0 max-xl:order-3 max-xl:col-span-2 xl:grow xl:basis-0">
        <p className="hidden text-base text-tinta [overflow-wrap:anywhere] xl:block">{anotacion.label ?? anotacion.action}</p>
        {detalle.length > 0 && (
          <p className="valor text-sm text-tinta-3">
            <EnLinea datos={detalle} />
          </p>
        )}
        <p className="text-sm text-tinta-2 xl:hidden">
          <EnLinea datos={[nombreAutor, verCliente && cliente]} />
        </p>
        {token && (
          <p className="text-sm text-tinta-2 [overflow-wrap:anywhere]">
            mediante el token <span className="valor">«{token}»</span>
          </p>
        )}
      </div>
      <span className="hidden min-w-0 shrink-0 basis-44 text-sm text-tinta-2 xl:block" title={autor.titular ?? undefined}>
        {nombreAutor}
      </span>
      {verCliente && (
        <span className="hidden min-w-0 shrink-0 basis-36 text-sm text-tinta-2 [overflow-wrap:anywhere] xl:block">{cliente}</span>
      )}
    </li>
  );
}
