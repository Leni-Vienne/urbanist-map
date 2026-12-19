import * as explore from "../services/explore";
import { publicProcedure, loggedInProcedure, router, TRPCError } from "../trpc";
import * as z from "zod";
import { overlays, projects } from "../db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "../database";
import { PROJECT_PREVIEW } from "../db/helpers";
import { overlayCornersJsonSql } from "../db/geometry";
import { deleteLocalImages } from "../lib/imageCleanup";
import { deleteUnclaimedImage } from "../services/cleanupService";

export const overlayRouter = router({
  list: publicProcedure
    .input(explore.pageSchema)
    .query(({ input }) => explore.getPage("images", input)),
  published: publicProcedure.query(async () => {
    const rows = await db
      .select({
        id: overlays.id,
        projectId: overlays.projectId,
        version: overlays.version,
        filename: overlays.filename,
        kind: overlays.kind,
        caption: overlays.caption,
        corners: overlayCornersJsonSql(overlays.corners),
        project: PROJECT_PREVIEW,
      })
      .from(overlays)
      .innerJoin(projects, eq(projects.id, overlays.projectId))
      .where(eq(overlays.status, "approved"))
      .orderBy(overlays.createdAt, overlays.id);

    const images = [];
    for (const { kind, caption, corners, project, ...row } of rows) {
      const status = "approved" as const;
      images.push(
        kind === "map"
          ? { ...row, kind, status, caption, corners, project }
          : { ...row, kind, status },
      );
    }
    return images;
  }),

  // Delete overlay (only pending overlays can be deleted by their owner)
  deleteOverlay: loggedInProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ input, ctx }) => {
      try {
        const userId = ctx.user.id;

        // Get overlay to check permissions and status
        const overlay = await db
          .select({
            id: overlays.id,
            authorId: overlays.authorId,
            status: overlays.status,
            filename: overlays.filename,
          })
          .from(overlays)
          .where(eq(overlays.id, input.id))
          .limit(1);

        const overlayToDelete = overlay[0];

        if (!overlayToDelete) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Overlay not found" });
        }

        // Only owner can delete their own overlay
        if (overlayToDelete.authorId !== userId) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Not authorized to delete this overlay",
          });
        }

        // Only pending overlays can be deleted
        if (overlayToDelete.status !== "pending") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Can only delete pending overlays",
          });
        }

        const deletedOverlays = await db
          .delete(overlays)
          .where(
            and(
              eq(overlays.id, input.id),
              eq(overlays.authorId, userId),
              eq(overlays.status, "pending"),
            ),
          )
          .returning({ filename: overlays.filename });

        const deletedOverlay = deletedOverlays[0];
        if (!deletedOverlay) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Overlay status changed while it was being deleted",
          });
        }

        try {
          await deleteUnclaimedImage(deletedOverlay.filename, deleteLocalImages);
        } catch (error) {
          console.error(`Failed to delete images for overlay ${input.id}:`, error);
          // Log to orphaned files but don't fail the deletion
        }
      } catch (error) {
        console.error("Error deleting overlay:", error);
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to delete overlay" });
      }
    }),
});
