import { useId, useMemo, useState, type FormEvent } from 'react';
import { Globe, SearchX } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, type Client } from '../lib/api';
import {
  avisoAltaDominio,
  cuentasUtilizables,
  invalidarTrasAltaOBaja,
  lecturaDominio,
  nombreVisible,
  propiedadPendiente,
  type CuentaCloudflare,
  type DominioCorreo,
  type EstadoAltaDominio,
  type RespuestaAltaDominio,
} from '../lib/cloudflare';
import { coincide } from '../lib/busqueda';
import { mensajeFaltaPropiedad, pedirPruebaPrevia, sugerenciaSinWww, type PruebaPrevia } from '../lib/dominios';
import { dominiosQueCuentan, etiquetaMigracion } from '../lib/cambioDominio';
import { formatDate, plural } from '../lib/format';
import { ordenarPor, type Columna } from '../lib/orden';
import { opcionesCliente, useAltaDesdeEnlace, useClientes, useUsuario } from '../components/gestion/consultas';
import { BandaAviso } from '../components/cloudflare/comun';
import { AvisoComprobacion, PruebaAntesDelAlta } from '../components/dominio/PruebaAntesDelAlta';
import { Botonera, CabeceraVista, rutaCliente } from '../components/gestion/comun';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Field';
import { AvisoError, Dialogo, Hoja, MarcaFondo, Cargando, Vacio, type Veredicto } from '../ui/kit';
import {
  BarraLista,
  Buscador,
  ColumnaOrden,
  FILAS_CON_BARRA,
  SelectorFiltro,
  SelectorOrden,
  useBusqueda,
  useOrden,
} from '../ui/listas';
import { useToast } from '../ui/toast';

/**
 * Registro de dominios: una fila por dominio medido. El dominio es el dato que
 * identifica la fila, así que en pantalla estrecha ocupa línea propia y se
 * parte si hace falta; nunca se recorta ni obliga a desplazar en horizontal.
 */

/** Fuera de rango primero; después, lo que vigilar, sin dato y, al final, lo activo. */
const URGENCIA: Record<Veredicto, number> = { fuera: 3, vigilar: 2, 'sin-dato': 1, normal: 0 };

/** El filtro «Estado», con la dirección que se puede enlazar (`?estado=pendiente`). */
const ESTADOS: readonly { valor: string; texto: string; veredicto: Veredicto }[] = [
  { valor: 'activo', texto: 'Activo', veredicto: 'normal' },
  { valor: 'pendiente', texto: 'DNS pendiente', veredicto: 'vigilar' },
  { valor: 'incorrecto', texto: 'DNS incorrecto', veredicto: 'fuera' },
  { valor: 'sin-datos', texto: 'Sin datos', veredicto: 'sin-dato' },
];

interface Fila {
  domain: DominioCorreo;
  visible: string;
  cliente: string;
  veredicto: Veredicto;
  etiqueta: string;
}

const COLUMNAS: readonly Columna<Fila>[] = [
  {
    clave: 'estado',
    texto: 'Estado',
    tipo: 'numero',
    valor: (f) => URGENCIA[f.veredicto],
    sentidos: ['por revisar primero', 'activos primero'],
  },
  { clave: 'dominio', texto: 'Dominio', tipo: 'texto', valor: (f) => f.visible },
  { clave: 'cliente', texto: 'Cliente', tipo: 'texto', valor: (f) => f.cliente },
  {
    clave: 'dns',
    texto: 'Registros DNS',
    tipo: 'numero',
    valor: ({ domain: { dnsStatus: dns } }) => (dns.requiredTotal ? (dns.requiredOk ?? 0) / dns.requiredTotal : null),
    sentidos: ['completos primero', 'incompletos primero'],
  },
  { clave: 'comprobado', texto: 'Comprobado', tipo: 'fecha', valor: (f) => f.domain.lastCheckedAt },
];
const COLUMNAS_SIN_CLIENTE = COLUMNAS.filter((c) => c.clave !== 'cliente');

/**
 * `clienteFijo`: la misma vista dentro de la ficha de un cliente (pestaña
 * «Dominios»): solo sus dominios, el alta ya a su nombre y una cabecera
 * compacta bajo la del cliente.
 */
export default function Dominios({ isAdmin, clienteFijo }: { isAdmin: boolean; clienteFijo?: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const idCasilla = useId();
  const idPrueba = useId();
  const usuario = useUsuario();
  const { clientes } = useClientes(usuario);
  const [open, setOpen] = useState(false);
  const [domainName, setDomainName] = useState('');
  const [clientId, setClientId] = useState('');
  const [autoDns, setAutoDns] = useState(true);
  const [error, setError] = useState('');
  // El servidor pregunta antes de dar de alta www.<dominio> (domain_www).
  const [avisoWww, setAvisoWww] = useState<{ mensaje: string; sugerido: string | null } | null>(null);
  // El TXT que hay que añadir antes del alta (a la administración no se le pide).
  const [prueba, setPrueba] = useState<PruebaPrevia | null>(null);
  const [confirmado, setConfirmado] = useState(false);

  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ domains: DominioCorreo[] }>('/api/domains'),
  });
  const clients = useQuery({
    queryKey: ['clients'],
    queryFn: () => api.get<{ clients: Client[] }>('/api/clients'),
    enabled: isAdmin,
  });
  const cuentas = useQuery({
    queryKey: ['cloudflare-accounts'],
    queryFn: () => api.get<{ accounts: CuentaCloudflare[] }>('/api/cloudflare/accounts'),
  });

  // Cuentas que servirían para el cliente elegido: las suyas y, si quien da
  // de alta es el administrador, también las de la instancia.
  // (Un cliente solo recibe sus propias cuentas.)
  const todas = cuentas.data?.accounts ?? [];
  const utilizables = isAdmin
    ? cuentasUtilizables(todas, { clientId: clientId || null, isAdmin: true })
    : todas;
  const hayCloudflare = utilizables.length > 0;

  // El dominio anterior de un cambio de dominio abierto no cuenta en el plan
  // (el uso del cliente sí lo incluye): se descuenta como hace el servidor.
  const usadosEnPlan = (cliente: { id: string; usage: { domains: number } }) =>
    dominiosQueCuentan(
      cliente.usage.domains,
      (domains.data?.domains ?? []).filter((d) => d.clientId === cliente.id),
    );

  // Límite del plan: un cliente (o el administrador en la ficha de uno) lo
  // ve antes de rellenar nada; en la lista de todos, al elegir el cliente en
  // el formulario.
  const clienteContexto = clienteFijo
    ? clientes.get(clienteFijo)
    : !isAdmin
      ? [...clientes.values()][0]
      : undefined;
  const usadosContexto = clienteContexto ? usadosEnPlan(clienteContexto) : 0;
  const limiteContexto = clienteContexto ? usadosContexto >= clienteContexto.plan.maxDomains : false;
  const altaVetada = limiteContexto || Boolean(clienteContexto?.suspended);
  const verCliente = isAdmin && !clienteFijo;
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useBusqueda();
  const filtroCliente = verCliente ? (params.get('cliente') ?? '') : '';
  const filtroEstado = ESTADOS.find((e) => e.valor === params.get('estado'));
  const [orden, setOrden] = useOrden(verCliente ? COLUMNAS : COLUMNAS_SIN_CLIENTE, 'estado');
  const elegido = isAdmin && clientId ? clientes.get(clientId) : undefined;
  const limiteElegido = elegido ? usadosEnPlan(elegido) >= elegido.plan.maxDomains : false;

  const create = useMutation({
    mutationFn: async (confirmWww: boolean): Promise<RespuestaAltaDominio | { prueba: PruebaPrevia }> => {
      const pedido = hayCloudflare && autoDns;
      if (!isAdmin && !prueba) {
        const previa = await pedirPruebaPrevia(domainName, { autoDns: pedido, confirmWww });
        if (previa.necesaria) {
          setConfirmado(confirmWww);
          return { prueba: previa };
        }
      }
      return api.post<RespuestaAltaDominio>('/api/domains', {
        domain: domainName,
        clientId: isAdmin ? clientId : undefined,
        ...(pedido ? { autoDns: true } : {}),
        ...(confirmWww ? { confirmWww: true } : {}),
      });
    },
    onSuccess: async (data) => {
      if ('prueba' in data) {
        setAvisoWww(null);
        setPrueba(data.prueba);
        return;
      }
      await invalidarTrasAltaOBaja(queryClient, data.domain.clientId);
      setOpen(false);
      const pedido = hayCloudflare && autoDns;
      const aviso = avisoAltaDominio(data, pedido);
      toast(aviso.tono, aviso.texto);
      const alta: EstadoAltaDominio = {
        autoDns: pedido,
        cloudflare: data.cloudflare ?? null,
        ...(data.cloudflareReason ? { cloudflareReason: data.cloudflareReason } : {}),
      };
      navigate(`/dominios/${data.domain.id}`, { state: { alta } });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'domain_www') {
        setAvisoWww({ mensaje: err.message, sugerido: sugerenciaSinWww(domainName) });
        return;
      }
      setError(
        mensajeFaltaPropiedad(err) ??
          (err instanceof ApiError ? err.message : 'No se ha podido dar de alta el dominio. Vuelve a intentarlo.'),
      );
    },
  });

  function abrir() {
    // Cada alta empieza de cero: un cliente elegido antes no debe arrastrarse.
    setDomainName('');
    setClientId(clienteFijo ?? '');
    setAutoDns(true);
    setError('');
    setAvisoWww(null);
    setPrueba(null);
    setConfirmado(false);
    create.reset();
    setOpen(true);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setAvisoWww(null);
    create.mutate(prueba ? confirmado : false);
  }

  function usarOtroDominio() {
    setPrueba(null);
    setConfirmado(false);
    setError('');
  }

  // «Añadir dominio» del resumen: con el plan lleno o la cuenta suspendida el
  // botón está desactivado, y el atajo tampoco abre el alta.
  useAltaDesdeEnlace(() => {
    if (!altaVetada) abrir();
  }, !domains.isPending);

  function setFiltro(clave: 'cliente' | 'estado', valor: string) {
    const next = new URLSearchParams(params);
    if (valor) next.set(clave, valor);
    else next.delete(clave);
    setParams(next, { replace: true });
  }

  const list = useMemo(() => {
    const nombres = new Map((clients.data?.clients ?? []).map((c) => [c.id, c.name]));
    return (domains.data?.domains ?? [])
      .filter((d) => !clienteFijo || d.clientId === clienteFijo)
      .map((domain): Fila => ({
        domain,
        visible: nombreVisible(domain),
        cliente: nombres.get(domain.clientId) ?? '',
        ...lecturaDominio(domain),
      }))
      .sort((a, b) => a.visible.localeCompare(b.visible, 'es'));
  }, [domains.data, clients.data, clienteFijo]);
  const filtrados = useMemo(
    () =>
      ordenarPor(
        list.filter(
          (f) =>
            (!filtroCliente || f.domain.clientId === filtroCliente) &&
            (!filtroEstado || f.veredicto === filtroEstado.veredicto) &&
            coincide([f.visible, f.domain.domain, f.cliente], q),
        ),
        orden,
      ),
    [list, filtroCliente, filtroEstado, q, orden],
  );
  const puestos = Number(Boolean(filtroCliente)) + Number(Boolean(filtroEstado));
  const hayFiltros = Boolean(q.trim()) || puestos > 0;
  const activos = list.filter((f) => f.veredicto === 'normal').length;

  const recuento =
    !domains.isPending && (clienteContexto || list.length > 0)
      ? hayFiltros
        ? `${filtrados.length} de ${plural(list.length, 'dominio', 'dominios')}`
        : clienteContexto
          ? `${usadosContexto} de ${plural(clienteContexto.plan.maxDomains, 'dominio', 'dominios')} · ${plural(activos, 'activo', 'activos')}`
          : `${plural(list.length, 'dominio', 'dominios')} · ${plural(activos, 'activo', 'activos')}`
      : null;

  return (
    <>
      <CabeceraVista
        title="Dominios"
        enPestana={Boolean(clienteFijo)}
        meta={recuento && <span role="status">{recuento}</span>}
        actions={
          <Button variant="principal" onClick={abrir} disabled={altaVetada}>
            Añadir dominio
          </Button>
        }
      />

      {/* La administración ya ve la suspensión en la cabecera de la ficha del cliente. */}
      {!isAdmin && clienteContexto?.suspended && (
        <div className="mb-4">
          <BandaAviso titulo="Cuenta suspendida">
            Mientras la cuenta esté suspendida no se pueden añadir dominios. Ponte en contacto con tu
            proveedor.
          </BandaAviso>
        </div>
      )}

      {limiteContexto && clienteContexto && !clienteContexto.suspended && (
        <div className="mb-4">
          <BandaAviso titulo="Límite del plan">
            Se ha alcanzado el máximo de dominios del plan ({plural(clienteContexto.plan.maxDomains, 'dominio', 'dominios')}).
            {isAdmin
              ? ' Para añadir otro, elimina alguno o cambia el plan del cliente en «Resumen».'
              : ' Para añadir otro, elimina alguno o solicita a tu proveedor una ampliación del plan.'}
          </BandaAviso>
        </div>
      )}

      {domains.isPending ? (
        <Hoja>
          <Cargando label="Cargando los dominios…" />
        </Hoja>
      ) : domains.isError ? (
        <AvisoError onRetry={() => void domains.refetch()} retrying={domains.isFetching}>
          No se ha podido cargar la lista de dominios.
        </AvisoError>
      ) : list.length === 0 ? (
        <Hoja>
          <Vacio icono={Globe}
            title="Todavía no hay dominios"
            action={
              <Button variant="perfil" onClick={abrir} disabled={altaVetada}>
                Añadir el primero
              </Button>
            }
          >
            {clienteFijo
              ? 'Da de alta un dominio del cliente (por ejemplo, suempresa.com) para crear buzones con esa dirección.'
              : 'Da de alta un dominio (por ejemplo, miempresa.com) para crear buzones con esa dirección.'}{' '}
            Funciona cuando sus registros DNS coinciden con los de su ficha.
          </Vacio>
        </Hoja>
      ) : (
        <Hoja flush>
          {(list.length >= FILAS_CON_BARRA || hayFiltros) && (
            <BarraLista
              puestos={puestos}
              busqueda={<Buscador valor={q} onChange={setQ} etiqueta="Buscar dominios" marcador={verCliente ? 'Dominio o cliente' : 'Dominio'} />}
            >
              {verCliente && (
                <SelectorFiltro
                  etiqueta="Cliente"
                  todos="Todos los clientes"
                  valor={filtroCliente}
                  opciones={opcionesCliente(clientes)}
                  onChange={(v) => setFiltro('cliente', v)}
                />
              )}
              <SelectorFiltro
                etiqueta="Estado"
                todos="Todos los estados"
                valor={filtroEstado?.valor ?? ''}
                opciones={ESTADOS}
                onChange={(v) => setFiltro('estado', v)}
              />
              <SelectorOrden orden={orden} onChange={setOrden} soloEstrecha />
            </BarraLista>
          )}

          <div className="regla-cabecera hidden items-baseline gap-x-4 bg-hoja-2 px-4 py-2 xl:flex">
            <ColumnaOrden orden={orden} clave="dominio" onChange={setOrden} className="min-w-0 flex-1" />
            {verCliente && <ColumnaOrden orden={orden} clave="cliente" onChange={setOrden} className="shrink-0 basis-40" />}
            <ColumnaOrden orden={orden} clave="dns" onChange={setOrden} className="shrink-0 basis-28" />
            <ColumnaOrden orden={orden} clave="comprobado" onChange={setOrden} className="shrink-0 basis-28" />
            <ColumnaOrden orden={orden} clave="estado" onChange={setOrden} className="shrink-0 basis-28 text-right" />
          </div>

          {filtrados.length === 0 && (
            <Vacio
              icono={SearchX}
              title="Ningún dominio coincide"
              action={
                <Button variant="perfil" onClick={() => setParams({}, { replace: true })}>
                  Restablecer filtros
                </Button>
              }
            />
          )}
          <ul>
            {filtrados.map(({ domain, visible, cliente, veredicto, etiqueta }) => {
              const requiredOk = domain.dnsStatus.requiredOk ?? 0;
              const requiredTotal = domain.dnsStatus.requiredTotal ?? 0;
              const registros = requiredTotal > 0 ? `${requiredOk}/${requiredTotal}` : '—';
              return (
                <li
                  key={domain.id}
                  className={`regla-fila group relative grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5
                    transition-colors duration-100 last:border-b-0 hover:bg-hoja-2 xl:flex xl:gap-x-4
                    ${veredicto === 'fuera' ? 'fila-fuera' : veredicto === 'vigilar' ? 'fila-vigilar' : ''}`}
                >
                  <div className="min-w-0 xl:grow xl:basis-0">
                    {/* Pulsar la fila abre la ficha. */}
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <Link
                        to={`/dominios/${domain.id}`}
                        className="valor min-w-0 text-base font-medium text-tinta [overflow-wrap:anywhere] after:absolute
                          after:inset-0 after:content-[''] group-hover:underline"
                      >
                        {visible}
                      </Link>
                      {domain.cloudflare && <span className="rotulo whitespace-nowrap max-xl:hidden">Cloudflare</span>}
                      {propiedadPendiente(domain) && (
                        <span className="rotulo whitespace-nowrap text-vigilar">Propiedad pendiente</span>
                      )}
                    </p>
                    {visible !== domain.domain && (
                      <span className="valor block text-sm text-tinta-3 [overflow-wrap:anywhere]">{domain.domain}</span>
                    )}
                    {domain.migracion && (
                      <span className="block text-sm text-tinta-2 [overflow-wrap:anywhere]">
                        {etiquetaMigracion(domain.migracion, isAdmin)}
                      </span>
                    )}
                    <p className="text-sm text-tinta-3 [overflow-wrap:anywhere] xl:hidden">
                      {verCliente && cliente && `${cliente} · `}
                      <span className="whitespace-nowrap">DNS {registros}</span>
                    </p>
                  </div>

                  {verCliente && (
                    <span className="relative z-10 hidden min-w-0 shrink-0 basis-40 xl:block">
                      {/* A los dominios de su ficha: se sigue en la misma tarea, con su contexto. */}
                      <Link
                        to={rutaCliente(domain.clientId, 'dominios')}
                        className="line-clamp-2 text-sm text-tinta-2 [overflow-wrap:anywhere] hover:text-marca hover:underline"
                      >
                        {cliente || '—'}
                      </Link>
                    </span>
                  )}
                  <span className="valor hidden shrink-0 basis-28 text-sm text-tinta-2 xl:block">{registros}</span>
                  <span className="hidden shrink-0 basis-28 text-sm text-tinta-3 xl:block">{formatDate(domain.lastCheckedAt)}</span>

                  <span className="shrink-0 xl:basis-28 xl:text-right">
                    <MarcaFondo veredicto={veredicto}>{etiqueta}</MarcaFondo>
                  </span>
                </li>
              );
            })}
          </ul>
        </Hoja>
      )}

      <Dialogo
        open={open}
        onClose={() => setOpen(false)}
        title={prueba ? 'Comprobación del dominio' : 'Añadir dominio'}
        pie={
          // Con un dominio largo el registro llena el móvil: los botones, siempre a la vista.
          prueba ? (
            <Botonera>
              <Button type="button" variant="plano" onClick={usarOtroDominio}>
                Usar otro dominio
              </Button>
              <Button type="submit" form={idPrueba} variant="principal" busy={create.isPending}>
                Comprobar y dar de alta
              </Button>
            </Botonera>
          ) : undefined
        }
      >
        {prueba ? (
          <form id={idPrueba} onSubmit={submit} className="flex flex-col gap-4">
            <PruebaAntesDelAlta dominio={prueba.domainUnicode} registro={prueba.record} />
            {error && <AvisoComprobacion causa={create.error} texto={error} />}
          </form>
        ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          {verCliente && (
            <Select
              label="Cliente propietario"
              required
              value={clientId}
              onChange={(e) => {
                setClientId(e.target.value);
                setError('');
              }}
              error={clients.isError ? 'No se ha podido cargar la lista de clientes.' : undefined}
            >
              <option value="">Selecciona un cliente…</option>
              {(clients.data?.clients ?? []).map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </Select>
          )}
          {limiteElegido && elegido && (
            <BandaAviso titulo="Límite del plan">
              {elegido.name} ha alcanzado el máximo de dominios de su plan «{elegido.plan.name}» (
              {plural(elegido.plan.maxDomains, 'dominio', 'dominios')}). Para añadir otro, cambia el plan del
              cliente desde su ficha o elimina alguno de sus dominios.
            </BandaAviso>
          )}
          <Input
            label="Dominio"
            required
            mono
            value={domainName}
            onChange={(e) => {
              setDomainName(e.target.value);
              setError('');
              setAvisoWww(null);
            }}
            placeholder="miempresa.com"
            autoComplete="off"
            help="Sin «http://» ni rutas. Se admiten dominios con «ñ» y acentos. Es necesario poder editar su DNS en el proveedor (Cloudflare, IONOS…)."
          />

          {hayCloudflare && (
            <div className="rounded-lg border border-regla bg-hoja-2 px-3 py-2.5">
              <label htmlFor={idCasilla} className="flex cursor-pointer items-baseline gap-2.5">
                <input
                  id={idCasilla}
                  type="checkbox"
                  checked={autoDns}
                  onChange={(e) => setAutoDns(e.target.checked)}
                  className="mt-0.5 shrink-0"
                />
                <span className="text-base text-tinta">
                  Configurar el DNS automáticamente en Cloudflare
                </span>
              </label>
              <p className="mt-1 max-w-[70ch] text-sm text-tinta-2">
                La zona del dominio debe estar en una cuenta conectada (
                {utilizables.map((c) => c.label).join(', ')}). Solo se crean los registros que
                faltan; los que ya existen (también un SPF que haya que completar) no se modifican
                y se pueden revisar y aplicar en la ficha del dominio. Si el correo del dominio
                llega ahora a otro proveedor, el SPF y el DMARC se crean junto con el MX cuando
                hagas el cambio desde la ficha.
              </p>
            </div>
          )}

          {avisoWww && (
            <BandaAviso titulo="Revisa el dominio">
              <p>{avisoWww.mensaje}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {avisoWww.sugerido && (
                  <Button
                    type="button"
                    variant="perfil"
                    onClick={() => {
                      setDomainName(avisoWww.sugerido!);
                      setAvisoWww(null);
                    }}
                  >
                    Usar {avisoWww.sugerido}
                  </Button>
                )}
                <Button type="button" variant="plano" busy={create.isPending} onClick={() => create.mutate(true)}>
                  Mantener el subdominio www
                </Button>
              </div>
            </BandaAviso>
          )}
          {error && <AvisoError>{error}</AvisoError>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="plano" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" variant="principal" busy={create.isPending} disabled={limiteElegido}>
              {hayCloudflare && autoDns ? 'Dar de alta y configurar' : isAdmin ? 'Dar de alta' : 'Continuar'}
            </Button>
          </div>
        </form>
        )}
      </Dialogo>
    </>
  );
}
