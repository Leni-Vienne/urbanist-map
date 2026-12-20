# Deployment

[Deploy application](../.github/workflows/deploy.yml) runs migrations while the previous API is still serving requests. Keep schema changes compatible with it. Cloudflare Pages waits for the replacement API's database-backed health check. Frontend-only pushes skip the VM.

**Run workflow → rollback** takes the full SHA of an earlier successful backend release on the selected branch. Check schema compatibility first. It replaces the API and, on production, the OSM importer. It leaves the database and Pages unchanged.

After editing the environment's root-only `.env`, run **backend**. A failed migration or health check leaves `pending.env` and blocks the daily import. Fix the release and rerun it or select a compatible rollback. Do not clear the marker by hand.

Only `production` can install [Compose](../docker-compose.yml), the systemd units and the [SSH entry point](../scripts/urbanist-release.sh). Changes require `deploy-infra` approval before the production release. Keep infrastructure compatible with both stacks. Preview uses the last approved version. **Run workflow → infrastructure** reinstalls it without deploying an application.

**Run workflow → check** tests restricted SSH access. The [reusable workflow](../.github/workflows/deploy-vm.yml) filename, branch and environment are part of the Tailscale identity. Each deploy environment has its own `URBANIST_DEPLOY_KEY` and `TS_CLIENT_ID`. If the VM changes, update the pinned `URBANIST_VM_HOST_KEY`, `URBANIST_VM_IP` and the Tailscale grant for `tag:urbanist-ci`.

## Stacks

|                  | Production                 | Preview                            |
| ---------------- | -------------------------- | ---------------------------------- |
| Branch trigger   | `production`               | `preview`                          |
| Deploy dir       | `/opt/urbanist/production` | `/opt/urbanist/preview`            |
| Compose project  | `construction-map-prod`    | `construction-map-preview`         |
| DB name          | `construction_map`         | `construction_map_preview`         |
| Backend port     | 3000                       | 3001                               |
| Postgres port    | 5432                       | 5433                               |
| Hostname         | `api.urbanistmap.org`      | `preview-api.urbanistmap.org`      |
| R2 bucket        | `construction-map-uploads` | `construction-map-preview-uploads` |
| CF Pages project | `construction-map`         | `construction-map-preview`         |

Preview has its own database and bucket, but publishing there edits live OpenStreetMap. Check `osmSandbox` in `/api/check-session` before testing writes.

Use the stack directory as `--project-directory` with `-f /opt/urbanist/compose.yml --env-file .env --env-file release.env`. Back up the targets of the `uploads` symlinks. The existing `<project>-postgres-data` volumes are external.

Run the production import through `systemctl start osm-update.service` so it shares the release lock. Keep `/opt/urbanist/osm/data` (including both state files) together and writable by UID 1000. The container has no access to the checkout or Docker socket.

## Logging

In the GitHub `deploy-infra` environment, set `GCLOUD_HOSTED_LOGS_URL`, `GCLOUD_HOSTED_LOGS_ID`, `GCLOUD_HOSTED_METRICS_URL` and `GCLOUD_HOSTED_METRICS_ID` as variables. Use the Prometheus remote write URL ending in `/api/prom/push` and its own instance ID. Store `GCLOUD_RW_API_KEY` as a secret with both log and metric write permissions.

After changing any value, run [Deploy logging](../.github/workflows/deploy-logging.yml) on `production`. Docker restarts keep the container's existing configuration.

Import [Urbanist VM](../grafana-vm.yml) and [OSM daily updates](../grafana-osm.yml) separately in Grafana. The logging workflow does not publish dashboards. If the OSM data moves to another filesystem, change the disk space collector filter, which currently measures the filesystem backing the Alloy volume.

The host journal shares its retention limits across services. Docker's per-container rotation settings do not bound API log retention.

The [Caddy workflow](../.github/workflows/deploy-caddy.yml) manages both APIs from `production`.
If `/api/health` changes, update the [Compose health check](../docker-compose.yml) and Grafana’s `Urbanist production API` synthetic check.

## Local dev against a deployed database

A `DATABASE_URL` pointing at one of those DBs also needs that same row's R2 bucket, since approved
overlays keep their image only there (local disk holds the pending uploads). With
`NODE_ENV=development` and the four `R2_*` variables set, `/uploads/*` falls back to the bucket after
a local miss. A DB paired with the other stack's bucket serves 404s for every approved overlay.

Nothing writes to R2 outside `NODE_ENV=production`: approval queues no migration and cleanup deletes
locally. An object-read-only R2 API token therefore covers local dev.
