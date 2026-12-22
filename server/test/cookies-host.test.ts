/**
 * Prefijo `__Host-` de las cookies de sesión: en producción, con las tres
 * condiciones que exige el navegador (Secure, Path=/ y sin Domain). La app se
 * arranca aquí en modo producción, que es donde se aplica.
 */
import './env';
process.env.NODE_ENV = 'production';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const ADMIN = { email: 'admin@mailway.test', password: 'clave-admin-segura' };

test('panel y «Mi buzón»: la cookie cumple el prefijo, abre la sesión y se borra; la de antes ya no vale', async () => {
  const { config } = await import('../src/config');
  assert.equal(config.isProduction, true);
  const { adminContext, cookieFrom, createClient, createDomain, createMailbox } = await import('./helpers');
  const { app, adminCookie } = await adminContext();
  assert.match(adminCookie, /^__Host-mailway_session=/);

  const comprobar = (cabecera: unknown, nombre: string) => {
    const linea = String(Array.isArray(cabecera) ? cabecera[0] : cabecera);
    assert.ok(linea.startsWith(`${nombre}=`), linea);
    assert.match(linea, /; Path=\/(;|$)/);
    assert.match(linea, /; Secure(;|$)/);
    if (!linea.startsWith(`${nombre}=;`)) assert.match(linea, /; HttpOnly(;|$)/);
    assert.doesNotMatch(linea, /Domain=/i);
  };
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: ADMIN });
  comprobar(login.headers['set-cookie'], '__Host-mailway_session');
  const yo = async (cookie: string) => (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user;
  assert.equal((await yo(adminCookie)).email, ADMIN.email);
  assert.equal(await yo(adminCookie.replace('__Host-', '')), null);
  const salida = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: adminCookie } });
  // Sin Secure y Path=/ el navegador también rechazaría el borrado.
  comprobar(salida.headers['set-cookie'], '__Host-mailway_session');
  assert.equal(await yo(adminCookie), null);

  // «Mi buzón», con un buzón de verdad.
  const ctx = await adminContext();
  const { clientId } = await createClient(ctx);
  const { domainId } = await createDomain(ctx, clientId);
  const buzon = await createMailbox(ctx, domainId);
  const entrada = await app.inject({
    method: 'POST',
    url: '/api/portal/login',
    payload: { email: buzon.email, password: buzon.password },
  });
  assert.equal(entrada.statusCode, 200, entrada.body);
  comprobar(entrada.headers['set-cookie'], '__Host-mailway_buzon');
  const titular = cookieFrom(entrada);
  const miBuzon = (cookie: string) => app.inject({ method: 'GET', url: '/api/portal/me', headers: { cookie } });
  assert.equal((await miBuzon(titular)).statusCode, 200);
  assert.equal((await miBuzon(titular.replace('__Host-', ''))).statusCode, 401);
  const cierre = await app.inject({ method: 'POST', url: '/api/portal/logout', headers: { cookie: titular } });
  comprobar(cierre.headers['set-cookie'], '__Host-mailway_buzon');
  assert.equal((await miBuzon(titular)).statusCode, 401);
});
