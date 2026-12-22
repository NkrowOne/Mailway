import { forwardRef, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  api,
  ApiError,
  enlaceCuentaNubimio,
  esCredencialIncorrecta,
  esCuentaNubimioRequerida,
  TEXTO_CREDENCIALES_INCORRECTAS,
  type CuentaNubimio,
  type User,
} from '../lib/api';
import { ChevronDown, Inbox, LayoutDashboard, LogIn } from 'lucide-react';
import { IlustracionPanel } from '../components/Portadas';
import { CampoContrasena } from './bienvenida/CampoContrasena';
import { EntrarConLlave } from '../components/LlavesAcceso';
import { entrarConLlave } from '../lib/llaves';
import { Button, estiloBoton } from '../ui/Button';
import { Input } from '../ui/Field';
import { AvisoError, Logotipo } from '../ui/kit';


/**
 * Solo rutas internas del panel: nada de `//otro-sitio` ni URL absolutas, que
 * convertirían el enlace de acceso en una redirección abierta.
 */
function destinoSeguro(valor: unknown): string | null {
  if (typeof valor !== 'string' || !valor.startsWith('/')) return null;
  if (valor.startsWith('//') || valor.startsWith('/\\')) return null;
  const ruta = valor.split(/[?#]/)[0] ?? '';
  if (ruta === '/' || ruta === '/login' || ruta === '/setup') return null;
  return valor;
}

interface EstadoAcceso {
  /** Ubicación desde la que se redirigió a /login (patrón de react-router). */
  from?: string | { pathname?: string; search?: string; hash?: string };
  /** Se llega tras cerrar sesión: no se vuelve al enlace de arranque. */
  salida?: boolean;
}

function destinoTrasEntrar(search: string, state: unknown, enlaceDeArranque: string): string {
  const estado = (state ?? {}) as EstadoAcceso;
  const desdeEstado =
    typeof estado.from === 'string'
      ? estado.from
      : estado.from
        ? `${estado.from.pathname ?? ''}${estado.from.search ?? ''}${estado.from.hash ?? ''}`
        : null;
  return (
    destinoSeguro(new URLSearchParams(search).get('next')) ??
    destinoSeguro(desdeEstado) ??
    (estado.salida ? null : destinoSeguro(enlaceDeArranque)) ??
    '/'
  );
}

/**
 * La misma cuenta para todo: lleva al panel que identifica (Skyway), que pide
 * a este un acceso de un solo uso y vuelve con la sesión abierta. Es un
 * enlace, no un botón: sale de esta aplicación. Es la acción principal de la
 * pantalla: quien tiene la cuenta no necesita otra contraseña.
 */
const BotonCuenta = forwardRef<HTMLAnchorElement, { cuenta: CuentaNubimio; descritoPor?: string }>(
  function BotonCuenta({ cuenta, descritoPor }, ref) {
    return (
      <a
        ref={ref}
        href={enlaceCuentaNubimio(cuenta)}
        aria-describedby={descritoPor}
        className={estiloBoton('principal', 'min-h-11 w-full sm:min-h-0')}
      >
        <LogIn className="h-4 w-4" aria-hidden />
        {/* Un solo hijo: suelto, el nombre sería otro elemento del botón y se separaría de la frase. */}
        <span>
          Accede con tu cuenta <span translate="no">{cuenta.nombre}</span>
        </span>
      </a>
    );
  },
);

/**
 * La contraseña o la llave eran correctas, pero ese usuario administra un
 * cliente gestionado desde Skyway y accede con la cuenta. No es un error de
 * credenciales: se dice qué hacer, junto al botón que lo hace.
 */
function AvisoCuentaRequerida({ id, cuenta }: { id: string; cuenta: CuentaNubimio }) {
  return (
    <div
      id={id}
      role="alert"
      className="revelar rounded-lg border border-[rgb(var(--vigilar)/0.45)] bg-vigilar-fondo px-3 py-2 text-sm text-tinta"
    >
      <p className="font-medium">
        Accede con tu cuenta <span translate="no">{cuenta.nombre}</span>.
      </p>
      <p className="mt-0.5">
        Tu usuario accede con la cuenta, no con el acceso de este panel.
      </p>
    </div>
  );
}

/**
 * Entrada del panel de gestión. En escritorio, dos columnas: el formulario a
 * la izquierda y, a la derecha, un panel de gestión dibujado sobre el
 * petróleo de la marca; en el móvil, solo el formulario. Es a propósito muy
 * distinta de «Mi buzón» (tarjeta centrada con un móvil y un ordenador),
 * porque las dos viven en la misma dirección y se confundían.
 *
 * Con la cuenta Nubimio conectada y exigida a los clientes, la pantalla son
 * hasta tres puertas, de más a menos frecuente: la cuenta (quien administra el
 * correo de un negocio y la administración del servicio), «Mi buzón» (quien
 * solo tiene un buzón) y, plegado y solo si queda alguien que lo use, el
 * acceso propio de este panel. Sin la cuenta, o sin exigirla, queda el
 * formulario de siempre.
 */
export default function Login({
  brand,
  enlaceDeArranque = '/',
  cuenta = null,
}: {
  brand: string;
  /** Dirección con la que se abrió la aplicación (ver lib/arranque.ts). */
  enlaceDeArranque?: string;
  /** La cuenta Nubimio que identifica, si este panel está conectado a una. */
  cuenta?: CuentaNubimio | null;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [verContrasena, setVerContrasena] = useState(false);
  // El servidor ha respondido que ese usuario accede con la cuenta.
  const [requerida, setRequerida] = useState(false);
  // El plegado del acceso propio de este panel (solo con las tres puertas).
  const [abierto, setAbierto] = useState(false);
  const botonCuenta = useRef<HTMLAnchorElement>(null);
  const idAviso = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const trasSalir = Boolean((location.state as EstadoAcceso | null)?.salida);

  const tresPuertas = Boolean(cuenta?.exigeClientes);
  // Un servidor anterior no lo dice: se sigue ofreciendo.
  const conAccesoLocal = cuenta?.accesoLocal !== false;
  const avisoCuenta = requerida && cuenta ? <AvisoCuentaRequerida id={idAviso} cuenta={cuenta} /> : null;

  useEffect(() => {
    document.title = `Acceso · ${brand}`;
  }, [brand]);

  // El aviso lleva a su botón: el foco pasa a él (y la página, si hace falta,
  // se desplaza) para que lo siguiente sea pulsarlo, también con el teclado.
  useEffect(() => {
    if (requerida) botonCuenta.current?.focus();
  }, [requerida]);

  /**
   * Lo mismo tras entrar con contraseña o con llave de acceso: caché limpia,
   * usuario nuevo y a la página que se intentaba abrir.
   */
  async function completarAcceso(user: User | undefined) {
    const destino = destinoTrasEntrar(location.search, location.state, enlaceDeArranque);
    // Caché limpia: si antes hubo otra sesión en esta pestaña (caducada, o
    // de otra persona), sus datos no deben asomar en la cuenta nueva. Se
    // conserva el estado público de la instalación para no recargarlo.
    const setup = queryClient.getQueryData(['setup']);
    queryClient.clear();
    if (setup) queryClient.setQueryData(['setup'], setup);
    // Sin sesión el estado de la instalación llega recortado (solo la
    // marca); con la sesión recién abierta se vuelve a leer completo.
    void queryClient.invalidateQueries({ queryKey: ['setup'] });
    if (user) {
      queryClient.setQueryData(['me'], { user });
    } else {
      await queryClient.fetchQuery({
        queryKey: ['me'],
        queryFn: () => api.get<{ user: User | null }>('/api/auth/me'),
      });
    }
    navigate(destino, { replace: true });
  }

  /**
   * `nubimio_account_required`: la credencial era buena, pero ese usuario
   * accede con la cuenta. Con la cuenta a la vista, el aviso va junto a su
   * botón y el acceso local se vuelve a plegar. Si esta pantalla se cargó
   * antes de conectarla, devuelve false: se enseña el texto del servidor
   * donde iría el error y se relee el estado, que trae el botón.
   */
  function pedirCuenta(): boolean {
    void queryClient.invalidateQueries({ queryKey: ['setup'] });
    setPassword('');
    if (!cuenta) return false;
    setError('');
    setAbierto(false);
    setRequerida(true);
    return true;
  }

  async function entrarConLlaveDeAcceso() {
    try {
      const res = await entrarConLlave<{ user?: User }>('/api/auth');
      await completarAcceso(res?.user);
    } catch (err) {
      // La llave era buena, pero ese usuario accede con la cuenta: se le lleva
      // allí sin otro paso. El destino es fijo (la dirección que Skyway dio al
      // conectar la cuenta), nunca uno que llegue en la petición.
      if (esCuentaNubimioRequerida(err) && cuenta) {
        window.location.assign(enlaceCuentaNubimio(cuenta));
        return;
      }
      // Si esta pantalla se cargó antes de conectar la cuenta, el botón de la llave enseña el texto.
      if (!esCuentaNubimioRequerida(err) || !pedirCuenta()) throw err;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Introduce tu correo electrónico y tu contraseña.');
      return;
    }
    setBusy(true);
    setError('');
    setRequerida(false);
    try {
      const res = await api.post<{ user?: User }>('/api/auth/login', { email, password });
      await completarAcceso(res?.user);
    } catch (err) {
      setBusy(false);
      if (esCuentaNubimioRequerida(err) && pedirCuenta()) return;
      setError(
        esCredencialIncorrecta(err)
          ? TEXTO_CREDENCIALES_INCORRECTAS
          : err instanceof ApiError
            ? err.message
            : 'No se ha podido acceder. Comprueba la conexión y vuelve a intentarlo.',
      );
    }
  }

  const salida = trasSalir && (
    <p role="status" className="text-sm text-tinta-2">
      Has cerrado la sesión.
    </p>
  );

  // El acceso propio de este panel: correo, contraseña y llave de acceso. Es
  // el mismo en las dos composiciones; cambia quién lo usa y dónde va.
  const accesoLocal = (
    <>
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        {!tresPuertas && salida}
        <Input
          label="Correo electrónico"
          type="email"
          autoComplete="username"
          // Con la cuenta conectada, lo primero es su botón: el foco no salta al formulario.
          autoFocus={!cuenta}
          value={email}
          onChange={(e) => {
            setError('');
            setEmail(e.target.value);
          }}
          placeholder="nombre@empresa.com"
          className="min-h-11 sm:min-h-0"
        />
        <CampoContrasena
          label="Contraseña"
          autoComplete="current-password"
          value={password}
          visible={verContrasena}
          onAlternar={() => setVerContrasena((v) => !v)}
          onChange={(e) => {
            setError('');
            setPassword(e.target.value);
          }}
        />
        {error && <AvisoError>{error}</AvisoError>}
        {/* Una sola acción principal por pantalla: con la cuenta conectada, es la suya. */}
        <Button type="submit" variant={cuenta ? 'perfil' : 'principal'} busy={busy} className="mt-1 min-h-11 w-full sm:min-h-0">
          Acceder
        </Button>
      </form>

      <EntrarConLlave
        className="mt-5"
        onEntrar={entrarConLlaveDeAcceso}
        // La llave de la cuenta se registra solo en su panel: aquí no la
        // encuentra el navegador (está atada a otro nombre) y pediría el
        // código QR de otro dispositivo. Se dice dónde funciona.
        ayuda={
          cuenta ? (
            <>
              Solo las llaves registradas en este panel. La de tu cuenta{' '}
              <span translate="no">{cuenta.nombre}</span> se usa al acceder con la cuenta.
            </>
          ) : undefined
        }
        onEmpezar={() => {
          setError('');
          setRequerida(false);
        }}
      />
    </>
  );

  return (
    <div className="min-h-screen bg-hoja lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <main className="flex min-h-screen flex-col px-5 py-6 sm:px-10 sm:py-8 lg:px-14 xl:px-20">
        <Logotipo tamano="grande" />

        {/* En el móvil, el formulario arriba (sin un hueco vacío encima); en
            pantallas mayores, centrado en la columna. */}
        <div className="flex flex-1 items-start pb-10 pt-12 sm:items-center sm:py-14">
          <div className="w-full max-w-[24rem] animate-aparecer lg:mx-auto">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-marca-claro px-2.5 py-1 text-sm font-semibold text-marca">
              <LayoutDashboard className="h-4 w-4" aria-hidden />
              Panel de gestión
            </span>
            <h1 className="mt-4 text-3xl font-semibold tracking-[-0.015em] text-tinta">Accede al panel</h1>
            <p className="mt-2 text-base text-tinta-2">Dominios, buzones y envíos de tu servicio de correo.</p>

            {tresPuertas && cuenta ? (
              /* Una puerta por tipo de usuario: cada una dice para quién es. */
              <ul className="mt-8 flex flex-col">
                <li className="flex flex-col gap-3">
                  {salida}
                  {avisoCuenta}
                  <BotonCuenta ref={botonCuenta} cuenta={cuenta} descritoPor={avisoCuenta ? idAviso : undefined} />
                  <p className="text-sm text-tinta-3">
                    Para quien administra el correo de un negocio, con la contraseña o la llave de acceso de la cuenta.
                  </p>
                </li>

                <li className="mt-6 flex flex-col gap-3 border-t border-regla pt-6">
                  <Link to="/mi-buzon" className={estiloBoton('perfil', 'min-h-11 w-full sm:min-h-0')}>
                    <Inbox className="h-4 w-4" aria-hidden />
                    Accede a tu correo
                  </Link>
                  <p className="text-sm text-tinta-3">
                    Si solo tienes un buzón, accede con tu dirección y tu contraseña.
                  </p>
                </li>

                {conAccesoLocal && (
                <li className="mt-6 border-t border-regla pt-3">
                  <details
                    className="group"
                    open={abierto}
                    onToggle={(e) => setAbierto(e.currentTarget.open)}
                  >
                    {/* La línea de para quién es va en el propio rótulo: se lee sin desplegar. */}
                    <summary
                      className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg py-2
                        text-tinta-2 hover:text-tinta [&::-webkit-details-marker]:hidden"
                    >
                      <span className="min-w-0">
                        <span className="block text-base font-medium">
                          Acceso con la contraseña de este panel
                        </span>
                        <span className="block text-sm text-tinta-3">Para quien no accede con la cuenta <span translate="no">{cuenta.nombre}</span>.</span>
                      </span>
                      <ChevronDown
                        className="h-4 w-4 shrink-0 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
                        aria-hidden
                      />
                    </summary>
                    <div className="pb-1 pt-4">{accesoLocal}</div>
                  </details>
                </li>
                )}
              </ul>
            ) : (
              <>
                {cuenta && (
                  <div className="mt-8 flex flex-col gap-3">
                    {avisoCuenta}
                    <BotonCuenta ref={botonCuenta} cuenta={cuenta} descritoPor={avisoCuenta ? idAviso : undefined} />
                    <p className="text-sm text-tinta-3">
                      Una sola cuenta para tus servicios de <span translate="no">{cuenta.nombre}</span>: también abre
                      este panel, con su contraseña o con su llave de acceso.
                    </p>
                    {/* No es decorativo: dice que lo de debajo es otro acceso, el de este panel. */}
                    <p className="mt-3 flex items-center gap-3 text-sm text-tinta-3">
                      <span aria-hidden className="flex-1 border-t border-regla" />
                      o con el acceso de este panel
                      <span aria-hidden className="flex-1 border-t border-regla" />
                    </p>
                  </div>
                )}

                <div className={cuenta ? 'mt-5' : 'mt-8'}>{accesoLocal}</div>

                <div className="mt-8 flex flex-col gap-3 border-t border-regla pt-6 text-sm text-tinta-3">
                  <p>
                    ¿Buscas tu buzón de correo?{' '}
                    <Link to="/mi-buzon" className="font-medium text-marca underline underline-offset-2 hover:text-tinta">
                      Accede a «Mi buzón»
                    </Link>
                    .
                  </p>
                  {cuenta ? (
                    <p>
                      La contraseña de tu cuenta <span translate="no">{cuenta.nombre}</span> se recupera en su pantalla de
                      acceso. Para la de este panel, ponte en contacto con quien administra tu servicio de correo.
                    </p>
                  ) : (
                    <p>Si no recuerdas tu contraseña, ponte en contacto con quien administra tu servicio de correo.</p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </main>

      {/* Solo en escritorio: el formulario manda en el móvil. */}
      <aside
        aria-hidden
        className="relative hidden overflow-hidden bg-tinta lg:flex lg:items-center lg:justify-center"
      >
        <IlustracionPanel className="w-[min(82%,34rem)]" />
      </aside>
    </div>
  );
}
