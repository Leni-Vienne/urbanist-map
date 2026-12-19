import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL as SqlClient } from "bun";
import { desc, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import type { BoundaryPathEntry } from "@shared/types/boundary";

// Read-only, opt-in fixtures shadow all application tables. No application data is accessed.
const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL ??= "postgres://test:test@localhost:1/test";
process.env.CORS_ORIGIN ??= "http://localhost";
process.env.COOKIE_SECRET ??= "explore-sql-test-secret-32-characters";
const { buildListQuery } = await import("./explore");
type PageInput = Parameters<typeof buildListQuery>[1];
type Row = {
  projectId: string;
  date: string;
  id: string;
  filename: string | null;
  kind: string | null;
  lat: number;
  lng: number;
  bounds: [number, number, number, number] | null;
  boundaryPath: BoundaryPathEntry[];
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const fixtures = sql`
  WITH projects AS (
    SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid AS id,
      'project ' || n AS name, 'project-' || n AS slug,
      '2026-01-01'::timestamptz + micros * interval '1 microsecond' AS updated_at,
      '2026-01-01'::timestamptz + micros * interval '1 microsecond' AS external_last_modified,
      CASE WHEN n IN (1, 3, 6) THEN ARRAY['rail'] ELSE ARRAY['road'] END AS tags,
      'planned'::text AS timeline_status, 100::float8 AS geometry_size_m,
      n NOT IN (3, 7) AS in_project_index,
      ST_Collect(ARRAY[ST_MakeEnvelope(2, 48, 2.01, 48.01, 4326)]) AS geometry,
      ST_SetSRID(ST_MakePoint(CASE WHEN n = 3 THEN 2 ELSE 2.005 END, 48), 4326) AS center_coordinate
    FROM (VALUES (2, 900), (3, 0), (4, 0), (5, 700), (7, 950), (9, 500), (6, 500)) p(n, micros)
  ), overlays AS (
    SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid AS id,
      ('00000000-0000-4000-8000-' || lpad(project::text, 12, '0'))::uuid AS project_id,
      '2026-01-01'::timestamptz + (1000 - micros) * interval '1 microsecond' AS updated_at,
      '2026-01-01'::timestamptz + micros * interval '1 microsecond' AS created_at,
      status, CASE WHEN project = 3 THEN 'render' ELSE 'map' END AS kind,
      n || '.png' AS filename, NULL::text AS caption, n AS version,
      ST_MakeEnvelope(2, 48, 2.01, 48.01, 4326) AS corners
    FROM (VALUES (10, 4, 800, 'approved'), (11, 4, 800, 'approved'),
      (12, 3, 900, 'approved'), (13, 3, 100, 'approved'),
      (15, 9, 999, 'pending')) o(n, project, micros, status)
  ), admin_boundaries AS (
    SELECT b.*, ST_MakeEnvelope(1.999, 47.999, 2.001, 48.001, 4326) AS geom
    FROM (VALUES
      (8::bigint, 4::bigint, 8, 'Local city', 'English city', '{"fr":"French city","de":"German city"}'::jsonb),
      (4, 2, 4, 'Local state', NULL, NULL),
      (2, NULL, 2, 'Local country', 'English country', NULL)
    ) b(osm_id, parent_id, admin_level, name, name_en, names)
  )
`;

describe.skipIf(!databaseUrl)("Explore pagination in PostgreSQL", () => {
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

  async function page(list: "images" | "projects", input: PageInput): Promise<Row[]> {
    const feed = buildListQuery(list, input).as("feed");
    return await database.execute<Row>(sql`${fixtures}
      SELECT ${feed.projectId} AS "projectId", ${feed.cursorDate} AS date,
        ${feed.id} AS id, ${feed.filename}, ${feed.kind},
        ${feed.boundaryPath} AS "boundaryPath",
        ${feed.lat}, ${feed.lng}, ${feed.bounds}
      FROM ${feed} ORDER BY ${desc(feed.updatedAt)}, ${desc(feed.id)}
    `);
  }

  async function collect(
    options: Partial<PageInput> = {},
    list: "images" | "projects" = "projects",
  ): Promise<Row[]> {
    const input: PageInput = { tags: [], statuses: [], limit: 2, ...options };
    const collected: Row[] = [];
    // Bound the loop so a broken cursor fails rather than hanging the test.
    for (let i = 0; i < 12; i += 1) {
      const rows = await page(list, input);
      const items = rows.slice(0, input.limit);
      collected.push(...items);
      const last = items.at(-1);
      if (rows.length <= input.limit || !last) return collected;
      input.cursor = { date: last.date, id: last.id };
    }
    throw new Error("Feed cursor did not reach the end");
  }

  test.each([1, 2, 3, 20])(
    "keeps project ties and microseconds across pages of %i",
    async (limit) => {
      const rows = await collect({ limit });
      expect(rows.map((row) => row.projectId)).toEqual([2, 5, 9, 6, 4].map(id));
      expect(rows[0]).toMatchObject({
        date: "2026-01-01T00:00:00.000900Z",
        lat: 48,
        lng: 2.005,
        bounds: [2, 48, 2.01, 48.01],
      });
      expect(rows.at(-1)).toMatchObject({ filename: "11.png", kind: null });
      expect(rows.find((row) => row.projectId === id(9))?.filename).toBeNull();
    },
  );

  test("hydrates the boundary chain with the feed's localized names", async () => {
    const [withPath, withoutPath] = await collect({ limit: 20 }, "images");
    expect(withPath?.boundaryPath).toEqual([
      { adminLevel: 8, name: "Local city", nameEn: "English city", names: { fr: "French city" } },
      { adminLevel: 4, name: "Local state", nameEn: null, names: null },
      { adminLevel: 2, name: "Local country", nameEn: "English country", names: null },
    ]);
    expect(withoutPath?.boundaryPath).toEqual([]);
  });

  test.each([1, 2, 20])(
    "lists every approved image, including retired projects, limit %i",
    async (limit) => {
      const rows = await collect({ limit }, "images");
      expect(rows.map((row) => row.id)).toEqual([12, 11, 10, 13].map(id));
      expect(rows.map((row) => row.projectId)).toEqual([3, 4, 4, 3].map(id));
      expect(rows.map((row) => row.kind)).toEqual(["render", "map", "map", "render"]);
    },
  );

  test("applies image, tag and area filters before pagination", async () => {
    expect((await collect({ onlyWithImages: true })).map((row) => row.projectId)).toEqual([id(4)]);
    expect((await collect({ tags: ["rail"], limit: 1 })).map((row) => row.projectId)).toEqual([
      id(6),
    ]);
    expect(await collect({ mapArea: { west: 10, south: 40, east: 11, north: 41 } })).toEqual([]);
    expect(
      (await collect({ mapArea: { west: 1, south: 47, east: 3, north: 49 } })).map(
        (row) => row.projectId,
      ),
    ).toEqual([2, 5, 9, 6, 4].map(id));
  });
});
