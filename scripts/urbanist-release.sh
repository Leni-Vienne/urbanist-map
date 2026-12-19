#!/bin/bash
# Installed by the VM owner. The SSH key fixes the role, stdin only supplies the release.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
cd /
log() { echo "[$(date -Iseconds)] $*"; }
fail() { log "$*" >&2; exit 1; }

# The deployment users have this file as their login shell. Only the OpenSSH
# forced command may enter the root-owned dispatcher, including over Tailscale.
if (( EUID != 0 )); then
  [[ $* == '-c release' && -z ${SSH_ORIGINAL_COMMAND:-} && ${SSH_CONNECTION:-} == *' 54722' ]] || fail "No shell access"
  account=$(id -un)
  exec sudo -n /usr/bin/timeout 120 /usr/local/sbin/urbanist-release "${account#um-}"
fi

# Each file has a byte count and SHA-256. Never unpack client paths as root.
receive() {
  local size hash
  read -r -n 96 size hash
  [[ $size =~ ^[1-9][0-9]{0,7}$ && $hash =~ ^[0-9a-f]{64}$ ]] || fail "Invalid file header"
  (( size <= 16777216 )) || fail "Release file too large"
  head -c "$size" > "$1"
  [[ $(stat -c %s "$1") == "$size" && $(sha256sum "$1" | cut -d' ' -f1) == "$hash" ]] || fail "Incomplete release"
}

case "$1" in
  production) project=construction-map-prod; db=construction_map; port=3000 ;;
  preview) project=construction-map-preview; db=construction_map_preview; port=3001 ;;
  infra) ;;
  *) fail "Unknown role" ;;
esac
read -r -n 24 target
if [[ $target == check ]]; then
  log "Authenticated for $1"
  exit 0
fi
exec 9>"/run/urbanist-release-$1.lock"
flock -w 30 9
tmp=$(mktemp -d /opt/.urbanist-release.XXXXXXXX)
trap 'rm -f -- "$tmp/server.aot.gz" "$tmp/server.aot" "$tmp/Caddyfile" "$tmp/docker-compose.logging.yml" "$tmp/alloy-config.alloy" "$tmp/alloy.env"; rmdir "$tmp"' EXIT

case "$1/$target" in
  production/api-aot|preview/api-aot)
    read -r -n 160 image
    [[ $image =~ ^oven/bun:[a-zA-Z0-9._-]+@sha256:[0-9a-f]{64}$ ]] || fail "Invalid Bun image"
    read -r -n 80 expected
    [[ $expected =~ ^[0-9a-f]{64}$ ]] || fail "Invalid migration checksum"
    receive "$tmp/server.aot.gz"
    dir="/opt/$project"
    compose=(docker compose --env-file "$dir/.env" -f "$dir/docker-compose.yml")
    "${compose[@]}" config --images backend | grep -Fx -- "$image" >/dev/null || fail "Bun image mismatch, update $dir/docker-compose.yml"
    log "Unpacking API"
    max_bytes=$((32 * 1024 * 1024))
    gzip -dc "$tmp/server.aot.gz" | head -c "$((max_bytes + 1))" > "$tmp/server.aot" || fail "Invalid or oversized API archive"
    [[ -s $tmp/server.aot && $(stat -c %s "$tmp/server.aot") -le $max_bytes ]] || fail "Invalid API size"
    log "Checking $db schema"
    actual=$(docker exec "$project-db" psql -XAt -w -U postgres -d "$db" -v ON_ERROR_STOP=1 \
      -c 'SELECT hash FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1')
    [[ $actual == "$expected" ]] || fail "Database migration does not match this release"
    "${compose[@]}" pull --policy missing backend
    log "Replacing $project-backend"
    chmod 644 "$tmp/server.aot"
    mv -fT "$tmp/server.aot" "$dir/server.aot"
    "${compose[@]}" up -d --no-deps --force-recreate backend
    log "Checking API readiness"
    curl -fsS --retry 10 --retry-all-errors --retry-delay 1 --max-time 4 \
      "http://127.0.0.1:$port/api/health" | grep -q '"status":"ok"'
    ;;
  infra/caddy)
    receive "$tmp/Caddyfile"
    log "Validating Caddy configuration"
    caddy validate --config "$tmp/Caddyfile" --adapter caddyfile
    install -m 644 "$tmp/Caddyfile" /etc/caddy/Caddyfile
    systemctl reload caddy
    ;;
  infra/alloy)
    receive "$tmp/docker-compose.logging.yml"
    receive "$tmp/alloy-config.alloy"
    receive "$tmp/alloy.env"
    log "Checking logging configuration"
    dir=/opt/urbanist-logging
    compose=(docker compose --env-file "$tmp/alloy.env")
    "${compose[@]}" -f "$tmp/docker-compose.logging.yml" config --quiet
    mkdir -p "$dir"
    install -m 600 -t "$dir" "$tmp/docker-compose.logging.yml" "$tmp/alloy-config.alloy"
    "${compose[@]}" -f "$dir/docker-compose.logging.yml" up -d --force-recreate
    curl -fsS --retry 10 --retry-all-errors --retry-delay 1 --max-time 3 http://127.0.0.1:12347/-/ready
    ;;
  *) fail "Operation denied for $1" ;;
esac
log "$target ready"
