import { useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { api, ApiError, esSesionLocal, type EstadoIpPublica, type InstanceSettings, type Yo } from '../../lib/api';
import { SECCIONES_AJUSTES } from '../../lib/ajustes';
import { formatDate, plural } from '../../lib/format';
import {
  etiquetaHost,
  peorEstado,
  usoHost,
  veredictoHost,
  type ConfiguracionTraefik,
  type EstadoAutoconfig,
  type EstadoHostAutoconfig,
  type ResumenComprobacion,
  type UsoHost,
} from '../../lib/rutas';
import { HojaServidorCorreo } from '../../components/HojaServidorCorreo';
import { HojaTrafico } from '../../components/HojaTrafico';
import { nombreMotor, type EngineApi, type EngineSerie } from '../../lib/motor';
import { HojaWebmailAutomaticoGeneral } from '../../components/WebmailAutomatico';
import { HojaCorreoWebGeneral } from '../../components/CorreoWebGeneral';
import { DialogoCambioNombre } from '../../components/CambioNombreServidor';
import { Button } from '../../ui/Button';
import { Input, Select } from '../../ui/Field';
import { AvisoError, Hoja, HojaPlegable, Marca, MarcaFondo, Membrete, Cargando, Muestra, PestanaVisible } from '../../ui/kit';
import { PestanasRuta } from '../../ui/PestanasRuta';
import { useToast } from '../../ui/toast';
import { useTituloVista } from '../../shell/AppShell';

interface SettingsResponse {
  instance: InstanceSettings;
  engine: {
    kind: 'stalwart' | 'demo';
    url: string;
    adminUser: string;
    hasPassword: boolean;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
  } | null;
  demoMode: boolean;
}

/**
 * Cada sección es una ruta («/ajustes/correo-web») y pide sus datos al abrirla. Después solo se
 * oculta: al ir a otra y volver, lo escrito sin guardar sigue ahí.
 */
export default function Ajustes() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { pathname } = useLocation();
  const abierta = SECCIONES_AJUSTES.find((s) => s.to === pathname);
  useTituloVista(`${abierta?.label ?? 'General'} · Ajustes`);
  const [vistas, setVistas] = useState<string[]>([]);
  if (abierta && !vistas.includes(abierta.to)) setVistas([...vistas, abierta.to]);
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsResponse>('/api/settings'),
  });

  // Lo que haya caducado en una pestaña ya abierta se pide otra vez al volver a ella.
  useEffect(() => {
    void queryClient.refetchQueries({ type: 'active', stale: true }, { cancelRefetch: false });
  }, [pathname, queryClient]);

  if (!abierta) return <Navigate to="/ajustes" replace />;
  const cabecera = (
    <>
      <Membrete title="Ajustes" />
      <PestanasRuta pestanas={SECCIONES_AJUSTES} etiqueta="Secciones de Ajustes" />
    </>
  );
  if (settings.isPending) {
    return (
      <>
        {cabecera}
        <Hoja>
          <Cargando label="Cargando los ajustes…" />
        </Hoja>
      </>
    );
  }
  if (settings.isError || !settings.data) {
    return (
      <>
        {cabecera}
        <AvisoError onRetry={() => void settings.refetch()} retrying={settings.isFetching}>
          No se han podido cargar los ajustes. Comprueba que el servicio está en marcha y vuelve a intentarlo.
        </AvisoError>
      </>
    );
  }

  // Cambiar el nombre del servidor o la IP cambia los registros y las rutas:
  // se vuelve a leer lo que depende de ellos, y nada más. Invalidar toda la
  // caché reponía también el formulario de la otra hoja y borraba en silencio
  // lo que se estuviera escribiendo en ella.
  const refrescarIdentidad = () => {
    for (const clave of [
      ['settings'],
      ['setup'],
      ['admin-dashboard'],
      ['server-health'],
      ['autoconfig-status'],
      ['whitelabel-setup'],
      ['domains'],
      ['domain'],
      ['conexion'],
      ['integrations-info'],
    ]) {
      void queryClient.invalidateQueries({ queryKey: clave });
    }
  };
  const refrescarMotor = () => {
    for (const clave of [['settings'], ['setup'], ['admin-dashboard'], ['engine-status']]) {
      void queryClient.invalidateQueries({ queryKey: clave });
    }
  };

  const hojas: Record<string, ReactNode> = {
    '/ajustes': <HojaIdentidad initial={settings.data.instance} onSaved={refrescarIdentidad} />,
    '/ajustes/servidor-de-correo': (
      <>
        <HojaServidorCorreo />
        <HojaMotor data={settings.data} onSaved={refrescarMotor} toast={toast} />
      </>
    ),
    '/ajustes/correo-web': (
      <>
        <HojaWebmailGeneral guardada={settings.data.instance.webmailUrl} onSaved={refrescarIdentidad} />
        <HojaWebmailAutomaticoGeneral />
        <HojaCorreoWebGeneral />
      </>
    ),
    '/ajustes/autoconfiguracion': <HojaAutoconfiguracion />,
    '/ajustes/traefik': <HojaTraefik />,
    '/ajustes/datos-de-trafico': <HojaTrafico />,
  };
  return (
    <>
      {cabecera}
      {/* Al dejar de estar oculta, cada pestaña entra con el fundido de las vistas. */}
      {vistas.map((ruta) => (
        <PestanaVisible.Provider key={ruta} value={ruta === abierta.to}>
          <div className={ruta === abierta.to ? 'vista-entrada flex flex-col gap-4' : 'hidden'}>{hojas[ruta]}</div>
        </PestanaVisible.Provider>
      ))}
    </>
  );
}

/** Aviso sobre papel (vigilar): algo que conviene resolver, sin ser un error. */
function Aviso({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-[rgb(var(--vigilar)/0.35)] bg-vigilar-fondo px-3 py-2 text-sm text-tinta">
      {children}
    </div>
  );
}

/* ------------------------------- Identidad -------------------------------- */

/** El ancho de los formularios de Ajustes: campos legibles, no toda la hoja. */
const FORMULARIO = 'flex max-w-2xl flex-col gap-4';

function HojaIdentidad({ initial, onSaved }: { initial: InstanceSettings; onSaved: () => void }) {
  const toast = useToast();
  // Sin URL guardada ni detectada (PUBLIC_URL), se propone la del navegador:
  // es por donde el administrador está entrando al panel ahora mismo.
  const propuesta = !initial.panelUrl && typeof window !== 'undefined' ? window.location.origin : '';
  const [form, setForm] = useState<InstanceSettings>({ ...initial, panelUrl: initial.panelUrl || propuesta });
  const [error, setError] = useState('');
  // Con cambios sin guardar, una relectura de los ajustes (al guardar el
  // motor, por ejemplo) no debe pisar lo que se está escribiendo.
  const [modificado, setModificado] = useState(false);
  useEffect(() => {
    if (modificado) return;
    setForm({ ...initial, panelUrl: initial.panelUrl || propuesta });
  }, [initial, propuesta, modificado]);

  const [confirmarNombre, setConfirmarNombre] = useState(false);
  const save = useMutation({
    mutationFn: () => {
      // La dirección general del webmail se guarda en su pestaña: aquí no se
      // envía, para no reponer la que hubiera al abrir esta.
      const { brandName, panelUrl, mailHostname, publicIp } = form;
      return api.put('/api/settings/instance', { brandName, panelUrl, mailHostname, publicIp });
    },
    onSuccess: () => {
      setError('');
      setModificado(false);
      setConfirmarNombre(false);
      toast('ok', 'Se han guardado los ajustes del servidor.');
      onSaved();
    },
    onError: (err) => {
      setConfirmarNombre(false);
      setError(err instanceof ApiError ? err.message : 'No se han podido guardar los ajustes.');
    },
  });

  // IP con la que el servidor sale ahora a Internet: si la guardada se ha
  // quedado atrás (mudanza, IP nueva del proveedor), se propone usarla. La
  // decide el servidor con la misma regla que el aviso del vigilante: solo si
  // el nombre del servidor de correo ya no apunta a la IP guardada, para no
  // insistir en cada visita a un servidor con varias IP o detrás de NAT.
  const ipPublica = useQuery({
    queryKey: ['ip-publica', initial.publicIp, initial.mailHostname],
    queryFn: () => api.get<EstadoIpPublica>('/api/settings/public-ip'),
    staleTime: 60 * 60_000,
    retry: false,
  });
  const estadoIp = ipPublica.data;
  const ipNueva = estadoIp?.detectada || '';
  const proponerIp = Boolean(
    estadoIp?.proponer && estadoIp.guardada === initial.publicIp.trim() && form.publicIp.trim() !== ipNueva,
  );

  const detectar = useMutation({
    mutationFn: () => api.get<{ ip: string }>('/api/setup/detect-ip'),
    onSuccess: (data) => {
      if (data.ip) {
        setModificado(true);
        setForm((f) => ({ ...f, publicIp: data.ip }));
        toast('ok', `IP pública detectada: ${data.ip}. Guarda los cambios para aplicarla.`);
      } else {
        toast('error', 'No se ha podido detectar la IP pública. Introdúcela manualmente.');
      }
    },
    onError: () => toast('error', 'No se ha podido detectar la IP pública. Introdúcela manualmente.'),
  });

  const normalizar = (h: string) => h.trim().toLowerCase().replace(/\.$/, '');
  const nombreCambia =
    Boolean(normalizar(initial.mailHostname)) &&
    Boolean(normalizar(form.mailHostname)) &&
    normalizar(form.mailHostname) !== normalizar(initial.mailHostname);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form.brandName.trim()) {
      setError('Indica el nombre del servicio.');
      return;
    }
    // Cambiar el nombre del servidor arrastra el MX de todos los dominios, el
    // PTR, el certificado y Traefik: se enseña antes de guardarlo.
    if (nombreCambia) {
      setConfirmarNombre(true);
      return;
    }
    save.mutate();
  }

  const set = (campo: keyof InstanceSettings) => (e: { target: { value: string } }) => {
    setError('');
    setModificado(true);
    setForm((f) => ({ ...f, [campo]: e.target.value }));
  };

  return (
    <Hoja title="Identidad del servidor">
      <form onSubmit={submit} noValidate className={FORMULARIO}>
        <Input
          label="Nombre del servicio"
          value={form.brandName}
          onChange={set('brandName')}
          help="Visible en el panel, los perfiles de configuración y los avisos."
        />
        <Input
          label="URL pública del panel"
          mono
          value={form.panelUrl}
          onChange={set('panelUrl')}
          placeholder="https://panel.tuempresa.com"
          help={
            propuesta && form.panelUrl === propuesta
              ? 'Propuesta según la dirección actual. Guarda los cambios para confirmarla.'
              : 'Base de los enlaces que reciben los titulares de los buzones.'
          }
        />
        <Input
          label="Nombre del servidor de correo"
          mono
          value={form.mailHostname}
          onChange={set('mailHostname')}
          placeholder="mail.tuempresa.com"
          help={
            nombreCambia
              ? 'Al guardar se muestran los cambios necesarios en el DNS, el certificado y el instalador.'
              : 'Visible en los datos de conexión y en los registros DNS.'
          }
        />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Input
              label="IP pública"
              mono
              value={form.publicIp}
              onChange={set('publicIp')}
              placeholder="203.0.113.10"
              inputMode="decimal"
            />
          </div>
          <Button
            type="button"
            variant="perfil"
            className="h-10"
            busy={detectar.isPending}
            onClick={() => detectar.mutate()}
          >
            Detectar
          </Button>
        </div>
        {proponerIp && (
          <Aviso>
            <p>
              El servidor se conecta ahora a Internet con la IP <span className="valor">{ipNueva}</span>
              {estadoIp?.mailHostname && estadoIp.registroA && estadoIp.registroA.length > 0 ? (
                <>
                  {' '}y <span className="valor">{estadoIp.mailHostname}</span> apunta a{' '}
                  <span className="valor">{estadoIp.registroA.join(', ')}</span>
                </>
              ) : null}
              , pero aquí figura <span className="valor">{initial.publicIp}</span>. Si la IP ha cambiado,
              actualízala.{estadoIp?.mailHostname ? '' : ' Si usa varias IP de forma intencionada, no es necesario cambiar nada.'}
            </p>
            <Button
              type="button"
              variant="perfil"
              className="mt-2"
              onClick={() => {
                setError('');
                setModificado(true);
                setForm((f) => ({ ...f, publicIp: ipNueva }));
                toast('ok', `IP ${ipNueva} propuesta. Guarda los cambios para aplicarla.`);
              }}
            >
              Usar esta IP
            </Button>
          </Aviso>
        )}
        {error && <AvisoError>{error}</AvisoError>}
        <Button type="submit" variant="principal" busy={save.isPending} className="self-start">
          Guardar cambios
        </Button>
      </form>
      <DialogoCambioNombre
        open={confirmarNombre}
        nombre={normalizar(form.mailHostname)}
        accion="guardar"
        confirmando={save.isPending}
        onConfirmar={() => save.mutate()}
        onClose={() => setConfirmarNombre(false)}
      />
    </Hoja>
  );
}

/* --------------------------- Webmail general ------------------------------- */

/** La dirección del webmail de quien no tiene uno propio en servicio. */
function HojaWebmailGeneral({ guardada, onSaved }: { guardada: string; onSaved: () => void }) {
  const toast = useToast();
  const [url, setUrl] = useState(guardada);
  const [error, setError] = useState('');
  // La pestaña no se cierra al salir de ella: el campo sigue a lo que se guarde después.
  useEffect(() => setUrl(guardada), [guardada]);
  const guardar = useMutation({
    mutationFn: () => api.put('/api/settings/instance', { webmailUrl: url.trim() }),
    onSuccess: () => {
      toast('ok', 'Se ha guardado la dirección general del webmail.');
      onSaved();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'No se ha podido guardar la dirección.'),
  });

  return (
    <Hoja title="Webmail general">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setError('');
          guardar.mutate();
        }}
        className={FORMULARIO}
      >
        <Input
          label="Dirección"
          type="url"
          mono
          value={url}
          onChange={(e) => {
            setError('');
            setUrl(e.target.value);
          }}
          placeholder="https://webmail.tuempresa.com"
          help="Para los clientes sin webmail propio. Si se deja vacía, no ven enlaces al webmail."
          error={error || undefined}
        />
        <Button
          type="submit"
          variant="perfil"
          busy={guardar.isPending}
          disabled={url.trim() === guardada}
          className="self-start"
        >
          Guardar
        </Button>
      </form>
    </Hoja>
  );
}

/* --------------------------------- Motor ---------------------------------- */

function HojaMotor({
  data,
  onSaved,
  toast,
}: {
  data: SettingsResponse;
  onSaved: () => void;
  toast: (tone: 'ok' | 'error', text: string) => void;
}) {
  const engine = data.engine;
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Yo>('/api/auth/me') });
  // Con la cuenta Nubimio el servidor rechaza el cambio (local_session_required).
  const local = esSesionLocal(me.data);
  const [kind, setKind] = useState<'stalwart' | 'demo'>(engine?.kind ?? 'stalwart');
  const [url, setUrl] = useState(engine?.url ?? 'http://mailway-mail:8080');
  const [adminUser, setAdminUser] = useState(engine?.adminUser ?? 'admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [smtpHost, setSmtpHost] = useState(engine?.smtpHost ?? 'mailway-mail');
  const [smtpPort, setSmtpPort] = useState(String(engine?.smtpPort ?? 587));
  const [testResult, setTestResult] = useState<null | { ok: boolean; api?: EngineApi; serie?: EngineSerie; detail?: string }>(null);
  const [intentado, setIntentado] = useState(false);

  // Cambiar el destino (URL, usuario o servidor SMTP) sin volver a escribir
  // la contraseña reenviaría la guardada a otro servidor: el servidor lo
  // rechaza (engine_password_required) y aquí se avisa antes de enviar.
  const destinoCambia =
    kind === 'stalwart' &&
    engine?.kind === 'stalwart' &&
    (url.trim().replace(/\/+$/, '').toLowerCase() !== engine.url.trim().replace(/\/+$/, '').toLowerCase() ||
      adminUser !== engine.adminUser ||
      smtpHost.trim().toLowerCase() !== engine.smtpHost.trim().toLowerCase());
  const faltaContrasena = kind === 'stalwart' && !adminPassword && (destinoCambia || !engine?.hasPassword);
  const errorContrasena =
    intentado && faltaContrasena
      ? destinoCambia
        ? 'Indica la contraseña: es obligatoria al cambiar la URL, el usuario o el servidor SMTP.'
        : 'Indica la contraseña del administrador del motor.'
      : undefined;

  const payload = () => ({
    kind,
    url: kind === 'stalwart' ? url : '',
    adminUser,
    adminPassword,
    smtpHost: kind === 'stalwart' ? smtpHost : '',
    smtpPort: Number(smtpPort) || 587,
    smtpSecure: Number(smtpPort) === 465,
  });

  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; api?: EngineApi; serie?: EngineSerie; detail?: string }>('/api/settings/engine/test', payload()),
    onSuccess: (result) => setTestResult(result),
    onError: (err) =>
      setTestResult({
        ok: false,
        detail: err instanceof ApiError ? err.message : 'No se ha podido conectar con el servidor.',
      }),
  });

  const save = useMutation({
    mutationFn: () => api.put('/api/settings/engine', payload()),
    onSuccess: () => {
      toast('ok', 'Conexión con el motor guardada y verificada.');
      setAdminPassword('');
      onSaved();
    },
    onError: (err) =>
      toast('error', err instanceof ApiError ? err.message : 'No se ha podido guardar la conexión con el motor.'),
  });

  return (
    <Hoja
      title="Conexión con el motor"
      actions={
        data.demoMode ? (
          <MarcaFondo veredicto="vigilar">Demostración (MAILWAY_DEMO)</MarcaFondo>
        ) : engine ? (
          <MarcaFondo veredicto={engine.kind === 'demo' ? 'sin-dato' : 'normal'}>
            {engine.kind === 'demo' ? 'Demostración' : 'Stalwart conectado'}
          </MarcaFondo>
        ) : (
          <MarcaFondo veredicto="vigilar">Falta configurar</MarcaFondo>
        )
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setIntentado(true);
          if (kind === 'stalwart' && (!url.trim() || !adminUser.trim() || !smtpHost.trim())) {
            toast('error', 'Indica la URL de la API de gestión, el usuario administrador y el host SMTP.');
            return;
          }
          if (faltaContrasena) return;
          save.mutate();
        }}
      >
        <fieldset disabled={!local} className={FORMULARIO}>
          <Select
            label="Tipo"
            value={kind}
            onChange={(e) => setKind(e.target.value as 'stalwart' | 'demo')}
            disabled={data.demoMode}
          >
            <option value="stalwart">Stalwart (producción)</option>
            <option value="demo">Demostración (sin motor real)</option>
          </Select>
          {kind === 'stalwart' && (
            <>
              <Input
                label="URL de la API de gestión"
                mono
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="http://mailway-mail:8080"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label="Usuario administrador"
                  value={adminUser}
                  onChange={(e) => setAdminUser(e.target.value)}
                />
                <Input
                  label="Contraseña"
                  type="password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder={engine?.hasPassword && !destinoCambia ? '(sin cambios)' : ''}
                  error={errorContrasena}
                  help={
                    engine?.hasPassword
                      ? destinoCambia
                        ? 'Obligatoria al cambiar la URL, el usuario o el servidor SMTP.'
                        : 'Déjala vacía para conservar la actual.'
                      : undefined
                  }
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label="Host SMTP (envíos por API)"
                  mono
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                />
                <Input
                  label="Puerto SMTP"
                  inputMode="numeric"
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  help="587 STARTTLS · 465 SSL"
                />
              </div>
            </>
          )}
          {testResult && (
            <p
              role="status"
              className={`revelar rounded-lg border px-3 py-2 text-sm ${
                testResult.ok
                  ? 'border-[rgb(var(--normal)/0.35)] bg-normal-fondo text-normal'
                  : 'border-[rgb(var(--fuera)/0.35)] bg-fuera-fondo text-fuera'
              }`}
            >
              {testResult.ok
                ? `La conexión con el motor es correcta${testResult.api ? `: ${nombreMotor(testResult.api, testResult.serie)}` : ''}.`
                : `No se ha podido conectar con el motor${testResult.detail ? `: ${testResult.detail}` : '.'}`}
            </p>
          )}
          {local ? (
            <div className="flex flex-wrap gap-2">
              {kind === 'stalwart' && (
                <Button type="button" variant="perfil" busy={test.isPending} onClick={() => test.mutate()}>
                  Probar conexión
                </Button>
              )}
              <Button type="submit" variant="perfil" busy={save.isPending} disabled={data.demoMode}>
                Guardar conexión
              </Button>
            </div>
          ) : (
            <p className="text-sm text-tinta-3">
              Para cambiarla, ejecuta <span className="codigo text-tinta">mailway acceso</span> con tu correo en el
              servidor y abre el enlace que muestra.
            </p>
          )}
        </fieldset>
      </form>
    </Hoja>
  );
}

/* -------------------------- Autoconfiguración ----------------------------- */

const COLUMNAS: UsoHost[] = ['autoconfig', 'autodiscover', 'mta-sts'];
const MAX_FILAS = 60;
const ORDEN: Record<string, number> = { pending: 0, unknown: 1, ok: 2 };

function CeldaHost({ uso, host }: { uso: UsoHost; host: EstadoHostAutoconfig | undefined }) {
  return (
    <span className="shrink-0 sm:basis-32">
      <span className="rotulo mr-1.5 sm:hidden">{usoHost[uso]}</span>
      {host ? (
        <span title={host.detail}>
          <Marca veredicto={veredictoHost[host.state]}>{etiquetaHost[host.state]}</Marca>
        </span>
      ) : (
        <span className="valor text-sm text-tinta-3">—</span>
      )}
    </span>
  );
}

/**
 * Hosts que los programas de correo consultan para configurarse solos. Traefik
 * solo los enruta cuando su DNS ya apunta aquí; esta hoja muestra cuáles lo
 * hacen y qué registros faltan en el dominio de la instancia.
 */
function HojaAutoconfiguracion() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const status = useQuery({
    queryKey: ['autoconfig-status'],
    queryFn: () => api.get<EstadoAutoconfig>('/api/autoconfig/status'),
  });

  const comprobar = useMutation({
    mutationFn: () =>
      api.post<{ summary: ResumenComprobacion; status: EstadoAutoconfig }>('/api/autoconfig/refresh'),
    onSuccess: (data) => {
      queryClient.setQueryData(['autoconfig-status'], data.status);
      void queryClient.invalidateQueries({ queryKey: ['whitelabel-setup'] });
      const { ok, pending, unknown } = data.summary;
      toast(
        'ok',
        `Comprobación terminada: ${plural(ok, 'nombre apunta', 'nombres apuntan')} a este servidor, ${pending} sin DNS y ${unknown} sin comprobar.`,
      );
    },
    onError: (err) =>
      toast('error', err instanceof ApiError ? err.message : 'No se ha podido comprobar el DNS.'),
  });

  const titulo = 'Autoconfiguración de dispositivos';
  if (status.isPending) {
    return (
      <Hoja title={titulo}>
        <Cargando label="Consultando el estado de los nombres…" />
      </Hoja>
    );
  }
  if (status.isError || !status.data) {
    return (
      <Hoja title={titulo}>
        <AvisoError onRetry={() => void status.refetch()} retrying={status.isFetching}>
          No se ha podido cargar el estado de la autoconfiguración. Si el problema continúa, revisa el registro
          del servidor.
        </AvisoError>
      </Hoja>
    );
  }

  const data = status.data;
  const instancia = data.instance.hosts;
  const dominios = [...data.domains].sort(
    (a, b) =>
      ORDEN[peorEstado(a.hosts.map((h) => h.state))]! - ORDEN[peorEstado(b.hosts.map((h) => h.state))]! ||
      a.domain.localeCompare(b.domain),
  );
  const visibles = dominios.slice(0, MAX_FILAS);
  const instanciaPendiente = instancia.some((h) => h.state !== 'ok');

  return (
    <Hoja
      title={titulo}
      meta={data.checkedAt ? `Comprobado ${formatDate(data.checkedAt)}` : 'Sin comprobar'}
      actions={
        <Button variant="perfil" busy={comprobar.isPending} onClick={() => comprobar.mutate()}>
          Comprobar ahora
        </Button>
      }
      flush
    >
      <div className="flex flex-col gap-3 p-4">
        <p className="max-w-[75ch] text-sm text-tinta-2">
          Con estos nombres en el DNS, los programas de correo se configuran al escribir la dirección.
        </p>

        {!data.routingAvailable && (
          <Aviso>
            Traefik no puede publicar estos nombres: no se ha detectado el contenedor del panel. Despliega el
            panel con Skyway o define <span className="codigo text-sm">MAILWAY_PANEL_BACKEND_URL</span>, por
            ejemplo <span className="codigo text-sm">http://mailway-panel:4100</span>.
          </Aviso>
        )}

        {data.records.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="rotulo">Registros DNS de la instancia</p>
            <div className="grid gap-2 md:grid-cols-2">
              {data.records.map((r) => (
                <Muestra key={r.name} rotulo={`${r.type} · ${usoHost[r.purpose]}`} copiar={r.value}>
                  <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-base">
                    <dt className="rotulo self-baseline">Nombre</dt>
                    <dd className="valor min-w-0 break-all text-tinta">{r.name}</dd>
                    <dt className="rotulo self-baseline">Valor</dt>
                    <dd className="codigo min-w-0 break-all text-tinta">{r.value}</dd>
                  </dl>
                </Muestra>
              ))}
            </div>
          </div>
        ) : (
          <Aviso>
            Indica el nombre del servidor de correo en{' '}
            <Link to="/ajustes" className="text-marca underline underline-offset-2 hover:text-tinta">
              General
            </Link>{' '}
            para obtener sus registros DNS.
          </Aviso>
        )}
      </div>

      {/* Cabecera de columnas: en móvil cada celda lleva su propio rótulo. */}
      <div className="regla-cabecera hidden items-baseline gap-x-4 border-t border-regla bg-hoja-2 px-4 py-1.5 sm:flex">
        <span className="rotulo min-w-0 flex-1">Dominio</span>
        {COLUMNAS.map((c) => (
          <span key={c} className="rotulo shrink-0 basis-32">
            {usoHost[c]}
          </span>
        ))}
      </div>
      <ul>
        {data.instance.base && (
          <li
            className={`regla-fila flex flex-wrap items-baseline gap-x-4 gap-y-1.5 px-4 py-2.5 ${
              instanciaPendiente ? 'fila-vigilar' : ''
            }`}
          >
            <span className="min-w-0 basis-full sm:basis-0 sm:grow">
              <span className="valor text-base text-tinta [overflow-wrap:anywhere]">{data.instance.base}</span>
              <span className="rotulo ml-2">Instancia</span>
            </span>
            {COLUMNAS.map((c) => (
              <CeldaHost key={c} uso={c} host={instancia.find((h) => h.purpose === c)} />
            ))}
            {instanciaPendiente && (
              // basis-full fuerza la línea propia; el ancho de lectura va dentro.
              <div className="basis-full">
                <p className="max-w-[75ch] text-sm text-tinta-2">
                  {instancia
                    .filter((h) => h.state !== 'ok')
                    .map((h) => `${h.host}: ${h.detail}`)
                    .join(' ')}{' '}
                  Crea los registros de arriba y pulsa «Comprobar ahora».
                </p>
              </div>
            )}
          </li>
        )}
        {visibles.map((d) => (
          <li
            key={d.domainId}
            className="regla-fila flex flex-wrap items-baseline gap-x-4 gap-y-1.5 px-4 py-2.5 last:border-b-0"
          >
            <span className="min-w-0 basis-full sm:basis-0 sm:grow">
              <span className="valor text-base text-tinta [overflow-wrap:anywhere]">{d.domain}</span>
              {d.clientName && <span className="ml-2 text-sm text-tinta-3 [overflow-wrap:anywhere]">{d.clientName}</span>}
            </span>
            {COLUMNAS.map((c) => (
              <CeldaHost key={c} uso={c} host={d.hosts.find((h) => h.purpose === c)} />
            ))}
          </li>
        ))}
      </ul>
      {dominios.length > MAX_FILAS && (
        <p className="border-t border-regla px-4 py-2 text-sm text-tinta-3">
          Se muestran {MAX_FILAS} de {dominios.length} dominios, primero los que tienen nombres sin DNS.
        </p>
      )}
      <p className="border-t border-regla px-4 py-3 text-sm text-tinta-3">
        Los nombres de cada dominio son opcionales: sin ellos se usan los de la instancia. La comprobación se
        repite cada hora.
      </p>
    </Hoja>
  );
}

/* --------------------------------- Traefik --------------------------------- */

/**
 * Conexión de Traefik con Mailway. Con Skyway 0.34 o posterior no hay nada que
 * instalar; para versiones anteriores o un Traefik propio se entrega el bloque
 * exacto, generado en el servidor con los valores reales de esta instancia.
 */
function HojaTraefik() {
  const aLaVista = useContext(PestanaVisible);
  const setup = useQuery({
    queryKey: ['whitelabel-setup'],
    queryFn: () => api.get<ConfiguracionTraefik>('/api/whitelabel/setup'),
    // Traefik consulta cada 15 s: así «Última consulta» se mantiene al día.
    refetchInterval: aLaVista && 15_000,
  });
  const titulo = 'Rutas de Traefik';
  if (setup.isPending) {
    return (
      <Hoja title={titulo}>
        <Cargando label="Cargando la configuración de Traefik…" />
      </Hoja>
    );
  }
  if (setup.isError || !setup.data) {
    return (
      <Hoja title={titulo}>
        <AvisoError onRetry={() => void setup.refetch()} retrying={setup.isFetching}>
          No se ha podido cargar la configuración de Traefik. Si el problema continúa, revisa el registro del
          servidor.
        </AvisoError>
      </Hoja>
    );
  }

  const s = setup.data;
  // Más de 90 s sin consultas (seis sondeos perdidos) indica que el proxy ya no
  // llega a Mailway, directamente o a través de Skyway.
  const consultaReciente = s.lastPollAt !== null && Date.now() - s.lastPollAt < 90_000;
  const publicados = s.publishedDomains + s.autoconfig.routedHosts;
  const parametros: { rotulo: string; valor: string }[] = [
    { rotulo: 'URL que consulta Traefik', valor: s.providerEndpoint },
    { rotulo: 'Emisor de certificados', valor: s.certResolver },
    { rotulo: 'Destino del webmail', valor: s.webmailBackend },
    { rotulo: 'Destino del panel', valor: s.panelBackend || 'Sin detectar' },
    { rotulo: 'URL pública del panel', valor: s.panelUrl || 'Sin configurar' },
  ];

  return (
    <>
      <Hoja title={titulo} meta={plural(publicados, 'nombre publicado', 'nombres publicados')}>
        <div className="flex flex-col gap-3">
          <div role="status" className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <Marca veredicto={consultaReciente ? 'normal' : s.lastPollAt ? 'vigilar' : 'sin-dato'}>
              {consultaReciente
                ? 'Traefik consulta las rutas'
                : s.lastPollAt
                  ? 'Sin consultas recientes'
                  : 'Sin consultas de Traefik'}
            </Marca>
            {s.lastPollAt && (
              <span className="text-sm text-tinta-2">
                Última consulta: {formatDate(s.lastPollAt)}.
                {consultaReciente ? '' : ' Revisa la conexión antes de añadir dominios.'}
              </span>
            )}
          </div>
          {!consultaReciente && <p className="max-w-[75ch] text-sm text-tinta-2">{s.skywayBridge.note}</p>}
          {!s.panelBackend && (
            <Aviso>
              No se ha detectado el contenedor del panel: no se publican los dominios de tipo panel ni los nombres de
              autoconfiguración. Despliega el panel con Skyway o define{' '}
              <span className="codigo text-sm">MAILWAY_PANEL_BACKEND_URL</span>.
            </Aviso>
          )}
        </div>
      </Hoja>

      {/* Con Skyway no se necesita: queda plegada para un Traefik propio. */}
      <HojaPlegable title="Configuración manual" meta="Traefik propio o Skyway anterior a la 0.34">
        <div className="flex flex-col gap-4">
          <p className="max-w-[75ch] text-sm text-tinta-2">
            Crea este fichero junto al <span className="valor">docker-compose.yml</span> de Skyway y ejecuta{' '}
            <span className="valor">docker compose up -d</span>. Conserva los parámetros de tu versión de Skyway,
            porque Compose sustituye la lista completa de comandos. No lo instales con Skyway 0.34 o posterior:
            sustituiría su conexión con Mailway.
          </p>
          <Muestra rotulo="docker-compose.override.yml" copiar={s.overrideSnippet}>
            <pre className="valor whitespace-pre-wrap break-all text-sm leading-relaxed text-tinta">
              {s.overrideSnippet}
            </pre>
          </Muestra>
          {/* Un secreto: aparte, enmascarado, con «Mostrar» y «Copiar». */}
          <TokenTraefik token={s.token} desdeEntorno={s.tokenFromEnv} />
          <dl>
            {parametros.map((p) => (
              <div
                key={p.rotulo}
                className="regla-fila flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 last:border-b-0"
              >
                <dt className="min-w-0 basis-full text-base text-tinta sm:basis-40 sm:flex-1">{p.rotulo}</dt>
                <dd className="valor min-w-0 text-sm text-tinta-2 sm:text-right [overflow-wrap:anywhere]">{p.valor}</dd>
              </div>
            ))}
          </dl>
        </div>
      </HojaPlegable>
    </>
  );
}

/**
 * Token con el que Traefik se identifica ante Mailway. Es un secreto: se
 * muestra enmascarado y solo se revela a petición (la pantalla de ajustes se
 * comparte o se proyecta), y se copia sin necesidad de revelarlo.
 */
function TokenTraefik({ token, desdeEntorno }: { token: string; desdeEntorno?: boolean }) {
  const [visible, setVisible] = useState(false);
  const enmascarado = token ? `••••••••${token.slice(-3)}` : '—';
  return (
    <Muestra rotulo="Token (X-Mailway-Token)" copiar={token}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <code className="valor min-w-0 flex-1 break-all text-sm text-tinta">{visible ? token : enmascarado}</code>
        <Button
          variant="plano"
          className="!h-6 px-1.5 text-sm"
          aria-pressed={visible}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? 'Ocultar' : 'Mostrar'}
        </Button>
      </div>
      <p className="mt-1 text-sm text-tinta-3">
        El token protege la lista de nombres publicados: no lo compartas.
        {desdeEntorno && ' Lo fija la variable MAILWAY_TRAEFIK_TOKEN.'}
      </p>
    </Muestra>
  );
}
