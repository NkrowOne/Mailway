import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import {
  ANCLA_AJUSTES_CORREO_WEB,
  DESCRIPCION_MOTOR,
  MOTORES_CORREO_WEB,
  NOMBRE_MOTOR,
  SE_PIERDE,
  esHttps,
  type AjustesCorreoWeb,
  type EstadoCorreoWebGeneral,
  type ImagenMarca,
  type MotorCorreoWeb,
} from '../lib/correoweb';
import { plural } from '../lib/format';
import { mensajeDe } from '../lib/gestion';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { AvisoError, AvisoEspera, Cargando, Dialogo, Hoja, Marca, MarcaFondo, type Veredicto } from '../ui/kit';
import { useToast } from '../ui/toast';
import { FilaImagenMarca, ListaCambios } from './CorreoWeb';
import { BandaAviso, Botonera, Casilla } from './gestion/comun';

/*
  Ajustes → Bulwark (y Roundcube, dos opciones equivalentes): lo que vale para
  toda la instancia. El correo web con el que empiezan los clientes nuevos
  (Bulwark, salvo que se elija Roundcube),
  pasar a todos los clientes de una vez (los que ya existían no cambian
  solos) y las funciones que ven los usuarios de Bulwark, iguales para todos
  porque Bulwark tiene una sola política. La elección de cada cliente y su
  marca siguen en su tarjeta de Marca blanca.
*/

const CLAVE = ['correo-web-general'];
const URL_AJUSTES = '/api/settings/correo-web';

const ESPERA_CORS =
  'Preparando el servidor de correo para Bulwark: se abre su acceso desde el navegador (CORS). Puede tardar hasta un minuto y medio.';

type Funciones = Pick<AjustesCorreoWeb, 'calendario' | 'contactos' | 'archivos' | 'relePush'>;

function funcionesDe(ajustes: AjustesCorreoWeb): Funciones {
  return {
    calendario: ajustes.calendario,
    contactos: ajustes.contactos,
    archivos: ajustes.archivos,
    relePush: ajustes.relePush,
  };
}

/** Las órdenes del servidor que trae un texto del servidor, en monoespaciada. */
function ConOrdenes({ texto }: { texto: string }) {
  const partes = texto.split(/(sudo mailway [\w-]+(?: (?:on|off|status))?)/);
  return (
    <>
      {partes.map((parte, i) =>
        i % 2 === 1 ? (
          <code key={i} className="codigo text-sm">
            {parte}
          </code>
        ) : (
          parte
        ),
      )}
    </>
  );
}

function textoUso(conBulwark: number, total: number): string {
  if (total === 0) return 'Todavía no hay clientes.';
  if (conBulwark === 0) return 'Ningún cliente usa Bulwark todavía.';
  if (conBulwark === total) return total === 1 ? 'El único cliente usa Bulwark.' : `Los ${total} clientes usan Bulwark.`;
  return `${conBulwark} de ${total} clientes ${conBulwark === 1 ? 'usa' : 'usan'} Bulwark.`;
}

export function HojaCorreoWebGeneral() {
  const consulta = useQuery({
    queryKey: CLAVE,
    queryFn: () => api.get<EstadoCorreoWebGeneral>(URL_AJUSTES),
  });
  const { hash } = useLocation();
  const ancla = useRef<HTMLDivElement>(null);
  const cargada = consulta.data !== undefined;

  // Desde la tarjeta «Correo web» de un cliente se llega con el ancla: se baja
  // hasta aquí cuando ya hay contenido, no mientras la tarjeta solo carga.
  useEffect(() => {
    if (cargada && hash === `#${ANCLA_AJUSTES_CORREO_WEB}`) ancla.current?.scrollIntoView({ block: 'start' });
  }, [cargada, hash]);

  const titulo = 'Bulwark';
  return (
    <div id={ANCLA_AJUSTES_CORREO_WEB} ref={ancla} className="min-w-0 scroll-mt-20 lg:col-span-2 lg:scroll-mt-8">
      {consulta.isPending ? (
        <Hoja title={titulo}>
          <Cargando label="Cargando Bulwark…" />
        </Hoja>
      ) : consulta.isError || !consulta.data ? (
        <Hoja title={titulo}>
          <AvisoError onRetry={() => void consulta.refetch()} retrying={consulta.isFetching}>
            {mensajeDe(consulta.error, 'No se han podido cargar los ajustes de Bulwark.')}
          </AvisoError>
        </Hoja>
      ) : (
        <Hoja title={titulo} flush>
          <Estado datos={consulta.data} />
          <ParaNuevos datos={consulta.data} />
          <PasarTodos datos={consulta.data} />
          {/* Se vuelve a montar cuando cambian las funciones guardadas: el
              formulario parte siempre de lo guardado, y elegir el de los
              clientes nuevos no borra lo que se esté escribiendo aquí. */}
          <FormularioFunciones
            key={JSON.stringify(funcionesDe(consulta.data.ajustes))}
            ajustes={consulta.data.ajustes}
          />
          <LogoServicio />
        </Hoja>
      )}
    </div>
  );
}

/* --------------------------------- Estado --------------------------------- */

function Estado({ datos }: { datos: EstadoCorreoWebGeneral }) {
  const { estado, clientes } = datos;
  // Elegido por algunos clientes pero sin servir: sus webmail abren Roundcube.
  const mientras =
    clientes.conBulwark > 0
      ? ` ${plural(clientes.conBulwark, 'cliente lo tiene elegido y se sirve', 'clientes lo tienen elegido y se sirven')} con Roundcube mientras tanto.`
      : '';

  let veredicto: Veredicto;
  let etiqueta: string;
  let detalle: ReactNode;
  if (estado.enServicio) {
    veredicto = 'normal';
    etiqueta = 'En servicio';
    detalle = textoUso(clientes.conBulwark, clientes.total);
  } else if (estado.disponible) {
    // Instalado, pero el motor no es (o no se sabe si es) Stalwart 0.16.
    veredicto = 'vigilar';
    etiqueta = 'Instalado, sin servicio';
    detalle = (
      <>
        <ConOrdenes texto={estado.motivoServicio ?? 'Bulwark necesita Stalwart 0.16 o 1.x.'} />
        {mientras}
      </>
    );
  } else {
    veredicto = 'sin-dato';
    etiqueta = 'No disponible';
    detalle = (
      <>
        <ConOrdenes texto={estado.motivo ?? 'Bulwark no está instalado en este servidor.'} /> Se activa
        en el servidor con <code className="codigo text-sm">sudo mailway bulwark on</code>.{mientras}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-3 px-4 py-4">
      <p className="max-w-[75ch] text-base text-tinta-2">
        El correo web de los webmail propios de los clientes, a elegir entre Bulwark (calendario y contactos,
        aplicación instalable y la marca de cada cliente) y Roundcube. Cada cliente
        se cambia en la tarjeta «Correo web» de su «Marca blanca»; aquí se elige la opción general para todos.
      </p>
      <div role="status" className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Marca veredicto={veredicto}>{etiqueta}</Marca>
        <span className="min-w-0 max-w-[75ch] text-sm text-tinta-2 [overflow-wrap:anywhere]">{detalle}</span>
      </div>
    </div>
  );
}

/* ---------------------------- Clientes nuevos ------------------------------ */

function ParaNuevos({ datos }: { datos: EstadoCorreoWebGeneral }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState('');
  const { estado, ajustes } = datos;

  const elegir = useMutation({
    mutationFn: (paraNuevos: MotorCorreoWeb) => api.put<EstadoCorreoWebGeneral>(URL_AJUSTES, { paraNuevos }),
    onSuccess: async (data) => {
      queryClient.setQueryData(CLAVE, data);
      toast(
        'ok',
        data.ajustes.paraNuevos === 'bulwark'
          ? 'Los clientes nuevos empezarán con Bulwark.'
          : 'Los clientes nuevos empezarán con Roundcube.',
      );
      // Elegir Bulwark puede haber abierto el CORS del motor.
      if (data.ajustes.paraNuevos === 'bulwark') {
        await queryClient.invalidateQueries({ queryKey: ['engine-status'] });
      }
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido cambiar el correo web de los clientes nuevos.')),
  });

  return (
    <section className="flex flex-col gap-3 border-t border-regla px-4 py-4" aria-labelledby="correo-web-nuevos">
      <div>
        <h3 id="correo-web-nuevos" className="text-base font-semibold text-tinta">
          Correo web de los clientes nuevos
        </h3>
        <p className="mt-0.5 max-w-[75ch] text-sm text-tinta-3">
          El que tendrá cada cliente que se dé de alta; los que ya existen conservan el suyo. Con Bulwark,
          antes de crear el cliente se abre, si es necesario, el acceso al servidor de correo desde el
          navegador (CORS). Si el servidor de correo no está listo, el cliente empieza con Roundcube y queda un
          aviso en «Avisos».
        </p>
      </div>
      {ajustes.paraNuevos === 'bulwark' && !estado.enServicio && (
        <BandaAviso>Mientras Bulwark no esté en servicio, los clientes nuevos empiezan con Roundcube.</BandaAviso>
      )}
      <ul className="overflow-hidden rounded-lg border border-regla">
        {MOTORES_CORREO_WEB.map((motor) => {
          const elegido = ajustes.paraNuevos === motor;
          const bloqueado = motor === 'bulwark' && !estado.enServicio;
          return (
            <li
              key={motor}
              className="regla-fila flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3 last:border-b-0"
            >
              <div className="min-w-0 max-w-[68ch] flex-1 basis-64">
                <p className="text-base font-medium text-tinta">
                  {NOMBRE_MOTOR[motor]}
                </p>
                <p className="text-sm text-tinta-2">{DESCRIPCION_MOTOR[motor]}</p>
                {!elegido && bloqueado && (
                  <p className="mt-1 text-sm text-tinta-3">Se podrá elegir cuando Bulwark esté en servicio.</p>
                )}
              </div>
              <div className="shrink-0">
                {elegido ? (
                  <MarcaFondo veredicto="normal">Elegido</MarcaFondo>
                ) : (
                  <Button
                    variant="perfil"
                    busy={elegir.isPending && elegir.variables === motor}
                    disabled={bloqueado || elegir.isPending}
                    onClick={() => {
                      setError('');
                      elegir.mutate(motor);
                    }}
                  >
                    {motor === 'bulwark' ? 'Elegir Bulwark' : 'Elegir Roundcube'}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <AvisoEspera activo={elegir.isPending && elegir.variables === 'bulwark'}>{ESPERA_CORS}</AvisoEspera>
      {error && <AvisoError>{error}</AvisoError>}
    </section>
  );
}

/* ------------------------------ Pasar a todos ------------------------------ */

function PasarTodos({ datos }: { datos: EstadoCorreoWebGeneral }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirmar, setConfirmar] = useState<MotorCorreoWeb | null>(null);
  const [error, setError] = useState('');
  const { estado, clientes } = datos;
  const conRoundcube = clientes.total - clientes.conBulwark;

  const pasar = useMutation({
    mutationFn: (motor: MotorCorreoWeb) =>
      api.post<EstadoCorreoWebGeneral & { cambiados: number }>(`${URL_AJUSTES}/todos`, { motor }),
    onSuccess: async ({ cambiados, ...data }, motor) => {
      queryClient.setQueryData(CLAVE, data);
      setConfirmar(null);
      toast(
        'ok',
        cambiados === 0
          ? 'No había ningún cliente por cambiar.'
          : motor === 'bulwark'
            ? `${cambiados === 1 ? '1 cliente pasa' : `${cambiados} clientes pasan`} a Bulwark. Sus webmail cambian en unos segundos.`
            : `${cambiados === 1 ? '1 cliente vuelve' : `${cambiados} clientes vuelven`} a Roundcube. Sus webmail cambian en unos segundos.`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['correo-web'] }),
        queryClient.invalidateQueries({ queryKey: ['client'] }),
        queryClient.invalidateQueries({ queryKey: ['clients'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['engine-status'] }),
      ]);
    },
    onError: (err) => setError(mensajeDe(err, 'No se ha podido cambiar el correo web de los clientes.')),
  });

  function abrir(motor: MotorCorreoWeb) {
    setError('');
    setConfirmar(motor);
  }

  const titulo = confirmar === 'bulwark' ? 'Pasar todos a Bulwark' : 'Pasar todos a Roundcube';

  return (
    <section className="flex flex-col gap-3 border-t border-regla px-4 py-4" aria-labelledby="correo-web-todos">
      <div>
        <h3 id="correo-web-todos" className="text-base font-semibold text-tinta">
          Pasar a todos los clientes
        </h3>
        <p className="mt-0.5 max-w-[75ch] text-sm text-tinta-3">
          Cambia a la vez el correo web de todos los clientes que ya existen: ninguno cambia automáticamente. Después, cada uno
          se puede cambiar en la tarjeta «Correo web» de su «Marca blanca». No afecta a los clientes nuevos.
        </p>
      </div>
      {clientes.total > 0 && conRoundcube > 0 && (
        // Lo que queda por hacer tras pasar a Bulwark: que se vea sin buscarlo.
        <p className="max-w-[75ch] text-base font-medium text-tinta">
          {conRoundcube === clientes.total
            ? clientes.total === 1
              ? 'El único cliente sigue con Roundcube.'
              : `Los ${clientes.total} clientes siguen con Roundcube.`
            : `${conRoundcube} de ${clientes.total} clientes siguen con Roundcube.`}
        </p>
      )}
      {clientes.total === 0 ? (
        <p className="text-sm text-tinta-2">Todavía no hay clientes.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {conRoundcube > 0 && (
            <Button variant="principal" disabled={!estado.enServicio} onClick={() => abrir('bulwark')}>
              Pasar todos a Bulwark
            </Button>
          )}
          {clientes.conBulwark > 0 && (
            <Button variant="perfil" onClick={() => abrir('roundcube')}>
              Pasar todos a Roundcube
            </Button>
          )}
        </div>
      )}
      {conRoundcube > 0 && !estado.enServicio && (
        <p className="text-sm text-tinta-3">Se podrá pasar a todos a Bulwark cuando esté en servicio.</p>
      )}

      <Dialogo
        open={confirmar !== null}
        onClose={() => {
          if (!pasar.isPending) setConfirmar(null);
        }}
        title={titulo}
        pie={
          <Botonera>
            <Button variant="plano" disabled={pasar.isPending} onClick={() => setConfirmar(null)}>
              Cancelar
            </Button>
            <Button variant="principal" busy={pasar.isPending} onClick={() => confirmar && pasar.mutate(confirmar)}>
              {titulo}
            </Button>
          </Botonera>
        }
      >
        <div className="flex flex-col gap-3 text-base text-tinta-2">
          {confirmar === 'bulwark' ? (
            <>
              <p>
                {conRoundcube === 1
                  ? 'El cliente que usa Roundcube pasa'
                  : `Los ${conRoundcube} clientes que usan Roundcube pasan`}{' '}
                a Bulwark: sus webmail propios lo abrirán en unos segundos y quien tenga Roundcube abierto
                tendrá que volver a acceder. El correo, el calendario y los contactos siguen en el servidor.
              </p>
              <p>
                Si el servidor de correo aún no tiene abierto el acceso desde el navegador (CORS), se aplican también
                sus ajustes recomendados: puede tardar hasta un minuto y medio.
              </p>
              <ListaCambios titulo="Funciones no disponibles" elementos={SE_PIERDE} />
            </>
          ) : (
            <p>
              {clientes.conBulwark === 1
                ? 'El cliente que usa Bulwark vuelve'
                : `Los ${clientes.conBulwark} clientes que usan Bulwark vuelven`}{' '}
              a Roundcube: sus webmail propios lo abrirán en unos segundos. Las libretas, identidades y firmas creadas
              en Bulwark no pasan a Roundcube; el correo, el calendario y los contactos siguen en el
              servidor.
            </p>
          )}
          <p>Después, cada cliente se puede cambiar en la tarjeta «Correo web» de su «Marca blanca».</p>
          <AvisoEspera activo={pasar.isPending && confirmar === 'bulwark'}>{ESPERA_CORS}</AvisoEspera>
          {error && <AvisoError>{error}</AvisoError>}
        </div>
      </Dialogo>
    </section>
  );
}

/* -------------------------------- Funciones -------------------------------- */

function FormularioFunciones({ ajustes }: { ajustes: AjustesCorreoWeb }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [campos, setCampos] = useState<Funciones>(() => funcionesDe(ajustes));
  const [error, setError] = useState('');

  const guardar = useMutation({
    mutationFn: (datos: Funciones) => api.put<EstadoCorreoWebGeneral>(URL_AJUSTES, datos),
    onSuccess: (data) => {
      queryClient.setQueryData(CLAVE, data);
      toast('ok', 'Funciones guardadas. Bulwark las aplica en unos segundos.');
    },
    onError: (err) => setError(mensajeDe(err, 'No se han podido guardar las funciones.')),
  });

  function cambiar<K extends keyof Funciones>(campo: K, valor: Funciones[K]) {
    setError('');
    setCampos((c) => ({ ...c, [campo]: valor }));
  }

  function enviar(e: FormEvent) {
    e.preventDefault();
    const relePush = campos.relePush.trim();
    if (relePush && !esHttps(relePush)) {
      setError('El relé de notificaciones debe ser una dirección que empiece por https://, sin usuario ni contraseña.');
      return;
    }
    setError('');
    guardar.mutate({ ...campos, relePush });
  }

  const sinCambios = JSON.stringify(campos) === JSON.stringify(funcionesDe(ajustes));

  return (
    <form
      onSubmit={enviar}
      noValidate
      className="flex flex-col gap-4 border-t border-regla px-4 py-4"
      aria-labelledby="correo-web-funciones"
    >
      <div>
        <h3 id="correo-web-funciones" className="text-base font-semibold text-tinta">
          Funciones para los usuarios
        </h3>
        <p className="mt-0.5 max-w-[75ch] text-sm text-tinta-3">
          Valen para todos los clientes que usan Bulwark: Bulwark tiene una sola política para todo el
          servidor, no una por cliente.
        </p>
      </div>
      <div className="flex max-w-[75ch] flex-col gap-3">
        <Casilla
          checked={campos.calendario}
          onChange={(v) => cambiar('calendario', v)}
          label="Calendario y tareas"
          help="Los calendarios y las tareas del buzón, los mismos que en el móvil y el ordenador."
        />
        <Casilla
          checked={campos.contactos}
          onChange={(v) => cambiar('contactos', v)}
          label="Contactos"
          help="Las libretas de contactos del buzón, las mismas que en el móvil y el ordenador."
        />
        <Casilla
          checked={campos.archivos}
          onChange={(v) => cambiar('archivos', v)}
          label="Archivos"
          help="Guardar archivos en el servidor desde el correo web. Ocupan el espacio del buzón."
        />
      </div>
      <div className="max-w-xl">
        <Input
          label="Relé de notificaciones"
          type="url"
          mono
          maxLength={2048}
          value={campos.relePush}
          placeholder="https://"
          onChange={(e) => cambiar('relePush', e.target.value)}
          help="Opcional. Entrega las notificaciones del navegador a quien las active. Si se deja vacío, se usa el relé que aloja Bulwark."
        />
      </div>
      {error && <AvisoError>{error}</AvisoError>}
      <div>
        <Button type="submit" variant="perfil" busy={guardar.isPending} disabled={sinCambios}>
          Guardar funciones
        </Button>
      </div>
    </form>
  );
}

/* ------------------------- Logotipo del servicio -------------------------- */

const CLAVE_LOGO = ['marca-servicio'];
const URL_LOGO = '/api/settings/marca-servicio';

const LOGOS: Record<'logoClaro' | 'logoOscuro', { titulo: string; ayuda: string; fondoOscuro?: boolean }> = {
  logoClaro: {
    titulo: 'Logotipo',
    ayuda: 'Opcional: sin él, el de Nubimio. Apaisado y con fondo transparente.',
  },
  logoOscuro: {
    titulo: 'Logotipo para el modo oscuro',
    ayuda: 'Opcional. Sin él, en el modo oscuro el logotipo normal va sobre una placa clara.',
    fondoOscuro: true,
  },
};

/**
 * El logotipo con el que el servicio firma sus avisos en Bulwark
 * (la bienvenida «Hemos cambiado tu bandeja de correo»). Es el de quien da el
 * correo, igual para todos los clientes: el de cada cliente va en su marca.
 */
function LogoServicio() {
  const consulta = useQuery({
    queryKey: CLAVE_LOGO,
    queryFn: () =>
      api.get<{ nombre: string; imagenes: Record<'logoClaro' | 'logoOscuro', ImagenMarca | null> }>(URL_LOGO),
  });
  return (
    <section className="flex flex-col gap-3 border-t border-regla px-4 py-4" aria-labelledby="correo-web-logo">
      <div>
        <h3 id="correo-web-logo" className="text-base font-semibold text-tinta">
          Logotipo del servicio
        </h3>
        <p className="mt-0.5 max-w-[75ch] text-sm text-tinta-3">
          Firma la bienvenida que ven los titulares la primera vez que acceden tras pasar a Bulwark. Es
          el mismo para todos los clientes. Sin uno propio, la bienvenida incluye el de Nubimio. PNG, JPEG o WebP de
          hasta 512 KB; no se admiten SVG.
        </p>
      </div>
      {consulta.isPending ? (
        <Cargando label="Cargando el logotipo…" />
      ) : consulta.isError || !consulta.data ? (
        <AvisoError onRetry={() => void consulta.refetch()} retrying={consulta.isFetching}>
          {mensajeDe(consulta.error, 'No se ha podido cargar el logotipo del servicio.')}
        </AvisoError>
      ) : (
        <ul className="overflow-hidden rounded-lg border border-regla">
          {(['logoClaro', 'logoOscuro'] as const).map((hueco) => (
            <FilaImagenMarca
              key={hueco}
              url={`${URL_LOGO}/imagenes/${hueco}`}
              info={LOGOS[hueco]}
              imagen={consulta.data.imagenes[hueco]}
              consulta={CLAVE_LOGO}
              alGuardar="Aparece en la próxima bienvenida."
            />
          ))}
        </ul>
      )}
    </section>
  );
}
