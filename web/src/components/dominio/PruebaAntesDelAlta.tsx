import type { RegistroPropiedad } from '../../lib/cloudflare';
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
