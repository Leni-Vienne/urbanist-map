import { expect, test } from "bun:test";
import { SQL } from "bun";

const migration = Bun.file(
  new URL("../../drizzle/20261218131732_place_directory/migration.sql", import.meta.url),
);
const databaseUrl = process.env.TEST_DATABASE_URL;

test.skipIf(!databaseUrl)(
  "place discovery follows coverage, deduplicates overlapping scopes and distinguishes homonyms",
  async () => {
    if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
    const source = await migration.text();
    const select = source
      .split("CREATE MATERIALIZED VIEW place_candidates AS")[1]
      ?.split(";")[0]
      ?.trim();
    if (!select?.startsWith("WITH candidates")) throw new Error("Missing place discovery query");
    const client = new SQL(databaseUrl);
    try {
      const rows = await client.begin(async (tx) => {
        await tx.unsafe("SET TRANSACTION READ ONLY");
        return tx.unsafe<{ osm_id: string; slug: string; project_count: number }[]>(`
        WITH admin_boundaries AS (
          SELECT id AS osm_id, NULL::text AS parent_id, level AS admin_level, code AS country_code, label AS name,
            en AS name_en, '{}'::jsonb AS names, ST_MakeEnvelope(x,0,x+0.2,0.2,4326) AS geom
          FROM (VALUES
            ('a11',4,'JPN','東京都','Tokyo',1),
            ('a12',7,'JPN','大阪市','Osaka',2),
            ('a13',8,'JPN','中央区','Chuo',2),
            ('a15',4,'CHN','北京市','Beijing',3),
            ('a16',5,'CHN','深圳市','Shenzhen',4),
            ('a17',6,'CHN','黄浦区','Huangpu',4),
            ('a18',6,'DEU','Lower','Lower',5),
            ('a19',8,'DEU','Example','Example',5),
            ('a20',8,'DEU','Example','Example',6),
            ('a21',8,'DEU','Too few','Too few',7),
            ('a22',8,'DEU','Same name','Same name',8),
            ('a23',8,'DEU','Single type','Single type',9)
          ) b(id,level,code,label,en,x)
        ), projects AS (
          SELECT x*100+n AS id, n <= 20 AS in_project_index,
            CASE WHEN x=8 THEN 'repeated' ELSE n::text END AS name,
            ARRAY[CASE WHEN x=9 OR n%2=0 THEN 'road' ELSE 'residential' END] AS tags,
            ST_SetSRID(ST_Point(x+n*0.005,0.1),4326) AS center_coordinate
          FROM generate_series(1,9) x, generate_series(1,21) n
          WHERE x<>7 OR n>1
        )
        SELECT osm_id, slug, project_count FROM (${select}) directory ORDER BY osm_id
      `);
      });
      expect(rows.map((row) => row.osm_id)).toEqual(["a11", "a12", "a15", "a16", "a19", "a20"]);
      expect(rows.every((row) => row.project_count === 20)).toBe(true);
      expect(new Set(rows.map((row) => row.slug)).size).toBe(rows.length);
    } finally {
      await client.close();
    }
  },
);

test.skipIf(!databaseUrl)(
  "place URLs survive renames and coverage changes and stay valid route segments",
  async () => {
    if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
    const source = await migration.text();
    const select = source.split("INSERT INTO place_slugs (osm_id, slug)")[1]?.split(";")[0]?.trim();
    if (!select?.startsWith("WITH proposals")) throw new Error("Missing slug assignment query");
    const client = new SQL(databaseUrl);
    try {
      const rows = await client.begin(async (tx) => {
        await tx.unsafe("SET TRANSACTION READ ONLY");
        return tx.unsafe<{ osm_id: string; slug: string }[]>(`
        WITH place_slugs(osm_id, slug) AS (VALUES ('a1','paris-france'), ('a2','absent-france')),
        place_candidates(osm_id, slug) AS (VALUES
          ('a1','renamed-france'), ('a3','absent-france'), ('a4','paris-france'),
          ('relation/123','japan-relation/123'), ('a5',repeat('x',101)), ('a6','in-fra'),
          ('a7','osaka-japan'), ('a8','osaka-japan')
        )
        SELECT * FROM place_slugs UNION ALL (${select})
      `);
      });
      const slugs = new Map(rows.map((row) => [row.osm_id, row.slug]));
      expect(rows).toHaveLength(9);
      expect(new Set(slugs.values()).size).toBe(9);
      expect(slugs.get("a1")).toBe("paris-france");
      expect(slugs.get("a2")).toBe("absent-france");
      expect(slugs.get("relation/123")).toBe("japan-relation-123");
      expect(slugs.get("a7")).toBe("osaka-japan");
      expect(slugs.get("a6")).not.toBe("in-fra");
      for (const slug of slugs.values()) expect(slug).toMatch(/^[a-z0-9-]{1,100}$/);
    } finally {
      await client.close();
    }
  },
);
