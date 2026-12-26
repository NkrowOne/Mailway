import { useAspecto, type Aspecto } from '../lib/tema';
import { Select } from '../ui/Field';
import { Hoja } from '../ui/kit';

/** Claro, oscuro o el del dispositivo. El botón del menú solo alterna: aquí se vuelve al automático. */
export function AjusteAspecto() {
  const [aspecto, setAspecto] = useAspecto();
  return (
    <Hoja title="Aspecto">
      <Select
        label="Aspecto del panel"
        help="Se recuerda en este navegador."
        value={aspecto}
        onChange={(e) => setAspecto(e.target.value as Aspecto)}
      >
        <option value="dispositivo">Automático, el del dispositivo</option>
        <option value="claro">Claro</option>
        <option value="noche">Oscuro</option>
      </Select>
    </Hoja>
  );
}
