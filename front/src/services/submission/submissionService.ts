import { useSubmissionStore } from "@/stores/submissionStore";
import { useProjectStore } from "@/stores/projectStore";
import { trpc, type RouterOutput } from "@/client";
import { uploadImageFile } from "@/services/submission/uploadImageFile";
import { useAuthStore } from "@/stores/authStore";
import type { OverlayObject } from "@/types/index";
import {
  overlayClientSchema,
  getValidationErrors,
  type SubmissionBatchInput,
} from "@shared/validation/schemas";
import { t } from "@/locales";
import { resolveOverlaySubmissionCorners } from "@/services/overlay/data";
import { acknowledgeSubmission } from "./submissionReceipt";
import type { OverlayEdit } from "@/services/overlay/unsavedState";

export interface SubmissionDraft {
  projectId: string;
  edits: OverlayEdit[];
  pendingRender?: { id: string; file: File; previewUrl: string };
}

async function prepareImageForServer(overlay: OverlayObject): Promise<string> {
  if (overlay.status !== null) return overlay.filename;

  if (overlay.imageUrl.startsWith("data:")) {
    const session = useAuthStore().currentSession();
    const response = await fetch(overlay.imageUrl);
    const blob = await response.blob();

    // Name the file from its real type so the backend records the correct source extension
    // (it stores the pre-compression original under this extension, and a wrong .webp name on
    // PNG/JPEG bytes would mislabel a kept-as-is original).
    const type = blob.type || "image/webp";
    let extension = "webp";
    if (type === "image/png") extension = "png";
    else if (type === "image/jpeg") extension = "jpg";
    const file = new File([blob], `overlay-image.${extension}`, { type });

    // Decoding local bytes must not turn an old submission into an upload for the next account.
    if (!session.isCurrent()) {
      throw new Error(t("submission.sessionChanged"));
    }
    const filename = await uploadImageFile(file);
    if (!session.isCurrent()) {
      throw new Error(t("submission.sessionChanged"));
    }
    return filename;
  }

  const filename = overlay.imageUrl.split("/").at(-1);

  if (!filename) {
    throw new Error(t("overlay.publishErrorNoFilename"));
  }

  return filename;
}

function validateSubmissionImages(draft: SubmissionDraft) {
  const errors = new Set<string>();
  const images = [];
  if (draft.edits.length === 0 && !draft.pendingRender)
    throw new Error(t("validation.changesRequired"));
  for (const { overlay, changedFields } of draft.edits) {
    const corners = changedFields.includes("corners")
      ? overlay.history?.current.corners
      : resolveOverlaySubmissionCorners(overlay);
    const result = overlayClientSchema.safeParse({
      id: overlay.id,
      projectId: overlay.projectId,
      caption: overlay.caption,
      corners: corners ?? [],
      replacesOverlayId: overlay.replacesOverlayId ?? undefined,
    });
    if (!result.success) {
      for (const error of getValidationErrors(result.error)) {
        errors.add(t(error.key, error.params ?? {}));
      }
    } else if (result.data.projectId !== draft.projectId) {
      errors.add(t("validation.projectRequired"));
    } else {
      images.push({ overlay, fields: { ...result.data, changedFields } });
    }
  }
  if (
    draft.edits.some(({ overlay }) => overlay.status === null) &&
    !useProjectStore().getProjectById(draft.projectId)
  ) {
    errors.add(t("overlay.publishErrorNoProject"));
  }
  if (errors.size > 0) throw new Error([...errors].join(", "));
  return images;
}

async function buildSubmissionBatch(draft: SubmissionDraft): Promise<SubmissionBatchInput> {
  const uploads = [];
  for (const { overlay, fields } of validateSubmissionImages(draft)) {
    uploads.push(prepareImageForServer(overlay).then((filename) => ({ ...fields, filename })));
  }

  // Keep the edit lock until every upload settles, including siblings of a failed upload.
  // Otherwise a failed batch can keep uploading while the user edits or starts a retry.
  const results = await Promise.allSettled([
    ...uploads,
    ...(draft.pendingRender ? [uploadImageFile(draft.pendingRender.file)] : []),
  ]);
  const overlays: SubmissionBatchInput["overlays"] = [];
  let renderFilename: string | undefined;
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
    if (typeof result.value === "string") renderFilename = result.value;
    else overlays.push(result.value);
  }
  return {
    projectId: draft.projectId,
    overlays,
    render:
      draft.pendingRender && renderFilename
        ? {
            id: draft.pendingRender.id,
            filename: renderFilename,
          }
        : undefined,
  };
}

export async function submitDraft(
  draft: SubmissionDraft,
): Promise<RouterOutput["submission"]["submit"]["outcome"]> {
  const submissionStore = useSubmissionStore();
  const execution = submissionStore.beginSubmission();
  if (!execution) throw new Error(t("submission.alreadySubmitting"));
  try {
    const session = useAuthStore().currentSession();
    const batch = await buildSubmissionBatch(draft);
    if (!session.isCurrent()) {
      throw new Error(t("submission.sessionChanged"));
    }
    const result = await trpc.submission.submit.mutate(batch);
    if (session.isCurrent()) {
      acknowledgeSubmission(result, batch);
    }
    return result.outcome;
  } finally {
    execution.finish();
  }
}
