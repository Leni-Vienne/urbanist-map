import { t } from "@/locales";
import { getMapOrNull } from "@/services/core/map";
import { toastError } from "@/services/core/toast";
import { useAuthStore } from "@/stores/authStore";
import { useContributionStore } from "@/stores/contributionStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { displayedMapImage, resolveOverlayCorners } from "@/services/overlay/data";
import {
  getRenderedOverlayIdsTopToBottom,
  getRasterCorners,
  raiseOverlayImage,
} from "@/services/overlay/mapLayers";
import { polygonContains, polygonFromCorners } from "@shared/geometry";
import type { LatLng, MapImage } from "@/types/index";
import { useModerationStore } from "@/stores/moderationStore";
import { overlayMinZoom } from "@/constants/mapConstants";
import { mobileAwareFlyToBounds } from "@/services/core/mapNavigation";
import { buildLngLatBounds } from "@/utils/cornersBounds";

export function openOverlayDetail(id: string, camera: "keep" | "frame" = "keep") {
  const ui = useUiStore();
  const image = displayedMapImage(id);
  if (!image) return false;
  if (ui.inlineOverlayId !== id)
    ui.select({ kind: "overlay", overlayId: id, projectId: image.projectId });
  raiseOverlayImage(id);
  if (camera === "frame") frameOverlay(image);
  return true;
}

function frameOverlay(image: MapImage) {
  const corners = resolveOverlayCorners(image);
  if (corners && getMapOrNull())
    mobileAwareFlyToBounds(buildLngLatBounds(corners), { minZoom: overlayMinZoom(), maxZoom: 18 });
}

export async function showOverlayOnMap(id: string): Promise<boolean> {
  const ui = useUiStore();
  const current = ui.beginNavigation();
  const map = getMapOrNull();
  if (!displayedMapImage(id)) {
    const published = usePublishedStore();
    await (published.ready ? published.refresh() : published.ensureLoaded());
  }
  if (!current() || !map || map !== getMapOrNull()) return false;
  if (openOverlayDetail(id, "frame")) return true;
  toastError(t("overlay.navigationFailed"), t("submission.overlayUnavailable"));
  return false;
}

export async function editImage(id: string, action: "edit" | "replace" = "edit") {
  const ui = useUiStore();
  if (!useAuthStore().isAuthenticated) {
    ui.authModalVisible = true;
    return;
  }
  const overlays = useOverlayStore();
  if (overlays.getMapImage(id)?.status === "approved") {
    const current = ui.beginNavigation();
    const contributions = useContributionStore();
    await contributions.ensureLoaded();
    if (!contributions.loaded || !current()) return;
  }
  const image = overlays.getMapImage(id);
  if (!image) {
    toastError(t("submission.overlayUnavailable"));
    return;
  }
  const recenter = ui.selectedOverlayId !== id;
  try {
    if (!ui.openOverlayEditor(id, action)) return;
    raiseOverlayImage(id);
    if (recenter) frameOverlay(image);
  } catch (error) {
    toastError(error instanceof Error ? error.message : t("submission.overlayUnavailable"));
  }
}

// A suggested position can be outside the published border used for moderation.
export function selectRenderedOverlayAtPoint(point: LatLng): boolean {
  const contributions = useUiStore().mapMode === "contributions";
  const preview = useModerationStore().previewState;
  for (const id of getRenderedOverlayIdsTopToBottom()) {
    const corners = getRasterCorners(id);
    if (
      !corners ||
      !polygonContains(polygonFromCorners(corners).coordinates, [point.lng, point.lat])
    )
      continue;
    const suggested = preview?.side === "suggested" && preview.change.entityId === id;
    if (contributions || suggested || displayedMapImage(id)?.status === "pending")
      return openOverlayDetail(id);
  }
  return false;
}
