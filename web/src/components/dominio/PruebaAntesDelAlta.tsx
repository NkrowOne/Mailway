import { useEffect, useRef } from 'react';
import type { RegistroPropiedad } from '../../lib/cloudflare';
import { mensajeFaltaPropiedad } from '../../lib/dominios';
import { AvisoError } from '../../ui/kit';
import { MuestraPropiedad } from './RegistrosDominio';

/**
 * Paso previo al alta de un dominio: el TXT que demuestra que es del cliente.
 * El dominio no existe todavía en ningún sitio, así que aquí no hay ficha a la
 * que volver: el registro es el mismo cada vez que se escribe el dominio.
 */
export function PruebaAntesDelAlta({ dominio, registro }: { dominio: string; registro: RegistroPropiedad }) {
  // En «empresa.es» la parte propia es siempre «_mailway»; con más niveles
  // depende de dónde corte el proveedor, y se dice sin concretar.
  const parte = registro.name.split('.').length === 3 ? '«_mailway»' : 'la primera parte';
  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-[75ch] text-base text-tinta-2 [overflow-wrap:anywhere]">
        Antes de dar de alta <span className="valor font-medium text-tinta">{dominio}</span> es
        necesario comprobar que es tuyo. Añade este registro en su DNS. El correo y la web actuales seguirán
        funcionando igual.
      </p>
      <MuestraPropiedad registro={registro} />
      <p className="max-w-[75ch] text-sm text-tinta-3">
        Los registros se añaden en el panel del proveedor donde gestionas el dominio, en «DNS» o «Zona DNS». Si el
        proveedor añade el dominio al nombre automáticamente, escribe solo {parte}. Puedes cerrar esta página:
        cuando vuelvas a introducir el dominio, aparecerá el mismo registro.
      </p>
    </div>
  );
}

/**
 * Respuesta a «Comprobar» cuando no se da el dominio de alta. Si solo falta el
 * registro va en ámbar: el plazo del proveedor de DNS no es un error.
 */
export function AvisoComprobacion({ causa, texto }: { causa: unknown; texto: string }) {
  const pendiente = mensajeFaltaPropiedad(causa);
  return pendiente ? <AvisoRegistroPendiente texto={pendiente} /> : <AvisoError>{texto}</AvisoError>;
}

export function AvisoRegistroPendiente({ texto }: { texto: string | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // En el móvil aparece debajo del registro, tapado por los botones fijos de la ventana: el margen los salva.
  useEffect(() => ref.current?.scrollIntoView({ block: 'nearest' }), []);
  return (
    <p
      ref={ref}
      role="alert"
      className="revelar scroll-mb-32 rounded-lg border border-[rgb(var(--vigilar)/0.45)] bg-vigilar-fondo px-3 py-2 text-base text-tinta"
    >
      {texto}
    </p>
  );
}
