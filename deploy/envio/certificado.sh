#!/usr/bin/env bash
# Certificado de Let's Encrypt del servidor de envío y su sitio en el 443.
# Lo llama «envio activar». Con --solo-web, solo reescribe el sitio.
# ENVIO_ACME_SERVIDOR: otra autoridad, para las pruebas.
set -euo pipefail
NOMBRE="$1"

if [ "${2:-}" != --solo-web ]; then
  # Sin correo de contacto: es una máquina de un tercero y no hace falta dejarlo aquí.
  certbot certonly --non-interactive --agree-tos --register-unsafely-without-email \
    --webroot -w /var/www/envio -d "$NOMBRE" --keep-until-expiring \
    --deploy-hook 'systemctl reload nginx' \
    ${ENVIO_ACME_SERVIDOR:+--server "$ENVIO_ACME_SERVIDOR"}
fi

cat >/etc/nginx/sites-enabled/envio-https <<CONF
server {
  listen 443 ssl default_server;
  server_name $NOMBRE;
  ssl_certificate /etc/letsencrypt/live/$NOMBRE/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$NOMBRE/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  client_max_body_size 15m;
  location = /v1/send {
    limit_req zone=envio burst=20 nodelay;
    proxy_pass http://127.0.0.1:8025;
    proxy_read_timeout 90s;
  }
  location = /salud { proxy_pass http://127.0.0.1:8025; }
  location / { return 404; }
}
CONF
nginx -t -q
if systemctl is-active -q nginx; then systemctl reload nginx; fi
