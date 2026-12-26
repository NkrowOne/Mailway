import Database from 'better-sqlite3';
import { config } from '../config';

export const db: Database.Database = new Database(config.dbPath);

db.pragma('journal_mode = WAL');
// Lo que se contesta como hecho ya está en el disco. Con el valor de fábrica
// (`NORMAL`), un corte de luz se lleva lo último guardado: un buzón que el motor
// y Skyway dan por creado, o la contraseña nueva que el motor sí tiene.
db.pragma('synchronous = FULL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
// Lo borrado se sobrescribe: no queda en páginas libres (modules/borradoreal.ts).
db.pragma('secure_delete = ON');

/**
 * Migraciones incrementales: cada entrada se ejecuta una sola vez, en orden.
 * Nunca se edita una migración ya publicada; se añade una nueva.
 *
 * `sql` se ejecuta tal cual. Las que deben tolerar un esquema que ya tiene
 * parte de lo que añaden usan `aplicar` (código dentro de la misma
 * transacción): SQLite no admite `ADD COLUMN IF NOT EXISTS`.
 */
interface Migracion {
  id: string;
  sql?: string;
  aplicar?: (base: Database.Database) => void;
}

/** ¿Tiene ya la tabla esa columna? */
function tieneColumna(base: Database.Database, tabla: string, columna: string): boolean {
  return (base.prepare(`PRAGMA table_info(${tabla})`).all() as { name: string }[]).some((c) => c.name === columna);
}

/** Añade la columna solo si falta (`definicion` sin el nombre: «INTEGER NOT NULL DEFAULT 0»). */
function anadirColumna(base: Database.Database, tabla: string, columna: string, definicion: string): void {
  if (!tieneColumna(base, tabla, columna)) base.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
}

const migrations: Migracion[] = [
  {
    id: '001-esquema-inicial',
    sql: `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        max_domains INTEGER NOT NULL DEFAULT 1,
        max_mailboxes INTEGER NOT NULL DEFAULT 5,
        max_aliases INTEGER NOT NULL DEFAULT 10,
        mailbox_quota_mb INTEGER NOT NULL DEFAULT 1024,
        api_daily_limit INTEGER NOT NULL DEFAULT 500,
        api_per_minute_limit INTEGER NOT NULL DEFAULT 30,
        notes TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        contact_email TEXT NOT NULL DEFAULT '',
        plan_id TEXT NOT NULL REFERENCES plans(id),
        suspended INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'client')),
        client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_login_at INTEGER
      );

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_sessions_user ON sessions(user_id);

      CREATE TABLE domains (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        domain TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending_dns'
          CHECK (status IN ('pending_dns', 'active', 'error')),
        dkim_selector TEXT NOT NULL DEFAULT 'mail',
        dns_status_json TEXT NOT NULL DEFAULT '{}',
        last_checked_at INTEGER,
        verified_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_domains_client ON domains(client_id);

      CREATE TABLE mailboxes (
        id TEXT PRIMARY KEY,
        domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
        local_part TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        quota_mb INTEGER NOT NULL DEFAULT 1024,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at INTEGER NOT NULL,
        UNIQUE (domain_id, local_part)
      );
      CREATE INDEX idx_mailboxes_domain ON mailboxes(domain_id);

      CREATE TABLE aliases (
        id TEXT PRIMARY KEY,
        domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
        local_part TEXT NOT NULL,
        destinations_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (domain_id, local_part)
      );

      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prefix TEXT NOT NULL UNIQUE,
        key_hash TEXT NOT NULL,
        sender_mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        smtp_password_enc TEXT NOT NULL,
        daily_limit INTEGER,
        revoked_at INTEGER,
        last_used_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_api_keys_client ON api_keys(client_id);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
        from_address TEXT NOT NULL,
        to_json TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
        error TEXT NOT NULL DEFAULT '',
        smtp_message_id TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_messages_client ON messages(client_id, created_at);
      CREATE INDEX idx_messages_key ON messages(api_key_id, created_at);

      CREATE TABLE api_usage (
        api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (api_key_id, day)
      );

      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        client_id TEXT,
        action TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_audit_created ON audit_log(created_at);

      CREATE TABLE login_attempts (
        ip TEXT NOT NULL,
        attempted_at INTEGER NOT NULL
      );
      CREATE INDEX idx_login_attempts ON login_attempts(ip, attempted_at);
    `,
  },
  {
    id: '002-marca-blanca-y-alertas',
    sql: `
      -- Dominios propios de cada cliente (webmail o panel con su marca).
      -- Traefik los descubre sondeando /api/traefik/config de este panel.
      CREATE TABLE client_domains (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        hostname TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK (kind IN ('webmail', 'panel')),
        status TEXT NOT NULL DEFAULT 'pending_dns'
          CHECK (status IN ('pending_dns', 'issuing', 'active', 'error')),
        detail TEXT NOT NULL DEFAULT '',
        last_checked_at INTEGER,
        activated_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_client_domains_client ON client_domains(client_id);

      -- Alertas del vigilante. dedupe_key evita repetir la misma alerta
      -- abierta; al resolverse se marca resolved_at en lugar de borrarla.
      CREATE TABLE alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        severity TEXT NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
        type TEXT NOT NULL,
        client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        remedy TEXT NOT NULL DEFAULT '',
        dedupe_key TEXT,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX idx_alerts_open ON alerts(resolved_at, created_at);
      -- Solo puede haber UNA alerta abierta por clave: el índice parcial hace
      -- que el dedupe lo garantice la base de datos, no la lógica.
      CREATE UNIQUE INDEX idx_alerts_dedupe
        ON alerts(dedupe_key) WHERE resolved_at IS NULL AND dedupe_key IS NOT NULL;
    `,
  },
  {
    // Publicada en main antes de la 1.0: va antes que las de esta versión.
    // Los identificadores se comparan completos, así que dos «003-» conviven.
    id: '003-webmail-principal',
    sql: `
      ALTER TABLE client_domains ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX idx_client_webmail_primary
        ON client_domains(client_id) WHERE is_primary = 1 AND kind = 'webmail';
    `,
  },
  {
    id: '003-integraciones-y-portal',
    sql: `
      -- Tokens de gestión: acceso por API (Skyway, scripts, agentes) con los
      -- mismos permisos que el usuario que los crea. Solo se guarda el hash.
      CREATE TABLE management_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prefix TEXT NOT NULL UNIQUE,
        token_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        last_used_at INTEGER,
        last_used_ip TEXT NOT NULL DEFAULT '',
        revoked_at INTEGER
      );
      CREATE INDEX idx_management_tokens_user ON management_tokens(user_id);

      -- Cuentas de Cloudflare conectadas. client_id NULL = cuenta de la
      -- instancia (del administrador), utilizable para cualquier dominio cuya
      -- zona vea el token. El token va cifrado; token_hint son sus 4 últimos.
      CREATE TABLE cloudflare_accounts (
        id TEXT PRIMARY KEY,
        client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        token_enc TEXT NOT NULL,
        token_hint TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at INTEGER NOT NULL,
        last_verified_at INTEGER,
        last_error TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_cloudflare_accounts_client ON cloudflare_accounts(client_id);

      -- Dónde vive el DNS de cada dominio, cuando Mailway lo gestiona.
      ALTER TABLE domains ADD COLUMN cloudflare_account_id TEXT
        REFERENCES cloudflare_accounts(id) ON DELETE SET NULL;
      ALTER TABLE domains ADD COLUMN cloudflare_zone_id TEXT;
      ALTER TABLE domains ADD COLUMN dns_applied_at INTEGER;

      -- Ocupación de cada buzón, leída del motor (el motor es la fuente).
      ALTER TABLE mailboxes ADD COLUMN used_bytes INTEGER;
      ALTER TABLE mailboxes ADD COLUMN usage_checked_at INTEGER;

      -- Referencia a un sistema externo (p. ej. un proyecto de Skyway), para
      -- que las integraciones localicen «su» cliente sin duplicarlo.
      ALTER TABLE clients ADD COLUMN external_ref TEXT;
      CREATE UNIQUE INDEX idx_clients_external_ref
        ON clients(external_ref) WHERE external_ref IS NOT NULL;

      -- Enlaces de configuración de dispositivos: una URL que se envía al
      -- titular del buzón (o se abre con un QR) para configurar su correo.
      -- password_enc solo existe si se adjuntó la contraseña recién generada;
      -- se borra al caducar o al revocar el enlace.
      CREATE TABLE setup_links (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        password_enc TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_opened_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX idx_setup_links_mailbox ON setup_links(mailbox_id);

      -- Sesiones del portal «Mi buzón»: el titular entra con su dirección y
      -- la contraseña del buzón (verificada contra el motor).
      CREATE TABLE mailbox_sessions (
        token_hash TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_mailbox_sessions_mailbox ON mailbox_sessions(mailbox_id);

      -- Contraseñas de aplicación de un buzón (móvil, una app de Skyway…):
      -- se revocan una a una sin tocar la contraseña principal. stored_secret
      -- es el secreto tal y como quedó en el motor ($app$…$<hash>), necesario
      -- para retirarlo; la contraseña en claro no se guarda nunca.
      CREATE TABLE app_passwords (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        stored_secret TEXT NOT NULL,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX idx_app_passwords_mailbox ON app_passwords(mailbox_id);
    `,
  },
  {
    id: '004-propiedad-de-dominios',
    sql: `
      -- Prueba de que el dominio es de quien lo da de alta (MX apuntando a
      -- este servidor o TXT de verificación). Sin ella no se crean buzones
      -- ni alias: si no, un cliente podría dar de alta un dominio ajeno y
      -- quedarse con el correo que otros clientes del servidor le envían.
      ALTER TABLE domains ADD COLUMN owner_verified_at INTEGER;

      -- Los dominios anteriores a esta versión que ya funcionaban o ya
      -- tenían buzones se consideran verificados, para no romper nada.
      UPDATE domains SET owner_verified_at = COALESCE(verified_at, created_at)
        WHERE verified_at IS NOT NULL
           OR id IN (SELECT domain_id FROM mailboxes)
           OR id IN (SELECT domain_id FROM aliases);
    `,
  },
  {
    id: '005-idempotencia-de-envios',
    sql: `
      -- Cabecera Idempotency-Key de /v1/send: la respuesta de cada envío se
      -- guarda 24 h POR CLAVE DE API, para que el reintento de una aplicación
      -- (un corte de red, un timeout) no envíe el mensaje dos veces. Del valor
      -- de la cabecera solo queda su hash; response_json es NULL mientras el
      -- envío está en curso.
      CREATE TABLE send_idempotency (
        api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
        key_hash TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status_code INTEGER,
        response_json TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (api_key_id, key_hash)
      );
      CREATE INDEX idx_send_idempotency_expires ON send_idempotency(expires_at);
    `,
  },
  {
    id: '006-formularios-web',
    sql: `
      -- Formularios de contacto para webs estáticas. La web publica una
      -- clave pública (mwf_…, no es un secreto) y el panel entrega cada
      -- mensaje en un buzón del propio cliente, con su remitente. Como las
      -- claves de API, cada formulario envía con una contraseña de aplicación
      -- propia del buzón (smtp_password_enc, cifrada). El secreto de
      -- Turnstile va cifrado: hay que recuperarlo para verificar cada envío.
      CREATE TABLE forms (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        public_key TEXT NOT NULL UNIQUE,
        recipient_mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        allowed_origins_json TEXT NOT NULL,
        subject TEXT NOT NULL,
        smtp_password_enc TEXT NOT NULL,
        turnstile_site_key TEXT,
        turnstile_secret_enc TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        submissions_count INTEGER NOT NULL DEFAULT 0,
        last_submission_at INTEGER,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_forms_client ON forms(client_id);

      -- Los mensajes de los formularios cuentan para el cupo diario del plan
      -- como los de la API; form_id dice de qué formulario salieron.
      ALTER TABLE messages ADD COLUMN form_id TEXT REFERENCES forms(id) ON DELETE SET NULL;
    `,
  },
  {
    id: '007-origen-de-los-envios',
    sql: `
      -- Los formularios tienen su propio cupo diario y ya no gastan el de la
      -- API: si lo gastaran, cualquiera que falsee el Origin dejaría al
      -- cliente sin /v1/send hasta el día siguiente. El origen de cada envío
      -- queda en su fila, porque form_id pasa a NULL al eliminar el
      -- formulario y esos mensajes no deben empezar a contar para la API.
      ALTER TABLE messages ADD COLUMN source TEXT NOT NULL DEFAULT 'api' CHECK (source IN ('api', 'form'));
      UPDATE messages SET source = 'form' WHERE form_id IS NOT NULL;
      CREATE INDEX idx_messages_form ON messages(form_id, created_at);
    `,
  },
  {
    id: '008-reservas-de-cloudflare',
    sql: `
      -- Dominios cuyo DNS de correo escribió el administrador con una cuenta
      -- de Cloudflare de la instancia (sus zonas). Esos registros (MX, TXT de
      -- verificación…) siguen en la zona aunque el dominio se borre, y bastan
      -- para «probar» la propiedad: sin esta reserva, otro cliente podría dar
      -- de alta el dominio y recibir y enviar su correo. Solo el cliente para
      -- el que se escribió (o el administrador) puede volver a darlo de alta.
      -- Sin claves foráneas a propósito: la reserva sobrevive al dominio y al
      -- cliente.
      CREATE TABLE cloudflare_reservas (
        domain TEXT PRIMARY KEY,
        client_id TEXT,
        account_id TEXT,
        zone_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- La 1.0 ya escribía en las zonas del operador (alta con «autoDns» o
      -- «Aplicar» en la ficha con una cuenta de la instancia) sin reservar
      -- nada: sin este relleno, al borrar uno de esos dominios tras actualizar,
      -- su MX y su TXT de verificación seguirían sirviendo a otro cliente. Se
      -- reservan para su cliente los que tienen el DNS aplicado con una
      -- cuenta de la instancia y también los que se quedaron sin cuenta (al
      -- desconectarla, cloudflare_account_id pasa a NULL): no se sabe si era
      -- la del operador, y reservarlo a su propio cliente solo obliga a que
      -- otro lo reciba de manos del administrador. Los dominios borrados antes
      -- de actualizar ya no están en la base y no se pueden reconstruir.
      INSERT OR IGNORE INTO cloudflare_reservas (domain, client_id, account_id, zone_id, created_at, updated_at)
        SELECT d.domain, d.client_id, d.cloudflare_account_id, d.cloudflare_zone_id, d.dns_applied_at, d.dns_applied_at
        FROM domains d
        LEFT JOIN cloudflare_accounts a ON a.id = d.cloudflare_account_id
        WHERE d.dns_applied_at IS NOT NULL
          AND d.cloudflare_zone_id IS NOT NULL
          AND (d.cloudflare_account_id IS NULL OR a.client_id IS NULL);
    `,
  },
  {
    id: '009-perfil-de-buzones',
    sql: `
      -- Foto del buzón: la pone el titular en el onboarding o en «Mi buzón»
      -- (o quien administra) y el webmail la muestra como avatar del
      -- remitente. Tabla aparte para que los listados de buzones no carguen
      -- las imágenes; solo leen updated_at para invalidar la caché.
      CREATE TABLE mailbox_photos (
        mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
        mime TEXT NOT NULL,
        data BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    id: '010-enlaces-recuperables',
    sql: `
      -- Token del enlace de configuración cifrado con la clave maestra, para
      -- que la administración pueda volver a enviarlo mientras siga activo.
      -- Se sigue buscando por token_hash; este campo se vacía al caducar o
      -- revocar el enlace. Los enlaces anteriores quedan sin él.
      ALTER TABLE setup_links ADD COLUMN token_enc TEXT;
    `,
  },
  {
    id: '011-invitaciones-de-clientes',
    sql: `
      -- Enlace de bienvenida de un cliente: la persona de contacto crea con él
      -- su acceso al panel y hace la puesta en marcha de su correo. Se busca
      -- por el hash del token; la copia cifrada permite a la administración
      -- volver a enviarlo mientras siga pendiente y se borra al usarlo,
      -- revocarlo o caducar.
      CREATE TABLE client_invites (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL UNIQUE,
        token_enc TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        opened_at INTEGER,
        accepted_at INTEGER,
        accepted_user_id TEXT,
        revoked_at INTEGER
      );
      CREATE INDEX idx_client_invites_client ON client_invites(client_id);
    `,
  },
  {
    id: '012-entrega-de-la-configuracion',
    sql: `
      -- Primer momento en que el titular demostró que tiene acceso al buzón
      -- (terminó el enlace de configuración, descargó el perfil de Apple,
      -- entró en «Mi buzón» o en el webmail) o en que se marcó a mano. La
      -- puesta en marcha del cliente lo usa para señalar qué buzones siguen
      -- sin configurar. Se vacía cuando el panel deja sin acceso a sus
      -- dispositivos (contraseña nueva o reinicio), no cuando la cambia el
      -- propio titular, que sigue teniéndolo.
      ALTER TABLE mailboxes ADD COLUMN configured_at INTEGER;

      -- Cuenta oculta configuration@<dominio> de cada dominio, desde la que se
      -- envían los correos de configuración. No es un buzón del cliente: no
      -- figura en mailboxes (ni en sus listados ni en el plan). La contraseña
      -- va cifrada porque hay que recuperarla para autenticarse en el SMTP
      -- del motor; nunca sale del servidor.
      CREATE TABLE remitentes_configuracion (
        domain_id TEXT PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
        password_enc TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      -- Correos de configuración enviados a los titulares: el último se
      -- enseña en el panel y la última hora cuenta para los límites (por
      -- buzón y por cliente). recipient es la dirección que eligió quien lo
      -- envió; nunca se guardan la URL, el token ni la contraseña.
      CREATE TABLE envios_configuracion (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        recipient TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
        error TEXT NOT NULL DEFAULT '',
        link_id TEXT,
        sent_by TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_envios_configuracion_mailbox ON envios_configuracion(mailbox_id, created_at);
      CREATE INDEX idx_envios_configuracion_client ON envios_configuracion(client_id, created_at);
    `,
  },
  {
    id: '013-webmail-automatico',
    sql: `
      -- Webmail de marca que alguien eliminó a mano. El alta automática
      -- (webmail.<dominio> de cada dominio con la propiedad comprobada) no
      -- vuelve a crear estos nombres; darlo de alta a mano lo saca de aquí.
      CREATE TABLE webmail_descartados (
        hostname TEXT PRIMARY KEY,
        client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL
      );

      -- Interruptor por cliente del webmail automático (activado por
      -- defecto). Desactivarlo retira los que se crearon solos.
      ALTER TABLE clients ADD COLUMN webmail_automatico INTEGER NOT NULL DEFAULT 1;

      -- 1 = lo dio de alta el webmail automático, no una persona: son los
      -- que se retiran al desactivar el interruptor del cliente.
      ALTER TABLE client_domains ADD COLUMN automatico INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: '014-credenciales-locales',
    sql: `
      -- Copia propia del hash $6$ de la contraseña principal de cada buzón.
      -- Stalwart 0.16 devuelve los secretos enmascarados: sin esta copia el
      -- panel no podría comprobar contraseñas («Mi buzón», enlaces, webmail)
      -- sin pedirle al motor que autentique, y cada fallo contaría para su
      -- bloqueo automático de IPs. Va cifrada con la clave maestra: un hash
      -- de una contraseña elegida por una persona se puede atacar sin
      -- conexión. source: 'panel' (la fijó el panel) o 'motor' (copiada de
      -- Stalwart 0.15).
      CREATE TABLE credenciales_buzon (
        mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
        password_hash_enc TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('panel', 'motor')),
        updated_at INTEGER NOT NULL
      );

      -- Contraseñas de aplicación: stored_secret pasa a ser la referencia
      -- opaca con la que el motor la retira (en 0.15, el $app$…$<hash> que
      -- guarda). verifier es el $6$ del secreto, que no se puede revertir:
      -- con él «Mi buzón» reconoce una contraseña de aplicación sin el motor
      -- (las anteriores no lo tienen: el hash va dentro de stored_secret).
      -- engine_api es la API del motor en que se creó (NULL = antes de esta
      -- versión, es decir, Stalwart 0.15) e invalidated_at, cuándo dejó de
      -- funcionar porque el motor cambió de versión. invalidation_notified_at
      -- marca las que ya se avisaron por correo al titular.
      ALTER TABLE app_passwords ADD COLUMN verifier TEXT;
      ALTER TABLE app_passwords ADD COLUMN engine_api TEXT;
      ALTER TABLE app_passwords ADD COLUMN invalidated_at INTEGER;
      ALTER TABLE app_passwords ADD COLUMN invalidation_notified_at INTEGER;

      -- Lo mismo para la credencial SMTP interna de cada clave de API y de
      -- cada formulario: en qué API del motor se creó y, si la migración no
      -- pudo renovarla, desde cuándo no funciona.
      ALTER TABLE api_keys ADD COLUMN smtp_engine_api TEXT;
      ALTER TABLE api_keys ADD COLUMN smtp_invalidated_at INTEGER;
      ALTER TABLE forms ADD COLUMN smtp_engine_api TEXT;
      ALTER TABLE forms ADD COLUMN smtp_invalidated_at INTEGER;
    `,
  },
  {
    id: '015-correo-web-por-cliente',
    sql: `
      -- Correo web de cada cliente en sus webmail propios: Roundcube (el de
      -- siempre) o Bulwark (beta, solo con Stalwart 0.16). Lo elige la
      -- administración; la dirección general del webmail sigue en Roundcube.
      ALTER TABLE clients ADD COLUMN webmail_motor TEXT NOT NULL DEFAULT 'roundcube'
        CHECK (webmail_motor IN ('roundcube', 'bulwark'));

      -- Marca del correo web nuevo de cada cliente (la que Bulwark muestra en
      -- sus webmail). Un campo vacío = lo que se deduce del cliente (su
      -- nombre) o nada.
      CREATE TABLE webmail_marca (
        client_id TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
        nombre TEXT NOT NULL DEFAULT '',
        nombre_corto TEXT NOT NULL DEFAULT '',
        empresa TEXT NOT NULL DEFAULT '',
        privacidad_url TEXT NOT NULL DEFAULT '',
        aviso_legal_url TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );

      -- Imágenes de esa marca: PNG, JPEG o WebP comprobados por su contenido
      -- (nunca SVG, que sería código en el origen del correo). El panel las
      -- sube a Bulwark con su API de administración, con un nombre que
      -- depende del contenido (sha256): ni el navegador ni Bulwark se quedan
      -- con una versión anterior. Aparte de webmail_marca para no leer los
      -- bytes al calcular qué hay que sincronizar.
      CREATE TABLE webmail_marca_imagenes (
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        hueco TEXT NOT NULL CHECK (hueco IN ('logoClaro', 'logoOscuro', 'favicon', 'icono')),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        data BLOB NOT NULL,
        sha256 TEXT NOT NULL,
        ancho INTEGER NOT NULL,
        alto INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (client_id, hueco)
      );
    `,
  },
  {
    // Esquema de la recepción en otro proveedor y de las copias de Cloudflare
    // (rama «cambio de dominio», que lo publicó como
    // `009-recepcion-externa-y-copias-dns` antes de la 1.4). Un servidor que
    // llegó a ejecutar esa rama ya lo tiene: por eso cada parte comprueba lo
    // que existe en vez de crearlo sin mirar.
    id: '016-recepcion-externa-y-copias-dns',
    aplicar: (base) => {
      // 1 = la última medición definitiva del MX público dice que el correo
      // del dominio llega a otro servidor (traslado en preparación, o solo el
      // envío en Mailway). Mientras sea así, el motor entrega por ese MX lo
      // que se envía desde aquí a sus direcciones en vez de en local: si no,
      // los mensajes de otros clientes, de la web o de la API rebotarían o se
      // quedarían en buzones nuevos que nadie lee todavía.
      anadirColumna(base, 'domains', 'recepcion_externa', 'INTEGER NOT NULL DEFAULT 0');

      // Copia de los registros que Mailway borró en Cloudflare al reemplazar
      // conflictos (el cambio de MX), para poder deshacer el cambio: tras el
      // corte, nadie recuerda qué MX tenía el proveedor anterior. Una fila por
      // dominio que acumula los reemplazos; cada entrada lleva su fecha y
      // caduca por separado.
      base.exec(`
        CREATE TABLE IF NOT EXISTS cloudflare_copias (
          domain_id TEXT PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
          account_id TEXT,
          zone_id TEXT NOT NULL,
          borrados_json TEXT NOT NULL,
          creados_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    // Cambio de dominio de un cliente (dominio.es → dominio2.es). La rama que
    // lo trajo lo publicó como `011-cambio-de-dominio`: igual que la anterior,
    // tolera un esquema que ya lo tenga.
    id: '017-cambio-de-dominio',
    aplicar: (base) => {
      // Un dominio solo puede estar en UN cambio abierto, como origen o como
      // destino (los dos índices; el cruce origen↔destino y el encadenado se
      // comprueban en código).
      base.exec(`
        CREATE TABLE IF NOT EXISTS domain_migrations (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
          from_domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL,
          to_domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL,
          from_domain TEXT NOT NULL,
          to_domain TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('preparando', 'listo', 'pasando', 'pasado', 'volviendo',
            'dando_de_baja', 'dado_de_baja', 'cancelada')),
          paso TEXT NOT NULL DEFAULT '',
          error TEXT,
          origen TEXT NOT NULL DEFAULT 'panel' CHECK (origen IN ('panel', 'skyway')),
          -- 'skyway:project:<id>'
          referencia_externa TEXT,
          -- 1 = el destino lo dio de alta este cambio (cancelar lo elimina).
          creo_destino INTEGER NOT NULL DEFAULT 0,
          -- Dominio propio (client_domains) que creó este cambio: el webmail nuevo.
          creo_webmail_id TEXT,
          -- permiteInstancia() de quien lo creó: Cloudflare en segundo plano.
          permitir_instancia INTEGER NOT NULL DEFAULT 0,
          -- A/AAAA/CNAME creados en Cloudflare (Skyway los reserva).
          nombres_cloudflare_json TEXT NOT NULL DEFAULT '[]',
          -- Pre-recepción hecha y directorio recargado.
          direcciones_at INTEGER,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          listo_at INTEGER,
          pasado_at INTEGER,
          terminado_at INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_dm_from_abierto ON domain_migrations(from_domain)
          WHERE estado NOT IN ('dado_de_baja', 'cancelada');
        CREATE UNIQUE INDEX IF NOT EXISTS idx_dm_to_abierto ON domain_migrations(to_domain)
          WHERE estado NOT IN ('dado_de_baja', 'cancelada');
        CREATE INDEX IF NOT EXISTS idx_dm_cliente ON domain_migrations(client_id);

        -- Buzones y alias que se mudan: los del origen al crear el cambio
        -- (desde ese momento el origen no admite altas). Volver devuelve
        -- exactamente estos, y la pre-recepción no tiene que perseguir altas
        -- nuevas.
        CREATE TABLE IF NOT EXISTS domain_migration_items (
          migration_id TEXT NOT NULL REFERENCES domain_migrations(id) ON DELETE CASCADE,
          tipo TEXT NOT NULL CHECK (tipo IN ('buzon', 'alias')),
          item_id TEXT NOT NULL,
          local_part TEXT NOT NULL,
          PRIMARY KEY (migration_id, tipo, item_id)
        );
        CREATE INDEX IF NOT EXISTS idx_dmi_item ON domain_migration_items(item_id);
      `);

      // Usuario del motor cuando NO coincide con la dirección (pendiente de
      // actualizar dispositivos): Stalwart solo autentica por el nombre del
      // principal (0.15) o por la dirección de la cuenta (0.16), así que el
      // móvil sigue entrando con el usuario viejo mientras el correo ya va a
      // la dirección nueva. Invariante: NULL o distinto de local_part@dominio.
      anadirColumna(base, 'mailboxes', 'usuario_motor', 'TEXT');
      // Cambio de usuario en curso (para terminarlo o deshacerlo tras una caída).
      anadirColumna(base, 'mailboxes', 'usuario_cambiando_a', 'TEXT');
      // Último usuario anterior: el complemento del webmail traslada su fila.
      anadirColumna(base, 'mailboxes', 'login_anterior', 'TEXT');
      // Dirección con la que nació el perfil de Apple: instalarlo de nuevo
      // sustituye al anterior en vez de duplicar la cuenta.
      anadirColumna(base, 'mailboxes', 'semilla_perfil', 'TEXT');
      base.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_mailboxes_usuario_motor ON mailboxes(usuario_motor)
          WHERE usuario_motor IS NOT NULL;
      `);
    },
  },
  {
    id: '018-restablecer-acceso-al-panel',
    sql: `
      -- Enlace para elegir una contraseña nueva del panel, que la
      -- administración envía a un usuario de un cliente que la ha olvidado.
      -- Solo se guarda el hash del token: el enlace viaja en el correo (y la
      -- administración lo ve una vez, para enviarlo ella si el correo falla).
      CREATE TABLE panel_password_resets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        recipient TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
        error TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX idx_panel_password_resets_user ON panel_password_resets(user_id, created_at);
    `,
  },
  {
    // Llaves de acceso (passkeys) de los usuarios del panel y de los titulares
    // en «Mi buzón», los desafíos de WebAuthn (un solo uso) y las sesiones del
    // webmail abiertas con llave (contraseña de aplicación temporal en el
    // motor). Ver modules/llaves.ts.
    id: '019-llaves-de-acceso',
    sql: `
      CREATE TABLE user_passkeys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT,
        aaguid TEXT,
        backed_up INTEGER NOT NULL DEFAULT 0,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        UNIQUE (rp_id, credential_id)
      );
      CREATE INDEX idx_user_passkeys_user ON user_passkeys(user_id);
      CREATE TABLE mailbox_passkeys (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT,
        aaguid TEXT,
        backed_up INTEGER NOT NULL DEFAULT 0,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        UNIQUE (rp_id, credential_id)
      );
      CREATE INDEX idx_mailbox_passkeys_mailbox ON mailbox_passkeys(mailbox_id);
      CREATE TABLE webauthn_challenges (
        id TEXT PRIMARY KEY,
        challenge TEXT NOT NULL,
        purpose TEXT NOT NULL,
        subject TEXT,
        rp_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE webmail_passkey_sessions (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        passkey_id TEXT,
        code_hash TEXT,
        code_expires_at INTEGER,
        login TEXT NOT NULL,
        engine_ref TEXT NOT NULL,
        engine_api TEXT,
        secret_enc TEXT,
        webmail_host TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        exchanged_at INTEGER,
        revoked_at INTEGER,
        engine_removed_at INTEGER
      );
      CREATE UNIQUE INDEX idx_webmail_passkey_sessions_code ON webmail_passkey_sessions(code_hash);
      CREATE INDEX idx_webmail_passkey_sessions_mailbox ON webmail_passkey_sessions(mailbox_id, created_at);
    `,
  },
  {
    // Colores de la marca del correo web nuevo de cada cliente: el del tema y
    // el de fondo de la aplicación instalada (Bulwark los admitía y el panel
    // no los ofrecía). Vacío = los de Bulwark.
    id: '020-colores-del-correo-web',
    sql: `
      ALTER TABLE webmail_marca ADD COLUMN color_tema TEXT NOT NULL DEFAULT '';
      ALTER TABLE webmail_marca ADD COLUMN color_fondo TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // `013-webmail-automatico` se publicó dos veces con el mismo id: la
    // primera (98920e5, en la rama del webmail automático) solo creaba
    // webmail_descartados, y la siguiente le añadió las dos columnas del
    // interruptor. Una base que ejecutó la primera tiene 013 en _migrations
    // pero no las columnas, y cada consulta que las nombra falla (la ficha
    // del cliente, el resumen de integraciones, el alta automática del
    // webmail). Se añaden solo si faltan: en el resto de bases no cambia
    // nada.
    id: '021-columnas-del-webmail-automatico',
    aplicar: (base) => {
      // Activado, como se comportaba aquella versión (no tenía interruptor).
      anadirColumna(base, 'clients', 'webmail_automatico', 'INTEGER NOT NULL DEFAULT 1');
      // Los webmail que aquella versión dio de alta sola no se distinguen de
      // los manuales: quedan como manuales (0), que desactivar el
      // interruptor no retira. Mejor conservar uno de más que borrar uno que
      // alguien creó a mano.
      anadirColumna(base, 'client_domains', 'automatico', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    id: '022-bienvenida-del-correo-web',
    sql: `
      -- Cuándo pasó el cliente de Roundcube al correo web nuevo (Bulwark).
      -- Los buzones que ya existían entonces ven una sola vez la bienvenida
      -- «Hemos cambiado tu bandeja de correo». NULL: nunca ha cambiado (un
      -- cliente que nace con Bulwark no tiene nada que «cambiar»).
      ALTER TABLE clients ADD COLUMN bulwark_desde INTEGER;

      -- Cuándo cerró el titular esa bienvenida (o la terminó): ya no se le
      -- vuelve a mostrar en ningún dispositivo.
      ALTER TABLE mailboxes ADD COLUMN bienvenida_correo_web_at INTEGER;

      -- Logotipo del servicio (la empresa que da el correo, no cada cliente):
      -- el de los avisos que reciben todos los titulares, como esa bienvenida.
      CREATE TABLE servicio_marca_imagenes (
        hueco TEXT PRIMARY KEY CHECK (hueco IN ('logoClaro', 'logoOscuro')),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        data BLOB NOT NULL,
        sha256 TEXT NOT NULL,
        ancho INTEGER NOT NULL,
        alto INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    // El correo web nuevo (Bulwark) pasa a ser el principal: los clientes
    // nuevos nacen con él. Guardar cualquier ajuste del correo web nuevo
    // escribía también «roundcube», el valor de entonces, sin que nadie lo
    // hubiera elegido; se cambia una sola vez y lo que la administración
    // elija después se respeta. Los clientes que ya existen no cambian: los
    // pasa la administración. El CASE evita leer un valor que no sea JSON.
    id: '023-correo-web-nuevo-principal',
    sql: `
      UPDATE settings
      SET value = json_set(value, '$.paraNuevos', 'bulwark'), updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
      WHERE key = 'correo_web_general'
        AND CASE WHEN json_valid(value) THEN json_extract(value, '$.paraNuevos') = 'roundcube' ELSE 0 END;
    `,
  },
  {
    // Último nombre que el panel puso en la identidad de envío JMAP del buzón
    // (Stalwart 0.16, modules/identidades.ts): como la preferencia
    // mailway_nombre de Roundcube, distingue el nombre que puso el panel del
    // que el titular escribió en el correo web. NULL: el panel aún no la ha
    // tocado.
    id: '024-nombre-de-la-identidad',
    aplicar: (base) => {
      anadirColumna(base, 'mailboxes', 'identidad_nombre', 'TEXT');
    },
  },
  {
    // Traspaso de Roundcube al correo web nuevo (modules/traspasoroundcube.ts):
    // una fila por buzón de un cliente que pasa a Bulwark, para copiar sus
    // contactos, grupos, identidades y firmas una sola vez y reintentarlo si
    // falla. `contactos_at` e `identidades_at` marcan cada parte ya copiada:
    // si fallan las identidades, los contactos no se vuelven a leer.
    id: '025-traspaso-de-roundcube',
    sql: `
      CREATE TABLE IF NOT EXISTS roundcube_traspasos (
        mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        estado TEXT NOT NULL DEFAULT 'pendiente'
          CHECK (estado IN ('pendiente', 'hecho', 'sin_datos', 'fallido')),
        intentos INTEGER NOT NULL DEFAULT 0,
        siguiente_intento INTEGER NOT NULL DEFAULT 0,
        ultimo_error TEXT,
        contactos INTEGER NOT NULL DEFAULT 0,
        grupos INTEGER NOT NULL DEFAULT 0,
        identidades INTEGER NOT NULL DEFAULT 0,
        contactos_at INTEGER,
        identidades_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_roundcube_traspasos_pendientes
        ON roundcube_traspasos(estado, siguiente_intento);
      CREATE INDEX IF NOT EXISTS idx_roundcube_traspasos_cliente
        ON roundcube_traspasos(client_id);
    `,
  },
  {
    // Lo que el titular crea o cambia en Roundcube después de la primera
    // copia (el diseño anterior detrás de Bulwark) se copia también
    // (modules/traspasoroundcube.ts, «Copia de lo cambiado después»):
    // - `anterior_at`: último acceso del buzón a Roundcube con su cliente ya
    //   en Bulwark (o vuelta del cliente desde Roundcube). Durante 30 días se
    //   mira, como mucho cada hora (`siguiente_intento`), qué ha cambiado.
    // - `roundcube_desde`: segundos UTC (reloj de la base de Roundcube) desde
    //   los que hay cambios por copiar. NULL: copia de una versión anterior.
    // - `seguimiento`: JSON con lo que hace falta para no resucitar ni pisar
    //   nada (ids de Roundcube ya vistos, estados JMAP del motor tras la
    //   última escritura, tarjetas que el titular ha cambiado e identidades
    //   del motor de cada una de Roundcube).
    // Las filas de los buzones que nunca tuvieron una (creados después de
    // pasar a Bulwark) nacen al acceder a Roundcube.
    id: '026-traspaso-de-lo-cambiado-despues',
    aplicar: (base) => {
      anadirColumna(base, 'roundcube_traspasos', 'anterior_at', 'INTEGER');
      anadirColumna(base, 'roundcube_traspasos', 'roundcube_desde', 'INTEGER');
      anadirColumna(base, 'roundcube_traspasos', 'seguimiento', 'TEXT');
      base.exec(`CREATE INDEX IF NOT EXISTS idx_roundcube_traspasos_anterior
        ON roundcube_traspasos(anterior_at)`);
    },
  },
  {
    // Añadir una llave de acceso desde Roundcube (modules/llaves.ts, «Alta de
    // una llave desde el webmail»): el webmail comprueba con el panel la
    // contraseña de la sesión y lleva al titular a «Mi buzón» con un código
    // de un solo uso. Solo se guarda su hash; caduca a los 10 minutos y vale
    // únicamente en `portal_host`, el «Mi buzón» desde el que ese webmail
    // (`webmail_host`) entra con llave.
    // `secret_hash`: hash de la contraseña temporal de cada sesión del
    // webmail abierta con llave. El secreto se borra al canjearlo; con el
    // hash se reconoce esa contraseña cuando el webmail la presenta donde
    // hace falta la principal (no es un fallo: el titular no la conoce).
    id: '027-alta-de-llaves-desde-el-correo',
    sql: `
      CREATE TABLE webmail_passkey_enrolments (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL UNIQUE,
        webmail_host TEXT NOT NULL,
        portal_host TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE INDEX idx_webmail_passkey_enrolments_mailbox ON webmail_passkey_enrolments(mailbox_id);
      CREATE INDEX idx_webmail_passkey_enrolments_expires ON webmail_passkey_enrolments(expires_at);
      ALTER TABLE webmail_passkey_sessions ADD COLUMN secret_hash TEXT;
    `,
  },
  {
    // Accesos de un solo uso al panel de un cliente (modules/sso.ts): Skyway
    // los pide para el «Abrir mi correo» del Área de clientes. Solo el hash
    // del token; la fila queda una hora para contar el tope por usuario.
    id: '028-accesos-de-un-solo-uso',
    sql: `
      CREATE TABLE sso_accesos (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE INDEX idx_sso_accesos_user ON sso_accesos(user_id, created_at);
    `,
  },
  {
    // El cupo diario de /v1/send cuenta destinatarios (to + cc + bcc), no
    // peticiones: cada envío anota cuántos llevaba. Los anteriores cuentan 1.
    id: '029-destinatarios-de-los-envios',
    sql: `
      ALTER TABLE messages ADD COLUMN recipients INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    // Límite de envío por buzón (modules/limiteenvio.ts): destinatarios a los
    // que el motor admite al día a cada buzón del plan cuando envía con su
    // contraseña o con una de aplicación. Los planes que ya existían reciben
    // 1000, salvo los que tienen la API sin límite diario: sus buzones pueden
    // estar enviando por API más que eso y el motor no distingue esos envíos
    // (la API se autentica como el buzón), así que conservan el máximo que
    // admite Stalwart hasta que la administración lo baje.
    id: '030-limite-de-envio-por-buzon',
    sql: `
      ALTER TABLE plans ADD COLUMN smtp_daily_limit INTEGER NOT NULL DEFAULT 1000;
      UPDATE plans SET smtp_daily_limit = 1000000 WHERE api_daily_limit = 0;
    `,
  },
  {
    // Cuenta Nubimio (modules/cuentanubimio.ts): Skyway identifica a la
    // persona y Mailway le abre el panel. Cada sesión anota por dónde se abrió
    // («local»: contraseña, llave de acceso, bienvenida; «nubimio»: un acceso
    // que pidió Skyway): la de la administración abierta así es delegada y no
    // puede lo reservado a la sesión local. Los accesos de la administración
    // van en su tabla: los de un cliente (028) exigen un cliente y estos no.
    id: '031-cuenta-nubimio',
    sql: `
      ALTER TABLE sessions ADD COLUMN origen TEXT NOT NULL DEFAULT 'local';
      CREATE TABLE cuenta_accesos (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE INDEX idx_cuenta_accesos_user ON cuenta_accesos(user_id, created_at);
    `,
  },
  {
    // Plazos de conservación (modules/plazos.ts): los envíos por la API son
    // datos de tráfico y se guardan 12 meses aunque se dé de baja el cliente
    // (Ley 25/2007). Antes se borraban con él (ON DELETE CASCADE): ahora el
    // cliente queda a NULL y la purga los borra al cumplir el plazo. SQLite no
    // cambia una clave foránea con ALTER: se rehace la tabla con lo mismo.
    id: '032-trafico-tras-la-baja',
    sql: `
      CREATE TABLE messages_nueva (
        id TEXT PRIMARY KEY,
        client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
        api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
        from_address TEXT NOT NULL,
        to_json TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
        error TEXT NOT NULL DEFAULT '',
        smtp_message_id TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        form_id TEXT REFERENCES forms(id) ON DELETE SET NULL,
        source TEXT NOT NULL DEFAULT 'api' CHECK (source IN ('api', 'form')),
        recipients INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO messages_nueva (id, client_id, api_key_id, from_address, to_json, subject, status, error, smtp_message_id, size_bytes, created_at, form_id, source, recipients)
        SELECT id, client_id, api_key_id, from_address, to_json, subject, status, error, smtp_message_id, size_bytes, created_at, form_id, source, recipients FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_nueva RENAME TO messages;
      CREATE INDEX idx_messages_client ON messages(client_id, created_at);
      CREATE INDEX idx_messages_key ON messages(api_key_id, created_at);
      CREATE INDEX idx_messages_form ON messages(form_id, created_at);
      CREATE INDEX idx_messages_created ON messages(created_at);
    `,
  },
  {
    // SQLite no indexa la columna que apunta a otra tabla, solo la clave a la
    // que apunta: sin estos índices, dar de baja un cliente o borrar un
    // dominio recorre enteras las tablas que lo nombran. La prueba
    // `indices-claves.test.ts` exige el índice a las que vengan.
    id: '033-indices-de-claves-ajenas',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_clients_plan_id ON clients(plan_id);
      CREATE INDEX IF NOT EXISTS idx_users_client_id ON users(client_id);
      CREATE INDEX IF NOT EXISTS idx_domains_cloudflare_account_id ON domains(cloudflare_account_id);
      CREATE INDEX IF NOT EXISTS idx_api_keys_sender_mailbox_id ON api_keys(sender_mailbox_id);
      CREATE INDEX IF NOT EXISTS idx_alerts_client_id ON alerts(client_id);
      CREATE INDEX IF NOT EXISTS idx_forms_recipient_mailbox_id ON forms(recipient_mailbox_id);
      CREATE INDEX IF NOT EXISTS idx_webmail_descartados_client_id ON webmail_descartados(client_id);
      CREATE INDEX IF NOT EXISTS idx_domain_migrations_to_domain_id ON domain_migrations(to_domain_id);
      CREATE INDEX IF NOT EXISTS idx_domain_migrations_from_domain_id ON domain_migrations(from_domain_id);
      CREATE INDEX IF NOT EXISTS idx_panel_password_resets_client_id ON panel_password_resets(client_id);
      CREATE INDEX IF NOT EXISTS idx_sso_accesos_client_id ON sso_accesos(client_id);
    `,
  },
  {
    // Buzones eliminados cuyos datos siguen en Roundcube o Bulwark
    // (modules/borradowebmail.ts). Se vacía al eliminarlos.
    id: '034-borrado-en-el-correo-web',
    sql: `
      CREATE TABLE webmail_borrados (
        nombre TEXT PRIMARY KEY,
        borrado_at INTEGER NOT NULL
      );
    `,
  },
  {
    // Traslado del correo de otro proveedor, pedido por el titular en «Mi
    // buzón» (modules/traslado.ts). servidor, usuario y clave_cifrada se
    // vacían al cerrarlo; el índice parcial deja uno abierto por buzón.
    id: '035-traslados-de-correo',
    sql: `
      CREATE TABLE traslados_correo (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
        estado TEXT NOT NULL CHECK (estado IN
          ('pendiente', 'en_curso', 'copiado', 'fallo', 'terminado', 'cancelado', 'caducado')),
        servidor TEXT,
        usuario TEXT,
        clave_cifrada TEXT,
        mensajes_origen INTEGER,
        mensajes_copiados INTEGER NOT NULL DEFAULT 0,
        mensajes_sin_copiar INTEGER NOT NULL DEFAULT 0,
        pasadas INTEGER NOT NULL DEFAULT 0,
        fallo TEXT,
        creado_at INTEGER NOT NULL,
        ultima_pasada_at INTEGER,
        cerrado_at INTEGER,
        CHECK (estado IN ('pendiente', 'en_curso', 'copiado', 'fallo')
               OR (servidor IS NULL AND usuario IS NULL AND clave_cifrada IS NULL AND cerrado_at IS NOT NULL))
      );
      CREATE UNIQUE INDEX idx_traslados_abierto ON traslados_correo(mailbox_id)
        WHERE estado IN ('pendiente', 'en_curso', 'copiado', 'fallo');
      CREATE INDEX idx_traslados_mailbox_id ON traslados_correo(mailbox_id, creado_at);
    `,
  },
  {
    // Turno del contenedor que copia (modules/trasladocopia.ts): quién tiene
    // el traslado, cuándo dio señal por última vez y cuántas veces seguidas se
    // ha quedado a medias.
    id: '036-turnos-de-traslado',
    sql: `
      ALTER TABLE traslados_correo ADD COLUMN turno TEXT;
      ALTER TABLE traslados_correo ADD COLUMN latido_at INTEGER;
      ALTER TABLE traslados_correo ADD COLUMN interrupciones INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // La cuenta Nubimio como único acceso también de la administración
    // (modules/cuentaobligatoria.ts). `cuenta_at` es la última vez que un
    // administrador accedió con ella: solo entonces se le retira el acceso
    // local, para que nadie se quede fuera sin haber comprobado que la cuenta
    // le abre el panel. Se rellena con los accesos ya anotados en la
    // Actividad, y a quien pasa a acceder así se le cierran las sesiones
    // locales. `emergencia` distingue los accesos que se emiten desde la
    // terminal del servidor (tools/acceso-emergencia.ts).
    id: '037-cuenta-obligatoria-administracion',
    sql: `
      ALTER TABLE users ADD COLUMN cuenta_at INTEGER;
      ALTER TABLE cuenta_accesos ADD COLUMN emergencia INTEGER NOT NULL DEFAULT 0;
      UPDATE users SET cuenta_at = (
        SELECT MAX(a.created_at) FROM audit_log a
        WHERE a.user_id = users.id AND a.action = 'auth.login' AND a.detail LIKE '%"via":"cuenta-nubimio"%'
      ) WHERE role = 'admin';
      DELETE FROM sessions WHERE origen = 'local'
        AND user_id IN (SELECT id FROM users WHERE role = 'admin' AND cuenta_at IS NOT NULL);
    `,
  },
  {
    // De quién es el TXT de verificación de un dominio (`tokenPropiedad`).
    // Con el cliente dentro del valor, el registro que uno deja publicado al
    // irse no sirve a otro. Los ya comprobados conservan el que publicaron
    // (NULL); a los pendientes les corresponde desde ahora el de su cliente.
    id: '038-propiedad-por-cliente',
    sql: `
      ALTER TABLE domains ADD COLUMN propiedad_ref TEXT;
      UPDATE domains SET propiedad_ref = client_id WHERE owner_verified_at IS NULL;
    `,
  },
  {
    // Buzones que tiene contratados cada cliente, si se cobran por unidades
    // (los pone Skyway con sus cuotas). NULL: manda el máximo de su plan.
    id: '039-buzones-contratados',
    sql: 'ALTER TABLE clients ADD COLUMN buzones_contratados INTEGER;',
  },
  {
    // Cuándo dejaron de recibir correo los buzones de un cliente suspendido
    // (modules/recepcioncerrada.ts); NULL, lo siguen recibiendo.
    id: '040-recepcion-cerrada',
    sql: `ALTER TABLE clients ADD COLUMN recepcion_cerrada_at INTEGER;`,
  },
  {
    // Buzón que recibe el correo de las direcciones que no existen en el
    // dominio (recogida). NULL: ese correo se devuelve al remitente.
    id: '041-recogida-de-dominio',
    sql: 'ALTER TABLE domains ADD COLUMN recogida_mailbox_id TEXT;',
  },
  {
    // Conserva una revisión pendiente mientras se aplica al motor el estado
    // de acceso del cliente. NULL cuando toda la operación se ha conciliado.
    id: '041-conciliacion-suspension',
    sql: `
      ALTER TABLE clients ADD COLUMN suspension_pending TEXT;
      CREATE INDEX idx_clients_suspension_pending ON clients(suspension_pending)
        WHERE suspension_pending IS NOT NULL;
    `,
  },
  {
    // Copia del texto de lo enviado por la API, solo en las cuentas propias del servicio.
    id: '042-texto-de-envios',
    sql: `
      ALTER TABLE clients ADD COLUMN guardar_envios INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE messages ADD COLUMN body TEXT;
    `,
  },
];

/**
 * Aplica sobre `base` las migraciones que le faltan, cada una en su
 * transacción. Con `hasta`, se detiene después de esa (las pruebas preparan
 * así una base como la de una versión anterior).
 */
export function ejecutarMigraciones(base: Database.Database, opciones: { hasta?: string } = {}): void {
  base.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    id TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  const applied = new Set(
    (base.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id),
  );
  for (const migration of migrations) {
    if (!applied.has(migration.id)) {
      const apply = base.transaction(() => {
        if (migration.sql) base.exec(migration.sql);
        migration.aplicar?.(base);
        base.prepare('INSERT INTO _migrations (id, applied_at) VALUES (?, ?)').run(
          migration.id,
          Date.now(),
        );
      });
      apply();
    }
    if (opciones.hasta === migration.id) return;
  }
}

ejecutarMigraciones(db);

export function now(): number {
  return Date.now();
}
