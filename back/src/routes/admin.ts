import { adminProcedure, router } from "../trpc";
import { projects, overlays, users } from "../db/schema";
import { desc, eq } from "drizzle-orm";
import { db } from "../database";
import { TRPCError } from "@trpc/server";
import * as z from "zod";
import { mapImageCaption } from "../db/helpers";

// Admin-only router for managing users and their content
// All endpoints require admin role

async function loadUserImages(userId: string) {
  return db
    .select({
      id: overlays.id,
      filename: overlays.filename,
      caption: mapImageCaption,
      status: overlays.status,
      createdAt: overlays.createdAt,
      projectId: overlays.projectId,
      projectName: projects.name,
    })
    .from(overlays)
    .leftJoin(projects, eq(overlays.projectId, projects.id))
    .where(eq(overlays.authorId, userId))
    .orderBy(desc(overlays.createdAt), desc(overlays.id));
}

export const adminRouter = router({
  adminGetUserContributions: adminProcedure
    .input(z.object({ userId: z.uuid() }))
    .query(async ({ input }) => {
      try {
        // Get user info
        const userInfo = await db
          .select({
            id: users.id,
            username: users.username,
            email: users.email,
            approvedCount: users.approvedCount,
            rejectedCount: users.rejectedCount,
            banned: users.banned,
          })
          .from(users)
          .where(eq(users.id, input.userId))
          .limit(1);

        const user = userInfo[0];

        if (!user) {
          throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
        }

        return { user, images: await loadUserImages(input.userId) };
      } catch (error) {
        console.error("Error fetching user contributions:", error);
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to fetch user contributions",
        });
      }
    }),
});
