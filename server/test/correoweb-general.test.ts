import { afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { getEngine } from '../src/engine';
import { anotarApiDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import type { EngineSettingsStatus, MailEngine, RecommendedInput } from '../src/engine/types';
import { listAlerts } from '../src/modules/alerts';
import {
  calcularEstadoDeseado,
  conciliarCorsDelMotor,
  esperarTareasCorreoWeb,
  olvidarRevisionCorsParaPruebas,
  vigilarCorreoWebNuevo,
} from '../src/modules/correoweb';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import { deleteSetting, setInstanceSettings } from '../src/modules/settings';
import {
  AJUSTES_CORREO_WEB_POR_DEFECTO,
  corsPermisivoNecesario,
  guardarAjustesCorreoWeb,
  motorCorreoWebDe,
} from '../src/modules/webmailmotor';
import { bulwarkFalso, CONTRASENA } from './bulwark-falso';
import { adminContext, createClient, createDomain, type TestContext } from './helpers';

/*
 * Bulwark para toda la instancia (Ajustes → Correo web): el
 * correo web de los clientes nuevos (Bulwark, lo predeterminado: el alta
 * abre antes el CORS del motor o, si no puede, el cliente nace con Roundcube
 * y se avisa), el vigilante que mantiene ese CORS abierto, pasar a todos de
 * una vez (siempre a mano) y las funciones de los usuarios (la política de
 * Bulwark es una sola). Y los colores de la marca de cada cliente, que
 * también puede cambiar el propio cliente.
 */

const HOST = 'mail.mailway.test';
let ctx: TestContext;
const bulwarkOriginal = { ...config.bulwark };

before(async () => {
  ctx = await adminContext();
  setInstanceSettings({ mailHostname: HOST, panelUrl: 'https://panel.mailway.test' });
});

afterEach(async () => {
  await esperarTareasCorreoWeb();
  Object.assign(config.bulwark, bulwarkOriginal);
  deleteSetting('correo_web_general');
  deleteSetting('bulwark_sincronizacion');
  db.prepare(`UPDATE clients SET webmail_motor = 'roundcube'`).run();
  db.prepare(`DELETE FROM alerts WHERE dedupe_key LIKE 'bulwark:%'`).run();
  olvidarApiDelMotorParaPruebas();
  olvidarRevisionCorsParaPruebas();
});

/** Bulwark para los clientes nuevos (lo predeterminado es Roundcube), sin pasar por la ruta. */
function nuevosConBulwark(): void {
  guardarAjustesCorreoWeb({ ...AJUSTES_CORREO_WEB_POR_DEFECTO, paraNuevos: 'bulwark' });
}

async function conBulwark(): Promise<void> {
  const falso = await bulwarkFalso();
  config.bulwark.url = falso.url;
  config.bulwark.adminPassword = CONTRASENA;
  config.bulwark.backendUrl = 'http://mailway-bulwark-gw:8080';
}

/**
 * El motor de demostración haciéndose pasar por Stalwart 0.16, con la cuenta
 * del CORS y de los ajustes que se le aplican. Con `estado.falla`, aplicarlos
 * no abre el CORS (una recarga que falla).
 */
function simular016() {
  const crudo = getEngine({ saltarMantenimiento: true }) as MailEngine & Record<string, unknown>;
  const estado = { cors: false, metadatos: true, falla: false, aplicados: 0 };
  crudo.detectApi = async () => 'jmap016';
  crudo.getSettingsStatus = async (input: { trustedNetworks: string[]; permissiveCors?: boolean }): Promise<EngineSettingsStatus> => {
    const deseado = input.permissiveCors ?? false;
    const extra: Record<string, boolean> = {};
    if (deseado || estado.cors) extra.permissiveCors = estado.cors === deseado;
    if (deseado) extra.mailboxMetadata = estado.metadatos;
    return {
      api: 'jmap016',
      hostname: HOST,
      forwardedHeaders: true,
      trustedNetworks: input.trustedNetworks,
      acme: null,
      certificateFiles: false,
      extra,
      restartRequired: [],
    };
  };
  crudo.applyRecommended = async (input: RecommendedInput) => {
    estado.aplicados++;
    if (estado.falla) return { errors: ['La recarga ha fallado (simulado).'], warnings: [], restartRequired: [] };
    estado.cors = input.permissiveCors;
    if (input.permissiveCors) estado.metadatos = true;
    return { errors: [], warnings: [], restartRequired: [] };
  };
  anotarApiDelMotor('jmap016');
  return {
    estado,
    restaurar: () => {
      for (const k of ['detectApi', 'getSettingsStatus', 'applyRecommended']) delete (crudo as Record<string, unknown>)[k];
    },
  };
}

const comoAdmin = (method: 'GET' | 'PUT' | 'POST' | 'PATCH', url: string, payload?: object) =>
  ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, payload });

let seq = 0;

function auditoria(action: string, clientId?: string): Record<string, unknown>[] {
  const filas = (
    clientId
      ? db.prepare('SELECT detail FROM audit_log WHERE action = ? AND client_id = ? ORDER BY id').all(action, clientId)
      : db.prepare('SELECT detail FROM audit_log WHERE action = ? ORDER BY id').all(action)
  ) as { detail: string }[];
  return filas.map((f) => JSON.parse(f.detail) as Record<string, unknown>);
}

/** El aviso abierto con esa clave, como lo ve la administración. */
function avisoAbierto(dedupeKey: string) {
  const fila = db.prepare('SELECT id FROM alerts WHERE dedupe_key = ? AND resolved_at IS NULL').get(dedupeKey) as
    | { id: number }
    | undefined;
  return fila ? listAlerts({}).find((a) => a.id === fila.id) : undefined;
}

test('ajustes generales: valores por defecto y solo para la administración', async () => {
  const res = await comoAdmin('GET', '/api/settings/correo-web');
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  // Roundcube y Bulwark son dos opciones; los clientes nuevos nacen con Roundcube salvo que se elija Bulwark.
  assert.deepEqual(body.ajustes, { paraNuevos: 'roundcube', calendario: true, contactos: true, archivos: false, relePush: '' });
  assert.equal(body.estado.disponible, false);

  const cliente = await createClient(ctx, { name: `General ${++seq}`, withUser: true });
  const comoCliente = await ctx.app.inject({ method: 'GET', url: '/api/settings/correo-web', headers: { cookie: cliente.userCookie! } });
  assert.equal(comoCliente.statusCode, 403);
  const cambiar = await ctx.app.inject({
    method: 'PUT',
    url: '/api/settings/correo-web',
    headers: { cookie: cliente.userCookie! },
    payload: { archivos: true },
  });
  assert.equal(cambiar.statusCode, 403);
});

test('las funciones de los usuarios van a la política de Bulwark', async () => {
  const res = await comoAdmin('PUT', '/api/settings/correo-web', {
    calendario: false,
    archivos: true,
    relePush: 'https://push.ejemplo.es/',
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().ajustes.archivos, true);
  const { politica } = calcularEstadoDeseado();
  assert.equal(politica.features.calendarEnabled, false);
  assert.equal(politica.features.calendarTasksEnabled, false);
  assert.equal(politica.features.filesEnabled, true);
  assert.equal(politica.features.contactsEnabled, true);
  assert.equal(politica.pushRelayUrl, 'https://push.ejemplo.es');
  assert.equal(politica.pushRelayUrlLocked, true);

  const mal = await comoAdmin('PUT', '/api/settings/correo-web', { relePush: 'http://push.ejemplo.es' });
  assert.equal(mal.statusCode, 400);
  assert.equal(calcularEstadoDeseado().politica.pushRelayUrl, 'https://push.ejemplo.es');
});

test('Roundcube para los clientes nuevos se elige siempre; Bulwark, solo si se puede servir, y abre el CORS', async () => {
  // Guardar las funciones no cambia el de los clientes nuevos (lo predeterminado).
  const funciones = await comoAdmin('PUT', '/api/settings/correo-web', { archivos: true });
  assert.equal(funciones.statusCode, 200, funciones.body);
  assert.equal(funciones.json().ajustes.paraNuevos, 'roundcube');

  const aRoundcube = await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'roundcube' });
  assert.equal(aRoundcube.statusCode, 200, aRoundcube.body);
  assert.equal(aRoundcube.json().ajustes.paraNuevos, 'roundcube');

  const sinInstalar = await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'bulwark' });
  assert.equal(sinInstalar.statusCode, 409);
  assert.equal(sinInstalar.json().code, 'bulwark_unavailable');

  await conBulwark();
  const con015 = await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'bulwark' });
  assert.equal(con015.statusCode, 409);
  assert.equal(con015.json().code, 'bulwark_requires_016');

  const motor = simular016();
  try {
    const res = await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'bulwark' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().ajustes.paraNuevos, 'bulwark');
    assert.equal(motor.estado.cors, true, 'el CORS se abre antes de guardar');
    // Ningún cliente lo usa todavía, pero el CORS se queda abierto para el próximo.
    assert.equal(corsPermisivoNecesario(), true);

    const nuevo = await createClient(ctx, { name: `Nuevo ${++seq}` });
    assert.equal(motorCorreoWebDe(nuevo.clientId), 'bulwark');

    const vuelta = await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'roundcube' });
    assert.equal(vuelta.statusCode, 200, vuelta.body);
    const otro = await createClient(ctx, { name: `Otro ${++seq}` });
    assert.equal(motorCorreoWebDe(otro.clientId), 'roundcube');
    // El que nació con Bulwark lo conserva: cada cliente se cambia en su ficha.
    assert.equal(motorCorreoWebDe(nuevo.clientId), 'bulwark');
  } finally {
    motor.restaurar();
  }
});

test('clientes nuevos sin Bulwark en servicio: nacen con Roundcube, sin avisos', async () => {
  // Sin Bulwark instalado.
  const sinBulwark = await createClient(ctx, { name: `Sin Bulwark ${++seq}` });
  assert.equal(motorCorreoWebDe(sinBulwark.clientId), 'roundcube');
  // Instalado, pero con el motor de demostración o con Stalwart 0.15: es lo esperado, no un fallo.
  await conBulwark();
  const demo = await createClient(ctx, { name: `Demo ${++seq}` });
  assert.equal(motorCorreoWebDe(demo.clientId), 'roundcube');
  const crudo = getEngine({ saltarMantenimiento: true }) as MailEngine & Record<string, unknown>;
  crudo.detectApi = async () => 'rest015';
  try {
    const con015 = await createClient(ctx, { name: `Con 0.15 ${++seq}` });
    assert.equal(motorCorreoWebDe(con015.clientId), 'roundcube');
    assert.deepEqual(auditoria('client.created', con015.clientId).at(-1)!.webmail, 'roundcube');
  } finally {
    delete (crudo as Record<string, unknown>).detectApi;
  }
  assert.equal(auditoria('client.webmail_fallback').length, 0);
  assert.equal(listAlerts({}).filter((a) => a.type === 'bulwark_alta' && a.resolvedAt === null).length, 0);
});

test('clientes nuevos con Bulwark en servicio: el alta abre antes el CORS y nacen con él; los demás no cambian', async () => {
  const antiguo = await createClient(ctx, { name: `Antiguo ${++seq}` });
  await conBulwark();
  nuevosConBulwark();
  const motor = simular016();
  try {
    assert.equal(motor.estado.cors, false);
    const nuevo = await createClient(ctx, { name: `Nace con Bulwark ${++seq}` });
    assert.equal(motorCorreoWebDe(nuevo.clientId), 'bulwark');
    assert.equal(motor.estado.cors, true, 'el CORS se abre antes de guardar el cliente');
    assert.equal(motor.estado.aplicados, 1);
    assert.equal(auditoria('client.created', nuevo.clientId).at(-1)!.webmail, 'bulwark');
    assert.equal(auditoria('engine.recommended_applied').at(-1)!.permissiveCors, true);
    // Nace con él: no hay nada que «cambiar» (sin bienvenida del cambio).
    const fila = db.prepare('SELECT bulwark_desde FROM clients WHERE id = ?').get(nuevo.clientId) as { bulwark_desde: number | null };
    assert.equal(fila.bulwark_desde, null);

    // Con el CORS ya abierto no se vuelve a aplicar nada; Skyway (integraciones) igual.
    const res = await comoAdmin('POST', '/api/integrations/clients/ensure', {
      externalRef: `skyway:project:principal${++seq}`,
      name: `Desde Skyway ${seq}`,
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().created, true);
    assert.equal(motorCorreoWebDe(res.json().client.id), 'bulwark');
    assert.equal(motor.estado.aplicados, 1);

    // El que ya existía sigue con Roundcube: pasarlo es cosa de la administración.
    assert.equal(motorCorreoWebDe(antiguo.clientId), 'roundcube');
    assert.equal((await comoAdmin('GET', '/api/settings/correo-web')).json().clientes.conBulwark, 2);

    // Con Roundcube elegido para los nuevos, nacen con Roundcube aunque Bulwark se sirva.
    assert.equal((await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'roundcube' })).statusCode, 200);
    const conRoundcube = await createClient(ctx, { name: `Con Roundcube ${++seq}` });
    assert.equal(motorCorreoWebDe(conRoundcube.clientId), 'roundcube');
  } finally {
    motor.restaurar();
  }
});

test('si el servidor de correo no está listo, el cliente nace con Roundcube: Actividad y Avisos; elegirlo después cierra el aviso', async () => {
  await conBulwark();
  nuevosConBulwark();
  const motor = simular016();
  try {
    motor.estado.falla = true;
    const nombre = `Sin CORS ${++seq}`;
    const cliente = await createClient(ctx, { name: nombre });
    assert.equal(motorCorreoWebDe(cliente.clientId), 'roundcube');
    assert.deepEqual(auditoria('client.webmail_fallback', cliente.clientId), [{ webmail: 'roundcube', code: 'bulwark_cors_failed' }]);
    const aviso = avisoAbierto(`bulwark:alta:${cliente.clientId}`);
    assert.ok(aviso, 'aviso para la administración');
    assert.equal(aviso.clientId, null, 'el cliente no lo ve: habla del servidor de correo');
    assert.match(aviso.title, new RegExp(nombre));
    assert.match(aviso.message, /se ha creado con Roundcube/);

    // Durante el mantenimiento del motor, igual.
    motor.estado.falla = false;
    activarMantenimiento(5);
    let otro: { clientId: string };
    try {
      otro = await createClient(ctx, { name: `Mantenimiento ${++seq}` });
    } finally {
      desactivarMantenimiento();
    }
    assert.equal(motorCorreoWebDe(otro.clientId), 'roundcube');
    assert.equal(auditoria('client.webmail_fallback', otro.clientId).at(-1)!.code, 'engine_maintenance');

    // Con el motor ya listo, la administración lo pasa en su ficha: el aviso se cierra.
    const res = await comoAdmin('PUT', `/api/clients/${cliente.clientId}/webmail`, { motor: 'bulwark' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(avisoAbierto(`bulwark:alta:${cliente.clientId}`), undefined);
    // «Pasar a todos» cierra los que queden.
    assert.ok(avisoAbierto(`bulwark:alta:${otro.clientId}`));
    assert.equal((await comoAdmin('POST', '/api/settings/correo-web/todos', { motor: 'bulwark' })).statusCode, 200);
    assert.equal(avisoAbierto(`bulwark:alta:${otro.clientId}`), undefined);
  } finally {
    motor.restaurar();
  }
});

test('el vigilante abre el CORS del motor cuando Bulwark lo necesita, y solo entonces', async () => {
  // Sin Bulwark no hay nada que vigilar.
  assert.equal(await conciliarCorsDelMotor({ forzar: true }), false);
  const existente = await createClient(ctx, { name: `Existente ${++seq}` });
  await conBulwark();
  nuevosConBulwark();
  const motor = simular016();
  try {
    // Bulwark elegido para los clientes nuevos y el CORS cerrado: la primera
    // vuelta lo abre.
    assert.equal(await conciliarCorsDelMotor(), true);
    assert.equal(motor.estado.cors, true);
    assert.equal(auditoria('engine.recommended_applied').at(-1)!.permissiveCors, true);
    // Ningún cliente cambia de correo web por ello.
    assert.equal(motorCorreoWebDe(existente.clientId), 'roundcube');

    // Abierto: no se vuelve a aplicar. Y no se mira el motor hasta pasados 10 minutos.
    assert.equal(await conciliarCorsDelMotor({ forzar: true }), false);
    assert.equal(motor.estado.aplicados, 1);
    motor.estado.cors = false;
    assert.equal(await conciliarCorsDelMotor({ ahora: Date.now() + 60_000 }), false, 'antes de 10 minutos, nada');
    assert.equal(motor.estado.cors, false);

    // Si no se puede abrir, avisa; cuando se abre, el aviso se cierra.
    motor.estado.falla = true;
    assert.equal(await conciliarCorsDelMotor({ ahora: Date.now() + 11 * 60_000 }), false);
    const aviso = avisoAbierto('bulwark:cors');
    assert.ok(aviso);
    assert.equal(aviso.clientId, null);
    motor.estado.falla = false;
    olvidarRevisionCorsParaPruebas();
    // El paso del vigilante de Bulwark lo hace también.
    await vigilarCorreoWebNuevo();
    assert.equal(motor.estado.cors, true);
    assert.equal(avisoAbierto('bulwark:cors'), undefined);

    // Una instalación que ya usaba Bulwark: el CORS está abierto y faltan los
    // metadatos. Se cierran en la primera vuelta, una sola vez.
    motor.estado.metadatos = false;
    const previos = motor.estado.aplicados;
    assert.equal(await conciliarCorsDelMotor({ forzar: true }), false, 'el CORS ya estaba abierto');
    assert.equal(motor.estado.metadatos, true);
    assert.equal(motor.estado.aplicados, previos + 1);
    assert.equal(await conciliarCorsDelMotor({ forzar: true }), false);
    assert.equal(motor.estado.aplicados, previos + 1);

    // Con Roundcube para los nuevos y nadie con Bulwark, el CORS no hace falta: no se toca.
    assert.equal((await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'roundcube' })).statusCode, 200);
    await esperarTareasCorreoWeb();
    motor.estado.cors = false;
    const aplicados = motor.estado.aplicados;
    assert.equal(await conciliarCorsDelMotor({ forzar: true }), false);
    assert.equal(motor.estado.aplicados, aplicados);
  } finally {
    motor.restaurar();
  }
});

test('pasar a todos los clientes de una vez, con una entrada en la Actividad de cada uno', async () => {
  const a = await createClient(ctx, { name: `Todos A ${++seq}` });
  const b = await createClient(ctx, { name: `Todos B ${++seq}` });
  await conBulwark();
  nuevosConBulwark();
  const motor = simular016();
  try {
    const res = await comoAdmin('POST', '/api/settings/correo-web/todos', { motor: 'bulwark' });
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(res.json().cambiados >= 2);
    assert.equal(motorCorreoWebDe(a.clientId), 'bulwark');
    assert.equal(motorCorreoWebDe(b.clientId), 'bulwark');
    assert.equal(motor.estado.cors, true);
    const entradas = db
      .prepare("SELECT client_id FROM audit_log WHERE action = 'client.webmail_changed' AND client_id IN (?, ?)")
      .all(a.clientId, b.clientId);
    assert.equal(entradas.length, 2);

    const vuelta = await comoAdmin('POST', '/api/settings/correo-web/todos', { motor: 'roundcube' });
    assert.equal(vuelta.statusCode, 200, vuelta.body);
    assert.equal(motorCorreoWebDe(a.clientId), 'roundcube');
    assert.equal(vuelta.json().clientes.conBulwark, 0);
    await esperarTareasCorreoWeb();
    assert.equal(motor.estado.cors, true, 'los clientes nuevos siguen naciendo con Bulwark: el CORS se queda');
    assert.equal((await comoAdmin('PUT', '/api/settings/correo-web', { paraNuevos: 'roundcube' })).statusCode, 200);
    await esperarTareasCorreoWeb();
    assert.equal(motor.estado.cors, false, 'sin nadie en Bulwark, ni ahora ni para los nuevos, el CORS se cierra');
  } finally {
    motor.restaurar();
  }
});

test('colores de la marca: los cambia el cliente, se validan y llegan a Bulwark', async () => {
  const cliente = await createClient(ctx, { name: `Colores ${++seq}`, withUser: true });
  const { domain } = await createDomain(ctx, cliente.clientId, `colores${seq}-correoweb.test`);
  db.prepare(
    `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
     VALUES (?, ?, ?, 'webmail', 'active', ?, ?)`,
  ).run(`wld_col${seq}`, cliente.clientId, `webmail.${domain}`, Date.now(), Date.now());

  const mal = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${cliente.clientId}/webmail/marca`,
    headers: { cookie: cliente.userCookie! },
    payload: { colorTema: 'rojo' },
  });
  assert.equal(mal.statusCode, 400);

  const res = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${cliente.clientId}/webmail/marca`,
    headers: { cookie: cliente.userCookie! },
    payload: { colorTema: '#0D5C5E', colorFondo: '#fff' },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().marca.colorTema, '#0d5c5e');
  assert.equal(res.json().marca.colorFondo, '#fff');

  await conBulwark();
  const motor = simular016();
  try {
    db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(cliente.clientId);
    const entrada = calcularEstadoDeseado().marca.find((m) => m.host === `webmail.${domain}`);
    assert.ok(entrada, 'la marca del webmail del cliente');
    assert.equal(entrada.pwaThemeColor, '#0d5c5e');
    assert.equal(entrada.pwaBackgroundColor, '#fff');
  } finally {
    motor.restaurar();
  }

  // Vacío vuelve al de Bulwark.
  const vacio = await comoAdmin('PATCH', `/api/clients/${cliente.clientId}/webmail/marca`, { colorTema: '' });
  assert.equal(vacio.json().marca.colorTema, '');
});

test('Bulwark: un cliente sin logotipo propio lleva el del servicio; uno con el suyo, solo el suyo', async () => {
  const sinLogo = await createClient(ctx, { name: `Sin logo ${++seq}` });
  const conLogo = await createClient(ctx, { name: `Con logo ${++seq}` });
  const hosts: string[] = [];
  for (const c of [sinLogo, conLogo]) {
    const { domain } = await createDomain(ctx, c.clientId, `logo${++seq}-correoweb.test`);
    hosts.push(`webmail.${domain}`);
    db.prepare(
      `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
       VALUES (?, ?, ?, 'webmail', 'active', ?, ?)`,
    ).run(`wld_logo${seq}`, c.clientId, `webmail.${domain}`, Date.now(), Date.now());
  }
  const t = Date.now();
  const insertar = db.prepare(
    `INSERT OR REPLACE INTO servicio_marca_imagenes (hueco, mime, data, sha256, ancho, alto, updated_at)
     VALUES (?, 'image/png', ?, ?, 400, 100, ?)`,
  );
  insertar.run('logoClaro', Buffer.from('claro'), 'a'.repeat(64), t);
  insertar.run('logoOscuro', Buffer.from('oscuro'), 'b'.repeat(64), t);
  db.prepare(
    `INSERT INTO webmail_marca_imagenes (client_id, hueco, mime, data, sha256, ancho, alto, updated_at)
     VALUES (?, 'logoClaro', 'image/png', ?, ?, 400, 100, ?)`,
  ).run(conLogo.clientId, Buffer.from('propio'), 'c'.repeat(64), t);

  await conBulwark();
  const motor = simular016();
  try {
    db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id IN (?, ?)`).run(sinLogo.clientId, conLogo.clientId);
    const estado = calcularEstadoDeseado(true);
    const deSinLogo = estado.marca.find((m) => m.host === hosts[0])!;
    const deConLogo = estado.marca.find((m) => m.host === hosts[1])!;
    assert.match(String(deSinLogo.appLogoLightUrl), /a{12}/, 'el logotipo claro del servicio');
    assert.match(String(deSinLogo.appLogoDarkUrl), /b{12}/, 'el oscuro del servicio');
    assert.match(String(deConLogo.appLogoLightUrl), /c{12}/, 'el suyo');
    assert.doesNotMatch(String(deConLogo.appLogoDarkUrl), /b{12}/, 'sin mezclar con el oscuro del servicio');
    // Las imágenes del servicio van a Bulwark con sus bytes, una sola vez.
    const delServicio = estado.imagenes.filter((i) => i.sha256 === 'a'.repeat(64) || i.sha256 === 'b'.repeat(64));
    assert.equal(delServicio.length, 2);
    assert.ok(delServicio.every((i) => i.datos instanceof Buffer));
  } finally {
    motor.restaurar();
    db.prepare('DELETE FROM servicio_marca_imagenes').run();
  }
});
