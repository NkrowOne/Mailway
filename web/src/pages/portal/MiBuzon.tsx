import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  ApiError,
  esCredencialIncorrecta,
  TEXTO_CREDENCIALES_INCORRECTAS,
  type BloqueVariables,
} from '../../lib/api';
import { formatDate, plural } from '../../lib/format';
import {
  esUsadoPorApp,
  formatoBytes,
  mensajeError,
  TEXTO_INVALIDADA,
  TEXTO_USADO_POR_APP,
  type ContrasenaAplicacion,
  type PortalMe,
  type RespuestaActualizarUsuario,
} from '../../lib/portal';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Field';
import { Cargando, Dialogo, Escala, Hoja, HojaPlegable, Marca, MarcaFondo, Muestra } from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { ConfigurarDispositivos, EnlaceCorreoWeb } from './dispositivos/ConfigurarDispositivos';
import { ConfiguracionManual } from './dispositivos/ConfiguracionManual';
import { NotaMarcas } from './dispositivos/Marcas';
import { AvisoAtencion, AvisoError, AvisoHecho, BotonCopiarTactil, MarcoPortal, Nota, PaginaEstado, TACTIL } from './comun';
import { DialogoEliminarRevocadas, PieRevocadas } from '../../components/Revocadas';
import { VariablesIntegracion } from '../../components/VariablesIntegracion';
import { AvatarBuzon } from '../../components/FotoBuzon';
import { HojaPerfil } from './Perfil';
import { HojaTraslado } from './TrasladoCorreo';
import { HojaDescarga } from './DescargaCorreo';
import { AnclaLlavesAcceso, EntrarConLlave, HojaLlavesAcceso } from '../../components/LlavesAcceso';
import { AvisoLlaveAcceso } from '../../components/AvisoLlaveAcceso';
import { claveLlaves, entrarConLlave, leerOrigen, type ListaLlaves } from '../../lib/llaves';
import { Casilla } from '../../components/gestion/comun';
import { MarcoAccesoPortal } from './MarcoAcceso';
import { CampoContrasena } from '../bienvenida/CampoContrasena';

/**
 * «Mi buzón»: el titular entra con su dirección y la contraseña del buzón
 * para configurar dispositivos, cambiar la contraseña y gestionar sus
 * contraseñas de aplicación, sin depender de quien administra el correo.
 */
export default function MiBuzon() {
  const me = useQuery({
    queryKey: ['portal-me'],
    queryFn: () => api.get<PortalMe>('/api/portal/me'),
    retry: false,
  });

  useEffect(() => {
    document.title = 'Mi buzón';
  }, []);

  if (me.isPending) {
    return (
      <PaginaEstado>
        <Cargando label="Cargando tu buzón…" />
      </PaginaEstado>
    );
  }

  if (me.isError) {
    const err = me.error;
    // Sin sesión (o caducada): se pide entrar. Suspendido: se explica.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return <AccesoPortal aviso={err.status === 403 ? err.message : undefined} />;
    }
    return (
      <PaginaEstado>
        <div className="flex flex-col gap-3 px-5 py-6">
          <h1 className="text-xl font-semibold text-tinta">
            No se ha podido cargar la página
          </h1>
          <AvisoError>{mensajeError(err, 'Comprueba la conexión a Internet y vuelve a intentarlo.')}</AvisoError>
          <Button variant="principal" className={TACTIL} busy={me.isFetching} onClick={() => void me.refetch()}>
            Volver a intentarlo
          </Button>
        </div>
      </PaginaEstado>
    );
  }

  return <InicioBuzon me={me.data} />;
}

/* --------------------------------- Acceso ---------------------------------- */

function AccesoPortal({ aviso }: { aviso?: string }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verContrasena, setVerContrasena] = useState(false);
  const [error, setError] = useState(aviso ?? '');
  const [busy, setBusy] = useState(false);
  async function entrar(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Introduce tu dirección de correo y la contraseña del buzón.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.post('/api/portal/login', { email, password });
      setPassword('');
      await queryClient.invalidateQueries({ queryKey: ['portal-me'] });
    } catch (err) {
      setError(
        esCredencialIncorrecta(err)
          ? TEXTO_CREDENCIALES_INCORRECTAS
          : mensajeError(err, 'No se ha podido acceder. Comprueba la conexión y vuelve a intentarlo.'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function entrarConLlaveDeAcceso() {
    await entrarConLlave<{ ok: true; email: string }>('/api/portal');
    setPassword('');
    await queryClient.invalidateQueries({ queryKey: ['portal-me'] });
  }

  return (
    <MarcoAccesoPortal
      pie={
        <>
          <p>Si no recuerdas tu contraseña, solicita a quien administra tu correo que la restablezca.</p>
          {/* Una cuenta del panel (administración o cliente) no entra aquí. */}
          <p>
            ¿Gestiona el correo de tu empresa o el servicio?{' '}
            <a href="/login" className="font-medium text-marca underline underline-offset-2 hover:text-tinta">
              Accede al panel de gestión
            </a>
            .
          </p>
        </>
      }
    >
      <form onSubmit={entrar} noValidate className="flex flex-col gap-4 px-5 pb-7 pt-4 sm:px-8">
        <div className="text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-marca-claro px-2.5 py-1 text-sm font-semibold text-marca">
            <Inbox className="h-4 w-4" aria-hidden />
            Tu correo
          </span>
          <h1 className="mt-3 text-2xl font-semibold text-tinta">Mi buzón</h1>
          <p className="mt-1 text-base text-tinta-2">
            Accede con tu dirección de correo y la contraseña del buzón para configurar tus dispositivos o cambiar la
            contraseña.
          </p>
        </div>
        <Input
          label="Dirección de correo"
          type="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => {
            setError('');
            setEmail(e.target.value);
          }}
          placeholder="nombre@empresa.com"
          className={TACTIL}
        />
        <CampoContrasena
          label="Contraseña del buzón"
          autoComplete="current-password"
          value={password}
          visible={verContrasena}
          onAlternar={() => setVerContrasena((v) => !v)}
          onChange={(e) => {
            setError('');
            setPassword(e.target.value);
          }}
        />
        {error && <AvisoError>{error}</AvisoError>}
        <Button type="submit" variant="principal" busy={busy} className={`w-full ${TACTIL}`}>
          Acceder
        </Button>
        <EntrarConLlave onEntrar={entrarConLlaveDeAcceso} onEmpezar={() => setError('')} />
      </form>
    </MarcoAccesoPortal>
  );
}

/* --------------------------------- Inicio ---------------------------------- */

function InicioBuzon({ me }: { me: PortalMe }) {
  const queryClient = useQueryClient();
  const [saliendo, setSaliendo] = useState(false);
  // Usuario recién actualizado: la tarjeta del cambio de dirección sigue a la
  // vista aunque `me` ya no esté pendiente.
  const [actualizado, setActualizado] = useState<string | null>(null);
  // Tras un cambio de dominio, los dispositivos entran con el usuario anterior
  // hasta actualizarlo: las guías dan ese usuario, que es el que funciona.
  const usuario = me.connection.username || me.login || me.email;

  async function salir() {
    setSaliendo(true);
    try {
      await api.post('/api/portal/logout');
    } catch {
      // Aunque falle, se descarta la sesión en esta pestaña.
    }
    queryClient.removeQueries({ queryKey: ['portal-app-passwords'] });
    queryClient.removeQueries({ queryKey: ['llaves'] });
    queryClient.removeQueries({ queryKey: ['portal-traslado'] });
    queryClient.removeQueries({ queryKey: ['portal-descarga'] });
    await queryClient.resetQueries({ queryKey: ['portal-me'] });
    setSaliendo(false);
  }

  return (
    <MarcoPortal
      oscuro
      ancho="amplio"
      titulo="Mi buzón"
      meta={
        <div className="flex items-center gap-3">
          <AvatarBuzon src={me.photoUrl} nombre={me.displayName} />
          <div className="min-w-0">
            <p className="font-medium text-white [overflow-wrap:anywhere]">
              {/* Si no cabe en una línea, se parte después de la «@». */}
              {me.email.split('@')[0]}@<wbr />
              {me.email.split('@')[1]}
            </p>
            {me.displayName && <p className="break-words">{me.displayName}</p>}
          </div>
        </div>
      }
      acciones={
        <Button variant="plano" onClick={() => void salir()} disabled={saliendo} className={`shrink-0 !text-white/80 hover:!bg-white/10 hover:!text-white ${TACTIL}`}>
          Cerrar sesión
        </Button>
      }
      aviso={<AvisoLlaveAcceso base="/api/portal" area="mi-buzon" cuenta={me.email.toLowerCase()} className="pt-6 sm:pt-8" />}
    >
      {me.invalidatedAppPasswords > 0 && <AvisoContrasenasInvalidadas cuantas={me.invalidatedAppPasswords} />}
      {(me.loginPending || actualizado) && (
        <HojaNuevaDireccion me={me} usuario={usuario} actualizado={actualizado} onActualizado={setActualizado} />
      )}

      {/* Lo que trae a casi todos: configurar un dispositivo. Lo demás, después. */}
      <Dispositivos me={me} usuario={usuario} />

      {me.webmailUrl && (
        <Hoja title="Tu correo en el navegador">
          <EnlaceCorreoWeb url={me.webmailUrl} secundario />
        </Hoja>
      )}

      <HojaPerfil
        displayName={me.displayName}
        fotoUrl={me.photoUrl}
        urlPerfil="/api/portal/profile"
        urlFoto="/api/portal/photo"
        explicacion={
          <p>
            Así te verán quienes reciban tus correos. En los dispositivos que ya tengas configurados, el nombre se
            cambia en los ajustes de la cuenta de cada uno.
          </p>
        }
        onCambio={() => queryClient.invalidateQueries({ queryKey: ['portal-me'] })}
      />

      <HojaEspacio me={me} />

      {me.traslado === true && <HojaTraslado />}

      {/* Destino del aviso de contraseñas que han dejado de funcionar. */}
      <div id="contrasenas-aplicacion" className="scroll-mt-4">
        <HojaContrasenasAplicacion />
      </div>
      {/* Destino del aviso de arriba y del webmail («Llaves de acceso» en sus ajustes). */}
      <AnclaLlavesAcceso>
        <HojaLlavesAcceso
          base="/api/portal"
          tactil
          plegable
          nota={(lista) => <NotaLlavesCorreoWeb lista={lista} />}
          notaEliminar="También se cierran las sesiones de tu correo en el navegador abiertas con ella."
        />
      </AnclaLlavesAcceso>
      <HojaCambioContrasena correoWebNuevo={me.newWebmail === true} />
      <HojaDescarga />
      <NotaMarcas servicio={me.brandName || 'El servicio de correo'} />
    </MarcoPortal>
  );
}

/**
 * Aviso arriba del todo: con la actualización del servidor de correo, las
 * contraseñas de aplicación anteriores dejaron de funcionar y los
 * dispositivos que las usaban no se conectan hasta que tengan una nueva.
 */
function AvisoContrasenasInvalidadas({ cuantas }: { cuantas: number }) {
  return (
    <AvisoAtencion
      titulo={
        cuantas === 1
          ? 'Una contraseña de aplicación ha dejado de funcionar'
          : `${cuantas} contraseñas de aplicación han dejado de funcionar`
      }
    >
      <p>
        El servidor de correo se ha actualizado y las contraseñas de aplicación creadas antes ya no sirven. Los
        dispositivos y programas que las usaban no pueden recibir ni enviar correo hasta que tengan una nueva. Tu
        contraseña principal no ha cambiado.
      </p>
      <p className="mt-2">
        <a href="#contrasenas-aplicacion" className="font-semibold text-marca underline underline-offset-2">
          Crea una contraseña nueva para cada dispositivo
        </a>{' '}
        y escríbala en él en lugar de la anterior.
      </p>
    </AvisoAtencion>
  );
}

/**
 * Las llaves quedan ligadas a la dirección desde la que se añaden, y el
 * webmail solo ofrece entrar con las de un «Mi buzón» concreto: si no es
 * este, se avisa de que las de aquí no le sirven y se enlaza al bueno.
 */
function NotaLlavesCorreoWeb({ lista }: { lista: ListaLlaves }) {
  const correoWeb = leerOrigen(lista.portalCorreoWeb);
  if (!correoWeb) return null;
  if (correoWeb.host === lista.hostActual.toLowerCase()) {
    return (
      <Nota>
        Con estas llaves también puedes acceder a tu correo en el navegador: pulsa «Usar llave de acceso» en tu
        pantalla de acceso.
      </Nota>
    );
  }
  return (
    <Nota>
      Las llaves que añadas aquí no sirven para acceder a tu correo en el navegador. Para eso, añádelas desde{' '}
      <a
        href={`${correoWeb.origen}/mi-buzon`}
        className="font-medium text-marca underline underline-offset-2 [overflow-wrap:anywhere] hover:text-tinta"
      >
        {correoWeb.host}/mi-buzon
      </a>
      .
    </Nota>
  );
}

const NOTA_CONTRASENA =
  'La contraseña de tu buzón o, preferiblemente, una contraseña de aplicación creada para ese dispositivo (más abajo, en «Contraseñas de aplicación»).';

/** Las mismas guías que el enlace de configuración, con la sesión de «Mi buzón». */
function Dispositivos({ me, usuario }: { me: PortalMe; usuario: string }) {
  return (
    <section aria-label="Configurar un dispositivo" className="flex flex-col gap-4">
      <ConfigurarDispositivos
        email={me.email}
        usuario={usuario}
        conexion={me.connection}
        appleProfileUrl={me.appleProfileUrl}
        perfilIncluyeContrasena={false}
        thunderbirdAndroidQr={me.thunderbirdAndroidQr}
        urlPagina={`${window.location.origin}/mi-buzon`}
        requiereAcceso
        notaContrasena={NOTA_CONTRASENA}
      />
      <ConfiguracionManual
        email={me.email}
        usuario={usuario}
        conexion={me.connection}
        contrasena={NOTA_CONTRASENA}
      />
    </section>
  );
}

/* --------------------------- Cambio de dirección --------------------------- */

/**
 * Tras un cambio de dominio: el buzón ya recibe en las dos direcciones y sus
 * dispositivos siguen entrando con el usuario anterior. Un toque cambia el
 * usuario a la dirección nueva; la contraseña no cambia. Después, las guías
 * de siempre con el usuario nuevo resaltado.
 */
function HojaNuevaDireccion({
  me,
  usuario,
  actualizado,
  onActualizado,
}: {
  me: PortalMe;
  usuario: string;
  actualizado: string | null;
  onActualizado: (login: string) => void;
}) {
  const queryClient = useQueryClient();
  const [preguntando, setPreguntando] = useState(false);
  // El usuario anterior, tal como estaba al abrir la confirmación.
  const anterior = me.login || usuario;

  const actualizar = useMutation({
    mutationFn: () => api.post<RespuestaActualizarUsuario>('/api/portal/login-update', {}),
    onSuccess: async (data) => {
      // Se espera a releer «Mi buzón»: el perfil de Apple y el QR llevan ya el usuario nuevo.
      await queryClient.invalidateQueries({ queryKey: ['portal-me'] });
      onActualizado(data.login || me.email);
      setPreguntando(false);
    },
    onError: (err) => {
      // Una aplicación empezó a enviar con el buzón después de cargar la
      // página: se cierra la confirmación y la tarjeta lo explica sin botón.
      if (esUsadoPorApp(err)) {
        setPreguntando(false);
        void queryClient.invalidateQueries({ queryKey: ['portal-me'] });
      }
    },
  });
  const usadoPorApp = me.usadoPorApp || (actualizar.isError && esUsadoPorApp(actualizar.error));
  // La misma consulta que la hoja de contraseñas de aplicación, más abajo. Los
  // programas configurados con una también entran con el usuario: la
  // confirmación lo recuerda. Mientras carga, o si falla, se omite la línea.
  // Las que dejaron de funcionar con la actualización del servidor no cuentan:
  // hay que crearlas de nuevo de todos modos.
  const apps = useQuery({
    queryKey: ['portal-app-passwords'],
    queryFn: () => api.get<{ appPasswords: ContrasenaAplicacion[] }>('/api/portal/app-passwords'),
  });
  const conApps = (apps.data?.appPasswords ?? []).some((app) => !app.revokedAt && !app.invalidatedAt);

  const titulo = (
    <h2 className="text-md font-semibold text-tinta [overflow-wrap:anywhere]">Tu dirección ahora es {me.email}</h2>
  );

  if (actualizado) {
    return (
      <Hoja title={titulo}>
        <div className="flex flex-col gap-4">
          <AvisoHecho>Se ha actualizado tu usuario. Ahora es {actualizado}; cámbialo en cada dispositivo:</AvisoHecho>
          <Muestra rotulo="Usuario nuevo">
            <div className="flex flex-wrap items-center gap-2">
              <span className="codigo min-w-0 grow text-lg text-tinta [overflow-wrap:anywhere]">{actualizado}</span>
              <BotonCopiarTactil texto={actualizado} />
            </div>
          </Muestra>
          <dl className="flex flex-col gap-2.5">
            <PasoDispositivo rotulo="iPhone o Mac">Instala el perfil de nuevo: sustituye al anterior.</PasoDispositivo>
            <PasoDispositivo rotulo="Configuración manual">
              Ajustes → Mail → Cuentas → tu cuenta: cambia el usuario a{' '}
              <span className="valor [overflow-wrap:anywhere]">{actualizado}</span> en el servidor de entrada y en el de
              salida.
            </PasoDispositivo>
            <PasoDispositivo rotulo="Android con QR">
              Al escanear el código se crea una cuenta nueva: después, elimina la anterior.
            </PasoDispositivo>
          </dl>
        </div>
      </Hoja>
    );
  }

  return (
    <Hoja title={titulo}>
      <div className="flex flex-col gap-3">
        <p className="max-w-[70ch] text-base text-tinta-2">
          Ya recibes el correo en las dos direcciones. Para terminar, actualiza tus dispositivos: tu contraseña no
          cambia.
        </p>
        {usadoPorApp ? (
          <Nota>{TEXTO_USADO_POR_APP}</Nota>
        ) : (
          <Button
            variant="principal"
            className={`${TACTIL} self-stretch sm:self-start`}
            onClick={() => {
              actualizar.reset();
              setPreguntando(true);
            }}
          >
            Actualizar mis dispositivos
          </Button>
        )}
      </div>

      <Dialogo open={preguntando} onClose={() => setPreguntando(false)} title="Actualizar mis dispositivos">
        <div className="flex flex-col gap-4">
          <p className="text-base text-tinta-2 [overflow-wrap:anywhere]">
            Los dispositivos que sigan configurados con {anterior} dejarán de conectarse hasta que los actualices.
          </p>
          {conApps && (
            <p className="text-base text-tinta-2 [overflow-wrap:anywhere]">
              Los programas que usan una contraseña de aplicación deberán usar {me.email} como usuario; la contraseña
              no cambia.
            </p>
          )}
          {actualizar.isError && (
            <AvisoError>
              {mensajeError(actualizar.error, 'No se ha podido actualizar el usuario. Vuelve a intentarlo.')}
            </AvisoError>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="plano" className={TACTIL} onClick={() => setPreguntando(false)}>
              Cancelar
            </Button>
            <Button
              variant="principal"
              className={TACTIL}
              busy={actualizar.isPending}
              onClick={() => actualizar.mutate()}
            >
              Actualizar
            </Button>
          </div>
        </div>
      </Dialogo>
    </Hoja>
  );
}

/** Qué hacer en cada tipo de dispositivo tras actualizar el usuario. */
function PasoDispositivo({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
      <dt className="rotulo shrink-0 sm:w-36 sm:pt-0.5">{rotulo}</dt>
      <dd className="min-w-0 max-w-[70ch] text-base text-tinta [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** Espacio ocupado frente a la cuota, en la unidad que se lea mejor. */
function HojaEspacio({ me }: { me: PortalMe }) {
  const enGb = me.quotaMb >= 1024;
  const usado =
    me.usedBytes === null
      ? null
      : enGb
        ? Math.round((me.usedBytes / 1024 ** 3) * 10) / 10
        : Math.round(me.usedBytes / 1024 ** 2);
  const maximo = enGb ? Math.round((me.quotaMb / 1024) * 10) / 10 : me.quotaMb;
  return (
    <Hoja
      title="Espacio ocupado"
      meta={me.usageCheckedAt ? `Actualizado: ${formatDate(me.usageCheckedAt)}` : undefined}
    >
      {usado === null ? (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-base text-tinta-2">En este momento no se puede consultar el espacio ocupado.</p>
          <Marca veredicto="sin-dato" />
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {/* Lleno, el buzón deja de recibir correo: aquí el límite sí es fuera de rango. */}
          <Escala label="Correo guardado" usado={usado} maximo={maximo} unidad={enGb ? 'GB' : 'MB'} limiteEsFuera />
          <Nota>
            {me.usedBytes !== null && `Ocupa ${formatoBytes(me.usedBytes)}. `}
            Si se acerca al límite, elimina mensajes antiguos o con adjuntos grandes y vacía la papelera.
          </Nota>
        </div>
      )}
    </Hoja>
  );
}

/* ------------------------ Contraseñas de aplicación ------------------------ */

function HojaContrasenasAplicacion() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [nombre, setNombre] = useState('');
  const [nueva, setNueva] = useState<{ nombre: string; password: string; snippets: BloqueVariables[] } | null>(null);
  const [verVariables, setVerVariables] = useState(false);
  const [aRevocar, setARevocar] = useState<ContrasenaAplicacion | null>(null);
  const [verRevocadas, setVerRevocadas] = useState(false);

  const lista = useQuery({
    queryKey: ['portal-app-passwords'],
    queryFn: () => api.get<{ appPasswords: ContrasenaAplicacion[] }>('/api/portal/app-passwords'),
  });

  const crear = useMutation({
    mutationFn: (name: string) =>
      api.post<{ appPassword: ContrasenaAplicacion; password: string; snippets?: BloqueVariables[] }>(
        '/api/portal/app-passwords',
        { name },
      ),
    onSuccess: async (data) => {
      setNueva({ nombre: data.appPassword.name, password: data.password, snippets: data.snippets ?? [] });
      setVerVariables(false);
      setNombre('');
      await queryClient.invalidateQueries({ queryKey: ['portal-app-passwords'] });
    },
  });

  const revocar = useMutation({
    mutationFn: (app: ContrasenaAplicacion) => api.delete(`/api/portal/app-passwords/${app.id}`),
    onSuccess: async (_data, app) => {
      setARevocar(null);
      toast('ok', `Se ha revocado la contraseña de «${app.name}».`);
      await queryClient.invalidateQueries({ queryKey: ['portal-app-passwords'] });
      // El aviso de arriba cuenta las que dejaron de funcionar.
      if (app.invalidatedAt) await queryClient.invalidateQueries({ queryKey: ['portal-me'] });
    },
    onError: (err) => toast('error', mensajeError(err, 'No se ha podido revocar la contraseña. Vuelve a intentarlo.')),
  });

  const [aEliminar, setAEliminar] = useState<ContrasenaAplicacion[] | null>(null);
  const eliminar = useMutation({
    mutationFn: async (lista: ContrasenaAplicacion[]) => {
      for (const app of lista) await api.delete(`/api/portal/app-passwords/${app.id}/revocada`);
    },
    onSuccess: (_data, lista) =>
      toast(
        'ok',
        lista.length === 1 ? 'Se ha eliminado la contraseña revocada.' : 'Se han eliminado las contraseñas revocadas.',
      ),
    onError: (err) => toast('error', mensajeError(err, 'No se han podido eliminar las contraseñas.')),
    // También tras un fallo: las anteriores a él ya no están.
    onSettled: async () => {
      setAEliminar(null);
      await queryClient.invalidateQueries({ queryKey: ['portal-app-passwords'] });
    },
  });

  function enviar(e: FormEvent) {
    e.preventDefault();
    crear.mutate(nombre);
  }

  const todas = lista.data?.appPasswords ?? [];
  // Las revocadas, plegadas: enterraban las que siguen en uso. Se quitan de la
  // lista a mano.
  const revocadas = todas.filter((app) => app.revokedAt);
  const activas = todas.length - revocadas.length;
  const apps = verRevocadas ? todas : todas.filter((app) => !app.revokedAt);

  return (
    <HojaPlegable
      title="Contraseñas de aplicación"
      meta={activas > 0 ? plural(activas, 'activa', 'activas') : undefined}
      ancla="contrasenas-aplicacion"
      flush
    >
      <div className="flex flex-col gap-4 p-4">
        <p className="max-w-[70ch] text-base text-tinta-2">
          Una contraseña por dispositivo. En caso de pérdida, basta con revocar la de ese dispositivo.
        </p>

        {nueva ? (
          <div className="revelar flex flex-col gap-3">
            <Muestra rotulo={`Contraseña para «${nueva.nombre}»`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="codigo min-w-0 grow text-lg text-tinta [overflow-wrap:anywhere]">{nueva.password}</span>
                <BotonCopiarTactil texto={nueva.password} />
              </div>
            </Muestra>
            <Nota>
              Escríbala ahora en el dispositivo, en el campo de la contraseña. Por seguridad, no se volverá a mostrar.
            </Nota>
            {nueva.snippets.length > 0 && (
              <div className="flex flex-col gap-3">
                <Button
                  variant="plano"
                  className={`${TACTIL} self-stretch sm:self-start`}
                  aria-expanded={verVariables}
                  onClick={() => setVerVariables((v) => !v)}
                >
                  {verVariables ? 'Ocultar las variables' : 'Ver las variables para una web o una aplicación'}
                </Button>
                {verVariables && (
                  <>
                    <Nota>
                      Datos listos para copiar en la configuración de una web o una aplicación que envía correo con esta
                      contraseña. Tampoco se volverán a mostrar.
                    </Nota>
                    <VariablesIntegracion bloques={nueva.snippets} tactil />
                  </>
                )}
              </div>
            )}
            <Button variant="perfil" className={`${TACTIL} self-stretch sm:self-start`} onClick={() => setNueva(null)}>
              Hecho
            </Button>
          </div>
        ) : (
          <form onSubmit={enviar} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="grow">
              <Input
                label="Nombre del dispositivo"
                placeholder="Por ejemplo: Móvil personal"
                maxLength={60}
                value={nombre}
                onChange={(e) => {
                  crear.reset();
                  setNombre(e.target.value);
                }}
                className={TACTIL}
              />
            </div>
            <Button
              type="submit"
              variant="perfil"
              busy={crear.isPending}
              disabled={nombre.trim().length === 0}
              className={TACTIL}
            >
              Crear contraseña
            </Button>
          </form>
        )}
        {crear.isError && (
          <AvisoError>
            {mensajeError(crear.error, 'No se ha podido crear la contraseña de aplicación. Vuelve a intentarlo.')}
          </AvisoError>
        )}
      </div>

      {lista.isPending ? (
        <Cargando label="Cargando las contraseñas de aplicación…" />
      ) : lista.isError ? (
        <div className="px-4 pb-4">
          <AvisoError onRetry={() => void lista.refetch()} retrying={lista.isFetching}>
            {mensajeError(lista.error, 'No se han podido cargar las contraseñas de aplicación. Comprueba la conexión.')}
          </AvisoError>
        </div>
      ) : todas.length === 0 ? (
        <p className="border-t border-regla px-4 py-4 text-base text-tinta-2">Aún no hay contraseñas de aplicación.</p>
      ) : apps.length === 0 ? (
        <p className="border-t border-regla px-4 py-4 text-base text-tinta-2">
          No hay contraseñas de aplicación activas.
        </p>
      ) : (
        <div className="border-t border-regla">
          <div className="regla-cabecera hidden items-baseline gap-x-4 px-4 py-2 sm:flex">
            <span className="rotulo min-w-0 grow basis-0">Dispositivo</span>
            <span className="rotulo w-32 shrink-0">Creada</span>
            <span className="rotulo w-28 shrink-0">Estado</span>
            <span className="rotulo w-24 shrink-0 text-right">Acción</span>
          </div>
          {apps.map((app) => (
            <div
              key={app.id}
              className="regla-fila flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 last:border-b-0"
            >
              <div className="min-w-0 grow basis-full sm:basis-0">
                <p className="break-words text-base text-tinta">{app.name}</p>
                {app.invalidatedAt && !app.revokedAt && <p className="text-sm text-tinta-2">{TEXTO_INVALIDADA}</p>}
              </div>
              <div className="flex shrink-0 items-baseline gap-1.5 sm:w-32">
                <span className="rotulo sm:hidden">Creada</span>
                <span className="valor text-sm text-tinta-2">{formatDate(app.createdAt)}</span>
              </div>
              <div className="shrink-0 sm:w-28">
                {app.revokedAt ? (
                  <MarcaFondo veredicto="sin-dato">Revocada</MarcaFondo>
                ) : app.invalidatedAt ? (
                  <MarcaFondo veredicto="fuera">Dejó de funcionar</MarcaFondo>
                ) : (
                  <MarcaFondo veredicto="normal">Activa</MarcaFondo>
                )}
              </div>
              <div className="flex w-full justify-end sm:w-24">
                {app.revokedAt ? (
                  <Button variant="peligro" className={TACTIL} onClick={() => setAEliminar([app])}>
                    Eliminar
                  </Button>
                ) : (
                  <Button variant="peligro" className={TACTIL} onClick={() => setARevocar(app)}>
                    Revocar
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {revocadas.length > 0 && (
        <PieRevocadas
          genero="f"
          total={revocadas.length}
          abierto={verRevocadas}
          onAlternar={() => setVerRevocadas((v) => !v)}
          onEliminarTodas={() => setAEliminar(revocadas)}
          claseBoton={TACTIL}
        />
      )}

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

      <Dialogo open={aRevocar !== null} onClose={() => setARevocar(null)} title="Revocar contraseña">
        {aRevocar && (
          <div className="flex flex-col gap-4">
            <p className="text-base text-tinta-2">
              {aRevocar.invalidatedAt
                ? `La contraseña «${aRevocar.name}» ya no funciona en ningún dispositivo: al revocarla solo se elimina de la lista.`
                : `El dispositivo que utiliza la contraseña «${aRevocar.name}» dejará de recibir y enviar correo hasta que se configure con otra contraseña. Los demás dispositivos no se ven afectados.`}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="plano" className={TACTIL} onClick={() => setARevocar(null)}>
                Cancelar
              </Button>
              <Button
                variant="peligro"
                className={TACTIL}
                busy={revocar.isPending}
                onClick={() => revocar.mutate(aRevocar)}
              >
                Revocar
              </Button>
            </div>
          </div>
        )}
      </Dialogo>
    </HojaPlegable>
  );
}

/* --------------------------- Cambio de contraseña -------------------------- */

function HojaCambioContrasena({ correoWebNuevo }: { correoWebNuevo: boolean }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [actual, setActual] = useState('');
  const [nueva, setNueva] = useState('');
  const [repetida, setRepetida] = useState('');
  // Un solo interruptor para los tres campos, como en la bienvenida.
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  // Bulwark no vuelve solo al acceso tras un cambio de contraseña:
  // sigue intentándolo con la anterior y el servidor acaba bloqueando la conexión.
  const [cerrarCorreoWeb, setCerrarCorreoWeb] = useState(false);
  // Si otra persona conocía la contraseña, pudo añadirse una llave de acceso.
  const [cerrarLlaves, setCerrarLlaves] = useState(false);

  const cambiar = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; reopenWebmail?: boolean }>('/api/portal/password', {
        current: actual,
        next: nueva,
        cerrarLlaves,
      }),
    onSuccess: (data) => {
      const conLlaves = cerrarLlaves;
      setActual('');
      setNueva('');
      setRepetida('');
      setError('');
      setCerrarLlaves(false);
      setCerrarCorreoWeb(Boolean(data?.reopenWebmail));
      toast(
        'ok',
        conLlaves
          ? 'Se ha cambiado la contraseña del buzón y se han eliminado tus llaves de acceso.'
          : 'Se ha cambiado la contraseña del buzón.',
      );
      if (conLlaves) void queryClient.invalidateQueries({ queryKey: claveLlaves('/api/portal') });
    },
    onError: (err) => setError(mensajeError(err, 'No se ha podido cambiar la contraseña. Vuelve a intentarlo.')),
  });

  function enviar(e: FormEvent) {
    e.preventDefault();
    // Las comprobaciones evidentes se hacen aquí para no gastar intentos.
    if (!actual) return setError('Introduce la contraseña actual.');
    if (nueva.length < 10) return setError('La contraseña nueva debe tener al menos 10 caracteres.');
    if (nueva !== repetida) return setError('Las dos contraseñas nuevas no coinciden.');
    if (nueva === actual) return setError('La contraseña nueva debe ser distinta de la actual.');
    setError('');
    cambiar.mutate();
  }

  return (
    <HojaPlegable title="Cambiar la contraseña">
      <form onSubmit={enviar} noValidate className="flex flex-col gap-4">
        {cerrarCorreoWeb && (
          <AvisoAtencion titulo="Vuelve a acceder a tu correo en el navegador">
            <p>
              Si tienes tu correo abierto en el navegador, en alguna pestaña o dispositivo, ciérralo y vuelve a
              acceder con la contraseña nueva. Mientras sigue abierto, intentará conectar con la anterior y el
              servidor de correo puede bloquear tu conexión durante una hora; en ese tiempo, desde esa red tampoco se
              sincronizarán tu móvil ni tu ordenador.
            </p>
          </AvisoAtencion>
        )}
        <Nota>
          Los dispositivos configurados con la contraseña principal dejarán de sincronizar hasta que introduzcas en ellos
          la nueva. Los que utilizan una contraseña de aplicación no se ven afectados.
          {correoWebNuevo &&
            ' Si tienes tu correo abierto en el navegador, después tendrás que cerrarlo y volver a acceder.'}
        </Nota>
        <CampoContrasena
          label="Contraseña actual"
          autoComplete="current-password"
          value={actual}
          visible={visible}
          onAlternar={() => setVisible((v) => !v)}
          onChange={(e) => {
            setError('');
            setActual(e.target.value);
          }}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <CampoContrasena
            label="Contraseña nueva"
            autoComplete="new-password"
            help="Al menos 10 caracteres."
            value={nueva}
            visible={visible}
            onAlternar={() => setVisible((v) => !v)}
            onChange={(e) => {
              setError('');
              setNueva(e.target.value);
            }}
          />
          <CampoContrasena
            label="Repite la contraseña nueva"
            autoComplete="new-password"
            value={repetida}
            visible={visible}
            onAlternar={() => setVisible((v) => !v)}
            onChange={(e) => {
              setError('');
              setRepetida(e.target.value);
            }}
          />
        </div>
        <Casilla
          checked={cerrarLlaves}
          onChange={setCerrarLlaves}
          label="Eliminar también las llaves de acceso"
          help="Hazlo si crees que otra persona conocía tu contraseña: podría haberse añadido una llave. Después puedes volver a añadir las tuyas."
        />
        {error && <AvisoError>{error}</AvisoError>}
        <Button type="submit" variant="perfil" busy={cambiar.isPending} className={`${TACTIL} self-stretch sm:self-start`}>
          Cambiar la contraseña
        </Button>
      </form>
    </HojaPlegable>
  );
}
