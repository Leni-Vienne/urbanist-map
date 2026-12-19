import { and, eq, type SQL } from "drizzle-orm";
import { db } from "../database";
import { projects, importSources, deletedProjects } from "./schema";
import { IMPORT_SOURCE_COLUMNS, PROJECT_COLUMNS, publicProjectCondition } from "./helpers";
import { boundaryPathSql } from "./projectLocation";

export async function getProjectDetail(condition: SQL) {
  const [row] = await db
    .select({
      ...PROJECT_COLUMNS,
      boundaryPath: boundaryPathSql("en", true),
      slug: projects.slug,
      importSource: IMPORT_SOURCE_COLUMNS,
      indexable: projects.indexable,
    })
    .from(projects)
    .innerJoin(importSources, eq(importSources.id, projects.importSourceId))
    .where(and(condition, publicProjectCondition()))
    .limit(1);

  if (!row) return null;
  const { indexable, ...project } = row;
  return { project, indexable };
}

export async function getProjectBySlug(slug: string) {
  const live = await getProjectDetail(eq(projects.slug, slug));
  if (live) {
    return {
      status: "ok",
      result: { found: true, project: live.project },
      indexable: live.indexable,
    } as const;
  }

  const [gone] = await db
    .select({ lat: deletedProjects.lat, lng: deletedProjects.lng, status: deletedProjects.status })
    .from(deletedProjects)
    .where(eq(deletedProjects.slug, slug))
    .limit(1);

  if (gone) {
    return {
      status: "gone",
      result: { found: false, gone: true, lat: gone.lat, lng: gone.lng },
      projectStatus: gone.status,
    } as const;
  }
  return { status: "not_found", result: { found: false, gone: false } } as const;
}
