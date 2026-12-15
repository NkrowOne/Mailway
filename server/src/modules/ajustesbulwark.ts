import crypto from 'node:crypto';
import { config } from '../config';
import { db } from '../core/db';
import { buzonLockKey, withLock } from '../core/locks';
import { engineConfigured, getEngine } from '../engine';
import { auditSystem } from './audit';
import { avisarAlCambiarUsuario, loginParaMotor } from './direcciones';
import { mantenimientoActivo } from './mantenimiento';
import { bulwarkDisponible } from './webmailmotor';

/*
 * Ajustes y plantillas del correo web nuevo (Bulwark) tras actualizar
 * dispositivos.
 *
 * Bulwark guarda los ajustes de cada usuario, plantillas incluidas, en un
 * fichero cifrado de su volumen cuyo nombre sale del usuario con el que se
 * entra (sha256 de «usuario:servidor»). Cuando el buzón pasa a entrar con su
 * dirección nueva, Bulwark le daría unos ajustes vacíos; en Roundcube los
 * traslada mailway_cuentas. El panel no ve ese volumen, así que los traslada
 * con la API del propio Bulwark, como lo haría el titular entrando con los
 * dos usuarios: con una contraseña de aplicación temporal (se retira al
 * terminar y nunca se guarda) inicia sesión con el usuario anterior, lee sus
 * ajustes, inicia sesión con el nuevo y, si aún no tiene ajustes propios, se
 * los escribe y borra los del anterior. Solo mientras el usuario anterior
 * sigue siendo una dirección del buzón (hasta dar de baja el dominio
 * anterior): sin ella el inicio de sesión fallaría y contaría para el
 * bloqueo automático del motor.
 *
 * Va en segundo plano (ninguna ruta lo espera) salvo en la baja del dominio
 * anterior y en la cancelación del cambio, que quitan esa dirección justo
 * después y esperan antes a que termine (`esperarTrasladosAjustes`).
 */

export type ResultadoTraslado = 'trasladados' | 'sin-ajustes' | 'ya-tenia' | 'omitido';

const LIMITE_PETICION_MS = 10_000;
const ETIQUETA = 'mw-bulwark-ajustes';

/** Mapas de los ajustes de Bulwark con una entrada por cuenta («usuario@servidor»). */
const MAPAS_POR_CUENTA = ['preferredIdentityIds', 'allMailFolderIds', 'hiddenSharedMailAccounts'];

class SesionBulwark {
  private cookies = '';

  constructor(
    private readonly base: string,
    private readonly servidor: string,
    readonly usuario: string,
  ) {}

  private async peticion(metodo: 'GET' | 'POST' | 'DELETE', ruta: string, opciones: { cuerpo?: unknown; cabeceras?: Record<string, string> } = {}) {
    const res = await fetch(`${this.base}${ruta}`, {
      method: metodo,
      headers: {
        Accept: 'application/json',
        ...(opciones.cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookies ? { Cookie: this.cookies } : {}),
        ...opciones.cabeceras,
      },
      body: opciones.cuerpo !== undefined ? JSON.stringify(opciones.cuerpo) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(LIMITE_PETICION_MS),
    });
    const texto = await res.text();
    let datos: unknown = null;
    try {
      datos = texto ? JSON.parse(texto) : null;
    } catch {
      // Sin JSON: el código basta para decidir.
    }
    return { res, datos };
  }

  /** Inicia sesión como lo hace el formulario de acceso (cookies de sesión y de contexto). */
  async iniciar(clave: string): Promise<void> {
    const { res } = await this.peticion('POST', '/api/auth/session', {
      cuerpo: { serverUrl: this.servidor, username: this.usuario, password: clave },
    });
    if (res.status !== 200) throw new Error(`Bulwark no ha aceptado la sesión de ${this.usuario} (HTTP ${res.status}).`);
    this.cookies = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0]!)
      .filter((c) => !c.endsWith('='))
      .join('; ');
  }

  async leer(): Promise<Record<string, unknown> | null> {
    const { res, datos } = await this.peticion('GET', '/api/settings', {
      cabeceras: { 'x-settings-username': this.usuario, 'x-settings-server': this.servidor },
    });
    if (res.status !== 200) throw new Error(`Bulwark no ha dado los ajustes de ${this.usuario} (HTTP ${res.status}).`);
    const ajustes = (datos as { settings?: unknown } | null)?.settings;
    return ajustes && typeof ajustes === 'object' && !Array.isArray(ajustes) ? (ajustes as Record<string, unknown>) : null;
  }

  async escribir(ajustes: Record<string, unknown>): Promise<void> {
    const { res } = await this.peticion('POST', '/api/settings', {
      cuerpo: { username: this.usuario, serverUrl: this.servidor, settings: ajustes },
    });
    if (res.status !== 200) throw new Error(`Bulwark no ha guardado los ajustes de ${this.usuario} (HTTP ${res.status}).`);
  }

  async borrar(): Promise<void> {
    const { res } = await this.peticion('DELETE', '/api/settings', {
      cuerpo: { username: this.usuario, serverUrl: this.servidor },
    });
    if (res.status !== 200) throw new Error(`Bulwark no ha borrado los ajustes de ${this.usuario} (HTTP ${res.status}).`);
  }
}

/**
 * Los ajustes del usuario anterior, con lo que Bulwark guarda por cuenta
 * («usuario@servidor»: remitente predeterminado, carpetas…) pasado al nuevo.
 */
export function ajustesParaUsuarioNuevo(
  ajustes: Record<string, unknown>,
  servidor: string,
  de: string,
  a: string,
): Record<string, unknown> {
  let host: string;
  try {
    host = new URL(servidor).hostname;
  } catch {
    return { ...ajustes };
  }
  const copia: Record<string, unknown> = { ...ajustes };
  // La clave lleva el usuario tal como se escribió al entrar: se compara sin
  // mayúsculas.
  const anterior = `${de}@${host}`.toLowerCase();
  const nuevo = `${a}@${host}`.toLowerCase();
  for (const clave of MAPAS_POR_CUENTA) {
    const mapa = copia[clave];
    if (!mapa || typeof mapa !== 'object' || Array.isArray(mapa)) continue;
    const entradas = Object.entries(mapa as Record<string, unknown>);
    if (entradas.some(([k]) => k.toLowerCase() === nuevo)) continue;
    const i = entradas.findIndex(([k]) => k.toLowerCase() === anterior);
    if (i < 0) continue;
    entradas[i] = [`${a}@${host}`, entradas[i]![1]];
    copia[clave] = Object.fromEntries(entradas);
  }
  // Las suscripciones a calendarios recuerdan su dueño (servidor|usuario, en
  // minúsculas).
  const servidorNormal = servidor.replace(/\/+$/, '').toLowerCase();
  const duenoAnterior = `${servidorNormal}|${de.toLowerCase()}`;
  const duenoNuevo = `${servidorNormal}|${a.toLowerCase()}`;
  if (Array.isArray(copia.icalSubscriptions)) {
    copia.icalSubscriptions = copia.icalSubscriptions.map((s) =>
      s && typeof s === 'object' && (s as { owner?: unknown }).owner === duenoAnterior ? { ...s, owner: duenoNuevo } : s,
    );
  }
  return copia;
}

/** Servidor JMAP con el que entran los navegadores (la clave de los ajustes), o null si no sincroniza. */
async function servidorDeBulwark(base: string): Promise<string | null> {
  const res = await fetch(`${base}/api/config`, {
    headers: { Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(LIMITE_PETICION_MS),
  });
  if (!res.ok) throw new Error(`Bulwark no ha dado su configuración (HTTP ${res.status}).`);
  const datos = (await res.json()) as { jmapServerUrl?: unknown; settingsSyncEnabled?: unknown };
  if (datos.settingsSyncEnabled !== true || typeof datos.jmapServerUrl !== 'string' || !datos.jmapServerUrl) return null;
  return datos.jmapServerUrl;
}

/**
 * Traslada los ajustes del usuario `de` al usuario `a` del buzón. Nunca pisa
 * los que ya tenga `a`. Va en buzon:<id> y relee la fila dentro (el usuario
 * del motor es el que crea la contraseña temporal).
 */
export async function trasladarAjustesBulwark(mailboxId: string, de: string, a: string): Promise<ResultadoTraslado> {
  const anterior = de.trim().toLowerCase();
  const nuevo = a.trim().toLowerCase();
  if (!anterior || !nuevo || anterior === nuevo) return 'omitido';
  if (!bulwarkDisponible() || !engineConfigured() || mantenimientoActivo()) return 'omitido';
  const engine = getEngine();
  if ((await engine.detectApi()) !== 'jmap016') return 'omitido';
  const base = config.bulwark.url.replace(/\/+$/, '');
  const servidor = await servidorDeBulwark(base);
  if (!servidor) return 'omitido';

  return withLock(buzonLockKey(mailboxId), async () => {
    const fila = db
      .prepare('SELECT d.client_id FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE m.id = ?')
      .get(mailboxId) as { client_id: string } | undefined;
    if (!fila) return 'omitido';
    let login: string;
    try {
      login = loginParaMotor(mailboxId);
    } catch {
      return 'omitido';
    }
    // Los dos usuarios tienen que entrar: son direcciones de esta cuenta.
    const principal = await engine.getPrincipal(login);
    const direcciones = new Set((principal?.emails ?? []).map((d) => d.toLowerCase()));
    if (!direcciones.has(anterior) || !direcciones.has(nuevo)) return 'omitido';

    const { secret, ref } = await engine.addAppPassword(
      login,
      `${ETIQUETA}-${crypto.randomBytes(4).toString('hex')}`,
      crypto.randomBytes(24).toString('base64url'),
    );
    try {
      const origen = new SesionBulwark(base, servidor, anterior);
      await origen.iniciar(secret);
      const ajustes = await origen.leer();
      if (!ajustes) return 'sin-ajustes';
      const destino = new SesionBulwark(base, servidor, nuevo);
      await destino.iniciar(secret);
      // Ya entró con el usuario nuevo y tiene los suyos: no se pisan.
      if (await destino.leer()) return 'ya-tenia';
      await destino.escribir(ajustesParaUsuarioNuevo(ajustes, servidor, anterior, nuevo));
      // Como mailway_cuentas: se trasladan, no se duplican. Si volviera al
      // usuario anterior (cancelar el cambio), irían de vuelta.
      await origen.borrar();
      auditSystem('mailbox.webmail_settings_moved', { id: mailboxId, de: anterior, a: nuevo }, fila.client_id);
      return 'trasladados';
    } finally {
      await engine.removeAppPassword(login, ref).catch(() => undefined);
    }
  });
}

/* ----------------------------- Segundo plano ------------------------------ */

const enCurso = new Map<string, Promise<void>>();

/*
 * Como mucho unos pocos a la vez: la baja de un dominio anterior fuerza el
 * cambio de todos sus buzones de golpe, y cada traslado crea una contraseña
 * en el motor e inicia dos sesiones en Bulwark.
 */
const MAX_SIMULTANEOS = 4;
let activos = 0;
const esperando: (() => void)[] = [];

async function conTurno<T>(fn: () => Promise<T>): Promise<T> {
  if (activos < MAX_SIMULTANEOS) activos += 1;
  else await new Promise<void>((resolve) => esperando.push(resolve));
  try {
    return await fn();
  } finally {
    // El turno pasa directamente al siguiente que espera.
    const siguiente = esperando.shift();
    if (siguiente) siguiente();
    else activos -= 1;
  }
}

/**
 * Programa el traslado sin esperarlo. Lo llama el cambio de usuario del motor
 * (direcciones.ts) al terminar, por cualquier vía: «Actualizar mis
 * dispositivos», la ficha del buzón, la baja, la cancelación o el conciliador.
 */
export function programarTrasladoAjustesBulwark(mailboxId: string, de: string, a: string): void {
  if (!bulwarkDisponible()) return;
  const previa = enCurso.get(mailboxId) ?? Promise.resolve();
  const tarea: Promise<void> = previa
    .then(() => conTurno(() => trasladarAjustesBulwark(mailboxId, de, a)))
    .then(
      () => undefined,
      () => {
        // Nunca afecta al cambio de usuario: en el peor caso, el titular
        // empieza en el correo web nuevo con los ajustes de partida.
      },
    )
    .finally(() => {
      if (enCurso.get(mailboxId) === tarea) enCurso.delete(mailboxId);
    });
  enCurso.set(mailboxId, tarea);
}

// Este módulo lo carga domainmigrations (y con él la app), así que el aviso
// está registrado antes de que cambie ningún usuario.
avisarAlCambiarUsuario(programarTrasladoAjustesBulwark);

/**
 * Espera a los traslados en curso (de esos buzones, o de todos) como mucho
 * `limiteMs`. La baja del dominio anterior y la cancelación del cambio la
 * llaman antes de quitar las direcciones con las que se inicia sesión.
 */
export async function esperarTrasladosAjustes(mailboxIds?: string[], limiteMs = 60_000): Promise<void> {
  const tareas = mailboxIds
    ? mailboxIds.map((id) => enCurso.get(id)).filter((t): t is Promise<void> => Boolean(t))
    : [...enCurso.values()];
  if (tareas.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const limite = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limiteMs);
  });
  try {
    await Promise.race([Promise.allSettled(tareas), limite]);
  } finally {
    clearTimeout(timer);
  }
}
