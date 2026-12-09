import { computed, shallowRef } from "vue";
import { validateOverlaySize } from "@shared/overlayValidation";
import type { LatLng, NormalizedRect } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useUiStore } from "@/stores/uiStore";
import { toastWarn } from "@/services/core/toast";
import { t } from "@/locales";
import { getRasterCorners, preview } from "./mapLayers";
import { resolveOverlayCorners } from "./data";
import { cropImageToDataUrl, cropCorners, composeRect, fullImage, trimEdge } from "./crop";
import {
  cornersToTransform,
  lngLatToNorm,
  resizeFromCorner,
  transformToCorners,
  type Corner,
  type OverlayTransform,
} from "./transform";

type Crop = { base: OverlayTransform; bounds: NormalizedRect };
export type Point = { x: number; y: number };
type Pointer = { pointer: number; start: Point; offset: Point; world: number };
type Interaction =
  | { kind: "idle" }
  | ({ kind: "move"; base: OverlayTransform; origin: LatLng } & Pointer)
  | ({ kind: "resize"; base: OverlayTransform; corner: Corner } & Pointer)
  | ({ kind: "trim"; edge: Corner; initial: NormalizedRect } & Pointer & Crop)
  | ({ kind: "crop" | "applying" } & Crop);

export function usePlacementSession(id: string, unproject: (point: Point) => LatLng) {
  const store = useOverlayStore();
  const ui = useUiStore();
  const submission = useSubmissionStore();
  const image = computed(() => store.getOverlayById(id));
  const restingCorners = computed(() => image.value && resolveOverlayCorners(image.value));
  const footprint = computed(() =>
    preview.value?.id === id ? preview.value.corners : restingCorners.value,
  );
  const state = shallowRef<Interaction>({ kind: "idle" });
  const pointerId = computed(() => ("pointer" in state.value ? state.value.pointer : null));

  function begin(handle: "surface" | Corner, pointer: Pointer): boolean {
    const quad = footprint.value;
    const current = state.value;
    if (!quad || (current.kind !== "idle" && current.kind !== "crop")) return false;
    if (current.kind === "crop") {
      if (handle === "surface") return false;
      state.value = { ...current, ...pointer, kind: "trim", edge: handle, initial: current.bounds };
    } else {
      const base = cornersToTransform(quad);
      if (!(base.width > 0 && base.height > 0)) return false;
      state.value =
        handle === "surface"
          ? { kind: "move", base, origin: unproject(pointer.start), ...pointer }
          : { kind: "resize", base, corner: handle, ...pointer };

      preview.value = { id, corners: quad };
    }
    return true;
  }

  function move(pointer: number, p: Point): void {
    const drag = state.value;
    if (!("pointer" in drag) || drag.pointer !== pointer) return;
    const ll = unproject({ x: p.x + drag.offset.x, y: p.y + drag.offset.y });
    const point = { lng: ll.lng - drag.world, lat: ll.lat };
    if (drag.kind === "trim") {
      const uv = lngLatToNorm(drag.base, point.lng, point.lat);
      state.value = { ...drag, bounds: trimEdge(drag.initial, drag.edge, uv) };
      return;
    }
    // Ignore pointer jitter on a click. After moving, returning to the grab point restores the start.
    const quad = restingCorners.value;
    if (!quad) return;
    if (Math.max(Math.abs(p.x - drag.start.x), Math.abs(p.y - drag.start.y)) < 3) {
      preview.value = { id, corners: quad };
      return;
    }
    const transform =
      drag.kind === "resize"
        ? resizeFromCorner(drag.base, drag.corner, point)
        : {
            ...drag.base,
            center: {
              lng: drag.base.center.lng + (ll.lng - drag.origin.lng),
              lat: drag.base.center.lat + (ll.lat - drag.origin.lat),
            },
          };
    preview.value = { id, corners: transformToCorners(transform) };
  }

  function finishPointer(pointer: number, commit: boolean): boolean {
    const drag = state.value;
    if (!("pointer" in drag) || drag.pointer !== pointer) return false;
    if (drag.kind === "trim") {
      state.value = { kind: "crop", base: drag.base, bounds: commit ? drag.bounds : drag.initial };
    } else {
      const entry = preview.value;
      preview.value = null;
      state.value = { kind: "idle" };
      if (commit && entry?.id === id && entry.corners !== restingCorners.value) {
        if (!validateOverlaySize(entry.corners).isValid) {
          toastWarn(t("upload.overlayTooLarge"), t("upload.maximumSizeOnMap"));
        }
        store.commitOverlayEdit(id, entry.corners);
      }
    }
    return true;
  }

  function startCrop(): void {
    const quad = footprint.value;
    if (!quad || image.value?.status !== null || state.value.kind !== "idle") return;
    const base = cornersToTransform(quad);
    if (!(base.width > 0 && base.height > 0)) return;
    state.value = { kind: "crop", base, bounds: fullImage };
    preview.value = { id, corners: quad };
  }

  function cancel(): void {
    state.value = { kind: "idle" };
    if (preview.value?.id === id) preview.value = null;
  }

  async function applyCrop(): Promise<void> {
    const current = state.value;
    if (current.kind !== "crop" || !image.value) return;
    const { u0, v0, u1, v1 } = current.bounds;
    if (Math.max(u0, v0, 1 - u1, 1 - v1) <= 0.0001) {
      cancel();
      return;
    }
    const applying = { ...current, kind: "applying" } as const;
    state.value = applying;
    const session = useAuthStore().currentSession();
    const history = image.value.history;
    const cropRect = composeRect(history?.current.cropRect ?? fullImage, current.bounds);
    try {
      const imageUrl = await cropImageToDataUrl(
        history?.baseline.imageUrl ?? image.value.imageUrl,
        cropRect,
      );
      if (
        state.value !== applying ||
        !session.isCurrent() ||
        ui.editingOverlayId !== id ||
        submission.isSubmitting ||
        !getRasterCorners(id) ||
        !store.getOverlayById(id)
      )
        return;
      store.commitOverlayEdit(id, cropCorners(current.base, current.bounds), {
        imageUrl,
        cropRect,
      });
      cancel();
    } catch (error) {
      console.error("Failed to crop overlay image:", error);
    } finally {
      if (state.value === applying) state.value = current;
    }
  }

  return { state, footprint, pointerId, begin, move, finishPointer, startCrop, applyCrop, cancel };
}
