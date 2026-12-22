import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { formatDate, plural } from '../../lib/format';
import { mensajeError, type EstadoDescarga } from '../../lib/portal';
import { Button } from '../../ui/Button';
import { HojaPlegable } from '../../ui/kit';
import { CampoContrasena } from '../bienvenida/CampoContrasena';
import { AvisoAtencion, AvisoError, AvisoHecho, Nota, TACTIL } from './comun';

/**
 * «Descargar mi correo»: un ZIP con todo el buzón, para quien se lo lleva a
 * otro servicio. No queda guardado en el servidor.
 */

const CLAVE = ['portal-descarga'];
const MARCO = 'descarga-correo';

/**
 * El fichero se pide con un formulario y no con fetch: así el navegador lo
 * escribe en el disco según llega, sin juntar el buzón entero en memoria.
 */
function descargar(codigo: string): void {
  const formulario = document.createElement('form');
  formulario.method = 'post';
  formulario.action = '/api/portal/descarga/fichero';
  // En un marco oculto: si falla, la página no se pierde.
  formulario.target = MARCO;
  const campo = document.createElement('input');
  campo.type = 'hidden';
  campo.name = 'codigo';
  campo.value = codigo;
  formulario.append(campo);
  document.body.append(formulario);
  formulario.submit();
  formulario.remove();
}

export function HojaDescarga() {
  const queryClient = useQueryClient();
  const [clave, setClave] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');

  const consulta = useQuery({
    queryKey: CLAVE,
    queryFn: () => api.get<EstadoDescarga>('/api/portal/descarga'),
    refetchInterval: (q) => (q.state.data?.enCurso ? 5_000 : false),
  });
  const enCurso = consulta.data?.enCurso === true;
  const ultima = consulta.data?.ultima ?? null;

  const preparar = useMutation({
    mutationFn: () => api.post<{ codigo: string; mensajes: number }>('/api/portal/descarga', { password: clave }),
    onSuccess: ({ codigo }) => {
      setClave('');
      descargar(codigo);
      queryClient.setQueryData<EstadoDescarga>(CLAVE, (anterior) => ({ ultima: anterior?.ultima ?? null, enCurso: true }));
    },
    onError: (err) => setError(mensajeError(err, 'No se ha podido preparar la descarga. Vuelve a intentarlo.')),
  });

  function enviar(e: FormEvent) {
    e.preventDefault();
    if (!clave) return setError('Introduce tu contraseña.');
    setError('');
    preparar.mutate();
  }

  return (
    <HojaPlegable title="Descargar mi correo" meta={enCurso ? 'Descargando' : undefined} ancla="descargar-correo">
      <iframe name={MARCO} title="Descarga del correo" hidden />
      <div className="flex flex-col gap-4">
        <p className="max-w-[70ch] text-base text-tinta-2">
          Guarda en tu ordenador una copia de todos tus mensajes, por ejemplo si cambias de proveedor. Es un archivo ZIP
          con un fichero MBOX por carpeta, el formato que importan los programas de correo. Tu buzón no cambia.
        </p>
        <div role="status">
          {enCurso ? (
            <Nota>
              La descarga está en curso. Mantén abiertos el navegador y tu sesión en «Mi buzón» hasta que termine. Si se
              corta, tendrás que empezar de nuevo.
            </Nota>
          ) : (
            ultima &&
            (ultima.complete ? (
              <AvisoHecho>
                Última descarga completa: {formatDate(ultima.at)}, {plural(ultima.messages, 'mensaje', 'mensajes')}.
                {ultima.skipped > 0 &&
                  ` No incluye ${plural(ultima.skipped, 'mensaje que ya no estaba', 'mensajes que ya no estaban')} en el buzón al leerlos.`}
              </AvisoHecho>
            ) : (
              <AvisoAtencion titulo="La última descarga no terminó">
                <p>
                  Se cortó el {formatDate(ultima.at)}. El archivo descargado no está completo: elimínalo y descarga tu
                  correo de nuevo.
                </p>
              </AvisoAtencion>
            ))
          )}
        </div>
        {!enCurso && (
          <form onSubmit={enviar} noValidate className="flex flex-col gap-4">
            <CampoContrasena
              label="Contraseña de tu buzón"
              autoComplete="current-password"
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
              El archivo contiene tus mensajes sin cifrar: guárdalo en un lugar seguro. Lleva al final un fichero
              LEEME.txt con el número de mensajes de cada carpeta; si no está, la copia no está completa. Descárgalo antes
              de dar de baja el buzón: después ya no se puede.
            </Nota>
            {error && <AvisoError>{error}</AvisoError>}
            <Button type="submit" variant="perfil" busy={preparar.isPending} className={`${TACTIL} self-stretch sm:self-start`}>
              Descargar mi correo
            </Button>
          </form>
        )}
      </div>
    </HojaPlegable>
  );
}
