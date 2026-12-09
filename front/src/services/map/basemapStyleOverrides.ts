import type { Map as MaplibreMap } from "maplibre-gl";
import { getProjectTagColor } from "@/constants/projectTags";

// Gray shades for road types, replacing Liberty's yellow/orange major roads.
// Minor roads and paths are already white/gray in Liberty and are left unchanged.
const ROAD_COLOR_OVERRIDES = {
  motorway: "#c0bfbf",
  trunk: "#d0cfcf",
  primary: "#e0dfdf",
  secondary: "#ebebeb",
  tertiary: "#f0efef",
};

// Casing (outline) colors, slightly darker than the fill
const ROAD_CASING_OVERRIDES = {
  motorway: "#a8a8a8",
  trunk: "#b8b8b8",
  primary: "#cccccc",
  secondary: "#d8d8d8",
  tertiary: "#dedede",
} satisfies Record<keyof typeof ROAD_COLOR_OVERRIDES, string>;

/**
 * Overrides Liberty basemap road colors to a neutral gray palette.
 * Only runs when the plan (vector) style is active, satellite styles have no road layers.
 * Matches Liberty layer IDs like "road_trunk", "road_primary_casing", "tunnel_motorway", etc.
 */
export function applyPlanStyleRoadOverrides(mlMap: MaplibreMap): void {
  const layers = mlMap.getStyle().layers;

  for (const layer of layers) {
    if (layer.type !== "line") continue;

    const id = layer.id;
    if (!id.startsWith("road") && !id.startsWith("tunnel") && !id.startsWith("bridge")) continue;

    const isCasing = id.includes("casing") || id.includes("outline") || id.includes("border");

    for (const [roadType, color] of Object.entries(
      isCasing ? ROAD_CASING_OVERRIDES : ROAD_COLOR_OVERRIDES,
    )) {
      if (id.includes(roadType)) {
        mlMap.setPaintProperty(id, "line-color", color);
        break;
      }
    }
  }
}

/**
 * Adds an atmospheric sky so the area above the horizon at high pitch shows a
 * sky gradient instead of plain white. Tuned to a light haze matching the basemap.
 */
export function applySky(mlMap: MaplibreMap): void {
  mlMap.setSky({
    "sky-color": "#a7c7e7",
    "sky-horizon-blend": 0.8,
    "horizon-color": "#eef2f5",
    "horizon-fog-blend": 0.6,
    "fog-color": "#eef2f5",
    "fog-ground-blend": 0,
    // Fade the sky out as we zoom in so the 3D buildings keep their flat backdrop up close.
    "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 12, 1, 14, 0],
  });
}

/**
 * Uses project tag colors for Liberty's railways. Transit layers mix subway,
 * tram and other rail types, so their colors are selected by feature subclass.
 * Raises railways above the basemap; project layers and overlays are added afterward.
 */
export function applyRailStyleOverrides(mlMap: MaplibreMap): void {
  const layers = mlMap.getStyle().layers;

  for (const layer of layers) {
    if (layer.type !== "line") continue;

    const id = layer.id;
    if (id.includes("major_rail")) {
      mlMap.setPaintProperty(id, "line-color", getProjectTagColor(["rail"]));
      mlMap.setPaintProperty(id, "line-opacity", id.startsWith("tunnel_") ? 0.5 : 0.7);
      mlMap.moveLayer(id);
    } else if (id.includes("transit_rail")) {
      mlMap.setPaintProperty(id, "line-color", [
        "match",
        ["get", "subclass"],
        "subway",
        getProjectTagColor(["subway"]),
        "tram",
        getProjectTagColor(["tram"]),
        "light_rail",
        getProjectTagColor(["light_rail"]),
        "#bbb", // Liberty's default for other transit subclasses.
      ]);
      mlMap.moveLayer(id);
    }
  }
}

// Liberty POI layers to hide so the map stays focused on our project geometries.
const HIDDEN_POI_LAYERS = ["poi_transit", "poi_r1", "poi_r7", "poi_r20"];

export function applyBasemapVisibilityOverrides(mlMap: MaplibreMap): void {
  for (const id of HIDDEN_POI_LAYERS) {
    if (mlMap.getLayer(id)) {
      mlMap.setLayoutProperty(id, "visibility", "none");
    }
  }

  for (const layer of mlMap.getStyle().layers) {
    if (layer.type !== "line" && layer.type !== "symbol") continue;
    if (layer["source-layer"] !== "waterway") continue;

    // Liberty's waterway layers use expression filters.
    mlMap.setFilter(layer.id, [
      "all",
      ["!=", ["get", "class"], "drain"],
      ["boolean", layer.filter ?? true],
    ]);
  }
}
