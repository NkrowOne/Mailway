import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { anotarApiDelMotor, olvidarApiDelMotorParaPruebas } from '../src/engine/apiconocida';
import { cambioInformes016, DIRECCION_INFORMES, informesRetenidos016 } from '../src/engine/informes';
import { carenciasAntispam } from '../src/modules/antispam';
import { destinoInformesDmarc, seleccionarRegistros } from '../src/modules/zonefile';
import { adminContext, createClient, createDomain, createMailbox, motorDemo, type TestContext } from './helpers';

/*
 * Informes automáticos de otros servidores (DMARC y TLS) que llegan a
 * postmaster@: el motor los retiene y no llegan a ningún buzón
 * (engine/informes.ts). Aquí, lo que decide el panel; lo que escribe cada
 * driver está en antispam.test.ts y el resultado con un motor de verdad, en
 * panel-motor-real.test.ts.
 */

let ctx: TestContext;

before(async () => {
  ctx = await adminContext();
});

after(() => {
  olvidarApiDelMotorParaPruebas();
});

/** Lo que trae `x:ReportSettings` de serie en Stalwart 0.16.27 y 1.3.1. */
const DE_SERIE = { inboundReportAddresses: { 'postmaster@*': true }, inboundReportForwarding: true };

test('de serie el motor entrega los informes: retenerlos es solo dejar de entregarlos', () => {
  assert.equal(informesRetenidos016(DE_SERIE), false);
  assert.deepEqual(cambioInformes016(DE_SERIE), { inboundReportForwarding: false });

  const retenidos = { ...DE_SERIE, inboundReportForwarding: false };
  assert.equal(informesRetenidos016(retenidos), true);
  assert.equal(cambioInformes016(retenidos), null, 'ya está: no se escribe nada');
});

test('si en el motor falta postmaster@, se añade y se conservan las direcciones que haya', () => {
  const sinPostmaster = { inboundReportAddresses: { 'dmarc@*': true }, inboundReportForwarding: false };
  assert.equal(informesRetenidos016(sinPostmaster), false, 'los de postmaster@ se entregarían');
  assert.deepEqual(cambioInformes016(sinPostmaster), {
    inboundReportAddresses: { 'dmarc@*': true, [DIRECCION_INFORMES]: true },
  });

  // Sin leer nada (un motor que no devuelve el objeto): se escribe todo.
  assert.equal(informesRetenidos016(null), false);
  assert.deepEqual(cambioInformes016(null), {
    inboundReportForwarding: false,
    inboundReportAddresses: { [DIRECCION_INFORMES]: true },
  });
  // Un conjunto que no es un objeto cuenta como vacío.
  assert.deepEqual(cambioInformes016({ inboundReportAddresses: ['postmaster@*'], inboundReportForwarding: false }), {
    inboundReportAddresses: { [DIRECCION_INFORMES]: true },
  });
});

test('que los informes se sigan entregando es una carencia; con Stalwart 0.15 (no puede retenerlos), no', async () => {
  const motor = motorDemo();
  await motor.applyAntispam();
  const bien = await motor.getAntispamStatus();
  assert.equal(bien.reportsHeld, true);
  assert.deepEqual(carenciasAntispam(bien), []);
  assert.deepEqual(carenciasAntispam({ ...bien, reportsHeld: null }), []);
  const faltan = carenciasAntispam({ ...bien, reportsHeld: false });
  assert.equal(faltan.length, 1);
  assert.match(faltan[0]!, /informes automáticos .* postmaster@ se siguen entregando en los buzones/);
});

test('DMARC propuesto: informes a postmaster@ donde el motor los retiene; con Stalwart 0.15, solo a dmarc@', async () => {
  const cliente = await createClient(ctx);
  const { domainId, domain } = await createDomain(ctx, cliente.clientId);
  const buzon = await createMailbox(ctx, domainId, 'ana');
  const admin = (method: 'PUT' | 'POST', url: string, payload: Record<string, unknown>) =>
    ctx.app.inject({ method, url, headers: { cookie: ctx.adminCookie }, payload });
  const dmarc = () =>
    seleccionarRegistros(domain, [
      { type: 'TXT', name: `_dmarc.${domain}.`, content: `v=DMARC1; p=reject; rua=mailto:postmaster@${domain}` },
    ])[0]!.content;

  // Sin postmaster@ ni dmarc@ no se piden: irían a una dirección que no existe.
  assert.equal(destinoInformesDmarc(domain), null);

  let res = await admin('PUT', `/api/domains/${domainId}/essential-addresses`, { destinations: [buzon.email] });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(dmarc(), `v=DMARC1; p=none; rua=mailto:postmaster@${domain}`);

  // Stalwart 0.15 los entregaría cada día en el buzón de quien recibe postmaster@.
  anotarApiDelMotor('rest015');
  assert.equal(destinoInformesDmarc(domain), null);
  assert.equal(dmarc(), 'v=DMARC1; p=none');

  // dmarc@ lo crea quien quiere leerlos: se piden ahí con cualquier motor.
  res = await admin('POST', '/api/aliases', { domainId, localPart: 'dmarc', destinations: [buzon.email] });
  assert.equal(res.statusCode, 200, res.body);
  anotarApiDelMotor('rest015');
  assert.equal(dmarc(), `v=DMARC1; p=none; rua=mailto:dmarc@${domain}`);
  anotarApiDelMotor('jmap016');
  assert.equal(dmarc(), `v=DMARC1; p=none; rua=mailto:dmarc@${domain}`);
});
