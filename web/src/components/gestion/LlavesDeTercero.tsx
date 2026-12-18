import { useState } from 'react';
import { FingerprintPattern } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { formatDate, formatDay, plural } from '../../lib/format';
import { mensajeDe } from '../../lib/gestion';
import type { Llave } from '../../lib/llaves';
import { Button } from '../../ui/Button';
import { AvisoError, Cargando, Vacio } from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { BandaAviso, Botonera } from './comun';

/*
  Llaves de acceso de otra persona (el titular de un buzón o un usuario del
  panel de un cliente), vistas por la administración o por el cliente: dónde
  funcionan y retirarlas, una o todas. No se añaden desde aquí: cada persona
  registra las suyas con su sesión.

  Va dentro de fichas que ya son un diálogo: la confirmación de «Retirar
  todas» es en línea, sin abrir otro diálogo encima.
*/

export function LlavesDeTercero({
  ruta,
  quien,
}: {
  /** `/api/mailboxes/:id/llaves` o `/api/clients/:id/users/:userId/llaves`. */
  ruta: string;
  /** Sujeto de las frases: «El titular», «Este usuario». */
  quien: string;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirmando, setConfirmando] = useState(false);
  const clave = ['llaves-tercero', ruta];

  const lista = useQuery({
    queryKey: clave,
    queryFn: () => api.get<{ llaves: Llave[] }>(ruta),
  });

  const eliminar = useMutation({
    mutationFn: (llave: Llave) => api.delete(`${ruta}/${encodeURIComponent(llave.id)}`),
    onSuccess: async (_data, llave) => {
      toast('ok', `Se ha eliminado la llave de acceso «${llave.nombre}».`);
      await queryClient.invalidateQueries({ queryKey: clave });
    },
    onError: (err) => toast('error', mensajeDe(err, 'No se ha podido eliminar la llave de acceso. Vuelve a intentarlo.')),
  });

  const eliminarTodas = useMutation({
    mutationFn: () => api.delete<{ retiradas: number }>(ruta),
    onSuccess: async (data) => {
      setConfirmando(false);
      toast('ok', `Se han eliminado ${plural(data.retiradas, 'llave de acceso', 'llaves de acceso')}.`);
      await queryClient.invalidateQueries({ queryKey: clave });
    },
    onError: (err) => {
      setConfirmando(false);
      toast('error', mensajeDe(err, 'No se han podido eliminar las llaves de acceso. Vuelve a intentarlo.'));
    },
  });

  if (lista.isPending) return <Cargando label="Cargando las llaves de acceso…" />;
  if (lista.isError) {
    return (
      <AvisoError onRetry={() => void lista.refetch()} retrying={lista.isFetching}>
        {mensajeDe(lista.error, 'No se han podido cargar las llaves de acceso. Comprueba la conexión.')}
      </AvisoError>
    );
  }

  const llaves = lista.data.llaves;
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[70ch] text-base text-tinta-2">
        {quien} puede acceder con estas llaves sin escribir la contraseña. Si crees que alguien conocía su contraseña y
        se ha añadido una llave, elimínala. Restablecer la contraseña también las elimina todas.
      </p>
      {llaves.length === 0 ? (
        <div className="rounded-lg border border-regla">
          <Vacio icono={FingerprintPattern} title="Sin llaves de acceso">
            {quien} no tiene ninguna llave de acceso.
          </Vacio>
        </div>
      ) : (
        <>
          <ul className="rounded-lg border border-regla">
            {llaves.map((llave) => (
              <li
                key={llave.id}
                className="regla-fila flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3 py-2 last:border-b-0"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-base text-tinta [overflow-wrap:anywhere]">{llave.nombre}</p>
                  <p className="text-sm text-tinta-3">
                    En <span className="valor [overflow-wrap:anywhere]">{llave.host}</span> · creada el{' '}
                    <span className="valor">{formatDay(llave.creadaEn)}</span> · último uso{' '}
                    <span className="valor">{llave.ultimoUso ? formatDate(llave.ultimoUso) : 'sin usar'}</span>
                  </p>
                </div>
                <Button
                  variant="peligro"
                  className="px-2"
                  busy={eliminar.isPending && eliminar.variables?.id === llave.id}
                  onClick={() => eliminar.mutate(llave)}
                >
                  Eliminar
                </Button>
              </li>
            ))}
          </ul>
          {confirmando ? (
            <BandaAviso>
              <p>
                {quien} dejará de poder acceder con{' '}
                {llaves.length === 1 ? 'su llave de acceso' : `sus ${llaves.length} llaves de acceso`}. Su contraseña
                sigue funcionando.
              </p>
              <div className="mt-2">
                <Botonera>
                  <Button variant="plano" onClick={() => setConfirmando(false)}>
                    Cancelar
                  </Button>
                  <Button variant="peligro" busy={eliminarTodas.isPending} onClick={() => eliminarTodas.mutate()}>
                    Eliminar todas
                  </Button>
                </Botonera>
              </div>
            </BandaAviso>
          ) : (
            <Button variant="plano" className="self-start" onClick={() => setConfirmando(true)}>
              Eliminar todas
            </Button>
          )}
        </>
      )}
    </div>
  );
}
