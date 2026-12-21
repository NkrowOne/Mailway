import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SetupStatus, type User } from '../../lib/api';
import { mensajeError } from '../../lib/portal';
import { AvisoError, Cargando } from '../../ui/kit';
import { claseEnlaceBoton } from '../portal/comun';
import { Portada } from './Bienvenida';

/*
  Acceso de un solo uso (/acceso/:token). Lo abre el navegador cuando el
  cliente pulsa «Abrir mi correo» en su área de clientes, o cuando alguien
  entra con su cuenta Nubimio desde el panel de Skyway: Skyway pide el acceso
  a Mailway y lleva aquí. La página canjea el token con un POST al
  cargarse (nunca con un GET: los analizadores de enlaces del correo y las
  vistas previas lo gastarían) y entra en el panel.

  El token se quita de la barra de direcciones antes de canjearlo: no queda
  en el historial ni en la dirección que se copie o se comparta.
*/

type Estado = { tipo: 'canjeando' } | { tipo: 'caducado' } | { tipo: 'error'; mensaje: string };

export default function Acceso() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Sin token (la página recargada después de quitarlo) no hay nada que canjear.
  const [estado, setEstado] = useState<Estado>(() => (token ? { tipo: 'canjeando' } : { tipo: 'caducado' }));
  // El token se lee una vez: después la dirección ya no lo lleva. Y se canjea
  // una vez aunque el efecto se repita (modo estricto de React en desarrollo).
  const tokenRef = useRef(token);
  const canjeado = useRef(false);
  const instalacion = useQuery({
    queryKey: ['setup'],
    queryFn: () => api.get<SetupStatus>('/api/setup/status'),
    retry: false,
  }).data;
  const marca = instalacion?.instance?.brandName;
  // Con la cuenta exigida, quien llega por aquí no tiene contraseña en este panel.
  const soloCuenta = Boolean(instalacion?.cuentaNubimio?.exigeClientes);

  useEffect(() => {
    document.title = marca ? `Acceso · ${marca}` : 'Acceso';
  }, [marca]);

  useEffect(() => {
    const elToken = tokenRef.current;
    if (canjeado.current || !elToken) return;
    canjeado.current = true;
    window.history.replaceState(window.history.state, '', '/acceso');
    void (async () => {
      try {
        const res = await api.post<{ ok: true; redirect?: string }>(
          `/api/sso/${encodeURIComponent(elToken)}/redeem`,
          {},
        );
        // Igual que al iniciar sesión: caché limpia salvo el estado público.
        const setup = queryClient.getQueryData(['setup']);
        queryClient.clear();
        if (setup) queryClient.setQueryData(['setup'], setup);
        try {
          await queryClient.fetchQuery({
            queryKey: ['me'],
            queryFn: () => api.get<{ user: User | null }>('/api/auth/me'),
          });
        } catch {
          // El panel vuelve a pedirlo al cargar; si la sesión no llegó, pedirá acceder.
        }
        // Solo rutas internas (nunca «//otro-sitio»), sin volver atrás a esta página.
        const destino = typeof res?.redirect === 'string' && /^\/(?![/\\])/.test(res.redirect) ? res.redirect : '/';
        navigate(destino, { replace: true });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'sso_invalid') setEstado({ tipo: 'caducado' });
        else {
          setEstado({
            tipo: 'error',
            mensaje: mensajeError(err, 'No hay conexión con el servidor. Comprueba la conexión a Internet.'),
          });
        }
      }
    })();
  }, [navigate, queryClient]);

  if (estado.tipo === 'canjeando') {
    return (
      <Portada marca={marca}>
        <div className="px-5 py-6 sm:px-7 sm:py-7">
          <Cargando label="Accediendo a tu panel…" />
        </div>
      </Portada>
    );
  }

  return (
    <Portada marca={marca}>
      <div className="flex flex-col gap-4 px-5 py-6 sm:px-7 sm:py-7">
        <div>
          <h1 className="text-xl font-semibold text-tinta">
            {estado.tipo === 'caducado' ? 'Este enlace de acceso ha caducado' : 'No se ha podido acceder'}
          </h1>
          {estado.tipo === 'caducado' ? (
            <p className="mt-2 text-base text-tinta-2">
              Los enlaces de acceso sirven una sola vez y durante dos minutos. Vuelve a abrir el correo desde tu área de
              clientes o desde tu cuenta{soloCuenta ? '.' : ', o accede con tu correo y tu contraseña.'}
            </p>
          ) : (
            <div className="mt-2">
              <AvisoError>{estado.mensaje}</AvisoError>
            </div>
          )}
        </div>
        <Link to="/login" replace className={`w-full ${claseEnlaceBoton('principal')}`}>
          Acceder
        </Link>
      </div>
    </Portada>
  );
}
