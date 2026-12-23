import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  api,
  type Client,
  type ClientDashboard,
  type ClientDomain,
  type ClientUsage,
  type Plan,
  type SetupStatus,
  type User,
} from '../../lib/api';

/** Usuario de la sesión (la consulta ya la hace App; aquí sale de la caché). */
export function useUsuario(): User | null {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<{ user: User | null }>('/api/auth/me'),
  });
  return me.data?.user ?? null;
}

/**
 * Nombre de la cuenta que identifica («Nubimio», o el que tenga la
 * instalación) para los textos que la nombran. App ya tiene el estado en caché.
 */
export function useNombreCuentaNubimio(): string {
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: () => api.get<SetupStatus>('/api/setup/status'),
  });
  return setup.data?.cuentaNubimio?.nombre || 'Nubimio';
}

export interface FichaCliente {
  id: string;
  name: string;
  suspended: boolean;
  plan: Plan;
  usage: ClientUsage;
  buzonesContratados: number | null;
}

/**
 * Plan, uso y estado de los clientes visibles: el administrador los lee de
 * /api/clients; un usuario de cliente, de su propio panel. Sirve para topar
 * cuotas, explicar límites y saber si un cliente está suspendido.
 */
export function useClientes(user: User | null): {
  clientes: Map<string, FichaCliente>;
  lista: FichaCliente[];
  cargando: boolean;
} {
  const isAdmin = user?.role === 'admin';
  const clients = useQuery({
    queryKey: ['clients'],
    queryFn: () => api.get<{ clients: Client[] }>('/api/clients'),
    enabled: user !== null && isAdmin,
  });
  const dashboard = useQuery({
    queryKey: ['client-dashboard'],
    queryFn: () => api.get<ClientDashboard>('/api/dashboard/client'),
    enabled: user !== null && !isAdmin,
  });

  return useMemo(() => {
    const lista: FichaCliente[] = [];
    if (isAdmin) {
      for (const c of clients.data?.clients ?? []) {
        if (c.plan && c.usage) {
          lista.push({
            id: c.id, name: c.name, suspended: c.suspended, plan: c.plan, usage: c.usage, buzonesContratados: c.buzonesContratados ?? null,
          });
        }
      }
    } else if (dashboard.data) {
      const d = dashboard.data;
      lista.push({ ...d.client, plan: d.plan, usage: d.usage, buzonesContratados: d.client.buzonesContratados ?? null });
    }
    return {
      clientes: new Map(lista.map((c) => [c.id, c])),
      lista,
      cargando: isAdmin ? clients.isPending : dashboard.isPending,
    };
  }, [isAdmin, clients.data, clients.isPending, dashboard.data, dashboard.isPending]);
}

/** Dirección sin barra final, para componer rutas (`${base}/mi-buzon`). */
function sinBarraFinal(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Dirección del panel que se entrega a otras personas (credenciales de un
 * usuario, enlaces de «Mi buzón», ejemplos de la API). Si el administrador
 * entra por la IP o una URL interna, eso no es lo que debe recibir el
 * cliente: se usa la URL pública configurada en Ajustes y, para un cliente
 * con panel propio de marca blanca ya activo, su dominio. La dirección del
 * navegador queda como último recurso.
 *
 * `clientId`: cliente cuyo panel se quiere (el administrador); sin él, el del
 * usuario de cliente que ha iniciado sesión.
 */
export function useDireccionPanel(opciones: { clientId?: string | null; user?: User | null } = {}): string {
  const { clientId, user } = opciones;
  // La URL pública la da el servidor: la de Ajustes o, si no hay, la de la
  // petición. /api/setup/status no sirve aquí: sin sesión de administración
  // ya no incluye la identidad de la instancia.
  const info = useQuery({
    queryKey: ['integrations-info'],
    queryFn: () => api.get<{ panelUrl?: string }>('/api/integrations/info'),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const esCliente = user?.role === 'client';
  const idCliente = esCliente ? user?.clientId ?? null : clientId ?? null;
  // Mismas claves que la página «Correo web»: comparten caché e invalidaciones.
  const marcaBlanca = useQuery({
    queryKey: ['whitelabel-domains', esCliente ? 'propio' : (idCliente ?? '')],
    queryFn: () =>
      api.get<{ domains: ClientDomain[] }>(
        esCliente ? '/api/whitelabel/domains' : `/api/whitelabel/domains?clientId=${encodeURIComponent(idCliente ?? '')}`,
      ),
    enabled: Boolean(idCliente),
    // Si la marca blanca no está disponible, basta con la URL de la instancia.
    retry: false,
  });
  const panelPropio = marcaBlanca.data?.domains.find(
    (d) => d.kind === 'panel' && d.status === 'active' && (!idCliente || d.clientId === idCliente),
  );
  if (panelPropio) return `https://${panelPropio.hostname}`;
  const configurada = info.data?.panelUrl;
  if (configurada) return sinBarraFinal(configurada);
  return typeof window !== 'undefined' ? window.location.origin : '';
}

/**
 * Los accesos rápidos del resumen («Añadir cliente», «Añadir dominio»,
 * «Crear buzón») enlazan a la vista con `?nuevo=1`: la vista abre su alta y
 * quita el parámetro, para que recargar o volver atrás no la reabra. Con
 * `listo` a false se espera a tener los datos que deciden si se puede crear.
 */
export function useAltaDesdeEnlace(abrir: () => void, listo = true): void {
  const [params, setParams] = useSearchParams();
  const pedido = params.get('nuevo') === '1';
  const abrirRef = useRef(abrir);
  abrirRef.current = abrir;
  useEffect(() => {
    if (!pedido || !listo) return;
    const siguiente = new URLSearchParams(params);
    siguiente.delete('nuevo');
    setParams(siguiente, { replace: true });
    abrirRef.current();
  }, [pedido, listo, params, setParams]);
}

/** Los clientes, de la A a la Z, para el filtro de una lista. */
export function opcionesCliente(clientes: Map<string, FichaCliente>): { valor: string; texto: string }[] {
  return [...clientes.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
    .map((c) => ({ valor: c.id, texto: c.name }));
}
