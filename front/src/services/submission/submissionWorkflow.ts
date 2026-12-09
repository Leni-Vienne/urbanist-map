import { useFocusStore } from "@/stores/focusStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { computed } from "vue";
import { useOverlayStore } from "@/stores/overlayStore";
import { useProjectStore } from "@/stores/projectStore";
import { useUiStore } from "@/stores/uiStore";
import { getProjectImageEdits, isProjectUnsaved } from "@/services/overlay/unsavedState";
import { getDraftDefaultCaption } from "@/services/overlay/defaultState";
import { submitDraft, type SubmissionDraft } from "./submissionService";
import { toastError, toastSuccess } from "@/services/core/toast";
import { t } from "@/locales";
import { buildSubmissionSummary, type RemovableChange } from "./submissionSummary";
import { deleteOverlayDirect } from "@/services/entity/entityRemoval";

import type { OverlayObject, Project } from "@/types/index";

function buildSubmissionDraft(projectId: string): SubmissionDraft {
  return {
    projectId,
    edits: getProjectImageEdits(projectId),
    pendingRender: useSubmissionStore().stagedRenders.get(projectId),
  };
}

export function useSubmissionSummary() {
  return computed(() => {
    const pending = useSubmissionStore().pendingSubmission;
    if (!pending) return null;
    return buildSubmissionSummary(buildSubmissionDraft(pending.projectId), pending.entityName);
  });
}

export function prepareSubmission(project: Project | null, overlay?: OverlayObject): void {
  const ui = useUiStore();
  if (ui.editor) return;
  if (useSubmissionStore().isSubmitting && useSubmissionStore().pendingSubmission) return;
  const projectId = project?.id ?? overlay?.projectId;
  if (!projectId) return;

  const projectStore = useProjectStore();
  const submissionProject = projectStore.getProjectById(projectId) ?? project;

  useSubmissionStore().pendingSubmission = {
    projectId,
    entityName: submissionProject?.name ?? overlay?.caption ?? t("submission.newOverlay"),
  };
}

export async function confirmSubmission(): Promise<void> {
  const submissionStore = useSubmissionStore();
  const pending = submissionStore.pendingSubmission;
  if (!pending || submissionStore.isSubmitting) return;
  const draft = buildSubmissionDraft(pending.projectId);

  try {
    const outcome = await submitDraft(draft);
    if (submissionStore.pendingSubmission !== pending) return;
    const ui = useUiStore();
    const overlays = useOverlayStore();
    const { projectId } = draft;
    for (const id of ui.overlayEditors.keys()) {
      if (overlays.getOverlayById(id)?.projectId === projectId) ui.closeOverlayEditor(id);
    }
    const focus = useFocusStore();
    if (focus.selectedProjectId === projectId && focus.selectedOverlayId) {
      const image = overlays.getOverlayById(focus.selectedOverlayId);
      if (image?.projectId && image.status !== "approved") focus.selectProject(projectId);
    }
    const sentForReview = outcome.createdEntities > 0 || outcome.changeRequests > 0;
    toastSuccess(t(sentForReview ? "submission.sentForReview" : "submission.changesSaved"));
    submissionStore.clearPendingSubmission();
  } catch (error: unknown) {
    console.error("Error submitting:", error);
    if (submissionStore.pendingSubmission !== pending) return;
    const message = error instanceof Error ? error.message : undefined;
    toastError(
      t("toast.submissionFailed"),
      message === "submission.renderPendingReview" ? t(message) : message,
    );
  }
}

export function cancelSubmission(): void {
  if (useSubmissionStore().isSubmitting) return;
  useSubmissionStore().clearPendingSubmission();
}

export async function handleRemoveChange(
  field: RemovableChange,
  overlayId?: string,
): Promise<void> {
  if (useSubmissionStore().isSubmitting) return;
  const pending = useSubmissionStore().pendingSubmission;
  if (!pending) return;

  if (field === "render") {
    useSubmissionStore().clearStagedRender(pending.projectId);
  } else if (overlayId) {
    const overlays = useOverlayStore();
    const overlay = overlays.getOverlayById(overlayId);
    if (overlay && field === "new_overlay") await deleteOverlayDirect(overlayId);
    else if (overlay && field === "caption")
      overlays.setCaption(overlayId, getDraftDefaultCaption(overlay));
    else if (overlay) overlays.resetHistoryBaseline(overlayId);
  }

  if (
    useSubmissionStore().pendingSubmission === pending &&
    !isProjectUnsaved({ id: pending.projectId })
  ) {
    useSubmissionStore().clearPendingSubmission();
  }
}
