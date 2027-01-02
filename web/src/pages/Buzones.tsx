import { useMemo, useState, type FormEvent } from 'react';
import { ChevronRight, Globe, Inbox, SearchX } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Alias, type DomainRecord, type Mailbox } from '../lib/api';
import { coincide } from '../lib/busqueda';
import { plural } from '../lib/format';
import {
  errorNombreBuzon,
  formatBytes,
  formatQuota,
  limiteContratado,
  mensajeDe,
  ordenVeredicto,
  veredictoUso,
  type BulkResponse,
} from '../lib/gestion';
import { Button, estiloBoton } from '../ui/Button';
import { ordenarPor, type Columna } from '../lib/orden';
import { Input } from '../ui/Field';
import { Dialogo, Hoja, MarcaFondo, Cargando, Vacio } from '../ui/kit';
import {
  BarraLista,
  Buscador,
  ColumnaOrden,
  Direccion,
  EnLinea,
  FILAS_CON_BARRA,
  SelectorFiltro,
  SelectorOrden,
  useBusqueda,
  useOrden,
} from '../ui/listas';
import { AltaMasiva } from '../components/gestion/AltaMasiva';
import { CambiarEstadoMasivo } from '../components/gestion/CambiarEstadoMasivo';
import {
  BandaAviso,
  BandaError,
  Botonera,
  CabeceraVista,
  dominioInicialDisponible,
  Opcion,
  rutaCliente,
  SelectorDominio,
  type MotivoBloqueoDominio,
} from '../components/gestion/comun';
import { opcionesCliente, useAltaDesdeEnlace, useClientes, useUsuario, type FichaCliente } from '../components/gestion/consultas';
import { esPropiedadPendiente } from '../lib/dominios';
import { propiedadPendiente } from '../lib/cloudflare';
import { FichaBuzon, type VistaFicha } from '../components/gestion/FichaBuzon';
import { LineaUsuarioPendiente } from '../components/cambio-dominio/ActualizarUsuario';
import { motivoAltaBloqueada } from '../lib/cambioDominio';

/** Nombre legible del dominio (con «ñ» o acentos si los tiene). */
function nombreDominio(d: DomainRecord): string {
  return d.domainUnicode || d.domain;
}

const COLUMNAS: readonly Columna<Mailbox>[] = [
  { clave: 'dominio', texto: 'Dominio', tipo: 'texto', valor: (m) => m.domain },
  { clave: 'buzon', texto: 'Buzón', tipo: 'texto', valor: (m) => m.email },
  { clave: 'cliente', texto: 'Cliente', tipo: 'texto', valor: (m) => m.clientName },
  // Lo ocupado frente a su cuota, que es lo que pinta la barra.
  { clave: 'ocupacion', texto: 'Ocupación', tipo: 'numero', valor: (m) => (m.usedBytes === null ? null : m.usedBytes / m.quotaMb) },
  { clave: 'estado', texto: 'Estado', tipo: 'numero', sentidos: ['suspendidos primero', 'activos primero'], valor: (m) => (m.status === 'suspended' ? 1 : 0) },
];
const COLUMNAS_SIN_CLIENTE = COLUMNAS.filter((c) => c.clave !== 'cliente');

interface FichaAbierta {
  id: string;
  vista: VistaFicha;
  password?: string;
  /** Copia del buzón por si la lista aún no lo incluye (recién creado). */
  mailbox: Mailbox;
  n: number;
}

/**
 * Registro de buzones: tabla reglada agrupada por dominio (o seguida, si se
 * ordena por otra columna), con búsqueda, filtros y orden en la URL para poder
 * enlazarlos, ocupación medida contra la cuota y una ficha por buzón con todas
 * sus acciones.
 *
 * `clienteFijo`: la misma vista dentro de la ficha de un cliente (pestaña
 * «Buzones»). Solo sus buzones y sus dominios, sin selector ni columna de
 * cliente, y con una cabecera compacta bajo la del cliente.
 */
export default function Buzones({ clienteFijo }: { clienteFijo?: string } = {}) {
  const queryClient = useQueryClient();
  const user = useUsuario();
  const isAdmin = user?.role === 'admin';
  const { clientes } = useClientes(user);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useBusqueda();
  const filtroCliente = clienteFijo ?? (isAdmin ? (params.get('cliente') ?? '') : '');
  const filtroDominio = params.get('dominio') ?? '';
  // Con el cliente fijado, su columna y su selector sobran.
  const verCliente = isAdmin && !clienteFijo;
  const [orden, setOrden] = useOrden(verCliente ? COLUMNAS : COLUMNAS_SIN_CLIENTE, 'dominio');
  const sufijo = clienteFijo ? `?clientId=${encodeURIComponent(clienteFijo)}` : '';

  // Los dominios, de la lista común (es corta y la comparten las demás
  // vistas); buzones y alias, solo los del cliente cuando está fijado.
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ domains: DomainRecord[] }>('/api/domains'),
  });
  const mailboxes = useQuery({
    queryKey: clienteFijo ? ['mailboxes', 'cliente', clienteFijo] : ['mailboxes'],
    queryFn: () => api.get<{ mailboxes: Mailbox[] }>(`/api/mailboxes${sufijo}`),
  });
  const aliases = useQuery({
    queryKey: clienteFijo ? ['aliases', 'cliente', clienteFijo] : ['aliases'],
    queryFn: () => api.get<{ aliases: Alias[] }>(`/api/aliases${sufijo}`),
  });

  const [ficha, setFicha] = useState<FichaAbierta | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [altaOpen, setAltaOpen] = useState(false);
  const [estadoOpen, setEstadoOpen] = useState(false);
  const [altaResultado, setAltaResultado] = useState<{ dominio: string; respuesta: BulkResponse } | null>(null);

  function setFiltro(clave: 'cliente' | 'dominio', valor: string) {
    const next = new URLSearchParams(params);
    if (valor) next.set(clave, valor);
    else next.delete(clave);
    // Al cambiar de cliente, el dominio elegido puede no ser suyo.
    if (clave === 'cliente') next.delete('dominio');
    setParams(next, { replace: true });
  }

  function abrirFicha(mailbox: Mailbox, vista: VistaFicha = 'resumen', password?: string) {
    setFicha((prev) => ({ id: mailbox.id, vista, password, mailbox, n: (prev?.n ?? 0) + 1 }));
  }

  const domainList = useMemo(
    () => (domains.data?.domains ?? []).filter((d) => !clienteFijo || d.clientId === clienteFijo),
    [domains.data, clienteFijo],
  );
  const all = useMemo(() => mailboxes.data?.mailboxes ?? [], [mailboxes.data]);

  const dominiosVisibles = useMemo(
    () => (filtroCliente ? domainList.filter((d) => d.clientId === filtroCliente) : domainList),
    [domainList, filtroCliente],
  );

  const filtrados = useMemo(() => {
    const lista = all
      .filter(
        (m) =>
          (!filtroCliente || m.clientId === filtroCliente) &&
          (!filtroDominio || m.domainId === filtroDominio) &&
          coincide([m.email, m.displayName, verCliente ? m.clientName : ''], q),
      )
      // Dentro de cada dominio, y en los empates, «fuera de rango primero» (DESIGN.md).
      .sort(
        (a, b) =>
          ordenVeredicto[veredictoUso(a.usedBytes, a.quotaMb)] - ordenVeredicto[veredictoUso(b.usedBytes, b.quotaMb)] ||
          a.localPart.localeCompare(b.localPart),
      );
    return ordenarPor(lista, orden);
  }, [all, q, filtroCliente, filtroDominio, verCliente, orden]);

  // Por dominio, un grupo por cada uno; por otra columna o con un solo dominio, la lista seguida.
  const dominiosConBuzones = new Set(all.map((m) => m.domainId)).size;
  const agrupados = orden.clave === 'dominio' && dominiosConBuzones > 1;
  const grouped = useMemo(() => {
    if (!agrupados) return [['', filtrados] as const];
    const groups = new Map<string, Mailbox[]>();
    for (const mailbox of filtrados) {
      const group = groups.get(mailbox.domain) || [];
      group.push(mailbox);
      groups.set(mailbox.domain, group);
    }
    return [...groups.entries()];
  }, [filtrados, agrupados]);

  const etiquetaDominio = (d: DomainRecord) => {
    const cliente = verCliente ? clientes.get(d.clientId)?.name : undefined;
    return cliente ? `${d.domain} · ${cliente}` : d.domain;
  };
  // Un dominio de un cliente suspendido o sin plazas, o en un cambio de
  // dominio, no admite buzones: se dice en el selector, no al enviar el formulario.
  const motivoBloqueo: MotivoBloqueoDominio = (d) =>
    motivoAltaBloqueada(d.migracion) ?? bloqueoCliente(clientes.get(d.clientId));

  const fichaMailbox = ficha ? (all.find((m) => m.id === ficha.id) ?? ficha.mailbox) : null;
  const fichaCliente = fichaMailbox?.clientId ? clientes.get(fichaMailbox.clientId) : undefined;
  // El cliente cuyo plan y estado mandan: el propio (usuario de cliente) o
  // el fijado (pestaña de la ficha). En la lista de todos, ninguno.
  const clienteContexto = clienteFijo
    ? clientes.get(clienteFijo)
    : !isAdmin
      ? [...clientes.values()][0]
      : undefined;
  const limiteAlcanzado = clienteContexto
    ? clienteContexto.usage.mailboxes >= clienteContexto.plan.maxMailboxes
    : false;
  // Crear está vetado con el plan lleno o la cuenta suspendida: el botón lo
  // dice antes de rellenar el formulario, no el servidor al enviarlo.
  // Sin ningún dominio con la propiedad comprobada no se puede crear nada: el
  // siguiente paso es la ficha del dominio, no un diálogo sin dominios.
  const pendientesPropiedad = domainList.filter(propiedadPendiente);
  const todosPendientes = domainList.length > 0 && pendientesPropiedad.length === domainList.length;
  const altaBloqueada =
    domainList.length === 0 || todosPendientes || limiteAlcanzado || Boolean(clienteContexto?.suspended);
  const puestos = Number(Boolean(filtroCliente && !clienteFijo)) + Number(Boolean(filtroDominio));
  const hayFiltros = Boolean(q.trim()) || puestos > 0;
  const cargando = mailboxes.isPending || domains.isPending;
  const recuento =
    !cargando && all.length > 0 ? (
      <span role="status">
        {hayFiltros ? (
          `${filtrados.length} de ${plural(all.length, 'buzón', 'buzones')}`
        ) : (
          <>
            {clienteContexto
              ? `${all.length} de ${plural(clienteContexto.plan.maxMailboxes, 'buzón', 'buzones')}`
              : plural(all.length, 'buzón', 'buzones')}
            {dominiosConBuzones > 1 && ` · ${dominiosConBuzones} dominios`}
          </>
        )}
      </span>
    ) : null;
  const irADominios = clienteFijo ? rutaCliente(clienteFijo, 'dominios') : '/dominios';
  // «Crear buzón» del resumen abre el alta, salvo que no se pueda crear.
  useAltaDesdeEnlace(() => {
    if (!altaBloqueada) setCreateOpen(true);
  }, !cargando);

  return (
    <>
      <CabeceraVista
        title="Buzones"
        enPestana={Boolean(clienteFijo)}
        meta={recuento}
        actions={
          <>
            {/* En el móvil, la alta masiva se abre desde «Crear buzón». */}
            {all.length > 0 && (
              <Button variant="perfil" className="max-sm:hidden" disabled={altaBloqueada} onClick={() => setAltaOpen(true)}>
                Alta masiva
              </Button>
            )}
            {clienteContexto && all.length > 1 && (
              <Button variant="perfil" onClick={() => setEstadoOpen(true)}>
                Cambiar estado de varios buzones
              </Button>
            )}
            <Button variant="principal" onClick={() => setCreateOpen(true)} disabled={altaBloqueada}>
              Crear buzón
            </Button>
          </>
        }
      />

      {altaResultado && !altaOpen && (
        <div className="mb-4">
          <BandaAviso>
            Hay credenciales de la última alta masiva sin confirmar.{' '}
            <button type="button" className="underline" onClick={() => setAltaOpen(true)}>
              Ver las credenciales
            </button>
          </BandaAviso>
        </div>
      )}
      {limiteAlcanzado && clienteContexto && !clienteContexto.suspended && (
        <div className="mb-4">
          <LimiteAlcanzado cliente={clienteContexto} isAdmin={isAdmin} />
        </div>
      )}
      {/* La administración ya ve la suspensión en la cabecera de la ficha del cliente. */}
      {!isAdmin && clienteContexto?.suspended && (
        <div className="mb-4">
          <BandaError>
            La cuenta está suspendida: no se puede acceder a los buzones ni crear buzones nuevos. Ponte en
            contacto con tu proveedor.
          </BandaError>
        </div>
      )}

      {cargando ? (
        <Hoja flush>
          <Cargando label="Cargando los buzones…" />
        </Hoja>
      ) : mailboxes.isError || domains.isError ? (
        <BandaError
          onRetry={() => {
            void mailboxes.refetch();
            void domains.refetch();
          }}
        >
          {mensajeDe(mailboxes.error ?? domains.error, 'No se han podido cargar los buzones.')} Comprueba la
          conexión y vuelve a intentarlo.
        </BandaError>
      ) : domainList.length === 0 ? (
        <Hoja flush>
          <Vacio icono={Globe}
            title="Primero se necesita un dominio"
            action={
              <Link to={irADominios} className={estiloBoton('perfil')}>
                Ir a Dominios
              </Link>
            }
          >
            {clienteFijo
              ? 'Da de alta un dominio del cliente en «Dominios»; después podrás crear buzones como nombre@sudominio.com.'
              : 'Da de alta un dominio en «Dominios»; después podrás crear buzones como nombre@tudominio.com.'}
          </Vacio>
        </Hoja>
      ) : all.length === 0 && todosPendientes ? (
        <Hoja flush>
          <Vacio
            icono={Inbox}
            title={
              pendientesPropiedad.length === 1
                ? `Comprueba la propiedad de ${nombreDominio(pendientesPropiedad[0]!)}`
                : 'Comprueba la propiedad de los dominios'
            }
            action={
              <Link to={`/dominios/${pendientesPropiedad[0]!.id}`} className={estiloBoton('perfil')}>
                {pendientesPropiedad.length === 1
                  ? 'Comprobar la propiedad'
                  : `Comprobar ${nombreDominio(pendientesPropiedad[0]!)}`}
              </Link>
            }
          >
            {pendientesPropiedad.length === 1
              ? 'Comprueba la propiedad del dominio antes de crear buzones: apunta su registro MX a este servidor o publica el registro TXT que indica su ficha.'
              : `Comprueba la propiedad de los dominios (${pendientesPropiedad.length} pendientes) antes de crear buzones: apunta el registro MX de cada uno a este servidor o publica el registro TXT que indica su ficha.`}
          </Vacio>
        </Hoja>
      ) : all.length === 0 && limiteAlcanzado ? (
        // Ninguno contratado: la nota de arriba dice qué hacer y no hay nada que crear.
        <Hoja flush>
          <Vacio icono={Inbox} title="Todavía no hay buzones" />
        </Hoja>
      ) : all.length === 0 ? (
        <Hoja flush>
          <Vacio icono={Inbox}
            title="Todavía no hay buzones"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="perfil" disabled={altaBloqueada} onClick={() => setCreateOpen(true)}>
                  Crear el primero
                </Button>
                <Button variant="plano" disabled={altaBloqueada} onClick={() => setAltaOpen(true)}>
                  Alta masiva
                </Button>
              </div>
            }
          >
            Crea buzones como hola@{domainList[0]?.domain}. La contraseña se genera automáticamente y se muestra
            una sola vez.
          </Vacio>
        </Hoja>
      ) : (
        <Hoja flush>
          {(all.length >= FILAS_CON_BARRA || hayFiltros) && (
            <BarraLista
              puestos={puestos}
              busqueda={<Buscador valor={q} onChange={setQ} etiqueta="Buscar buzones" marcador={verCliente ? 'Dirección o cliente' : 'Dirección o nombre'} />}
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
              {dominiosVisibles.length > 1 && (
                <SelectorFiltro
                  etiqueta="Dominio"
                  todos="Todos los dominios"
                  valor={filtroDominio}
                  opciones={dominiosVisibles.map((d) => ({ valor: d.id, texto: d.domain }))}
                  onChange={(v) => setFiltro('dominio', v)}
                />
              )}
              <SelectorOrden orden={orden} onChange={setOrden} />
            </BarraLista>
          )}

          {filtrados.length === 0 ? (
            <Vacio icono={SearchX}
              title="Ningún buzón coincide"
              action={
                <Button variant="perfil" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                  Restablecer filtros
                </Button>
              }
            />
          ) : (
            <>
              {/* Cabecera de columnas: en pantalla estrecha cada dato lleva su rótulo. */}
              <div className="regla-cabecera hidden items-baseline gap-x-4 bg-hoja-2 px-4 py-2 xl:flex">
                <ColumnaOrden orden={orden} clave="buzon" onChange={setOrden} className="min-w-0 grow basis-0" />
                {/* Por dominio, el cliente está en el encabezado de su grupo. */}
                {verCliente && !agrupados && (
                  <ColumnaOrden orden={orden} clave="cliente" onChange={setOrden} className="w-48 shrink-0" />
                )}
                <ColumnaOrden orden={orden} clave="ocupacion" onChange={setOrden} className="w-32 shrink-0" />
                <ColumnaOrden orden={orden} clave="estado" onChange={setOrden} className="w-32 shrink-0" />
                <span className="w-32 shrink-0" />
              </div>

              {grouped.map(([domainName, group]) => (
                <div key={domainName}>
                  {domainName && (
                    <EncabezadoDominio
                      dominio={domainName}
                      cliente={verCliente ? group[0]!.clientName : undefined}
                      clientId={group[0]!.clientId}
                      buzones={group.length}
                    />
                  )}
                  {group.map((mailbox) => (
                    <FilaBuzon
                      key={mailbox.id}
                      mailbox={mailbox}
                      verCliente={verCliente && !agrupados}
                      clienteSuspendido={mailbox.clientId ? clientes.get(mailbox.clientId)?.suspended : undefined}
                      onAbrir={(vista) => abrirFicha(mailbox, vista)}
                    />
                  ))}
                </div>
              ))}
            </>
          )}
        </Hoja>
      )}

      {createOpen && (
        <CrearBuzon
          domains={dominiosVisibles.length > 0 ? dominiosVisibles : domainList}
          dominioInicial={filtroDominio}
          etiquetaDominio={etiquetaDominio}
          motivoBloqueo={motivoBloqueo}
          onClose={() => setCreateOpen(false)}
          onVarios={() => {
            setCreateOpen(false);
            setAltaOpen(true);
          }}
          onCreado={(mailbox, password) => {
            setCreateOpen(false);
            abrirFicha(mailbox, password ? 'credenciales' : 'conectar', password);
          }}
        />
      )}

      {altaOpen && (
        <AltaMasiva
          open
          onClose={() => {
            setAltaOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['mailboxes'] });
          }}
          domains={dominiosVisibles.length > 0 ? dominiosVisibles : domainList}
          dominioInicial={filtroDominio}
          resultado={altaResultado}
          onResultado={setAltaResultado}
          etiquetaDominio={etiquetaDominio}
          motivoBloqueo={motivoBloqueo}
          porContrato={(d) => limiteContratado(clientes.get(d.clientId) ?? {})}
        />
      )}

      {estadoOpen && clienteContexto && (
        <CambiarEstadoMasivo
          buzones={all.filter((m) => m.clientId === clienteContexto.id)}
          cuentaSuspendida={clienteContexto.suspended}
          onClose={() => setEstadoOpen(false)}
        />
      )}

      <FichaBuzon
        key={ficha ? `${ficha.id}-${ficha.n}` : 'ninguna'}
        mailbox={fichaMailbox}
        vistaInicial={ficha?.vista}
        passwordInicial={ficha?.password}
        planQuotaMb={fichaCliente?.plan.mailboxQuotaMb}
        clienteSuspendido={fichaCliente?.suspended}
        aliases={aliases.data?.aliases ?? []}
        onClose={() => setFicha(null)}
      />
    </>
  );
}

/**
 * Motivo por el que un cliente no admite buzones nuevos, o null. El servidor
 * aplica las mismas reglas; aquí se adelantan para no dejar rellenar en vano.
 */
function bloqueoCliente(cliente: FichaCliente | undefined): string | null {
  if (!cliente) return null;
  if (cliente.suspended) return 'Cliente suspendido';
  if (cliente.usage.mailboxes >= cliente.plan.maxMailboxes) return limiteContratado(cliente) ? 'Todos los buzones contratados están en uso' : 'Límite de buzones del plan alcanzado';
  return null;
}

/**
 * Por qué no se puede crear otro buzón. Con todos los contratados en uso basta
 * una nota: es lo habitual en quien paga por buzón. El aviso queda para el
 * máximo del plan y para cuando hay más buzones que contratados (terminó una
 * cuota): ninguno se detiene, pero alguien tiene que decidir.
 */
function LimiteAlcanzado({ cliente, isAdmin }: { cliente: FichaCliente; isAdmin: boolean }) {
  const creados = cliente.usage.mailboxes;
  const maximo = cliente.plan.maxMailboxes;
  if (!limiteContratado(cliente)) {
    return (
      <BandaAviso>
        Se ha alcanzado el máximo de buzones del plan ({maximo}). Para crear más, elimina alguno o{' '}
        {isAdmin ? 'cambia el plan del cliente en «Resumen»' : 'solicita a tu proveedor una ampliación del plan'}.
      </BandaAviso>
    );
  }
  const ampliar = isAdmin ? 'añade su cuota en Skyway' : 'solicita a tu proveedor una ampliación';
  if (creados > maximo) {
    return (
      <BandaAviso>
        Hay {plural(creados, 'buzón', 'buzones')} y {maximo === 0 ? 'ninguno contratado' : plural(maximo, 'contratado', 'contratados')}.
        Todos siguen en funcionamiento. Para crear otro, {ampliar}.
      </BandaAviso>
    );
  }
  return (
    <p className="max-w-[75ch] text-sm text-tinta-2">
      {maximo === 0
        ? 'No hay ningún buzón contratado.'
        : maximo === 1
          ? 'El buzón contratado está en uso.'
          : `Los ${maximo} buzones contratados están en uso.`}{' '}
      Para crear {maximo === 0 ? 'uno' : 'otro'}, {ampliar}.
    </p>
  );
}

/* ---------------------------------- Fila ---------------------------------- */

const rellenoUso = {
  normal: 'bg-normal',
  vigilar: 'bg-vigilar',
  fuera: 'bg-fuera',
  'sin-dato': 'bg-tinta-3',
} as const;

/** Encabezado de los buzones de un dominio: de quién es, y cuántos hay. */
function EncabezadoDominio({
  dominio,
  cliente,
  clientId,
  buzones,
}: {
  dominio: string;
  cliente?: string;
  clientId?: string;
  buzones: number;
}) {
  return (
    <div className="regla-fila flex items-baseline justify-between gap-x-4 bg-hoja-2 px-4 pb-1.5 pt-4">
      <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-semibold text-tinta [overflow-wrap:anywhere]">{dominio}</span>
        {cliente && clientId && (
          // A los buzones de su ficha: se sigue en la misma tarea, con su contexto.
          <Link
            to={rutaCliente(clientId, 'buzones')}
            className="text-tinta-2 [overflow-wrap:anywhere] hover:text-marca hover:underline"
          >
            {cliente}
          </Link>
        )}
      </h2>
      <span className="valor shrink-0 text-sm text-tinta-3">
        {buzones}
        <span className="sr-only"> {buzones === 1 ? 'buzón' : 'buzones'}</span>
      </span>
    </div>
  );
}

function FilaBuzon({
  mailbox,
  verCliente,
  clienteSuspendido,
  onAbrir,
}: {
  mailbox: Mailbox;
  verCliente: boolean;
  clienteSuspendido?: boolean;
  onAbrir: (vista: VistaFicha) => void;
}) {
  const veredicto = veredictoUso(mailbox.usedBytes, mailbox.quotaMb);
  const ratio = mailbox.usedBytes !== null ? Math.min(1, mailbox.usedBytes / (mailbox.quotaMb * 1024 * 1024)) : 0;
  const suspendido = mailbox.status === 'suspended' ? 'Suspendido' : clienteSuspendido ? 'Cliente suspendido' : null;
  // El veredicto de ocupación tiñe la fila entera (DESIGN.md).
  const tinte = veredicto === 'fuera' ? 'fila-fuera' : veredicto === 'vigilar' ? 'fila-vigilar' : '';
  return (
    <div
      className={`regla-fila group relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5
        transition-colors duration-100 last:border-b-0 hover:bg-hoja-2 xl:flex xl:gap-x-4 ${tinte}`}
    >
      {/* El dato que identifica la fila, nunca truncado. Pulsar la fila abre su ficha. */}
      <div className="contents xl:block xl:min-w-0 xl:grow xl:basis-0">
        <button
          type="button"
          onClick={() => onAbrir('resumen')}
          className="valor col-span-2 text-left text-base font-medium text-tinta after:absolute after:inset-0
            after:content-[''] group-hover:underline"
        >
          <Direccion>{mailbox.email}</Direccion>
        </button>
        <div className="col-start-1 min-w-0">
          <p className="text-sm text-tinta-3 xl:hidden">
            <EnLinea datos={[mailbox.displayName || 'Sin nombre visible', verCliente && mailbox.clientName]} />
          </p>
          <p className="hidden text-sm text-tinta-3 [overflow-wrap:anywhere] xl:block">
            {mailbox.displayName || 'Sin nombre visible'}
          </p>
          {mailbox.loginPending && (
            <LineaUsuarioPendiente login={mailbox.login} onActualizar={() => onAbrir('usuario')} className="relative z-10 mt-0.5" />
          )}
        </div>
      </div>

      {verCliente && (
        <div className="relative z-10 hidden w-48 shrink-0 xl:block">
          {mailbox.clientId ? (
            // A los buzones de su ficha: se sigue en la misma tarea, con su contexto.
            <Link
              to={rutaCliente(mailbox.clientId, 'buzones')}
              className="line-clamp-2 text-sm text-tinta-2 [overflow-wrap:anywhere] hover:text-marca hover:underline"
            >
              {mailbox.clientName}
            </Link>
          ) : (
            <span className="text-sm text-tinta-3">—</span>
          )}
        </div>
      )}

      <div className="col-start-1 flex flex-wrap items-center gap-x-3 gap-y-1 xl:w-32 xl:shrink-0 xl:flex-col xl:items-start">
        <span className={`valor text-sm ${veredicto === 'fuera' ? 'text-fuera' : veredicto === 'vigilar' ? 'text-vigilar' : 'text-tinta-2'}`}>
          <span className="sr-only">Ocupación: </span>
          {mailbox.usedBytes === null ? '—' : formatBytes(mailbox.usedBytes)}
          <span className="text-tinta-3"> / {formatQuota(mailbox.quotaMb)}</span>
        </span>
        <div
          role="meter"
          aria-label={`Ocupación de ${mailbox.email}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(ratio * 100)}
          className="h-1 w-20 bg-hoja-3 xl:w-32"
        >
          <div className={`h-full ${rellenoUso[veredicto]}`} style={{ width: `${Math.max(ratio * 100, ratio > 0 ? 2 : 0)}%` }} />
        </div>
        {/* En pantalla estrecha, el estado va debajo de la ocupación. */}
        <span className="xl:hidden">
          <MarcaFondo veredicto={suspendido ? 'fuera' : 'normal'}>{suspendido ?? 'Activo'}</MarcaFondo>
        </span>
      </div>

      <div className="hidden w-32 shrink-0 xl:block">
        {suspendido ? <MarcaFondo veredicto="fuera">{suspendido}</MarcaFondo> : <MarcaFondo veredicto="normal">Activo</MarcaFondo>}
      </div>

      <div className="col-start-2 row-span-2 row-start-2 flex items-center justify-end gap-2 xl:w-32">
        <Button variant="plano" className="zona-tactil relative z-10 px-2.5" onClick={() => onAbrir('conectar')}>
          Conectar<span className="sr-only"> {mailbox.email}</span>
        </Button>
        {/* La fila entera lleva a la ficha. */}
        <ChevronRight className="h-4 w-4 shrink-0 text-tinta-3 transition-colors duration-100 group-hover:text-tinta" aria-hidden />
      </div>
    </div>
  );
}

/* ------------------------------- Crear buzón ------------------------------ */

function CrearBuzon({
  domains,
  dominioInicial,
  etiquetaDominio,
  motivoBloqueo,
  onClose,
  onVarios,
  onCreado,
}: {
  domains: DomainRecord[];
  dominioInicial: string;
  etiquetaDominio: (d: DomainRecord) => string;
  motivoBloqueo: MotivoBloqueoDominio;
  onClose: () => void;
  /** Crear varios a la vez: la alta masiva. */
  onVarios: () => void;
  onCreado: (mailbox: Mailbox, password?: string) => void;
}) {
  const queryClient = useQueryClient();
  const [domainId, setDomainId] = useState(() => dominioInicialDisponible(domains, dominioInicial, motivoBloqueo));
  const [localPart, setLocalPart] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [modo, setModo] = useState<'generar' | 'propia'>('generar');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api.post<{ mailbox: Mailbox; password?: string }>('/api/mailboxes', {
        domainId,
        localPart,
        displayName,
        password: modo === 'propia' ? password : undefined,
      }),
    onSuccess: async (data) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['mailboxes'] }),
        queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['clients'] }),
        // Uso frente al plan en la ficha del cliente.
        queryClient.invalidateQueries({ queryKey: ['client'] }),
      ]);
      onCreado(data.mailbox, data.password);
    },
    onError: (err) => {
      if (esPropiedadPendiente(err)) void queryClient.invalidateQueries({ queryKey: ['domains'] });
      setError(mensajeDe(err, 'No se ha podido crear el buzón.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const errorNombre = errorNombreBuzon(localPart.trim().toLowerCase());
    if (!domainId) {
      setError('Selecciona un dominio que admita buzones.');
      return;
    }
    if (errorNombre) {
      setError(`Nombre del buzón: ${errorNombre}`);
      return;
    }
    if (modo === 'propia' && password.length < 10) {
      setError('La contraseña debe tener al menos 10 caracteres.');
      return;
    }
    setError('');
    create.mutate();
  }

  // Un error ya mostrado deja de ser cierto en cuanto se corrige el formulario.
  function limpiar<T>(set: (v: T) => void) {
    return (v: T) => {
      setError('');
      set(v);
    };
  }

  return (
    <Dialogo open onClose={onClose} title="Crear buzón">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <SelectorDominio
          domains={domains}
          value={domainId}
          onChange={limpiar(setDomainId)}
          etiquetaDominio={etiquetaDominio}
          motivoBloqueo={motivoBloqueo}
          uso="buzones"
        />
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[10rem] flex-1">
            <Input
              label="Nombre del buzón"
              mono
              autoComplete="off"
              value={localPart}
              onChange={(e) => limpiar(setLocalPart)(e.target.value)}
              placeholder="hola"
            />
          </div>
          <span className="valor pb-2.5 text-sm text-tinta-3 [overflow-wrap:anywhere]">
            @{domains.find((d) => d.id === domainId)?.domain || '…'}
          </span>
        </div>
        <Input
          label="Nombre visible (opcional)"
          maxLength={80}
          value={displayName}
          onChange={(e) => limpiar(setDisplayName)(e.target.value)}
          placeholder="Equipo de soporte"
        />
        <fieldset className="flex flex-col gap-2.5">
          <legend className="rotulo mb-2">Contraseña</legend>
          <Opcion
            name="crear-modo"
            checked={modo === 'generar'}
            onChange={() => limpiar(setModo)('generar')}
            label="Generar una contraseña segura"
            help="Se mostrará una sola vez, junto con los datos para conectar dispositivos."
          />
          <Opcion
            name="crear-modo"
            checked={modo === 'propia'}
            onChange={() => limpiar(setModo)('propia')}
            label="Escribir una contraseña"
          />
        </fieldset>
        {modo === 'propia' && (
          <Input
            label="Contraseña"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => limpiar(setPassword)(e.target.value)}
            help="Mínimo 10 caracteres."
          />
        )}
        <p className="text-sm text-tinta-3">
          La cuota es la máxima del plan; se puede reducir después en la ficha del buzón.
        </p>
        <button type="button" onClick={onVarios} className="self-start text-sm text-tinta-2 underline hover:text-tinta sm:hidden">
          Crear varios a la vez
        </button>
        {error && <BandaError>{error}</BandaError>}
        <Botonera>
          <Button type="button" variant="plano" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" variant="principal" busy={create.isPending} disabled={!domainId}>
            Crear buzón
          </Button>
        </Botonera>
      </form>
    </Dialogo>
  );
}
