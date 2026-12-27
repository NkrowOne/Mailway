import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { formatDate, formatDay, plural } from '../../lib/format';
import { mensajeError, type EstadoTraslado, type FalloTraslado, type Traslado } from '../../lib/portal';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Field';
import { Cargando, Dialogo, HojaPlegable, MarcaFondo, type Veredicto } from '../../ui/kit';
import { CampoContrasena } from '../bienvenida/CampoContrasena';
import { AvisoError, AvisoHecho, Nota, Paso, Pasos, TACTIL } from './comun';

/**
 * «Importar el correo anterior»: el titular entrega el acceso a su buzón del
 * proveedor anterior y el servidor copia los mensajes. La contraseña solo
 * viaja al enviar el formulario: el servidor no la devuelve nunca.
 */

const CLAVE = ['portal-traslado'];
const CLASE_BOTON = `${TACTIL} self-stretch sm:self-start`;

const ESTADOS: Record<EstadoTraslado, { texto: string; veredicto: Veredicto }> = {
  pendiente: { texto: 'En espera', veredicto: 'curso' },
  en_curso: { texto: 'Copiando', veredicto: 'curso' },
  copiado: { texto: 'Copiado', veredicto: 'normal' },
  fallo: { texto: 'Con errores', veredicto: 'fuera' },
  terminado: { texto: 'Terminado', veredicto: 'normal' },
  cancelado: { texto: 'Cancelado', veredicto: 'sin-dato' },
  caducado: { texto: 'Plazo vencido', veredicto: 'vigilar' },
};

const FALLOS: Record<FalloTraslado, string> = {
  credenciales:
    'El servidor anterior no ha aceptado el usuario o la contraseña. Comprueba los datos y solicita el traslado de nuevo.',
  conexion: 'No se ha podido conectar con el servidor anterior. Comprueba su nombre o vuelve a intentarlo más tarde.',
  certificado:
    'El certificado del servidor anterior no es válido y la conexión no sería segura. Consulta el nombre correcto a tu proveedor anterior.',
  espacio: 'Tu buzón nuevo no tiene espacio suficiente. Solicita más espacio a quien administra tu correo.',
  otro: 'La copia se ha interrumpido. Los mensajes ya copiados se conservan. Vuelve a intentarlo.',
};

function abierto(t: Traslado | null | undefined): t is Traslado {
  return t != null && t.closedAt === null;
}

export function HojaTraslado() {
  const consulta = useQuery({
    queryKey: CLAVE,
    queryFn: () => api.get<{ traslado: Traslado | null }>('/api/portal/traslado'),
    // Mientras hay una copia pendiente, la página muestra su avance.
    refetchInterval: (q) => {
      const estado = q.state.data?.traslado?.status;
      return estado === 'pendiente' || estado === 'en_curso' ? 15_000 : false;
    },
  });
  const traslado = consulta.data?.traslado ?? null;
  return (
    <HojaPlegable
      title="Importar el correo anterior"
      meta={abierto(traslado) ? ESTADOS[traslado.status].texto : undefined}
      ancla="traer-correo"
    >
      {consulta.isPending ? (
        <Cargando label="Cargando el traslado…" />
      ) : consulta.isError ? (
        <AvisoError onRetry={() => void consulta.refetch()} retrying={consulta.isFetching}>
          {mensajeError(consulta.error, 'No se ha podido cargar el traslado. Comprueba la conexión.')}
        </AvisoError>
      ) : abierto(traslado) ? (
        <TrasladoAbierto key={traslado.id} traslado={traslado} />
      ) : (
        <Solicitud anterior={traslado} />
      )}
    </HojaPlegable>
  );
}

/* -------------------------------- Solicitud -------------------------------- */

function Solicitud({
  anterior,
  inicial,
  onEnviado,
}: {
  anterior?: Traslado | null;
  inicial?: { servidor: string; usuario: string };
  onEnviado?: () => void;
}) {
  const queryClient = useQueryClient();
  const [servidor, setServidor] = useState(inicial?.servidor ?? '');
  const [usuario, setUsuario] = useState(inicial?.usuario ?? '');
  const [clave, setClave] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');

  const solicitar = useMutation({
    mutationFn: () => api.post<{ traslado: Traslado }>('/api/portal/traslado', { servidor, usuario, clave }),
    onSuccess: (data) => {
      setClave('');
      queryClient.setQueryData(CLAVE, data);
      onEnviado?.();
    },
    onError: (err) => setError(mensajeError(err, 'No se ha podido solicitar el traslado. Vuelve a intentarlo.')),
  });

  function enviar(e: FormEvent) {
    e.preventDefault();
    if (!servidor.trim() || !usuario.trim() || !clave) {
      return setError('Completa el servidor, el usuario y la contraseña de tu correo anterior.');
    }
    setError('');
    solicitar.mutate();
  }

  return (
    <form onSubmit={enviar} noValidate className="flex flex-col gap-4">
      {anterior?.status === 'terminado' && (
        <AvisoHecho>
          El último traslado terminó el {formatDay(anterior.closedAt)}:{' '}
          {plural(anterior.copiedMessages, 'mensaje copiado', 'mensajes copiados')}.
        </AvisoHecho>
      )}
      {anterior?.status === 'caducado' && (
        <Nota>
          El plazo del traslado anterior venció el {formatDay(anterior.closedAt)} y la contraseña se eliminó. Los
          mensajes copiados se conservan.
        </Nota>
      )}
      {!inicial && (
        <>
          <p className="max-w-[70ch] text-base text-tinta-2">
            Copia a este buzón los mensajes y las carpetas de tu proveedor anterior. Tu correo anterior no cambia: la
            copia no elimina ningún mensaje ni lo marca como leído.
          </p>
          <Pasos>
            <Paso n={1}>
              En la cuenta de tu proveedor anterior, crea una contraseña de aplicación solo para este traslado. Suele
              estar en el apartado de seguridad.
            </Paso>
            <Paso n={2}>Introduce la contraseña de aplicación, el servidor de correo entrante (IMAP) y tu usuario.</Paso>
            <Paso n={3}>
              Conserva el servicio anterior hasta comprobar que tienes todo tu correo. Después, elimina allí la
              contraseña de aplicación.
            </Paso>
          </Pasos>
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Servidor de correo entrante (IMAP)"
          placeholder="imap.proveedor.com"
          help="Figura en la ayuda de tu proveedor. Conexión segura por el puerto 993."
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          maxLength={253}
          value={servidor}
          onChange={(e) => {
            setError('');
            setServidor(e.target.value);
          }}
          className={TACTIL}
        />
        <Input
          label="Usuario del correo anterior"
          placeholder="nombre@empresa.com"
          help="Casi siempre, la dirección completa."
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          maxLength={320}
          value={usuario}
          onChange={(e) => {
            setError('');
            setUsuario(e.target.value);
          }}
          className={TACTIL}
        />
      </div>
      <CampoContrasena
        label="Contraseña de aplicación del proveedor anterior"
        // Que el gestor de contraseñas no proponga ni guarde la de este buzón.
        autoComplete="new-password"
        maxLength={256}
        value={clave}
        visible={visible}
        onAlternar={() => setVisible((v) => !v)}
        onChange={(e) => {
          setError('');
          setClave(e.target.value);
        }}
      />
      <Nota>
        La contraseña se guarda cifrada, solo para esta copia, y no se muestra a nadie, tampoco a quien administra tu correo. Se elimina al terminar o
        cancelar el traslado y, como máximo, a los 30 días.
      </Nota>
      {error && <AvisoError>{error}</AvisoError>}
      <Button type="submit" variant="perfil" busy={solicitar.isPending} className={CLASE_BOTON}>
        Solicitar el traslado
      </Button>
    </form>
  );
}

/* ----------------------------- Traslado abierto ---------------------------- */

function TrasladoAbierto({ traslado }: { traslado: Traslado }) {
  const queryClient = useQueryClient();
  const [preguntando, setPreguntando] = useState<'terminar' | 'cancelar' | null>(null);
  const [corrigiendo, setCorrigiendo] = useState(false);

  const accion = useMutation({
    mutationFn: (ruta: 'repetir' | 'terminar' | 'cancelar') =>
      api.post<{ traslado: Traslado }>(`/api/portal/traslado/${ruta}`),
    onSuccess: (data) => queryClient.setQueryData(CLAVE, data),
    // Puede haber vencido o terminado mientras la página estaba abierta.
    onError: () => void queryClient.invalidateQueries({ queryKey: CLAVE }),
    onSettled: () => setPreguntando(null),
  });

  const { status } = traslado;
  const estado = ESTADOS[status];
  const total = traslado.sourceMessages;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-base text-tinta [overflow-wrap:anywhere]">
          <span className="font-medium">{traslado.username}</span>
          <span className="text-tinta-2"> en {traslado.server}</span>
        </p>
        <MarcaFondo veredicto={estado.veredicto}>{estado.texto}</MarcaFondo>
      </div>

      <div role="status" className="flex max-w-[70ch] flex-col gap-2 text-base text-tinta-2">
        {status === 'pendiente' && <p>Solicitud de copia registrada. La copia comenzará cuando sea posible. Puedes cerrar esta página.</p>}
        {status === 'en_curso' && <p>La copia está en curso. Puedes cerrar esta página y usar tu correo con normalidad.</p>}
        {(traslado.passes > 0 || status === 'en_curso') && (
          <p>
            {plural(traslado.copiedMessages, 'mensaje copiado', 'mensajes copiados')}
            {total !== null && ` de ${total}`}
            {traslado.failedMessages > 0 && `; ${plural(traslado.failedMessages, 'queda', 'quedan')} sin copiar`}.
            {traslado.lastPassAt !== null && ` Última copia: ${formatDate(traslado.lastPassAt)}.`}
          </p>
        )}
        {status === 'copiado' && (
          <p>
            Comprueba tu correo. Si después han llegado mensajes al servicio anterior, copia los nuevos. Cuando lo tengas
            todo, termina el traslado y elimina la contraseña de aplicación en tu proveedor anterior.
          </p>
        )}
      </div>

      {status === 'fallo' && <AvisoError>{FALLOS[traslado.failure ?? 'otro']}</AvisoError>}
      {accion.isError && (
        <AvisoError>{mensajeError(accion.error, 'No se ha podido completar la acción. Vuelve a intentarlo.')}</AvisoError>
      )}

      {corrigiendo ? (
        <Solicitud
          inicial={{ servidor: traslado.server ?? '', usuario: traslado.username ?? '' }}
          onEnviado={() => setCorrigiendo(false)}
        />
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {status === 'copiado' && (
            <Button variant="principal" className={CLASE_BOTON} onClick={() => setPreguntando('terminar')}>
              Terminar el traslado
            </Button>
          )}
          {(status === 'copiado' || status === 'fallo') && (
            <Button
              variant="perfil"
              className={CLASE_BOTON}
              busy={accion.isPending && accion.variables === 'repetir'}
              onClick={() => accion.mutate('repetir')}
            >
              {status === 'copiado' ? 'Copiar los mensajes nuevos' : 'Volver a intentarlo'}
            </Button>
          )}
          {status === 'fallo' && (
            <Button variant="perfil" className={CLASE_BOTON} onClick={() => setCorrigiendo(true)}>
              Corregir los datos
            </Button>
          )}
          <Button variant="plano" className={CLASE_BOTON} onClick={() => setPreguntando('cancelar')}>
            Cancelar el traslado
          </Button>
        </div>
      )}
      {traslado.expiresAt !== null && (
        <Nota>La contraseña del proveedor anterior se elimina, como máximo, el {formatDay(traslado.expiresAt)}.</Nota>
      )}

      <Dialogo
        open={preguntando !== null}
        onClose={() => setPreguntando(null)}
        title={preguntando === 'terminar' ? 'Terminar el traslado' : 'Cancelar el traslado'}
      >
        <div className="flex flex-col gap-4">
          <p className="text-base text-tinta-2">
            {preguntando === 'terminar'
              ? 'No se copiarán más mensajes y la contraseña del proveedor anterior se eliminará. Los mensajes copiados permanecen en tu buzón.'
              : 'La copia se detendrá y la contraseña del proveedor anterior se eliminará. Los mensajes ya copiados permanecen en tu buzón.'}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="plano" className={TACTIL} onClick={() => setPreguntando(null)}>
              Volver
            </Button>
            <Button
              variant={preguntando === 'terminar' ? 'principal' : 'peligro'}
              className={TACTIL}
              busy={accion.isPending}
              onClick={() => preguntando && accion.mutate(preguntando)}
            >
              {preguntando === 'terminar' ? 'Terminar' : 'Cancelar el traslado'}
            </Button>
          </div>
        </div>
      </Dialogo>
    </div>
  );
}
