import type { OverlayObject } from "@/types/index";
import { useUiStore } from "@/stores/uiStore";
import { useModerationStore } from "@/stores/moderationStore";

// Whether the overlay has an open change request as the current mode defines it: any requester's in
// moderation (the country's pending set), otherwise the current user's own proposal.
export function hasOpenChangeRequest(overlay: Pick<OverlayObject, "id" | "ownProposal">): boolean {
  if (useUiStore().mapMode === "moderation") {
    return useModerationStore().changeRequests.some((cr) => cr.entityId === overlay.id);
  }
  return overlay.ownProposal !== undefined;
}

export function showsSuggestedState(overlay: OverlayObject): boolean {
  const ui = useUiStore();
  if (ui.showsOverlayDraft(overlay.id)) {
    return Boolean(overlay.history?.edited) || !overlay.showApprovedPosition;
  }
  if (ui.mapMode !== "moderation") return false;
  const preview = useModerationStore().previewState;
  return preview?.side === "suggested" && preview.change.entityId === overlay.id;
}
