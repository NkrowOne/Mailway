import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { db } from '../src/core/db';
import { aplicarCaducidadBloqueos } from '../src/modules/bloqueos';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import { runWatchdogOnce } from '../src/modules/watchdog';
import { adminContext, motorDemo } from './helpers';

/*
 * Bloqueos automáticos de IPs del motor (modules/bloqueos.ts): cuándo se
 * concilian, qué se anota y qué se repite tras un fallo. Lo que se escribe en
 * cada serie del motor, en motor016-unidad.test.ts; el bloqueo de verdad, en
 * panel-motor-real.test.ts.
 */

const alertas = () => db.prepare("SELECT resolved_at FROM alerts WHERE dedupe_key = 'engine_auto_bans'").all() as { resolved_at: number | null }[];
const anotados = () =>
  (db.prepare("SELECT detail FROM audit_log WHERE action = 'engine.auto_bans_synced' ORDER BY rowid").all() as { detail: string }[]).map(
    (f) => JSON.parse(f.detail) as { lifted: number; errors: number },
  );
const hacer = (ms: number) =>
  db.prepare("UPDATE settings SET value = CAST(value AS INTEGER) - ? WHERE key LIKE 'watchdog_last_bloqueos%'").run(ms);

before(async () => {
  await adminContext();
});
beforeEach(() => {
  desactivarMantenimiento();
  db.exec(`DELETE FROM settings WHERE key = 'motor_bloqueos' OR key LIKE 'watchdog_last_bloqueos%';
           DELETE FROM alerts WHERE dedupe_key = 'engine_auto_bans';
           DELETE FROM audit_log WHERE action = 'engine.auto_bans_synced';`);
  Object.assign(motorDemo(), { bloqueosSinFin: 0, recargasBloqueos: 0 });
});

test('retira los bloqueos sin fecha de fin y anota cuántos, sin direcciones', async () => {
  motorDemo().bloqueosSinFin = 3;
  assert.equal((await aplicarCaducidadBloqueos())?.lifted, 3);
  assert.deepEqual(anotados(), [{ lifted: 3, errors: 0 }]);

  await aplicarCaducidadBloqueos();
  assert.equal(anotados().length, 1, 'sin cambios no se anota nada');
  assert.equal(motorDemo().recargasBloqueos, 1);
  assert.deepEqual(alertas(), []);
});

test('si el motor se cae a mitad, la siguiente vez lo recarga aunque ya no quede nada que retirar', async () => {
  motorDemo().fallarProxima('syncAutoBans');
  await assert.rejects(aplicarCaducidadBloqueos());
  await aplicarCaducidadBloqueos();
  assert.equal(motorDemo().recargasBloqueos, 1);
  await aplicarCaducidadBloqueos();
  assert.equal(motorDemo().recargasBloqueos, 1, 'una sola vez');
});

test('lo que el motor rechaza abre un aviso, que se cierra al resolverse', async () => {
  const motor = motorDemo();
  const original = motor.syncAutoBans;
  motor.syncAutoBans = async () => ({ supported: true, changed: true, lifted: 0, errors: ['Fallo simulado'] });
  try {
    await aplicarCaducidadBloqueos();
    await aplicarCaducidadBloqueos();
  } finally {
    motor.syncAutoBans = original;
  }
  assert.deepEqual(alertas(), [{ resolved_at: null }], 'uno solo');
  await aplicarCaducidadBloqueos();
  assert.equal(motor.recargasBloqueos, 1);
  assert.notEqual(alertas()[0]!.resolved_at, null);
});

test('el vigilante: cada hora, a los 10 minutos tras un fallo y nunca en mantenimiento', async () => {
  const motor = motorDemo();
  motor.bloqueosSinFin = 1;
  activarMantenimiento();
  await runWatchdogOnce();
  assert.equal(motor.bloqueosSinFin, 1, 'en mantenimiento no se toca el motor');
  desactivarMantenimiento();

  await runWatchdogOnce();
  assert.equal(motor.bloqueosSinFin, 0, 'recién actualizado, en la primera vuelta');

  motor.bloqueosSinFin = 1;
  hacer(59 * 60_000);
  await runWatchdogOnce();
  assert.equal(motor.bloqueosSinFin, 1);
  hacer(60_000);
  motor.fallarProxima('syncAutoBans');
  await runWatchdogOnce();
  assert.equal(motor.bloqueosSinFin, 1);
  hacer(9 * 60_000);
  await runWatchdogOnce();
  assert.equal(motor.bloqueosSinFin, 1);
  hacer(60_000);
  await runWatchdogOnce();
  assert.equal(motor.bloqueosSinFin, 0);
});
