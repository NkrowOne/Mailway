import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, esSesionLocal, type Yo } from '../../lib/api';
import { AvisoError, Cargando, Hoja, MarcaFondo } from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { Casilla } from '../gestion/comun';

interface Cuenta {
  url: string;
  nombre: string;
  adminSso: boolean;
}

const CLAVE = ['cuenta-nubimio'];

/**
 * Cuenta Nubimio: la misma cuenta para este panel y para el de Skyway. La
 * conexión la guarda Skyway con su token (él sabe dónde está); aquí solo se
 * decide si la administración puede entrar con ella, y solo con la sesión de
 * este panel: quien entra con la cuenta no se lo concede a sí mismo.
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
          checked={c.adminSso}
          disabled={!local || cambiar.isPending}
          onChange={(valor) => cambiar.mutate(valor)}
          label="La administración puede acceder con la cuenta"
          help="La sesión que se abre gestiona clientes, dominios y buzones. No cambia la contraseña ni las llaves de acceso de este panel, no crea tokens de gestión y no modifica la conexión con el motor."
        />
        {!local && (
          <p className="text-sm text-tinta-3">
            Para cambiarlo, accede a este panel con tu contraseña o con tu llave de acceso.
          </p>
        )}
      </div>
    </Hoja>
  );
}
