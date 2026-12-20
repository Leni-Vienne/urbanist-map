#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
cd /
log() { echo "[$(date -Iseconds)] $*"; }
fail() { log "$*" >&2; exit 1; }

# Login shell for the three forced-command SSH accounts. sudoers fixes each role.
if (( EUID != 0 )); then
  [[ $* == '-c release' && -z ${SSH_ORIGINAL_COMMAND:-} && ${SSH_CONNECTION:-} == *' 54722' ]] || fail "No shell access"
  account=$(id -un)
  exec sudo -n /usr/local/sbin/urbanist-release "${account#um-}"
fi

root=/opt/urbanist
compose() {
  docker compose -p "$project" --project-directory "$dir" -f "$root/compose.yml" \
    --env-file "$dir/.env" --env-file "$release" "$@"
}
stack() {
  dir="$root/$1"
  release="$dir/release.env"
  case "$1" in
    production) project=construction-map-prod ;;
    preview) project=construction-map-preview ;;
    *) fail "Unknown stack" ;;
  esac
}
lock() {
  log "Waiting for $1 lock"
  flock -w 7500 "$2" || fail "Timed out waiting for $1"
}

# The timer is local only. Keep the restart under the same lock as the import.
if [[ $1 == osm ]]; then
  stack production
  exec 9>/run/urbanist-release-production.lock
  lock production 9
  [[ ! -e $dir/pending.env ]] || fail "Production release incomplete, import suspended"
  log "Starting production OSM import"
  compose run --rm --no-deps --pull never -T --name urbanist-osm osm-importer
  log "Restarting production API to clear tile caches"
  compose restart --no-deps backend
  exit 0
fi

read -rt 30 target
if [[ $target == check ]]; then
  log "Authenticated for $1"
  exit 0
fi

tmp=$(mktemp -d /opt/.urbanist-release.XXXXXXXX)
trap 'rm -f -- "$tmp"/*; rmdir "$tmp"' EXIT

# Infrastructure arrives only through the owner-reviewed environment. Extract
# regular contents to fixed destinations, never archive paths or symlinks.
receive() {
  tar -xOf "$tmp/infra.tar" -- "$1" > "$tmp/${1##*/}"
  test -s "$tmp/${1##*/}"
}
if [[ $1 == infra ]]; then
  timeout 60 head -c 2097152 > "$tmp/infra.tar"
  exec 9>/run/urbanist-release-infra.lock
  lock infra 9
  case "$target" in
    infrastructure)
      receive scripts/urbanist-release.sh
      receive docker-compose.yml
      receive scripts/systemd/osm-update.service
      receive scripts/systemd/osm-update.timer
      log "Validating infrastructure"
      bash -n "$tmp/urbanist-release.sh"
      systemd-analyze verify "$tmp/osm-update.service" "$tmp/osm-update.timer"
      exec 7>/run/urbanist-release-production.lock 8>/run/urbanist-release-preview.lock
      lock production 7
      lock preview 8
      for env in production preview; do
        stack "$env"
        docker compose -p "$project" --project-directory "$dir" -f "$tmp/docker-compose.yml" \
          --env-file "$dir/.env" --env-file "$release" --profile '*' config --quiet
      done
      log "Installing shared Compose file and OSM units"
      mv "$tmp/docker-compose.yml" "$root/compose.yml"
      install -m 644 -t /etc/systemd/system "$tmp/osm-update.service" "$tmp/osm-update.timer"
      systemctl daemon-reload
      install -m 755 "$tmp/urbanist-release.sh" /usr/local/sbin/urbanist-release.new
      mv /usr/local/sbin/urbanist-release.new /usr/local/sbin/urbanist-release
      systemctl enable --now osm-update.timer
      ;;
    caddy)
      receive Caddyfile.host
      log "Validating Caddy configuration"
      caddy validate --config "$tmp/Caddyfile.host" --adapter caddyfile
      install -m 644 "$tmp/Caddyfile.host" /etc/caddy/Caddyfile
      systemctl reload caddy
      ;;
    alloy)
      receive docker-compose.logging.yml
      receive alloy-config.alloy
      receive alloy.env
      log "Checking logging configuration"
      dir=/opt/urbanist-logging
      docker compose --env-file "$tmp/alloy.env" -f "$tmp/docker-compose.logging.yml" config --quiet
      mkdir -p "$dir"
      install -m 600 -t "$dir" "$tmp/docker-compose.logging.yml" "$tmp/alloy-config.alloy"
      docker compose --env-file "$tmp/alloy.env" -f "$dir/docker-compose.logging.yml" up -d --force-recreate
      curl -fsS --retry 10 --retry-all-errors --retry-delay 1 --max-time 3 http://127.0.0.1:12347/-/ready
      ;;
    *) fail "Unknown infrastructure target" ;;
  esac
  log "$target ready"
  exit 0
fi

stack "$1"
[[ $target == deploy || $target == rollback ]] || fail "Operation denied for $1"
image() {
  local digest
  read -rt 30 digest
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || fail "Invalid $1 digest"
  echo "$1=ghcr.io/leni-vienne/urbanist-map@$digest"
}
release="$tmp/images.env"
image API_IMAGE > "$release"
services=(backend migrate)
if [[ $1 == production ]]; then
  image OSM_IMAGE >> "$release"
  services+=(osm-importer)
fi
read -rt 30 actor
[[ -n $actor ]] || fail "Missing GitHub actor"
export DOCKER_CONFIG="$tmp"
timeout 60 docker login ghcr.io -u "$actor" --password-stdin
exec 9>"/run/urbanist-release-$1.lock"
lock "$1" 9

log "Pulling $1 release images"
compose pull --quiet --policy always "${services[@]}"

# Save immutable references together. A failed migration or health check must
# leave the timer paused until a compatible pair has been selected.
mv "$release" "$dir/pending.env"
release="$dir/pending.env"
if [[ $target == deploy ]]; then
  log "Migrating $project"
  compose run --rm --no-deps --pull never -T --name "$project-migrate" migrate
fi
log "Starting $project backend and waiting for database-backed health"
compose up -d --no-deps --pull never --wait --wait-timeout 120 backend
mv "$release" "$dir/release.env"
log "$project ready"
