import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { listAlerts } from '../src/modules/alerts';
import { aplicarAntispam, estadoAntispamGuardado } from '../src/modules/antispam';
import { adminContext, createClient, motorDemo, type TestContext } from './helpers';

/*
 * Filtro de correo no deseado desde el panel: el vigilante lo aplica en cada
 * instalación (también en las que ya existían), pide las reglas de Stalwart
 * una vez por semana y avisa si falta algo; Ajustes → Servidor de correo
 * enseña su estado y permite aplicarlo ya.
 */

let ctx: TestContext;

before(async () => {
  ctx = await adminContext();
});

beforeEach(() => {
  motorDemo().simularReinicio();
  db.prepare("DELETE FROM settings WHERE key = 'motor_antispam'").run();
  db.prepare("DELETE FROM alerts WHERE dedupe_key = 'engine_antispam'").run();
});

function avisoAbierto() {
  return listAlerts({}).find((a) => a.type === 'engine_antispam' && !a.resolvedAt) ?? null;
}

test('el vigilante lo aplica y pide las reglas la primera vez; después, solo una vez por semana', async () => {
  const motor = motorDemo();
  const llamadas: (boolean | undefined)[] = [];
  const aplicar = motor.applyAntispam.bind(motor);
  motor.applyAntispam = async (opts = {}) => {
    llamadas.push(opts.updateRules);
    return aplicar(opts);
  };
  try {
    const r = await aplicarAntispam();
    assert.equal(r?.resultado.changed, true);
    assert.equal(r?.estado?.mailwayRules, true);
    const guardado = estadoAntispamGuardado()!;
    assert.ok(guardado.reglasPedidasEn, 'apunta cuándo pidió las reglas');

    await aplicarAntispam();
    assert.deepEqual(llamadas, [true, false], 'la segunda vez, dentro de la semana, no las vuelve a pedir');

    // Pasada la semana, se vuelven a pedir.
    db.prepare("UPDATE settings SET value = ? WHERE key = 'motor_antispam'").run(
      JSON.stringify({ ...guardado, reglasPedidasEn: Date.now() - 8 * 24 * 3600_000 }),
    );
    await aplicarAntispam();
    assert.deepEqual(llamadas, [true, false, true]);
    assert.equal(avisoAbierto(), null);
  } finally {
    motor.applyAntispam = aplicar;
  }
});

test('un error del motor abre el aviso y aplicarlo bien lo cierra', async () => {
  const motor = motorDemo();
  const aplicar = motor.applyAntispam.bind(motor);
  motor.applyAntispam = async () => ({
    changed: true,
    rulesRequested: true,
    errors: ['El servidor de correo ha rechazado MAILWAY_SUPLANTA_MARCA.'],
    warnings: [],
  });
  try {
    await aplicarAntispam();
    const aviso = avisoAbierto();
    assert.ok(aviso, 'hay aviso');
    assert.match(aviso.message, /MAILWAY_SUPLANTA_MARCA/);
    assert.match(aviso.remedy, /github\.com/);
    assert.deepEqual(estadoAntispamGuardado()!.errores, ['El servidor de correo ha rechazado MAILWAY_SUPLANTA_MARCA.']);
  } finally {
    motor.applyAntispam = aplicar;
  }
  await aplicarAntispam();
  assert.equal(avisoAbierto(), null, 'resuelto');
});

test('las reglas que faltan solo avisan pasado el margen de la descarga', async () => {
  const motor = motorDemo();
  const estado = motor.getAntispamStatus.bind(motor);
  motor.getAntispamStatus = async () => ({ ...(await estado()), rules: { loaded: false, version: null, count: 0 } });
  try {
    await aplicarAntispam();
    assert.equal(avisoAbierto(), null, 'recién pedidas: el motor aún las está descargando');
    const guardado = estadoAntispamGuardado()!;
    db.prepare("UPDATE settings SET value = ? WHERE key = 'motor_antispam'").run(
      JSON.stringify({ ...guardado, reglasPedidasEn: Date.now() - 3 * 3600_000 }),
    );
    await aplicarAntispam();
    const aviso = avisoAbierto();
    assert.ok(aviso, 'pasado el margen, avisa');
    assert.match(aviso.message, /no tiene las reglas de Stalwart/);
  } finally {
    motor.getAntispamStatus = estado;
  }
});

test('sin el remitente propio o sin el borrado de Spam a 30 días, el aviso lo dice', async () => {
  const motor = motorDemo();
  const estado = motor.getAntispamStatus.bind(motor);
  motor.getAntispamStatus = async () => ({ ...(await estado()), senderGuard: false, junkRetentionDays: null });
  try {
    await aplicarAntispam();
    const guardado = estadoAntispamGuardado()!;
    db.prepare("UPDATE settings SET value = ? WHERE key = 'motor_antispam'").run(
      JSON.stringify({ ...guardado, reglasPedidasEn: Date.now() - 3 * 3600_000 }),
    );
    await aplicarAntispam();
    const aviso = avisoAbierto();
    assert.ok(aviso, 'hay aviso');
    assert.match(aviso.message, /dirección ajena como remitente/);
    assert.match(aviso.message, /Spam no se elimina a los 30 días/);
  } finally {
    motor.getAntispamStatus = estado;
  }
  await aplicarAntispam();
  assert.equal(avisoAbierto(), null, 'resuelto');
});

test('GET y POST /api/engine/antispam: solo la administración, y queda en la actividad', async () => {
  const { userCookie } = await createClient(ctx, { withUser: true });
  for (const method of ['GET', 'POST'] as const) {
    const res = await ctx.app.inject({ method, url: '/api/engine/antispam', headers: { cookie: userCookie! } });
    assert.equal(res.statusCode, 403, `${method} de un cliente`);
  }

  let res = await ctx.app.inject({ method: 'GET', url: '/api/engine/antispam', headers: { cookie: ctx.adminCookie } });
  assert.equal(res.statusCode, 200);
  let cuerpo = res.json();
  assert.equal(cuerpo.status.mailwayRules, false);
  assert.equal(cuerpo.status.senderGuard, false);
  assert.equal(cuerpo.status.reportsHeld, false);
  assert.ok(cuerpo.missing.length > 0);
  assert.equal(cuerpo.checkedAt, null);

  res = await ctx.app.inject({ method: 'POST', url: '/api/engine/antispam', headers: { cookie: ctx.adminCookie } });
  assert.equal(res.statusCode, 200);
  cuerpo = res.json();
  assert.deepEqual(
    { applied: cuerpo.applied, changed: cuerpo.changed, rulesRequested: cuerpo.rulesRequested },
    { applied: true, changed: true, rulesRequested: true },
  );
  assert.equal(cuerpo.status.strictDnsbl, true);
  assert.equal(cuerpo.status.senderGuard, true);
  assert.equal(cuerpo.status.junkRetentionDays, 30);
  assert.equal(cuerpo.status.reportsHeld, true);
  const auditado = db.prepare("SELECT detail FROM audit_log WHERE action = 'engine.antispam_applied'").get() as
    | { detail: string }
    | undefined;
  assert.deepEqual(JSON.parse(auditado!.detail), { changed: true, rulesRequested: true, errors: 0 });

  res = await ctx.app.inject({ method: 'GET', url: '/api/engine/antispam', headers: { cookie: ctx.adminCookie } });
  cuerpo = res.json();
  assert.deepEqual(cuerpo.missing, []);
  assert.ok(cuerpo.checkedAt);
});

test('con el motor caído, el estado no falla: lo dice; aplicarlo devuelve el error del motor', async () => {
  const motor = motorDemo();
  motor.fallarProxima('getAntispamStatus');
  let res = await ctx.app.inject({ method: 'GET', url: '/api/engine/antispam', headers: { cookie: ctx.adminCookie } });
  assert.equal(res.statusCode, 200);
  const cuerpo = res.json();
  assert.equal(cuerpo.status, null);
  assert.match(cuerpo.error, /fallo inyectado/);

  motor.fallarProxima('applyAntispam');
  res = await ctx.app.inject({ method: 'POST', url: '/api/engine/antispam', headers: { cookie: ctx.adminCookie } });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().code, 'engine_error');
});
