import type { GeoJSONSource, Map as MaplibreMap } from "maplibre-gl";
import type { MultiPolygon, Position } from "geojson";
import { computed, watch } from "vue";
import { getMapOrNull, onStyleSwitch, type StyleSwitchPhase } from "@/services/core/map";
import { useLatestContributionsStore, type MapArea } from "@/stores/latestContributionsStore";
import { projectDataLayersBottomId } from "@/services/map/layerOrder";
import { useUiStore } from "@/stores/uiStore";

// The area filter is picked from the feed's filter surface, which mobile hosts in a tab of its own.
const isAreaFilterOnScreen = computed(() => {
  const tab = useUiStore().activeTab;
  return tab === "explore" || tab === "filter";
});

const SOURCE_ID = "map-area-filter";
const CASING_LAYER_ID = "map-area-filter-casing";
const OUTLINE_LAYER_ID = "map-area-filter-outline";

const MAX_MERCATOR_LATITUDE = 85.051129;

function clampLatitude(value: number): number {
  return Math.min(Math.max(value, -MAX_MERCATOR_LATITUDE), MAX_MERCATOR_LATITUDE);
}

function rectangleRing(west: number, south: number, east: number, north: number): Position[] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

// A filtered area crossing the antimeridian has west > east, which no single rectangle can express;
// it becomes one rectangle per side of the 180th meridian.
function areaRings(area: MapArea): Position[][] {
  const south = clampLatitude(area.south);
  const north = clampLatitude(area.north);
  if (area.west > area.east) {
    return [
      rectangleRing(area.west, south, 180, north),
      rectangleRing(-180, south, area.east, north),
    ];
  }
  return [rectangleRing(area.west, south, area.east, north)];
}

function addAreaLayers(mlMap: MaplibreMap, data: MultiPolygon): void {
  mlMap.addSource(SOURCE_ID, { type: "geojson", data });
  const before = projectDataLayersBottomId(mlMap.getStyle().layers);

  mlMap.addLayer(
    {
      id: CASING_LAYER_ID,
      type: "line",
      source: SOURCE_ID,
      paint: { "line-color": "#ffffff", "line-width": 4, "line-opacity": 0.7 },
    },
    before,
  );
  mlMap.addLayer(
    {
      id: OUTLINE_LAYER_ID,
      type: "line",
      source: SOURCE_ID,
      paint: {
        "line-color": "#374151",
        "line-width": 1.75,
        "line-dasharray": [3, 2],
        "line-opacity": 0.9,
      },
    },
    before,
  );
}

function removeAreaLayers(mlMap: MaplibreMap): void {
  for (const layerId of [OUTLINE_LAYER_ID, CASING_LAYER_ID]) {
    if (mlMap.getLayer(layerId)) mlMap.removeLayer(layerId);
  }
  if (mlMap.getSource(SOURCE_ID)) mlMap.removeSource(SOURCE_ID);
}

function syncMapAreaOutline(): void {
  const mlMap = getMapOrNull();
  if (!mlMap?.getSource("project-sources")) return;

  const area = isAreaFilterOnScreen.value ? useLatestContributionsStore().mapArea : null;
  if (!area) {
    removeAreaLayers(mlMap);
    return;
  }

  const data: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: areaRings(area).map((ring) => [ring]),
  };
  const source = mlMap.getSource<GeoJSONSource>(SOURCE_ID);
  if (source) {
    void source.setData(data);
    return;
  }
  addAreaLayers(mlMap, data);
}

function reattachAfterStyleSwitch(phase: StyleSwitchPhase): void {
  if (phase !== "after") return;
  syncMapAreaOutline();
}

/** Keep the drawn bounds in step with the filter and with the tab that owns it. */
export function watchMapAreaOutline(): () => void {
  const stopAreaWatch = watch(
    [() => useLatestContributionsStore().mapArea, isAreaFilterOnScreen],
    syncMapAreaOutline,
    { immediate: true },
  );
  const stopStyleSwitchWatch = onStyleSwitch(reattachAfterStyleSwitch);

  return function stopMapAreaOutline(): void {
    stopStyleSwitchWatch();
    stopAreaWatch();
  };
}
