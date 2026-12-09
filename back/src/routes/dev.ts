import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../database";
import { jsonObjectSql } from "../db/jsonObject";

// Tag-coverage queries for console exploration, not used by the app.
export const devApp = new Hono();

const MAX_POINTS = 5000;

devApp.get("/projects-by-property", async (c) => {
  const key = c.req.query("key")?.trim();
  if (!key) return c.json({ error: "Missing key" }, 400);

  const value = c.req.query("value")?.trim() || null;
  const requestedLimit = Number(c.req.query("limit"));
  const limit =
    Number.isInteger(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, MAX_POINTS)
      : MAX_POINTS;

  const properties = jsonObjectSql(sql`projects.external_properties`);
  const valueCondition = value === null ? sql`` : sql`AND (p.properties ->> ${key}) = ${value}`;

  try {
    const rows = await db.execute<{
      id: string;
      slug: string;
      name: string | null;
      lng: number;
      lat: number;
      value: string | null;
    }>(sql`
      SELECT
        projects.id,
        projects.slug,
        projects.name,
        ST_X(projects.center_coordinate) AS lng,
        ST_Y(projects.center_coordinate) AS lat,
        p.properties ->> ${key} AS value
      FROM projects
      CROSS JOIN LATERAL (SELECT ${properties} AS properties) p
      WHERE jsonb_exists(p.properties, ${key})
        ${valueCondition}
        AND projects.center_coordinate IS NOT NULL
      LIMIT ${limit}
    `);

    return c.json({
      type: "FeatureCollection",
      features: rows.map((row) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [Number(row.lng), Number(row.lat)] },
        properties: {
          id: row.id,
          slug: row.slug,
          name: row.name,
          value: row.value,
        },
      })),
      meta: { key, value, count: rows.length, limit, truncated: rows.length === limit },
    });
  } catch (error) {
    console.error("Dev property query failed:", error);
    return c.json({ error: "Query failed" }, 500);
  }
});
