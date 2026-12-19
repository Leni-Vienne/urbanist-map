import { sql, type SQL } from "drizzle-orm";
import type { BoundaryPathEntry } from "@shared/types/boundary";

// French is always available to the client. English travels separately as nameEn.
export function boundaryPathSql(
  requestLanguage = "en",
  withPlaces = false,
): SQL<BoundaryPathEntry[]> {
  const locales = new Set(["fr"]);
  if (requestLanguage !== "en") locales.add(requestLanguage);

  // The depth limit bounds malformed parent chains, including cycles.
  return sql`(
    WITH RECURSIVE chain AS (
      (
        SELECT osm_id, parent_id, name, name_en, names, admin_level, 1 AS depth
        FROM admin_boundaries
        WHERE ST_Covers(geom, "projects"."center_coordinate")
        ORDER BY admin_level DESC, osm_id
        LIMIT 1
      )
      UNION ALL
      SELECT b.osm_id, b.parent_id, b.name, b.name_en, b.names, b.admin_level, c.depth + 1
      FROM admin_boundaries b
      JOIN chain c ON b.osm_id = c.parent_id
      WHERE c.depth < 12
    )
    SELECT COALESCE(json_agg(
      json_build_object(
        ${withPlaces ? sql`'placeSlug', (SELECT d.slug FROM place_directory d WHERE d.osm_id = chain.osm_id),` : sql``}
        'name', name, 'nameEn', name_en, 'names', (
        SELECT json_object_agg(n.key, n.value)
        FROM jsonb_each_text(names) AS n
        WHERE n.key IN (${sql.join(
          [...locales].map((locale) => sql`${locale}`),
          sql`, `,
        )})
      ), 'adminLevel', admin_level)
      ORDER BY admin_level DESC
    ), '[]'::json)
    FROM chain
  )`;
}
