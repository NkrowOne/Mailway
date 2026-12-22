import { useMemo, useState, type FormEvent } from 'react';
import { Forward, Globe, Pencil, SearchX, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Alias as AliasType, type DomainRecord, type Mailbox } from '../lib/api';
import { coincide } from '../lib/busqueda';
import { plural } from '../lib/format';
import { errorNombreBuzon, esCorreoValido, mensajeDe } from '../lib/gestion';
import { ordenarPor, type Columna } from '../lib/orden';
import { Button, estiloBoton } from '../ui/Button';
import { Input } from '../ui/Field';
import { Dialogo, Hoja, Cargando, Vacio } from '../ui/kit';
import {
  BarraLista,
  Buscador,
  ColumnaOrden,
  Direccion,
  FILAS_CON_BARRA,
  SelectorFiltro,
  SelectorOrden,
  useBusqueda,
  useOrden,
} from '../ui/listas';
import { useToast } from '../ui/toast';
import {
  BandaAviso,
  BandaError,
  Botonera,
  CabeceraVista,
  Casilla,
  dominioInicialDisponible,
  rutaCliente,
  SelectorDominio,
  type MotivoBloqueoDominio,
} from '../components/gestion/comun';
import { opcionesCliente, useClientes, useUsuario, type FichaCliente } from '../components/gestion/consultas';
import { motivoAltaBloqueada } from '../lib/cambioDominio';
import { esPropiedadPendiente } from '../lib/dominios';

const MAX_DESTINOS = 20;

const dominioDe = (a: AliasType): string => a.domain ?? a.email.split('@')[1] ?? '';
const COLUMNAS: readonly Columna<AliasType>[] = [
  { clave: 'dominio', texto: 'Dominio', tipo: 'texto', valor: dominioDe },
  { clave: 'alias', texto: 'Alias', tipo: 'texto', valor: (a) => a.email },
  { clave: 'cliente', texto: 'Cliente', tipo: 'texto', valor: (a) => a.clientName },
  { clave: 'alta', texto: 'Alta', tipo: 'fecha', valor: (a) => a.createdAt },
];
const COLUMNAS_SIN_CLIENTE = COLUMNAS.filter((c) => c.clave !== 'cliente');

type Editor = { modo: 'crear' } | { modo: 'editar'; alias: AliasType };

/**
 * Alias: direcciones que solo reciben correo y lo reenvían a buzones del
 * mismo cliente o a direcciones externas. Tabla reglada con la dirección, a
 * quién reenvía y, para el administrador, de qué cliente es.
 *
 * `clienteFijo`: la misma vista dentro de la ficha de un cliente (pestaña
 * «Alias»): solo sus alias, sus dominios y sus buzones, sin columna ni
 * selector de cliente y con una cabecera compacta.
 */
export default function Alias({ clienteFijo }: { clienteFijo?: string } = {}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useUsuario();
  const isAdmin = user?.role === 'admin';
  const { clientes } = useClientes(user);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useBusqueda();
  const filtroCliente = clienteFijo ?? (isAdmin ? (params.get('cliente') ?? '') : '');
  const filtroDominio = params.get('dominio') ?? '';
  const verCliente = isAdmin && !clienteFijo;
  const [orden, setOrden] = useOrden(verCliente ? COLUMNAS : COLUMNAS_SIN_CLIENTE, 'dominio');
  const sufijo = clienteFijo ? `?clientId=${encodeURIComponent(clienteFijo)}` : '';
  const [editor, setEditor] = useState<Editor | null>(null);
  const [toDelete, setToDelete] = useState<AliasType | null>(null);

  // Todos los dominios visibles, también con el cliente fijado: sirven para
  // reconocer como internos los destinos que son de esta plataforma.
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ domains: DomainRecord[] }>('/api/domains'),
  });
  const aliases = useQuery({
    queryKey: clienteFijo ? ['aliases', 'cliente', clienteFijo] : ['aliases'],
    queryFn: () => api.get<{ aliases: AliasType[] }>(`/api/aliases${sufijo}`),
  });
  const mailboxes = useQuery({
    queryKey: clienteFijo ? ['mailboxes', 'cliente', clienteFijo] : ['mailboxes'],
    queryFn: () => api.get<{ mailboxes: Mailbox[] }>(`/api/mailboxes${sufijo}`),
  });

  const remove = useMutation({
    mutationFn: (alias: AliasType) => api.delete(`/api/aliases/${alias.id}`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['aliases'] }),
        queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['clients'] }),
        queryClient.invalidateQueries({ queryKey: ['client'] }),
      ]);
      setToDelete(null);
      toast('ok', 'Alias eliminado.');
    },
    onError: (err) => toast('error', mensajeDe(err, 'No se ha podido eliminar el alias.')),
  });

  function setFiltro(clave: 'cliente' | 'dominio', valor: string) {
    const next = new URLSearchParams(params);
    if (valor) next.set(clave, valor);
    else next.delete(clave);
    // Al cambiar de cliente, el dominio elegido puede no ser suyo.
    if (clave === 'cliente') next.delete('dominio');
    setParams(next, { replace: true });
  }

  const todosLosDominios = useMemo(() => domains.data?.domains ?? [], [domains.data]);
  const domainList = useMemo(
    () => todosLosDominios.filter((d) => !clienteFijo || d.clientId === clienteFijo),
    [todosLosDominios, clienteFijo],
  );
  const all = useMemo(() => aliases.data?.aliases ?? [], [aliases.data]);
  const dominiosVisibles = useMemo(
    () => (filtroCliente ? domainList.filter((d) => d.clientId === filtroCliente) : domainList),
    [domainList, filtroCliente],
  );
  const filtrados = useMemo(() => {
    const lista = all
      .filter(
        (a) =>
          (!filtroCliente || a.clientId === filtroCliente) &&
          (!filtroDominio || a.domainId === filtroDominio) &&
          coincide([a.email, ...a.destinations, verCliente ? a.clientName : ''], q),
      )
      .sort((a, b) => a.localPart.localeCompare(b.localPart, 'es'));
    return ordenarPor(lista, orden);
  }, [all, q, filtroCliente, filtroDominio, verCliente, orden]);
  const puestos = Number(Boolean(filtroCliente && !clienteFijo)) + Number(Boolean(filtroDominio));
  const hayFiltros = Boolean(q.trim()) || puestos > 0;

  // El cliente cuyo plan y estado mandan: el propio o el fijado en la ficha.
  const clienteContexto = clienteFijo
    ? clientes.get(clienteFijo)
    : !isAdmin
      ? [...clientes.values()][0]
      : undefined;
  const limiteAlcanzado = clienteContexto ? clienteContexto.usage.aliases >= clienteContexto.plan.maxAliases : false;
  const cargando = aliases.isPending || domains.isPending;
  const error = aliases.error ?? domains.error;
  const recuento =
    !cargando && (clienteContexto || all.length > 0)
      ? hayFiltros
        ? `${filtrados.length} de ${all.length} alias`
        : clienteContexto
        ? `${clienteContexto.usage.aliases} de ${clienteContexto.plan.maxAliases} alias`
        : plural(all.length, 'alias', 'alias')
      : null;

  return (
    <>
      <CabeceraVista
        title="Alias"
        enPestana={Boolean(clienteFijo)}
        meta={recuento && <span role="status">{recuento}</span>}
        actions={
          <Button
            variant="principal"
            disabled={domainList.length === 0 || limiteAlcanzado || clienteContexto?.suspended}
            onClick={() => setEditor({ modo: 'crear' })}
          >
            Crear alias
          </Button>
        }
      />

      {limiteAlcanzado && clienteContexto && (
        <div className="mb-4">
          <BandaAviso>
            Se ha alcanzado el máximo de alias del plan ({clienteContexto.plan.maxAliases}). Para crear más,
            {isAdmin
              ? ' elimina alguno o cambia el plan del cliente en «Resumen».'
              : ' elimina alguno o solicita a tu proveedor una ampliación del plan.'}
          </BandaAviso>
        </div>
      )}

      {cargando ? (
        <Hoja flush>
          <Cargando label="Cargando los alias…" />
        </Hoja>
      ) : error ? (
        <BandaError
          onRetry={() => {
            void aliases.refetch();
            void domains.refetch();
          }}
        >
          {mensajeDe(error, 'No se han podido cargar los alias.')} Comprueba la conexión y vuelve a intentarlo.
        </BandaError>
      ) : domainList.length === 0 ? (
        <Hoja flush>
          <Vacio icono={Globe}
            title="Primero se necesita un dominio"
            action={
              <Link
                to={clienteFijo ? rutaCliente(clienteFijo, 'dominios') : '/dominios'}
                className={estiloBoton('perfil')}
              >
                Ir a Dominios
              </Link>
            }
          >
            {clienteFijo
              ? 'Los alias son direcciones de los dominios del cliente, como ventas@sudominio.com.'
              : 'Los alias son direcciones de tus dominios, como ventas@tudominio.com.'}
          </Vacio>
        </Hoja>
      ) : all.length === 0 ? (
        <Hoja flush>
          <Vacio icono={Forward}
            title="Todavía no hay alias"
            action={
              !limiteAlcanzado && (
                <Button variant="perfil" onClick={() => setEditor({ modo: 'crear' })}>
                  Crear el primero
                </Button>
              )
            }
          >
            Un alias como ventas@{domainList[0]?.domain} reenvía el correo a uno o varios buzones, o a una
            dirección externa, sin ocupar un buzón del plan. Para enviar se usa un buzón.
          </Vacio>
        </Hoja>
      ) : (
        <Hoja flush>
          {(all.length >= FILAS_CON_BARRA || hayFiltros) && (
            <BarraLista
              puestos={puestos}
              busqueda={<Buscador valor={q} onChange={setQ} etiqueta="Buscar alias" marcador={verCliente ? 'Alias, destino o cliente' : 'Alias o destino'} />}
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
              title="Ningún alias coincide"
              action={
                <Button variant="perfil" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                  Restablecer filtros
                </Button>
              }
            />
          ) : (
            <>
              <div className="regla-cabecera hidden items-baseline gap-x-4 bg-hoja-2 px-4 py-2 xl:flex">
                <ColumnaOrden orden={orden} clave="alias" onChange={setOrden} className="min-w-0 grow basis-0" />
                {verCliente && <ColumnaOrden orden={orden} clave="cliente" onChange={setOrden} className="w-32 shrink-0" />}
                <span className="rotulo min-w-0 grow-[1.4] basis-0">Reenvía a</span>
                <span className="rotulo w-40 shrink-0 text-right">Acciones</span>
              </div>

              {filtrados.map((alias) => {
                const externos = new Set(alias.externalDestinations ?? []);
                return (
                  <div
                    key={alias.id}
                    className="regla-fila grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-4 py-2.5 transition-colors
                      duration-100 last:border-b-0 hover:bg-hoja-2 xl:flex xl:items-start xl:gap-x-4"
                  >
                    {/* La dirección identifica la fila: línea propia en pantalla estrecha, sin truncar. */}
                    <p className="valor col-span-2 min-w-0 text-base text-tinta xl:grow xl:basis-0">
                      <Direccion>{alias.email}</Direccion>
                    </p>

                    {verCliente && (
                      <div className="hidden w-32 shrink-0 xl:block">
                        {alias.clientId ? (
                          // A los alias de su ficha: se sigue en la misma tarea, con su contexto.
                          <Link
                            to={rutaCliente(alias.clientId, 'alias')}
                            className="line-clamp-2 text-sm text-tinta-2 [overflow-wrap:anywhere] hover:text-marca hover:underline"
                          >
                            {alias.clientName}
                          </Link>
                        ) : (
                          <span className="text-sm text-tinta-3">—</span>
                        )}
                      </div>
                    )}

                    <div className="relative col-start-1 min-w-0 xl:grow-[1.4] xl:basis-0">
                      <span className="sr-only">Reenvía a</span>
                      <ul>
                        {alias.destinations.map((destination) => (
                          <li key={destination} className="flex flex-wrap items-baseline gap-x-2 max-xl:pl-5">
                            <Forward className="absolute left-0 mt-0.5 h-3.5 w-3.5 text-tinta-3 xl:hidden" aria-hidden />
                            <span className="valor text-sm text-tinta-2">
                              <Direccion>{destination}</Direccion>
                            </span>
                            {externos.has(destination) && <span className="rotulo">externa</span>}
                          </li>
                        ))}
                      </ul>
                      {verCliente && alias.clientName && (
                        <p className="mt-0.5 text-sm text-tinta-3 [overflow-wrap:anywhere] xl:hidden">{alias.clientName}</p>
                      )}
                    </div>

                    <div className="col-start-2 row-start-2 flex justify-end gap-1 xl:w-40">
                      <Button variant="perfil" className="max-xl:w-9 max-xl:px-0 xl:px-2" onClick={() => setEditor({ modo: 'editar', alias })}>
                        <Pencil className="h-4 w-4 xl:hidden" aria-hidden />
                        <span className="max-xl:sr-only">
                          Editar<span className="sr-only"> {alias.email}</span>
                        </span>
                      </Button>
                      <Button variant="peligro" className="max-xl:w-9 max-xl:px-0 xl:px-2" onClick={() => setToDelete(alias)}>
                        <Trash2 className="h-4 w-4 xl:hidden" aria-hidden />
                        <span className="max-xl:sr-only">
                          Eliminar<span className="sr-only"> {alias.email}</span>
                        </span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </Hoja>
      )}

      {editor && (
        <FormularioAlias
          key={editor.modo === 'editar' ? editor.alias.id : 'nuevo'}
          editor={editor}
          domains={filtroCliente ? domainList.filter((d) => d.clientId === filtroCliente) : domainList}
          todosLosDominios={todosLosDominios}
          mailboxes={mailboxes.data?.mailboxes ?? []}
          mailboxesError={mailboxes.isError}
          etiquetaDominio={(d) => {
            const cliente = verCliente ? clientes.get(d.clientId)?.name : undefined;
            return cliente ? `${d.domain} · ${cliente}` : d.domain;
          }}
          // Un dominio en un cambio de dominio no admite alias nuevos (el
          // servidor responde 409 domain_migrating): se dice en el selector.
          motivoBloqueo={(d) => motivoAltaBloqueada(d.migracion) ?? bloqueoAlias(clientes.get(d.clientId))}
          onClose={() => setEditor(null)}
        />
      )}

      <Dialogo open={toDelete !== null} onClose={() => setToDelete(null)} title="Eliminar alias">
        {toDelete && (
          <div className="flex flex-col gap-4">
            <p className="text-base text-tinta-2">
              El alias <strong className="valor break-all font-medium text-tinta">{toDelete.email}</strong>{' '}
              dejará de recibir correo. Los buzones de destino y su correo no se modifican.
            </p>
            <Botonera>
              <Button variant="plano" onClick={() => setToDelete(null)}>
                Cancelar
              </Button>
              <Button variant="peligro" busy={remove.isPending} onClick={() => remove.mutate(toDelete)}>
                Eliminar alias
              </Button>
            </Botonera>
          </div>
        )}
      </Dialogo>
    </>
  );
}

/** Motivo por el que un cliente no admite alias nuevos, o null. */
function bloqueoAlias(cliente: FichaCliente | undefined): string | null {
  if (!cliente) return null;
  if (cliente.suspended) return 'Cliente suspendido';
  if (cliente.usage.aliases >= cliente.plan.maxAliases) return 'Límite de alias del plan alcanzado';
  return null;
}

/* -------------------------- Crear / editar alias -------------------------- */

function FormularioAlias({
  editor,
  domains,
  todosLosDominios,
  mailboxes,
  mailboxesError,
  etiquetaDominio,
  motivoBloqueo,
  onClose,
}: {
  editor: Editor;
  domains: DomainRecord[];
  /** Todos los dominios visibles (también de otros clientes), para reconocer destinos internos. */
  todosLosDominios: DomainRecord[];
  mailboxes: Mailbox[];
  mailboxesError: boolean;
  etiquetaDominio: (d: DomainRecord) => string;
  motivoBloqueo: MotivoBloqueoDominio;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const editando = editor.modo === 'editar' ? editor.alias : null;
  const [domainId, setDomainId] = useState(
    () => editando?.domainId ?? dominioInicialDisponible(domains, undefined, motivoBloqueo),
  );
  const [localPart, setLocalPart] = useState('');
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState('');

  // La clasificación interna/externa la da el servidor; así no depende de que
  // la lista de buzones ya se haya cargado al abrir el diálogo.
  const [internos, setInternos] = useState<Set<string>>(() => {
    const ext = new Set(editando?.externalDestinations ?? []);
    return new Set((editando?.destinations ?? []).filter((d) => !ext.has(d)));
  });
  const [externos, setExternos] = useState<string[]>(() => editando?.externalDestinations ?? []);

  const dominio = domains.find((d) => d.id === domainId);
  const clientId = editando?.clientId ?? dominio?.clientId;
  // Solo buzones del mismo cliente: el servidor rechaza los de otros.
  const candidatos = mailboxes.filter((m) => !clientId || m.clientId === clientId);
  const texto = buscar.trim().toLowerCase();
  const visibles = texto
    ? candidatos.filter((m) => m.email.includes(texto) || m.displayName.toLowerCase().includes(texto))
    : candidatos;
  const email = editando ? editando.email : `${localPart.trim().toLowerCase()}@${dominio?.domain ?? ''}`;
  // Un dominio sin la propiedad comprobada no es de la plataforma todavía (ni
  // existe en el motor): sus direcciones son externas, como en el servidor.
  const dominiosInstancia = new Set(
    todosLosDominios.filter((d) => d.ownershipVerifiedAt !== null).map((d) => d.domain.toLowerCase()),
  );
  const correosCandidatos = new Set(candidatos.map((m) => m.email.toLowerCase()));
  // Stalwart expande el alias al recibir y cada destino hereda el origen del
  // mensaje: lo que llega de Internet a un alias de un dominio que recibe aquí
  // se entrega en el buzón local aunque el dominio del destino reciba todavía
  // en otro proveedor (lo enviado desde este servidor, en cambio, sale por su
  // MX). Se avisa para que el reparto no sorprenda.
  const recibenFuera = new Set(todosLosDominios.filter((d) => d.recepcionExterna).map((d) => d.domain.toLowerCase()));
  const dominioDelAlias = (editando?.domain ?? dominio?.domain ?? '').toLowerCase();
  const destinosConRecepcionExterna = recibenFuera.has(dominioDelAlias)
    ? []
    : [...internos].filter((correo) => recibenFuera.has(correo.split('@')[1] ?? ''));

  const save = useMutation({
    mutationFn: () => {
      const destinations = [...internos, ...externos.map((e) => e.trim().toLowerCase()).filter(Boolean)];
      return editando
        ? api.patch(`/api/aliases/${editando.id}`, { destinations })
        : api.post('/api/aliases', { domainId, localPart, destinations });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['aliases'] }),
        queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['clients'] }),
        queryClient.invalidateQueries({ queryKey: ['client'] }),
      ]);
      toast('ok', editando ? `Alias ${editando.email} actualizado.` : `Alias ${email} creado.`);
      onClose();
    },
    onError: (err) => {
      if (esPropiedadPendiente(err)) void queryClient.invalidateQueries({ queryKey: ['domains'] });
      setError(mensajeDe(err, 'No se ha podido guardar el alias.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!editando) {
      if (!domainId) {
        setError('Selecciona un dominio que admita alias.');
        return;
      }
      const errorNombre = errorNombreBuzon(localPart.trim().toLowerCase());
      if (errorNombre) {
        setError(`Nombre del alias: ${errorNombre}`);
        return;
      }
    }
    const limpios = externos.map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (internos.size + limpios.length === 0) {
      setError('Selecciona al menos un buzón o añade una dirección externa.');
      return;
    }
    if (internos.size + limpios.length > MAX_DESTINOS) {
      setError(`Un alias admite como máximo ${MAX_DESTINOS} destinos.`);
      return;
    }
    const invalida = limpios.find((x) => !esCorreoValido(x));
    if (invalida) {
      setError(`${invalida} no es una dirección de correo válida.`);
      return;
    }
    const propia = limpios.find((x) => dominiosInstancia.has(x.split('@')[1] ?? ''));
    if (propia) {
      // Solo se puede indicar «selecciónala en la lista» si está en la lista:
      // un buzón de otro cliente no se ofrece y el servidor lo rechazaría.
      setError(
        correosCandidatos.has(propia)
          ? `${propia} es uno de los buzones de la lista: selecciónalo en «Buzones de destino».`
          : `${propia} pertenece a un dominio de este servidor y no figura entre los buzones de la lista, por lo que no puede usarse como destino.`,
      );
      return;
    }
    setError('');
    save.mutate();
  }

  function alternar(correo: string, marcado: boolean) {
    setError('');
    setInternos((prev) => {
      const next = new Set(prev);
      if (marcado) next.add(correo);
      else next.delete(correo);
      return next;
    });
  }

  return (
    <Dialogo open onClose={onClose} title={editando ? 'Editar alias' : 'Crear alias'}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {editando ? (
          <p className="valor break-all text-base text-tinta">{editando.email}</p>
        ) : (
          <>
            <SelectorDominio
              domains={domains}
              value={domainId}
              onChange={(id) => {
                setError('');
                setDomainId(id);
                // Los buzones elegidos son del cliente del dominio anterior.
                setInternos(new Set());
              }}
              etiquetaDominio={etiquetaDominio}
              motivoBloqueo={motivoBloqueo}
              uso="alias"
            />
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[10rem] flex-1">
                <Input
                  label="Nombre del alias"
                  mono
                  autoComplete="off"
                  value={localPart}
                  onChange={(e) => {
                    setError('');
                    setLocalPart(e.target.value);
                  }}
                  placeholder="ventas"
                />
              </div>
              <span className="valor pb-2.5 text-sm text-tinta-3 [overflow-wrap:anywhere]">@{dominio?.domain || '…'}</span>
            </div>
          </>
        )}

        <fieldset className="flex flex-col gap-2">
          <legend className="rotulo mb-1">Buzones de destino</legend>
          {mailboxesError ? (
            <BandaError>No se han podido cargar los buzones. Cierra el diálogo y vuelve a intentarlo.</BandaError>
          ) : candidatos.length === 0 ? (
            <p className="text-sm text-tinta-3">
              Todavía no hay buzones. Puedes reenviar a una dirección externa o crear antes un buzón.
            </p>
          ) : (
            <>
              {candidatos.length > 8 && (
                <Input label="Filtrar buzones" type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
              )}
              <div className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-lg border border-regla p-3">
                {visibles.map((m) => (
                  <Casilla
                    key={m.id}
                    checked={internos.has(m.email.toLowerCase())}
                    onChange={(v) => alternar(m.email.toLowerCase(), v)}
                    label={<span className="valor text-sm [overflow-wrap:anywhere]">{m.email}</span>}
                    help={m.displayName || undefined}
                  />
                ))}
                {visibles.length === 0 && <p className="text-sm text-tinta-3">Ningún buzón coincide.</p>}
              </div>
            </>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="rotulo mb-1">Direcciones externas</legend>
          <p className="text-sm text-tinta-3">
            El correo que llegue al alias se reenviará también a estas direcciones (por ejemplo, una cuenta de
            otro proveedor). Algunos proveedores clasifican el correo reenviado como no deseado.
          </p>
          {externos.map((valor, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <div className="min-w-[12rem] flex-1">
                <Input
                  label={`Dirección externa ${i + 1}`}
                  type="email"
                  mono
                  value={valor}
                  onChange={(e) => {
                    setError('');
                    setExternos(externos.map((x, j) => (j === i ? e.target.value : x)));
                  }}
                  placeholder="nombre@proveedor.com"
                />
              </div>
              <Button
                type="button"
                variant="plano"
                aria-label={`Eliminar la dirección externa ${i + 1}`}
                onClick={() => {
                  setError('');
                  setExternos(externos.filter((_, j) => j !== i));
                }}
              >
                Eliminar
              </Button>
            </div>
          ))}
          {internos.size + externos.length < MAX_DESTINOS && (
            <Button type="button" variant="plano" className="self-start px-2" onClick={() => setExternos([...externos, ''])}>
              Añadir dirección externa
            </Button>
          )}
        </fieldset>

        {destinosConRecepcionExterna.length > 0 && (
          <BandaAviso>
            El correo de{' '}
            <span className="valor [overflow-wrap:anywhere]">
              {[...new Set(destinosConRecepcionExterna.map((c) => c.split('@')[1]))].join(', ')}
            </span>{' '}
            se recibe ahora en otro proveedor. El correo que llegue de Internet a este alias se entregará en{' '}
            {destinosConRecepcionExterna.length === 1 ? 'el buzón' : 'los buzones'} de aquí (
            <span className="valor [overflow-wrap:anywhere]">{destinosConRecepcionExterna.join(', ')}</span>), no en ese
            proveedor, hasta que se cambie el registro MX. El correo enviado al alias desde este servidor sí
            llega al proveedor actual.
          </BandaAviso>
        )}
        {error && <BandaError>{error}</BandaError>}
        <Botonera>
          <Button type="button" variant="plano" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" variant="principal" busy={save.isPending} disabled={!editando && !domainId}>
            {editando ? 'Guardar cambios' : 'Crear alias'}
          </Button>
        </Botonera>
      </form>
    </Dialogo>
  );
}
