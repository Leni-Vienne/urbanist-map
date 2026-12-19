import { sql, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { projects } from "./schema";
import { PROJECT_COORDINATES, textArray } from "./helpers";

export const projectFilters = z.object({
  tags: z.array(z.string()).optional().default([]),
  includeUntagged: z.boolean().optional(),
  statuses: z.array(z.string()).optional().default([]),
  minSizeM: z.number().optional(),
  maxSizeM: z.number().optional(),
  modifiedAfterMs: z.number().optional(),
  modifiedBeforeMs: z.number().optional(),
  named: z.enum(["named", "unnamed"]).optional(),
  onlyWithImages: z.boolean().optional(),
});

export const projectModifiedAt = sql<Date>`COALESCE(${projects.externalLastModified}, ${projects.updatedAt})`;

export const projectListFields = {
  slug: projects.slug,
  name: sql<string | null>`nullif(trim(${projects.name}), '')`.as("name"),
  status: sql<typeof projects.$inferSelect.timelineStatus>`${projects.timelineStatus}`.as("status"),
  tag: sql<string | null>`${projects.tags}[1]`.as("tag"),
  ...PROJECT_COORDINATES,
};

export function previewImageId(projectId: SQL) {
  return sql`(SELECT preview.id FROM overlays AS preview
    WHERE preview.project_id = ${projectId} AND preview.status = 'approved'
    ORDER BY preview.updated_at DESC, preview.id DESC LIMIT 1)`;
}

export function indexedProjectConditions(
  input: z.infer<typeof projectFilters>,
): (SQL | undefined)[] {
  return [
    sql`${projects.inProjectIndex}`,
    input.onlyWithImages
      ? sql`${projects.id} IN (SELECT project_id FROM overlays WHERE status = 'approved')`
      : undefined,
    ...projectFilterConditions(input),
  ];
}

export function projectFilterConditions(input: z.infer<typeof projectFilters>): SQL[] {
  const conditions: SQL[] = [];

  const tagMatches: SQL[] = [];
  if (input.tags.length > 0) {
    tagMatches.push(sql`${projects.tags} && ${textArray(input.tags)}`);
  }
  if (input.includeUntagged) {
    tagMatches.push(sql`COALESCE(cardinality(${projects.tags}), 0) = 0`);
  }
  if (tagMatches.length > 0) {
    const combined = or(...tagMatches);
    if (combined) conditions.push(combined);
  }

  if (input.statuses.length > 0) {
    conditions.push(sql`${projects.timelineStatus} = ANY(${textArray(input.statuses)})`);
  }
  if (input.minSizeM !== undefined) {
    conditions.push(sql`${projects.geometrySizeM} >= ${input.minSizeM}`);
  }
  if (input.maxSizeM !== undefined) {
    conditions.push(sql`COALESCE(${projects.geometrySizeM}, 0) <= ${input.maxSizeM}`);
  }
  if (input.named === "named") {
    conditions.push(sql`NULLIF(BTRIM(${projects.name}), '') IS NOT NULL`);
  } else if (input.named === "unnamed") {
    conditions.push(sql`NULLIF(BTRIM(${projects.name}), '') IS NULL`);
  }

  if (input.modifiedAfterMs !== undefined) {
    conditions.push(sql`${projectModifiedAt} >= ${new Date(input.modifiedAfterMs)}`);
  }
  if (input.modifiedBeforeMs !== undefined) {
    conditions.push(sql`${projectModifiedAt} <= ${new Date(input.modifiedBeforeMs)}`);
  }
  return conditions;
}
