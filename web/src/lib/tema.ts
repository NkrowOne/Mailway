import { useSyncExternalStore } from 'react';

/** El aspecto que se ve: claro o noche. */
export type Tema = 'claro' | 'noche';
/** Lo elegido: uno de los dos o, de fábrica, el del dispositivo. Se recuerda en este navegador. */
export type Aspecto = Tema | 'dispositivo';

const CLAVE = 'mailway-tema';
/** El color del fondo de la página (--mesa), para la barra del navegador del móvil. Dentro del panel la pone AppShell. */
const FONDO: Record<Tema, string> = { claro: '#f4f4f7', noche: '#131928' };

const oyentes = new Set<() => void>();
const oscuroDelSistema = window.matchMedia('(prefers-color-scheme: dark)');

function leerAspecto(): Aspecto {
  // Con el almacenamiento bloqueado, el navegador lanza un error: manda el dispositivo.
  try {
    const v = localStorage.getItem(CLAVE);
    return v === 'claro' || v === 'noche' ? v : 'dispositivo';
  } catch {
    return 'dispositivo';
  }
}

let aspecto = leerAspecto();
const temaVisible = (): Tema => (aspecto !== 'dispositivo' ? aspecto : oscuroDelSistema.matches ? 'noche' : 'claro');

function pintar(): void {
  const tema = temaVisible();
  document.documentElement.dataset.tema = tema;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', FONDO[tema]);
  for (const o of oyentes) o();
}

/** Antes de pintar nada, para que no se vea el otro aspecto un instante. */
export function aplicarTema(): void {
  pintar();
  oscuroDelSistema.addEventListener('change', pintar);
  // Cambiarlo en una pestaña lo cambia en las demás.
  window.addEventListener('storage', (e) => {
    if (e.key !== CLAVE && e.key !== null) return;
    aspecto = leerAspecto();
    pintar();
  });
}

function cambiar(nuevo: Aspecto): void {
  aspecto = nuevo;
  try {
    if (nuevo === 'dispositivo') localStorage.removeItem(CLAVE);
    else localStorage.setItem(CLAVE, nuevo);
  } catch {
    // Sin almacenamiento, la elección dura lo que dura la pestaña.
  }
  pintar();
}

const suscribir = (o: () => void) => {
  oyentes.add(o);
  return () => void oyentes.delete(o);
};

/** El aspecto que se está viendo y cómo cambiarlo. */
export function useTema(): [Tema, (aspecto: Aspecto) => void] {
  return [useSyncExternalStore(suscribir, temaVisible), cambiar];
}

/** Lo elegido, para el ajuste de «Mi cuenta». */
export function useAspecto(): [Aspecto, (aspecto: Aspecto) => void] {
  return [useSyncExternalStore(suscribir, () => aspecto), cambiar];
}

/** El color del fondo en el aspecto que se ve, para devolver la barra del móvil a su sitio al salir del panel. */
export const colorDeFondo = (): string => FONDO[temaVisible()];
