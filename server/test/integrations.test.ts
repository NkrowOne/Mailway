import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { getEngine } from '../src/engine';
import { createAppPassword } from '../src/modules/apppasswords';
import { resetUsageRefreshState } from '../src/modules/mailboxes';
import {
  adminContext,
  createClient,
  createDomain,
  createMailbox,
  type TestContext,
} from './helpers';

/**
 * API de integraciones (Skyway, scripts): información de la instancia,
 * alta idempotente por referencia externa, vínculos y resumen por cliente.
 */

let ctx: TestContext;
let adminToken: string;

interface ClientView {
  id: string;
  name: string;
  slug: string;
  planId: string;
  externalRef: string | null;
  buzonesContratados: number | null;
  plan: { id: string; maxMailboxes: number };
  usage: { domains: number };
}

async function tokenDe(cookie: string, name: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/tokens',
    headers: { cookie },
    payload: { name },
  });
  assert.equal(res.statusCode, 200, res.body);
  return (res.json() as { token: string }).token;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function ensure(
  payload: Record<string, unknown>,
  headers: Record<string, string> = bearer(adminToken),
) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/integrations/clients/ensure',
    headers,
    payload,
  });
}

before(async () => {
  ctx = await adminContext();
  adminToken = await tokenDe(ctx.adminCookie, 'Skyway');
});

test('info: datos de la instancia; el token de Traefik solo para administradores', async () => {
  const res = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/info',
    headers: { ...bearer(adminToken), host: 'panel.ejemplo.test' },
  });
  assert.equal(res.statusCode, 200, res.body);
  const info = res.json() as Record<string, any>;
  assert.equal(info.version, config.version);
  assert.equal(info.user.role, 'admin');
  assert.equal(info.imap.port, 993);
  assert.equal(info.smtp.port, 465);
  assert.equal(info.submission.port, 587);
  assert.equal(info.submission.security, 'STARTTLS');
  assert.equal(info.panelUrl, 'http://panel.ejemplo.test');
  assert.equal(typeof info.features.cloudflare, 'boolean');
  assert.equal(typeof info.features.autoconfig, 'boolean');
  assert.equal(info.features.portal, true);
  // Skyway solo pide el DNS automático del correo a un Mailway que lo declara.
  assert.equal(info.features.cloudflareSoloCrear, true);
  // Y solo ofrece «Enviar configuración inicial» si admite los enlaces de bienvenida.
  assert.equal(info.features.invites, true);
  // La API del motor y el aviso de contraseñas de aplicación invalidadas al
  // cambiarla: con ellos Skyway vuelve a conectar sus servicios SMTP.
  assert.deepEqual(info.engine, { api: 'demo', serie: 'demo' });
  assert.equal(info.features.appPasswordInvalidation, true);
  // Admite la cuenta Nubimio; sin conectarla, no se le exige a nadie y Skyway
  // sigue ofreciendo el enlace de bienvenida.
  assert.equal(info.features.cuentaNubimio, true);
  assert.equal(info.features.cuentaNubimioObligatoria, false);
  // Imágenes en línea en /v1/send (`contentId` en los adjuntos).
  assert.equal(info.features.inlineImages, true);
  // La prueba de propiedad se puede pedir antes de dar de alta el dominio.
  assert.equal(info.features.propiedadPrevia, true);
  // El traslado del correo anterior solo se declara con su contenedor.
  assert.equal(info.features.traslado, false);
  // Los buzones de un cliente suspendido pueden rechazar el correo que llega.
  assert.equal(info.features.receptionClosed, true);
  assert.equal(info.features.suspensionPending, true);
  assert.equal(info.features.buzonesContratadosEnAlta, true);
  assert.equal(info.traefik.configPath, '/api/traefik/config');
  assert.ok(info.traefik.token.length > 10);

  const cliente = await createClient(ctx, { withUser: true });
  const clienteToken = await tokenDe(cliente.userCookie!, 'Script del cliente');
  const deCliente = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/info',
    headers: bearer(clienteToken),
  });
  assert.equal(deCliente.statusCode, 200);
  const infoCliente = deCliente.json() as Record<string, any>;
  assert.equal(infoCliente.user.role, 'client');
  assert.equal(infoCliente.traefik, null);

  const anonimo = await ctx.app.inject({ method: 'GET', url: '/api/integrations/info' });
  assert.equal(anonimo.statusCode, 401);
});

test('ensure es idempotente por externalRef y usa el primer plan por defecto', async () => {
  const primera = await ensure({
    externalRef: 'skyway:project:abc123',
    name: 'Proyecto Ábaco',
    contactEmail: 'equipo@abaco.test',
  });
  assert.equal(primera.statusCode, 200, primera.body);
  const a = primera.json() as { client: ClientView; created: boolean };
  assert.equal(a.created, true);
  assert.equal(a.client.externalRef, 'skyway:project:abc123');
  assert.equal(a.client.slug, 'proyecto-abaco');
  const primerPlan = db
    .prepare('SELECT id FROM plans ORDER BY created_at ASC, rowid ASC LIMIT 1')
    .get() as { id: string };
  assert.equal(a.client.planId, primerPlan.id);
  assert.equal(a.client.plan.id, primerPlan.id);
  assert.equal(a.client.buzonesContratados, null, 'las integraciones anteriores conservan el límite del plan');

  const segunda = await ensure({ externalRef: 'skyway:project:abc123', name: 'Otro nombre' });
  const b = segunda.json() as { client: ClientView; created: boolean };
  assert.equal(b.created, false);
  assert.equal(b.client.id, a.client.id);
  assert.equal(b.client.name, 'Proyecto Ábaco', 'un cliente existente no se modifica');

  const n = db
    .prepare(`SELECT COUNT(*) AS c FROM clients WHERE external_ref = 'skyway:project:abc123'`)
    .get() as { c: number };
  assert.equal(n.c, 1);
  const altas = db
    .prepare(`SELECT client_id, detail FROM audit_log WHERE action = 'client.created' AND detail LIKE ?`)
    .all('%skyway:project:abc123%') as { client_id: string; detail: string }[];
  assert.equal(altas.length, 1, 'solo se audita la creación real');
  assert.equal(altas[0]!.client_id, a.client.id);
  assert.equal(JSON.parse(altas[0]!.detail).via, 'token:Skyway');

  // Mismo nombre, otra referencia: otro cliente con slug propio.
  const tercera = await ensure({ externalRef: 'skyway:project:def456', name: 'Proyecto Ábaco' });
  const c = tercera.json() as { client: ClientView; created: boolean };
  assert.equal(c.created, true);
  assert.equal(c.client.slug, 'proyecto-abaco-2');

  // Plan explícito.
  const conPlan = await ensure({
    externalRef: 'skyway:project:plan',
    name: 'Con plan',
    planId: 'plan_agencia',
  });
  assert.equal((conPlan.json() as { client: ClientView }).client.planId, 'plan_agencia');
});

test('ensure aplica la capacidad inicial, también cero, y mantiene el máximo del plan', async () => {
  for (const [sufijo, contratados, limite] of [
    ['cero', 0, 0],
    ['dos', 2, 2],
    ['plan', 100000, 5],
    ['null', null, 5],
  ] as const) {
    const res = await ensure({
      externalRef: `skyway:workspace:capacidad-${sufijo}`,
      name: 'Cliente con capacidad',
      planId: 'plan_basico',
      buzonesContratados: contratados,
    });
    assert.equal(res.statusCode, 200, res.body);
    const { client, created } = res.json() as { client: ClientView; created: boolean };
    assert.equal(created, true);
    assert.equal(client.buzonesContratados, contratados);
    assert.equal(client.plan.maxMailboxes, limite);
    assert.deepEqual(
      db.prepare('SELECT buzones_contratados FROM clients WHERE id = ?').get(client.id),
      { buzones_contratados: contratados },
    );
    if (contratados === 0 || contratados === 2) {
      const { domainId } = await createDomain(ctx, client.id);
      for (let i = 0; i < contratados; i++) await createMailbox(ctx, domainId, `buzon-${i}`);
      const exceso = await ctx.app.inject({
        method: 'POST',
        url: '/api/mailboxes',
        headers: bearer(adminToken),
        payload: { domainId, localPart: 'exceso' },
      });
      assert.equal(exceso.statusCode, 400, exceso.body);
      assert.equal(exceso.json().code, 'plan_limit_reached');
    }
  }
});

test('ensure concurrente con capacidad inicial crea una sola vez; repetir no cambia la contratación', async () => {
  const entrada = {
    externalRef: 'skyway:workspace:capacidad-concurrente',
    name: 'Cliente concurrente',
    planId: 'plan_basico',
    buzonesContratados: 3,
  };
  const respuestas = await Promise.all(Array.from({ length: 10 }, () => ensure(entrada)));
  const resultados = respuestas.map((res) => {
    assert.equal(res.statusCode, 200, res.body);
    return res.json() as { client: ClientView; created: boolean };
  });
  assert.equal(resultados.filter((r) => r.created).length, 1);
  assert.equal(new Set(resultados.map((r) => r.client.id)).size, 1);
  assert.ok(resultados.every((r) => r.client.buzonesContratados === 3 && r.client.plan.maxMailboxes === 3));

  const id = resultados[0]!.client.id;
  const cambio = await ctx.app.inject({
    method: 'PATCH',
    url: `/api/clients/${id}`,
    headers: bearer(adminToken),
    payload: { buzonesContratados: 1 },
  });
  assert.equal(cambio.statusCode, 200, cambio.body);
  const repetida = await ensure(entrada);
  assert.equal(repetida.statusCode, 200, repetida.body);
  const actual = repetida.json() as { client: ClientView; created: boolean };
  assert.equal(actual.created, false);
  assert.equal(actual.client.id, id);
  assert.equal(actual.client.buzonesContratados, 1, 'repetir el alta no deshace un cambio posterior');
  assert.equal(actual.client.plan.maxMailboxes, 1);
});

test('ensure valida la entrada y exige administrador', async () => {
  for (const externalRef of ['', 'ab', '-empieza-mal', 'con espacio', 'x'.repeat(201), 'ñandú:1']) {
    const res = await ensure({ externalRef, name: 'Cliente' });
    assert.equal(res.statusCode, 400, externalRef);
  }
  for (const contratados of [-1, 0.5, 100001, '2', true]) {
    const res = await ensure({
      externalRef: 'skyway:workspace:capacidad-invalida',
      name: 'Cliente de prueba',
      buzonesContratados: contratados,
    });
    assert.equal(res.statusCode, 400, res.body);
  }
  assert.equal(db.prepare('SELECT id FROM clients WHERE external_ref = ?').get('skyway:workspace:capacidad-invalida'), undefined);
  const sinNombre = await ensure({ externalRef: 'skyway:project:sin-nombre' });
  assert.equal(sinNombre.statusCode, 400);
  const planInexistente = await ensure({
    externalRef: 'skyway:project:plan-malo',
    name: 'Cliente',
    planId: 'plan_que_no_existe',
  });
  assert.equal(planInexistente.statusCode, 400);
  assert.equal((planInexistente.json() as { code: string }).code, 'plan_not_found');

  const cliente = await createClient(ctx, { withUser: true });
  const clienteToken = await tokenDe(cliente.userCookie!, 'Cliente');
  const prohibido = await ensure({ externalRef: 'skyway:project:x1', name: 'Intruso' }, bearer(clienteToken));
  assert.equal(prohibido.statusCode, 403);
});

test('vincular, conflicto 409, buscar por referencia y desvincular', async () => {
  const manual = await createClient(ctx, { name: 'Cliente manual' });
  const otro = await ensure({ externalRef: 'skyway:project:ocupada', name: 'Ya vinculado' });
  const otroId = (otro.json() as { client: ClientView }).client.id;

  const conflicto = await ctx.app.inject({
    method: 'PUT',
    url: `/api/integrations/clients/${manual.clientId}/link`,
    headers: bearer(adminToken),
    payload: { externalRef: 'skyway:project:ocupada' },
  });
  assert.equal(conflicto.statusCode, 409);
  assert.equal((conflicto.json() as { code: string }).code, 'external_ref_in_use');

  const vincular = await ctx.app.inject({
    method: 'PUT',
    url: `/api/integrations/clients/${manual.clientId}/link`,
    headers: bearer(adminToken),
    payload: { externalRef: 'skyway:project:manual' },
  });
  assert.equal(vincular.statusCode, 200, vincular.body);
  assert.equal((vincular.json() as { client: ClientView }).client.externalRef, 'skyway:project:manual');

  // Repetir el mismo vínculo es inocuo y no duplica la auditoría.
  const repetir = await ctx.app.inject({
    method: 'PUT',
    url: `/api/integrations/clients/${manual.clientId}/link`,
    headers: bearer(adminToken),
    payload: { externalRef: 'skyway:project:manual' },
  });
  assert.equal(repetir.statusCode, 200);
  const vinculos = db
    .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = 'client.external_linked' AND client_id = ?`)
    .get(manual.clientId) as { c: number };
  assert.equal(vinculos.c, 1);

  const buscar = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/clients/by-ref?externalRef=skyway:project:manual',
    headers: bearer(adminToken),
  });
  assert.equal(buscar.statusCode, 200);
  assert.equal((buscar.json() as { client: ClientView }).client.id, manual.clientId);

  // ensure con la referencia vinculada devuelve el cliente manual.
  const adoptado = await ensure({ externalRef: 'skyway:project:manual', name: 'Da igual' });
  assert.equal((adoptado.json() as { client: ClientView; created: boolean }).created, false);
  assert.equal((adoptado.json() as { client: ClientView }).client.id, manual.clientId);

  const desvincular = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/integrations/clients/${manual.clientId}/link`,
    headers: bearer(adminToken),
  });
  assert.equal(desvincular.statusCode, 200);
  assert.equal((desvincular.json() as { client: ClientView }).client.externalRef, null);
  const desvinculos = db
    .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = 'client.external_unlinked' AND client_id = ?`)
    .get(manual.clientId) as { c: number };
  assert.equal(desvinculos.c, 1);

  const yaNo = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/clients/by-ref?externalRef=skyway:project:manual',
    headers: bearer(adminToken),
  });
  assert.equal(yaNo.statusCode, 404);
  assert.equal((yaNo.json() as { code: string }).code, 'client_not_found');

  const inexistente = await ctx.app.inject({
    method: 'PUT',
    url: '/api/integrations/clients/cli_no_existe/link',
    headers: bearer(adminToken),
    payload: { externalRef: 'skyway:project:nada' },
  });
  assert.equal(inexistente.statusCode, 404);

  const sinRef = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/clients/by-ref',
    headers: bearer(adminToken),
  });
  assert.equal(sinRef.statusCode, 400);
  assert.ok(otroId);
});

test('resumen: un token de cliente lee el suyo y no el de otro cliente', async () => {
  const propio = await createClient(ctx, { withUser: true });
  const ajeno = await createClient(ctx);
  const { domainId } = await createDomain(ctx, propio.clientId);
  const buzon = await createMailbox(ctx, domainId, 'ventas');
  db.prepare('UPDATE mailboxes SET used_bytes = ? WHERE id = ?').run(123456, buzon.mailboxId);
  const app = await createAppPassword(buzon.mailboxId, 'Móvil', null);
  const clave = await ctx.app.inject({
    method: 'POST',
    url: '/api/apikeys',
    headers: { cookie: ctx.adminCookie },
    payload: { clientId: propio.clientId, name: 'OTP', senderMailboxId: buzon.mailboxId },
  });
  assert.equal(clave.statusCode, 200, clave.body);

  const clienteToken = await tokenDe(propio.userCookie!, 'Resumen');
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/integrations/clients/${propio.clientId}/summary`,
    headers: bearer(clienteToken),
  });
  assert.equal(res.statusCode, 200, res.body);
  const resumen = res.json() as Record<string, any>;
  assert.equal(resumen.client.id, propio.clientId);
  assert.equal(resumen.client.externalRef, null);
  assert.equal(resumen.domains.length, 1);
  assert.equal(resumen.mailboxes.length, 1);
  assert.equal(resumen.mailboxes[0].email, buzon.email);
  assert.equal(resumen.mailboxes[0].usedBytes, 123456);
  assert.equal(resumen.apiKeys.length, 1);
  assert.equal(resumen.apiKeys[0].senderEmail, buzon.email);
  assert.equal(resumen.apiKeys[0].usedToday, 0);
  assert.equal(resumen.appPasswords.length, 1);
  assert.equal(resumen.appPasswords[0].id, app.appPassword.id);
  assert.equal(resumen.appPasswords[0].invalidatedAt, null);
  assert.equal(resumen.connection.imap.port, 993);
  assert.equal(resumen.connection.submission.port, 587);
  assert.equal(resumen.usage.mailboxes, 1);
  assert.ok(!res.body.includes(app.password), 'la contraseña de aplicación no vuelve a salir');
  assert.ok(!res.body.includes('stored_secret') && !res.body.includes('$app$'));
  assert.ok(!res.body.includes('verifier') && !res.body.includes('$6$'), 'ni el verificador');

  const otro = await ctx.app.inject({
    method: 'GET',
    url: `/api/integrations/clients/${ajeno.clientId}/summary`,
    headers: bearer(clienteToken),
  });
  assert.equal(otro.statusCode, 403);

  // Un id inexistente también da 403 a un cliente: no puede sondear ids.
  const sondeo = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/clients/cli_no_existe/summary',
    headers: bearer(clienteToken),
  });
  assert.equal(sondeo.statusCode, 403);

  const admin = await ctx.app.inject({
    method: 'GET',
    url: `/api/integrations/clients/${ajeno.clientId}/summary`,
    headers: bearer(adminToken),
  });
  assert.equal(admin.statusCode, 200);
  const noExiste = await ctx.app.inject({
    method: 'GET',
    url: '/api/integrations/clients/cli_no_existe/summary',
    headers: bearer(adminToken),
  });
  assert.equal(noExiste.statusCode, 404);
});

test('resumen: la ocupación de los buzones se refresca del motor como en el listado', async () => {
  const cliente = await createClient(ctx);
  const { domainId } = await createDomain(ctx, cliente.clientId);
  const buzon = await createMailbox(ctx, domainId, 'ocupado');
  // Lectura caducada: el resumen debe pedir la ocupación al motor.
  db.prepare('UPDATE mailboxes SET used_bytes = 0, usage_checked_at = 1 WHERE id = ?').run(buzon.mailboxId);
  const engine = getEngine();
  const original = engine.getMailboxUsage.bind(engine);
  engine.getMailboxUsage = async () => new Map([[buzon.email.toLowerCase(), 777_000]]);
  resetUsageRefreshState();
  try {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/integrations/clients/${cliente.clientId}/summary`,
      headers: bearer(adminToken),
    });
    assert.equal(res.statusCode, 200, res.body);
    const resumen = res.json() as { mailboxes: { email: string; usedBytes: number | null }[] };
    assert.equal(resumen.mailboxes.find((m) => m.email === buzon.email)?.usedBytes, 777_000);
  } finally {
    engine.getMailboxUsage = original;
  }
});

test('features.cloudflare de un cliente solo cuenta sus propias cuentas', async () => {
  const cliente = await createClient(ctx, { withUser: true });
  const clienteToken = await tokenDe(cliente.userCookie!, 'Cloudflare');
  const insertar = db.prepare(
    `INSERT INTO cloudflare_accounts (id, client_id, label, token_enc, token_hint, created_at)
     VALUES (?, ?, ?, 'cifrado', '', ?)`,
  );
  // Una cuenta de la instancia no le sirve a un cliente (se la niega el DNS en un clic).
  insertar.run(`cfa_instancia_${Date.now()}`, null, 'Instancia', Date.now());
  const info = async (headers: Record<string, string>) => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/integrations/info', headers });
    assert.equal(res.statusCode, 200, res.body);
    return (res.json() as { features: { cloudflare: boolean } }).features.cloudflare;
  };
  assert.equal(await info(bearer(clienteToken)), false);
  assert.equal(await info(bearer(adminToken)), true, 'el administrador sí puede usarla');

  insertar.run(`cfa_cliente_${Date.now()}`, cliente.clientId, 'Propia', Date.now());
  assert.equal(await info(bearer(clienteToken)), true);
});

test('las rutas de clientes de integración son solo para administradores', async () => {
  const cliente = await createClient(ctx, { withUser: true });
  const clienteToken = await tokenDe(cliente.userCookie!, 'Limitado');
  const rutas: { method: 'GET' | 'PUT' | 'DELETE'; url: string; payload?: unknown }[] = [
    { method: 'GET', url: '/api/integrations/clients/by-ref?externalRef=skyway:project:abc123' },
    {
      method: 'PUT',
      url: `/api/integrations/clients/${cliente.clientId}/link`,
      payload: { externalRef: 'skyway:project:mio' },
    },
    { method: 'DELETE', url: `/api/integrations/clients/${cliente.clientId}/link` },
  ];
  for (const ruta of rutas) {
    const res = await ctx.app.inject({ ...ruta, headers: bearer(clienteToken) });
    assert.equal(res.statusCode, 403, `${ruta.method} ${ruta.url}`);
  }
});

test('desvincular con externalRef esperada solo borra la referencia si sigue siendo esa', async () => {
  const creado = await ensure({ externalRef: 'skyway:project:condicional', name: 'Condicional' });
  assert.equal(creado.statusCode, 200, creado.body);
  const id = (creado.json() as { client: ClientView }).client.id;

  const distinta = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/integrations/clients/${id}/link?externalRef=${encodeURIComponent('skyway:project:otro')}`,
    headers: bearer(adminToken),
  });
  assert.equal(distinta.statusCode, 409, distinta.body);
  assert.equal((distinta.json() as { code: string }).code, 'external_ref_mismatch');

  const igual = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/integrations/clients/${id}/link?externalRef=${encodeURIComponent('skyway:project:condicional')}`,
    headers: bearer(adminToken),
  });
  assert.equal(igual.statusCode, 200, igual.body);
  assert.equal((igual.json() as { client: ClientView }).client.externalRef, null);
});

test('propiedad: da el TXT de un dominio sin darlo de alta y rechaza los servicios de correo públicos', async () => {
  const pedir = (domain: string, token = adminToken) =>
    ctx.app.inject({ method: 'GET', url: `/api/integrations/propiedad?domain=${encodeURIComponent(domain)}`, headers: bearer(token) });
  const res = await pedir('Clinica-Previa.example.com');
  assert.equal(res.statusCode, 200, res.body);
  const { domain, record, verified } = res.json();
  assert.equal(domain, 'clinica-previa.example.com');
  // El modo sin red no contesta: no es un «no».
  assert.equal(verified, null);
  const lista = await ctx.app.inject({ method: 'GET', url: '/api/domains', headers: bearer(adminToken) });
  assert.ok(!lista.json().domains.some((d: { domain: string }) => d.domain === domain));

  // Es el mismo registro que tendrá al darlo de alta: el cliente lo añade una sola vez.
  const cliente = await ctx.app.inject({ method: 'POST', url: '/api/integrations/clients/ensure', headers: bearer(adminToken), payload: { externalRef: 'skyway:previa', name: 'Clínica' } });
  const alta = await ctx.app.inject({ method: 'POST', url: '/api/domains', headers: bearer(adminToken), payload: { domain, clientId: cliente.json().client.id } });
  assert.equal(alta.statusCode, 200, alta.body);
  assert.deepEqual(alta.json().domain.ownershipRecord, record);

  for (const publico of ['gmail.com', 'HOTMAIL.es', 'correo.outlook.com']) {
    const r = await pedir(publico);
    assert.equal(r.statusCode, 400, publico);
    assert.equal(r.json().code, 'domain_public_provider');
    // Tampoco se puede dar de alta directamente, ni siquiera la administración.
    const a = await ctx.app.inject({ method: 'POST', url: '/api/domains', headers: bearer(adminToken), payload: { domain: publico, clientId: cliente.json().client.id } });
    assert.equal(a.json().code, 'domain_public_provider', a.body);
  }
  const sinToken = await ctx.app.inject({ method: 'GET', url: '/api/integrations/propiedad?domain=ejemplo.es' });
  assert.equal(sinToken.statusCode, 401);
});
