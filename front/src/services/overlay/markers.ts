import { watchEffect } from "vue";
import * as maplibregl from "maplibre-gl";
import { getMap } from "@/services/core/map";
import { createOverlayMarkerElement, updateOverlayMarkerColor } from "@/services/core/markersSvg";
import { displayedMapImage, resolveOverlayCorners } from "@/services/overlay/data";
import { useUiStore } from "@/stores/uiStore";
import type { MapImage, MarkerColor } from "@/types/index";
import { t } from "@/locales";
import * as registry from "@/services/overlay/mapLayers";
import { openOverlayDetail } from "@/services/overlay/navigation";
import {
  calculateCentroidFromCorners,
  fitsOverlaySizeLimit,
  type Quad,
} from "@shared/overlayValidation";
import { hasOpenChangeRequest, showsSuggestedState } from "@/services/overlay/positionState";
import { isOverlayUnsaved } from "@/services/overlay/unsavedState";

export function createOverlayMarker(overlay: MapImage): void {
  const mlMap = getMap();
  // The replacement sits at the same spot, so a marker for the replaced one would confuse.
  if (overlay.status === "replaced") return;
  if (registry.getMarker(overlay.id)) return;

  const corners = resolveOverlayCorners(overlay);
  if (!corners) return;

  const centroid = calculateCentroidFromCorners(corners);

  const element = createOverlayMarkerElement("grey");

  const marker = new maplibregl.Marker({ element, anchor: "bottom" })
    .setLngLat([centroid.lng, centroid.lat])
    .addTo(mlMap);

  element.addEventListener("click", (e) => {
    e.stopPropagation();
    onMarkerClick(overlay.id);
  });

  const ui = useUiStore();
  element.addEventListener("mouseenter", () => {
    ui.hover = { kind: "project", projectId: overlay.projectId };
  });
  element.addEventListener("mouseleave", () => {
    ui.hover = null;
  });

  const id = overlay.id;
  const stop = watchEffect(() => {
    const current = displayedMapImage(id);
    if (!current) return;
    const { color, title } = markerAppearance(current, ui.mapMode === "moderation");
    updateOverlayMarkerColor(marker, color);
    element.title = title;
  });
  registry.setMarker(id, marker, stop);
}

function onMarkerClick(id: string) {
  const ui = useUiStore();
  if (ui.osmEditorOpen) return;
  if (ui.selectedOverlayId === id) ui.select(null);
  else openOverlayDetail(id, "frame");
}

const statusColors = { approved: "green", pending: "yellow", rejected: "red" } as const;

function markerAppearance(
  image: MapImage,
  moderating: boolean,
): { color: MarkerColor; title: string } {
  const { status } = image;
  const modified = !moderating && isOverlayUnsaved(image);
  const replacement = Boolean("replacesOverlayId" in image && image.replacesOverlayId);
  const request = hasOpenChangeRequest(image);
  const suggested = request && showsSuggestedState(image);
  const corners = moderating ? null : resolveOverlayCorners(image);

  let color: MarkerColor;
  if (corners && !fitsOverlaySizeLimit(corners)) color = "red";
  else if (replacement && modified && status !== "approved") color = "purple";
  else if (suggested && !modified) color = "yellow";
  else if (!moderating && modified) color = "orange";
  else if (status !== "draft" && status !== "replaced") color = statusColors[status];
  else color = moderating ? "grey" : "orange";

  return { color, title: markerTitle(image, modified, request, suggested) };
}

function markerTitle(
  image: MapImage,
  modified: boolean,
  request: boolean,
  suggested: boolean,
): string {
  let label: string;
  let modifier = "";
  const { status } = image;
  if (status !== "approved" && image.replacesOverlayId)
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

export function updateMarkerPosition(overlayId: string, corners: Quad): void {
  const marker = registry.getMarker(overlayId);
  if (!marker) return;

  const centroid = calculateCentroidFromCorners(corners);
  marker.setLngLat([centroid.lng, centroid.lat]);
}
