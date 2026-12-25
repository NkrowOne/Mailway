#!/usr/bin/env bash
# Runner dedicado, sin servicios de producción. Sólo informe SARIF.
set -euo pipefail
umask 077
dir="${1:?Indica directorio temporal nuevo}"
mkdir -p "$dir"
dir="$(cd "$dir" && pwd)"
error(){ echo "Revisión incompleta: comprobar herramienta y cobertura." >&2; exit 1; }
[ ! -e "$dir/imagenes.sarif" ] || error
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/src" "$work/home" "$work/docker"
git archive HEAD | tar -xf - -C "$work/src" || error
node scripts/seguridad/informes.mjs lista-imagenes >"$work/imagenes.tsv" 2>"$work/error.log" || error
[ -s "$work/imagenes.tsv" ] || error
version=0.77.0
sha=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
[ "$(uname -m)" = x86_64 ] || error
curl -q -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 -o "$work/trivy.tgz" "https://github.com/aquasecurity/trivy/releases/download/v$version/trivy_${version}_Linux-64bit.tar.gz" 2>"$work/download.log" || error
printf '%s  %s\n' "$sha" "$work/trivy.tgz" | sha256sum -c - >/dev/null || error
tar -xzf "$work/trivy.tgz" -C "$work" trivy || error
d(){ env -i PATH="$PATH" HOME="$work/home" DOCKER_CONFIG="$work/docker" docker "$@"; }
t(){ (cd "$work" && env -i PATH="$PATH" HOME="$work/home" "$work/trivy" --cache-dir "$work/cache" "$@"); }
cat >"$work/ficticio.env" <<'ENV'
MAILWAY_INSTALACION='skyway'
MAIL_HOSTNAME='mail.ejemplo.test'
WEBMAIL_HOSTNAME='webmail.ejemplo.test'
PANEL_HOSTNAME='panel.ejemplo.test'
STALWART_ADMIN_PASSWORD='solo-para-validar'
ROUNDCUBE_DES_KEY='0123456789abcdef01234567'
TRAEFIK_ACME_VOLUME='skyway_traefik-letsencrypt'
ENV
cut -f3 "$work/imagenes.tsv" >"$work/refs"
echo mailway-panel:local >>"$work/refs"
: >"$work/resueltas"
for motorfile in "$work/src"/deploy/motor/*/compose.yml; do
  [ -f "$motorfile" ] || error
  motor="$(basename "$(dirname "$motorfile")")"
  for compose in docker-compose.mail.yml docker-compose.standalone.yml; do
    env -i PATH="$PATH" HOME="$work/home" DOCKER_CONFIG="$work/docker" MAILWAY_MOTOR="$motor" docker compose --env-file "$work/ficticio.env" -f "$work/src/deploy/$compose" --profile '*' config --images >>"$work/resueltas" 2>"$work/compose.log" || error
  done
done
sort -u "$work/refs" -o "$work/refs"; sort -u "$work/resueltas" -o "$work/resueltas"
[ -s "$work/resueltas" ] || error
comm -23 "$work/resueltas" "$work/refs" >"$work/faltan"
[ ! -s "$work/faltan" ] || error
t image --download-db-only --disable-telemetry --skip-version-check --quiet --no-progress >"$work/db.log" 2>&1 || error
tag="mailway-panel:security-${GITHUB_RUN_ID:-$$}"
d build --pull --platform linux/amd64 -t "$tag" "$work/src" >"$work/build.log" 2>&1 || error
: >"$work/informes.tsv"
numero=0
analizar(){
  local componente="$1" ubicacion="$2" imagen="$3" fichero digest
  numero=$((numero+1))
  fichero="$work/imagen-$numero.json"
  digest="$(d image inspect --format '{{.Id}}' "$imagen" 2>"$work/inspect.log")" || error
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || error
  t image --image-src docker --scanners vuln --offline-scan --skip-db-update --skip-java-db-update --skip-version-check --disable-telemetry --format json --list-all-pkgs --output "$fichero" --quiet --no-progress --ignore-unfixed=false --exit-code 0 --exit-on-eol 3 --timeout 10m "$digest" >"$work/trivy.log" 2>&1 || error
  [ -s "$fichero" ] || error
  printf '%s\t%s\t%s\n' "$componente" "$ubicacion" "$fichero" >>"$work/informes.tsv"
}
analizar panel Dockerfile "$tag"
while IFS=$'\t' read -r c l image; do
  [ -n "$image" ] || error
  d pull --platform linux/amd64 "$image" >"$work/pull.log" 2>&1 || error
  analizar "$c" "$l" "$image"
done <"$work/imagenes.tsv"
node scripts/seguridad/informes.mjs imagenes "$work/imagenes.tsv" "$work/informes.tsv" "$dir/imagenes.sarif"
