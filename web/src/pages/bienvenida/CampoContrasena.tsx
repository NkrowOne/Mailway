import { forwardRef, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { claseControl, FieldWrap } from '../../ui/Field';

/*
  Campo de contraseña con el botón de mostrarla dentro del propio control.
  El `Input` del kit no admite nada dentro del campo, así que se monta sobre
  `FieldWrap` (misma etiqueta, ayuda y error) con la misma clase de
  control. Mostrarla evita la mayoría de los «no coinciden» al escribir en el
  móvil, que es donde suele abrirse el enlace.
*/

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  help?: string;
  error?: string;
  visible: boolean;
  onAlternar: () => void;
}

export const CampoContrasena = forwardRef<HTMLInputElement, Props>(function CampoContrasena(
  { label, help, error, visible, onAlternar, ...rest },
  ref,
) {
  return (
    <FieldWrap label={label} help={help} error={error}>
      {(id, describedBy) => (
        <div className="relative">
          <input
            ref={ref}
            id={id}
            type={visible ? 'text' : 'password'}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={`${claseControl} !pr-12`}
            {...rest}
          />
          {/* Rótulo fijo y estado en aria-pressed: un botón que cambia de
              nombre y de estado a la vez se anuncia de forma confusa. */}
          <button
            type="button"
            onClick={onAlternar}
            aria-label="Mostrar la contraseña"
            aria-pressed={visible}
            aria-controls={id}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-tinta-3
              transition-colors duration-100 hover:text-tinta"
          >
            {visible ? (
              <EyeOff className="h-[1.125rem] w-[1.125rem]" strokeWidth={1.75} aria-hidden />
            ) : (
              <Eye className="h-[1.125rem] w-[1.125rem]" strokeWidth={1.75} aria-hidden />
            )}
          </button>
        </div>
      )}
    </FieldWrap>
  );
});
