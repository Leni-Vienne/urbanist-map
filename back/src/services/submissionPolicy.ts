import { TRPCError } from "@trpc/server";
import { projectValuesEqual } from "@shared/projectValues";
import type { OverlayChange, SubmissionBatchInput } from "@shared/validation/schemas";
import { isValidQuad } from "@shared/overlayValidation";
import type { ApprovalStatus } from "../db/schema";

type SubmittedOverlay = SubmissionBatchInput["overlays"][number];

export type ExistingSubmissionOverlay = {
  caption: string | null;
  corners: { lat: number; lng: number }[] | null;
  id: string;
  status: ApprovalStatus;
  authorId: string | null;
  filename: string;
  kind: "map" | "render";
  projectId: string;
  lat: number | null;
  lng: number | null;
};

export interface SubmissionPolicyState {
  existingProject?: { id: string };
  existingOverlays: Map<string, ExistingSubmissionOverlay>;
}

type ClassifiedChange = OverlayChange & { changeReason?: string };

export interface ClassifiedChangeRequest {
  entityType: "overlay";
  entityId: string;
  changes: ClassifiedChange[];
  lat: number | null;
  lng: number | null;
}

export interface SubmissionPlan {
  overlays: SubmittedOverlay[];
  changeRequests: ClassifiedChangeRequest[];
}

function requireChangedFields(fields: readonly unknown[], entityName: string): void {
  if (fields.length === 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `No changes supplied for ${entityName}` });
  }
}

function buildOverlayChangeRequest(
  overlay: SubmittedOverlay,
  existing: ExistingSubmissionOverlay,
  reason: string | undefined,
): ClassifiedChangeRequest {
  requireChangedFields(overlay.changedFields, "approved overlay");
  const changes: ClassifiedChange[] = [];
  for (const fieldName of overlay.changedFields) {
    if (fieldName === "caption") {
      const newValue = overlay.caption ?? null;
      if (newValue !== existing.caption)
        changes.push({ fieldName, oldValue: existing.caption, newValue, changeReason: reason });
    } else if (!projectValuesEqual(existing.corners, overlay.corners)) {
      if (!isValidQuad(existing.corners))
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid published image position" });
      changes.push({
        fieldName,
        oldValue: existing.corners,
        newValue: overlay.corners,
        changeReason: reason,
      });
    }
  }
  requireChangedFields(changes, "approved overlay");
  return {
    entityType: "overlay",
    entityId: overlay.id,
    changes,
    lat: existing.lat,
    lng: existing.lng,
  };
}

export function classifySubmission(
  input: SubmissionBatchInput,
  state: SubmissionPolicyState,
): SubmissionPlan {
  if (!state.existingProject) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  }

  const plan: SubmissionPlan = { overlays: [], changeRequests: [] };
  for (const overlay of input.overlays) {
    const existing = state.existingOverlays.get(overlay.id);
    if (existing && existing.projectId !== input.projectId) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Overlay belongs to another project" });
    }
    if (existing && existing.kind !== "map") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Image kind does not match the stored image",
      });
    }
    if (existing?.status === "approved") {
      plan.changeRequests.push(buildOverlayChangeRequest(overlay, existing, input.reason));
    } else {
      plan.overlays.push(overlay);
    }
  }
  return plan;
}
