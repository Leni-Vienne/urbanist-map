import { computed, watch } from "vue";
import type { LngLatBounds, Map as MaplibreMap } from "maplibre-gl";
import { useOverlayStore } from "@/stores/overlayStore";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import { readMapContextIds } from "@/services/overlay/mapContext";
import { getMapOrNull } from "@/services/core/map";
import { isOverlayVisible, matchesMapFilters } from "@/services/overlay/visibility";
import type { MapImage } from "@/types/index";
import { createOverlayMarker, updateMarkerPosition } from "@/services/overlay/markers";
import { resolveOverlayCorners } from "@/services/overlay/data";
import type { Quad } from "@/services/overlay/transform";
import * as registry from "@/services/overlay/mapLayers";
import { cornersIntersectBounds } from "@/utils/cornersBounds";
import { overlayMinZoom } from "@/constants/mapConstants";

interface OverlayPlacement {
  overlay: MapImage;
  imageUrl: string;
  corners: Quad;
  checkBounds: boolean;
  showMarker: boolean;
}

export function getMapOverlayPlacements(): Map<string, OverlayPlacement> {
  const overlays = useOverlayStore();
  const ui = useUiStore();
  const mode = ui.mapMode;
  const userId = useAuthStore().user?.id;
  const { background, editors } = readMapContextIds();
  const selected = useFocusStore().selectedOverlayId;
  if (selected) background.add(selected);
  if (mode === "contributions") {
    for (const id of overlays.draftIds) background.add(id);
  }
  const ids = new Set([...overlays.tileOverlayIds, ...background, ...editors]);

  const placements = new Map<string, OverlayPlacement>();
  for (const id of ids) {
    const overlay = overlays.getMapImage(id);
    if (!overlay) continue;
    const corners = resolveOverlayCorners(overlay);
    if (!corners) continue;
    const open = ui.hasOpenOverlayEditor(id);
    const inTiles = overlays.tileOverlayIds.has(id) && overlay.status === "approved";
    // An open editor shows its image under the contributions rule whatever the current mode.
    const pinned = inTiles || (open && isOverlayVisible(overlay, "contributions", userId));
    if (
      !pinned &&
      (!background.has(id) ||
        !isOverlayVisible(overlay, mode, userId) ||
        !matchesMapFilters(overlay))
    )
      continue;
    placements.set(id, {
      overlay,
      imageUrl: overlays.imageUrl(overlay),
      corners,
      checkBounds: !pinned,
      showMarker: mode !== "view" || open,
    });
  }
  return placements;
}

/** Own the scheduled reconciliation and teardown work for one mounted map. */
export function createViewportRenderLoop(target: MaplibreMap) {
  let renderLoopRafId: number | null = null;
  let stopped = false;

  const placements = computed(getMapOverlayPlacements);
  const unwatch = watch([placements, registry.preview], run);

  // Coalesce camera, style and state changes into one pass over the latest state per frame.
  function run(): void {
    if (stopped || renderLoopRafId !== null) return;
    renderLoopRafId = requestAnimationFrame(() => {
      renderLoopRafId = null;
      if (getMapOrNull() !== target || !target.getSource("project-sources")) return;
      reconcileOverlayExistence(target.getBounds());
    });
  }

  function stop(): void {
    unwatch();
    stopped = true;
    if (renderLoopRafId !== null) {
      cancelAnimationFrame(renderLoopRafId);
      renderLoopRafId = null;
    }
  }

  function reconcileOverlayExistence(bounds: LngLatBounds): void {
    const visible = new Set<string>();
    let newlyRenderedSelection: string | null = null;
    const selected = useFocusStore().selectedOverlayId;
    if (target.getZoom() >= overlayMinZoom()) {
      for (const [id, placement] of placements.value) {
        const { overlay, corners, checkBounds, showMarker } = placement;
        if (checkBounds && !cornersIntersectBounds(corners, bounds)) continue;
        visible.add(id);
        const placementCorners =
          registry.preview.value?.id === id ? registry.preview.value.corners : corners;
        const previous = registry.getRasterCorners(id);
        const marker = registry.getMarker(id);
        if (showMarker && !marker) createOverlayMarker(overlay);
        else if (!showMarker && marker) registry.removeMarker(id);
        registry.syncRaster(id, placement.imageUrl, placementCorners);
        if (previous !== placementCorners) updateMarkerPosition(id, placementCorners);
        if (!previous && id === selected) newlyRenderedSelection = id;
      }
    }
    for (const id of registry.getEntryIds()) {
      if (!visible.has(id) && registry.preview.value?.id !== id) registry.clearEntry(id);
    }
    if (newlyRenderedSelection) registry.raiseOverlayImage(newlyRenderedSelection);
  }

  return { run, stop };
}
