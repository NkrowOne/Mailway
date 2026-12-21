import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config';
import { db } from '../src/core/db';
import {
  destinoMemoriaTraspaso,
  esperarTraspasosRoundcube,
  estadoTraspasoRoundcube,
  programarTraspasoRoundcube,
  reanudarTraspasosRoundcube,
  reiniciarTraspasosParaPruebas,
  ventanasDeBuzon,
} from '../src/modules/traspasoroundcube';
import {
  firmasParaMotor,
  fotoDeBlobComoDatos,
  identidadesParaMotor,
  MAX_BYTES_FIRMA,
  parcheDeContacto,
  planIdentidades,
  sanearFirmaHtml,
  tarjetaDeContacto,
  textoDeFirmaHtml,
  uidTraspaso,
  type ContactoExportado,
  type IdentidadMotor,
} from '../src/modules/traspasodatos';
import { activarMantenimiento, desactivarMantenimiento } from '../src/modules/mantenimiento';
import { adminContext, createClient, createDomain, createMailbox, type TestContext } from './helpers';
import { arrancarExportadorFalso, type ExportadorFalso, type FilaFalsa } from './exportador-falso';

const TOKEN = 'token-del-webmail-para-el-traspaso';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/* ---------------------------- Conversión y firmas ---------------------------- */

describe('firmas HTML', () => {
  test('quita scripts, manejadores, enlaces peligrosos y estilos con url()', () => {
    const limpia = sanearFirmaHtml(
      '<p onclick="x()"><b>Ana</b> <a href="javascript:alert(1)">mal</a> <a href="https://ana.es" target="_blank">bien</a></p>' +
        '<script>alert(1)</script><style>p{}</style><iframe src="https://x"></iframe>' +
        '<img src="x" onerror="alert(1)"><img src="https://ana.es/logo.png" alt="Logo" width="80">' +
        '<span style="color: red; background: url(https://x/y.png); font-weight: bold">rojo</span>' +
        '<svg><a href="https://x">svg</a></svg><!-- comentario -->',
    );
    assert.equal(
      limpia,
      '<p><b>Ana</b> <a>mal</a> <a href="https://ana.es">bien</a></p>' +
        '<img src="https://ana.es/logo.png" alt="Logo" width="80">' +
        '<span style="color: red; font-weight: bold">rojo</span>',
    );
  });

  test('las entidades no cuelan etiquetas y el texto sale escapado', () => {
    assert.equal(sanearFirmaHtml('&lt;script&gt;x&lt;/script&gt; Pérez &amp; Cía&nbsp;SA'), '&lt;script&gt;x&lt;/script&gt; Pérez &amp; Cía\u00a0SA');
    assert.equal(sanearFirmaHtml('<a href="jav&#x61;script:alert(1)">x</a>'), '<a>x</a>');
    assert.equal(sanearFirmaHtml('<a href="https://a.es/?a=1&amp;b=2">x</a>'), '<a href="https://a.es/?a=1&amp;b=2">x</a>');
    // Unas comillas dentro del enlace no pueden cerrar el atributo: se descarta.
    assert.equal(sanearFirmaHtml('<a href="https://a.es/&quot; onclick=&quot;x">x</a>'), '<a>x</a>');
    // Atributo sin cerrar: nada de lo que hay dentro sale como atributo.
    assert.equal(sanearFirmaHtml('<img src="javascript:x onerror=alert(1)>texto'), 'texto');
  });

  test('etiquetas del editor de Roundcube convertidas a las que admite Bulwark', () => {
    assert.equal(
      sanearFirmaHtml('<font color="#336699" face="Arial">Ana</font><ul><li>Uno</li></ul><h2>Título</h2>'),
      '<span style="color: #336699; font-family: Arial">Ana</span><div><div>Uno</div></div><div>Título</div>',
    );
    assert.equal(sanearFirmaHtml('<b><i>sin cerrar'), '<b><i>sin cerrar</i></b>');
    assert.equal(sanearFirmaHtml('<p></p><br>'), '');
  });

  test('imágenes incrustadas solo de mapa de bits', () => {
    const png = `data:image/png;base64,${PNG.toString('base64')}`;
    assert.equal(sanearFirmaHtml(`<img src="${png}">`), `<img src="${png}">`);
    assert.equal(sanearFirmaHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=">'), '');
    assert.equal(sanearFirmaHtml('<img src="http://inseguro.es/a.png">'), '');
  });

  test('texto de la firma y tope de 2047 bytes del motor', () => {
    assert.equal(textoDeFirmaHtml('<p>Ana <b>García</b></p><p>Tel. 600<br>Madrid</p>'), 'Ana García\nTel. 600\nMadrid');
    const grande = `<p>Ana</p><img src="data:image/png;base64,${'A'.repeat(4000)}">`;
    const f = firmasParaMotor(grande, true);
    assert.equal(f.htmlSignature, '<p>Ana</p>');
    assert.equal(f.textSignature, 'Ana');
    assert.equal(f.recortada, true);
    const larga = firmasParaMotor('ñ'.repeat(3000), false);
    assert.ok(Buffer.byteLength(larga.textSignature) <= MAX_BYTES_FIRMA);
    assert.equal(larga.textSignature, 'ñ'.repeat(1023));
    assert.equal(larga.recortada, true);
    const enorme = firmasParaMotor(`<p>${'x'.repeat(3000)}</p>`, true);
    assert.equal(enorme.htmlSignature, '');
    assert.equal(Buffer.byteLength(enorme.textSignature), MAX_BYTES_FIRMA);
  });
});

describe('contactos a JSContact', () => {
  test('uid fijo por buzón, fila y contacto, con forma de UUID', () => {
    const a = uidTraspaso('buzon-1', 3, 'contacto', 7);
    assert.equal(a, uidTraspaso('buzon-1', 3, 'contacto', 7));
    assert.notEqual(a, uidTraspaso('buzon-2', 3, 'contacto', 7));
    assert.notEqual(a, uidTraspaso('buzon-1', 3, 'grupo', 7));
    assert.match(a, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  test('todos los campos, validados', () => {
    const contacto: ContactoExportado = {
      id: 1,
      nombre: 'Pepe Pérez',
      nombrePila: 'Pepe',
      apellidos: 'Pérez',
      organizacion: 'Empresa',
      departamento: 'Ventas',
      cargo: 'Jefe',
      correos: [
        { tipo: 'work', valor: 'PEPE@empresa.es' },
        { tipo: 'home', valor: 'no es un correo' },
        { tipo: 'home', valor: 'pepe@empresa.es' },
      ],
      telefonos: [{ tipo: 'mobile', valor: '+34 600 000 000' }],
      webs: [
        { tipo: 'homepage', valor: 'www.pepe.es' },
        { tipo: 'other', valor: 'javascript:alert(1)' },
      ],
      direcciones: [{ tipo: 'home', calle: 'Calle Mayor 1', localidad: 'Madrid', cp: '28001' }],
      cumpleanos: '1980-05-03',
      aniversario: '--06-01',
      notas: 'Una\r\nDos',
      foto: { tipo: 'image/png', datos: PNG.toString('base64') },
    };
    const t = tarjetaDeContacto(contacto, 'urn:uuid:x', 'libreta')!;
    const d = t.datos as Record<string, any>;
    assert.equal(d.uid, 'urn:uuid:x');
    assert.deepEqual(d.addressBookIds, { libreta: true });
    assert.equal(d.name.full, 'Pepe Pérez');
    assert.deepEqual(d.emails, { e1: { '@type': 'EmailAddress', address: 'pepe@empresa.es', contexts: { work: true } } });
    assert.deepEqual(d.phones.p1.features, { mobile: true });
    assert.deepEqual(d.links, { l1: { uri: 'https://www.pepe.es/' } });
    assert.deepEqual(d.organizations.o1, { name: 'Empresa', units: [{ name: 'Ventas' }] });
    assert.deepEqual(d.anniversaries.b1.date, { '@type': 'PartialDate', year: 1980, month: 5, day: 3 });
    assert.deepEqual(d.anniversaries.w1.date, { '@type': 'PartialDate', month: 6, day: 1 });
    assert.equal(d.notes.n1.note, 'Una\nDos');
    assert.equal(d.media.m1.uri, `data:image/png;base64,${PNG.toString('base64')}`);
    assert.equal(t.fotoOmitida, false);
  });

  test('una foto que no es una imagen de verdad no se copia', () => {
    const t = tarjetaDeContacto(
      { id: 2, nombre: 'Rara', foto: { tipo: 'image/png', datos: Buffer.from('<svg onload="x"/>').toString('base64') } },
      'u',
      'l',
    )!;
    assert.equal((t.datos as Record<string, unknown>).media, undefined);
    assert.equal(t.fotoOmitida, true);
  });

  test('un contacto sin nombre, correo ni teléfono no se copia', () => {
    assert.equal(tarjetaDeContacto({ id: 3, notas: 'solo notas' }, 'u', 'l'), null);
  });

  test('la foto que Stalwart 1.x devuelve como blob no se vuelve a escribir', () => {
    const t = tarjetaDeContacto({ id: 4, nombre: 'Pepe', foto: { tipo: 'image/png', datos: PNG.toString('base64') } }, 'u', 'l')!;
    const datos = t.datos as Record<string, any>;
    // Lo que devuelve 1.x: la foto con su blobId y su tamaño, sin el data:.
    const enMotor = { kind: 'photo', blobId: 'b123', mediaType: 'image/png', size: PNG.length };
    const actual: Record<string, unknown> = { ...datos, media: { m1: fotoDeBlobComoDatos(enMotor, PNG) } };
    assert.equal(parcheDeContacto(actual, datos), null);
    // Con otra foto en Roundcube, sí.
    const otra = Buffer.concat([PNG, Buffer.from([0])]);
    const cambiada = { ...datos, media: { m1: { kind: 'photo', uri: `data:image/png;base64,${otra.toString('base64')}`, mediaType: 'image/png' } } };
    assert.deepEqual(Object.keys(parcheDeContacto(actual, cambiada) ?? {}), ['media']);
    // Un blob que no es una imagen (una foto que no puso el traspaso) se queda como estaba.
    const ajena = fotoDeBlobComoDatos(enMotor, Buffer.from('<svg/>'));
    assert.equal(ajena, enMotor);
    assert.deepEqual(Object.keys(parcheDeContacto({ ...datos, media: { m1: ajena } }, datos) ?? {}), ['media']);
  });
});

describe('identidades', () => {
  const exportada = (correo: string, extra: Partial<Parameters<typeof identidadesParaMotor>[0][number]> = {}) => ({
    id: 1,
    fila: 1,
    predeterminada: true,
    nombre: 'Ana',
    organizacion: '',
    correo,
    responderA: [],
    cco: [],
    firma: '',
    firmaHtml: false,
    ...extra,
  });

  test('solo direcciones de la cuenta; la anterior pasa a la vigente', () => {
    const r = identidadesParaMotor(
      [exportada('ana@viejo.es', { firma: 'Firma' }), exportada('ajena@otro.es')],
      { direcciones: ['ana@nuevo.es'], email: 'ana@nuevo.es', otras: ['ana@viejo.es'] },
    );
    assert.deepEqual(
      r.identidades.map((i) => [i.email, i.textSignature]),
      [['ana@nuevo.es', 'Firma']],
    );
    assert.equal(r.omitidas, 1);
  });

  test('completa la que crea el motor, no repite y respeta la que el titular ya cambió', () => {
    const motor: IdentidadMotor[] = [
      { id: 'a', name: 'Ana', email: 'ana@uno.es', replyTo: null, bcc: null, textSignature: '', htmlSignature: '' },
    ];
    const { identidades } = identidadesParaMotor(
      [
        exportada('ana@uno.es', { firma: '<b>Ana</b>', firmaHtml: true, responderA: [{ nombre: 'R', correo: 'r@uno.es' }] }),
        exportada('ana@uno.es', { nombre: 'Ana (ventas)', firma: 'Ventas' }),
      ],
      { direcciones: ['ana@uno.es'], email: 'ana@uno.es', otras: [] },
    );
    const plan = planIdentidades(motor, identidades);
    assert.deepEqual(plan.actualizar, [
      {
        id: 'a',
        cambios: { name: 'Ana', replyTo: [{ name: 'R', email: 'r@uno.es' }], textSignature: 'Ana', htmlSignature: '<b>Ana</b>' },
      },
    ]);
    assert.deepEqual(plan.crear.map((i) => i.name), ['Ana (ventas)']);
    // Con lo ya aplicado, una segunda vez no hace nada.
    const despues: IdentidadMotor[] = [
      { ...motor[0]!, ...plan.actualizar[0]!.cambios } as IdentidadMotor,
      { id: 'b', ...plan.crear[0]!, recortada: undefined } as unknown as IdentidadMotor,
    ];
    const otra = planIdentidades(despues, identidades);
    assert.deepEqual([otra.crear.length, otra.actualizar.length, otra.iguales], [0, 0, 2]);
    // Si el titular ya tenía su firma, la de Roundcube va como otra identidad.
    const propia = planIdentidades([{ ...motor[0]!, textSignature: 'Mía' }], identidades.slice(0, 1));
    assert.deepEqual([propia.crear.length, propia.actualizar.length], [1, 0]);
  });
});

/* -------------------------------- Trabajador --------------------------------- */

describe('traspaso de Roundcube a Bulwark', { concurrency: false }, () => {
  let ctx: TestContext;
  let exportador: ExportadorFalso;
  const urlAnterior = config.roundcubeTraspasoUrl;
  const tokenAnterior = config.webmailToken;

  before(async () => {
    ctx = await adminContext();
    exportador = await arrancarExportadorFalso(TOKEN);
    config.roundcubeTraspasoUrl = exportador.url;
    config.webmailToken = TOKEN;
  });

  after(async () => {
    config.roundcubeTraspasoUrl = urlAnterior;
    config.webmailToken = tokenAnterior;
    await exportador.cerrar();
  });

  beforeEach(() => {
    exportador.filas = [];
    exportador.peticiones = [];
    exportador.forzar = null;
    exportador.cortar = false;
    destinoMemoriaTraspaso.vaciar();
    reiniciarTraspasosParaPruebas();
  });

  const segundos = () => Math.floor(Date.now() / 1000);

  async function clienteConBuzon(local = 'ana') {
    const cliente = await createClient(ctx);
    const dominio = await createDomain(ctx, cliente.clientId);
    const buzon = await createMailbox(ctx, dominio.domainId, local);
    return { clientId: cliente.clientId, domainId: dominio.domainId, dominio: dominio.domain, ...buzon };
  }

  function aBulwark(clientId: string): void {
    db.prepare(`UPDATE clients SET webmail_motor = 'bulwark' WHERE id = ?`).run(clientId);
  }

  function filaTraspaso(mailboxId: string) {
    return db.prepare('SELECT * FROM roundcube_traspasos WHERE mailbox_id = ?').get(mailboxId) as
      | { estado: string; intentos: number; contactos: number; grupos: number; identidades: number; siguiente_intento: number; ultimo_error: string | null }
      | undefined;
  }

  async function traspasar(clientId: string): Promise<void> {
    programarTraspasoRoundcube(clientId);
    await esperarTraspasosRoundcube();
  }

  function datosDeAna(email: string, fila = 10) {
    return {
      fila,
      usuario: email,
      creado: segundos(),
      contactos: [
        {
          id: 1,
          nombre: 'Pepe Pérez',
          correos: [{ tipo: 'work', valor: 'pepe@empresa.es' }],
          telefonos: [{ tipo: 'mobile', valor: '600 000 000' }],
          foto: { tipo: 'image/png', datos: PNG.toString('base64') },
        },
        { id: 2, nombre: 'Luisa', correos: [{ tipo: 'home', valor: 'luisa@casa.es' }] },
        { id: 3, nombre: 'Duplicado de Luisa', correos: [] },
      ] as ContactoExportado[],
      grupos: [{ id: 5, nombre: 'Amigos', miembros: [1, 2] }],
      identidades: [
        {
          id: 1,
          predeterminada: true,
          nombre: 'Ana García',
          organizacion: '',
          correo: email,
          responderA: [{ nombre: '', correo: 'respuestas@empresa.es' }],
          cco: [],
          firma: '<p><b>Ana</b> García</p><script>alert(1)</script>',
          firmaHtml: true,
        },
        {
          id: 2,
          predeterminada: false,
          nombre: 'Otra',
          organizacion: '',
          correo: 'ajena@otro-cliente.test',
          responderA: [],
          cco: [],
          firma: 'no',
          firmaHtml: false,
        },
      ],
    };
  }

  test('un cliente con Roundcube no hace nada', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    await traspasar(ana.clientId);
    assert.equal(filaTraspaso(ana.mailboxId), undefined);
    assert.equal(exportador.peticiones.length, 0);
  });

  test('copia contactos, grupos, identidades y firmas limpias, una sola vez', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    await traspasar(ana.clientId);

    const fila = filaTraspaso(ana.mailboxId)!;
    assert.equal(fila.estado, 'hecho', fila.ultimo_error ?? '');
    assert.deepEqual([fila.contactos, fila.grupos, fila.identidades], [3, 1, 1]);
    const cuenta = destinoMemoriaTraspaso.de(ana.email)!;
    const nombres = cuenta.tarjetas.map((t) => t.name?.full).sort();
    assert.deepEqual(nombres, ['Amigos', 'Duplicado de Luisa', 'Luisa', 'Pepe Pérez']);
    const grupo = cuenta.tarjetas.find((t) => t.kind === 'group')!;
    const pepe = cuenta.tarjetas.find((t) => t.name?.full === 'Pepe Pérez')!;
    const luisa = cuenta.tarjetas.find((t) => t.name?.full === 'Luisa')!;
    assert.deepEqual(grupo.members, { [pepe.uid]: true, [luisa.uid]: true });
    assert.equal(pepe.uid, uidTraspaso(ana.mailboxId, 10, 'contacto', 1));
    assert.ok(pepe.media.m1.uri.startsWith('data:image/png;base64,'));

    // Una identidad (la de la cuenta, completada) y ninguna de otra dirección.
    assert.equal(cuenta.identidades.length, 1);
    const identidad = cuenta.identidades[0]!;
    assert.equal(identidad.name, 'Ana García');
    assert.equal(identidad.htmlSignature, '<p><b>Ana</b> García</p>');
    assert.equal(identidad.textSignature, 'Ana García');
    assert.deepEqual(identidad.replyTo, [{ name: null, email: 'respuestas@empresa.es' }]);

    const actividad = db
      .prepare(`SELECT client_id, detail FROM audit_log WHERE action = 'mailbox.roundcube_copied'`)
      .all() as { client_id: string; detail: string }[];
    assert.equal(actividad.length, 1);
    assert.equal(actividad[0]!.client_id, ana.clientId);
    assert.equal(JSON.parse(actividad[0]!.detail).contactos, 3);
    assert.deepEqual(estadoTraspasoRoundcube(ana.clientId), {
      pendientes: 0, hechos: 1, sinDatos: 0, fallidos: 0, contactos: 3, grupos: 1, identidades: 1,
    });

    // Volver a elegir Bulwark no copia otra vez lo ya copiado.
    exportador.peticiones = [];
    await traspasar(ana.clientId);
    assert.equal(exportador.peticiones.length, 0);
    assert.equal(cuenta.tarjetas.length, 4);

    // Y repetir la copia entera (la marca perdida) no duplica nada.
    db.prepare(
      `UPDATE roundcube_traspasos SET estado = 'pendiente', contactos_at = NULL, identidades_at = NULL, siguiente_intento = 0
       WHERE mailbox_id = ?`,
    ).run(ana.mailboxId);
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'hecho');
    assert.equal(cuenta.tarjetas.length, 4);
    assert.equal(cuenta.identidades.length, 1);
  });

  test('no repite un contacto que el titular ya tiene igual', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push({
      fila: 11,
      usuario: ana.email,
      creado: segundos(),
      contactos: [
        { id: 1, nombre: 'Luisa', correos: [{ tipo: 'home', valor: 'LUISA@casa.es' }] },
        { id: 2, nombre: 'Luisa', correos: [{ tipo: 'home', valor: 'luisa@casa.es' }] },
      ],
    });
    aBulwark(ana.clientId);
    await traspasar(ana.clientId);
    assert.equal(destinoMemoriaTraspaso.de(ana.email)!.tarjetas.length, 1);
  });

  test('solo pide los usuarios del buzón, con su periodo, y nunca los de otro cliente', async () => {
    const ana = await clienteConBuzon();
    const luis = await clienteConBuzon('luis');
    // Una fila con la dirección de Ana de antes de que existiera su buzón (otra persona).
    exportador.filas.push({ fila: 20, usuario: ana.email, creado: segundos() - 86_400, contactos: [{ id: 1, nombre: 'De otra persona' }] });
    exportador.filas.push({ fila: 21, usuario: luis.email, creado: segundos(), contactos: [{ id: 1, nombre: 'De Luis' }] });
    aBulwark(ana.clientId);
    aBulwark(luis.clientId);
    await traspasar(ana.clientId);

    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'sin_datos');
    assert.equal(destinoMemoriaTraspaso.de(ana.email)?.tarjetas.length ?? 0, 0);
    const pedidos = exportador.peticiones.flatMap((p) => p.usuarios.map((u) => u.usuario));
    assert.deepEqual([...new Set(pedidos)], [ana.email]);
    const creado = (db.prepare('SELECT created_at FROM mailboxes WHERE id = ?').get(ana.mailboxId) as { created_at: number }).created_at;
    assert.ok(exportador.peticiones[0]!.usuarios[0]!.desde >= Math.floor((creado - 120_000) / 1000));
    assert.equal(exportador.peticiones[0]!.usuarios[0]!.hasta, null);
    // El otro cliente no se ha tocado.
    assert.equal(filaTraspaso(luis.mailboxId), undefined);
  });

  test('periodos tras un cambio de dominio: la dirección anterior hasta su baja; la de otro cliente, nunca', async () => {
    const ana = await clienteConBuzon();
    const otro = await clienteConBuzon('pepa');
    const t = Date.now();
    const cambio = (id: string, desde: string, hasta: string, terminado: number) => {
      db.prepare(
        `INSERT INTO domain_migrations (id, client_id, from_domain, to_domain, estado, created_at, updated_at, terminado_at)
         VALUES (?, ?, ?, ?, 'dado_de_baja', ?, ?, ?)`,
      ).run(id, ana.clientId, desde, hasta, t - 50_000, t, terminado);
      db.prepare(`INSERT INTO domain_migration_items (migration_id, tipo, item_id, local_part) VALUES (?, 'buzon', ?, 'ana')`).run(
        id,
        ana.mailboxId,
      );
    };
    // ana@viejo-<x>.test: su dominio ya no existe y lo dio de baja un cambio de este buzón.
    cambio('cambio-viejo', `viejo-${ana.domainId}.test`, ana.dominio, t - 10_000);
    // ana@<dominio de otro cliente>: dado de baja y vuelto a dar de alta por otro cliente.
    cambio('cambio-ajeno', otro.dominio, ana.dominio, t - 20_000);
    const ventanas = ventanasDeBuzon(ana.mailboxId);
    const porUsuario = Object.fromEntries(ventanas.map((v) => [v.usuario, v]));
    assert.ok(porUsuario[ana.email]);
    assert.equal(porUsuario[ana.email]!.hasta, null);
    // Llegó a su dirección con el cambio: desde entonces.
    assert.ok(porUsuario[ana.email]!.desde >= Math.floor((t - 50_000 - 60_000) / 1000));
    const vieja = porUsuario[`ana@viejo-${ana.domainId}.test`];
    assert.ok(vieja, JSON.stringify(ventanas));
    assert.equal(vieja.hasta, Math.ceil((t - 10_000 + 60_000) / 1000));
    assert.equal(porUsuario[`ana@${otro.dominio}`], undefined);
  });

  test('si el exportador no responde, espera sin gastar intentos y avisa a la tercera', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    exportador.cortar = true;
    aBulwark(ana.clientId);
    await traspasar(ana.clientId);
    let fila = filaTraspaso(ana.mailboxId)!;
    assert.deepEqual([fila.estado, fila.intentos], ['pendiente', 0]);
    const alerta = () =>
      db.prepare(`SELECT COUNT(*) AS n FROM alerts WHERE dedupe_key = 'roundcube_traspaso:exportador' AND resolved_at IS NULL`).get() as {
        n: number;
      };
    assert.equal(alerta().n, 0);
    for (let i = 0; i < 2; i++) {
      reiniciarTraspasosParaPruebas({ soloPausa: true });
      reanudarTraspasosRoundcube();
      await esperarTraspasosRoundcube();
    }
    assert.equal(alerta().n, 1);
    fila = filaTraspaso(ana.mailboxId)!;
    assert.deepEqual([fila.estado, fila.intentos], ['pendiente', 0]);

    // Vuelve: copia y cierra el aviso.
    exportador.cortar = false;
    reiniciarTraspasosParaPruebas({ soloPausa: true });
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'hecho');
    assert.equal(alerta().n, 0);
  });

  test('con otro token, el exportador no da nada y no se gastan intentos', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    config.webmailToken = 'otro-token';
    try {
      await traspasar(ana.clientId);
    } finally {
      config.webmailToken = TOKEN;
    }
    const fila = filaTraspaso(ana.mailboxId)!;
    assert.deepEqual([fila.estado, fila.intentos], ['pendiente', 0]);
    assert.equal(destinoMemoriaTraspaso.de(ana.email)?.tarjetas.length ?? 0, 0);
  });

  test('un fallo del buzón se reintenta más tarde y, al final, queda fallido con aviso', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    destinoMemoriaTraspaso.fallo = (op) => (op === 'crearTarjetas' ? new Error('el motor rechaza la escritura') : null);
    await traspasar(ana.clientId);
    let fila = filaTraspaso(ana.mailboxId)!;
    assert.equal(fila.estado, 'pendiente');
    assert.equal(fila.intentos, 1);
    assert.ok(fila.siguiente_intento > Date.now());
    assert.match(fila.ultimo_error ?? '', /rechaza la escritura/);

    db.prepare('UPDATE roundcube_traspasos SET intentos = 7, siguiente_intento = 0 WHERE mailbox_id = ?').run(ana.mailboxId);
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    fila = filaTraspaso(ana.mailboxId)!;
    assert.equal(fila.estado, 'fallido');
    const alerta = db
      .prepare(`SELECT client_id, message FROM alerts WHERE dedupe_key = ? AND resolved_at IS NULL`)
      .get(`roundcube_traspaso:${ana.clientId}`) as { client_id: string; message: string };
    assert.equal(alerta.client_id, ana.clientId);
    assert.match(alerta.message, new RegExp(ana.email));

    // Elegir otra vez Bulwark lo vuelve a intentar y cierra el aviso.
    destinoMemoriaTraspaso.fallo = null;
    await traspasar(ana.clientId);
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'hecho');
    assert.equal(destinoMemoriaTraspaso.de(ana.email)!.tarjetas.length, 4);
  });

  test('si fallan las identidades, los contactos no se vuelven a copiar', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    destinoMemoriaTraspaso.fallo = (op) => (op === 'aplicarIdentidades' ? new Error('identidades no') : null);
    await traspasar(ana.clientId);
    assert.equal(filaTraspaso(ana.mailboxId)!.intentos, 1);
    destinoMemoriaTraspaso.fallo = null;
    exportador.peticiones = [];
    db.prepare('UPDATE roundcube_traspasos SET siguiente_intento = 0 WHERE mailbox_id = ?').run(ana.mailboxId);
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'hecho');
    // Solo el resumen: ninguna página de contactos.
    assert.deepEqual(exportador.peticiones.map((p) => p.que), ['resumen']);
    assert.equal(destinoMemoriaTraspaso.de(ana.email)!.identidades[0]!.name, 'Ana García');
  });

  test('con el usuario del motor cambiando, espera sin gastar intentos', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    db.prepare('UPDATE mailboxes SET usuario_cambiando_a = ? WHERE id = ?').run(`otro-${ana.email}`, ana.mailboxId);
    try {
      await traspasar(ana.clientId);
    } finally {
      db.prepare('UPDATE mailboxes SET usuario_cambiando_a = NULL WHERE id = ?').run(ana.mailboxId);
    }
    const fila = filaTraspaso(ana.mailboxId)!;
    assert.deepEqual([fila.estado, fila.intentos], ['pendiente', 0]);
    assert.ok(fila.siguiente_intento > Date.now());
    assert.equal(exportador.peticiones.length, 0);
  });

  test('durante el mantenimiento del motor espera sin gastar intentos', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    activarMantenimiento(5, 'Prueba');
    try {
      await traspasar(ana.clientId);
    } finally {
      desactivarMantenimiento();
    }
    const fila = filaTraspaso(ana.mailboxId)!;
    assert.deepEqual([fila.estado, fila.intentos], ['pendiente', 0]);
    assert.equal(exportador.peticiones.length, 0);
    reiniciarTraspasosParaPruebas();
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'hecho');
  });

  test('si el cliente vuelve a Roundcube antes de copiar, no se copia', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    exportador.cortar = true;
    await traspasar(ana.clientId);
    db.prepare(`UPDATE clients SET webmail_motor = 'roundcube' WHERE id = ?`).run(ana.clientId);
    exportador.cortar = false;
    reiniciarTraspasosParaPruebas();
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(filaTraspaso(ana.mailboxId), undefined);
    assert.equal(destinoMemoriaTraspaso.de(ana.email)?.tarjetas.length ?? 0, 0);
  });

  test('sin datos en Roundcube queda «sin_datos» y no deja actividad', async () => {
    const ana = await clienteConBuzon();
    aBulwark(ana.clientId);
    const antes = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'mailbox.roundcube_copied'`).get() as { n: number }).n;
    await traspasar(ana.clientId);
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'sin_datos');
    const despues = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'mailbox.roundcube_copied'`).get() as { n: number }).n;
    assert.equal(despues, antes);
  });

  test('programarlo nunca lanza, ni con un cliente que no existe', () => {
    assert.doesNotThrow(() => programarTraspasoRoundcube('no-existe'));
  });

  /* ------------------- Copia de lo cambiado después en Roundcube ------------------- */

  /** Lo que pregunta Roundcube (mailway_acceso) cuando el titular accede; la pasarela de Bulwark no manda `webmail`. */
  function acceder(user: string, extra: Record<string, unknown> = { webmail: 'roundcube' }, host = 'webmail.general.test') {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/webmail/acceso',
      headers: { 'x-mailway-token': TOKEN },
      payload: { host, user, ...extra },
    });
  }

  function anteriorAt(mailboxId: string): number | null {
    const fila = db.prepare('SELECT anterior_at FROM roundcube_traspasos WHERE mailbox_id = ?').get(mailboxId) as
      | { anterior_at: number | null }
      | undefined;
    return fila?.anterior_at ?? null;
  }

  /** Le toca mirar lo cambiado ya (sin esperar la hora) y el trabajador termina. */
  async function mirarCambios(mailboxId: string): Promise<void> {
    db.prepare('UPDATE roundcube_traspasos SET siguiente_intento = 0 WHERE mailbox_id = ?').run(mailboxId);
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
  }

  function actividadDe(clientId: string): Record<string, unknown>[] {
    return (
      db
        .prepare(`SELECT detail FROM audit_log WHERE action = 'mailbox.roundcube_copied' AND client_id = ? ORDER BY rowid`)
        .all(clientId) as { detail: string }[]
    ).map((f) => JSON.parse(f.detail));
  }

  /** Copia hecha, el titular accede a Roundcube dentro de Bulwark y queda como lo deja la prueba. */
  async function copiadoYEnElAnterior(local = 'ana') {
    const ana = await clienteConBuzon(local);
    const datos: FilaFalsa = datosDeAna(ana.email);
    exportador.filas.push(datos);
    aBulwark(ana.clientId);
    await traspasar(ana.clientId);
    assert.equal(filaTraspaso(ana.mailboxId)!.estado, 'hecho');
    const res = await acceder(ana.email);
    assert.equal(res.json().permitido, true);
    exportador.peticiones = [];
    return { ...ana, datos, cuenta: destinoMemoriaTraspaso.de(ana.email)!, uid: (id: number) => uidTraspaso(ana.mailboxId, 10, 'contacto', id) };
  }

  test('acceder a Roundcube con Bulwark anota el buzón; nada más lo anota', async () => {
    const ana = await clienteConBuzon();
    aBulwark(ana.clientId);
    // La pasarela de Bulwark (sin `webmail`) y un valor desconocido: no.
    assert.equal((await acceder(ana.email, {})).json().permitido, true);
    assert.equal((await acceder(ana.email, { webmail: 'otro' })).statusCode, 200);
    assert.equal(filaTraspaso(ana.mailboxId), undefined);
    // Un webmail de otro cliente no le deja entrar: tampoco se anota.
    const otro = await clienteConBuzon('otro');
    db.prepare(
      `INSERT INTO client_domains (id, client_id, hostname, kind, status, activated_at, created_at)
       VALUES ('wld_traspaso_otro', ?, ?, 'webmail', 'active', ?, ?)`,
    ).run(otro.clientId, `webmail.${otro.dominio}`, Date.now(), Date.now());
    assert.equal((await acceder(ana.email, { webmail: 'roundcube' }, `webmail.${otro.dominio}`)).json().permitido, false);
    assert.equal(filaTraspaso(ana.mailboxId), undefined);
    // Un cliente con Roundcube: su webmail es Roundcube, no hay nada que llevar a Bulwark.
    assert.equal((await acceder(otro.email, { webmail: 'roundcube' }, `webmail.${otro.dominio}`)).json().permitido, true);
    assert.equal(filaTraspaso(otro.mailboxId), undefined);

    const antes = Date.now();
    assert.equal((await acceder(ana.email.toUpperCase())).json().permitido, true);
    const fila = filaTraspaso(ana.mailboxId)!;
    // Sin primera copia: nace sin datos, y su primera vuelta lo mira todo.
    assert.equal(fila.estado, 'sin_datos');
    assert.ok(anteriorAt(ana.mailboxId)! >= antes);
    // Solo anota: ni el exportador ni el motor.
    assert.equal(exportador.peticiones.length, 0);
    assert.equal(destinoMemoriaTraspaso.de(ana.email), null);
  });

  test('si no se puede anotar, el acceso sigue igual', async () => {
    const ana = await clienteConBuzon();
    aBulwark(ana.clientId);
    const consola = console.error;
    console.error = () => {};
    db.exec('ALTER TABLE roundcube_traspasos RENAME TO roundcube_traspasos_aparte');
    try {
      const res = await acceder(ana.email);
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().permitido, true);
    } finally {
      db.exec('ALTER TABLE roundcube_traspasos_aparte RENAME TO roundcube_traspasos');
      console.error = consola;
    }
    assert.equal(filaTraspaso(ana.mailboxId), undefined);
  });

  test('un buzón sin primera copia que entra en Roundcube lleva al motor todo lo suyo', async () => {
    const ana = await clienteConBuzon();
    exportador.filas.push(datosDeAna(ana.email));
    aBulwark(ana.clientId);
    await acceder(ana.email);
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    const fila = filaTraspaso(ana.mailboxId)!;
    assert.equal(fila.estado, 'hecho', fila.ultimo_error ?? '');
    assert.deepEqual([fila.contactos, fila.grupos, fila.identidades], [3, 1, 1]);
    assert.equal(destinoMemoriaTraspaso.de(ana.email)!.tarjetas.length, 4);
    // Todo: sin `desde`.
    assert.equal(exportador.peticiones[0]!.desde, undefined);
    assert.ok(fila.siguiente_intento > Date.now());
  });

  test('copia lo creado y lo cambiado en Roundcube después, sin pisar Bulwark ni resucitar lo borrado', async () => {
    const ana = await copiadoYEnElAnterior();
    const desde = (db.prepare('SELECT roundcube_desde FROM roundcube_traspasos WHERE mailbox_id = ?').get(ana.mailboxId) as {
      roundcube_desde: number;
    }).roundcube_desde;
    assert.ok(desde > 0);

    // Como mucho una vez por hora: recién copiado, aún no toca.
    reanudarTraspasosRoundcube();
    await esperarTraspasosRoundcube();
    assert.equal(exportador.peticiones.length, 0);

    // En Bulwark, el titular borra a Luisa y cambia el duplicado.
    const titular = destinoMemoriaTraspaso.comoTitular(ana.email);
    titular.borrarTarjeta(ana.uid(2));
    titular.cambiarTarjeta(ana.uid(3), { name: { full: 'Luisa (copia)' } });
    // En Roundcube: uno nuevo, Pepe cambia de teléfono, Luisa y el duplicado también cambian, y el grupo suma a Bulwark.
    const ahora = segundos();
    const [pepe, luisa, duplicado] = ana.datos.contactos;
    Object.assign(pepe!, { telefonos: [{ tipo: 'mobile', valor: '611 111 111' }], cambio: ahora });
    Object.assign(luisa!, { notas: 'Cambiada en Roundcube', cambio: ahora });
    Object.assign(duplicado!, { nombre: 'Duplicado de Luisa 2', cambio: ahora });
    ana.datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio: ahora });
    Object.assign(ana.datos.grupos![0]!, { miembros: [1, 2, 4], cambio: ahora });

    await mirarCambios(ana.mailboxId);
    const fila = filaTraspaso(ana.mailboxId)!;
    assert.equal(fila.ultimo_error, null);
    assert.equal(fila.estado, 'hecho');
    assert.equal(fila.contactos, 4);
    assert.ok(fila.siguiente_intento > Date.now() + 50 * 60_000);
    // Solo lo cambiado desde la copia.
    assert.ok(exportador.peticiones.every((p) => p.desde === desde), JSON.stringify(exportador.peticiones));

    const tarjeta = (uid: string) => ana.cuenta.tarjetas.find((t) => t.uid === uid);
    assert.ok(tarjeta(ana.uid(4)), 'el nuevo, con su UID fijo');
    assert.match(JSON.stringify(tarjeta(ana.uid(1))!.phones), /611 111 111/);
    assert.ok(tarjeta(ana.uid(1))!.media, 'la foto sigue');
    assert.equal(tarjeta(ana.uid(2)), undefined, 'borrado en Bulwark: no vuelve');
    assert.equal(tarjeta(ana.uid(3))!.name.full, 'Luisa (copia)', 'cambiado en Bulwark: manda el nuevo');
    const grupo = ana.cuenta.tarjetas.find((t) => t.kind === 'group')!;
    assert.ok(grupo.members[ana.uid(4)] && grupo.members[ana.uid(1)]);
    assert.equal(ana.cuenta.tarjetas.length, 4);

    const actividad = actividadDe(ana.clientId);
    assert.equal(actividad.length, 2);
    assert.deepEqual(actividad[1], {
      email: ana.email,
      cambiosRoundcube: true,
      contactos: 1,
      contactosActualizados: 1,
      gruposActualizados: 1,
    });

    // Sin nada nuevo: desde el momento de esa copia (lo de ese mismo segundo
    // vuelve a venir, y no cambia nada), sin escribir ni dejar actividad.
    exportador.peticiones = [];
    const estado = ana.cuenta.estados.tarjetas;
    await mirarCambios(ana.mailboxId);
    assert.equal(exportador.peticiones[0]!.que, 'resumen');
    assert.ok(exportador.peticiones[0]!.desde! >= ahora);
    assert.equal(ana.cuenta.estados.tarjetas, estado);
    assert.equal(actividadDe(ana.clientId).length, 2);
  });

  test('lo borrado en Bulwark y sin cambios en Roundcube no se vuelve a crear, ni mirándolo todo', async () => {
    const ana = await copiadoYEnElAnterior();
    destinoMemoriaTraspaso.comoTitular(ana.email).borrarTarjeta(ana.uid(1));
    await mirarCambios(ana.mailboxId);
    // Nada cambiado en Roundcube: ni páginas de contactos ni el motor.
    assert.deepEqual(exportador.peticiones.map((p) => p.que), ['resumen']);
    // Aunque se pierda el momento de la última copia y venga todo.
    db.prepare('UPDATE roundcube_traspasos SET roundcube_desde = NULL WHERE mailbox_id = ?').run(ana.mailboxId);
    exportador.peticiones = [];
    await mirarCambios(ana.mailboxId);
    assert.ok(exportador.peticiones.some((p) => p.que === 'contactos' && p.desde === undefined));
    assert.equal(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(1)), undefined);
    assert.equal(ana.cuenta.tarjetas.length, 3);
    assert.equal(ana.cuenta.identidades.length, 1);
    assert.equal(actividadDe(ana.clientId).length, 1);
  });

  test('las identidades: la firma cambiada en Roundcube se sustituye sin duplicar; la que el titular cambió, no', async () => {
    const ana = await copiadoYEnElAnterior();
    const identidad = ana.datos.identidades![0]!;
    Object.assign(identidad, { firma: '<p>Ana García · Ventas</p>', cambio: segundos() });
    await mirarCambios(ana.mailboxId);
    assert.equal(ana.cuenta.identidades.length, 1);
    assert.equal(ana.cuenta.identidades[0]!.htmlSignature, '<p>Ana García · Ventas</p>');
    assert.equal(ana.cuenta.identidades[0]!.name, 'Ana García');
    assert.equal(actividadDe(ana.clientId).at(-1)!.identidadesActualizadas, 1);

    // El titular la cambia en Bulwark: desde entonces manda ese cambio.
    destinoMemoriaTraspaso.comoTitular(ana.email).cambiarIdentidad(ana.cuenta.identidades[0]!.id, { name: 'Ana (móvil)' });
    Object.assign(identidad, { firma: '<p>Otra firma</p>', cambio: segundos() });
    await mirarCambios(ana.mailboxId);
    assert.equal(ana.cuenta.identidades.length, 1);
    assert.equal(ana.cuenta.identidades[0]!.name, 'Ana (móvil)');
    assert.equal(ana.cuenta.identidades[0]!.htmlSignature, '<p>Ana García · Ventas</p>');
  });

  test('si el motor ya no sabe qué cambió, lo que ya estaba no se sustituye; lo nuevo sí se crea', async () => {
    const ana = await copiadoYEnElAnterior();
    destinoMemoriaTraspaso.comoTitular(ana.email).olvidarCambios();
    const ahora = segundos();
    Object.assign(ana.datos.contactos[0]!, { telefonos: [{ tipo: 'mobile', valor: '622 222 222' }], cambio: ahora });
    ana.datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio: ahora });
    await mirarCambios(ana.mailboxId);
    assert.doesNotMatch(JSON.stringify(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(1))!.phones), /622 222 222/);
    assert.ok(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(4)));

    // Lo creado en esa vuelta sí sigue a Roundcube después.
    Object.assign(ana.datos.contactos[3]!, { nombre: 'Marta Nueva Ruiz', cambio: segundos() });
    await mirarCambios(ana.mailboxId);
    assert.equal(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(4))!.name.full, 'Marta Nueva Ruiz');
  });

  test('si el titular cambia sus contactos mientras se copian, no se escribe encima: espera y no pisa su cambio', async () => {
    const ana = await copiadoYEnElAnterior();
    const ahora = segundos();
    Object.assign(ana.datos.contactos[0]!, { telefonos: [{ tipo: 'mobile', valor: '633 333 333' }], cambio: ahora });
    ana.datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio: ahora });
    let una = true;
    destinoMemoriaTraspaso.fallo = (op) => {
      if (op === 'crearTarjetas' && una) {
        una = false;
        destinoMemoriaTraspaso.comoTitular(ana.email).cambiarTarjeta(ana.uid(1), { notes: { n1: { note: 'Del titular' } } });
      }
      return null;
    };
    await mirarCambios(ana.mailboxId);
    let fila = filaTraspaso(ana.mailboxId)!;
    assert.match(fila.ultimo_error ?? '', /han cambiado/);
    assert.ok(fila.siguiente_intento > Date.now() && fila.siguiente_intento < Date.now() + 10 * 60_000);
    assert.equal(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(4)), undefined);

    await mirarCambios(ana.mailboxId);
    fila = filaTraspaso(ana.mailboxId)!;
    assert.equal(fila.ultimo_error, null);
    const pepe = ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(1))!;
    assert.equal(pepe.notes.n1.note, 'Del titular');
    assert.doesNotMatch(JSON.stringify(pepe.phones), /633 333 333/);
    assert.ok(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(4)));
  });

  test('una copia de una versión anterior: no resucita lo borrado ni pisa lo copiado, y sigue lo creado después', async () => {
    const ana = await copiadoYEnElAnterior();
    // Así queda la fila de una copia hecha antes de esta versión.
    const copia = Date.now() - 120_000;
    db.prepare(
      `UPDATE roundcube_traspasos SET seguimiento = NULL, roundcube_desde = NULL, contactos_at = ?, identidades_at = ?
       WHERE mailbox_id = ?`,
    ).run(copia, copia + 1000, ana.mailboxId);
    destinoMemoriaTraspaso.comoTitular(ana.email).borrarTarjeta(ana.uid(2));
    const ahora = segundos();
    Object.assign(ana.datos.contactos[0]!, { telefonos: [{ tipo: 'mobile', valor: '644 444 444' }], cambio: ahora });
    ana.datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio: ahora });
    await mirarCambios(ana.mailboxId);
    assert.equal(filaTraspaso(ana.mailboxId)!.ultimo_error, null);
    assert.equal(exportador.peticiones[0]!.desde, Math.floor(copia / 1000));
    assert.doesNotMatch(JSON.stringify(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(1))!.phones), /644 444 444/);
    assert.equal(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(2)), undefined);
    assert.ok(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(4)));

    Object.assign(ana.datos.contactos[3]!, { nombre: 'Marta Nueva Ruiz', cambio: segundos() });
    await mirarCambios(ana.mailboxId);
    assert.equal(ana.cuenta.tarjetas.find((t) => t.uid === ana.uid(4))!.name.full, 'Marta Nueva Ruiz');
  });

  test('no se mira con el cliente en Roundcube ni pasados 30 días del último acceso', async () => {
    const ana = await copiadoYEnElAnterior();
    ana.datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio: segundos() });
    db.prepare(`UPDATE clients SET webmail_motor = 'roundcube' WHERE id = ?`).run(ana.clientId);
    await mirarCambios(ana.mailboxId);
    assert.equal(exportador.peticiones.length, 0);
    assert.ok(filaTraspaso(ana.mailboxId)!.siguiente_intento > Date.now());

    aBulwark(ana.clientId);
    db.prepare('UPDATE roundcube_traspasos SET anterior_at = ? WHERE mailbox_id = ?').run(Date.now() - 31 * 86_400_000, ana.mailboxId);
    await mirarCambios(ana.mailboxId);
    assert.equal(exportador.peticiones.length, 0);
    assert.equal(ana.cuenta.tarjetas.length, 4);
  });

  test('al volver de Roundcube, se copia lo cambiado allí mientras tanto', async () => {
    const ana = await clienteConBuzon();
    const datos: FilaFalsa = datosDeAna(ana.email);
    exportador.filas.push(datos);
    aBulwark(ana.clientId);
    await traspasar(ana.clientId);
    // Vuelve a Roundcube y, mientras, el titular crea un contacto allí.
    db.prepare(`UPDATE clients SET webmail_motor = 'roundcube' WHERE id = ?`).run(ana.clientId);
    datos.contactos.push({ id: 4, nombre: 'Marta Nueva', correos: [{ tipo: 'home', valor: 'marta@casa.es' }], cambio: segundos() });
    // Y vuelve a Bulwark (como pasarABulwark: bulwark_desde es ahora).
    db.prepare(`UPDATE clients SET webmail_motor = 'bulwark', bulwark_desde = ? WHERE id = ?`).run(Date.now() + 1, ana.clientId);
    exportador.peticiones = [];
    programarTraspasoRoundcube(ana.clientId);
    await esperarTraspasosRoundcube();
    assert.ok(anteriorAt(ana.mailboxId));
    await mirarCambios(ana.mailboxId);
    assert.ok(destinoMemoriaTraspaso.de(ana.email)!.tarjetas.find((t) => t.uid === uidTraspaso(ana.mailboxId, 10, 'contacto', 4)));
  });
});
