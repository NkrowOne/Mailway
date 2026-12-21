import { getSetting, setSetting } from '../modules/settings';
import type { EngineApi, EngineSerie } from './types';

/**
 * Última API del motor que se ha llegado a saber (rest015, jmap016 o demo;
 * jmap016 es Stalwart 0.16 o 1.x, que se gestionan igual),
 * para lo que necesita la versión sin poder esperar al motor: las rutas que
 * Traefik consulta cada pocos segundos (/api/traefik/config) y el cálculo de
 * lo que hay que aplicar en Bulwark. Se anota cada vez que alguien la
 * pregunta a través del motor de las rutas (engine/protegido.ts), así que el
 * vigilante, que hace ping al motor cada minuto, la mantiene al día: si el
 * motor vuelve a 0.15, los webmail del correo web nuevo vuelven a Roundcube
 * en cuanto se nota. Se guarda en la base para que un reinicio del panel no
 * los mande a Roundcube hasta la primera consulta.
 */

const AJUSTE = 'engine_api_last';
const VALIDAS: readonly EngineApi[] = ['rest015', 'jmap016', 'demo'];

/** undefined = aún no se ha leído de la base en este proceso. */
let enMemoria: EngineApi | null | undefined;

export function anotarApiDelMotor(api: EngineApi): void {
  if (!VALIDAS.includes(api) || enMemoria === api) return;
  enMemoria = api;
  // Solo cuando cambia: se pregunta a menudo y no hace falta escribir cada vez.
  if (getSetting(AJUSTE) !== api) setSetting(AJUSTE, api);
}

export function ultimaApiDelMotor(): EngineApi | null {
  if (enMemoria === undefined) {
    const guardada = getSetting(AJUSTE);
    enMemoria = VALIDAS.includes(guardada as EngineApi) ? (guardada as EngineApi) : null;
  }
  return enMemoria;
}

/**
 * Última serie del motor que se ha llegado a saber (0.15, 0.16, 1 o demo),
 * por el mismo camino que la API. Solo informa: lo que se enseña de la
 * versión cuando no hay que esperar al motor. Con la API `jmap016` puede ser
 * 0.16 o 1.x; el panel no hace nada distinto por ella (lo traduce el driver).
 */
const AJUSTE_SERIE = 'engine_serie_last';
const SERIES: readonly EngineSerie[] = ['0.15', '0.16', '1', 'demo'];

let serieEnMemoria: EngineSerie | null | undefined;

export function anotarSerieDelMotor(serie: EngineSerie): void {
  if (!SERIES.includes(serie) || serieEnMemoria === serie) return;
  serieEnMemoria = serie;
  if (getSetting(AJUSTE_SERIE) !== serie) setSetting(AJUSTE_SERIE, serie);
}

export function ultimaSerieDelMotor(): EngineSerie | null {
  if (serieEnMemoria === undefined) {
    const guardada = getSetting(AJUSTE_SERIE);
    serieEnMemoria = SERIES.includes(guardada as EngineSerie) ? (guardada as EngineSerie) : null;
  }
  return serieEnMemoria;
}

/**
 * Nombre del motor para los textos del panel y de la terminal. Con la API
 * `jmap016` y sin la serie (el motor no ha respondido) se dice 0.16 o 1.x:
 * no se puede saber cuál sin preguntarle.
 */
export function nombreDelMotor(api: EngineApi, serie?: EngineSerie | null): string {
  if (api === 'rest015') return 'Stalwart 0.15 (API REST)';
  if (api === 'demo') return 'el motor de demostración';
  if (serie === '1') return 'Stalwart 1.x (JMAP)';
  if (serie === '0.16') return 'Stalwart 0.16 (JMAP)';
  return 'Stalwart 0.16 o 1.x (JMAP)';
}

/** Solo para las pruebas: olvida lo anotado (en memoria y en la base). */
export function olvidarApiDelMotorParaPruebas(): void {
  enMemoria = undefined;
  serieEnMemoria = undefined;
  setSetting(AJUSTE, '');
  setSetting(AJUSTE_SERIE, '');
}
