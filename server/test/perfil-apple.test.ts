import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mobileconfigPlist, principalDav, stableUuid, type ConnectionSettings } from '../src/modules/connection';

/*
 * Perfil de iPhone, iPad y Mac: además del correo, el calendario (CalDAV) y
 * los contactos (CardDAV) del buzón, contra el nombre del servidor de correo.
 * El descubrimiento (/.well-known/caldav → /dav/cal, principal en
 * /dav/pal/<usuario>/) se comprobó con un Stalwart 0.16.25 real.
 */

const settings: ConnectionSettings = {
  brandName: 'Proveedor & Cía',
  imap: { host: 'mail.proveedor.test', port: 993, security: 'SSL/TLS' },
  smtp: { host: 'mail.proveedor.test', port: 465, security: 'SSL/TLS' },
  smtpAlt: { host: 'mail.proveedor.test', port: 587, security: 'STARTTLS' },
  webmailUrl: 'https://webmail.proveedor.test',
};

/** Bloques <dict> de PayloadContent, en orden. */
function cargas(plist: string): string[] {
  const contenido = plist.slice(plist.indexOf('<array>'), plist.indexOf('</array>'));
  return contenido.split('<dict>').slice(1);
}

/** Valor de una clave de una carga (string o integer). */
function valor(carga: string, clave: string): string | undefined {
  const m = new RegExp(`<key>${clave}</key>\\s*<(?:string|integer)>([^<]*)</`).exec(carga);
  return m?.[1];
}

test('perfil de Apple: correo, calendario y contactos del mismo buzón', () => {
  const plist = mobileconfigPlist({ email: 'ana@cliente-a.test', settings });
  const [correo, calendario, contactos, ...resto] = cargas(plist);
  assert.equal(resto.length, 0);
  assert.equal(valor(correo!, 'PayloadType'), 'com.apple.mail.managed');

  assert.equal(valor(calendario!, 'PayloadType'), 'com.apple.caldav.account');
  assert.equal(valor(calendario!, 'CalDAVHostName'), 'mail.proveedor.test');
  assert.equal(valor(calendario!, 'CalDAVPort'), '443');
  assert.match(calendario!, /<key>CalDAVUseSSL<\/key>\s*<true\/>/);
  assert.equal(valor(calendario!, 'CalDAVUsername'), 'ana@cliente-a.test');
  assert.equal(valor(calendario!, 'CalDAVPrincipalURL'), 'https://mail.proveedor.test/dav/pal/ana%40cliente-a.test/');
  assert.equal(valor(calendario!, 'CalDAVAccountDescription'), 'Calendario ana@cliente-a.test');

  assert.equal(valor(contactos!, 'PayloadType'), 'com.apple.carddav.account');
  assert.equal(valor(contactos!, 'CardDAVHostName'), 'mail.proveedor.test');
  assert.equal(valor(contactos!, 'CardDAVPort'), '443');
  assert.match(contactos!, /<key>CardDAVUseSSL<\/key>\s*<true\/>/);
  assert.equal(valor(contactos!, 'CardDAVUsername'), 'ana@cliente-a.test');
  assert.equal(valor(contactos!, 'CardDAVPrincipalURL'), 'https://mail.proveedor.test/dav/pal/ana%40cliente-a.test/');

  // Sin contraseña: el sistema la pide al instalar cada cuenta.
  assert.doesNotMatch(plist, /Password<\/key>\s*<string>/);
  // Bien formado: cada <dict> se cierra y la marca va escapada.
  assert.equal(plist.split('<dict>').length, plist.split('</dict>').length);
  assert.match(plist, /<string>Proveedor &amp; Cía<\/string>/);
});

test('perfil de Apple: con contraseña (enlace de bienvenida), la lleva en las tres cuentas', () => {
  const plist = mobileconfigPlist({ email: 'ana@cliente-a.test', settings, password: 'a<b&c' });
  for (const clave of ['IncomingPassword', 'CalDAVPassword', 'CardDAVPassword']) {
    assert.match(plist, new RegExp(`<key>${clave}</key>\\s*<string>a&lt;b&amp;c</string>`), clave);
  }
});

test('perfil de Apple: con el usuario del motor y los identificadores de la semilla', () => {
  // Durante un cambio de dominio el buzón entra con su usuario anterior; el
  // perfil nació con la dirección vieja y volver a instalarlo sustituye las
  // tres cuentas en vez de duplicarlas.
  const plist = mobileconfigPlist({
    email: 'ana@nuevo.test',
    usuario: 'ana@viejo.test',
    semilla: 'ana@viejo.test',
    settings,
  });
  const [, calendario, contactos] = cargas(plist);
  assert.equal(valor(calendario!, 'CalDAVUsername'), 'ana@viejo.test');
  assert.equal(valor(contactos!, 'CardDAVUsername'), 'ana@viejo.test');
  assert.equal(valor(calendario!, 'CalDAVPrincipalURL'), principalDav('mail.proveedor.test', 'ana@viejo.test'));
  assert.equal(valor(calendario!, 'PayloadUUID'), stableUuid('mobileconfig-calendario:ana@viejo.test'));
  assert.equal(valor(contactos!, 'PayloadUUID'), stableUuid('mobileconfig-contactos:ana@viejo.test'));
  assert.equal(valor(calendario!, 'CalDAVAccountDescription'), 'Calendario ana@nuevo.test');
});
