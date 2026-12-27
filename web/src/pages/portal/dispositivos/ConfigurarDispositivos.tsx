import { useMemo, useRef, useState, type ReactNode } from 'react';
import { QR } from '../../../components/QR';
import { detectarDispositivo, type DatosConexion } from '../../../lib/portal';
import { BotonCopiarTactil, Nota, Paso, Pasos, Ui, claseEnlaceBoton } from '../comun';
import {
  FICHAS,
  Icono,
  InsigniaGooglePlay,
  InsigniaMicrosoftStore,
  LogoThunderbird,
  type IconoNeutro,
} from './Marcas';

/*
  Configurar el buzón en un dispositivo, lo más fácil posible (propuesta de
  Diseño, 22-12-2026). Lo primero, en grande, es el dispositivo desde el que
  se abre la página y un solo camino recomendado:
  - iPhone, iPad y Mac: el perfil de Apple (un toque y «Instalar»).
  - Android: Thunderbird, que se configura solo con la dirección; con la
    dirección y la contraseña a mano, cada una con su botón de copiar.
  - Ordenador: Thunderbird (Windows, Mac y Linux), y al lado los QR para el
    móvil.
  Los demás dispositivos van debajo como botones grandes, y los datos
  manuales, plegados: no son lo primero que se ve.
*/

export type Destino = 'iphone' | 'android' | 'ordenador' | 'mac' | 'outlook' | 'correoweb';

const ROTULOS: Record<Destino, { nombre: string; icono: IconoNeutro }> = {
  iphone: { nombre: 'iPhone o iPad', icono: 'movil' },
  android: { nombre: 'Android', icono: 'movil' },
  ordenador: { nombre: 'Ordenador', icono: 'ordenador' },
  mac: { nombre: 'Mac', icono: 'ordenador' },
  outlook: { nombre: 'Outlook', icono: 'sobre' },
  correoweb: { nombre: 'Correo web', icono: 'navegador' },
};

const ORDEN: Destino[] = ['iphone', 'android', 'ordenador', 'mac', 'outlook', 'correoweb'];

/** Lo que se recomienda primero según el navegador desde el que se abre la página. */
export function destinoDetectado(): Destino {
  const d = detectarDispositivo();
  if (d === 'iphone' || d === 'android' || d === 'mac') return d;
  // Windows, Linux y lo que no se reconoce: Thunderbird en el ordenador.
  return 'ordenador';
}

/** Título de la página para el dispositivo detectado. */
export function tituloPara(destino: Destino): string {
  if (destino === 'iphone') return 'Tu correo en este iPhone';
  if (destino === 'android') return 'Tu correo en este Android';
  if (destino === 'mac') return 'Tu correo en este Mac';
  return 'Configura tu correo';
}

export interface ConfigurarDispositivosProps {
  email: string;
  /** Usuario del motor si no es la dirección (cambio de dominio sin actualizar). */
  usuario?: string;
  conexion: DatosConexion;
  /** Perfil de Apple (el iPhone debe abrirlo en Safari). */
  appleProfileUrl: string;
  /** El perfil ya lleva la contraseña: no hay que teclearla. */
  perfilIncluyeContrasena: boolean;
  /** Contraseña del enlace, si la lleva: se copia en Android y en los datos manuales. */
  contrasena?: string;
  /** Contenido del QR de importación de Thunderbird para Android (sin contraseña). */
  thunderbirdAndroidQr?: string;
  /** Dirección de esta página, para abrirla en el móvil con la cámara. */
  urlPagina: string;
  /**
   * La página y el perfil piden sesión («Mi buzón»): el QR del iPhone abre la
   * página, no el perfil, y las guías dicen que antes hay que acceder.
   */
  requiereAcceso?: boolean;
  /** Qué contraseña usar cuando la página no la lleva. */
  notaContrasena?: ReactNode;
}

export function ConfigurarDispositivos(props: ConfigurarDispositivosProps) {
  const detectado = useMemo(destinoDetectado, []);
  const [elegido, setElegido] = useState<Destino>(detectado);
  const tarjeta = useRef<HTMLElement>(null);
  const enMovil = detectado === 'iphone' || detectado === 'android';
  // Sin correo web no se ofrece: su guía solo podría decir que no está.
  const otros = ORDEN.filter((d) => d !== elegido && (d !== 'correoweb' || props.conexion.webmailUrl));

  function elegir(d: Destino) {
    setElegido(d);
    // La guía nueva sustituye a la anterior en la misma tarjeta: se lleva la
    // vista y el foco a su título para que se note el cambio.
    requestAnimationFrame(() => {
      tarjeta.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      tarjeta.current?.querySelector<HTMLElement>('h2')?.focus();
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)] lg:items-start">
        <section
          ref={tarjeta}
          aria-live="polite"
          className="hoja-panel min-w-0 scroll-mt-4 rounded-2xl border border-regla bg-hoja p-5 sm:p-6"
        >
          <Guia destino={elegido} detectado={detectado} {...props} />
        </section>

        {/* En el ordenador, al lado: el móvil se configura escaneando. En el
            propio móvil no se puede escanear la pantalla: no se muestra. */}
        {!enMovil && (
          <section className="hoja-panel flex flex-col items-center gap-3 rounded-2xl border border-regla bg-hoja p-5 text-center sm:p-6">
            <p className="rotulo">En tu móvil</p>
            <h2 className="titular text-xl text-tinta">Escanea con la cámara</h2>
            <p className="max-w-[44ch] text-base text-tinta-2">
              {props.requiereAcceso
                ? 'Se abrirá «Mi buzón» en el móvil. Accede con tu dirección y tu contraseña y sigue las instrucciones.'
                : 'La página se abrirá en el móvil. Configuración con un perfil en el iPhone y en tres pasos en Android.'}
            </p>
            <QR texto={props.urlPagina} etiqueta="Código QR para abrir esta página en el móvil" />
            <Nota>En el iPhone, ábrela en Safari para poder instalar el perfil.</Nota>
            {props.thunderbirdAndroidQr && (
              <details className="mt-2 w-full rounded-xl border border-regla bg-hoja-2 px-4 py-3 text-left">
                <summary className="cursor-pointer list-none text-base font-medium text-tinta marker:hidden">
                  ¿Usas Thunderbird en Android?
                </summary>
                <div className="mt-3 flex flex-col items-center gap-3 text-center">
                  <QR texto={props.thunderbirdAndroidQr} etiqueta="Código QR de importación para Thunderbird en Android" />
                  <Nota>
                    En Thunderbird, pulsa <Ui>Importar ajustes</Ui> y después <Ui>Escanear código QR</Ui>. El código contiene la cuenta, sin la contraseña.
                  </Nota>
                </div>
              </details>
            )}
          </section>
        )}
      </div>

      <nav aria-label="Otros dispositivos" className="flex flex-col gap-2">
        <h2 className="rotulo">¿Otro dispositivo?</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {otros.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => elegir(d)}
              className="flex min-h-campo items-center gap-2.5 rounded-lg border border-regla-fuerte bg-hoja px-3.5 text-left
                text-base font-medium text-tinta shadow-boton transition-colors duration-100 hover:bg-hoja-2
                active:translate-y-px"
            >
              <Icono nombre={ROTULOS[d].icono} className="h-5 w-5 text-tinta-2" />
              {ROTULOS[d].nombre}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

/* --------------------------------- Guías ----------------------------------- */

type PropsGuia = ConfigurarDispositivosProps & { destino: Destino; detectado: Destino };

function Guia(props: PropsGuia) {
  switch (props.destino) {
    case 'iphone':
      return <GuiaIphone {...props} />;
    case 'android':
      return <GuiaAndroid {...props} />;
    case 'mac':
      return <GuiaMac {...props} />;
    case 'outlook':
      return <GuiaOutlook {...props} />;
    case 'correoweb':
      return <GuiaCorreoWeb {...props} />;
    default:
      return <GuiaOrdenador {...props} />;
  }
}

/** Cabecera de la guía: icono, contexto pequeño y título enfocable. */
function Cabecera({ icono, contexto, titulo }: { icono: ReactNode; contexto: string; titulo: string }) {
  return (
    <div className="mb-4 flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-hoja-2 text-tinta-2">
          {icono}
        </span>
        <p className="text-sm text-tinta-2">{contexto}</p>
      </div>
      <h2 tabIndex={-1} className="titular text-xl text-tinta focus:outline-none">
        {titulo}
      </h2>
    </div>
  );
}

/** Enlace principal de la guía: el alto de cualquier botón y a todo el ancho en el móvil. */
const BOTON_GRANDE = `${claseEnlaceBoton('principal')} min-h-campo self-stretch rounded-full text-md font-semibold sm:self-start sm:px-8`;
const BOTON_GRANDE_SECUNDARIO = `${claseEnlaceBoton('perfil')} min-h-campo self-stretch rounded-full text-md font-semibold sm:self-start sm:px-8`;

function GuiaIphone(props: PropsGuia) {
  const aqui = props.detectado === 'iphone';
  return (
    <>
      <Cabecera
        icono={<Icono nombre="movil" />}
        contexto={aqui ? 'Se ha detectado un iPhone o iPad' : 'iPhone o iPad, con la app Mail'}
        titulo="Instalación automática"
      />
      <div className="flex flex-col gap-4">
        <p className="max-w-[60ch] text-base text-tinta-2">
          El perfil añade el correo, el calendario y los contactos a la app <strong className="text-tinta">Mail</strong>.{' '}
          {props.perfilIncluyeContrasena ? 'La contraseña ya está incluida.' : 'Durante la instalación, introduce la contraseña del buzón.'}
        </p>
        {!aqui && (
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
            <QR
              texto={props.requiereAcceso ? props.urlPagina : props.appleProfileUrl}
              etiqueta="Código QR para instalar el correo en el iPhone o iPad"
            />
            <Nota>
              {props.requiereAcceso
                ? 'Escanéalo con la cámara del iPhone o iPad, accede a «Mi buzón» y pulsa «Instalar en este iPhone».'
                : 'Escanéalo con la cámara del iPhone o iPad: se abrirá Safari y descargará el perfil.'}
            </Nota>
          </div>
        )}
        <a href={props.appleProfileUrl} className={BOTON_GRANDE}>
          {aqui ? 'Instalar en este iPhone' : 'Descargar el perfil'}
        </a>
        <Pasos>
          <Paso n={1}>
            Pulsa <Ui>Permitir</Ui> y después <Ui>Cerrar</Ui>.
          </Paso>
          <Paso n={2}>
            Abre <Ui>Ajustes</Ui> → <Ui>Perfil descargado</Ui> → <Ui>Instalar</Ui>. Si no aparece, está en Ajustes →
            General → VPN y gestión de dispositivos.
          </Paso>
          {!props.perfilIncluyeContrasena && (
            <Paso n={3}>Escribe la contraseña del buzón cuando se solicite.</Paso>
          )}
        </Pasos>
        <Nota>
          Ábrelo en Safari. Tienes 8 minutos para instalarlo. Si el sistema indica que el perfil «No está verificado», es
          habitual y no impide instalarlo.
        </Nota>
      </div>
    </>
  );
}

function GuiaMac(props: PropsGuia) {
  return (
    <>
      <Cabecera icono={<Icono nombre="ordenador" />} contexto="Mac, con la app Mail" titulo="Instalación con un perfil" />
      <div className="flex flex-col gap-4">
        <p className="max-w-[60ch] text-base text-tinta-2">
          El mismo perfil del iPhone añade el correo, el calendario y los contactos a la app{' '}
          <strong className="text-tinta">Mail</strong> del Mac.
        </p>
        <a href={props.appleProfileUrl} className={BOTON_GRANDE}>
          Descargar el perfil
        </a>
        <Pasos>
          <Paso n={1}>Abre el archivo descargado (normalmente en la carpeta Descargas).</Paso>
          <Paso n={2}>
            Abre <Ui>Ajustes del Sistema</Ui> → <Ui>Perfil descargado</Ui>, haz doble clic en el perfil y pulsa{' '}
            <Ui>Instalar</Ui>. Si no aparece, está en General → Gestión de dispositivos.
          </Paso>
          {!props.perfilIncluyeContrasena && <Paso n={3}>Escribe la contraseña del buzón cuando se solicite.</Paso>}
        </Pasos>
        <Nota>En macOS Sonoma o anteriores, el perfil está en Ajustes del Sistema → Privacidad y seguridad → Perfiles.</Nota>
      </div>
    </>
  );
}

function GuiaAndroid(props: PropsGuia) {
  const aqui = props.detectado === 'android';
  return (
    <>
      <Cabecera
        icono={<LogoThunderbird tamano={32} />}
        contexto="Recomendado: la app Thunderbird, gratuita y sin anuncios"
        titulo={aqui ? 'Configuración en tres pasos' : 'Android con Thunderbird'}
      />
      <Pasos>
        <Paso n={1}>
          <strong className="font-semibold">Instala la app.</strong>
          <div className="mt-2">
            <InsigniaGooglePlay href={FICHAS.thunderbirdAndroid} />
          </div>
        </Paso>
        <Paso n={2}>
          <strong className="font-semibold">Ábrela y escribe tu dirección.</strong> El resto de la configuración es automática.
          <Copiable valor={props.email} />
        </Paso>
        <Paso n={3}>
          <strong className="font-semibold">Pega la contraseña</strong> y pulsa <Ui>Siguiente</Ui>.
          {props.contrasena ? (
            <Copiable valor={props.contrasena} oculto />
          ) : (
            <p className="mt-1 text-sm text-tinta-2">{props.notaContrasena ?? 'La contraseña de tu buzón.'}</p>
          )}
        </Paso>
      </Pasos>

      {props.thunderbirdAndroidQr && (
        <details className="group mt-5 rounded-xl border border-regla bg-hoja-2 px-4 py-3">
          <summary className="cursor-pointer list-none text-base font-medium text-tinta marker:hidden">
            {aqui ? 'Configurar en otro Android' : 'Importar la cuenta con un código QR'}
          </summary>
          <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
            <QR texto={props.thunderbirdAndroidQr} etiqueta="Código QR de importación para Thunderbird en Android" />
            <Nota>
              En Thunderbird, pulsa <Ui>Importar ajustes</Ui> y después <Ui>Escanear código QR</Ui>. El código contiene la cuenta, sin la contraseña. La app te la pedirá al terminar.
            </Nota>
          </div>
        </details>
      )}

      <div className="mt-5 flex flex-col gap-3 rounded-xl border border-regla p-4">
        <h3 className="text-md font-semibold text-tinta">Uso sin instalar una app</h3>
        <p className="max-w-[60ch] text-base text-tinta-2">
          Abre el correo web y, en el menú del navegador (⋮), pulsa <Ui>Añadir a pantalla de inicio</Ui>. El correo se abrirá como una app.
        </p>
        <EnlaceCorreoWeb url={props.conexion.webmailUrl} secundario />
      </div>
      <Nota>
        Gmail y Samsung Email requieren la «Configuración manual», disponible más abajo.
      </Nota>
    </>
  );
}

function GuiaOrdenador(props: PropsGuia) {
  return (
    <>
      <Cabecera
        icono={<LogoThunderbird tamano={32} />}
        contexto={props.detectado === 'ordenador' ? 'En este ordenador' : 'Windows, Mac o Linux'}
        titulo="Thunderbird: configuración automática con tu dirección"
      />
      <div className="flex flex-col gap-4">
        <p className="max-w-[60ch] text-base text-tinta-2">
          Gratuito para Windows, Mac y Linux. También puedes usar Outlook con los datos manuales.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <InsigniaMicrosoftStore href={FICHAS.thunderbirdWindows} />
          <a
            href={FICHAS.thunderbirdDescarga}
            target="_blank"
            rel="noreferrer noopener"
            className={`${claseEnlaceBoton('perfil')} min-h-12 gap-2.5`}
          >
            <LogoThunderbird tamano={24} />
            Descargar desde thunderbird.net
          </a>
        </div>
        <Pasos>
          <Paso n={1}>
            Abre Thunderbird, escribe tu nombre y <span className="valor break-words">{props.email}</span> y pulsa{' '}
            <Ui>Continuar</Ui>.
          </Paso>
          <Paso n={2}>
            Comprueba que aparece IMAP y pulsa <Ui>Continuar</Ui>.
          </Paso>
          <Paso n={3}>
            Escribe la contraseña, pulsa <Ui>Continuar</Ui> y después <Ui>Finalizar</Ui>.
          </Paso>
        </Pasos>
        <Nota>
          Si ya usas Thunderbird: menú → <Ui>Añadir cuenta</Ui> → <Ui>Correo electrónico</Ui>. Si la configuración no se
          detecta, pulsa «Configuración manual» en Thunderbird y copia los datos de la «Configuración manual» de más abajo.
        </Nota>
      </div>
    </>
  );
}

function GuiaOutlook(props: PropsGuia) {
  return (
    <>
      <Cabecera icono={<Icono nombre="sobre" />} contexto="Outlook para Windows o Mac" titulo="Outlook, con los datos manuales" />
      <div className="flex flex-col gap-4">
        <p className="max-w-[60ch] text-base text-tinta-2">
          Outlook no siempre detecta este servidor. Si al escribir la dirección no se configura, elige IMAP y copia los
          datos de la «Configuración manual».
        </p>
        <Pasos>
          <Paso n={1}>
            Abre Configuración → Cuentas → <Ui>Agregar cuenta</Ui> (en Outlook clásico: Archivo → <Ui>Agregar cuenta</Ui>).
          </Paso>
          <Paso n={2}>
            Escribe <span className="valor break-words">{props.email}</span> y pulsa <Ui>Continuar</Ui>.
          </Paso>
          <Paso n={3}>
            Si solicita el tipo de cuenta, elige <Ui>IMAP</Ui>. Escribe la contraseña, activa <Ui>Mostrar más</Ui> y completa
            los servidores con los datos manuales.
          </Paso>
        </Pasos>
        <Nota>
          El nuevo Outlook accede al buzón a través de los servidores de Microsoft. Es preferible usar una contraseña de
          aplicación solo para Outlook, que puedes crear{' '}
          {props.requiereAcceso ? 'más abajo, en «Contraseñas de aplicación».' : 'en «Mi buzón».'}
        </Nota>
      </div>
    </>
  );
}

function GuiaCorreoWeb(props: PropsGuia) {
  return (
    <>
      <Cabecera icono={<Icono nombre="navegador" />} contexto="Sin instalación" titulo="Tu correo en el navegador" />
      <div className="flex flex-col gap-4">
        <p className="max-w-[60ch] text-base text-tinta-2">
          Lee y envía correo desde cualquier navegador con tu dirección y tu contraseña. En el móvil puedes añadirlo a la
          pantalla de inicio desde el menú del navegador.
        </p>
        <EnlaceCorreoWeb url={props.conexion.webmailUrl} />
      </div>
    </>
  );
}

/* ------------------------------ Piezas comunes ------------------------------ */

/** Valor que el titular tiene que escribir en otra app: grande y con su botón de copiar. */
function Copiable({ valor, oculto = false }: { valor: string; oculto?: boolean }) {
  return (
    // El botón va debajo del valor: así una dirección larga cabe en una línea
    // en el móvil en vez de partirse junto al botón (revisión de Diseño).
    <div className="mt-2 flex flex-col items-start gap-2 rounded-xl bg-hoja-2 px-3.5 py-3">
      <span
        className={`w-full min-w-0 text-base font-semibold text-tinta ${oculto ? 'whitespace-nowrap tracking-widest' : '[overflow-wrap:anywhere]'}`}
        aria-label={oculto ? 'Contraseña oculta' : undefined}
      >
        {oculto ? '•'.repeat(Math.min(valor.length, 10)) : valor}
      </span>
      <BotonCopiarTactil texto={valor} rotulo={oculto ? 'Copiar la contraseña' : 'Copiar la dirección'} />
    </div>
  );
}

/** Abre el correo web en otra pestaña; sin dirección, se explica en vez de un botón muerto. */
export function EnlaceCorreoWeb({ url, secundario = false }: { url: string; secundario?: boolean }) {
  if (!url) {
    return <Nota>El correo web no está disponible. Consulta a quien administra tu correo.</Nota>;
  }
  return (
    <a href={url} target="_blank" rel="noreferrer noopener" className={secundario ? BOTON_GRANDE_SECUNDARIO : BOTON_GRANDE}>
      Accede a tu correo
    </a>
  );
}
