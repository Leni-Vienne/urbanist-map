import { LngLatBounds } from "maplibre-gl";
import { t } from "@/locales";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { useModerationStore } from "@/stores/moderationStore";
import { getMapOrNull } from "@/services/core/map";
import { getOverlayBounds } from "@/services/overlay/markers";
import { getRasterCorners } from "@/services/overlay/mapLayers";
import { parseQuadValue } from "@/services/overlay/transform";
import { openOverlayDetail } from "@/services/overlay/selection";
import { mobileAwareFlyToBounds } from "@/services/core/mapNavigation";
import type { PendingChangeRequest } from "@/types/index";
import { toastError, toastWarn } from "@/services/core/toast";

export function previewGeometry(change: PendingChangeRequest, type: "old" | "new"): void {
  if (useUiStore().mapMode !== "moderation" || !getMapOrNull()) return;
  const side = type === "old" ? "current" : "suggested";
  const moderation = useModerationStore();

  if (change.fieldName !== "corners") return;

  const value = type === "old" ? change.oldValue : change.newValue;
  const corners = parseQuadValue(value);
  if (!corners) {
    toastWarn(t("overlay.invalidPosition"));
    return;
  }

  const overlayId = change.entityId;
  const wasRendered = getRasterCorners(overlayId) !== null;
  const isToggling = moderation.previewState?.change.id === change.id;
  const overlay = useOverlayStore().getOverlayById(overlayId);
  if (!overlay) {
    toastError(t("overlay.previewFailed"), t("overlay.imageUnavailable"));
    return;
  }

  try {
    // Capture the displayed bounds before changing intent or the edit position.
    const bounds = wasRendered && !isToggling ? getOverlayBounds(overlay) : null;
    const targetBounds = bounds ?? new LngLatBounds();
    for (const corner of corners) targetBounds.extend(corner);

    moderation.previewIntent = { changeId: change.id, side };
    openOverlayDetail(overlayId);
    mobileAwareFlyToBounds(targetBounds);
  } catch (error) {
    console.error("[changeRequestPreview] Failed to preview geometry:", error);
    toastError(t("overlay.previewFailed"));
  }
}
