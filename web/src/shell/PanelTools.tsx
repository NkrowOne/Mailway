import { useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { SearchX } from 'lucide-react';
import { api, type Client, type DomainRecord, type Mailbox, type User } from '../lib/api';
import { coincide, normalizar } from '../lib/busqueda';
import { AvisoError, Dialogo, Cargando, Vacio } from '../ui/kit';
import { rutaCliente } from '../components/gestion/comun';

/** Se abren desde el menú y, en el móvil, desde la barra superior: los botones son del marco. */
export type Herramienta = 'buscar' | 'ayuda';

/**
 * Diálogos de búsqueda y de ayuda. La búsqueda usa los mismos recursos (y la misma
 * caché) que las páginas de gestión, así que solo ve lo que el servidor ya
 * deja ver a quien ha iniciado sesión.
 */
export function PanelTools({
  user,
  paginas,
  abierta,
  onCerrar,
}: {
  user: User;
  /** Las páginas del menú de esta persona. */
  paginas: readonly { to: string; label: string; contiene?: string }[];
  abierta: Herramienta | null;
  onCerrar: () => void;
}) {
  const searchOpen = abierta === 'buscar';
  const [term, setTerm] = useState('');
  const navigate = useNavigate();
  const esAdmin = user.role === 'admin';
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ domains: DomainRecord[] }>('/api/domains'),
    enabled: searchOpen,
  });
  const mailboxes = useQuery({
    queryKey: ['mailboxes'],
    queryFn: () => api.get<{ mailboxes: Mailbox[] }>('/api/mailboxes'),
    enabled: searchOpen,
  });
  const clients = useQuery({
    queryKey: ['clients'],
    queryFn: () => api.get<{ clients: Client[] }>('/api/clients'),
    enabled: searchOpen && esAdmin,
  });
  const query = term.trim();
  const encontrados: { key: string; label: string; kind: string; to: string; contiene?: string }[] = [
    // Primero las páginas, y solo al buscar: sin texto, ya están en el menú.
    ...(query ? paginas : []).map((p) => ({
      key: `p-${p.to}`,
      label: p.label,
      contiene: p.contiene,
      kind: 'Página',
      to: p.to,
    })),
    ...(domains.data?.domains ?? []).map((d) => ({
      key: `d-${d.id}`,
      label: d.domain,
      kind: 'Dominio',
      to: `/dominios/${d.id}`,
    })),
    ...(mailboxes.data?.mailboxes ?? []).map((m) => ({
      key: `m-${m.id}`,
      label: m.email,
      kind: 'Buzón',
      // El administrador lo encuentra dentro de la ficha de su cliente, junto
      // a sus dominios y alias; el usuario de un cliente, en su «Buzones».
      to: esAdmin && m.clientId
        ? `${rutaCliente(m.clientId, 'buzones')}?q=${encodeURIComponent(m.email)}`
        : `/buzones?q=${encodeURIComponent(m.email)}`,
    })),
    ...(esAdmin ? clients.data?.clients ?? [] : []).map((c) => ({
      key: `c-${c.id}`,
      label: c.name,
      kind: 'Cliente',
      to: `/clientes/${c.id}`,
    })),
  ];
  const buscado = normalizar(query);
  // Antes lo que empieza por el texto, después lo que lo lleva en el nombre y al final las páginas
  // que solo lo contienen: con «do», «Dominios» va delante de «Ajustes» («servidor»).
  const cercania = (label: string) => {
    const nombre = normalizar(label);
    return nombre.startsWith(buscado) ? 0 : coincide([label], query) ? 1 : 2;
  };
  const results = encontrados
    .filter((r) => coincide([r.label, r.contiene], query))
    .map((r) => ({ ...r, cerca: cercania(r.label) }))
    .sort((a, b) => a.cerca - b.cerca)
    .slice(0, 12);
  const loading = domains.isPending || mailboxes.isPending || (esAdmin && clients.isPending);
  const error = domains.isError || mailboxes.isError || (esAdmin && clients.isError);
  const reintentando = domains.isFetching || mailboxes.isFetching || (esAdmin && clients.isFetching);

  function reintentar() {
    if (domains.isError) void domains.refetch();
    if (mailboxes.isError) void mailboxes.refetch();
    if (esAdmin && clients.isError) void clients.refetch();
  }

  /** Las flechas pasan del campo a los resultados y vuelven; Intro en el campo abre el primero. */
  function alTeclear(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing) return;
    const sitios = [...e.currentTarget.querySelectorAll<HTMLElement>('input, li > a')];
    const actual = sitios.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const siguiente = sitios[actual + (e.key === 'ArrowDown' ? 1 : -1)];
      if (!siguiente) return;
      e.preventDefault();
      siguiente.focus();
    } else if (e.key === 'Enter' && actual === 0 && query && results[0]) {
      e.preventDefault();
      onCerrar();
      navigate(results[0].to);
    }
  }

  return (
    <>
      <Dialogo open={searchOpen} onClose={onCerrar} title="Buscar en el panel" arriba>
        <div onKeyDown={alTeclear}>
          <input
            data-autofocus
            type="search"
            aria-label={esAdmin ? 'Buscar páginas, clientes, dominios o buzones' : 'Buscar páginas, dominios o buzones'}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder={esAdmin ? 'Página, cliente, dominio o buzón' : 'Página, dominio o buzón'}
            className="h-campo w-full rounded-lg border border-regla-fuerte bg-hoja px-[--relleno-campo] text-campo text-tinta placeholder:text-tinta-3
              focus:border-[rgb(var(--marca))] focus:outline-none focus:ring-[3px] focus:ring-marca/15"
          />
          <div className="mt-3" aria-live="polite">
            {error && (
              <AvisoError onRetry={reintentar} retrying={reintentando}>
                No se han podido cargar todos los resultados.
              </AvisoError>
            )}
            {loading && !error ? (
              <Cargando label="Cargando dominios y buzones…" />
            ) : results.length === 0 ? (
              !error && (
                <Vacio icono={SearchX} title="Sin resultados">
                  {query ? 'Revisa el texto o prueba con otra parte del nombre.' : 'Todavía no hay dominios ni buzones.'}
                </Vacio>
              )
            ) : (
              <ul>
                {results.map((r) => (
                  <li key={r.key}>
                    <Link
                      to={r.to}
                      onClick={onCerrar}
                      className="-mx-2 flex min-h-11 items-center gap-3 rounded-lg px-2 py-2 text-tinta hover:bg-hoja-3"
                    >
                      {/* Un identificador largo parte de línea, no se recorta. */}
                      <span className="min-w-0 flex-1 break-words">{r.label}</span>
                      <span className="shrink-0 text-sm text-tinta-3">{r.kind}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Dialogo>

      <Dialogo open={abierta === 'ayuda'} onClose={onCerrar} title="Ayuda">
        <ul className="space-y-4">
          {[
            {
              to: '/dominios',
              title: 'Configurar tu dominio',
              text: 'Añade el dominio, copia los registros DNS indicados en tu proveedor y comprueba la configuración.',
            },
            {
              to: '/buzones',
              title: 'Crear un buzón o conectar un dispositivo',
              text: 'En «Buzones» se crean las direcciones y se consultan los datos de conexión para el móvil y el ordenador.',
            },
            {
              to: '/cuenta',
              title: 'Cambiar tu contraseña',
              text: 'En «Mi cuenta» se cambia la contraseña con la que accedes a este panel.',
            },
            {
              to: '/cuenta#llaves-acceso',
              title: 'Añadir una llave de acceso',
              text: 'En «Mi cuenta», en «Llaves de acceso», se añade una llave para acceder al panel con la huella, la cara o el PIN de tu dispositivo.',
            },
          ].map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                onClick={onCerrar}
                className="font-semibold text-marca hover:underline"
              >
                {item.title} →
              </Link>
              <p className="mt-1 text-sm text-tinta-2">{item.text}</p>
            </li>
          ))}
        </ul>
      </Dialogo>
    </>
  );
}
