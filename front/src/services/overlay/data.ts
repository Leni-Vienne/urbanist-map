import type { Quad } from "./transform";
import { useUiStore } from "@/stores/uiStore";
import type { OverlayObject } from "@/types/index";
import { isValidQuad, parseQuadValue } from "@/services/overlay/transform";
import { useModerationStore } from "@/stores/moderationStore";
import { getDraftRestingCorners } from "@/services/overlay/defaultState";

// Pointer gestures stay transient in the editor; committed positions come from this state.
export function resolveOverlayCorners(overlay: OverlayObject): Quad | null {
  const ui = useUiStore();
  if (ui.showsOverlayDraft(overlay.id)) {
    const corners = overlay.history?.edited
      ? resolveOverlaySubmissionCorners(overlay)
      : getDraftRestingCorners(overlay);
    return isValidQuad(corners) ? corners : null;
  }
  if (ui.mapMode === "moderation") {
    const preview = useModerationStore().previewState;
    if (preview?.side === "suggested" && preview.change.entityId === overlay.id) {
      const corners = parseQuadValue(preview.change.newValue);
      if (corners) return corners;
    }
  }
  return isValidQuad(overlay.baselineCorners) ? overlay.baselineCorners : null;
}

// Without history, use the editor's resting position, including the user's proposal
// when comparison is off. Moderation previews never enter a submission.
export function resolveOverlaySubmissionCorners(overlay: OverlayObject): Quad | null {
  const corners = overlay.history?.current.corners ?? getDraftRestingCorners(overlay);
  if (isValidQuad(corners)) return corners;
  return isValidQuad(overlay.baselineCorners) ? overlay.baselineCorners : null;
}
