import { expect, test } from "bun:test";
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { searchBoundaries } from "./boundarySearch";

const databaseUrl = process.env.TEST_DATABASE_URL;

test.skipIf(!databaseUrl)(
  "search collapses only same-name ancestors before limiting results",
  async () => {
    if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
    const client = new SQL(databaseUrl);
    try {
      await drizzle({ client }).transaction(async (tx) => {
        await tx.execute(sql`
        CREATE TEMP TABLE admin_boundaries ON COMMIT DROP AS
        SELECT osm_id, parent_id, admin_level, name, NULL::text AS name_en, NULL::jsonb AS names,
          'FRA' AS country_code, ST_SetSRID(ST_Point(x, 0), 4326) AS geom
        FROM (VALUES
          ('outer', NULL, 4, 'Lisieux', 0),
          ('middle', 'outer', 6, 'Other', 1),
          ('city', 'middle', 8, 'Lisieux', 2),
          ('namesake', 'middle', 8, 'Lisieux', 3),
          ('partial', 'city', 9, 'Lisieux Park', 4),
          ('province', NULL, 4, 'Utrecht', 0),
          ('municipality', 'province', 8, 'Utrecht', 1),
          ('district', 'municipality', 10, 'Utrecht', 2)
        ) AS b(osm_id, parent_id, admin_level, name, x)
      `);
        await tx.execute(sql`
        CREATE TEMP TABLE place_directory ON COMMIT DROP AS
        SELECT * FROM (VALUES ('province', 'province-page'), ('municipality', 'city-page')) d(osm_id, slug)
      `);

        async function ids(search: string, limit: number) {
          const rows = await searchBoundaries(tx, { search, limit, lat: 0, lng: 0 });
          return rows.map((row) => row.osmId);
        }
        expect(await ids("Lisieux", 2)).toEqual(["city", "namesake"]);
        expect(await ids("Lis", 25)).toEqual(["city", "namesake", "partial"]);
        expect(await ids("Utrecht", 25)).toEqual(["municipality"]);
      });
    } finally {
      await client.close();
    }
  },
);
