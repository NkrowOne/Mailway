// Desde el panel real de un cliente de demostración se suspenden y se
// reactivan sus buzones. El navegador solo tiene acceso al servidor local.
import assert from 'node:assert/strict';
import { abrirNavegador } from './recorrer.mjs';

export async function estadoMasivoDeBuzones(base, entrar, direcciones) {
  const navegador = await abrirNavegador();
  try {
    const contexto = await navegador.newContext({
      locale: 'es-ES', reducedMotion: 'reduce', isMobile: true, hasTouch: true,
      viewport: { width: 320, height: 900 },
    });
    await contexto.route('**/*', (ruta) => {
      if (new URL(ruta.request().url()).origin === base) return ruta.continue();
      return ruta.abort();
    });
    const pagina = await contexto.newPage();
    pagina.setDefaultTimeout(10_000);
    await entrar(pagina);
    await pagina.goto(`${base}/buzones`);
    const abrir = pagina.getByRole('button', { name: 'Cambiar estado de varios buzones' });
    for (const [accion, esperado] of [['suspensión', 'suspended'], ['reactivación', 'active']]) {
      await abrir.click();
      const dialogo = pagina.getByRole('dialog', { name: 'Cambiar estado de varios buzones' });
      await dialogo.waitFor();
      await dialogo.getByRole('radio', { name: esperado === 'suspended' ? 'Suspender el acceso' : 'Reactivar el acceso' }).check();
      for (const email of direcciones) {
        await dialogo.getByRole('checkbox', { name: new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).check();
      }
      const cabe = await dialogo.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      assert.ok(cabe, 'El diálogo cabe en el móvil de 320 px');
      await dialogo.getByRole('button', { name: 'Revisar cambios' }).click();
      const respuesta = pagina.waitForResponse((r) =>
        r.url() === `${base}/api/mailboxes/bulk-status` && r.request().method() === 'POST',
      );
      await dialogo.getByRole('button', { name: `Confirmar ${accion}` }).click();
      assert.equal((await respuesta).status(), 200);
      await dialogo.getByText('2 buzones actualizados.', { exact: false }).waitFor();
      await dialogo.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
      await dialogo.waitFor({ state: 'hidden' });
      const estados = await pagina.evaluate(async () => (await (await fetch('/api/mailboxes')).json()).mailboxes);
      for (const email of direcciones) assert.equal(estados.find((b) => b.email === email)?.status, esperado);
    }
    await contexto.close();
    return [];
  } catch (e) {
    return [`/buzones: el autoservicio de cambio de estado falla: ${e.message}.`];
  } finally {
    await navegador.close();
  }
}
