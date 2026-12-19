import type {
  Map as MaplibreMap,
  MapGeoJSONFeature,
  MapMouseEvent,
  PointLike,
  FilterSpecification,
  FillLayerSpecification,
  LineLayerSpecification,
  CircleLayerSpecification,
  ExpressionSpecification,
  VectorTileSource,
} from "maplibre-gl";
import type { LatLng, TileProperties } from "@/types/index";
import { getMapOrNull, onStyleSwitch } from "@/services/core/map";
import { trpc } from "@/client";
import { loadOrNull } from "@/services/core/errorHandling";
import { applyPlaceLabelHover, placeDestination } from "./placeLabels";
import { overlayMinZoom } from "@/constants/mapConstants";
import { openOverlayDetail, selectRenderedOverlayAtPoint } from "@/services/overlay/navigation";
import { usePublishedStore } from "@/stores/publishedStore";
import { FOOTPRINTS_SOURCE, VECTOR_QUERY_LAYERS } from "@/services/map/tiles/queryLayers";
import { useUiStore } from "@/stores/uiStore";
import { watch } from "vue";

import {
  triggerProjectHover,
  triggerClusterHover,
  clearHoverPreview,
  updateHoverPreviewPosition,
  beginHoverPreviewGesture,
  endHoverPreviewGesture,
  type HoverProjectData,
  type ClusterTagCount,
} from "@/services/map/hoverPreviewState";
import { mobileAwareFlyTo } from "@/services/core/mapNavigation";
import { getApiUrl } from "@/utils/apiUrl";
import { PROJECT_TAGS } from "@/constants/projectTags";
import { throttle } from "@/utils/throttle";
import {
  SHAPE_LINE_WIDTH,
  SHAPE_LINE_WIDTH_HOVER,
  SHAPE_LONG_DASH,
  SHAPE_SHORT_DASH,
} from "@/services/map/shapes/styleConstants";
import {
  selectedProjectTags,
  selectedStatusFilters,
  splitTagSelection,
  UNTAGGED_PROJECT_FILTER,
  getNameFilterMode,
  sizeFilterRange,
  lastModifiedDateRange,
  showOnlyWithImages,
  parseTimelineStatus,
} from "@/services/core/filters";

/* oxlint-disable no-unsafe-type-assertion */ // disabled because maplibre-gl is clunky to type
// Map style using grid-cell clustering with quality scoring plus a hover preview card.
// Reads its own backend endpoint (projects).
const TILE_URL = `${getApiUrl()}/api/tiles/projects/{z}/{x}/{y}`;
let projectTileUrl = TILE_URL;

export function refreshProjectTiles(): void {
  clearHoverPreview();
  projectTileUrl = `${TILE_URL}?edit=${Date.now()}`;
  getMapOrNull()?.getSource<VectorTileSource>(VECTOR_SOURCE)?.setTiles([projectTileUrl]);
}

// ── Zoom level constants (native MapLibre zoom) ─────────────────────────────
/** Source/layer minzoom for project points. Density-based grouping is done server-side. */
const PROJECT_POINTS_MIN_ZOOM = 4;
/** Clusters only appear as numbered circles; no faint low-zoom cluster dots. */
const PROJECT_CLUSTERS_MIN_ZOOM = 9;
/** Zoom level at which project shapes (MVT) become visible.
 *  The server decides when a project switches from a dot to a shape. */
const PROJECT_SHAPES_MIN_ZOOM = 4;
/** Max zoom for MVT tile source. At this zoom every remaining point is individual. */
const MVT_SOURCE_MAX_ZOOM = 14;

// Overlay footprints use double width because half the stroke is covered by the overlay image.
// They only render from the overlay zoom threshold up, where a zoom ramp would already sit at its max,
// so the width is flat.
const FOOTPRINT_LINE_WIDTH = 2;

const VECTOR_HOVER_HIT_RADIUS_PX = 6;
// Clicking a cluster zooms in by this many levels to spread its grid cell apart (the
// conventional "expand cluster" gesture). No detail opens, since a cluster has no single project.
const CLUSTER_EXPAND_ZOOM_STEP = 2;

const CLICK_QUERY_LAYERS = [
  ...VECTOR_QUERY_LAYERS,
  "project-points",
  "pending-overlay-footprints-fill",
  "pending-overlay-footprints-outline",
] as const;

const DEFAULT_PROJECT_LINE_COLOR = "#7ea2b7";

const CLUSTER_NEUTRAL_COLOR = "#64748b";

const PROJECT_LINE_COLOR_BY_TAG: Record<string, string> = {};

for (const tag of PROJECT_TAGS) {
  PROJECT_LINE_COLOR_BY_TAG[tag.slug] = tag.color;
}

function getProjectLineColorExpression(): ExpressionSpecification {
  const expression: unknown[] = [
    "match",
    ["downcase", ["to-string", ["coalesce", ["get", "first_tag"], ""]]],
  ];
  for (const [tag, color] of Object.entries(PROJECT_LINE_COLOR_BY_TAG)) {
    expression.push(tag, color);
  }
  expression.push(DEFAULT_PROJECT_LINE_COLOR);
  return expression as ExpressionSpecification;
}

// Per-cluster count of a single tag, read from the count_<tag> property the tile bakes in (0 when
// absent). Used to find the most numerous selected tag in a cluster.
function getTagCountExpression(tag: string): ExpressionSpecification {
  return ["coalesce", ["get", `count_${tag}`], 0] as ExpressionSpecification;
}

function getProjectPointColorExpression(): ExpressionSpecification {
  const loneColor = getProjectLineColorExpression();

  // Clusters are neutral by default. When a tag filter is active, a cluster adopts the color of the
  // most numerous selected tag it contains, compared via the per-tag counts (count_<tag>). A tag
  // wins when its count is >= every other selected tag's; the case chain is built in reverse so ties
  // break toward the tag listed first in the selection.
  let clusterColor: ExpressionSpecification | string = CLUSTER_NEUTRAL_COLOR;
  const { knownTags } = splitTagSelection();
  for (let i = knownTags.length - 1; i >= 0; i -= 1) {
    const tag = knownTags[i];
    if (tag === undefined) continue;
    const tagColor = PROJECT_LINE_COLOR_BY_TAG[tag] ?? DEFAULT_PROJECT_LINE_COLOR;

    const isMax: unknown[] = ["all"];
    for (const other of knownTags) {
      if (other === tag) continue;
      isMax.push([">=", getTagCountExpression(tag), getTagCountExpression(other)]);
    }
    // A lone selected tag has nothing to compare against, so it always wins its cluster.
    const winsCondition = isMax.length === 1 ? true : (isMax as ExpressionSpecification);

    clusterColor = ["case", winsCondition, tagColor, clusterColor] as ExpressionSpecification;
  }

  return [
    "case",
    [">", ["get", "cell_count"], 1],
    clusterColor,
    loneColor,
  ] as ExpressionSpecification;
}

// Cluster count label. With no tag filter it shows the raw cell total. With a tag filter active it
// sums the per-tag counts the tile bakes in (count_<tag> / count_untagged), capped at cell_count
// since a project carrying two selected tags is counted in each, so the bare sum can overshoot.
function getClusterCountExpression(): ExpressionSpecification {
  const { includeUntagged, knownTags } = splitTagSelection();
  if (knownTags.length === 0 && !includeUntagged) {
    return ["to-string", ["get", "cell_count"]] as ExpressionSpecification;
  }

  const columns = knownTags.map((tag) => `count_${tag}`);
  if (includeUntagged) columns.push("count_untagged");

  const sum: unknown[] = ["+"];
  for (const col of columns) sum.push(["coalesce", ["get", col], 0]);
  // "+" needs at least two operands; pad a single selected tag with a zero.
  if (columns.length === 1) sum.push(0);

  return ["to-string", ["min", sum, ["get", "cell_count"]]] as ExpressionSpecification;
}

// Single-project dots stay small. Cluster radius follows the label's digit count.
// `hovered` adds a small bump applied to both via the hover/selected case in the layer paint.
function getPointRadiusExpression(hovered: boolean): ExpressionSpecification {
  const bump = hovered ? 2 : 0;
  // Radius tracks the label's digit count: 1 digit → 6, 2 → 8, 3 → 10, 4+ → 13. Each tier is the
  // tightest circle that contains the 10px bold count without clipping its corners.
  return [
    "case",
    [">", ["get", "cell_count"], 1],
    ["step", ["get", "cell_count"], 6 + bump, 10, 8 + bump, 100, 10 + bump, 1000, 13 + bump],
    4 + bump,
  ];
}

function hoverOrSelectedCondition(): ExpressionSpecification {
  return [
    "any",
    ["boolean", ["feature-state", "hover"], false],
    ["boolean", ["feature-state", "selected"], false],
  ] as ExpressionSpecification;
}

function getProjectPointPaint(): CircleLayerSpecification["paint"] {
  const thumbnailVisible: ExpressionSpecification = [
    "boolean",
    ["feature-state", "renderThumbnailVisible"],
    false,
  ];
  return {
    "circle-color": getProjectPointColorExpression(),
    "circle-opacity": ["case", thumbnailVisible, 0, 1],
    "circle-radius": withHoverState(
      getPointRadiusExpression(false),
      getPointRadiusExpression(true),
    ),
  };
}

// Paint-value expression that switches to hoverValue when the feature is hovered or selected.
// Lets the base layer carry its own highlight in place (one repaint) instead of toggling a separate
// hover layer with setFilter (which reloads every visible tile).
// For zoom-interpolated values (e.g. line-width) use mergeZoomHoverState instead: wrapping two
// interpolate expressions in a "case" is rejected (only one zoom curve allowed per expression).
function withHoverState(
  baseValue: ExpressionSpecification | number | string,
  hoverValue: ExpressionSpecification | number | string,
): ExpressionSpecification {
  return ["case", hoverOrSelectedCondition(), hoverValue, baseValue] as ExpressionSpecification;
}

// Merge two ["interpolate", ["linear"], ["zoom"], z, v, ...] expressions (identical zoom stops)
// into a single zoom curve whose stop outputs switch on the hover/selected state. Keeps the lone
// permitted zoom curve at the top level while still folding the highlight in via feature-state.
function mergeZoomHoverState(
  base: ExpressionSpecification,
  hover: ExpressionSpecification,
): ExpressionSpecification {
  const merged: unknown[] = base.slice(0, 3); // ["interpolate", ["linear"], ["zoom"]]
  for (let i = 3; i < base.length; i += 2) {
    merged.push(base[i], ["case", hoverOrSelectedCondition(), hover[i + 1], base[i + 1]]);
  }
  return merged as ExpressionSpecification;
}

const isProposedFilterExpression: FilterSpecification = [
  "==",
  ["get", "timeline_status"],
  "proposed",
];

const isCompletedFilterExpression: FilterSpecification = [
  "==",
  ["get", "timeline_status"],
  "completed",
];

const isNeitherProposedNorCompletedFilterExpression: FilterSpecification = [
  "all",
  ["!=", ["get", "timeline_status"], "proposed"],
  ["!=", ["get", "timeline_status"], "completed"],
];

/**
 * Build a MapLibre filter expression based on current tag selection.
 * Returns null if no filtering is needed (all tags visible).
 */
function getTagFilterExpression(): FilterSpecification | null {
  if (selectedProjectTags.value.length === 0) {
    return null; // No filter needed
  }

  const { includeUntagged, knownTags } = splitTagSelection();

  const conditions: unknown[] = [];

  // Match full elements of the compact JSON array, including the first and last tags.
  const tags = ["concat", ",", ["slice", ["to-string", ["get", "tags"]], 1, -1], ","];
  for (const tag of knownTags) {
    conditions.push([
      "case",
      ["has", "cluster_tags"],
      ["in", `,${tag},`, ["to-string", ["get", "cluster_tags"]]],
      ["in", `,${JSON.stringify(tag)},`, tags],
    ]);
  }

  // Match untagged projects represented anywhere in a cluster, or this lone feature.
  if (includeUntagged) {
    conditions.push([
      "case",
      ["has", "cluster_has_untagged"],
      ["==", ["get", "cluster_has_untagged"], true],
      ["==", ["to-string", ["get", "first_tag"]], ""],
    ]);
  }

  if (conditions.length === 1) {
    return conditions[0] as FilterSpecification;
  }
  return ["any", ...conditions] as FilterSpecification;
}

/**
 * Build a MapLibre filter expression based on current timeline status selection.
 */
function getStatusFilterExpression(): FilterSpecification | null {
  // Empty selection = all visible, no filter needed
  if (selectedStatusFilters.value.length === 0) return null;

  // If the cluster has aggregated statuses, check if any match.
  // Otherwise, fall back to the representative timeline_status.
  const clusterConditions: unknown[] = selectedStatusFilters.value.map((status) => [
    "in",
    `,${status},`,
    ["to-string", ["get", "cluster_statuses"]],
  ]);

  const expression: unknown[] = [
    "case",
    ["has", "cluster_statuses"],
    ["any", ...clusterConditions],
    ["in", ["get", "timeline_status"], ["literal", selectedStatusFilters.value]],
  ];
  return expression as FilterSpecification;
}

/**
 * Match features whose size range overlaps the active filter range. Missing sizes count as zero.
 */
function getSizeFilterExpression(
  minProperty: string,
  maxProperty: string,
): FilterSpecification | null {
  const [minSize, maxSize] = sizeFilterRange.value;
  if (minSize === 0 && maxSize === Infinity) return null;

  const conditions: unknown[] = [[">=", ["coalesce", ["get", maxProperty], 0], minSize]];
  if (maxSize !== Infinity) {
    conditions.push(["<=", ["coalesce", ["get", minProperty], 0], maxSize]);
  }
  return allOf(conditions);
}

// The points layer carries a grid cell's min/max, which spans more than its representative project.
function getSizeFilterExpressionForPoints(): FilterSpecification | null {
  return getSizeFilterExpression("min_size_m", "max_size_m");
}

// A shape is a single geometry, so its range collapses to one property.
function getSizeFilterExpressionForShapes(): FilterSpecification | null {
  return getSizeFilterExpression("geometry_size_m", "geometry_size_m");
}

/**
 * Build a filter expression keeping only features that have an approved overlay image.
 * Returns null when the image filter is off. The tile carries has_image as a boolean on
 * both the project-points (aggregated over the cluster) and project-shapes layers.
 */
function getImageFilterExpression(): FilterSpecification | null {
  if (!showOnlyWithImages.value) return null;
  return ["==", ["get", "has_image"], true] as FilterSpecification;
}

/**
 * In Explore, an approved map image replaces its project dot at overlay zoom.
 * Clusters and render thumbnail pins stay visible.
 */
function getOverlayCoveredPointFilter(): FilterSpecification | null {
  if (useUiStore().mapMode !== "view" || !usePublishedStore().ready) return null;
  return [
    "!",
    [
      "all",
      ["==", ["get", "cell_count"], 1],
      ["==", ["get", "has_image"], true],
      ["!", ["has", "render_filename"]],
      [">=", ["zoom"], overlayMinZoom()],
    ],
  ] as FilterSpecification;
}

/** Build a name filter expression using cluster aggregates when available. */
function getNameFilterExpression(): FilterSpecification | null {
  const mode = getNameFilterMode();
  if (mode === "all") return null;
  return [
    "case",
    ["has", "cluster_has_named"],
    ["==", ["get", mode === "named" ? "cluster_has_named" : "cluster_has_unnamed"], true],
    ["==", ["get", "is_named"], mode === "named" ? 1 : 0],
  ] as FilterSpecification;
}

function getLastModifiedDateFilterExpression(): FilterSpecification | null {
  const [minMs, maxMs] = lastModifiedDateRange.value;
  if (minMs === 0 && maxMs === Infinity) return null;

  const minS = Math.floor(minMs / 1000);
  // A cell matches if its date range overlaps the filter range.
  const conditions: unknown[] = [
    [">=", ["coalesce", ["get", "max_last_modified_s"], ["get", "last_modified_s"]], minS],
  ];
  if (maxMs !== Infinity) {
    conditions.push([
      "<=",
      ["coalesce", ["get", "min_last_modified_s"], ["get", "last_modified_s"]],
      Math.floor(maxMs / 1000),
    ]);
  }
  return allOf(conditions);
}

// Combine raw filter conditions with "all", unwrapping the single-condition case so the
// expression stays flat (MapLibre handles both, but flat is easier to read when debugging).
function allOf(conditions: unknown[]): FilterSpecification {
  return (conditions.length === 1 ? conditions[0] : ["all", ...conditions]) as FilterSpecification;
}

function combineFilters(...filters: (FilterSpecification | null)[]): FilterSpecification | null {
  const active = filters.filter((f): f is FilterSpecification => f !== null);
  if (active.length === 0) return null;
  if (active.length === 1) return active[0] ?? null;
  return ["all", ...active] as FilterSpecification;
}

// map.setFilter forces a full map repaint on every call, even when the new filter equals the
// current one (MapLibre only short-circuits the style mutation, not the repaint). Re-applying the
// hover filters on each mousemove therefore repaints the whole map for nothing. Skip the call when
// the filter is unchanged so an unchanged hover state costs zero repaints.
// Cleared in addProjectDataToMlMap, since a style switch recreates the layers with default filters.
const appliedLayerFilters = new Map<string, string>();

function setLayerFilter(
  mlMap: MaplibreMap,
  layerId: string,
  filter: FilterSpecification | null,
): void {
  const serialized = JSON.stringify(filter);
  if (appliedLayerFilters.get(layerId) === serialized) return;
  appliedLayerFilters.set(layerId, serialized);
  mlMap.setFilter(layerId, filter);
}

// The color and count expressions depend on tag selection. Skip paint and layout updates
// when other filters change.
let appliedPointColor: string | undefined;
let appliedCountLabel: string | undefined;

function syncPointColor(mlMap: MaplibreMap): void {
  const color = getProjectPointColorExpression();
  const serialized = JSON.stringify(color);
  if (appliedPointColor === serialized) return;
  appliedPointColor = serialized;
  mlMap.setPaintProperty("project-points", "circle-color", color);
}

function syncCountLabel(mlMap: MaplibreMap): void {
  const label = getClusterCountExpression();
  const serialized = JSON.stringify(label);
  if (appliedCountLabel === serialized) return;
  appliedCountLabel = serialized;
  mlMap.setLayoutProperty("project-points-count", "text-field", label);
}

/** Apply current project filters to all project vector layers. */
export function applyTagFiltersToVectorLayers(mlMap: MaplibreMap): void {
  const tagFilter = getTagFilterExpression();
  const statusFilter = getStatusFilterExpression();
  const nameFilter = getNameFilterExpression();
  const dateFilter = getLastModifiedDateFilterExpression();
  const imageFilter = getImageFilterExpression();
  const baseFilter = combineFilters(tagFilter, statusFilter, nameFilter, dateFilter, imageFilter);

  const pointsFilter = combineFilters(
    baseFilter,
    getSizeFilterExpressionForPoints(),
    getOverlayCoveredPointFilter(),
    [
      "any",
      ["==", ["get", "cell_count"], 1],
      [">=", ["zoom"], PROJECT_CLUSTERS_MIN_ZOOM],
    ] as FilterSpecification,
  );

  // project-points: filters and tag-driven color
  if (mlMap.getLayer("project-points")) {
    setLayerFilter(mlMap, "project-points", pointsFilter);
    syncPointColor(mlMap);
  }

  // Cluster counts ride the same filters as the points.
  if (mlMap.getLayer("project-points-count")) {
    const countFilter = combineFilters(
      [">", ["get", "cell_count"], 1] as FilterSpecification,
      pointsFilter,
    );
    setLayerFilter(mlMap, "project-points-count", countFilter);
    syncCountLabel(mlMap);
  }

  const sizeFilter = getSizeFilterExpressionForShapes();
  if (mlMap.getLayer("retired-render-pins")) {
    setLayerFilter(mlMap, "retired-render-pins", combineFilters(baseFilter, sizeFilter));
  }
  for (const spec of PROJECT_SHAPE_LAYER_SPECS) {
    if (mlMap.getLayer(spec.id)) {
      setLayerFilter(mlMap, spec.id, combineFilters(spec.filter, baseFilter, sizeFilter));
    }
  }
}

function queryFeaturesAtPoint(
  point: { x: number; y: number },
  mlMap: MaplibreMap,
): MapGeoJSONFeature[] {
  const existingLayers = CLICK_QUERY_LAYERS.filter((l) => mlMap.getLayer(l));
  if (existingLayers.length === 0) return [];

  const hitRadius = VECTOR_HOVER_HIT_RADIUS_PX;
  const bbox: [PointLike, PointLike] = [
    [point.x - hitRadius, point.y - hitRadius],
    [point.x + hitRadius, point.y + hitRadius],
  ];
  return mlMap.queryRenderedFeatures(bbox, { layers: existingLayers });
}

const VECTOR_SOURCE = "project-sources";

type MapHit = { id: string; feature: MapGeoJSONFeature } & (
  | { kind: "shape" | "point" }
  | { kind: "overlay"; projectId: string }
  | { kind: "cluster"; count: number; center: { lat: number; lng: number } }
);

function hitAt(event: MapMouseEvent, map: MaplibreMap): MapHit | null {
  const features = queryFeaturesAtPoint(event.point, map);
  const feature = features.find((item) => item.layer.id === "project-points") ?? features[0];
  if (!feature) return null;
  const id = String(feature.properties.id ?? feature.id ?? "");
  if (!id) return null;
  if (feature.source === FOOTPRINTS_SOURCE) {
    const projectId = getFeatureProperty(feature, "project_id");
    return projectId ? { kind: "overlay", id, projectId, feature } : null;
  }
  if (feature.geometry.type !== "Point") return { kind: "shape", id, feature };
  const count = Number(feature.properties.cell_count ?? 1);
  const [lng, lat] = feature.geometry.coordinates;
  if (count > 1 && lng !== undefined && lat !== undefined)
    return { kind: "cluster", count, center: { lng, lat }, id, feature };
  return { kind: "point", id, feature };
}

export function queryProjectTile(event: MapMouseEvent, map: MaplibreMap) {
  const hit = hitAt(event, map);
  return hit?.kind === "shape" || hit?.kind === "point" ? hit : null;
}

const appliedFeatureStates = new Map<string, string | undefined>();

function highlight(
  map: MaplibreMap,
  layer: "project-shapes" | "project-points" | "place" | typeof FOOTPRINTS_SOURCE,
  key: "hover" | "selected" | "hideFill",
  id: string | null | undefined,
) {
  const slot = `${layer}:${key}`;
  const previous = appliedFeatureStates.get(slot);
  if (previous === (id ?? undefined)) return;
  const target =
    layer === FOOTPRINTS_SOURCE
      ? { source: layer }
      : { source: layer === "place" ? "openmaptiles" : VECTOR_SOURCE, sourceLayer: layer };
  if (!map.getSource(target.source)) return;
  if (previous) map.removeFeatureState({ ...target, id: previous }, key);
  if (id) map.setFeatureState({ ...target, id }, { [key]: true });
  appliedFeatureStates.set(slot, id ?? undefined);
}

export function setHoveredProjectTile(map: MaplibreMap, hit: MapHit | null) {
  const shape = hit?.kind === "shape" || hit?.kind === "overlay";
  const point = hit?.kind === "point" || hit?.kind === "cluster";
  const projectId = hit?.kind === "overlay" ? hit.projectId : hit?.id;
  highlight(map, "project-shapes", "hover", shape ? projectId : null);
  highlight(map, "project-points", "hover", point ? projectId : null);
  highlight(map, FOOTPRINTS_SOURCE, "hover", hit?.kind === "overlay" ? hit.id : null);
}

export function watchTileLayerState(): void {
  const ui = useUiStore();
  const published = usePublishedStore();
  watch(
    () => ui.mapMode === "view" && published.ready,
    () => {
      const map = getMapOrNull();
      if (map) applyTagFiltersToVectorLayers(map);
    },
  );
  watch([() => ui.selection, () => ui.hover, () => ui.osmEditorOpen], syncTileLayerState);
}

export function syncTileLayerState(): void {
  const mlMap = getMapOrNull();
  if (!mlMap?.getLayer("project-shapes-fill")) return;
  const ui = useUiStore();
  const project = ui.osmEditorOpen ? null : (ui.selectedProjectId ?? ui.hover?.projectId);
  const overlay = ui.selectedOverlayId ?? ui.hover?.overlayId;
  highlight(mlMap, "project-shapes", "selected", project);
  highlight(mlMap, "project-points", "selected", project);
  highlight(mlMap, FOOTPRINTS_SOURCE, "selected", overlay);
  highlight(
    mlMap,
    "project-shapes",
    "hideFill",
    ui.selectedOverlayId ? ui.selectedProjectId : null,
  );
}

export function registerMapInteractionListeners(
  mlMap: MaplibreMap,
  openCity: (slug: string, center: LatLng) => void,
): void {
  const uiStore = useUiStore();
  const canOpenPlace = () =>
    uiStore.activeTab === "explore" && !uiStore.editor && !uiStore.editingOverlayId;
  let placeLayers: string[] = [];
  let pendingCity: AbortController | undefined;

  function placeLabelAt(point: PointLike) {
    if (!canOpenPlace() || placeLayers.length === 0) return null;
    return mlMap
      .queryRenderedFeatures(point, { layers: placeLayers })
      .find((f) => f.geometry.type === "Point");
  }

  function setPointer(visible: boolean, labelId?: string) {
    mlMap.getContainer().classList.toggle("map-feature-hover", visible);
    highlight(mlMap, "place", "hover", labelId);
  }

  async function visitPlace(feature: MapGeoJSONFeature) {
    const destination = placeDestination(feature, mlMap.getZoom());
    if (!destination) return;
    const { center, zoom, lookup } = destination;
    if (lookup) {
      const current = uiStore.beginNavigation();
      pendingCity = new AbortController();
      const { signal } = pendingCity;
      const slug = await loadOrNull(() => trpc.places.resolveLabel.query(lookup, { signal }), {
        signal,
      });
      if (signal.aborted || !current() || !canOpenPlace()) return;
      pendingCity = undefined;
      if (slug) {
        openCity(slug, center);
        return;
      }
    }
    mobileAwareFlyTo(center, zoom);
  }

  // queryRenderedFeatures is synchronous and walks MapLibre's internal feature tree.
  // mousemove fires at up to 500+/sec, which would saturate the main thread.
  // Throttling to ~30fps caps the cost to ~8ms/s instead of ~460ms/s.
  // Position updates are exempt from throttling so the card follows the cursor smoothly.
  function processHover(event: MapMouseEvent, clientX: number, clientY: number): void {
    if (uiStore.osmEditorOpen) return;
    // A DOM thumbnail owns hover above the canvas. Check the current pointer target as well
    // as stopping its mousemove events, so a queued canvas hover cannot cover its preview.
    if (document.elementFromPoint(clientX, clientY)?.closest(".render-image-marker")) {
      setPointer(false);
      clearHoverPreview();
      return;
    }
    const hit = hitAt(event, mlMap);
    const label = !hit && !mlMap.isMoving() ? placeLabelAt(event.point) : undefined;
    setPointer(Boolean(hit ?? label), label?.id?.toString());
    setHoveredProjectTile(mlMap, hit);
    if (!hit) clearHoverPreview();
    else if (hit.kind === "cluster") showClusterHover(hit.feature, hit.count, clientX, clientY);
    else {
      const projectId = hit.kind === "overlay" ? hit.projectId : hit.id;
      triggerProjectHover(projectId, getHoverDataFromFeature(hit.feature), clientX, clientY);
    }
  }
  const throttledHover = throttle(processHover, 32);

  mlMap.on("mousemove", (event: MapMouseEvent) => {
    if (uiStore.osmEditorOpen) return;
    const orig = event.originalEvent;
    if ("pointerType" in orig && (orig as PointerEvent).pointerType === "touch") {
      return;
    }

    const clientX = orig.clientX;
    const clientY = orig.clientY;

    // Always update card position immediately, bypasses Vue render via direct DOM write.
    updateHoverPreviewPosition(clientX, clientY);

    throttledHover(event, clientX, clientY);
  });

  function clearPointer(): void {
    throttledHover.cancel();
    setPointer(false);
  }

  function clearProjectHover(): void {
    clearPointer();
    clearHoverPreview();

    setHoveredProjectTile(mlMap, null);
  }

  mlMap.on("mouseout", clearProjectHover);
  function resetCityInteraction() {
    pendingCity?.abort();
    clearPointer();
  }
  mlMap.on("movestart", resetCityInteraction);
  const stopStyleWatch = onStyleSwitch((phase) => {
    resetCityInteraction();
    placeLayers = phase === "after" ? applyPlaceLabelHover(mlMap) : [];
  });
  const stopEditorWatch = watch([canOpenPlace, () => uiStore.osmEditorOpen], () => {
    resetCityInteraction();
    if (uiStore.osmEditorOpen) clearProjectHover();
  });

  // Camera gestures keep the card hidden for their whole duration. Rotate and pitch keep firing
  // mousemove while the map turns under a still cursor, so a one-shot clear at gesture start is
  // undone by the next hover. Right-click drag rotates/pitches without firing dragstart.
  for (const gesture of ["drag", "rotate", "pitch"] as const) {
    mlMap.on(`${gesture}start`, () => {
      throttledHover.cancel();
      beginHoverPreviewGesture(gesture);
    });
    mlMap.on(`${gesture}end`, () => endHoverPreviewGesture(gesture));
  }

  mlMap.on("click", (event: MapMouseEvent) => {
    if (uiStore.osmEditorOpen) return;
    pendingCity?.abort();
    throttledHover.cancel();
    clearHoverPreview();

    if (uiStore.mapMode === "contributions" && selectRenderedOverlayAtPoint(event.lngLat)) return;
    const hit = hitAt(event, mlMap);
    if (!hit) {
      if (uiStore.mapMode === "moderation" && selectRenderedOverlayAtPoint(event.lngLat)) return;
      const label = placeLabelAt(event.point);
      if (label) void visitPlace(label);
      else uiStore.select(null);
    } else if (hit.kind === "cluster") {
      mobileAwareFlyTo(hit.center, mlMap.getZoom() + CLUSTER_EXPAND_ZOOM_STEP);
    } else if (hit.kind === "overlay") openOverlayDetail(hit.id);
    else uiStore.select({ kind: "project", projectId: hit.id });
  });

  function onRemove(): void {
    stopEditorWatch();
    stopStyleWatch();
    resetCityInteraction();
    for (const gesture of ["drag", "rotate", "pitch"]) endHoverPreviewGesture(gesture);
    clearHoverPreview();
  }

  void mlMap.once("remove", onRemove);
}

// Per-selected-tag project counts for a hovered cluster, read from the count_<tag>/count_untagged
// properties the tile bakes in. Returns undefined when no tag filter is active, so the card falls
// back to the plain cluster count. Tags with a zero count in this cell are omitted.
function buildClusterTagCounts(props: TileProperties): ClusterTagCount[] | undefined {
  const { includeUntagged, knownTags } = splitTagSelection();
  if (knownTags.length === 0 && !includeUntagged) return undefined;

  const counts: ClusterTagCount[] = [];
  for (const tag of knownTags) {
    const count = Number(props[`count_${tag}`] ?? 0);
    if (count > 0) counts.push({ tag, count });
  }
  if (includeUntagged) {
    const count = Number(props.count_untagged ?? 0);
    if (count > 0) counts.push({ tag: UNTAGGED_PROJECT_FILTER, count });
  }
  return counts.length > 0 ? counts : undefined;
}

// Show the cluster hover card. The representative name is kept only when it's high quality and (under
// an active tag filter) actually matches the selection; the per-tag breakdown is attached so the card
// can report how many of the cluster's projects match each filtered tag.
function showClusterHover(
  pointFeature: MapGeoJSONFeature,
  cellCount: number,
  clientX: number,
  clientY: number,
): void {
  const props: TileProperties = pointFeature.properties;
  const isHighQuality = props.is_high_quality === true;
  let name = isHighQuality ? String(props.name ?? "") : null;
  if (name && selectedProjectTags.value.length > 0) {
    const repTags = String(props.tags ?? "");
    const matches = selectedProjectTags.value.some((tag) => repTags.includes(`"${tag}"`));
    if (!matches) name = null;
  }
  triggerClusterHover(cellCount, clientX, clientY, name, buildClusterTagCounts(props));
}

// Tile properties are scalars, so a missing key and a blank value both mean "no value here".
function getFeatureProperty(feature: MapGeoJSONFeature, key: string): string | null {
  const value: unknown = feature.properties[key];
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

/** Extract hover card data from a vector tile feature's properties. */
function getHoverDataFromFeature(feature: MapGeoJSONFeature): HoverProjectData {
  const name = getFeatureProperty(feature, "name");
  const construction: unknown = feature.properties.construction;
  const timelineStatus = parseTimelineStatus(getFeatureProperty(feature, "timeline_status"));
  // Tags are encoded as a JSON array string in the tile (e.g. '["building","road"]')
  let tags: string[] = [];
  try {
    const raw: unknown = feature.properties.tags;
    if (typeof raw === "string" && raw.length > 0) tags = JSON.parse(raw) as string[];
  } catch {
    // malformed tags, leave empty
  }
  return {
    name,
    externalProperties: typeof construction === "string" ? { construction } : null,
    timelineStatus,
    tags,
  };
}

type ProjectShapeLayerSpec =
  | (Pick<FillLayerSpecification, "id" | "type" | "paint"> & {
      filter: FilterSpecification;
    })
  | (Pick<LineLayerSpecification, "id" | "type" | "layout" | "paint"> & {
      filter: FilterSpecification;
    });

const PROJECT_SHAPE_LAYER_SPECS: ProjectShapeLayerSpec[] = [
  {
    id: "project-shapes-fill",
    type: "fill",
    filter: ["==", ["geometry-type"], "Polygon"],
    paint: {
      "fill-color": getProjectLineColorExpression(),
      "fill-opacity": [
        "case",
        ["boolean", ["feature-state", "hideFill"], false],
        0,
        withHoverState(0.2, 0.35),
      ],
    },
  },
  {
    // under_construction / planned / canceled: long dashes
    id: "project-shapes",
    type: "line",
    filter: isNeitherProposedNorCompletedFilterExpression,
    paint: {
      "line-color": getProjectLineColorExpression(),
      // Dashed bases stay static; the solid project-shapes-hover-solid overlay draws the
      // continuous hover/selected highlight on top (line-dasharray can't read feature-state).
      "line-width": SHAPE_LINE_WIDTH,
      "line-dasharray": SHAPE_LONG_DASH,
    },
  },
  {
    id: "project-shapes-completed",
    type: "line",
    filter: isCompletedFilterExpression,
    layout: { "line-cap": "round" },
    paint: {
      "line-color": getProjectLineColorExpression(),
      "line-width": mergeZoomHoverState(SHAPE_LINE_WIDTH, SHAPE_LINE_WIDTH_HOVER),
    },
  },
  {
    // Short dashes, reduced opacity to visually de-emphasize speculative projects.
    id: "project-shapes-proposed-dashed",
    type: "line",
    filter: isProposedFilterExpression,
    layout: { "line-cap": "round" },
    paint: {
      "line-color": getProjectLineColorExpression(),
      "line-width": SHAPE_LINE_WIDTH,
      "line-opacity": 0.9,
      "line-dasharray": SHAPE_SHORT_DASH,
    },
  },
  {
    // Solid continuous highlight for the dashed shapes (everything except completed, which is
    // already solid). Stays fully transparent until the feature is hovered/selected, then draws an
    // opaque line over the dashes. Driven purely by feature-state opacity, so toggling it only
    // repaints (no tile reload) the way a setFilter hover layer would have. The same
    // tag/status/size/zoom filters apply to this layer and the dashed bases.
    id: "project-shapes-hover-solid",
    type: "line",
    filter: ["!=", ["get", "timeline_status"], "completed"],
    layout: { "line-cap": "round" },
    paint: {
      "line-color": getProjectLineColorExpression(),
      "line-width": SHAPE_LINE_WIDTH_HOVER,
      "line-opacity": withHoverState(0, 1),
    },
  },
];

/**
 * Called once from mlMap.on('load') and after every style switch.
 */
export function addProjectDataToMlMap(mlMap: MaplibreMap): void {
  // The layers below are (re)created with their default filters/paint, so any cached value is stale.
  appliedLayerFilters.clear();
  appliedPointColor = undefined;
  appliedCountLabel = undefined;
  // Feature states live on the old sources, which the style switch discards; drop the tracking too.
  appliedFeatureStates.clear();

  // Project shapes/outlines render on top of the whole basemap (undefined beforeId) so the geometry
  // draws above the basemap labels: a sent-to-back overlay image is then covered only by the project
  // vectors, not by distracting street/place names. The overlay footprint outline/fill band is
  // pushed below project-shapes-fill (FOOTPRINT_BAND_BEFORE_ID) so back rasters can anchor between
  // the two: above every footprint border (no border cuts across a neighbour image) but below the
  // project geometry lines. "front" rasters go above the whole group (top of stack).
  // The footprint outline/fill layers insert just below the first project-shapes layer.
  const FOOTPRINT_BAND_BEFORE_ID = "project-shapes-fill";

  mlMap.addSource(VECTOR_SOURCE, {
    type: "vector",
    tiles: [projectTileUrl],
    minzoom: PROJECT_POINTS_MIN_ZOOM,
    maxzoom: MVT_SOURCE_MAX_ZOOM,
    promoteId: { "project-shapes": "id", "project-points": "id" },
  });

  for (const spec of PROJECT_SHAPE_LAYER_SPECS) {
    mlMap.addLayer({
      ...spec,
      source: "project-sources",
      "source-layer": "project-shapes",
      minzoom: PROJECT_SHAPES_MIN_ZOOM,
    });
  }

  // The thumbnail component queries this transparent layer for approved render positions.
  mlMap.addLayer({
    id: "retired-render-pins",
    type: "circle",
    source: VECTOR_SOURCE,
    "source-layer": "retired-render-pins",
    minzoom: overlayMinZoom(),
    paint: { "circle-radius": 1, "circle-opacity": 0 },
  });

  // Dots and clusters draw above project shapes.
  mlMap.addLayer({
    id: "project-points",
    type: "circle",
    source: "project-sources",
    "source-layer": "project-points",
    minzoom: PROJECT_POINTS_MIN_ZOOM,
    paint: getProjectPointPaint(),
  });

  // Clusters always have a count, starting at the same zoom as their circles.
  mlMap.addLayer({
    id: "project-points-count",
    type: "symbol",
    source: "project-sources",
    "source-layer": "project-points",
    minzoom: PROJECT_CLUSTERS_MIN_ZOOM,
    filter: [">", ["get", "cell_count"], 1],
    layout: {
      "text-field": ["to-string", ["get", "cell_count"]],
      "text-font": ["Noto Sans Bold"],
      "text-size": 10,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: {
      "text-color": "#ffffff",
    },
  });

  mlMap.addSource(FOOTPRINTS_SOURCE, {
    type: "geojson",
    data: {
      type: "FeatureCollection",
      features: [],
    },
    promoteId: "id",
  });

  for (const pending of [false, true]) {
    const prefix = pending ? "pending-overlay-footprints" : "overlay-footprints";
    const source = {
      source: FOOTPRINTS_SOURCE,
      minzoom: pending ? PROJECT_SHAPES_MIN_ZOOM : overlayMinZoom(),
      filter: ["==", ["get", "pending"], pending] as FilterSpecification,
    };
    // A nearly transparent fill lets the entire image receive hover and click events.
    mlMap.addLayer(
      {
        id: `${prefix}-fill`,
        type: "fill",
        ...source,
        paint: { "fill-opacity": 0.001 },
      },
      FOOTPRINT_BAND_BEFORE_ID,
    );
    mlMap.addLayer(
      {
        id: `${prefix}-outline`,
        type: "line",
        ...source,
        layout: { "line-cap": "round" },
        paint: {
          "line-color": getProjectLineColorExpression(),
          ...(pending && { "line-dasharray": [3, 2] }),
          "line-width": FOOTPRINT_LINE_WIDTH,
          "line-opacity": withHoverState(0.6, 1),
        },
      },
      FOOTPRINT_BAND_BEFORE_ID,
    );
  }

  applyTagFiltersToVectorLayers(mlMap);
}
