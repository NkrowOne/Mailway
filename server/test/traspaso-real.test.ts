import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { getEngine } from '../src/engine';
import { esperarTraspasosRoundcube, programarTraspasoRoundcube, reanudarTraspasosRoundcube } from '../src/modules/traspasoroundcube';
import { uidTraspaso } from '../src/modules/traspasodatos';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';
import { arrancarExportadorFalso, type ExportadorFalso } from './exportador-falso';

/*
 * Traspaso de Roundcube contra un Stalwart 0.16 DE VERDAD: lo que el panel
 * escribe con la administración del motor (contactos, grupos, identidades y
 * firmas) es lo que lee el titular con su propia credencial, que es lo que
 * lee Bulwark. El exportador es el falso (el de verdad lo prueba
 * deploy/roundcube/pruebas/traspaso.php con la imagen de Roundcube).
 *
 * Solo se ejecuta con un motor 0.16 arrancado; si no, se omite entera:
 *
 *   eval "$(server/test/motor016-arrancar.sh)"
 *   cd server && node --test --import tsx --import ./test/env.ts \
 *     --import ./test/env-real.ts test/traspaso-real.test.ts
 *   docker rm -f "$MAILWAY_TEST_MOTOR_CONTENEDOR"
 *
 * Usa nombres aleatorios: se puede repetir contra el mismo contenedor.
 */

const URL_MOTOR = (process.env.MAILWAY_TEST_MOTOR_URL ?? '').replace(/\/+$/, '');
const USUARIO_MOTOR = process.env.MAILWAY_TEST_MOTOR_USER || 'admin';
const CLAVE_MOTOR = process.env.MAILWAY_TEST_MOTOR_PASSWORD ?? '';
const API = process.env.MAILWAY_TEST_MOTOR_API ?? '';
const TOKEN = 'token-del-webmail-para-el-traspaso-real';

function motivoParaOmitir(): string | false {
  if (!URL_MOTOR || !CLAVE_MOTOR) {
    return 'Sin motor real: define MAILWAY_TEST_MOTOR_URL y MAILWAY_TEST_MOTOR_PASSWORD (server/test/motor016-arrancar.sh)';
  }
  if (config.demoMode) {
    return 'El panel sigue en modo demostración: ejecuta la prueba con --import ./test/env-real.ts después de env.ts';
  }
  if (API !== 'jmap016') return 'Los contactos e identidades JMAP solo existen con Stalwart 0.16 (MAILWAY_TEST_MOTOR_API=jmap016)';
  return false;
}

const omitir = motivoParaOmitir();
const sufijo = crypto.randomBytes(3).toString('hex');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** JMAP con la credencial del titular (una contraseña de aplicación), como Bulwark. */
async function comoTitular(usuario: string, clave: string, capacidad: string, llamadas: unknown[]): Promise<any[]> {
  const autorizacion = `Basic ${Buffer.from(`${usuario}:${clave}`).toString('base64')}`;
  const sesion = await fetch(`${URL_MOTOR}/jmap/session`, { headers: { authorization: autorizacion } });
  assert.equal(sesion.status, 200, `sesión JMAP de ${usuario}`);
  const cuenta = ((await sesion.json()) as { primaryAccounts: Record<string, string> }).primaryAccounts[capacidad];
  assert.ok(cuenta, `cuenta con ${capacidad}`);
  const res = await fetch(`${URL_MOTOR}/jmap`, {
    method: 'POST',
    headers: { authorization: autorizacion, 'content-type': 'application/json' },
    body: JSON.stringify({
      using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', capacidad],
      methodCalls: JSON.parse(JSON.stringify(llamadas).replaceAll('"$CUENTA"', JSON.stringify(cuenta))),
    }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { methodResponses: any[] }).methodResponses;
}

async function tarjetasDelTitular(usuario: string, clave: string): Promise<any[]> {
  const r = await comoTitular(usuario, clave, 'urn:ietf:params:jmap:contacts', [
    ['ContactCard/query', { accountId: '$CUENTA', limit: 1000 }, 'q'],
    ['ContactCard/get', { accountId: '$CUENTA', '#ids': { resultOf: 'q', name: 'ContactCard/query', path: '/ids' } }, 'g'],
  ]);
  assert.equal(r[1][0], 'ContactCard/get', JSON.stringify(r));
  return r[1][1].list;
}

async function identidadesDelTitular(usuario: string, clave: string): Promise<any[]> {
  const r = await comoTitular(usuario, clave, 'urn:ietf:params:jmap:submission', [['Identity/get', { accountId: '$CUENTA' }, 'i']]);
  assert.equal(r[0][0], 'Identity/get', JSON.stringify(r));
  return r[0][1].list;
}

describe('traspaso de Roundcube con Stalwart 0.16 real', { skip: omitir, concurrency: false, timeout: 180_000 }, () => {
  let ctx: TestContext;
  let exportador: ExportadorFalso;
  const dominios: { id: string; nombre: string }[] = [];

  function admin(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, ...(payload ? { payload } : {}) });
  }

  function esperarOk(res: LightMyRequestResponse, que: string): any {
    assert.equal(res.statusCode, 200, `${que}: ${res.statusCode} ${res.body}`);
    return res.json();
  }

  before(async () => {
    exportador = await arrancarExportadorFalso(TOKEN);
    config.roundcubeTraspasoUrl = exportador.url;
    config.webmailToken = TOKEN;
  });

  after(async () => {
    for (const d of dominios.reverse()) {
      await admin('DELETE', `/api/domains/${d.id}?confirm=${d.nombre}`).catch(() => undefined);
    }
    await exportador.cerrar();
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
  });

  test('lo copiado es lo que lee el titular, y repetirlo no duplica nada', async () => {
    const cliente = await createClient(ctx);
    const d = await createDomain(ctx, cliente.clientId, `rc-${sufijo}.test`);
    dominios.push({ id: d.domainId, nombre: d.domain });
    const ana = await createMailbox(ctx, d.domainId, 'ana');
    // Una dirección más de la cuenta: sus identidades sí se copian.
    await getEngine().setAddresses(ana.email, { add: [`ventas@${d.domain}`] });
    const clave = esperarOk(await admin('POST', `/api/mailboxes/${ana.mailboxId}/app-passwords`, { name: 'Prueba traspaso' }), 'contraseña de aplicación')
      .password as string;

    const ahora = Math.floor(Date.now() / 1000);
    exportador.filas.push({
      fila: 7,
      usuario: ana.email,
      creado: ahora,
      contactos: [
        {
          id: 1,
          nombre: 'Pepe Pérez',
          nombrePila: 'Pepe',
          apellidos: 'Pérez',
          correos: [{ tipo: 'work', valor: 'pepe@empresa.es' }],
          telefonos: [{ tipo: 'mobile', valor: '+34 600 000 000' }],
          direcciones: [{ tipo: 'work', calle: 'Calle Mayor 1', localidad: 'Madrid', cp: '28001' }],
          webs: [{ tipo: 'homepage', valor: 'https://pepe.es' }],
          cumpleanos: '1980-05-03',
          notas: 'Primera\nSegunda',
          foto: { tipo: 'image/png', datos: PNG.toString('base64') },
        },
        { id: 2, nombre: 'Luisa', correos: [{ tipo: 'home', valor: 'luisa@casa.es' }] },
      ],
      grupos: [{ id: 3, nombre: 'Amigos', miembros: [1, 2] }],
      identidades: [
        {
          id: 1,
          predeterminada: true,
          nombre: 'Ana García',
          organizacion: '',
          correo: ana.email,
          responderA: [{ nombre: 'Respuestas', correo: `respuestas@${d.domain}` }],
          cco: [{ nombre: '', correo: `copia@${d.domain}` }],
          firma: '<p><b>Ana</b> García</p><img src="x" onerror="alert(1)"><script>alert(1)</script>',
          firmaHtml: true,
        },
        {
          id: 2,
          predeterminada: false,
          nombre: 'Ventas',
          organizacion: '',
          correo: `ventas@${d.domain}`,
          responderA: [],
          cco: [],
          firma: 'Equipo de ventas',
          firmaHtml: false,
        },
        {
          id: 3,
          predeterminada: false,
          nombre: 'Ajena',
          organizacion: '',
          correo: `ajena@otro-${sufijo}.test`,
          responderA: [],
          cco: [],
          firma: '',
          firmaHtml: false,
        },
      ],
    });
    db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(cliente.clientId);
    programarTraspasoRoundcube(cliente.clientId);
    await esperarTraspasosRoundcube();
    const fila = db.prepare('SELECT * FROM roundcube_traspasos WHERE mailbox_id = ?').get(ana.mailboxId) as Record<string, unknown>;
    assert.equal(fila.estado, 'hecho', String(fila.ultimo_error));

    const tarjetas = await tarjetasDelTitular(ana.email, clave);
    const porNombre = Object.fromEntries(tarjetas.map((t) => [t.name?.full, t]));
    assert.deepEqual(Object.keys(porNombre).sort(), ['Amigos', 'Luisa', 'Pepe Pérez']);
    const pepe = porNombre['Pepe Pérez'];
    assert.equal(pepe.uid, uidTraspaso(ana.mailboxId, 7, 'contacto', 1));
    assert.deepEqual(Object.values(pepe.emails).map((e: any) => e.address), ['pepe@empresa.es']);
    assert.deepEqual(Object.values(pepe.phones).map((p: any) => p.number), ['+34 600 000 000']);
    // 0.16 devuelve la foto como se escribió (data: URI); 1.x la guarda como
    // blob y devuelve su `blobId`.
    const fotoPng = (m: any) => String(m.uri).startsWith('data:image/png;base64,') || (typeof m.blobId === 'string' && m.mediaType === 'image/png');
    assert.ok(Object.values(pepe.media ?? {}).some(fotoPng), JSON.stringify(pepe.media));
    const grupo = porNombre.Amigos;
    assert.equal(grupo.kind, 'group');
    assert.deepEqual(Object.keys(grupo.members).sort(), [pepe.uid, porNombre.Luisa.uid].sort());

    const identidades = await identidadesDelTitular(ana.email, clave);
    const principal = identidades.filter((i) => i.email === ana.email);
    assert.equal(principal.length, 1, JSON.stringify(identidades));
    assert.equal(principal[0].name, 'Ana García');
    assert.equal(principal[0].htmlSignature, '<p><b>Ana</b> García</p>');
    assert.equal(principal[0].textSignature, 'Ana García');
    assert.deepEqual(principal[0].replyTo, [{ name: 'Respuestas', email: `respuestas@${d.domain}` }]);
    assert.deepEqual(principal[0].bcc, [{ name: null, email: `copia@${d.domain}` }]);
    const ventas = identidades.filter((i) => i.email === `ventas@${d.domain}`);
    assert.ok(ventas.some((i) => i.name === 'Ventas' && i.textSignature === 'Equipo de ventas'), JSON.stringify(ventas));
    assert.ok(!identidades.some((i) => i.email.startsWith('ajena@')));

    // Repetir la copia entera no duplica nada, ni sustituye nada: lo que
    // devuelve el motor es lo que se escribió (si no, cada vuelta cambiaría
    // todas las tarjetas).
    const actividad = () =>
      (
        db
          .prepare(`SELECT detail FROM audit_log WHERE action = 'mailbox.roundcube_copied' AND client_id = ? ORDER BY rowid`)
          .all(cliente.clientId) as { detail: string }[]
      ).map((f) => JSON.parse(f.detail) as Record<string, unknown>);
    db.prepare(
      `UPDATE roundcube_traspasos SET estado = 'pendiente', contactos_at = NULL, identidades_at = NULL, siguiente_intento = 0
       WHERE mailbox_id = ?`,
    ).run(ana.mailboxId);
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(
      (db.prepare('SELECT estado FROM roundcube_traspasos WHERE mailbox_id = ?').get(ana.mailboxId) as { estado: string }).estado,
      'hecho',
    );
    assert.equal((await tarjetasDelTitular(ana.email, clave)).length, 3);
    assert.equal((await identidadesDelTitular(ana.email, clave)).length, identidades.length);
    assert.equal(actividad().length, 1);

    // Copia de lo cambiado después: el titular entra en Roundcube dentro de Bulwark.
    const acceso = await ctx.app.inject({
      method: 'POST',
      url: '/api/webmail/acceso',
      headers: { 'x-mailway-token': TOKEN },
      payload: { host: 'webmail.general.test', user: ana.email, webmail: 'roundcube' },
    });
    assert.equal(acceso.json().permitido, true);
    // En Bulwark borra a Luisa.
    const borrado = await comoTitular(ana.email, clave, 'urn:ietf:params:jmap:contacts', [
      ['ContactCard/set', { accountId: '$CUENTA', destroy: [porNombre.Luisa.id] }, 's'],
    ]);
    assert.deepEqual(borrado[0][1].destroyed, [porNombre.Luisa.id], JSON.stringify(borrado));
    // En Roundcube: Pepe cambia de teléfono, Luisa cambia, uno nuevo en el grupo y otra firma.
    const datos = exportador.filas[0]!;
    const cambio = Math.floor(Date.now() / 1000);
    Object.assign(datos.contactos[0]!, { telefonos: [{ tipo: 'mobile', valor: '+34 611 111 111' }], cambio });
    Object.assign(datos.contactos[1]!, { notas: 'Cambiada en Roundcube', cambio });
    datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio });
    Object.assign(datos.grupos![0]!, { miembros: [1, 2, 4], cambio });
    Object.assign(datos.identidades![0]!, { firma: '<p>Ana García · Ventas</p>', cambio });
    const mirar = async () => {
      db.prepare('UPDATE roundcube_traspasos SET siguiente_intento = 0 WHERE mailbox_id = ?').run(ana.mailboxId);
      reanudarTraspasosRoundcube();
      await esperarTraspasosRoundcube();
      const fila = db.prepare('SELECT ultimo_error FROM roundcube_traspasos WHERE mailbox_id = ?').get(ana.mailboxId) as {
        ultimo_error: string | null;
      };
      assert.equal(fila.ultimo_error, null);
    };
    await mirar();

    let enMotor = Object.fromEntries((await tarjetasDelTitular(ana.email, clave)).map((t) => [t.uid, t]));
    const uid = (id: number) => uidTraspaso(ana.mailboxId, 7, 'contacto', id);
    assert.deepEqual(Object.values(enMotor[uid(1)].phones).map((p: any) => p.number), ['+34 611 111 111']);
    assert.ok(enMotor[uid(1)].media, 'la foto sigue');
    assert.equal(enMotor[uid(2)], undefined, 'borrada en Bulwark: no vuelve');
    assert.equal(enMotor[uid(4)]?.name?.full, 'Marta Nueva');
    const amigos = Object.values(enMotor).find((t: any) => t.kind === 'group') as any;
    assert.ok(amigos.members[uid(4)] && amigos.members[uid(1)], JSON.stringify(amigos.members));
    const firmas = (await identidadesDelTitular(ana.email, clave)).filter((i) => i.email === ana.email);
    assert.equal(firmas.length, 1);
    assert.equal(firmas[0].htmlSignature, '<p>Ana García · Ventas</p>');
    assert.deepEqual(actividad().at(-1), {
      email: ana.email,
      cambiosRoundcube: true,
      contactos: 1,
      contactosActualizados: 1,
      gruposActualizados: 1,
      identidadesActualizadas: 1,
    });

    // Lo que el titular cambia en Bulwark manda sobre lo que cambie después en Roundcube.
    const cambiado = await comoTitular(ana.email, clave, 'urn:ietf:params:jmap:contacts', [
      ['ContactCard/set', { accountId: '$CUENTA', update: { [enMotor[uid(1)].id]: { notes: { n1: { note: 'Del titular' } } } } }, 's'],
    ]);
    assert.ok(cambiado[0][1].updated, JSON.stringify(cambiado));
    Object.assign(datos.contactos[0]!, { telefonos: [{ tipo: 'mobile', valor: '+34 622 222 222' }], cambio: Math.floor(Date.now() / 1000) });
    Object.assign(datos.contactos.find((c) => c.id === 4)!, { nombre: 'Marta Nueva Ruiz', cambio: Math.floor(Date.now() / 1000) });
    await mirar();
    enMotor = Object.fromEntries((await tarjetasDelTitular(ana.email, clave)).map((t) => [t.uid, t]));
    assert.deepEqual(Object.values(enMotor[uid(1)].phones).map((p: any) => p.number), ['+34 611 111 111']);
    assert.equal(enMotor[uid(1)].notes.n1.note, 'Del titular');
    assert.equal(enMotor[uid(4)].name.full, 'Marta Nueva Ruiz');
  });
});
