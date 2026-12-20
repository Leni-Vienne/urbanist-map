/**
 * Import worldwide proposed/construction features GeoJSON into the projects table.
 * Projects are linked to the "osm_world" import source.
 * Existing projects are updated via upsert on (importSourceId, externalId).
 * Projects absent from the current sync are pruned unless inputs are empty, known incomplete,
 * or --no-prune is set. This is a worldwide sync, not a regional/partial import.
 *
 * Covers railways, roads, aerialways, waterways, cycling and pedestrian paths,
 * buildings under construction, and parks/green spaces.
 */

import { refreshPlaceDirectory } from "../db/placeDirectory";
import { drizzle } from "drizzle-orm/bun-sql";
import { SQL } from "bun";
import { projects, importSources } from "../db/schema";
import { geometrySizeMSql } from "../db/geometrySize";
import { sql, eq, and, isNotNull } from "drizzle-orm";

// synchronous_commit=off lets commits return without waiting for the WAL fsync, which is the main
// cost of the thousands of small batch commits. Set as a startup parameter so every connection
// inherits it.
// The import is idempotent and replayable, so losing the last few commits to a crash is fine: re-run.
// max: 1 pins the whole run to a single backend connection. The script is fully sequential, so it
// loses no parallelism, and the prune's TEMP TABLE of seen ids is session-scoped: it must live on the
// same connection as the statements that read it.
if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
const importDatabaseUrl = new URL(process.env.DATABASE_URL);
const startupOptions = importDatabaseUrl.searchParams.get("options");
importDatabaseUrl.searchParams.set(
  "options",
  [startupOptions, "-c synchronous_commit=off"].filter(Boolean).join(" "),
);
const sqlClient = new SQL(importDatabaseUrl.toString(), {
  max: 1,
});
const db = drizzle({ client: sqlClient });
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { centroid, osmProjectFields } from "./osmDerive";
import { buildProjectSlug } from "../utils/projectSlug";
import { refreshAllIndexable } from "../db/indexable";
import { computeOsmFeatureRevision, shouldSkipOsmFeature } from "./osmRevision";
import { selectOsmProjectImportRows, type OsmProjectImportRow } from "./osmImportRows";
import {
  hasPublishedWayWatermark,
  incomingOsmRevisionIsCurrent,
  osmSnapshotCanPrune,
} from "./osmImportFreshness";
import { logOsmEvent } from "./osmLog";
import { readGeoJsonFeatures } from "./osmGeoJson";
import { liveOsmSourceSlug, osmProjectSource } from "../lib/osmServer";

// Manual imports use the repository's worldwide extract from any working directory.
// The updater supplies its prefix so extraction and import always use the same files.
const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: {
    "input-prefix": {
      type: "string",
      default: path.resolve(import.meta.dir, "../../../scripts/osm-extract/planet-latest_proposed"),
    },
    full: { type: "boolean", default: false },
    "no-prune": { type: "boolean", default: false },
    "source-timestamp": { type: "string" },
  },
});
const sourceTimestamp = options["source-timestamp"]
  ? new Date(options["source-timestamp"].replaceAll("\\", ""))
  : null;
if (sourceTimestamp && !Number.isFinite(sourceTimestamp.getTime()))
  throw new Error("Invalid OSM source timestamp");
const GEOJSON_PATHS = [
  `${options["input-prefix"]}_linear.geojson`,
  `${options["input-prefix"]}_areal.geojson`,
];

// Batch rows to limit both commits and the size of each JSON recordset.
const UPSERT_BATCH_SIZE = 1000;

// Progress interval for the streamed FeatureCollection, whose length is not
// known upfront. Kept independent of the batch size so logs stay readable.
const FILE_PROGRESS_EVERY = 50_000;

// Set --full (or OSM_FULL_REIMPORT=1) to bypass the unchanged-row skip and re-derive every feature.
// Use it after changing importer-only derivation logic (date parsing, source-url rules, etc.) when the
// source feature and therefore its revision did not change.
const FULL_REIMPORT = options.full || process.env.OSM_FULL_REIMPORT === "1";

// Import source configuration
const IMPORT_SOURCE_SLUG = liveOsmSourceSlug;
const IMPORT_SOURCE_CONFIG = osmProjectSource(false);

const log = logOsmEvent.bind(null, "import_osm");
const TRANSIENT_PG_CODES = new Set(["57P03", "08006", "08001", "08004"]);

function postgresError(err: unknown): SQL.PostgresError | undefined {
  if (err instanceof SQL.PostgresError) return err;
  if (err instanceof Error && err.cause instanceof SQL.PostgresError) return err.cause;
  return undefined;
}

function isTransient(err: unknown): boolean {
  return TRANSIENT_PG_CODES.has(postgresError(err)?.errno ?? "");
}

function isSlugCollision(err: unknown): boolean {
  const error = postgresError(err);
  return (
    error?.errno === "23505" &&
    error.table === "projects" &&
    error.constraint === "projects_slug_unique"
  );
}

async function waitForDb(): Promise<void> {
  const start = Date.now();
  const maxWaitMs = 120_000;
  let delay = 2_000;
  while (Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, delay));
    try {
      await db.execute(sql`SELECT 1`);
      log("db_restored");
      return;
    } catch {
      log("db_retry", { delay_seconds: delay / 1000 }, "warning");
      delay = Math.min(delay * 2, 30_000);
    }
  }
  throw new Error("Database did not become available within the timeout period.");
}

// Flush a batch of rows to the database via a single multi-row upsert.
// Falls back to individual inserts if the batch fails (e.g. bad geometry on one row).
// Retries the whole batch if a transient connection error is detected.
async function flushBatch(batch: OsmProjectImportRow[]): Promise<{ ok: number; skipped: number }> {
  if (batch.length === 0) return { ok: 0, skipped: 0 };
  const conflictSet = {
    name: sql`EXCLUDED.name`,
    slug: sql`COALESCE(projects.slug, EXCLUDED.slug)`,
    inProjectIndex: sql`TRUE`,
    timelineStatus: sql`EXCLUDED.timeline_status`,
    externalProperties: sql`EXCLUDED.external_properties`,
    externalLastModified: sql`EXCLUDED.external_last_modified`,
    externalRevision: sql`EXCLUDED.external_revision`,
    lastImportedAt: sql`EXCLUDED.last_imported_at`,
    tags: sql`EXCLUDED.tags`,
    geometry: sql`EXCLUDED.geometry`,
    // Keep an unchanged anchor on incremental imports. Full imports recalculate it with size.
    centerCoordinate: FULL_REIMPORT
      ? sql`EXCLUDED.center_coordinate`
      : sql`CASE WHEN projects.geometry IS DISTINCT FROM EXCLUDED.geometry OR projects.geometry_size_m IS NULL
        THEN EXCLUDED.center_coordinate ELSE projects.center_coordinate END`,
    geometrySizeM: FULL_REIMPORT
      ? sql`EXCLUDED.geometry_size_m`
      : sql`CASE WHEN projects.geometry IS DISTINCT FROM EXCLUDED.geometry THEN EXCLUDED.geometry_size_m
        ELSE COALESCE(projects.geometry_size_m, EXCLUDED.geometry_size_m) END`,
    // Override Drizzle's $onUpdate auto-bump so updated_at only moves when a meaningful field
    // actually changed. Without this, every daily run would touch updated_at on every row.
    // external_revision and last_imported_at are importer bookkeeping and intentionally excluded.
    updatedAt: sql`CASE WHEN (
      projects.name,
      projects.timeline_status, projects.external_properties,
      projects.external_last_modified, projects.tags,
      projects.geometry, projects.in_project_index
    ) IS DISTINCT FROM (
      EXCLUDED.name,
      EXCLUDED.timeline_status, EXCLUDED.external_properties,
      EXCLUDED.external_last_modified, EXCLUDED.tags,
      EXCLUDED.geometry, TRUE
    ) THEN NOW() ELSE projects.updated_at END`,
  };
  const conflict = {
    target: [projects.importSourceId, projects.externalId],
    setWhere: incomingOsmRevisionIsCurrent(),
    set: conflictSet,
  };
  function writeRows(rows: OsmProjectImportRow[]) {
    return db
      .insert(projects)
      .select(selectOsmProjectImportRows(rows))
      .onConflictDoUpdate(conflict);
  }

  try {
    await writeRows(batch);
    return { ok: batch.length, skipped: 0 };
  } catch (batchErr) {
    if (isTransient(batchErr)) {
      log("batch_retry", { rows: batch.length, error: batchErr }, "warning");
      await waitForDb();
      return flushBatch(batch);
    }
    // Batch failed, fall back to individual inserts so one bad row doesn't discard the rest
    let ok = 0;
    let skipped = 0;
    for (const row of batch) {
      try {
        await writeRows([row]);
        ok++;
      } catch (rowErr) {
        if (isTransient(rowErr)) {
          log("row_retry", { external_id: row.externalId, error: rowErr }, "warning");
          await waitForDb();
          try {
            await writeRows([row]);
            ok++;
          } catch (retryErr) {
            const collision = isSlugCollision(retryErr);
            log(
              collision ? "slug_collision_skipped" : "row_failed",
              {
                external_id: row.externalId,
                slug: row.slug,
                error: collision ? undefined : retryErr,
                retried: true,
              },
              collision ? "info" : "error",
            );
            skipped++;
          }
        } else {
          const collision = isSlugCollision(rowErr);
          log(
            collision ? "slug_collision_skipped" : "row_failed",
            { external_id: row.externalId, slug: row.slug, error: collision ? undefined : rowErr },
            collision ? "info" : "error",
          );
          skipped++;
        }
      }
    }
    return { ok, skipped };
  }
}

async function main() {
  const started = performance.now();
  // Both files form one worldwide sync. Skipping a missing file would let pruning
  // delete its projects after successfully importing the other file.
  for (const geojsonPath of GEOJSON_PATHS) {
    fs.accessSync(geojsonPath, fs.constants.R_OK);
  }

  log("import_started", {
    batch_size: UPSERT_BATCH_SIZE,
    full_reimport: FULL_REIMPORT,
    input_prefix: options["input-prefix"],
  });
  const findImportSource = () =>
    db.select().from(importSources).where(eq(importSources.slug, IMPORT_SOURCE_SLUG)).limit(1);
  let [importSource] = await findImportSource();

  if (!importSource) {
    log("source_creating", { source: IMPORT_SOURCE_SLUG });
    await db
      .insert(importSources)
      .values(IMPORT_SOURCE_CONFIG)
      .onConflictDoNothing({ target: importSources.slug });
    [importSource] = await findImportSource();
  }

  if (!importSource) {
    throw new Error(`Failed to create or retrieve import source: ${IMPORT_SOURCE_SLUG}`);
  }

  log("source_resolved", { source: IMPORT_SOURCE_SLUG, source_id: importSource.id });

  const existingRevisionByExternalId = new Map<string, string>();
  try {
    const existing = await db
      .select({
        externalId: projects.externalId,
        externalRevision: projects.externalRevision,
      })
      .from(projects)
      // Legacy rows without a slug still need the upsert even when the OSM revision matches.
      .where(and(eq(projects.importSourceId, importSource.id), isNotNull(projects.slug)));
    for (const row of existing) {
      if (row.externalRevision)
        existingRevisionByExternalId.set(row.externalId, row.externalRevision);
    }
  } catch (err) {
    log("preload_failed", { error: err, fallback: "upsert_all" }, "warning");
  }
  log("projects_preloaded", {
    revisions: existingRevisionByExternalId.size,
  });

  // Record sync start time for pruning stale data later
  const syncStartTime = new Date();
  await db
    .update(importSources)
    .set({ lastSyncStartedAt: syncStartTime })
    .where(eq(importSources.id, importSource.id));

  let globalInserted = 0;
  let globalSkipped = 0;
  let globalUnchanged = 0;
  // Presence is independent of successful derivation/upsert: a failed row must retain its old data.
  const encounteredExternalIds = new Set<string>();
  const duplicateExternalIds = new Set<string>();
  const extractionStatePath = `${options["input-prefix"]}.extraction-state`;
  // Standalone/manual extracts may have no updater sidecar. If one exists, only the updater's
  // explicit completion permits pruning; an empty or unknown status keeps pruning disabled.
  let pruneAllowed =
    !options["no-prune"] &&
    (!fs.existsSync(extractionStatePath) ||
      fs.readFileSync(extractionStatePath, "utf8").trim() === "complete");
  if (!pruneAllowed) {
    log("prune_disabled", { reason: "incomplete_extraction_or_no_prune" }, "warning");
  }

  for (const geojsonPath of GEOJSON_PATHS) {
    const fileStarted = performance.now();
    const file = path.basename(geojsonPath);
    log("file_started", { file });

    const allStatuses = new Map<string, number>();
    let noName = 0;
    let noTags = 0;
    let processed = 0;
    let inserted = 0;
    let skipped = 0;
    let unchanged = 0;
    let nextReport = FILE_PROGRESS_EVERY;
    const pendingRows: OsmProjectImportRow[] = [];

    // One feature at a time: the collections hold 600k+ features and parsing
    // them whole costs several GB for a handful of changed rows.
    for await (const feature of readGeoJsonFeatures(geojsonPath)) {
      processed++;
      if (processed >= nextReport) {
        log("file_progress", { file, processed });
        nextReport += FILE_PROGRESS_EVERY;
      }
      const featureProps = feature.properties ?? {};
      const externalId = String(feature.id ?? "").trim();
      const revision = computeOsmFeatureRevision(feature);
      const encounteredInRun = encounteredExternalIds.has(externalId);
      if (externalId) {
        if (encounteredInRun) duplicateExternalIds.add(externalId);
        encounteredExternalIds.add(externalId);
      } else {
        pruneAllowed = false;
        log(
          "row_skipped",
          { file, feature_index: processed, reason: "missing_external_id" },
          "warning",
        );
        skipped++;
        continue;
      }

      // Count every input feature, including revision matches. Reuse these
      // derivations below instead of computing them again for changed rows.
      const props = featureProps;
      const fields = osmProjectFields(props);
      const status = String(props["project_status"] ?? "missing");
      allStatuses.set(status, (allStatuses.get(status) ?? 0) + 1);
      if (!fields.name) noName++;
      if (!fields.tags) noTags++;

      if (
        shouldSkipOsmFeature(existingRevisionByExternalId.get(externalId), revision, FULL_REIMPORT)
      ) {
        unchanged++;
        continue;
      }

      // OSM edit timestamp is retained for display, filtering, and feed ordering.
      let osmLastModified: Date | null = null;
      if (featureProps["osm_last_modified"]) {
        const parsed = new Date(String(featureProps["osm_last_modified"]));
        if (!isNaN(parsed.getTime())) osmLastModified = parsed;
      }

      try {
        const geom = feature.geometry;
        if (!geom || !centroid(geom)) {
          log(
            "row_skipped",
            { file, external_id: externalId, reason: "missing_geometry" },
            "warning",
          );
          skipped++;
          continue;
        }
        const geometry: GeoJSON.GeometryCollection = {
          type: "GeometryCollection",
          geometries: [geom],
        };

        pendingRows.push({
          ...fields,
          slug: buildProjectSlug({ name: fields.name, externalId, id: null }),
          importSourceId: importSource.id,
          externalId,
          externalLastModified: osmLastModified,
          externalRevision: revision,
          lastImportedAt: syncStartTime,
          geometry,
        });
      } catch (rowErr) {
        log(
          "row_build_failed",
          { file, feature_index: processed, external_id: externalId, error: rowErr },
          "error",
        );
        skipped++;
      }

      if (pendingRows.length >= UPSERT_BATCH_SIZE) {
        const { ok, skipped: batchSkipped } = await flushBatch(pendingRows);
        inserted += ok;
        skipped += batchSkipped;
        pendingRows.length = 0;
      }
    }

    if (processed === 0) {
      pruneAllowed = false;
      log("prune_disabled", { reason: "empty_input", file }, "warning");
    }

    // Flush remaining rows
    if (pendingRows.length > 0) {
      const { ok, skipped: batchSkipped } = await flushBatch(pendingRows);
      inserted += ok;
      skipped += batchSkipped;
      pendingRows.length = 0;
    }

    globalInserted += inserted;
    globalSkipped += skipped;
    globalUnchanged += unchanged;
    log("file_completed", {
      file,
      features: processed,
      upserted: inserted,
      unchanged,
      skipped,
      duration_seconds: (performance.now() - fileStarted) / 1000,
      project_status: Object.fromEntries(allStatuses),
      missing_name: noName,
      missing_tags: noTags,
    });
  }

  if (duplicateExternalIds.size > 0) {
    log(
      "duplicate_ids",
      {
        duplicates: duplicateExternalIds.size,
        sample_ids: [...duplicateExternalIds].slice(0, 10),
      },
      "warning",
    );
  }

  // Recover geometry metadata left unfinished by imports from before it was written on upsert.
  log("geometry_started");
  const changedRows = await db.execute<{ id: string }>(sql`
    SELECT id FROM projects
    WHERE import_source_id = ${importSource.id}
      AND geometry_size_m IS NULL
    ORDER BY id
  `);
  log("geometry_rows", { rows: changedRows.length });

  const DERIVATION_BATCH_SIZE = 2000;
  const reportEvery = Math.max(DERIVATION_BATCH_SIZE, Math.ceil(changedRows.length / 16));
  let nextReport = reportEvery;
  for (let offset = 0; offset < changedRows.length; offset += DERIVATION_BATCH_SIZE) {
    if (offset >= nextReport) {
      log("geometry_progress", { processed: offset, rows: changedRows.length });
      nextReport += reportEvery;
    }
    const idList = sql.join(
      changedRows.slice(offset, offset + DERIVATION_BATCH_SIZE).map(({ id }) => sql`${id}::uuid`),
      sql`, `,
    );
    await db.execute(sql`
      UPDATE projects pr
      SET geometry_size_m = derived.size, center_coordinate = derived.anchor
      FROM (
        SELECT id, ST_PointOnSurface(geometry) AS anchor,
          ${sql.raw(geometrySizeMSql("geometry", "env.e"))} AS size
        FROM projects, LATERAL (SELECT ST_Envelope(geometry) AS e) env
        WHERE id IN (${idList})
      ) derived
      WHERE pr.id = derived.id AND pr.geometry_size_m IS NULL
    `);
  }
  log("geometry_completed", { rows: changedRows.length });

  log("prune_started");

  // Presence is tracked by a temp table of this run's seen external_ids rather than a per-row
  // last_imported_at bump, so unchanged rows are never rewritten. Built on the single pinned connection
  // (sqlClient max: 1) so the prune statements below can read it. If it can't be built in full, or it
  // came back empty, or either input is incomplete, pruning is skipped: a partial set would remove rows
  // that are actually present.
  let pruneSafe = false;
  if (pruneAllowed && encounteredExternalIds.size > 0) {
    try {
      const seenExternalIds = [...encounteredExternalIds];
      await db.execute(sql`CREATE TEMP TABLE seen_external_ids (external_id text PRIMARY KEY)`);
      // One statement instead of hundreds: the ids only exist to make the prune
      // anti-join cheap. The text cast is required: bun binds a JS string cast
      // straight to jsonb as a jsonb string, not as the array it contains.
      await db.execute(sql`
        INSERT INTO seen_external_ids (external_id)
        SELECT DISTINCT value FROM jsonb_array_elements_text((${JSON.stringify(seenExternalIds)}::text)::jsonb)
      `);
      pruneSafe = true;
      log("seen_ids_loaded", { features: seenExternalIds.length, prune_enabled: pruneSafe });
    } catch (err) {
      log("prune_skipped", { reason: "seen_ids_failed", error: err }, "warning");
    }
  } else {
    log("prune_skipped", { reason: "incomplete_inputs_or_no_prune" }, "warning");
  }

  if (pruneSafe) {
    const { removed, archived, retained } = await db.transaction(async (tx) => {
      await tx.execute(sql`
        CREATE TEMP TABLE pruned_project_ids ON COMMIT DROP AS
        SELECT p.id FROM projects p
        WHERE p.import_source_id = ${importSource.id}
          AND ${osmSnapshotCanPrune(sourceTimestamp)}
          AND (p.in_project_index OR (
            NOT ${hasPublishedWayWatermark()}
            AND NOT EXISTS (
              SELECT 1 FROM overlays o WHERE o.project_id = p.id AND o.status = 'approved'
            )
          ))
          AND NOT EXISTS (SELECT 1 FROM seen_external_ids s WHERE s.external_id = p.external_id)
        ORDER BY p.id
        FOR UPDATE OF p
      `);
      const [retained] = await tx.execute<{ count: number }>(sql`
        WITH retained AS (
          UPDATE projects p SET in_project_index = false, indexable = false, external_revision = NULL
          FROM pruned_project_ids stale
          WHERE p.id = stale.id AND EXISTS (
            SELECT 1 FROM overlays o WHERE o.project_id = p.id AND o.status = 'approved'
          )
          RETURNING p.id
        ), kept AS (
          DELETE FROM pruned_project_ids stale USING retained WHERE stale.id = retained.id
          RETURNING 1
        )
        SELECT count(*)::int FROM kept
      `);
      const [counts] = await tx.execute<{ count: number }>(sql`
        WITH images AS (
          DELETE FROM overlays o
          USING projects p, pruned_project_ids stale
          WHERE p.id = stale.id AND o.project_id = p.id
          RETURNING o.id, o.filename, o.author_id,
            to_jsonb(o) - ARRAY['id', 'filename', 'author_id', 'project_id'] AS image,
            jsonb_build_object('id', p.id, 'name', p.name, 'slug', p.slug,
              'external_id', p.external_id, 'import_source_id', p.import_source_id,
              'external_properties', p.external_properties) AS original_project
        ), archived AS (
          INSERT INTO archived_project_images (id, filename, author_id, image, original_project)
          SELECT id, filename, author_id, image, original_project FROM images
          RETURNING 1
        )
        SELECT count(*)::int FROM archived
      `);
      await tx.execute(sql`
        INSERT INTO deleted_projects (slug, lat, lng, status)
        SELECT p.slug, ST_Y(p.center_coordinate), ST_X(p.center_coordinate), 'completed'
        FROM projects p JOIN pruned_project_ids stale ON stale.id = p.id
        WHERE p.slug IS NOT NULL
        ON CONFLICT (slug) DO UPDATE
          SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, status = EXCLUDED.status, deleted_at = NOW()
      `);
      const deleted = await tx.execute<{ count: number }>(sql`
        WITH deleted AS (
          DELETE FROM projects p USING pruned_project_ids stale WHERE p.id = stale.id RETURNING 1
        ) SELECT count(*)::int FROM deleted
      `);
      return { removed: deleted[0]!.count, archived: counts!.count, retained: retained!.count };
    });
    log("cleanup_completed", {
      projects: removed,
      archived_images: archived,
      retained_projects: retained,
    });

    // Drop tombstones whose slug is live again: a reappearing OSM feature regenerates the same
    // deterministic slug, so the live row now wins and the stale tombstone would only mislead.
    try {
      await db.execute(
        sql`DELETE FROM deleted_projects WHERE slug IN (SELECT slug FROM projects WHERE in_project_index)`,
      );
    } catch (err) {
      log("cleanup_failed", { action: "resurrected_tombstones", error: err }, "warning");
    }
  }

  // Recompute the SEO indexable flag across all rows now that inserts and prunes are done.
  log("indexable_started");
  await refreshAllIndexable(db);
  log("indexable_completed");

  // Update lastSyncAt to mark successful completion
  await db
    .update(importSources)
    .set({ lastSyncAt: new Date() })
    .where(eq(importSources.id, importSource.id));

  // Refresh planner statistics after the large upsert/delete cycle.
  // The spatial columns (center_coordinate, geometry) use GIST indexes whose
  // selectivity estimates assume uniform geographic distribution, so they will
  // still under-count clustered regions, but scalar column stats (tags,
  // geometry_size_m, timeline_status) benefit meaningfully from a fresh ANALYZE.
  log("analyze_started");
  try {
    await db.execute(sql`ANALYZE projects`);
    log("analyze_completed");
  } catch (err) {
    log("analyze_failed", { error: err }, "warning");
  }

  if (pruneSafe) {
    log("place_directory_started");
    await refreshPlaceDirectory(db);
    log("place_directory_completed");
  }
  await sqlClient.end();
  log("import_completed", {
    source: IMPORT_SOURCE_SLUG,
    upserted: globalInserted,
    unchanged: globalUnchanged,
    skipped: globalSkipped,
    duration_seconds: (performance.now() - started) / 1000,
  });
  process.exit(0);
}

main().catch((err) => {
  log("import_failed", { error: err }, "error");
  process.exit(1);
});
