import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL as SqlClient } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { incomingOsmRevisionIsCurrent, osmSnapshotCanPrune } from "./osmImportFreshness";

const databaseUrl = process.env.TEST_DATABASE_URL;
const publishedAt = new Date("2026-12-06T10:00:00Z");
const beforePublish = new Date("2026-12-06T09:00:00Z");
const afterPublish = new Date("2026-12-06T11:00:00Z");

describe.skipIf(!databaseUrl)("OSM snapshot freshness in PostgreSQL", () => {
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

  test.each([
    [6, beforePublish, "", false],
    [6, publishedAt, null, false],
    [7, publishedAt, null, true],
    [8, afterPublish, null, true],
    [null, beforePublish, null, false],
    [null, publishedAt, "", false],
    [null, afterPublish, null, true],
  ] as const)(
    "checks incoming way version %s at %s over revision %s",
    async (version, date, currentRevision, expected) => {
      const [row] = await database.execute<{ accepted: boolean }>(sql`
      WITH projects AS (
        SELECT 'way/123' AS external_id, '{"osm_way_version":7}'::jsonb AS external_properties,
          ${publishedAt.toISOString()}::timestamptz AS external_last_modified,
          ${currentRevision}::text AS external_revision
      ), excluded AS (
        SELECT jsonb_build_object('osm_way_version', ${version}::int) AS external_properties,
          ${date.toISOString()}::timestamptz AS external_last_modified
      )
      SELECT ${incomingOsmRevisionIsCurrent()} AS accepted FROM projects CROSS JOIN excluded
    `);
      expect(row?.accepted).toBe(expected);
    },
  );

  test.each([
    [null, null, false],
    [null, "imported", false],
    [beforePublish, null, false],
    [publishedAt, null, false],
    [afterPublish, null, true],
  ] as const)(
    "checks pruning from snapshot %s with revision %s",
    async (snapshot, revision, expected) => {
      const [row] = await database.execute<{ canPrune: boolean }>(sql`
      SELECT ${osmSnapshotCanPrune(snapshot)} AS "canPrune"
      FROM (SELECT ${revision}::text AS external_revision,
        to_jsonb('{"osm_way_version":7}'::text) AS external_properties,
        ${publishedAt.toISOString()}::timestamptz AS external_last_modified) p
    `);
      expect(row?.canPrune).toBe(expected);
    },
  );
});
