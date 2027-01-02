import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIN_COPIA, copiaDeCorreo } from '../src/core/copiacorreo';
import { db } from '../src/core/db';
import { purgarPlazos } from '../src/modules/plazos';
import { adminContext, createClient } from './helpers';

test('la copia conserva el contenido y tapa la parte secreta de los enlaces', () => {
  const t = 'Cambiamos gpt-4.1-mini por gpt-5-mini.\nCódigo de cliente: NB-1042';
  assert.equal(copiaDeCorreo(t), t);
  assert.equal(copiaDeCorreo('Acceder: https://x.es/a?t=SECRETO.'), 'Acceder: https://x.es/a?[oculto].');
  assert.equal(copiaDeCorreo('https://x.es/presupuesto/abc-def'), 'https://x.es/presupuesto/[oculto]');
  assert.equal(copiaDeCorreo(undefined, '<style>a{}</style><p>Hola</p><a href="https://x.es/p?t=1">Ver</a>'), 'Hola\n https://x.es/p?[oculto] Ver'.replace('\n ', '\n'));
});

test('de un correo con códigos o contraseñas no queda texto', () => {
  for (const t of [
    '482913 es tu código',
    'Tu código:\n482913',
    'Password: girasol',
    'Your code is 482913',
    'Contraseña:\ngirasol',
    'Usuario: ana · Contraseña: girasol',
    'PIN 1234',
  ]) assert.equal(copiaDeCorreo(t), SIN_COPIA, t);
  assert.equal(copiaDeCorreo(undefined, '<table><tr><td>Código</td><td>482913</td></tr></table>'), SIN_COPIA);
});

test('una entrada larga no bloquea el proceso', () => {
  const t0 = Date.now();
  copiaDeCorreo(`https://${'.'.repeat(2_000_000)}a`);
  copiaDeCorreo(undefined, "<a href='a'".repeat(200_000));
  copiaDeCorreo('a'.repeat(2_000_000));
  assert.ok(Date.now() - t0 < 1_000, `${Date.now() - t0} ms`);
});

test('solo se lee en cuentas propias, nunca con un token, y se borra a los 30 días', async () => {
  const ctx = await adminContext();
  const { clientId } = await createClient(ctx, { name: 'Propia SL' });
  db.prepare("INSERT INTO messages (id, client_id, from_address, to_json, status, created_at, body) VALUES ('msg-texto', ?, 'a@p.test', '[\"b@x.test\"]', 'sent', ?, 'Hola')").run(clientId, Date.now());
  const leer = (headers: Record<string, string> = { cookie: ctx.adminCookie }) => ctx.app.inject({ method: 'GET', url: '/api/messages/msg-texto', headers });

  assert.equal((await leer()).statusCode, 404);
  process.env.MAILWAY_CLIENTES_PROPIOS = ` otro, ${clientId}`;
  assert.equal((await leer()).json().text, 'Hola');
  const token = await ctx.app.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: ctx.adminCookie }, payload: { name: 't' } });
  assert.equal((await leer({ authorization: `Bearer ${token.json().token}` })).statusCode, 403);
  purgarPlazos(Date.now() + 31 * 86_400_000);
  assert.equal((await leer()).json().text, null);
  delete process.env.MAILWAY_CLIENTES_PROPIOS;
});
