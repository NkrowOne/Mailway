import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db } from '../src/core/db';
import { claveIp } from '../src/core/claveip';
import { adminContext } from './helpers';

/* Una conexión IPv6 tiene un /64 entero: los topes por IP la cuentan como una sola. */

test('claveIp: una IPv4 es ella misma y todo un /64 cuenta igual', () => {
  assert.equal(claveIp('192.0.2.1'), '192.0.2.1');
  assert.equal(claveIp('::ffff:192.0.2.1'), '192.0.2.1');
  for (const ip of ['2001:db8:1:2::1', '2001:DB8:1:2:ffff:ffff:ffff:ffff', '2001:0db8:0001:0002:0:0:0:9']) {
    assert.equal(claveIp(ip), '2001:db8:1:2::/64');
  }
  assert.equal(claveIp('2001:db8:1:3::1'), '2001:db8:1:3::/64');
  assert.equal(claveIp('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(claveIp(''), '');
});

/** Repite un acceso con direcciones distintas del mismo /64 y devuelve el último código. */
async function insistir(url: string, red: string, veces: number, payload: (i: number) => object): Promise<number> {
  const { app } = await adminContext();
  let codigo = 0;
  for (let i = 1; i <= veces; i++) {
    const r = await app.inject({ method: 'POST', url, remoteAddress: `${red}::${i.toString(16)}`, payload: payload(i) });
    codigo = r.statusCode;
  }
  return codigo;
}

test('cambiar de dirección dentro del /64 no da más intentos en el panel', async () => {
  const intento = (i: number) => ({ email: `nadie${i}@ejemplo.com`, password: 'Incorrecta-123' });
  assert.equal(await insistir('/api/auth/login', '2001:db8:a:1', 8, intento), 401);
  assert.equal(await insistir('/api/auth/login', '2001:db8:a:1', 9, intento), 429);
  assert.equal(await insistir('/api/auth/login', '2001:db8:a:2', 1, intento), 401, 'a otra conexión no le afecta');
});

test('ni en «Mi buzón»', async () => {
  const intento = (i: number) => ({ email: `nadie${i}@ejemplo.com`, password: 'Incorrecta-123' });
  assert.equal(await insistir('/api/portal/login', '2001:db8:b:1', 20, intento), 401);
  assert.equal(await insistir('/api/portal/login', '2001:db8:b:1', 1, () => intento(99)), 429);
  assert.equal(await insistir('/api/portal/login', '2001:db8:b:2', 1, () => intento(99)), 401);
});

test('la auditoría guarda la dirección completa', async () => {
  const { app, adminCookie } = await adminContext();
  const r = await app.inject({ method: 'POST', url: '/api/auth/logout', remoteAddress: '2001:db8:c:1::7', headers: { cookie: adminCookie }, payload: {} });
  assert.equal(r.statusCode, 200, r.body);
  const fila = db.prepare("SELECT ip FROM audit_log WHERE action = 'auth.logout' ORDER BY rowid DESC").get() as { ip: string };
  assert.equal(fila.ip, '2001:db8:c:1::7');
});
