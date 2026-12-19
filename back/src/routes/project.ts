import * as explore from "../services/explore";
import { publicProcedure, loggedInProcedure, router } from "../trpc";
import * as z from "zod"; // Smaller bundle compared to 'import { z } from 'zod';
import { projects } from "../db/schema";
import { eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { db } from "../database";
import { buildProjectWithLocationQuery } from "../db/helpers";
import { getProjectDetail, getProjectBySlug } from "../db/projectDetail";
import { getContributionImages } from "../services/contributions";

function requestLanguageCode(acceptLanguage: string | undefined): string {
  const language = acceptLanguage?.split(",")[0]?.split(";")[0]?.trim().split("-")[0];
  return language && /^[a-z]{2,3}$/i.test(language) ? language.toLowerCase() : "en";
}

export const projectRouter = router({
  list: publicProcedure
    .input(explore.pageSchema)
    .query(({ input }) => explore.getPage("projects", input)),
  count: publicProcedure.input(explore.filters).query(({ input }) => explore.countProjects(input)),
  // Get a project by ID (used by vector tile click handler).
  getById: publicProcedure.input(z.object({ id: z.uuid() })).query(async ({ input }) => {
    try {
      const detail = await getProjectDetail(eq(projects.id, input.id));
      return detail?.project ?? null;
    } catch (error) {
      console.error("Error fetching project by id:", error);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to fetch project" });
    }
  }),

  // A removed project's slug still resolves to its last known map location.
  getBySlug: publicProcedure.input(z.object({ slug: z.string() })).query(async ({ input }) => {
    try {
      const { result } = await getProjectBySlug(input.slug);
      return result;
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
