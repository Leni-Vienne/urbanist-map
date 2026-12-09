import { trpc } from "@/client";

import { useModerationStore } from "@/stores/moderationStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useProjectStore } from "@/stores/projectStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useAuthStore } from "@/stores/authStore";
import { removeOverlayFromState } from "@/services/entity/entityRemoval";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";
import { useImageStore } from "@/stores/imageStore";

export type ApprovalResult = {
  success: boolean;
  error?: "not_found" | "version_conflict" | "unknown";
};

export function useModeration() {
  const moderationStore = useModerationStore();
  const { fetchPendingSubmissions } = moderationStore;

  async function refreshAfterDecision(affected: {
    projectIds: string[];
    overlayIds: string[];
    renderIds?: string[];
  }) {
    const contributions = useContributionStore();
    contributions.invalidateRequests();
    const hasAffectedContribution =
      contributions.entries.some(
        (image) =>
          affected.overlayIds.includes(image.id) || affected.projectIds.includes(image.projectId),
      ) || (affected.renderIds ?? []).some((id) => useImageStore().getRender(id) !== undefined);
    useLatestContributionsStore().invalidateLatestContributions();
    const results = await Promise.allSettled([
      ...affected.projectIds.map((id) => useProjectStore().loadProjectDetail(id, true)),
      ...affected.overlayIds.map((id) => useOverlayStore().loadOverlay(id, true)),
    ]);
    for (const result of results) {
      if (result.status === "rejected")
        console.error("Failed to refresh moderated contribution:", result.reason);
    }
    await Promise.all([
      fetchPendingSubmissions(),
      hasAffectedContribution && contributions.refresh(),
    ]);
  }

  async function setOverlayStatus(
    id: string,
    status: "approved" | "rejected",
    rejectionReason?: string,
  ): Promise<ApprovalResult> {
    const item = moderationStore.overlaysById[id];
    if (!item) return { success: false, error: "not_found" };

    const expectedVersion = item.version;
    const session = useAuthStore().currentSession();

    let result;
    try {
      result = await trpc.moderation.setOverlayApprovalStatusWithVersion.mutate({
        id,
        expectedVersion,
        status,
        rejectionReason,
      });
    } catch (error) {
      console.error("Failed to set image moderation status:", error);
      if (!session.isCurrent()) return { success: false, error: "unknown" };
      await fetchPendingSubmissions();
      return { success: false, error: "unknown" };
    }
    if (!session.isCurrent()) return { success: false, error: "unknown" };
    if (result.success && status === "rejected") {
      removeOverlayFromState(id);
    }
    await refreshAfterDecision({
      projectIds: [item.projectId],
      overlayIds: status === "approved" && item.kind !== "render" ? [id] : [],
      renderIds: item.kind === "render" ? [id] : [],
    });
    if (!session.isCurrent()) return { success: false, error: "unknown" };

    if (!result.success) return { success: false, error: "version_conflict" };

    // The refreshed entity carries its authoritative version/status. Retire the replaced
    // images too: they disappear from the pending response but can still be cached locally.
    const { replacesOverlayId } = item;
    if (status === "approved" && replacesOverlayId) {
      const overlays = useOverlayStore();
      for (const overlayId of overlays.overlayIds) {
        if (
          overlayId === replacesOverlayId ||
          (overlayId !== id &&
            overlays.getOverlayById(overlayId)?.replacesOverlayId === replacesOverlayId)
        ) {
          removeOverlayFromState(overlayId);
        }
      }
    }

    return { success: true };
  }

  return {
    setOverlayStatus,
    fetchPendingSubmissions,
    refreshAfterDecision,
  };
}
