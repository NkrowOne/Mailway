#!/usr/bin/env node
// Las pantallas del panel en el móvil y en la tableta: arranca Mailway con el motor de demostración, crea
// clientes con nombres normales y extremos y abre cada pantalla como administración, como cliente y como
// titular de un buzón. Falla si algo se superpone, se corta, se sale o desplaza la página en horizontal,
// y si las pestañas de Ajustes pierden lo escrito (pestanas.mjs).
//
//   npm run build -w web && npm run pantallas
//
// Con PANTALLAS_CAPTURAS=<carpeta>, deja ahí una captura de cada fallo. Chromium: el de Playwright
// (npx playwright-core install chromium) o el de CHROMIUM_PATH.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pestanasDeAjustes } from './pestanas.mjs';
import { recorrer } from './recorrer.mjs';
import { estadoMasivoDeBuzones } from './estado-masivo.mjs';

const RAIZ = resolve(import.meta.dirname, '../..');
if (!existsSync(join(RAIZ, 'web/dist/index.html'))) {
  console.error('Falta la web compilada: npm run build -w web.');
  process.exit(2);
}

const puerto = await new Promise((listo) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => listo(port));
  });
});
const base = `http://127.0.0.1:${puerto}`;
const datos = await mkdtemp(join(tmpdir(), 'pantallas-'));
const registro = [];
const servidor = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: join(RAIZ, 'server'),
  env: {
    PATH: process.env.PATH, HOME: datos, HOST: '127.0.0.1', PORT: String(puerto),
    MAILWAY_DATA_DIR: datos, MAILWAY_SECRET: 'prueba-de-pantallas-secreto-de-mailway', MAILWAY_DEMO: '1',
    MAILWAY_DNS_OFFLINE: '1', MAILWAY_WATCHDOG_DISABLED: '1',
    MAILWAY_PANEL_URL: base, MAILWAY_MAIL_HOSTNAME: 'mail.pantallas.test', MAILWAY_PUBLIC_IP: '203.0.113.10',
  },
});
for (const salida of [servidor.stdout, servidor.stderr]) salida.on('data', (d) => registro.push(String(d)));

const CLAVE = 'prueba-de-pantallas-1';
const ADMIN = { email: 'administracion@pantallas.test', name: 'Administración', password: CLAVE };
// Casi tan largos como se admiten y con palabras sin sitio por donde partir.
const CLIENTES = [
  { nombre: 'Panadería Luna', contacto: 'Ana García', correo: 'ana@panaderia-luna.test', dominio: 'panaderia-luna.test', buzon: 'hola' },
  {
    nombre: 'ElectrodomesticosYSuministrosIndustriales.com, S. Coop. Andaluza',
    contacto: 'Maximiliana Fernández de Córdoba y Bustamante-Etxeberria',
    correo: 'administracion.facturacion.proveedores@electrodomesticosysuministrosindustriales.test',
    dominio: 'electrodomesticosysuministrosindustriales.test',
    buzon: 'administracion.facturacion.proveedores',
    // Con todo lo contratado en uso: su aviso y la nota de la ficha.
    contratados: 1,
  },
];

/** Una sesión propia de la API. */
function sesion() {
  let cookie = '';
  return async (metodo, ruta, cuerpo) => {
    const r = await fetch(base + ruta, {
      method: metodo,
      headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`${metodo} ${ruta} responde ${r.status}: ${texto.slice(0, 300)}`);
    const puesta = r.headers.getSetCookie()[0];
    if (puesta) cookie = puesta.split(';')[0];
    return texto ? JSON.parse(texto) : {};
  };
}

const entrarPor = (ruta, cuerpo) => async (pagina) => {
  await pagina.goto(`${base}/login`);
  const estado = await pagina.evaluate(async ([r, c]) => (await fetch(r, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) })).status, [ruta, cuerpo]);
  if (estado !== 200) throw new Error(`${ruta} responde ${estado} a ${cuerpo.email}.`);
};

let codigo = 0;
try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
    if (i > 150 || servidor.exitCode !== null) throw new Error('Mailway no arranca.');
    await new Promise((r) => setTimeout(r, 200));
  }
  const api = sesion();
  await api('POST', '/api/setup/admin', ADMIN);
  await api('POST', '/api/setup/complete', {});
  const { plans } = await api('GET', '/api/plans');
  const enlaces = [];
  for (const c of CLIENTES) {
    const { client } = await api('POST', '/api/clients', {
      name: c.nombre, planId: plans.at(-1).id, contactEmail: c.correo, user: { email: c.correo, name: c.contacto, password: CLAVE },
    });
    const { domain } = await api('POST', '/api/domains', { domain: c.dominio, clientId: client.id });
    await api('POST', `/api/demo/domains/${domain.id}/ownership`);
    const { mailbox } = await api('POST', '/api/mailboxes', { domainId: domain.id, localPart: c.buzon, displayName: c.contacto, password: CLAVE });
    c.direccion = mailbox.email;
    if (!c.contratados) {
      const segundo = await api('POST', '/api/mailboxes', { domainId: domain.id, localPart: 'soporte', displayName: 'Soporte', password: CLAVE });
      c.buzonesMasivos = [c.direccion, segundo.mailbox.email];
    }
    if (c.contratados) await api('PATCH', `/api/clients/${client.id}`, { buzonesContratados: c.contratados });
    await api('POST', '/api/aliases', { domainId: domain.id, localPart: `${c.buzon}.copia`, destinations: [mailbox.email] });
    await api('POST', '/api/apikeys', { clientId: client.id, name: `Web de ${c.dominio}`.slice(0, 60), senderMailboxId: mailbox.id });
    await api('POST', '/api/forms', { clientId: client.id, name: `Contacto de ${c.dominio}`.slice(0, 60), recipientMailboxId: mailbox.id, allowedOrigins: [`https://www.${c.dominio}`] });
    await api('POST', `/api/mailboxes/${mailbox.id}/app-passwords`, { name: 'Teléfono de administración y facturación' });
    const { link } = await api('POST', `/api/mailboxes/${mailbox.id}/setup-links`, {});
    enlaces.push(new URL(link.url).pathname);
  }

  const soloEstado = process.env.PANTALLAS_SOLO_ESTADO_MASIVO === '1';
  const { fallos, vistas } = soloEstado ? { fallos: [], vistas: 0 } : await recorrer(base, [
    { nombre: 'administración', entrar: entrarPor('/api/auth/login', ADMIN), inicio: ['/'] },
    ...CLIENTES.map((c) => ({ nombre: c.dominio, entrar: entrarPor('/api/auth/login', { email: c.correo, password: CLAVE }), inicio: ['/'] })),
    ...CLIENTES.map((c) => ({ nombre: c.direccion, entrar: entrarPor('/api/portal/login', { email: c.direccion, password: CLAVE }), inicio: ['/mi-buzon'] })),
    { nombre: 'sin sesión', entrar: async () => undefined, inicio: ['/login', ...enlaces] },
  ], { omitir: /^\/(api|webmail|v1)\// });
  if (!soloEstado) fallos.push(...(await pestanasDeAjustes(base, entrarPor('/api/auth/login', ADMIN))));
  const c = CLIENTES.find((c) => c.buzonesMasivos);
  fallos.push(...(await estadoMasivoDeBuzones(base, entrarPor('/api/auth/login', { email: c.correo, password: CLAVE }), c.buzonesMasivos)));
  if (fallos.length > 0) {
    codigo = 1;
    console.error(`${fallos.length} fallos en ${vistas} pantallas:`);
    for (const f of fallos) console.error(`  - ${f}`);
  } else console.log(soloEstado ? 'Flujo de suspensión y reactivación de buzones revisado en el móvil.' : `${vistas} pantallas revisadas en el móvil y en la tableta: ninguna se rompe.`);
} catch (e) {
  codigo = 1;
  console.error(e.message, `\n${registro.join('').split('\n').filter((l) => /"level":[56]0/.test(l)).slice(-20).join('\n')}`);
} finally {
  servidor.kill();
  await rm(datos, { recursive: true, force: true });
}
process.exit(codigo);
