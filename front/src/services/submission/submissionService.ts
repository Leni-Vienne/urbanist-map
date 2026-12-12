import { useSubmissionStore } from "@/stores/submissionStore";
import { useProjectStore } from "@/stores/projectStore";
import { trpc, type RouterOutput } from "@/client";
import { uploadImageFile } from "@/services/submission/uploadImageFile";
import { useAuthStore } from "@/stores/authStore";
import {
  overlayClientSchema,
  getValidationErrors,
  type SubmissionBatchInput,
} from "@shared/validation/schemas";
import { t } from "@/locales";
import { acknowledgeSubmission } from "./submissionReceipt";
import type { RenderUpload } from "@/stores/overlayStore";
import type { getProjectImageEdits } from "@/services/overlay/unsavedState";

export interface SubmissionDraft {
  projectId: string;
  edits: ReturnType<typeof getProjectImageEdits>;
  pendingRender?: RenderUpload;
}

async function prepareImageForServer({ overlay, imageUrl }: SubmissionDraft["edits"][number]) {
  if (overlay.status !== "draft") return overlay.filename;
  if (imageUrl === overlay.imageUrl) return uploadImageFile(overlay.file);
  const session = useAuthStore().currentSession();
  const response = await fetch(imageUrl);
  const blob = await response.blob();
  if (!session.isCurrent()) throw new Error(t("submission.sessionChanged"));
  const name = blob.type === "image/png" ? "crop.png" : "crop.webp";
  return uploadImageFile(new File([blob], name, { type: blob.type }));
}

function validateSubmissionImages(draft: SubmissionDraft) {
  const errors = new Set<string>();
  const images = [];
  if (draft.edits.length === 0 && !draft.pendingRender)
    throw new Error(t("validation.changesRequired"));
  for (const edit of draft.edits) {
    const { overlay, changedFields, corners, caption } = edit;
    const result = overlayClientSchema.safeParse({
      id: overlay.id,
      projectId: overlay.projectId,
      caption,
      corners: corners ?? [],
      replacesOverlayId: overlay.status === "draft" ? overlay.replacesOverlayId : undefined,
    });
    if (!result.success) {
      for (const error of getValidationErrors(result.error)) {
        errors.add(t(error.key, error.params ?? {}));
      }
    } else if (result.data.projectId !== draft.projectId) {
      errors.add(t("validation.projectRequired"));
    } else {
      images.push({ edit, fields: { ...result.data, changedFields } });
    }
  }
  if (
    draft.edits.some(({ overlay }) => overlay.status === "draft") &&
    !useProjectStore().getProjectById(draft.projectId)
  ) {
    errors.add(t("overlay.publishErrorNoProject"));
  }
  if (errors.size > 0) throw new Error([...errors].join(", "));
  return images;
}

async function buildSubmissionBatch(
  draft: SubmissionDraft,
  isCurrent: () => boolean,
): Promise<SubmissionBatchInput> {
  const images = validateSubmissionImages(draft);
  // Uploads are already serialized by uploadImageFile. Await each before starting the next
  // so a failed submission never releases its lock with uploads still queued.
  const overlays: SubmissionBatchInput["overlays"] = [];
  for (const { edit, fields } of images) {
    const filename = await prepareImageForServer(edit);
    if (!isCurrent()) throw new Error(t("submission.sessionChanged"));
    overlays.push({ ...fields, filename });
  }
  const render = draft.pendingRender;
  return {
    projectId: draft.projectId,
    overlays,
    render: render && { id: render.id, filename: await uploadImageFile(render.file) },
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
    const batch = await buildSubmissionBatch(draft, session.isCurrent);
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
