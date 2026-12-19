import type { Map as MapLibreMap, MapGeoJSONFeature } from "maplibre-gl";

export function applyPlaceLabelHover(map: MapLibreMap) {
  const layers: string[] = [];
  for (const layer of map.getStyle().layers) {
    if (
      layer.type !== "symbol" ||
      layer.source !== "openmaptiles" ||
      layer["source-layer"] !== "place"
    )
      continue;
    layers.push(layer.id);
    const color = layer.paint?.["text-color"];
    const halo = layer.paint?.["text-halo-width"];
    if (typeof color !== "string" || typeof halo !== "number") continue;
    map.setPaintProperty(layer.id, "text-color", [
      "case",
      ["boolean", ["feature-state", "hover"], false],
      "#0054c5",
      color,
    ]);
    map.setPaintProperty(layer.id, "text-halo-width", [
      "case",
      ["boolean", ["feature-state", "hover"], false],
      2.5,
      halo,
    ]);
  }
  return layers;
}

function placeZoom(kind: unknown) {
  switch (kind) {
    case "continent":
      return 3;
    case "country":
      return 5;
    case "province":
    case "state":
      return 7;
    case "city":
      return 11;
    case "town":
      return 13;
    case "village":
    case "suburb":
      return 14;
    default:
      return 15;
  }
}

export function placeDestination(
  feature: Pick<MapGeoJSONFeature, "geometry" | "properties">,
  currentZoom: number,
) {
  if (feature.geometry.type !== "Point") return null;
  const [lng, lat] = feature.geometry.coordinates;
  if (lng === undefined || lat === undefined) return null;
  const { class: kind, name, "name:en": nameEn } = feature.properties;
  const center = { lng: lng > 180 || lng < -180 ? (((lng % 360) + 540) % 360) - 180 : lng, lat };
  const settlement = kind === "city" || kind === "town" || kind === "village";
  const lookup =
    settlement && typeof name === "string" && name
      ? {
          ...center,
          name,
          nameEn: typeof nameEn === "string" && nameEn && nameEn !== name ? nameEn : undefined,
        }
      : null;
  return { center, zoom: Math.max(currentZoom, placeZoom(kind)), lookup };
}
