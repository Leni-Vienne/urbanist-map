import { moderatorProcedure, loggedInProcedure, router } from "../trpc";
import * as z from "zod"; // Smaller bundle compared to 'import { z } from 'zod';
import { projects, overlays, changeRequests, changeHistory, users } from "../db/schema";
import { eq, and, inArray, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { overlayChangeFieldSchema, type OverlayFieldName } from "@shared/validation/schemas";
import { projectValuesEqual } from "@shared/projectValues";
import { OVERLAY_COLUMNS } from "../db/helpers";
import { db, type Transaction } from "../database";
import { supportedOverlayChange } from "../db/changeRequests";
import { overlayGeometryValues } from "../db/geometry";
import { captureProjectMapState } from "../db/projectMapState";
import { reconcileProjectChanges } from "../services/projectEffects";

const approveChangeRequestSchema = z.object({
  changeRequestIds: z.array(z.uuid()),
});

const rejectChangeRequestSchema = z.object({
  changeRequestIds: z.array(z.uuid()),
});

type PendingChange = Omit<typeof changeRequests.$inferSelect, "fieldName"> & {
  fieldName: OverlayFieldName;
};

async function lockChangeTargets(
  tx: Transaction,
  changes: Pick<typeof changeRequests.$inferSelect, "entityId">[],
) {
  // Lock parents before images and requests, as submission and image approval do.
  const overlayIds = [...new Set(changes.map(({ entityId }) => entityId))];
  const parents =
    overlayIds.length > 0
      ? await tx
          .select({ projectId: overlays.projectId })
          .from(overlays)
          .where(inArray(overlays.id, overlayIds))
      : [];
  const projectIds = [...new Set(parents.map((parent) => parent.projectId))];
  const projectRows =
    projectIds.length > 0
      ? await tx
          .select({ id: projects.id })
          .from(projects)
          .where(inArray(projects.id, projectIds))
          .orderBy(projects.id)
          .for("update")
      : [];
  const overlayRows =
    overlayIds.length > 0
      ? await tx
          .select(OVERLAY_COLUMNS)
          .from(overlays)
          .where(inArray(overlays.id, overlayIds))
          .orderBy(overlays.id)
          .for("update")
      : [];
  return { projectRows, overlayRows, projectIds, overlayIds };
}

async function applyChangeGroup(
  tx: Transaction,
  group: PendingChange[],
  targets: Awaited<ReturnType<typeof lockChangeTargets>>,
) {
  const { projectRows, overlayRows } = targets;
  const first = group[0];
  if (!first) return;
  const target = overlayRows.find(function matches(row) {
    return row.id === first.entityId;
  });
  if (
    !target ||
    !projectRows.some((project) => project.id === target.projectId) ||
    target.status !== "approved"
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Contribution is no longer approved",
    });
  }
  if (target.kind !== "map") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Renders do not have editable fields" });
  }
  if (
    group.some(function changed(change) {
      return !projectValuesEqual(target[change.fieldName] ?? null, change.oldValue ?? null);
    })
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "The image changed since this suggestion was submitted",
    });
  }
  if (new Set(group.map((c) => c.fieldName)).size !== group.length) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose only one suggestion for each field",
    });
  }
  const data = {};
  for (const change of group) {
    Object.assign(
      data,
      change.fieldName === "corners"
        ? overlayGeometryValues(change.newValue)
        : { caption: change.newValue },
    );
  }
  const updated = await tx
    .update(overlays)
    .set({ ...data, version: sql`${overlays.version} + 1` })
    .where(eq(overlays.id, first.entityId))
    .returning({ id: overlays.id });
  if (updated.length !== 1)
    throw new TRPCError({ code: "CONFLICT", message: "Contribution no longer exists" });
}

export const changesRouter = router({
  deleteChangeRequest: loggedInProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ input, ctx }) => {
      try {
        const [deleted] = await db
          .delete(changeRequests)
          .where(
            and(
              eq(changeRequests.id, input.id),
              supportedOverlayChange,
              eq(changeRequests.requestedBy, ctx.user.id),
              inArray(changeRequests.status, ["pending", "conflicted"]),
            ),
          )
          .returning({ id: changeRequests.id });
        if (!deleted) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This suggestion is no longer open or does not belong to you",
          });
        }
      } catch (error) {
        console.error("Error deleting change request:", error);
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete change request",
        });
      }
    }),

  approveChangeRequests: moderatorProcedure
    .input(approveChangeRequestSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        if (input.changeRequestIds.length === 0) return { projectIds: [], overlayIds: [] };

        const result = await db.transaction(async (tx) => {
          const requestRows = await tx
            .select()
            .from(changeRequests)
            .where(
              and(
                inArray(changeRequests.id, input.changeRequestIds),
                eq(changeRequests.status, "pending"),
                supportedOverlayChange,
              ),
            )
            .orderBy(changeRequests.id);
          const changes = requestRows.map((change) => ({
            ...change,
            fieldName: overlayChangeFieldSchema.parse(change.fieldName),
          }));
          if (changes.length !== new Set(input.changeRequestIds).size) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "A change request was already resolved",
            });
          }

          const targets = await lockChangeTargets(tx, changes);
          const { projectIds, overlayIds } = targets;
          const groups = new Map<string, typeof changes>();
          for (const change of changes) {
            const key = change.entityId;
            const group = groups.get(key) ?? [];
            group.push(change);
            groups.set(key, group);
          }

          const before = await captureProjectMapState(tx, projectIds);
          for (const group of groups.values()) await applyChangeGroup(tx, group, targets);

          // Claim the same target that was validated above. Relinking may have moved a request
          // while this transaction waited for its former parent; that must roll the batch back.
          for (const change of changes) {
            const [claimed] = await tx
              .update(changeRequests)
              .set({ status: "approved", resolvedAt: new Date(), resolvedBy: ctx.user.id })
              .where(
                and(
                  eq(changeRequests.id, change.id),
                  eq(changeRequests.entityId, change.entityId),
                  eq(changeRequests.status, "pending"),
                ),
              )
              .returning({ id: changeRequests.id });
            if (!claimed)
              throw new TRPCError({
                code: "CONFLICT",
                message: "A change request was moved or already resolved",
              });
            await tx
              .update(changeRequests)
              .set({ status: "conflicted", resolvedAt: new Date(), resolvedBy: ctx.user.id })
              .where(
                and(
                  eq(changeRequests.entityType, change.entityType),
                  eq(changeRequests.entityId, change.entityId),
                  eq(changeRequests.fieldName, change.fieldName),
                  eq(changeRequests.status, "pending"),
                ),
              );
          }
          await tx.insert(changeHistory).values(
            changes.map((change) => ({
              changeRequestId: change.id,
              entityType: change.entityType,
              entityId: change.entityId,
              fieldName: change.fieldName,
              oldValue: change.oldValue,
              newValue: change.newValue,
              changedBy: change.requestedBy,
              approvedBy: ctx.user.id,
            })),
          );
          const counts = new Map<string, number>();
          for (const change of changes) {
            if (change.requestedBy)
              counts.set(change.requestedBy, (counts.get(change.requestedBy) ?? 0) + 1);
          }
          for (const [userId, count] of [...counts].toSorted(([a], [b]) => a.localeCompare(b))) {
            await tx
              .update(users)
              .set({ approvedCount: sql`${users.approvedCount} + ${count}` })
              .where(eq(users.id, userId));
          }
          return { before, projectIds, overlayIds };
        });

        await reconcileProjectChanges(result.before);
        return { projectIds: result.projectIds, overlayIds: result.overlayIds };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error("Error approving change requests:", error);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to approve change requests",
        });
      }
    }),

  rejectChangeRequests: moderatorProcedure
    .input(rejectChangeRequestSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        if (input.changeRequestIds.length === 0) return;

        await db.transaction(async (tx) => {
          const pending = await tx
            .select({ entityId: changeRequests.entityId })
            .from(changeRequests)
            .where(
              and(
                inArray(changeRequests.id, input.changeRequestIds),
                eq(changeRequests.status, "pending"),
                supportedOverlayChange,
              ),
            );
          await lockChangeTargets(tx, pending);
          // Mark changes as rejected instead of deleting (for audit trail)
          const rejectedChanges = await tx
            .update(changeRequests)
            .set({
              status: "rejected",
              resolvedAt: new Date(),
              resolvedBy: ctx.user.id,
            })
            .where(
              and(
                inArray(changeRequests.id, input.changeRequestIds),
                eq(changeRequests.status, "pending"),
                supportedOverlayChange,
              ),
            )
            .returning({ requestedBy: changeRequests.requestedBy });

          if (rejectedChanges.length !== new Set(input.changeRequestIds).size) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "A change request was already resolved",
            });
          }

          // Increment rejection count for each requester
          for (const change of rejectedChanges) {
            if (change.requestedBy) {
              await tx
                .update(users)
                .set({ rejectedCount: sql`${users.rejectedCount} + 1` })
                .where(eq(users.id, change.requestedBy));
            }
          }
        });
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error("Error rejecting change requests:", error);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to reject change requests",
        });
      }
    }),
});
