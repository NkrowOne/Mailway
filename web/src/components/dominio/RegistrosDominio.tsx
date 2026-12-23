import { useRef, type ReactNode } from 'react';
import type { CheckStatus, DnsCheck } from '../../lib/api';
import type { RegistroPropiedad } from '../../lib/cloudflare';
import { Button } from '../../ui/Button';
import { BotonCopiar, Hoja, MarcaFondo, Muestra, type Veredicto } from '../../ui/kit';

/*
  Piezas de la ficha del dominio que también usa la puesta en marcha del
  cliente: cada registro DNS con el valor que hay que crear y lo que el DNS
  devuelve ahora, y el TXT que prueba la propiedad. Viven aquí para que la
  ficha y el asistente enseñen exactamente lo mismo.

  Cada registro DNS es una MEDICIÓN: `expected` es el valor de referencia,
  `found` es el valor medido y el estado es el veredicto.
*/

export const veredictoDe: Record<CheckStatus, Veredicto> = {
  ok: 'normal',
  missing: 'fuera',
  mismatch: 'fuera',
  unknown: 'sin-dato',
};

export const etiquetaDe: Record<CheckStatus, string> = {
  ok: 'Correcto',
  missing: 'Falta',
  mismatch: 'No coincide',
  unknown: 'Sin datos',
};

/** Orden de lectura del informe: primero lo que reclama una acción. */
const prioridad: Record<Veredicto, number> = { fuera: 0, vigilar: 1, 'sin-dato': 2, normal: 3 };

export function porVeredicto(checks: DnsCheck[]): DnsCheck[] {
  return [...checks].sort(
    (a, b) => prioridad[veredictoDe[a.status]] - prioridad[veredictoDe[b.status]],
  );
}

/**
 * MTA-STS y TLS-RPT endurecen la entrega pero exigen publicar una política:
 * se miden aparte para que no cuenten como autoconfiguración pendiente.
 */
export function esEndurecimiento(check: DnsCheck): boolean {
  return (
    check.id.startsWith('mtasts:') ||
    check.id.startsWith('tlsrpt:') ||
    check.name.startsWith('mta-sts.') ||
    check.name.startsWith('_mta-sts.') ||
    check.name.startsWith('_smtp._tls.')
  );
}

/** Los valores largos (claves DKIM) se parten; en móvil nunca se desplaza en horizontal. */
const partible = 'block break-all';

/**
 * Los datos de un registro, cada uno con su botón: el proveedor de DNS pide el
 * nombre y el valor en dos casillas distintas.
 */
export function DatosRegistro({ tipo, nombre, valor }: { tipo?: string; nombre: string; valor: string }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-1.5">
      {tipo && (
        <>
          <dt className="rotulo sm:pt-px">Tipo</dt>
          <dd className="codigo min-w-0 text-sm text-tinta">{tipo}</dd>
        </>
      )}
      <DatoCopiable rotulo="Nombre" sobre="el nombre" texto={nombre} />
      <DatoCopiable rotulo="Valor" sobre="el valor" texto={valor} />
    </dl>
  );
}

function DatoCopiable({ rotulo, sobre, texto }: { rotulo: string; sobre: string; texto: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <>
      <dt className="rotulo mt-1 sm:mt-0 sm:pt-[5px]">{rotulo}</dt>
      <dd className="flex min-w-0 items-start gap-3">
        <span ref={ref} className={`codigo min-w-0 grow pt-1 text-sm text-tinta ${partible}`}>
          {texto}
        </span>
        <BotonCopiar text={texto} sobre={sobre} objetivo={ref} />
      </dd>
    </>
  );
}

/** El TXT de verificación, para copiarlo en el DNS del dominio. */
export function MuestraPropiedad({ registro }: { registro: RegistroPropiedad }) {
  return (
    <Muestra rotulo="Registro TXT de verificación">
      <DatosRegistro tipo={registro.type} nombre={registro.name} valor={registro.content} />
    </Muestra>
  );
}

/**
 * Propiedad pendiente: el TXT que la prueba sin tocar el MX. Sirve para
 * preparar los buzones antes de trasladar el correo desde otro proveedor.
 * La puesta en marcha cambia el título y la explicación (habla a alguien que
 * no sabe qué es un MX); el registro y la acción son los mismos.
 */
export function BloquePropiedad({
  registro,
  midiendo,
  onVerificar,
  titulo = 'Comprobar la propiedad sin cambiar el MX',
  explicacion,
  pie,
  demo,
}: {
  registro: RegistroPropiedad;
  midiendo: boolean;
  onVerificar: () => void;
  titulo?: string;
  explicacion?: ReactNode;
  pie?: ReactNode;
  /** Solo en una instancia de demostración (MAILWAY_DEMO=1). */
  demo?: { simulando: boolean; onSimular: () => void };
}) {
  return (
    <Hoja
      title={titulo}
      meta="Propiedad pendiente"
      actions={
        <div className="flex flex-wrap gap-2">
          {demo && (
            <Button variant="perfil" busy={demo.simulando} onClick={demo.onSimular}>
              Simular verificación
            </Button>
          )}
          <Button variant="perfil" busy={midiendo} onClick={onVerificar}>
            Verificar
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {demo && (
          <p className="max-w-[75ch] rounded-lg border border-regla bg-hoja-2 px-3 py-2 text-sm text-tinta-2">
            Instancia de demostración: «Simular verificación» da por comprobada la propiedad sin
            consultar el DNS, para poder crear buzones y alias. Al iniciar el panel sin el modo
            demostración, la propiedad simulada vuelve a quedar pendiente.
          </p>
        )}
        <div className="max-w-[75ch] text-base text-tinta-2">
          {explicacion ?? (
            <p>
              Antes de crear buzones o alias hay que comprobar que el dominio es tuyo. Queda
              comprobado en cuanto el registro MX apunta a este servidor. Si el correo del dominio
              todavía llega a otro proveedor (por ejemplo, para preparar los buzones antes del
              traslado), crea este registro TXT y pulsa «Verificar». El TXT no cambia dónde se recibe
              el correo: mientras el MX apunte al proveedor actual, todo el correo del dominio, también
              el que se envíe desde este servidor, sigue llegando allí.
            </p>
          )}
        </div>
        <MuestraPropiedad registro={registro} />
        {pie ?? (
          <p className="max-w-[75ch] text-sm text-tinta-3">
            Si el DNS del dominio está en Cloudflare, «Revisar cambios» en la configuración automática
            lo crea junto con el resto de registros. La propiedad se revisa en cada comprobación del DNS.
          </p>
        )}
      </div>
    </Hoja>
  );
}

/**
 * Una medición: el valor de referencia que hay que crear (lo que el usuario
 * se lleva a su proveedor) y, debajo, lo que el DNS devuelve ahora.
 */
export function RegistroMedido({
  check,
  recien,
  accion,
}: {
  check: DnsCheck;
  recien: boolean;
  /** Acción que resuelve el registro desde la propia fila (p. ej. generar la clave DKIM). */
  accion?: ReactNode;
}) {
  const veredicto = veredictoDe[check.status];
  const fuera = veredicto === 'fuera';

  return (
    <li className={`regla-fila px-4 py-3.5 last:border-b-0 ${fuera ? 'fila-fuera' : ''}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
        <h3 className="min-w-0 basis-full text-base font-medium text-tinta sm:basis-0 sm:grow">
          {check.label}
        </h3>
        <span className="rotulo shrink-0">{check.type}</span>
        <span className={`ml-auto shrink-0 sm:ml-0 ${recien ? 'revelar' : ''}`}>
          <MarcaFondo veredicto={veredicto}>{etiquetaDe[check.status]}</MarcaFondo>
        </span>
      </div>

      {check.engineMissing ? (
        // Sin valor que copiar: el motor todavía no ha generado el registro.
        <p className="mt-2.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="rotulo shrink-0">Valor que hay que crear</span>
          <span className="text-sm text-tinta-3">pendiente de generar en el servidor de correo</span>
        </p>
      ) : (
        // Con un registro que ya existe y solo hay que completar (el SPF), se
        // copia el valor completo con el que sustituirlo, no el del servidor.
        <Muestra
          rotulo={check.suggested ? 'Sustituye el registro actual por' : 'Valor que hay que crear'}
          className="mt-2.5"
        >
          <DatosRegistro nombre={check.name} valor={check.suggested ?? check.expected} />
        </Muestra>
      )}

      {check.status !== 'ok' && !check.engineMissing && (
        <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="rotulo shrink-0">El DNS devuelve ahora</span>
          <span
            className={`valor min-w-0 basis-full text-sm sm:basis-0 sm:grow ${partible} ${
              check.found ? (fuera ? 'text-fuera' : 'text-tinta-2') : 'text-tinta-3'
            }`}
          >
            {/* null es «no se pudo consultar» aunque el veredicto sea definitivo
                (un MX interno está fuera de rango mida lo que mida el DNS). */}
            {check.found || (check.found === null ? 'no se ha podido consultar' : 'ningún registro')}
          </span>
        </p>
      )}

      <p className="mt-2 max-w-[75ch] text-sm text-tinta-2">{check.help}</p>
      {accion && <div className="mt-2.5">{accion}</div>}
    </li>
  );
}

/**
 * El MX apunta a otro proveedor: el servidor entrega allí lo que se envía a
 * este dominio, igual que el resto de Internet. Explica por qué los buzones
 * de aquí no reciben nada todavía y qué pasa al hacer el cambio.
 */
export function BloqueRecepcionExterna({ dominio, mx }: { dominio: string; mx: string[] }) {
  return (
    <Hoja title="El correo se recibe en otro proveedor" meta="Recepción externa">
      <div className="flex flex-col gap-3">
        <p className="max-w-[75ch] text-base text-tinta-2">
          El registro MX de <span className="valor [overflow-wrap:anywhere]">{dominio}</span> apunta a{' '}
          {mx.length > 0 ? <span className="valor [overflow-wrap:anywhere]">{mx.join(', ')}</span> : 'otro servidor'}, así
          que su correo se recibe allí. Mientras sea así, el correo enviado desde este servidor a
          direcciones de este dominio (otros buzones de este servidor, la web, la API de envío o los
          formularios) también se entrega en ese proveedor, igual que el correo que llega de
          Internet, y los buzones y alias creados aquí no lo reciben. Las respuestas a los mensajes
          que se envíen desde aquí también llegan al proveedor actual.
        </p>
        <p className="max-w-[75ch] text-sm text-tinta-2">
          Hay una excepción: el correo que llega de Internet a un alias de otro dominio de este
          servidor que reenvía a un buzón de este dominio se entrega en el buzón de aquí, no en el
          proveedor actual. Hasta hacer el cambio, revisa esos reenvíos.
        </p>
        <p className="max-w-[75ch] text-sm text-tinta-3">
          Cuando el MX apunte a este servidor, el panel lo detecta en la siguiente comprobación y el
          correo empieza a entregarse en los buzones de aquí. Para adelantarlo, pulsa «Comprobar el
          DNS ahora».
        </p>
      </div>
    </Hoja>
  );
}
