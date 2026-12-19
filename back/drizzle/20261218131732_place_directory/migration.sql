CREATE MATERIALIZED VIEW place_candidates AS
WITH candidates AS MATERIALIZED (
  SELECT b.osm_id, b.parent_id, b.admin_level, b.country_code, coalesce(b.name_en,b.name) AS name, b.name AS native_name,
    b.names->>'fr' AS name_fr, stats.*
  FROM admin_boundaries b
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS project_count,
      array_agg(p.id) AS ids,
      percentile_cont(ARRAY[0.02,0.98]) WITHIN GROUP (ORDER BY ST_X(p.center_coordinate)) AS x,
      percentile_cont(ARRAY[0.02,0.98]) WITHIN GROUP (ORDER BY ST_Y(p.center_coordinate)) AS y
    FROM projects p
    WHERE p.in_project_index AND ST_Covers(b.geom, p.center_coordinate)
    HAVING count(*) >= 20
      AND count(DISTINCT lower(nullif(trim(p.name),''))) >= 10
      AND count(DISTINCT p.tags[1]) >= 2
  ) stats
  WHERE b.country_code IS NOT NULL AND b.geom IS NOT NULL
    -- Admin levels have different meanings across countries. In Japan level 8 is a ward,
    -- and China's direct-administered municipalities sit above prefecture-level cities.
    AND CASE
      WHEN b.country_code = 'JPN' THEN b.admin_level = 7 OR (b.admin_level = 4 AND b.name LIKE '%都')
      WHEN b.country_code = 'CHN' THEN b.admin_level BETWEEN 4 AND 6 AND b.name LIKE '%市'
      WHEN b.country_code = 'KOR' THEN b.admin_level IN (4,6) AND b.name LIKE '%시'
      WHEN b.country_code IN ('SGP','MAC','HKG') THEN b.admin_level IN (2,3)
      WHEN b.country_code IN ('FRA','NLD','ESP','ITA','POL','BRA') THEN b.admin_level = 8
      WHEN b.country_code = 'BEL' THEN b.admin_level = 8 OR (b.admin_level = 4 AND ST_XMax(b.geom)-ST_XMin(b.geom) < 0.7)
      ELSE b.admin_level BETWEEN 4 AND 8
        AND (b.country_code NOT IN ('USA','GBR') OR b.admin_level IN (5,8))
        AND greatest(ST_YMax(b.geom)-ST_YMin(b.geom),
          (ST_XMax(b.geom)-ST_XMin(b.geom)) * cos(radians((ST_YMax(b.geom)+ST_YMin(b.geom))/2)))
          <= CASE WHEN b.admin_level <= 5 THEN 0.70 ELSE 1.15 END
    END
    -- Reject sparse rectangles using the point GiST before paying for polygon containment.
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.in_project_index AND p.name IS NOT NULL AND p.center_coordinate @ b.geom
      OFFSET 9
    )
), members AS MATERIALIZED (
  SELECT osm_id, admin_level, project_count, unnest(ids) AS project_id FROM candidates
), redundant AS (
  -- Keep the more local scope when at least 85% of both inventories are identical.
  SELECT a.osm_id
  FROM members a JOIN members b USING (project_id)
  WHERE (a.admin_level, a.osm_id) < (b.admin_level, b.osm_id)
  GROUP BY a.osm_id, b.osm_id
  HAVING count(*) * 100 >= 85 * greatest(max(a.project_count), max(b.project_count))
), countries AS (
  SELECT DISTINCT ON (country_code) country_code, coalesce(name_en,name) AS country, name AS country_native, names->>'fr' AS country_fr
  FROM admin_boundaries WHERE admin_level IN (2,3) AND country_code IS NOT NULL
  ORDER BY country_code, admin_level, osm_id
), destinations AS (
  SELECT c.osm_id, c.parent_id, c.admin_level, c.name, c.name_fr, c.native_name, c.country_code,
    coalesce(k.country, c.country_code) AS country, k.country_fr, k.country_native, c.project_count,
    -- Project percentiles let the map frame island territories without dropping offshore projects.
    c.x[1] AS west, c.y[1] AS south, c.x[2] AS east, c.y[2] AS north,
    trim(both '-' FROM left(regexp_replace(lower(immutable_unaccent(c.name)), '[^a-z0-9]+','-','g'),56)) AS stem,
    trim(both '-' FROM left(regexp_replace(lower(immutable_unaccent(coalesce(k.country, c.country_code))), '[^a-z0-9]+','-','g'),26)) AS region
  FROM candidates c LEFT JOIN countries k USING (country_code)
  WHERE NOT EXISTS (SELECT FROM redundant r WHERE r.osm_id = c.osm_id)
), labeled AS (
  SELECT *, concat_ws('-', nullif(stem,''), nullif(region,stem)) AS base,
    count(*) OVER (PARTITION BY country_code, lower(name)) > 1 AS homonym
  FROM destinations
)
SELECT l.osm_id, l.admin_level,
  concat_ws(', ', l.name, nullif(coalesce(parent.name_en, parent.name), l.name)) AS name,
  CASE WHEN l.name_fr IS NOT NULL THEN
    concat_ws(', ', l.name_fr, nullif(coalesce(parent.names->>'fr', parent.name_en, parent.name), l.name_fr))
  END AS name_fr,
  l.native_name, l.country_code, country, country_fr, country_native, project_count,
  west, south, east, north,
  CASE WHEN stem = '' OR count(*) OVER (PARTITION BY base) > 1
    THEN concat_ws('-', nullif(base,''), l.osm_id) ELSE base END AS slug
FROM labeled l
LEFT JOIN admin_boundaries parent ON l.homonym AND parent.osm_id = l.parent_id;
--> statement-breakpoint
CREATE UNIQUE INDEX place_candidates_id ON place_candidates (osm_id);
--> statement-breakpoint
CREATE INDEX place_candidates_country ON place_candidates (country_code);
--> statement-breakpoint
CREATE TABLE "place_slugs" (
	"osm_id" text PRIMARY KEY,
	"slug" text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE FUNCTION assign_place_slugs() RETURNS void LANGUAGE sql AS $$
  INSERT INTO place_slugs (osm_id, slug)
  WITH proposals AS (
    SELECT osm_id, replace(slug, '/', '-') AS candidate
    FROM place_candidates c
    WHERE NOT EXISTS (SELECT FROM place_slugs s WHERE s.osm_id = c.osm_id)
  )
  SELECT osm_id, CASE
    WHEN candidate ~ '^[a-z0-9-]{1,100}$' AND candidate !~ '(^in-[a-z]{3}$|--)'
      AND row_number() OVER (PARTITION BY candidate ORDER BY osm_id) = 1
      AND NOT EXISTS (SELECT FROM place_slugs s WHERE s.slug = candidate)
    THEN candidate
    -- Double hyphens reserve a separate namespace for collisions and oversized names.
    ELSE coalesce(nullif(trim(both '-' FROM left(regexp_replace(candidate, '[^a-z0-9]+', '-', 'g'), 66)), ''), 'place')
      || '--' || md5(osm_id)
  END
  FROM proposals;
$$;
--> statement-breakpoint
SELECT assign_place_slugs();
--> statement-breakpoint
CREATE VIEW place_directory AS
SELECT c.osm_id, c.admin_level, c.name, c.name_fr, c.native_name, c.country_code,
  c.country, c.country_fr, c.country_native, c.project_count,
  c.west, c.south, c.east, c.north, s.slug
FROM place_candidates c JOIN place_slugs s USING (osm_id);
