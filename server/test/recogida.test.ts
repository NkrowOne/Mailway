import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { adminContext, createClient, createDomain, createMailbox, motorDemo, type TestContext } from './helpers';

let ctx: TestContext;

before(async () => {
  ctx = await adminContext();
});

const poner = (cookie: string, domainId: string, mailboxId: string | null) =>
  ctx.app.inject({ method: 'PUT', url: `/api/domains/${domainId}/recogida`, headers: { cookie }, payload: { mailboxId } });

const recogidaDe = (domain: string) => motorDemo().recogidas.get(domain) ?? null;

test('la administración elige el buzón de recogida y puede quitarlo', async () => {
  const { clientId } = await createClient(ctx);
  const { domainId, domain } = await createDomain(ctx, clientId);
  const { mailboxId, email } = await createMailbox(ctx, domainId, 'info');

  const puesta = await poner(ctx.adminCookie, domainId, mailboxId);
  assert.equal(puesta.statusCode, 200);
  assert.equal((puesta.json() as { domain: { recogidaMailboxId: string } }).domain.recogidaMailboxId, mailboxId);
  assert.equal(recogidaDe(domain), email);

  const quitada = await poner(ctx.adminCookie, domainId, null);
  assert.equal(quitada.statusCode, 200);
  assert.equal((quitada.json() as { domain: { recogidaMailboxId: string | null } }).domain.recogidaMailboxId, null);
  assert.equal(recogidaDe(domain), null);
});

test('un cliente no puede cambiar la recogida de su propio dominio', async () => {
  const { clientId, userCookie } = await createClient(ctx, { withUser: true });
  const { domainId, domain } = await createDomain(ctx, clientId);
  const { mailboxId } = await createMailbox(ctx, domainId, 'info');

  const res = await poner(userCookie!, domainId, mailboxId);
  assert.equal(res.statusCode, 403);
  assert.equal(recogidaDe(domain), null);
});

test('un buzón de otro dominio no sirve', async () => {
  const primero = await createClient(ctx);
  const segundo = await createClient(ctx);
  const propio = await createDomain(ctx, primero.clientId);
  const otro = await createDomain(ctx, segundo.clientId);
  const { mailboxId } = await createMailbox(ctx, otro.domainId, 'info');

  const res = await poner(ctx.adminCookie, propio.domainId, mailboxId);
  assert.equal(res.statusCode, 404);
  assert.equal(recogidaDe(propio.domain), null);
});

test('al eliminar el buzón de recogida, el dominio deja de tenerla', async () => {
  const { clientId } = await createClient(ctx);
  const { domainId, domain } = await createDomain(ctx, clientId);
  const { mailboxId } = await createMailbox(ctx, domainId, 'info');
  assert.equal((await poner(ctx.adminCookie, domainId, mailboxId)).statusCode, 200);

  const borrado = await ctx.app.inject({ method: 'DELETE', url: `/api/mailboxes/${mailboxId}`, headers: { cookie: ctx.adminCookie } });
  assert.equal(borrado.statusCode, 200);
  assert.equal(recogidaDe(domain), null);
  const ficha = await ctx.app.inject({ method: 'GET', url: `/api/domains/${domainId}`, headers: { cookie: ctx.adminCookie } });
  assert.equal((ficha.json() as { domain: { recogidaMailboxId: string | null } }).domain.recogidaMailboxId, null);
});

test('un borrado de dominio a medias no deja la recogida apuntando a un buzón eliminado', async () => {
  const { clientId } = await createClient(ctx);
  const { domainId, domain } = await createDomain(ctx, clientId);
  const info = await createMailbox(ctx, domainId, 'info');
  const otro = await createMailbox(ctx, domainId, 'otro');
  assert.equal((await poner(ctx.adminCookie, domainId, info.mailboxId)).statusCode, 200);

  motorDemo().fallarProxima('deleteMailbox', otro.email);
  const borrado = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/domains/${domainId}?confirm=${domain}`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal(borrado.statusCode, 502, borrado.body);
  assert.equal(recogidaDe(domain), null);
  const ficha = await ctx.app.inject({ method: 'GET', url: `/api/domains/${domainId}`, headers: { cookie: ctx.adminCookie } });
  assert.equal((ficha.json() as { domain: { recogidaMailboxId: string | null } }).domain.recogidaMailboxId, null);
});
