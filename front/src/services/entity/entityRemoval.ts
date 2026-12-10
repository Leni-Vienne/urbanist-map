import { useContributionStore } from "@/stores/contributionStore";
import { useAuthStore } from "@/stores/authStore";
import { useModerationStore } from "@/stores/moderationStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useFocusStore } from "@/stores/focusStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useUiStore } from "@/stores/uiStore";

import { trpc } from "@/client";

import { t } from "@/locales";
import { toastSuccess, toastError } from "@/services/core/toast";

export function removeOverlayFromState(overlayId: string, deleted = false) {
  const overlayStore = useOverlayStore();
  useUiStore().closeOverlayEditor(overlayId);

  const focus = useFocusStore();
  if (focus.selectedOverlayId === overlayId) {
    const projectId = focus.selectedProjectId;
    focus.setSelectionTarget(projectId ? { kind: "project", projectId } : null);
  }

  overlayStore.removeOverlay(overlayId, deleted);

  useModerationStore().removeMapSessionOverlay(overlayId);
}

/**
 * Safe to call from toolbar handlers (outside Vue context).
 * Returns true if deletion was successful.
 */
export async function deleteOverlayDirect(
  overlayId: string,
  options: { showToast?: boolean } = {},
): Promise<boolean> {
  if (useSubmissionStore().isSubmitting) return false;
  const { showToast = false } = options;

  const overlayStore = useOverlayStore();
  const overlayObject = overlayStore.getOverlayById(overlayId);
  const session = useAuthStore().currentSession();

  try {
    const existsInBackend = overlayObject?.status !== null;

    if (existsInBackend) {
      await trpc.overlay.deleteOverlay.mutate({ id: overlayId });
      if (!session.isCurrent()) return true;
      useContributionStore().applyImageUpdates({ [overlayId]: null });
    }

    removeOverlayFromState(overlayId, existsInBackend);
    if (existsInBackend) await useContributionStore().refresh();

    if (showToast) {
      toastSuccess(t("contribute.overlayDeleted"));
    }
    return true;
  } catch (error) {
    console.error("Failed to delete overlay:", error);
    if (showToast) {
      toastError(t("contribute.deleteOverlayError"));
    }
    return false;
  }
}

export async function confirmAndDeleteOverlay(
  overlayId: string,
  overlayName: string | null,
): Promise<boolean> {
  const confirmMessage = t("common.confirmDelete", {
    name: overlayName ?? t("overlay.untitled"),
  });
  if (!confirm(confirmMessage)) return false;

  return deleteOverlayDirect(overlayId, { showToast: true });
}
