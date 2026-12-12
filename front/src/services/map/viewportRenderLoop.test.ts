import { mapQuad, type Quad } from "@/services/overlay/transform";
// These unit tests supply only the MapLibre methods each protocol uses; no GL map is constructed.
// oxlint-disable anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion
import { expect, mock, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { computed, nextTick, watch } from "vue";
import { Evented, LngLatBounds, type Map as MaplibreMap } from "maplibre-gl";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useFocusStore } from "@/stores/focusStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useProjectStore } from "@/stores/projectStore";
import { projectFixture } from "@/testUtils/projectFixture";
import { selectedNameFilter } from "@/services/core/filters";
import type { PublicPlacement } from "@/types/index";

import { createViewportRenderLoop, getMapOverlayPlacements } from "./viewportRenderLoop";
import { startMapRuntime } from "./mapRuntime";
import * as map from "@/services/core/map";
import * as registry from "@/services/overlay/mapLayers";
import * as markers from "@/services/overlay/markers";
import { initVectorTileSync } from "./tiles/sync";

const tile: PublicPlacement & { corners: Quad } = {
  id: "overlay",
  projectId: "project",
  filename: "image.webp",
  caption: null,
  version: 1,
  corners: [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 1 },
    { lat: 1, lng: 1 },
    { lat: 1, lng: 0 },
  ],
};

test("tile arrivals, selection and draft history request rendering without a mode session", async () => {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: "user",
    email: "user@example.com",
    username: "User",
    role: null,
    emailVerified: true,
  };
  const overlays = useOverlayStore();
  const render = mock(() => undefined);
  const stop = watch(getMapOverlayPlacements, render);

  async function expectRender(change: () => void): Promise<void> {
    render.mockClear();
    change();
    await nextTick();
    expect(render).toHaveBeenCalled();
  }

  try {
    await expectRender(() => overlays.replaceTileOverlays(new Map([[tile.id, tile]])));
    await expectRender(() =>
      useFocusStore().setSelectionTarget({
        kind: "overlay",
        overlayId: tile.id,
        projectId: "project",
      }),
    );
    await expectRender(() => useUiStore().selectTab("contribute"));
    await expectRender(() => {
      useUiStore().openOverlayEditor(tile.id);
    });
    await expectRender(() => useUiStore().closeOverlayEditor(tile.id));

    const overlay = overlays.getMapImage(tile.id);
    if (!overlay) throw new Error("Tile overlay was not ingested");
    const originalCorners = tile.corners;
    const editedCorners = originalCorners.map((corner) => ({ ...corner, lng: corner.lng + 1 }));
    await expectRender(() => overlays.commitOverlayEdit(tile.id, editedCorners));
    await expectRender(() => {
      overlays.stepHistory(tile.id, "undo");
    });
    await expectRender(() => {
      overlays.stepHistory(tile.id, "redo");
    });
    await expectRender(() =>
      overlays.addLocalOverlay({
        ...tile,
        id: "local",
        kind: "map",
        status: "draft",
        file: new File(["local"], "image.webp"),
        imageUrl: "local",
      }),
    );

    await expectRender(() => overlays.removeOverlay("local"));

    stop();
    render.mockClear();
    overlays.setCaption(tile.id, "After unmount");
    await nextTick();
    expect(render).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test("a selected image outside the tiles follows its project through the name filter", () => {
  setActivePinia(createPinia());
  const projects = useProjectStore();
  const project = projectFixture({ name: "Station" });
  projects.upsertProjectSummary(project);
  const overlays = useOverlayStore();
  overlays.replaceTileOverlays(new Map([[tile.id, { ...tile, projectId: project.id }]]));
  useFocusStore().setSelectionTarget({
    kind: "overlay",
    projectId: project.id,
    overlayId: tile.id,
  });
  overlays.replaceTileOverlays(new Map());
  const placements = computed(getMapOverlayPlacements);
  const previous = selectedNameFilter.value;
  try {
    selectedNameFilter.value = "named";
    expect(placements.value.has(tile.id)).toBeTrue();
    projects.upsertProjectSummary({ ...project, name: "" });
    expect(placements.value.has(tile.id)).toBeFalse();
  } finally {
    selectedNameFilter.value = previous;
  }
});

test("OSM editing preserves the contribution snapshot and its in-flight refresh", async () => {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: "user",
    email: "user@example.com",
    username: "User",
    role: null,
    emailVerified: true,
  };
  const ui = useUiStore();
  const contributions = useContributionStore();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const settled = Promise.withResolvers<void>();
  const unwatch = watch(
    () => contributions.loading,
    (loading) => {
      if (!loading) settled.resolve();
    },
    { flush: "sync" },
  );
  const originalRequestFrame = globalThis.requestAnimationFrame;
  const originalCancelFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => undefined;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      () => {
        started.resolve();
        return response.promise;
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const target = Object.assign(new (class extends Evented {})(), {
    setMissingStyleImageResolver: () => undefined,
    isStyleLoaded: () => false,
  }) as unknown as MaplibreMap;
  const stop = startMapRuntime(target);
  try {
    ui.selectTab("contribute");
    await started.promise;
    ui.openOsmEditor(123);
    await nextTick();
    ui.closeOsmEditor();
    await nextTick();

    ui.openOsmEditor(123);
    await nextTick();
    const data = { projectsById: {}, imagesById: {} };
    response.resolve(Response.json([{ result: { data: { json: data } } }]));
    await settled.promise;
    expect(contributions.loaded).toBeTrue();
    ui.closeOsmEditor();
    await nextTick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(contributions.loading).toBeFalse();

    ui.openOsmEditor(123);
    await nextTick();
    expect(contributions.loaded).toBeTrue();
    ui.selectTab("explore");
    await nextTick();
    expect(contributions.loaded).toBeTrue();
  } finally {
    stop();
    unwatch();
    fetchSpy.mockRestore();
    globalThis.requestAnimationFrame = originalRequestFrame;
    globalThis.cancelAnimationFrame = originalCancelFrame;
  }
});

test("stopping tile sync cancels its trailing update while the map is still alive", async () => {
  setActivePinia(createPinia());
  const querySourceFeatures = mock(() => []);
  const target = Object.assign(new (class extends Evented {})(), {
    getLayer: () => ({}),
    querySourceFeatures,
  }) as unknown as MaplibreMap;
  const currentMap = spyOn(map, "getMapOrNull").mockReturnValue(target);
  const stop = initVectorTileSync(target);
  try {
    target.fire("move");
    stop();
    await Bun.sleep(170);
    expect(querySourceFeatures).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    currentMap.mockRestore();
  }
});

test("an open editor keeps its raster when the camera leaves and restores it on close", () => {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: "user",
    email: "user@example.com",
    username: "User",
    role: null,
    emailVerified: true,
  };
  const overlays = useOverlayStore();
  const other = { ...tile, id: "other" };
  overlays.replaceTileOverlays(
    new Map([
      [tile.id, tile],
      [other.id, other],
    ]),
  );
  const moved = mapQuad(tile.corners, (corner) => ({ ...corner, lng: corner.lng + 1 }));
  overlays.commitOverlayEdit(tile.id, moved);
  overlays.commitOverlayEdit(other.id, moved);

  const frames: FrameRequestCallback[] = [];
  const originalRequestFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  const sources = new Map<string, { url: string; setCoordinates: () => void }>();
  const layers = new Set<string>();
  const addSource = mock((id: string, spec: { url: string }) => {
    sources.set(id, { url: spec.url, setCoordinates: () => {} });
  });
  let bounds = new LngLatBounds([-1, -1], [3, 3]);
  const target = {
    getZoom: () => 18,
    getBounds: () => bounds,
    getStyle: () => ({ layers: [] }),
    getSource: (id: string) => (id === "project-sources" ? {} : sources.get(id)),
    getLayer: (id: string) => layers.has(id),
    addSource,
    addLayer: ({ id }: { id: string }) => layers.add(id),
    removeSource: (id: string) => sources.delete(id),
    removeLayer: (id: string) => layers.delete(id),
    moveLayer: () => {},
  } as unknown as MaplibreMap;
  const getMap = spyOn(map, "getMap").mockReturnValue(target);
  const currentMap = spyOn(map, "getMapOrNull").mockReturnValue(target);
  const createPin = spyOn(markers, "createOverlayMarker").mockImplementation(() => {});
  const loop = createViewportRenderLoop(target);
  function renderFrame() {
    loop.run();
    frames.shift()?.(0);
  }

  try {
    const ui = useUiStore();
    renderFrame();
    expect(createPin).not.toHaveBeenCalled();
    expect(registry.getRasterCorners(tile.id)).toEqual(tile.corners);
    ui.openOverlayEditor(tile.id);
    renderFrame();
    expect(registry.getRasterCorners(tile.id)).toEqual(moved);
    expect(registry.getRasterCorners(other.id)).toEqual(other.corners);
    expect(createPin.mock.calls.map(([overlay]) => overlay.id)).toEqual([tile.id]);

    ui.closeOverlayEditor(tile.id);
    renderFrame();
    expect(registry.getRasterCorners(tile.id)).toEqual(tile.corners);
    expect(addSource).toHaveBeenCalledTimes(2);

    ui.selectTab("contribute");
    ui.openOverlayEditor(tile.id);
    bounds = new LngLatBounds([10, 10], [12, 12]);
    overlays.replaceTileOverlays(new Map());
    renderFrame();
    frames.shift()?.(0);
    expect(registry.getEntryIds()).toEqual([tile.id]);
    expect(registry.getRasterCorners(tile.id)).toEqual(moved);
    expect(addSource).toHaveBeenCalledTimes(2);

    ui.closeOverlayEditor(tile.id);
    renderFrame();
    frames.shift()?.(0);
    expect(registry.getEntryIds()).toEqual([]);
  } finally {
    loop.stop();
    registry.clearMapObjectRegistry();
    createPin.mockRestore();
    currentMap.mockRestore();
    getMap.mockRestore();
    globalThis.requestAnimationFrame = originalRequestFrame;
  }
});

test("map teardown cancels queued rendering and ignores late camera refreshes", () => {
  setActivePinia(createPinia());
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  const originalRequestFrame = globalThis.requestAnimationFrame;
  const originalCancelFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => {
    frameId += 1;
    frames.set(frameId, callback);
    return frameId;
  };
  globalThis.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  const getBounds = mock(() => new LngLatBounds([-1, -1], [1, 1]));
  let styleReady = true;
  const camera = {
    getBounds,
    getZoom: () => 0,
    getSource: (): object | undefined => (styleReady ? {} : undefined),
  };
  // Only the camera reads used by the loop are exercised; no GL rendering is simulated.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  const target = camera as unknown as MaplibreMap;
  const currentMap = spyOn(map, "getMapOrNull").mockReturnValue(target);
  const loop = createViewportRenderLoop(target);

  try {
    loop.run();
    loop.run();
    expect(frames.size).toBe(1);
    loop.stop();
    loop.run();
    expect(frames.size).toBe(0);

    const nextLoop = createViewportRenderLoop(target);
    try {
      styleReady = false;
      nextLoop.run();
      for (const callback of frames.values()) callback(0);
      frames.clear();
      expect(getBounds).not.toHaveBeenCalled();
      styleReady = true;
      nextLoop.run();
      for (const callback of frames.values()) callback(0);
      frames.clear();
      expect(getBounds).toHaveBeenCalledTimes(1);
      loop.run();
      expect(frames.size).toBe(0);
    } finally {
      nextLoop.stop();
    }
  } finally {
    loop.stop();
    currentMap.mockRestore();
    globalThis.requestAnimationFrame = originalRequestFrame;
    globalThis.cancelAnimationFrame = originalCancelFrame;
  }
});

test("a viewport frame keeps an active gesture and releases its marker when the gesture ends", () => {
  setActivePinia(createPinia());
  const frames: FrameRequestCallback[] = [];
  const originalRequestFrame = globalThis.requestAnimationFrame;
  const originalCancelFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  globalThis.cancelAnimationFrame = () => undefined;
  const target = {
    getBounds: () => new LngLatBounds([-1, -1], [1, 1]),
    getZoom: () => 0,
    getSource: (): object | undefined => ({}),
  } as unknown as MaplibreMap;
  const currentMap = spyOn(map, "getMapOrNull").mockReturnValue(target);
  const remove = mock(() => {});
  const stopMarkerUpdates = mock(() => {});
  registry.setMarker(
    "dragged",
    { remove } as unknown as NonNullable<ReturnType<typeof registry.getMarker>>,
    stopMarkerUpdates,
  );
  const loop = createViewportRenderLoop(target);
  try {
    loop.run();
    registry.preview.value = {
      id: "dragged",
      corners: [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 0, lng: 1 },
      ],
    };
    frames.shift()?.(0);
    expect(remove).not.toHaveBeenCalled();
    expect(stopMarkerUpdates).not.toHaveBeenCalled();
    registry.preview.value = null;
    loop.run();
    frames.shift()?.(0);
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    loop.stop();
    registry.clearEntry("dragged");
    currentMap.mockRestore();
    globalThis.requestAnimationFrame = originalRequestFrame;
    globalThis.cancelAnimationFrame = originalCancelFrame;
  }
  expect(stopMarkerUpdates).toHaveBeenCalledTimes(1);
});
