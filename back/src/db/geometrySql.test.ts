import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL as SqlClient } from "bun";
import { sql, type SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { overlayCornersJsonSql, overlayGeometryValues } from "./geometry";
import { selectOsmProjectImportRows } from "../scripts/osmImportRows";
import { captureProjectMapState } from "./projectMapState";

// Explicit opt-in. Fixtures are SELECT expressions; no application tables are read or written.
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("geometry and map bounds in PostGIS", () => {
  let client: SqlClient | null = null;
  let database: ReturnType<typeof drizzle> | null = null;

  beforeAll(() => {
    if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
    const url = new URL(databaseUrl);
    url.searchParams.set(
      "options",
      "-c default_transaction_read_only=on -c statement_timeout=10000",
    );
    client = new SqlClient(url.toString(), { max: 1 });
    database = drizzle({ client });
  });

  afterAll(async () => {
    await client?.close();
  });

  test("keeps approved image layers without emitting a retired project's shape or dot", async () => {
    if (!client) throw new Error("Database not initialized");
    const tileSql = await Bun.file(new URL("../routes/tiles.sql", import.meta.url)).text();
    const sources = tileSql.replace(
      "WITH tile_grid AS",
      `WITH projects AS (
      SELECT id, id AS name, visible AS in_project_index, NULL::jsonb AS external_properties,
        ARRAY['park'] AS tags, 'under_construction' AS timeline_status,
        NOW() AS updated_at, NULL::timestamptz AS external_last_modified, 50.0 AS geometry_size_m,
        ST_MakeEnvelope(lng, -0.0105, lng + 0.0005, -0.0100, 4326) AS geometry,
        ST_SetSRID(ST_MakePoint(lng, -0.0102), 4326) AS center_coordinate
      FROM (VALUES ('indexed-park', true, 0.005), ('retired-park', false, 0.015)) p(id, visible, lng)
    ), overlays AS (
      SELECT filename AS id, kind, filename, status, 'retired-park' AS project_id,
        NOW() AS updated_at, NULL::text AS caption,
        ST_MakeEnvelope(0.015, -0.0105, 0.0155, -0.0100, 4326) AS corners
      FROM (VALUES ('render', 'render.webp', 'approved'), ('map', 'map.webp', 'approved'),
        ('map', 'pending.webp', 'pending')) o(kind, filename, status)
    ), tile_grid AS`,
    );
    const tiles = sources.slice(0, sources.lastIndexOf("\nSELECT ("));
    const query =
      tiles +
      `
      SELECT (SELECT tile FROM shapes) AS shapes, (SELECT tile FROM points) AS points,
        (SELECT tile FROM footprints) AS footprints, (SELECT tile FROM retired_renders) AS renders
    `;
    const decoder = new TextDecoder();
    for (const [minimumSize, projectLayer] of [
      [null, "shapes"],
      [1000, "points"],
    ] as const) {
      const [row] = await client.unsafe<Record<string, Uint8Array>[]>(query, [
        14,
        8192,
        8192,
        minimumSize,
      ]);
      if (!row) throw new Error("Tile query returned no layers");
      expect(decoder.decode(row[projectLayer])).toContain("indexed-park");
      expect(decoder.decode(row.shapes)).not.toContain("retired-park");
      expect(decoder.decode(row.points)).not.toContain("retired-park");
      expect(decoder.decode(row.footprints)).toContain("map.webp");
      expect(decoder.decode(row.footprints)).not.toContain("pending.webp");
      expect(decoder.decode(row.renders)).toContain("render.webp");
    }
  });

  test("round-trips four ordered corners and their updated center", async () => {
    if (!database) throw new Error("Database not initialized");
    const corners = [
      { lat: 40, lng: 2 },
      { lat: 40, lng: 4 },
      { lat: 42, lng: 4 },
      { lat: 42, lng: 2 },
    ];
    const values = overlayGeometryValues(corners);
    const rows = await database
      .select({
        corners: overlayCornersJsonSql(sql`footprint.corners`),
        lat: sql<number>`ST_Y(footprint.centroid)`,
        lng: sql<number>`ST_X(footprint.centroid)`,
      })
      .from(sql`(SELECT ${values.corners} AS corners, ${values.centroid} AS centroid) footprint`);
    expect(rows[0]).toEqual({ corners, lat: 41, lng: 3 });
  });

  test("prepares the shape, anchor and size of an imported geometry collection", async () => {
    if (!database) throw new Error("Database not initialized");
    const date = new Date("2026-01-02T03:04:05Z");
    const properties = { railway: "construction", construction: "tram" };
    const incoming = selectOsmProjectImportRows([
      {
        name: null,
        slug: null,
        timelineStatus: "under_construction",
        externalProperties: properties,
        tags: ["tram"],
        importSourceId: "11111111-1111-4111-8111-111111111111",
        externalId: "way/123",
        externalLastModified: date,
        externalRevision: "fixture",
        lastImportedAt: date,
        geometry: {
          type: "GeometryCollection",
          geometries: [
            {
              type: "LineString",
              coordinates: [
                [0, 0],
                [0.001, 0],
              ],
            },
          ],
        },
      },
    ]);
    const [row] = await database.execute<{ size: number }>(sql`
      WITH prepared(name, slug, status, properties, tags, source, external_id, modified, revision,
        imported, geometry, anchor, size) AS (${incoming})
      SELECT properties, tags, modified::text, ST_GeometryType(geometry) AS kind,
        ST_Intersects(geometry, anchor) AS on_shape, size
      FROM prepared
    `);
    expect(row).toMatchObject({
      properties,
      tags: ["tram"],
      modified: "2026-01-02 03:04:05",
      kind: "ST_GeometryCollection",
      on_shape: true,
    });
    expect(row?.size).toBeGreaterThan(110);
    expect(row?.size).toBeLessThan(112);
  });

  test("captures shape, marker and distant approved footprint separately", async () => {
    if (!database) throw new Error("Database not initialized");
    const testDatabase = database;
    const id = "11111111-1111-4111-8111-111111111111";
    const footprint = overlayGeometryValues([
      { lat: 40, lng: 20 },
      { lat: 40, lng: 21 },
      { lat: 41, lng: 21 },
      { lat: 41, lng: 20 },
    ]);
    const state = await captureProjectMapState(
      {
        execute<Row extends Record<string, unknown>>(query: SQLWrapper | string) {
          if (typeof query === "string") throw new Error("Expected a SQL expression");
          // Outer CTEs shadow the application tables inside the captured query.
          return testDatabase.execute<Row>(sql`
          WITH projects AS (
            SELECT ${id}::uuid AS id,
              ST_SetSRID(ST_MakeLine(ST_MakePoint(2, 40), ST_MakePoint(3, 41)), 4326) AS geometry,
              ST_SetSRID(ST_MakePoint(4, 42), 4326) AS center_coordinate
          ), overlays AS (
            SELECT ${id}::uuid AS project_id, ${footprint.corners} AS corners,
              'approved' AS status, 'map' AS kind
            UNION ALL
            SELECT ${id}::uuid, ST_SetSRID(ST_MakePoint(99, 80), 4326), 'pending', 'map'
          )
          SELECT * FROM (${query.getSQL()}) captured
        `);
        },
      },
      [id, id],
    );
    expect(state.projectIds).toEqual([id]);
    expect(state.bounds).toHaveLength(3);
    expect(state.bounds).toContainEqual({ minLng: 2, minLat: 40, maxLng: 3, maxLat: 41 });
    expect(state.bounds).toContainEqual({ minLng: 4, minLat: 42, maxLng: 4, maxLat: 42 });
    expect(state.bounds).toContainEqual({ minLng: 20, minLat: 40, maxLng: 21, maxLat: 41 });
  });
});
