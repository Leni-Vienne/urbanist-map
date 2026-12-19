<template>
  <div class="absolute inset-0 overflow-hidden">
    <!-- Mode border overlay - separate from map container to avoid map rendering issues -->
    <div
      v-if="uiStore.editingOverlayId || uiStore.mapMode === 'moderation'"
      :class="[
        'absolute inset-0 border-4 pointer-events-none z-900 animate-[borderFadeIn_0.3s_ease-in-out]',
        uiStore.editingOverlayId ? 'border-amber-500' : 'border-blue-500',
      ]"
    ></div>

    <div
      id="mapDiv"
      class="absolute inset-0 w-full h-full"
      :class="{ 'osm-editor-open': uiStore.osmEditorOpen }"
    >
      <div
        v-if="isLoading"
        class="absolute inset-0 flex justify-center items-center bg-content-background"
      >
        <div class="text-center">
          <i class="pi pi-spin pi-spinner text-4xl"></i>
          <p class="mt-2">{{ t("pages.home.loadingMapAndData") }}</p>
        </div>
      </div>

      <!-- Top controls: Search (left) + User Menu and Settings (right) -->
      <div
        class="absolute top-4 left-4 right-4 flex justify-between items-start gap-2 md:gap-4 z-1000 pointer-events-none"
      >
        <CitySearch class="pointer-events-auto min-w-0 flex-[0_1_100%] md:flex-[0_1_280px]" />
        <div class="shrink-0 flex items-center gap-2 pointer-events-auto">
          <UserMenu />
          <SettingsButton />
        </div>
      </div>

      <!-- Map controls, stacked below the top controls -->
      <div class="absolute top-18 right-4 z-1000 flex flex-col items-end gap-3 pointer-events-none">
        <ZoomControls />
        <CompassControl />
      </div>

      <SatellitePreview />
      <RenderImageMarkers />
      <OverlayFloatingToolbar
        v-if="uiStore.selectedOverlayId && !uiStore.osmEditorOpen"
        :key="uiStore.selectedOverlayId"
        :overlay-id="uiStore.selectedOverlayId"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { toastError } from "@/services/core/toast";

import { ref, onMounted, onUnmounted, nextTick, defineAsyncComponent } from "vue";
import type { Map as MaplibreMap } from "maplibre-gl";

import { createMap, destroyMap, onMapReady } from "@/services/core/map";
import { registerMapInteractionListeners } from "@/services/map/tiles/layers";
import { useOpenCity } from "@/services/project/placeNavigation";
import { startMapRuntime } from "@/services/map/mapRuntime";
import { initMapLabelLanguage } from "@/services/map/mapLabelLanguage";
import { installPropertyPointDevTools } from "@/services/dev/propertyPoints";

import { useI18n } from "vue-i18n";
import { useUiStore } from "@/stores/uiStore";

import SatellitePreview from "@/components/map/SatellitePreview.vue";
import ZoomControls from "@/components/map/ZoomControls.vue";
import CompassControl from "@/components/map/CompassControl.vue";
import RenderImageMarkers from "@/components/map/RenderImageMarkers.vue";

const OverlayFloatingToolbar = defineAsyncComponent(
  () => import("@/components/map/OverlayFloatingToolbar.vue"),
);
const mapUIBundle = import("@/components/map/mapUIBundle");
const UserMenu = defineAsyncComponent(() => mapUIBundle.then((m) => m.UserMenu));
const CitySearch = defineAsyncComponent(() => mapUIBundle.then((m) => m.CitySearch));
const SettingsButton = defineAsyncComponent(() => mapUIBundle.then((m) => m.SettingsButton));

const uiStore = useUiStore();
const openCity = useOpenCity();
onUnmounted(onMapReady((map) => registerMapInteractionListeners(map, openCity)));

const { t } = useI18n();
const isLoading = ref(true);

// MapView owns exactly one MapLibre instance, from creation to removal. Leaving Home destroys it;
// returning builds a clean one.
let mountedMap: MaplibreMap | null = null;
let stopMapRuntime: (() => void) | null = null;

onMounted(() => {
  initMapLabelLanguage();
  if (import.meta.env.DEV) installPropertyPointDevTools();
  void initializeMapAndOverlays();
});

onUnmounted(handleMapViewUnmount);

async function initializeMapAndOverlays() {
  try {
    const target = createMap();
    mountedMap = target;

    // Settle the canvas to the container size before wiring layers, so MapLibre doesn't
    // fetch tiles twice (once per view change) when the dimensions correct.
    await nextTick();
    if (mountedMap !== target) return;
    target.resize();

    stopMapRuntime = startMapRuntime(target);
  } catch (error) {
    handleMapViewUnmount();
    console.error("Error initializing map and overlays:", error);
    toastError(t("pages.home.errors.initializationError"));
  } finally {
    isLoading.value = false;
  }
}

function handleMapViewUnmount(): void {
  const target = mountedMap;
  mountedMap = null;
  if (!target) return;

  // Runs while the map is still alive: it hands every registry entry, marker and listener back.
  stopMapRuntime?.();
  stopMapRuntime = null;
  destroyMap(target);
}
</script>

<style scoped>
.map-feature-hover :deep(.maplibregl-canvas) {
  cursor: pointer;
}

.osm-editor-open :deep(.maplibregl-marker:not(.osm-editor-corner)) {
  visibility: hidden;
}

@keyframes borderFadeIn {
  from {
    opacity: 0;
  }

  to {
    opacity: 1;
  }
}

/* Move map attribution above mobile drawer handle */
@media (max-width: 768px) {
  :deep(.maplibregl-ctrl-attrib) {
    bottom: 4.5rem !important;
    right: 0.5rem !important;
    left: auto !important;
    background: rgba(255, 255, 255, 0.9) !important;
    backdrop-filter: blur(4px) !important;
    border-radius: 0.5rem !important;
    padding: 0.25rem 0.5rem !important;
    margin: 0 !important;
    font-size: 0.75rem !important;
    max-width: calc(100vw - 8rem) !important;
    position: fixed !important;
    display: block !important;
    visibility: visible !important;
    line-height: 1.3 !important;
    white-space: normal !important;
    word-break: break-word !important;
  }
}

/* MapLibre's attribution keeps its light background in dark mode, so the plain (non-link)
   text would inherit the dark-mode light text color and vanish. Force readable colors. */
:deep(.maplibregl-ctrl-attrib) {
  color: rgba(0, 0, 0, 0.75);
}

/* Global CSS for custom SVG markers */
:global(.custom-svg-marker) {
  background: none !important;
  border: none !important;
  box-shadow: none !important;
}
</style>
