import { displayedMapImage, resolveOverlayCorners } from "@/services/overlay/data";
import { useFocusStore } from "@/stores/focusStore";
import { getRenderedOverlayIdsTopToBottom, raiseOverlayImage } from "@/services/overlay/mapLayers";
import type { Quad } from "./transform";
import type { LatLng } from "@/types/index";
import { hasOpenChangeRequest, showsSuggestedState } from "@/services/overlay/positionState";
import { useUiStore } from "@/stores/uiStore";

/**
 * Open overlay detail. The map highlight follows the focus store reactively; this owns the
 * non-reactive work of raising the image.
 */
export function openOverlayDetail(overlayId: string): void {
  const focus = useFocusStore();
  focus.cancelNavigation();

  const newlySelected = displayedMapImage(overlayId);
  if (!newlySelected) return;
  if (overlayId === focus.selectedOverlayId && newlySelected.projectId === focus.selectedProjectId)
    return;

  // Pin the overlay; this replaces any open project detail (mutual exclusivity is free).
  focus.setSelectionTarget({ kind: "overlay", overlayId, projectId: newlySelected.projectId });
  focus.setHoverTarget(null);

  // Raise the clicked image above its siblings so the one the user picked is never hidden.
  raiseOverlayImage(overlayId);
}

function isPointInCorners(point: LatLng, quad: Quad): boolean {
  let inside = false;
  let previous = quad[3];
  for (const next of quad) {
    if (
      next.lat > point.lat !== previous.lat > point.lat &&
      point.lng <
        next.lng + ((previous.lng - next.lng) * (point.lat - next.lat)) / (previous.lat - next.lat)
    ) {
      inside = !inside;
    }
    previous = next;
  }
  return inside;
}

/**
 * Hit-test rendered images in draw order. Approved images normally use their vector footprints.
 */
export function selectRenderedOverlayAtPoint(
  lngLat: LatLng,
  scope: "open-editors" | "contributions" | "moderation",
): boolean {
  const ui = useUiStore();
  const renderedIds = getRenderedOverlayIdsTopToBottom();

  for (const id of renderedIds) {
    const overlay = displayedMapImage(id);
    if (!overlay) continue;
    // The moderation preview can sit outside its published border.
    if (scope === "open-editors" && !ui.hasOpenOverlayEditor(id)) continue;
    if (
      scope === "moderation" &&
      overlay.status === "approved" &&
      !(hasOpenChangeRequest(overlay) && showsSuggestedState(overlay))
    )
      continue;
    // Outside a gesture the store-derived display position is where the image and click target sit.
    const corners = resolveOverlayCorners(overlay);
    if (corners && isPointInCorners(lngLat, corners)) {
      openOverlayDetail(id);
      return true;
    }
  }

  return false;
}
