import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { db } from '../src/core/db';
import {
  ajustesLimiteEnvio015,
  busquedaEnvio016,
  condicionDelResto,
  condicionDeTope,
  DESCRIPCION_LIMITADOR_016,
  limitadoresEnvio016,
  normalizarLimites,
} from '../src/engine/limiteenvio';
import { anotarApiDelMotor, anotarSerieDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import { Stalwart015Engine } from '../src/engine/stalwart';
import { Stalwart016Engine } from '../src/engine/stalwart016';
import { listAlerts } from '../src/modules/alerts';
import {
  aplicarLimiteEnvio,
  esperarLimiteEnvio,
  estadoLimiteEnvio,
  limiteEnvioAlDia,
  limitesDeseados,
  topeDelPlan,
} from '../src/modules/limiteenvio';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import { describeSmtpError } from '../src/modules/transactional';
import { runWatchdogOnce } from '../src/modules/watchdog';
import { adminContext, createClient, createDomain, createMailbox, motorDemo, type TestContext } from './helpers';
import { fakeStalwart, type StalwartFalso } from './stalwart-falso';

/*
 * Límite de envío por buzón: un buzón que entra por SMTP con su contraseña o
 * con una de aplicación enviaba sin tope (la cuota era solo de la API). Cada
 * plan dice cuántos destinatarios al día admite cada buzón y el panel lo deja
 * en el motor. Con los dos Stalwart reales lo prueba
 * panel-motor-real.test.ts; aquí, lo que se escribe y cuándo.
 */

describe('lo que se pide al motor', () => {
  test('dominios en minúsculas y válidos, topes dentro de lo que admite Stalwart', () => {
    const limites = normalizarLimites({
      defaultDaily: 0,
      domains: { 'Ejemplo.ES.': 300, 'otro.test': 5_000_000, 'no válido': 10, 'sin-dominio.invalid': 9, 'b.test': 300 },
    });
    assert.equal(limites.porDefecto, 1, 'nunca 0: sería «sin límite» para el motor');
    assert.deepEqual([...limites.dominios], [['b.test', 300], ['ejemplo.es', 300], ['otro.test', 1_000_000]]);
    assert.deepEqual(limites.topes, [300, 1_000_000]);
  });

  test('la condición menciona el destinatario (cuenta destinatarios) y sale del usuario autenticado', () => {
    for (const condicion of [condicionDeTope(300), condicionDelResto()]) {
      assert.match(condicion, /!is_empty\(authenticated_as\)/, 'el correo entrante, sin autenticar, no cuenta');
      assert.match(condicion, /!is_empty\(rcpt\)/, 'con rcpt, el motor lo evalúa en cada RCPT TO');
      assert.match(condicion, /email_part\(authenticated_as, 'domain'\)/, 'el dominio no sale del remitente del sobre');
    }
    assert.match(condicionDeTope(300), /== '300'$/);
    assert.match(condicionDelResto(), /!key_exists\('mailway-envio'/);
  });

  test('0.15: una clave por dominio, la centinela y un limitador por tope distinto más el resto', () => {
    const ajustes = ajustesLimiteEnvio015({ defaultDaily: 1000, domains: { 'a.test': 300, 'b.test': 300, 'c.test': 50 } });
    assert.equal(ajustes['lookup.mailway-envio.a.test'], '300');
    assert.equal(ajustes['lookup.mailway-envio.c.test'], '50');
    assert.equal(ajustes['lookup.mailway-envio.sin-dominio.invalid'], '0', 'sin entradas, 0.15 no crea la búsqueda');
    assert.equal(ajustes['queue.limiter.inbound.mailway-envio-300.rate'], '300/1d');
    assert.equal(ajustes['queue.limiter.inbound.mailway-envio-300.key.0'], 'authenticated_as');
    assert.equal(ajustes['queue.limiter.inbound.mailway-envio-50.enable'], 'true');
    assert.equal(ajustes['queue.limiter.inbound.mailway-envio-resto.rate'], '1000/1d');
    const limitadores = Object.keys(ajustes).filter((k) => k.endsWith('.rate'));
    assert.equal(limitadores.length, 3, 'dos topes y el resto');
  });

  test('0.16: un limitador por tope distinto más el resto, y las entradas de la búsqueda', () => {
    const limitadores = limitadoresEnvio016({ defaultDaily: 1000, domains: { 'a.test': 300, 'b.test': 300 } });
    assert.deepEqual([...limitadores.keys()], [`${DESCRIPCION_LIMITADOR_016} (300 al día)`, `${DESCRIPCION_LIMITADOR_016} (resto)`]);
    const de300 = limitadores.get(`${DESCRIPCION_LIMITADOR_016} (300 al día)`)!;
    assert.deepEqual(de300.key, { authenticatedAs: true });
    assert.deepEqual(de300.rate, { count: 300, period: 86_400_000 });
    assert.deepEqual(
      [...busquedaEnvio016({ defaultDaily: 1000, domains: { 'a.test': 300 } })],
      [['sin-dominio.invalid', '0'], ['a.test', '300']],
    );
  });
});

describe('driver de 0.15', () => {
  let falso: StalwartFalso;
  let motor: Stalwart015Engine;

  before(async () => {
    falso = fakeStalwart('secreto');
    const url = await falso.listen();
    motor = new Stalwart015Engine({
      kind: 'stalwart',
      url,
      adminUser: 'admin',
      adminPassword: 'secreto',
      smtpHost: '127.0.0.1',
      smtpPort: 587,
      smtpSecure: false,
    });
  });
  after(() => falso.close());
  beforeEach(() => {
    falso.settings.clear();
    // Los limitadores de serie de Stalwart, que no son de Mailway.
    falso.settings.set('queue.limiter.inbound.ip.enable', 'true');
    falso.settings.set('queue.limiter.inbound.ip.rate', '5/1s');
    falso.received.length = 0;
    falso.reloadErrors = {};
  });
  const rutas = () => falso.received.map((r) => `${r.method} ${r.path}`);

  test('escribe la búsqueda y los limitadores, y recarga primero las búsquedas', async () => {
    const r = await motor.applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300, 'b.test': 50 } });
    assert.deepEqual(r, { changed: true, errors: [], warnings: [] });
    assert.equal(falso.settings.get('lookup.mailway-envio.a.test'), '300');
    assert.equal(falso.settings.get('queue.limiter.inbound.mailway-envio-50.rate'), '50/1d');
    assert.equal(falso.settings.get('queue.limiter.inbound.ip.rate'), '5/1s', 'los de serie no se tocan');
    assert.deepEqual(rutas(), ['GET /api/settings/keys', 'POST /api/settings', 'GET /api/reload/lookup', 'GET /api/reload']);
  });

  test('si ya está como se pide no escribe ni recarga; con reload, recarga igual', async () => {
    const pedido = { defaultDaily: 1000, domains: { 'a.test': 300 } };
    await motor.applySendLimits(pedido);
    falso.received.length = 0;
    assert.deepEqual(await motor.applySendLimits(pedido), { changed: false, errors: [], warnings: [] });
    assert.deepEqual(rutas(), ['GET /api/settings/keys']);

    falso.received.length = 0;
    assert.deepEqual(await motor.applySendLimits(pedido, { reload: true }), { changed: false, errors: [], warnings: [] });
    assert.deepEqual(rutas(), ['GET /api/settings/keys', 'GET /api/reload/lookup', 'GET /api/reload']);
  });

  test('un dominio que ya no está pierde su entrada y un tope sin uso, su limitador', async () => {
    await motor.applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300, 'b.test': 50 } });
    const r = await motor.applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300 } });
    assert.equal(r.changed, true);
    assert.equal(falso.settings.has('lookup.mailway-envio.b.test'), false);
    assert.equal(falso.settings.has('queue.limiter.inbound.mailway-envio-50.rate'), false);
    assert.equal(falso.settings.get('queue.limiter.inbound.mailway-envio-300.rate'), '300/1d');
    assert.equal(falso.settings.get('queue.limiter.inbound.ip.enable'), 'true');
  });

  test('los errores de la recarga vuelven: el motor no aplica lo nuevo', async () => {
    falso.reloadErrors = { 'queue.limiter.inbound.mailway-envio-resto.match': { type: 'parse', error: 'mal' } };
    const r = await motor.applySendLimits({ defaultDaily: 1000, domains: {} });
    assert.equal(r.changed, true);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0]!, /mailway-envio-resto/);
  });
});

describe('driver JMAP (0.16 y 1.x)', () => {
  /*
   * Servidor JMAP mínimo con los dos objetos del límite (formas comprobadas
   * con 0.16.27 y 1.3.1, que no cambian): `x:MemoryLookupKeyValue` admite el
   * filtro por `namespace` y `x:MtaInboundThrottle` trae de serie dos
   * limitadores de Stalwart. Con `avisosRecarga`, la recarga responde como
   * 1.x (con sus avisos).
   */
  const SESION = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'motor016', 'sesion.json'), 'utf8'));
  type Objeto = Record<string, unknown> & { id: string };
  const colecciones: Record<string, Map<string, Objeto>> = { MemoryLookupKeyValue: new Map(), MtaInboundThrottle: new Map() };
  let acciones: string[] = [];
  let conjuntos: { objeto: string; operaciones: number }[] = [];
  let rechazarLimitadores = false;
  /** Avisos de ReloadSettings, como los da 1.x (`{ texto: true }`); null, como 0.16. */
  let avisosRecarga: Record<string, boolean> | null = null;
  let contador = 0;
  let servidor: http.Server;
  let url = '';

  function ejecutar(metodo: string, a: Record<string, any>): Record<string, unknown> {
    const [tipo, accion] = metodo.replace(/^x:/, '').split('/') as [string, string];
    if (tipo === 'Action') {
      acciones.push(a.create.r['@type']);
      const avisos = a.create.r['@type'] === 'ReloadSettings' && avisosRecarga ? { warnings: avisosRecarga } : {};
      return { created: { r: { ...avisos, id: `a${++contador}` } } };
    }
    const coleccion = colecciones[tipo]!;
    if (accion === 'query') {
      const ids = [...coleccion.values()]
        .filter((o) => !a.filter || Object.entries(a.filter).every(([k, v]) => o[k] === v))
        .map((o) => o.id);
      return { ids: ids.slice(a.position ?? 0, (a.position ?? 0) + (a.limit ?? 500)) };
    }
    if (accion === 'get') {
      return { list: (a.ids as string[]).map((id) => coleccion.get(id)).filter(Boolean) };
    }
    const r: Record<string, Record<string, unknown>> = {};
    const creados = Object.entries<Record<string, unknown>>(a.create ?? {});
    const cambiados = Object.entries<Record<string, unknown>>(a.update ?? {});
    const borrados = (a.destroy ?? []) as string[];
    conjuntos.push({ objeto: tipo, operaciones: creados.length + cambiados.length + borrados.length });
    for (const [clave, datos] of creados) {
      if (tipo === 'MtaInboundThrottle' && rechazarLimitadores) {
        (r.notCreated ??= {})[clave] = { type: 'invalidProperties', description: 'expresión no válida', properties: ['match'] };
        continue;
      }
      const id = `o${++contador}`;
      coleccion.set(id, { ...datos, id });
      (r.created ??= {})[clave] = { id };
    }
    for (const [id, cambios] of cambiados) {
      Object.assign(coleccion.get(id)!, cambios);
      (r.updated ??= {})[id] = null as unknown as Record<string, unknown>;
    }
    for (const id of borrados) {
      coleccion.delete(id);
      ((r.destroyed ??= []) as unknown as string[]).push(id);
    }
    return r;
  }

  before(async () => {
    servidor = http.createServer((req, res) => {
      let crudo = '';
      req.on('data', (d) => (crudo += d));
      req.on('end', () => {
        const ruta = new URL(req.url ?? '/', 'http://motor').pathname;
        res.writeHead(200, { 'content-type': 'application/json' });
        if (ruta === '/jmap/session') return res.end(JSON.stringify(SESION));
        const peticion = JSON.parse(crudo) as { methodCalls: [string, Record<string, any>, string][] };
        const respuestas: [string, unknown, string][] = [];
        for (const [metodo, argumentos, id] of peticion.methodCalls) {
          const resueltos: Record<string, any> = {};
          for (const [k, v] of Object.entries(argumentos)) {
            if (!k.startsWith('#')) resueltos[k] = v;
            else resueltos[k.slice(1)] = (respuestas.find((r) => r[2] === v.resultOf)![1] as { ids: string[] }).ids;
          }
          respuestas.push([metodo, { accountId: 'd333333', ...ejecutar(metodo, resueltos) }, id]);
        }
        res.end(JSON.stringify({ methodResponses: respuestas, sessionState: 'falso' }));
      });
    });
    await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });
  after(() => {
    servidor.closeAllConnections();
    servidor.close();
  });
  beforeEach(() => {
    for (const c of Object.values(colecciones)) c.clear();
    colecciones.MtaInboundThrottle!.set('serie1', {
      id: 'serie1',
      description: 'Sender IP throttle',
      enable: true,
      key: { remoteIp: true },
      match: { match: {}, else: 'true' },
      rate: { count: 5, period: 1000 },
    });
    // Una búsqueda de otro: no es de Mailway.
    colecciones.MemoryLookupKeyValue!.set('ajena', { id: 'ajena', namespace: 'otra', key: 'a.test', value: 'x' });
    acciones = [];
    conjuntos = [];
    rechazarLimitadores = false;
    avisosRecarga = null;
  });

  const motor = () =>
    new Stalwart016Engine({
      kind: 'stalwart',
      url,
      adminUser: 'admin',
      adminPassword: 'clave',
      smtpHost: '127.0.0.1',
      smtpPort: 587,
      smtpSecure: false,
    });
  const entradas = () =>
    Object.fromEntries(
      [...colecciones.MemoryLookupKeyValue!.values()].filter((e) => e.namespace === 'mailway-envio').map((e) => [e.key, e.value]),
    );
  const descripciones = () => [...colecciones.MtaInboundThrottle!.values()].map((l) => l.description).sort();

  test('crea las entradas y los limitadores y recarga búsquedas y configuración', async () => {
    const r = await motor().applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300, 'b.test': 50 } });
    assert.deepEqual(r, { changed: true, errors: [], warnings: [] });
    assert.deepEqual(entradas(), { 'sin-dominio.invalid': '0', 'a.test': '300', 'b.test': '50' });
    assert.deepEqual(descripciones(), [
      'Mailway: envío por buzón (300 al día)',
      'Mailway: envío por buzón (50 al día)',
      'Mailway: envío por buzón (resto)',
      'Sender IP throttle',
    ]);
    assert.deepEqual(acciones, ['ReloadLookupStores', 'ReloadSettings']);
    assert.ok(colecciones.MemoryLookupKeyValue!.has('ajena'), 'la búsqueda de otro no se toca');
  });

  test('si ya está como se pide no escribe ni recarga; con reload, recarga igual', async () => {
    const pedido = { defaultDaily: 1000, domains: { 'a.test': 300 } };
    await motor().applySendLimits(pedido);
    acciones = [];
    conjuntos = [];
    assert.deepEqual(await motor().applySendLimits(pedido), { changed: false, errors: [], warnings: [] });
    assert.deepEqual(acciones, []);
    assert.deepEqual(conjuntos, []);
    await motor().applySendLimits(pedido, { reload: true });
    assert.deepEqual(acciones, ['ReloadLookupStores', 'ReloadSettings']);
  });

  test('cambia el tope de un dominio, retira lo que sobra y no toca lo de serie', async () => {
    await motor().applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300, 'b.test': 50 } });
    acciones = [];
    const r = await motor().applySendLimits({ defaultDaily: 2000, domains: { 'a.test': 700 } });
    assert.equal(r.changed, true);
    assert.deepEqual(entradas(), { 'sin-dominio.invalid': '0', 'a.test': '700' });
    assert.deepEqual(descripciones(), ['Mailway: envío por buzón (700 al día)', 'Mailway: envío por buzón (resto)', 'Sender IP throttle']);
    const resto = [...colecciones.MtaInboundThrottle!.values()].find((l) => l.description === 'Mailway: envío por buzón (resto)')!;
    assert.deepEqual(resto.rate, { count: 2000, period: 86_400_000 }, 'el resto se actualiza en su sitio');
    assert.deepEqual(acciones, ['ReloadLookupStores', 'ReloadSettings']);
  });

  test('muchos dominios se escriben por lotes', async () => {
    const domains = Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`d${i}.test`, 300]));
    const r = await motor().applySendLimits({ defaultDaily: 1000, domains });
    assert.equal(r.changed, true);
    assert.equal(Object.keys(entradas()).length, 451);
    const lotes = conjuntos.filter((c) => c.objeto === 'MemoryLookupKeyValue').map((c) => c.operaciones);
    assert.deepEqual(lotes, [200, 200, 51]);
  });

  test('con 1.x, los avisos de la recarga vuelven en warnings y no son errores', async () => {
    avisosRecarga = { 'DnsResolver: The configured DNS resolver cannot validate DNSSEC.': true };
    const r = await motor().applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300 } });
    assert.deepEqual(r, {
      changed: true,
      errors: [],
      warnings: ['DnsResolver: The configured DNS resolver cannot validate DNSSEC.'],
    });
    assert.deepEqual(acciones, ['ReloadLookupStores', 'ReloadSettings']);
    assert.deepEqual(entradas(), { 'sin-dominio.invalid': '0', 'a.test': '300' });
  });

  test('un rechazo del motor vuelve como error y lo demás se aplica', async () => {
    rechazarLimitadores = true;
    const r = await motor().applySendLimits({ defaultDaily: 1000, domains: { 'a.test': 300 } });
    assert.equal(r.errors.length, 2, 'los dos limitadores');
    assert.match(r.errors[0]!, /limitador del envío por buzón/);
    assert.deepEqual(entradas(), { 'sin-dominio.invalid': '0', 'a.test': '300' });
  });
});

describe('panel', () => {
  let ctx: TestContext;
  const asAdmin = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, payload: payload as object });

  const planBase = { maxDomains: 5, maxMailboxes: 10, maxAliases: 5, mailboxQuotaMb: 1024, apiDailyLimit: 100, apiPerMinuteLimit: 10 };
  let n = 0;
  async function nuevoPlan(extra: Record<string, unknown> = {}): Promise<{ id: string; smtpDailyLimit: number }> {
    const res = await asAdmin('POST', '/api/plans', { name: `Plan envío ${++n}`, ...planBase, ...extra });
    assert.equal(res.statusCode, 200, res.body);
    return (res.json() as { plan: { id: string; smtpDailyLimit: number } }).plan;
  }
  async function clienteCon(planId: string): Promise<string> {
    const { clientId } = await createClient(ctx);
    const res = await asAdmin('PATCH', `/api/clients/${clientId}`, { planId });
    assert.equal(res.statusCode, 200, res.body);
    return clientId;
  }
  const avisoAbierto = () => listAlerts({}).find((a) => a.type === 'engine_send_limit' && !a.resolvedAt) ?? null;

  before(async () => {
    ctx = await adminContext();
  });
  beforeEach(async () => {
    await esperarLimiteEnvio();
    desactivarMantenimiento();
    db.prepare("DELETE FROM settings WHERE key = 'motor_limite_envio' OR key LIKE 'watchdog_last_limite_envio%'").run();
    db.prepare("DELETE FROM alerts WHERE dedupe_key = 'engine_send_limit'").run();
  });

  test('un plan nace con 1000 envíos por buzón al día si no se indica, y el rango se valida', async () => {
    assert.equal((await nuevoPlan()).smtpDailyLimit, 1000);
    assert.equal((await nuevoPlan({ smtpDailyLimit: 250 })).smtpDailyLimit, 250);
    for (const smtpDailyLimit of [0, 1_000_001, 1.5]) {
      const res = await asAdmin('POST', '/api/plans', { name: `Plan malo ${smtpDailyLimit}`, ...planBase, smtpDailyLimit });
      assert.equal(res.statusCode, 400, `${smtpDailyLimit}: ${res.body}`);
    }
    const planes = (await asAdmin('GET', '/api/plans')).json() as { plans: { smtpDailyLimit: number }[] };
    assert.ok(planes.plans.every((p) => Number.isInteger(p.smtpDailyLimit) && p.smtpDailyLimit >= 1));
  });

  test('el tope del motor es el del plan más el cupo diario de la API', () => {
    assert.equal(topeDelPlan({ smtpDailyLimit: 1000, apiDailyLimit: 500 }), 1500);
    assert.equal(topeDelPlan({ smtpDailyLimit: 1000, apiDailyLimit: 0 }), 1000, 'API sin límite: acota el del plan');
    assert.equal(topeDelPlan({ smtpDailyLimit: 1_000_000, apiDailyLimit: 10_000_000 }), 1_000_000, 'el máximo de Stalwart');
  });

  test('dar de alta un dominio lleva su tope al motor sin que la ruta lo espere', async () => {
    const plan = await nuevoPlan({ smtpDailyLimit: 300, apiDailyLimit: 100 });
    const cliente = await clienteCon(plan.id);
    const { domain } = await createDomain(ctx, cliente);
    await esperarLimiteEnvio();
    assert.equal(motorDemo().limitesEnvio?.domains[domain], 400);
    assert.equal(motorDemo().limitesEnvio?.defaultDaily, 1000);
    assert.equal(limiteEnvioAlDia(), true);
    assert.equal(avisoAbierto(), null);
  });

  test('cambiar el plan, o el plan del cliente, cambia el tope; borrar el dominio lo retira', async () => {
    const plan = await nuevoPlan({ smtpDailyLimit: 300, apiDailyLimit: 100 });
    const cliente = await clienteCon(plan.id);
    const { domain, domainId } = await createDomain(ctx, cliente);
    await esperarLimiteEnvio();

    assert.equal((await asAdmin('PATCH', `/api/plans/${plan.id}`, { smtpDailyLimit: 800 })).statusCode, 200);
    await esperarLimiteEnvio();
    assert.equal(motorDemo().limitesEnvio?.domains[domain], 900);

    // El cupo de la API también entra en el tope del motor.
    assert.equal((await asAdmin('PATCH', `/api/plans/${plan.id}`, { apiDailyLimit: 0 })).statusCode, 200);
    await esperarLimiteEnvio();
    assert.equal(motorDemo().limitesEnvio?.domains[domain], 800);

    const otro = await nuevoPlan({ smtpDailyLimit: 50, apiDailyLimit: 10 });
    assert.equal((await asAdmin('PATCH', `/api/clients/${cliente}`, { planId: otro.id })).statusCode, 200);
    await esperarLimiteEnvio();
    assert.equal(motorDemo().limitesEnvio?.domains[domain], 60);

    assert.equal((await asAdmin('DELETE', `/api/domains/${domainId}`)).statusCode, 200);
    await esperarLimiteEnvio();
    assert.equal(domain in motorDemo().limitesEnvio!.domains, false);
  });

  test('un cambio del plan que no toca los envíos no habla con el motor', async () => {
    const plan = await nuevoPlan();
    await aplicarLimiteEnvio();
    const recargas = motorDemo().recargasLimiteEnvio;
    const llamadas: unknown[] = [];
    const aplicar = motorDemo().applySendLimits.bind(motorDemo());
    motorDemo().applySendLimits = async (input, opts) => {
      llamadas.push(input);
      return aplicar(input, opts);
    };
    try {
      assert.equal((await asAdmin('PATCH', `/api/plans/${plan.id}`, { maxAliases: 7 })).statusCode, 200);
      await esperarLimiteEnvio();
      assert.equal(llamadas.length, 0);
      assert.equal(motorDemo().recargasLimiteEnvio, recargas);
    } finally {
      motorDemo().applySendLimits = aplicar;
    }
  });

  test('cuenta el dominio con el que aún entra un buzón durante un cambio de dominio', async () => {
    const plan = await nuevoPlan({ smtpDailyLimit: 300, apiDailyLimit: 0 });
    const cliente = await clienteCon(plan.id);
    const { domainId } = await createDomain(ctx, cliente);
    const { mailboxId } = await createMailbox(ctx, domainId);
    db.prepare('UPDATE mailboxes SET usuario_motor = ? WHERE id = ?').run('ana@dominio-anterior.test', mailboxId);
    try {
      assert.equal(limitesDeseados().domains['dominio-anterior.test'], 300);
    } finally {
      db.prepare('UPDATE mailboxes SET usuario_motor = NULL WHERE id = ?').run(mailboxId);
    }
  });

  test('durante el mantenimiento del motor no escribe; al terminar lo aplica el vigilante', async () => {
    const plan = await nuevoPlan({ smtpDailyLimit: 300, apiDailyLimit: 0 });
    const cliente = await clienteCon(plan.id);
    await aplicarLimiteEnvio();
    activarMantenimiento(30);
    let dominio: string;
    try {
      // El alta de un dominio se rechaza en mantenimiento: se guarda a mano.
      dominio = `mantenimiento${Date.now()}.test`;
      db.prepare('INSERT INTO domains (id, client_id, domain, dkim_selector, created_at) VALUES (?, ?, ?, ?, ?)').run(
        `dom_mant_${Date.now()}`,
        cliente,
        dominio,
        'mail',
        Date.now(),
      );
      assert.equal(await aplicarLimiteEnvio(), null);
      assert.equal(limiteEnvioAlDia(), false);
      assert.equal(dominio in motorDemo().limitesEnvio!.domains, false);
    } finally {
      desactivarMantenimiento();
    }
    await runWatchdogOnce();
    assert.equal(motorDemo().limitesEnvio?.domains[dominio], 300);
    assert.equal(limiteEnvioAlDia(), true);
  });

  test('si el motor falla a medias, el siguiente intento recarga aunque ya esté guardado', async () => {
    await aplicarLimiteEnvio();
    motorDemo().fallarProxima('applySendLimits');
    await assert.rejects(aplicarLimiteEnvio());
    assert.equal(estadoLimiteEnvio()?.recargaPendiente, true);
    assert.equal(limiteEnvioAlDia(), false);

    const opciones: ({ reload?: boolean } | undefined)[] = [];
    const aplicar = motorDemo().applySendLimits.bind(motorDemo());
    motorDemo().applySendLimits = async (input, opts) => {
      opciones.push(opts);
      return aplicar(input, opts);
    };
    try {
      await aplicarLimiteEnvio();
      await aplicarLimiteEnvio();
    } finally {
      motorDemo().applySendLimits = aplicar;
    }
    assert.deepEqual(opciones, [{ reload: true }, { reload: false }]);
    assert.equal(limiteEnvioAlDia(), true);
  });

  test('tras pasar el motor de 0.16 a 1.x (la misma API), el vigilante lo vuelve a comprobar en el motor', async () => {
    anotarApiDelMotor('jmap016');
    anotarSerieDelMotor('0.16');
    try {
      await aplicarLimiteEnvio();
      assert.equal(limiteEnvioAlDia(), true);
      // La migración (stalwart-migrate) no tiene por qué haberlo copiado.
      anotarSerieDelMotor('1');
      assert.equal(limiteEnvioAlDia(), false, 'otra serie: se comprueba de nuevo');
      await aplicarLimiteEnvio();
      assert.equal(limiteEnvioAlDia(), true);
    } finally {
      olvidarApiDelMotorParaPruebas();
    }
  });

  test('si el motor no acepta el límite, avisa; cuando lo acepta, el aviso se cierra', async () => {
    const aplicar = motorDemo().applySendLimits.bind(motorDemo());
    motorDemo().applySendLimits = async () => ({ changed: true, errors: ['expresión no válida'], warnings: [] });
    try {
      await aplicarLimiteEnvio();
    } finally {
      motorDemo().applySendLimits = aplicar;
    }
    const aviso = avisoAbierto();
    assert.ok(aviso, 'hay aviso');
    assert.match(aviso!.message, /expresión no válida/);
    assert.equal(limiteEnvioAlDia(), false, 'se reintenta en la siguiente vuelta del vigilante');

    await aplicarLimiteEnvio();
    assert.equal(avisoAbierto(), null);
    assert.equal(limiteEnvioAlDia(), true);
  });

  test('el estado y «aplicar ya» son de la administración', async () => {
    const plan = await nuevoPlan({ smtpDailyLimit: 300, apiDailyLimit: 0 });
    const cliente = await clienteCon(plan.id);
    await createDomain(ctx, cliente);
    await esperarLimiteEnvio();

    const estado = await asAdmin('GET', '/api/engine/send-limits');
    assert.equal(estado.statusCode, 200, estado.body);
    const cuerpo = estado.json() as { upToDate: boolean; defaultDaily: number; domains: number; limits: number[]; errors: string[] };
    assert.equal(cuerpo.upToDate, true);
    assert.equal(cuerpo.defaultDaily, 1000);
    assert.ok(cuerpo.domains >= 1);
    assert.ok(cuerpo.limits.includes(300));
    assert.deepEqual(cuerpo.errors, []);

    const aplicado = await asAdmin('POST', '/api/engine/send-limits');
    assert.equal(aplicado.statusCode, 200, aplicado.body);
    assert.deepEqual(aplicado.json(), { applied: true, changed: false, errors: [], warnings: [] });

    const usuario = await createClient(ctx, { withUser: true });
    for (const method of ['GET', 'POST'] as const) {
      const res = await ctx.app.inject({ method, url: '/api/engine/send-limits', headers: { cookie: usuario.userCookie! } });
      assert.equal(res.statusCode, 403, `${method}: ${res.body}`);
    }
    assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/engine/send-limits' })).statusCode, 401);
  });
});

test('la API explica el rechazo del motor por un límite: el de una misma dirección o el del buzón remitente', () => {
  const texto = describeSmtpError(new Error("Can't send mail - all recipients were rejected: 452 4.4.5 Rate limit exceeded, try again later."), 'mail.test');
  assert.match(texto, /25 correos por hora desde un mismo dominio a una misma dirección/);
  assert.match(texto, /destinatarios al día del buzón remitente/);
  assert.match(texto, /medianoche UTC/);
  assert.match(texto, /452 4\.4\.5/);
});
