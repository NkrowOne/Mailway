import type { ReactNode } from 'react';
import { IlustracionBuzon } from '../../components/Portadas';
import { Logotipo } from '../../ui/kit';

/**
 * Pantalla de acceso del titular: tarjeta centrada con un ordenador y un
 * móvil encima, sobre el papel de la marca. Muy distinta de la del
 * panel (dos columnas), porque viven en la misma dirección. La comparten
 * «Mi buzón» y el paso al correo web con llave de acceso. Vive aparte de
 * comun.tsx para que el panel, que usa piezas de allí, no cargue la ilustración.
 */
export function MarcoAccesoPortal({
  children,
  pie,
}: {
  children: ReactNode;
  /** Notas bajo la tarjeta, centradas y en pequeño. */
  pie?: ReactNode;
}) {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-mesa px-4 py-10">
      <div className="relative w-full max-w-[26rem] animate-aparecer">
        <div className="mb-5 flex justify-center">
          <Logotipo tamano="grande" />
        </div>
        <section className="hoja-panel overflow-hidden rounded-3xl border border-regla bg-hoja">
          <div className="flex justify-center bg-marca-claro px-6 pb-2 pt-7">
            <IlustracionBuzon className="h-auto w-[15rem] max-w-full" />
          </div>
          {children}
        </section>
        {pie && <div className="mt-5 flex flex-col gap-2 text-center text-sm text-tinta-3">{pie}</div>}
      </div>
    </div>
  );
}
