import { after, before, test, type TestContext as Prueba } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { getDomain, propiedadSinAlta } from '../src/modules/domains';
import { registroPropiedad } from '../src/modules/zonefile';
import { instalarDnsFalso, type ZonaDns } from './dns-falso';
import { adminContext, createClient, createDomain, createMailbox, motorDemo, type TestContext } from './helpers';

/**
 * Un cliente demuestra que el dominio es suyo ANTES de darlo de alta: el motor
 * trata como local todo dominio que existe en él, y con solo dar de alta el de
 * otra empresa dejaba de salir el correo que le enviaban los demás clientes.
 */

let ctx: TestContext;
let tokenAdmin: string;

before(async () => {
  ctx = await adminContext();
  db.prepare('UPDATE plans SET max_domains = 10').run();
  config.propiedadAntesDelAlta = true;
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/tokens',
    headers: { cookie: ctx.adminCookie },
    payload: { name: 'Skyway' },
  });
  tokenAdmin = `Bearer ${(res.json() as { token: string }).token}`;
});
after(() => {
  config.propiedadAntesDelAlta = false;
});

type Cabeceras = Record<string, string>;
const alta = (headers: Cabeceras, payload: Record<string, unknown>, query = '') =>
  ctx.app.inject({ method: 'POST', url: `/api/domains${query}`, headers, payload });
const prueba = (headers: Cabeceras, query: Record<string, string>) =>
  ctx.app.inject({ method: 'GET', url: `/api/domains/propiedad?${new URLSearchParams(query)}`, headers });
const existe = (domain: string) => Boolean(db.prepare('SELECT 1 FROM domains WHERE domain = ?').get(domain));

/** DNS con el TXT de cada par [dominio, cliente] publicado. */
function publicar(t: Prueba, pares: [string, string | null][], resto: ZonaDns = {}): void {
  const txt: Record<string, string[]> = { ...resto.txt };
  for (const [dominio, ref] of pares) {
    const r = registroPropiedad(dominio, ref);
    (txt[r.name] ??= []).push(r.content);
  }
  instalarDnsFalso(t, { ...resto, txt });
}

async function motorTiene(domain: string): Promise<boolean> {
  return (await motorDemo().listDirectory()).domains.includes(domain);
}

test('sin el TXT no se crea nada, ni aquí ni en el motor, y el error dice qué hay que añadir', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  publicar(t, []);
  const res = await alta({ cookie: a.userCookie! }, { domain: 'ajeno-previa.es' });
  assert.equal(res.statusCode, 409, res.body);
  const { code, error } = res.json() as { code: string; error: string };
  assert.equal(code, 'domain_ownership_required');
  const r = registroPropiedad('ajeno-previa.es', a.clientId);
  assert.ok(error.includes(r.name) && error.includes(r.content), error);
  assert.equal(existe('ajeno-previa.es'), false);
  assert.equal(await motorTiene('ajeno-previa.es'), false, 'el correo hacia ese dominio sigue saliendo');
});

test('con el TXT, el dominio nace comprobado y admite buzones', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  publicar(t, [['propio-previa.es', a.clientId]]);
  const res = await alta({ cookie: a.userCookie! }, { domain: 'https://Propio-Previa.es/' });
  assert.equal(res.statusCode, 200, res.body);
  const { domain } = res.json() as { domain: { id: string; ownershipVerifiedAt: number | null; ownershipRecord: { content: string } } };
  assert.ok(domain.ownershipVerifiedAt);
  assert.equal(domain.ownershipRecord.content, registroPropiedad('propio-previa.es', a.clientId).content);
  await createMailbox(ctx, domain.id, 'info');
});

test('si el DNS no contesta tampoco se crea, y se dice que es eso', async () => {
  // Sin DNS falso, las pruebas corren sin red: toda consulta es «no se pudo consultar».
  const a = await createClient(ctx, { withUser: true });
  const res = await alta({ cookie: a.userCookie! }, { domain: 'sin-dns-previa.es' });
  assert.equal(res.statusCode, 409, res.body);
  assert.equal((res.json() as { code: string }).code, 'domain_ownership_unchecked');
  assert.equal(existe('sin-dns-previa.es'), false);
});

test('el TXT y el MX que dejó un cliente al irse no le sirven a otro', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  const b = await createClient(ctx, { withUser: true });
  const dominio = 'heredado-previa.es';
  publicar(t, [[dominio, a.clientId], [dominio, null]], {
    mx: { [dominio]: [{ priority: 10, exchange: `mail.${dominio}` }] },
  });
  const deA = await alta({ cookie: a.userCookie! }, { domain: dominio });
  assert.equal(deA.statusCode, 200, deA.body);
  const id = (deA.json() as { domain: { id: string } }).domain.id;
  assert.equal(
    (await ctx.app.inject({ method: 'DELETE', url: `/api/domains/${id}`, headers: { cookie: a.userCookie! } })).statusCode,
    200,
  );

  // En su panel, por Skyway en su nombre y con la prueba que pide Skyway para él.
  assert.equal((await alta({ cookie: b.userCookie! }, { domain: dominio })).statusCode, 409);
  assert.equal(
    (await alta({ authorization: tokenAdmin }, { domain: dominio, clientId: b.clientId }, '?soloCliente=1')).statusCode,
    409,
  );
  assert.equal((await propiedadSinAlta(dominio, b.clientId)).verified, false);
  assert.equal(existe(dominio), false);
  assert.equal(await motorTiene(dominio), false);

  // Aunque la administración lo dé de alta para B, los restos de A no lo comprueban: no hay buzones.
  const deB = await alta({ cookie: ctx.adminCookie }, { domain: dominio, clientId: b.clientId });
  assert.equal(deB.statusCode, 200, deB.body);
  assert.equal(
    (deB.json() as { domain: { ownershipRecord: { content: string } } }).domain.ownershipRecord.content,
    registroPropiedad(dominio, b.clientId).content,
  );
  // A, en cambio, puede volver con el suyo.
  await ctx.app.inject({
    method: 'DELETE',
    url: `/api/domains/${(deB.json() as { domain: { id: string } }).domain.id}`,
    headers: { cookie: ctx.adminCookie },
  });
  assert.equal((await alta({ cookie: a.userCookie! }, { domain: dominio })).statusCode, 200);
});

test('un token del cliente y Skyway en su nombre pasan por la misma prueba; la administración, no', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  publicar(t, []);
  const suyo = await ctx.app.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: a.userCookie! }, payload: { name: 'propio' } });
  const bearer = { authorization: `Bearer ${(suyo.json() as { token: string }).token}` };
  assert.equal((await alta(bearer, { domain: 'token-previa.es' })).statusCode, 409);
  assert.equal((await alta({ authorization: tokenAdmin }, { domain: 'token-previa.es', clientId: a.clientId }, '?soloCliente=1')).statusCode, 409);
  const admin = await alta({ authorization: tokenAdmin }, { domain: 'token-previa.es', clientId: a.clientId });
  assert.equal(admin.statusCode, 200, admin.body);
  const domain = (admin.json() as { domain: { id: string } }).domain;
  assert.equal(getDomain(domain.id).ownershipVerifiedAt, null, 'queda pendiente, como siempre');
});

test('Skyway: el dominio conserva el TXT que ya enseñó, y con «propiedadPorCliente» es el del cliente', async (t) => {
  const { clientId } = await createClient(ctx);
  publicar(t, [['antes-previa.es', null], ['ahora-previa.es', clientId]]);
  const headers = { authorization: tokenAdmin };
  const pedir = (domain: string, extra = '') =>
    ctx.app.inject({ method: 'GET', url: `/api/integrations/propiedad?domain=${domain}${extra}`, headers });

  const antes = (await pedir('antes-previa.es')).json() as { verified: boolean };
  assert.equal(antes.verified, true);
  const creado = await alta(headers, { domain: 'antes-previa.es', clientId });
  assert.ok((creado.json() as { domain: { ownershipVerifiedAt: number } }).domain.ownershipVerifiedAt, creado.body);

  assert.equal(((await pedir('ahora-previa.es')).json() as { verified: boolean }).verified, false);
  const ahora = (await pedir('ahora-previa.es', `&clientId=${clientId}`)).json() as { verified: boolean };
  assert.equal(ahora.verified, true);
  const otro = await alta(headers, { domain: 'ahora-previa.es', clientId, propiedadPorCliente: true });
  assert.ok((otro.json() as { domain: { ownershipVerifiedAt: number } }).domain.ownershipVerifiedAt, otro.body);
  assert.equal((await pedir('x.es', '&clientId=cli_no_existe')).statusCode, 404);
});

test('un subdominio de un dominio propio ya comprobado no pide otra prueba; el de otro cliente, sí', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  const b = await createClient(ctx, { withUser: true });
  await createDomain(ctx, a.clientId, 'matriz-previa.es');
  await createDomain(ctx, a.clientId, 'pendiente-previa.es', { ownershipVerified: false });
  publicar(t, []);
  assert.equal((await alta({ cookie: b.userCookie! }, { domain: 'ventas.matriz-previa.es' })).statusCode, 409);
  assert.equal((await alta({ cookie: a.userCookie! }, { domain: 'otramatriz-previa.es' })).statusCode, 409);
  assert.equal((await alta({ cookie: a.userCookie! }, { domain: 'ventas.pendiente-previa.es' })).statusCode, 409);
  assert.equal((await alta({ cookie: a.userCookie! }, { domain: 'ventas.matriz-previa.es' })).statusCode, 200);
});

test('antes del alta se sabe qué TXT añadir, sin consultar el DNS ni crear nada', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  publicar(t, []);
  const { Resolver } = await import('node:dns/promises');
  const consultas = t.mock.method(Resolver.prototype, 'resolveTxt', async () => []);
  const res = await prueba({ cookie: a.userCookie! }, { domain: 'consulta-previa.es' });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), {
    domain: 'consulta-previa.es',
    domainUnicode: 'consulta-previa.es',
    necesaria: true,
    record: { ...registroPropiedad('consulta-previa.es', a.clientId) },
  });
  assert.equal(consultas.mock.callCount(), 0, 'un «no existe» quedaría en la memoria de los resolutores');
  assert.equal(existe('consulta-previa.es'), false);

  // Lo que impide el alta se dice antes de mandar a nadie a tocar su DNS.
  assert.equal(((await prueba({ cookie: a.userCookie! }, { domain: 'gmail.com' })).json() as { code: string }).code, 'domain_public_provider');
  assert.equal(((await prueba({ cookie: a.userCookie! }, { domain: 'www.consulta-previa.es' })).json() as { code: string }).code, 'domain_www');
  const admin = await prueba({ cookie: ctx.adminCookie }, { domain: 'consulta-previa.es', clientId: a.clientId });
  assert.equal((admin.json() as { necesaria: boolean }).necesaria, false);
  // Un cliente no pregunta en nombre de otro: siempre recibe el suyo.
  const b = await createClient(ctx, { withUser: true });
  const deB = (await prueba({ cookie: b.userCookie! }, { domain: 'consulta-previa.es', clientId: a.clientId })).json() as { record: { content: string } };
  assert.equal(deB.record.content, registroPropiedad('consulta-previa.es', b.clientId).content);
});

test('el TXT recién añadido se ve aunque los resolutores públicos recuerden que no existía', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  const dominio = 'recien-previa.es';
  const r = registroPropiedad(dominio, a.clientId);
  const { Resolver } = await import('node:dns/promises');
  const servidores = new WeakMap<object, string[]>();
  publicar(t, [], { ns: { [dominio]: ['ns1.proveedor.test'] }, a: { 'ns1.proveedor.test': ['203.0.113.53'] } });
  t.mock.method(Resolver.prototype, 'setServers', function (this: object, ips: string[]) {
    servidores.set(this, ips);
  });
  t.mock.method(Resolver.prototype, 'resolveTxt', async function (this: object, name: string) {
    if (servidores.get(this)?.includes('203.0.113.53') && name === r.name) return [[r.content]];
    throw Object.assign(new Error('NXDOMAIN'), { code: 'ENOTFOUND' });
  });
  const res = await alta({ cookie: a.userCookie! }, { domain: dominio });
  assert.equal(res.statusCode, 200, res.body);
});

test('nunca se pregunta a un servidor de nombres con una dirección interna', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  const dominio = 'interno-previa.es';
  const ips = ['127.0.0.1', '10.0.0.5', '172.18.0.2', '192.168.1.1', '169.254.169.254', '100.64.0.1'];
  publicar(t, [], { ns: { [dominio]: ['ns1.trampa.test'] }, a: { 'ns1.trampa.test': ips } });
  const { Resolver } = await import('node:dns/promises');
  const usados: string[] = [];
  t.mock.method(Resolver.prototype, 'setServers', (lista: string[]) => {
    usados.push(...lista);
  });
  assert.equal((await alta({ cookie: a.userCookie! }, { domain: dominio })).statusCode, 409);
  assert.deepEqual(usados.filter((ip) => ips.includes(ip)), []);
});

test('cambio de dominio: el nuevo pide la prueba en el plan y al crearlo, y con el TXT sigue', async (t) => {
  const a = await createClient(ctx, { withUser: true });
  const { domainId } = await createDomain(ctx, a.clientId, 'cambio-viejo-previa.es');
  await createMailbox(ctx, domainId, 'ana');
  const headers = { cookie: a.userCookie! };
  const payload = { fromDomainId: domainId, toDomain: 'cambio-nuevo-previa.es' };
  const plan = () => ctx.app.inject({ method: 'POST', url: '/api/domain-migrations/plan', headers, payload });
  const crear = () => ctx.app.inject({ method: 'POST', url: '/api/domain-migrations', headers, payload: { ...payload, autoDns: false } });
  const r = registroPropiedad('cambio-nuevo-previa.es', a.clientId);

  await t.test('sin el TXT', async (tt) => {
    publicar(tt, []);
    const p = (await plan()).json() as { bloqueos: { code: string }[]; propiedad: { content: string } | null };
    assert.deepEqual(p.bloqueos.map((b) => b.code), ['domain_ownership_required']);
    assert.deepEqual(p.propiedad, { type: 'TXT', name: r.name, content: r.content });
    const c = await crear();
    assert.equal(c.statusCode, 409, c.body);
    assert.equal((c.json() as { code: string }).code, 'domain_ownership_required');
    assert.equal(existe('cambio-nuevo-previa.es'), false);
    assert.equal(db.prepare('SELECT 1 FROM domain_migrations WHERE from_domain_id = ?').get(domainId), undefined);
    assert.equal(await motorTiene('cambio-nuevo-previa.es'), false);
  });
  await t.test('con el TXT', async (tt) => {
    publicar(tt, [['cambio-nuevo-previa.es', a.clientId]]);
    const p = (await plan()).json() as { bloqueos: unknown[]; propiedad: unknown };
    assert.deepEqual(p.bloqueos, []);
    assert.equal(p.propiedad, null);
    const c = await crear();
    assert.equal(c.statusCode, 201, c.body);
  });
  const gmail = await ctx.app.inject({
    method: 'POST',
    url: '/api/domain-migrations/plan',
    headers,
    payload: { fromDomainId: domainId, toDomain: 'gmail.com' },
  });
  assert.ok((gmail.json() as { bloqueos: { code: string }[] }).bloqueos.some((b) => b.code === 'domain_public_provider'));
});
