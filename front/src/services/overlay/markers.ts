import { watchEffect } from "vue";
import * as maplibregl from "maplibre-gl";
import type { LngLatBounds } from "maplibre-gl";
import { getMap } from "@/services/core/map";
import { createOverlayMarkerElement, updateOverlayMarkerColor } from "@/services/core/markersSvg";
import { mobileAwareFlyToBounds } from "@/services/core/mapNavigation";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import type { OverlayObject, MarkerColor, LatLng } from "@/types/index";
import { t } from "@/locales";
import * as registry from "@/services/overlay/mapLayers";
import { openOverlayDetail } from "@/services/overlay/selection";
import { useFocusStore } from "@/stores/focusStore";
import { calculateCentroidFromCorners, validateOverlaySize } from "@shared/overlayValidation";
import { resolveOverlayCorners } from "@/services/overlay/data";
import { hasOpenChangeRequest, showsSuggestedState } from "@/services/overlay/positionState";
import { isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { buildLngLatBounds } from "@/utils/cornersBounds";

export function createOverlayMarker(overlay: OverlayObject): void {
  const mlMap = getMap();
  // The replacement sits at the same spot, so a marker for the replaced one would confuse.
  if (overlay.status === "replaced") return;
  if (registry.getMarker(overlay.id)) return;

  const corners = resolveOverlayCorners(overlay);
  if (!corners) return;

  const centroid = calculateCentroidFromCorners(corners);
  if (!centroid) return;

  const element = createOverlayMarkerElement("grey");

  const marker = new maplibregl.Marker({ element, anchor: "bottom" })
    .setLngLat([centroid.lng, centroid.lat])
    .addTo(mlMap);

  element.addEventListener("click", (e) => {
    e.stopPropagation();
    onMarkerClick(overlay.id);
  });

  const projectId = overlay.projectId;
  if (projectId) {
    const focus = useFocusStore();
    element.addEventListener("mouseenter", () =>
      focus.setHoverTarget({ kind: "project", projectId }),
    );
    element.addEventListener("mouseleave", () => focus.setHoverTarget(null));
  }

  const overlays = useOverlayStore();
  const ui = useUiStore();
  const id = overlay.id;
  const stop = watchEffect(() => {
    const current = overlays.getOverlayById(id);
    if (!current) return;
    const { color, title } = markerAppearance(current, ui.mapMode === "moderation");
    updateOverlayMarkerColor(marker, color);
    element.title = title;
  });
  registry.setMarker(id, marker, stop);
}

// Selection + change-request preview + camera flight for a marker click. Selection runs first
// because it drives the toolbar and edit handles and must not depend on the camera, which can
// skip on degenerate bounds.
function onMarkerClick(overlayId: string): void {
  if (useUiStore().osmEditorOpen) return;
  const overlayStore = useOverlayStore();
  const overlayObject = overlayStore.getOverlayById(overlayId);
  if (!overlayObject) return;

  // Second click on the selected marker deselects.
  if (useFocusStore().selectedOverlayId === overlayId) {
    useFocusStore().setSelectionTarget(null);
    return;
  }

  openOverlayDetail(overlayId);

  const bounds = getOverlayBounds(overlayObject);
  if (bounds) mobileAwareFlyToBounds(bounds);
}

/**
 * Bounds for an overlay, for camera navigation. Returns null when the overlay has no valid
 * geometry so callers skip navigation instead of feeding NaN bounds to the camera.
 */
export function getOverlayBounds(overlay: OverlayObject): LngLatBounds | null {
  const corners = resolveOverlayCorners(overlay);
  return corners ? buildLngLatBounds(corners) : null;
}

const statusColors = { approved: "green", pending: "yellow", rejected: "red" } as const;

function markerAppearance(
  image: OverlayObject,
  moderating: boolean,
): { color: MarkerColor; title: string } {
  const { status } = image;
  const modified = isOverlayUnsaved(image);
  const replacement = Boolean(image.replacesOverlayId);
  const request = hasOpenChangeRequest(image);
  const suggested = request && showsSuggestedState(image);
  const corners = moderating ? null : resolveOverlayCorners(image);

  let color: MarkerColor;
  if (corners && !validateOverlaySize(corners).isValid) color = "red";
  else if (replacement && modified && (moderating || status !== "approved")) color = "purple";
  else if (suggested && !modified) color = "yellow";
  else if (!moderating && modified) color = "orange";
  else if (status && status !== "replaced") color = statusColors[status];
  else color = moderating ? "grey" : "orange";

  return { color, title: markerTitle(image, modified, request, suggested) };
}

function markerTitle(
  { status, replacesOverlayId }: OverlayObject,
  modified: boolean,
  request: boolean,
  suggested: boolean,
): string {
  let label: string;
  let modifier = "";
  if (replacesOverlayId && status !== "approved")
    label = t("markerTooltip.status.replacementOverlay");
  else if (status === "pending" || status === "approved") {
    label = status === "pending" ? t("markerTooltip.status.pendingApproval") : t("common.approved");
    if (modified) modifier = t("markerTooltip.modifiers.modified");
    else if (status === "approved" && request) {
      modifier = t(
        suggested
          ? "markerTooltip.modifiers.viewingSuggested"
          : "markerTooltip.modifiers.hasPendingChanges",
      );
    }
  } else if (status === "rejected") label = t("markerTooltip.status.rejected");
  else label = t(modified ? "approvalStatus.draft" : "markerTooltip.status.newOverlay");
  return modifier ? `${label} (${modifier})` : label;
}

export function updateMarkerPosition(overlayId: string, corners: LatLng[]): void {
  const marker = registry.getMarker(overlayId);
  if (!marker) return;

  const centroid = calculateCentroidFromCorners(corners);
  if (centroid) marker.setLngLat([centroid.lng, centroid.lat]);
}
