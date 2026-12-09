<template>
  <Teleport :to="map.getCanvasContainer()">
    <svg
      v-if="frame"
      v-show="frame.visible"
      ref="svg"
      class="placement"
      @pointermove="move"
      @pointerup="release($event.pointerId, true)"
      @pointercancel="release($event.pointerId, false)"
      @lostpointercapture="release($event.pointerId, false)"
      @mousedown="stopMapDrag"
      @touchstart="stopMapDrag"
      @click.stop
    >
      <path
        v-if="crop"
        :d="frame.outline + frame.window"
        fill="#000"
        fill-opacity=".45"
        fill-rule="evenodd"
      />
      <path
        :d="frame.window"
        fill="transparent"
        stroke="#3b82f6"
        stroke-width="2"
        :stroke-dasharray="!crop && image.status !== 'approved' ? '6 4' : undefined"
        :class="{ surface: !crop }"
        @pointerdown="start($event, 'surface')"
      />
      <g
        v-for="index in cornerIndices"
        :key="index"
        :transform="`translate(${frame.handles[index].x},${frame.handles[index].y})`"
        :style="{ cursor: crop ? (index % 2 ? 'ew-resize' : 'ns-resize') : 'crosshair' }"
        class="handle"
        @pointerdown="start($event, index)"
      >
        <rect x="-22" y="-22" width="44" height="44" fill="transparent" />
        <rect
          x="-7"
          y="-7"
          width="14"
          height="14"
          rx="1"
          stroke-width="2"
          :fill="crop ? '#fff' : '#ff8800'"
          :stroke="crop ? '#3b82f6' : '#fff'"
        />
      </g>
    </svg>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watchEffect } from "vue";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { OverlayObject, LatLng } from "@/types";
import { overlayMinZoom } from "@/constants/mapConstants";
import { raiseOverlayImage } from "@/services/overlay/mapLayers";
import { cropCorners, edgeMidpoints } from "@/services/overlay/crop";
import { cornerIndices, mapQuad, type Corner } from "@/services/overlay/transform";
import { usePlacementSession, type Point } from "@/services/overlay/placementSession";

const { map, image } = defineProps<{ map: MapLibreMap; image: OverlayObject }>();
const svg = useTemplateRef<SVGSVGElement>("svg");
const session = usePlacementSession(image.id, ({ x, y }) => map.unproject([x, y]));
const { state, footprint, startCrop, applyCrop } = session;
const crop = computed(() => "bounds" in state.value);

function worldOffset(lng: number): number {
  return map.getRenderWorldCopies() ? Math.round((map.getCenter().lng - lng) / 360) * 360 : 0;
}

function projectFrame() {
  const quad = footprint.value;
  if (!quad) return null;
  const visible = map.getZoom() >= overlayMinZoom();
  const offset = worldOffset(quad[0].lng);
  const project = ({ lng, lat }: LatLng) => map.project([lng + offset, lat]);
  const points = mapQuad(quad, project);
  const path = (ring: typeof points) => `M${ring.map((p) => `${p.x},${p.y}`).join("L")}Z`;
  const outline = path(points);
  const current = state.value;
  if (!("bounds" in current)) return { visible, outline, window: outline, handles: points };
  const window = mapQuad(cropCorners(current.base, current.bounds), project);
  const handles = mapQuad(edgeMidpoints(current.base, current.bounds), project);
  return { visible, outline, window: path(window), handles };
}

const frame = shallowRef<ReturnType<typeof projectFrame>>(null);
function draw(): void {
  frame.value = projectFrame();
}
watchEffect(draw);
map.on("move", draw);
map.on("resize", draw);

function stopMapDrag(event: MouseEvent | TouchEvent): void {
  if ("touches" in event ? event.touches.length === 1 : event.button === 0) event.stopPropagation();
}

function screen(event: PointerEvent): Point {
  const box = map.getCanvas().getBoundingClientRect();
  return {
    x: ((event.clientX - box.left) * map.getCanvas().clientWidth) / box.width,
    y: ((event.clientY - box.top) * map.getCanvas().clientHeight) / box.height,
  };
}

function start(event: PointerEvent, handle: "surface" | Corner): void {
  const quad = footprint.value;
  if (!quad || !svg.value || !event.isPrimary || event.button !== 0) return;
  const grab = screen(event);
  const world = worldOffset(quad[0].lng);
  const point = handle === "surface" ? grab : frame.value?.handles[handle];
  if (!point) return;
  const pointer = {
    pointer: event.pointerId,
    start: grab,
    world,
    offset: { x: point.x - grab.x, y: point.y - grab.y },
  };
  if (!session.begin(handle, pointer)) return;
  if (!crop.value) raiseOverlayImage(image.id);
  svg.value.setPointerCapture(event.pointerId);
}

function move(event: PointerEvent): void {
  if (event.pointerId === session.pointerId.value) session.move(event.pointerId, screen(event));
}

function release(pointer: number, commit: boolean): void {
  if (session.finishPointer(pointer, commit) && svg.value?.hasPointerCapture(pointer)) {
    svg.value.releasePointerCapture(pointer);
  }
}

function secondPointer(event: PointerEvent): void {
  const active = session.pointerId.value;
  if (active !== null && active !== event.pointerId) release(active, false);
}
document.addEventListener("pointerdown", secondPointer, true);

function cancel(): void {
  const active = session.pointerId.value;
  if (active !== null) release(active, false);
  session.cancel();
}

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", secondPointer, true);
  map.off("move", draw);
  map.off("resize", draw);
  cancel();
});
defineExpose({
  crop,
  applying: computed(() => state.value.kind === "applying"),
  startCrop,
  applyCrop,
  cancel,
});
</script>

<style scoped>
.placement {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.surface,
.handle {
  pointer-events: all;
  touch-action: none;
}
.surface {
  cursor: move;
}
</style>
