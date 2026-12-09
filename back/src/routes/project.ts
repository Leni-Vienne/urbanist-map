import { publicProcedure, loggedInProcedure, router } from "../trpc";
import * as z from "zod"; // Smaller bundle compared to 'import { z } from 'zod';
import { projects, overlays, importSources, deletedProjects } from "../db/schema";
import { eq, and, inArray, desc, type SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { db } from "../database";
import {
  buildProjectWithLocationQuery,
  PROJECT_COLUMNS,
  IMPORT_SOURCE_COLUMNS,
  publicProjectCondition,
} from "../db/helpers";
import { boundaryPathSql } from "../db/projectLocation";
import { getContributionImages } from "../services/contributions";
import { overlayCornersJsonSql } from "../db/geometry";

function requestLanguageCode(acceptLanguage: string | undefined): string {
  const language = acceptLanguage?.split(",")[0]?.split(";")[0]?.trim().split("-")[0];
  return language && /^[a-z]{2,3}$/i.test(language) ? language.toLowerCase() : "en";
}

async function getProjectDetail(condition: SQL) {
  const [project] = await db
    .select({
      ...PROJECT_COLUMNS,
      boundaryPath: boundaryPathSql(),
      slug: projects.slug,
      importSource: IMPORT_SOURCE_COLUMNS,
    })
    .from(projects)
    .innerJoin(importSources, eq(importSources.id, projects.importSourceId))
    .where(and(condition, publicProjectCondition()))
    .limit(1);

  if (!project) return null;

  return { ...project, ...(await getProjectImages(project.id)) };
}

async function getProjectImages(projectId: string) {
  const [renderRows, mapOverlays] = await Promise.all([
    db
      .select({
        id: overlays.id,
        filename: overlays.filename,
        status: overlays.status,
        version: overlays.version,
      })
      .from(overlays)
      .where(
        and(
          eq(overlays.projectId, projectId),
          eq(overlays.kind, "render"),
          eq(overlays.status, "approved"),
        ),
      )
      .orderBy(desc(overlays.updatedAt), overlays.id)
      .limit(1),
    db
      .select({
        id: overlays.id,
        filename: overlays.filename,
        caption: overlays.caption,
        version: overlays.version,
        corners: overlayCornersJsonSql(overlays.corners),
      })
      .from(overlays)
      .where(
        and(
          eq(overlays.projectId, projectId),
          eq(overlays.kind, "map"),
          eq(overlays.status, "approved"),
        ),
      )
      .orderBy(overlays.createdAt, overlays.id),
  ]);

  return { render: renderRows[0] ?? null, mapOverlays };
}

export const projectRouter = router({
  // Get a project by ID (used by vector tile click handler).
  getById: publicProcedure.input(z.object({ id: z.uuid() })).query(async ({ input }) => {
    try {
      return await getProjectDetail(eq(projects.id, input.id));
    } catch (error) {
      console.error("Error fetching project by id:", error);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to fetch project" });
    }
  }),

  // A removed project's slug still resolves to its last known map location.
  getBySlug: publicProcedure.input(z.object({ slug: z.string() })).query(async ({ input }) => {
    try {
      const project = await getProjectDetail(eq(projects.slug, input.slug));
      if (project) {
        return {
          found: true as const,
          project,
        };
      }

      const tombstones = await db
        .select({
          lat: deletedProjects.lat,
          lng: deletedProjects.lng,
        })
        .from(deletedProjects)
        .where(eq(deletedProjects.slug, input.slug))
        .limit(1);

      const tombstone = tombstones[0];
      if (tombstone) {
        return {
          found: false as const,
          gone: true as const,
          lat: tombstone.lat,
          lng: tombstone.lng,
        };
      }

      return { found: false as const, gone: false as const };
    } catch (error) {
      console.error("Error fetching project by slug:", error);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to fetch project" });
    }
  }),

  getUsersContributions: loggedInProcedure.query(async ({ ctx }) => {
    try {
      const requestLanguage = requestLanguageCode(ctx.hono.req.header("Accept-Language"));
      return await db.transaction(
        async (tx) => {
          const imagesById = await getContributionImages(tx, ctx.user.id);
          const projectIds = new Set(Object.values(imagesById).map((image) => image.projectId));
          const rows =
            projectIds.size > 0
              ? await buildProjectWithLocationQuery(tx, requestLanguage).where(
                  inArray(projects.id, [...projectIds]),
                )
              : [];
          const projectsById = Object.fromEntries(rows.map((project) => [project.id, project]));
          return { projectsById, imagesById };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    } catch (error) {
      console.error("Error fetching all projects:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to fetch all projects",
      });
    }
  }),
});
