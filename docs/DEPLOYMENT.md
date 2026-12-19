# Deployment

[Deploy application](../.github/workflows/deploy.yml) builds on GitHub and replaces only the API container on the VM. Apply pending migrations yourself before deploying the API. A mismatch with the latest migration stops the release. PostgreSQL configuration changes require separate maintenance.

CI compiles `server.aot` with the exact Bun image pinned in [Compose](../docker-compose.yml). Before the first AOT release or a Bun upgrade, update the VM's Compose file in the relevant deploy directory. The VM rejects a different image before replacing the API. Rollbacks across Bun versions also need the matching Compose file.

Update the VM's root-only `.env` before redeploying with **Run workflow → backend**. Changing GitHub secrets alone won't update the running API.

**Deploy application → Run workflow → check** tests the selected branch without replacing the API. The [reusable workflow](../.github/workflows/deploy-vm.yml) filename, branch and environment are part of the Tailscale identity. Keep the root-owned [SSH entry point](../scripts/urbanist-release.sh) at `/usr/local/sbin/urbanist-release` in sync manually. CI cannot replace it.

The `deploy-production` and `deploy-preview` GitHub environments have separate `URBANIST_DEPLOY_KEY` secrets and `TS_CLIENT_ID` variables. Only `deploy-infra` can change Caddy or Alloy, and it requires owner approval. If the VM changes, update the pinned `URBANIST_VM_HOST_KEY`, `URBANIST_VM_IP` and the Tailscale grant for `tag:urbanist-ci`.

## Stacks

|                  | Production                   | Preview                            |
| ---------------- | ---------------------------- | ---------------------------------- |
| Branch trigger   | `production`                 | `preview`                          |
| Deploy dir       | `/opt/construction-map-prod` | `/opt/construction-map-preview`    |
| Compose project  | `construction-map-prod`      | `construction-map-preview`         |
| DB name          | `construction_map`           | `construction_map_preview`         |
| Backend port     | 3000                         | 3001                               |
| Postgres port    | 5432                         | 5433                               |
| Hostname         | `api.urbanistmap.org`        | `preview-api.urbanistmap.org`      |
| R2 bucket        | `construction-map-uploads`   | `construction-map-preview-uploads` |
| CF Pages project | `construction-map`           | `construction-map-preview`         |

Preview has its own database and bucket, but publishing there edits live OpenStreetMap. Check `osmSandbox` in `/api/check-session` before testing writes.

## Logging

Before the first Alloy release, install the updated SSH entry point on the VM. The old version rejects the `alloy` command. The new one ignores `.env.logging`.

In the GitHub `deploy-infra` environment, set `GCLOUD_HOSTED_LOGS_URL`, `GCLOUD_HOSTED_LOGS_ID`, `GCLOUD_HOSTED_METRICS_URL` and `GCLOUD_HOSTED_METRICS_ID` as variables. Use the Prometheus remote write URL ending in `/api/prom/push` and its own instance ID. Store `GCLOUD_RW_API_KEY` as a secret with both log and metric write permissions.

After changing any value, run [Deploy logging](../.github/workflows/deploy-logging.yml) on `production`. Docker restarts keep the container's existing configuration.

Import [Urbanist VM](../grafana-vm.yml) and [OSM daily updates](../grafana-osm.yml) separately in Grafana. The logging workflow does not publish dashboards. If the OSM data moves to another filesystem, change the disk space collector filter, which currently measures the filesystem backing the Alloy volume.

The host journal shares its retention limits across services. Docker's per-container rotation settings do not bound API log retention.

The [Caddy workflow](../.github/workflows/deploy-caddy.yml) manages both APIs from `production`.
If `/api/health` changes, update both the [VM readiness check](../scripts/urbanist-release.sh) and Grafana’s `Urbanist production API` synthetic check.

## Local dev against a deployed database

A `DATABASE_URL` pointing at one of those DBs also needs that same row's R2 bucket, since approved
overlays keep their image only there (local disk holds the pending uploads). With
`NODE_ENV=development` and the four `R2_*` variables set, `/uploads/*` falls back to the bucket after
a local miss. A DB paired with the other stack's bucket serves 404s for every approved overlay.

Nothing writes to R2 outside `NODE_ENV=production`: approval queues no migration and cleanup deletes
locally. An object-read-only R2 API token therefore covers local dev.
