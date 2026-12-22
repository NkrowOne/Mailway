import { Button } from '../ui/Button';
import { Dialogo } from '../ui/kit';

/**
 * Pie de una lista de credenciales con las revocadas plegadas: enseñarlas y
 * quitarlas todas de una vez. Lo comparten las claves de API, los tokens de
 * gestión y las contraseñas de aplicación.
 */
export function PieRevocadas({
  genero,
  total,
  abierto,
  onAlternar,
  onEliminarTodas,
  claseBoton,
}: {
  /** Claves y contraseñas («las revocadas») o tokens («los revocados»). */
  genero: 'f' | 'm';
  total: number;
  abierto: boolean;
  onAlternar: () => void;
  onEliminarTodas: () => void;
  claseBoton?: string;
}) {
  const nombre = genero === 'f' ? 'las revocadas' : 'los revocados';
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-regla px-4 py-2.5">
      <Button variant="plano" className={claseBoton} aria-expanded={abierto} onClick={onAlternar}>
        {abierto ? `Ocultar ${nombre}` : `Mostrar ${nombre} (${total})`}
      </Button>
      {abierto && total > 1 && (
        <Button variant="peligro" className={claseBoton} onClick={onEliminarTodas}>
          Eliminar {nombre}
        </Button>
      )}
    </div>
  );
}

/** Confirmación para quitar de la lista una o varias credenciales ya revocadas. */
export function DialogoEliminarRevocadas<T>({
  elementos,
  titulo,
  texto,
  ocupado,
  onCancelar,
  onEliminar,
}: {
  elementos: T[] | null;
  titulo: (n: number) => string;
  texto: (n: number) => string;
  ocupado: boolean;
  onCancelar: () => void;
  onEliminar: (elementos: T[]) => void;
}) {
  const n = elementos?.length ?? 1;
  return (
    <Dialogo open={elementos !== null} onClose={onCancelar} title={titulo(n)}>
      {elementos && (
        <div className="flex flex-col gap-4">
          <p className="text-base text-tinta-2">{texto(n)}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="plano" onClick={onCancelar}>
              Cancelar
            </Button>
            <Button variant="peligro" busy={ocupado} onClick={() => onEliminar(elementos)}>
              Eliminar
            </Button>
          </div>
        </div>
      )}
    </Dialogo>
  );
}
