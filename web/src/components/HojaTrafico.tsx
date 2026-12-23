import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { formatDate, plural } from '../lib/format';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { AvisoError, Cargando, Hoja, Marca } from '../ui/kit';
import { useToast } from '../ui/toast';
import { EnLinea } from '../ui/listas';

interface EstadoTrafico {
  activo: boolean;
  compatible: boolean;
  errores: string[];
  ultimoSuceso: number | null;
  conexiones: number;
  envios: number;
  meses: number;
  entregas: { id: number; fecha: number; persona: string; autoridad: string; referencia: string; filas: number }[];
}

const VACIO = { quien: '', desde: '', hasta: '', autoridad: '', referencia: '' };

/**
 * Datos de tráfico del correo (Ley 25/2007): si se están guardando y su
 * entrega con autorización judicial. Con la cuenta Nubimio el servidor responde
 * 403 a propósito, y la hoja lo explica en lugar de enseñar un error.
 */
export function HojaTrafico() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [campos, setCampos] = useState(VACIO);
  const estado = useQuery({
    queryKey: ['trafico'],
    queryFn: () => api.get<EstadoTrafico>('/api/trafico'),
    retry: false,
  });

  const entregar = useMutation({
    mutationFn: () => {
      const { quien, ...resto } = campos;
      return api.post<{ conexiones: unknown[]; envios: unknown[] }>('/api/trafico/entregas', {
        ...resto,
        ...(quien.includes('@') ? { usuario: quien } : { ip: quien }),
      });
    },
    onSuccess: (datos) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(datos, null, 2)], { type: 'application/json' }));
      const enlace = document.createElement('a');
      enlace.href = url;
      enlace.download = `datos-trafico-${campos.desde}-${campos.hasta}.json`;
      enlace.click();
      URL.revokeObjectURL(url);
      setCampos(VACIO);
      void queryClient.invalidateQueries({ queryKey: ['trafico'] });
      toast('ok', 'Se han descargado los datos y se ha anotado la entrega.');
    },
    onError: (err) => toast('error', err instanceof ApiError ? err.message : 'No se han podido descargar los datos.'),
  });

  const cambiar = (campo: keyof typeof VACIO) => (e: { target: { value: string } }) =>
    setCampos((c) => ({ ...c, [campo]: e.target.value }));
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    entregar.mutate();
  };

  const titulo = 'Datos de tráfico';
  if (estado.isPending) {
    return (
      <Hoja title={titulo}>
        <Cargando label="Cargando los datos de tráfico…" />
      </Hoja>
    );
  }
  if (estado.isError) {
    const reservado = estado.error instanceof ApiError && estado.error.status === 403;
    return (
      <Hoja title={titulo}>
        {reservado ? (
          <p className="text-sm text-tinta-2">
            Por seguridad, no se muestran con la cuenta Nubimio. Ejecuta{' '}
            <span className="codigo text-tinta">mailway acceso</span> con tu correo en el servidor y abre el enlace que
            muestra.
          </p>
        ) : (
          <AvisoError onRetry={() => void estado.refetch()} retrying={estado.isFetching}>
            No se han podido cargar los datos de tráfico.
          </AvisoError>
        )}
      </Hoja>
    );
  }

  const d = estado.data;
  return (
    <Hoja title={titulo} meta={`Se conservan ${d.meses} meses`}>
      <div className="space-y-4">
        <p className="text-sm text-tinta-2">
          La ley obliga a guardar los datos de conexión y de envío, nunca el asunto ni el contenido. Solo se entregan con
          autorización judicial.
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <Marca veredicto={d.activo ? 'normal' : 'fuera'}>
            {d.activo ? 'Guardando' : d.compatible ? 'Sin guardar' : 'No disponible con Stalwart 0.15'}
          </Marca>
          <span className="text-tinta-2">
            <EnLinea
              datos={[
                plural(d.conexiones, 'conexión', 'conexiones'),
                plural(d.envios, 'envío', 'envíos'),
                d.ultimoSuceso && `último, ${formatDate(d.ultimoSuceso)}`,
              ]}
            />
          </span>
        </div>
        {d.errores.length > 0 && <p className="break-words text-sm text-tinta">{d.errores[0]}</p>}

        <form onSubmit={enviar} className="space-y-3 border-t border-regla pt-4">
          <h3 className="text-sm font-semibold text-tinta">Entregar con autorización judicial</h3>
          <Input label="Buzón o IP" value={campos.quien} onChange={cambiar('quien')} placeholder="nombre@ejemplo.com" required />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Desde" type="date" value={campos.desde} onChange={cambiar('desde')} required />
            <Input label="Hasta" type="date" value={campos.hasta} onChange={cambiar('hasta')} required />
          </div>
          <Input label="Autoridad solicitante" value={campos.autoridad} onChange={cambiar('autoridad')} minLength={3} required />
          <Input
            label="Referencia de la autorización"
            value={campos.referencia}
            onChange={cambiar('referencia')}
            minLength={3}
            required
          />
          <Button type="submit" busy={entregar.isPending}>
            Descargar los datos
          </Button>
        </form>

        {d.entregas.length > 0 && (
          <ul className="divide-y divide-regla border-t border-regla text-sm">
            {d.entregas.map((e) => (
              <li key={e.id} className="py-2">
                <span className="block text-tinta">
                  <EnLinea datos={[e.autoridad, e.referencia]} />
                </span>
                <span className="block text-tinta-2">
                  <EnLinea datos={[formatDate(e.fecha), e.persona, plural(e.filas, 'registro', 'registros')]} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Hoja>
  );
}
