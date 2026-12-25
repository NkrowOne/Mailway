import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type Mailbox } from '../../lib/api';
import { coincide } from '../../lib/busqueda';
import { plural } from '../../lib/format';
import { mensajeDe } from '../../lib/gestion';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Field';
import { Dialogo } from '../../ui/kit';
import { BandaAviso, BandaError, Botonera, Casilla, Opcion } from './comun';

const LIMITE = 100;
type Estado = Mailbox['status'];

interface Resultado {
  applied: number;
  failed: number;
  results: { id: string; ok: boolean; status?: Estado; code?: string; error?: string }[];
}

interface Solicitud {
  mailboxIds: string[];
  status: Estado;
  direcciones: Record<string, string>;
}

/** El cliente selecciona, revisa y confirma cambios reversibles de acceso.
 * El resultado pertenece al lote enviado, no a una selección que cambie
 * mientras la lista se actualiza. */
export function CambiarEstadoMasivo({
  buzones,
  cuentaSuspendida,
  onClose,
}: {
  buzones: Mailbox[];
  cuentaSuspendida: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [estado, setEstado] = useState<Estado>(() =>
    !cuentaSuspendida && buzones.every((b) => b.status === 'suspended') ? 'active' : 'suspended',
  );
  const [busqueda, setBusqueda] = useState('');
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [revisar, setRevisar] = useState(false);
  const [resultado, setResultado] = useState<{ datos: Resultado; direcciones: Record<string, string> } | null>(null);
  const [error, setError] = useState('');
  const elegibles = buzones.filter((b) => b.status !== estado);
  const visibles = elegibles.filter((b) => coincide([b.email, b.displayName], busqueda));
  const elegidos = elegibles.filter((b) => seleccion.has(b.id));
  const activosPermitidos = estado !== 'active' || !cuentaSuspendida;
  const accion = estado === 'suspended' ? 'Suspender' : 'Reactivar';

  const refrescar = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['mailboxes'] }),
      queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['clients'] }),
      queryClient.invalidateQueries({ queryKey: ['client'] }),
    ]);
  };

  const mutation = useMutation({
    mutationFn: ({ mailboxIds, status }: Solicitud) =>
      api.post<Resultado>('/api/mailboxes/bulk-status', { mailboxIds, status }),
    onSuccess: async (datos, solicitud) => {
      setResultado({ datos, direcciones: solicitud.direcciones });
      setSeleccion(new Set(datos.results.filter((r) => !r.ok).map((r) => r.id)));
      setRevisar(false);
      await refrescar();
    },
    onError: (err) => {
      setError(mensajeDe(err, 'No se ha podido confirmar el resultado. Comprueba los estados y vuelve a intentarlo.'));
      setRevisar(false);
      void refrescar();
    },
  });

  function elegirEstado(nuevo: Estado) {
    setEstado(nuevo);
    setSeleccion(new Set());
    setError('');
  }

  function marcar(id: string, checked: boolean) {
    setSeleccion((actual) => {
      const siguiente = new Set(actual);
      if (checked && actual.size < LIMITE) siguiente.add(id);
      else if (!checked) siguiente.delete(id);
      return siguiente;
    });
  }

  function enviar() {
    if (!activosPermitidos || elegidos.length === 0 || elegidos.length > LIMITE || mutation.isPending) return;
    setError('');
    mutation.mutate({
      mailboxIds: elegidos.map((b) => b.id),
      status: estado,
      direcciones: Object.fromEntries(elegidos.map((b) => [b.id, b.email])),
    });
  }

  return (
    <Dialogo open ancho="amplio" title="Cambiar estado de varios buzones" onClose={() => { if (!mutation.isPending) onClose(); }}>
      <div className="flex flex-col gap-4">
        {error && <BandaError>{error}</BandaError>}
        {resultado ? (
          <>
            <p role="status" className="text-base text-tinta">
              {plural(resultado.datos.applied, 'buzón actualizado', 'buzones actualizados')}.
              {resultado.datos.failed > 0 && ` ${plural(resultado.datos.failed, 'buzón pendiente', 'buzones pendientes')}.`}
            </p>
            {resultado.datos.failed > 0 && (
              <BandaAviso>
                <p className="font-medium">No se han aplicado todos los cambios. Puedes volver a seleccionar los pendientes.</p>
                <ul className="mt-2 space-y-1">
                  {resultado.datos.results.filter((r) => !r.ok).map((r) => (
                    <li key={r.id} className="[overflow-wrap:anywhere]">
                      {resultado.direcciones[r.id] ?? 'Buzón'}: {r.error ?? 'No se ha podido aplicar el cambio.'}
                    </li>
                  ))}
                </ul>
              </BandaAviso>
            )}
            <Botonera>
              {resultado.datos.failed > 0 && (
                <Button type="button" variant="perfil" onClick={() => setResultado(null)}>Revisar pendientes</Button>
              )}
              <Button type="button" variant="principal" onClick={onClose}>Cerrar</Button>
            </Botonera>
          </>
        ) : revisar ? (
          <>
            <BandaAviso>
              {estado === 'suspended'
                ? 'Las personas seleccionadas no podrán acceder a sus buzones ni enviar correo. Seguirán recibiendo mensajes y no se elimina ningún dato.'
                : 'Las personas seleccionadas recuperarán el acceso a sus buzones. El cambio no restablece contraseñas ni modifica los mensajes.'}
            </BandaAviso>
            <p className="font-medium text-tinta">{accion} {plural(elegidos.length, 'buzón seleccionado', 'buzones seleccionados')}:</p>
            <ul className="max-h-56 overflow-y-auto rounded-lg border border-regla px-3 py-2 text-sm text-tinta">
              {elegidos.map((b) => <li key={b.id} className="py-1 [overflow-wrap:anywhere]">{b.email}</li>)}
            </ul>
            {!activosPermitidos && <BandaError>La cuenta está suspendida y no se puede reactivar ningún buzón.</BandaError>}
            <Botonera>
              <Button type="button" variant="plano" disabled={mutation.isPending} onClick={() => setRevisar(false)}>Volver</Button>
              <Button type="button" variant={estado === 'suspended' ? 'peligro' : 'principal'} busy={mutation.isPending} disabled={!activosPermitidos || elegidos.length === 0} onClick={enviar}>
                Confirmar {estado === 'suspended' ? 'suspensión' : 'reactivación'}
              </Button>
            </Botonera>
          </>
        ) : (
          <>
            <fieldset className="space-y-3">
              <legend className="mb-2 font-medium text-tinta">Acción sobre los buzones</legend>
              <Opcion name="estado-buzones" checked={estado === 'suspended'} onChange={() => elegirEstado('suspended')} label="Suspender el acceso" help="El correo sigue llegando. No se elimina nada." />
              {!cuentaSuspendida && <Opcion name="estado-buzones" checked={estado === 'active'} onChange={() => elegirEstado('active')} label="Reactivar el acceso" />}
              {cuentaSuspendida && <p className="text-sm text-tinta-3">No puedes reactivar buzones mientras la cuenta esté suspendida.</p>}
            </fieldset>
            <Input label="Buscar buzones" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span role="status" className="text-sm text-tinta-2">{plural(elegidos.length, 'buzón seleccionado', 'buzones seleccionados')} · máximo {LIMITE}</span>
              <div className="flex flex-wrap gap-1">
                {visibles.length > 0 && visibles.length <= LIMITE && (
                  <Button type="button" variant="plano" disabled={new Set([...seleccion, ...visibles.map((b) => b.id)]).size > LIMITE} onClick={() => setSeleccion(new Set([...seleccion, ...visibles.map((b) => b.id)]))}>
                    Seleccionar los mostrados
                  </Button>
                )}
                {elegidos.length > 0 && <Button type="button" variant="plano" onClick={() => setSeleccion(new Set())}>Limpiar selección</Button>}
              </div>
            </div>
            {visibles.length === 0 ? (
              <p className="text-sm text-tinta-2">No hay buzones con ese estado y filtro.</p>
            ) : (
              <ul className="max-h-64 overflow-y-auto rounded-lg border border-regla px-3">
                {visibles.map((b) => (
                  <li key={b.id} className="border-b border-regla py-2 last:border-b-0">
                    <Casilla
                      checked={seleccion.has(b.id)}
                      disabled={!seleccion.has(b.id) && elegidos.length >= LIMITE}
                      onChange={(v) => marcar(b.id, v)}
                      label={<span className="[overflow-wrap:anywhere]">{b.email}</span>}
                      help={b.displayName || undefined}
                    />
                  </li>
                ))}
              </ul>
            )}
            <Botonera>
              <Button type="button" variant="plano" onClick={onClose}>Cancelar</Button>
              <Button type="button" variant="principal" disabled={!activosPermitidos || elegidos.length === 0} onClick={() => setRevisar(true)}>
                Revisar cambios
              </Button>
            </Botonera>
          </>
        )}
      </div>
    </Dialogo>
  );
}
