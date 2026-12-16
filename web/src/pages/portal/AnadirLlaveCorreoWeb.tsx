import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { FingerprintPattern, Mail } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError, type SetupStatus } from '../../lib/api';
import {
  codigoAltaValido,
  datosAltaCorreoWeb,
  enlaceWebmailSeguro,
  llavesDisponibles,
  mensajeErrorLlave,
  motivoSinLlaves,
  registrarLlaveCorreoWeb,
  sinMarcaDeAlta,
} from '../../lib/llaves';
import { mensajeError } from '../../lib/portal';
import { Button } from '../../ui/Button';
import { Cargando } from '../../ui/kit';
import { AvisoError, claseEnlaceBoton, TACTIL } from './comun';
import { MarcoAccesoPortal } from './MarcoAcceso';

/*
  Alta de una llave de acceso pedida desde el webmail (Roundcube):
  /mi-buzon/anadir-llave#codigo=…

  El webmail comprueba la contraseña de la sesión y manda aquí al titular con
  un código de un solo uso, válido 10 minutos, que hace de credencial: no
  hace falta acceder a «Mi buzón». La llave queda ligada a esta dirección, la
  misma con la que el webmail ofrece «Usar llave de acceso».
*/

/** Qué hacer con un enlace que ya no sirve: pedir otro desde el correo. */
const TEXTO_PEDIR_OTRO = 'Vuelve a tu correo y pulsa de nuevo «Añadir llave de acceso».';

/** Entrada del estado del historial donde se guarda el código, fuera de la dirección. */
const CLAVE_HISTORIAL = 'mailwayCodigoLlave';

/** Código ya leído en esta carga (el modo estricto de React lee dos veces). */
let codigoLeido: string | null = null;

/**
 * Toma el código del fragmento (`#codigo=…`) y lo quita de la dirección en el
 * acto: así no queda a la vista, en una captura o en un enlace copiado. Se
 * guarda en el estado de esta entrada del historial, que no se ve y sobrevive
 * a una recarga de la página (el código vale hasta que se usa o caduca).
 */
function tomarCodigo(): string | null {
  const fragmento = window.location.hash.replace(/^#/, '');
  if (fragmento) {
    const codigo = codigoAltaValido(new URLSearchParams(fragmento).get('codigo'));
    const estado: Record<string, unknown> = { ...(window.history.state ?? {}) };
    if (codigo) estado[CLAVE_HISTORIAL] = codigo;
    else delete estado[CLAVE_HISTORIAL];
    window.history.replaceState(estado, '', `${window.location.pathname}${window.location.search}`);
    codigoLeido = codigo;
    return codigo;
  }
  if (codigoLeido) return codigoLeido;
  const guardado: unknown = window.history.state?.[CLAVE_HISTORIAL];
  return codigoAltaValido(typeof guardado === 'string' ? guardado : null);
}

/** Usado o caducado: que una recarga no lo vuelva a intentar. */
function olvidarCodigo(): void {
  codigoLeido = null;
  const estado: Record<string, unknown> = { ...(window.history.state ?? {}) };
  if (!(CLAVE_HISTORIAL in estado)) return;
  delete estado[CLAVE_HISTORIAL];
  window.history.replaceState(estado, '', window.location.href);
}

/** El servidor ya no acepta el código: caducado, usado o buzón dado de baja. */
function esEnlaceNoValido(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'passkey_enrol_invalid';
}

export default function AnadirLlaveCorreoWeb() {
  const [codigo] = useState(tomarCodigo);
  const [disponible] = useState(llavesDisponibles);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  // La marca de la instancia, para que el titular reconozca a su proveedor.
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: () => api.get<SetupStatus>('/api/setup/status'),
    retry: false,
  });
  const marca = setup.data?.instance?.brandName || 'Correo';

  useEffect(() => {
    document.title = 'Añadir llave de acceso';
  }, []);

  const datos = useQuery({
    queryKey: ['llave-alta-datos', codigo],
    queryFn: async () => {
      try {
        return await datosAltaCorreoWeb(codigo ?? '');
      } catch (err) {
        if (esEnlaceNoValido(err)) olvidarCodigo();
        throw err;
      }
    },
    enabled: codigo !== null,
    // Cada código no válido cuenta como un fallo en el límite del servidor.
    retry: false,
    staleTime: Infinity,
  });

  const alta = useMutation({
    mutationFn: () => registrarLlaveCorreoWeb(codigo ?? ''),
    onSuccess: () => olvidarCodigo(),
    onError: (err) => {
      if (esEnlaceNoValido(err)) olvidarCodigo();
    },
  });

  // El botón pulsado desaparece al terminar: el foco pasa al título del
  // resultado para que el lector de pantalla lo lea y el teclado siga desde ahí.
  const caducado = alta.isError && esEnlaceNoValido(alta.error);
  useEffect(() => {
    if (alta.isSuccess || caducado) tituloRef.current?.focus();
  }, [alta.isSuccess, caducado]);

  const pie = (
    <p>
      También puedes añadir llaves de acceso en{' '}
      <a href="/mi-buzon" className="font-medium text-petroleo underline underline-offset-2 hover:text-tinta">
        «Mi buzón»
      </a>
      , después de acceder con tu dirección y tu contraseña.
    </p>
  );

  // Sin código (o con uno mal formado) no se pregunta al servidor.
  if (codigo === null) {
    return (
      <Marco marca={marca} pie={pie}>
        <Encabezado tituloRef={tituloRef} titulo="El enlace no es válido">
          {TEXTO_PEDIR_OTRO}
        </Encabezado>
      </Marco>
    );
  }

  if (datos.isPending) {
    return (
      <Marco marca={marca} pie={pie}>
        <Cargando label="Comprobando el enlace…" />
      </Marco>
    );
  }

  if (datos.isError) {
    if (esEnlaceNoValido(datos.error)) {
      return (
        <Marco marca={marca} pie={pie}>
          <Encabezado tituloRef={tituloRef} titulo="El enlace no es válido">
            {datos.error.message}
          </Encabezado>
        </Marco>
      );
    }
    // Abierto en otra dirección: el servidor dice en cuál sirve; repetir no cambia nada.
    if (datos.error instanceof ApiError && datos.error.code === 'passkey_host') {
      return (
        <Marco marca={marca} pie={pie}>
          <Encabezado tituloRef={tituloRef} titulo="Añadir llave de acceso">
            {datos.error.message}
          </Encabezado>
        </Marco>
      );
    }
    return (
      <Marco marca={marca} pie={pie}>
        <Encabezado tituloRef={tituloRef} titulo="Añadir llave de acceso" />
        <AvisoError onRetry={() => void datos.refetch()} retrying={datos.isFetching}>
          {mensajeError(datos.error, 'No se ha podido comprobar el enlace. Comprueba la conexión y vuelve a intentarlo.')}
        </AvisoError>
      </Marco>
    );
  }

  const { email } = datos.data;
  // Con la marca, el webmail anuncia al volver que se ha añadido la llave:
  // solo para el éxito. Volver sin añadirla va sin ella.
  const webmailAlta = enlaceWebmailSeguro(alta.data?.webmail ?? datos.data.webmail);
  const webmailVolver = webmailAlta ? sinMarcaDeAlta(webmailAlta) : null;

  if (alta.isSuccess) {
    return (
      <Marco marca={marca} pie={pie}>
        <Encabezado tituloRef={tituloRef} titulo="Se ha añadido la llave de acceso">
          La próxima vez, pulsa «Usar llave de acceso» en la pantalla de acceso de tu correo.
        </Encabezado>
        {webmailAlta && (
          <a href={webmailAlta} className={`${claseEnlaceBoton('principal')} w-full`}>
            Volver a tu correo
          </a>
        )}
      </Marco>
    );
  }

  if (caducado) {
    return (
      <Marco marca={marca} pie={pie}>
        <Encabezado tituloRef={tituloRef} titulo="El enlace no es válido">
          {alta.error instanceof ApiError ? alta.error.message : TEXTO_PEDIR_OTRO}
        </Encabezado>
        {webmailVolver && (
          <a href={webmailVolver} className={`${claseEnlaceBoton('principal')} w-full`}>
            Volver a tu correo
          </a>
        )}
      </Marco>
    );
  }

  return (
    <Marco marca={marca} pie={pie}>
      <Encabezado tituloRef={tituloRef} titulo="Accede sin contraseña" distintivo>
        Añade una llave de acceso para{' '}
        <span className="font-medium text-tinta [overflow-wrap:anywhere]">{email}</span> y accede a tu correo con la
        huella, la cara o el PIN de tu dispositivo.
      </Encabezado>

      {disponible ? (
        // Un clic de verdad: Safari no deja crear la llave sin un gesto de la persona.
        <Button
          type="button"
          variant="principal"
          busy={alta.isPending}
          onClick={() => alta.mutate()}
          className={`w-full ${TACTIL}`}
        >
          {!alta.isPending && <FingerprintPattern className="h-4 w-4" aria-hidden />}
          Añadir llave de acceso
        </Button>
      ) : (
        <p className="text-center text-base text-tinta-2">{motivoSinLlaves()}</p>
      )}
      {/* Cancelar el diálogo del navegador no gasta el código: se puede repetir. */}
      {alta.isError && <AvisoError>{mensajeErrorLlave(alta.error, 'registrar')}</AvisoError>}

      {webmailVolver && (
        <a href={webmailVolver} className={`${claseEnlaceBoton('perfil')} w-full`}>
          Volver a tu correo
        </a>
      )}
    </Marco>
  );
}

/** Tarjeta de acceso del titular con el relleno de sus pantallas. */
function Marco({ marca, pie, children }: { marca: string; pie: ReactNode; children: ReactNode }) {
  return (
    <MarcoAccesoPortal marca={marca} pie={pie}>
      <div className="flex flex-col gap-4 px-5 pb-7 pt-4 sm:px-8">{children}</div>
    </MarcoAccesoPortal>
  );
}

/** Título centrado (enfocable, para llevar el foco al resultado) y su explicación. */
function Encabezado({
  titulo,
  tituloRef,
  distintivo = false,
  children,
}: {
  titulo: string;
  tituloRef: RefObject<HTMLHeadingElement>;
  /** El distintivo «Tu correo» de las pantallas de acceso del titular. */
  distintivo?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="text-center">
      {distintivo && (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-petroleo-claro px-2.5 py-1 text-sm font-semibold text-petroleo">
          <Mail className="h-4 w-4" aria-hidden />
          Tu correo
        </span>
      )}
      <h1
        ref={tituloRef}
        tabIndex={-1}
        className={`text-2xl font-semibold text-tinta focus:outline-none ${distintivo ? 'mt-3' : ''}`}
      >
        {titulo}
      </h1>
      {children && <p className="mt-1 text-base text-tinta-2">{children}</p>}
    </div>
  );
}
