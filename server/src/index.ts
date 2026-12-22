import { buildApp } from './app';
import { config } from './config';
import { applyAdminFromEnv } from './modules/adminenv';
import { capturarSiProcede } from './modules/credenciales';
import { iniciarReparacionSuspensiones } from './modules/suspensiones';
import { reanudarTraspasosRoundcube } from './modules/traspasoroundcube';
import { conciliarUsuariosEnCambio } from './modules/direcciones';
import { marcarCambiosInterrumpidos } from './modules/domainmigrations';
import { revertirPropiedadSimulada } from './modules/demo';
import { adoptarEntornoAlArrancar } from './modules/entorno';
import { liberarIdempotenciaInterrumpida } from './modules/transactional';
import { compactarBaseUnaVez } from './modules/borradoreal';
import { anotarBorradosAnteriores } from './modules/borradowebmail';
import { startWatchdog } from './modules/watchdog';
import { programarLimiteEnvio } from './modules/limiteenvio';
import { aplicarAvisoTrafico } from './modules/trafico';

async function main(): Promise<void> {
  const app = await buildApp();
  // Solo aquí, en el proceso del servidor: las herramientas de terminal abren
  // la misma base mientras el servidor envía y no deben tocar sus reservas.
  const interrumpidas = liberarIdempotenciaInterrumpida();
  if (interrumpidas > 0) {
    app.log.warn(
      `${interrumpidas} envío(s) con Idempotency-Key quedaron incompletos en el arranque anterior: el reintento con la misma clave volverá a enviarlos.`,
    );
  }

  const admin = applyAdminFromEnv({
    email: process.env.MAILWAY_ADMIN_EMAIL,
    password: process.env.MAILWAY_ADMIN_PASSWORD,
    name: process.env.MAILWAY_ADMIN_NAME,
  });
  if (admin.action === 'none' && admin.warning) app.log.warn(admin.warning);
  else if (admin.action === 'created') app.log.info(`Administrador ${admin.email} creado desde el entorno.`);
  else if (admin.action === 'password_updated') {
    app.log.info(
      `Contraseña de ${admin.email} fijada desde el entorno: mientras exista MAILWAY_ADMIN_PASSWORD, es la de esa cuenta y no se cambia desde el panel.`,
    );
  }

  // Lo simulado en una demostración no sobrevive a un motor real.
  const simulados = revertirPropiedadSimulada();
  if (simulados > 0) {
    app.log.warn(
      `${simulados} dominio(s) con la propiedad simulada en el modo demostración vuelven a estar pendientes de comprobar.`,
    );
  }

  // Pasar, volver o dar de baja que un reinicio cortó: quedan con error para
  // que la interfaz ofrezca «Reintentar» (son idempotentes). No se reanudan
  // solos: quien los lanzó decide.
  const cortados = marcarCambiosInterrumpidos();
  if (cortados > 0) {
    app.log.warn(`${cortados} cambio(s) de dominio quedaron incompletos en el arranque anterior: se pueden reintentar desde su asistente.`);
  }

  // Antes de escuchar: compactar bloquea la base mientras dura.
  const compactada = compactarBaseUnaVez();
  if (compactada === 'hecha') {
    anotarBorradosAnteriores();
    app.log.info('Base de datos compactada: lo borrado hasta ahora ya no está en su fichero.');
  } else if (compactada === 'fallo') {
    app.log.warn('No se ha podido compactar la base de datos: se repite en el próximo arranque.');
  }

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    `Mailway escuchando en http://${config.host}:${config.port} (datos en ${config.dataDir})`,
  );

  // Sin esperarla: corrige una vez en el motor lo que dejó la forma anterior
  // de suspender (buzones que devolvían su correo y alias sin sus destinos).
  // Si el motor aún no responde (arrancan a la vez), la reintenta el vigilante.
  iniciarReparacionSuspensiones({ info: (msg) => app.log.info(msg), warn: (msg) => app.log.warn(msg) });
  // Traspasos de Roundcube a Bulwark que el arranque anterior dejó
  // pendientes: en segundo plano; si el motor aún no responde, se pausan solos.
  reanudarTraspasosRoundcube();
  // Un cambio de usuario del motor que una caída dejó a medias bloquea su
  // buzón (409 mailbox_login_updating) hasta saber con qué nombre quedó el
  // principal. En segundo plano y sin lanzar: lo que no se resuelva ahora
  // (motor aún arrancando) lo reintenta el vigilante.
  void conciliarUsuariosEnCambio().then((r) => {
    if (r.resueltos > 0) app.log.info(`Resueltos ${r.resueltos} cambio(s) de usuario del motor interrumpido(s).`);
    if (r.pendientes > 0) {
      app.log.warn(`${r.pendientes} cambio(s) de usuario del motor siguen sin completar: los reintentará el vigilante.`);
    }
  });
  // El instalador cambia el entorno (otro dominio, otra IP) y recrea el
  // contenedor: lo que nadie ha tocado en Ajustes pasa a los valores nuevos.
  // Después de escuchar: aplicar los ajustes recomendados habla con el motor.
  void adoptarEntornoAlArrancar({ info: (msg) => app.log.info(msg), warn: (msg) => app.log.warn(msg) });

  // Límite de envío por buzón de cada plan, en el motor: ya, sin esperar a la
  // primera vuelta del vigilante (que lo repite si el motor aún no responde).
  programarLimiteEnvio();

  // Aviso de tráfico del motor (Ley 25/2007): ya, no en la primera vuelta del
  // vigilante. Si el motor aún no responde, el vigilante lo repite.
  void aplicarAvisoTrafico().catch(() => undefined);

  startWatchdog({ warn: (msg) => app.log.warn(msg) });

  // Con Stalwart 0.15, copia en segundo plano el hash de los buzones que aún
  // no lo tienen en el panel: 0.16 ya no los da, y la copia tiene que estar
  // completa antes de migrar. No retrasa el arranque ni lo hace fallar.
  void capturarSiProcede()
    .then((resultado) => {
      if (resultado && resultado.capturados > 0) {
        app.log.info(`Copia local de contraseñas: ${resultado.capturados} buzón(es) copiados de Stalwart 0.15.`);
      }
      if (resultado && resultado.fallidos.length > 0) {
        app.log.warn(
          `Copia local de contraseñas: ${resultado.fallidos.length} buzón(es) sin copiar (${resultado.fallidos.slice(0, 5).join(', ')}${resultado.fallidos.length > 5 ? '…' : ''}).`,
        );
      }
    })
    .catch((err: unknown) => app.log.warn(`Copia local de contraseñas: ${(err as Error).message}`));
}

main().catch((err) => {
  console.error('No se ha podido iniciar Mailway:', err);
  process.exit(1);
});
