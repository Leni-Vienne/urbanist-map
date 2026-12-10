import { useContributionStore } from "@/stores/contributionStore";
import { useModerationStore } from "@/stores/moderationStore";
import { useUiStore } from "@/stores/uiStore";
import type { OverlayObject } from "@/types/index";

// The overlay ids the current map mode keeps on screen beyond the vector-tile viewport.
// `background` is the mode's own set (the user's contribution list or the moderation session);
// `editors` is tracked apart because an open editor bypasses the mode's filters. Every consumer
// that asks "which overlays belong on the map right now" starts from these two sets.
export function readMapContextIds(): { background: Set<string>; editors: Set<string> } {
  const ui = useUiStore();
  const background = new Set<string>();
  if (ui.mapMode === "contributions") {
    for (const id of useContributionStore().mapOverlayIds) background.add(id);
  } else if (ui.mapMode === "moderation") {
    for (const id of useModerationStore().mapSession?.overlayIds ?? []) background.add(id);
  }
  return { background, editors: new Set(ui.overlayEditors.keys()) };
}

// True when the live footprint differs from the approved one, so the draft footprint has to be
// drawn instead of the vector-tile footprint.
export function usesDraftFootprint(image: OverlayObject): boolean {
  return (
    useUiStore().showsOverlayDraft(image.id) &&
    (image.history?.edited === true ||
      (image.ownProposal?.corners !== undefined && !image.showApprovedPosition))
  );
}
