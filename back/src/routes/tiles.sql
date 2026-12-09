-- Parameters:
--   $1 = zoom level (Z)
--   $2 = tile X
--   $3 = tile Y
--   $4 = shapes_min_size_m: minimum geometry_size_m to show a shape at this zoom (NULL = show all)
--
-- $4 is pre-computed by the caller (tiles.ts) from the zoom level.
-- Passing it as a literal parameter lets the planner pick the appropriate partial GIST index
-- (idx_projects_geometry_Nk) instead of scanning the full geometry index.
-- The same $4 threshold removes a project's center from the dots and clusters once its shape
-- becomes visible. Render thumbnails are carried by the visible shape itself.
WITH tile_grid AS (
  -- 128px cells at continental zooms, 64px regionally and 32px from city zooms.
  -- Keep the grid aligned to tile boundaries so neighbouring requests agree on cell membership.
  SELECT CASE WHEN $1 >= 10 THEN 16 WHEN $1 >= 7 THEN 8 ELSE 4 END AS cells_per_tile
),
tile_env AS NOT MATERIALIZED (
  -- Calculate the bounding box for the requested tile ($1=Z, $2=X, $3=Y) in Web Mercator (EPSG:3857)
  -- and also transform it to WGS84 (EPSG:4326) for quick intersection checks against table geometries.
  SELECT
    ST_TileEnvelope($1, $2, $3) AS bounds,
    ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS bounds_4326,
    cells_per_tile,
    power(2, $1) * cells_per_tile AS grid_scale,
    $2::integer * cells_per_tile AS grid_x_offset,
    $3::integer * cells_per_tile AS grid_y_offset
  FROM tile_grid
),
project_tile_data AS NOT MATERIALIZED (
  SELECT p.*,
    CASE WHEN NULLIF(BTRIM(p.name), '') IS NULL
      AND jsonb_typeof(metadata.properties->'construction') = 'string'
      THEN metadata.properties->>'construction'
    END AS construction
  FROM projects p
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN jsonb_typeof(p.external_properties) = 'string'
        AND pg_input_is_valid(p.external_properties #>> '{}', 'jsonb')
        THEN (p.external_properties #>> '{}')::jsonb
      ELSE p.external_properties
    END AS properties
  ) metadata
),
shapes AS (
  -- Generate the 'project-shapes' vector tile layer containing physical structures (polygons/lines).
  -- Shapes are gated by both zoom and size to avoid noise in dense areas at mid-zoom.
  -- All zoom values are native MapLibre zoom.
  -- The size threshold is passed as $4 (shapes_min_size_m).
  -- Unnamed building shapes are additionally suppressed below z13; named buildings and buildings
  -- >= 1 km follow normal size-based rules (so notable structures are visible at lower zooms).
  SELECT ST_AsMVT(q, 'project-shapes', 4096, 'mvt_geom') AS tile
  FROM (
    SELECT
      ST_AsMVTGeom(
        ST_Transform(p.geometry, 3857),
        te.bounds,
        4096, 64, true
      ) AS mvt_geom,
      p.id,
      p.name,
      p.construction,
      array_to_json(COALESCE(p.tags, ARRAY[]::text[]))::text AS tags,
      COALESCE(p.tags[1], '') AS first_tag,
      p.timeline_status,
      render.filename AS render_filename,
      CASE WHEN render.filename IS NOT NULL THEN ST_X(p.center_coordinate) END AS render_lng,
      CASE WHEN render.filename IS NOT NULL THEN ST_Y(p.center_coordinate) END AS render_lat,
      ROUND(p.geometry_size_m)::int AS geometry_size_m,
      CASE WHEN NULLIF(BTRIM(p.name), '') IS NOT NULL THEN 1 ELSE 0 END AS is_named,
      EXTRACT(EPOCH FROM COALESCE(p.external_last_modified, p.updated_at))::bigint AS last_modified_s,
      -- Any approved image satisfies the project filter, including non-georeferenced renders.
      EXISTS (SELECT 1 FROM overlays image WHERE image.project_id = p.id AND image.status = 'approved') AS has_image
    FROM project_tile_data p
    LEFT JOIN LATERAL (
      SELECT image.filename
      FROM overlays image
      WHERE image.project_id = p.id AND image.status = 'approved' AND image.kind = 'render'
      ORDER BY image.updated_at DESC, image.id
      LIMIT 1
    ) render ON true
    CROSS JOIN tile_env te
    WHERE $1 >= 4
      AND p.in_project_index
      AND p.geometry && te.bounds_4326
      AND ($4::float8 IS NULL OR p.geometry_size_m >= $4::float8)
      -- Suppress unnamed building shapes below z13, matching the point-layer suppression
      -- threshold. Named buildings and large buildings (>= 1 km) render at their normal size-based zoom
      -- level, so notable structures (stadiums, hospitals, airports) are discoverable at city zooms.
      AND NOT ($1 <= 12 AND 'building' = ANY(p.tags)
               AND (p.geometry_size_m IS NULL OR p.geometry_size_m < 1000)
               AND NULLIF(BTRIM(p.name), '') IS NULL)
  ) q
),
footprints AS (
  -- Generate the 'overlay-footprints' vector tile layer showing the bounding box of georeferenced images.
  -- Emitted from z12 so mobile clients have footprint geometry to render and hit-test. Desktop clients keep a
  -- z13 layer minzoom, so they ignore the extra z12 data.
  SELECT ST_AsMVT(q, 'overlay-footprints', 4096, 'mvt_geom') AS tile
  FROM (
    SELECT
      ST_AsMVTGeom(
        ST_Transform(o.corners, 3857),
        te.bounds,
        4096, 64, true
      ) AS mvt_geom,
      o.id,
      o.filename,
      o.caption,
      o.version AS overlay_version,
      o.project_id,
      NULLIF(BTRIM(p.name), '') AS name,
      p.construction,
      array_to_json(COALESCE(p.tags, ARRAY[]::text[]))::text AS tags,
      COALESCE(p.tags[1], '') AS first_tag,
      p.timeline_status,
      ROUND(p.geometry_size_m)::int AS geometry_size_m,
      -- Used to filter footprints (and their rendered images) by last modified date.
      EXTRACT(EPOCH FROM COALESCE(p.external_last_modified, p.updated_at))::bigint AS last_modified_s,
      -- Extract the four individual corner latitude and longitude coordinates for rendering the overlay map image on the client
      ST_Y(ST_PointN(ST_ExteriorRing(o.corners), 1)) AS c0_lat,
      ST_X(ST_PointN(ST_ExteriorRing(o.corners), 1)) AS c0_lng,
      ST_Y(ST_PointN(ST_ExteriorRing(o.corners), 2)) AS c1_lat,
      ST_X(ST_PointN(ST_ExteriorRing(o.corners), 2)) AS c1_lng,
      ST_Y(ST_PointN(ST_ExteriorRing(o.corners), 3)) AS c2_lat,
      ST_X(ST_PointN(ST_ExteriorRing(o.corners), 3)) AS c2_lng,
      ST_Y(ST_PointN(ST_ExteriorRing(o.corners), 4)) AS c3_lat,
      ST_X(ST_PointN(ST_ExteriorRing(o.corners), 4)) AS c3_lng
    FROM overlays o
    JOIN project_tile_data p ON p.id = o.project_id,
    tile_env te
    WHERE $1 >= 12
      AND o.status = 'approved'
      AND o.kind = 'map'
      AND o.corners && te.bounds_4326
  ) q
),
retired_renders AS (
  SELECT ST_AsMVT(q, 'retired-render-pins', 4096, 'mvt_geom') AS tile
  FROM (
    SELECT
      ST_AsMVTGeom(ST_Transform(p.center_coordinate, 3857), te.bounds, 4096, 64, true) AS mvt_geom,
      p.id,
      NULLIF(BTRIM(p.name), '') AS name,
      array_to_json(COALESCE(p.tags, ARRAY[]::text[]))::text AS tags,
      COALESCE(p.tags[1], '') AS first_tag,
      p.timeline_status,
      ROUND(p.geometry_size_m)::int AS geometry_size_m,
      CASE WHEN NULLIF(BTRIM(p.name), '') IS NOT NULL THEN 1 ELSE 0 END AS is_named,
      EXTRACT(EPOCH FROM COALESCE(p.external_last_modified, p.updated_at))::bigint AS last_modified_s,
      true AS has_image,
      o.filename AS render_filename
    FROM overlays o
    JOIN projects p ON p.id = o.project_id
    CROSS JOIN tile_env te
    WHERE $1 >= 12 AND o.status = 'approved' AND o.kind = 'render'
      AND NOT p.in_project_index AND p.center_coordinate && te.bounds_4326
  ) q
),
points AS (
  -- Generate the 'project-points' vector tile layer for project dots and clusters.
  SELECT ST_AsMVT(q, 'project-points', 4096, 'mvt_geom') AS tile
  FROM (
    WITH candidates AS NOT MATERIALIZED (
      -- Assign project centers to a world-aligned grid before building MVT geometries.
      SELECT
        p.center_coordinate,
        p.id,
        p.name,
        COALESCE(p.tags, ARRAY[]::text[]) AS tags,
        COALESCE(p.tags[1], '') AS first_tag,
        p.timeline_status,
        COALESCE(ROUND(p.geometry_size_m)::int, 0) AS geometry_size_m,
        CASE WHEN NULLIF(BTRIM(p.name), '') IS NOT NULL THEN 1 ELSE 0 END AS is_named,
        EXTRACT(EPOCH FROM COALESCE(p.external_last_modified, p.updated_at))::bigint AS last_modified_s,
        floor(
          ((ST_X(p.center_coordinate) + 180.0) / 360.0) * te.grid_scale
        )::integer - te.grid_x_offset AS grid_x,
        floor(
          (
            1
            - ln(
              tan(radians(ST_Y(p.center_coordinate)))
              + 1 / cos(radians(ST_Y(p.center_coordinate)))
            ) / pi()
          ) / 2 * te.grid_scale
        )::integer - te.grid_y_offset AS grid_y
      FROM projects p
      CROSS JOIN tile_env te
      WHERE $1 >= 4
          AND p.in_project_index
          AND p.center_coordinate && te.bounds_4326
        -- Visible shapes carry their own render metadata; their centers must not enter clusters.
        AND NOT (
          ($4::float8 IS NULL OR COALESCE(p.geometry_size_m, 0) >= $4::float8)
          AND NOT ($1 <= 12 AND 'building' = ANY(p.tags)
                   AND (p.geometry_size_m IS NULL OR p.geometry_size_m < 1000)
                   AND NULLIF(BTRIM(p.name), '') IS NULL)
        )
    ),
    low_zoom_grid_lines AS (
      -- The tile bbox includes its edges. A boundary point can fall in grid cell -1 or cells_per_tile.
      SELECT i,
        (te.grid_x_offset + greatest(i, 0)) / te.grid_scale * 360 - 180 AS lng,
        degrees(atan(sinh(
          pi() * (1 - 2 * (te.grid_y_offset + greatest(i, 0)) / te.grid_scale)
        ))) AS lat
      FROM tile_env te
      CROSS JOIN generate_series(-1, te.cells_per_tile) AS i
      WHERE $1 < 9
    ),
    low_zoom_cell_edges AS (
      SELECT i, lng AS west, lead(lng, 1, lng) OVER w AS east,
        lat AS north, lead(lat, 1, lat) OVER w AS south
      FROM low_zoom_grid_lines
      WINDOW w AS (ORDER BY i)
    ),
    sampled_candidates AS (
      SELECT c.* FROM candidates c WHERE $1 >= 9
      UNION ALL
      SELECT c.*
      FROM low_zoom_cell_edges x
      CROSS JOIN low_zoom_cell_edges y
      CROSS JOIN LATERAL (
        SELECT c.* FROM candidates c
        WHERE c.grid_x = x.i AND c.grid_y = y.i
          -- Pad the index probe for coordinate rounding. The grid keys decide membership.
          AND c.center_coordinate && ST_Expand(
            ST_MakeEnvelope(x.west, y.south, x.east, y.north, 4326), 0.0001
          )
        -- A fourth eligible project hides the whole cell below z9.
        LIMIT 4
      ) c
      WHERE $1 < 9
    ),
    cell_members AS (
      -- At maxzoom every point is individual; the custom plan can omit the density window.
      SELECT c.*,
        CASE WHEN $1 >= 14 THEN 1
          ELSE COUNT(*) OVER (PARTITION BY grid_x, grid_y) END AS cell_population
      FROM sampled_candidates c
    ),
    visible_points AS MATERIALIZED (
      -- Dense cells are invisible below z9. Reject them before image lookups and clustering.
      -- Reuse the remaining points for individual dots, cluster ranking and tag counts.
      SELECT c.*,
        EXISTS (SELECT 1 FROM overlays image WHERE image.project_id = c.id AND image.status = 'approved') AS has_image
      FROM cell_members c
      WHERE $1 >= 9 OR c.cell_population <= 3
    ),
    cluster_agg AS (
      -- Per-cell tag breakdown so the client can show an accurate count when a tag filter is active.
      -- Each count_<tag> is the number of projects in the cell carrying that tag; count_untagged is
      -- the number with no tags (the LEFT JOIN LATERAL emits one NULL row per tagless project).
      -- Only actual clusters need tag counts. NULLIF omits zero counts from the tile.
      SELECT
        f.grid_x,
        f.grid_y,
        ',' || string_agg(DISTINCT t, ',') || ',' AS cluster_tags,
        ',' || string_agg(DISTINCT f.timeline_status, ',') || ',' AS cluster_statuses,
        NULLIF(COUNT(*) FILTER (WHERE t IS NULL), 0) AS count_untagged,
        NULLIF(COUNT(*) FILTER (WHERE t = 'building'), 0) AS count_building,
        NULLIF(COUNT(*) FILTER (WHERE t = 'construction'), 0) AS count_construction,
        NULLIF(COUNT(*) FILTER (WHERE t = 'residential'), 0) AS count_residential,
        NULLIF(COUNT(*) FILTER (WHERE t = 'commercial'), 0) AS count_commercial,
        NULLIF(COUNT(*) FILTER (WHERE t = 'retail'), 0) AS count_retail,
        NULLIF(COUNT(*) FILTER (WHERE t = 'office'), 0) AS count_office,
        NULLIF(COUNT(*) FILTER (WHERE t = 'industrial'), 0) AS count_industrial,
        NULLIF(COUNT(*) FILTER (WHERE t = 'tram'), 0) AS count_tram,
        NULLIF(COUNT(*) FILTER (WHERE t = 'rail'), 0) AS count_rail,
        NULLIF(COUNT(*) FILTER (WHERE t = 'bike'), 0) AS count_bike,
        NULLIF(COUNT(*) FILTER (WHERE t = 'light_rail'), 0) AS count_light_rail,
        NULLIF(COUNT(*) FILTER (WHERE t = 'park'), 0) AS count_park,
        NULLIF(COUNT(*) FILTER (WHERE t = 'road'), 0) AS count_road,
        NULLIF(COUNT(*) FILTER (WHERE t = 'subway'), 0) AS count_subway,
        NULLIF(COUNT(*) FILTER (WHERE t = 'pedestrian'), 0) AS count_pedestrian,
        NULLIF(COUNT(*) FILTER (WHERE t = 'bus'), 0) AS count_bus,
        NULLIF(COUNT(*) FILTER (WHERE t = 'cable_car'), 0) AS count_cable_car,
        NULLIF(COUNT(*) FILTER (WHERE t = 'airport'), 0) AS count_airport,
        NULLIF(COUNT(*) FILTER (WHERE t = 'waterway'), 0) AS count_waterway
      FROM visible_points f
      LEFT JOIN LATERAL unnest(f.tags) AS t ON true
      WHERE $1 >= 9 AND $1 < 14 AND f.cell_population > 3
      GROUP BY f.grid_x, f.grid_y
    ),
    scored_clusters AS (
      -- Quality only chooses and labels cluster representatives; individuals need no score.
      SELECT f.*,
        (
          (CASE WHEN f.is_named = 1 THEN 100 ELSE 0 END) +
          (CASE WHEN f.has_image THEN 100 ELSE 0 END) +
          (CASE WHEN f.first_tag != '' THEN 50 ELSE 0 END) +
          (CASE WHEN f.geometry_size_m > 0 THEN LN(f.geometry_size_m + 1) * 15 ELSE 0 END)
        )::int AS quality_score
      FROM visible_points f
      WHERE $1 >= 9 AND $1 < 14 AND f.cell_population > 3
    ),
    ranked_q AS (
      -- Individual dots need filter ranges. Aggregation and ranking apply to clusters.
      SELECT
        f.*,
        NULL::int AS quality_score,
        f.has_image AS cluster_has_image,
        cardinality(f.tags) = 0 AS cluster_has_untagged,
        f.is_named = 1 AS cluster_has_named,
        f.is_named = 0 AS cluster_has_unnamed,
        f.last_modified_s AS min_last_modified_s,
        f.last_modified_s AS max_last_modified_s,
        f.geometry_size_m AS min_size_m,
        f.geometry_size_m AS max_size_m,
        1 AS cell_count,
        1::bigint AS representative_rank
      FROM visible_points f
      WHERE f.cell_population <= 3
      UNION ALL
      SELECT
        f.*,
        BOOL_OR(f.has_image) OVER w_cluster AS cluster_has_image,
        BOOL_OR(cardinality(f.tags) = 0) OVER w_cluster AS cluster_has_untagged,
        BOOL_OR(f.is_named = 1) OVER w_cluster AS cluster_has_named,
        BOOL_OR(f.is_named = 0) OVER w_cluster AS cluster_has_unnamed,
        MIN(f.last_modified_s) OVER w_cluster AS min_last_modified_s,
        MAX(f.last_modified_s) OVER w_cluster AS max_last_modified_s,
        MIN(f.geometry_size_m) OVER w_cluster AS min_size_m,
        MAX(f.geometry_size_m) OVER w_cluster AS max_size_m,
        f.cell_population::int AS cell_count,
        ROW_NUMBER() OVER w_cluster AS representative_rank
      FROM scored_clusters f
      WINDOW w_cluster AS (
        PARTITION BY f.grid_x, f.grid_y
        ORDER BY
          f.quality_score DESC,
          f.is_named DESC,
          f.geometry_size_m DESC NULLS LAST,
          f.last_modified_s DESC NULLS LAST,
          f.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
      )
    )
    SELECT
      ST_AsMVTGeom(
        ST_Transform(f.center_coordinate, 3857),
        te.bounds,
        4096, 64, true
      ) AS mvt_geom,
      f.id,
      f.name,
      title.construction,
      array_to_json(f.tags)::text AS tags,
      f.first_tag,
      f.timeline_status,
      f.cluster_has_image AS has_image,
      EXISTS (SELECT 1 FROM overlays image WHERE image.project_id = f.id AND image.status = 'approved' AND image.kind = 'map') AS has_map_image,
      render.filename AS render_filename,
      f.is_named,
      f.cluster_has_untagged,
      f.cluster_has_named,
      f.cluster_has_unnamed,
      f.min_last_modified_s,
      f.max_last_modified_s,
      -- Keep exact tag matching for individuals too (e.g. rail must not match light_rail).
      CASE WHEN f.cell_count = 1 AND cardinality(f.tags) > 0
        THEN ',' || array_to_string(f.tags, ',') || ','
        ELSE ca.cluster_tags END AS cluster_tags,
      ca.cluster_statuses,
      ca.count_untagged,
      ca.count_building,
      ca.count_construction,
      ca.count_residential,
      ca.count_commercial,
      ca.count_retail,
      ca.count_office,
      ca.count_industrial,
      ca.count_tram,
      ca.count_rail,
      ca.count_bike,
      ca.count_light_rail,
      ca.count_park,
      ca.count_road,
      ca.count_subway,
      ca.count_pedestrian,
      ca.count_bus,
      ca.count_cable_car,
      ca.count_airport,
      ca.count_waterway,
      f.min_size_m,
      f.max_size_m,
      f.cell_count,
      (f.quality_score >= 150) AS is_high_quality
    FROM ranked_q f
    LEFT JOIN cluster_agg ca
      ON ca.grid_x = f.grid_x
      AND ca.grid_y = f.grid_y
      AND f.cell_count > 1
    LEFT JOIN LATERAL (
      SELECT p.construction
      FROM project_tile_data p
      WHERE p.id = f.id AND f.cell_count = 1 AND f.is_named = 0
      LIMIT 1
    ) title ON true
    LEFT JOIN LATERAL (
      SELECT image.filename
      FROM overlays image
      WHERE image.project_id = f.id AND image.status = 'approved' AND image.kind = 'render'
      ORDER BY image.updated_at DESC, image.id
      LIMIT 1
    ) render ON true
    CROSS JOIN tile_env te
    WHERE f.representative_rank = 1
  ) q
)
SELECT (
  (SELECT tile FROM shapes) ||
  (SELECT tile FROM footprints) ||
  (SELECT tile FROM retired_renders) ||
  (SELECT tile FROM points)
) AS tile;
