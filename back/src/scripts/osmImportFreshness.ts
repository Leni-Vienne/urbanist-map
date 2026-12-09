import { sql } from "drizzle-orm";
import { jsonObjectSql } from "../db/jsonObject";

export function incomingOsmRevisionIsCurrent() {
  const currentProperties = jsonObjectSql(sql`projects.external_properties`);
  const incomingProperties = jsonObjectSql(sql`EXCLUDED.external_properties`);
  const currentVersion = sql`(${currentProperties} -> 'osm_way_version')`;
  const incomingVersion = sql`(${incomingProperties} -> 'osm_way_version')`;
  return sql`CASE
    WHEN jsonb_typeof(${currentVersion}) = 'number' AND jsonb_typeof(${incomingVersion}) = 'number'
      THEN ${incomingVersion} >= ${currentVersion}
    WHEN jsonb_typeof(${currentVersion}) = 'number'
      THEN EXCLUDED.external_last_modified > projects.external_last_modified
    ELSE projects.external_revision IS NOT NULL
      OR (projects.external_id LIKE 'way/%' AND
        (${currentProperties} ->> 'transport_type') IN ('building', 'park')) IS NOT TRUE
      OR projects.external_last_modified IS NULL
      OR EXCLUDED.external_last_modified >= projects.external_last_modified
  END`;
}

export function osmSnapshotCanPrune(sourceTimestamp: Date | null) {
  // A versioned way can include a live edit, so its absence only counts in a dated snapshot.
  const snapshot = sourceTimestamp?.toISOString() ?? null;
  return sql`(
    ${snapshot}::timestamptz IS NULL
    OR p.external_last_modified IS NULL
    OR p.external_last_modified <= ${snapshot}::timestamptz
  ) AND (
    NOT ${hasWayVersion()}
    OR COALESCE(${snapshot}::timestamptz > p.external_last_modified, FALSE)
  )`;
}

export function hasPublishedWayWatermark() {
  return sql`(p.external_revision IS NULL AND ${hasWayVersion()})`;
}

function hasWayVersion() {
  const properties = jsonObjectSql(sql`p.external_properties`);
  return sql`COALESCE(jsonb_typeof((${properties}) -> 'osm_way_version') = 'number', FALSE)`;
}
