import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, esSesionLocal, type SetupStatus, type Yo } from '../lib/api';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { AvisoError, Hoja, Membrete } from '../ui/kit';
import { useToast } from '../ui/toast';
import { AnclaLlavesAcceso, HojaLlavesAcceso } from '../components/LlavesAcceso';
import { Casilla } from '../components/gestion/comun';
import { claveLlaves } from '../lib/llaves';
import { AjusteAspecto } from '../components/AjusteAspecto';

const LONGITUD_MINIMA = 10;

export default function Cuenta() {
  const toast = useToast();
  const queryClient = useQueryClient();
  // Ya está en caché (App la lee al arrancar): no genera otra petición.
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<Yo>('/api/auth/me'),
  });
  const user = me.data?.user ?? null;
  // Las llaves de acceso solo se gestionan con la sesión del panel: con un
  // token de gestión el servidor rechaza sus rutas (y no tendría sentido
  // añadir una llave en nombre de una integración). Tampoco con la sesión
  // delegada de la cuenta Nubimio: la contraseña y las llaves de este panel
  // piden haber accedido aquí con ellas.
  const conSesion = esSesionLocal(me.data);
  const delegada = Boolean(me.data?.via?.delegada);
  // Quien administra un cliente gestionado desde Skyway, y la administración
  // que ya ha accedido con ella, usan solo la cuenta Nubimio: en este panel no tiene contraseña ni llaves que cambiar.
  const soloCuenta = Boolean(user?.cuentaNubimioObligatoria);
  // También en caché: de ahí sale el nombre de la cuenta.
  const cuenta = useQuery({
    queryKey: ['setup'],
    queryFn: () => api.get<SetupStatus>('/api/setup/status'),
    enabled: delegada || soloCuenta,
  }).data?.cuentaNubimio;

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  // Si otra persona conocía la contraseña, pudo añadirse una llave de acceso.
  const [cerrarLlaves, setCerrarLlaves] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [intentado, setIntentado] = useState(false);

  const noCoinciden = repeat !== '' && newPassword !== repeat;
  const corta = newPassword !== '' && newPassword.length < LONGITUD_MINIMA;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setIntentado(true);
    if (!currentPassword || newPassword !== repeat || newPassword.length < LONGITUD_MINIMA) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/api/auth/password', { currentPassword, newPassword, cerrarLlaves });
      toast(
        'ok',
        cerrarLlaves
          ? 'Contraseña actualizada. Se han cerrado las demás sesiones abiertas y se han eliminado tus llaves de acceso.'
          : 'Contraseña actualizada. Se han cerrado las demás sesiones abiertas.',
      );
      if (cerrarLlaves) void queryClient.invalidateQueries({ queryKey: claveLlaves('/api/auth') });
      setCurrentPassword('');
      setNewPassword('');
      setRepeat('');
      setCerrarLlaves(false);
      setIntentado(false);
      // Si el servidor cerró también esta sesión, la aplicación lo detecta
      // aquí y lleva a la portada de acceso en lugar de fallar más tarde.
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'No se ha podido cambiar la contraseña. Comprueba la conexión y vuelve a intentarlo.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Membrete title="Mi cuenta" meta="Tus datos de acceso al panel." />
      <div className="flex max-w-2xl flex-col gap-4">
        {user && (
          <Hoja title="Identidad" flush>
            <dl>
              <FilaDato rotulo="Nombre">{user.name || '—'}</FilaDato>
              <FilaDato rotulo="Correo de acceso" valor>
                {user.email}
              </FilaDato>
              <FilaDato rotulo="Perfil">
                {user.role === 'admin' ? 'Administrador del servicio' : 'Usuario de cliente'}
              </FilaDato>
            </dl>
          </Hoja>
        )}

        {soloCuenta ? (
          // Sin acceso propio en este panel: se dice dónde está su contraseña
          // en lugar de ofrecer un formulario que el servidor rechazaría.
          <Hoja title="Acceso">
            <div className="flex max-w-[68ch] flex-col gap-2 text-base text-tinta-2">
              <p>
                Accedes a este panel con tu cuenta <span translate="no">{cuenta?.nombre ?? 'Nubimio'}</span>: aquí no
                tienes otra contraseña ni llaves de acceso.
              </p>
              <p>Puedes cambiar o recuperar la contraseña desde la pantalla de acceso de esa cuenta.</p>
              {delegada && (
                <p>
                  Para crear tokens de gestión o cambiar la conexión con el motor, ejecuta en el servidor{' '}
                  <span className="codigo text-sm text-tinta [overflow-wrap:anywhere]">mailway acceso {user?.email}</span> y abre el
                  enlace que muestra.
                </p>
              )}
            </div>
          </Hoja>
        ) : delegada ? (
          // Lo que sigue pide la sesión local: se explica en lugar de ofrecer
          // un formulario que el servidor rechazaría.
          <Hoja title="Acceso">
            <div className="flex max-w-[68ch] flex-col gap-2 text-base text-tinta-2">
              <p>
                Has accedido con tu cuenta <span translate="no">{cuenta?.nombre ?? 'Nubimio'}</span>: no necesitas otra
                contraseña para gestionar el correo.
              </p>
              <p>
                Los tokens de gestión y la conexión con el motor solo se cambian con un acceso de emergencia, que se
                solicita en el servidor.
              </p>
            </div>
          </Hoja>
        ) : user?.passwordFromEnv ? (
          // La fija el entorno del panel: cambiarla aquí no duraría.
          <Hoja title="Contraseña">
            <div className="flex max-w-[68ch] flex-col gap-2 text-base text-tinta-2">
              <p>
                La contraseña de esta cuenta es la de la variable{' '}
                <span className="codigo text-sm text-tinta">MAILWAY_ADMIN_PASSWORD</span> del panel, y es siempre la que
                se usa para acceder.
              </p>
              <p>
                Para cambiarla, edita la variable en el servicio del panel (en Skyway) y vuelve a desplegarlo. Si la
                eliminas, podrás cambiar la contraseña aquí.
              </p>
            </div>
          </Hoja>
        ) : (
        <Hoja title="Cambiar contraseña">
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            <Input
              label="Contraseña actual"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              error={intentado && !currentPassword ? 'Indica la contraseña actual.' : undefined}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Nueva contraseña"
                type="password"
                required
                minLength={LONGITUD_MINIMA}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                help={`Mínimo ${LONGITUD_MINIMA} caracteres.`}
                error={
                  intentado && (corta || newPassword === '')
                    ? `Debe tener al menos ${LONGITUD_MINIMA} caracteres.`
                    : undefined
                }
              />
              <Input
                label="Repite la nueva contraseña"
                type="password"
                required
                autoComplete="new-password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
                error={
                  noCoinciden || (intentado && repeat === '' && newPassword !== '')
                    ? 'Las contraseñas no coinciden.'
                    : undefined
                }
              />
            </div>
            <Casilla
              checked={cerrarLlaves}
              onChange={setCerrarLlaves}
              label="Eliminar también mis llaves de acceso"
              help="Hazlo si crees que otra persona conocía tu contraseña: podría haberse añadido una llave. Después puedes volver a añadir las tuyas."
            />
            {error && <AvisoError>{error}</AvisoError>}
            <p className="text-sm text-tinta-3">
              Al cambiarla se cierran las demás sesiones abiertas con esta cuenta.
            </p>
            <Button type="submit" variant="principal" busy={busy} className="self-start">
              Cambiar contraseña
            </Button>
          </form>
        </Hoja>
        )}

        {user && conSesion && !soloCuenta && (
          <AnclaLlavesAcceso>
            <HojaLlavesAcceso base="/api/auth" />
          </AnclaLlavesAcceso>
        )}
        <AjusteAspecto />
      </div>
    </>
  );
}

function FilaDato({
  rotulo,
  valor = false,
  children,
}: {
  rotulo: string;
  valor?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="regla-fila flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-2.5 last:border-b-0">
      <dt className="rotulo basis-full sm:basis-40">{rotulo}</dt>
      <dd
        className={`min-w-0 flex-1 text-base text-tinta [overflow-wrap:anywhere] ${valor ? 'valor text-sm' : ''}`}
      >
        {children}
      </dd>
    </div>
  );
}
