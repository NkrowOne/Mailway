import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { piezasCorreo } from '../src/core/bandacorreo';
import { HttpError } from '../src/core/errors';
import {
  analizarNombreRecursoBulwark,
  asegurarRecursosBulwark,
  ClienteAdminBulwark,
  CUENTAS_OCULTAS_BULWARK,
  ErrorBulwark,
  ID_APP_MI_BUZON,
  huellaBulwark,
  marcaPorHostBulwark,
  necesitaSincronizarBulwark,
  normalizarMarcaBulwark,
  PALETA_MAILWAY,
  HORAS_SESION_BULWARK,
  politicaBulwark,
  politicaCoincide,
  recursoMarcaBulwark,
  rutaSubidaCoincide,
  sincronizarBulwark,
  TOKENS_PALETA_BULWARK,
  type WebmailConMarca,
} from '../src/modules/bulwark';
import { plantillasDePartida } from '../src/modules/plantillascorreo';
import { analizarComoBulwark, bulwarkFalso, CONTRASENA } from './bulwark-falso';

const RAIZ = path.resolve(__dirname, '../..');
const leer = (relativa: string) => fs.readFileSync(path.join(RAIZ, relativa), 'utf8');

async function error(promesa: Promise<unknown>): Promise<HttpError> {
  try {
    await promesa;
  } catch (err) {
    assert.ok(err instanceof HttpError, `se esperaba HttpError: ${String(err)}`);
    return err;
  }
  assert.fail('se esperaba un error');
}

function sinSecretos(err: Error, ...secretos: string[]): void {
  const textoCompleto = `${err.message} ${String(err)} ${JSON.stringify(err)}`;
  for (const secreto of secretos) assert.ok(!textoCompleto.includes(secreto), 'el error no debe contener secretos');
}

const CLIENTE_A: WebmailConMarca = {
  host: 'Webmail.Cliente-A.test.',
  nombre: ' Correo de Cliente A ',
  empresa: 'Cliente A S.L.',
  logoClaroUrl: 'https://panel.mailway.test/api/public/marca/a/logo.svg',
  faviconUrl: '/api/admin/branding/domain__webmail.cliente-a.test__faviconUrl.png',
  colorTema: '#0D5C5E',
  miBuzonUrl: 'https://panel.cliente-a.test/mi-buzon',
};
const CLIENTE_B: WebmailConMarca = { host: 'webmail.b-cliente.test', nombre: 'Correo B' };

/* ----------------------------------- Marca ----------------------------------- */

test('marcaPorHostBulwark: campos de Bulwark, logotipos y orden por nombre', () => {
  const marca = marcaPorHostBulwark([CLIENTE_A, CLIENTE_B]);
  assert.deepEqual(marca, [
    { host: 'webmail.b-cliente.test', appName: 'Correo B' },
    {
      host: 'webmail.cliente-a.test',
      appName: 'Correo de Cliente A',
      faviconUrl: '/api/admin/branding/domain__webmail.cliente-a.test__faviconUrl.png',
      pwaThemeColor: '#0d5c5e',
      // Sin logotipo oscuro, el claro también en modo oscuro.
      appLogoLightUrl: 'https://panel.mailway.test/api/public/marca/a/logo.svg',
      appLogoDarkUrl: 'https://panel.mailway.test/api/public/marca/a/logo.svg',
      loginLogoLightUrl: 'https://panel.mailway.test/api/public/marca/a/logo.svg',
      loginLogoDarkUrl: 'https://panel.mailway.test/api/public/marca/a/logo.svg',
      loginCompanyName: 'Cliente A S.L.',
      loginWebsiteUrl: 'https://panel.cliente-a.test/mi-buzon',
    },
  ]);
  // Mismo JSON byte a byte con otro orden de entrada: las claves van en un orden fijo.
  assert.equal(JSON.stringify(marcaPorHostBulwark([CLIENTE_B, CLIENTE_A])), JSON.stringify(marca));
  assert.deepEqual(marcaPorHostBulwark([]), []);
});

test('marcaPorHostBulwark: Bulwark conserva todas las entradas y todos los campos', () => {
  const completo: WebmailConMarca = {
    host: 'webmail.completo.test',
    nombre: 'Correo completo',
    nombreCorto: 'Correo',
    descripcion: 'Correo web de Completo',
    empresa: 'Completo S.A.',
    logoClaroUrl: '/branding/clientes/completo/claro.svg',
    logoOscuroUrl: '/branding/clientes/completo/oscuro.svg',
    faviconUrl: 'https://cdn.completo.test/favicon.ico',
    iconoUrl: 'https://cdn.completo.test/icono.png',
    colorTema: '#abc',
    colorFondo: '#ffffff',
    miBuzonUrl: 'https://panel.completo.test/mi-buzon',
    privacidadUrl: 'https://completo.test/privacidad',
    avisoLegalUrl: 'https://completo.test/aviso-legal',
  };
  const marca = marcaPorHostBulwark([completo, CLIENTE_A, CLIENTE_B]);
  // El análisis de Bulwark (copia independiente) no descarta nada: el PATCH no dará 400.
  assert.deepEqual(analizarComoBulwark(marca), marca);
  assert.deepEqual(normalizarMarcaBulwark(marca), marca);
  // host y 15 campos: todos menos las capturas de la PWA, que Mailway no ofrece.
  assert.equal(Object.keys(marca.find((e) => e.host === 'webmail.completo.test')!).length, 16);
});

test('marcaPorHostBulwark: rechaza lo que Bulwark descartaría o no debe publicarse', () => {
  const casos: [string, Partial<WebmailConMarca>][] = [
    ['comodín', { host: '*.cliente.test' }],
    ['IP', { host: '192.0.2.10' }],
    ['con esquema', { host: 'https://webmail.cliente.test' }],
    ['sin nombre', { nombre: '   ' }],
    ['nombre con control', { nombre: 'Correo\u0007' }],
    ['nombre largo', { nombre: 'x'.repeat(61) }],
    ['javascript:', { miBuzonUrl: 'javascript:alert(1)' }],
    ['http en enlace', { miBuzonUrl: 'http://panel.cliente.test/mi-buzon' }],
    ['ruta en enlace', { privacidadUrl: '/privacidad' }],
    ['credenciales', { avisoLegalUrl: 'https://usuario:clave@cliente.test/aviso' }],
    ['data:', { logoClaroUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }],
    ['ruta ajena', { faviconUrl: '/api/auth/session' }],
    ['subida de carpeta', { faviconUrl: '/branding/../api/admin/config' }],
    ['protocolo relativo', { iconoUrl: '//otro.test/icono.png' }],
    ['color', { colorTema: 'red' }],
    ['color con alfa', { colorFondo: '#00000080' }],
  ];
  for (const [nombre, cambio] of casos) {
    assert.throws(
      () => marcaPorHostBulwark([{ host: 'webmail.cliente.test', nombre: 'Correo', ...cambio }]),
      (err: unknown) => err instanceof HttpError && err.status === 400 && err.code === 'bulwark_marca_invalida',
      nombre,
    );
  }
  assert.throws(
    () => marcaPorHostBulwark([CLIENTE_B, { ...CLIENTE_B, host: 'WEBMAIL.b-cliente.test' }]),
    /aparece dos veces/,
  );
});

test('marcaPorHostBulwark: la paleta de Mailway pasa tal cual y Bulwark la conserva', () => {
  const marca = marcaPorHostBulwark([{ ...CLIENTE_B, paleta: PALETA_MAILWAY }]);
  assert.deepEqual(marca, [{ host: 'webmail.b-cliente.test', appName: 'Correo B', palette: PALETA_MAILWAY }]);
  // La paleta de Nubimio: tinta y pozo en claro, papel y noche en oscuro.
  assert.equal(PALETA_MAILWAY.light.primary, '#131928');
  assert.equal(PALETA_MAILWAY.light.accent, '#e9eaf0');
  assert.equal(PALETA_MAILWAY.dark.primary, '#f4f4f7');
  // Los cuatro colores en los dos modos.
  for (const modo of ['light', 'dark'] as const) {
    assert.deepEqual(Object.keys(PALETA_MAILWAY[modo]), [...TOKENS_PALETA_BULWARK], modo);
  }
  assert.deepEqual(analizarComoBulwark(marca), marca, 'Bulwark no descarta ningún color');
  assert.deepEqual(normalizarMarcaBulwark(marca), marca);

  // En mayúsculas o en otro orden, el mismo JSON (la huella no cambia sola).
  const desordenada = marcaPorHostBulwark([
    {
      ...CLIENTE_B,
      paleta: {
        dark: { 'accent-foreground': '#F4F4F7', primary: '#F4F4F7', accent: '#242c41', 'primary-foreground': '#131928' },
        light: { accent: '#E2F0ED', primary: '#0D5C5E', 'accent-foreground': '#0d5c5e', 'primary-foreground': '#FFF' },
      },
    },
  ]);
  assert.equal(
    JSON.stringify(desordenada),
    JSON.stringify([
      {
        host: 'webmail.b-cliente.test',
        appName: 'Correo B',
        palette: {
          light: { primary: '#0d5c5e', 'primary-foreground': '#fff', accent: '#e2f0ed', 'accent-foreground': '#0d5c5e' },
          dark: PALETA_MAILWAY.dark,
        },
      },
    ]),
  );
  // Un modo sin colores no se envía; una paleta vacía, tampoco.
  assert.deepEqual(marcaPorHostBulwark([{ ...CLIENTE_B, paleta: { light: { primary: '#0d5c5e' }, dark: {} } }])[0]!.palette, {
    light: { primary: '#0d5c5e' },
  });
  assert.equal('palette' in marcaPorHostBulwark([{ ...CLIENTE_B, paleta: {} }])[0]!, false);

  // Bulwark escribe los colores dentro de un <style>: solo hexadecimales.
  for (const color of ['red', '#0d5c5e; }', 'rgb(13,92,94)', '#12345', 'var(--x)', '#0d5c5e80']) {
    assert.throws(
      () => marcaPorHostBulwark([{ ...CLIENTE_B, paleta: { light: { primary: color } } }]),
      (err: unknown) => err instanceof HttpError && err.code === 'bulwark_marca_invalida',
      color,
    );
  }
  assert.throws(
    () => marcaPorHostBulwark([{ ...CLIENTE_B, paleta: { dark: { secondary: '#000' } as never } }]),
    (err: unknown) => err instanceof HttpError && err.code === 'bulwark_marca_invalida',
  );
});

test('normalizarMarcaBulwark: lee la paleta como Bulwark', () => {
  assert.deepEqual(
    normalizarMarcaBulwark([
      {
        host: 'a.test',
        palette: {
          light: { primary: ' #0D5C5E ', accent: '#e2f0ed80', 'accent-foreground': 'red', otro: '#000' },
          dark: { primary: 'no' },
        },
      },
      { host: 'b.test', appName: 'B', palette: { light: {}, dark: [] } },
    ]),
    [
      { host: 'a.test', palette: { light: { primary: '#0d5c5e', accent: '#e2f0ed80' } } },
      { host: 'b.test', appName: 'B' },
    ],
  );
});

test('normalizarMarcaBulwark: lee lo guardado como Bulwark', () => {
  assert.deepEqual(normalizarMarcaBulwark(null), []);
  assert.deepEqual(normalizarMarcaBulwark('no es json'), []);
  assert.deepEqual(
    normalizarMarcaBulwark(
      JSON.stringify([
        { host: 'B.test', appName: 'B', loginWebsiteUrl: '', desconocida: 'x' },
        { host: 'a.test', appName: 'A' },
        { host: 'b.test', appName: 'repetida' },
        { host: 'mal host' },
        7,
      ]),
    ),
    [
      { host: 'a.test', appName: 'A' },
      { host: 'b.test', appName: 'B' },
    ],
  );
});

/* ------------------------------ Política y huella ------------------------------ */

test('politicaBulwark: interruptores de Mailway y «Mi buzón» en la barra lateral', () => {
  const politica = politicaBulwark({ miBuzonUrl: 'https://panel.mailway.test/mi-buzon' });
  assert.equal(politica.features.pluginsEnabled, false);
  assert.equal(politica.features.pluginsUploadEnabled, false);
  assert.equal(politica.features.sidebarAppsEnabled, false);
  assert.equal(politica.features.userThemesEnabled, false);
  assert.equal(politica.features.debugModeEnabled, false);
  assert.equal(politica.features.filesEnabled, false);
  assert.equal(politica.features.calendarEnabled, true);
  assert.equal(politica.features.contactsEnabled, true);
  // Interruptores de la 1.17.2 y de las siguientes hasta la 1.22.2, explícitos como los demás.
  assert.equal(politica.features.tagsAboveSharedEnabled, false);
  assert.equal(politica.features.structuredMailEnabled, true);
  assert.equal(politica.features.remoteContentProxyEnabled, false);
  assert.equal(politica.features.smimeEnabled, false);
  // Correo seguro: contenido remoto a petición, respuestas solo con las
  // identidades propias y sin favicons, con candado.
  assert.deepEqual(politica.restrictions, {
    externalContentPolicy: { locked: true, value: 'ask' },
    replyIdentityMatch: { locked: true, value: 'exact' },
    senderFavicons: { locked: true, value: false },
  });
  // «Mountain View» de partida, sin candado: cada titular puede cambiarlo.
  assert.deepEqual(politica.defaults, {
    senderFavicons: false,
    signaturePosition: 'above_quote',
    sendDelaySeconds: 10,
    interfaceLayout: 'mountain-view',
    // Las etiquetas de color de Bulwark (mismos id y colores), en español.
    emailKeywords: [
      { id: 'red', label: 'Rojo', color: 'red' },
      { id: 'orange', label: 'Naranja', color: 'orange' },
      { id: 'yellow', label: 'Amarillo', color: 'yellow' },
      { id: 'green', label: 'Verde', color: 'green' },
      { id: 'blue', label: 'Azul', color: 'blue' },
      { id: 'purple', label: 'Morado', color: 'purple' },
      { id: 'pink', label: 'Rosa', color: 'pink' },
    ],
  });
  assert.equal('interfaceLayout' in politica.restrictions, false);
  // Un Bulwark para todos los clientes: el directorio, solo con los dominios propios.
  assert.equal(politica.directorySameDomainOnly, true);
  assert.deepEqual(politica.directoryHiddenLocalparts, ['configuration']);
  assert.deepEqual(politica.defaultSidebarApps, [
    {
      id: ID_APP_MI_BUZON,
      name: 'Mi buzón',
      url: 'https://panel.mailway.test/mi-buzon',
      icon: 'tabler:user-circle',
      openMode: 'tab',
      showOnMobile: true,
    },
  ]);
  assert.equal(politica.pushRelayUrl, '');
  // «Recordarme» de 7 días como mucho, como en Roundcube.
  assert.equal(HORAS_SESION_BULWARK, 168);
  assert.deepEqual(politica.organisation.session, { idleMinutes: 0, maxHours: 168, warnSeconds: 60 });
  assert.deepEqual(politica.organisation.templates.library, plantillasDePartida());
  assert.deepEqual(politica.scopes, []);
  assert.equal(politica.pushRelayUrlLocked, false);

  const otra = politicaBulwark({ archivos: true, calendario: false, contactos: false, relePush: 'https://push.mailway.test/' });
  assert.deepEqual(otra.defaultSidebarApps, []);
  assert.equal(otra.features.filesEnabled, true);
  assert.equal(otra.features.calendarEnabled, false);
  assert.equal(otra.features.calendarTasksEnabled, false);
  assert.equal(otra.features.contactsEnabled, false);
  assert.equal(otra.pushRelayUrl, 'https://push.mailway.test');
  assert.equal(otra.pushRelayUrlLocked, true);

  assert.throws(() => politicaBulwark({ miBuzonUrl: 'http://panel.test/mi-buzon' }), /https/);
  assert.throws(() => politicaBulwark({ relePush: 'javascript:alert(1)' }), /https/);
});

test('politicaBulwark: la cuenta oculta es la del remitente de las configuraciones', () => {
  // remitente.ts abre la base de datos al cargarse: se compara su código.
  const m = /export const REMITENTE_CONFIGURACION = '([^']+)'/.exec(leer('server/src/modules/remitente.ts'));
  assert.ok(m, 'REMITENTE_CONFIGURACION en remitente.ts');
  assert.deepEqual([...CUENTAS_OCULTAS_BULWARK], [m[1]]);
});

test('politicaCoincide: compara lo que fija Mailway e ignora los interruptores que no conoce', () => {
  const deseada = politicaBulwark({ miBuzonUrl: 'https://panel.mailway.test/mi-buzon' });
  const guardada = JSON.parse(JSON.stringify(deseada)) as Record<string, Record<string, unknown>>;
  guardada.features!.funcionDeLaVersion114 = true;
  assert.equal(politicaCoincide(guardada, deseada), true);
  assert.equal(politicaCoincide({ ...guardada, defaultSidebarApps: [] }, deseada), false);
  assert.equal(politicaCoincide({ ...guardada, features: { ...guardada.features, filesEnabled: true } }, deseada), false);
  assert.equal(politicaCoincide({ ...guardada, defaults: {} }, deseada), false);
  assert.equal(politicaCoincide({ ...guardada, directorySameDomainOnly: false }, deseada), false);
  // Lo que Bulwark añade al leerla con la sesión de administración (1.21+) no es un cambio.
  assert.equal(politicaCoincide({ ...guardada, scopes: [] }, deseada), true);
  // Bulwark completa la política de temas al guardarla: una clave nueva no es un cambio.
  assert.equal(politicaCoincide({ ...guardada, themePolicy: { ...guardada.themePolicy, temaDeLa118: 'x' } }, deseada), true);
  assert.equal(politicaCoincide({ ...guardada, themePolicy: { ...guardada.themePolicy, lockColorMode: true } }, deseada), false);
  assert.equal(politicaCoincide(null, deseada), false);
});

test('politicaCoincide: de organisation solo cuenta la sesión que fija Mailway', () => {
  const deseada = politicaBulwark();
  const guardada = JSON.parse(JSON.stringify(deseada)) as Record<string, unknown>;
  // Bulwark devuelve organisation con todas sus secciones y valores por defecto.
  const completa = {
    session: { idleMinutes: 0, maxHours: 168, warnSeconds: 60, otraClave: 1 },
    devices: { noInstallPrompt: false },
    templates: deseada.organisation.templates,
    otraSeccion: { x: true },
  };
  assert.equal(politicaCoincide({ ...guardada, organisation: completa }, deseada), true);
  assert.equal(
    politicaCoincide({ ...guardada, organisation: { ...completa, session: { ...completa.session, maxHours: 720 } } }, deseada),
    false,
  );
  assert.equal(
    politicaCoincide({ ...guardada, organisation: { ...completa, session: { idleMinutes: 0, warnSeconds: 60 } } }, deseada),
    false,
  );
  const { organisation: _o, ...sinOrganisation } = guardada;
  assert.equal(politicaCoincide(sinOrganisation, deseada), false);
  assert.equal(politicaCoincide({ ...guardada, organisation: {} }, deseada), false);
  assert.equal(politicaCoincide({ ...guardada, organisation: { ...completa, templates: { library: [] } } }, deseada), false);
});

test('huellaBulwark: la sesión de organisation cambia la huella', () => {
  const politica = politicaBulwark();
  const marca = marcaPorHostBulwark([CLIENTE_A]);
  const { organisation: _o, ...sin } = politica;
  assert.notEqual(
    huellaBulwark({ marca, politica }),
    huellaBulwark({ marca, politica: sin as unknown as typeof politica }),
  );
});

test('huellaBulwark: estable ante el orden y sensible a cualquier cambio', () => {
  const politica = politicaBulwark({ miBuzonUrl: 'https://panel.mailway.test/mi-buzon' });
  const h1 = huellaBulwark({ marca: marcaPorHostBulwark([CLIENTE_A, CLIENTE_B]), politica });
  const h2 = huellaBulwark({ marca: marcaPorHostBulwark([CLIENTE_B, CLIENTE_A]), politica });
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(h1, h2);
  // Mismo contenido con las claves de la política en otro orden.
  const reordenada = Object.fromEntries(Object.entries(politica).reverse()) as typeof politica;
  assert.equal(huellaBulwark({ marca: marcaPorHostBulwark([CLIENTE_A, CLIENTE_B]), politica: reordenada }), h1);
  assert.notEqual(
    huellaBulwark({ marca: marcaPorHostBulwark([{ ...CLIENTE_A, nombre: 'Otro' }, CLIENTE_B]), politica }),
    h1,
  );
  assert.notEqual(huellaBulwark({ marca: marcaPorHostBulwark([CLIENTE_A, CLIENTE_B]), politica: politicaBulwark() }), h1);
});

test('necesitaSincronizarBulwark: huella distinta, nunca aplicada o revisión vencida', () => {
  const base = { huellaActual: 'h', huellaAplicada: 'h', aplicadaEn: 1_000, ahora: 2_000, revisionMs: 5_000 };
  assert.equal(necesitaSincronizarBulwark(base), false);
  assert.equal(necesitaSincronizarBulwark({ ...base, huellaAplicada: 'otra' }), true);
  assert.equal(necesitaSincronizarBulwark({ ...base, huellaAplicada: null }), true);
  assert.equal(necesitaSincronizarBulwark({ ...base, aplicadaEn: null }), true);
  assert.equal(necesitaSincronizarBulwark({ ...base, ahora: 6_000 }), true);
});

/* ------------------------------- Cliente HTTP -------------------------------- */

test('cliente: aplica la marca una sola vez y reutiliza la sesión', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: `${falso.url}/`, contrasena: CONTRASENA });
  const marca = marcaPorHostBulwark([CLIENTE_A, CLIENTE_B]);

  assert.equal(await cliente.salud(), 'healthy');
  const primera = await cliente.aplicarMarca(marca);
  assert.deepEqual(primera, { cambiada: true, clavesFijadas: [] });
  assert.deepEqual(falso.marca, marca);

  const segunda = await cliente.aplicarMarca(marca);
  assert.equal(segunda.cambiada, false);
  assert.deepEqual(await cliente.leerMarca(), marca);
  // Un solo inicio de sesión y un solo PATCH.
  assert.equal(falso.inicios, 1);
  assert.equal(falso.llamadas.filter((l) => l.metodo === 'PATCH').length, 1);
  // De servidor a servidor: sin Origin ni Sec-Fetch-Site, con la cookie de sesión.
  for (const llamada of falso.llamadas) {
    assert.equal(llamada.origin, undefined);
    assert.equal(llamada.secFetchSite, undefined);
  }
  assert.ok(falso.llamadas.filter((l) => l.ruta === '/api/admin/config').every((l) => l.cookie?.startsWith('admin_session=')));
  // Una lista vacía también se aplica (se retira la marca de todos).
  assert.equal((await cliente.aplicarMarca([])).cambiada, true);
  assert.deepEqual(falso.marca, []);
});

test('cliente: si Bulwark da la sesión por caducada, inicia otra una sola vez', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  await cliente.leerMarca();
  falso.caducarSesiones();
  assert.deepEqual(await cliente.leerMarca(), []);
  assert.equal(falso.inicios, 2);
});

test('cliente: contraseña rechazada, con un error claro y sin secretos', async () => {
  const falso = await bulwarkFalso();
  const otra = 'otra-clave-que-no-es-la-buena-987654321';
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: otra });
  const err = await error(cliente.aplicarMarca([]));
  assert.equal(err.status, 502);
  assert.equal(err.code, 'bulwark_credenciales');
  assert.match(err.message, /admin\.json/);
  sinSecretos(err, otra, CONTRASENA);
  assert.equal(falso.llamadas.filter((l) => l.metodo === 'PATCH').length, 0);
});

test('cliente: administración desactivada y límite de inicios de sesión', async () => {
  const falso = await bulwarkFalso();
  falso.adminDesactivado = true;
  const desactivada = await error(new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA }).leerMarca());
  assert.equal(desactivada.code, 'bulwark_admin_desactivado');

  falso.adminDesactivado = false;
  falso.limite = 0;
  const limitada = await error(new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA }).leerMarca());
  assert.equal(limitada.code, 'bulwark_limite');
  assert.ok(limitada instanceof ErrorBulwark);
  assert.equal(limitada.reintentarEnS, 612);
  assert.match(limitada.message, /612 s/);
});

test('cliente: Bulwark rechaza la marca o la petición por su origen', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  // Entrada que Bulwark descartaría: el cliente ni siquiera la envía.
  const local = await error(cliente.aplicarMarca([{ host: '*.mal host' } as never]));
  assert.equal(local.code, 'bulwark_marca_invalida');
  assert.equal(falso.llamadas.length, 0);

  // Bulwark responde 400 por su cuenta (p. ej. una clave que esta versión no conoce).
  falso.marca = [{ host: 'webmail.viejo.test', appName: 'Viejo' }];
  const original = globalThis.fetch;
  const conClaveDesconocida: typeof fetch = (input, init) => {
    if (init?.method === 'PATCH') init = { ...init, body: JSON.stringify({ domainBranding: [], sinSoporte: 1 }) };
    return original(input, init);
  };
  const rechazada = await error(
    new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA, fetch: conClaveDesconocida }).aplicarMarca([]),
  );
  assert.equal(rechazada.code, 'bulwark_rechazo');
  assert.match(rechazada.message, /Unknown config keys: sinSoporte/);

  falso.exigirOrigen = true;
  const origen = await error(new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA }).leerMarca());
  assert.equal(origen.code, 'bulwark_origen');
});

test('cliente: tiempo agotado y conexión rechazada', async () => {
  const falso = await bulwarkFalso();
  falso.retrasoMs = 1_500;
  const lento = await error(new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA, tiempoMaximoMs: 200 }).salud());
  assert.equal(lento.code, 'bulwark_inaccesible');
  assert.match(lento.message, /no ha respondido en 1 s/);

  // Un puerto que nadie escucha.
  const libre = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const puerto = (s.address() as AddressInfo).port;
      s.close(() => resolve(puerto));
    });
  });
  const cerrado = await error(
    new ClienteAdminBulwark({ url: `http://127.0.0.1:${libre}`, contrasena: CONTRASENA }).aplicarMarca([]),
  );
  assert.equal(cerrado.code, 'bulwark_inaccesible');
  assert.match(cerrado.message, /ECONNREFUSED/);
  sinSecretos(cerrado, CONTRASENA);
});

test('cliente: varias peticiones a la vez comparten un único inicio de sesión', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  await Promise.all([cliente.leerMarca(), cliente.leerMarca(), cliente.leerPolitica(), cliente.leerMarca()]);
  assert.equal(falso.inicios, 1);
});

test('cliente: guarda la cookie de dispositivo y la presenta al volver a iniciar sesión', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  await cliente.leerMarca();
  const primera = falso.llamadas.find((l) => l.ruta === '/api/admin/auth')!;
  assert.equal(primera.cookie, undefined);
  // Ninguna otra petición lleva la cookie de dispositivo: solo sirve para iniciar sesión.
  assert.ok(falso.llamadas.filter((l) => l.ruta !== '/api/admin/auth').every((l) => !l.cookie?.includes('admin_device')));

  falso.caducarSesiones();
  await cliente.leerMarca();
  const segunda = falso.llamadas.filter((l) => l.ruta === '/api/admin/auth')[1]!;
  assert.match(segunda.cookie ?? '', /^admin_device=[A-Za-z0-9_-]+$/);
  assert.equal(falso.iniciosConDispositivo, 1);

  // Con el cupo compartido agotado (alguien prueba contraseñas desde fuera),
  // el panel sigue entrando con su dispositivo.
  falso.limite = 0;
  falso.caducarSesiones();
  assert.deepEqual(await cliente.leerMarca(), []);
  assert.equal(falso.iniciosConDispositivo, 2);

  // Si Bulwark ya no la reconoce (SESSION_SECRET nuevo), cuenta como un inicio más.
  falso.cambiarSecreto();
  const limitada = await error(cliente.leerMarca());
  assert.equal(limitada.code, 'bulwark_limite');
});

test('cliente: la política se escribe solo si cambia y se lee completa', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  const politica = politicaBulwark({ miBuzonUrl: 'https://panel.mailway.test/mi-buzon' });
  assert.deepEqual(await cliente.aplicarPolitica(politica), { cambiada: true });
  assert.equal(falso.politica.defaultSidebarApps && (falso.politica.defaultSidebarApps as unknown[]).length, 1);
  // Bulwark completa lo que no se envía con sus valores por defecto: no cuenta como diferencia.
  assert.equal((falso.politica.features as Record<string, unknown>).structuredMailEnabled, true);
  assert.deepEqual(falso.politica.scopes, []);
  assert.deepEqual((falso.politica.defaults as Record<string, unknown>).interfaceLayout, 'mountain-view');
  assert.deepEqual(falso.politica.directoryHiddenLocalparts, ['configuration']);
  assert.deepEqual(await cliente.aplicarPolitica(politica), { cambiada: false });
  assert.equal(falso.llamadas.filter((l) => l.metodo === 'PUT').length, 1);
  // La lectura lleva la sesión: la parte pública omitiría la app de «Mi buzón».
  assert.ok(falso.llamadas.filter((l) => l.ruta === '/api/admin/policy').every((l) => l.cookie));
});

test('sincronizarBulwark: aplica marca y política, devuelve la huella y avisa de claves fijadas', async () => {
  const falso = await bulwarkFalso();
  falso.fijadas = { appName: 'Puesto a mano', faviconUrl: '/branding/otro.svg' };
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  const deseado = {
    marca: marcaPorHostBulwark([CLIENTE_A]),
    politica: politicaBulwark({ miBuzonUrl: 'https://panel.mailway.test/mi-buzon' }),
  };
  const primera = await sincronizarBulwark(cliente, deseado);
  assert.equal(primera.huella, huellaBulwark(deseado));
  assert.equal(primera.marcaCambiada, true);
  assert.equal(primera.politicaCambiada, true);
  assert.deepEqual(primera.clavesFijadas, ['appName', 'faviconUrl']);
  const segunda = await sincronizarBulwark(cliente, deseado);
  assert.equal(segunda.marcaCambiada, false);
  assert.equal(segunda.politicaCambiada, false);
  assert.equal(falso.inicios, 1);
});

/* ----------------------------- Imágenes de marca ----------------------------- */

/** PNG mínimo de 16 × 16 con un byte de diferencia por «variante». */
function png(variante = 0): Buffer {
  const datos = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(datos, 0);
  datos.writeUInt32BE(13, 8);
  datos.write('IHDR', 12, 'latin1');
  datos.writeUInt32BE(16, 16);
  datos.writeUInt32BE(16, 20);
  datos[40] = variante;
  return datos;
}

test('recursoMarcaBulwark: el nombre depende del contenido y del hueco, y Bulwark lo admite', () => {
  const a = recursoMarcaBulwark(png(1), 'image/png', 'appLogoLightUrl');
  assert.match(a.nombre, /^domain__mw-[0-9a-f]{32}__appLogoLightUrl\.png$/);
  assert.equal(a.ruta, `/api/admin/branding/${a.nombre}`);
  assert.equal(a.host, `mw-${a.sha256.slice(0, 32)}`);
  // Otra imagen, otro nombre; la misma en otro hueco, también.
  assert.notEqual(recursoMarcaBulwark(png(2), 'image/png', 'appLogoLightUrl').nombre, a.nombre);
  assert.notEqual(recursoMarcaBulwark(png(1), 'image/png', 'faviconUrl').nombre, a.nombre);
  assert.equal(recursoMarcaBulwark(png(1), 'image/jpeg', 'appLogoLightUrl').nombre.endsWith('.jpg'), true);
  assert.deepEqual(analizarNombreRecursoBulwark(a.nombre), { host: a.host, hueco: 'appLogoLightUrl' });
  assert.equal(analizarNombreRecursoBulwark('domain__webmail.cliente.test__faviconUrl.png'), null);
  assert.equal(analizarNombreRecursoBulwark('appLogoLightUrl.png'), null);
  // La ruta pasa la validación de la marca (sin el sha de otro nombre).
  const marca = marcaPorHostBulwark([{ host: 'webmail.cliente.test', nombre: 'Correo', logoClaroUrl: a.ruta }]);
  assert.equal(marca[0]!.appLogoLightUrl, a.ruta);
  assert.throws(() => recursoMarcaBulwark(png(), 'image/svg+xml' as never, 'faviconUrl'), /PNG, JPEG o WebP|no es válida/);
});

test('asegurarRecursosBulwark: sube lo que falta o difiere, una vez, y la lectura no pide sesión', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  const logo = recursoMarcaBulwark(png(1), 'image/png', 'appLogoLightUrl');
  const icono = recursoMarcaBulwark(png(2), 'image/png', 'pwaIconUrl');
  const subidos: string[] = [];

  const primera = await asegurarRecursosBulwark(cliente, [logo, icono, logo], (n) => subidos.push(n));
  assert.deepEqual(primera.subidos, [logo.nombre, icono.nombre]);
  assert.deepEqual(subidos, primera.subidos);
  assert.deepEqual(falso.ficheros.get(logo.nombre)?.datos, logo.datos);
  assert.equal(falso.ficheros.get(logo.nombre)?.tipo, 'image/png');
  // La subida añade su host sintético a domainBranding (lo retira la marca después).
  assert.ok(analizarComoBulwark(falso.marca).some((e) => e.host === logo.host));

  const antes = falso.llamadas.length;
  assert.deepEqual((await asegurarRecursosBulwark(cliente, [logo, icono])).subidos, []);
  const lecturas = falso.llamadas.slice(antes);
  assert.ok(lecturas.every((l) => l.metodo === 'GET' && l.cookie === undefined), 'comprobar no gasta inicios de sesión');

  // Un fichero estropeado en Bulwark se vuelve a subir.
  falso.ficheros.set(logo.nombre, { datos: Buffer.from('otra cosa'), tipo: 'image/png' });
  assert.deepEqual((await asegurarRecursosBulwark(cliente, [logo, icono])).subidos, [logo.nombre]);
  assert.equal(falso.inicios, 1);

  assert.equal(await cliente.leerRecurso(recursoMarcaBulwark(png(9), 'image/png', 'faviconUrl').nombre), null);
  await assert.rejects(cliente.leerRecurso('../admin.json'), (err: HttpError) => err.code === 'bulwark_marca_invalida');
});

test('retirarRecurso: borra el fichero con su host y nunca llama sin host', async () => {
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  const logo = recursoMarcaBulwark(png(3), 'image/png', 'appLogoDarkUrl');
  await cliente.subirRecurso(logo);
  await cliente.retirarRecurso(logo.nombre);
  assert.equal(falso.ficheros.has(logo.nombre), false);
  const borrado = falso.llamadas.find((l) => l.metodo === 'DELETE');
  assert.deepEqual(JSON.parse(borrado!.cuerpo), { slot: 'appLogoDarkUrl', host: logo.host });
  // Un nombre que no es del panel no se retira (sin host, Bulwark retiraría la marca de la instancia).
  const borrados = falso.llamadas.filter((l) => l.metodo === 'DELETE').length;
  await cliente.retirarRecurso('appLogoDarkUrl.png');
  await cliente.retirarRecurso('domain__webmail.cliente.test__appLogoDarkUrl.png');
  assert.equal(falso.llamadas.filter((l) => l.metodo === 'DELETE').length, borrados);
});

test('subirRecurso: admite la dirección con la versión de los bytes (Bulwark 1.20+) y sin ella', async () => {
  const ruta = '/api/admin/branding/domain__mw-0123456789abcdef0123456789abcdef__faviconUrl.png';
  assert.equal(rutaSubidaCoincide(ruta, ruta), true);
  assert.equal(rutaSubidaCoincide(`${ruta}?v=AbC_-0123456789abcdefg`, ruta), true);
  for (const otra of [
    `${ruta}?v=`,
    `${ruta}?v=a b`,
    `${ruta}?w=1`,
    `${ruta}&v=1`,
    `${ruta}x?v=1`,
    `${ruta}?v=1#x`,
    `${ruta}?v=1&v=2`,
    ruta.replace('faviconUrl', 'pwaIconUrl'),
    undefined,
    7,
  ]) {
    assert.equal(rutaSubidaCoincide(otra, ruta), false, String(otra));
  }

  // Contra el falso, que responde como la 1.22.2: la marca sigue apuntando a la dirección sin versión.
  const falso = await bulwarkFalso();
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA });
  const icono = recursoMarcaBulwark(png(5), 'image/png', 'faviconUrl');
  await cliente.subirRecurso(icono);
  const subida = analizarComoBulwark(falso.marca).find((e) => e.host === icono.host)!;
  assert.match(String(subida.faviconUrl), new RegExp(`^${icono.ruta.replace(/[.]/g, '\\.')}\\?v=[A-Za-z0-9_-]{22}$`));
});

test('subirRecurso: si Bulwark guarda la imagen con otro nombre, es un error claro', async () => {
  const falso = await bulwarkFalso();
  const original = globalThis.fetch;
  const otroNombre: typeof fetch = async (input, init) => {
    const res = await original(input, init);
    if (init?.method !== 'POST' || !String(input).endsWith('/api/admin/branding')) return res;
    return new Response(JSON.stringify({ url: '/api/admin/branding/otro.png', filename: 'otro.png' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const cliente = new ClienteAdminBulwark({ url: falso.url, contrasena: CONTRASENA, fetch: otroNombre });
  const err = await error(cliente.subirRecurso(recursoMarcaBulwark(png(4), 'image/png', 'faviconUrl')));
  assert.equal(err.code, 'bulwark_error');
  assert.match(err.message, /otro nombre.*no es compatible/);
});

test('cliente: configuración inválida antes de ninguna petición', () => {
  assert.throws(() => new ClienteAdminBulwark({ url: 'mailway-bulwark:3000', contrasena: 'x' }), /http/);
  assert.throws(() => new ClienteAdminBulwark({ url: 'http://u:p@mailway-bulwark:3000', contrasena: 'x' }), /credenciales/);
  assert.throws(() => new ClienteAdminBulwark({ url: 'http://mailway-bulwark:3000', contrasena: '' }), /contraseña/);
});

/* -------------------------- Despliegue (deploy/bulwark) -------------------------- */

function rangosCanonicos(): string[] {
  return leer('deploy/bulwark/cloudflare/rangos.txt')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

test('rangos de Cloudflare: válidos, sin repetir y con cloudflare.conf generado', () => {
  const rangos = rangosCanonicos();
  assert.ok(rangos.length > 10);
  assert.equal(new Set(rangos).size, rangos.length);
  for (const rango of rangos) {
    const [ip, prefijo] = rango.split('/');
    const familia = net.isIP(ip ?? '');
    assert.ok(familia === 4 || familia === 6, rango);
    const bits = Number(prefijo);
    assert.ok(Number.isInteger(bits) && bits >= 8 && bits <= (familia === 4 ? 32 : 128), rango);
  }
  const generado = leer('deploy/bulwark/nginx/cloudflare.conf')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(generado, rangos.map((r) => `${r} 1;`));
  const comprobacion = spawnSync('bash', [path.join(RAIZ, 'deploy/bulwark/cloudflare/generar.sh'), '--comprobar'], {
    encoding: 'utf8',
  });
  assert.equal(comprobacion.status, 0, comprobacion.stderr);
});

test('rangos de Cloudflare: los mismos que usan Roundcube y el panel', () => {
  const rangos = rangosCanonicos();
  const php = leer('deploy/roundcube/mailway.php');
  const bloquePhp = /\$mailwayCloudflare = \[([\s\S]*?)\];/.exec(php);
  assert.ok(bloquePhp, 'no se encuentra $mailwayCloudflare en mailway.php');
  assert.deepEqual([...bloquePhp[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]), rangos);

  const ts = leer('server/src/modules/whitelabel.ts');
  const bloqueTs = /const RANGOS_CLOUDFLARE[^=]*= \[([\s\S]*?)\];/.exec(ts);
  assert.ok(bloqueTs, 'no se encuentra RANGOS_CLOUDFLARE en whitelabel.ts');
  assert.deepEqual(
    [...bloqueTs[1]!.matchAll(/\['([^']+)', (\d+)\]/g)].map((m) => `${m[1]}/${m[2]}`),
    rangos.filter((r) => net.isIP(r.split('/')[0]!) === 4),
  );
});

test('pasarela: incluye los rangos, una sola IP hacia Bulwark y el bloqueo de la administración', () => {
  const conf = leer('deploy/bulwark/nginx/nginx.conf');
  assert.match(conf, /include \/etc\/nginx\/mailway\/cloudflare\.conf;/);
  assert.match(conf, /proxy_set_header X-Forwarded-For \$mw_ip_real;/);
  assert.match(conf, /proxy_set_header CF-Connecting-IP "";/);
  assert.match(conf, /location ~\* \^\/\(\?:admin\|setup\)\(\?:\/\|\$\)/);
  assert.match(conf, /location ~\* \^\/api\/admin\(\?:\/\|\$\)/);
  assert.match(conf, /Strict-Transport-Security/);
  // El registro nunca lleva la cadena de consulta ($request, $request_uri, $args).
  const formato = /log_format mailway[\s\S]*?;\n/.exec(conf)?.[0] ?? '';
  assert.ok(formato.includes('$uri'));
  assert.doesNotMatch(formato, /\$request\b|\$request_uri|\$args|\$http_/);
});

test('pasarela: el español cuando el navegador no pide un idioma de Bulwark', () => {
  const conf = leer('deploy/bulwark/nginx/nginx.conf');
  // Al final y con la menor preferencia: cualquier idioma de Bulwark que pida el navegador gana.
  assert.match(conf, /map \$http_accept_language \$mw_idioma \{\s*default "\$http_accept_language, es;q=0\.001";\s*""\s+"es";\s*\}/);
  assert.match(conf, /proxy_set_header Accept-Language \$mw_idioma;/);
});

test('pasarela: Roundcube en /roundcube/ con la cabecera fijada y el límite solo en el acceso', () => {
  const conf = leer('deploy/bulwark/nginx/nginx.conf');
  // Roundcube se resuelve en cada uso: la pasarela arranca y sirve Bulwark aunque no esté.
  assert.match(conf, /^env MAILWAY_DISENO_ANTERIOR;$/m);
  assert.match(conf, /upstream roundcube \{[^}]*server mailway-webmail:80 resolve;[^}]*\}/);
  const roundcube = /location \^~ \/roundcube\/ \{([\s\S]*?)\n {8}\}/.exec(conf)?.[1] ?? '';
  assert.ok(roundcube, 'falta location ^~ /roundcube/');
  // Quita el prefijo y la cabecera la pone siempre la pasarela, nunca el navegador.
  assert.match(roundcube, /proxy_pass http:\/\/roundcube\/;/);
  assert.match(roundcube, /proxy_set_header X-Mailway-Diseno anterior;/);
  assert.match(roundcube, /proxy_set_header Host \$http_host;/);
  assert.match(roundcube, /proxy_set_header X-Forwarded-For \$mw_ip_real;/);
  for (const cabecera of ['Forwarded', 'CF-Connecting-IP', 'True-Client-IP']) {
    assert.match(roundcube, new RegExp(`proxy_set_header ${cabecera} "";`), cabecera);
  }
  assert.doesNotMatch(roundcube, /sub_filter/);
  // Retirado (MAILWAY_DISENO_ANTERIOR=0): vuelve a la raíz y olvida la elección. En la
  // dirección general no se retira: lo decide el buzón.
  assert.match(conf, /map "\$mw_general:\$mw_diseno_anterior" \$mw_roundcube_retirado \{\s*default 0;\s*"0:0"\s+1;\s*\}/);
  assert.match(roundcube, /if \(\$mw_roundcube_retirado\) \{[^}]*Max-Age=0[^}]*return 302 \/;\s*\}/);
  // El límite solo cuenta los POST a «?_task=login», con la misma condición
  // que el guarda de mailway_acceso (sin ella, Roundcube no intenta el acceso).
  assert.match(conf, /"~\^POST\\\|\(\?:\.\*&\)\?_task=login\(\?:&\|\$\)" 1;/);
  assert.ok(leer('deploy/roundcube/mailway_acceso/mailway_acceso.php').includes("'/(?:^|&)_task=login(?:&|$)/'"));
  assert.match(roundcube, /limit_req zone=mw_anterior_ip /);
  assert.match(roundcube, /limit_req zone=mw_anterior_instancia /);
  assert.match(conf, /location = \/roundcube \{\s*return 302 \/roundcube\/;\s*\}/);
  // La elección: un año, de todo el webmail, sin JavaScript ni otros sitios.
  // El valor de la cookie es el de siempre: quien ya la tenía sigue en Roundcube.
  assert.ok(conf.includes('"mw_diseno=anterior; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax"'));
  assert.match(conf, /map \$mw_diseno_anterior \$mw_destino_diseno \{\s*"0"\s+\/;\s*default \/roundcube\/;\s*\}/);
  assert.match(conf, /location = \/_mailway\/usar-roundcube \{\s*if \(\$mw_general\) \{\s*return 302 \/;\s*\}[^}]*return 302 \$mw_destino_diseno;\s*\}/);
  assert.match(conf, /location = \/_mailway\/usar-bulwark \{[^}]*Max-Age=0[^}]*return 302 \/;\s*\}/);
  assert.match(conf, /location = \/ \{\s*(?:#[^\n]*\n\s*)*if \(\$mw_raiz_general\) \{[^}]*"no-store"[^}]*return 302 \$mw_raiz_general;\s*\}\s*if \(\$mw_raiz_anterior\) \{\s*return 302 \/roundcube\/;\s*\}/);
  // Las direcciones de antes (marcadores, páginas abiertas) llevan a las de
  // ahora, sin copiar nada de la petición en la redirección.
  assert.match(conf, /location = \/anterior \{\s*return 302 \/roundcube\/;\s*\}/);
  assert.match(conf, /location \^~ \/anterior\/ \{\s*return 302 \/roundcube\/;\s*\}/);
  assert.match(conf, /location = \/_mailway\/diseno-anterior \{\s*return 302 \/_mailway\/usar-roundcube;\s*\}/);
  assert.match(conf, /location = \/_mailway\/nuevo-diseno \{\s*return 302 \/_mailway\/usar-bulwark;\s*\}/);
  // Bulwark sabe si se ofrece por la etiqueta del script, en todas sus páginas.
  const etiquetas = conf.match(/<script src="\/_mailway\/bienvenida\.js" data-diseno-anterior="\$mw_enlaza_roundcube" defer><\/script>/g) ?? [];
  assert.equal(etiquetas.length, 2);
  assert.match(leer('deploy/bulwark/nginx/mailway.js'), /export default \{[^}]*disenoAnterior[^}]*\}/);
  // Roundcube genera sus direcciones bajo /roundcube/ y enlaza con la ruta de la pasarela que vuelve a Bulwark.
  const configRoundcube = leer('deploy/roundcube/mailway.php');
  assert.ok(configRoundcube.includes("$config['request_path'] = '/roundcube/';"));
  assert.ok(configRoundcube.includes("$config['session_path'] = '/roundcube/';"));
  assert.ok(leer('deploy/roundcube/mailway_theme/mailway_theme.php').includes("'/_mailway/usar-bulwark'"));
  // Activo salvo con 0, en los dos compose.
  for (const compose of ['deploy/docker-compose.mail.yml', 'deploy/docker-compose.standalone.yml']) {
    assert.ok(leer(compose).includes('MAILWAY_DISENO_ANTERIOR: ${MAILWAY_DISENO_ANTERIOR:-1}'), compose);
  }
});

test('script de la pasarela: Roundcube por su nombre y la guía sin promesas de copia', () => {
  const script = leer('deploy/bulwark/nginx/bienvenida/bienvenida.js');
  assert.ok(script.includes("getAttribute('data-diseno-anterior') === '1'"));
  assert.ok(script.includes("var USAR_ROUNDCUBE_URL = '/_mailway/usar-roundcube';"));
  // El mismo enlace en la pantalla de acceso y en Configuración.
  assert.equal(script.match(/texto: 'Usar Roundcube'/g)?.length, 2);
  assert.ok(script.includes('Tus contactos y grupos de Roundcube se importarán en «Contactos».'));
  assert.ok(script.includes('Tus firmas de Roundcube se importarán en «Configuración».'));
  assert.doesNotMatch(script, /se copian/);
  // Bulwark y Roundcube son dos opciones: ninguno es el «nuevo» ni el «anterior».
  const textos = [...script.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]!);
  const conNombreViejo = textos.filter((t) => /diseño (?:anterior|nuevo)|nuevo diseño|correo (?:web )?anterior|Volver al /i.test(t));
  assert.deepEqual(conNombreViejo, []);
});

test('pasarela: varias cuentas (tope, ranuras, origen y acceso normal) sin la copia de la lista de cuentas', () => {
  const conf = leer('deploy/bulwark/nginx/nginx.conf');
  assert.match(conf, /js_set \$mw_agregar_cuenta_consulta mailway\.agregarCuenta;/);
  // En la dirección general, el acceso de Bulwark es el único de todos, salvo
  // para añadir otra cuenta a una sesión ya abierta.
  assert.match(conf, /map \$mw_agregar_cuenta_consulta \$mw_acceso_general_consulta \{\s*default 1;\s*1 +0;\s*\}/);
  const raiz = /\n {8}location \/ \{([\s\S]*?)\n {8}\}/.exec(conf)?.[1] ?? '';
  assert.match(raiz, /if \(\$mw_acceso_general\) \{\s*add_header Cache-Control "no-store" always;\s*add_header Strict-Transport-Security "max-age=31536000" always;\s*return 302 \/acceso;\s*\}/);
  // La copia de la lista de cuentas en el servidor de Bulwark: 404 sin preguntarle.
  const copia = /location ~\* (\^\/api\/account-archive\(\?:\/\|\$\)) \{\s*default_type application\/json;\s*return 404 '\{"error":"Not found"\}';\s*\}/.exec(conf);
  assert.ok(copia, 'falta el bloqueo de /api/account-archive');
  const rutaCopia = new RegExp(copia[1]!, 'i');
  for (const ruta of ['/api/account-archive', '/API/Account-Archive', '/api/account-archive/x']) assert.ok(rutaCopia.test(ruta), ruta);
  assert.ok(!rutaCopia.test('/api/account-archives'));

  const mailway = leer('deploy/bulwark/nginx/mailway.js');
  const nombres = ['json', 'decodificarConsulta', 'pideAgregarCuenta', 'agregarCuenta', 'ranuraDe', 'accesoNormal', 'esDeAqui', 'hostDe', 'cuentasAbiertas'];
  const fuente = nombres.map((nombre) => {
    const cuerpo = new RegExp(`function ${nombre}\\([\\s\\S]*?\\n\\}\\n`).exec(mailway)?.[0];
    assert.ok(cuerpo, nombre);
    return cuerpo;
  }).join('\n');
  const tope = /const TOPE_CUENTAS = \d+;/.exec(mailway)?.[0];
  assert.equal(tope, 'const TOPE_CUENTAS = 5;');
  // El mismo tope que en Roundcube.
  assert.match(leer('deploy/roundcube/mailway_multicuenta/mailway_multicuenta.php'), /public const TOPE = 5;/);
  type Peticion = { variables: { args?: string; host?: string }; headersIn: Record<string, string> };
  const f = new Function(`${tope}\n${fuente}\nreturn { agregarCuenta, ranuraDe, accesoNormal, esDeAqui, cuentasAbiertas };`)() as {
    agregarCuenta: (r: Peticion) => string;
    ranuraDe: (r: Peticion, cuerpo: string) => number | null;
    accesoNormal: (r: Peticion) => boolean;
    esDeAqui: (r: Peticion, cuerpo: string) => boolean;
    cuentasAbiertas: (r: Peticion) => number;
  };

  // Las ranuras ocupadas: las dos cookies de una cuenta cuentan una vez.
  const abiertas = (Cookie?: string) => f.cuentasAbiertas({ variables: {}, headersIn: Cookie === undefined ? {} : { Cookie } });
  assert.deepEqual([abiertas(), abiertas('jmap_session=; otra=1'), abiertas('jmap_session=a; jmap_stalwart_ctx=b'),
    abiertas('jmap_session=a; jmap_session_1=a; jmap_stalwart_ctx_1=b; jmap_stalwart_ctx_4=c')], [0, 0, 1, 3]);

  // La llave es un acceso normal en todos los webmail, no solo en el general.
  assert.match(mailway, /\n  cookies = cookies\.concat\(otrasCuentasBorradas\(r\)\);\n  if \(esGeneral\(r\)\)/);

  // La consulta se lee como Bulwark (URLSearchParams): nombre y valor decodificados.
  const pide = (args?: string, Cookie = 'jmap_session=abc') => f.agregarCuenta({ variables: { args }, headersIn: { Cookie } });
  for (const args of ['mode=add-account', 'username=ana%40cliente.test&mode=add-account', 'mode=add-account&_rsc=1a2b',
    'mode=add%2Daccount', 'mod%65=add-account', 'MODE=Add-Account', 'mode=+add-account+']) {
    assert.equal(pide(args), '1', args);
    assert.equal(pide(args, 'otra=1; jmap_session='), '0', `sin sesión: ${args}`);
  }
  for (const args of [undefined, '', 'mode=otro', 'modes=add-account', 'username=add-account', 'mode', 'mode=add-accounts',
    'mobile_redirect_uri=bulwarkmobile%3A%2F%2Fauth%2Fcallback']) {
    assert.equal(pide(args), '0', String(args));
  }

  // La ranura: de 0 a 4, la misma en la consulta y en el cuerpo; ante la duda, ninguna.
  const ranura = (args: string, cuerpo = '') => f.ranuraDe({ variables: { args }, headersIn: {} }, cuerpo);
  assert.deepEqual([ranura(''), ranura('slot=0'), ranura('slot=4'), ranura('slot=2', '{"slot":2}'), ranura('', '{"slot":3}'), ranura('all=true')],
    [0, 0, 4, 2, 3, -1]);
  for (const [args, cuerpo] of [['slot=5'], ['slot=10'], ['slot=-1'], ['slot='], ['slot=x'], ['slot=0&slot=1'], ['slo%74=7'],
    ['slot=1', '{"slot":2}'], ['', '{"slot":"1 "}'], ['', '{"slot":null}']] as [string, string?][]) {
    assert.equal(ranura(args, cuerpo), null, `${args} ${cuerpo ?? ''}`);
  }

  // Un acceso normal borra las demás cuentas; añadir otra o renovar la sesión, no.
  const normal = (Referer?: string) => f.accesoNormal({ variables: {}, headersIn: Referer === undefined ? {} : { Referer } });
  for (const de of [undefined, '', 'https://w.test/login', 'https://w.test/es/login?username=a', 'https://w.test/es/login?mode=otro']) {
    assert.equal(normal(de), true, String(de));
  }
  for (const de of ['https://w.test/es/login?mode=add-account', 'https://w.test/es/mail', 'https://w.test/es/settings?x=/login']) {
    assert.equal(normal(de), false, de);
  }
});

test('script de la pasarela: varias cuentas sin su copia en el servidor y el aviso de las notificaciones en una frase', () => {
  const script = leer('deploy/bulwark/nginx/bienvenida/bienvenida.js');
  // Solo CSS con atributos estables de Bulwark (no sus textos), en una hoja adoptada.
  assert.ok(script.includes(`'[data-settings-section="profile"] ~ [data-settings-section="backup"]{display:none!important}'`));
  // Añadir otra cuenta sigue a la vista, y sin lo que abriría una sesión nueva.
  assert.ok(!script.includes('[data-testid="add-account"]{display:none'));
  assert.match(script, /CON_ROUNDCUBE && !anadiendoCuenta\(\)/);
  assert.match(script, /llaveDisponible !== true \|\| anadiendoCuenta\(\)/);
  assert.ok(script.includes('document.adoptedStyleSheets = document.adoptedStyleSheets.concat([hojaCuentas]);'));
  // Sin hojas adoptadas, la <style> solo en un <head> que React ya ha recorrido.
  assert.ok(script.includes("if (document.getElementById('mailway-cuentas') || !hidratado(document.head)) return;"));
  // El aviso de Bulwark, en una frase: se cambia el texto exacto, nunca el HTML.
  const largo = 'Recibe notificaciones del sistema para correo nuevo cuando este sitio está cerrado. Se entrega a través del relay push de ' +
    'Bulwark; el relay nunca ve el contenido del correo.';
  const corto = 'Recibe un aviso cuando llegue correo nuevo, aunque tengas el correo cerrado.';
  assert.ok(script.includes(`'${largo}':\n      '${corto}',`));
  assert.match(corto, /^[^.]+\.$/);
  assert.doesNotMatch(corto, /se va a|\bsol[oa]\b/i);
  assert.ok(script.includes('if (hidratado(nodo.parentElement)) nodo.nodeValue = TEXTOS_CORTOS[nodo.nodeValue];'));
  assert.ok(script.includes(".observe(document.body, { childList: true, subtree: true, characterData: true });"));
});

test('script de la pasarela: la sesión se cierra como en Roundcube', () => {
  const script = leer('deploy/bulwark/nginx/bienvenida/bienvenida.js');
  // El mismo aviso que el complemento mailway_sesion de Roundcube.
  const aviso = /\$labels\['clave_cambiada'\] = '([^']+)';/.exec(leer('deploy/roundcube/mailway_sesion/localization/es_ES.inc'))?.[1];
  assert.ok(aviso);
  assert.ok(script.includes(`clave: '${aviso}'`), 'el aviso de contraseña cambiada no es el de Roundcube');
  // La misma inactividad que session_lifetime de Roundcube (en minutos).
  const minutos = /\$config\['session_lifetime'\] = (\d+);/.exec(leer('deploy/roundcube/mailway.php'))?.[1];
  assert.ok(minutos);
  assert.ok(script.includes(`var INACTIVIDAD_MS = ${minutos} * 60 * 1000;`), 'la inactividad no es la de Roundcube');
  // Lo que cierra la sesión: las cookies de «Recordarme» de todas las cuentas,
  // por la ruta que la pasarela deja pasar (DELETE en /api/auth/session).
  assert.ok(script.includes("'/api/auth/session?all=true', { method: 'DELETE'"));
  assert.match(leer('deploy/bulwark/nginx/nginx.conf'), /location ~\* \^\/api\/auth\/\(\?:verify\|stalwart-context\|session\)\$/);
  const sintaxis = spawnSync(process.execPath, ['--check', path.join(RAIZ, 'deploy/bulwark/nginx/bienvenida/bienvenida.js')], {
    encoding: 'utf8',
  });
  assert.equal(sintaxis.status, 0, sintaxis.stderr);
});

test('pasarela: cierra los accesos de las aplicaciones y las peticiones a terceros de Bulwark 1.22', () => {
  const conf = leer('deploy/bulwark/nginx/nginx.conf');
  const sinUso = /location ~\* \^\/api\/auth\/\(\?:([^)]+)\)\(\?:\/\|\$\) \{\s*default_type application\/json;\s*return 404/.exec(conf);
  assert.ok(sinUso, 'regla de los accesos que Mailway no usa');
  assert.deepEqual(sinUso[1]!.split('|').sort(), [
    'desktop-handoff',
    'desktop-oauth',
    'discover-server',
    'handoff',
    'pair',
    'reauth',
    'sso',
    'totp-token-exchange',
  ]);
  const terceros = /location ~\* \^\/api\/\(\?:((?:[a-z-]+\|)*favicon(?:\|[a-z-]+)*)\)\(\?:\/\|\$\) \{\s*default_type application\/json;\s*return 404/.exec(conf);
  assert.ok(terceros, 'regla de las peticiones a terceros');
  assert.deepEqual(terceros[1]!.split('|').sort(), ['bimi', 'favicon', 'remote-content', 'translate']);
});

test('marca de la instancia: las copias para Bulwark son las del correo web, con la firma de Nubimio', () => {
  // El icono verde de Mailway es solo del panel de gestión: el correo de cada
  // persona conserva el de Nubimio, igual en Bulwark y en Roundcube.
  assert.equal(leer('deploy/bulwark/marca/mailway/favicon.svg'), leer('deploy/roundcube/mailway_theme/favicon.svg'));
  // Con su tamaño (64×64): la pantalla de acceso de Bulwark solo le pone un
  // máximo (LOGIN_LOGO_MAX_*) y un SVG sin tamaño propio se queda en 0×0.
  const logo = leer('deploy/bulwark/marca/mailway/logo.svg');
  assert.match(logo, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="64" height="64" viewBox="0 0 512 512">/);
  // El de Nubimio (kit de marca): el círculo noche y el guion cian.
  assert.ok(logo.includes('fill="#131928"') && logo.includes('fill="#0bb5d8"'));
  assert.equal(logo.replace(' width="64" height="64"', ''), leer('deploy/roundcube/mailway_theme/logo.svg'));
});

test('marca de la instancia: el símbolo para el modo oscuro y la letra del nombre, en el propio webmail', () => {
  // El mismo dibujo con el círculo más claro.
  const sinNota = (svg: string) => svg.replace(/<!--[\s\S]*?-->/, '').replace(/\s+/g, ' ');
  assert.equal(sinNota(leer('deploy/bulwark/marca/mailway/logo-oscuro.svg')).replace('#2d364b', '#131928'), sinNota(leer('deploy/bulwark/marca/mailway/logo.svg')));
  const entorno = leer('deploy/bulwark/bulwark.env');
  assert.match(entorno, /^APP_LOGO_DARK_URL=\/branding\/mailway\/logo-oscuro\.svg$/m);
  assert.match(entorno, /^LOGIN_LOGO_DARK_URL=\/branding\/mailway\/logo-oscuro\.svg$/m);
  const tema = leer('deploy/bulwark/nginx/bienvenida/tema.css');
  assert.ok(tema.includes('src: url("/branding/mailway/figtree.woff2") format("woff2");'));
  assert.equal(fs.readFileSync(path.join(RAIZ, 'deploy/bulwark/marca/mailway/figtree.woff2')).subarray(0, 4).toString('latin1'), 'wOF2');
});

test('script de la pasarela: la guía sustituye al aviso y al recorrido de Bulwark, con teclas de verdad', () => {
  const script = leer('deploy/bulwark/nginx/bienvenida/bienvenida.js');
  // Ocultos desde la hoja de estilos: no llegan a verse.
  assert.match(leer('deploy/bulwark/nginx/bienvenida/tema.css'), /\[data-welcome\],\n\[data-tour-layer\] \{\n {2}display: none !important;/);
  for (const texto of ['Tour introductorio', 'Reiniciar tour', 'Haz un recorrido por la interfaz']) assert.ok(script.includes(`'${texto}': '`), texto);
  assert.ok(script.includes("el('kbd', { texto: t[0] })"));
  // Ninguna frase de la guía mete la tecla en el texto.
  const guia = /function pasosPara\([\s\S]*?\n {2}\}\n/.exec(script)?.[0];
  assert.ok(guia);
  assert.doesNotMatch(guia.replaceAll('data-tour', ''), /tecla [A-Z/?]\b|\btour\b|Pulsa [a-z?]\b [a-z]/);
});

test('imágenes fijadas: README, entorno y ensayo usan las mismas', () => {
  const ensayo = leer('deploy/bulwark/prueba.sh');
  const readme = leer('deploy/bulwark/README.md');
  for (const imagen of [
    /ghcr\.io\/bulwarkmail\/webmail:1\.22\.2@sha256:[0-9a-f]{64}/,
    /nginx:1\.30\.9-alpine@sha256:[0-9a-f]{64}/,
  ]) {
    const enEnsayo = imagen.exec(ensayo)?.[0];
    assert.ok(enEnsayo, `falta ${imagen} en prueba.sh`);
    assert.ok(readme.includes(enEnsayo), `README y prueba.sh no fijan la misma imagen (${enEnsayo})`);
  }
  const entorno = leer('deploy/bulwark/bulwark.env');
  for (const linea of [
    'STALWART_FEATURES=false',
    'STALWART_ADMIN_ACCESS=off',
    'TRUSTED_PROXY_DEPTH=1',
    'COOKIE_SECURE=true',
    // Sin ella, Bulwark recuerda cada acceso 30 días.
    'LOGIN_SHOW_REMEMBER_ME=true',
    // Acceso de la aplicación de escritorio desde el navegador (1.21+): comprueba
    // contraseñas sin pasar por el acceso por cliente.
    'DESKTOP_BROWSER_SIGN_IN=false',
  ]) {
    assert.ok(entorno.split('\n').includes(linea), linea);
  }
  // Docker toma el valor literal: sin comillas ni comentarios en la misma línea.
  for (const linea of entorno.split('\n').filter((l) => l && !l.startsWith('#'))) {
    assert.match(linea, /^[A-Z][A-Z0-9_]*=[^"'#\s]*$/, linea);
  }
});

test('plantillas de partida: cada negocio sustituye las de todos en sus dominios', () => {
  const todos = plantillasDePartida();
  const { scopes } = politicaBulwark({
    negocios: [
      { id: 'cli_B', nombre: 'Gestoría <Sur> & {{x}}', dominios: ['sur.test'] },
      { id: 'cli_A', nombre: 'nubimio', cursor: true, dominios: ['nubimio.test', 'nbm.test'] },
      { id: 'cli_C', nombre: 'Sin dominios', dominios: [] },
    ],
  });
  assert.deepEqual(scopes.map((a) => a.id), ['negocio-cli-a', 'negocio-cli-b']);
  assert.deepEqual(scopes[0]!.match.domains, ['nbm.test', 'nubimio.test']);
  const [propias, ajenas] = scopes.map((a) => a.policy.organisation.templates.library);
  // Mismos identificadores: sustituyen, no se suman.
  assert.deepEqual(propias!.map((t) => t.id), todos.map((t) => t.id));
  assert.match(propias![0]!.body, /nubimio<span style="color: #007e9c">_<\/span>/);
  assert.match(ajenas![0]!.body, /Gestoría &lt;Sur&gt; &amp; x<\/strong>/);
  assert.doesNotMatch(todos[0]!.body, /border-bottom/);
  // La general no habla de facturas ni de presupuestos: solo la cabecera y el hueco del mensaje.
  assert.equal(todos[0]!.id, 'mailway-general');
  assert.equal(todos[0]!.subject, '');
  assert.match(todos[0]!.body, /^<p[^>]*>Hola, \{\{nombre:\[Nombre\]\}\}:<\/p><p[^>]*>\[Mensaje\]<\/p><p[^>]*>Un saludo,<br>\{\{sender_name\}\}<\/p>$/);
  // Los campos {{…}} son los que Bulwark pide al aplicar y avisa al enviar.
  for (const t of todos) {
    assert.match(t.body, /\{\{nombre:\[Nombre\]\}\}/);
    // Todo campo que no rellena Bulwark lleva de partida algo que avisa al enviar.
    for (const [, campo, partida] of t.body.matchAll(/\{\{(\w+)(?::([^{}]*))?\}\}/g)) {
      if (campo !== 'sender_name') assert.match(partida ?? '', /^\[\p{Lu}\p{Ll}+\]$/u, `${t.id}: ${campo}`);
    }
    // El asunto va sin valores de partida y toma los del cuerpo.
    for (const [, campo] of t.subject.matchAll(/\{\{(\w+)\}\}/g)) assert.ok(t.body.includes(`{{${campo}:`), `${t.id}: ${campo}`);
    assert.doesNotMatch(t.subject, /:\[/);
  }
});

/** Los píxeles RGB de un PNG de color real o con paleta de 4 bits, con las filas sin filtro o con el de «arriba». */
function pixeles(png: Buffer): Buffer {
  const ancho = png.readUInt32BE(16);
  const conPaleta = png[25] === 3;
  let paleta = Buffer.alloc(0);
  const idat: Buffer[] = [];
  for (let i = 8; i < png.length; i += png.readUInt32BE(i) + 12) {
    const datos = png.subarray(i + 8, i + 8 + png.readUInt32BE(i));
    const tipo = png.toString('latin1', i + 4, i + 8);
    if (tipo === 'PLTE') paleta = datos;
    if (tipo === 'IDAT') idat.push(datos);
  }
  const crudo = inflateSync(Buffer.concat(idat));
  const bytesFila = conPaleta ? ancho / 2 : ancho * 3;
  let anterior = Buffer.alloc(bytesFila);
  const filas: Buffer[] = [];
  for (let o = 0; o < crudo.length; o += bytesFila + 1) {
    const fila = Buffer.from(crudo.subarray(o + 1, o + 1 + bytesFila));
    if (crudo[o] === 2) for (let k = 0; k < bytesFila; k++) fila[k] = (fila[k]! + anterior[k]!) & 255;
    else assert.equal(crudo[o], 0);
    anterior = fila;
    filas.push(conPaleta ? Buffer.concat([...fila].flatMap((v) => [v >> 4, v & 15].map((c) => paleta.subarray(c * 3, c * 3 + 3)))) : fila);
  }
  return Buffer.concat(filas);
}

test('plantillas de partida: un logotipo con degradado conserva todos sus colores', () => {
  const ancho = 300;
  const alto = 80;
  const crudo = Buffer.alloc(alto * (ancho * 3 + 1));
  for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) crudo.set([(x * 255) / ancho, 90, 200], y * (ancho * 3 + 1) + 1 + x * 3);
  const trozo = (tipo: string, datos: Buffer): Buffer => {
    const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
    const [largo, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    largo.writeUInt32BE(datos.length);
    crc.writeUInt32BE(crc32(cuerpo));
    return Buffer.concat([largo, cuerpo, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr.set([8, 2], 8);
  const logo = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), trozo('IHDR', ihdr), trozo('IDAT', deflateSync(crudo)), trozo('IEND', Buffer.alloc(0))]);
  const [t] = plantillasDePartida({ nombre: 'Taller', logo });
  const enviada = Buffer.from(/base64,([^"]+)/.exec(t!.body)![1]!, 'base64');
  assert.equal(enviada[25], 2, 'color real');
  assert.equal(enviada.toString('latin1', 37, 41), 'pHYs');
});

test('plantillas de partida: la cabecera es la de los correos automáticos', () => {
  const logo = fs.readFileSync(path.join(__dirname, '../assets/correo/logo-blanco.png'));
  for (const t of plantillasDePartida({ nombre: 'nubimio', cursor: true, logo })) {
    const [, base64, alt] = /<img src="data:image\/png;base64,([^"]+)" alt="([^"]*)" width="600"/.exec(t.body)!;
    const enviada = Buffer.from(base64!, 'base64');
    // Va al doble de resolución (pHYs), justo tras la cabecera del PNG, y con 16 colores como mucho.
    assert.equal(enviada.toString('latin1', 37, 41), 'pHYs');
    assert.equal(enviada.readUInt32BE(50), crc32(enviada.subarray(37, 50)));
    assert.deepEqual([enviada.readUInt32BE(16), enviada.readUInt32BE(20), enviada[24], enviada[25]], [1200, 352, 4, 3]);
    // Los mismos píxeles que la de los correos automáticos, salvo en los bordes.
    const original = pixeles(piezasCorreo(logo, 'nubimio', alt!.replace(/^nubimio( · )?/, ''))!.imagenes[0]!.content);
    const ligera = pixeles(enviada);
    let distintos = 0;
    for (let i = 0; i < original.length; i += 3) if (original.compare(ligera, i, i + 3, i, i + 3) !== 0) distintos++;
    assert.ok(distintos / (original.length / 3) < 0.03, `${t.id}: ${distintos} píxeles distintos`);
    // Bulwark guarda una copia en la cuenta del titular si ocupa 8 KB como mucho, con su id y sus fechas; se
    // deja sitio para lo que añada.
    const copia = { ...t, id: randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), isFavorite: false };
    assert.ok(Buffer.byteLength(JSON.stringify(copia)) < 7700, `${t.id}: ${Buffer.byteLength(JSON.stringify(copia))} bytes`);
    // Bulwark corta el cuerpo en 64 KiB.
    assert.ok(t.body.length < 64 * 1024, `${t.id}: ${t.body.length}`);
  }
  // La política no crece sin límite: 40 negocios con imagen, y el de Nubimio siempre.
  const muchos = Array.from({ length: 45 }, (_, i) => ({ id: `c${i}`, nombre: `N${i}`, logo, dominios: [`n${i}.test`], cursor: i === 44 }));
  const conImagen = politicaBulwark({ negocios: muchos }).scopes.filter((a) => a.policy.organisation.templates.library[0]!.body.includes('<img'));
  assert.equal(conImagen.length, 40);
  assert.ok(conImagen.some((a) => a.id === 'negocio-c44'));
  // Un logotipo que no se puede leer: el nombre en texto.
  const [rota] = plantillasDePartida({ nombre: 'Taller', logo: Buffer.from('no es un PNG') });
  assert.match(rota!.body, /<strong>Taller<\/strong>/);
  assert.doesNotMatch(rota!.body, /<img/);
});
