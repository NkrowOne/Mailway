import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LightMyRequestResponse } from 'fastify';
import { config } from '../src/config';
import { db } from '../src/core/db';
import { verifySha512Crypt } from '../src/core/sha512crypt';
import { getEngine } from '../src/engine';
import { PERIODOS_BLOQUEO } from '../src/engine/bloqueos';
import { LectorJmap } from '../src/engine/lectorbuzon';
import type { EngineDnsRecord } from '../src/engine/types';
import { listAlerts } from '../src/modules/alerts';
import { aplicarAntispam } from '../src/modules/antispam';
import { aplicarCaducidadBloqueos } from '../src/modules/bloqueos';
import { capturarParaMigrar, estadoCambioMotor } from '../src/modules/cambiomotor';
import { leerHashBuzon } from '../src/modules/credenciales';
import {
  aplicarLimiteEnvio,
  esperarLimiteEnvio,
  estadoLimiteEnvio,
  limiteEnvioAlDia,
  limitesDeseados,
} from '../src/modules/limiteenvio';
import { dbTrafico } from '../src/core/dbtrafico';
import { aplicarAvisoTrafico, avisoAlDia } from '../src/modules/trafico';
import { forgetApiKey, forgetTransport, parseSmtpCredentials } from '../src/modules/transactional';
import { runWatchdogOnce } from '../src/modules/watchdog';
import { getEngineSettings } from '../src/modules/settings';
import { instalarDnsFalso } from './dns-falso';
import {
  adminContext,
  cookieFrom,
  crearCambioDeDominio,
  createClient,
  createDomain,
  createMailbox,
  marcarDnsActivo,
  type TestContext,
} from './helpers';
import { ClienteCorreo } from './protocolos-correo';

/*
 * El panel de extremo a extremo contra un motor de correo DE VERDAD: las
 * rutas reales (app.inject) con Stalwart 0.16 o 1.x (JMAP) o 0.15 (API REST)
 * detrás, y el resultado comprobado por IMAP y SMTP, como lo vería un
 * programa de correo. El mismo código para todas las versiones; solo se
 * separa donde el motor se comporta distinto de verdad (0.16 y 1.x, nunca:
 * las diferencias de nombres las traduce el driver).
 *
 * Solo se ejecuta con un motor arrancado; si no, se omite entera:
 *
 *   eval "$(server/test/motor016-arrancar.sh)"    # o motor015-arrancar.sh
 *   (con 1.x: MOTOR016_IMAGEN=stalwartlabs/stalwart:v1.3.1 al arrancarlo)
 *   cd server && node --test --import tsx --import ./test/env.ts \
 *     --import ./test/env-real.ts test/panel-motor-real.test.ts
 *   docker rm -f "$MAILWAY_TEST_MOTOR_CONTENEDOR"
 *
 * env-real.ts quita el modo demostración que fuerza env.ts; sin él (npm test)
 * la prueba se omite aunque estén las variables. Con 0.16 hace falta el
 * nombre del contenedor: el puerto 587 que crean los ajustes recomendados
 * solo se abre al reiniciar el motor, y la prueba lo reinicia.
 *
 * Usa nombres aleatorios: se puede repetir contra el mismo contenedor.
 */

const URL_MOTOR = (process.env.MAILWAY_TEST_MOTOR_URL ?? '').replace(/\/+$/, '');
const USUARIO_MOTOR = process.env.MAILWAY_TEST_MOTOR_USER || 'admin';
const CLAVE_MOTOR = process.env.MAILWAY_TEST_MOTOR_PASSWORD ?? '';
const API = process.env.MAILWAY_TEST_MOTOR_API ?? '';
const HOST = process.env.MAILWAY_TEST_MOTOR_HOST || '127.0.0.1';
const PUERTOS = {
  smtp: Number(process.env.MAILWAY_TEST_MOTOR_SMTP || 25),
  smtps: Number(process.env.MAILWAY_TEST_MOTOR_SMTPS || 465),
  submission: Number(process.env.MAILWAY_TEST_MOTOR_SUBMISSION || 587),
  imaps: Number(process.env.MAILWAY_TEST_MOTOR_IMAPS || 993),
};
const CONTENEDOR = process.env.MAILWAY_TEST_MOTOR_CONTENEDOR || '';
/**
 * Serie que debe ver el panel (0.15, 0.16 o 1): la exporta
 * motor016-arrancar.sh; 0.15 se deduce de la API. Vacía, no se comprueba.
 */
const SERIE = process.env.MAILWAY_TEST_MOTOR_SERIE || (API === 'rest015' ? '0.15' : '');
const NOMBRE_ESPERADO: Record<string, string> = {
  '0.15': 'Stalwart 0.15 (API REST)',
  '0.16': 'Stalwart 0.16 (JMAP)',
  '1': 'Stalwart 1.x (JMAP)',
};

function motivoParaOmitir(): string | false {
  if (!URL_MOTOR || !CLAVE_MOTOR) {
    return 'Sin motor real: define MAILWAY_TEST_MOTOR_URL y MAILWAY_TEST_MOTOR_PASSWORD (server/test/motor016-arrancar.sh o motor015-arrancar.sh)';
  }
  if (config.demoMode) {
    return 'El panel sigue en modo demostración: ejecuta la prueba con --import ./test/env-real.ts después de env.ts';
  }
  if (API !== 'jmap016' && API !== 'rest015') {
    return 'MAILWAY_TEST_MOTOR_API debe ser jmap016 (Stalwart 0.16 o 1.x) o rest015 (Stalwart 0.15)';
  }
  if (API === 'jmap016' && !CONTENEDOR) {
    return 'Con Stalwart 0.16 o 1.x hace falta MAILWAY_TEST_MOTOR_CONTENEDOR: el puerto 587 solo se abre al reiniciar el motor';
  }
  return false;
}

const omitir = motivoParaOmitir();
const es016 = API === 'jmap016';

const sufijo = crypto.randomBytes(3).toString('hex');
/**
 * Nombre del servidor de correo de la instancia: uno nuevo en cada ejecución
 * y distinto del que trae el motor al arrancar, para que «aplicados» quiera
 * decir que el panel lo ha cambiado (y que el motor ya se anuncia con él).
 */
const NOMBRE_SERVIDOR = `mail-${sufijo}.mailway.test`;
const DOMINIO = `e2e-${sufijo}.test`;
const ALIAS = `ventas@${DOMINIO}`;
const EXTERNO = `fuera@externo-${sufijo}.invalid`;
const REMITENTE_EXTERNO = `remitente@externo-${sufijo}.invalid`;

/** Etiquetas de Stalwart 0.16 que el panel no debe pedir publicar (zonefile.ts). */
const ETIQUETAS_NO_PUBLICADAS = ['ua-auto-config', '_ua-auto-config', '_validation-persist'];

const correo = new ClienteCorreo({ host: HOST, servername: NOMBRE_SERVIDOR, puertos: PUERTOS });

/* ------------------------------- Utilidades -------------------------------- */

async function hasta<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> {
  const limite = Date.now() + ms;
  let ultimo = await fn();
  while (!ok(ultimo) && Date.now() < limite) {
    await new Promise((r) => setTimeout(r, 500));
    ultimo = await fn();
  }
  return ultimo;
}

function esperarOk(res: LightMyRequestResponse, que: string): any {
  assert.equal(res.statusCode, 200, `${que}: ${res.statusCode} ${res.body}`);
  return res.json();
}

/** IP del anfitrión en la red del contenedor: desde ella llegan al motor las conexiones de la prueba. */
function puertaDelContenedor(): string {
  return execFileSync('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}', CONTENEDOR]).toString().trim();
}

async function reiniciarMotor(): Promise<void> {
  execFileSync('docker', ['restart', CONTENEDOR], { stdio: 'ignore' });
  const listo = await hasta(
    async () => {
      try {
        return (await fetch(`${URL_MOTOR}/healthz/ready`, { signal: AbortSignal.timeout(2_000) })).ok;
      } catch {
        return false;
      }
    },
    (v) => v,
    120_000,
  );
  assert.ok(listo, 'el motor no vuelve a estar listo tras el reinicio');
}

/**
 * Anota las operaciones que el panel pide al motor mientras dura `fn`. Las
 * rutas usan siempre el objeto que devuelve getEngine() (el mismo mientras no
 * cambien los ajustes): se envuelven sus métodos y después se restauran.
 */
async function anotarLlamadasAlMotor<T>(fn: () => Promise<T>): Promise<{ resultado: T; llamadas: string[] }> {
  const motor = getEngine() as unknown as Record<string, unknown>;
  const llamadas: string[] = [];
  const nombres = Object.getOwnPropertyNames(Object.getPrototypeOf(motor)).filter(
    (n) => n !== 'constructor' && typeof motor[n] === 'function',
  );
  for (const nombre of nombres) {
    const original = motor[nombre] as (...args: unknown[]) => unknown;
    motor[nombre] = (...args: unknown[]) => {
      llamadas.push(nombre);
      return original.apply(motor, args);
    };
  }
  try {
    return { resultado: await fn(), llamadas };
  } finally {
    for (const nombre of nombres) delete motor[nombre];
  }
}

function etiqueta(nombre: string): string {
  return nombre.replace(/\.$/, '').toLowerCase().split('.')[0] ?? '';
}

const esperar = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

const USING_JMAP = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'];

/**
 * Sesión JMAP de un buzón, como la que abre Bulwark. Las peticiones van al
 * HTTP del motor: la apiUrl de la sesión lleva el nombre del servidor, que
 * aquí no resuelve. `llamar` devuelve los argumentos de cada respuesta.
 */
async function sesionJmap(usuario: string, clave: string) {
  const authorization = `Basic ${Buffer.from(`${usuario}:${clave}`).toString('base64')}`;
  const res = await fetch(`${URL_MOTOR}/jmap/session`, { headers: { authorization }, signal: AbortSignal.timeout(30_000) });
  assert.equal(res.status, 200, `sesión JMAP de ${usuario}: ${res.status}`);
  const cuenta = ((await res.json()) as { primaryAccounts: Record<string, string> }).primaryAccounts[
    'urn:ietf:params:jmap:mail'
  ]!;
  const llamar = async (llamadas: unknown[]): Promise<any[]> => {
    const r = await fetch(`${URL_MOTOR}/jmap`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ using: USING_JMAP, methodCalls: llamadas }),
      signal: AbortSignal.timeout(60_000),
    });
    const cuerpo = await r.text();
    assert.equal(r.status, 200, `JMAP: ${r.status} ${cuerpo}`);
    return (JSON.parse(cuerpo) as { methodResponses: [string, any, string][] }).methodResponses.map((m) => m[1]);
  };
  /** Sube un mensaje en bruto (RFC 5322) y devuelve su blobId. */
  const subir = async (mensaje: string): Promise<string> => {
    const r = await fetch(`${URL_MOTOR}/jmap/upload/${cuenta}/`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'message/rfc822' },
      body: mensaje,
      signal: AbortSignal.timeout(30_000),
    });
    const cuerpo = await r.text();
    assert.ok(r.ok, `subida JMAP: ${r.status} ${cuerpo}`);
    return (JSON.parse(cuerpo) as { blobId: string }).blobId;
  };
  return { cuenta, llamar, subir };
}

/** Llamadas de administración al motor, sin pasar por el panel: para dejarlo como lo encontraría o mirar lo que guarda. */
async function jmapDelMotor(llamadas: unknown[]): Promise<any[]> {
  const r = await fetch(`${URL_MOTOR}/jmap`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${USUARIO_MOTOR}:${CLAVE_MOTOR}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], methodCalls: llamadas }),
    signal: AbortSignal.timeout(90_000),
  });
  assert.equal(r.status, 200);
  return ((await r.json()) as { methodResponses: [string, any, string][] }).methodResponses.map((m) => m[1]);
}

/**
 * Un servidor ajeno que entrega `n` mensajes a buzones que no existen, uno por
 * conexión. Sale del propio contenedor del motor, con otra IP que la de la
 * prueba: si la bloquea, la prueba sigue. Uno por segundo: el motor tarda cinco
 * en responder, admite cinco a la vez de una IP y no cuenta dos fallos que
 * coinciden en el mismo instante. Devuelve qué ha respondido a cada uno.
 */
async function entregarAInexistentes(dominio: string, n: number): Promise<{ rechazados: number; cerradas: number }> {
  const guion = `
    una() {
      exec 3<>"/dev/tcp/$1/25" && IFS= read -r -t 30 -u 3 saludo || { echo cerrada; return; }
      printf 'EHLO fuera.test\\r\\nMAIL FROM:<x@fuera.test>\\r\\nRCPT TO:<nadie%s@%s>\\r\\nQUIT\\r\\n' "$2" "$DOMINIO" >&3
      while IFS= read -r -t 30 -u 3 linea; do case "$linea" in 55*) echo rechazado; return ;; esac; done
      echo cerrada
    }
    ip=$(hostname -i); ip=\${ip%% *}
    for ((i = 1; i <= N; i++)); do una "$ip" "$i" 2>/dev/null & if ((i < N)); then sleep 1.1; fi; done
    wait`;
  const { stdout } = await promisify(execFile)('docker', ['exec', '-e', `DOMINIO=${dominio}`, '-e', `N=${n}`, CONTENEDOR, 'bash', '-c', guion]);
  const lineas = stdout.trim().split('\n');
  return { rechazados: lineas.filter((l) => l === 'rechazado').length, cerradas: lineas.filter((l) => l === 'cerrada').length };
}

/* --------------------------------- Prueba ---------------------------------- */

describe(`Panel contra un motor real (${API || 'sin motor'}${SERIE ? `, serie ${SERIE}` : ''})`, { skip: omitir }, () => {
  let ctx: TestContext;
  let clientId = '';
  let domainId = '';
  let aliasId = '';
  let apiKeyId = '';
  /** Dominios que ha creado la prueba (para cerrar sus pools SMTP al final). */
  const dominiosCreados: string[] = [];
  /** ¿Tenía ya el motor la escucha del 587 antes de los ajustes recomendados? */
  let habia587 = false;
  const ana = { id: '', email: `ana@${DOMINIO}`, password: '' };
  const beto = { id: '', email: `beto@${DOMINIO}`, password: '' };
  const app = { id: '', secret: '' };

  /** Petición del administrador con su sesión del panel. */
  async function admin(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ): Promise<LightMyRequestResponse> {
    return ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, ...(payload ? { payload } : {}) });
  }

  /** Entrada en «Mi buzón»: el panel comprueba la contraseña del titular. */
  async function miBuzon(email: string, password: string): Promise<LightMyRequestResponse> {
    return ctx.app.inject({ method: 'POST', url: '/api/portal/login', payload: { email, password } });
  }

  after(async () => {
    // Si algo falló a mitad: el pool SMTP de la clave no debe retener el
    // proceso, y el dominio de la prueba no debe quedarse en el motor.
    if (apiKeyId) forgetApiKey(apiKeyId);
    if (ctx && domainId) {
      await admin('DELETE', `/api/domains/${domainId}?confirm=${DOMINIO}`).catch(() => undefined);
    }
    for (const id of dominiosCreados) forgetTransport(`config:${id}`);
    await ctx?.app.close();
  });

  test('detección: el panel guarda el motor de Ajustes y averigua su API', async () => {
    ctx = await adminContext();
    // El motor avisa al panel de cada conexión y de cada envío (datos de
    // tráfico): aquí el panel escucha de verdad y se le nombra por la IP del
    // anfitrión en la red del contenedor.
    await ctx.app.listen({ host: '0.0.0.0', port: 0 });
    const puerta = CONTENEDOR ? puertaDelContenedor() : '127.0.0.1';
    config.traefik.panelBackend = `http://${puerta}:${(ctx.app.server.address() as AddressInfo).port}`;
    esperarOk(await admin('PUT', '/api/settings/instance', { mailHostname: NOMBRE_SERVIDOR }), 'identidad');
    // La misma ruta que Ajustes → Servidor de correo: prueba el motor y lo guarda.
    esperarOk(
      await admin('PUT', '/api/settings/engine', {
        kind: 'stalwart',
        url: URL_MOTOR,
        adminUser: USUARIO_MOTOR,
        adminPassword: CLAVE_MOTOR,
        smtpHost: HOST,
        smtpPort: PUERTOS.submission,
        smtpSecure: false,
      }),
      'motor',
    );
    const estado = esperarOk(await admin('GET', '/api/engine/status'), 'estado');
    assert.equal(estado.api, API);
    if (SERIE) {
      // Lo que Ajustes enseña de la versión: con jmap016, 0.16 o 1.x.
      assert.equal(estado.serie, SERIE);
      assert.equal(estado.engineName, NOMBRE_ESPERADO[SERIE]);
      assert.equal(await getEngine().detectSerie(), SERIE);
    }
    assert.deepEqual(estado.engine, { kind: 'stalwart', error: null });
    assert.equal(estado.hostname.expected, NOMBRE_SERVIDOR);
    // Aún sin los ajustes recomendados: el motor se anuncia con otro nombre.
    assert.notEqual(estado.hostname.running, NOMBRE_SERVIDOR);
    assert.equal(estado.recommendedApplied, false);
    // Con 0.16 el certificado lo trae el extractor de Traefik: sin ACME del motor.
    assert.equal(estado.acmeSupported, !es016);
    assert.equal(await getEngine().detectApi(), API);
    // 0.16 no trae el 587 (lo crean los ajustes recomendados); 0.15, sí.
    habia587 = !es016 || estado.extra.submission587 === true;
  });

  test('ajustes recomendados: aplicados (con reinicio en 0.16) y el 587 acepta STARTTLS', { timeout: 300_000 }, async () => {
    let aplicado = esperarOk(await admin('POST', '/api/engine/recommended'), 'ajustes recomendados');
    assert.deepEqual(aplicado.errors, []);
    assert.equal(aplicado.hostname, NOMBRE_SERVIDOR);
    if (!es016) {
      // En 0.15 todo se aplica con la recarga.
      assert.deepEqual(aplicado.restartRequired, []);
    } else if (!habia587) {
      // La escucha nueva del 587 se guarda, pero el puerto solo se abre al
      // reiniciar el contenedor: Ajustes lo dice hasta entonces.
      assert.equal(aplicado.restartRequired.length, 1, JSON.stringify(aplicado));
      const pendiente = esperarOk(await admin('GET', '/api/engine/status'), 'estado');
      assert.deepEqual(pendiente.restartRequired, aplicado.restartRequired);
      await assert.rejects(correo.ehloTrasStarttls(), 'el 587 no debe escuchar antes del reinicio');

      await reiniciarMotor();
      // El aviso desaparece solo: el motor ha arrancado de nuevo.
      const tras = esperarOk(await admin('GET', '/api/engine/status'), 'estado tras reiniciar');
      assert.deepEqual(tras.restartRequired, []);
      aplicado = esperarOk(await admin('POST', '/api/engine/recommended'), 'ajustes recomendados tras reiniciar');
      assert.deepEqual(aplicado.errors, []);
    }
    assert.deepEqual(aplicado.restartRequired, [], 'nada pendiente de reinicio');
    assert.equal(aplicado.running, NOMBRE_SERVIDOR, 'el motor ya se anuncia con el nombre de Ajustes');

    const estado = esperarOk(await admin('GET', '/api/engine/status'), 'estado');
    assert.equal(estado.recommendedApplied, true, JSON.stringify(estado));
    assert.deepEqual(estado.restartRequired, []);
    assert.equal(estado.forwardedHeaders, true);
    assert.deepEqual(estado.hostname, {
      configured: NOMBRE_SERVIDOR,
      expected: NOMBRE_SERVIDOR,
      ok: true,
      running: NOMBRE_SERVIDOR,
      runningOk: true,
      runningError: null,
    });
    if (es016) {
      assert.deepEqual(estado.extra, {
        submission587: true,
        maxAppPasswords: true,
        selfServiceBlocked: true,
        defaultDomain: true,
        logToStdout: true,
        authBanExpiry: true,
      });
      assert.ok(estado.extraChecks.every((c: { ok: boolean }) => c.ok));
    } else {
      assert.deepEqual(estado.extra, {});
    }

    // El 587 escucha y pasa a TLS: tras STARTTLS ofrece autenticación.
    const ehlo = await correo.ehloTrasStarttls();
    assert.match(ehlo, /AUTH/);
  });

  test('cliente y dominio: alta en el motor con DKIM y registros DNS para publicar', { timeout: 120_000 }, async () => {
    ({ clientId } = await createClient(ctx, { name: `Cliente e2e ${sufijo}` }));
    // Sin DNS público no se puede demostrar la propiedad: el ayudante la marca en la base.
    ({ domainId } = await createDomain(ctx, clientId, DOMINIO));
    dominiosCreados.push(domainId);
    assert.ok((await getEngine().listDirectory()).domains.includes(DOMINIO), 'el dominio existe en el motor');

    // DKIM: Ed25519 y RSA (en 0.16 los crea una tarea del motor, en segundo plano).
    type RegistroPanel = EngineDnsRecord & { required: boolean; category: string };
    const leerRegistros = async (): Promise<RegistroPanel[]> =>
      esperarOk(await admin('GET', `/api/domains/${domainId}/dns`), 'registros DNS').records;
    const dkim = <T extends EngineDnsRecord>(rs: T[]): T[] =>
      rs.filter((r) => r.type === 'TXT' && r.name.endsWith(`._domainkey.${DOMINIO}`));
    const registros = await hasta(leerRegistros, (rs) => {
      const claves = dkim(rs).map((r) => r.content);
      return claves.some((c) => c.includes('k=ed25519')) && claves.some((c) => c.includes('k=rsa'));
    });
    const claves = dkim(registros);
    assert.ok(claves.some((r) => r.content.includes('k=ed25519')), JSON.stringify(registros));
    assert.ok(claves.some((r) => r.content.includes('k=rsa')), JSON.stringify(registros));

    const mx = registros.filter((r) => r.type === 'MX');
    assert.equal(mx.length, 1, JSON.stringify(mx));
    assert.match(mx[0]!.content, new RegExp(`^\\d+ ${NOMBRE_SERVIDOR.replace(/\./g, '\\.')}$`));
    const spf = registros.find((r) => r.type === 'TXT' && r.name === DOMINIO && r.content.startsWith('v=spf1'));
    const dmarc = registros.find((r) => r.type === 'TXT' && r.name === `_dmarc.${DOMINIO}`);
    assert.ok(spf, 'falta el SPF');
    assert.match(dmarc?.content ?? '', /^v=DMARC1/);
    for (const r of [...mx, spf!, dmarc!, ...claves]) {
      assert.equal(r.category, 'obligatorio', `${r.type} ${r.name}`);
      assert.equal(r.required, true, `${r.type} ${r.name}`);
    }
    assert.ok(registros.some((r) => r.category === 'verificacion' && r.name === `_mailway.${DOMINIO}`));

    // Lo que Mailway no enruta no se pide publicar. 0.16 sí lo propone (PACC).
    assert.deepEqual(
      registros.filter((r) => ETIQUETAS_NO_PUBLICADAS.includes(etiqueta(r.name))),
      [],
    );
    if (es016) {
      const delMotor = await getEngine().getDnsRecords(DOMINIO);
      assert.ok(
        delMotor.some((r) => etiqueta(r.name) === 'ua-auto-config'),
        'el motor 0.16 propone la autoconfiguración PACC y el panel la deja fuera',
      );
    }

    // El fichero de zona para importar, con las claves reales: la RSA no cabe
    // en una cadena TXT y debe ir troceada en cadenas de 255 bytes como mucho.
    const zona = await admin('GET', `/api/domains/${domainId}/zonefile?nivel=completo`);
    assert.equal(zona.statusCode, 200, zona.body);
    assert.match(zona.body, new RegExp(`\\sMX\\s+\\d+\\s+${NOMBRE_SERVIDOR.replace(/\./g, '\\.')}\\.`));
    assert.ok(!zona.body.includes('ua-auto-config'));
    const cadenas = [...zona.body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? '');
    assert.ok(cadenas.some((c) => c.includes('k=rsa')), 'falta la clave RSA en el fichero de zona');
    for (const cadena of cadenas) assert.ok(Buffer.byteLength(cadena) <= 255, `cadena TXT de ${cadena.length} bytes`);
  });

  test('buzón: IMAP con la contraseña devuelta y comprobación en el panel con la copia local', async () => {
    // Sin contraseña en la petición: el panel genera una y la devuelve una vez.
    for (const buzon of [ana, beto]) {
      const alta = await createMailbox(ctx, domainId, buzon.email.split('@')[0]!);
      assert.equal(alta.email, buzon.email);
      assert.equal(typeof alta.password, 'string');
      buzon.id = alta.mailboxId;
      buzon.password = alta.password;
    }

    assert.equal(await correo.imapLogin(ana.email, ana.password), 'ok');
    assert.equal(await correo.imapLogin(beto.email, beto.password), 'ok');
    assert.equal(await correo.imapLogin(ana.email, `${ana.password}-no`), 'rechazado');

    // El panel guarda el mismo $6$ que recibió el motor.
    const copia = leerHashBuzon(ana.id);
    assert.ok(copia && verifySha512Crypt(ana.password, copia));
    if (!es016) assert.equal((await getEngine().readMailboxCredentials(ana.email))?.passwordHash, copia);

    // «Mi buzón» comprueba con la copia local: la correcta entra sin ninguna
    // llamada al motor; la incorrecta se rechaza sin pedirle que autentique
    // (a lo sumo, con 0.15, se lee su hash).
    const bien = await anotarLlamadasAlMotor(() => miBuzon(ana.email, ana.password));
    esperarOk(bien.resultado, 'Mi buzón con la contraseña correcta');
    assert.deepEqual(bien.llamadas, []);
    const mal = await anotarLlamadasAlMotor(() => miBuzon(ana.email, 'contraseña-equivocada'));
    assert.equal(mal.resultado.statusCode, 401, mal.resultado.body);
    assert.equal(mal.resultado.json().code, 'bad_credentials');
    assert.ok(mal.llamadas.every((n) => n === 'readMailboxCredentials'), mal.llamadas.join(', '));
  });

  test('vigilante: una vuelta contra el motor real no falla ni abre avisos', { timeout: 120_000 }, async () => {
    // En producción da una vuelta cada minuto contra el motor (salud, cola,
    // DNS de los dominios, nombre en ejecución, copia de las contraseñas…).
    // El aviso del certificado no cuenta: el del motor de prueba es autofirmado
    // (y solo se mide si su 993 está publicado en el 993 del anfitrión).
    const fallos: string[] = [];
    await runWatchdogOnce((m) => fallos.push(m));
    assert.deepEqual(fallos, []);
    assert.deepEqual(
      listAlerts({})
        .filter((a) => a.type !== 'engine_tls')
        .map((a) => `${a.type}: ${a.title}`),
      [],
    );
  });

  test('remitente propio: el motor solo deja enviar con la dirección del buzón en From y en Sender', { timeout: 300_000 }, async () => {
    // El vigilante ya lo ha aplicado (una vez por hora); aquí, otra vez, para leer su resultado.
    const aplicado = await aplicarAntispam();
    assert.ok(aplicado, 'con el motor configurado');
    assert.deepEqual(aplicado.resultado.errors, []);
    assert.equal(aplicado.estado?.senderGuard, true);
    assert.equal(aplicado.estado?.junkRetentionDays, 30);

    const enviar = async (mailFrom: string, remitente: string[], asunto: string) => {
      for (let intento = 0; ; intento++) {
        // El motor admite 5 conexiones por segundo de una misma IP (y corta
        // las demás sin saludar) y limita los envíos seguidos (4xx): se
        // espacian y, si aun así se topa con el límite, se espera y se repite.
        await esperar(1_200);
        const r = await correo
          .smtpEnviarComo({ usuario: ana.email, clave: ana.password, mailFrom, para: beto.email, remitente, asunto })
          .catch((err: Error) => {
            if (/cerrada/.test(err.message) && intento < 3) return null;
            throw err;
          });
        if (r === null) continue;
        if (r.codigo >= 400 && r.codigo < 500 && intento < 3) {
          await esperar(30_000);
          continue;
        }
        return r;
      }
    };

    const propio = `Remitente propio ${sufijo}`;
    let r = await enviar(ana.email, [`From: "Ana" <${ana.email.toUpperCase()}>`], propio);
    assert.deepEqual([r.paso, r.codigo], ['DATA', 250], r.texto);

    // Con su MAIL FROM, pero con otro remitente: otro buzón del mismo cliente,
    // una dirección de fuera, dos autores y un Sender ajeno.
    const ajeno = `Remitente ajeno ${sufijo}`;
    for (const remitente of [
      [`From: "Beto" <${beto.email}>`],
      [`From: "Banco" <avisos@banco-${sufijo}.invalid>`],
      [`From: ${ana.email}, ${beto.email}`],
      [`From: <${ana.email}>`, `Sender: <${beto.email}>`],
    ]) {
      r = await enviar(ana.email, remitente, ajeno);
      assert.deepEqual([r.paso, r.codigo], ['DATA', 550], `${remitente.join(' / ')}: ${r.texto}`);
      assert.match(r.texto, /^5\.7\.1 El remitente \(From\) tiene que ser tu propia direccion/);
    }
    // El MAIL FROM ajeno lo rechaza el propio motor (must-match-sender).
    r = await enviar(beto.email, [`From: <${beto.email}>`], ajeno);
    assert.equal(r.paso, 'MAIL', r.texto);
    assert.ok(r.codigo >= 500, r.texto);

    assert.equal(await hasta(() => correo.imapBuscar(beto.email, beto.password, propio), (n) => n > 0, 60_000), 1);
    assert.equal(await correo.imapBuscar(beto.email, beto.password, ajeno), 0, 'nada ajeno llega');
    await esperar(1_200); // Que la siguiente prueba no se tope con el límite de conexiones.
  });

  test('remitente propio por JMAP (Bulwark): la misma regla y el envío retenido', { timeout: 300_000 }, async (t) => {
    // Stalwart 0.15 no admite en JMAP direcciones sin un sufijo público
    // conocido (.test): ni identidades ni destinatarios. Un cliente con un
    // dominio de los reservados para ejemplos, bajo .com.
    const JMAP = `jmap-${sufijo}.example.com`;
    const cliente = await createClient(ctx, { name: `JMAP e2e ${sufijo}` });
    const dominio = await createDomain(ctx, cliente.clientId, JMAP);
    dominiosCreados.push(dominio.domainId);
    t.after(async () => {
      await admin('DELETE', `/api/domains/${dominio.domainId}?confirm=${JMAP}`).catch(() => undefined);
      await admin('DELETE', `/api/clients/${cliente.clientId}`).catch(() => undefined);
    });
    const eva = await createMailbox(ctx, dominio.domainId, 'eva');
    const pablo = await createMailbox(ctx, dominio.domainId, 'pablo');
    const jmap = await sesionJmap(eva.email, eva.password);
    const accountId = jmap.cuenta;

    // Solo puede tener identidades con su dirección: ni de otro cliente ni de su mismo cliente.
    const [identidadesAjenas] = await jmap.llamar([
      [
        'Identity/set',
        { accountId, create: { otro: { name: 'Beto', email: beto.email }, mismo: { name: 'Pablo', email: pablo.email } } },
        'i',
      ],
    ]);
    assert.deepEqual(Object.keys(identidadesAjenas.created ?? {}), [], JSON.stringify(identidadesAjenas));
    assert.equal(identidadesAjenas.notCreated?.otro?.type, 'invalidProperties');
    assert.equal(identidadesAjenas.notCreated?.mismo?.type, 'invalidProperties');
    // La suya: 0.16 la crea al leerlas; con 0.15 la crea el programa de correo, como Bulwark.
    const [leidas, buzones] = await jmap.llamar([
      ['Identity/get', { accountId }, 'g'],
      ['Mailbox/get', { accountId, properties: ['role'] }, 'm'],
    ]);
    let identidades = leidas;
    if (!identidades.list.some((i: { email: string }) => i.email.toLowerCase() === eva.email)) {
      [, identidades] = await jmap.llamar([
        ['Identity/set', { accountId, create: { propia: { name: 'Eva', email: eva.email } } }, 'c'],
        ['Identity/get', { accountId }, 'g'],
      ]);
    }
    assert.deepEqual(
      identidades.list.map((i: { email: string }) => i.email.toLowerCase()).filter((e: string) => e !== eva.email),
      [],
    );
    const identityId = identidades.list.find((i: { email: string }) => i.email.toLowerCase() === eva.email).id;
    const borradores = buzones.list.find((b: { role: string | null }) => b.role === 'drafts').id;

    type Envio = { creado?: { id: string }; fallo?: { type: string; description?: string } };
    /** Borrador y envío en la misma petición, como Bulwark; con `retener`, en segundos (FUTURERELEASE). */
    const enviar = async (
      asunto: string,
      opciones: { from?: string[]; sender?: string; mailFrom?: string; retener?: number; blobId?: string },
    ): Promise<Envio> => {
      const email = opciones.blobId
        ? null
        : {
            mailboxIds: { [borradores]: true },
            keywords: { $draft: true },
            from: (opciones.from ?? [eva.email]).map((e) => ({ email: e })),
            ...(opciones.sender ? { sender: [{ email: opciones.sender }] } : {}),
            to: [{ email: pablo.email }],
            subject: asunto,
            bodyValues: { t: { value: 'Hola.' } },
            textBody: [{ partId: 't', type: 'text/plain' }],
          };
      const mailFrom = opciones.mailFrom ?? eva.email;
      const envelope =
        opciones.retener || opciones.mailFrom
          ? {
              mailFrom: {
                email: mailFrom,
                ...(opciones.retener ? { parameters: { HOLDFOR: String(opciones.retener) } } : {}),
              },
              rcptTo: [{ email: pablo.email }],
            }
          : undefined;
      for (let intento = 0; ; intento++) {
        await esperar(1_200);
        const importar = { blobId: opciones.blobId, mailboxIds: { [borradores]: true }, keywords: { $draft: true } };
        const envio = { identityId, emailId: '#e', ...(envelope ? { envelope } : {}) };
        const [borrador, enviado] = await jmap.llamar([
          email
            ? ['Email/set', { accountId, create: { e: email } }, 'e']
            : ['Email/import', { accountId, emails: { e: importar } }, 'e'],
          ['EmailSubmission/set', { accountId, create: { s: envio } }, 's'],
        ]);
        assert.ok(borrador.created?.e, `borrador: ${JSON.stringify(borrador)}`);
        const fallo = enviado.notCreated?.s;
        // El límite de envíos seguidos del motor (4xx): se espera y se repite.
        if (fallo && /\b4\d\d\b/.test(fallo.description ?? '') && intento < 3) {
          await esperar(30_000);
          continue;
        }
        return { creado: enviado.created?.s, fallo };
      }
    };
    const rechazado = (r: Envio, que: string) => {
      assert.equal(r.creado, undefined, `${que}: el motor lo ha aceptado`);
      assert.equal(r.fallo?.type, 'forbiddenToSend', `${que}: ${JSON.stringify(r.fallo)}`);
      assert.match(r.fallo?.description ?? '', /550 5\.7\.1 El remitente \(From\) tiene que ser tu propia direccion/, que);
    };

    // Con su dirección (aunque sea en mayúsculas), se envía y llega.
    const propio = `JMAP propio ${sufijo}`;
    let r = await enviar(propio, { from: [eva.email.toUpperCase()] });
    assert.ok(r.creado, JSON.stringify(r.fallo));

    // Con su MAIL FROM pero otro remitente: el guion lo rechaza al crear el envío.
    const ajeno = `JMAP ajeno ${sufijo}`;
    const variantes: [string, Parameters<typeof enviar>[1]][] = [
      ['From de otro cliente', { from: [beto.email] }],
      ['From del mismo cliente', { from: [pablo.email] }],
      ['Sender ajeno', { sender: pablo.email }],
      ['From ajeno con su Sender', { from: [beto.email], sender: eva.email }],
      ['dos autores', { from: [eva.email, beto.email], sender: eva.email }],
      ['From ajeno retenido', { from: [beto.email], retener: 5 }],
    ];
    for (const [que, opciones] of variantes) rechazado(await enviar(ajeno, opciones), que);
    // Un mensaje en bruto (Email/import) no pasa por las propiedades de Email/set: dos From.
    const crudo = [
      `From: <${eva.email}>`,
      `From: <${beto.email}>`,
      `To: <${pablo.email}>`,
      `Subject: ${ajeno}`,
      `Message-ID: <${crypto.randomBytes(8).toString('hex')}@${JMAP}>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hola.',
      '',
    ].join('\r\n');
    rechazado(await enviar(ajeno, { blobId: await jmap.subir(crudo) }), 'mensaje en bruto con dos From');
    // El MAIL FROM ajeno lo rechaza el propio motor (la identidad no es suya).
    r = await enviar(ajeno, { mailFrom: pablo.email });
    assert.equal(r.creado, undefined, 'MAIL FROM ajeno');
    assert.equal(r.fallo?.type, 'forbiddenFrom', JSON.stringify(r.fallo));

    // «Deshacer envío» de Bulwark: retenido y cancelado no sale; retenido sin cancelar, sí.
    const cancelado = `JMAP cancelado ${sufijo}`;
    const retenido = `JMAP retenido ${sufijo}`;
    const undoStatus = (llamada: string, id: string) => [
      'EmailSubmission/get',
      { accountId, ids: [id], properties: ['undoStatus'] },
      llamada,
    ];
    const aCancelar = await enviar(cancelado, { retener: 10 });
    assert.ok(aCancelar.creado, JSON.stringify(aCancelar.fallo));
    const desde = Date.now();
    const id = aCancelar.creado.id;
    const [antes, cancelar, despues] = await jmap.llamar([
      undoStatus('a', id),
      ['EmailSubmission/set', { accountId, update: { [id]: { undoStatus: 'canceled' } } }, 'u'],
      undoStatus('d', id),
    ]);
    assert.equal(antes.list[0]?.undoStatus, 'pending');
    assert.ok(cancelar.updated && id in cancelar.updated, JSON.stringify(cancelar));
    assert.equal(despues.list[0]?.undoStatus, 'canceled');
    const aSoltar = await enviar(retenido, { retener: 3 });
    assert.ok(aSoltar.creado, JSON.stringify(aSoltar.fallo));
    const [soltar] = await jmap.llamar([undoStatus('s', aSoltar.creado.id)]);
    assert.equal(soltar.list[0]?.undoStatus, 'pending', 'retenido hasta que pasan sus segundos');

    assert.equal(await hasta(() => correo.imapBuscar(pablo.email, pablo.password, propio), (n) => n > 0, 60_000), 1);
    assert.equal(await hasta(() => correo.imapBuscar(pablo.email, pablo.password, retenido), (n) => n > 0, 60_000), 1);
    await esperar(Math.max(0, desde + 15_000 - Date.now())); // Pasada la retención del cancelado.
    assert.equal(await correo.imapBuscar(pablo.email, pablo.password, cancelado), 0, 'el envío cancelado no sale');
    assert.equal(await correo.imapBuscar(pablo.email, pablo.password, ajeno), 0, 'nada ajeno llega');
  });

  test('contraseña de aplicación desde el panel: IMAP y SMTP con el secreto que da el motor', async () => {
    const creada = esperarOk(
      await admin('POST', `/api/mailboxes/${ana.id}/app-passwords`, { name: 'Móvil de Ana' }),
      'contraseña de aplicación',
    );
    app.id = creada.appPassword.id;
    app.secret = creada.password;
    if (es016) {
      // 0.16 genera el secreto: el panel entrega el del motor.
      assert.match(app.secret, /^app_[A-Za-z0-9]+$/);
    } else {
      assert.match(app.secret, /^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    }
    assert.equal(await correo.imapLogin(ana.email, app.secret), 'ok');
    assert.equal(await correo.smtpLogin(465, ana.email, app.secret), 'ok');
    assert.equal(await correo.smtpLogin(587, ana.email, app.secret), 'ok');

    // En «Mi buzón» se reconoce (verificador local) pero no sirve para gestionar.
    const res = await miBuzon(ana.email, app.secret);
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(res.json().code, 'app_password_not_allowed');
  });

  test('cambio de contraseña desde el panel: la nueva entra, la antigua no y la de aplicación sigue', async () => {
    const antigua = ana.password;
    const nueva = `Nueva-${sufijo}-Clave`;
    esperarOk(await admin('POST', `/api/mailboxes/${ana.id}/password`, { password: nueva }), 'cambio de contraseña');
    ana.password = nueva;

    assert.equal(await correo.imapLogin(ana.email, nueva), 'ok');
    assert.equal(await correo.imapLogin(ana.email, antigua), 'rechazado');
    assert.equal(await correo.imapLogin(ana.email, app.secret), 'ok', 'la contraseña de aplicación sigue valiendo');
    assert.equal(await correo.smtpLogin(465, ana.email, app.secret), 'ok');

    esperarOk(await miBuzon(ana.email, nueva), 'Mi buzón con la contraseña nueva');
    const vieja = await miBuzon(ana.email, antigua);
    assert.equal(vieja.statusCode, 401, vieja.body);
    if (!es016) assert.equal((await getEngine().readMailboxCredentials(ana.email))?.passwordHash, leerHashBuzon(ana.id));
  });

  test('retirar la contraseña de aplicación: deja de valer en IMAP y SMTP', async () => {
    esperarOk(await admin('DELETE', `/api/mailboxes/${ana.id}/app-passwords/${app.id}`), 'retirada');
    assert.equal(await correo.imapLogin(ana.email, app.secret), 'rechazado');
    assert.equal(await correo.smtpLogin(465, ana.email, app.secret), 'rechazado');
    assert.equal(await correo.imapLogin(ana.email, ana.password), 'ok', 'la principal no se toca');
  });

  test('clave de API: /v1/send entrega por el puerto de envío del motor y llega por IMAP', { timeout: 120_000 }, async () => {
    const creada = esperarOk(
      await admin('POST', '/api/apikeys', { clientId, name: 'Envíos e2e', senderMailboxId: ana.id }),
      'clave de API',
    );
    apiKeyId = creada.info.id;
    const asunto = `API ${sufijo}`;
    const envio = await ctx.app.inject({
      method: 'POST',
      url: '/v1/send',
      headers: { authorization: `Bearer ${creada.key}` },
      payload: { to: beto.email, subject: asunto, text: 'Mensaje enviado por la API de envío de Mailway.' },
    });
    const enviado = esperarOk(envio, '/v1/send');
    assert.equal(enviado.status, 'sent', JSON.stringify(enviado));
    const recibidos = await hasta(() => correo.imapBuscar(beto.email, beto.password, asunto), (n) => n > 0, 60_000);
    assert.equal(recibidos, 1);

    // El motor admite diez mensajes por conexión: salen también los siguientes.
    const seguido = `Seguido ${sufijo}`;
    for (let i = 1; i <= 12; i++) {
      const otro = await ctx.app.inject({
        method: 'POST',
        url: '/v1/send',
        headers: { authorization: `Bearer ${creada.key}` },
        payload: { to: beto.email, subject: seguido, text: `Correo ${i}` },
      });
      assert.equal(esperarOk(otro, `/v1/send, correo ${i}`).status, 'sent', otro.body);
    }
    assert.equal(await hasta(() => correo.imapBuscar(beto.email, beto.password, seguido), (n) => n === 12, 60_000), 12);

    // Límite de serie del motor: 25 correos por hora desde un dominio a una misma
    // dirección. El error lo dice, y a las demás direcciones se sigue enviando.
    const { api_per_minute_limit: porMinuto } = db.prepare('SELECT api_per_minute_limit FROM plans LIMIT 1').get() as { api_per_minute_limit: number };
    db.prepare('UPDATE plans SET api_per_minute_limit = 0').run();
    try {
      const enviarA = async (to: string) =>
        esperarOk(
          await ctx.app.inject({
            method: 'POST',
            url: '/v1/send',
            headers: { authorization: `Bearer ${creada.key}` },
            payload: { to, subject: `Tope ${sufijo}`, text: 'Mismo destinatario.' },
          }),
          `/v1/send a ${to}`,
        );
      for (let i = 1; i <= 25; i++) assert.equal((await enviarA(EXTERNO)).status, 'sent', `correo ${i}`);
      const pasado = await enviarA(EXTERNO);
      assert.equal(pasado.status, 'failed');
      assert.match(pasado.error, /25 correos por hora desde un mismo dominio a una misma dirección.*452 4\.4\.5/);
      assert.equal((await enviarA(`otra-${EXTERNO}`)).status, 'sent');

      // El motor cierra sin decir nada las conexiones de una misma IP a partir de la
      // sexta en un segundo, y las webs de todos los clientes salen desde la del panel.
      const claves: string[] = [];
      for (let i = 1; i <= 24; i++) {
        claves.push(esperarOk(await admin('POST', '/api/apikeys', { clientId, name: `Ráfaga ${i}`, senderMailboxId: ana.id }), 'clave de API').key);
      }
      const aLaVez = await Promise.all(
        claves.map((clave, i) =>
          ctx.app.inject({
            method: 'POST',
            url: '/v1/send',
            headers: { authorization: `Bearer ${clave}` },
            payload: { to: `rafaga-${i}-${EXTERNO}`, subject: `Ráfaga ${sufijo}`, text: 'Todas las webs a la vez.' },
          }),
        ),
      );
      assert.deepEqual(aLaVez.map((r) => r.json().error).filter(Boolean), []);
      assert.ok(aLaVez.every((r) => r.json().status === 'sent'));
    } finally {
      db.prepare('UPDATE plans SET api_per_minute_limit = ?').run(porMinuto);
    }

    // La credencial SMTP interna de la clave es una contraseña de aplicación
    // del remitente: al revocar la clave deja de valer en el motor.
    const fila = db.prepare('SELECT smtp_password_enc FROM api_keys WHERE id = ?').get(apiKeyId) as {
      smtp_password_enc: string;
    };
    const interna = parseSmtpCredentials(fila.smtp_password_enc).plain;
    await new Promise((r) => setTimeout(r, 1000)); // las conexiones de la prueba cuentan para el mismo límite
    assert.equal(await correo.smtpLogin(587, ana.email, interna), 'ok');
    esperarOk(await admin('DELETE', `/api/apikeys/${apiKeyId}`), 'revocar la clave');
    assert.equal(await correo.smtpLogin(587, ana.email, interna), 'rechazado');
  });

  test('datos de tráfico: el motor cuenta quién se conecta y quién envía, sin el asunto', { timeout: 120_000 }, async () => {
    const aviso = await aplicarAvisoTrafico();
    assert.deepEqual(aviso?.errors, []);
    assert.equal(aviso?.supported, es016);
    if (!es016) return;
    assert.equal(avisoAlDia(), true);
    assert.equal((await aplicarAvisoTrafico())?.changed, false, 'repetirlo no escribe nada');

    const asunto = `Trafico ${sufijo}`;
    dbTrafico.exec('DELETE FROM envios; DELETE FROM conexiones');
    const salida = await correo.smtpEnviarComo({
      usuario: ana.email,
      clave: ana.password,
      mailFrom: ana.email,
      remitente: [`From: <${ana.email}>`],
      para: beto.email,
      asunto,
    });
    assert.equal(salida.codigo, 250, salida.texto);
    assert.equal(await correo.imapLogin(beto.email, beto.password), 'ok');
    const envio = await hasta(
      async () =>
        dbTrafico.prepare('SELECT * FROM envios WHERE usuario = ? ORDER BY fecha DESC').get(ana.email) as Record<string, unknown> | undefined,
      Boolean,
    );
    assert.equal(envio?.remitente, ana.email);
    assert.deepEqual(JSON.parse(String(envio?.destinatarios)), [beto.email]);
    assert.ok(envio?.ip);
    // La desconexión llega después: cierra la conexión abierta.
    const deBeto = await hasta(
      async () => ({
        fila: dbTrafico.prepare("SELECT * FROM conexiones WHERE usuario = ? AND protocolo = 'imap'").get(beto.email) as Record<string, number> | undefined,
        abiertas: (dbTrafico.prepare('SELECT COUNT(*) AS n FROM abiertas').get() as { n: number }).n,
      }),
      (v) => Boolean(v.fila) && v.abiertas === 0,
    );
    assert.ok(deBeto.fila!.fin! >= deBeto.fila!.inicio!);
    assert.equal(deBeto.abiertas, 0);
    for (const tabla of ['conexiones', 'envios', 'abiertas', 'vistos']) {
      assert.doesNotMatch(JSON.stringify(dbTrafico.prepare(`SELECT * FROM ${tabla}`).all()), new RegExp(asunto));
    }
  });

  test('límite de envío por buzón: el motor corta al llegar al tope del plan, por SMTP, JMAP y la API', { timeout: 300_000 }, async (t) => {
    // Sin esto, un buzón que entra con su contraseña (o con una de
    // aplicación) enviaba sin tope: la cuota era solo de la API. Dominios
    // bajo .example.com: 0.15 no admite en JMAP direcciones .test.
    const LIMITADO = `limite-${sufijo}.example.com`;
    const HOLGADO = `holgado-${sufijo}.example.com`;
    const plan = esperarOk(
      await admin('POST', '/api/plans', {
        name: `Límite e2e ${sufijo}`,
        maxDomains: 1,
        maxMailboxes: 5,
        maxAliases: 5,
        mailboxQuotaMb: 256,
        apiDailyLimit: 2,
        apiPerMinuteLimit: 10,
        smtpDailyLimit: 3,
      }),
      'plan con el límite de envío',
    ).plan;
    const limitado = await createClient(ctx, { name: `Límite e2e ${sufijo}` });
    esperarOk(await admin('PATCH', `/api/clients/${limitado.clientId}`, { planId: plan.id }), 'plan del cliente');
    // Otro cliente, con el primer plan de la instancia (1000 más su cupo de API).
    const holgado = await createClient(ctx, { name: `Holgado e2e ${sufijo}` });
    const dLimitado = await createDomain(ctx, limitado.clientId, LIMITADO);
    const dHolgado = await createDomain(ctx, holgado.clientId, HOLGADO);
    dominiosCreados.push(dLimitado.domainId, dHolgado.domainId);
    let claveApi = '';
    t.after(async () => {
      if (claveApi) forgetApiKey(claveApi);
      await admin('DELETE', `/api/domains/${dLimitado.domainId}?confirm=${LIMITADO}`).catch(() => undefined);
      await admin('DELETE', `/api/domains/${dHolgado.domainId}?confirm=${HOLGADO}`).catch(() => undefined);
      await admin('DELETE', `/api/clients/${limitado.clientId}`).catch(() => undefined);
      await admin('DELETE', `/api/clients/${holgado.clientId}`).catch(() => undefined);
      await admin('DELETE', `/api/plans/${plan.id}`).catch(() => undefined);
      await esperarLimiteEnvio();
    });
    const lia = await createMailbox(ctx, dLimitado.domainId, 'lia');
    const teo = await createMailbox(ctx, dLimitado.domainId, 'teo');
    const sol = await createMailbox(ctx, dHolgado.domainId, 'sol');

    // Las altas lo llevan al motor en segundo plano: se espera a que lo tenga.
    await esperarLimiteEnvio();
    assert.equal(limiteEnvioAlDia(), true, JSON.stringify(estadoLimiteEnvio()));
    assert.equal(limitesDeseados().domains[LIMITADO], 5, '3 del plan más los 2 del cupo de la API');

    const fuera = (n: number) =>
      Array.from({ length: n }, (_, i) => `d${i}-${crypto.randomBytes(3).toString('hex')}@externo-${sufijo}.example.org`);
    /** Respuesta del motor a cada RCPT TO de una conexión nueva. */
    const destinatarios = (usuario: string, clave: string, n: number) =>
      correo.smtpDestinatarios({ usuario, clave, destinatarios: fuera(n) });
    const codigos = async (usuario: string, clave: string, n: number) =>
      (await destinatarios(usuario, clave, n)).map((r) => r.codigo);

    // Cinco destinatarios; a partir del sexto, un rechazo temporal.
    const primera = await destinatarios(lia.email, lia.password, 7);
    assert.deepEqual(primera.map((r) => r.codigo), [250, 250, 250, 250, 250, 452, 452], JSON.stringify(primera));
    assert.match(primera[5]!.texto, /4\.4\.5 Rate limit exceeded/);
    // El contador es del buzón, no de la conexión ni de la credencial.
    assert.deepEqual(await codigos(lia.email, lia.password, 1), [452], 'otra conexión');
    const deAplicacion = esperarOk(
      await admin('POST', `/api/mailboxes/${lia.mailboxId}/app-passwords`, { name: 'Límite e2e' }),
      'contraseña de aplicación',
    ).password as string;
    assert.deepEqual(await codigos(lia.email, deAplicacion, 1), [452], 'con una contraseña de aplicación');

    // Por JMAP (Bulwark) el motor aplica el mismo contador: el envío no sale.
    const jmap = await sesionJmap(lia.email, lia.password);
    const accountId = jmap.cuenta;
    const [leidas, buzones] = await jmap.llamar([
      ['Identity/get', { accountId }, 'g'],
      ['Mailbox/get', { accountId, properties: ['role'] }, 'm'],
    ]);
    let identityId = leidas.list.find((i: { email: string }) => i.email.toLowerCase() === lia.email)?.id as string | undefined;
    if (!identityId) {
      const [creada] = await jmap.llamar([['Identity/set', { accountId, create: { propia: { name: 'Lia', email: lia.email } } }, 'c']]);
      identityId = creada.created?.propia?.id;
    }
    assert.ok(identityId, 'identidad JMAP de lia');
    const borradores = buzones.list.find((b: { role: string | null }) => b.role === 'drafts').id;
    const [destinoJmap] = fuera(1);
    const [borrador, envioJmap] = await jmap.llamar([
      [
        'Email/set',
        {
          accountId,
          create: {
            e: {
              mailboxIds: { [borradores]: true },
              keywords: { $draft: true },
              from: [{ email: lia.email }],
              to: [{ email: destinoJmap }],
              subject: `Límite JMAP ${sufijo}`,
              bodyValues: { t: { value: 'Hola.' } },
              textBody: [{ partId: 't', type: 'text/plain' }],
            },
          },
        },
        'e',
      ],
      ['EmailSubmission/set', { accountId, create: { s: { identityId, emailId: '#e' } } }, 's'],
    ]);
    assert.ok(borrador.created?.e, `borrador JMAP: ${JSON.stringify(borrador)}`);
    // El motor crea el envío y apunta en él el rechazo de cada destinatario
    // (o lo rechaza entero): en los dos casos con el 452 del limitador.
    let rechazoJmap = JSON.stringify(envioJmap.notCreated?.s ?? null);
    if (envioJmap.created?.s) {
      const [estado] = await jmap.llamar([
        ['EmailSubmission/get', { accountId, ids: [envioJmap.created.s.id], properties: ['deliveryStatus'] }, 'g'],
      ]);
      const entrega = estado.list[0]?.deliveryStatus?.[destinoJmap!];
      assert.equal(entrega?.delivered, 'no', JSON.stringify(estado.list[0]));
      rechazoJmap = String(entrega?.smtpReply);
    }
    assert.match(rechazoJmap, /452 4\.4\.5/, 'el envío por JMAP también se queda en el tope');

    // La API se autentica como el buzón: si este ya gastó su tope por SMTP,
    // el motor la rechaza igual y la respuesta dice por qué.
    const clave = esperarOk(
      await admin('POST', '/api/apikeys', { clientId: limitado.clientId, name: 'Límite e2e', senderMailboxId: lia.mailboxId }),
      'clave de API',
    );
    claveApi = clave.info.id;
    const porApi = esperarOk(
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/send',
        headers: { authorization: `Bearer ${clave.key}` },
        payload: { to: teo.email, subject: `Límite API ${sufijo}`, text: 'No debe salir.' },
      }),
      '/v1/send con el tope gastado',
    );
    assert.equal(porApi.status, 'failed', JSON.stringify(porApi));
    assert.match(porApi.error, /ha alcanzado uno de sus límites de envío/);

    // Cada buzón tiene su contador, y el de otro cliente va con su plan.
    assert.deepEqual(await codigos(teo.email, teo.password, 2), [250, 250], 'otro buzón del mismo dominio');
    assert.deepEqual(await codigos(sol.email, sol.password, 8), Array(8).fill(250), 'un buzón de otro plan');

    // El correo que ENTRA no se autentica: el límite no lo toca.
    for (let i = 0; i < 7; i++) {
      await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: lia.email, asunto: `Entrante ${i} ${sufijo}` });
    }

    // Subir el plan vale en cuanto se concilia: 6 + 2 = 8 destinatarios.
    esperarOk(await admin('PATCH', `/api/plans/${plan.id}`, { smtpDailyLimit: 6 }), 'subir el plan');
    await esperarLimiteEnvio();
    assert.equal(limiteEnvioAlDia(), true, JSON.stringify(estadoLimiteEnvio()));
    assert.deepEqual(await codigos(lia.email, lia.password, 9), [...Array(8).fill(250), 452]);

    // El motor tiene exactamente lo que pide la base: repetirlo no escribe nada.
    assert.equal((await aplicarLimiteEnvio())?.changed, false);
  });

  test('correo «Configura tu correo»: sale de la cuenta oculta configuration@ y llega por IMAP', { timeout: 120_000 }, async () => {
    // A otra dirección del titular (aquí, el buzón de beto), sin contraseña en
    // el enlace para no cambiar la de ana.
    const envio = esperarOk(
      await admin('POST', `/api/mailboxes/${ana.id}/setup-email`, { to: beto.email, includePassword: false }),
      'correo de configuración',
    );
    assert.equal(envio.sent.status, 'sent');
    assert.ok(
      (await getEngine().listDirectory()).accounts.includes(`configuration@${DOMINIO}`),
      'la cuenta remitente existe en el motor',
    );
    const recibidos = await hasta(
      () => correo.imapBuscar(beto.email, beto.password, `Configura tu correo ${ana.email}`),
      (n) => n > 0,
      60_000,
    );
    assert.equal(recibidos, 1);
  });

  test('alias con destino interno y externo: lo que llega por el 25 entra en el buzón', { timeout: 120_000 }, async () => {
    const alta = esperarOk(
      await admin('POST', '/api/aliases', { domainId, localPart: 'ventas', destinations: [ana.email, EXTERNO] }),
      'alta del alias',
    );
    aliasId = alta.id;
    assert.deepEqual(alta.alias.externalDestinations, [EXTERNO]);
    assert.ok((await getEngine().listDirectory()).lists.includes(ALIAS), 'el alias existe en el motor');

    const asunto = `Alias ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: ALIAS, asunto });
    const recibidos = await hasta(() => correo.imapBuscar(ana.email, ana.password, asunto), (n) => n > 0, 60_000);
    assert.equal(recibidos, 1);
  });

  test(
    'recogida: lo que llega a una dirección que no existe entra en el buzón elegido y, al quitarla, se rechaza',
    { skip: es016 ? false : 'Stalwart 0.15 no tiene recogida', timeout: 180_000 },
    async () => {
      const asunto = `Recogida ${sufijo}`;
      esperarOk(await admin('PUT', `/api/domains/${domainId}/recogida`, { mailboxId: ana.id }), 'poner la recogida');
      await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: `no-existe-${sufijo}@${DOMINIO}`, asunto });
      assert.equal(await hasta(() => correo.imapBuscar(ana.email, ana.password, asunto), (n) => n > 0, 60_000), 1);

      esperarOk(await admin('PUT', `/api/domains/${domainId}/recogida`, { mailboxId: null }), 'quitar la recogida');
      await assert.rejects(
        correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: `tampoco-${sufijo}@${DOMINIO}`, asunto }),
        /SMTP rechaza el destinatario: 550/,
      );
    },
  );

  test('informes automáticos: el que llega a postmaster@ se queda en el motor; un mensaje normal llega a su destino', { timeout: 180_000 }, async () => {
    const POSTMASTER = `postmaster@${DOMINIO}`;
    esperarOk(
      await admin('PUT', `/api/domains/${domainId}/essential-addresses`, { destinations: [ana.email] }),
      'postmaster@ y abuse@',
    );
    assert.ok((await getEngine().listDirectory()).lists.includes(POSTMASTER), 'postmaster@ existe en el motor');

    // El vigilante ya lo ha aplicado (una vez por hora); aquí, otra vez, para leer su resultado.
    const aplicado = await aplicarAntispam();
    assert.ok(aplicado, 'con el motor configurado');
    assert.deepEqual(aplicado.resultado.errors, []);
    // 0.15 no distingue un informe de un mensaje normal: no los retiene (engine/informes.ts).
    assert.equal(aplicado.estado?.reportsHeld, es016 ? true : null);

    // Un informe agregado de DMARC como los que envía cada día un proveedor grande.
    const ahora = Math.floor(Date.now() / 1000);
    const informe = `Report domain: ${DOMINIO} Submitter: externo-${sufijo}.invalid`;
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<feedback>',
      `  <report_metadata><org_name>externo-${sufijo}.invalid</org_name><email>${REMITENTE_EXTERNO}</email>`,
      `    <report_id>${sufijo}</report_id><date_range><begin>${ahora - 86_400}</begin><end>${ahora}</end></date_range></report_metadata>`,
      `  <policy_published><domain>${DOMINIO}</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><sp>none</sp><pct>100</pct></policy_published>`,
      '  <record><row><source_ip>192.0.2.10</source_ip><count>1</count>',
      '    <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row>',
      `    <identifiers><header_from>${DOMINIO}</header_from></identifiers>`,
      `    <auth_results><spf><domain>${DOMINIO}</domain><result>pass</result></spf></auth_results></record>`,
      '</feedback>',
    ].join('\n');
    await correo.smtpEntregar({
      de: REMITENTE_EXTERNO,
      para: POSTMASTER,
      asunto: informe,
      adjunto: { nombre: `externo-${sufijo}.invalid!${DOMINIO}!${ahora - 86_400}!${ahora}.xml`, tipo: 'text/xml', contenido: xml },
    });
    // El normal va después: cuando ha llegado, el informe ya habría tenido tiempo de llegar.
    const normal = `Para postmaster ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: POSTMASTER, asunto: normal });
    assert.equal(
      await hasta(() => correo.imapBuscar(ana.email, ana.password, normal), (n) => n > 0, 60_000),
      1,
      'lo que escribe una persona a postmaster@ llega a quien eligió el cliente',
    );
    if (es016) {
      await esperar(5_000);
      assert.equal(await correo.imapBuscar(ana.email, ana.password, informe), 0, 'el informe no llega a ningún buzón');
    } else {
      assert.equal(
        await hasta(() => correo.imapBuscar(ana.email, ana.password, informe), (n) => n > 0, 60_000),
        1,
        'con 0.15 el informe se sigue entregando',
      );
    }
  });

  test('suspensión del buzón y del cliente: el motor deja de aceptar sus contraseñas, pero no su correo', { timeout: 120_000 }, async () => {
    // La suspensión corta también las contraseñas de aplicación (dispositivos).
    const tableta = esperarOk(
      await admin('POST', `/api/mailboxes/${beto.id}/app-passwords`, { name: 'Tableta' }),
      'contraseña de aplicación',
    ).password as string;
    assert.equal(await correo.imapLogin(beto.email, tableta), 'ok');

    esperarOk(await admin('PATCH', `/api/mailboxes/${beto.id}`, { status: 'suspended' }), 'suspender el buzón');
    assert.equal(await correo.imapLogin(beto.email, beto.password), 'rechazado');
    assert.equal(await correo.imapLogin(beto.email, tableta), 'rechazado');
    assert.equal(await correo.smtpLogin(465, beto.email, tableta), 'rechazado');
    assert.equal(await correo.imapLogin(ana.email, ana.password), 'ok', 'los demás buzones siguen');
    // Suspendido no entra, pero el correo le sigue llegando (no rebota).
    const asunto = `Suspendido ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: beto.email, asunto });

    // Con el cliente suspendido no entra nadie; al reactivarlo, el buzón que
    // ya estaba suspendido por su cuenta sigue suspendido.
    const suspendido = esperarOk(await admin('PATCH', `/api/clients/${clientId}`, { suspended: true }), 'suspender el cliente');
    assert.deepEqual(suspendido.suspension, { updated: 1, skipped: 1, failed: [] });
    assert.equal(await correo.imapLogin(ana.email, ana.password), 'rechazado');
    const reactivado = esperarOk(await admin('PATCH', `/api/clients/${clientId}`, { suspended: false }), 'reactivar el cliente');
    assert.deepEqual(reactivado.suspension, { updated: 1, skipped: 1, failed: [] });
    assert.equal(await correo.imapLogin(ana.email, ana.password), 'ok');
    // Suspender y reactivar no la saca del alias: con «set roles», Stalwart
    // 0.15.5 sacaba al buzón de todas sus listas.
    const asuntoAlias = `Alias tras suspender ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: ALIAS, asunto: asuntoAlias });
    assert.equal(
      await hasta(() => correo.imapBuscar(ana.email, ana.password, asuntoAlias), (n) => n > 0, 60_000),
      1,
      'el correo del alias sigue llegando a ana',
    );
    assert.equal(await correo.imapLogin(beto.email, beto.password), 'rechazado', 'beto sigue suspendido');

    esperarOk(await admin('PATCH', `/api/mailboxes/${beto.id}`, { status: 'active' }), 'reactivar el buzón');
    assert.equal(await correo.imapLogin(beto.email, beto.password), 'ok');
    assert.equal(await correo.imapLogin(beto.email, tableta), 'ok');
    const recibidos = await hasta(() => correo.imapBuscar(beto.email, beto.password, asunto), (n) => n > 0, 60_000);
    assert.equal(recibidos, 1, 'el correo que llegó mientras estaba suspendido está en el buzón');
  });

  test('recepción cerrada: quien escribe recibe el error al momento, sin bloquear su IP, y al reactivar vuelve a llegar', { timeout: 300_000 }, async () => {
    esperarOk(await admin('PATCH', `/api/clients/${clientId}`, { suspended: true }), 'suspender el cliente');
    const cerrado = esperarOk(await admin('PATCH', `/api/clients/${clientId}`, { receptionClosed: true }), 'cerrar la recepción');
    assert.deepEqual(cerrado.reception, { applied: true, error: null });

    const asunto = `Cerrado ${sufijo}`;
    const rechaza = (para: string) =>
      assert.rejects(correo.smtpEntregar({ de: REMITENTE_EXTERNO, para, asunto }), /SMTP rechaza el destinatario: 550 5\.2\.1 /, para);
    // El buzón, un alias, el dominio en mayúsculas y una dirección que no existe: el mismo rechazo.
    for (const para of [ana.email, ALIAS, ana.email.toUpperCase(), `nadie@${DOMINIO}`]) await rechaza(para);
    // Más de los 35 destinatarios fallidos al día con los que Stalwart bloquea una IP para siempre.
    for (let i = 0; i < 36; i++) await rechaza(ana.email);

    const abierto = esperarOk(await admin('PATCH', `/api/clients/${clientId}`, { suspended: false }), 'reactivar el cliente');
    assert.deepEqual(abierto.reception, { applied: true, error: null });
    assert.equal(abierto.client.receptionClosedAt, null);
    assert.equal(await correo.imapLogin(ana.email, ana.password), 'ok');
    const despues = `Reabierto ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: ana.email, asunto: despues });
    assert.equal(await hasta(() => correo.imapBuscar(ana.email, ana.password, despues), (n) => n > 0, 60_000), 1);
    assert.equal(await correo.imapBuscar(ana.email, ana.password, asunto), 0, 'lo rechazado no ha entrado');
  });

  test('bloqueos automáticos: 36 mensajes a buzones que no existen cierran la IP para siempre; con Mailway, una hora', { skip: es016 ? false : 'Stalwart 0.15 no sabe poner fecha de fin a un bloqueo', timeout: 400_000 }, async (t) => {
    const recargar = (tipo: string) => ['x:Action/set', { create: { r: { '@type': tipo } } }, tipo];
    const bloqueos = async () =>
      (await jmapDelMotor([['x:BlockedIp/get', { ids: null }, 'b']]))[0].list as { id: string; reason: string; createdAt: string; expiresAt: string | null }[];
    // La red de Docker entera está exenta en esta prueba (env-real.ts): aquí, solo la dirección desde la que llega.
    const [redes] = await jmapDelMotor([['x:AllowedIp/get', { ids: null }, 'a']]);
    const exentas = (redes.list as { id: string; address: string }[]).filter((r) => r.address.startsWith('172.'));
    t.after(async () => {
      const ids = (await bloqueos()).map((b) => b.id);
      await jmapDelMotor([
        ['x:AllowedIp/set', { create: Object.fromEntries(exentas.map((r, i) => [`r${i}`, { address: r.address }])) }, 'a'],
        ['x:BlockedIp/set', { destroy: ids }, 'b'],
        recargar('ReloadSettings'),
        recargar('ReloadBlockedIps'),
      ]);
    });
    // Como un motor recién instalado, o de antes de este cambio.
    await jmapDelMotor([
      ['x:AllowedIp/set', { create: { p: { address: puertaDelContenedor() } }, destroy: exentas.map((r) => r.id) }, 'a'],
      ['x:Security/set', { update: { singleton: Object.fromEntries(PERIODOS_BLOQUEO.map((p) => [p, null])) } }, 's'],
      recargar('ReloadSettings'),
    ]);

    await entregarAInexistentes(DOMINIO, 40);
    const [sinFin] = await bloqueos();
    assert.deepEqual([sinFin?.reason, sinFin?.expiresAt], ['rcptToFailure', null]);
    assert.deepEqual(await entregarAInexistentes(DOMINIO, 1), { rechazados: 0, cerradas: 1 }, 'ya no se le deja ni conectar');

    assert.equal((await aplicarCaducidadBloqueos())?.lifted, 1);
    assert.deepEqual(await bloqueos(), []);
    assert.deepEqual(await entregarAInexistentes(DOMINIO, 1), { rechazados: 1, cerradas: 0 }, 'vuelve a conectar, sin reiniciar el motor');

    // El umbral sigue frenando a quien prueba direcciones, pero el bloqueo nuevo tiene fecha de fin.
    await entregarAInexistentes(DOMINIO, 40);
    // El motor anota el bloqueo después de responder: se espera a verlo antes de probar la conexión.
    const [conFin] = await hasta(bloqueos, (lista) => lista.length > 0, 30_000);
    assert.equal(conFin?.reason, 'rcptToFailure');
    assert.equal(Date.parse(conFin!.expiresAt!) - Date.parse(conFin!.createdAt), 3_600_000);
    assert.deepEqual(await entregarAInexistentes(DOMINIO, 1), { rechazados: 0, cerradas: 1 });
    assert.equal((await aplicarCaducidadBloqueos())?.changed, false, 'el que caduca se deja estar');
    assert.equal((await bloqueos()).length, 1);
  });

  test('buzón sin copia local del hash: de 0.15 se recupera; con 0.16, restableciendo la contraseña', async () => {
    if (!es016) {
      // Un buzón sin copia local (anterior a la copia, o con otra clave maestra).
      db.prepare('DELETE FROM credenciales_buzon WHERE mailbox_id = ?').run(beto.id);
      assert.equal(leerHashBuzon(beto.id), null);
      assert.equal((await estadoCambioMotor()).buzones.sinHash, 1);

      // Lo mismo que `node server/dist/tools/motor.js capturar`.
      const captura = await capturarParaMigrar();
      assert.equal(captura.ok, true, captura.error);
      assert.equal(captura.capturados, 1);
      assert.deepEqual(captura.fallidos, []);
      const copia = leerHashBuzon(beto.id);
      assert.equal(copia, (await getEngine().readMailboxCredentials(beto.email))?.passwordHash);
      assert.ok(copia && verifySha512Crypt(beto.password, copia));
      assert.equal((await estadoCambioMotor()).buzones.sinHash, 0);

      // «Mi buzón» vuelve a comprobar con la copia, sin preguntar al motor.
      const entrada = await anotarLlamadasAlMotor(() => miBuzon(beto.email, beto.password));
      esperarOk(entrada.resultado, 'Mi buzón tras la copia');
      assert.deepEqual(entrada.llamadas, []);
    } else {
      const antes = leerHashBuzon(beto.id);
      const captura = await capturarParaMigrar();
      assert.equal(captura.ok, false);
      assert.match(captura.error ?? '', /solo se pueden copiar de Stalwart 0\.15/);
      assert.equal(leerHashBuzon(beto.id), antes, 'la copia local no se toca');

      // Sin copia, el panel no puede comprobar la contraseña (0.16 no da el
      // hash y nunca se le pide que autentique), aunque el motor la acepte.
      db.prepare('DELETE FROM credenciales_buzon WHERE mailbox_id = ?').run(beto.id);
      const sinCopia = await miBuzon(beto.email, beto.password);
      assert.equal(sinCopia.statusCode, 409, sinCopia.body);
      assert.equal(sinCopia.json().code, 'password_unverifiable');
      assert.equal(await correo.imapLogin(beto.email, beto.password), 'ok');

      // Lo que se indica al titular: restablecer la contraseña desde el panel.
      const restablecida = esperarOk(await admin('POST', `/api/mailboxes/${beto.id}/password`), 'restablecer');
      beto.password = restablecida.password;
      esperarOk(await miBuzon(beto.email, beto.password), 'Mi buzón tras restablecer');
      assert.equal(await correo.imapLogin(beto.email, beto.password), 'ok');
    }
  });

  test('cambio de dominio de punta a punta: pre-recepción, pasar, actualizar el usuario y baja', { timeout: 240_000 }, async (t) => {
    const VIEJO = `cdv-${sufijo}.test`;
    const NUEVO = `cdn-${sufijo}.test`;
    const cliente = await createClient(ctx, { name: `Cambio e2e ${sufijo}` });
    esperarOk(await admin('PATCH', `/api/clients/${cliente.clientId}`, { planId: 'plan_agencia' }), 'plan con dos dominios');
    const viejo = await createDomain(ctx, cliente.clientId, VIEJO);
    dominiosCreados.push(viejo.domainId);
    const eva = await createMailbox(ctx, viejo.domainId, 'eva');
    esperarOk(await admin('POST', '/api/aliases', { domainId: viejo.domainId, localPart: 'info', destinations: [eva.email] }), 'alias');
    const evaN = `eva@${NUEVO}`;

    // Preparar: el dominio nuevo pasa a existir y cada dirección recibe también la nueva.
    const creado = await crearCambioDeDominio(ctx, viejo.domainId, NUEVO);
    assert.equal(creado.statusCode, 201, creado.body);
    const toId = creado.vista.hacia.domainId!;
    dominiosCreados.push(toId);
    marcarDnsActivo(toId);
    const listo = esperarOk(await admin('POST', `/api/domain-migrations/${creado.vista.id}/check`, {}), 'comprobar');
    assert.equal(listo.estado, 'listo', JSON.stringify(listo.compuertas));
    assert.ok((await getEngine().listDirectory()).domains.includes(NUEVO), 'el dominio nuevo existe en el motor');
    const antes = `Antes de pasar ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: evaN, asunto: antes });
    assert.equal(await hasta(() => correo.imapBuscar(eva.email, eva.password, antes), (n) => n > 0, 60_000), 1);

    // Pasar: el buzón y el alias ya son de NUEVO; Eva sigue entrando con su usuario.
    const pasado = esperarOk(await admin('POST', `/api/domain-migrations/${creado.vista.id}/switch`, {}), 'pasar');
    assert.equal(pasado.estado, 'pasado');
    assert.equal(await correo.imapLogin(eva.email, eva.password), 'ok');
    const alAlias = `Al alias nuevo ${sufijo}`;
    await correo.smtpEntregar({ de: REMITENTE_EXTERNO, para: `info@${NUEVO}`, asunto: alAlias });
    assert.equal(await hasta(() => correo.imapBuscar(eva.email, eva.password, alAlias), (n) => n > 0, 60_000), 1);

    // Actualizar el usuario: entra con la dirección nueva, con el mismo correo y contraseña.
    esperarOk(await admin('POST', `/api/mailboxes/${eva.mailboxId}/login-update`, {}), 'actualizar el usuario');
    assert.equal(await correo.imapLogin(evaN, eva.password), 'ok');
    assert.equal(await correo.imapBuscar(evaN, eva.password, antes), 1, 'el correo sigue en el buzón');
    esperarOk(await miBuzon(evaN, eva.password), 'Mi buzón con la dirección nueva');

    // Baja: con el MX de VIEJO ya en otro proveedor.
    instalarDnsFalso(t, {
      mx: { [VIEJO]: [{ priority: 10, exchange: 'mx.otro-proveedor.test' }] },
      a: { 'mx.otro-proveedor.test': ['198.51.100.7'] },
    });
    const baja = esperarOk(
      await admin('POST', `/api/domain-migrations/${creado.vista.id}/retire`, { confirm: VIEJO }),
      'dar de baja',
    );
    assert.equal(baja.estado, 'dado_de_baja');
    const directorio = await getEngine().listDirectory();
    assert.ok(!directorio.domains.includes(VIEJO), 'el dominio anterior sigue en el motor');
    assert.equal((await getEngine().getPrincipal(evaN))?.emails.join(','), evaN);
    assert.equal((await getEngine().getPrincipal(`info@${NUEVO}`))?.emails.join(','), `info@${NUEVO}`);
    assert.equal(await correo.imapLogin(evaN, eva.password), 'ok');

    esperarOk(await admin('DELETE', `/api/domains/${toId}?confirm=${NUEVO}`), 'borrar el dominio nuevo');
    esperarOk(await admin('DELETE', `/api/clients/${cliente.clientId}`), 'borrar el cliente');
  });

  test('descarga del correo: cada mensaje, por carpetas, con una contraseña temporal que después no vale', { timeout: 300_000 }, async () => {
    const cuantos = Number(process.env.MAILWAY_TEST_DESCARGA_MENSAJES || 1_200);
    const dana = await createMailbox(ctx, domainId, 'dana');
    const { cuenta, llamar, subir } = await sesionJmap(dana.email, dana.password);
    const [{ created }] = await llamar([
      ['Mailbox/set', { accountId: cuenta, create: { c: { name: 'Clientes' }, h: { name: '2025/26', parentId: '#c' } } }, 'm'],
    ]);
    const [{ list }] = await llamar([['Mailbox/get', { accountId: cuenta, ids: null, properties: ['id', 'role'] }, 'g']]);
    const entrada = (list as { id: string; role: string | null }[]).find((c) => c.role === 'inbox')!.id;
    const raro = 'Subject: =?utf-8?B?w5E=?=\r\nX-Prueba: raro\r\n\r\nFrom aqu\u00ed\r\n>From all\u00ed\r\n';
    // Más de 512 KB: se pide aparte y según se envía.
    const grande = `Subject: Grande\r\nX-Prueba: grande\r\n\r\n${`${'x'.repeat(70)}\r\n`.repeat(20_000)}`;
    const importar = async (mensajes: { texto: string; carpeta: string; keywords?: Record<string, boolean> }[]) => {
      const emails: Record<string, unknown> = {};
      for (const [i, m] of mensajes.entries()) {
        emails[`e${i}`] = { blobId: await subir(m.texto), mailboxIds: { [m.carpeta]: true }, keywords: m.keywords ?? {}, receivedAt: '2025-03-04T05:06:07Z' };
      }
      const [r] = await llamar([['Email/import', { accountId: cuenta, emails }, 'i']]);
      assert.equal(Object.keys(r.created ?? {}).length, mensajes.length, JSON.stringify(r.notCreated ?? r));
    };
    await importar([
      { texto: raro, carpeta: created.h.id, keywords: { $seen: true, $flagged: true } },
      { texto: grande, carpeta: created.c.id },
    ]);
    // Muchos con el mismo contenido subido una vez: solo importa cuántos salen.
    const blob = await subir(`Subject: Uno de muchos\r\nX-Prueba: muchos\r\n\r\n${'Hola.\r\n'.repeat(300)}`);
    for (let n = 0; n < cuantos; n += 100) {
      const emails = Object.fromEntries(
        Array.from({ length: Math.min(100, cuantos - n) }, (_, i) => [
          `e${i}`,
          { blobId: blob, mailboxIds: { [entrada]: true }, keywords: {}, receivedAt: new Date(1_700_000_000_000 + (n + i) * 1000).toISOString().replace('.000', '') },
        ]),
      );
      const [r] = await llamar([['Email/import', { accountId: cuenta, emails }, 'i']]);
      assert.equal(Object.keys(r.created ?? {}).length, Object.keys(emails).length, JSON.stringify(r.notCreated ?? r));
    }

    const cookie = cookieFrom(await miBuzon(dana.email, dana.password));
    const pedida = esperarOk(
      await ctx.app.inject({ method: 'POST', url: '/api/portal/descarga', headers: { cookie }, payload: { password: dana.password } }),
      'preparar la descarga',
    );
    assert.equal(pedida.mensajes, cuantos + 2);
    const inicio = Date.now();
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/portal/descarga/fichero',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: `codigo=${encodeURIComponent(pedida.codigo)}`,
    });
    assert.equal(res.statusCode, 200, res.body.slice(0, 300));
    console.log(`# descarga de ${cuantos + 2} mensajes: ${Date.now() - inicio} ms`);
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'descarga-'));
    try {
      fs.writeFileSync(path.join(carpeta, 'a.zip'), res.rawPayload);
      // Lo abre Python, que no sabe nada de cómo se ha hecho.
      const guion = `
import json, mailbox, os, sys, zipfile
os.chdir(sys.argv[1])
z = zipfile.ZipFile('a.zip')
assert z.testzip() is None
z.extractall('.')
r = {}
for n in z.namelist():
    if n.endswith('.mbox'):
        ms = list(mailbox.mbox(n))
        r[n] = {'n': len(ms), 'estado': ms[0].get_flags(), 'tipo': ms[0]['X-Prueba'], 'cuerpo': ms[0].get_payload(decode=True).decode('utf-8')[:60], 'largo': len(ms[0].get_payload())}
print(json.dumps(r))`;
      const leido = JSON.parse(execFileSync('python3', ['-I', '-c', guion, carpeta], { encoding: 'utf8' }));
      assert.deepEqual(Object.keys(leido).sort(), ['Bandeja de entrada.mbox', 'Clientes - 2025 26.mbox', 'Clientes.mbox']);
      assert.equal(leido['Bandeja de entrada.mbox'].n, cuantos);
      assert.deepEqual(leido['Clientes - 2025 26.mbox'], { ...leido['Clientes - 2025 26.mbox'], n: 1, estado: 'ROF', tipo: 'raro' });
      assert.match(leido['Clientes - 2025 26.mbox'].cuerpo, /^>From aquí\n>>From allí\n/);
      assert.equal(leido['Clientes.mbox'].tipo, 'grande');
      assert.ok(leido['Clientes.mbox'].largo >= 71 * 20_000, `el grande llega con ${leido['Clientes.mbox'].largo}`);
    } finally {
      fs.rmSync(carpeta, { recursive: true });
    }
    // Uno que se elimina con la lista ya reunida: el motor tiene que decir que no existe.
    const lector = new LectorJmap(getEngineSettings()!.url, dana.email, dana.password, new AbortController().signal);
    await lector.iniciar();
    await lector.carpetas();
    let leidos = 0;
    let omitidos = 0;
    for await (const m of lector.mensajes(entrada)) {
      if (leidos + omitidos === 0) {
        const [{ ids }] = await llamar([
          ['Email/query', { accountId: cuenta, filter: { inMailbox: entrada }, sort: [{ property: 'receivedAt', isAscending: true }], position: 500, limit: 1 }, 'q'],
        ]);
        const [r] = await llamar([['Email/set', { accountId: cuenta, destroy: ids }, 's']]);
        assert.deepEqual(r.destroyed, ids);
      }
      if (m) leidos += 1;
      else omitidos += 1;
    }
    assert.deepEqual([leidos, omitidos], [cuantos - 1, 1]);

    const lista = await hasta(
      async () => esperarOk(await admin('GET', `/api/mailboxes/${dana.mailboxId}/app-passwords`), 'contraseñas').appPasswords as unknown[],
      (l) => l.length === 0,
    );
    assert.deepEqual(lista, []);
    esperarOk(await admin('DELETE', `/api/mailboxes/${dana.mailboxId}`), 'borrar el buzón');
  });

  test('borrados: alias, buzón y dominio (con lo que aún tenga) desaparecen del motor', { timeout: 120_000 }, async () => {
    esperarOk(await admin('DELETE', `/api/aliases/${aliasId}`), 'borrar el alias');
    assert.ok(!(await getEngine().listDirectory()).lists.includes(ALIAS), 'el alias sigue en el motor');

    esperarOk(await admin('DELETE', `/api/mailboxes/${beto.id}`), 'borrar el buzón');
    let directorio = await getEngine().listDirectory();
    assert.ok(!directorio.accounts.includes(beto.email), 'el buzón sigue en el motor');
    assert.ok(directorio.accounts.includes(ana.email));
    assert.equal(await correo.imapLogin(beto.email, beto.password), 'rechazado');

    // El dominio se borra con lo que aún tiene: un alias, un buzón con una
    // contraseña de aplicación y sus claves DKIM.
    esperarOk(
      await admin('POST', '/api/aliases', { domainId, localPart: 'info', destinations: [ana.email] }),
      'alta de otro alias',
    );
    const otraApp = esperarOk(
      await admin('POST', `/api/mailboxes/${ana.id}/app-passwords`, { name: 'Portátil' }),
      'otra contraseña de aplicación',
    );
    const borrado = await admin('DELETE', `/api/domains/${domainId}`);
    assert.equal(borrado.statusCode, 409, 'pide confirmación: tiene buzones');
    esperarOk(await admin('DELETE', `/api/domains/${domainId}?confirm=${DOMINIO}`), 'borrar el dominio');
    domainId = '';
    directorio = await getEngine().listDirectory();
    assert.ok(!directorio.domains.includes(DOMINIO), 'el dominio sigue en el motor');
    assert.deepEqual(
      [...directorio.accounts, ...directorio.lists].filter((d) => d.endsWith(`@${DOMINIO}`)),
      [],
      'quedan direcciones del dominio en el motor',
    );
    assert.equal(await correo.imapLogin(ana.email, ana.password), 'rechazado');
    assert.equal(await correo.imapLogin(ana.email, otraApp.password), 'rechazado');
  });

  test('el mismo dominio se puede volver a dar de alta y sus buzones nacen limpios', { timeout: 120_000 }, async () => {
    ({ domainId } = await createDomain(ctx, clientId, DOMINIO));
    dominiosCreados.push(domainId);
    const registros = await hasta(
      async () => esperarOk(await admin('GET', `/api/domains/${domainId}/dns`), 'registros DNS').records as EngineDnsRecord[],
      (rs) => rs.filter((r) => r.name.endsWith(`._domainkey.${DOMINIO}`)).length >= 2,
    );
    assert.ok(registros.filter((r) => r.name.endsWith(`._domainkey.${DOMINIO}`)).length >= 2, 'faltan las claves DKIM');

    const anterior = ana.password;
    const nueva = await createMailbox(ctx, domainId, 'ana');
    assert.equal(await correo.imapLogin(ana.email, nueva.password), 'ok');
    assert.equal(await correo.imapLogin(ana.email, anterior), 'rechazado');

    esperarOk(await admin('DELETE', `/api/domains/${domainId}?confirm=${DOMINIO}`), 'borrar el dominio');
    domainId = '';
    assert.ok(!(await getEngine().listDirectory()).domains.includes(DOMINIO));
    esperarOk(await admin('DELETE', `/api/clients/${clientId}`), 'borrar el cliente');
  });
});
