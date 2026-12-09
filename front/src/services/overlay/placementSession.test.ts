import { afterEach, expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "@/stores/authStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import * as crop from "./crop";
import * as layers from "./mapLayers";
import { usePlacementSession } from "./placementSession";
import { transformToCorners } from "./transform";

const id = "image";
const projectId = "project";
const corners = transformToCorners({
  center: { lng: 0, lat: 0 },
  bearing: 0,
  width: 100,
  height: 100,
});
const pointer = { pointer: 1, start: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, world: 0 };

function openPlacement() {
  setActivePinia(createPinia());
  const store = useOverlayStore();
  useAuthStore().user = {
    id: "author",
    email: "author@example.com",
    username: "author",
    role: null,
    emailVerified: true,
  };
  store.addLocalOverlay({
    id,
    projectId,
    status: null,
    filename: "image.webp",
    imageUrl: "original.webp",
    baselineCorners: corners,
    caption: null,
    baselineCaption: null,
  });
  useFocusStore().setSelectionTarget({ kind: "overlay", overlayId: id, projectId });
  expect(useUiStore().openOverlayEditor(id)).toBeTrue();
  return usePlacementSession(id, ({ x, y }) => ({ lng: x / 100000, lat: -y / 100000 }));
}

afterEach(() => {
  layers.preview.value = null;
});

test.each(["surface", 0] as const)(
  "releasing %s commits one undo step for the owning pointer",
  (handle) => {
    const session = openPlacement();
    const store = useOverlayStore();
    expect(session.begin(handle, pointer)).toBeTrue();
    session.move(1, { x: 40, y: 50 });
    session.move(1, { x: 60, y: 70 });
    expect(store.getOverlayById(id)?.history).toBeUndefined();
    const final = session.footprint.value;
    expect(final).not.toEqual(corners);
    expect(session.finishPointer(2, true)).toBeFalse();
    expect(session.finishPointer(1, true)).toBeTrue();
    expect(session.finishPointer(1, false)).toBeFalse();
    expect(store.getOverlayById(id)?.history?.size).toBe(2);
    expect(session.footprint.value).toEqual(final);
    store.stepHistory(id, "undo");
    expect(session.footprint.value).toEqual(corners);
  },
);

test("losing capture discards the drag, and a late pointerup cannot commit it", () => {
  const session = openPlacement();
  session.begin(0, pointer);
  session.move(1, { x: 60, y: 70 });
  expect(session.footprint.value).not.toEqual(corners);
  expect(session.finishPointer(1, false)).toBeTrue();
  expect(session.finishPointer(1, true)).toBeFalse();
  expect(session.footprint.value).toEqual(corners);
  expect(useOverlayStore().getOverlayById(id)?.history).toBeUndefined();
});

test("cancelling an edge drag restores the crop window and confirming a full window does nothing", async () => {
  const session = openPlacement();
  session.startCrop();
  session.begin(0, pointer);
  session.move(1, { x: 0, y: 10 });
  session.finishPointer(1, false);
  await session.applyCrop();
  expect(session.state.value.kind).toBe("idle");
  expect(layers.preview.value).toBeNull();
  expect(useOverlayStore().getOverlayById(id)?.history).toBeUndefined();
});

test.each(["confirm", "cancel", "switch editor"] as const)(
  "a pending crop respects %s",
  async (action) => {
    const session = openPlacement();
    const bytes = Promise.withResolvers<string>();
    const encode = spyOn(crop, "cropImageToDataUrl").mockReturnValue(bytes.promise);
    const raster = spyOn(layers, "getRasterCorners").mockReturnValue(corners);
    try {
      session.startCrop();
      session.begin(0, pointer);
      session.move(1, { x: 0, y: 0 });
      session.finishPointer(1, true);
      const pending = session.applyCrop();
      expect(session.state.value.kind).toBe("applying");
      expect(session.begin(0, pointer)).toBeFalse();
      await session.applyCrop();
      expect(encode).toHaveBeenCalledTimes(1);
      if (action === "cancel") {
        session.cancel();
        session.startCrop();
      }
      if (action === "switch editor") useUiStore().closeOverlayEditor(id);
      bytes.resolve("cropped.webp");
      await pending;
      const history = useOverlayStore().getOverlayById(id)?.history;
      if (action === "confirm") {
        expect(history?.size).toBe(2);
        expect(history?.current.imageUrl).toBe("cropped.webp");
        expect(history?.current.corners).not.toEqual(corners);
        expect(session.state.value.kind).toBe("idle");
      } else {
        expect(history).toBeUndefined();
        expect(useOverlayStore().getOverlayById(id)?.imageUrl).toBe("original.webp");
        expect(session.state.value.kind).toBe("crop");
      }
    } finally {
      raster.mockRestore();
      encode.mockRestore();
    }
  },
);
