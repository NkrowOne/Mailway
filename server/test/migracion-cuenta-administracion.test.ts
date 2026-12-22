import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ejecutarMigraciones } from '../src/core/db';

/*
 * 036: al actualizar, la cuenta Nubimio se le exige a quien ya había accedido
 * con ella (según la Actividad), no a un administrador que nunca lo ha hecho.
 */
test('036: rellena el último acceso con la cuenta y cierra solo las sesiones locales de esos administradores', () => {
  const base = new Database(':memory:');
  ejecutarMigraciones(base, { hasta: '035-traslados-de-correo' });
  const usuario = base.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, 'x', 'x', 'admin', 1)");
  usuario.run('usr_cuenta', 'cuenta@mailway.test');
  usuario.run('usr_local', 'local@mailway.test');
  const anotar = base.prepare("INSERT INTO audit_log (user_id, action, detail, ip, created_at) VALUES (?, 'auth.login', ?, '', ?)");
  anotar.run('usr_cuenta', JSON.stringify({ email: 'cuenta@mailway.test', via: 'cuenta-nubimio' }), 10);
  anotar.run('usr_cuenta', JSON.stringify({ email: 'cuenta@mailway.test', via: 'cuenta-nubimio' }), 20);
  anotar.run('usr_local', JSON.stringify({ email: 'local@mailway.test' }), 30);
  const sesion = base.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent, origen) VALUES (?, ?, 1, 2, '', '', ?)");
  sesion.run('a', 'usr_cuenta', 'local');
  sesion.run('b', 'usr_cuenta', 'nubimio');
  sesion.run('c', 'usr_local', 'local');

  ejecutarMigraciones(base);
  assert.deepEqual(base.prepare('SELECT id, cuenta_at FROM users ORDER BY id').all(), [
    { id: 'usr_cuenta', cuenta_at: 20 },
    { id: 'usr_local', cuenta_at: null },
  ]);
  assert.deepEqual(base.prepare('SELECT token_hash FROM sessions ORDER BY token_hash').pluck().all(), ['b', 'c']);
  base.close();
});
