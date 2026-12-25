// La escala única de estados (Diseño, 25-12): todo estado lleva color, icono y palabra, y el gris
// queda para lo inactivo, anulado, sin empezar o sin comprobar. Un tono sin color, icono o contraste
// hace fallar esta prueba.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { estadoInvitacion } from '../../web/src/lib/bienvenida';
import { lecturaDominio, veredictoAccion } from '../../web/src/lib/cloudflare';
import { etiquetaHost, veredictoHost } from '../../web/src/lib/rutas';
import { veredictoToken } from '../../web/src/lib/tokens';

const WEB = path.resolve(__dirname, '../../web/src');
const TONOS = ['normal', 'vigilar', 'fuera', 'curso', 'sin-dato'] as const;
const leer = (f: string) => readFileSync(path.join(WEB, f), 'utf8');

test('cada tono tiene su icono, su color y su fondo, con un contraste de 4,5:1 o más', () => {
  const kit = leer('ui/kit.tsx');
  const css = leer('styles.css');
  const tailwind = readFileSync(path.join(WEB, '../tailwind.config.js'), 'utf8');
  const variable = (nombre: string) => {
    assert.match(tailwind, new RegExp(`(?:^|[\\s{,])['"]?${nombre}['"]?: 'rgb\\(var\\(--${nombre}\\)`, 'm'), `falta «${nombre}» en tailwind.config.js`);
    const v = css.match(new RegExp(`--${nombre}: (\\d+) (\\d+) (\\d+);`));
    assert.ok(v, `falta --${nombre} en styles.css`);
    return v.slice(1).map(Number);
  };
  const luz = (rgb: number[]) => {
    const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const fondos = kit.slice(kit.indexOf('const veredictoFondo'), kit.indexOf('const veredictoTrazo'));
  const trazos = kit.slice(kit.indexOf('const veredictoTrazo'), kit.indexOf('export function IconoEstado'));
  for (const tono of TONOS) {
    const clave = tono === 'sin-dato' ? `'${tono}'` : tono;
    assert.match(trazos, new RegExp(`${clave}: 'M`), `falta el icono de «${tono}»`);
    const linea = fondos.match(new RegExp(`${clave}: 'bg-([a-z0-9-]+) text-([a-z0-9-]+)'`));
    assert.ok(linea, `falta el color de «${tono}»`);
    const [claro, oscuro] = [luz(variable(linea[1]!)), luz(variable(linea[2]!))].sort((a, b) => b - a);
    assert.ok((claro! + 0.05) / (oscuro! + 0.05) >= 4.5, `contraste insuficiente en «${tono}»`);
  }
});

test('los estados dicen lo que la tabla', () => {
  const ahora = Date.UTC(2026, 11, 25);
  const invitacion = (extra: object) => ({ status: 'pending', acceptedAt: null, revokedAt: null, openedAt: null, expiresAt: ahora + 1000, ...extra }) as never;
  assert.equal(estadoInvitacion(invitacion({}), ahora).veredicto, 'curso');
  assert.equal(estadoInvitacion(invitacion({ status: 'accepted' }), ahora).veredicto, 'normal');
  assert.equal(estadoInvitacion(invitacion({ status: 'revoked' }), ahora).veredicto, 'sin-dato');
  const token = (extra: object) => ({ status: 'active', expiresAt: null, ...extra }) as never;
  assert.equal(veredictoToken(token({}), ahora).veredicto, 'normal');
  assert.equal(veredictoToken(token({ status: 'expired' }), ahora).veredicto, 'sin-dato');
  assert.equal(veredictoToken(token({ expiresAt: ahora + 3600_000 }), ahora).veredicto, 'vigilar');
  assert.equal(veredictoHost.pending, 'vigilar');
  assert.equal(etiquetaHost.pending, 'Pendiente de DNS');
  assert.equal(veredictoAccion.conflict, 'fuera');
  // Un dominio consultado al que le faltan registros está pendiente (ámbar); sin poder consultar, sin datos.
  const dominio = (estado: string, extra: object = {}) =>
    ({ status: 'pending', lastCheckedAt: ahora, verifiedAt: null, dnsStatus: { checks: [{ required: true, status: estado }] }, ...extra }) as never;
  assert.deepEqual(lecturaDominio(dominio('missing')), { veredicto: 'vigilar', etiqueta: 'Pendiente de DNS' });
  assert.deepEqual(lecturaDominio(dominio('unknown')), { veredicto: 'sin-dato', etiqueta: 'Sin datos' });
  assert.equal(lecturaDominio(dominio('missing', { verifiedAt: ahora })).veredicto, 'fuera');
});

test('ningún estado se pinta como texto de color o con un punto', () => {
  const ficheros = readdirSync(WEB, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
  for (const f of ficheros) {
    if (f.replaceAll('\\', '/') === 'ui/kit.tsx') continue;
    const s = leer(f);
    assert.doesNotMatch(s, /rounded-full[^"'`]*bg-(?:normal|vigilar|fuera|curso)(?![-\w])[^"'`]*\bh-(?:1\.5|2)\b|\bh-(?:1\.5|2) w-(?:1\.5|2)[^"'`]*rounded-full[^"'`]*\$\{/, `${f}: un estado va con <MarcaFondo>`);
    assert.doesNotMatch(s, /className="[^"]*text-(?:vigilar|fuera)[^"]*">\s*(?:Pendiente|Propiedad pendiente|Sin configurar|Suspendido|Revocad[ao]|Caducad[ao])\b/, `${f}: un estado va con <MarcaFondo>`);
  }
});
