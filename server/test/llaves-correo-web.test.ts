import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, test } from 'node:test';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { upstream } from '../src/core/errors';
import { getEngine } from '../src/engine';
import { anotarApiDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import { setInstanceSettings } from '../src/modules/settings';
import { Autenticador } from './autenticador';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Añadir una llave de acceso desde Roundcube: el webmail pregunta si la
 * ofrece (/api/webmail/llave/estado), comprueba la contraseña de la sesión y
 * recibe el enlace a «Mi buzón» (/api/webmail/llave/alta), y la página de
 * «Mi buzón» registra la llave con el código (/api/portal/llave/alta/*), sin
 * sesión. El registro pasa por la verificación real de WebAuthn con el
 * autenticador por programa de test/autenticador.ts.
 */

const TOKEN = 'secreto-webmail-alta-de-llaves';
const PANEL = 'panel.mailway.test';
const PORTAL = `https://${PANEL}`;
const WEBMAIL = 'webmail.mailway.test';
const VUELTA = `https://${WEBMAIL}/?_task=mail&_mwllave_alta=1`;

let ctx: TestContext;
const tokenOriginal = config.webmailToken;

before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ panelUrl: PORTAL, webmailUrl: `https://${WEBMAIL}` });
  config.webmailToken = TOKEN;
});

after(() => {
  config.webmailToken = tokenOriginal;
  setInstanceSettings({ panelUrl: '', webmailUrl: '' });
});

/* -------------------------------- Ayudas ---------------------------------- */

let ipSeq = 0;
const nuevaIp = () => `10.78.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

/** Lo que pide Roundcube, de servidor a servidor, con el secreto compartido. */
function webmail(ruta: 'estado' | 'alta', payload: object, token: string | null = TOKEN) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/webmail/llave/${ruta}`,
    headers: token === null ? {} : { 'x-mailway-token': token },
    payload,
  });
}

/** Lo que pide la página de «Mi buzón», por https (Traefik delante) y en `host`. */
function pagina(ruta: string, payload: object, opciones: { host?: string; ip?: string; https?: boolean } = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/portal/llave/alta${ruta}`,
    headers: {
      host: opciones.host ?? PANEL,
      ...(opciones.https === false ? {} : { 'x-forwarded-proto': 'https' }),
    },
    payload,
    remoteAddress: opciones.ip ?? nuevaIp(),
  });
}

let secuencia = 0;

async function buzon() {
  secuencia += 1;
  const { clientId } = await createClient(ctx, { name: `Alta de llaves ${secuencia}` });
  const { domainId, domain } = await createDomain(ctx, clientId, `alta${secuencia}.llaves.test`);
  const b = await createMailbox(ctx, domainId, 'ana');
  return { clientId, domainId, domain, ...b };
}

type Buzon = Awaited<ReturnType<typeof buzon>>;

function nombreDeCliente(clientId: string, hostname: string, kind: 'webmail' | 'panel'): void {
  secuencia += 1;
  db.prepare(
    `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`,
  ).run(`cdm_alta${secuencia}`, clientId, hostname, kind, Date.now(), Date.now());
}

/** Pide el alta como Roundcube y devuelve el código del enlace. */
async function pedirAlta(b: Buzon, host = WEBMAIL): Promise<string> {
  const res = await webmail('alta', { host, user: b.email, password: b.password });
  assert.equal(res.statusCode, 200, res.body);
  const url = new URL(res.json().url as string);
  assert.equal(url.origin, PORTAL);
  assert.equal(url.pathname, '/mi-buzon/anadir-llave');
  assert.equal(url.search, '', 'el código va en el fragmento, nunca en la consulta');
  const codigo = new URLSearchParams(url.hash.slice(1)).get('codigo');
  assert.ok(codigo);
  assert.match(codigo, /^[A-Za-z0-9_-]{43}$/);
  return codigo;
}

async function registrar(codigo: string, aut = new Autenticador(), ip = nuevaIp()) {
  const op = await pagina('/opciones', { codigo }, { ip });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  return pagina('', { codigo, desafio, respuesta: aut.registro(opciones, PORTAL) }, { ip });
}

function fallosDelBuzon(mailboxId: string): number {
  return (db.prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ?').get(`buzon:${mailboxId}`) as { c: number }).c;
}

/* --------------------------------- Estado ---------------------------------- */

test('estado: se ofrece al titular de Roundcube sin llave y no revela nada de los demás', async () => {
  const b = await buzon();
  const ofrecer = { ofrecer: true, tieneLlave: false, portal: PORTAL };
  const nada = { ofrecer: false, tieneLlave: false, portal: null };

  const res = await webmail('estado', { host: WEBMAIL, user: b.email });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), ofrecer);
  assert.equal(res.headers['cache-control'], 'no-store');
  // El nombre como lo ve Roundcube: mayúsculas, puerto o punto final.
  assert.deepEqual((await webmail('estado', { host: 'WebMail.Mailway.Test.:443', user: b.email.toUpperCase() })).json(), ofrecer);

  // Buzón desconocido o webmail que no es suyo: lo mismo que a quien no se le ofrece.
  assert.deepEqual((await webmail('estado', { host: WEBMAIL, user: 'nadie@alta.llaves.test' })).json(), nada);
  assert.deepEqual((await webmail('estado', { host: 'webmail.otro.example', user: b.email })).json(), nada);

  // Buzón suspendido.
  db.prepare("UPDATE mailboxes SET status = 'suspended' WHERE id = ?").run(b.mailboxId);
  assert.deepEqual((await webmail('estado', { host: WEBMAIL, user: b.email })).json(), nada);
  db.prepare("UPDATE mailboxes SET status = 'active' WHERE id = ?").run(b.mailboxId);

  // «Mi buzón» sin https: WebAuthn no funcionaría.
  setInstanceSettings({ panelUrl: `http://${PANEL}` });
  try {
    assert.deepEqual((await webmail('estado', { host: WEBMAIL, user: b.email })).json(), nada);
  } finally {
    setInstanceSettings({ panelUrl: PORTAL });
  }

  // Sin el secreto compartido.
  const malo = await webmail('estado', { host: WEBMAIL, user: b.email }, 'otro');
  assert.equal(malo.statusCode, 401);
  assert.equal(malo.json().code, 'webmail_token_invalid');
  assert.equal((await webmail('estado', { host: WEBMAIL, user: b.email }, null)).statusCode, 401);
  config.webmailToken = '';
  try {
    assert.equal((await webmail('estado', { host: WEBMAIL, user: b.email })).statusCode, 404);
  } finally {
    config.webmailToken = TOKEN;
  }
});

test('estado: el webmail propio del cliente lleva a su «Mi buzón»; con Bulwark no se ofrece', async () => {
  const b = await buzon();
  const propio = `webmail.${b.domain}`;
  const panel = `panel.${b.domain}`;
  nombreDeCliente(b.clientId, propio, 'webmail');
  nombreDeCliente(b.clientId, panel, 'panel');

  assert.deepEqual((await webmail('estado', { host: propio, user: b.email })).json(), {
    ofrecer: true,
    tieneLlave: false,
    portal: `https://${panel}`,
  });
  // Desde el general, el de la instancia: allí busca las llaves ese webmail.
  assert.equal((await webmail('estado', { host: WEBMAIL, user: b.email })).json().portal, PORTAL);
  // El webmail propio de una empresa no es de los buzones de otra.
  const otro = await buzon();
  assert.equal((await webmail('estado', { host: propio, user: otro.email })).json().portal, null);

  // Cliente con Bulwark en servicio: sus llaves no se usan en Roundcube.
  const bulwarkOriginal = { ...config.bulwark };
  config.bulwark.url = 'http://bulwark.prueba:3000';
  config.bulwark.adminPassword = 'clave-de-bulwark';
  config.bulwark.backendUrl = 'http://mailway-bulwark-gw:8080';
  anotarApiDelMotor('jmap016');
  db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(b.clientId);
  try {
    for (const host of [propio, WEBMAIL]) {
      assert.deepEqual((await webmail('estado', { host, user: b.email })).json(), {
        ofrecer: false,
        tieneLlave: false,
        portal: null,
      });
    }
    const alta = await webmail('alta', { host: propio, user: b.email, password: b.password });
    assert.equal(alta.statusCode, 404, alta.body);
    assert.equal(alta.json().code, 'passkey_webmail_unavailable');
  } finally {
    db.prepare(`UPDATE clients SET webmail_motor = 'roundcube' WHERE id = ?`).run(b.clientId);
    Object.assign(config.bulwark, bulwarkOriginal);
    olvidarApiDelMotorParaPruebas();
  }
});

/* ---------------------------------- Alta ----------------------------------- */

test('alta: contraseña incorrecta, de aplicación o correcta, y límite de fallos por buzón', async () => {
  const b = await buzon();

  const sinToken = await webmail('alta', { host: WEBMAIL, user: b.email, password: b.password }, 'otro');
  assert.equal(sinToken.statusCode, 401);
  assert.equal(sinToken.json().code, 'webmail_token_invalid');

  // Un webmail que no es suyo: ni se mira la contraseña ni cuenta como fallo.
  const ajeno = await webmail('alta', { host: 'webmail.otro.example', user: b.email, password: 'no-es-esta' });
  assert.equal(ajeno.statusCode, 404, ajeno.body);
  assert.equal(ajeno.json().code, 'passkey_webmail_unavailable');
  const desconocido = await webmail('alta', { host: WEBMAIL, user: 'nadie@alta.llaves.test', password: 'x' });
  assert.equal(desconocido.statusCode, 404);
  assert.equal(desconocido.json().code, 'passkey_webmail_unavailable');
  assert.equal(fallosDelBuzon(b.mailboxId), 0);

  const mala = await webmail('alta', { host: WEBMAIL, user: b.email, password: 'no-es-esta' });
  assert.equal(mala.statusCode, 403, mala.body);
  assert.equal(mala.json().code, 'invalid_password');
  assert.equal(fallosDelBuzon(b.mailboxId), 1);

  // Una contraseña de aplicación no sirve (ni cuenta como fallo).
  const app = await ctx.app.inject({
    method: 'POST',
    url: `/api/mailboxes/${b.mailboxId}/app-passwords`,
    headers: { cookie: ctx.adminCookie },
    payload: { name: 'Móvil' },
  });
  assert.equal(app.statusCode, 200, app.body);
  const deAplicacion = await webmail('alta', { host: WEBMAIL, user: b.email, password: app.json().password });
  assert.equal(deAplicacion.statusCode, 403, deAplicacion.body);
  assert.equal(deAplicacion.json().code, 'app_password');
  assert.match(deAplicacion.json().error, /contraseña principal/);
  assert.equal(fallosDelBuzon(b.mailboxId), 1);

  const buena = await webmail('alta', { host: WEBMAIL, user: b.email, password: b.password });
  assert.equal(buena.statusCode, 200, buena.body);
  assert.equal(buena.headers['cache-control'], 'no-store');
  const codigo = new URLSearchParams(new URL(buena.json().url).hash.slice(1)).get('codigo')!;

  // Solo se guarda el hash, con su caducidad y los dos nombres.
  const fila = db
    .prepare('SELECT * FROM webmail_passkey_enrolments WHERE mailbox_id = ?')
    .get(b.mailboxId) as Record<string, unknown>;
  assert.ok(!Object.values(fila).includes(codigo), 'el código no se guarda en claro');
  assert.equal(fila.webmail_host, WEBMAIL);
  assert.equal(fila.portal_host, PANEL);
  assert.equal(Number(fila.expires_at) - Number(fila.created_at), 10 * 60_000);
  assert.equal(fila.used_at, null);

  const registro = db
    .prepare("SELECT client_id, detail FROM audit_log WHERE action = 'webmail.passkey_enrol_started' ORDER BY id DESC LIMIT 1")
    .get() as { client_id: string; detail: string };
  assert.equal(registro.client_id, b.clientId);
  assert.deepEqual(JSON.parse(registro.detail), { email: b.email });

  // Límite: los fallos del mismo contador que el resto del buzón.
  for (let i = 0; i < 4; i++) {
    assert.equal((await webmail('alta', { host: WEBMAIL, user: b.email, password: `mala-${i}` })).statusCode, 403);
  }
  const bloqueada = await webmail('alta', { host: WEBMAIL, user: b.email, password: b.password });
  assert.equal(bloqueada.statusCode, 429, bloqueada.body);
  assert.equal(bloqueada.json().code, 'too_many_attempts');
  // Y también «Mi buzón»: es el mismo buzón.
  const login = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: b.email, password: b.password },
    remoteAddress: nuevaIp(),
  });
  assert.equal(login.statusCode, 429);
  db.prepare('DELETE FROM login_attempts WHERE ip = ?').run(`buzon:${b.mailboxId}`);
});

test('alta: sin copia del hash (409) o sin respuesta del motor (503) se pide hacerlo desde «Mi buzón»', async () => {
  const b = await buzon();
  db.prepare('DELETE FROM credenciales_buzon WHERE mailbox_id = ?').run(b.mailboxId);
  const engine = getEngine();
  const original = engine.readMailboxCredentials.bind(engine);
  try {
    engine.readMailboxCredentials = async () => null;
    const sinCopia = await webmail('alta', { host: WEBMAIL, user: b.email, password: b.password });
    assert.equal(sinCopia.statusCode, 409, sinCopia.body);
    assert.equal(sinCopia.json().code, 'password_unverifiable');
    assert.match(sinCopia.json().error, /«Mi buzón»/);

    engine.readMailboxCredentials = async () => {
      throw upstream('El motor de correo no responde.', 'engine_unreachable');
    };
    const caido = await webmail('alta', { host: WEBMAIL, user: b.email, password: b.password });
    assert.equal(caido.statusCode, 503, caido.body);
    assert.match(caido.json().error, /«Mi buzón»/);
  } finally {
    engine.readMailboxCredentials = original;
  }
  assert.equal(fallosDelBuzon(b.mailboxId), 0);
  const codigos = db.prepare('SELECT COUNT(*) AS c FROM webmail_passkey_enrolments WHERE mailbox_id = ?').get(b.mailboxId) as {
    c: number;
  };
  assert.equal(codigos.c, 0);
});

test('alta: con el máximo de llaves no se crea el enlace', async () => {
  const b = await buzon();
  const insertar = db.prepare(
    `INSERT INTO mailbox_passkeys (id, mailbox_id, credential_id, rp_id, public_key, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 10; i++) {
    insertar.run(`psk_lim${secuencia}_${i}`, b.mailboxId, `cred-${secuencia}-${i}`, 'otro.example', Buffer.alloc(8), 'Llave', Date.now());
  }
  const res = await webmail('alta', { host: WEBMAIL, user: b.email, password: b.password });
  assert.equal(res.statusCode, 409, res.body);
  assert.equal(res.json().code, 'passkey_limit');
});

/* ------------------------------- «Mi buzón» -------------------------------- */

test('de punta a punta: el titular añade la llave desde su correo y entra con ella en el webmail', async () => {
  const b = await buzon();
  const codigo = await pedirAlta(b);

  const datos = await pagina('/datos', { codigo });
  assert.equal(datos.statusCode, 200, datos.body);
  assert.deepEqual(datos.json(), { email: b.email, webmail: VUELTA });
  assert.equal(datos.headers['cache-control'], 'no-store');

  const ip = nuevaIp();
  const op = await pagina('/opciones', { codigo }, { ip });
  assert.equal(op.statusCode, 200, op.body);
  const { desafio, opciones } = op.json();
  assert.equal(opciones.rp.id, PANEL);
  assert.equal(opciones.user.name, b.email);
  assert.equal(opciones.user.displayName, b.email);
  assert.equal(opciones.authenticatorSelection.userVerification, 'required');

  const aut = new Autenticador();
  const alta = await pagina('', { codigo, desafio, respuesta: aut.registro(opciones, PORTAL), nombre: 'iPhone de Ana' }, { ip });
  assert.equal(alta.statusCode, 200, alta.body);
  assert.equal(alta.json().webmail, VUELTA);
  assert.equal(alta.json().llave.nombre, 'iPhone de Ana');
  assert.equal(alta.json().llave.host, PANEL);

  const registro = db
    .prepare("SELECT client_id, detail FROM audit_log WHERE action = 'portal.passkey_added' ORDER BY id DESC LIMIT 1")
    .get() as { client_id: string; detail: string };
  assert.equal(registro.client_id, b.clientId);
  assert.deepEqual(JSON.parse(registro.detail), { email: b.email, nombre: 'iPhone de Ana', host: PANEL, via: 'correo-web' });

  // El código ya no sirve.
  for (const ruta of ['/datos', '/opciones']) {
    const otraVez = await pagina(ruta, { codigo });
    assert.equal(otraVez.statusCode, 404, `${ruta}: ${otraVez.body}`);
    assert.equal(otraVez.json().code, 'passkey_enrol_invalid');
  }
  // Y Roundcube deja de ofrecerla.
  assert.deepEqual((await webmail('estado', { host: WEBMAIL, user: b.email })).json(), {
    ofrecer: false,
    tieneLlave: true,
    portal: PORTAL,
  });

  // La llave abre el webmail: la pantalla de acceso manda a ese «Mi buzón».
  const ipEntrada = nuevaIp();
  const cabeceras = { host: PANEL, 'x-forwarded-proto': 'https' };
  const opAcceso = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/llave/opciones',
    headers: cabeceras,
    payload: {},
    remoteAddress: ipEntrada,
  });
  assert.equal(opAcceso.statusCode, 200, opAcceso.body);
  const estado = crypto.randomBytes(24).toString('base64url');
  const entrada = await ctx.app.inject({
    method: 'POST',
    url: '/api/portal/llave/entrar',
    headers: cabeceras,
    payload: {
      desafio: opAcceso.json().desafio,
      respuesta: aut.acceso(opAcceso.json().opciones, PORTAL),
      webmail: WEBMAIL,
      estado,
    },
    remoteAddress: ipEntrada,
  });
  assert.equal(entrada.statusCode, 200, entrada.body);
  const vuelta = new URL(entrada.json().webmailUrl as string);
  assert.equal(vuelta.host, WEBMAIL);
  const canje = await ctx.app.inject({
    method: 'POST',
    url: '/api/webmail/llave',
    headers: { 'x-mailway-token': TOKEN },
    payload: { codigo: vuelta.searchParams.get('_codigo') },
  });
  assert.equal(canje.statusCode, 200, canje.body);

  // En esa sesión, la contraseña de Roundcube es la temporal: no es la
  // principal, pero tampoco un fallo del titular.
  const conTemporal = await webmail('alta', { host: WEBMAIL, user: b.email, password: canje.json().contrasena });
  assert.equal(conTemporal.statusCode, 403, conTemporal.body);
  assert.equal(conTemporal.json().code, 'app_password');
  assert.equal(fallosDelBuzon(b.mailboxId), 0);
});

test('el código solo vale en su «Mi buzón», una vez y mientras el buzón y su contraseña sigan igual', async () => {
  const b = await buzon();
  // Otro nombre del panel (el de marca blanca de otra empresa).
  const otra = await buzon();
  const panelAjeno = `panel.${otra.domain}`;
  nombreDeCliente(otra.clientId, panelAjeno, 'panel');

  const codigo = await pedirAlta(b);
  for (const opciones of [{ host: panelAjeno }, { host: PANEL, https: false }, { host: 'localhost', https: false }]) {
    for (const ruta of ['/datos', '/opciones']) {
      const res = await pagina(ruta, { codigo }, opciones);
      assert.equal(res.statusCode, 400, `${opciones.host}${ruta}: ${res.body}`);
      assert.equal(res.json().code, 'passkey_host');
    }
  }
  // En su nombre sigue valiendo.
  assert.equal((await pagina('/datos', { codigo })).statusCode, 200);

  // Caducado (10 minutos).
  db.prepare('UPDATE webmail_passkey_enrolments SET expires_at = ? WHERE mailbox_id = ?').run(Date.now() - 1, b.mailboxId);
  assert.equal((await pagina('/datos', { codigo })).json().code, 'passkey_enrol_invalid');

  // Cambiar la contraseña (aquí, desde el propio webmail) anula los pendientes.
  const antes = await pedirAlta(b);
  const cambio = await ctx.app.inject({
    method: 'POST',
    url: '/api/webmail/password',
    headers: { 'x-mailway-token': TOKEN },
    payload: { user: b.email, curpass: b.password, newpass: 'otra-clave-del-buzon-larga' },
  });
  assert.equal(cambio.statusCode, 200, cambio.body);
  b.password = 'otra-clave-del-buzon-larga';
  assert.equal((await pagina('/datos', { codigo: antes })).json().code, 'passkey_enrol_invalid');

  // Suspender el buzón lo anula, también si se reactiva enseguida.
  const suspendido = await pedirAlta(b);
  db.prepare("UPDATE mailboxes SET status = 'suspended' WHERE id = ?").run(b.mailboxId);
  assert.equal((await pagina('/datos', { codigo: suspendido })).json().code, 'passkey_enrol_invalid');
  db.prepare("UPDATE mailboxes SET status = 'active' WHERE id = ?").run(b.mailboxId);
  assert.equal((await pagina('/datos', { codigo: suspendido })).json().code, 'passkey_enrol_invalid');

  // Suspender el cliente, igual.
  const clienteSuspendido = await pedirAlta(b);
  db.prepare('UPDATE clients SET suspended = 1 WHERE id = ?').run(b.clientId);
  assert.equal((await pagina('/opciones', { codigo: clienteSuspendido })).json().code, 'passkey_enrol_invalid');
  db.prepare('UPDATE clients SET suspended = 0 WHERE id = ?').run(b.clientId);

  // Borrar el buzón se lleva sus códigos.
  const borrado = await pedirAlta(b);
  const baja = await ctx.app.inject({ method: 'DELETE', url: `/api/mailboxes/${b.mailboxId}`, headers: { cookie: ctx.adminCookie } });
  assert.equal(baja.statusCode, 200, baja.body);
  const quedan = db.prepare('SELECT COUNT(*) AS c FROM webmail_passkey_enrolments WHERE mailbox_id = ?').get(b.mailboxId) as {
    c: number;
  };
  assert.equal(quedan.c, 0);
  assert.equal((await pagina('/datos', { codigo: borrado })).json().code, 'passkey_enrol_invalid');
});

test('un código añade una sola llave, aunque lleguen dos a la vez', async () => {
  const b = await buzon();
  const codigo = await pedirAlta(b);
  const ip = nuevaIp();
  const preparar = async () => {
    const op = await pagina('/opciones', { codigo }, { ip });
    assert.equal(op.statusCode, 200, op.body);
    return { desafio: op.json().desafio as string, opciones: op.json().opciones };
  };
  const [p1, p2] = [await preparar(), await preparar()];
  const [r1, r2] = await Promise.all([
    pagina('', { codigo, desafio: p1.desafio, respuesta: new Autenticador().registro(p1.opciones, PORTAL) }, { ip }),
    pagina('', { codigo, desafio: p2.desafio, respuesta: new Autenticador().registro(p2.opciones, PORTAL) }, { ip }),
  ]);
  assert.deepEqual([r1.statusCode, r2.statusCode].sort(), [200, 404], `${r1.body} ${r2.body}`);
  const llaves = db.prepare('SELECT COUNT(*) AS c FROM mailbox_passkeys WHERE mailbox_id = ?').get(b.mailboxId) as { c: number };
  assert.equal(llaves.c, 1);

  // Un registro que no se comprueba no gasta el código: se puede reintentar.
  const otro = await buzon();
  const codigoOtro = await pedirAlta(otro);
  const op = await pagina('/opciones', { codigo: codigoOtro }, { ip });
  const ajena = await pagina(
    '',
    { codigo: codigoOtro, desafio: op.json().desafio, respuesta: new Autenticador().registro(op.json().opciones, 'https://falso.example') },
    { ip },
  );
  assert.equal(ajena.statusCode, 401, ajena.body);
  assert.equal(ajena.json().code, 'passkey_invalid');
  assert.equal((await registrar(codigoOtro)).statusCode, 200);
});

test('los códigos que no valen cuentan como fallos de llave por IP', async () => {
  const b = await buzon();
  const codigo = await pedirAlta(b);
  const ip = nuevaIp();
  const falso = () => crypto.randomBytes(32).toString('base64url');
  for (let i = 0; i < 20; i++) {
    const res = await pagina(i % 2 ? '/datos' : '/opciones', { codigo: i === 0 ? 'corto' : falso() }, { ip });
    assert.equal(res.statusCode, 404, res.body);
    assert.equal(res.json().code, 'passkey_enrol_invalid');
  }
  // Desde esa IP ya ni el bueno; desde otra, sí.
  assert.equal((await pagina('/datos', { codigo }, { ip })).statusCode, 429);
  assert.equal((await pagina('/datos', { codigo })).statusCode, 200);
  db.prepare("DELETE FROM login_attempts WHERE ip LIKE 'llave:%'").run();
});
