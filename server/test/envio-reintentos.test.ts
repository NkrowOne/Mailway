import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Transporter } from 'nodemailer';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { setEngineSettings } from '../src/modules/settings';
import {
  cifrarCredencialSmtp,
  describeSmtpError,
  esperaDeConexion,
  forgetApiKey,
  getTransport,
  parseSmtpCredentials,
  setTransportFactoryForTests,
} from '../src/modules/transactional';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';
import { smtpFalso, type OpcionesSmtpFalso, type SmtpFalso } from './smtp-falso';

/*
 * /v1/send con el transporte real contra un SMTP en local: varios correos
 * seguidos y reintentos con la misma Idempotency-Key cuando el envío falla.
 */

let ctx: TestContext;
let key: string;
let keyId: string;
let smtp: SmtpFalso;
let opciones: OpcionesSmtpFalso;

before(async () => {
  ctx = await adminContext();
  const { clientId } = await createClient(ctx);
  // Sin límite por minuto: aquí se envían más de treinta seguidos.
  db.prepare('UPDATE plans SET api_per_minute_limit = 0').run();
  const { domainId } = await createDomain(ctx, clientId);
  const { mailboxId, email } = await createMailbox(ctx, domainId, 'facturas');
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/apikeys',
    headers: { cookie: ctx.adminCookie },
    payload: { clientId, name: 'Facturas', senderMailboxId: mailboxId },
  });
  key = res.json().key;
  keyId = res.json().info.id;
  opciones = { usuario: email, clave: parseSmtpCredentials(credencial().smtp_password_enc).plain };
  config.demoMode = false;
});

after(() => {
  config.demoMode = true;
});

const credencial = () =>
  db.prepare('SELECT smtp_password_enc FROM api_keys WHERE id = ?').get(keyId) as { smtp_password_enc: string };

/** Una prueba con su propio servidor; al acabar se cierran las conexiones y los ajustes vuelven a los de partida. */
async function conSmtp(ajustes: Partial<OpcionesSmtpFalso>, prueba: (puerto: number, mias: OpcionesSmtpFalso) => Promise<void>) {
  const mias = { ...opciones, ...ajustes };
  smtp = smtpFalso(mias);
  const puerto = await smtp.listen();
  setEngineSettings({
    kind: 'stalwart',
    url: 'http://127.0.0.1:1',
    adminUser: 'admin',
    adminPassword: 'x',
    smtpHost: '127.0.0.1',
    smtpPort: puerto,
    smtpSecure: false,
  });
  try {
    await prueba(puerto, mias);
  } finally {
    forgetApiKey(keyId);
    await smtp.close();
  }
}

async function enviar(asunto: string, clave?: string) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/v1/send',
    headers: { authorization: `Bearer ${key}`, ...(clave ? { 'idempotency-key': clave } : {}) },
    payload: { to: 'cliente@externo.test', subject: asunto, text: 'Adjunta.' },
  });
  assert.equal(res.statusCode, 200, res.body);
  const { status, error, code } = res.json() as { status: string; error?: string; code?: string };
  return { status, error, repetida: res.headers['idempotent-replayed'] === 'true', ...(code ? { code } : {}) };
}

test('salen todos los correos seguidos aunque el servidor admita diez por conexión', async () => {
  await conSmtp({ maxPorConexion: 10 }, async () => {
    for (let i = 1; i <= 24; i++) assert.deepEqual(await enviar(`Seguido ${i}`), { status: 'sent', error: undefined, repetida: false });
    assert.equal(smtp.mensajes.length, 24);
    assert.equal(smtp.conexiones(), 3);
  });
});

test('con el servidor parado, el reintento con la misma clave sale al volver, una sola vez', async () => {
  await conSmtp({}, async (puerto, mias) => {
    await smtp.close();
    const parado = await enviar('Factura 1', 'factura-1');
    assert.equal(parado.status, 'failed');
    assert.deepEqual({ ...(await enviar('Factura 1', 'factura-1')), error: '' }, { status: 'failed', error: '', repetida: false });

    smtp = smtpFalso(mias);
    await smtp.listen(puerto);
    assert.deepEqual(await enviar('Factura 1', 'factura-1'), { status: 'sent', error: undefined, repetida: false });
    assert.deepEqual(await enviar('Factura 1', 'factura-1'), { status: 'sent', error: undefined, repetida: true });
    assert.equal(smtp.mensajes.length, 1);
  });
});

const PASAJEROS: [string, string, Partial<OpcionesSmtpFalso>][] = [
  ['bloqueado', 'cierra la conexión nada más aceptarla', { cierraAlAceptar: true }],
  ['temporal', 'contesta un 4xx', { respuestaMail: '451 4.3.0 Vuelve a intentarlo más tarde.' }],
];
for (const [clave, caso, ajuste] of PASAJEROS) {
  test(`si el servidor ${caso}, la misma clave vuelve a intentarlo`, async () => {
    await conSmtp(ajuste, async (_puerto, mias) => {
      assert.equal((await enviar('Aviso', clave)).status, 'failed');
      Object.assign(mias, { cierraAlAceptar: false, respuestaMail: undefined });
      assert.deepEqual(await enviar('Aviso', clave), { status: 'sent', error: undefined, repetida: false });
      assert.equal(smtp.mensajes.length, 1);
    });
  });
}

test('una credencial rechazada no se vuelve a probar enseguida; una renovada, al momento', async () => {
  await conSmtp({ clave: 'renovada' }, async () => {
    const primero = await enviar('Aviso', 'acceso');
    assert.match(primero.error!, /Invalid login: 535/);
    const { error, ...segundo } = await enviar('Aviso', 'acceso');
    assert.deepEqual(segundo, { status: 'failed', repetida: false });
    assert.match(error!, /ha rechazado la credencial de envío\. Esta clave no puede enviar durante 15 min\./);
    assert.equal(smtp.autenticaciones.length, 1, 'el segundo no contacta con el servidor');

    const { smtp_password_enc: anterior } = credencial();
    const guardar = db.prepare('UPDATE api_keys SET smtp_password_enc = ? WHERE id = ?');
    guardar.run(cifrarCredencialSmtp('renovada', 'ref'), keyId);
    try {
      assert.deepEqual(await enviar('Aviso', 'acceso'), { status: 'sent', error: undefined, repetida: false });
    } finally {
      guardar.run(anterior, keyId);
    }
  });
});

test('la pausa tras un rechazo crece: 15 minutos, 30, una hora dos veces y desde ahí 4 horas', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let accesos = 0;
  setTransportFactoryForTests(
    () =>
      ({
        sendMail: async () => {
          accesos += 1;
          throw Object.assign(new Error('Invalid login: 535 5.7.8'), { code: 'EAUTH', responseCode: 535 });
        },
        close: () => undefined,
      }) as unknown as Transporter,
  );
  const probar = async (id = 'key_pausa') => {
    const cred = { usuario: 'a@ejemplo.com', remitente: 'a@ejemplo.com' };
    const destino = { smtpHost: 'mailway-mail', smtpPort: 465, smtpSecure: true };
    await getTransport(id, cred, 'rota', destino, 'mail.ejemplo.com').sendMail({ to: 'b@externo.test' });
  };
  try {
    for (const minutos of [15, 30, 60, 60, 240, 240]) {
      const antes = accesos;
      await assert.rejects(probar(), /Invalid login/);
      t.mock.timers.tick(minutos * 60_000 - 1000);
      await assert.rejects(probar(), /no puede enviar durante 1 min\./);
      await assert.rejects(probar('form_pausa'), /^Error: el servidor de correo ha rechazado la credencial de envío \(Invalid login/);
      assert.equal(accesos, antes + 1);
      t.mock.timers.tick(1000);
    }
  } finally {
    setTransportFactoryForTests(null);
  }
});

test('un destinatario rechazado no se repite: volvería a rechazarse', async () => {
  await conSmtp({ rechaza: ['cliente@externo.test'] }, async () => {
    const primero = await enviar('Aviso', 'rechazado');
    assert.equal(primero.status, 'failed');
    assert.equal(primero.code, undefined);
    assert.deepEqual(await enviar('Aviso', 'rechazado'), { ...primero, repetida: true });
  });
});

test('si la conexión se corta con el contenido ya enviado, lo dice y no se repite: podría llegar dos veces', async () => {
  await conSmtp({ cortaTrasContenido: true }, async (_puerto, mias) => {
    const primero = await enviar('Aviso', 'cortado');
    assert.equal(primero.status, 'failed');
    assert.equal(primero.code, 'delivery_unknown');
    assert.match(primero.error ?? '', /no hay confirmación de que el mensaje se haya enviado/);
    mias.cortaTrasContenido = false;
    assert.deepEqual(await enviar('Aviso', 'cortado'), { ...primero, repetida: true });
    assert.equal(smtp.mensajes.length, 1);
  });
});

test('el límite de mensajes por conexión del servidor se explica', () => {
  const err = new Error('Mail command failed: 452 4.4.5 Maximum number of messages per session exceeded.');
  assert.match(describeSmtpError(err, 'mail.ejemplo.com'), /al menos 10 en los límites de sesión del servidor de correo/);
});

test('las conexiones nuevas esperan su turno: nunca más de cuatro en un mismo segundo', () => {
  const inicio = performance.now() + 60_000; // la última prueba: da turnos por delante de los de las demás
  const salidas = Array.from({ length: 10 }, (_, i) => i * 10 + esperaDeConexion(inicio + i * 10));
  assert.deepEqual(salidas.map((t) => Math.round(t)), [0, 10, 20, 30, 1000, 1010, 1020, 1030, 2000, 2010]);
  assert.equal(esperaDeConexion(inicio + 10_000), 0, 'pasada la ráfaga, no se espera');
});
