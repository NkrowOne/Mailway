import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, type Alias, type Mailbox } from '../../lib/api';
import { formatDay } from '../../lib/format';
import { formatBytes, formatQuota, mensajeDe, veredictoUso } from '../../lib/gestion';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Field';
import { Dialogo, MarcaFondo, Muestra, type ConfirmarCierre } from '../../ui/kit';
import { useToast } from '../../ui/toast';
import { ConectarBuzon } from '../ConectarBuzon';
import { AvatarBuzon, FotoBuzon, urlFotoBuzon } from '../FotoBuzon';
import { BandaAviso, BandaError, Botonera, FilaDato, Opcion } from './comun';
import { ContrasenasAplicacion } from './ContrasenasAplicacion';
import { LlavesDeTercero } from './LlavesDeTercero';
import { ReiniciarBuzon } from './ReiniciarBuzon';
import { useUsuario } from './consultas';
import { lecturaCuenta } from '../../pages/puesta/comun';
import { ConfirmarActualizarUsuario, LineaUsuarioPendiente } from '../cambio-dominio/ActualizarUsuario';

export type VistaFicha =
  | 'resumen'
  | 'credenciales'
  | 'conectar'
  | 'reiniciar'
  | 'editar'
  | 'contrasena'
  | 'aplicaciones'
  | 'llaves'
  | 'estado'
  | 'eliminar'
  /** Tras un cambio de dominio: el usuario de los dispositivos pasa a ser la dirección nueva. */
  | 'usuario';

const titulos: Record<VistaFicha, string> = {
  // El resumen lleva por título la dirección (ver abajo): orienta más que «Buzón».
  resumen: 'Buzón',
  credenciales: 'Credenciales del buzón',
  conectar: 'Conectar dispositivos',
  reiniciar: 'Reiniciar configuración',
  editar: 'Editar buzón',
  contrasena: 'Restablecer contraseña',
  aplicaciones: 'Contraseñas de aplicación',
  llaves: 'Llaves de acceso',
  estado: 'Estado del buzón',
  eliminar: 'Eliminar buzón',
  usuario: 'Actualizar el usuario',
};

/**
 * Ficha de un buzón en un único diálogo: el resumen y cada acción (editar,
 * contraseña, dispositivos, suspender, eliminar) son vistas de la misma
 * ficha, con «Volver». Así no se apilan diálogos modales unos sobre otros.
 *
 * Se monta con `key={mailbox.id}` para que cada buzón empiece desde cero.
 */
export function FichaBuzon({
  mailbox,
  vistaInicial = 'resumen',
  passwordInicial,
  planQuotaMb,
  clienteSuspendido,
  aliases,
  onClose,
}: {
  mailbox: Mailbox | null;
  vistaInicial?: VistaFicha;
  /** Contraseña recién generada al crear el buzón (se muestra una vez). */
  passwordInicial?: string;
  /** Cuota máxima del plan del cliente, si se conoce. */
  planQuotaMb?: number;
  clienteSuspendido?: boolean;
  /** Alias conocidos, para explicar qué pasa con ellos al eliminar. */
  aliases: Alias[];
  onClose: () => void;
}) {
  const [vista, setVista] = useState<VistaFicha>(vistaInicial);
  const [password, setPassword] = useState<string | undefined>(passwordInicial);
  // Contraseña de aplicación recién creada y aún sin confirmar.
  const [appPendiente, setAppPendiente] = useState(false);
  // Enlace del reinicio en pantalla y aún sin confirmar que se ha copiado.
  const [reinicioPendiente, setReinicioPendiente] = useState(false);

  const volver = () => setVista('resumen');
  // Mientras la contraseña recién generada no se confirme como guardada, la
  // ficha no se cierra sin preguntar y «Volver» regresa a las credenciales.
  const contrasenaPendiente = password !== undefined;
  const confirmarCierre: ConfirmarCierre | null = contrasenaPendiente
    ? { pregunta: '¿Has guardado la contraseña?', detalle: 'No se podrá volver a ver.' }
    : appPendiente && vista === 'aplicaciones'
      ? { pregunta: '¿Has introducido la contraseña de aplicación?', detalle: 'No se podrá volver a ver.' }
      : reinicioPendiente && vista === 'reiniciar'
        ? { pregunta: '¿Has copiado el enlace de configuración?', detalle: 'No se podrá volver a ver.' }
        : null;
  const titulo = vista === 'resumen' && mailbox ? mailbox.email : titulos[vista];

  const pie =
    mailbox && vista === 'credenciales' ? (
      <Button
        variant="principal"
        onClick={() => {
          setPassword(undefined);
          volver();
        }}
      >
        {password ? 'Ya he guardado la contraseña' : 'Continuar'}
      </Button>
    ) : undefined;

  return (
    <Dialogo open={mailbox !== null} onClose={onClose} title={titulo} confirmarCierre={confirmarCierre} pie={pie}>
      {mailbox && (
        <div className="flex flex-col gap-4">
          {vista !== 'resumen' && vista !== 'credenciales' && !(vista === 'reiniciar' && reinicioPendiente) && (
            <button
              type="button"
              onClick={() => (contrasenaPendiente && vista === 'conectar' ? setVista('credenciales') : volver())}
              className="max-w-full self-start text-left text-sm text-marca underline decoration-1 underline-offset-2 hover:text-tinta"
            >
              {contrasenaPendiente && vista === 'conectar'
                ? 'Volver a las credenciales'
                : `Volver a la ficha de ${mailbox.email}`}
            </button>
          )}

          {vista === 'resumen' && (
            <Resumen mailbox={mailbox} clienteSuspendido={clienteSuspendido} onVista={setVista} onClose={onClose} />
          )}
          {vista === 'credenciales' && (
            <Credenciales mailbox={mailbox} password={password} onConectar={() => setVista('conectar')} />
          )}
          {vista === 'conectar' && (
            <ConectarBuzon
              mailboxId={mailbox.id}
              email={mailbox.email}
              passwordRecienGenerada={password}
              // Con una contraseña recién generada sin confirmar, el reinicio
              // la sustituiría por otra: no se ofrece hasta guardarla.
              onReiniciar={contrasenaPendiente ? undefined : () => setVista('reiniciar')}
            />
          )}
          {vista === 'reiniciar' && (
            <ReiniciarBuzon
              mailbox={mailbox}
              clienteSuspendido={clienteSuspendido}
              onCancelar={volver}
              onPendiente={setReinicioPendiente}
            />
          )}
          {vista === 'editar' && <Editar mailbox={mailbox} planQuotaMb={planQuotaMb} onHecho={volver} />}
          {vista === 'contrasena' && (
            <Restablecer
              mailbox={mailbox}
              onGenerada={(nueva) => {
                setPassword(nueva);
                setVista('credenciales');
              }}
              onHecho={volver}
            />
          )}
          {vista === 'aplicaciones' && (
            // El «Usuario» que acompaña a la contraseña nueva es el del motor:
            // tras un cambio de dominio, la dirección nueva no autentica hasta
            // actualizar el usuario, y cada intento fallido suma al bloqueo de IPs.
            <ContrasenasAplicacion
              mailboxId={mailbox.id}
              email={mailbox.login || mailbox.email}
              onPendiente={setAppPendiente}
            />
          )}
          {vista === 'llaves' && <LlavesDeTercero ruta={`/api/mailboxes/${mailbox.id}/llaves`} quien="El titular" />}
          {vista === 'estado' && (
            <Estado mailbox={mailbox} clienteSuspendido={clienteSuspendido} onHecho={volver} />
          )}
          {vista === 'eliminar' && (
            <Eliminar mailbox={mailbox} aliases={aliases} onHecho={onClose} onCancelar={volver} />
          )}
          {vista === 'usuario' &&
            (mailbox.loginPending ? (
              <ConfirmarActualizarUsuario
                buzon={{ id: mailbox.id, email: mailbox.email, login: mailbox.login }}
                onHecho={volver}
                onCancelar={volver}
              />
            ) : (
              // Ya actualizado (desde otra pestaña, el portal o la baja): no queda nada que hacer.
              <p className="text-base text-tinta-2">
                El buzón <span className="valor [overflow-wrap:anywhere]">{mailbox.email}</span> ya usa su dirección como usuario.
              </p>
            ))}
        </div>
      )}
    </Dialogo>
  );
}

/* --------------------------------- Resumen -------------------------------- */

function Resumen({
  mailbox,
  clienteSuspendido,
  onVista,
  onClose,
}: {
  mailbox: Mailbox;
  clienteSuspendido?: boolean;
  onVista: (vista: VistaFicha) => void;
  /** Para salir de la ficha hacia la puesta en marcha del cliente. */
  onClose: () => void;
}) {
  const veredicto = veredictoUso(mailbox.usedBytes, mailbox.quotaMb);
  const suspendido = mailbox.status === 'suspended' || clienteSuspendido;
  const usuario = useUsuario();
  const navigate = useNavigate();
  const lectura = lecturaCuenta(mailbox);
  // La administración va a la pestaña del cliente; el cliente, a su guía.
  function irAPuesta() {
    const destino =
      usuario?.role === 'admin' && mailbox.clientId
        ? `/clientes/${encodeURIComponent(mailbox.clientId)}/puesta-en-marcha?paso=equipo`
        : '/puesta-en-marcha?paso=equipo';
    onClose();
    navigate(destino);
  }
  return (
    <>
      <div className="flex items-center gap-3">
        <AvatarBuzon src={urlFotoBuzon(mailbox)} nombre={mailbox.displayName} />
        <Muestra rotulo="Dirección" copiar={mailbox.email} className="flex-1">
          <p className="valor break-all text-base text-tinta">{mailbox.email}</p>
        </Muestra>
      </div>
      {mailbox.loginPending && (
        <LineaUsuarioPendiente login={mailbox.login} onActualizar={() => onVista('usuario')} className="-mt-2 px-1" />
      )}
      <div className="rounded-lg border border-regla">
        <FilaDato rotulo="Nombre visible">{mailbox.displayName || <span className="text-tinta-3">Sin nombre visible</span>}</FilaDato>
        <FilaDato rotulo="Ocupación">
          <span className="valor text-sm">
            {mailbox.usedBytes === null ? 'Sin datos' : formatBytes(mailbox.usedBytes)} de {formatQuota(mailbox.quotaMb)}
          </span>{' '}
          {veredicto !== 'normal' && (
            <MarcaFondo veredicto={veredicto}>
              {veredicto === 'fuera' ? 'Lleno' : veredicto === 'vigilar' ? 'Casi lleno' : 'Sin datos'}
            </MarcaFondo>
          )}
        </FilaDato>
        <FilaDato rotulo="Estado">
          {suspendido ? (
            <MarcaFondo veredicto="fuera">
              {mailbox.status === 'suspended' ? 'Suspendido' : 'Cliente suspendido'}
            </MarcaFondo>
          ) : (
            <MarcaFondo veredicto="normal">Activo</MarcaFondo>
          )}
        </FilaDato>
        <FilaDato rotulo="Alta">
          <span className="valor text-sm">{formatDay(mailbox.createdAt)}</span>
        </FilaDato>
      </div>
      {veredicto === 'fuera' && (
        <BandaError>
          El buzón ha alcanzado su cuota y deja de recibir correo. Amplía la cuota o solicita al titular que
          libere espacio.
        </BandaError>
      )}

      <div className="rounded-lg border border-regla">
        {/* La configuración de los buzones es del cliente: se hace en su
            puesta en marcha (enviar la configuración, copiar el enlace,
            reiniciar), con todo su equipo a la vista, no buzón a buzón. */}
        <Accion
          titulo={`Configuración del titular · ${lectura.rotulo}`}
          detalle="Se envía, se copia o se reinicia desde la puesta en marcha, junto al resto del equipo."
          boton="Abrir"
          onClick={irAPuesta}
        />
        <Accion
          titulo="Editar"
          detalle="Nombre visible, foto y cuota."
          boton="Editar"
          onClick={() => onVista('editar')}
        />
        <Accion
          titulo="Restablecer contraseña"
          detalle="Los dispositivos configurados deberán actualizarse con la nueva."
          boton="Restablecer"
          onClick={() => onVista('contrasena')}
        />
        <Accion
          titulo="Contraseñas de aplicación"
          detalle="Una por dispositivo o aplicación; se revocan por separado."
          boton="Gestionar"
          onClick={() => onVista('aplicaciones')}
        />
        <Accion
          titulo="Llaves de acceso"
          detalle="Las que usa el titular para acceder a «Mi buzón» sin contraseña."
          boton="Revisar"
          onClick={() => onVista('llaves')}
        />
        <Accion
          titulo={mailbox.status === 'active' ? 'Suspender' : 'Reactivar'}
          detalle={
            mailbox.status === 'active'
              ? 'Impide acceder al buzón sin eliminar el correo.'
              : 'Permite volver a acceder al buzón.'
          }
          boton={mailbox.status === 'active' ? 'Suspender' : 'Reactivar'}
          onClick={() => onVista('estado')}
        />
        <Accion
          titulo="Eliminar"
          detalle="Elimina el buzón y todo su correo."
          boton="Eliminar"
          peligro
          onClick={() => onVista('eliminar')}
        />
      </div>
    </>
  );
}

function Accion({
  titulo,
  detalle,
  boton,
  onClick,
  peligro = false,
}: {
  titulo: string;
  detalle: string;
  boton: string;
  onClick: () => void;
  peligro?: boolean;
}) {
  return (
    <div className="regla-fila flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3 py-2 last:border-b-0">
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-base text-tinta">{titulo}</p>
        <p className="text-sm text-tinta-3">{detalle}</p>
      </div>
      <Button variant={peligro ? 'peligro' : 'perfil'} className="px-2" onClick={onClick}>
        {boton}
      </Button>
    </div>
  );
}

/* ------------------------------ Credenciales ------------------------------ */

/**
 * Credenciales recién generadas: lo primero son las muestras y, fija al pie
 * del diálogo, la confirmación de que se han guardado. Conectar dispositivos
 * es una vista aparte: incrustada aquí empujaba la confirmación a tres
 * pantallas de distancia en el móvil y el gesto natural era cerrar con el aspa.
 */
function Credenciales({
  mailbox,
  password,
  onConectar,
}: {
  mailbox: Mailbox;
  password?: string;
  onConectar: () => void;
}) {
  return (
    <>
      {password ? (
        <>
          <BandaAviso>
            Esta contraseña <strong className="font-semibold">solo se muestra ahora</strong>. Entrégala al
            titular del buzón por un canal seguro o utiliza el enlace de configuración.
          </BandaAviso>
          {/* El usuario de los dispositivos: tras un cambio de dominio puede ser aún la dirección anterior. */}
          <Muestra rotulo="Usuario" copiar={mailbox.login || mailbox.email}>
            <p className="valor break-all text-base text-tinta">{mailbox.login || mailbox.email}</p>
          </Muestra>
          <Muestra rotulo="Contraseña" copiar={password}>
            <p className="codigo break-all text-base text-tinta">{password}</p>
          </Muestra>
        </>
      ) : (
        <p className="text-base text-tinta-2">
          El buzón <span className="valor [overflow-wrap:anywhere]">{mailbox.email}</span> está disponible.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-regla pt-4">
        <p className="min-w-0 flex-1 basis-56 text-sm text-tinta-2">
          {password
            ? 'Para que el titular configure el móvil o el ordenador sin escribir la contraseña, crea un enlace de configuración que la incluya.'
            : 'Datos de conexión, perfiles de configuración y enlace para el titular.'}
        </p>
        <Button variant="perfil" onClick={onConectar}>
          {password ? 'Crear enlace de configuración' : 'Conectar dispositivos'}
        </Button>
      </div>
    </>
  );
}

/* --------------------------------- Editar --------------------------------- */

function Editar({ mailbox, planQuotaMb, onHecho }: { mailbox: Mailbox; planQuotaMb?: number; onHecho: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [displayName, setDisplayName] = useState(mailbox.displayName);
  const [quota, setQuota] = useState(String(mailbox.quotaMb));
  const [error, setError] = useState('');

  const quotaMb = Number(quota);
  const quotaValida = quota.trim() !== '' && Number.isInteger(quotaMb) && quotaMb >= 64;
  const excedePlan = planQuotaMb !== undefined && quotaValida && quotaMb > planQuotaMb;
  const bajoUso =
    quotaValida && mailbox.usedBytes !== null && mailbox.usedBytes > quotaMb * 1024 * 1024;

  const save = useMutation({
    mutationFn: () =>
      api.patch<{ mailbox: Mailbox }>(`/api/mailboxes/${mailbox.id}`, {
        displayName,
        quotaMb,
      }),
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({ queryKey: ['mailboxes'] });
      toast(
        'ok',
        data.mailbox.quotaMb < quotaMb
          ? `Buzón actualizado. La cuota se ha limitado a ${formatQuota(data.mailbox.quotaMb)}, el máximo del plan.`
          : 'Buzón actualizado.',
      );
      onHecho();
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido guardar el buzón.')),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!quotaValida) {
      setError('La cuota debe ser un número entero de MB, como mínimo 64.');
      return;
    }
    if (excedePlan) {
      setError(`La cuota supera el máximo del plan (${formatQuota(planQuotaMb!)}). Indica un valor igual o inferior.`);
      return;
    }
    setError('');
    save.mutate();
  }

  return (
    <>
      {/* Fuera del formulario: la foto se guarda al elegirla, no con «Guardar cambios». */}
      <FotoBuzon
        fotoUrl={urlFotoBuzon(mailbox)}
        url={`/api/mailboxes/${mailbox.id}/photo`}
        nombre={mailbox.displayName}
        rotulo="Foto"
        ayuda="Se guarda al elegirla. En el webmail la ven los demás buzones del mismo cliente."
        onCambio={async (cambio) => {
          await queryClient.invalidateQueries({ queryKey: ['mailboxes'] });
          toast('ok', cambio === 'subida' ? `Foto de ${mailbox.email} guardada.` : `Foto de ${mailbox.email} eliminada.`);
        }}
      />
      {/* Sin validación nativa: el globo del navegador (en su idioma) tapaba los
          mensajes del panel y bloqueaba el envío sin explicar por qué. */}
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 border-t border-regla pt-4">
        <Input
          label="Nombre visible"
          maxLength={80}
          value={displayName}
          onChange={(e) => {
            setError('');
            setDisplayName(e.target.value);
          }}
          placeholder="Equipo de soporte"
          help="Es el nombre que ven los destinatarios junto a la dirección."
        />
        <Input
          label="Cuota (MB)"
          type="number"
          inputMode="numeric"
          step={1}
          mono
          value={quota}
          onChange={(e) => {
            setError('');
            setQuota(e.target.value);
          }}
          help={
            planQuotaMb !== undefined
              ? `Equivale a ${quotaValida ? formatQuota(quotaMb) : '—'}. Máximo del plan: ${formatQuota(planQuotaMb)} (${planQuotaMb} MB).`
              : `Equivale a ${quotaValida ? formatQuota(quotaMb) : '—'}.`
          }
          error={
            excedePlan
              ? `Supera el máximo del plan (${formatQuota(planQuotaMb!)}). Indica un valor igual o inferior.`
              : undefined
          }
        />
        {bajoUso && (
          <BandaAviso>
            El buzón ya ocupa {formatBytes(mailbox.usedBytes!)}. Con esta cuota dejará de recibir correo hasta
            que se libere espacio.
          </BandaAviso>
        )}
        {error && <BandaError>{error}</BandaError>}
        <Botonera>
          <Button type="button" variant="plano" onClick={onHecho}>
            Cancelar
          </Button>
          <Button type="submit" variant="principal" busy={save.isPending}>
            Guardar cambios
          </Button>
        </Botonera>
      </form>
    </>
  );
}

/* ------------------------------- Contraseña ------------------------------- */

function Restablecer({
  mailbox,
  onGenerada,
  onHecho,
}: {
  mailbox: Mailbox;
  onGenerada: (password: string) => void;
  onHecho: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [modo, setModo] = useState<'generar' | 'propia'>('generar');
  const [propia, setPropia] = useState('');
  const [repetida, setRepetida] = useState('');
  const [error, setError] = useState('');

  const reset = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; password?: string }>(`/api/mailboxes/${mailbox.id}/password`, {
        password: modo === 'propia' ? propia : undefined,
      }),
    onSuccess: (data) => {
      // El servidor retira la contraseña anterior de los enlaces de
      // configuración: la lista de enlaces ya no debe decir «Con contraseña».
      void queryClient.invalidateQueries({ queryKey: ['setup-links', mailbox.id] });
      if (data.password) {
        onGenerada(data.password);
      } else {
        toast('ok', `Contraseña de ${mailbox.email} restablecida.`);
        onHecho();
      }
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido restablecer la contraseña.')),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (modo === 'propia') {
      if (propia.length < 10) {
        setError('La contraseña debe tener al menos 10 caracteres.');
        return;
      }
      if (propia !== repetida) {
        setError('Las contraseñas no coinciden.');
        return;
      }
    }
    setError('');
    reset.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <BandaAviso>
        Al restablecer la contraseña, los programas y dispositivos configurados con la actual (correo del
        móvil, Outlook, Thunderbird) dejarán de conectarse hasta que se introduzca la nueva. Las contraseñas
        de aplicación siguen funcionando; las llaves de acceso del titular se eliminan.
      </BandaAviso>
      <fieldset className="flex flex-col gap-2.5">
        <legend className="rotulo mb-2">Nueva contraseña</legend>
        <Opcion
          name={`modo-${mailbox.id}`}
          checked={modo === 'generar'}
          onChange={() => {
            setError('');
            setModo('generar');
          }}
          label="Generar una contraseña segura"
          help="Se mostrará una sola vez al terminar."
        />
        <Opcion
          name={`modo-${mailbox.id}`}
          checked={modo === 'propia'}
          onChange={() => {
            setError('');
            setModo('propia');
          }}
          label="Escribir una contraseña"
          help="Mínimo 10 caracteres."
        />
      </fieldset>
      {modo === 'propia' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Contraseña"
            type="password"
            autoComplete="new-password"
            value={propia}
            onChange={(e) => {
              setError('');
              setPropia(e.target.value);
            }}
          />
          <Input
            label="Repetir contraseña"
            type="password"
            autoComplete="new-password"
            value={repetida}
            onChange={(e) => {
              setError('');
              setRepetida(e.target.value);
            }}
          />
        </div>
      )}
      {error && <BandaError>{error}</BandaError>}
      <Botonera>
        <Button type="button" variant="plano" onClick={onHecho}>
          Cancelar
        </Button>
        <Button type="submit" variant="principal" busy={reset.isPending}>
          Restablecer contraseña
        </Button>
      </Botonera>
    </form>
  );
}

/* --------------------------------- Estado --------------------------------- */

function Estado({
  mailbox,
  clienteSuspendido,
  onHecho,
}: {
  mailbox: Mailbox;
  clienteSuspendido?: boolean;
  onHecho: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState('');
  const suspender = mailbox.status === 'active';

  const change = useMutation({
    mutationFn: () => api.patch(`/api/mailboxes/${mailbox.id}`, { status: suspender ? 'suspended' : 'active' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['mailboxes'] });
      toast('ok', suspender ? `Buzón ${mailbox.email} suspendido.` : `Buzón ${mailbox.email} reactivado.`);
      onHecho();
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido cambiar el estado del buzón.')),
  });

  return (
    <>
      {suspender ? (
        <p className="text-base text-tinta-2">
          Mientras esté suspendido, el titular de <span className="valor [overflow-wrap:anywhere]">{mailbox.email}</span> no
          podrá acceder a su correo desde ningún programa, móvil ni desde el webmail. El correo guardado se
          conserva y el buzón se puede reactivar en cualquier momento.
        </p>
      ) : clienteSuspendido ? (
        <BandaAviso>
          El cliente está suspendido: sus buzones permanecen suspendidos hasta que se reactive el cliente.
        </BandaAviso>
      ) : (
        <p className="text-base text-tinta-2">
          El titular de <span className="valor [overflow-wrap:anywhere]">{mailbox.email}</span> podrá volver a acceder a su
          correo con su contraseña actual.
        </p>
      )}
      {error && <BandaError>{error}</BandaError>}
      <Botonera>
        <Button variant="plano" onClick={onHecho}>
          Cancelar
        </Button>
        <Button
          variant={suspender ? 'peligro' : 'principal'}
          busy={change.isPending}
          disabled={!suspender && clienteSuspendido}
          onClick={() => change.mutate()}
        >
          {suspender ? 'Suspender buzón' : 'Reactivar buzón'}
        </Button>
      </Botonera>
    </>
  );
}

/* -------------------------------- Eliminar -------------------------------- */

function Eliminar({
  mailbox,
  aliases,
  onHecho,
  onCancelar,
}: {
  mailbox: Mailbox;
  aliases: Alias[];
  onHecho: () => void;
  onCancelar: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirmacion, setConfirmacion] = useState('');
  const [error, setError] = useState('');
  const email = mailbox.email.toLowerCase();

  const afectados = aliases.filter((a) => a.destinations.some((d) => d.toLowerCase() === email));
  const seEliminan = afectados.filter((a) => a.destinations.length === 1);
  const seActualizan = afectados.filter((a) => a.destinations.length > 1);

  const remove = useMutation({
    mutationFn: () => api.delete(`/api/mailboxes/${mailbox.id}`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['mailboxes'] }),
        queryClient.invalidateQueries({ queryKey: ['aliases'] }),
        queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['clients'] }),
        queryClient.invalidateQueries({ queryKey: ['client'] }),
      ]);
      toast('ok', `Buzón ${mailbox.email} eliminado.`);
      onHecho();
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido eliminar el buzón.')),
  });

  const coincide = confirmacion.trim().toLowerCase() === email;

  return (
    <>
      <p className="text-base text-tinta-2">
        Se eliminará <strong className="valor break-all font-medium text-tinta">{mailbox.email}</strong> y todo
        el correo que contiene, también del servidor de correo. Esta acción no se puede deshacer.
      </p>
      {(seActualizan.length > 0 || seEliminan.length > 0) && (
        <BandaAviso>
          {seActualizan.length > 0 && (
            <p>
              Dejarán de reenviar a este buzón:{' '}
              <span className="valor [overflow-wrap:anywhere]">{seActualizan.map((a) => a.email).join(', ')}</span>.
            </p>
          )}
          {seEliminan.length > 0 && (
            <p>
              Se eliminarán porque no tienen otros destinos:{' '}
              <span className="valor [overflow-wrap:anywhere]">{seEliminan.map((a) => a.email).join(', ')}</span>.
            </p>
          )}
        </BandaAviso>
      )}
      <Input
        label="Escribe la dirección para confirmar"
        mono
        autoComplete="off"
        value={confirmacion}
        onChange={(e) => {
          setError('');
          setConfirmacion(e.target.value);
        }}
        placeholder={mailbox.email}
      />
      {error && <BandaError>{error}</BandaError>}
      <Botonera>
        <Button variant="plano" onClick={onCancelar}>
          Cancelar
        </Button>
        <Button variant="peligro" disabled={!coincide} busy={remove.isPending} onClick={() => remove.mutate()}>
          Eliminar definitivamente
        </Button>
      </Botonera>
    </>
  );
}
