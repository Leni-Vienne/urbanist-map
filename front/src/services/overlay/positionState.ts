import { useContributionStore } from "@/stores/contributionStore";
import { useOverlayStore } from "@/stores/overlayStore";
import type { MapImage } from "@/types/index";
import { useUiStore } from "@/stores/uiStore";
import { useModerationStore } from "@/stores/moderationStore";

export function hasOpenChangeRequest(overlay: MapImage): boolean {
  if (useUiStore().mapMode === "moderation") {
    return useModerationStore().changeRequests.some((cr) => cr.entityId === overlay.id);
  }
  return useContributionStore().getOwnProposal(overlay.id) !== undefined;
}

export function showsSuggestedState(overlay: MapImage): boolean {
  const ui = useUiStore();
  if (ui.showsOverlayDraft(overlay.id)) {
    return !useOverlayStore().showsApproved(overlay.id);
  }
  if (ui.mapMode !== "moderation") return false;
  const preview = useModerationStore().previewState;
  return preview?.side === "suggested" && preview.change.entityId === overlay.id;
}
