import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { HttpError } from '../src/core/errors';
import { getEngine } from '../src/engine';
import {
  esperarIdentidades,
  programarIdentidadBuzon,
  programarIdentidadesBulwark,
  sincronizarIdentidad,
} from '../src/modules/identidades';
import { adminContext, cookieFrom, createClient, createDomain, createMailbox, type TestContext } from './helpers';

/*
 * Nombre del remitente de Bulwark contra un Stalwart 0.16 o 1.x DE VERDAD:
 * las rutas reales del panel, el driver JMAP y lo que ve el titular al leer
 * sus identidades con su propia credencial (lo mismo que lee Bulwark).
 *
 * Solo se ejecuta con un motor 0.16 o 1.x arrancado; si no, se omite entera:
 *
 *   eval "$(server/test/motor016-arrancar.sh)"
 *   cd server && node --test --import tsx --import ./test/env.ts \
 *     --import ./test/env-real.ts test/identidades-real.test.ts
 *   docker rm -f "$MAILWAY_TEST_MOTOR_CONTENEDOR"
 *
 * Usa nombres aleatorios: se puede repetir contra el mismo contenedor.
 */

const URL_MOTOR = (process.env.MAILWAY_TEST_MOTOR_URL ?? '').replace(/\/+$/, '');
const USUARIO_MOTOR = process.env.MAILWAY_TEST_MOTOR_USER || 'admin';
const CLAVE_MOTOR = process.env.MAILWAY_TEST_MOTOR_PASSWORD ?? '';
const API = process.env.MAILWAY_TEST_MOTOR_API ?? '';

function motivoParaOmitir(): string | false {
  if (!URL_MOTOR || !CLAVE_MOTOR) {
    return 'Sin motor real: define MAILWAY_TEST_MOTOR_URL y MAILWAY_TEST_MOTOR_PASSWORD (server/test/motor016-arrancar.sh)';
  }
  if (config.demoMode) {
    return 'El panel sigue en modo demostración: ejecuta la prueba con --import ./test/env-real.ts después de env.ts';
  }
  if (API !== 'jmap016') return 'Las identidades de envío solo existen desde Stalwart 0.16 (MAILWAY_TEST_MOTOR_API=jmap016)';
  return false;
}

const omitir = motivoParaOmitir();
const sufijo = crypto.randomBytes(3).toString('hex');

interface Identidad {
  id: string;
  name: string;
  email: string;
}

/** JMAP con la credencial del titular (una contraseña de aplicación), como Bulwark. */
async function jmapComoTitular(usuario: string, clave: string, llamadas: unknown[]): Promise<any[]> {
  const autorizacion = `Basic ${Buffer.from(`${usuario}:${clave}`).toString('base64')}`;
  const sesion = await fetch(`${URL_MOTOR}/jmap/session`, { headers: { authorization: autorizacion } });
  assert.equal(sesion.status, 200, `sesión JMAP de ${usuario}`);
  const cuenta = ((await sesion.json()) as { primaryAccounts: Record<string, string> }).primaryAccounts[
    'urn:ietf:params:jmap:submission'
  ];
  const res = await fetch(`${URL_MOTOR}/jmap`, {
    method: 'POST',
    headers: { authorization: autorizacion, 'content-type': 'application/json' },
    body: JSON.stringify({
      using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:submission'],
      methodCalls: JSON.parse(JSON.stringify(llamadas).replaceAll('"$CUENTA"', JSON.stringify(cuenta))),
    }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { methodResponses: any[] }).methodResponses;
}

async function identidadesDelTitular(usuario: string, clave: string): Promise<Identidad[]> {
  const [[nombre, args]] = await jmapComoTitular(usuario, clave, [['Identity/get', { accountId: '$CUENTA' }, 'c']]);
  assert.equal(nombre, 'Identity/get', JSON.stringify(args));
  return args.list as Identidad[];
}

describe('identidades de envío con Stalwart 0.16 o 1.x real', { skip: omitir, concurrency: false, timeout: 180_000 }, () => {
  /**
   * Nombre con el que el motor crea una identidad sin descripción en la
   * cuenta: la dirección principal en 0.16; vacío en 1.x. Para el panel las
   * dos son una identidad sin nombre (decidirIdentidad).
   */
  let serie = '';
  const sinNombre = (direccion: string): string => (serie === '1' ? '' : direccion);
  let ctx: TestContext;
  let ip = 0;
  const dominios: { id: string; nombre: string }[] = [];

  function admin(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, ...(payload ? { payload } : {}) });
  }

  function esperarOk(res: LightMyRequestResponse, que: string): any {
    assert.equal(res.statusCode, 200, `${que}: ${res.statusCode} ${res.body}`);
    return res.json();
  }

  async function nuevoDominio(clientId: string, prefijo: string) {
    const d = await createDomain(ctx, clientId, `${prefijo}-${sufijo}.test`);
    dominios.push({ id: d.domainId, nombre: d.domain });
    return d;
  }

  async function contrasenaApp(mailboxId: string): Promise<string> {
    return esperarOk(await admin('POST', `/api/mailboxes/${mailboxId}/app-passwords`, { name: 'Prueba identidades' }), 'contraseña de aplicación')
      .password;
  }

  async function nombreEnMiBuzon(email: string, password: string, displayName: string): Promise<void> {
    ip += 1;
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/portal/login',
      payload: { email, password },
      remoteAddress: `10.42.0.${ip}`,
    });
    assert.equal(login.statusCode, 200, login.body);
    esperarOk(
      await ctx.app.inject({
        method: 'PATCH',
        url: '/api/portal/profile',
        headers: { cookie: cookieFrom(login) },
        payload: { displayName },
      }),
      'nombre en «Mi buzón»',
    );
    await esperarIdentidades();
  }

  after(async () => {
    for (const d of dominios.reverse()) {
      await admin('DELETE', `/api/domains/${d.id}?confirm=${d.nombre}`).catch(() => undefined);
    }
  });

  test('el panel habla con el motor real', async () => {
    ctx = await adminContext();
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
    serie = await getEngine().detectSerie();
  });

  test('el nombre de «Mi buzón» llega a la identidad que ve el titular', async () => {
    const cliente = await createClient(ctx);
    const { domainId } = await nuevoDominio(cliente.clientId, 'idr');
    const ana = await createMailbox(ctx, domainId, 'ana');
    const clave = await contrasenaApp(ana.mailboxId);

    // Antes de nada, como al entrar en Bulwark: 0.16 la crea con la dirección; 1.x, sin nombre.
    assert.deepEqual(
      (await identidadesDelTitular(ana.email, clave)).map((i) => [i.email, i.name]),
      [[ana.email, sinNombre(ana.email)]],
    );
    // Solo con la descripción de la cuenta (sin el panel) no cambiaría.
    await getEngine().updateMailbox(ana.email, { displayName: 'Solo descripción' });
    assert.equal((await identidadesDelTitular(ana.email, clave))[0]!.name, sinNombre(ana.email));

    await nombreEnMiBuzon(ana.email, ana.password, 'Ana García');
    assert.equal((await identidadesDelTitular(ana.email, clave))[0]!.name, 'Ana García');
    const fila = db.prepare('SELECT identidad_nombre FROM mailboxes WHERE id = ?').get(ana.mailboxId) as {
      identidad_nombre: string | null;
    };
    assert.equal(fila.identidad_nombre, 'Ana García');

    await nombreEnMiBuzon(ana.email, ana.password, 'Ana García López');
    assert.equal((await identidadesDelTitular(ana.email, clave))[0]!.name, 'Ana García López');

    // El titular la cambia en el correo web: el panel la respeta.
    const [identidad] = await identidadesDelTitular(ana.email, clave);
    const [[metodo, args]] = await jmapComoTitular(ana.email, clave, [
      ['Identity/set', { accountId: '$CUENTA', update: { [identidad!.id]: { name: 'Ana (Ventas)' } } }, 'c'],
    ]);
    assert.equal(metodo, 'Identity/set');
    assert.ok(args.updated && identidad!.id in args.updated, JSON.stringify(args));
    await nombreEnMiBuzon(ana.email, ana.password, 'Ana G. López');
    assert.equal((await identidadesDelTitular(ana.email, clave))[0]!.name, 'Ana (Ventas)');

    // Las identidades de otras direcciones de la cuenta no se tocan.
    // El plan del cliente admite un dominio: el segundo es de otro (al motor le da igual).
    const otro = await nuevoDominio((await createClient(ctx)).clientId, 'idr2');
    const beto = await createMailbox(ctx, domainId, 'beto');
    const claveBeto = await contrasenaApp(beto.mailboxId);
    await getEngine().setAddresses(beto.email, { add: [`beto@${otro.domain}`] });
    // Primera lectura con las dos direcciones: el motor crea una identidad por cada una.
    const antes = await identidadesDelTitular(beto.email, claveBeto);
    assert.equal(antes.length, 2, JSON.stringify(antes));
    await nombreEnMiBuzon(beto.email, beto.password, 'Beto');
    const tras = Object.fromEntries((await identidadesDelTitular(beto.email, claveBeto)).map((i) => [i.email, i.name]));
    // Sin descripción, 0.16 las nombra todas con la dirección principal (1.x las deja sin nombre).
    assert.deepEqual(tras, { [beto.email]: 'Beto', [`beto@${otro.domain}`]: sinNombre(beto.email) });
  });

  test('paso a Bulwark: se ponen al día los buzones del cliente', async () => {
    const cliente = await createClient(ctx);
    const { domainId } = await nuevoDominio(cliente.clientId, 'idp');
    const carla = await createMailbox(ctx, domainId, 'carla');
    const dani = await createMailbox(ctx, domainId, 'dani');
    const claveCarla = await contrasenaApp(carla.mailboxId);
    const claveDani = await contrasenaApp(dani.mailboxId);
    await identidadesDelTitular(carla.email, claveCarla);
    await identidadesDelTitular(dani.email, claveDani);
    // Nombres puestos por la ficha del buzón antes de que el panel cuidara las
    // identidades: el motor tiene la descripción, la identidad no.
    for (const [b, nombre] of [
      [carla, 'Carla'],
      [dani, 'Dani'],
    ] as const) {
      await getEngine().updateMailbox(b.email, { displayName: nombre });
      db.prepare('UPDATE mailboxes SET display_name = ? WHERE id = ?').run(nombre, b.mailboxId);
    }
    assert.equal((await identidadesDelTitular(carla.email, claveCarla))[0]!.name, sinNombre(carla.email));

    programarIdentidadesBulwark(cliente.clientId);
    await esperarIdentidades();
    assert.equal((await identidadesDelTitular(carla.email, claveCarla))[0]!.name, 'Carla');
    assert.equal((await identidadesDelTitular(dani.email, claveDani))[0]!.name, 'Dani');

    // Repetirlo no cambia nada.
    assert.deepEqual(await sincronizarIdentidad(carla.mailboxId), { estado: 'hecha', cambiadas: 0, respetadas: 0 });
    programarIdentidadBuzon(dani.mailboxId);
    await esperarIdentidades();
    assert.equal((await identidadesDelTitular(dani.email, claveDani))[0]!.name, 'Dani');
  });

  test('driver: identidad que ya no existe y buzón que no existe', async () => {
    const motor = getEngine();
    await assert.rejects(
      motor.setIdentityName(`nadie@inexistente-${sufijo}.test`, 'b', 'X'),
      (err: unknown) => err instanceof HttpError && err.code === 'engine_not_found',
    );
    const cliente = await createClient(ctx);
    const { domainId } = await nuevoDominio(cliente.clientId, 'idd');
    const eva = await createMailbox(ctx, domainId, 'eva');
    await motor.getIdentities(eva.email);
    await assert.rejects(
      motor.setIdentityName(eva.email, 'zzzz', 'X'),
      (err: unknown) => err instanceof HttpError && err.code === 'engine_not_found',
    );
  });
});
