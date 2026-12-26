import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Button } from './Button';

/** Para una barra de filtros, donde el propio control ya dice qué es: la etiqueta queda para lectores de pantalla. */
type OcultarEtiqueta = 'siempre' | 'escritorio';

interface FieldWrapProps {
  label: string;
  ocultarEtiqueta?: OcultarEtiqueta;
  help?: ReactNode;
  error?: string;
  /** Con el rótulo a la vista, el control va en la ficha (ficha.css) y lleva `claseControl`. */
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

/** Etiqueta + control + ayuda/error, con ids accesibles enlazados. */
export function FieldWrap({ label, ocultarEtiqueta, help, error, children }: FieldWrapProps) {
  const id = useId();
  const helpId = help || error ? `${id}-help` : undefined;
  return (
    <div className={ocultarEtiqueta ? 'flex flex-col gap-1.5' : 'celda'}>
      <label
        htmlFor={id}
        className={ocultarEtiqueta === 'siempre' ? 'sr-only' : `celda__rotulo rotulo ${ocultarEtiqueta ? 'xl:sr-only' : ''}`}
      >
        {label}
      </label>
      {children(id, helpId)}
      {error ? (
        <p id={helpId} className="celda__ayuda text-sm text-fuera">
          {error}
        </p>
      ) : help ? (
        <p id={helpId} className="celda__ayuda text-sm text-tinta-3">
          {help}
        </p>
      ) : null}
    </div>
  );
}

// Control de formulario: borde visible, esquinas suaves y anillo petróleo al
// enfocarlo.
const controlBase =
  'h-campo w-full min-w-0 rounded-lg border border-campo bg-hoja px-[--relleno-campo] text-campo text-tinta shadow-boton ' +
  'placeholder:text-tinta-3 transition duration-150 ' +
  'hover:border-tinta-2 focus:border-[rgb(var(--marca))] focus:outline-none focus:ring-[3px] focus:ring-marca/15 ' +
  'disabled:bg-hoja-2 disabled:opacity-60 ' +
  // Un campo con error lleva el filete del veredicto, no solo el texto de debajo.
  'aria-[invalid=true]:border-[rgb(var(--fuera)/0.6)]';

/** El control dentro de la ficha: sin caja propia, que la pone su celda. */
export const claseControl =
  'celda__control w-full min-w-0 px-[--relleno-campo] text-campo text-tinta placeholder:text-tinta-3 focus:outline-none disabled:opacity-60';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  ocultarEtiqueta?: OcultarEtiqueta;
  help?: ReactNode;
  error?: string;
  mono?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, ocultarEtiqueta, help, error, mono = false, className = '', ...rest },
  ref,
) {
  return (
    <FieldWrap label={label} ocultarEtiqueta={ocultarEtiqueta} help={help} error={error}>
      {(id, describedBy) => (
        <input
          ref={ref}
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={`${ocultarEtiqueta ? controlBase : claseControl} ${mono ? 'codigo text-sm' : ''} ${className}`}
          {...rest}
        />
      )}
    </FieldWrap>
  );
});

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  ocultarEtiqueta?: OcultarEtiqueta;
  help?: ReactNode;
  error?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, ocultarEtiqueta, help, error, className = '', children, ...rest },
  ref,
) {
  return (
    <FieldWrap label={label} ocultarEtiqueta={ocultarEtiqueta} help={help} error={error}>
      {(id, describedBy) => (
        <div className="relative">
          <select
            ref={ref}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            className={`${ocultarEtiqueta ? controlBase : claseControl} appearance-none pr-9 ${className}`}
            {...rest}
          >
            {children}
          </select>
          <svg
            aria-hidden
            viewBox="0 0 12 12"
            className="pointer-events-none absolute right-3 top-1/2 h-3 w-3 -translate-y-1/2 text-tinta-3"
          >
            <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </div>
      )}
    </FieldWrap>
  );
});

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  help?: ReactNode;
  error?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, help, error, className = '', ...rest },
  ref,
) {
  return (
    <FieldWrap label={label} help={help} error={error}>
      {(id, describedBy) => (
        <textarea
          ref={ref}
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={`${claseControl} min-h-16 resize-y ${className}`}
          {...rest}
        />
      )}
    </FieldWrap>
  );
});

interface InputColorProps {
  label: string;
  help?: ReactNode;
  error?: string;
  /** '' (sin color propio), #rgb o #rrggbb; también lo que se esté escribiendo. */
  value: string;
  onChange: (valor: string) => void;
  /** Lo que significa dejarlo vacío («Predeterminado»). */
  placeholder?: string;
  disabled?: boolean;
}

/** #rrggbb para el selector nativo, que no admite #rgb; null si no es un color. */
function colorCompleto(valor: string): string | null {
  const v = valor.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return null;
}

/**
 * Color: la muestra abre el selector del sistema y el campo admite el valor
 * escrito o pegado. Vacío es un valor (sin color propio): la muestra sale
 * tachada en lugar de enseñar un color que no se aplicará, y «Quitar» vuelve
 * a él.
 */
export function InputColor({ label, help, error, value, onChange, placeholder, disabled }: InputColorProps) {
  const color = colorCompleto(value);
  return (
    <FieldWrap label={label} help={help} error={error}>
      {(id, describedBy) => (
        <div className="flex min-w-0 items-center gap-2 px-[--relleno-campo] pb-2">
          <span
            className={`relative h-6 w-8 shrink-0 overflow-hidden rounded-md border border-regla-fuerte shadow-boton
              focus-within:border-[rgb(var(--marca))] focus-within:ring-[3px] focus-within:ring-marca/15
              ${color ? '' : 'bg-hoja-2'} ${disabled ? 'opacity-60' : ''}`}
            style={color ? { backgroundColor: color } : undefined}
          >
            {!color && (
              <svg aria-hidden viewBox="0 0 40 40" className="absolute inset-0 h-full w-full text-tinta-3">
                <path d="M8 32L32 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            )}
            <input
              type="color"
              aria-label={`${label}: elegir en la paleta`}
              value={color ?? '#ffffff'}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value.toLowerCase())}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
            />
          </span>
          <input
            id={id}
            type="text"
            value={value}
            placeholder={placeholder}
            maxLength={7}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange(e.target.value)}
            className={`${claseControl} codigo !px-0 text-sm`}
          />
          {value && (
            <Button
              type="button"
              variant="plano"
              className="-my-1 shrink-0"
              aria-label={`Eliminar ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
              disabled={disabled}
              onClick={() => onChange('')}
            >
              Eliminar
            </Button>
          )}
        </div>
      )}
    </FieldWrap>
  );
}
