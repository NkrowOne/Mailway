import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type BloqueVariables } from '../../lib/api';
import { formatDate, plural } from '../../lib/format';
import { mensajeDe, type AppPasswordInfo } from '../../lib/gestion';
import { TEXTO_INVALIDADA } from '../../lib/portal';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Field';
import { MarcaFondo, Cargando, Muestra } from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { DialogoEliminarRevocadas, PieRevocadas } from '../Revocadas';
import { VariablesIntegracion } from '../VariablesIntegracion';
import { BandaAviso, BandaError } from './comun';

/**
 * Contraseñas de aplicación de un buzón: una por dispositivo o programa. Se
 * revocan una a una sin cambiar la contraseña principal, de modo que perder un
 * móvil no obliga a reconfigurar todo lo demás. Las que murieron con una
 * actualización del servidor de correo se marcan para crear otras.
 */
export function ContrasenasAplicacion({
  mailboxId,
  email,
  onPendiente,
}: {
  mailboxId: string;
  email: string;
  /** Avisa de que hay una contraseña recién creada sin confirmar (la ficha no se cierra sin preguntar). */
  onPendiente?: (pendiente: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [nueva, setNueva] = useState<{ name: string; password: string; snippets: BloqueVariables[] } | null>(null);
  const [verVariables, setVerVariables] = useState(false);
  const [aRevocar, setARevocar] = useState<string | null>(null);
  const [verRevocadas, setVerRevocadas] = useState(false);
  const key = ['app-passwords', mailboxId];

  useEffect(() => {
    onPendiente?.(nueva !== null);
  }, [nueva, onPendiente]);
  // Al salir de la vista ya no hay nada pendiente que proteger.
  useEffect(() => () => onPendiente?.(false), [onPendiente]);

  const list = useQuery({
    queryKey: key,
    queryFn: () => api.get<{ appPasswords: AppPasswordInfo[] }>(`/api/mailboxes/${mailboxId}/app-passwords`),
  });

  const create = useMutation({
    mutationFn: () =>
      api.post<{ appPassword: AppPasswordInfo; password: string; snippets?: BloqueVariables[] }>(
        `/api/mailboxes/${mailboxId}/app-passwords`,
        { name },
      ),
    onSuccess: async (data) => {
      setNueva({ name: data.appPassword.name, password: data.password, snippets: data.snippets ?? [] });
      setVerVariables(false);
      setName('');
      setError('');
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido crear la contraseña de aplicación.')),
  });

  const revoke = useMutation({
    mutationFn: (appId: string) => api.delete(`/api/mailboxes/${mailboxId}/app-passwords/${appId}`),
    onSuccess: async () => {
      setARevocar(null);
      await queryClient.invalidateQueries({ queryKey: key });
      toast('ok', 'Contraseña de aplicación revocada.');
    },
    onError: (err) => toast('error', mensajeDe(err, 'No se ha podido revocar la contraseña.')),
  });

  const [aEliminar, setAEliminar] = useState<AppPasswordInfo[] | null>(null);
  const eliminar = useMutation({
    mutationFn: async (lista: AppPasswordInfo[]) => {
      for (const app of lista) await api.delete(`/api/mailboxes/${mailboxId}/app-passwords/${app.id}/revocada`);
    },
    onSuccess: (_data, lista) =>
      toast(
        'ok',
        lista.length === 1 ? 'Se ha eliminado la contraseña revocada.' : 'Se han eliminado las contraseñas revocadas.',
      ),
    onError: (err) => toast('error', mensajeDe(err, 'No se han podido eliminar las contraseñas.')),
    // También tras un fallo: las anteriores a él ya no están.
    onSettled: async () => {
      setAEliminar(null);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Indica el nombre del dispositivo o la aplicación.');
      return;
    }
    create.mutate();
  }

  const items = list.data?.appPasswords ?? [];
  // Las invalidadas siguen sin revocar, pero ya no abren nada: no son activas.
  const activas = items.filter((i) => !i.revokedAt && !i.invalidatedAt).length;
  const invalidadas = items.filter((i) => !i.revokedAt && i.invalidatedAt).length;
  // Las revocadas se pliegan para que las activas, que son las que importan,
  // no queden enterradas; se quitan de la lista a mano.
  const revocadas = items.filter((i) => i.revokedAt);
  const visibles = verRevocadas ? items : items.filter((i) => !i.revokedAt);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-base text-tinta-2">
        Crea una contraseña para cada dispositivo o aplicación (móvil, portátil, una aplicación que envía
        correo). Se introduce en lugar de la contraseña del buzón y se puede revocar por separado; la
        contraseña principal no cambia.
      </p>

      {nueva && (
        <div className="revelar flex flex-col gap-3">
          <p className="text-base text-tinta-2">
            Contraseña para «{nueva.name}».{' '}
            <strong className="font-semibold text-tinta">Solo se muestra ahora</strong>: introdúcela en el
            dispositivo como contraseña de la cuenta.
          </p>
          <Muestra rotulo="Usuario" copiar={email}>
            <p className="valor break-all text-base text-tinta">{email}</p>
          </Muestra>
          <Muestra rotulo="Contraseña de aplicación" copiar={nueva.password}>
            <p className="codigo break-all text-base text-tinta">{nueva.password}</p>
          </Muestra>
          {nueva.snippets.length > 0 && (
            <div className="flex flex-col gap-3">
              {/* Plegado: casi siempre la contraseña es para un dispositivo; los
                  bloques son para quien conecta una aplicación por SMTP. */}
              <Button
                variant="plano"
                className="self-start px-2"
                aria-expanded={verVariables}
                onClick={() => setVerVariables((v) => !v)}
              >
                {verVariables ? 'Ocultar las variables' : 'Ver las variables para una aplicación (SMTP)'}
              </Button>
              {verVariables && (
                <>
                  <p className="text-sm text-tinta-2">
                    Bloques listos para copiar con esta contraseña: el <code className="valor">.env</code> la incluye
                    y el código de Node, Laravel y Django la lee del entorno. Tampoco se volverán a mostrar.
                  </p>
                  <VariablesIntegracion bloques={nueva.snippets} />
                </>
              )}
            </div>
          )}
          <Button variant="perfil" className="self-start" onClick={() => setNueva(null)}>
            Ya la he introducido
          </Button>
        </div>
      )}

      {invalidadas > 0 && (
        <BandaAviso>
          {invalidadas === 1
            ? 'Una contraseña de aplicación dejó de funcionar con la actualización del servidor de correo.'
            : `${invalidadas} contraseñas de aplicación dejaron de funcionar con la actualización del servidor de correo.`}{' '}
          Los dispositivos que las usaban no pueden conectarse: crea una nueva para cada uno y revoca las antiguas.
        </BandaAviso>
      )}

      <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-2">
        <div className="min-w-[12rem] flex-1">
          <Input
            label="Nombre del dispositivo o aplicación"
            maxLength={60}
            value={name}
            onChange={(e) => {
              setError('');
              setName(e.target.value);
            }}
            placeholder="Móvil de Ana"
          />
        </div>
        <Button type="submit" variant="principal" busy={create.isPending}>
          Crear contraseña
        </Button>
      </form>
      {error && <BandaError>{error}</BandaError>}

      <div className="rounded-lg border border-regla">
        <div className="regla-cabecera flex items-baseline justify-between gap-3 px-3 py-2">
          <span className="rotulo">Contraseñas creadas</span>
          {list.isSuccess && <span className="rotulo">{plural(activas, 'activa', 'activas')}</span>}
        </div>
        {list.isPending ? (
          <Cargando label="Cargando las contraseñas de aplicación…" />
        ) : list.isError ? (
          <div className="p-3">
            <BandaError onRetry={() => void list.refetch()}>
              {mensajeDe(list.error, 'No se han podido cargar las contraseñas de aplicación.')}
            </BandaError>
          </div>
        ) : items.length === 0 ? (
          <p className="px-3 py-4 text-sm text-tinta-3">Este buzón no tiene contraseñas de aplicación.</p>
        ) : (
          <ul className="max-h-72 overflow-y-auto">
            {visibles.length === 0 && (
              <li className="px-3 py-3 text-sm text-tinta-3">No hay contraseñas de aplicación activas.</li>
            )}
            {visibles.map((item) => (
              <li key={item.id} className="regla-fila flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 last:border-b-0">
                <div className="min-w-0 grow basis-full sm:basis-0">
                  <p className="break-words text-base text-tinta">{item.name}</p>
                  <p className="text-sm text-tinta-3">
                    Creada <span className="valor">{formatDate(item.createdAt)}</span>
                    {item.revokedAt && (
                      <>
                        {' '}
                        · revocada <span className="valor">{formatDate(item.revokedAt)}</span>
                      </>
                    )}
                  </p>
                  {item.invalidatedAt && !item.revokedAt && (
                    <p className="text-sm text-tinta-2">{TEXTO_INVALIDADA}</p>
                  )}
                </div>
                {item.revokedAt ? (
                  <div className="flex items-center gap-2">
                    <MarcaFondo veredicto="sin-dato">Revocada</MarcaFondo>
                    <Button variant="peligro" className="px-2" onClick={() => setAEliminar([item])}>
                      Eliminar
                    </Button>
                  </div>
                ) : aRevocar === item.id ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm text-tinta-2">
                      {item.invalidatedAt
                        ? 'Ya no funciona en ningún dispositivo: solo se elimina de la lista.'
                        : 'El dispositivo que la use dejará de conectarse.'}
                    </span>
                    <Button variant="plano" className="px-2" onClick={() => setARevocar(null)}>
                      Cancelar
                    </Button>
                    <Button variant="peligro" className="px-2" busy={revoke.isPending} onClick={() => revoke.mutate(item.id)}>
                      Revocar
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    {item.invalidatedAt ? (
                      <MarcaFondo veredicto="fuera">Dejó de funcionar</MarcaFondo>
                    ) : (
                      <MarcaFondo veredicto="normal">Activa</MarcaFondo>
                    )}
                    <Button variant="peligro" className="px-2" onClick={() => setARevocar(item.id)}>
                      Revocar
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {revocadas.length > 0 && (
          <PieRevocadas
            genero="f"
            total={revocadas.length}
            abierto={verRevocadas}
            onAlternar={() => setVerRevocadas((v) => !v)}
            onEliminarTodas={() => setAEliminar(revocadas)}
          />
        )}
      </div>

      <DialogoEliminarRevocadas
        elementos={aEliminar}
        titulo={(n) => (n === 1 ? 'Eliminar contraseña revocada' : 'Eliminar contraseñas revocadas')}
        texto={(n) =>
          n === 1
            ? 'La contraseña ya no funciona y desaparecerá de la lista.'
            : `Las ${n} contraseñas ya no funcionan y desaparecerán de la lista.`
        }
        ocupado={eliminar.isPending}
        onCancelar={() => setAEliminar(null)}
        onEliminar={(lista) => eliminar.mutate(lista)}
      />
    </div>
  );
}
