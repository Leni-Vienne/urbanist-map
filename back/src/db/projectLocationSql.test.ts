import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL as SqlClient } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { boundaryPathSql } from "./projectLocation";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("project anchor location in PostgreSQL", () => {
  let client: SqlClient;
  let database: ReturnType<typeof drizzle>;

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

  async function location(x: number, y: number) {
    const [row] = await database.execute<{ path: { name: string }[] }>(sql`
      WITH admin_boundaries AS (
        SELECT osm_id, parent_id, admin_level, osm_id AS name,
          NULL::text AS name_en, NULL::jsonb AS names, ST_GeomFromText(wkt, 4326) AS geom
        FROM (VALUES
          ('country', NULL, 2, 'POLYGON((0 0,30 0,30 20,0 20,0 0))'),
          ('city', 'country', 8, 'POLYGON((0 0,10 0,10 10,0 10,0 0))'),
          ('west', 'city', 10, 'POLYGON((0 0,5 0,5 10,0 10,0 0))'),
          ('east', 'city', 10, 'POLYGON((5 0,10 0,10 10,5 10,5 0))'),
          ('hole', 'city', 10, 'POLYGON((0 0,10 0,10 10,0 10,0 0),(1 1,1 9,9 9,9 1,1 1))')
        ) fixture(osm_id, parent_id, admin_level, wkt)
      ), projects AS (SELECT ST_SetSRID(ST_MakePoint(${x}, ${y}), 4326) AS center_coordinate)
      SELECT ${boundaryPathSql()} AS path FROM projects
    `);
    return row?.path.map(({ name }) => name);
  }

  test("uses the deepest covering boundary and its parents", async () => {
    expect(await location(2, 2)).toEqual(["west", "city", "country"]);
  });

  test("chooses deterministically on a shared edge", async () => {
    expect(await location(5, 2)).toEqual(["east", "city", "country"]);
  });

  test("includes the country when the anchor has no more detailed boundary", async () => {
    expect(await location(20, 2)).toEqual(["country"]);
  });

  test("gives offshore points an empty location", async () => {
    expect(await location(40, 2)).toEqual([]);
  });
});
