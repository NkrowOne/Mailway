import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  ajustesAntispam015,
  ajustesRemitente015,
  clavesDesactivadas015,
  diasDeDuracion015,
  DOMINIOS_DE_LAS_MARCAS,
  esClaveAntispam015,
  esClaveRemitente015,
  expresion016,
  ESTAFAS,
  GANCHO_COMERCIAL,
  GANCHOS_PHISHING,
  GUION_REMITENTE,
  HABLA_QUIEN_COMPRA,
  RECHAZO_REMITENTE,
  SELECTOR_REMITENTE,
  LISTAS_ESTRICTAS,
  LISTAS_ESTRICTAS_015,
  listas016,
  listasDesactivadas016,
  MARCAS_SUPLANTADAS,
  PUNTUACIONES_MAILWAY,
  REENVIO,
  reglas016,
  TEMA_COMERCIAL,
  URL_REGLAS_015,
  VENTA_DE_LISTAS,
  VERSION_REGLAS_015,
  VOZ_DE_VENTA,
} from '../src/engine/antispam';
import { BUENOS, BUENOS_DE_CLIENTES, BUENOS_NUEVO, BUENOS_RESERVA, type Muestra, SPAM, SPAM_NUEVO, SPAM_RESERVA } from './fixtures/spam/muestras';
import { Stalwart015Engine } from '../src/engine/stalwart';
import { Stalwart016Engine } from '../src/engine/stalwart016';

/*
 * Filtro de correo no deseado del motor (engine/antispam.ts). Lo que el motor
 * hace de verdad con estas reglas (la puntuación del phishing de ejemplo, la
 * carpeta «Junk Mail», las respuestas de bloqueo de Spamhaus y URIBL) se
 * comprobó con Stalwart 0.15.5 y 0.16 reales; aquí se prueba qué se escribe,
 * que es idempotente y que repara lo que se toque en el motor.
 */

/** Las expresiones regulares de Stalwart (Rust) llevan «(?i)» delante; en JS va como bandera. */
function regex(fuente: string): RegExp {
  assert.ok(fuente.startsWith('(?i)'));
  return new RegExp(fuente.slice(4), 'iu');
}

/* ------------------------------ Definiciones ------------------------------- */

describe('reglas de Mailway', () => {
  test('la suplantación de marca: el nombre visible dice ser el banco, no un apellido', () => {
    const marcas = regex(MARCAS_SUPLANTADAS);
    for (const nombre of [
      'CaixaBank',
      'Caixa Bank',
      'CAIXABANK Seguridad',
      'BBVA',
      'Servicio al cliente BBVA',
      'Santander',
      'Banco Santander',
      'Correos España',
      'Correos',
      'Hacienda',
      'Agencia Tributaria',
      'PayPal',
      'Bizum',
      '"Santander Online"',
    ]) {
      assert.ok(marcas.test(nombre), `«${nombre}» se toma por la marca`);
    }
    for (const nombre of [
      'Lucía Santander',
      'Ana Sabadell Pérez',
      'Ingrid',
      'Ingeniería Martínez',
      'Correos de la oficina',
      'Hacienda La Esperanza',
      'Reunión del jueves',
      'Microsoft Outlook',
    ]) {
      assert.ok(!marcas.test(nombre), `«${nombre}» no es la marca`);
    }
  });

  test('los dominios de las marcas: con su dominio de primer nivel, no cualquiera parecido', () => {
    const dominios = regex(DOMINIOS_DE_LAS_MARCAS);
    for (const d of ['caixabank.com', 'caixabank.es', 'mail.caixabank.com', 'bbva.es', 'correos.es', 'agenciatributaria.gob.es', 'amazon.co.uk', 'email.amazon.es']) {
      assert.ok(dominios.test(d), `${d} es de la marca`);
    }
    for (const d of ['web.sendat.com', 'caixabank.xyz', 'caixabank-seguridad.com', 'caixabank.com.ataque.net', 'micaixabank.es', 'santander-online.top']) {
      assert.ok(!dominios.test(d), `${d} no es de la marca`);
    }
  });

  test('los ganchos del phishing en español', () => {
    const ganchos = regex(GANCHOS_PHISHING);
    for (const texto of [
      'Confirmar mis datos',
      'Por favor, verifique su identidad',
      'Actualice sus datos',
      'verificar tu cuenta',
      'Su cuenta ha sido bloqueada temporalmente',
      'tu tarjeta será suspendida',
      'Hemos detectado un acceso no autorizado',
      'actividad inusual en su cuenta',
      'Desbloquear su cuenta',
      'en un plazo de 24 horas',
    ]) {
      assert.ok(ganchos.test(texto), `«${texto}» es un gancho`);
    }
    for (const texto of ['Reunión del jueves', 'Te envío las fotos de la cena', 'Factura de diciembre', 'Confirmo la reserva']) {
      assert.ok(!ganchos.test(texto), `«${texto}» no es un gancho`);
    }
  });

  /** Como `regex`, con el «\\b» de Rust, que cuenta las letras con tilde (el de JS, no). */
  function rust(fuente: string): RegExp {
    const limite = '(?:(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])|(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_]))';
    return new RegExp(fuente.slice(4).replaceAll('\\b', limite).replaceAll('\\w', '[\\p{L}\\p{N}_]'), 'iu');
  }

  /** Etiqueta que las reglas de venta y de estafas pondrían a un mensaje (misma lógica que sus condiciones). */
  function etiquetaDe(m: Muestra): string | null {
    const texto = (p: string) => rust(p).test(m.texto);
    const asuntoOTexto = (p: string) => rust(p).test(m.asunto) || texto(p);
    if (rust(REENVIO).test(m.asunto) || texto(HABLA_QUIEN_COMPRA)) return null;
    if (Object.values(ESTAFAS).some((patrones) => patrones.every(texto))) return 'MAILWAY_ESTAFA';
    if (texto(VENTA_DE_LISTAS)) return 'MAILWAY_VENTA_LISTAS';
    if (!asuntoOTexto(TEMA_COMERCIAL) || !texto(VOZ_DE_VENTA)) return null;
    return texto(GANCHO_COMERCIAL) ? 'MAILWAY_VENTA_NO_PEDIDA' : 'MAILWAY_OFERTA_COMERCIAL';
  }
  // Un remitente bien firmado resta cerca de un punto: la que basta tiene que llegar a 6.
  const aparta = (m: Muestra) => (PUNTUACIONES_MAILWAY[etiquetaDe(m) ?? ''] ?? 0) >= 6;

  test('venta no pedida y estafas: ningún mensaje bueno se aparta', () => {
    for (const m of [...BUENOS, ...BUENOS_NUEVO, ...BUENOS_RESERVA, ...BUENOS_DE_CLIENTES]) assert.ok(!aparta(m), `«${m.id}» no es spam (${etiquetaDe(m)})`);
  });

  test('venta no pedida y estafas: los ejemplos se apartan', () => {
    // El buzón lleno que pide validar la cuenta dice lo mismo que la informática de una empresa: entra.
    assert.deepEqual(SPAM.filter((m) => !aparta(m)).map((m) => m.id), ['buzon-es']);
    // Un fabricante que se presenta puede ser un proveedor de verdad: ese no se aparta.
    assert.deepEqual(SPAM_NUEVO.filter((m) => !aparta(m)).map((m) => m.id), ['n-buzon', 'n-traduccion']);
    // Con palabras que las reglas no han visto: casi la mitad. Lo demás lo aprende el clasificador.
    assert.ok(SPAM_RESERVA.filter(aparta).length >= 5);
  });

  test('las expresiones no llevan apóstrofos: cerrarían la cadena en el motor', () => {
    for (const p of [TEMA_COMERCIAL, VOZ_DE_VENTA, GANCHO_COMERCIAL, VENTA_DE_LISTAS, REENVIO, HABLA_QUIEN_COMPRA, ...Object.values(ESTAFAS).flat()]) assert.ok(!p.includes("'"));
  });

  test('las listas de bloqueo estrictas solo cuentan el código de listado', () => {
    for (const l of LISTAS_ESTRICTAS) {
      assert.ok(l.etiqueta.si.length > 0);
      for (const [condicion] of l.etiqueta.si) assert.match(condicion, /ip == '127\.0\.0\.2'/, l.id);
      assert.equal(l.etiqueta.sino, 'false', `${l.id}: cualquier otra respuesta no es listado`);
      assert.ok(l.sustituye.startsWith('STWT_'));
    }
    for (const l of LISTAS_ESTRICTAS_015) {
      // Lo primero: fuera de 127.0.0.0/24 (un resolutor que inventa respuestas) no cuenta.
      assert.deepEqual(l.etiqueta.si[0], ['octets[0] != 127 || octets[1] != 0 || octets[2] != 0', 'false']);
      assert.equal(l.etiqueta.sino, 'false');
    }
  });
});

describe('formato de 0.15 y 0.16', () => {
  test('0.15: reglas, listas, puntuaciones, listas de serie desactivadas y las reglas v2.0.5', () => {
    const a = ajustesAntispam015();
    assert.equal(a['spam-filter.resource'], URL_REGLAS_015);
    assert.match(URL_REGLAS_015, /\/download\/v2\.0\.5\/spam-filter\.toml$/, 'nunca «latest»: la v3 ya no sirve a 0.15');
    assert.equal(a['spam-filter.rule.mailway_suplanta_marca.enable'], 'true');
    assert.equal(a['spam-filter.rule.mailway_suplanta_marca.priority'], '5000');
    assert.equal(a['spam-filter.rule.mailway_suplanta_marca.scope'], 'any');
    assert.match(a['spam-filter.rule.mailway_suplanta_marca.condition.0000.if']!, /^matches\('\(\?i\)/);
    assert.equal(a['spam-filter.rule.mailway_suplanta_marca.condition.0000.then'], "'MAILWAY_SUPLANTA_MARCA'");
    assert.equal(a['spam-filter.rule.mailway_suplanta_marca.condition.0001.else'], 'false');
    assert.equal(a['spam-filter.list.scores.MAILWAY_SUPLANTA_MARCA'], '6.0');
    assert.equal(a['spam-filter.list.scores.MAILWAY_GANCHO_PHISHING'], '2.0');
    // blocklist.de mira todas las IP (también las de los Received): sin condición de zona.
    assert.equal(a['spam-filter.dnsbl.server.mailway_rbl_blocklistde_ip.zone'], "ip_reverse + '.bl.blocklist.de'");
    assert.equal(a['spam-filter.dnsbl.server.mailway_rbl_spamcop_ip.scope'], 'ip');
    assert.equal(a['spam-filter.dnsbl.server.mailway_uribl_domain.scope'], 'domain');
    assert.deepEqual(clavesDesactivadas015().sort(), [
      'spam-filter.dnsbl.server.stwt_rbl_barracuda_ip.enable',
      'spam-filter.dnsbl.server.stwt_rbl_blocklistde_ip.enable',
      'spam-filter.dnsbl.server.stwt_rbl_sem_ip.enable',
      'spam-filter.dnsbl.server.stwt_rbl_spamcop_ip.enable',
      'spam-filter.dnsbl.server.stwt_surbl_domain.enable',
      'spam-filter.dnsbl.server.stwt_uribl_domain.enable',
    ]);
    for (const c of clavesDesactivadas015()) assert.equal(a[c], 'false');
    for (const c of Object.keys(a)) assert.ok(esClaveAntispam015(c), c);
    assert.ok(!esClaveAntispam015('spam-filter.rule.stwt_bounce.enable'), 'las reglas de serie no son de Mailway');
  });

  test('0.16: objetos con nombre, expresiones en «match» y las listas de serie que se desactivan', () => {
    const [marca, gancho] = reglas016();
    assert.equal(marca!.name, 'MAILWAY_SUPLANTA_MARCA');
    assert.equal(marca!['@type'], 'Any');
    assert.equal(marca!.priority, 5000);
    assert.deepEqual(Object.keys((marca!.condition as { match: object }).match), ['0']);
    assert.equal((gancho!.condition as { else: string }).else, 'false');
    const listas = listas016();
    assert.equal(listas.length, LISTAS_ESTRICTAS.length);
    assert.ok(listas.every((l) => l['@type'] === 'Ip' && l.enable === true));
    assert.deepEqual(
      listasDesactivadas016().map((l) => l.nombre),
      ['STWT_RBL_SEM_IP', 'STWT_RBL_SPAMCOP_IP', 'STWT_RBL_BARRACUDA_IP', 'STWT_RBL_BLOCKLISTDE_IP'],
    );
  });

  test('remitente propio: el guion cuenta las direcciones y solo corre en las sesiones autenticadas', () => {
    // Sin contar, «From: ana@a, beto@b» pasaría: `address :all :is` se cumple con una.
    assert.match(GUION_REMITENTE, /not address :count "eq" :comparator "i;ascii-numeric" "from" "1"/);
    assert.match(GUION_REMITENTE, /not header :count "eq" :comparator "i;ascii-numeric" "from" "1"/);
    assert.match(GUION_REMITENTE, /:is "from" "\$\{envelope\.from\}"/);
    assert.match(GUION_REMITENTE, /:is "sender" "\$\{envelope\.from\}"/);
    assert.ok(GUION_REMITENTE.includes(`reject "550 5.7.1 ${RECHAZO_REMITENTE}"`));
    // El rechazo viaja por SMTP: sin caracteres fuera de ASCII.
    assert.match(RECHAZO_REMITENTE, /^[\x20-\x7e]+$/);
    assert.deepEqual(expresion016(SELECTOR_REMITENTE), {
      match: { 0: { if: '!is_empty(authenticated_as)', then: "'mailway-remitente'" } },
      else: 'false',
    });
    const a = ajustesRemitente015();
    assert.deepEqual(a, {
      'sieve.trusted.scripts.mailway-remitente.contents': GUION_REMITENTE,
      'session.data.script.0000.if': '!is_empty(authenticated_as)',
      'session.data.script.0000.then': "'mailway-remitente'",
      'session.data.script.0001.else': 'false',
      'session.auth.must-match-sender': 'true',
    });
    for (const c of Object.keys(a)) assert.ok(esClaveRemitente015(c), c);
    assert.ok(!esClaveRemitente015('session.data.scripts'), 'por segmentos, no por texto');
    assert.ok(!esClaveAntispam015('session.data.script.0000.if'), 'el filtro y el remitente se comparan aparte');
  });

  test('0.15: los días de una duración de Stalwart', () => {
    assert.equal(diasDeDuracion015(undefined), 30, 'sin la clave, lo de serie');
    assert.equal(diasDeDuracion015('30d'), 30);
    assert.equal(diasDeDuracion015('720h'), 30);
    assert.equal(diasDeDuracion015('2w'), 14);
    assert.equal(diasDeDuracion015('false'), null);
    assert.equal(diasDeDuracion015('0d'), null);
  });
});

/* ------------------------------ Stalwart 0.15 ------------------------------ */

describe('driver de 0.15', () => {
  /*
   * `fetch` falso con la semántica de la v0.15.5: «keys» por clave exacta y
   * por prefijo de segmento (añade el punto), «clear» por prefijo tal cual, y
   * /api/update/spam-filter importa sin sobrescribir lo que ya existe (así se
   * conservan las listas de serie desactivadas) y devuelve la versión, o null
   * si ya la tenía.
   */
  const ajustes = new Map<string, string>();
  const llamadas: { method: string; path: string; body: unknown }[] = [];
  let descargaFalla = false;
  const fetchOriginal = globalThis.fetch;

  const REGLAS_DE_SERIE: Record<string, string> = {
    'version.spam-filter': VERSION_REGLAS_015,
    'spam-filter.rule.stwt_bounce.enable': 'true',
    'spam-filter.rule.stwt_bounce.condition.0000.if': "contains(from.local, 'mailer-daemon')",
    'spam-filter.dnsbl.server.stwt_rbl_sem_ip.enable': 'true',
    'spam-filter.dnsbl.server.stwt_rbl_sem_ip.tag.0000.if': '!is_empty(ip)',
    'spam-filter.dnsbl.server.stwt_uribl_domain.enable': 'true',
  };

  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

  before(() => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      llamadas.push({ method, path: url.pathname, body });
      if (url.pathname === '/api/settings/keys') {
        const out: Record<string, string> = {};
        for (const k of (url.searchParams.get('keys') || '').split(',').filter(Boolean)) {
          if (ajustes.has(k)) out[k] = ajustes.get(k)!;
        }
        for (const p of (url.searchParams.get('prefixes') || '').split(',').filter(Boolean)) {
          for (const [k, v] of ajustes) if (k.startsWith(`${p}.`)) out[k] = v;
        }
        return json({ data: out });
      }
      if (url.pathname === '/api/settings' && method === 'POST') {
        for (const op of body as { type: string; prefix?: string | null; values?: [string, string][] }[]) {
          if (op.type === 'clear') for (const k of [...ajustes.keys()]) if (k.startsWith(op.prefix!)) ajustes.delete(k);
          if (op.type === 'insert') for (const [k, v] of op.values!) ajustes.set(k, v);
        }
        return json({ data: null });
      }
      if (url.pathname === '/api/update/spam-filter') {
        if (descargaFalla) {
          return new Response(JSON.stringify({ status: 500, title: 'Internal Server Error', detail: 'Failed to fetch resource' }), {
            status: 500,
            headers: { 'content-type': 'application/problem+json' },
          });
        }
        assert.equal(ajustes.get('spam-filter.resource'), URL_REGLAS_015, 'se descarga de la v2.0.5');
        if (ajustes.get('version.spam-filter') === VERSION_REGLAS_015) return json({ data: null });
        for (const [k, v] of Object.entries(REGLAS_DE_SERIE)) if (!ajustes.has(k)) ajustes.set(k, v);
        ajustes.set('version.spam-filter', VERSION_REGLAS_015);
        return json({ data: VERSION_REGLAS_015 });
      }
      if (url.pathname === '/api/reload') return json({ data: { errors: {}, warnings: {} } });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = fetchOriginal;
  });
  beforeEach(() => {
    ajustes.clear();
    llamadas.length = 0;
    descargaFalla = false;
  });

  const motor = new Stalwart015Engine({
    kind: 'stalwart',
    url: 'http://motor.test:8080',
    adminUser: 'admin',
    adminPassword: 'secreto',
    smtpHost: 'motor.test',
    smtpPort: 587,
    smtpSecure: false,
  });
  const rutas = () => llamadas.map((l) => `${l.method} ${l.path}`);

  test('un 0.15 sin reglas: escribe lo de Mailway, descarga la v2.0.5 y recarga una vez', async () => {
    const antes = await motor.getAntispamStatus();
    assert.deepEqual(
      {
        cargadas: antes.rules.loaded,
        mailway: antes.mailwayRules,
        listas: antes.strictDnsbl,
        activo: antes.enabled,
        remitente: antes.senderGuard,
        dias: antes.junkRetentionDays,
      },
      { cargadas: false, mailway: false, listas: false, activo: true, remitente: false, dias: 30 },
    );
    llamadas.length = 0;

    const r = await motor.applyAntispam();
    assert.deepEqual(r, { changed: true, rulesRequested: true, errors: [], warnings: [] });
    assert.deepEqual(rutas(), [
      'GET /api/settings/keys',
      'POST /api/settings',
      'GET /api/update/spam-filter',
      'GET /api/reload',
    ]);
    // Las listas de serie siguen desactivadas aunque la importación las traiga activas.
    assert.equal(ajustes.get('spam-filter.dnsbl.server.stwt_rbl_sem_ip.enable'), 'false');
    assert.equal(ajustes.get('spam-filter.dnsbl.server.stwt_uribl_domain.enable'), 'false');
    assert.equal(ajustes.get('spam-filter.rule.stwt_bounce.enable'), 'true', 'las reglas de serie no se tocan');

    const despues = await motor.getAntispamStatus();
    assert.deepEqual(despues.rules, { loaded: true, version: VERSION_REGLAS_015, count: null });
    assert.equal(despues.mailwayRules, true);
    assert.equal(despues.strictDnsbl, true);
    assert.equal(despues.spamThreshold, 5);
    assert.equal(despues.senderGuard, true);
    assert.equal(despues.junkRetentionDays, 30);
    // 0.15 no distingue un informe de un mensaje normal: retenerlos sería
    // descartar todo lo que va a postmaster@. Ni se aplica ni se echa en falta.
    assert.equal(despues.reportsHeld, null);
    assert.ok(![...ajustes.keys()].some((k) => k.startsWith('report.')), 'los informes no se tocan en 0.15');
    assert.equal(ajustes.get('session.data.script.0000.then'), "'mailway-remitente'");
    assert.equal(ajustes.get('sieve.trusted.scripts.mailway-remitente.contents'), GUION_REMITENTE);
    assert.equal(ajustes.has('email.auto-expunge'), false, 'con 30 días de serie no hace falta escribirlo');

    // Idempotente: la segunda vez solo lee.
    llamadas.length = 0;
    assert.deepEqual(await motor.applyAntispam(), { changed: false, rulesRequested: false, errors: [], warnings: [] });
    assert.deepEqual(rutas(), ['GET /api/settings/keys']);
  });

  test('repara lo tocado en el motor y quita las condiciones que sobran', async () => {
    await motor.applyAntispam();
    ajustes.set('spam-filter.dnsbl.server.stwt_rbl_sem_ip.enable', 'true');
    ajustes.set('spam-filter.list.scores.MAILWAY_SUPLANTA_MARCA', '0.0');
    ajustes.set('spam-filter.rule.mailway_suplanta_marca.condition.0007.if', 'true');
    let estado = await motor.getAntispamStatus();
    assert.equal(estado.mailwayRules, false);
    assert.equal(estado.strictDnsbl, false);

    llamadas.length = 0;
    const r = await motor.applyAntispam();
    assert.equal(r.changed, true);
    assert.equal(r.rulesRequested, false, 'con la v2.0.5 ya cargada no se vuelve a descargar');
    assert.deepEqual(rutas(), ['GET /api/settings/keys', 'POST /api/settings', 'GET /api/reload']);
    const [clear1, clear2, clear3] = llamadas[1]!.body as { type: string; prefix: string }[];
    assert.deepEqual([clear1, clear2, clear3].map((o) => o!.type), ['clear', 'clear', 'clear']);
    assert.equal(ajustes.has('spam-filter.rule.mailway_suplanta_marca.condition.0007.if'), false);
    assert.equal(ajustes.get('spam-filter.dnsbl.server.stwt_rbl_sem_ip.enable'), 'false');
    estado = await motor.getAntispamStatus();
    assert.equal(estado.mailwayRules, true);
    assert.equal(estado.strictDnsbl, true);
  });

  test('sin salida a GitHub: lo de Mailway se aplica igual y la descarga vuelve como aviso', async () => {
    descargaFalla = true;
    const r = await motor.applyAntispam();
    assert.equal(r.changed, true);
    assert.equal(r.rulesRequested, true);
    assert.deepEqual(r.errors, []);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0]!, /github\.com/);
    assert.ok(rutas().includes('GET /api/reload'), 'lo escrito se aplica');
    const estado = await motor.getAntispamStatus();
    assert.equal(estado.rules.loaded, false);
    assert.equal(estado.mailwayRules, true);

    // En cuanto hay salida, la siguiente comprobación las descarga.
    descargaFalla = false;
    llamadas.length = 0;
    const otra = await motor.applyAntispam();
    assert.deepEqual(otra, { changed: true, rulesRequested: true, errors: [], warnings: [] });
    assert.deepEqual(rutas(), ['GET /api/settings/keys', 'GET /api/update/spam-filter', 'GET /api/reload']);
  });

  test('remitente propio y Spam a 30 días: repara lo tocado sin tocar el filtro', async () => {
    await motor.applyAntispam();
    // Otro guion en la fase DATA, must-match-sender desactivado y Spam a 60 días.
    for (const k of [...ajustes.keys()]) if (k.startsWith('session.data.script')) ajustes.delete(k);
    ajustes.set('session.data.script', "'otro'");
    ajustes.set('session.auth.must-match-sender', 'false');
    ajustes.set('email.auto-expunge', '60d');
    let estado = await motor.getAntispamStatus();
    assert.equal(estado.senderGuard, false);
    assert.equal(estado.junkRetentionDays, 60);
    assert.equal(estado.mailwayRules, true);

    llamadas.length = 0;
    const r = await motor.applyAntispam();
    assert.deepEqual(r, { changed: true, rulesRequested: false, errors: [], warnings: [] });
    assert.deepEqual(rutas(), ['GET /api/settings/keys', 'POST /api/settings', 'GET /api/reload']);
    const ops = llamadas[1]!.body as { type: string; prefix?: string; values?: [string, string][] }[];
    assert.deepEqual(
      ops.filter((o) => o.type === 'clear').map((o) => o.prefix),
      ['session.data.script', 'sieve.trusted.scripts.mailway-remitente', 'session.auth.must-match-sender'],
      'solo los prefijos del remitente: el filtro estaba bien',
    );
    assert.equal(ajustes.has('session.data.script'), false, 'el selector anterior no queda');
    assert.equal(ajustes.get('session.auth.must-match-sender'), 'true');
    assert.equal(ajustes.get('email.auto-expunge'), '30d');
    estado = await motor.getAntispamStatus();
    assert.equal(estado.senderGuard, true);
    assert.equal(estado.junkRetentionDays, 30);

    // Desactivado el borrado («false»): se vuelve a fijar.
    ajustes.set('email.auto-expunge', 'false');
    assert.equal((await motor.getAntispamStatus()).junkRetentionDays, null);
    await motor.applyAntispam();
    assert.equal(ajustes.get('email.auto-expunge'), '30d');
  });

  test('pedir las reglas con la v2.0.5 ya cargada no recarga el motor', async () => {
    await motor.applyAntispam();
    llamadas.length = 0;
    const r = await motor.applyAntispam({ updateRules: true });
    assert.deepEqual(r, { changed: false, rulesRequested: true, errors: [], warnings: [] });
    assert.deepEqual(rutas(), ['GET /api/settings/keys', 'GET /api/update/spam-filter']);
  });
});

/* ------------------------------ Stalwart 0.16 ------------------------------ */

describe('driver JMAP (0.16 y 1.x)', () => {
  /*
   * Servidor JMAP mínimo con los objetos del filtro de 0.16 (comprobados con
   * un 0.16 real; 1.3.1 los tiene igual, con más reglas de serie, y además
   * devuelve avisos con la recarga: `avisosRecarga`): los nombres son
   * únicos (primaryKeyViolation) y de solo lectura (invalidPatch), «update»
   * sustituye las propiedades que se mandan (también una expresión entera),
   * y la tarea UpdateRules importa las reglas de serie: crea las que faltan
   * y, de las que ya existen por nombre, actualiza el contenido pero
   * conserva su `enable`.
   */
  const SESION = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'motor016', 'sesion.json'), 'utf8'));
  type Objeto = Record<string, unknown> & { id: string };
  const colecciones: Record<string, Map<string, Objeto>> = {
    SpamRule: new Map(),
    SpamDnsblServer: new Map(),
    SpamTag: new Map(),
    SieveSystemScript: new Map(),
  };
  /** Objetos únicos («singleton») con sus valores de serie en 0.16.27. */
  const singletonsDeSerie = (): Record<string, Record<string, unknown>> => ({
    MtaStageData: { script: { match: {}, else: 'false' }, enableSpamFilter: { match: {}, else: 'is_empty(authenticated_as)' } },
    MtaStageAuth: { mustMatchSender: { match: {}, else: 'true' } },
    DataRetention: { expungeTrashAfter: 30 * 24 * 3600_000, expungeSubmissionsAfter: 3 * 24 * 3600_000 },
    ReportSettings: {
      inboundReportAddresses: { 'postmaster@*': true },
      inboundReportForwarding: true,
      maxInboundReportSize: 26214400,
    },
  });
  let singletons = singletonsDeSerie();
  /** Lo que se ha escrito en cada objeto único, en orden: [tipo, cambios]. */
  let escritosEnUnicos: [string, Record<string, unknown>][] = [];
  /** El guion del sistema que el motor rechaza al crearlo (no compila). */
  let rechazarGuion = false;
  let contador = 0;
  let recargas = 0;
  /** Avisos de ReloadSettings, como los da 1.x (`{ texto: true }`); null, como 0.16. */
  let avisosRecarga: Record<string, boolean> | null = null;
  let tareas: Record<string, unknown>[] = [];
  let metodos: string[] = [];
  /** Nombre de regla que el motor rechaza al crearla (una expresión que no compila). */
  let rechazar: string | null = null;
  let servidor: http.Server;
  let url = '';

  const SERIE_REGLAS = ['STWT_BOUNCE', 'STWT_SUBJECT', 'STWT_FROM'];
  const SERIE_LISTAS = ['STWT_RBL_SEM_IP', 'STWT_RBL_SPAMCOP_IP', 'STWT_RBL_BARRACUDA_IP', 'STWT_RBL_BLOCKLISTDE_IP', 'STWT_RBL_ZEN_IP'];

  function crear(objeto: string, datos: Record<string, unknown>): Objeto {
    const id = `${objeto[4]!.toLowerCase()}${++contador}`;
    const o = { ...datos, id };
    colecciones[objeto]!.set(id, o);
    return o;
  }

  /** Lo que hace la tarea UpdateRules de 0.16 con las reglas de serie. */
  function importarReglasDeSerie(): void {
    for (const name of SERIE_REGLAS) {
      if (![...colecciones.SpamRule!.values()].some((r) => r.name === name)) {
        crear('SpamRule', { '@type': 'Any', name, enable: true, priority: 100, condition: { match: {}, else: 'false' } });
      }
    }
    for (const name of SERIE_LISTAS) {
      const actual = [...colecciones.SpamDnsblServer!.values()].find((l) => l.name === name);
      const serie = { '@type': 'Ip', name, enable: true, zone: { match: {}, else: `ip_reverse + '.${name}'` }, tag: { match: { 0: { if: '!is_empty(ip)', then: `'RBL_${name}'` } }, else: 'false' } };
      if (actual) Object.assign(actual, { ...serie, enable: actual.enable });
      else crear('SpamDnsblServer', serie);
    }
  }

  function ejecutar(metodo: string, a: Record<string, any>): Record<string, unknown> {
    const [tipo, accion] = metodo.replace(/^x:/, '').split('/') as [string, string];
    if (tipo === 'SpamSettings') return { list: [{ id: 'singleton', enable: true, scoreSpam: 5 }] };
    if (tipo === 'Action') {
      recargas++;
      return { created: { r: { ...(avisosRecarga ? { warnings: avisosRecarga } : {}), id: 'a1' } } };
    }
    if (tipo === 'Task') {
      tareas.push(a.create.u);
      importarReglasDeSerie();
      return { created: { u: { id: 't1' } } };
    }
    const unico = singletons[tipo];
    if (unico) {
      if (accion === 'get') {
        const props = a.properties as string[] | undefined;
        const visto = props ? Object.fromEntries(Object.entries(unico).filter(([k]) => props.includes(k))) : unico;
        return { list: [{ ...visto, id: 'singleton' }] };
      }
      escritosEnUnicos.push([tipo, a.update.singleton]);
      Object.assign(unico, a.update.singleton);
      return { updated: { singleton: null } };
    }
    const coleccion = colecciones[tipo]!;
    if (accion === 'query') {
      const ids = [...coleccion.values()]
        .filter((o) => !a.filter || Object.entries(a.filter).every(([k, v]) => o[k] === v))
        .map((o) => o.id);
      return { ids: ids.slice(a.position ?? 0, (a.position ?? 0) + (a.limit ?? 5000)) };
    }
    if (accion === 'get') {
      const todos = a.ids === null ? [...coleccion.values()] : (a.ids as string[]).map((id) => coleccion.get(id)).filter(Boolean);
      const proyectar = (o: Objeto) =>
        a.properties ? Object.fromEntries(Object.entries(o).filter(([k]) => k === 'id' || a.properties.includes(k))) : o;
      return { list: (todos as Objeto[]).map(proyectar) };
    }
    const r: Record<string, Record<string, unknown>> = {};
    for (const [clave, datos] of Object.entries<Record<string, unknown>>(a.create ?? {})) {
      const nombre = (datos.name ?? datos.tag) as string;
      const repetido = [...coleccion.values()].some((o) => (o.name ?? o.tag) === nombre);
      if (tipo === 'SieveSystemScript' && rechazarGuion) {
        (r.notCreated ??= {})[clave] = { type: 'invalidProperties', description: 'Invalid script', properties: ['contents'] };
        continue;
      }
      if (repetido || (tipo === 'SpamRule' && nombre === rechazar)) {
        (r.notCreated ??= {})[clave] = repetido
          ? { type: 'primaryKeyViolation', description: 'ya existe' }
          : { type: 'invalidProperties', description: 'expresión no válida', properties: ['condition'] };
        continue;
      }
      (r.created ??= {})[clave] = { id: crear(tipo, datos).id };
    }
    for (const [id, cambios] of Object.entries<Record<string, unknown>>(a.update ?? {})) {
      const o = coleccion.get(id);
      if (!o) (r.notUpdated ??= {})[id] = { type: 'notFound' };
      // Como 0.16.27: el nombre es de solo lectura y rechaza el cambio entero.
      else if ('name' in cambios) {
        (r.notUpdated ??= {})[id] = { type: 'invalidPatch', description: 'Cannot modify read-only property', properties: ['name'] };
      } else {
        Object.assign(o, cambios);
        (r.updated ??= {})[id] = null as unknown as Record<string, unknown>;
      }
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
        // Como el motor real (`maxCallsInRequest`): la petición que se pasa se rechaza entera.
        assert.ok(peticion.methodCalls.length <= 16, 'más de 16 llamadas en una petición');
        for (const [metodo, argumentos, id] of peticion.methodCalls) {
          metodos.push(metodo);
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
    singletons = singletonsDeSerie();
    escritosEnUnicos = [];
    rechazarGuion = false;
    recargas = 0;
    avisosRecarga = null;
    tareas = [];
    metodos = [];
    rechazar = null;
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
  const porNombre = (tipo: string, nombre: string) => [...colecciones[tipo]!.values()].find((o) => o.name === nombre);

  test('sin reglas de serie: crea lo de Mailway, las listas de serie ya desactivadas y pide la descarga', async () => {
    const m = motor();
    const r = await m.applyAntispam();
    assert.deepEqual(r, { changed: true, rulesRequested: true, errors: [], warnings: [] });
    assert.equal(recargas, 1, 'una sola recarga');
    assert.deepEqual(tareas, [{ '@type': 'SpamFilterMaintenance', maintenanceType: 'updateRules' }]);
    assert.equal(porNombre('SpamRule', 'MAILWAY_SUPLANTA_MARCA')?.enable, true);
    assert.equal(porNombre('SpamDnsblServer', 'MAILWAY_RBL_BLOCKLISTDE_IP')?.enable, true);
    assert.equal([...colecciones.SpamTag!.values()].find((t) => t.tag === 'MAILWAY_SUPLANTA_MARCA')?.score, 6);

    // La descarga trajo las listas de serie con su contenido, pero siguen desactivadas.
    const sem = porNombre('SpamDnsblServer', 'STWT_RBL_SEM_IP')!;
    assert.equal(sem.enable, false);
    assert.equal((sem.tag as { match: Record<string, { if: string }> }).match[0]!.if, '!is_empty(ip)');
    assert.equal(porNombre('SpamDnsblServer', 'STWT_RBL_ZEN_IP')?.enable, true, 'las demás listas de serie, intactas');

    const estado = await m.getAntispamStatus();
    assert.deepEqual(estado, {
      enabled: true,
      rules: { loaded: true, version: null, count: SERIE_REGLAS.length },
      mailwayRules: true,
      strictDnsbl: true,
      spamThreshold: 5,
      senderGuard: true,
      junkRetentionDays: 30,
      reportsHeld: true,
    });
    // Los informes dejan de entregarse; el resto del objeto, intacto.
    assert.deepEqual(
      escritosEnUnicos.filter(([tipo]) => tipo === 'ReportSettings'),
      [['ReportSettings', { inboundReportForwarding: false }]],
    );
    assert.deepEqual(singletons.ReportSettings, {
      inboundReportAddresses: { 'postmaster@*': true },
      inboundReportForwarding: false,
      maxInboundReportSize: 26214400,
    });
    const guion = porNombre('SieveSystemScript', 'mailway-remitente')!;
    assert.equal(guion.contents, GUION_REMITENTE);
    assert.equal(guion.isActive, true);
    assert.deepEqual(singletons.MtaStageData!.script, expresion016(SELECTOR_REMITENTE));
    assert.deepEqual(
      singletons.MtaStageData!.enableSpamFilter,
      { match: {}, else: 'is_empty(authenticated_as)' },
      'el resto de la fase DATA, intacto',
    );
    assert.ok(!metodos.includes('x:MtaStageAuth/set'), 'must-match-sender ya estaba como debe');
    assert.ok(!metodos.includes('x:DataRetention/set'), 'los 30 días de serie no se reescriben');

    // Idempotente: la segunda vez solo lee.
    metodos = [];
    assert.deepEqual(await m.applyAntispam(), { changed: false, rulesRequested: false, errors: [], warnings: [] });
    assert.ok(metodos.every((x) => !x.endsWith('/set')), metodos.join(', '));
    assert.equal(recargas, 1);
  });

  test('repara lo tocado: una lista de serie activada, una regla cambiada y una puntuación', async () => {
    const m = motor();
    await m.applyAntispam();
    porNombre('SpamDnsblServer', 'STWT_RBL_BLOCKLISTDE_IP')!.enable = true;
    Object.assign(porNombre('SpamRule', 'MAILWAY_GANCHO_PHISHING')!, { enable: false, condition: { match: {}, else: 'false' } });
    Object.assign(porNombre('SpamDnsblServer', 'MAILWAY_RBL_SPAMCOP_IP')!, {
      tag: { match: { 0: { if: '!is_empty(ip)', then: "'RBL_SPAMCOP'" } }, else: 'false' },
    });
    [...colecciones.SpamTag!.values()].find((t) => t.tag === 'MAILWAY_SUPLANTA_MARCA')!.score = 1;
    let estado = await m.getAntispamStatus();
    assert.equal(estado.mailwayRules, false);
    assert.equal(estado.strictDnsbl, false);

    const r = await m.applyAntispam();
    assert.equal(r.changed, true);
    assert.equal(r.rulesRequested, false);
    assert.equal(recargas, 2);
    estado = await m.getAntispamStatus();
    assert.equal(estado.mailwayRules, true);
    assert.equal(estado.strictDnsbl, true);
    assert.equal(porNombre('SpamDnsblServer', 'STWT_RBL_BLOCKLISTDE_IP')!.enable, false);
    assert.match(JSON.stringify(porNombre('SpamDnsblServer', 'MAILWAY_RBL_SPAMCOP_IP')!.tag), /127\.0\.0\.2/);
  });

  test('lo que el motor rechaza vuelve como error y lo demás se aplica', async () => {
    rechazar = 'MAILWAY_GANCHO_PHISHING';
    const m = motor();
    const r = await m.applyAntispam();
    assert.equal(r.changed, true);
    assert.equal(r.errors.length, 1, JSON.stringify(r.errors));
    assert.match(r.errors[0]!, /MAILWAY_GANCHO_PHISHING/);
    assert.ok(porNombre('SpamRule', 'MAILWAY_SUPLANTA_MARCA'));
    assert.equal((await m.getAntispamStatus()).mailwayRules, false);
  });

  test('remitente propio y Spam a 30 días: repara el guion, must-match-sender y el borrado con una recarga', async () => {
    const m = motor();
    await m.applyAntispam();
    Object.assign(porNombre('SieveSystemScript', 'mailway-remitente')!, { contents: 'keep;', isActive: false });
    singletons.MtaStageAuth!.mustMatchSender = { match: {}, else: 'false' };
    singletons.DataRetention!.expungeTrashAfter = null;
    let estado = await m.getAntispamStatus();
    assert.equal(estado.senderGuard, false);
    assert.equal(estado.junkRetentionDays, null);
    assert.equal(estado.mailwayRules, true, 'el filtro no se ve afectado');

    metodos = [];
    const r = await m.applyAntispam();
    assert.deepEqual(r, { changed: true, rulesRequested: false, errors: [], warnings: [] });
    assert.equal(recargas, 2, 'una recarga más, para todo');
    assert.ok(metodos.includes('x:SieveSystemScript/set'));
    assert.ok(!metodos.includes('x:MtaStageData/set'), 'el selector ya apuntaba al guion');
    assert.equal(porNombre('SieveSystemScript', 'mailway-remitente')!.contents, GUION_REMITENTE);
    assert.equal(colecciones.SieveSystemScript!.size, 1, 'se actualiza, no se duplica');
    estado = await m.getAntispamStatus();
    assert.equal(estado.senderGuard, true);
    assert.equal(estado.junkRetentionDays, 30);
  });

  test('informes automáticos: los que llegan a postmaster@ dejan de entregarse, y se repara si alguien lo cambia', async () => {
    const m = motor();
    assert.equal((await m.getAntispamStatus()).reportsHeld, false, 'de serie, el motor los entrega');
    await m.applyAntispam();
    assert.equal((await m.getAntispamStatus()).reportsHeld, true);

    // Alguien vuelve a entregarlos y quita postmaster@ de las direcciones.
    singletons.ReportSettings = { inboundReportAddresses: { 'dmarc@*': true }, inboundReportForwarding: true };
    const estado = await m.getAntispamStatus();
    assert.equal(estado.reportsHeld, false);
    assert.equal(estado.senderGuard, true, 'lo demás no se ve afectado');

    metodos = [];
    escritosEnUnicos = [];
    const r = await m.applyAntispam();
    assert.deepEqual(r, { changed: true, rulesRequested: false, errors: [], warnings: [] });
    assert.equal(recargas, 2, 'una recarga más');
    assert.deepEqual(
      metodos.filter((x) => x.endsWith('/set')),
      ['x:ReportSettings/set', 'x:Action/set'],
      'solo los informes y la recarga',
    );
    assert.deepEqual(escritosEnUnicos, [
      [
        'ReportSettings',
        { inboundReportForwarding: false, inboundReportAddresses: { 'dmarc@*': true, 'postmaster@*': true } },
      ],
    ]);
    assert.equal((await m.getAntispamStatus()).reportsHeld, true);

    // Idempotente: ya no hay nada que escribir.
    metodos = [];
    assert.deepEqual(await m.applyAntispam(), { changed: false, rulesRequested: false, errors: [], warnings: [] });
    assert.ok(metodos.every((x) => !x.endsWith('/set')), metodos.join(', '));
  });

  test('con 1.x, los avisos de la recarga vuelven en warnings y no son errores', async () => {
    avisosRecarga = { 'NetworkListener: IPv6 unavailable on this host; falling back from [::]:25 to 0.0.0.0:25': true };
    const r = await motor().applyAntispam();
    assert.deepEqual(r, {
      changed: true,
      rulesRequested: true,
      errors: [],
      warnings: ['NetworkListener: IPv6 unavailable on this host; falling back from [::]:25 to 0.0.0.0:25'],
    });
    assert.equal(recargas, 1);
  });

  test('si el motor rechaza el guion, el selector de la fase DATA no apunta a él', async () => {
    rechazarGuion = true;
    const m = motor();
    const r = await m.applyAntispam();
    assert.equal(r.errors.length, 1, JSON.stringify(r.errors));
    assert.match(r.errors[0]!, /remitente propio/);
    assert.deepEqual(singletons.MtaStageData!.script, { match: {}, else: 'false' });
    assert.equal((await m.getAntispamStatus()).senderGuard, false);
    assert.ok(porNombre('SpamRule', 'MAILWAY_SUPLANTA_MARCA'), 'lo demás se aplica');

    // En la siguiente comprobación, con el guion aceptado, se completa.
    rechazarGuion = false;
    await m.applyAntispam();
    assert.equal((await m.getAntispamStatus()).senderGuard, true);
  });
});
