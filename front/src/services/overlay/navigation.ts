import { t } from "@/locales";
import { mobileAwareFlyTo, mobileAwareFlyToBounds } from "@/services/core/mapNavigation";
import { useOverlayStore } from "@/stores/overlayStore";
import type { OverlayObject, TileOverlayData } from "@/types/index";
import { openOverlayDetail } from "@/services/overlay/selection";
import { getMarker } from "@/services/overlay/mapLayers";
import { getOverlayBounds } from "@/services/overlay/markers";
import { toastError } from "@/services/core/toast";
import { overlayMinZoom } from "@/constants/mapConstants";
import { useAuthStore } from "@/stores/authStore";
import { useFocusStore } from "@/stores/focusStore";
import { useUiStore } from "@/stores/uiStore";
import { getMapOrNull } from "@/services/core/map";

// Helper to zoom to overlay bounds
function zoomToOverlayBounds(overlay: OverlayObject): void {
  // Try to get bounds from overlay data (works whether the image layer exists or not)
  const overlayBounds = getOverlayBounds(overlay);
  if (overlayBounds) {
    mobileAwareFlyToBounds(overlayBounds, {
      minZoom: overlayMinZoom(),
      maxZoom: 18,
    });
    return;
  }

  // Fall back to marker position if bounds unavailable
  const marker = getMarker(overlay.id);
  if (marker) mobileAwareFlyTo(marker.getLngLat(), 17);
}

async function ensureOverlayLoaded(overlayId: string): Promise<OverlayObject> {
  const overlay = await useOverlayStore().loadOverlay(overlayId);
  if (!overlay) throw new Error(t("submission.overlayUnavailable"));
  return overlay;
}

function isEditableImage(image: OverlayObject, action: "edit" | "replace"): boolean {
  if (image.projectId === null || image.status === "rejected" || image.status === "replaced")
    return false;
  if (action === "replace") return image.status === "approved";
  if (image.status === "pending") return image.authorId === useAuthStore().user?.id;
  return true;
}

function reportEditError(error: unknown): void {
  toastError(error instanceof Error ? error.message : t("submission.overlayUnavailable"));
}

export async function editImage(id: string, action: "edit" | "replace" = "edit"): Promise<void> {
  const ui = useUiStore();
  if (!useAuthStore().isAuthenticated) {
    ui.openAuthModal();
    return;
  }
  const focus = useFocusStore();
  const current = focus.beginNavigation();
  let image: OverlayObject;
  try {
    image = await ensureOverlayLoaded(id);
  } catch (error) {
    if (current()) reportEditError(error);
    return;
  }
  if (!current() || !ui.canEditImages || !isEditableImage(image, action)) return;

  try {
    if (ui.activeTab !== "contribute" && !ui.selectTab("contribute")) return;
    if (!ui.openOverlayEditor(id)) return;
    if (focus.selectedOverlayId !== id && getMapOrNull()) selectAndCenterOverlay(id);
    else openOverlayDetail(id);
    if (action === "replace" && image.projectId) {
      ui.openImageUpload({
        type: "upload",
        step: "overlay",
        projectId: image.projectId,
        replacesOverlayId: id,
      });
    }
  } catch (error) {
    reportEditError(error);
  }
}

export function closeImageEditor(id: string): void {
  const ui = useUiStore();
  const wasSelected = ui.editingOverlayId === id;
  ui.closeOverlayEditor(id);
  if (!wasSelected) return;
  const image = useOverlayStore().getOverlayById(id);
  const focus = useFocusStore();
  if (ui.activeTab === "contribute" && !image?.projectId) focus.setSelectionTarget(null);
  else if (image?.projectId && image.status !== "approved")
    focus.setSelectionTarget({ kind: "project", projectId: image.projectId });
}

/**
 * Navigates to a specific overlay by ID (loads + selects + centers).
 */
export async function navigateToOverlay(overlayId: string): Promise<boolean> {
  const isCurrent = useFocusStore().beginNavigation();
  const uiStore = useUiStore();
  const mode = uiStore.mapMode;
  const target = getMapOrNull();
  try {
    await ensureOverlayLoaded(overlayId);
  } catch (error) {
    if (!isCurrent() || getMapOrNull() !== target || uiStore.mapMode !== mode) return false;
    throw error;
  }
  if (!isCurrent() || !target || getMapOrNull() !== target || uiStore.mapMode !== mode)
    return false;
  return selectAndCenterOverlay(overlayId);
}

export async function showOverlayOnMap(overlayId: string): Promise<void> {
  try {
    await navigateToOverlay(overlayId);
  } catch (error) {
    console.error("Failed to navigate to overlay:", error);
    toastError(t("overlay.navigationFailed"), error instanceof Error ? error.message : undefined);
  }
}

export function selectAndCenterOverlay(image: string | TileOverlayData): boolean {
  if (!getMapOrNull()) return false;
  openOverlayDetail(image);
  const overlayId = typeof image === "string" ? image : image.id;
  const overlay = useOverlayStore().getOverlayById(overlayId);
  if (!overlay) return false;
  zoomToOverlayBounds(overlay);
  return true;
}
