// Recorre un panel de React en Chromium siguiendo sus enlaces y sus pestañas, y mira cada pantalla en cada
// ancho con defectos.mjs y cajas.mjs. No sabe nada del panel: las direcciones y los datos los pone index.mjs.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { MASIVAS, MASIVAS_ESPERADAS, cajasGrandes } from './cajas.mjs';
import { ANCHOS, ESPERADOS, ROTA, comoIphone, defectos } from './defectos.mjs';

const MAX_PANTALLAS = 150;

export const abrirNavegador = () => chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: process.getuid?.() === 0 ? ['--no-sandbox'] : [],
});

/**
 * `sesiones`: `{ nombre, entrar(pagina), inicio: [rutas] }`. Devuelve `{ fallos, vistas }`.
 * Una dirección que no se quiere abrir se dice en `omitir`.
 */
export async function recorrer(base, sesiones, { omitir = /$^/, capturas = process.env.PANTALLAS_CAPTURAS } = {}) {
  const navegador = await abrirNavegador();
  /** Cada defecto, con las pantallas donde sale: una cabecera rota se repite en todas y tapa lo demás. */
  const fallos = new Map();
  let vistas = 0;
  if (capturas) await mkdir(capturas, { recursive: true });
  try {
    for (const { nombre, entrar, inicio } of sesiones) {
      const contexto = await navegador.newContext({ locale: 'es-ES', reducedMotion: 'reduce', isMobile: true, hasTouch: true, viewport: { width: ANCHOS[0], height: 900 } });
      const pagina = await contexto.newPage();
      await pagina.setContent(ROTA);
      await pagina.evaluate(comoIphone);
      const deLaRota = await pagina.evaluate(defectos);
      await pagina.setContent(MASIVAS);
      deLaRota.push(...(await pagina.evaluate(cajasGrandes)));
      const ciegos = [...ESPERADOS, ...MASIVAS_ESPERADAS].filter((e) => !deLaRota.some((v) => e.test(v)));
      if (ciegos.length > 0) throw new Error(`La comprobación no ve un fallo puesto a propósito: ${ciegos.join(', ')}.`);

      const mirar = async (donde) => {
        await pagina.evaluate(comoIphone);
        for (const ancho of ANCHOS) {
          await pagina.setViewportSize({ width: ancho, height: 900 });
          // React vuelve a pintar al cambiar de ancho.
          await pagina.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const revisar = async () => [...(await pagina.evaluate(defectos)), ...(await pagina.evaluate(cajasGrandes))];
          let vistos = await revisar();
          // Un fallo cuenta si sigue ahí: justo al cambiar de ancho, lo que React mide aún está
          // recolocándose, y en un equipo cargado ese instante se tomaba por una pantalla rota.
          if (vistos.length > 0) {
            await pagina.waitForTimeout(250);
            vistos = await revisar();
          }
          for (const d of vistos) {
            const sitios = fallos.get(d) ?? new Map();
            sitios.set(donde, [...(sitios.get(donde) ?? []), ancho]);
            fallos.set(d, sitios);
          }
          if (capturas && vistos.length > 0) {
            await pagina.screenshot({ path: join(capturas, `${`${nombre} ${donde}`.replace(/[^a-z0-9]+/gi, '-').slice(0, 90)}-${ancho}.png`), fullPage: true });
          }
        }
        vistas += 1;
      };

      const listo = async () => {
        await pagina.waitForLoadState('networkidle').catch(() => undefined);
        await pagina.evaluate(() => document.fonts.ready);
      };

      await entrar(pagina);
      const pendientes = [...inicio];
      const conocidas = new Set(pendientes);
      while (pendientes.length > 0) {
        if (vistas > MAX_PANTALLAS * sesiones.length) throw new Error('El recorrido no termina: hay demasiadas pantallas o los enlaces no se acotan bien.');
        const ruta = pendientes.shift();
        const errores = [];
        const anotar = (e) => errores.push(e.message);
        pagina.on('pageerror', anotar);
        await pagina.goto(base + ruta, { waitUntil: 'load' });
        await listo();
        await mirar(ruta);
        const destinos = await pagina.evaluate(() => [...document.querySelectorAll('a[href]')].filter((a) => a.origin === location.origin && a.target !== '_blank').map((a) => a.pathname + a.search));
        for (const d of destinos) {
          if (conocidas.has(d) || omitir.test(d)) continue;
          conocidas.add(d);
          pendientes.push(d);
        }
        const pestanas = await pagina.getByRole('tab', { selected: false }).allInnerTexts();
        for (const texto of pestanas) {
          await pagina.getByRole('tab', { name: texto, exact: true }).first().click();
          await listo();
          await mirar(`${ruta}, pestaña «${texto}»`);
        }
        pagina.off('pageerror', anotar);
        for (const e of new Set(errores)) fallos.set(`error de JavaScript: ${e}`, new Map([[ruta, []]]));
      }
      await contexto.close();
    }
  } finally {
    await navegador.close();
  }
  const lineas = [...fallos].map(([d, sitios]) => {
    const [[donde, anchos]] = sitios;
    return `${donde}${anchos.length > 0 ? ` a ${anchos.join(', ')} px` : ''}${sitios.size > 1 ? ` y en ${sitios.size - 1} más` : ''}: ${d}.`;
  });
  return { fallos: lineas, vistas };
}
