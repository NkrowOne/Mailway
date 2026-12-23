// Las pestañas de Ajustes: lo escrito sin guardar sigue ahí al ir a otra y volver, y pulsar «Atrás»
// con una ventana abierta no deja la página bloqueada (un <dialog> modal oculto la vuelve inerte).
import { abrirNavegador } from './recorrer.mjs';

/** `entrar(pagina)` abre la sesión de la administración. Devuelve los fallos, uno por línea. */
export async function pestanasDeAjustes(base, entrar) {
  const navegador = await abrirNavegador();
  const fallos = [];
  try {
    const pagina = await navegador.newPage({ locale: 'es-ES', reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
    pagina.setDefaultTimeout(5_000);
    await entrar(pagina);
    await pagina.goto(`${base}/ajustes`, { waitUntil: 'networkidle' });
    const secciones = pagina.getByRole('navigation', { name: 'Secciones de Ajustes' });
    const abrir = (nombre) => secciones.getByRole('link', { name: nombre, exact: true }).click();
    const servidor = pagina.getByRole('textbox', { name: 'Nombre del servidor de correo' });
    const nuevo = 'otro.pantallas.test';

    await servidor.fill(nuevo);
    await abrir('Correo web');
    await servidor.waitFor({ state: 'hidden' });
    await abrir('General');
    if ((await servidor.inputValue()) !== nuevo) fallos.push('/ajustes: al cambiar de pestaña se pierde lo escrito sin guardar.');

    await servidor.fill(nuevo);
    await pagina.getByRole('button', { name: 'Guardar cambios' }).click();
    await pagina.locator('dialog[open]').waitFor();
    await pagina.goBack();
    await abrir('Traefik').catch(() => fallos.push('/ajustes: con una ventana abierta, «Atrás» bloquea la página.'));
  } finally {
    await navegador.close();
  }
  return fallos;
}
