import './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminContext, createClient, createDomain, createMailbox } from './helpers';

/**
 * El menú del cliente pliega en «Opciones técnicas» lo que todavía no usa: el
 * resumen le dice qué usa ya, sin contar lo de otros clientes.
 */
test('el resumen dice qué herramientas técnicas usa el cliente', async () => {
  const ctx = await adminContext();
  const cliente = await createClient(ctx, { withUser: true });
  const otro = await createClient(ctx, { withUser: true });
  const { domainId } = await createDomain(ctx, cliente.clientId);
  const { mailboxId } = await createMailbox(ctx, domainId);

  const usa = async (cookie: string) => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/dashboard/client', headers: { cookie } });
    assert.equal(res.statusCode, 200);
    return (res.json() as { usa: Record<string, boolean> }).usa;
  };
  const crear = async (url: string, payload: Record<string, unknown>) => {
    const res = await ctx.app.inject({ method: 'POST', url, headers: { cookie: cliente.userCookie! }, payload });
    assert.ok(res.statusCode < 300, `${url}: ${res.statusCode} ${res.body}`);
  };

  assert.deepEqual(await usa(cliente.userCookie!), { api: false, formularios: false, conexiones: false });

  await crear('/api/forms', {
    name: 'Contacto',
    recipientMailboxId: mailboxId,
    allowedOrigins: ['https://www.ejemplo.test'],
  });
  assert.deepEqual(await usa(cliente.userCookie!), { api: false, formularios: true, conexiones: false });

  await crear('/api/apikeys', { name: 'Web', senderMailboxId: mailboxId });
  await crear('/api/tokens', { name: 'Integración' });
  assert.deepEqual(await usa(cliente.userCookie!), { api: true, formularios: true, conexiones: true });
  assert.deepEqual(await usa(otro.userCookie!), { api: false, formularios: false, conexiones: false });
});
