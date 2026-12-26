import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/core/db';
import { setInstanceSettings } from '../src/modules/settings';
import {
  componerCorreoMarca,
  htmlConLogoEnLinea,
  logoPorDefecto,
  marcaCorreoDelServicio,
  fechaCorreo,
  fechaHoraCorreo,
  resolverMarcaCorreo,
  saludoCorreo,
  urlSegura,
  type ContenidoCorreo,
} from '../src/modules/plantillacorreo';
import { CID_CABECERA } from '../src/core/bandacorreo';

const base: ContenidoCorreo = {
  preencabezado: 'Tu buzón ana@acme.test ya está disponible.',
  etiqueta: 'Configuración',
  titulo: 'Configura tu correo',
  parrafos: ['Hola, Ana:', ['Tu buzón ', { negrita: 'ana@acme.test' }, ' ya está disponible.']],
  resumen: [{ etiqueta: 'Buzón', valor: 'ana@acme.test' }],
  boton: { texto: 'Configurar mi correo', url: 'https://panel.acme.test/conectar/abc' },
  enlaceEnTexto: true,
  notas: ['El enlace es personal.'],
  pie: ['Enviado por Acme.'],
};

const nubimio = resolverMarcaCorreo('', null);

test('plantilla: estructura, móvil y modo oscuro como la referencia de Diseño', () => {
  const c = componerCorreoMarca(base, nubimio);
  assert.match(c.html, /^<!DOCTYPE html><html lang="es">/);
  assert.ok(c.html.includes('<meta name="color-scheme" content="light dark">'));
  assert.ok(c.html.includes('@media (max-width:620px)'));
  assert.ok(c.html.includes('@media (prefers-color-scheme:dark){ body,.exterior{background:#0b0f19!important}'));
  // El botón conserva su color en modo oscuro: en tinta o en blanco, hay programas que lo dejan del color del fondo.
  assert.ok(!c.html.includes('.btn td{'));
  // Preencabezado oculto y cabecera en una sola imagen, con el tipo de correo.
  assert.ok(c.html.includes('<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Tu buzón ana@acme.test ya está disponible.</div>'));
  assert.ok(c.html.includes('<td bgcolor="#131928" style="background:#131928;background-image:linear-gradient(#131928,#131928);padding:0;line-height:0;"><img '));
  assert.ok(c.html.includes('alt="Nubimio · Configuración"'));
  assert.ok(c.html.includes('<h1 style="margin:0 0 16px;font-size:30px;'));
  assert.ok(c.html.includes('Tu buzón <strong>ana@acme.test</strong> ya está disponible.'));
  // Botón de pastilla hecho con una tabla, detrás de la frase que lo explica y antes del resumen.
  assert.ok(c.html.includes('font-variant-numeric:tabular-nums;'));
  assert.ok(c.html.includes('class="btn"'));
  assert.ok(c.html.includes('<a href="https://panel.acme.test/conectar/abc" style="display:inline-block;padding:18px 36px;'));
  const orden = ['ya está disponible.</p>', 'class="btn"', '>Buzón</td>', 'El enlace es personal.', 'Si el botón no funciona', 'Enviado por Acme.'].map((t) => c.html.indexOf(t));
  assert.ok(!orden.includes(-1));
  assert.deepEqual(orden, [...orden].sort((a, b) => a - b));
  assert.ok(!/https?:\/\/(?!panel\.acme\.test)/.test(c.html), 'ninguna imagen ni recurso remoto');
});

test('plantilla: el logotipo va incrustado por cid, dentro de la cabecera', () => {
  const logo = logoPorDefecto();
  assert.ok(logo, 'el logotipo de serie está en server/assets/correo');
  assert.equal(logo.ancho, 528);
  assert.equal(logo.alto, 112);
  const c = componerCorreoMarca(base, nubimio);
  assert.ok(c.html.includes(`<img src="cid:${CID_CABECERA}" width="600" height="176" alt="Nubimio · Configuración"`));
  assert.ok(c.attachments.every((a) => a.contentType === 'image/png' && c.html.includes(`cid:${a.cid}`)));
  assert.deepEqual(
    { ...c.attachments[0], content: undefined },
    { filename: 'cabecera.png', content: undefined, contentType: 'image/png', cid: CID_CABECERA, contentDisposition: 'inline' },
  );
  // Fuera de un programa de correo (las capturas), el logotipo en línea.
  const suelto = htmlConLogoEnLinea(c);
  assert.ok(!suelto.includes('cid:'));
  assert.ok(suelto.includes('src="data:image/png;base64,iVBOR'));
});

test('plantilla: qué marca lleva la cabecera', () => {
  const png = { datos: Buffer.from('x'), tipo: 'image/png', ancho: 600, alto: 60 };
  // Logotipo del servicio para fondo oscuro: se usa, con el ancho limitado.
  const propio = resolverMarcaCorreo('Acme Hosting', png);
  assert.equal(propio.nombre, 'Acme Hosting');
  const c = componerCorreoMarca(base, propio);
  assert.ok(c.html.includes('width="200" height="20" alt="Acme Hosting"'));
  // WebP no lo muestran todos los programas de correo: no se usa.
  assert.equal(resolverMarcaCorreo('Acme Hosting', { ...png, tipo: 'image/webp' }).logo, null);
  // Sin logotipo y con nombre propio (marca blanca): el nombre en texto, sin el cursor cian de Nubimio.
  const texto = resolverMarcaCorreo(' Acme  Hosting ', null);
  assert.deepEqual(texto, { nombre: 'Acme Hosting', logo: null });
  const t = componerCorreoMarca(base, texto);
  assert.ok(t.html.includes('color:#ffffff;">Acme Hosting</span>'));
  assert.ok(!t.html.includes('#0bb5d8'), 'el cursor cian es solo de Nubimio');
  // Nubimio sin el fichero del logotipo: en texto y con su cursor.
  assert.ok(componerCorreoMarca(base, { nombre: 'Nubimio', logo: null }).html.includes('Nubimio<span style="color:#0bb5d8;">_</span>'));
  assert.ok(!t.html.includes('<img'));
  assert.equal(t.attachments.length, 0);
  // Sin nombre propio («Mailway» es el de serie): el logotipo de Nubimio.
  for (const nombre of ['', 'Mailway', 'Nubimio']) {
    const m = resolverMarcaCorreo(nombre, null);
    assert.equal(m.nombre, 'Nubimio');
    assert.ok(m.logo);
  }
});

test('plantilla: la marca del servicio sale de Ajustes y de su logotipo para fondo oscuro', () => {
  setInstanceSettings({ brandName: 'Acme Hosting' });
  assert.deepEqual(marcaCorreoDelServicio(), { nombre: 'Acme Hosting', logo: null });
  const datos = Buffer.from('png');
  db.prepare(
    `INSERT INTO servicio_marca_imagenes (hueco, mime, data, sha256, ancho, alto, updated_at)
     VALUES ('logoClaro', 'image/png', ?, 'x', 264, 56, 1)`,
  ).run(datos);
  assert.equal(marcaCorreoDelServicio().logo, null, 'el logotipo para fondo claro no va sobre la tinta');
  db.prepare(
    `INSERT INTO servicio_marca_imagenes (hueco, mime, data, sha256, ancho, alto, updated_at)
     VALUES ('logoOscuro', 'image/png', ?, 'x', 264, 56, 1)`,
  ).run(datos);
  const marca = marcaCorreoDelServicio();
  assert.equal(marca.nombre, 'Acme Hosting');
  assert.ok(marca.logo?.datos.equals(datos));
  db.prepare('DELETE FROM servicio_marca_imagenes').run();
  setInstanceSettings({ brandName: '' });
});

test('plantilla: todo escapado y solo enlaces http(s)', () => {
  const malo = '<script>alert(1)</script> & "x"';
  const c = componerCorreoMarca(
    {
      ...base,
      preencabezado: malo,
      etiqueta: malo,
      titulo: malo,
      parrafos: [malo, ['a', { negrita: malo }]],
      resumen: [{ etiqueta: malo, valor: malo }],
      boton: { texto: malo, url: 'https://panel.acme.test/x"><script>' },
      notas: [malo],
      pie: [malo],
      pieDestacado: true,
    },
    { nombre: malo, logo: null },
  );
  assert.ok(!c.html.includes('<script>'));
  assert.ok(c.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;'));
  assert.ok(c.html.includes('href="https://panel.acme.test/x&quot;&gt;&lt;script&gt;"'));

  for (const url of ['javascript:alert(1)', 'data:text/html,hola', ' //evil.test', 'mailto:a@b.c', 'https://']) {
    assert.equal(urlSegura(url), null, url);
    const sin = componerCorreoMarca({ ...base, boton: { texto: 'Abrir', url } }, nubimio);
    assert.ok(!sin.html.includes('href='), url);
    assert.ok(!sin.text.includes('Abrir:'), url);
  }
  assert.equal(urlSegura('http://panel.acme.test/a'), 'http://panel.acme.test/a');
});

test('plantilla: versión de texto plano', () => {
  const c = componerCorreoMarca({ ...base, pie: ['Enviado por Acme.', 'Ofrecido por Nubimio.'] }, nubimio);
  assert.equal(
    c.text,
    [
      'Hola, Ana:',
      'Tu buzón ana@acme.test ya está disponible.',
      'Buzón: ana@acme.test',
      'Configurar mi correo:\nhttps://panel.acme.test/conectar/abc',
      'El enlace es personal.',
      'Un saludo,\nEl equipo de Nubimio',
      'Enviado por Acme.',
      'Ofrecido por Nubimio.',
    ].join('\n\n') + '\n',
  );
  assert.ok(!/<[a-z]/i.test(c.text), 'sin etiquetas HTML');
  // Sin pie no queda su hueco.
  assert.ok(!componerCorreoMarca({ ...base, pie: [] }, nubimio).html.includes('class="pad sub"'));
});

test('plantilla: saludo y fechas en un solo formato', () => {
  assert.equal(saludoCorreo('Ana Pérez'), 'Hola, Ana:');
  assert.equal(saludoCorreo(' \n Ana\nPérez '), 'Hola, Ana:');
  assert.equal(saludoCorreo(''), 'Hola:');
  assert.equal(saludoCorreo(), 'Hola:');
  // En hora de España: las 23:30 UTC del 31 de diciembre ya son 1 de enero.
  assert.equal(fechaCorreo(Date.UTC(2026, 11, 31, 10)), '31 de diciembre de 2026');
  assert.equal(fechaCorreo(Date.UTC(2026, 11, 31, 23, 30)), '1 de enero de 2027');
  assert.equal(fechaHoraCorreo(Date.UTC(2026, 11, 31, 9, 30)), '31 de diciembre de 2026 a las 10:30');
});

test('plantilla: el pie y el resumen solo enseñan lo que existe', () => {
  const c = componerCorreoMarca(
    {
      ...base,
      resumen: [
        { etiqueta: 'Buzón', valor: 'ana@acme.test' },
        { etiqueta: 'Panel', valor: '  ' },
      ],
      notas: ['', 'El enlace es personal.'],
      pie: ['', 'Ofrecido por Acme.', '   '],
      pieDestacado: true,
    },
    nubimio,
  );
  assert.ok(!c.html.includes('>Panel<'), 'sin etiqueta suelta en el resumen');
  assert.ok(!c.text.includes('Panel:'));
  assert.ok(c.html.includes('padding:24px 40px 8px;font-size:13px;line-height:1.7;color:#4b5264;">Ofrecido por Acme.</td>'));
  assert.ok(!c.html.includes('<br>Ofrecido') && !c.html.includes('Acme.<br>'), 'sin saltos sueltos en el pie');
  assert.ok(!c.html.includes('<strong class="val"'), 'la línea vacía no destaca a la siguiente');
  assert.ok(!/\n\n\n/.test(c.text), 'sin bloques vacíos en el texto plano');
  // Con todo el pie vacío no queda ni su hueco.
  assert.ok(!componerCorreoMarca({ ...base, pie: ['', ' '] }, nubimio).html.includes('class="pad sub"'));
});

test('plantilla: un buzón largo se parte en el título, los párrafos y la nota, y no ensancha la tarjeta en un móvil', () => {
  const { html } = componerCorreoMarca({ ...base, notas: ['Nota.'] }, nubimio);
  for (const etiqueta of ['<h1 ', '<p class="txt" style="margin:0 0 16px', '<p class="sub" style="margin:18px']) {
    const i = html.indexOf(etiqueta);
    assert.ok(i > -1);
    assert.ok(html.slice(i, html.indexOf('>', i)).includes('word-break:break-word;'));
  }
});

test('plantilla: en un móvil, la etiqueta va encima si algún dato no cabe a su lado', () => {
  const tabla = (valor: string) => componerCorreoMarca({ ...base, resumen: [{ etiqueta: 'Dato', valor }] }, nubimio).html;
  for (const largo of ['ana@acme.test', 'mail.acme.test', '28 de diciembre de 2026 a las 10:30']) assert.ok(tabla(largo).includes('class="apila"'), largo);
  for (const corto of ['Talleres Ruiz S.L.', 'No incluida', '15 de diciembre de 2026']) assert.ok(!tabla(corto).includes('class="apila"'), corto);
  assert.ok(tabla('No incluida').includes('@media (max-width:480px){ .apila,'));
});

test('plantilla: despedida del equipo de Nubimio, una vez y nunca en una marca blanca', () => {
  const c = componerCorreoMarca(base, nubimio);
  assert.equal(c.html.split('Un saludo,<br>El equipo de Nubimio').length, 2);
  // Al final del cuerpo: después de las notas y antes del pie.
  assert.ok(c.text.endsWith('El enlace es personal.\n\nUn saludo,\nEl equipo de Nubimio\n\nEnviado por Acme.\n'));
  const blanca = componerCorreoMarca(base, resolverMarcaCorreo('Acme Hosting', null));
  assert.ok(!`${blanca.html}${blanca.text}`.includes('El equipo de'));
});

test('plantilla: en el resumen, las fechas no se parten y cada fila lleva una raya encima', () => {
  const c = componerCorreoMarca(
    { ...base, resumen: [{ etiqueta: 'Buzón', valor: 'ana@acme.test' }, { etiqueta: 'Caduca', valor: '3 de marzo de 2026 a las 10:30' }] },
    nubimio,
  );
  assert.ok(c.html.includes('<span class="fecha">3 de marzo de 2026</span> a las 10:30'));
  assert.equal(c.html.split('class="lbl linea"').length - 1, 2);
  assert.ok(!c.html.includes('border-bottom'));
  assert.ok(c.text.includes('Caduca: 3 de marzo de 2026 a las 10:30'));
});
