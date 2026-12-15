import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { getEngine } from '../src/engine';
import { esperarTrasladosAjustes } from '../src/modules/ajustesbulwark';
import type { CambioDominioVista } from '../src/modules/domainmigrations';
import { setInstanceSettings } from '../src/modules/settings';
import { instalarDnsFalso } from './dns-falso';
import { adminContext, createClient, createDomain, createMailbox, crearCambioDeDominio, marcarDnsActivo, type TestContext } from './helpers';

/*
 * Ajustes y plantillas del correo web nuevo tras un cambio de dominio, contra
 * Stalwart 0.16 y Bulwark 1.17.2 DE VERDAD: el cambio por las rutas reales
 * («Pasar», «Actualizar dispositivos» y la baja), y los ajustes escritos y
 * leídos en Bulwark como lo hace el navegador del titular.
 *
 * Solo se ejecuta con los dos contenedores (Bulwark con JMAP_SERVER_URL hacia
 * ese motor y SETTINGS_SYNC_ENABLED=true); si no, se omite entera:
 *
 *   eval "$(server/test/motor016-arrancar.sh)"
 *   # Bulwark con la configuración de deploy/bulwark/README.md, su API en
 *   # MAILWAY_TEST_BULWARK_URL y su ADMIN_PASSWORD en MAILWAY_TEST_BULWARK_PASSWORD.
 *   cd server && node --test --import tsx --import ./test/env.ts \
 *     --import ./test/env-real.ts test/ajustesbulwark-real.test.ts
 */

const URL_MOTOR = (process.env.MAILWAY_TEST_MOTOR_URL ?? '').replace(/\/+$/, '');
const USUARIO_MOTOR = process.env.MAILWAY_TEST_MOTOR_USER || 'admin';
const CLAVE_MOTOR = process.env.MAILWAY_TEST_MOTOR_PASSWORD ?? '';
const URL_BULWARK = (process.env.MAILWAY_TEST_BULWARK_URL ?? '').replace(/\/+$/, '');
const CLAVE_BULWARK = process.env.MAILWAY_TEST_BULWARK_PASSWORD ?? '';

function motivoParaOmitir(): string | false {
  if (!URL_MOTOR || !CLAVE_MOTOR || process.env.MAILWAY_TEST_MOTOR_API !== 'jmap016') {
    return 'Sin Stalwart 0.16 real: server/test/motor016-arrancar.sh';
  }
  if (!URL_BULWARK || !CLAVE_BULWARK) return 'Sin Bulwark real: define MAILWAY_TEST_BULWARK_URL y MAILWAY_TEST_BULWARK_PASSWORD';
  if (config.demoMode) return 'El panel sigue en modo demostración: ejecuta la prueba con --import ./test/env-real.ts';
  return false;
}

const omitir = motivoParaOmitir();
const sufijo = crypto.randomBytes(3).toString('hex');

/** Bulwark como el navegador del titular: inicia sesión y lee o guarda sus ajustes. */
async function comoTitular(usuario: string, clave: string) {
  const configuracion = (await (await fetch(`${URL_BULWARK}/api/config`)).json()) as { jmapServerUrl: string };
  const servidor = configuracion.jmapServerUrl;
  const sesion = await fetch(`${URL_BULWARK}/api/auth/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ serverUrl: servidor, username: usuario, password: clave }),
  });
  assert.equal(sesion.status, 200, `sesión de ${usuario} en Bulwark: ${await sesion.clone().text()}`);
  const cookie = sesion.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .join('; ');
  return {
    servidor,
    async leer(): Promise<Record<string, any> | null> {
      const res = await fetch(`${URL_BULWARK}/api/settings`, {
        headers: { cookie, 'x-settings-username': usuario, 'x-settings-server': servidor },
      });
      assert.equal(res.status, 200, await res.clone().text());
      return ((await res.json()) as { settings: Record<string, any> | null }).settings;
    },
    async escribir(ajustes: Record<string, unknown>): Promise<void> {
      const res = await fetch(`${URL_BULWARK}/api/settings`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ username: usuario, serverUrl: servidor, settings: ajustes }),
      });
      assert.equal(res.status, 200, await res.clone().text());
    },
  };
}

/** JMAP de administración del motor (para ver sus contraseñas de aplicación). */
async function jmapAdmin(llamada: [string, Record<string, unknown>]): Promise<any> {
  const res = await fetch(`${URL_MOTOR}/jmap`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${USUARIO_MOTOR}:${CLAVE_MOTOR}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], methodCalls: [[...llamada, 'c']] }),
  });
  assert.equal(res.status, 200);
  const [nombre, args] = ((await res.json()) as { methodResponses: [string, any][] }).methodResponses[0]!;
  assert.equal(nombre, llamada[0], JSON.stringify(args));
  return args;
}

async function contrasenasTemporales(direccion: string): Promise<string[]> {
  const [local, dominio] = direccion.split('@') as [string, string];
  const dominioId = (await jmapAdmin(['x:Domain/query', { filter: { name: dominio } }])).ids[0];
  const cuentaId = (await jmapAdmin(['x:Account/query', { filter: { name: local, domainId: dominioId } }])).ids[0];
  assert.ok(cuentaId, `cuenta de ${direccion}`);
  const lista = (await jmapAdmin(['x:AppPassword/get', { accountId: cuentaId, properties: ['id', 'description'] }])).list as {
    description?: string;
  }[];
  return lista.map((a) => a.description ?? '').filter((d) => d.startsWith('mw-bulwark-ajustes-'));
}

describe('ajustes del correo web nuevo tras un cambio de dominio, con Stalwart 0.16 y Bulwark reales', {
  skip: omitir,
  concurrency: false,
  timeout: 240_000,
}, () => {
  let ctx: TestContext;
  const original = { ...config.bulwark };

  function admin(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, ...(payload ? { payload } : {}) });
  }

  function esperarOk(res: LightMyRequestResponse, que: string): any {
    assert.equal(res.statusCode, 200, `${que}: ${res.statusCode} ${res.body}`);
    return res.json();
  }

  after(() => {
    Object.assign(config.bulwark, original);
  });

  test('el panel habla con el motor real', async () => {
    ctx = await adminContext();
    setInstanceSettings({ mailHostname: `mail-${sufijo}.mailway.test`, publicIp: '203.0.113.40' });
    esperarOk(
      await admin('PUT', '/api/settings/engine', {
        kind: 'stalwart',
        url: URL_MOTOR,
        adminUser: USUARIO_MOTOR,
        adminPassword: CLAVE_MOTOR,
        smtpHost: '127.0.0.1',
        smtpPort: 587,
        smtpSecure: false,
      }),
      'motor',
    );
    assert.equal(await getEngine().detectApi(), 'jmap016');
  });

  test('actualizar dispositivos y la baja trasladan ajustes y plantillas al usuario nuevo', async (t) => {
    const { clientId } = await createClient(ctx);
    esperarOk(await admin('PATCH', `/api/clients/${clientId}`, { planId: 'plan_agencia' }), 'plan');
    const viejo = await createDomain(ctx, clientId, `ajr-${sufijo}-viejo.test`);
    const nuevo = `ajr-${sufijo}-nuevo.test`;
    const ana = await createMailbox(ctx, viejo.domainId, 'ana');
    const luis = await createMailbox(ctx, viejo.domainId, 'luis');

    const creado = await crearCambioDeDominio(ctx, viejo.domainId, nuevo);
    assert.equal(creado.statusCode, 201, creado.body);
    marcarDnsActivo(creado.vista.hacia.domainId!);
    const listo = esperarOk(await admin('POST', `/api/domain-migrations/${creado.vista.id}/check`), 'comprobar') as CambioDominioVista;
    assert.equal(listo.estado, 'listo', JSON.stringify(listo.compuertas));
    esperarOk(await admin('POST', `/api/domain-migrations/${creado.vista.id}/switch`, {}), 'pasar');

    // Ana y Luis usan el correo web nuevo con el usuario anterior.
    const claves: Record<string, string> = {};
    for (const b of [ana, luis]) {
      claves[b.email] = esperarOk(
        await admin('POST', `/api/mailboxes/${b.mailboxId}/app-passwords`, { name: 'Correo web' }),
        'contraseña de aplicación',
      ).password;
      const sesion = await comoTitular(b.email, claves[b.email]!);
      await sesion.escribir({
        theme: 'dark',
        emailTemplates: [
          {
            id: `t-${b.mailboxId}`,
            name: 'Presupuesto',
            subject: 'Presupuesto',
            body: 'Hola',
            category: '',
            variables: [],
            isFavorite: false,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        preferredIdentityIds: { [`${b.email}@${new URL(sesion.servidor).hostname}`]: 'identidad-x' },
      });
      assert.equal((await sesion.leer())?.theme, 'dark');
    }

    config.bulwark.url = URL_BULWARK;
    config.bulwark.adminPassword = CLAVE_BULWARK;
    config.bulwark.backendUrl = 'http://127.0.0.1:9';

    // Ana actualiza sus dispositivos.
    esperarOk(await admin('POST', `/api/mailboxes/${ana.mailboxId}/login-update`), 'actualizar dispositivos');
    await esperarTrasladosAjustes();
    const anaNueva = `ana@${nuevo}`;
    const enNueva = await (await comoTitular(anaNueva, claves[ana.email]!)).leer();
    assert.equal(enNueva?.theme, 'dark');
    assert.deepEqual(
      (enNueva?.emailTemplates as { name: string }[]).map((p) => p.name),
      ['Presupuesto'],
      'las plantillas van en los ajustes',
    );
    const servidor = (await comoTitular(anaNueva, claves[ana.email]!)).servidor;
    assert.deepEqual(enNueva?.preferredIdentityIds, { [`${anaNueva}@${new URL(servidor).hostname}`]: 'identidad-x' });
    // El usuario anterior sigue entrando hasta la baja, ya sin ajustes.
    assert.equal(await (await comoTitular(ana.email, claves[ana.email]!)).leer(), null);
    assert.deepEqual(await contrasenasTemporales(anaNueva), []);
    const auditoria = db
      .prepare("SELECT detail FROM audit_log WHERE action = 'mailbox.webmail_settings_moved' AND detail LIKE ?")
      .get(`%${ana.mailboxId}%`) as { detail: string } | undefined;
    assert.deepEqual(JSON.parse(auditoria!.detail), { id: ana.mailboxId, de: ana.email, a: anaNueva });

    // La baja fuerza a Luis y traslada los suyos antes de quitar @viejo.
    instalarDnsFalso(t, {
      mx: { [viejo.domain]: [{ priority: 10, exchange: 'mx.otro-proveedor.test' }] },
      a: { 'mx.otro-proveedor.test': ['198.51.100.7'] },
    });
    const baja = esperarOk(
      await admin('POST', `/api/domain-migrations/${creado.vista.id}/retire`, { confirm: viejo.domain }),
      'dar de baja',
    ) as CambioDominioVista;
    assert.equal(baja.estado, 'dado_de_baja');
    const luisNuevo = `luis@${nuevo}`;
    const deLuis = await (await comoTitular(luisNuevo, claves[luis.email]!)).leer();
    assert.equal(deLuis?.theme, 'dark');
    assert.deepEqual((deLuis?.emailTemplates as { name: string }[]).map((p) => p.name), ['Presupuesto']);
    assert.deepEqual(await contrasenasTemporales(luisNuevo), []);
    // La dirección anterior ya no es de la cuenta.
    assert.deepEqual((await getEngine().getPrincipal(luisNuevo))?.emails, [luisNuevo]);
  });
});
