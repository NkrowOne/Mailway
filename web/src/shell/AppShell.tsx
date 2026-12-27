import { createContext, useContext, useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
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
  LayoutDashboard,
  Inbox,
  KeyRound,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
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
const ATAJO = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';

/** Color de la barra del navegador móvil: el verde de la barra superior en cada aspecto (styles.css). */
const COLOR_BARRA: Record<Tema, string> = { claro: '#0a2f22', noche: '#0a271d' };

/** El menú plegado se recuerda en este navegador. */
const CLAVE_PLEGADO = 'mailway-menu-plegado';

/*
 * Las medidas del menú (ancho, cabecera, filas, letra y pie) son las mismas en Skyway, Mailway y el panel de
 * Nubimio: docs/DISENO.md de Nubimio, «El menú lateral». Si cambia una, cambia en los tres.
 */

/** Botones de icono del menú: plegar, cerrar, ayuda, aspecto y salir. */
const ICONO_MENU =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tinta-3 transition-colors duration-150 hover:bg-mesa hover:text-tinta disabled:opacity-40';
const TITULO_GRUPO = 'text-[0.75rem] font-medium leading-[1.0625rem] text-tinta-3';

/**
 * El nombre de un apartado con el menú plegado: para el lector de pantalla y, con el teclado, a la vista junto al icono.
 * Fijo, para que el desplazamiento del menú no lo recorte; su altura la pone `colocarNombre`.
 */
const NOMBRE_PLEGADO =
  'sr-only group-focus-visible:not-sr-only group-focus-visible:fixed group-focus-visible:left-[4.25rem] group-focus-visible:-translate-y-1/2 group-focus-visible:z-50 group-focus-visible:rounded-md group-focus-visible:bg-white group-focus-visible:px-2.5 group-focus-visible:py-1 group-focus-visible:text-[0.8125rem] group-focus-visible:font-medium group-focus-visible:text-[#131928] group-focus-visible:shadow-lg';

/**
 * Al llegar con el teclado, el menú puede desplazarse para enseñar la fila: el nombre se coloca después, a la altura
 * en la que ha quedado.
 */
function colocarNombre(e: FocusEvent<HTMLAnchorElement>) {
  const fila = e.currentTarget;
  if (!fila.matches(':focus-visible')) return;
  requestAnimationFrame(() => {
    const nombre = fila.querySelector<HTMLElement>('[data-nombre]');
    const r = fila.getBoundingClientRect();
    if (nombre) nombre.style.top = `${r.top + r.height / 2}px`;
  });
}

function soltarNombre(e: FocusEvent<HTMLAnchorElement>) {
  e.currentTarget.querySelector<HTMLElement>('[data-nombre]')?.style.removeProperty('top');
}

const FOCO_PLEGADO = { onFocus: colocarNombre, onBlur: soltarNombre };

/** Una fila del menú. Plegado, solo el icono; el nombre queda para el lector de pantalla y al pasar por encima. */
function claseFila(plegado: boolean, activa = false): string {
  return `group relative flex min-h-10 items-center gap-2.5 rounded-lg text-[0.875rem] leading-5 transition-colors duration-150 lg:min-h-8 ${
    plegado ? 'w-10 justify-center' : 'px-2.5'
  } ${activa ? 'bg-marca-claro font-semibold text-marca' : 'font-medium text-tinta-2 hover:bg-mesa hover:text-tinta'}`;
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
  /** El primer grupo va sin título. */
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
        section: '',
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
      section: '',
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
  const [menuPlegado, setMenuPlegado] = useState(() => {
    try {
      return localStorage.getItem(CLAVE_PLEGADO) === '1';
    } catch {
      return false;
    }
  });
  function plegar() {
    setMenuPlegado(!menuPlegado);
    try {
      localStorage.setItem(CLAVE_PLEGADO, menuPlegado ? '0' : '1');
    } catch {
      // Almacenamiento bloqueado: vale para esta visita.
    }
  }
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
    const plegado = menuPlegado && !enCajon;
    const Plegar = plegado ? PanelLeftOpen : PanelLeftClose;
    const textoPlegar = plegado ? 'Desplegar el menú' : 'Plegar el menú';
    return (
      <div data-tema="mailway" className={`flex h-full flex-col bg-hoja ${plegado ? 'items-center' : ''}`}>
        <div
          className={`flex shrink-0 items-center ${plegado ? 'flex-col gap-1 pb-2 pt-4' : 'h-[4.5rem] justify-between pl-[1.375rem] pr-3'}`}
        >
          <Link to="/" onClick={() => setOpen(false)} aria-label="Mailway, de Nubimio: ir al resumen" className="flex items-center rounded-lg">
            <MarcaMailway soloLetra={plegado} />
          </Link>
          {enCajon ? (
            <button
              type="button"
              onClick={() => {
                devolverFoco.current = true;
                setOpen(false);
              }}
              aria-label="Cerrar menú"
              className={`${ICONO_MENU} zona-tactil`}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          ) : (
            <button type="button" onClick={plegar} aria-label={textoPlegar} title={textoPlegar} className={ICONO_MENU}>
              <Plegar className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
        {/* En el móvil, la búsqueda está en la barra superior. */}
        {!enCajon && (
          <div className={plegado ? 'pb-2' : 'px-3 pb-3'}>
            {plegado ? (
              <button type="button" onClick={() => setHerramienta('buscar')} aria-label="Buscar en el panel" title={`Buscar (${ATAJO})`} className={ICONO_MENU}>
                <Search className="h-4 w-4" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setHerramienta('buscar')}
                className="flex h-campo w-full items-center gap-2.5 rounded-lg border border-regla bg-mesa px-2.5 text-campo
                  text-tinta-3 transition-colors duration-150 hover:border-regla-fuerte hover:text-tinta-2"
              >
                <Search className="h-4 w-4 shrink-0" aria-hidden />
                Buscar
                <kbd aria-hidden className="ml-auto rounded border border-regla bg-marca-claro px-1.5 py-px font-ui text-[0.6875rem] leading-4 text-tinta-2">
                  {ATAJO}
                </kbd>
              </button>
            )}
          </div>
        )}
        <nav
          aria-label="Navegación principal"
          className="menu-lateral min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-1"
        >
          {nav.map((group, i) => {
            const lista = (
              <ul className="flex flex-col">
                {group.items.map((item) => {
                  const avisos = item.badge === 'alerts' ? avisosAbiertos : 0;
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.end}
                        title={plegado ? item.label : undefined}
                        onClick={() => setOpen(false)}
                        className={({ isActive }) => claseFila(plegado, isActive)}
                        {...(plegado ? FOCO_PLEGADO : {})}
                      >
                        {({ isActive }) => (
                          <>
                            <span aria-hidden className={`shrink-0 ${isActive ? 'text-marca' : 'text-tinta-3'}`}>
                              {item.icon}
                            </span>
                            {plegado ? (
                              <span data-nombre className={NOMBRE_PLEGADO}>{item.label}</span>
                            ) : (
                              // «Aquí estás»: el cursor de la marca tras el nombre, como en Skyway y en el panel de
                              // Nubimio. El fondo y el peso ya lo dicen: el cian no es la única señal.
                              <span className="flex min-w-0 flex-1 items-end gap-0.5">
                                {item.label}
                                {isActive && <span aria-hidden className="mb-1 h-[0.1875rem] w-[0.5625rem] shrink-0 bg-cursor" />}
                              </span>
                            )}
                            {avisos > 0 && (
                              <>
                                {plegado ? (
                                  <span aria-hidden className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#d92d20] ring-2 ring-hoja" />
                                ) : (
                                  <span aria-hidden className="flex">
                                    <Contador n={avisos} atencion />
                                  </span>
                                )}
                                <span className="sr-only">{`, ${plural(avisos, 'aviso sin resolver', 'avisos sin resolver')}`}</span>
                              </>
                            )}
                          </>
                        )}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            );
            const separacion = i === 0 ? '' : plegado ? 'mt-2 border-t border-regla pt-2' : 'mt-3';
            if (!group.plegado || plegado) {
              return (
                <div key={group.section} className={separacion}>
                  {group.section && !plegado && <p className={`px-2.5 pb-1 ${TITULO_GRUPO}`}>{group.section}</p>}
                  {lista}
                </div>
              );
            }
            const aqui = group.items.some((item) => location.pathname.startsWith(item.to));
            return (
              <details key={group.section} className={`group ${separacion}`} open={aqui || undefined}>
                <summary
                  className={`flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-2.5 transition-colors duration-150
                    hover:text-tinta lg:min-h-8 [&::-webkit-details-marker]:hidden ${TITULO_GRUPO}`}
                >
                  <span className="flex-1">{group.section}</span>
                  <ChevronDown aria-hidden className="h-3.5 w-3.5 group-open:rotate-180" />
                </summary>
                {lista}
              </details>
            );
          })}
        </nav>

        <div className={`shrink-0 border-t border-regla ${plegado ? 'flex flex-col items-center gap-1 py-2' : 'px-3 py-2'}`}>
          {esAdmin && cuenta && (
            // El otro panel de la misma cuenta: clientes, alojamiento y facturación.
            <a href={cuenta.url} title={plegado ? `Panel de ${cuenta.nombre}` : undefined} className={claseFila(plegado)} {...(plegado ? FOCO_PLEGADO : {})}>
              <LayoutDashboard className="h-4 w-4 shrink-0 text-tinta-3" aria-hidden />
              <span data-nombre className={plegado ? NOMBRE_PLEGADO : 'min-w-0 flex-1 truncate'}>
                Panel de <span translate="no">{cuenta.nombre}</span>
              </span>
              {!plegado && <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-tinta-3" aria-hidden />}
            </a>
          )}
          <div className={`flex items-center gap-1 ${plegado ? 'flex-col' : esAdmin && cuenta ? 'mt-1' : ''}`}>
            {!plegado && (
              <Link to="/cuenta" onClick={() => setOpen(false)} title={user.email} className="flex min-w-0 flex-1 flex-col rounded-lg px-2.5 py-1 hover:bg-mesa">
                <span className="truncate text-[0.875rem] font-medium leading-5 text-tinta">{user.name || user.email}</span>
                <span className="truncate text-[0.75rem] leading-[1.0625rem] text-tinta-3">{esAdmin ? 'Administrador' : 'Cliente'}</span>
              </Link>
            )}
            {!enCajon && (
              <button type="button" onClick={() => setHerramienta('ayuda')} aria-label="Ayuda" title="Ayuda" className={ICONO_MENU}>
                <CircleHelp className="h-4 w-4" aria-hidden />
              </button>
            )}
            <button
              type="button"
              onClick={() => setTema(tema === 'noche' ? 'claro' : 'noche')}
              aria-label={tema === 'noche' ? 'Usar el aspecto claro' : 'Usar el aspecto oscuro'}
              title={tema === 'noche' ? 'Usar el aspecto claro' : 'Usar el aspecto oscuro'}
              className={ICONO_MENU}
            >
              {tema === 'noche' ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              disabled={saliendo}
              aria-label="Cerrar sesión"
              title="Cerrar sesión"
              className={ICONO_MENU}
            >
              <LogOut className="h-4 w-4" aria-hidden />
            </button>
          </div>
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

      {/* Índice de navegación: fijo en escritorio. Va por encima de la página porque el nombre de una
          fila plegada sale a su derecha, sobre el contenido. */}
      <aside className={`relative z-30 hidden shrink-0 lg:block ${menuPlegado ? 'w-16' : 'w-60'}`}>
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
