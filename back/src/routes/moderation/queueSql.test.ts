import { afterAll, describe, expect, test } from "bun:test";
import { SQL as SqlClient } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";

// Opt-in read-only fixture: CTEs shadow the three application tables used by the query.
const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL ??= "postgres://test:test@localhost:1/test";
process.env.CORS_ORIGIN ??= "http://localhost";
process.env.COOKIE_SECRET ??= "queue-sql-test-secret-at-least-32-characters";
const { buildPendingModerationQuery } = await import("./queue");

describe.skipIf(!databaseUrl)("moderation eligibility in PostgreSQL", () => {
  let client: SqlClient | undefined;
  afterAll(async () => {
    await client?.close();
  });

  test("includes actionable images globally while keeping report and status filters", async () => {
    if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
    const url = new URL(databaseUrl);
    url.searchParams.set(
      "options",
      "-c default_transaction_read_only=on -c statement_timeout=10000",
    );
    client = new SqlClient(url.toString(), { max: 1 });
    const database = drizzle({ client });
    const pending = buildPendingModerationQuery(new Set(["hidden"])).as("pending");
    const rows = await database.execute<{ id: number; count: number }>(sql`
      WITH projects AS (
        SELECT n AS id
        FROM generate_series(1, 19) n
      ), overlays AS (
        SELECT n AS id, n AS project_id, status,
          CASE WHEN n = 18 THEN 'render' ELSE 'map' END AS kind,
          CASE WHEN n IN (7, 9) THEN 'hidden' WHEN n = 14 THEN NULL ELSE 'visible' END AS author_id
        FROM (VALUES (2, 'pending'), (4, 'approved'), (6, 'pending'), (7, 'pending'),
          (9, 'approved'), (10, 'rejected'), (11, 'replaced'), (12, 'pending'), (14, 'pending'),
          (16, 'approved'), (17, 'pending'), (18, 'approved'), (19, 'approved')) o(n, status)
      ), change_requests AS (
        SELECT n AS entity_id, kind AS entity_type, 'pending' AS status, field_name,
          CASE WHEN n IN (8, 16) THEN 'hidden' WHEN n = 15 THEN NULL ELSE 'visible' END AS requested_by
        FROM (VALUES (3, 'project', 'caption'), (4, 'overlay', 'corners'),
          (4, 'overlay', 'centroid'), (8, 'project', 'caption'), (9, 'overlay', 'caption'),
          (10, 'overlay', 'caption'), (11, 'overlay', 'caption'), (15, 'project', 'caption'),
          (16, 'overlay', 'caption'), (17, 'project', 'caption'), (18, 'overlay', 'caption'),
          (19, 'overlay', 'centroid')) c(n, kind, field_name)
      )
      SELECT ${pending.projectId} AS id, COUNT(*)::int AS count
      FROM ${pending} GROUP BY ${pending.projectId} ORDER BY ${pending.projectId}
    `);
    // Hidden image authors and requesters cannot leave an empty project in the queue.
    expect(rows.map((row) => row.id)).toEqual([2, 4, 6, 12, 14, 17]);
    expect(rows.reduce((sum, row) => sum + row.count, 0)).toBe(6);
    expect(rows.find((row) => row.id === 17)?.count).toBe(1);
  });
});
