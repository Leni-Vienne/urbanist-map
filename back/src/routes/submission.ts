import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { submissionBatchSchema, type SubmissionBatchInput } from "@shared/validation/schemas";
import { calculateCentroidFromCorners } from "@shared/overlayValidation";
import { db, type Transaction } from "../database";
import {
  archivedProjectImages,
  changeRequests,
  overlays,
  projects,
  uploadedFiles,
} from "../db/schema";
import { isUserBlocked, PROJECT_COORDINATES } from "../db/helpers";
import { overlayCornersJsonSql, overlayGeometryValues } from "../db/geometry";
import { getThumbnailFilename, localUploadPath } from "../lib/storage";
import * as rateLimit from "../lib/rateLimit";
import { notifyNewSubmission } from "../services/discordNotifier";
import { getSubmissionReceipt } from "../services/submissionReceipt";
import {
  classifySubmission,
  type ClassifiedChangeRequest,
  type SubmissionPlan,
} from "../services/submissionPolicy";
import { loggedInProcedure, router, TRPCError } from "../trpc";
import { getClientIp } from "../utils/ip";
import type { SessionUser } from "../lib/types";

const MAX_PENDING_CONTRIBUTIONS = 50;
const MAX_TOTAL_CONTRIBUTIONS = 2000;

const OVERLAY_SUBMISSION_COLUMNS = {
  id: overlays.id,
  status: overlays.status,
  authorId: overlays.authorId,
  filename: overlays.filename,
  caption: overlays.caption,
  kind: overlays.kind,
  projectId: overlays.projectId,
  corners: overlayCornersJsonSql(overlays.corners),
  lat: sql<number>`ST_Y(${overlays.centroid})`,
  lng: sql<number>`ST_X(${overlays.centroid})`,
} as const;

async function loadSubmissionState(tx: Transaction, input: SubmissionBatchInput, userId: string) {
  const submittedOverlayIds = [
    ...input.overlays.map((overlay) => overlay.id),
    ...(input.render ? [input.render.id] : []),
  ];
  const existingProjectRows = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .limit(1)
    .for("update");
  const existingOverlayRows =
    submittedOverlayIds.length > 0
      ? await tx
          .select(OVERLAY_SUBMISSION_COLUMNS)
          .from(overlays)
          .where(inArray(overlays.id, submittedOverlayIds))
          .orderBy(overlays.id)
          .for("update")
      : [];
  const existingProject = existingProjectRows[0];
  const existingOverlays = new Map(existingOverlayRows.map((row) => [row.id, row]));

  const [counts] = await tx
    .select({
      pending: sql<number>`count(*) FILTER (WHERE ${overlays.status} = 'pending')::int`,
      total: sql<number>`count(*) FILTER (WHERE ${overlays.status} IN ('approved', 'pending'))::int`,
    })
    .from(overlays)
    .where(eq(overlays.authorId, userId));
  return {
    existingProject,
    existingOverlays,
    currentPending: counts?.pending ?? 0,
    currentTotal: counts?.total ?? 0,
  };
}

type Notification = Parameters<typeof notifyNewSubmission>[0];
type SubmissionState = Awaited<ReturnType<typeof loadSubmissionState>>;

function validateContributionLimits(
  input: SubmissionBatchInput,
  plan: SubmissionPlan,
  state: SubmissionState,
): void {
  const statuses = [];
  for (const overlay of plan.overlays) {
    statuses.push(state.existingOverlays.get(overlay.id)?.status);
  }
  if (input.render) statuses.push(state.existingOverlays.get(input.render.id)?.status);

  let pendingAdditions = 0;
  let totalAdditions = 0;
  for (const status of statuses) {
    if (status !== "pending") pendingAdditions += 1;
    if (status !== "pending" && status !== "approved") totalAdditions += 1;
  }
  if (state.currentPending + pendingAdditions > MAX_PENDING_CONTRIBUTIONS) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `You have reached the maximum of ${MAX_PENDING_CONTRIBUTIONS} pending contributions. Please wait for your existing contributions to be reviewed before submitting more.`,
    });
  }
  if (state.currentTotal + totalAdditions > MAX_TOTAL_CONTRIBUTIONS) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `You have reached the maximum lifetime limit of ${MAX_TOTAL_CONTRIBUTIONS} contributions.`,
    });
  }
}

function submissionOutcome(
  input: SubmissionBatchInput,
  plan: SubmissionPlan,
  state: SubmissionState,
) {
  let createdEntities = 0;
  for (const overlay of plan.overlays) {
    if (!state.existingOverlays.has(overlay.id)) createdEntities += 1;
  }
  if (input.render && !state.existingOverlays.has(input.render.id)) createdEntities += 1;
  return { createdEntities, changeRequests: plan.changeRequests.length };
}

type SubmittedImage =
  | (SubmissionBatchInput["overlays"][number] & { kind: "map" })
  | (NonNullable<SubmissionBatchInput["render"]> & { kind: "render" });

// Map geometry and render placement are the only kind-specific part of image persistence.
async function imagePlacement(
  tx: Transaction,
  image: SubmittedImage,
  projectId: string,
  pending: boolean,
) {
  if (image.kind === "render") {
    const [project] = await tx
      .select(PROJECT_COORDINATES)
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    return { position: { caption: null }, location: project };
  }
  if (pending) {
    // Don't overwrite another tab's changes when only one field was edited.
    const position = {
      ...(image.changedFields.includes("caption") && { caption: image.caption ?? null }),
      ...(image.changedFields.includes("corners") && overlayGeometryValues(image.corners)),
    };
    return { position, location: null };
  }
  if (image.replacesOverlayId) {
    const [target] = await tx
      .select({ id: overlays.id })
      .from(overlays)
      .where(
        and(
          eq(overlays.id, image.replacesOverlayId),
          eq(overlays.kind, "map"),
          eq(overlays.projectId, projectId),
          eq(overlays.status, "approved"),
        ),
      )
      .limit(1);
    if (!target) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "A replacement must target an approved overlay from the same project",
      });
    }
  }
  const location = calculateCentroidFromCorners(image.corners);
  return {
    position: {
      caption: image.caption,
      replacesOverlayId: image.replacesOverlayId ?? null,
      ...overlayGeometryValues(image.corners),
    },
    location,
  };
}

async function writeImage(
  tx: Transaction,
  image: SubmittedImage,
  projectId: string,
  user: SessionUser,
  existingOverlays: SubmissionState["existingOverlays"],
  notifications: Notification[],
): Promise<void> {
  const existing = existingOverlays.get(image.id);
  if (existing && existing.kind !== image.kind) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Overlay kind cannot be changed" });
  }
  if (existing?.status === "approved") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        image.kind === "map"
          ? "APPROVED_OVERLAY_REQUIRES_CHANGE_REQUEST"
          : "Approved render cannot be changed",
    });
  }
  if (existing && existing.authorId !== user.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Not authorized to modify this image" });
  }
  if (existing && existing.projectId !== projectId) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Image belongs to another project" });
  }
  const { position, location } = await imagePlacement(
    tx,
    image,
    projectId,
    existing?.status === "pending",
  );
  if (existing) {
    const [updated] = await tx
      .update(overlays)
      .set({
        ...position,
        status: "pending",
        rejectionReason: null,
        version: sql`${overlays.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(overlays.id, image.id),
          eq(overlays.authorId, user.id),
          inArray(overlays.status, ["pending", "rejected"]),
        ),
      )
      .returning({ id: overlays.id });
    if (!updated) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Image status changed while it was being updated",
      });
    }
  } else {
    const { filename } = image;
    const values = { projectId, authorId: user.id, kind: image.kind, ...position };
    // Cleanup takes the same lock before removing unclaimed uploads.
    const [upload] = await tx
      .select({ uploaderId: uploadedFiles.uploaderId })
      .from(uploadedFiles)
      .where(eq(uploadedFiles.filename, filename))
      .for("update");
    const filesExist = await Promise.all(
      [filename, getThumbnailFilename(filename)].map((name) =>
        Bun.file(localUploadPath(name)).exists(),
      ),
    );
    if (upload?.uploaderId !== user.id || !filesExist.every(Boolean)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Image upload is missing or expired. Submit again to upload the image.",
      });
    }
    const [claim] = await tx.execute<{ claimed: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM ${overlays} WHERE ${overlays.filename} = ${filename})
          OR EXISTS (SELECT 1 FROM ${archivedProjectImages}
                     WHERE ${archivedProjectImages.filename} = ${filename}
                        OR ${archivedProjectImages.id} = ${image.id}) AS claimed
    `);
    if (claim?.claimed) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "validation.filenameInvalid" });
    }
    await tx.insert(overlays).values({ id: image.id, filename, ...values });
    if (location)
      notifications.push({
        kind: "overlay",
        author: { email: user.email, username: user.username },
        overlayId: image.id,
        caption: values.caption ?? null,
        projectId,
        lat: location.lat,
        lng: location.lng,
      });
  }
}

async function requireAvailableRenderSlot(
  tx: Transaction,
  input: SubmissionBatchInput,
): Promise<void> {
  if (!input.render) return;
  const [pending] = await tx
    .select({ id: overlays.id })
    .from(overlays)
    .where(
      and(
        eq(overlays.projectId, input.projectId),
        eq(overlays.kind, "render"),
        eq(overlays.status, "pending"),
        ne(overlays.id, input.render.id),
      ),
    )
    .limit(1);
  if (pending) throw new TRPCError({ code: "CONFLICT", message: "submission.renderPendingReview" });
}

async function writeChangeRequest(
  tx: Transaction,
  request: ClassifiedChangeRequest,
  user: SessionUser,
  notifications: Notification[],
): Promise<void> {
  for (const change of request.changes) {
    await tx
      .delete(changeRequests)
      .where(
        and(
          eq(changeRequests.entityType, request.entityType),
          eq(changeRequests.entityId, request.entityId),
          eq(changeRequests.fieldName, change.fieldName),
          eq(changeRequests.requestedBy, user.id),
          inArray(changeRequests.status, ["pending", "conflicted"]),
        ),
      );
    await tx.insert(changeRequests).values({
      entityType: request.entityType,
      entityId: request.entityId,
      fieldName: change.fieldName,
      oldValue: change.oldValue,
      newValue: change.newValue,
      changeReason: change.changeReason,
      requestedBy: user.id,
      status: "pending",
    });
  }
  notifications.push({
    kind: "change_request",
    author: { email: user.email, username: user.username },
    entityId: request.entityId,
    changes: request.changes.map((change) => ({
      fieldName: change.fieldName,
      oldValue: change.oldValue,
      newValue: change.newValue,
      changeReason: change.changeReason,
    })),
    lat: request.lat,
    lng: request.lng,
  });
}

export const submissionRouter = router({
  submit: loggedInProcedure.input(submissionBatchSchema).mutation(async ({ input, ctx }) => {
    try {
      const userId = ctx.user.id;
      if (await isUserBlocked(userId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Your account has been flagged for review. Please contact support.",
        });
      }
      const committed = await db.transaction(async (tx) => {
        // One account may submit from several tabs. Serialize its batches, including the
        // contribution limits and replacement of its open field requests.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
        const state = await loadSubmissionState(tx, input, userId);
        const plan = classifySubmission(input, state);
        await requireAvailableRenderSlot(tx, input);
        const outcome = submissionOutcome(input, plan, state);
        validateContributionLimits(input, plan, state);

        if (plan.changeRequests.length > 0) {
          const ip = getClientIp(ctx.hono);
          if (!rateLimit.check(ip, 20, 60 * 60 * 1000)) {
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: "Too many change requests. Please try again later.",
            });
          }
        }

        const notifications: Parameters<typeof notifyNewSubmission>[0][] = [];
        for (const overlay of plan.overlays) {
          await writeImage(
            tx,
            { ...overlay, kind: "map" },
            input.projectId,
            ctx.user,
            state.existingOverlays,
            notifications,
          );
        }

        if (input.render) {
          await writeImage(
            tx,
            { ...input.render, kind: "render" },
            input.projectId,
            ctx.user,
            state.existingOverlays,
            notifications,
          );
        }

        for (const request of plan.changeRequests) {
          await writeChangeRequest(tx, request, ctx.user, notifications);
        }

        return {
          receipt: await getSubmissionReceipt(tx, input, ctx.user),
          notifications,
          outcome,
        };
      });

      for (const notification of committed.notifications) void notifyNewSubmission(notification);

      return {
        receipt: committed.receipt,
        outcome: committed.outcome,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error("Error submitting batch:", error);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to submit changes" });
    }
  }),
});
