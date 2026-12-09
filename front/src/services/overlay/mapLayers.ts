import { shallowReactive, shallowRef } from "vue";
import type { ImageSource, Marker, PointLike } from "maplibre-gl";
import { useOverlayStore } from "@/stores/overlayStore";
import { getMap, getMapOrNull, onStyleSwitch } from "@/services/core/map";
import { mapQuad, sameCorners, type Quad } from "./transform";
import { overlayMinZoom } from "@/constants/mapConstants";
import { projectDataLayersBottomId } from "@/services/map/layerOrder";
import { PROJECT_SHAPE_QUERY_LAYERS } from "@/services/map/tiles/queryLayers";
import type { LatLng } from "@/types/index";

const rasters = shallowReactive(new Map<string, Quad>());
const markers = new Map<string, { marker: Marker; stop: () => void }>();
export const preview = shallowRef<{ id: string; corners: Quad } | null>(null);

export function setMarker(id: string, marker: Marker, stop: () => void): void {
  removeMarker(id);
  markers.set(id, { marker, stop });
}

export function getMarker(id: string): Marker | undefined {
  return markers.get(id)?.marker;
}

export function removeMarker(id: string): void {
  const entry = markers.get(id);
  if (!entry) return;
  entry.stop();
  entry.marker.remove();
  markers.delete(id);
}

export function getRasterCorners(id: string) {
  return rasters.get(id) ?? null;
}

const layerPrefix = "overlay-raster-";

export function getRenderedOverlayIdsTopToBottom(): string[] {
  return getMap()
    .getStyle()
    .layers.flatMap(({ id }) =>
      id.startsWith(layerPrefix) && rasters.has(id.slice(layerPrefix.length))
        ? [id.slice(layerPrefix.length)]
        : [],
    )
    .toReversed();
}

export function getEntryIds(): string[] {
  return [...new Set([...rasters.keys(), ...markers.keys()])];
}

export function installOverlayStyleSwitchHandling(): () => void {
  return onStyleSwitch((phase) => {
    if (phase === "before") {
      rasters.clear();
      preview.value = null;
    }
  });
}

export function clearEntry(id: string): void {
  if (rasters.delete(id)) removeRaster(id);
  removeMarker(id);
  if (preview.value?.id === id) preview.value = null;
}

function removeRaster(id: string): void {
  const map = getMapOrNull();
  const layer = layerPrefix + id;
  const source = `overlay-image-${id}`;
  if (map?.getLayer(layer)) map.removeLayer(layer);
  if (map?.getSource(source)) map.removeSource(source);
}

export function clearMapObjectRegistry(): void {
  preview.value = null;
  for (const id of getEntryIds()) clearEntry(id);
}

export function isOverlayInFront(id: string): boolean {
  return useOverlayStore().frontOverlayIds.has(id);
}

export function getOverlayOpacity(id: string): number {
  return useOverlayStore().overlayOpacities.get(id) ?? 1;
}

function insertBefore(id: string): string | undefined {
  return isOverlayInFront(id) ? undefined : projectDataLayersBottomId(getMap().getStyle().layers);
}

export function raiseOverlayImage(id: string): void {
  const layer = layerPrefix + id;
  const map = getMapOrNull();
  if (map?.getLayer(layer)) map.moveLayer(layer, insertBefore(id));
}

export function setOverlayInFront(id: string, front: boolean): void {
  const { frontOverlayIds } = useOverlayStore();
  if (front) frontOverlayIds.add(id);
  else frontOverlayIds.delete(id);
  raiseOverlayImage(id);
}

export function setOverlayImageOpacity(id: string, opacity: number): void {
  useOverlayStore().overlayOpacities.set(id, opacity);
  const layer = layerPrefix + id;
  const map = getMap();
  if (map.getLayer(layer)) map.setPaintProperty(layer, "raster-opacity", opacity);
}

// True when the overlay's footprint overlaps a rendered project shape, so the front/back toggle
// would produce a visible change. Queries the screen-space bounding box of the (possibly rotated)
// footprint, which slightly over-covers, fine for gating a toolbar button.
export function overlayOverlapsProjectShape(corners: LatLng[]): boolean {
  const mlMap = getMap();

  const layers = PROJECT_SHAPE_QUERY_LAYERS.filter((layer) => mlMap.getLayer(layer));
  if (layers.length === 0) return false;

  const points = corners.map((c) => mlMap.project([c.lng, c.lat]));
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const bbox: [PointLike, PointLike] = [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
  ];
  return mlMap.queryRenderedFeatures(bbox, { layers }).length > 0;
}

export function syncRaster(id: string, imageUrl: string, corners: Quad): void {
  const map = getMap();
  const sourceId = `overlay-image-${id}`;
  const layerId = layerPrefix + id;
  const source = map.getSource<ImageSource>(sourceId);
  const moved = !sameCorners(rasters.get(id) ?? null, corners);
  try {
    if (!source) {
      map.addSource(sourceId, {
        type: "image",
        url: imageUrl,
        coordinates: imageCoordinates(corners),
      });
    } else {
      // Keep coordinates out of the async image request: a drag can finish before the decode.
      if (source.url !== imageUrl) source.updateImage({ url: imageUrl });
      if (moved) source.setCoordinates(imageCoordinates(corners));
    }
    if (!map.getLayer(layerId)) {
      map.addLayer(
        {
          id: layerId,
          type: "raster",
          source: sourceId,
          minzoom: overlayMinZoom(),
          paint: { "raster-opacity": getOverlayOpacity(id), "raster-fade-duration": 0 },
        },
        insertBefore(id),
      );
    }
    if (moved) rasters.set(id, corners);
  } catch (error) {
    rasters.delete(id);
    removeRaster(id);
    console.error("Failed to sync overlay image:", id, error);
  }
}

function imageCoordinates(corners: Quad): Quad<[number, number]> {
  return mapQuad(corners, ({ lng, lat }) => [lng, lat]);
}
