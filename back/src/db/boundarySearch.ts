import { sql } from "drizzle-orm";
import type { BoundaryPathEntry } from "@shared/types/boundary";
import type { DatabaseExecutor } from "../database";

type SearchMatch = BoundaryPathEntry & {
  osmId: string;
  countryCode: string | null;
  placeSlug: string | null;
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
};

export function searchBoundaries(
  db: DatabaseExecutor,
  { lat, lng, search, limit }: { lat: number; lng: number; search: string; limit: number },
) {
  const term = sql`immutable_search_text(${search})`;
  const contains = sql`'%' || ${term} || '%'`;
  const prefix = sql`${term} || '%'`;

  // Keep the indexed name search separate from the parent walk. A correlated recursive
  // subquery per boundary can turn a trigram lookup into a full table scan.
  return db.execute<SearchMatch>(sql`
    WITH RECURSIVE matches AS MATERIALIZED (
      SELECT b.osm_id, b.parent_id, b.admin_level, lower(b.name) AS label, d.slug,
        CASE
          WHEN immutable_search_text(b.name) = ${term}
            OR immutable_search_text(coalesce(b.name_en, '')) = ${term} THEN 0
          WHEN immutable_search_text(b.name) LIKE ${prefix}
            OR immutable_search_text(coalesce(b.name_en, '')) LIKE ${prefix} THEN 1
          ELSE 2
        END AS priority,
        b.geom <-> ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326) AS distance
      FROM admin_boundaries b
      LEFT JOIN place_directory d ON d.osm_id = b.osm_id
      WHERE b.geom IS NOT NULL AND (
        immutable_search_text(b.name) LIKE ${contains}
        OR immutable_search_text(coalesce(b.name_en, '')) LIKE ${contains}
        OR (
          immutable_search_text(coalesce(b.names::text, '')) LIKE ${contains}
          AND EXISTS (
            SELECT 1 FROM jsonb_each_text(b.names) AS n(k, v)
            WHERE immutable_search_text(v) LIKE ${contains}
          )
        )
      )
    ), parents AS (
      SELECT * FROM (
        SELECT osm_id, parent_id, admin_level, label, slug,
          min(admin_level) OVER (PARTITION BY label) AS top_level
        FROM matches
      ) candidates WHERE admin_level > top_level
      UNION ALL
      SELECT c.osm_id, p.parent_id, p.admin_level, c.label, c.slug, c.top_level
      FROM parents c
      -- Keep the primary key lookup even for broad terms, which otherwise hash the full table at each step.
      CROSS JOIN LATERAL (
        SELECT parent_id, admin_level FROM admin_boundaries WHERE osm_id = c.parent_id LIMIT 1
      ) p
      WHERE p.admin_level < c.admin_level AND p.admin_level > c.top_level
    ), excluded AS (
      SELECT CASE WHEN p.slug IS NOT NULL AND c.slug IS NULL THEN c.osm_id ELSE p.osm_id END AS osm_id
      FROM parents c JOIN matches p ON p.osm_id = c.parent_id AND p.label = c.label
    ), winners AS (
      SELECT m.* FROM matches m
      WHERE NOT EXISTS (SELECT FROM excluded e WHERE e.osm_id = m.osm_id)
      ORDER BY priority, slug IS NULL, distance, osm_id
      LIMIT ${limit}
    )
    SELECT b.osm_id AS "osmId", w.slug AS "placeSlug", b.name, b.name_en AS "nameEn", b.names,
      b.country_code AS "countryCode", b.admin_level AS "adminLevel",
      ST_XMin(b.geom) AS "minLng", ST_YMin(b.geom) AS "minLat",
      ST_XMax(b.geom) AS "maxLng", ST_YMax(b.geom) AS "maxLat"
    FROM winners w JOIN admin_boundaries b ON b.osm_id = w.osm_id
    ORDER BY w.priority, w.slug IS NULL, w.distance, w.osm_id
  `);
}
