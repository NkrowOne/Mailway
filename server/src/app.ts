import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import compress from '@fastify/compress';
import { ZodError } from 'zod';
import { config } from './config';
import { HttpError, badRequest, isUniqueViolation } from './core/errors';
import { cabecerasSeguridad } from './core/cabeceras';
import { superaTopeElementos } from './core/elementos';
import { admiteSesionInicial, paginaConSesion } from './core/sesioninicial';
import { estadoDeSesion, registerAuthRoutes, sessionHook } from './modules/auth';
import { registerAuditRoutes } from './modules/audit';
import { registerClientRoutes } from './modules/clients';
import { registerDashboardRoutes } from './modules/dashboard';
import { registerDeliverabilityRoutes } from './modules/deliverability';
import { registerDomainRoutes } from './modules/domains';
import { registerDomainMigrationRoutes } from './modules/domainmigrations';
import { registerMailboxRoutes } from './modules/mailboxes';
import { estadoDePuestaEnMarcha, registerSetupRoutes } from './modules/setup';
import { registerApiKeyRoutes, registerSendRoutes } from './modules/transactional';
import { registerAlertRoutes } from './modules/alerts';
import { registerWhitelabelRoutes } from './modules/whitelabel';
import { registerTokenRoutes } from './modules/tokens';
import { registerIntegrationRoutes } from './modules/integrations';
import { registerCloudflareRoutes } from './modules/cloudflare';
import { registerAutoconfigRoutes } from './modules/autoconfig';
import { registerPortalRoutes } from './modules/portal';
import { registerDescargaBuzonRoutes } from './modules/descargabuzon';
import { registerTrasladoCopiaRoutes } from './modules/trasladocopia';
import { registerTrasladoRoutes } from './modules/trasladorutas';
import { registerLlavesRoutes } from './modules/llaves';
import { registerAppPasswordRoutes } from './modules/apppasswords';
import { registerCredencialesRevocadasRoutes } from './modules/credencialesrevocadas';
import { registerProfileRoutes } from './modules/perfil';
import { registerInviteRoutes } from './modules/invitaciones';
import { registerPasswordResetRoutes } from './modules/restablecimientos';
import { registerSsoRoutes } from './modules/sso';
import { registerCuentaNubimioRoutes } from './modules/cuentanubimio';
import { opcionesRegistro } from './core/registro';
import { registerEngineOpsRoutes } from './modules/engineops';
import { registerAntispamRoutes } from './modules/antispam';
import { registerLimiteEnvioRoutes } from './modules/limiteenvio';
import { registerTraficoRoutes } from './modules/trafico';
import { registerFormRoutes } from './modules/forms';
import { registerSetupEmailRoutes } from './modules/envioconfiguracion';
import { registerCorreoWebRoutes } from './modules/correoweb';
import { registerDemoRoutes } from './modules/demo';
import { registerNombreServidorRoutes } from './modules/nombreservidor';
import { registerIpServidorRoutes } from './modules/ipservidor';
import { registerWebmailAccesoRoutes } from './modules/webmailacceso';
import { registerMarcaServicioRoutes } from './modules/marcaservicio';

const MUTANTES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Protección CSRF para las peticiones que viajan con cookie. SameSite=Lax no
 * basta cuando otra web del MISMO sitio (un subdominio de una app desplegada
 * en el mismo servidor, p. ej.) envía un formulario: el navegador adjunta la
 * cookie. Se rechaza cualquier petición mutante que el navegador marque como
 * de otro origen. Las que llevan Authorization (tokens, claves) no usan
 * cookies; las rutas públicas y la del webmail tampoco.
 */
function csrfGuard(req: FastifyRequest, reply: FastifyReply, done: () => void): void {
  if (!MUTANTES.has(req.method) || !req.url.startsWith('/api/')) return done();
  if (req.headers.authorization) return done();
  if (req.url.startsWith('/api/public/') || req.url.startsWith('/api/webmail/')) return done();
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string') {
    if (site === 'same-origin' || site === 'none') return done();
  } else {
    // Navegadores sin Sec-Fetch-Site: se compara el Origin con el host pedido.
    const origin = req.headers.origin;
    if (!origin) return done();
    try {
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0]!.trim();
      if (new URL(origin).host === host) return done();
    } catch {
      // Origin mal formado: se rechaza abajo.
    }
  }
  reply.status(403).send({
    error: 'Se ha rechazado la petición porque no procede de este panel.',
    code: 'cross_site_request',
  });
}

/**
 * Un DELETE u OPTIONS sin Content-Length ni Transfer-Encoding no lleva cuerpo
 * (HTTP/1.1), aunque traiga Content-Type. Fastify 4 no intentaba leerlo;
 * Fastify 5 sí, y con `Content-Type: application/json` responde 400 por
 * cuerpo vacío (o 415 si es un tipo que la API no lee). Hay clientes de la
 * API que mandan esa cabecera en todas sus peticiones (un curl copiado de un
 * POST, envoltorios de fetch), y detrás de Traefik un DELETE sin cuerpo llega
 * siempre sin Content-Length: se retira la cabecera para que sigan
 * funcionando como antes. Si hay cuerpo, se lee y se valida igual que siempre.
 */
function ignorarTipoSinCuerpo(req: FastifyRequest, _reply: FastifyReply, done: () => void): void {
  if (
    (req.method === 'DELETE' || req.method === 'OPTIONS') &&
    req.headers['content-type'] !== undefined &&
    req.headers['content-length'] === undefined &&
    req.headers['transfer-encoding'] === undefined
  ) {
    delete req.headers['content-type'];
  }
  done();
}

/**
 * Rechaza los cuerpos con demasiados elementos antes de que los vea zod (ver
 * `core/elementos.ts`): zod 3 recorre una lista entera aunque pase de su
 * `.max()`, y un cuerpo de pocos MB lleno de elementos cuesta cientos de MB
 * de memoria y segundos de CPU. En preValidation, con el cuerpo ya leído y
 * antes de cualquier manejador, también el de `/v1/send`, que comprueba la
 * clave dentro de la ruta.
 */
function limitarElementosCuerpo(req: FastifyRequest, _reply: FastifyReply, done: (err?: Error) => void): void {
  if (superaTopeElementos(req.body)) {
    done(badRequest('La petición incluye demasiados elementos.', 'demasiados_elementos'));
    return;
  }
  done();
}

/** La web compilada del panel: el índice y sus recursos con huella. */
export function esWebComprimible(url: string): boolean {
  const ruta = url.split('?')[0] ?? '';
  return ruta === '/' || ruta === '/index.html' || ruta.startsWith('/assets/');
}

export interface BuildAppOptions {
  /** Registro de Fastify; en las pruebas se desactiva para no ensuciar la salida. */
  logger?: boolean;
  /** Sirve la web compilada si existe. Las pruebas no la necesitan. */
  serveWeb?: boolean;
  /** Carpeta de la web compilada; las pruebas la cambian por una de prueba. */
  webDist?: string;
}

/**
 * Construye la aplicación sin ponerla a escuchar. Separado de `index.ts` para
 * que las pruebas puedan ejercitar las rutas reales con `app.inject()`, sin
 * abrir puertos ni arrancar el vigilante.
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger === false ? false : opcionesRegistro(process.env.LOG_LEVEL || 'info'),
    trustProxy: config.trustProxy,
    bodyLimit: 5 * 1024 * 1024,
  });

  await app.register(cookie, { secret: config.secret });
  // Compresión de las respuestas de texto (HTML, CSS, JS, JSON, SVG, XML: los
  // tipos que mime-db marca como comprimibles; nunca imágenes, ZIP ni binarios).
  // Va en la aplicación y no en Traefik para que un Mailway autónomo también la
  // tenga. Menos de 1 KB no compensa. Solo si el cliente la acepta. Brotli a
  // calidad 4: el JS del panel (257 KB) baja a 85 KB en 4 ms; a la 11, la de
  // por defecto, serían 73 KB pero 360 ms de CPU en cada petición.
  // Solo la web del panel (índice y `/assets/`), que es donde está el ahorro.
  // Nunca la API, `/v1`, los formularios ni la autoconfiguración: una respuesta
  // con sesión que mezcla un secreto con texto que elige quien llama no se
  // comprime (ataque BREACH), y así ninguna respuesta en flujo cambia.
  app.addHook('onRequest', async (req) => {
    if (!esWebComprimible(req.url)) req.headers['x-no-compression'] = '1';
  });
  await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ['br', 'gzip'],
    brotliOptions: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
  });
  // En la raíz y antes de las rutas: alcanza también a la web, a los errores y a los 404.
  app.addHook('onSend', cabecerasSeguridad);
  app.addHook('onRequest', ignorarTipoSinCuerpo);
  app.addHook('onRequest', csrfGuard);
  app.addHook('onRequest', sessionHook);
  // En la raíz y antes de las rutas: así alcanza a todas, también a las de
  // los ámbitos encapsulados (formularios, autoconfiguración, webmail).
  app.addHook('preValidation', limitarElementosCuerpo);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      reply.status(err.status).send({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      reply.status(400).send({
        error: first ? `${first.message}` : 'Datos no válidos.',
        code: 'validation',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
    if (isUniqueViolation(err)) {
      // Red de seguridad para las altas simultáneas que ninguna ruta ha
      // traducido: es un conflicto del cliente (lo mismo creado dos veces),
      // no un fallo interno.
      reply.status(409).send({
        error: 'Ese elemento ya existe o se está creando en otra petición simultánea. Actualiza la página y comprueba el resultado.',
        code: 'conflict',
      });
      return;
    }
    if ((err as { statusCode?: number }).statusCode === 429) {
      reply.status(429).send({ error: 'Se han realizado demasiadas peticiones. Espera un minuto y vuelve a intentarlo.', code: 'rate_limited' });
      return;
    }
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      // Errores del propio Fastify (cuerpo mal formado, tipo de contenido no
      // admitido…): son del cliente, no un fallo interno.
      reply.status(statusCode).send({ error: 'La petición no es válida.', code: 'bad_request' });
      return;
    }
    req.log.error({ err }, 'Error no controlado');
    reply.status(500).send({
      error: 'Se ha producido un error interno. Vuelve a intentarlo y, si se repite, revisa los registros de Mailway.',
      code: 'internal',
    });
  });

  app.get('/api/health', async () => ({ ok: true, name: 'mailway', version: config.version }));

  registerSetupRoutes(app);
  registerAuthRoutes(app);
  registerLlavesRoutes(app);
  registerClientRoutes(app);
  registerDomainRoutes(app);
  registerDomainMigrationRoutes(app);
  registerMailboxRoutes(app);
  registerApiKeyRoutes(app);
  registerSendRoutes(app);
  registerDeliverabilityRoutes(app);
  registerDashboardRoutes(app);
  registerAuditRoutes(app);
  registerAlertRoutes(app);
  registerWhitelabelRoutes(app);
  registerTokenRoutes(app);
  registerIntegrationRoutes(app);
  registerCloudflareRoutes(app);
  registerAutoconfigRoutes(app);
  registerPortalRoutes(app);
  registerTrasladoRoutes(app);
  registerTrasladoCopiaRoutes(app);
  registerDescargaBuzonRoutes(app);
  registerAppPasswordRoutes(app);
  registerCredencialesRevocadasRoutes(app);
  registerProfileRoutes(app);
  registerInviteRoutes(app);
  registerPasswordResetRoutes(app);
  registerSsoRoutes(app);
  registerCuentaNubimioRoutes(app);
  registerEngineOpsRoutes(app);
  registerAntispamRoutes(app);
  registerLimiteEnvioRoutes(app);
  registerTraficoRoutes(app);
  registerFormRoutes(app);
  registerSetupEmailRoutes(app);
  registerCorreoWebRoutes(app);
  registerDemoRoutes(app);
  registerNombreServidorRoutes(app);
  registerIpServidorRoutes(app);
  registerWebmailAccesoRoutes(app);
  registerMarcaServicioRoutes(app);

  // Producción: sirve la web compilada (SPA) desde el mismo proceso.
  const webDist = options.webDist ?? path.resolve(__dirname, '../../web/dist');
  if (options.serveWeb !== false && fs.existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      // La portada la sirve `paginaDelPanel`, como el resto de vistas.
      index: [],
      // Los ficheros de `assets/` llevan la huella de su contenido en el nombre
      // (Vite): no cambian nunca, así que el navegador los guarda un año y no
      // vuelve a preguntar. El resto (el índice, el icono) se sigue validando
      // en cada visita, para que una versión nueva se vea al momento.
      setHeaders: (reply, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
    // La página del panel. Con sesión, lleva dentro quién la pide (`core/sesioninicial.ts`) y no se
    // guarda ni se comprime; sin ella, null: sale el fichero de siempre.
    const paginaDelPanel = (req: FastifyRequest, reply: FastifyReply): string | null => {
      if (req.authVia?.kind !== 'session' || !admiteSesionInicial(req.url)) return null;
      try {
        const html = fs.readFileSync(path.join(webDist, 'index.html'), 'utf8');
        const pagina = paginaConSesion(html, { setup: estadoDePuestaEnMarcha(req), me: estadoDeSesion(req) });
        req.headers['x-no-compression'] = '1';
        reply.header('Cache-Control', 'no-store').type('text/html');
        return pagina;
      } catch (err) {
        req.log.warn({ err }, 'No se ha podido incluir la sesión en la página');
        return null;
      }
    };
    app.get('/', (req, reply) => {
      const pagina = paginaDelPanel(req, reply);
      return pagina === null ? reply.sendFile('index.html') : reply.send(pagina);
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/v1/') || req.url.startsWith('/forms/')) {
        reply.status(404).send({ error: 'Ruta no encontrada.', code: 'not_found' });
        return;
      }
      const pagina = req.method === 'GET' ? paginaDelPanel(req, reply) : null;
      reply.type('text/html').send(pagina ?? fs.readFileSync(path.join(webDist, 'index.html')));
    });
  } else {
    app.setNotFoundHandler((_req, reply) => {
      reply.status(404).send({ error: 'Ruta no encontrada.', code: 'not_found' });
    });
  }

  return app;
}
