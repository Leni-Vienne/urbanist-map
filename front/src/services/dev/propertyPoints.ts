import type { FeatureCollection, Point } from "geojson";
import type { Map as MaplibreMap, MapLayerMouseEvent } from "maplibre-gl";
import { getMapOrNull } from "@/services/core/map";

// Console helpers: showProjectsByProperty("height") plots projects that carry a tag,
// clearProjectPoints() removes the plot.

const SOURCE_ID = "dev-property-points";

type PropertyPointProperties = {
  id: string;
  slug: string;
  name: string | null;
  value: string | null;
};

type PropertyPointCollection = FeatureCollection<Point, PropertyPointProperties> & {
  meta: {
    key: string;
    value: string | null;
    count: number;
    limit: number;
    truncated: boolean;
  };
};

let clickListener: ((event: MapLayerMouseEvent) => void) | null = null;

function drawPoints(map: MaplibreMap, data: PropertyPointCollection): void {
  if (clickListener) map.off("click", SOURCE_ID, clickListener);
  if (map.getLayer(SOURCE_ID)) map.removeLayer(SOURCE_ID);
  if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);

  map.addSource(SOURCE_ID, { type: "geojson", data });
  map.addLayer({
    id: SOURCE_ID,
    type: "circle",
    source: SOURCE_ID,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2, 12, 7],
      "circle-color": "#e11d48",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1,
      "circle-opacity": 0.85,
    },
  });

  clickListener = (event) => console.log(event.features?.[0]?.properties);
  map.on("click", SOURCE_ID, clickListener);
}

function fitPoints(map: MaplibreMap, data: PropertyPointCollection): void {
  if (data.features.length === 0) return;

  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const feature of data.features) {
    const [lng, lat] = feature.geometry.coordinates;
    if (typeof lng !== "number" || typeof lat !== "number") continue;
    west = Math.min(west, lng);
    south = Math.min(south, lat);
    east = Math.max(east, lng);
    north = Math.max(north, lat);
  }

  if (west === east && south === north) {
    map.flyTo({ center: [west, south], zoom: 14, duration: 600 });
    return;
  }
  map.fitBounds(
    [
      [west, south],
      [east, north],
    ],
    { padding: 40, maxZoom: 14, duration: 600 },
  );
}

async function showProjectsByProperty(
  key: string,
  value?: string,
): Promise<PropertyPointCollection> {
  const map = getMapOrNull();
  if (!map) throw new Error("Map is not mounted");

  const params = new URLSearchParams({ key });
  if (value) params.set("value", value);

  const response = await fetch(`/api/dev/projects-by-property?${params}`);
  if (!response.ok) throw new Error(await response.text());
  const data = (await response.json()) as PropertyPointCollection;

  drawPoints(map, data);
  fitPoints(map, data);

  console.log(`${data.meta.count} projects for ${key}${value ? `=${value}` : ""}`, data);
  if (data.meta.truncated) console.warn(`Truncated at ${data.meta.limit} points`);
  return data;
}

function clearProjectPoints(): void {
  const map = getMapOrNull();
  if (!map) return;
  if (clickListener) map.off("click", SOURCE_ID, clickListener);
  clickListener = null;
  if (map.getLayer(SOURCE_ID)) map.removeLayer(SOURCE_ID);
  if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);
}

export function installPropertyPointDevTools(): void {
  window.showProjectsByProperty = showProjectsByProperty;
  window.clearProjectPoints = clearProjectPoints;
}

declare global {
  interface Window {
    showProjectsByProperty?: typeof showProjectsByProperty;
    clearProjectPoints?: typeof clearProjectPoints;
  }
}
