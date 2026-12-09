<template>
  <!-- Full-size image lightbox: scroll to zoom (toward cursor), drag to pan, double-click to reset -->
  <Dialog
    v-model:visible="visible"
    modal
    dismissableMask
    :draggable="false"
    :show-header="false"
    :pt="{
      mask: { style: { '--px-mask-background': 'rgb(0 0 0 / 85%)' } },
      root: {
        'aria-label': image?.header,
        'aria-labelledby': null,
        class: 'h-dvh w-full',
        style: {
          maxHeight: 'none',
          background: 'transparent',
          border: 0,
          boxShadow: 'none',
          pointerEvents: 'none',
        },
      },
      content: {
        class: 'grid place-items-center',
        style: { overflow: 'visible', padding: 0 },
      },
    }"
  >
    <div class="relative">
      <div
        ref="imageViewport"
        class="pointer-events-auto overflow-hidden touch-none"
        @wheel.prevent="handleWheel"
        @pointerdown="handlePointerDown"
        @pointermove="handlePointerMove"
        @pointerup="handlePointerUp"
        @pointercancel="handlePointerUp"
        @lostpointercapture="handlePointerUp"
        @dblclick="reset"
      >
        <img
          v-if="image"
          ref="lightboxImg"
          :src="image.url"
          :crossorigin="image.crossorigin"
          :referrerpolicy="image.referrerpolicy"
          class="lightbox-image block select-none"
          :class="zoom > 1 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'"
          :style="{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }"
          draggable="false"
          alt=""
        />
      </div>
      <button
        type="button"
        class="pointer-events-auto absolute top-2 right-2 z-10 grid size-11 cursor-pointer place-items-center rounded-full bg-black/70 text-white ring-1 ring-white/30 hover:bg-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        :aria-label="$t('common.close')"
        autofocus
        @click="visible = false"
      >
        <i class="pi pi-times" aria-hidden="true"></i>
      </button>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, useTemplateRef, watch } from "vue";

interface LightboxImage {
  url: string;
  header: string;
  crossorigin?: "use-credentials" | "anonymous" | "";
  referrerpolicy?: ReferrerPolicy;
}

// Call sites pass a nullable url (guarded upstream); open() no-ops when it is absent.
type LightboxSource = Omit<LightboxImage, "url"> & { url: string | null | undefined };

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

const image = ref<LightboxImage | null>(null);
const imgRef = useTemplateRef<HTMLImageElement>("lightboxImg");
const viewport = useTemplateRef<HTMLElement>("imageViewport");
const zoom = ref(1);
const pan = reactive({ x: 0, y: 0 });
let viewportSize = { width: 0, height: 0 };
const gesture = shallowRef<{ type: "pan" } | { type: "pinch"; distance: number } | null>(null);
const isPanning = computed(() => gesture.value?.type === "pan");

// Active pointers by id, so two simultaneous touches can drive pinch-to-zoom.
const pointers = new Map<number, { x: number; y: number }>();

const visible = computed({
  get: () => image.value !== null,
  set: (value: boolean) => {
    if (!value) image.value = null;
  },
});

function open(next: LightboxSource) {
  if (!next.url) return;
  image.value = { ...next, url: next.url };
}

function reset() {
  zoom.value = 1;
  pan.x = 0;
  pan.y = 0;
  const ids = [...pointers.keys()];
  pointers.clear();
  gesture.value = null;
  for (const id of ids) {
    if (viewport.value?.hasPointerCapture(id)) viewport.value.releasePointerCapture(id);
  }
}

function setPan(x: number, y: number) {
  // The untransformed image fills the viewport, with half the extra zoomed size on each side.
  const extraScale = (zoom.value - 1) / 2;
  const maxX = viewportSize.width * extraScale;
  const maxY = viewportSize.height * extraScale;
  pan.x = Math.min(maxX, Math.max(-maxX, x));
  pan.y = Math.min(maxY, Math.max(-maxY, y));
}

// Zoom toward a focal point (cursor or pinch midpoint): keep the image point under the focus fixed
// by shifting the pan by the focus's offset from the rendered center, scaled by the zoom change.
function applyZoom(target: number, focusX: number, focusY: number) {
  const img = imgRef.value;
  if (!img) return;

  const oldZoom = zoom.value;
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, target));
  if (next === oldZoom) return;

  const rect = img.getBoundingClientRect();
  const offsetX = focusX - (rect.left + rect.width / 2);
  const offsetY = focusY - (rect.top + rect.height / 2);
  const factor = next / oldZoom;
  zoom.value = next;
  setPan(pan.x + offsetX * (1 - factor), pan.y + offsetY * (1 - factor));
}

function handleWheel(event: WheelEvent) {
  applyZoom(zoom.value * (event.deltaY < 0 ? 1.2 : 1 / 1.2), event.clientX, event.clientY);
  rebaseGesture();
}

function handlePointerDown(event: PointerEvent) {
  if (event.button !== 0 || pointers.size >= 2 || !(event.currentTarget instanceof HTMLElement)) {
    return;
  }
  event.currentTarget.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  rebaseGesture();
}

function rebaseGesture() {
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    if (a && b) gesture.value = { type: "pinch", distance: Math.hypot(a.x - b.x, a.y - b.y) };
    return;
  }
  gesture.value = pointers.size === 1 && zoom.value > MIN_ZOOM ? { type: "pan" } : null;
}

function handlePointerMove(event: PointerEvent) {
  const p = pointers.get(event.pointerId);
  if (!p) return;
  const dx = event.clientX - p.x;
  const dy = event.clientY - p.y;
  p.x = event.clientX;
  p.y = event.clientY;
  const active = gesture.value;

  if (active?.type === "pinch") {
    const [a, b] = [...pointers.values()];
    if (a && b) {
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (active.distance > 0) {
        applyZoom(zoom.value * (dist / active.distance), (a.x + b.x) / 2, (a.y + b.y) / 2);
      }
      gesture.value = { type: "pinch", distance: dist };
    }
    return;
  }

  if (active?.type === "pan") setPan(pan.x + dx, pan.y + dy);
}

function handlePointerUp(event: PointerEvent) {
  if (!pointers.delete(event.pointerId)) return;
  rebaseGesture();
}

// Replacing the image while already open must also end the old image's gesture.
watch(image, reset, { flush: "sync" });
watch(viewport, (element, _, onCleanup) => {
  if (!element) return;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    viewportSize = entry.contentRect;
    setPan(pan.x, pan.y);
  });
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});
onBeforeUnmount(reset);

defineExpose({ open });
</script>

<style scoped>
.lightbox-image {
  --inset-x: max(1rem, env(safe-area-inset-left), env(safe-area-inset-right));
  --inset-y: max(1rem, env(safe-area-inset-top), env(safe-area-inset-bottom));
  max-width: calc(100vw - 2 * var(--inset-x));
  max-height: calc(100dvh - 2 * var(--inset-y));
}
</style>
