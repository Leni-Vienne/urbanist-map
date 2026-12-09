import type { OverlayFieldName } from "@shared/validation/schemas";
import type { SubmissionDraft } from "./submissionService";
import { t } from "@/locales";
import { buildThumbnailUrl } from "@/utils/imageUrl";

export type RemovableChange = OverlayFieldName | "new_overlay" | "render";

interface SubmissionChange {
  field: RemovableChange;
  displayLabel: string;
  overlayId?: string;
  thumbnailUrl?: string;
  oldValue?: string | null;
  newValue?: string | null;
}

export function buildSubmissionSummary(draft: SubmissionDraft, entityName: string | null) {
  const changes: SubmissionChange[] = [];
  for (const { overlay, changedFields } of draft.edits) {
    const overlayId = overlay.id;
    if (overlay.status === null) {
      changes.push({
        field: "new_overlay",
        displayLabel: t("submission.newOverlay"),
        overlayId,
        thumbnailUrl: overlay.imageUrl,
        newValue: overlay.caption,
      });
      continue;
    }
    const thumbnailUrl = buildThumbnailUrl(overlay.filename, overlay.status !== "approved");
    for (const field of changedFields) {
      changes.push({
        field,
        overlayId,
        thumbnailUrl,
        displayLabel: t(
          field === "caption" ? "submission.overlayCaption" : "submission.overlayPosition",
        ),
        oldValue: overlay.baselineCaption,
        newValue: field === "caption" ? overlay.caption : undefined,
      });
    }
  }
  if (draft.pendingRender) {
    changes.push({
      field: "render",
      displayLabel: t("render.label"),
      thumbnailUrl: draft.pendingRender.previewUrl,
    });
  }
  return {
    entityName,
    changes,
    requiresModeration:
      Boolean(draft.pendingRender) ||
      draft.edits.some(({ overlay }) => overlay.status === null || overlay.status === "approved"),
  };
}
