import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BellRing } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Alert, type NotifyChannelsView } from '../../lib/api';
import { destinoDeAviso } from '../../lib/avisos';
import { Button, estiloBoton } from '../../ui/Button';
import { Input } from '../../ui/Field';
import {
  AvisoError,
  Hoja,
  HojaPlegable,
  Marca,
  MarcaFondo,
  Membrete,
  Cargando,
  Vacio,
  type Veredicto,
} from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { formatDate, plural } from '../../lib/format';

/** La severidad es el veredicto del hallazgo, no una etiqueta decorativa. */
const severidad: Record<Alert['severity'], { veredicto: Veredicto; etiqueta: string; peso: number }> = {
  critical: { veredicto: 'fuera', etiqueta: 'Crítico', peso: 0 },
  warning: { veredicto: 'vigilar', etiqueta: 'Advertencia', peso: 1 },
  info: { veredicto: 'sin-dato', etiqueta: 'Información', peso: 2 },
};

/** Abiertas antes que resueltas y, dentro de ellas, lo más grave primero. */
function ordenar(lista: Alert[]): Alert[] {
  return [...lista].sort((a, b) => {
    const abiertaA = a.resolvedAt === null ? 0 : 1;
    const abiertaB = b.resolvedAt === null ? 0 : 1;
    if (abiertaA !== abiertaB) return abiertaA - abiertaB;
    const gravedad = severidad[a.severity].peso - severidad[b.severity].peso;
    return gravedad !== 0 ? gravedad : b.createdAt - a.createdAt;
  });
}

/**
 * Rejilla común de la tabla de hallazgos: veredicto · hallazgo · registro. En la
 * tableta, las columnas laterales se ciñen a su contenido: el texto necesita el ancho.
 */
const rejilla = 'sm:grid-cols-[7rem_minmax(0,1fr)_7.5rem] xl:grid-cols-[8.5rem_minmax(0,1fr)_12rem]';

/** Nombre visible de cada canal (el servidor los identifica en minúsculas). */
const NOMBRE_CANAL: Record<string, string> = { webhook: 'Webhook', discord: 'Discord', telegram: 'Telegram', github: 'GitHub' };

function mensajeDe(err: unknown, porDefecto: string): string {
  return err instanceof ApiError ? err.message : porDefecto;
}

/**
 * Hallazgos del parte: qué está fuera de rango ahora mismo y por qué canales
 * avisa Mailway cuando nadie está mirando el panel.
 */
export default function Avisos() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [verResueltas, setVerResueltas] = useState(false);

  const alerts = useQuery({
    queryKey: ['alerts', verResueltas],
    queryFn: () =>
      api.get<{ alerts: Alert[] }>(`/api/alerts${verResueltas ? '?includeResolved=1' : ''}`),
    refetchInterval: 60_000,
  });

  const dismiss = useMutation({
    mutationFn: (id: number) => api.post(`/api/alerts/${id}/dismiss`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['alerts'] });
    },
    onError: (err) => toast('error', mensajeDe(err, 'No se ha podido descartar el aviso.')),
  });

  const list = ordenar(alerts.data?.alerts ?? []);
  const abiertas = list.filter((a) => !a.resolvedAt);

  return (
    <>
      <Membrete
        title="Avisos"
        meta={
          alerts.isPending
            ? 'Cargando los avisos…'
            : abiertas.length === 0
              ? 'Sin incidencias abiertas.'
              : `${plural(abiertas.length, 'incidencia abierta', 'incidencias abiertas')}.`
        }
        actions={
          <Button
            variant="perfil"
            aria-pressed={verResueltas}
            onClick={() => setVerResueltas((v) => !v)}
          >
            {verResueltas ? 'Ver solo abiertas' : 'Ver historial'}
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <Hoja
          title="Incidencias"
          meta={verResueltas && alerts.data ? plural(list.length, 'registrada', 'registradas') : undefined}
          flush
        >
          {alerts.isPending ? (
            <Cargando label="Cargando los avisos…" />
          ) : !alerts.data ? (
            <div className="p-4">
              <AvisoError onRetry={() => void alerts.refetch()} retrying={alerts.isFetching}>
                No se han podido cargar los avisos. Comprueba que el servicio está en marcha y vuelve
                a intentarlo.
              </AvisoError>
            </div>
          ) : list.length === 0 ? (
            <Vacio icono={BellRing} title={verResueltas ? 'Sin avisos registrados' : 'Todo en orden'}>
              Mailway comprueba cada minuto el servidor de correo, el webmail y la cola de salida y, una vez al día, las
              listas negras.
            </Vacio>
          ) : (
            <>
              {alerts.isRefetchError && (
                <div className="px-4 pt-4">
                  <AvisoError onRetry={() => void alerts.refetch()} retrying={alerts.isFetching}>
                    No se ha podido actualizar la lista. Se muestra la última lectura.
                  </AvisoError>
                </div>
              )}
              <div
                className={`regla-cabecera hidden gap-x-4 px-4 pb-1.5 pt-2.5 sm:grid ${rejilla}`}
              >
                <span className="rotulo">Gravedad</span>
                <span className="rotulo">Incidencia</span>
                <span className="rotulo sm:text-right">Fecha</span>
              </div>
              <ul>
                {list.map((alert) => {
                  const meta = severidad[alert.severity];
                  const abierta = !alert.resolvedAt;
                  const destino = abierta ? destinoDeAviso(alert) : null;
                  // Sin teñir la fila: aquí todas necesitan atención y la gravedad ya la dice su etiqueta.
                  return (
                    <li
                      key={alert.id}
                      className={`regla-fila grid gap-x-4 gap-y-2 px-4 py-3 last:border-b-0 ${rejilla}`}
                    >
                      <span className="justify-self-start sm:pt-0.5">
                        <MarcaFondo veredicto={abierta ? meta.veredicto : 'sin-dato'}>
                          {meta.etiqueta}
                        </MarcaFondo>
                      </span>

                      <div className="min-w-0">
                        <p className="text-md font-semibold text-tinta [overflow-wrap:anywhere]">
                          {alert.title}
                        </p>
                        <p className="mt-0.5 text-base text-tinta-2 [overflow-wrap:anywhere]">
                          {alert.message}
                        </p>
                        {alert.remedy && abierta && (
                          <p className="mt-1.5 text-base text-tinta [overflow-wrap:anywhere]">{alert.remedy}</p>
                        )}
                        {destino && (
                          <Link to={destino.to} className={estiloBoton('perfil', 'mt-2.5 !h-mini')}>
                            {destino.texto}
                          </Link>
                        )}
                      </div>

                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 sm:flex-col sm:items-end">
                        <span className="valor text-sm text-tinta-3">
                          {formatDate(alert.createdAt)}
                        </span>
                        {alert.resolvedAt ? (
                          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 sm:justify-end">
                            <Marca veredicto="normal">Resuelto</Marca>
                            <span className="valor text-sm text-tinta-3">
                              {formatDate(alert.resolvedAt)}
                            </span>
                          </span>
                        ) : (
                          <Button
                            variant="plano"
                            // Sin fondo, su texto se alinea con la fecha y no con su borde invisible.
                            className="-mr-3.5"
                            busy={dismiss.isPending && dismiss.variables === alert.id}
                            onClick={() => dismiss.mutate(alert.id)}
                          >
                            Descartar
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Hoja>

        <CanalesAviso onToast={toast} />
      </div>
    </>
  );
}

function CanalesAviso({ onToast }: { onToast: ReturnType<typeof useToast> }) {
  const queryClient = useQueryClient();
  const channels = useQuery({
    queryKey: ['notify-channels'],
    queryFn: () =>
      api.get<{ channels: NotifyChannelsView; configured: string[] }>('/api/notify/channels'),
  });

  const [form, setForm] = useState({
    webhookUrl: '',
    discordUrl: '',
    telegramToken: '',
    telegramChat: '',
    githubRepo: '',
    githubToken: '',
  });

  useEffect(() => {
    const c = channels.data?.channels;
    if (!c) return;
    setForm({
      webhookUrl: c.webhookUrl,
      discordUrl: c.discordUrl,
      telegramToken: '',
      telegramChat: c.telegramChat,
      githubRepo: c.githubRepo,
      githubToken: '',
    });
  }, [channels.data]);

  const save = useMutation({
    mutationFn: (opciones: { clearTelegramToken?: boolean; clearGithubToken?: boolean } = {}) =>
      api.put('/api/notify/channels', { ...form, ...opciones }),
    onSuccess: async (_res, opciones) => {
      await queryClient.invalidateQueries({ queryKey: ['notify-channels'] });
      onToast(
        'ok',
        opciones?.clearTelegramToken
          ? 'Token de Telegram eliminado.'
          : opciones?.clearGithubToken
            ? 'Clave de GitHub eliminada.'
            : 'Canales guardados.',
      );
    },
    onError: (err) => onToast('error', mensajeDe(err, 'No se han podido guardar los canales.')),
  });

  const test = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; error?: string; delivered?: string[]; failures?: string[] }>(
        '/api/notify/test',
      ),
    onSuccess: (res) => {
      if (res.ok) {
        onToast('ok', `Aviso de prueba enviado por: ${(res.delivered || []).join(', ')}.`);
      } else if (res.error) {
        onToast('error', res.error);
      } else {
        onToast(
          'error',
          `No se ha podido entregar por: ${(res.failures || []).join(', ')}. Revisa la URL o el token.`,
        );
      }
    },
    onError: (err) => onToast('error', mensajeDe(err, 'No se ha podido enviar el aviso de prueba.')),
  });

  const configured = channels.data?.configured ?? [];
  // Con algún canal ya puesto, el formulario empieza plegado. Se decide al cargar:
  // guardar o quitar un canal no cierra la tarjeta mientras se trabaja en ella.
  const [plegada, setPlegada] = useState<boolean>();
  if (channels.data && plegada === undefined) setPlegada(configured.length > 0);
  const hayToken = channels.data?.channels.hasTelegramToken ?? false;
  const hayClaveGithub = channels.data?.channels.hasGithubToken ?? false;

  const activos = configured.map((c) => NOMBRE_CANAL[c] ?? c).join(' · ');
  const contenido = (
    <>
      {channels.isPending ? (
        <Cargando label="Cargando los canales de aviso…" />
      ) : !channels.data ? (
        <AvisoError onRetry={() => void channels.refetch()} retrying={channels.isFetching}>
          No se han podido cargar los canales de aviso.
        </AvisoError>
      ) : (
        <>
          <p className="mb-4 max-w-[75ch] text-base text-tinta-2">
            Sin ningún canal, los avisos solo se muestran en esta página. El aviso de prueba se envía por los canales
            ya guardados.
          </p>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({});
            }}
            className="flex flex-col gap-4"
          >
            <Input
              label="Webhook de Discord"
              help="En Discord: Ajustes del canal → Integraciones → Webhooks → Copiar URL."
              mono
              type="url"
              value={form.discordUrl}
              onChange={(e) => setForm({ ...form, discordUrl: e.target.value })}
              placeholder="https://discord.com/api/webhooks/…"
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Input
                  label="Token del bot de Telegram"
                  help={
                    hayToken
                      ? 'Hay un token guardado. Déjalo vacío para conservarlo.'
                      : 'Se obtiene al crear el bot con @BotFather en Telegram.'
                  }
                  mono
                  type="password"
                  autoComplete="off"
                  value={form.telegramToken}
                  onChange={(e) => setForm({ ...form, telegramToken: e.target.value })}
                  placeholder="123456:ABC-DEF…"
                />
                {hayToken && (
                  <Button
                    type="button"
                    variant="plano"
                    className="self-start"
                    busy={save.isPending && save.variables?.clearTelegramToken === true}
                    onClick={() => save.mutate({ clearTelegramToken: true })}
                  >
                    Eliminar el token guardado
                  </Button>
                )}
              </div>
              <Input
                label="ID del chat de Telegram"
                help="Escribe al bot y consulta getUpdates, o utiliza @userinfobot."
                mono
                value={form.telegramChat}
                onChange={(e) => setForm({ ...form, telegramChat: e.target.value })}
                placeholder="-1001234567890"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Repositorio de GitHub"
                help="Escribe el propietario y el nombre de un repositorio privado (propietario/nombre). Cada aviso crítico o de atención abre una incidencia con una propuesta de solución."
                mono
                value={form.githubRepo}
                onChange={(e) => setForm({ ...form, githubRepo: e.target.value })}
                placeholder="propietario/repositorio"
              />
              <div className="flex flex-col gap-1.5">
                <Input
                  label="Clave de GitHub"
                  help={
                    hayClaveGithub
                      ? 'Hay una clave guardada. Déjala vacía para conservarla.'
                      : 'De grano fino, solo para ese repositorio, con Issues de lectura y escritura y con caducidad.'
                  }
                  mono
                  type="password"
                  autoComplete="off"
                  value={form.githubToken}
                  onChange={(e) => setForm({ ...form, githubToken: e.target.value })}
                  placeholder="github_pat_…"
                />
                {hayClaveGithub && (
                  <Button
                    type="button"
                    variant="plano"
                    className="self-start"
                    busy={save.isPending && save.variables?.clearGithubToken === true}
                    onClick={() => save.mutate({ clearGithubToken: true })}
                  >
                    Eliminar la clave guardada
                  </Button>
                )}
              </div>
            </div>
            <Input
              label="Webhook genérico"
              help="Recibe un JSON con cada aviso. Útil para n8n, Zapier o un sistema propio."
              mono
              type="url"
              value={form.webhookUrl}
              onChange={(e) => setForm({ ...form, webhookUrl: e.target.value })}
              placeholder="https://…"
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="perfil"
                busy={test.isPending}
                onClick={() => test.mutate()}
              >
                Enviar aviso de prueba
              </Button>
              <Button
                type="submit"
                variant="principal"
                busy={save.isPending && !save.variables?.clearTelegramToken && !save.variables?.clearGithubToken}
              >
                Guardar canales
              </Button>
            </div>
          </form>
        </>
      )}
    </>
  );

  if (plegada) {
    return (
      <HojaPlegable title="Canales de aviso" meta={activos || 'Sin canales'}>
        {contenido}
      </HojaPlegable>
    );
  }
  return (
    <Hoja
      title="Canales de aviso"
      actions={
        channels.data ? (
          configured.length > 0 ? (
            <MarcaFondo veredicto="normal">{activos}</MarcaFondo>
          ) : (
            <MarcaFondo veredicto="vigilar">Sin canales</MarcaFondo>
          )
        ) : undefined
      }
    >
      {contenido}
    </Hoja>
  );
}
