// These unit tests supply only the MapLibre methods each protocol uses; no GL map is constructed.
// oxlint-disable anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion
import { expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import type { Map as MaplibreMap } from "maplibre-gl";

import { computed } from "vue";
import { mapQuad, type Quad } from "./transform";
import * as registry from "./mapLayers";
import * as map from "@/services/core/map";

test("raster reconciliation repairs lost map objects and publishes corner changes", () => {
  setActivePinia(createPinia());
  const corners: Quad = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 1 },
    { lat: 1, lng: 1 },
    { lat: 1, lng: 0 },
  ];
  const moved = mapQuad(corners, (p) => ({ ...p, lng: p.lng + 1 }));
  const coordinates = mapQuad(moved, ({ lng, lat }) => [lng, lat]);
  const source = {
    url: "",
    coordinates: [] as number[][],
    updateImage({ url }: { url: string }) {
      this.url = url;
    },
    setCoordinates(value: number[][]) {
      this.coordinates = value;
    },
  };
  let hasSource = false;
  let hasLayer = false;
  const target = {
    getSource: () => (hasSource ? source : undefined),
    getLayer: () => hasLayer,
    getStyle: () => ({ layers: [] }),
    addSource(_id: string, spec: { url: string; coordinates: number[][] }) {
      hasSource = true;
      Object.assign(source, { url: spec.url, coordinates: spec.coordinates });
    },
    addLayer() {
      hasLayer = true;
    },
    removeSource() {
      hasSource = false;
    },
    removeLayer() {
      hasLayer = false;
    },
  } as unknown as MaplibreMap;
  const getMap = spyOn(map, "getMap").mockReturnValue(target);
  const currentMap = spyOn(map, "getMapOrNull").mockReturnValue(target);
  const displayed = computed(() => registry.getRasterCorners("image"));
  try {
    expect(displayed.value).toBeNull();
    registry.syncRaster("image", "first.webp", corners);
    expect(displayed.value).toEqual(corners);
    registry.syncRaster("image", "cropped.webp", moved);
    expect(displayed.value).toEqual(moved);
    expect(source.url).toBe("cropped.webp");
    expect(source.coordinates).toEqual(coordinates);

    target.removeLayer("overlay-raster-image");
    registry.syncRaster("image", "cropped.webp", moved);
    expect(hasLayer).toBeTrue();
    target.removeLayer("overlay-raster-image");
    target.removeSource("overlay-image-image");
    source.url = "";
    source.coordinates = [];
    registry.syncRaster("image", "cropped.webp", moved);
    expect(hasLayer && hasSource).toBeTrue();
    expect(source.url).toBe("cropped.webp");
    expect(source.coordinates).toEqual(coordinates);
    registry.clearMapObjectRegistry();
    expect(displayed.value).toBeNull();
  } finally {
    registry.clearMapObjectRegistry();
    getMap.mockRestore();
    currentMap.mockRestore();
  }
});
