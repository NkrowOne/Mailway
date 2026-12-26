/**
 * Aislamiento entre clientes, ruta por ruta: cada dirección se pide con las
 * credenciales de un cliente y los identificadores de otro. Falla si la
 * respuesta trae algo del otro, si cambia una fila suya o algo suyo en el motor,
 * o si la ruta contesta que sí.
 *
 * Las rutas se leen de la aplicación: una nueva se prueba sin añadirla aquí. Si
 * nombra algo que esta prueba no conoce, hay que apuntarlo en `SEGMENTOS` (y en
 * `SIN_DUENO` si no es de ningún cliente). Los dos clientes llevan una fila en
 * cada tabla, así que un 404 significa «no es tuyo» y no «no existe».
 */
import assert from 'node:assert/strict';
import dc from 'node:diagnostics_channel';
import { after, before, test } from 'node:test';
import { inspect } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { encryptSecret } from '../src/core/crypto';
import { db } from '../src/core/db';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, marcarDnsActivo, motorDemo, type TestContext } from './helpers';

type Ruta = { m: string; url: string };
type Cabeceras = Record<string, string>;
type Cuerpo = Record<string, unknown>;

const PROPIO = 'alfa7';
const AJENO = 'beta7';
const T = Date.now();

// Las cuentas de Cloudflare que rellena la prueba son sintéticas. La lectura
// de sus zonas no debe depender de una red externa ni enviar sus credenciales
// de prueba fuera del proceso. Una zona distingue a cada uno de los clientes.
const fetchReal = globalThis.fetch;
before(() => {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'api.cloudflare.com') return fetchReal(input, init);
    const auth = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization');
    const cliente = [PROPIO, AJENO].find((p) => auth === `Bearer ${p}-secreto`);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!cliente || method !== 'GET' || url.pathname !== '/client/v4/zones') {
      return Response.json({ success: false, errors: [{ code: 10000, message: 'Operación de prueba no admitida' }], result: null }, { status: 401 });
    }
    return Response.json({
      success: true,
      errors: [],
      result: [{ id: `zona-${cliente}`, name: `${cliente}.test`, status: 'active', paused: false, account: { id: `cuenta-${cliente}`, name: cliente }, name_servers: [] }],
      result_info: { total_pages: 1 },
    });
  };
});

const rutas = new Map<string, Ruta>();
dc.subscribe('fastify.initialization', (mensaje) => {
  (mensaje as { fastify: FastifyInstance }).fastify.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') rutas.set(`${m} ${r.url}`, { m, url: r.url });
  });
});

let ctx: TestContext;
let app: FastifyInstance;
/** Los identificadores de cada cliente, por tabla. */
const ids: Record<string, Record<string, string>> = { [PROPIO]: {}, [AJENO]: {} };
const credenciales: Record<string, Record<string, Cabeceras>> = {};
/** Lo que delata al otro cliente si aparece en una respuesta. */
let suyo: string[] = [];

let peticiones = 0;
async function pedir(m: string, url: string, cabeceras: Cabeceras, cuerpo?: Cuerpo): Promise<{ estado: number; texto: string; headers: Record<string, unknown> }> {
  const n = ++peticiones;
  // Cada petición, desde otra dirección: el límite de peticiones taparía el control de acceso.
  const respuesta = app.inject({ method: m as 'GET', url, headers: cabeceras, ...(cuerpo ? { payload: cuerpo } : {}), remoteAddress: `10.${(n >> 14) & 127}.${(n >> 7) & 127}.${n & 127}` });
  let reloj: NodeJS.Timeout | undefined;
  const abierta = new Promise<null>((r) => (reloj = setTimeout(() => r(null), 4000)));
  const r = await Promise.race([respuesta, abierta]);
  clearTimeout(reloj);
  return r ? { estado: r.statusCode, texto: r.body, headers: r.headers } : { estado: 0, texto: '', headers: {} };
}

// ---------- dos clientes con algo de cada cosa ----------

/** Tablas sin dueño, o que ya rellena la preparación. */
const NO = new Set(['_migrations', 'credenciales_buzon', 'settings', 'plans', 'clients', 'users', 'sessions', 'domains', 'mailboxes', 'login_attempts', 'mailbox_sessions', 'servicio_marca_imagenes', 'webauthn_challenges']);
const APUNTA: Record<string, string> = {
  client_id: 'clients', domain_id: 'domains', user_id: 'users', accepted_user_id: 'users',
  mailbox_id: 'mailboxes', recipient_mailbox_id: 'mailboxes', sender_mailbox_id: 'mailboxes',
};

/** Una fila en cada tabla que siga vacía, con textos que llevan el nombre del cliente. */
function rellenar(p: string): string[] {
  const sinRellenar: string[] = [];
  const tablas = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string; sql: string }[];
  for (const t of tablas) {
    if (NO.has(t.name) || ids[p]![t.name]) continue;
    const columnas = db.pragma(`table_info("${t.name}")`) as { name: string; type: string; pk: number; notnull: number; dflt_value: string | null }[];
    const ajenas = Object.fromEntries((db.pragma(`foreign_key_list("${t.name}")`) as { from: string; table: string }[]).map((f) => [f.from, f.table]));
    const admitidos = Object.fromEntries([...t.sql.matchAll(/CHECK\s*\(\s*(\w+)\s+IN\s*\(\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
    const fila: Record<string, unknown> = {};
    for (const c of columnas) {
      const destino = ajenas[c.name] ?? APUNTA[c.name];
      if (destino) fila[c.name] = ids[p]![destino] ?? null;
      else if (admitidos[c.name]) fila[c.name] = admitidos[c.name];
      else if (c.name === 'id' && c.type === 'TEXT') fila.id = `${p}_${t.name}`;
      else if (/INT/.test(c.type)) {
        if (c.pk && c.name === 'id') continue;
        if (/expires/.test(c.name)) fila[c.name] = T + 9e8;
        else if (c.notnull && c.dflt_value === null) fila[c.name] = /_at$/.test(c.name) ? T : 1;
      } else if (c.type === 'BLOB') fila[c.name] = Buffer.from(`${p}-imagen`);
      else if (/_enc$|cifrada/.test(c.name)) fila[c.name] = c.notnull ? encryptSecret(`${p}-secreto`) : null;
      else if (/_json$|^transports$/.test(c.name)) fila[c.name] = '[]';
      else if (t.name === 'audit_log' && c.name === 'detail') fila[c.name] = JSON.stringify({ x: `${p}-detalle` });
      else fila[c.name] = `${p}-${t.name}-${c.name}`;
    }
    const k = Object.keys(fila);
    try {
      const r = db.prepare(`INSERT INTO "${t.name}" (${k.map((x) => `"${x}"`).join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((x) => fila[x]));
      ids[p]![t.name] = String(fila.id ?? r.lastInsertRowid);
    } catch (e) {
      sinRellenar.push(`${t.name}: ${(e as Error).message}`);
    }
  }
  return sinRellenar;
}

/** El primer texto de una respuesta que empieza así, esté en el campo que esté. */
const conPrefijo = (texto: string, prefijo: string): string => new RegExp(`"(${prefijo}[A-Za-z0-9_-]+)"`).exec(texto)?.[1] ?? '';

before(async () => {
  ctx = await adminContext();
  app = ctx.app;
  const admin = { cookie: ctx.adminCookie };
  const crear = async (url: string, cuerpo: Cuerpo, cabeceras: Cabeceras = admin) => {
    const r = await pedir('POST', url, cabeceras, cuerpo);
    assert.equal(r.estado, 200, `POST ${url}: ${r.texto}`);
    return r;
  };
  for (const p of [PROPIO, AJENO]) {
    const c = await createClient(ctx, { name: `${p} SL`, withUser: true });
    const { domainId } = await createDomain(ctx, c.clientId, `${p}.test`);
    marcarDnsActivo(domainId);
    const b = await createMailbox(ctx, domainId, `ana-${p}`);
    const { id: users } = db.prepare('SELECT id FROM users WHERE client_id = ?').get(c.clientId) as { id: string };
    Object.assign(ids[p]!, { clients: c.clientId, users, domains: domainId, mailboxes: b.mailboxId });
    const cliente = { cookie: c.userCookie! };

    ids[p]!.aliases = JSON.parse((await crear('/api/aliases', { domainId, localPart: `info-${p}`, destinations: [b.email] })).texto).alias.id;
    const clave = await crear('/api/apikeys', { clientId: c.clientId, name: `${p}-clave`, senderMailboxId: b.mailboxId });
    ids[p]!.api_keys = (db.prepare('SELECT id FROM api_keys WHERE client_id = ?').get(c.clientId) as { id: string }).id;
    const enlace = JSON.parse((await crear(`/api/mailboxes/${b.mailboxId}/setup-links`, {})).texto).link;
    ids[p]!.setup_links = enlace.id;
    ids[p]!.app_passwords = JSON.parse((await crear(`/api/mailboxes/${b.mailboxId}/app-passwords`, { name: `${p}-app` })).texto).appPassword.id;
    ids[p]!.client_invites = JSON.parse((await crear(`/api/clients/${c.clientId}/invites`, { email: `nuevo@${p}.test`, name: p })).texto).invite.id;
    ids[p]!.forms = JSON.parse((await crear('/api/forms', { clientId: c.clientId, name: `${p}-form`, recipientMailboxId: b.mailboxId, allowedOrigins: [`https://${p}.test`] })).texto).form.id;
    const token = await crear('/api/tokens', { name: `${p}-token` }, cliente);
    ids[p]!.management_tokens = (db.prepare('SELECT id FROM management_tokens WHERE user_id = ?').get(users) as { id: string }).id;
    const titular = cookieFrom(await crear('/api/portal/login', { email: b.email, password: b.password }, {}));

    credenciales[p] = {
      cliente,
      token: { authorization: `Bearer ${conPrefijo(token.texto, 'mwt_')}` },
      titular: { cookie: titular },
      claveDeEnvio: { authorization: `Bearer ${conPrefijo(clave.texto, 'mw_')}` },
      anonimo: {},
    };
    assert.deepEqual(rellenar(p), [], 'tablas sin fila de prueba');
  }
  suyo = [AJENO, ids[AJENO]!.clients!, ids[AJENO]!.users!, ids[AJENO]!.domains!, ids[AJENO]!.mailboxes!];
});

after(async () => { globalThis.fetch = fetchReal; await app.close(); });

// ---------- direcciones y cuerpos ----------

/** Lo que va delante de cada `:parámetro` → la tabla de su identificador. */
const SEGMENTOS: Record<string, string> = {
  clients: 'clients', aliases: 'aliases', apikeys: 'api_keys', invites: 'client_invites', users: 'users', accounts: 'cloudflare_accounts',
  domains: 'domains', forms: 'forms', mailboxes: 'mailboxes', 'app-passwords': 'app_passwords', 'setup-links': 'setup_links',
  tokens: 'management_tokens', 'domain-migrations': 'domain_migrations', alerts: 'alerts', whitelabel: 'client_domains', messages: 'messages',
};
/** No nombran nada de un cliente, o su enlace secreto no se conoce (los prueba cada módulo). */
const SIN_DUENO = new Set(['imagenes', 'plans', 'setup', 'invite', 'password-reset', 'sso', 'by-ref']);

function identificador(p: string, url: string, antes: string, nombre: string): string {
  if (nombre === 'hueco') return 'logoClaro';
  if (antes === 'llaves') return ids[p]![/users|auth/.test(url) ? 'user_passkeys' : 'mailbox_passkeys']!;
  return ids[p]![SEGMENTOS[antes] ?? ''] ?? `${p}_${antes}`;
}

/** La dirección con el primer identificador de un cliente y los demás de otro. */
function direccion(url: string, primero: string, resto: string): string {
  let n = 0;
  const partes = url.split('/');
  return partes.map((x, i) => (x.startsWith(':') ? encodeURIComponent(identificador(n++ === 0 ? primero : resto, url, partes[i - 1]!, x.slice(1))) : x)).join('/');
}

/** Un cuerpo con todos los campos que nombran algo del cliente; zod se queda con los suyos. */
function cuerpoDe(p: string): Cuerpo {
  const { clients, domains, mailboxes, users } = ids[p]!;
  return {
    clientId: clients, domainId: domains, fromDomainId: domains, toDomain: 'otro.test', mailboxId: mailboxes, senderMailboxId: mailboxes,
    recipientMailboxId: mailboxes, mailboxIds: [mailboxes], userId: users, name: 'nombre', nombre: 'nombre', displayName: 'nombre', localPart: 'nuevo',
    destinations: ['x@fuera.test'], allowedOrigins: ['https://x.test'], email: `otro@${p}.test`, password: 'Contrasena-larga-1', newPassword: 'Contrasena-larga-1',
    currentPassword: 'x', hostname: `correo.${p}.test`, kind: 'webmail', confirm: `${p}.test`, status: 'suspended', suspended: true, enabled: false,
    activo: false, motor: 'roundcube', label: 'x', rows: [{ localPart: 'nuevo' }], mailboxes: [{ localPart: 'nuevo' }], domain: `${p}.test`,
    externalRef: 'skyway:x', recipient: 'x@fuera.test', quotaMb: 100, subject: 's', to: ['x@fuera.test'], text: 'x', from: `ana-${p}@${p}.test`, replaceConflicts: true,
  };
}

// ---------- un intento ----------

const esAjeno = (texto: string): boolean => suyo.some((s) => texto.includes(s));

/** Lo que hay del otro cliente en la base y en el motor, sin las marcas de uso. */
function lineasAjenas(): string[] {
  const lineas: string[] = [];
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
    if (['audit_log', 'login_attempts', 'sessions', 'mailbox_sessions'].includes(name)) continue;
    for (const fila of db.prepare(`SELECT * FROM "${name}"`).all()) {
      const texto = JSON.stringify(fila);
      if (esAjeno(texto)) lineas.push(`${name} ${texto.replace(/"(last_[a-z_]+|usage_checked_at|used_bytes|updated_at|opened_at)":("[^"]*"|\d+|null)/g, '')}`);
    }
  }
  for (const [usuario, cuenta] of (motorDemo() as unknown as { principales: Map<string, unknown> }).principales) {
    const texto = inspect(cuenta, { depth: 8, maxArrayLength: null, maxStringLength: null });
    if (esAjeno(`${usuario} ${texto}`)) lineas.push(`motor ${usuario} ${texto}`);
  }
  return lineas.sort();
}

/** La respuesta sin lo que ya iba en la petición: repetir lo recibido no enseña nada. */
function sinEco(texto: string, url: string, cuerpo?: Cuerpo): string {
  const enviado = [...url.split(/[/?=&]/).map(decodeURIComponent), ...JSON.stringify(cuerpo ?? '').split('"')].filter((x) => x && esAjeno(x));
  return enviado.sort((a, b) => b.length - a.length).reduce((t, x) => t.split(x).join(''), texto);
}

/** Entrar y salir cambian la sesión de la prueba; la puesta en marcha y los ficheros de la web no son de ningún cliente. */
const FUERA = /^\/api\/setup\/|auth\/(login|logout)$|portal\/(login|logout)$|^\/assets|\*|^\/:dir/;
const deLaApp = (): Ruta[] => [...rutas.values()].filter((r) => !FUERA.test(r.url));
const parametrosDe = (url: string): number => url.split('/:').length - 1;

test('conoce de quién es cada identificador de cada ruta', () => {
  const nuevos = new Set<string>();
  for (const { m, url } of deLaApp()) {
    if (!url.startsWith('/api/')) continue;
    const partes = url.split('/');
    partes.forEach((x, i) => {
      const antes = partes[i - 1] ?? '';
      if (x.startsWith(':') && antes !== 'llaves' && !SEGMENTOS[antes] && !SIN_DUENO.has(antes)) nuevos.add(`${m} ${url}`);
    });
  }
  assert.deepEqual([...nuevos], [], 'apunta su tabla en SEGMENTOS, o SIN_DUENO si no es de ningún cliente');
});

test('ninguna ruta enseña ni cambia nada de otro cliente', { timeout: 600_000 }, async () => {
  const antes = lineasAjenas();
  const fallos = new Set<string>();

  const intentar = async (r: Ruta, url: string, cuerpo: Cuerpo | undefined, ajena: boolean): Promise<void> => {
    for (const [quien, cabeceras] of Object.entries(credenciales[PROPIO]!)) {
      db.exec('BEGIN');
      const x = await pedir(r.m, url, cabeceras, cuerpo);
      const escribe = r.m !== 'GET';
      // Lo que la ruta deja para después de contestar.
      if (escribe) await new Promise((s) => setTimeout(s, 1));
      const despues = escribe ? lineasAjenas() : antes;
      if (db.inTransaction) db.exec('ROLLBACK');
      const falla = (que: string) => fallos.add(`${r.m} ${r.url} (${quien}, ${x.estado}): ${que}`);

      if (x.estado === 0) falla('la conexión se queda abierta');
      if (x.estado >= 500) falla(`error del servidor: ${x.texto.slice(0, 200)}`);
      if (ajena && x.estado >= 200 && x.estado < 300) falla('contesta que sí a un identificador ajeno');
      if (esAjeno(sinEco(x.texto, url, cuerpo))) falla(`enseña datos ajenos: ${x.texto.slice(0, 200)}`);
      const cambiada = despues.find((l) => !antes.includes(l)) ?? antes.find((l) => !despues.includes(l));
      if (cambiada) falla(`cambia algo ajeno: ${cambiada.slice(0, 200)}`);
    }
  };

  for (const r of deLaApp()) {
    const parametros = parametrosDe(r.url);
    const lleva = r.m !== 'GET' && r.m !== 'DELETE';
    const cuerpo = (p: string) => (lleva ? cuerpoDe(p) : undefined);
    const confirma = r.m === 'DELETE' ? `?confirm=${AJENO}.test` : '';
    // El hueco de una imagen no es un identificador: con uno solo, la segunda parte no nombra nada ajeno.
    const nombres = parametros - (r.url.includes('/:hueco') ? 1 : 0);
    if (parametros) await intentar(r, direccion(r.url, AJENO, AJENO) + confirma, cuerpo(AJENO), nombres > 0 && r.url.startsWith('/api/'));
    // El identificador propio delante y el ajeno detrás: lo que se escapa si solo se mira el primero.
    if (nombres > 1) await intentar(r, direccion(r.url, PROPIO, AJENO) + confirma, cuerpo(PROPIO), true);
    // Lo ajeno solo dentro del cuerpo o de la consulta.
    if (lleva) await intentar(r, direccion(r.url, PROPIO, PROPIO), cuerpo(AJENO), false);
    if (r.m === 'GET' && !parametros) {
      const { clients, domains, mailboxes } = ids[AJENO]!;
      await intentar(r, `${r.url}?${new URLSearchParams({ clientId: clients!, domainId: domains!, mailboxId: mailboxes!, all: '1' })}`, undefined, false);
    }
  }
  assert.deepEqual([...fallos], []);
});

test('los mismos identificadores sí funcionan con su dueño', async () => {
  // Sin esto, unos identificadores mal formados darían por buena la prueba anterior.
  let abiertas = 0;
  for (const r of deLaApp().filter((x) => x.m === 'GET' && x.url.startsWith('/api/') && parametrosDe(x.url))) {
    const { cliente, titular } = credenciales[AJENO]!;
    const x = await pedir('GET', direccion(r.url, AJENO, AJENO), r.url.startsWith('/api/portal/') ? titular! : cliente!);
    if (x.estado === 200) abiertas++;
  }
  assert.ok(abiertas >= 15, `solo ${abiertas} rutas abiertas con su dueño`);
});
