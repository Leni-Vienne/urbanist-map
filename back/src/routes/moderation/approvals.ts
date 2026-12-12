import { moderatorProcedure } from "../../trpc";
import { supportedOverlayChange } from "../../db/changeRequests";
import { projects, overlays, changeRequests, users } from "../../db/schema";
import { and, eq, sql, ne } from "drizzle-orm";
import { db, type DatabaseExecutor, type Transaction } from "../../database";
import { TRPCError } from "@trpc/server";
import { copyImageToR2, removePublishedLocalCopies } from "../../services/imagePublication";
import { captureProjectMapState } from "../../db/projectMapState";
import { reconcileProjectChanges } from "../../services/projectEffects";
import * as z from "zod";

// A moderation attempt that lost a race (row gone, version moved, already processed). Thrown
// rather than returned so the enclosing transaction rolls back instead of committing.
class ModerationConflictError extends Error {
  public override name = "ModerationConflictError";
}

async function incrementApprovedCount(tx: Transaction, userId: string | null): Promise<void> {
  if (!userId) return;
  await tx
    .update(users)
    .set({ approvedCount: sql`${users.approvedCount} + 1` })
    .where(eq(users.id, userId));
}

async function incrementRejectedCount(tx: Transaction, userId: string | null): Promise<void> {
  if (!userId) return;
  await tx
    .update(users)
    .set({ rejectedCount: sql`${users.rejectedCount} + 1` })
    .where(eq(users.id, userId));
}

// Schema for version-aware approval to prevent race conditions
const setApprovalStatusWithVersionSchema = z.object({
  id: z.uuid(),
  expectedVersion: z.number().int(),
  status: z.enum(["approved", "rejected"]),
  rejectionReason: z.string().max(500).optional(),
});

export const approvalProcedures = {
  setOverlayApprovalStatusWithVersion: moderatorProcedure
    .input(setApprovalStatusWithVersionSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const pendingOverlay = await getOverlayForModeration(db, input.id, input.expectedVersion);
        const publishToR2 = input.status === "approved" && process.env.NODE_ENV === "production";
        if (publishToR2) await copyImageToR2(pendingOverlay.filename);

        const approval = await db.transaction(async (tx) => {
          const [parent] = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.id, pendingOverlay.projectId))
            .for("update");
          if (!parent) throw new ModerationConflictError("Project no longer exists");
          const overlay = await getOverlayForModeration(tx, input.id, input.expectedVersion);
          if (overlay.filename !== pendingOverlay.filename || overlay.projectId !== parent.id) {
            throw new ModerationConflictError("Image changed while it was being reviewed");
          }
          if (input.status === "rejected") {
            await rejectOverlay(
              tx,
              input.id,
              input.expectedVersion,
              overlay.authorId,
              input.rejectionReason,
            );
            return { overlay, before: null, replaced: [] };
          }
          const before = await captureProjectMapState(tx, [overlay.projectId]);
          const replaced = await retirePreviousImages(tx, overlay, input.id, ctx.user.id);
          await approveOverlay(tx, input.id, input.expectedVersion, overlay.authorId);

          return { overlay, before, replaced };
        });

        if (publishToR2) await removePublishedLocalCopies(approval.overlay.filename);

        if (approval.before) await reconcileProjectChanges(approval.before);

        return { success: true as const, replaced: approval.replaced };
      } catch (error) {
        if (error instanceof ModerationConflictError) {
          return { success: false as const };
        }
        if (error instanceof TRPCError) throw error;

        console.error("Error updating overlay status with version:", error);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to update overlay status",
        });
      }
    }),
};

async function getOverlayForModeration(
  executor: DatabaseExecutor,
  overlayId: string,
  expectedVersion: number,
) {
  const rows = await executor
    .select({
      filename: overlays.filename,
      kind: overlays.kind,
      replacesOverlayId: overlays.replacesOverlayId,
      authorId: overlays.authorId,
      projectId: overlays.projectId,
    })
    .from(overlays)
    .innerJoin(projects, eq(projects.id, overlays.projectId))
    .where(
      and(
        eq(overlays.id, overlayId),
        eq(overlays.status, "pending"),
        eq(overlays.version, expectedVersion),
      ),
    )
    .limit(1);

  const overlay = rows[0];
  if (!overlay) {
    throw new ModerationConflictError("Overlay gone, version moved, or already processed");
  }

  return overlay;
}

async function rejectOverlay(
  tx: Transaction,
  overlayId: string,
  expectedVersion: number,
  authorId: string | null,
  rejectionReason?: string,
): Promise<void> {
  const result = await tx
    .update(overlays)
    .set({
      status: "rejected",
      version: sql`${overlays.version} + 1`,
      rejectionReason: rejectionReason ?? null,
    })
    .where(
      and(
        eq(overlays.id, overlayId),
        eq(overlays.version, expectedVersion),
        eq(overlays.status, "pending"),
      ),
    )
    .returning({ id: overlays.id });

  if (result.length === 0) {
    throw new ModerationConflictError("Version mismatch or already processed");
  }

  await incrementRejectedCount(tx, authorId);
}

async function retirePreviousImages(
  tx: Transaction,
  overlay: Awaited<ReturnType<typeof getOverlayForModeration>>,
  newOverlayId: string,
  moderatorId: string,
) {
  const { projectId, kind } = overlay;
  const originalId = kind === "map" ? overlay.replacesOverlayId : null;
  if (kind === "map" && !originalId) return [];

  const replaced = await tx
    .update(overlays)
    .set({
      status: "replaced",
      replacedByOverlayId: newOverlayId,
      version: sql`${overlays.version} + 1`,
    })
    .where(
      and(
        eq(overlays.projectId, projectId),
        eq(overlays.kind, kind),
        eq(overlays.status, "approved"),
        originalId ? eq(overlays.id, originalId) : undefined,
      ),
    )
    .returning({
      id: overlays.id,
      kind: overlays.kind,
      status: overlays.status,
      projectId: overlays.projectId,
      filename: overlays.filename,
      caption: overlays.caption,
      version: overlays.version,
      updatedAt: overlays.updatedAt,
      createdAt: overlays.createdAt,
      authorId: overlays.authorId,
    });
  if (!originalId) return replaced;
  if (replaced.length === 0) {
    throw new ModerationConflictError(
      "Original overlay is not an approved overlay from the same project",
    );
  }

  await tx
    .update(changeRequests)
    .set({
      status: "conflicted",
      resolvedAt: new Date(),
      resolvedBy: moderatorId,
    })
    .where(
      and(
        supportedOverlayChange,
        eq(changeRequests.entityId, originalId),
        eq(changeRequests.status, "pending"),
      ),
    );

  const competingReplacements = await tx
    .update(overlays)
    .set({ status: "rejected", version: sql`${overlays.version} + 1` })
    .where(
      and(
        eq(overlays.replacesOverlayId, originalId),
        eq(overlays.projectId, projectId),
        eq(overlays.status, "pending"),
        ne(overlays.id, newOverlayId),
      ),
    )
    .returning({ authorId: overlays.authorId });
  for (const competing of competingReplacements) {
    await incrementRejectedCount(tx, competing.authorId);
  }
  return replaced;
}

async function approveOverlay(
  tx: Transaction,
  overlayId: string,
  expectedVersion: number,
  authorId: string | null,
): Promise<void> {
  // The version + status guard belongs in the UPDATE itself: a preceding SELECT wouldn't lock the
  // row, so two concurrent approvals could both pass it and apply the side effects twice.
  const result = await tx
    .update(overlays)
    .set({
      status: "approved",
      version: sql`${overlays.version} + 1`,
      replacesOverlayId: null,
    })
    .where(
      and(
        eq(overlays.id, overlayId),
        eq(overlays.version, expectedVersion),
        eq(overlays.status, "pending"),
      ),
    )
    .returning({ projectId: overlays.projectId });

  const approvedOverlay = result[0];
  if (!approvedOverlay) {
    throw new ModerationConflictError("Version mismatch or already processed");
  }

  await tx
    .update(projects)
    .set({ updatedAt: new Date() })
    .where(eq(projects.id, approvedOverlay.projectId));

  await incrementApprovedCount(tx, authorId);
}
