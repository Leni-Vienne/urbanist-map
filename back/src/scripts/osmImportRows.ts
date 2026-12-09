import { sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { projectGeometryValues } from "../db/geometry";
import type { osmProjectFields } from "./osmDerive";

export type OsmProjectImportRow = ReturnType<typeof osmProjectFields> & {
  slug: string | null;
  importSourceId: string;
  externalId: string;
  externalLastModified: Date | null;
  externalRevision: string;
  lastImportedAt: Date;
  geometry: GeoJSON.GeometryCollection;
};

export function selectOsmProjectImportRows(rows: OsmProjectImportRow[]) {
  const shape = projectGeometryValues(sql`parsed.geom`);
  // Bind the serialized batch as text so Bun's prepared-query codec doesn't encode it again.
  return new QueryBuilder().select({
    name: sql`r.name`.as("name"),
    slug: sql`r.slug`.as("slug"),
    timelineStatus: sql`r."timelineStatus"`.as("timeline_status"),
    externalProperties: sql`r."externalProperties"`.as("external_properties"),
    tags: sql`r.tags`.as("tags"),
    importSourceId: sql`r."importSourceId"`.as("import_source_id"),
    externalId: sql`r."externalId"`.as("external_id"),
    externalLastModified: sql`r."externalLastModified"`.as("external_last_modified"),
    externalRevision: sql`r."externalRevision"`.as("external_revision"),
    lastImportedAt: sql`r."lastImportedAt"`.as("last_imported_at"),
    geometry: shape.geometry.as("geometry"),
    centerCoordinate: shape.centerCoordinate.as("center_coordinate"),
    geometrySizeM: shape.geometrySizeM.as("geometry_size_m"),
  }).from(sql`
      jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS r(
        name text, slug text, "timelineStatus" text, "externalProperties" jsonb, tags text[],
        "importSourceId" uuid, "externalId" text, "externalLastModified" timestamp,
        "externalRevision" text, "lastImportedAt" timestamp, geometry jsonb
      )
      CROSS JOIN LATERAL (
        SELECT ST_SetSRID(ST_GeomFromGeoJSON(r.geometry), 4326) AS geom
        OFFSET 0
      ) parsed
    `);
}
