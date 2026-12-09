<template>
  <OverlayPlacement
    v-if="toolbarMap && editableImage"
    :key="editableImage.id"
    ref="placement"
    :map="toolbarMap"
    :image="editableImage"
  />
  <div
    ref="toolbar"
    hidden
    class="overlay-toolbar absolute top-0 left-0 z-620 pointer-events-auto flex flex-col items-center gap-1 font-sans"
    @click.stop
    @mousedown.stop
    @dblclick.stop
    @touchstart.stop
  >
    <!-- Overlay name, shown above the controls when the overlay has a caption -->
    <div
      v-if="(overlayName || statusLabel) && !placement?.crop"
      class="max-w-60 truncate bg-content-background border border-surface rounded-md py-0.5 px-2 shadow-[0_4px_12px_rgba(0,0,0,0.2)] text-[13px] font-medium text-color"
    >
      {{ overlayName }} <span v-if="statusLabel" class="text-muted-color">{{ statusLabel }}</span>
    </div>
    <div
      class="flex items-center gap-0.5 bg-content-background border border-surface rounded-lg py-1 px-1.5 shadow-[0_4px_12px_rgba(0,0,0,0.2)] whitespace-nowrap"
    >
      <!-- Crop sub-mode: trim the image, then confirm or cancel -->
      <template v-if="placement?.crop">
        <button
          :title="t('toolbar.cropConfirm')"
          :disabled="placement?.applying"
          class="overlay-tool"
          @click="placement?.applyCrop()"
        >
          <i class="pi pi-check" />
        </button>
        <button :title="t('toolbar.cropCancel')" class="overlay-tool" @click="placement?.cancel()">
          <i class="pi pi-times" />
        </button>
      </template>
      <template v-else>
        <!-- Opacity slider -->
        <input
          type="range"
          min="0"
          max="100"
          v-model.number="opacity"
          :title="`Opacity: ${opacity}%`"
          class="w-18 h-1 cursor-pointer accent-(--p-primary-color)"
        />
        <span class="text-[13px] text-muted-color min-w-7 text-right">{{ opacity }}%</span>

        <!-- Bring image to front / send to back, only when it overlaps a project shape -->
        <template v-if="canStack">
          <span class="w-px h-4.5 bg-content-border-color mx-0.5 shrink-0" />
          <button
            :title="isInFront ? t('toolbar.sendToBack') : t('toolbar.bringToFront')"
            class="overlay-tool"
            @click="setOverlayInFront(overlayId, !isInFront)"
          >
            <i :class="isInFront ? 'pi pi-arrow-down' : 'pi pi-arrow-up'" />
          </button>
        </template>

        <button
          v-if="!canEditPlacement && !uiStore.editingOverlayId && uiStore.mapMode !== 'moderation'"
          :title="t('contribute.editImage')"
          :aria-label="t('contribute.editImage')"
          class="overlay-tool"
          @click="editImage(overlayId)"
        >
          <i class="pi pi-pencil" />
        </button>
        <!-- Edit-only tools -->
        <fieldset v-if="canEditPlacement" :disabled="submissionStore.isSubmitting" class="contents">
          <span class="w-px h-4.5 bg-content-border-color mx-0.5 shrink-0" />
          <button
            :title="t('toolbar.undo')"
            :disabled="!canUndo"
            class="overlay-tool"
            @click="undo()"
          >
            <i class="pi pi-undo" />
          </button>
          <button v-if="canRedo" :title="t('toolbar.redo')" class="overlay-tool" @click="redo()">
            <i class="pi pi-refresh" />
          </button>
          <button
            v-if="canCrop"
            :title="t('toolbar.crop')"
            class="overlay-tool"
            @click="placement?.startCrop()"
          >
            <Crop :size="16" />
          </button>
        </fieldset>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onUnmounted, useTemplateRef } from "vue";
import type { Map as MaplibreMap } from "maplibre-gl";
import { useI18n } from "vue-i18n";
import Crop from "@lucide/vue/dist/esm/icons/crop.mjs";

import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import type { LatLng } from "@/types";
import { onMapReady } from "@/services/core/map";
import {
  getRasterCorners,
  setOverlayImageOpacity,
  setOverlayInFront,
  isOverlayInFront,
  overlayOverlapsProjectShape,
  getOverlayOpacity,
} from "@/services/overlay/mapLayers";
import OverlayPlacement from "./OverlayPlacement.vue";

import { editImage } from "@/services/overlay/navigation";
import { undo, redo } from "@/services/overlay/history";
import { imageStatusKey } from "@/services/overlay/unsavedState";
import { overlayMinZoom } from "@/constants/mapConstants";

const { t } = useI18n();
const overlayStore = useOverlayStore();
const uiStore = useUiStore();
const submissionStore = useSubmissionStore();
const { overlayId } = defineProps<{ overlayId: string }>();
const selectedOverlay = computed(() => overlayStore.getOverlayById(overlayId));
const canEditPlacement = computed(
  () => uiStore.editingOverlayId === overlayId && !selectedOverlay.value?.showApprovedPosition,
);
const editableImage = computed(() =>
  canEditPlacement.value && !submissionStore.isSubmitting && getRasterCorners(overlayId)
    ? selectedOverlay.value
    : null,
);
const placement = useTemplateRef<InstanceType<typeof OverlayPlacement>>("placement");
const toolbar = useTemplateRef<HTMLDivElement>("toolbar");
const toolbarMap = shallowRef<MaplibreMap | null>(null);
const opacity = computed({
  get: () => Math.round(getOverlayOpacity(overlayId) * 100),
  set: (percent: number) => setOverlayImageOpacity(overlayId, percent / 100),
});
const isInFront = computed(() => isOverlayInFront(overlayId));
const canStack = ref(false);

type ScreenPoint = { x: number; y: number };

function clipAtEdge(points: ScreenPoint[], axis: "x" | "y", limit: number, direction: 1 | -1) {
  let previous = points.at(-1);
  if (!previous) return points;

  const clipped: ScreenPoint[] = [];
  let previousDistance = direction * (previous[axis] - limit);
  for (const point of points) {
    const distance = direction * (point[axis] - limit);
    if (distance >= 0 !== previousDistance >= 0) {
      const fraction = previousDistance / (previousDistance - distance);
      clipped.push({
        x: previous.x + fraction * (point.x - previous.x),
        y: previous.y + fraction * (point.y - previous.y),
      });
    }
    if (distance >= 0) clipped.push(point);
    previous = point;
    previousDistance = distance;
  }
  return clipped;
}

function getToolbarAnchor(map: MaplibreMap, corners: LatLng[]) {
  const first = corners[0];
  const { clientWidth, clientHeight } = map.getContainer();
  if (!first || !clientWidth || !clientHeight) return null;

  const longitudeOffset = map.getRenderWorldCopies()
    ? Math.round((map.getCenter().lng - first.lng) / 360) * 360
    : 0;
  const projected = corners.map(({ lng, lat }) => map.project([lng + longitudeOffset, lat]));
  const aboveBottom = clipAtEdge(projected, "y", clientHeight, -1);
  // A rotated quad can miss a viewport corner even when its bounding box overlaps the screen.
  const footprint = clipAtEdge(clipAtEdge(aboveBottom, "x", 0, 1), "x", clientWidth, -1);
  if (!footprint.some((point) => point.y > 0)) return null;

  const y = Math.min(...footprint.map((point) => point.y));
  if (y >= clientHeight) return null;

  const cornerXs = projected.map((point) => point.x).toSorted((a, b) => a - b);
  const [, secondCornerY = 0] = projected.map((point) => point.y).toSorted((a, b) => a - b);
  const bottomClipped = projected.some((point) => point.y > clientHeight);
  return {
    // The toolbar stays horizontally centered on the full image as the bottom edge clips it.
    x: (Math.min(...cornerXs) + Math.max(...cornerXs)) / 2,
    y,
    leftBound: Math.min(0, cornerXs[1] ?? 0),
    rightBound: Math.max(clientWidth, cornerXs.at(-2) ?? clientWidth),
    secondCornerY,
    opacity: bottomClipped ? Math.min(1, (clientHeight - y) / 24) : 1,
  };
}

// The front/back button only matters when the image sits over a project shape (otherwise toggling
// has no visible effect). Re-evaluated on selection, map move, and while the overlay is dragged.
function refreshCanStack() {
  if (toolbar.value?.hidden !== false) return;
  const corners = getRasterCorners(overlayId);
  canStack.value = corners ? overlayOverlapsProjectShape(corners) : false;
}

let lastOverlapCheckTs = 0;

function syncAnchor() {
  const element = toolbar.value;
  if (!toolbarMap.value || !element) return;
  const threshold = overlayMinZoom();
  const corners = toolbarMap.value.getZoom() >= threshold ? getRasterCorners(overlayId) : null;
  const anchor = corners && getToolbarAnchor(toolbarMap.value, corners);
  if (!anchor) {
    element.hidden = true;
    return;
  }

  element.style.setProperty("--overlay-anchor-x", `${anchor.x}px`);
  element.style.setProperty("--overlay-anchor-y", `${anchor.y}px`);
  element.style.setProperty("--overlay-left-bound", `${anchor.leftBound}px`);
  element.style.setProperty("--overlay-right-bound", `${anchor.rightBound}px`);
  element.style.setProperty("--overlay-second-corner-y", `${anchor.secondCornerY}px`);
  element.style.opacity = String(anchor.opacity);

  // Throttled so a drag onto/off a project shape updates the button without querying every frame.
  const now = performance.now();
  const checkOverlap = element.hidden || now - lastOverlapCheckTs > 200;
  element.hidden = false;
  if (checkOverlap) {
    lastOverlapCheckTs = now;
    refreshCanStack();
  }
}

const stopWaitingForMap = onMapReady((mlMap) => {
  toolbarMap.value = mlMap;
  mlMap.on("render", syncAnchor);
  mlMap.on("moveend", refreshCanStack);
  syncAnchor();
});
onMounted(syncAnchor);

onUnmounted(() => {
  stopWaitingForMap();
  toolbarMap.value?.off("render", syncAnchor);
  toolbarMap.value?.off("moveend", refreshCanStack);
  toolbarMap.value = null;
});

const overlayName = computed(displayedCaption);
function displayedCaption() {
  const image = selectedOverlay.value;
  if (!image) return null;
  return uiStore.mapMode === "moderation" || uiStore.showsOverlayDraft(image.id)
    ? image.caption
    : image.baselineCaption;
}
const statusLabel = computed(selectedStatus);
function selectedStatus() {
  const image = selectedOverlay.value;
  if (!image || !canEditPlacement.value || uiStore.activeTab === "contribute") return null;
  return t(imageStatusKey(image));
}

const canCrop = computed(() => selectedOverlay.value?.status === null);

const canUndo = computed(() => selectedOverlay.value?.history?.canUndo ?? false);
const canRedo = computed(() => selectedOverlay.value?.history?.canRedo ?? false);
</script>

<style scoped>
.overlay-toolbar {
  /* Each inset moves with the image once two corners cross that edge. */
  translate: clamp(
      calc(var(--overlay-left-bound) + 8px),
      calc(var(--overlay-anchor-x) - 50%),
      calc(var(--overlay-right-bound) - 100% - 8px)
    )
    max(
      calc(var(--overlay-anchor-y) - 100% - 20px),
      calc(64px + min(0px, var(--overlay-second-corner-y)))
    );
}

.overlay-toolbar[hidden] {
  display: none;
}

.overlay-tool {
  display: grid;
  place-items: center;
  min-width: 26px;
  height: 26px;
  border-radius: 6px;
  color: var(--p-text-muted-color);
  cursor: pointer;
}
.overlay-tool:hover {
  background: var(--p-content-hover-background);
}
.overlay-tool:disabled {
  opacity: 0.35;
  cursor: default;
}
</style>
