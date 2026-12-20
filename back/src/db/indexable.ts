import { sql } from "drizzle-orm";
import type { Database } from "../database";
import { jsonObjectSql } from "./jsonObject";

// Minimal shape both the app's shared and import script's Drizzle clients satisfy.
type SqlExecutor = Pick<Database, "execute">;

function indexableExpr(): ReturnType<typeof sql> {
  const properties = jsonObjectSql(sql`projects.external_properties`);
  return sql`COALESCE((
    projects.in_project_index
    AND NULLIF(BTRIM(projects.name), '') IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM overlays o
        WHERE o.project_id = projects.id AND o.status = 'approved'
      )
      OR NULLIF(BTRIM(${properties}->>'wikidata'), '') IS NOT NULL
      OR NULLIF(BTRIM(${properties}->>'image'), '') IS NOT NULL
      OR (
        ${properties}->>'website' ~* '^https?://[^/[:space:]]+/[^[:space:]]+'
        AND (
          length(trim(${properties}->>'description')) >= 80
          OR (
            ${properties}->>'opening_date' ~ '^20[0-9]{2}(-[0-9]{2}(-[0-9]{2})?)?$'
            AND pg_input_is_valid(rpad(${properties}->>'opening_date', 10, '-01-01'), 'date')
          )
        )
      )
    )
  ), false)`;
}

// Recompute indexable for every project in one pass. Cheap to run after the daily OSM import (the
// only moment the whole table churns). Best-effort: never throws, so it can't fail the import.
export async function refreshAllIndexable(executor: SqlExecutor): Promise<void> {
  try {
    await executor.execute(sql`
      UPDATE projects
      SET indexable = ${indexableExpr()}
      WHERE indexable IS DISTINCT FROM ${indexableExpr()}
    `);
  } catch (error) {
    console.error("Failed to refresh indexable flags (non-fatal):", error);
  }
}

// Recompute indexable after app mutations (approval, edits, re-linking, deletion of images), so a
// page becomes (de-)indexable immediately rather than waiting for the daily import pass.
export async function refreshProjectIndexable(db: SqlExecutor, projectId: string): Promise<void> {
  try {
    await db.execute(sql`
      UPDATE projects
      SET indexable = ${indexableExpr()}
      WHERE projects.id = ${projectId}::uuid
        AND indexable IS DISTINCT FROM ${indexableExpr()}
    `);
  } catch (error) {
    console.error(`Failed to refresh indexable for project ${projectId} (non-fatal):`, error);
  }
}
