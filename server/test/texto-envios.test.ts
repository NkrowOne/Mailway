import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copiaDeCorreo } from '../src/core/copiacorreo';
import { db } from '../src/core/db';
import { purgarPlazos } from '../src/modules/plazos';
import { adminContext, createClient } from './helpers';

test('la copia conserva el contenido y tapa lo que abre una cuenta', () => {
  const t = 'Cambiamos gpt-4.1-mini por gpt-5-mini.\nCódigo de cliente: NB-1042';
  assert.equal(copiaDeCorreo(t), t);
  assert.equal(copiaDeCorreo('Acceder: https://x.es/a?t=SECRETO'), 'Acceder: https://x.es/a?[oculto]');
  assert.ok(!copiaDeCorreo('Tu código es 482913').includes('482913'));
  assert.equal(copiaDeCorreo(undefined, '<style>a{}</style><p>Hola</p><a href="https://x.es/p?t=1">Ver</a>'), 'Hola\nVer https://x.es/p?[oculto]');
});

test('se activa en el panel, nunca con un token, y el texto se borra a los 30 días', async () => {
  const ctx = await adminContext();
  const { clientId } = await createClient(ctx, { name: 'Propia SL' });
  const url = `/api/clients/${clientId}/guardar-envios`;
  const token = await ctx.app.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: ctx.adminCookie }, payload: { name: 't' } });
  const conToken = await ctx.app.inject({ method: 'PUT', url, headers: { authorization: `Bearer ${token.json().token}` }, payload: { activo: true } });
  assert.equal(conToken.statusCode, 403);
  const r = await ctx.app.inject({ method: 'PUT', url, headers: { cookie: ctx.adminCookie }, payload: { activo: true } });
  assert.equal(r.statusCode, 200, r.body);

  db.prepare("INSERT INTO messages (id, client_id, from_address, to_json, status, created_at, body) VALUES ('msg-texto', ?, 'a@p.test', '[\"b@x.test\"]', 'sent', ?, 'Hola')").run(clientId, Date.now());
  const leer = () => ctx.app.inject({ method: 'GET', url: '/api/messages/msg-texto', headers: { cookie: ctx.adminCookie } });
  assert.equal((await leer()).json().text, 'Hola');
  purgarPlazos(Date.now() + 31 * 86_400_000);
  assert.equal((await leer()).json().text, null);
});
