import { useSubmissionStore } from "@/stores/submissionStore";
import { mobileAwareFlyTo } from "@/services/core/mapNavigation";
import type { Map as MaplibreMap } from "maplibre-gl";
import { getMap, getMapOrNull } from "@/services/core/map";
import { transformToCorners } from "@/services/overlay/transform";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import { useAuthStore } from "@/stores/authStore";
import { useProjectStore } from "@/stores/projectStore";
import { t } from "@/locales";
import { overlayMinZoom } from "@/constants/mapConstants";
import type { LatLng, Project } from "@/types/index";
import { openOverlayDetail } from "@/services/overlay/selection";
import { watch } from "vue";

const DEFAULT_OVERLAY_WIDTH_METERS = 100;
const NEW_OVERLAY_ZOOM = 16;

function loadImageAspect(imageUrl: string): Promise<number> {
  return new Promise((resolve) => {
    const image = new Image();
    image.addEventListener("load", () => {
      const aspect = image.naturalWidth / image.naturalHeight;
      resolve(Number.isFinite(aspect) && aspect > 0 ? aspect : 1);
    });
    image.addEventListener("error", () => resolve(1));
    image.src = imageUrl;
  });
}

function defaultCorners(center: LatLng, aspect: number): LatLng[] {
  return transformToCorners({
    center,
    width: DEFAULT_OVERLAY_WIDTH_METERS,
    height: DEFAULT_OVERLAY_WIDTH_METERS / aspect,
    bearing: 0,
  });
}

function resolveNewOverlayPlacement(target: MaplibreMap, project: Project | null) {
  if (
    target.getZoom() < overlayMinZoom() &&
    typeof project?.lat === "number" &&
    typeof project.lng === "number"
  ) {
    return { center: { lat: project.lat, lng: project.lng }, zoomToProject: true };
  }
  const center = target.getCenter();
  return { center: { lat: center.lat, lng: center.lng }, zoomToProject: false };
}

export async function createLocalOverlay(
  imageUrl: string,
  projectId: string,
  replacesOverlayId?: string,
  originalFilename?: string,
): Promise<void> {
  if (useSubmissionStore().isSubmitting) return;
  const session = useAuthStore().currentSession();
  const ui = useUiStore();
  if (!session.userId || ui.mapMode === "moderation") return;
  const target = getMap();
  const overlayStore = useOverlayStore();
  const project = useProjectStore().getProjectById(projectId);
  const placement = resolveNewOverlayPlacement(target, project);

  const id = crypto.randomUUID();
  if (placement.zoomToProject) {
    mobileAwareFlyTo(placement.center, NEW_OVERLAY_ZOOM);
  }

  const focus = useFocusStore();
  const previousSelection = focus.selection;
  let cancelled = false;
  const stopWatchingMode = watch(
    [() => ui.mapMode, () => ui.activeTab, () => ui.editor, () => ui.editingOverlayId],
    () => {
      cancelled = true;
    },
    { flush: "sync" },
  );
  let aspect = 1;
  try {
    aspect = await loadImageAspect(imageUrl);
  } finally {
    stopWatchingMode();
  }
  // Submission can start while the image is being decoded.
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (cancelled || useSubmissionStore().isSubmitting) return;
  if (
    getMapOrNull() !== target ||
    !session.isCurrent() ||
    !useProjectStore().getProjectById(projectId)
  )
    return;

  const corners = defaultCorners(placement.center, aspect);
  const now = new Date();
  overlayStore.addLocalOverlay({
    id,
    projectId,
    imageUrl,
    baselineCorners: corners,
    status: null,
    baselineCaption: null,
    filename:
      originalFilename ||
      (imageUrl.startsWith("data:") ? `pending-${id}.webp` : (imageUrl.split("/").at(-1) ?? "")),
    replacesOverlayId: replacesOverlayId ?? null,
    caption: replacesOverlayId
      ? t("overlay.replacementCaption", {
          name: overlayStore.getOverlayById(replacesOverlayId)?.caption ?? t("overlay.untitled"),
        })
      : null,
    authorId: session.userId,
    createdAt: now,
    updatedAt: now,
  });
  if (focus.selection === previousSelection && ui.openOverlayEditor(id)) openOverlayDetail(id);
}
