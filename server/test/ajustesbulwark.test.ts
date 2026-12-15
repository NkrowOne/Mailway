import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { config } from '../src/config';
import { db } from '../src/core/db';
import type { EngineApi } from '../src/engine/types';
import {
  ajustesParaUsuarioNuevo,
  esperarTrasladosAjustes,
  programarTrasladoAjustesBulwark,
  trasladarAjustesBulwark,
} from '../src/modules/ajustesbulwark';
import type { CambioDominioVista } from '../src/modules/domainmigrations';
import { loginDe } from '../src/modules/direcciones';
import { setInstanceSettings } from '../src/modules/settings';
import { instalarDnsFalso } from './dns-falso';
import {
  aceptaEnMotor,
  adminContext,
  createClient,
  createDomain,
  createMailbox,
  crearCambioDeDominio,
  marcarDnsActivo,
  motorDemo,
  type TestContext,
} from './helpers';

/*
 * Ajustes y plantillas del correo web nuevo (Bulwark) tras actualizar
 * dispositivos: Bulwark los guarda por el usuario con el que se entra, y el
 * panel los traslada al nuevo con la API de usuario de Bulwark y una
 * contraseña de aplicación temporal. Aquí, con el motor de demostración
 * haciéndose pasar por 0.16 y un Bulwark falso que, como el de verdad, solo
 * deja entrar con una dirección que la cuenta todavía tiene y solo da los
 * ajustes del usuario de la sesión. Contra Bulwark y Stalwart de verdad:
 * ajustesbulwark-real.test.ts.
 */

const SERVIDOR_JMAP = 'http://motor-falso:8080';
const SERVIDOR = 'mail.servidor-ajustes.test';
const IP_SERVIDOR = '203.0.113.30';

let ctx: TestContext;

/* ------------------------------ Bulwark falso ------------------------------ */

interface BulwarkFalso {
  url: string;
  ajustes: Map<string, Record<string, unknown>>;
  /** Usuarios con los que se ha intentado entrar, en orden. */
  inicios: string[];
  /** Retraso de cada inicio de sesión (ms), para ver los traslados a la vez. */
  retraso: number;
  /** Responde sin acabar nunca (un Bulwark colgado). */
  colgado: boolean;
}

let bulwark: BulwarkFalso;
let servidor: http.Server;

/** ¿Entraría este usuario (una dirección) con esta contraseña? Como Stalwart 0.16. */
async function autentica(usuario: string, clave: string): Promise<boolean> {
  const filas = db
    .prepare('SELECT m.local_part, m.usuario_motor, d.domain FROM mailboxes m JOIN domains d ON d.id = m.domain_id')
    .all() as { local_part: string; usuario_motor: string | null; domain: string }[];
  for (const fila of filas) {
    const login = loginDe(fila);
    const principal = await motorDemo().getPrincipal(login);
    if (principal?.emails.includes(usuario)) return aceptaEnMotor(motorDemo(), login, clave);
  }
  return false;
}

function leerCuerpo(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let texto = '';
    req.on('data', (c: Buffer) => (texto += c.toString()));
    req.on('end', () => resolve(texto ? JSON.parse(texto) : null));
  });
}

const sesiones = new Map<string, string>();

function usuarioDeSesion(req: http.IncomingMessage): string | null {
  const cookie = /(?:^|;\s*)jmap_session=([^;]+)/.exec(req.headers.cookie ?? '');
  return cookie ? (sesiones.get(cookie[1]!) ?? null) : null;
}

async function atender(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const json = (estado: number, cuerpo: unknown, cabeceras: Record<string, string | string[]> = {}) => {
    res.writeHead(estado, { 'content-type': 'application/json', ...cabeceras });
    res.end(JSON.stringify(cuerpo));
  };
  if (bulwark.colgado) return;
  const ruta = (req.url ?? '').split('?')[0];
  if (req.method === 'GET' && ruta === '/api/config') {
    return json(200, { jmapServerUrl: SERVIDOR_JMAP, settingsSyncEnabled: true });
  }
  if (req.method === 'POST' && ruta === '/api/auth/session') {
    const { serverUrl, username, password } = await leerCuerpo(req);
    bulwark.inicios.push(username);
    if (bulwark.retraso) await new Promise((r) => setTimeout(r, bulwark.retraso));
    if (serverUrl !== SERVIDOR_JMAP || !(await autentica(username, password))) return json(401, { error: 'Invalid credentials' });
    const token = crypto.randomBytes(12).toString('hex');
    sesiones.set(token, username);
    return json(200, { ok: true }, { 'set-cookie': [`jmap_session=${token}; Path=/; HttpOnly`, 'jmap_stalwart_ctx=x; Path=/'] });
  }
  if (ruta === '/api/settings') {
    const cuerpo = req.method === 'GET' ? null : await leerCuerpo(req);
    const usuario = req.method === 'GET' ? req.headers['x-settings-username'] : cuerpo?.username;
    const servidorPedido = req.method === 'GET' ? req.headers['x-settings-server'] : cuerpo?.serverUrl;
    // Como verifyIdentity de Bulwark: solo los ajustes del usuario de la sesión.
    if (servidorPedido !== SERVIDOR_JMAP || !usuario || usuarioDeSesion(req) !== usuario) {
      return json(403, { error: 'Identity mismatch' });
    }
    if (req.method === 'GET') return json(200, { settings: bulwark.ajustes.get(String(usuario)) ?? null });
    if (req.method === 'POST') {
      bulwark.ajustes.set(String(usuario), cuerpo.settings);
      return json(200, { success: true });
    }
    if (req.method === 'DELETE') {
      bulwark.ajustes.delete(String(usuario));
      return json(200, { success: true });
    }
  }
  json(404, { error: 'Not found' });
}

/* -------------------------- Motor que parece 0.16 -------------------------- */

const detectarOriginal = motorDemo().detectApi.bind(motorDemo());
const addOriginal = motorDemo().addAppPassword.bind(motorDemo());
const removeOriginal = motorDemo().removeAppPassword.bind(motorDemo());
let temporalesVivas = 0;
let maxTemporalesVivas = 0;

function conBulwark(): void {
  config.bulwark.url = bulwark.url;
  config.bulwark.adminPassword = 'clave-de-administracion-de-prueba';
  config.bulwark.backendUrl = 'http://pasarela-falsa.test:8080';
  motorDemo().detectApi = async (): Promise<EngineApi> => 'jmap016';
}

function sinBulwark(): void {
  config.bulwark.url = '';
  config.bulwark.adminPassword = '';
  config.bulwark.backendUrl = '';
  motorDemo().detectApi = detectarOriginal;
}

before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ mailHostname: SERVIDOR, publicIp: IP_SERVIDOR });
  servidor = http.createServer((req, res) => void atender(req, res));
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  bulwark = {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    ajustes: new Map(),
    inicios: [],
    retraso: 0,
    colgado: false,
  };
  // Las contraseñas temporales que existen a la vez en el motor.
  motorDemo().addAppPassword = async (login, label, propuesta) => {
    const creada = await addOriginal(login, label, propuesta);
    if (label.startsWith('mw-bulwark-ajustes-')) {
      temporalesVivas += 1;
      maxTemporalesVivas = Math.max(maxTemporalesVivas, temporalesVivas);
    }
    return creada;
  };
  motorDemo().removeAppPassword = async (login, ref) => {
    await removeOriginal(login, ref);
    if (ref.startsWith('$app$mw-bulwark-ajustes-')) temporalesVivas -= 1;
  };
});

afterEach(() => {
  sinBulwark();
  bulwark.retraso = 0;
  bulwark.colgado = false;
});

after(async () => {
  motorDemo().addAppPassword = addOriginal;
  motorDemo().removeAppPassword = removeOriginal;
  servidor.closeAllConnections();
  await new Promise<void>((resolve) => servidor.close(() => resolve()));
});

/* -------------------------------- Escenario -------------------------------- */

const ajustesDeAna = (usuario: string) => ({
  theme: 'dark',
  emailTemplates: [{ id: 't1', name: 'Presupuesto', subject: 'Presupuesto', body: 'Hola' }],
  preferredIdentityIds: { [`${usuario}@motor-falso`]: 'i7', 'otra@motor-falso': 'i2' },
  allMailFolderIds: { [`${usuario}@motor-falso`]: 'm1' },
  icalSubscriptions: [{ id: 's1', owner: `${SERVIDOR_JMAP}|${usuario}` }],
});

/** Cliente con buzones en dominio.es, cambio a dominio2.es y «Pasar» hecho. */
async function pasado(sufijo: string, locales: string[]) {
  const { clientId } = await createClient(ctx);
  const plan = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${clientId}`,
    headers: { cookie: ctx.adminCookie },
    payload: { planId: 'plan_agencia' },
  });
  assert.equal(plan.statusCode, 200, plan.body);
  const viejo = await createDomain(ctx, clientId, `${sufijo}-viejo.test`);
  const buzones = [];
  for (const local of locales) buzones.push(await createMailbox(ctx, viejo.domainId, local));
  const creado = await crearCambioDeDominio(ctx, viejo.domainId, `${sufijo}-nuevo.test`);
  assert.equal(creado.statusCode, 201, creado.body);
  marcarDnsActivo(creado.vista.hacia.domainId!);
  const check = await ctx.app.inject({
    method: 'POST',
    url: `/api/domain-migrations/${creado.vista.id}/check`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal((check.json() as CambioDominioVista).estado, 'listo', check.body);
  const pasar = await ctx.app.inject({
    method: 'POST',
    url: `/api/domain-migrations/${creado.vista.id}/switch`,
    headers: { cookie: ctx.adminCookie },
    payload: {},
  });
  assert.equal(pasar.statusCode, 200, pasar.body);
  return {
    cambioId: creado.vista.id,
    viejo: viejo.domain,
    buzones: buzones.map((b, i) => ({
      ...b,
      anterior: b.email,
      nueva: `${locales[i]}@${sufijo}-nuevo.test`,
    })),
  };
}

function temporalesDe(login: string) {
  return motorDemo()
    .readMailboxCredentials(login)
    .then((c) => (c?.appPasswords ?? []).filter((a) => a.label.startsWith('mw-bulwark-ajustes-')));
}

/* --------------------------------- Pruebas --------------------------------- */

test('los mapas por cuenta y las suscripciones pasan al usuario nuevo', () => {
  const servidorJmap = 'https://Correo.Ejemplo.es/';
  const ajustes = {
    theme: 'dark',
    emailTemplates: [{ id: 't1' }],
    preferredIdentityIds: { 'Ana@Viejo.es@correo.ejemplo.es': 'i7', 'otra@correo.ejemplo.es': 'i2' },
    allMailFolderIds: { 'ana@viejo.es@correo.ejemplo.es': 'm1', 'ana@nuevo.es@correo.ejemplo.es': 'm9' },
    hiddenSharedMailAccounts: 'no es un mapa',
    icalSubscriptions: [
      { id: 's1', owner: 'https://correo.ejemplo.es|ana@viejo.es' },
      { id: 's2', owner: 'https://correo.ejemplo.es|otra@viejo.es' },
      null,
    ],
  };
  const nuevos = ajustesParaUsuarioNuevo(ajustes, servidorJmap, 'ana@viejo.es', 'ana@nuevo.es');
  assert.deepEqual(nuevos, {
    theme: 'dark',
    emailTemplates: [{ id: 't1' }],
    // Sin distinguir mayúsculas (la clave lleva el usuario tal como se escribió).
    preferredIdentityIds: { 'ana@nuevo.es@correo.ejemplo.es': 'i7', 'otra@correo.ejemplo.es': 'i2' },
    // Si el nuevo ya tiene la suya, no se pisa.
    allMailFolderIds: { 'ana@viejo.es@correo.ejemplo.es': 'm1', 'ana@nuevo.es@correo.ejemplo.es': 'm9' },
    hiddenSharedMailAccounts: 'no es un mapa',
    icalSubscriptions: [
      { id: 's1', owner: 'https://correo.ejemplo.es|ana@nuevo.es' },
      { id: 's2', owner: 'https://correo.ejemplo.es|otra@viejo.es' },
      null,
    ],
  });
  // El original no cambia.
  assert.equal(Object.keys(ajustes.preferredIdentityIds)[0], 'Ana@Viejo.es@correo.ejemplo.es');
});

test('sin el correo web nuevo, actualizar dispositivos no habla con Bulwark', async () => {
  const p = await pasado('sinbw', ['ana']);
  const ana = p.buzones[0]!;
  bulwark.ajustes.set(ana.anterior, ajustesDeAna(ana.anterior));
  const antes = bulwark.inicios.length;
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/mailboxes/${ana.mailboxId}/login-update`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(res.statusCode, 200, res.body);
  await esperarTrasladosAjustes();
  assert.equal(bulwark.inicios.length, antes);
  assert.ok(bulwark.ajustes.has(ana.anterior));
});

test('actualizar dispositivos traslada ajustes y plantillas y retira la contraseña temporal', async () => {
  const p = await pasado('trasl', ['ana']);
  const ana = p.buzones[0]!;
  bulwark.ajustes.set(ana.anterior, ajustesDeAna(ana.anterior));
  conBulwark();
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/mailboxes/${ana.mailboxId}/login-update`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(res.statusCode, 200, res.body);
  await esperarTrasladosAjustes();

  assert.equal(bulwark.ajustes.has(ana.anterior), false, 'los del usuario anterior se borran');
  assert.deepEqual(bulwark.ajustes.get(ana.nueva), {
    theme: 'dark',
    emailTemplates: [{ id: 't1', name: 'Presupuesto', subject: 'Presupuesto', body: 'Hola' }],
    preferredIdentityIds: { [`${ana.nueva}@motor-falso`]: 'i7', 'otra@motor-falso': 'i2' },
    allMailFolderIds: { [`${ana.nueva}@motor-falso`]: 'm1' },
    icalSubscriptions: [{ id: 's1', owner: `${SERVIDOR_JMAP}|${ana.nueva}` }],
  });
  assert.deepEqual(bulwark.inicios.slice(-2), [ana.anterior, ana.nueva]);
  assert.deepEqual(await temporalesDe(ana.nueva), []);
  const auditoria = db
    .prepare("SELECT client_id, detail FROM audit_log WHERE action = 'mailbox.webmail_settings_moved' AND detail LIKE ?")
    .get(`%${ana.mailboxId}%`) as { client_id: string; detail: string };
  assert.deepEqual(JSON.parse(auditoria.detail), { id: ana.mailboxId, de: ana.anterior, a: ana.nueva });
  assert.ok(auditoria.client_id);

  // Otra vez (ya no hay nada en el anterior): no se toca nada.
  assert.equal(await trasladarAjustesBulwark(ana.mailboxId, ana.anterior, ana.nueva), 'sin-ajustes');
  assert.ok(bulwark.ajustes.has(ana.nueva));
});

test('no pisa los ajustes que ya tiene el usuario nuevo', async () => {
  const p = await pasado('pisar', ['ana']);
  const ana = p.buzones[0]!;
  bulwark.ajustes.set(ana.anterior, ajustesDeAna(ana.anterior));
  bulwark.ajustes.set(ana.nueva, { theme: 'light' });
  conBulwark();
  // Tras «Pasar», la cuenta tiene las dos direcciones: se puede entrar con ambas.
  assert.equal(await trasladarAjustesBulwark(ana.mailboxId, ana.anterior, ana.nueva), 'ya-tenia');
  assert.deepEqual(bulwark.ajustes.get(ana.nueva), { theme: 'light' });
  assert.ok(bulwark.ajustes.has(ana.anterior));
  assert.deepEqual(await temporalesDe(ana.anterior), []);
});

test('sin la dirección anterior en la cuenta, o con otro motor, no se intenta entrar', async () => {
  const p = await pasado('sindir', ['ana']);
  const ana = p.buzones[0]!;
  conBulwark();
  const antes = bulwark.inicios.length;
  // Un usuario que no es de la cuenta: un inicio fallido contaría para el bloqueo.
  assert.equal(await trasladarAjustesBulwark(ana.mailboxId, 'otra@sindir-viejo.test', ana.nueva), 'omitido');
  // Stalwart 0.15 (o la demostración): Bulwark no funciona con él.
  motorDemo().detectApi = detectarOriginal;
  assert.equal(await trasladarAjustesBulwark(ana.mailboxId, ana.anterior, ana.nueva), 'omitido');
  assert.equal(bulwark.inicios.length, antes);
});

test('como mucho cuatro traslados a la vez, y la espera tiene límite', async () => {
  const locales = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  const p = await pasado('varios', locales);
  for (const b of p.buzones) bulwark.ajustes.set(b.anterior, { theme: b.anterior });
  conBulwark();
  bulwark.retraso = 60;
  maxTemporalesVivas = 0;
  for (const b of p.buzones) programarTrasladoAjustesBulwark(b.mailboxId, b.anterior, b.nueva);
  await esperarTrasladosAjustes(p.buzones.map((b) => b.mailboxId));
  assert.equal(maxTemporalesVivas, 4);
  for (const b of p.buzones) assert.deepEqual(bulwark.ajustes.get(b.nueva), { theme: b.anterior });

  // Un Bulwark que no responde no bloquea a quien espera más del límite.
  const b = p.buzones[0]!;
  bulwark.colgado = true;
  programarTrasladoAjustesBulwark(b.mailboxId, b.nueva, b.anterior);
  const inicio = Date.now();
  await esperarTrasladosAjustes([b.mailboxId], 200);
  assert.ok(Date.now() - inicio < 2_000);
});

test('dar de baja el dominio anterior traslada los ajustes antes de quitar sus direcciones', async (t) => {
  const p = await pasado('baja', ['ana', 'luis']);
  // Ana ya actualizó (sin Bulwark); Luis no: la baja lo fuerza.
  const ana = p.buzones[0]!;
  const luis = p.buzones[1]!;
  const actualizar = await ctx.app.inject({
    method: 'POST',
    url: `/api/mailboxes/${ana.mailboxId}/login-update`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(actualizar.statusCode, 200, actualizar.body);
  bulwark.ajustes.set(luis.anterior, ajustesDeAna(luis.anterior));
  conBulwark();
  // Lento: sin esperar, la baja quitaría la dirección antes de que entrara.
  bulwark.retraso = 150;
  instalarDnsFalso(t, {
    mx: { [p.viejo]: [{ priority: 10, exchange: 'mx.otro-proveedor.test' }] },
    a: { 'mx.otro-proveedor.test': ['198.51.100.7'] },
  });
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/domain-migrations/${p.cambioId}/retire`,
    headers: { cookie: ctx.adminCookie },
    payload: { confirm: p.viejo },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal((res.json() as CambioDominioVista).estado, 'dado_de_baja');
  assert.equal(bulwark.ajustes.has(luis.anterior), false);
  assert.equal((bulwark.ajustes.get(luis.nueva) as { theme?: string } | undefined)?.theme, 'dark');
  // Y la dirección anterior ya no está en la cuenta.
  assert.deepEqual((await motorDemo().getPrincipal(luis.nueva))?.emails, [luis.nueva]);
  assert.deepEqual(await temporalesDe(luis.nueva), []);
});
