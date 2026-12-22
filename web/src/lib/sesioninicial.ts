import type { SetupStatus, User } from './api';

export interface SesionInicial {
  setup: SetupStatus;
  me: { user: User };
}

/**
 * Sesión que el servidor incluye en la página (server/src/core/sesioninicial.ts): con ella, la
 * primera vista pide sus datos sin esperar a `/api/setup/status` y `/api/auth/me`. En desarrollo,
 * sin sesión o si no se entiende, null: las consultas de siempre hacen su trabajo.
 */
export function leerSesionInicial(): SesionInicial | null {
  const nodo = document.getElementById('sesion-inicial');
  if (!nodo) return null;
  nodo.remove();
  try {
    const datos = JSON.parse(nodo.textContent ?? '') as Partial<SesionInicial> | null;
    return datos?.setup && datos.me?.user?.id ? (datos as SesionInicial) : null;
  } catch {
    return null;
  }
}
