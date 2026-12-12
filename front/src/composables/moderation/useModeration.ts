import { trpc } from "@/client";

import { useModerationStore } from "@/stores/moderationStore";
import { useProjectStore } from "@/stores/projectStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useAuthStore } from "@/stores/authStore";
import { removeOverlayFromState } from "@/services/entity/entityRemoval";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { refreshProjectTiles } from "@/services/map/tiles/layers";

export type ApprovalResult = {
  success: boolean;
  error?: "not_found" | "version_conflict" | "unknown";
};

export function useModeration() {
  const moderationStore = useModerationStore();
  const { fetchPendingSubmissions } = moderationStore;

  async function refreshAfterDecision(
    { projectIds }: { projectIds: string[] },
    retired: string[] = [],
  ) {
    const contributions = useContributionStore();
    const projects = useProjectStore();
    useLatestContributionsStore().invalidateLatestContributions();
    refreshProjectTiles();
    await Promise.all([
      usePublishedStore().refresh(retired),
      fetchPendingSubmissions(),
      (contributions.loaded || contributions.loading || contributions.entries.length > 0) &&
        contributions.refresh(),
      ...projectIds
        .filter((id) => projects.details.has(id))
        .map((id) => projects.loadProjectDetail(id, true)),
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
    const retiredIds = result.success ? result.retiredIds : [];
    for (const retiredId of retiredIds) removeOverlayFromState(retiredId);
    await refreshAfterDecision({ projectIds: [item.projectId] }, retiredIds);
    if (!session.isCurrent()) return { success: false, error: "unknown" };

    if (!result.success) return { success: false, error: "version_conflict" };

    return { success: true };
  }

  return {
    setOverlayStatus,
    fetchPendingSubmissions,
    refreshAfterDecision,
  };
}
