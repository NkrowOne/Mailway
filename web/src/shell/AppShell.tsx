import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AppWindow,
  ArrowUpRight,
  BellRing,
  Building2,
  Cable,
  ChevronDown,
  CircleHelp,
  ClipboardList,
  FormInput,
  Gauge,
  Globe,
  Inbox,
  KeyRound,
  LogOut,
  Menu,
  Moon,
  Radar,
  Search,
  Settings,
  Split,
  Sun,
  UserRound,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  esSesionLocal,
  type Alert,
  type ClientDashboard,
  type SetupStatus,
  type User,
  type Yo,
} from '../lib/api';
import { PAGINAS_AJUSTES } from '../lib/ajustes';
import { plural } from '../lib/format';
import { Contador, MarcaMailway, useBloqueoDesplazamiento } from '../ui/kit';
import { useToast } from '../ui/toast';
import { colorDeFondo, useTema, type Tema } from '../lib/tema';
import { AvisoLlaveAcceso } from '../components/AvisoLlaveAcceso';
import { PanelTools, type Herramienta } from './PanelTools';

/** Botones de icono de la barra superior del móvil. */
const ICONO_BARRA =
  'zona-tactil flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-tinta-2 hover:bg-hoja-3 hover:text-tinta';

/** Atajo de la búsqueda, con la tecla de cada sistema. */
const ATAJO = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';

/** Color de la barra del navegador móvil: el verde de la barra superior en cada aspecto (styles.css). */
const COLOR_BARRA: Record<Tema, string> = { claro: '#0b5f3c', noche: '#1b3630' };

/**
 * Cabecera del índice: logotipo y nombre de la instancia. En el cajón móvil
 * lleva además el botón de cerrar (`accion`).
 */
function Marca({ accion }: { accion?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 pb-4 pl-6 pr-4 pt-5">
      <div className="min-w-0 flex-1">
        <MarcaMailway />
      </div>
      {accion}
    </div>
  );
}

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
  /** Pinta el recuento de avisos abiertos junto al elemento. */
  badge?: 'alerts';
  /** Lo que hay dentro y su nombre no dice: «Buscar en el panel» también lo encuentra. */
  contiene?: string;
}

interface NavGroup {
  section: string;
  items: NavItem[];
  /** Plegado, salvo que se esté en una de sus páginas. */
  plegado?: boolean;
}

function buildNav(user: User, usa?: ClientDashboard['usa']): NavGroup[] {
  const iconClass = 'h-4 w-4';
  if (user.role === 'admin') {
    /*
      El cliente es el centro: su ficha reúne dominios, buzones, alias,
      usuarios, correo web, API, formularios y actividad. Los listados de
      «Todos los clientes» son las mismas vistas sin filtrar, para buscar de
      un vistazo en toda la instancia; lo que es de la instancia (y la cuenta
      propia) va aparte, en «Administración».
    */
    return [
      {
        section: 'Vista general',
        items: [
          { to: '/', label: 'Resumen', icon: <Gauge className={iconClass} />, end: true },
          { to: '/avisos', label: 'Avisos', icon: <BellRing className={iconClass} />, badge: 'alerts' },
          { to: '/entregabilidad', label: 'Entregabilidad', icon: <Radar className={iconClass} /> },
        ],
      },
      {
        section: 'Clientes',
        items: [
          { to: '/clientes', label: 'Clientes', icon: <Building2 className={iconClass} /> },
          { to: '/planes', label: 'Planes', icon: <ClipboardList className={iconClass} /> },
        ],
      },
      {
        section: 'Todos los clientes',
        items: [
          { to: '/dominios', label: 'Dominios', icon: <Globe className={iconClass} />, contiene: 'DNS' },
          { to: '/buzones', label: 'Buzones', icon: <Inbox className={iconClass} /> },
          { to: '/alias', label: 'Alias', icon: <Split className={iconClass} /> },
          { to: '/marca-blanca', label: 'Correo web', icon: <AppWindow className={iconClass} />, contiene: 'webmail marca blanca dirección web propia dominio propio Roundcube Bulwark' },
          { to: '/api-envio', label: 'API de envío', icon: <KeyRound className={iconClass} /> },
          { to: '/formularios', label: 'Formularios', icon: <FormInput className={iconClass} /> },
        ],
      },
      {
        section: 'Administración',
        items: [
          { to: '/conexiones', label: 'Conexiones', icon: <Cable className={iconClass} />, contiene: 'Cloudflare tokens de gestión' },
          { to: '/actividad', label: 'Actividad', icon: <Activity className={iconClass} /> },
          { to: '/ajustes', label: 'Ajustes', icon: <Settings className={iconClass} /> },
          // El administrador también tiene contraseña propia que cambiar. Va
          // aquí y no en un grupo propio: un grupo menos y el índice cabe
          // entero en una pantalla de portátil.
          { to: '/cuenta', label: 'Mi cuenta', icon: <UserRound className={iconClass} />, contiene: 'contraseña llaves de acceso' },
        ],
      },
    ];
  }
  const tecnicas: (NavItem & { usa: keyof ClientDashboard['usa'] })[] = [
    { usa: 'api', to: '/api-envio', label: 'API de envío', icon: <KeyRound className={iconClass} /> },
    { usa: 'formularios', to: '/formularios', label: 'Formularios', icon: <FormInput className={iconClass} /> },
    { usa: 'conexiones', to: '/conexiones', label: 'Conexiones', icon: <Cable className={iconClass} />, contiene: 'Cloudflare tokens de gestión' },
  ];
  return [
    {
      section: 'Tu correo',
      items: [
        { to: '/', label: 'Resumen', icon: <Gauge className={iconClass} />, end: true },
        { to: '/dominios', label: 'Dominios', icon: <Globe className={iconClass} />, contiene: 'DNS' },
        { to: '/buzones', label: 'Buzones', icon: <Inbox className={iconClass} /> },
        { to: '/alias', label: 'Alias', icon: <Split className={iconClass} /> },
        { to: '/marca-blanca', label: 'Correo web', icon: <AppWindow className={iconClass} />, contiene: 'webmail marca blanca dirección web propia dominio propio Roundcube Bulwark' },
      ],
    },
    // Lo técnico solo está a la vista para quien ya lo usa; el resto, plegado.
    ...[
      {
        section: 'Automatización',
        items: tecnicas.filter((t) => usa?.[t.usa]),
      },
      {
        section: 'Opciones técnicas',
        items: tecnicas.filter((t) => !usa?.[t.usa]),
        plegado: true,
      },
    ].filter((g) => g.items.length > 0),
    {
      section: 'Cuenta',
      items: [
        { to: '/actividad', label: 'Actividad', icon: <Activity className={iconClass} /> },
        { to: '/cuenta', label: 'Mi cuenta', icon: <UserRound className={iconClass} />, contiene: 'contraseña llaves de acceso' },
      ],
    },
  ];
}

/**
 * Clave de la vista para el marco: las secciones de la ficha de un cliente
 * («/clientes/:id/buzones», «…/alias») son la misma vista, y las de Ajustes
 * también. Cambiar de pestaña no la vuelve a montar ni le quita el foco a la
 * pestaña elegida.
 */
function claveVista(pathname: string): string {
  return /^\/(?:clientes\/[^/]+|ajustes(?=\/|$))/.exec(pathname)?.[0] ?? pathname;
}

/**
 * Título propio de la vista para la pestaña del navegador, cuando el nombre
 * del índice no basta («Buzones · Acme» en lugar de «Clientes»).
 */
const TituloVista = createContext<(titulo: string | null) => void>(() => {});

/** Fija el título de la pestaña del navegador mientras la vista esté montada. */
export function useTituloVista(titulo: string | null): void {
  const fijar = useContext(TituloVista);
  useEffect(() => {
    fijar(titulo);
    return () => fijar(null);
  }, [fijar, titulo]);
}

/** Nombre de la vista actual para el título de la pestaña («Buzones · Marca»). */
function etiquetaDeRuta(nav: NavGroup[], pathname: string): string | null {
  let mejor: NavItem | null = null;
  for (const item of nav.flatMap((g) => g.items)) {
    const coincide = item.end
      ? pathname === item.to
      : pathname === item.to || pathname.startsWith(`${item.to}/`);
    if (coincide && (!mejor || item.to.length > mejor.to.length)) mejor = item;
  }
  return mejor?.label ?? null;
}

/** Dos iniciales del nombre («Ana López» → «AL»), o las dos primeras letras. */
function iniciales(nombre: string): string {
  const palabras = nombre.trim().split(/\s+/).filter(Boolean);
  if (palabras.length >= 2) return `${palabras[0]![0]}${palabras[1]![0]}`;
  return nombre.trim().slice(0, 2) || '—';
}

export function AppShell({
  user,
  brand,
  children,
}: {
  user: User;
  brand: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const tipoNavegacion = useNavigationType();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [saliendo, setSaliendo] = useState(false);
  const [herramienta, setHerramienta] = useState<Herramienta | null>(null);
  const [tituloPropio, setTituloPropio] = useState<string | null>(null);
  const esAdmin = user.role === 'admin';
  // La misma consulta que el Resumen del cliente: comparten caché.
  const resumen = useQuery({
    queryKey: ['client-dashboard'],
    queryFn: () => api.get<ClientDashboard>('/api/dashboard/client'),
    enabled: !esAdmin,
  });
  const nav = buildNav(user, resumen.data?.usa);

  const menuRef = useRef<HTMLButtonElement>(null);
  const cajonRef = useRef<HTMLDivElement>(null);
  const contenidoRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const devolverFoco = useRef(false);
  const rutaAnterior = useRef(location.pathname);

  // El recuento solo lo pinta la navegación del administrador: sondearlo en
  // los paneles de cliente sería una petición por minuto que nadie mira.
  const alerts = useQuery({
    queryKey: ['alerts', false],
    queryFn: () => api.get<{ alerts: Alert[] }>('/api/alerts'),
    refetchInterval: 60_000,
    enabled: esAdmin,
  });
  const avisosAbiertos = alerts.data?.alerts.length ?? 0;

  // Ya está en caché (App la lee al arrancar). Con un token de gestión no se
  // ofrece añadir una llave: sus rutas exigen la sesión del panel.
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<Yo>('/api/auth/me'),
  });
  // Ni con la sesión delegada de la cuenta Nubimio: tampoco podría añadirla.
  const conSesion = esSesionLocal(me.data);
  // La cuenta Nubimio que identifica (Skyway): el índice de la administración
  // lleva de vuelta a su panel. También está en caché desde el arranque.
  const cuenta = useQuery({
    queryKey: ['setup'],
    queryFn: () => api.get<SetupStatus>('/api/setup/status'),
    enabled: esAdmin,
  }).data?.cuentaNubimio;

  useBloqueoDesplazamiento(open);

  const [tema, setTema] = useTema();
  // Dentro del panel, la barra del navegador móvil continúa la barra
  // superior verde; al salir (portada de acceso) vuelve al color del fondo.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;
    meta.content = COLOR_BARRA[tema];
    return () => {
      meta.content = colorDeFondo();
    };
  }, [tema]);

  const etiqueta = tituloPropio ?? etiquetaDeRuta(nav, location.pathname);
  useEffect(() => {
    document.title = etiqueta ? `${etiqueta} · ${brand}` : brand;
  }, [etiqueta, brand]);

  // Cambio de vista: arriba del todo (salvo al volver atrás, donde el
  // navegador restaura la posición) y el foco al contenido, para que el lector
  // de pantalla y el teclado empiecen por la página nueva y no por el índice.
  // Entre pestañas de una misma vista el foco se queda en la pestaña elegida.
  useEffect(() => {
    if (rutaAnterior.current === location.pathname) return;
    const mismaVista = claveVista(rutaAnterior.current) === claveVista(location.pathname);
    rutaAnterior.current = location.pathname;
    setOpen(false);
    // Con un ancla (/cuenta#llaves-acceso) la propia vista lleva hasta ella.
    if (tipoNavegacion !== 'POP' && !location.hash) window.scrollTo({ top: 0 });
    if (!mismaVista) mainRef.current?.focus({ preventScroll: true });
  }, [location.pathname, location.hash, tipoNavegacion]);

  // Cajón móvil: modal de verdad. Escape cierra, el foco no sale de él, el
  // resto de la página queda inerte y, al cerrarlo, el foco vuelve al botón
  // de menú (salvo si se cerró navegando: entonces va al contenido).
  useEffect(() => {
    if (!open) {
      if (devolverFoco.current) {
        devolverFoco.current = false;
        menuRef.current?.focus();
      }
      return;
    }
    const cajon = cajonRef.current;
    const contenido = contenidoRef.current;
    contenido?.setAttribute('inert', '');
    const inicial =
      cajon?.querySelector<HTMLElement>('[aria-current="page"]') ??
      cajon?.querySelector<HTMLElement>('a[href], button:not([disabled])');
    inicial?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        devolverFoco.current = true;
        setOpen(false);
        return;
      }
      // Trampa de foco manual además de `inert`, por los navegadores que aún
      // no lo aplican.
      if (e.key !== 'Tab' || !cajon) return;
      const enfocables = Array.from(
        cajon.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'),
      );
      const primero = enfocables[0];
      const ultimo = enfocables[enfocables.length - 1];
      if (!primero || !ultimo) return;
      if (e.shiftKey && (document.activeElement === primero || !cajon.contains(document.activeElement))) {
        e.preventDefault();
        ultimo.focus();
      } else if (!e.shiftKey && (document.activeElement === ultimo || !cajon.contains(document.activeElement))) {
        e.preventDefault();
        primero.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);

    // Si la ventana se ensancha hasta mostrar el índice fijo, el cajón sobra
    // (y con él, el bloqueo del desplazamiento).
    const anchoIndice = window.matchMedia('(min-width: 1024px)');
    const alEnsanchar = () => {
      if (anchoIndice.matches) setOpen(false);
    };
    anchoIndice.addEventListener('change', alEnsanchar);

    return () => {
      contenido?.removeAttribute('inert');
      document.removeEventListener('keydown', onKeyDown);
      anchoIndice.removeEventListener('change', alEnsanchar);
    };
  }, [open]);

  // Ctrl K (⌘ K) abre la búsqueda, salvo con otro diálogo delante.
  useEffect(() => {
    const alTeclear = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setHerramienta('buscar');
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, []);

  async function logout() {
    setSaliendo(true);
    try {
      await api.post('/api/auth/logout');
    } catch (err) {
      // Si el servidor no respondió, la sesión sigue viva: fingir la salida
      // dejaría la cuenta abierta al recargar.
      setSaliendo(false);
      toast(
        'error',
        err instanceof ApiError
          ? err.message
          : 'No se ha podido cerrar la sesión. Comprueba la conexión y vuelve a intentarlo.',
      );
      return;
    }
    // La puesta en marcha guarda en la pestaña los enlaces recién creados del
    // equipo, que llevan contraseñas: no deben sobrevivir a la sesión.
    try {
      window.sessionStorage.clear();
    } catch {
      // Almacenamiento bloqueado: no hay nada que borrar.
    }
    // Se vacía TODA la caché: los datos de esta cuenta (clientes, buzones,
    // claves…) no deben quedar en la pestaña para quien entre después. Solo se
    // conserva el estado público de la instalación, para no repetir la carga.
    const setup = queryClient.getQueryData(['setup']);
    queryClient.clear();
    if (setup) queryClient.setQueryData(['setup'], setup);
    queryClient.setQueryData(['me'], { user: null });
    navigate('/login', { replace: true, state: { salida: true } });
  }

  function indice(enCajon: boolean) {
    return (
      <div data-tema="mailway" className="flex h-full flex-col bg-hoja">
        <Marca
          accion={
            enCajon ? (
              <button
                type="button"
                onClick={() => {
                  devolverFoco.current = true;
                  setOpen(false);
                }}
                aria-label="Cerrar menú"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-tinta-2 hover:bg-hoja-3 hover:text-tinta"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            ) : undefined
          }
        />
        {/* En el móvil, la búsqueda está en la barra superior. */}
        {!enCajon && (
          <div className="px-3 pb-4">
            <button
              type="button"
              onClick={() => setHerramienta('buscar')}
              className="flex h-campo w-full items-center gap-3 rounded-lg border border-regla bg-mesa px-3 text-base
                text-tinta-2 transition-colors duration-150 hover:border-regla-fuerte hover:text-tinta"
            >
              <Search className="h-4 w-4" aria-hidden />
              Buscar
              <kbd aria-hidden className="ml-auto font-ui text-micro">
                {ATAJO}
              </kbd>
            </button>
          </div>
        )}
        <nav aria-label="Navegación principal" className="flex-1 overflow-y-auto px-3 pb-5 pt-1">
          {nav.map((group) => {
            const lista = (
              <ul className="flex flex-col gap-0.5">
                {group.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      onClick={() => setOpen(false)}
                      className={({ isActive }) =>
                        `flex min-h-10 items-center gap-3 rounded-lg px-3 py-1 text-base transition-colors lg:min-h-8 duration-150 ${
                          isActive
                            ? 'bg-marca-claro font-semibold text-marca'
                            : 'text-tinta-2 hover:bg-mesa hover:text-tinta'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <span aria-hidden className={isActive ? 'text-marca' : 'text-tinta-3'}>
                            {item.icon}
                          </span>
                          {/* «Aquí estás»: el cursor de la marca tras el nombre, como en el panel de Nubimio. El fondo
                              y el peso ya lo dicen: el cian no es la única señal. */}
                          <span className="flex min-w-0 items-end gap-0.5">
                            {item.label}
                            {isActive && <span aria-hidden className="mb-[0.3125rem] h-[0.1875rem] w-[0.5625rem] shrink-0 bg-cursor" />}
                          </span>
                          {item.badge === 'alerts' && avisosAbiertos > 0 && (
                            <>
                              <span aria-hidden className="ml-auto flex">
                                <Contador n={avisosAbiertos} atencion />
                              </span>
                              <span className="sr-only">
                                {`, ${plural(avisosAbiertos, 'aviso sin resolver', 'avisos sin resolver')}`}
                              </span>
                            </>
                          )}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            );
            if (!group.plegado) {
              return (
                <div key={group.section} className="mt-4 first:mt-0">
                  <p className="px-3 pb-1.5 text-sm font-medium text-tinta-3">{group.section}</p>
                  {lista}
                </div>
              );
            }
            const aqui = group.items.some((item) => location.pathname.startsWith(item.to));
            return (
              <details key={group.section} className="group mt-4" open={aqui || undefined}>
                <summary
                  className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 text-sm font-medium
                    text-tinta-3 transition-colors duration-150 hover:bg-mesa hover:text-tinta lg:min-h-8 [&::-webkit-details-marker]:hidden"
                >
                  {group.section}
                  <ChevronDown aria-hidden className="h-4 w-4 group-open:rotate-180" />
                </summary>
                {lista}
              </details>
            );
          })}
        </nav>

        {esAdmin && cuenta && (
          // El otro panel de la misma cuenta: clientes, alojamiento y facturación.
          <div className="border-t border-regla px-3 py-2">
            <a
              href={cuenta.url}
              className="flex min-h-9 items-center gap-3 rounded-lg px-3 py-1.5 text-base text-tinta-2
                transition-colors duration-150 hover:bg-mesa hover:text-tinta"
            >
              <span aria-hidden className="text-tinta-3">
                <ArrowUpRight className="h-4 w-4" />
              </span>
              <span className="min-w-0 truncate">
                Panel de <span translate="no">{cuenta.nombre}</span>
              </span>
            </a>
          </div>
        )}

        <div className="flex items-center gap-2 border-t border-regla px-4 py-3">
          {/* En el escritorio, con la ayuda en la misma fila, el nombre necesita su sitio. */}
          {enCajon && (
            <span
              aria-hidden
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-hoja-3
                text-sm font-semibold uppercase text-tinta-2"
            >
              {iniciales(user.name || user.email)}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-tinta" title={user.email}>
              {user.name || user.email}
            </p>
            <p className="text-sm text-tinta-3">{esAdmin ? 'Administrador' : 'Cliente'}</p>
          </div>
          {!enCajon && (
            <button
              type="button"
              onClick={() => setHerramienta('ayuda')}
              aria-label="Ayuda"
              title="Ayuda"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tinta-3 hover:bg-hoja-3 hover:text-tinta"
            >
              <CircleHelp className="h-4 w-4" aria-hidden />
            </button>
          )}
          <button
            type="button"
            onClick={() => setTema(tema === 'noche' ? 'claro' : 'noche')}
            aria-label={tema === 'noche' ? 'Usar el aspecto claro' : 'Usar el aspecto oscuro'}
            title={tema === 'noche' ? 'Usar el aspecto claro' : 'Usar el aspecto oscuro'}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tinta-3 hover:bg-hoja-3 hover:text-tinta"
          >
            {tema === 'noche' ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            disabled={saliendo}
            aria-label="Cerrar sesión"
            title="Cerrar sesión"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tinta-3 hover:bg-hoja-3 hover:text-tinta disabled:opacity-40"
          >
            <LogOut className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen">
      <a
        href="#contenido"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:bg-hoja
          focus:px-3 focus:py-2 focus:text-base focus:text-marca focus:shadow-flotante"
      >
        Ir al contenido
      </a>

      {/* Índice de navegación: fijo en escritorio. */}
      <aside className="hidden w-64 shrink-0 lg:block">
        <div className="sticky top-0 h-screen">{indice(false)}</div>
      </aside>

      {/* Cajón en móvil: un diálogo modal sobre un velo. */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            aria-hidden
            onClick={() => {
              devolverFoco.current = true;
              setOpen(false);
            }}
            className="velo-entrada absolute inset-0 bg-[rgb(var(--velo)/0.5)]"
          />
          <div
            ref={cajonRef}
            role="dialog"
            aria-modal="true"
            aria-label="Menú de navegación"
            className="cajon-entrada absolute inset-y-0 right-0 w-72 max-w-[85vw] shadow-flotante"
          >
            {indice(true)}
          </div>
        </div>
      )}

      <div ref={contenidoRef} className="flex min-w-0 flex-1 flex-col">
        <header
          data-tema="mailway"
          className="sticky top-0 z-30 flex items-center gap-3 border-b border-regla bg-hoja px-4 py-2.5 lg:hidden"
        >
          <MarcaMailway />
          <div className="-mr-1.5 ml-auto flex shrink-0">
            <button type="button" onClick={() => setHerramienta('buscar')} aria-label="Buscar en el panel" className={ICONO_BARRA}>
              <Search className="h-5 w-5" aria-hidden />
            </button>
            <button type="button" onClick={() => setHerramienta('ayuda')} aria-label="Ayuda" className={ICONO_BARRA}>
              <CircleHelp className="h-5 w-5" aria-hidden />
            </button>
            <button
              ref={menuRef}
              type="button"
              onClick={() => setOpen(true)}
              aria-label="Abrir menú"
              aria-expanded={open}
              aria-haspopup="dialog"
              className={ICONO_BARRA}
            >
              <Menu className="h-5 w-5" aria-hidden />
            </button>
          </div>
        </header>

        <div className="min-w-0 flex-1 px-4 py-5 sm:px-8 sm:py-8 xl:px-12">
          <div className="mx-auto max-w-6xl">
            {/* Solo en «Resumen»: en una lista estorba, y «Mi cuenta» ya tiene su tarjeta.
                Se abre hueco en lugar de tapar la acción principal, que está arriba. */}
            {conSesion && location.pathname === '/' && (
              <AvisoLlaveAcceso
                key={user.id}
                base="/api/auth"
                area="panel"
                cuenta={user.id}
                className="pb-5"
                devolverFoco={() => mainRef.current?.focus({ preventScroll: true })}
              />
            )}
            <main ref={mainRef} id="contenido" tabIndex={-1} className="min-w-0 focus:outline-none">
              {/* La clave remonta la vista con un fundido corto: la página
                  nueva entra sin saltos en lugar de sustituir a la anterior
                  de golpe. */}
              <div key={claveVista(location.pathname)} className="vista-entrada">
                <TituloVista.Provider value={setTituloPropio}>{children}</TituloVista.Provider>
              </div>
            </main>
          </div>
        </div>
      </div>
      <PanelTools user={user} paginas={[...nav.flatMap((g) => g.items), ...(user.role === 'admin' ? PAGINAS_AJUSTES : [])]} abierta={herramienta} onCerrar={() => setHerramienta(null)} />
    </div>
  );
}
