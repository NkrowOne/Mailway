import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { PLAZOS, haceMeses, purgarPlazos, purgarPlazosSiToca } from '../src/modules/plazos';
import { createClient, adminContext } from './helpers';

/**
 * Plazos de conservación (RGPD 3): 12 meses exactos por el calendario para la
 * actividad y los datos de tráfico de la API; lo más reciente se conserva.
 */

test('haceMeses cuenta por meses del calendario y ajusta el último día', () => {
  assert.equal(haceMeses(Date.UTC(2027, 2, 31, 10), 12).toISOString(), '2026-03-31T10:00:00.000Z');
  assert.equal(haceMeses(Date.UTC(2028, 1, 29, 0), 12).toISOString(), '2027-02-28T00:00:00.000Z');
  assert.equal(haceMeses(Date.UTC(2027, 0, 15), 12).toISOString(), '2026-01-15T00:00:00.000Z');
});

test('cada plazo apunta a una tabla y una columna que existen', () => {
  for (const p of PLAZOS) {
    const cols = (db.prepare(`PRAGMA table_info(${p.tabla})`).all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes(p.columna), `${p.tabla}.${p.columna}`);
    assert.equal(p.meses, 12);
  }
});

test('borra lo de más de 12 meses y conserva lo de dentro del plazo', async () => {
  const ctx = await adminContext();
  const cliente = await createClient(ctx, { name: 'Plazos SL' });
  const ahora = Date.UTC(2027, 11, 21, 12);
  const viejo = Date.UTC(2026, 11, 21, 11, 59);
  const justo = Date.UTC(2026, 11, 21, 12, 1);
  const audit = db.prepare('INSERT INTO audit_log (action, detail, ip, created_at) VALUES (?, ?, ?, ?)');
  audit.run('prueba.vieja', '{}', '203.0.113.1', viejo);
  audit.run('prueba.reciente', '{}', '203.0.113.1', justo);
  const msg = db.prepare(
    "INSERT INTO messages (id, client_id, from_address, to_json, status, created_at) VALUES (?, ?, 'a@plazos.test', '[\"b@x.test\"]', 'sent', ?)",
  );
  msg.run('msg-viejo', cliente.clientId, viejo);
  msg.run('msg-reciente', cliente.clientId, justo);

  const r = purgarPlazos(ahora);
  assert.ok(r.actividad >= 1);
  assert.equal(r.trafico_api, 1);
  const acciones = (db.prepare("SELECT action FROM audit_log WHERE action LIKE 'prueba.%'").all() as { action: string }[]).map((a) => a.action);
  assert.deepEqual(acciones, ['prueba.reciente']);
  const ids = (db.prepare("SELECT id FROM messages WHERE id LIKE 'msg-%'").all() as { id: string }[]).map((m) => m.id);
  assert.deepEqual(ids, ['msg-reciente']);
});

test('la purga del vigilante se hace una vez al día como mucho', () => {
  const t = Date.UTC(2028, 0, 10);
  assert.ok(purgarPlazosSiToca(t));
  assert.equal(purgarPlazosSiToca(t + 3_600_000), null);
  assert.ok(purgarPlazosSiToca(t + 86_400_000));
});

test('con una incidencia abierta no se borra la actividad de esas fechas', () => {
  const ahora = Date.UTC(2029, 5, 1);
  const viejo = Date.UTC(2028, 0, 1);
  db.prepare('INSERT INTO audit_log (action, detail, ip, created_at) VALUES (?, ?, ?, ?)').run('prueba.incidencia', '{}', '203.0.113.2', viejo);
  const alerta = db
    .prepare("INSERT INTO alerts (severity, type, title, message, created_at) VALUES ('critical', 'prueba', 'Incidencia', 'En curso', ?)")
    .run(Date.UTC(2028, 0, 20)).lastInsertRowid;
  purgarPlazos(ahora);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'prueba.incidencia'").get() as { n: number }).n, 1);
  db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(ahora, alerta);
  purgarPlazos(ahora);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'prueba.incidencia'").get() as { n: number }).n, 0);
});

test('dar de baja un cliente no borra sus envíos antes de plazo', async () => {
  const ctx = await adminContext();
  const c = await createClient(ctx, { name: 'Baja SL' });
  db.prepare("INSERT INTO messages (id, client_id, from_address, to_json, status, created_at) VALUES ('msg-baja', ?, 'a@baja.test', '[\"b@x.test\"]', 'sent', ?)").run(
    c.clientId,
    Date.now(),
  );
  db.prepare('DELETE FROM clients WHERE id = ?').run(c.clientId);
  const fila = db.prepare("SELECT client_id FROM messages WHERE id = 'msg-baja'").get() as { client_id: string | null } | undefined;
  assert.ok(fila, 'el envío sigue guardado');
  assert.equal(fila!.client_id, null);
});
