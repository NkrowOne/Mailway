import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, esSesionLocal, type Yo } from '../../lib/api';
import { AvisoError, Cargando, Hoja, MarcaFondo } from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { Casilla } from '../gestion/comun';

interface Cuenta {
  url: string;
  nombre: string;
  adminSso: boolean;
  /** Quien administra un cliente gestionado desde Skyway accede solo con la cuenta. */
  exigirClientes: boolean;
}

const CLAVE = ['cuenta-nubimio'];

/**
 * Cuenta Nubimio: la misma cuenta para este panel y para el de Skyway. La
 * conexión la guarda Skyway con su token (él sabe dónde está); aquí se decide
 * si la administración puede entrar con ella y si a quien administra un
 * cliente se le exige, y solo con la sesión de este panel: quien entra con la
 * cuenta no se lo concede a sí mismo ni cambia cómo acceden los demás.
 */
export function HojaCuentaNubimio() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const cuenta = useQuery({ queryKey: CLAVE, queryFn: () => api.get<Cuenta>('/api/integrations/cuenta-nubimio') });
  // Ya está en caché (App la lee al arrancar).
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Yo>('/api/auth/me') });
  const local = esSesionLocal(me.data);

  const cambiar = useMutation({
    mutationFn: (adminSso: boolean) =>
      api.put<Cuenta>('/api/integrations/cuenta-nubimio/administracion', { adminSso }),
    onSuccess: (data) => {
      queryClient.setQueryData(CLAVE, data);
      toast(
        'ok',
        data.adminSso
          ? 'La administración puede acceder con la cuenta.'
          : 'Acceso de la administración con la cuenta desactivado. Se han cerrado las sesiones abiertas con ella.',
      );
    },
    onError: (err) =>
      toast('error', err instanceof ApiError ? err.message : 'No se ha podido guardar. Vuelve a intentarlo.'),
  });

  const exigir = useMutation({
    mutationFn: (valor: boolean) => api.put<Cuenta>('/api/integrations/cuenta-nubimio/clientes', { exigir: valor }),
    onSuccess: (data) => {
      queryClient.setQueryData(CLAVE, data);
      // La pantalla de acceso y la ficha de cada cliente dependen de este ajuste.
      void queryClient.invalidateQueries({ queryKey: ['setup'] });
      void queryClient.invalidateQueries({ queryKey: ['client'] });
      toast(
        'ok',
        data.exigirClientes
          ? 'Quien administra un cliente gestionado desde Skyway accede solo con la cuenta. Se han cerrado sus sesiones abiertas con el acceso de este panel.'
          : 'Quien administra un cliente puede acceder también con el acceso de este panel.',
      );
    },
    onError: (err) =>
      toast('error', err instanceof ApiError ? err.message : 'No se ha podido guardar. Vuelve a intentarlo.'),
  });
  const guardando = cambiar.isPending || exigir.isPending;

  const titulo = 'Cuenta Nubimio';
  if (cuenta.isPending) {
    return (
      <Hoja title={titulo}>
        <Cargando />
      </Hoja>
    );
  }
  if (cuenta.isError) {
    return (
      <Hoja title={titulo}>
        <AvisoError>No se ha podido cargar la cuenta. Vuelve a cargar la página.</AvisoError>
      </Hoja>
    );
  }

  const c = cuenta.data;
  const nombre = <span translate="no">{c.nombre}</span>;
  if (!c.url) {
    return (
      <Hoja title={titulo} actions={<MarcaFondo veredicto="sin-dato">Sin conectar</MarcaFondo>}>
        <p className="max-w-[68ch] text-base text-tinta-2">
          Con la cuenta conectada se accede a este panel sin otra contraseña, desde el panel de Skyway. Se conecta
          automáticamente cuando Skyway gestiona este correo con su token de gestión.
        </p>
      </Hoja>
    );
  }

  return (
    <Hoja title={titulo} actions={<MarcaFondo veredicto="normal">Conectada</MarcaFondo>}>
      <div className="flex max-w-[68ch] flex-col gap-4">
        <p className="text-base text-tinta-2">
          Una sola cuenta para todo: quien accede a {nombre} en{' '}
          <span className="valor text-sm text-tinta [overflow-wrap:anywhere]">{c.url.replace(/^https?:\/\//, '')}</span>{' '}
          abre este panel sin otra contraseña. Los clientes abren el suyo desde su área de clientes.
        </p>
        <Casilla
          checked={c.exigirClientes}
          disabled={!local || guardando}
          onChange={(valor) => exigir.mutate(valor)}
          label={<>Exigir la cuenta {nombre} a los clientes</>}
          help="Se aplica a quien administra un cliente gestionado desde Skyway: accede solo con su cuenta. Los titulares de los buzones no cambian y los clientes sin vincular conservan su acceso."
        />
        <Casilla
          checked={c.adminSso}
          disabled={!local || guardando}
          onChange={(valor) => cambiar.mutate(valor)}
          label="La administración puede acceder con la cuenta"
          help="Desde su primer acceso con la cuenta, un administrador deja de usar la contraseña y las llaves de este panel. La sesión gestiona clientes, dominios y buzones; no crea tokens de gestión ni modifica la conexión con el motor."
        />
        {!local && (
          <p className="text-sm text-tinta-3">
            Para cambiar estas opciones, ejecuta <span className="codigo text-tinta">mailway acceso</span> con tu correo en el
            servidor y abre el enlace que muestra.
          </p>
        )}
      </div>
    </Hoja>
  );
}
