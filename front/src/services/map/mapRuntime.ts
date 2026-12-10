// Application resources tied to a MapLibre instance and released while it is still alive.
// Application state (overlay store, focus, history, preferences) outlives any one map.
import { effectScope, onScopeDispose, watch } from "vue";
import { useAuthStore } from "@/stores/authStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import type { Map as MaplibreMap } from "maplibre-gl";
import { mapRotationEnabled } from "@/services/core/settings";
import { useContributionStore } from "@/stores/contributionStore";
import { useModerationStore } from "@/stores/moderationStore";
import { startBasemap } from "@/services/map/tiles/basemap";
import { initVectorTileSync } from "@/services/map/tiles/sync";
import {
  renderPendingFootprints,
  watchPendingFootprints,
} from "@/services/map/tiles/pendingSources";
import {
  watchTileLayerState,
  syncTileLayerState,
  syncModeVectorFilters,
} from "@/services/map/tiles/layers";
import { watchMapAreaOutline } from "@/services/map/mapAreaOutline";
import {
  clearMapObjectRegistry,
  installOverlayStyleSwitchHandling,
} from "@/services/overlay/mapLayers";
import { getMapOrNull, onStyleSwitch } from "@/services/core/map";
import { createViewportRenderLoop } from "@/services/map/viewportRenderLoop";
import { registerOverlayHistoryShortcuts } from "@/services/overlay/history";

// Toggling the rotation setting locks/unlocks drag-rotate, pitch-with-rotate and two-finger touch
// pitch; locking also snaps the camera back to north so the map never stays stuck at an angle.
function watchRotationSetting(target: MaplibreMap): void {
  function applyRotation(enabled: boolean): void {
    if (enabled) {
      target.dragRotate.enable({ movement: "linear" });
      target.touchZoomRotate.enableRotation();
      target.touchPitch.enable();
      return;
    }
    target.dragRotate.disable();
    target.touchZoomRotate.disableRotation();
    target.touchPitch.disable();
    target.resetNorthPitch();
  }

  watch(mapRotationEnabled, applyRotation);
}

/** Own reactive watchers and external resources until MapView removes the still-live map. */
export function startMapRuntime(target: MaplibreMap): () => void {
  const authStore = useAuthStore();
  const uiStore = useUiStore();
  const scope = effectScope(true);
  const renderLoop = createViewportRenderLoop(target);

  try {
    scope.run(() => {
      onScopeDispose(() => {
        renderLoop.stop();
        if (getMapOrNull() === target) {
          clearMapObjectRegistry();
          // Viewport membership expires; selected data, drafts and mode sessions survive remounts.
          useOverlayStore().replaceTileOverlays(new Map());
        }
      });
      useOverlayStore().replaceTileOverlays(new Map());
      watchRotationSetting(target);
      watch(
        () => authStore.user?.id,
        () => {
          clearMapObjectRegistry();
          renderLoop.run();
        },
        { flush: "sync" },
      );
      watch(
        [() => uiStore.mapMode, () => uiStore.contributionTabActive, () => authStore.user?.id],
        ([mode, , userId], [previousMode, previousContributionTabActive, previousUserId]) => {
          if (mode !== "moderation") useModerationStore().clearMapSession();
          if (mode !== previousMode) syncModeVectorFilters();
          if (mode !== "contributions") return;
          const contributions = useContributionStore();
          if (
            contributions.loading ||
            (userId === previousUserId && previousContributionTabActive && contributions.loaded)
          )
            return;
          void contributions.refresh().catch((error: unknown) => {
            console.error("Contribution refresh failed", error);
          });
        },
        { immediate: true },
      );
      watchPendingFootprints();
      watchTileLayerState();
      onScopeDispose(registerOverlayHistoryShortcuts());
      onScopeDispose(watchMapAreaOutline());
      onScopeDispose(installOverlayStyleSwitchHandling());
      target.on("moveend", renderLoop.run);
      onScopeDispose(() => {
        target.off("moveend", renderLoop.run);
      });
      onScopeDispose(
        onStyleSwitch((phase) => {
          if (phase === "after") {
            renderPendingFootprints();
            syncTileLayerState();
            renderLoop.run();
          }
        }),
      );
      onScopeDispose(initVectorTileSync(target));
      onScopeDispose(startBasemap(target));
    });
  } catch (error) {
    scope.stop();
    throw error;
  }
  return () => {
    scope.stop();
  };
}
