import type { Quad } from "./transform";
import { useUiStore } from "@/stores/uiStore";
import type { MapImage } from "@/types/index";
import { isValidQuad } from "@shared/overlayValidation";
import { useModerationStore } from "@/stores/moderationStore";
import { useOverlayStore } from "@/stores/overlayStore";

export function displayedCaption(image: MapImage) {
  return useUiStore().showsOverlayDraft(image.id)
    ? useOverlayStore().caption(image)
    : image.caption;
}

export function resolveOverlayCorners(image: MapImage): Quad | null {
  const ui = useUiStore();
  if (ui.mapMode === "moderation") {
    const preview = useModerationStore().previewState;
    if (preview?.side === "suggested" && preview.change.entityId === image.id)
      return preview.change.newValue;
  }
  const corners = ui.showsOverlayDraft(image.id)
    ? useOverlayStore().draftCorners(image)
    : image.corners;
  return isValidQuad(corners) ? corners : null;
}
