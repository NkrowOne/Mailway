import { test, before, after, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { getEngine } from '../src/engine';
import { anotarApiDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import type { EngineSettingsStatus, MailEngine } from '../src/engine/types';
import { esperarTareasCorreoWeb } from '../src/modules/correoweb';
import { marcaDeLaBienvenida } from '../src/modules/webmailacceso';
import { setInstanceSettings } from '../src/modules/settings';
import { bulwarkFalso, CONTRASENA, type BulwarkFalso } from './bulwark-falso';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Acceso a cada webmail solo para los buzones de su cliente
 * (POST /api/webmail/acceso, que preguntan Roundcube y la pasarela de
 * Bulwark) y la bienvenida de Bulwark (POST /api/webmail/bienvenida
 * y /bienvenida/vista): a quién se le muestra, con qué marca y que solo una vez.
 * Y el logotipo del servicio (/api/settings/marca-servicio), que la firma.
 */

const TOKEN = 'secreto-compartido-webmail-acceso';
const HOST = 'mail.mailway.test';
/** «Mi buzón» de los clientes sin panel de marca blanca: el de la instancia. */
const MI_BUZON = 'https://panel.mailway.test/mi-buzon';
let ctx: TestContext;
let falso: BulwarkFalso;
const tokenOriginal = config.webmailToken;
const bulwarkOriginal = { ...config.bulwark };

before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ mailHostname: HOST, panelUrl: 'https://panel.mailway.test' });
  config.webmailToken = TOKEN;
  falso = await bulwarkFalso();
});

after(() => {
  config.webmailToken = tokenOriginal;
});

afterEach(async () => {
  await esperarTareasCorreoWeb();
  Object.assign(config.bulwark, bulwarkOriginal);
  olvidarApiDelMotorParaPruebas();
});

function pedir(url: string, payload: object, token: string | null = TOKEN) {
  return ctx.app.inject({
    method: 'POST',
    url,
    headers: token === null ? {} : { 'x-mailway-token': token },
    payload,
  });
}

let secuencia = 0;

/** PNG con la cabecera IHDR de las dimensiones dadas. */
function png(ancho = 120, alto = 40): Buffer {
  const datos = Buffer.alloc(80);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(datos, 0);
  datos.writeUInt32BE(13, 8);
  datos.write('IHDR', 12, 'latin1');
  datos.writeUInt32BE(ancho, 16);
  datos.writeUInt32BE(alto, 20);
  return datos;
}

/**
 * Cliente con un dominio comprobado, su webmail propio activo y un buzón. Es
 * un cliente de antes de Bulwark: sigue con Roundcube hasta que la
 * administración lo pasa (los que nacen con Bulwark, en su propia prueba).
 */
async function empresa(nombre: string) {
  const { clientId } = await createClient(ctx, { name: nombre });
  db.prepare(`UPDATE clients SET webmail_motor = 'roundcube', bulwark_desde = NULL WHERE id = ?`).run(clientId);
  const { domain, domainId } = await createDomain(ctx, clientId, `empresa${++secuencia}-acceso.test`);
  const host = `webmail.${domain}`;
  db.prepare(
    `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
     VALUES (?, ?, ?, 'webmail', 'active', ?, ?)`,
  ).run(`wld_acc${secuencia}`, clientId, host, Date.now(), Date.now());
  const buzon = await createMailbox(ctx, domainId, 'ana');
  return { clientId, domain, domainId, host, ...buzon };
}

/** El motor de demostración como un Stalwart 0.16 con el CORS ya abierto, y Bulwark instalado (el falso). */
function conBulwark(): () => void {
  config.bulwark.url = falso.url;
  config.bulwark.adminPassword = CONTRASENA;
  config.bulwark.backendUrl = 'http://mailway-bulwark-gw:8080';
  anotarApiDelMotor('jmap016');
  const crudo = getEngine({ saltarMantenimiento: true }) as MailEngine & Record<string, unknown>;
  crudo.detectApi = async () => 'jmap016';
  crudo.ping = async () => ({ ok: true, api: 'jmap016' });
  crudo.getSettingsStatus = async (input: { trustedNetworks: string[] }): Promise<EngineSettingsStatus> => ({
    api: 'jmap016',
    hostname: HOST,
    forwardedHeaders: true,
    trustedNetworks: input.trustedNetworks,
    acme: null,
    certificateFiles: false,
    extra: { authBanExpiry: true, permissiveCors: true },
    restartRequired: [],
  });
  return () => {
    for (const k of ['detectApi', 'ping', 'getSettingsStatus']) delete (crudo as Record<string, unknown>)[k];
  };
}

describe('acceso a cada webmail', () => {
  test('sin secreto configurado la ruta no existe; con uno equivocado, 401', async () => {
    config.webmailToken = '';
    try {
      const res = await pedir('/api/webmail/acceso', { host: 'webmail.x.test', user: 'a@x.test' });
      assert.equal(res.statusCode, 404);
    } finally {
      config.webmailToken = TOKEN;
    }
    let res = await pedir('/api/webmail/acceso', { host: 'webmail.x.test', user: 'a@x.test' }, 'otro');
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().code, 'webmail_token_invalid');
    res = await pedir('/api/webmail/acceso', { host: 'webmail.x.test', user: 'a@x.test' }, null);
    assert.equal(res.statusCode, 401);
  });

  test('cada webmail de un cliente solo admite sus buzones; la dirección general, a todos', async () => {
    const a = await empresa('Empresa A');
    const b = await empresa('Empresa B');

    const permitido = async (host: string, user: string) => {
      const res = await pedir('/api/webmail/acceso', { host, user });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.headers['cache-control'], 'no-store');
      return res.json().permitido as boolean;
    };

    assert.equal(await permitido(a.host, a.email), true, 'su propio buzón');
    assert.equal(await permitido(a.host, a.email.toUpperCase()), true, 'sin distinguir mayúsculas');
    assert.equal(await permitido(a.host.toUpperCase() + '.', a.email), true, 'el nombre se normaliza');
    // Traefik publica el nombre también con puerto y punto final: no se cuela nadie por ahí.
    assert.equal(await permitido(`${a.host}.:443`, b.email), false, 'con puerto y punto final');
    assert.equal(await permitido(`${a.host}:`, b.email), false, 'con dos puntos al final');
    assert.equal(await permitido(a.host, b.email), false, 'un buzón de otro cliente');
    assert.equal(await permitido(b.host, a.email), false);
    assert.equal(await permitido(a.host, `nadie@${a.domain}`), false, 'algo que no es un buzón de Mailway');
    assert.equal(await permitido(a.host, 'admin'), false, 'otra cuenta del motor');

    // Un segundo webmail del mismo cliente (p. ej. tras un cambio de dominio) también es suyo.
    db.prepare(
      `INSERT INTO client_domains (id, client_id, hostname, kind, status, created_at)
       VALUES ('wld_acc_extra', ?, ?, 'webmail', 'pending_dns', ?)`,
    ).run(a.clientId, `correo.${a.domain}`, Date.now());
    assert.equal(await permitido(`correo.${a.domain}`, a.email), true);
    assert.equal(await permitido(`correo.${a.domain}`, b.email), false);

    // La dirección general (no es de ningún cliente) y el panel de marca de un cliente no limitan.
    assert.equal(await permitido(HOST, a.email), true);
    assert.equal(await permitido('webmail.otro-servidor.test', b.email), true);
    db.prepare(
      `INSERT INTO client_domains (id, client_id, hostname, kind, status, created_at)
       VALUES ('wld_acc_panel', ?, ?, 'panel', 'active', ?)`,
    ).run(a.clientId, `panel.${a.domain}`, Date.now());
    assert.equal(await permitido(`panel.${a.domain}`, b.email), true);
  });

  test('durante un cambio de dominio, el usuario del motor anterior sigue siendo del cliente', async () => {
    const a = await empresa('Empresa con cambio');
    const b = await empresa('Empresa vecina');
    // El motor aún conoce el buzón por su usuario anterior (resolverBuzon lo mira).
    db.prepare('UPDATE mailboxes SET usuario_motor = ? WHERE id = ?').run(`ana@antiguo-${a.domain}`, a.mailboxId);
    let res = await pedir('/api/webmail/acceso', { host: a.host, user: `ana@antiguo-${a.domain}` });
    assert.equal(res.json().permitido, true);
    res = await pedir('/api/webmail/acceso', { host: b.host, user: `ana@antiguo-${a.domain}` });
    assert.equal(res.json().permitido, false);
  });

  test('cuerpo no válido: 400', async () => {
    let res = await pedir('/api/webmail/acceso', { host: 'no es un nombre', user: 'a@x.test' });
    assert.equal(res.statusCode, 400);
    res = await pedir('/api/webmail/acceso', { host: 'webmail.x.test', user: '' });
    assert.equal(res.statusCode, 400);
    res = await pedir('/api/webmail/acceso', { host: 'webmail.x.test' });
    assert.equal(res.statusCode, 400);
  });
});

describe('bienvenida de Bulwark', () => {
  test('solo a los buzones que ya existían cuando el cliente pasó de Roundcube, y una sola vez', async () => {
    const restaurar = conBulwark();
    try {
      const a = await empresa('Acme Asesores');
      const vecino = await empresa('Vecino');
      setInstanceSettings({ brandName: 'Servicio de Correo' });
      const subida = await ctx.app.inject({
        method: 'PUT',
        url: '/api/settings/marca-servicio/imagenes/logoClaro',
        headers: { cookie: ctx.adminCookie },
        payload: { imagen: `data:image/png;base64,${png().toString('base64')}` },
      });
      assert.equal(subida.statusCode, 200, subida.body);

      // Aún con Roundcube: nada.
      let res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), { mostrar: false });

      // La administración lo pasa a Bulwark: queda anotado cuándo.
      const antes = Date.now();
      res = await ctx.app.inject({
        method: 'PUT',
        url: `/api/clients/${a.clientId}/webmail`,
        headers: { cookie: ctx.adminCookie },
        payload: { motor: 'bulwark' },
      });
      assert.equal(res.statusCode, 200, res.body);
      const desde = (db.prepare('SELECT bulwark_desde FROM clients WHERE id = ?').get(a.clientId) as { bulwark_desde: number })
        .bulwark_desde;
      assert.ok(desde >= antes, 'bulwark_desde anotado al cambiar');

      // Elegirlo otra vez no mueve la fecha.
      await new Promise((r) => setTimeout(r, 5));
      await ctx.app.inject({
        method: 'PUT',
        url: `/api/clients/${a.clientId}/webmail`,
        headers: { cookie: ctx.adminCookie },
        payload: { motor: 'bulwark' },
      });
      assert.equal(
        (db.prepare('SELECT bulwark_desde FROM clients WHERE id = ?').get(a.clientId) as { bulwark_desde: number }).bulwark_desde,
        desde,
      );

      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      const cuerpo = res.json();
      assert.equal(cuerpo.mostrar, true);
      // La firma el servicio (su nombre y su logotipo), no la empresa del cliente.
      assert.deepEqual(cuerpo.marca, {
        nombre: 'Servicio de Correo',
        logoClaro: `data:image/png;base64,${png().toString('base64')}`,
        logoOscuro: null,
      });
      assert.deepEqual(cuerpo.funciones, { calendario: true, contactos: true });
      assert.equal(cuerpo.miBuzonUrl, MI_BUZON);
      assert.equal(res.headers['cache-control'], 'no-store');

      // En el webmail de otro cliente, o para un buzón de otro cliente, nunca.
      res = await pedir('/api/webmail/bienvenida', { host: vecino.host, user: a.email });
      assert.deepEqual(res.json(), { mostrar: false });
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: vecino.email });
      assert.deepEqual(res.json(), { mostrar: false });

      // Un buzón creado después del cambio no tiene nada que «cambiar», pero
      // sí su «Mi buzón» (Configuración → «Cambiar contraseña»).
      const nuevo = await createMailbox(ctx, a.domainId, 'luis');
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: nuevo.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: MI_BUZON });

      // La guía a petición (repaso): también a un buzón nuevo, nunca fuera de su webmail.
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: nuevo.email, repaso: true });
      assert.equal(res.json().mostrar, true);
      res = await pedir('/api/webmail/bienvenida', { host: vecino.host, user: a.email, repaso: true });
      assert.deepEqual(res.json(), { mostrar: false });

      // Vista: ya no se muestra (tampoco en otro dispositivo).
      res = await pedir('/api/webmail/bienvenida/vista', { host: a.host, user: a.email });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().marcada, true);
      res = await pedir('/api/webmail/bienvenida/vista', { host: a.host, user: a.email });
      assert.equal(res.json().marcada, false, 'la segunda vez no cambia nada');
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: MI_BUZON });
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email, repaso: true });
      assert.equal(res.json().mostrar, true, 'la guía a petición sigue disponible');

      // Marcar desde el webmail de otro cliente no toca nada.
      res = await pedir('/api/webmail/bienvenida/vista', { host: vecino.host, user: a.email });
      assert.equal(res.json().marcada, false);

      // Volver a Roundcube y otra vez a Bulwark: el que ya la vio no la vuelve a ver.
      await ctx.app.inject({
        method: 'PUT',
        url: `/api/clients/${a.clientId}/webmail`,
        headers: { cookie: ctx.adminCookie },
        payload: { motor: 'roundcube' },
      });
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: nuevo.email });
      assert.deepEqual(res.json(), { mostrar: false }, 'con Roundcube, nada');
      await ctx.app.inject({
        method: 'PUT',
        url: `/api/clients/${a.clientId}/webmail`,
        headers: { cookie: ctx.adminCookie },
        payload: { motor: 'bulwark' },
      });
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: MI_BUZON });
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: nuevo.email });
      assert.equal(res.json().mostrar, true, 'el que llegó con el primer cambio la ve con el segundo');
    } finally {
      restaurar();
    }
  });

  test('pasar a todos de una vez anota el cambio de los que venían de Roundcube', async () => {
    const restaurar = conBulwark();
    try {
      const a = await empresa('Todos A');
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/settings/correo-web/todos',
        headers: { cookie: ctx.adminCookie },
        payload: { motor: 'bulwark' },
      });
      assert.equal(res.statusCode, 200, res.body);
      const fila = db.prepare('SELECT webmail_motor, bulwark_desde FROM clients WHERE id = ?').get(a.clientId) as {
        webmail_motor: string;
        bulwark_desde: number | null;
      };
      assert.equal(fila.webmail_motor, 'bulwark');
      assert.ok(fila.bulwark_desde !== null);
      const bienvenida = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      assert.equal(bienvenida.json().mostrar, true);
    } finally {
      db.prepare(`UPDATE clients SET webmail_motor = 'roundcube'`).run();
      restaurar();
    }
  });

  test('si Bulwark deja de servirse (motor 0.15), no se muestra', async () => {
    const restaurar = conBulwark();
    try {
      const a = await empresa('Sin servicio');
      db.prepare(`UPDATE clients SET webmail_motor = 'bulwark', bulwark_desde = ? WHERE id = ?`).run(Date.now() + 1000, a.clientId);
      let res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      assert.equal(res.json().mostrar, true);
      anotarApiDelMotor('rest015');
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email });
      assert.deepEqual(res.json(), { mostrar: false });
      res = await pedir('/api/webmail/bienvenida', { host: a.host, user: a.email, repaso: true });
      assert.deepEqual(res.json(), { mostrar: false }, 'tampoco la guía a petición');
    } finally {
      db.prepare(`UPDATE clients SET webmail_motor = 'roundcube'`).run();
      restaurar();
    }
  });

  test('«Mi buzón» va siempre a los buzones del cliente con Bulwark, con su panel de marca', async () => {
    const restaurar = conBulwark();
    try {
      // Nace con Bulwark: nada que «cambiar», ni la bienvenida.
      const { clientId } = await createClient(ctx, { name: 'Nacida con Bulwark' });
      const { domain, domainId } = await createDomain(ctx, clientId, `nacida${++secuencia}-acceso.test`);
      const host = `webmail.${domain}`;
      db.prepare(
        `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
         VALUES (?, ?, ?, 'webmail', 'active', ?, ?)`,
      ).run(`wld_nac${secuencia}`, clientId, host, Date.now(), Date.now());
      db.prepare(`UPDATE clients SET webmail_motor = 'bulwark', bulwark_desde = NULL WHERE id = ?`).run(clientId);
      const buzon = await createMailbox(ctx, domainId, 'eva');
      let res = await pedir('/api/webmail/bienvenida', { host, user: buzon.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: MI_BUZON });

      // Con su panel de marca blanca activo, el suyo (en minúsculas); uno pendiente no cuenta.
      db.prepare(
        `INSERT INTO client_domains (id, client_id, hostname, kind, status, created_at)
         VALUES (?, ?, ?, 'panel', 'pending_dns', ?)`,
      ).run(`wld_nacp${secuencia}`, clientId, `pendiente.${domain}`, Date.now());
      res = await pedir('/api/webmail/bienvenida', { host, user: buzon.email });
      assert.equal(res.json().miBuzonUrl, MI_BUZON);
      db.prepare(
        `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
         VALUES (?, ?, ?, 'panel', 'active', ?, ?)`,
      ).run(`wld_naca${secuencia}`, clientId, `Panel.${domain}`, Date.now(), Date.now());
      res = await pedir('/api/webmail/bienvenida', { host, user: buzon.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: `https://panel.${domain}/mi-buzon` });
      res = await pedir('/api/webmail/bienvenida', { host, user: buzon.email, repaso: true });
      assert.equal(res.json().miBuzonUrl, `https://panel.${domain}/mi-buzon`, 'también con la guía');

      // Fuera de su webmail, a otra empresa o con Roundcube, nada.
      const vecino = await empresa('Vecina de la nacida');
      res = await pedir('/api/webmail/bienvenida', { host: vecino.host, user: buzon.email });
      assert.deepEqual(res.json(), { mostrar: false });
      res = await pedir('/api/webmail/bienvenida', { host: HOST, user: buzon.email });
      assert.deepEqual(res.json(), { mostrar: false }, 'la dirección general no es de ningún cliente');
      db.prepare(`UPDATE clients SET webmail_motor = 'roundcube' WHERE id = ?`).run(clientId);
      res = await pedir('/api/webmail/bienvenida', { host, user: buzon.email });
      assert.deepEqual(res.json(), { mostrar: false });

      // Con el panel de la instancia en http (desarrollo), sin enlace: como en Bulwark.
      db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(clientId);
      db.prepare(`DELETE FROM client_domains WHERE client_id = ? AND kind = 'panel'`).run(clientId);
      setInstanceSettings({ panelUrl: 'http://127.0.0.1:4100' });
      res = await pedir('/api/webmail/bienvenida', { host, user: buzon.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: null });
    } finally {
      setInstanceSettings({ panelUrl: 'https://panel.mailway.test' });
      db.prepare(`UPDATE clients SET webmail_motor = 'roundcube'`).run();
      restaurar();
    }
  });

  test('las rutas de la bienvenida exigen el secreto del webmail', async () => {
    let res = await pedir('/api/webmail/bienvenida', { host: 'webmail.x.test', user: 'a@x.test' }, 'otro');
    assert.equal(res.statusCode, 401);
    res = await pedir('/api/webmail/bienvenida/vista', { host: 'webmail.x.test', user: 'a@x.test' }, null);
    assert.equal(res.statusCode, 401);
  });
});

describe('acceso único: la dirección general lleva a cada titular a su correo web', () => {
  const GENERAL = 'webmail.mailway.test';
  const destino = async (user: string) => {
    const res = await pedir('/api/webmail/destino', { user });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.headers['cache-control'], 'no-store');
    return res.json() as { usuario: string; correoWeb: string };
  };

  test('exige el secreto del webmail', async () => {
    assert.equal((await pedir('/api/webmail/destino', { user: 'a@x.test' }, 'otro')).statusCode, 401);
    assert.equal((await pedir('/api/webmail/destino', { user: 'a@x.test' }, null)).statusCode, 401);
  });

  test('Bulwark o Roundcube según el cliente; lo que no existe responde como un buzón de Roundcube', async () => {
    const a = await empresa('Única Bulwark');
    const b = await empresa('Única Roundcube');
    const restaurar = conBulwark();
    try {
      db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(a.clientId);
      assert.deepEqual(await destino(a.email), { usuario: a.email, correoWeb: 'bulwark' });
      assert.deepEqual(await destino(b.email), { usuario: b.email, correoWeb: 'roundcube' });
      for (const nadie of ['nadie@no-existe.test', `nadie@${a.domain}`, 'sin-arroba']) {
        assert.deepEqual(await destino(nadie), { usuario: nadie, correoWeb: 'roundcube' });
      }
      // Durante un cambio de dominio entra con su usuario del motor.
      db.prepare('UPDATE mailboxes SET usuario_motor = ? WHERE id = ?').run('ana@anterior.test', a.mailboxId);
      assert.deepEqual(await destino(a.email), { usuario: 'ana@anterior.test', correoWeb: 'bulwark' });
      // Con el cambio de usuario a medias, lo tecleado y sin error.
      db.prepare('UPDATE mailboxes SET usuario_cambiando_a = ? WHERE id = ?').run(a.email, a.mailboxId);
      assert.deepEqual(await destino(a.email), { usuario: a.email, correoWeb: 'bulwark' });
      db.prepare('UPDATE mailboxes SET usuario_motor = NULL, usuario_cambiando_a = NULL WHERE id = ?').run(a.mailboxId);
    } finally {
      restaurar();
    }
    // Sin Bulwark en servicio, Roundcube para todos.
    Object.assign(config.bulwark, bulwarkOriginal);
    olvidarApiDelMotorParaPruebas();
    assert.deepEqual(await destino(a.email), { usuario: a.email, correoWeb: 'roundcube' });
  });

  test('la bienvenida de Bulwark, también en la dirección general', async () => {
    const a = await empresa('Única bienvenida');
    const restaurar = conBulwark();
    try {
      setInstanceSettings({ webmailUrl: `https://${GENERAL}` });
      db.prepare(`UPDATE clients SET webmail_motor = 'bulwark', bulwark_desde = ? WHERE id = ?`).run(Date.now() + 1000, a.clientId);
      let res = await pedir('/api/webmail/bienvenida', { host: GENERAL, user: a.email });
      assert.equal(res.json().mostrar, true, res.body);
      assert.equal(res.json().miBuzonUrl, MI_BUZON);
      res = await pedir('/api/webmail/bienvenida/vista', { host: GENERAL, user: a.email });
      assert.equal(res.json().marcada, true);
      res = await pedir('/api/webmail/bienvenida', { host: GENERAL, user: a.email });
      assert.deepEqual(res.json(), { mostrar: false, miBuzonUrl: MI_BUZON });
      // Otro nombre que no es de nadie sigue sin decir nada.
      res = await pedir('/api/webmail/bienvenida', { host: 'webmail.desconocido.test', user: a.email });
      assert.deepEqual(res.json(), { mostrar: false });
    } finally {
      setInstanceSettings({ webmailUrl: '' });
      restaurar();
    }
  });
});

describe('logotipo del servicio', () => {
  function como(cookie: string | null, method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) {
    return ctx.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });
  }

  test('solo la administración lo sube, lo ve y lo quita; con las reglas de las imágenes de marca', async () => {
    const base = '/api/settings/marca-servicio';
    const imagen = { imagen: `data:image/png;base64,${png(200, 60).toString('base64')}` };

    // Sin sesión, nada.
    assert.equal((await como(null, 'GET', base)).statusCode, 401);
    assert.equal((await como(null, 'PUT', `${base}/imagenes/logoOscuro`, imagen)).statusCode, 401);

    let res = await como(ctx.adminCookie, 'PUT', `${base}/imagenes/logoOscuro`, imagen);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().imagen.ancho, 200);
    assert.match(res.json().imagen.url, /^\/api\/settings\/marca-servicio\/imagenes\/logoOscuro\?v=\d+$/);

    res = await como(ctx.adminCookie, 'GET', `${base}/imagenes/logoOscuro`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');

    // SVG (código, no imagen), huecos que no existen y tamaños fuera de rango: no.
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    res = await como(ctx.adminCookie, 'PUT', `${base}/imagenes/logoClaro`, { imagen: `data:image/svg+xml;base64,${svg}` });
    assert.equal(res.json().code, 'invalid_image');
    res = await como(ctx.adminCookie, 'PUT', `${base}/imagenes/favicon`, imagen);
    assert.equal(res.json().code, 'brand_slot_not_found');
    res = await como(ctx.adminCookie, 'PUT', `${base}/imagenes/logoClaro`, {
      imagen: `data:image/png;base64,${png(4, 4).toString('base64')}`,
    });
    assert.equal(res.json().code, 'image_dimensions');

    // Un usuario de un cliente no lo toca.
    const usuario = (await createClient(ctx, { name: 'Cliente sin permiso', withUser: true })).userCookie!;
    assert.equal((await como(usuario, 'GET', base)).statusCode, 403);
    assert.equal((await como(usuario, 'PUT', `${base}/imagenes/logoClaro`, imagen)).statusCode, 403);
    assert.equal((await como(usuario, 'DELETE', `${base}/imagenes/logoOscuro`)).statusCode, 403);

    res = await como(ctx.adminCookie, 'DELETE', `${base}/imagenes/logoOscuro`);
    assert.equal(res.statusCode, 200);
    res = await como(ctx.adminCookie, 'GET', base);
    assert.equal(res.json().imagenes.logoOscuro, null);
    assert.equal((await como(ctx.adminCookie, 'GET', `${base}/imagenes/logoOscuro`)).statusCode, 404);
  });

  test('sin logotipo propio, la bienvenida la firma Nubimio (el script lleva su logotipo)', async () => {
    const base = '/api/settings/marca-servicio';
    await como(ctx.adminCookie, 'DELETE', `${base}/imagenes/logoClaro`);
    await como(ctx.adminCookie, 'DELETE', `${base}/imagenes/logoOscuro`);
    setInstanceSettings({ brandName: 'Otro nombre' });
    assert.deepEqual(marcaDeLaBienvenida(), { nombre: 'Nubimio', logoClaro: null, logoOscuro: null });

    const imagen = `data:image/png;base64,${png().toString('base64')}`;
    await como(ctx.adminCookie, 'PUT', `${base}/imagenes/logoOscuro`, { imagen });
    assert.deepEqual(marcaDeLaBienvenida(), { nombre: 'Otro nombre', logoClaro: null, logoOscuro: imagen });
  });
});
