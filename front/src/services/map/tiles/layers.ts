import { useImageStore } from "@/stores/imageStore";
import { PENDING_FOOTPRINTS_SOURCE } from "./pendingSources";
import { usesDraftFootprint } from "@/services/overlay/mapContext";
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
import type { TileProperties } from "@/types/index";
import { getMap, getMapOrNull } from "@/services/core/map";
import { overlayMinZoom } from "@/constants/mapConstants";
import { openOverlayDetail, selectRenderedOverlayAtPoint } from "@/services/overlay/selection";
import { VECTOR_QUERY_LAYERS } from "@/services/map/tiles/queryLayers";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { watch } from "vue";

import { useFocusStore } from "@/stores/focusStore";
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

// True when the feature carries the cursor "hover" state or the pinned "selected" state. Hover and
// selected are tracked as two independent feature-state keys (see setCursorHoverState /
// setSelectedHoverState) so a click-pinned project stays lit even after the cursor moves away.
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
  if (useUiStore().mapMode !== "view") return null;
  return [
    "!",
    [
      "all",
      ["==", ["get", "cell_count"], 1],
      ["==", ["get", "has_map_image"], true],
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

/** Name filter for overlay footprints, which carry name instead of is_named. */
function getFootprintNameFilterExpression(): FilterSpecification | null {
  const mode = getNameFilterMode();
  if (mode === "all") return null;
  const isNamed = ["!=", ["to-string", ["coalesce", ["get", "name"], ""]], ""];
  return (mode === "named" ? isNamed : ["!", isNamed]) as FilterSpecification;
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

  applyFootprintLayerFilters(mlMap);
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

// Build a MapLibre filter matching features whose "id" is NOT in the hidden set.
function buildHiddenIdExclusionFilter(hiddenIds: string[]): FilterSpecification {
  return ["!", ["in", ["to-string", ["get", "id"]], ["literal", hiddenIds]]] as FilterSpecification;
}

let hiddenOverlayIdsCache: string[] = [];
function computeHiddenOverlayIds(): string[] {
  const store = useOverlayStore();
  const hidden = new Set<string>();
  const ui = useUiStore();
  const editingId = ui.editingOverlayId;
  if (editingId && !store.getOverlayById(editingId)?.showApprovedPosition) hidden.add(editingId);
  const ids = new Set(ui.overlayEditors.keys());
  if (ui.mapMode === "contributions") {
    for (const id of store.draftIds) ids.add(id);
    for (const id of useImageStore().proposedPlacementIds) ids.add(id);
  }
  for (const id of ids) {
    const overlay = store.getOverlayById(id);
    if (overlay && usesDraftFootprint(overlay)) hidden.add(id);
  }
  return [...hidden];
}

function getHiddenOverlayIds(): string[] {
  return hiddenOverlayIdsCache;
}

// Footprint borders use the same project filters as their raster images. The image filter is
// implicit because every footprint is itself a map image.
function applyFootprintLayerFilters(mlMap: MaplibreMap): void {
  const hiddenIds = getHiddenOverlayIds();
  const hiddenFilter = hiddenIds.length > 0 ? buildHiddenIdExclusionFilter(hiddenIds) : null;
  const filter = combineFilters(
    hiddenFilter,
    getTagFilterExpression(),
    getStatusFilterExpression(),
    getFootprintNameFilterExpression(),
    getLastModifiedDateFilterExpression(),
    getSizeFilterExpressionForShapes(),
  );

  for (const layerId of ["overlay-footprints-outline", "overlay-footprints-fill"]) {
    if (mlMap.getLayer(layerId)) {
      setLayerFilter(mlMap, layerId, filter);
    }
  }
}

function watchHiddenOverlays(): () => void {
  // Watch a canonical string key (not the array) so the callback only fires when the hidden-id
  // SET actually changes, instead of on every reactive read that rebuilds an identical array.
  return watch(
    () => computeHiddenOverlayIds().toSorted().join("|"),
    (key) => {
      hiddenOverlayIdsCache = key.length > 0 ? key.split("|") : [];
      const mlMap = getMapOrNull();
      if (mlMap) applyFootprintLayerFilters(mlMap);
    },
    { immediate: true },
  );
}

const VECTOR_SOURCE = "project-sources";

// Per "source|sourceLayer|stateKey", the set of feature ids that currently carry that state.
// Lets each update be a minimal diff (setFeatureState for newly-active ids, removeFeatureState for
// the ones that dropped out) instead of re-asserting every id. setFeatureState repaints the already
// parsed tiles in place, so hover no longer reloads the visible tiles the way setFilter did.
// Cleared in addProjectDataToMlMap, since a style switch recreates the sources from scratch.
const appliedFeatureStates = new Map<string, Set<string>>();

function featureStateTarget(
  source: string,
  sourceLayer: string | undefined,
  id: string,
): { source: string; sourceLayer?: string; id: string } {
  return sourceLayer ? { source, sourceLayer, id } : { source, id };
}

function diffFeatureState(
  mlMap: MaplibreMap,
  source: string,
  sourceLayer: string | undefined,
  stateKey: "hover" | "selected" | "hideFill",
  nextIds: Set<string>,
): void {
  const trackingKey = `${source}|${sourceLayer ?? ""}|${stateKey}`;
  const prev = appliedFeatureStates.get(trackingKey) ?? new Set<string>();
  for (const id of nextIds) {
    if (!prev.has(id)) {
      mlMap.setFeatureState(featureStateTarget(source, sourceLayer, id), { [stateKey]: true });
    }
  }
  for (const id of prev) {
    if (!nextIds.has(id)) {
      mlMap.removeFeatureState(featureStateTarget(source, sourceLayer, id), stateKey);
    }
  }
  appliedFeatureStates.set(trackingKey, nextIds);
}

// Collect ids into a set, dropping empties.
function idSet(...ids: (string | null | undefined)[]): Set<string> {
  const set = new Set<string>();
  for (const id of ids) {
    if (id) set.add(id);
  }
  return set;
}

// Cursor-driven highlight, replaced wholesale on each mousemove. Hovering a footprint also lights
// its parent project's shape (project_id), matching the previous setFilter behaviour.
function setCursorHoverState(
  mlMap: MaplibreMap,
  vectorFeature: MapGeoJSONFeature | null,
  pointId: string | number | null,
): void {
  let shapeId: string | null = null;
  let overlayId: string | null = null;
  if (vectorFeature) {
    if (getFeatureSourceLayer(vectorFeature) === "overlay-footprints") {
      shapeId = getFeatureProperty(vectorFeature, "project_id");
      overlayId = getFeatureProperty(vectorFeature, "id");
    } else {
      shapeId = getFeatureProperty(vectorFeature, "id");
    }
  }

  const footprintIds = idSet(overlayId);
  for (const hidden of getHiddenOverlayIds()) footprintIds.delete(hidden);

  const pointIds = idSet(pointId !== null ? String(pointId) : null);

  diffFeatureState(mlMap, VECTOR_SOURCE, "project-shapes", "hover", idSet(shapeId));
  diffFeatureState(mlMap, VECTOR_SOURCE, "overlay-footprints", "hover", footprintIds);
  diffFeatureState(mlMap, VECTOR_SOURCE, "project-points", "hover", pointIds);
  diffFeatureState(mlMap, PENDING_FOOTPRINTS_SOURCE, undefined, "hover", idSet(overlayId));
}

// Pinned/external highlight (selected overlay, open project detail, sidebar card, detail pin).
// Tracked under its own "selected" key so it survives mousemove/mouseout independent of the cursor.
function setSelectedHoverState(mlMap: MaplibreMap): void {
  const focusStore = useFocusStore();
  // The OSM editor draws its own outline. Keep the focus selection for project navigation.
  const selectedProjectIds = idSet(
    useUiStore().osmEditorOpen ? null : focusStore.highlightedProjectId,
  );

  const overlayIds = idSet(focusStore.highlightedOverlayId);
  for (const hidden of getHiddenOverlayIds()) overlayIds.delete(hidden);

  diffFeatureState(mlMap, VECTOR_SOURCE, "project-shapes", "selected", selectedProjectIds);
  diffFeatureState(mlMap, VECTOR_SOURCE, "overlay-footprints", "selected", overlayIds);
  diffFeatureState(mlMap, VECTOR_SOURCE, "project-points", "selected", selectedProjectIds);
  diffFeatureState(mlMap, PENDING_FOOTPRINTS_SOURCE, undefined, "selected", overlayIds);
}

function getVectorFeatureFromFeatures(
  features: readonly MapGeoJSONFeature[],
): MapGeoJSONFeature | null {
  const vectorFeature = features.find((feature) => {
    const sourceLayer = getFeatureSourceLayer(feature);
    return sourceLayer === "overlay-footprints" || sourceLayer === "project-shapes";
  });

  return vectorFeature ?? null;
}

function handleVectorFeatureClick(feature: MapGeoJSONFeature): void {
  const isFootprint = getFeatureSourceLayer(feature) === "overlay-footprints";
  const projectId = isFootprint
    ? getFeatureProperty(feature, "project_id")
    : getFeatureProperty(feature, "id");

  if (projectId === null) {
    return;
  }
  // A clicked feature is on-screen by definition: desktop docks the detail in a side column beside
  // the map, mobile shows it in a persistent bottom sheet the tap came through. Neither covers the
  // tapped feature, so the camera stays put on both, which lets features be clicked in rapid
  // succession to read each one. Only cluster expansion (handlePointFeatureClick) moves the camera.

  if (isFootprint) {
    const overlayId = getFeatureProperty(feature, "id");
    if (overlayId !== null) {
      openOverlayDetail(overlayId);
    }
  } else {
    useFocusStore().selectProject(projectId);
  }
}

function handlePointFeatureClick(pointFeature: MapGeoJSONFeature): void {
  const projectId = String(pointFeature.properties.id ?? pointFeature.id ?? "");
  if (projectId.length === 0) return;

  const props: TileProperties = pointFeature.properties;
  const geometry = pointFeature.geometry;
  const [lng, lat] = geometry.type === "Point" ? geometry.coordinates : [];

  // Zoom in on a cluster to spread the projects in its cell apart.
  const cellCount = Number(props.cell_count ?? 1);
  if (lng !== undefined && lat !== undefined && cellCount > 1) {
    mobileAwareFlyTo([lat, lng], getMap().getZoom() + CLUSTER_EXPAND_ZOOM_STEP);
    return;
  }

  // A dot opens the project details with the camera in place.
  useFocusStore().selectProject(projectId);
}

function watchSelectedHoverState(): () => void {
  const focusStore = useFocusStore();
  const uiStore = useUiStore();
  return watch(
    [
      () => focusStore.highlightedProjectId,
      () => focusStore.highlightedOverlayId,
      () => focusStore.selection,
      () => uiStore.osmEditorOpen,
    ],
    syncTileLayerState,
  );
}

// The vector filters read the map mode (see getOverlayCoveredPointFilter), so a mode change has to
// re-apply them.
export function syncModeVectorFilters(): void {
  const mlMap = getMapOrNull();
  if (mlMap) applyTagFiltersToVectorLayers(mlMap);
}

export function watchTileLayerState(): void {
  watchHiddenOverlays();
  watchSelectedHoverState();
}

export function syncTileLayerState(): void {
  const mlMap = getMapOrNull();
  if (!mlMap?.getLayer("project-shapes-fill")) return;
  setSelectedHoverState(mlMap);
  const { selection } = useFocusStore();
  const ids = idSet(selection?.kind === "overlay" ? selection.projectId : null);
  diffFeatureState(mlMap, VECTOR_SOURCE, "project-shapes", "hideFill", ids);
}

// A dot or cluster takes precedence over the shape behind it for hover and click.
function queryInteractionFeatures(event: MapMouseEvent, mlMap: MaplibreMap) {
  const features = queryFeaturesAtPoint(event.point, mlMap);

  const pointFeature = features.find((f) => f.layer.id === "project-points");

  return { features, pointFeature };
}

export function queryProjectTile(event: MapMouseEvent, mlMap: MaplibreMap) {
  const { features, pointFeature } = queryInteractionFeatures(event, mlMap);
  if (pointFeature && Number(getFeatureProperty(pointFeature, "cell_count") ?? 1) > 1) return null;
  const shape = pointFeature ? null : getVectorFeatureFromFeatures(features);
  if (shape && getFeatureSourceLayer(shape) !== "project-shapes") return null;
  const feature = pointFeature ?? shape;
  const id = feature && getFeatureProperty(feature, "id");
  return id ? { id, shape } : null;
}

export function setHoveredProjectTile(
  mlMap: MaplibreMap,
  project: ReturnType<typeof queryProjectTile>,
): void {
  setCursorHoverState(mlMap, project?.shape ?? null, project && !project.shape ? project.id : null);
}

function registerMapInteractionListeners(mlMap: MaplibreMap): void {
  const uiStore = useUiStore();

  // queryRenderedFeatures is synchronous and walks MapLibre's internal feature tree.
  // mousemove fires at up to 500+/sec, which would saturate the main thread.
  // Throttling to ~30fps caps the cost to ~8ms/s instead of ~460ms/s.
  // Position updates are exempt from throttling so the card follows the cursor smoothly.
  function processHover(event: MapMouseEvent, clientX: number, clientY: number): void {
    if (editorOwnsMap()) return;
    // A DOM thumbnail owns hover above the canvas. Check the current pointer target as well
    // as stopping its mousemove events, so a queued canvas hover cannot cover its preview.
    if (document.elementFromPoint(clientX, clientY)?.closest(".render-image-marker")) {
      clearHoverPreview();
      return;
    }
    const { features, pointFeature } = queryInteractionFeatures(event, mlMap);

    mlMap.getContainer().classList.toggle("cursor-pointer", features.length > 0);
    const vectorFeature = pointFeature ? null : getVectorFeatureFromFeatures(features);
    const pointId = pointFeature
      ? (getFeatureProperty(pointFeature, "id") ?? pointFeature.id ?? null)
      : null;
    setCursorHoverState(mlMap, vectorFeature, pointId);
    // Re-assert the pinned/external highlight every frame so a project selected without a cursor
    // move (sidebar hover, detail open) stays lit; the diff makes an unchanged set a no-op.
    setSelectedHoverState(mlMap);

    // Hover preview card, only on pointer devices (no touch)
    updateHoverPreview(vectorFeature, pointFeature, clientX, clientY);
  }
  const throttledHover = throttle(processHover, 32);

  mlMap.on("mousemove", (event: MapMouseEvent) => {
    if (editorOwnsMap()) return;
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

  function clearProjectHover(): void {
    throttledHover.cancel();
    mlMap.getContainer().classList.remove("cursor-pointer");
    clearHoverPreview();

    // Clear only the cursor-driven hover. The pinned/external highlight lives in its own
    // "selected" feature-state and persists; its popup-close watcher handles cleanup.
    setCursorHoverState(mlMap, null, null);
  }

  mlMap.on("mouseout", clearProjectHover);
  function pauseProjectHover(open: boolean): void {
    if (open) clearProjectHover();
  }
  function editorOwnsMap(): boolean {
    return uiStore.osmEditorOpen;
  }
  const stopEditorWatch = watch(editorOwnsMap, pauseProjectHover);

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
    if (editorOwnsMap()) return;
    throttledHover.cancel();
    clearHoverPreview();

    const contributions = uiStore.mapMode === "contributions";
    if (
      (contributions || uiStore.overlayEditors.size > 0) &&
      selectRenderedOverlayAtPoint(event.lngLat, contributions ? "contributions" : "open-editors")
    )
      return;
    const { features, pointFeature } = queryInteractionFeatures(event, mlMap);
    if (pointFeature) {
      handlePointFeatureClick(pointFeature);
      return;
    }

    const vectorFeature = getVectorFeatureFromFeatures(features);
    if (vectorFeature) {
      handleVectorFeatureClick(vectorFeature);
      return;
    }

    if (
      uiStore.mapMode === "moderation" &&
      selectRenderedOverlayAtPoint(event.lngLat, "moderation")
    )
      return;
    useFocusStore().setSelectionTarget(null);
  });

  function onRemove(): void {
    stopEditorWatch();
    throttledHover.cancel();
    if (interactionListenersMap === mlMap) interactionListenersMap = null;
    for (const gesture of ["drag", "rotate", "pitch"]) endHoverPreviewGesture(gesture);
    clearHoverPreview();
  }

  void mlMap.once("remove", onRemove);
}

// MapLibre listeners survive setStyle(), while a MapView remount needs a fresh registration.
let interactionListenersMap: MaplibreMap | null = null;

/** Hover/click handlers for the vector tile layers. */
export function initializeHybridInteractionHandlers(): void {
  const mlMap = getMap();
  if (interactionListenersMap === mlMap) return;
  interactionListenersMap = mlMap;
  registerMapInteractionListeners(mlMap);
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

/**
 * Determine which hover preview to show based on the features under the cursor.
 * Extracted to keep the mousemove handler below the complexity limit.
 */
function updateHoverPreview(
  vectorFeature: MapGeoJSONFeature | null,
  pointFeature: MapGeoJSONFeature | undefined,
  clientX: number,
  clientY: number,
): void {
  if (pointFeature) {
    const cellCount = Number(pointFeature.properties.cell_count ?? 1);
    const projectId = String(pointFeature.properties.id ?? pointFeature.id ?? "");
    if (cellCount > 1) {
      showClusterHover(pointFeature, cellCount, clientX, clientY);
    } else if (projectId.length > 0) {
      triggerProjectHover(projectId, getHoverDataFromFeature(pointFeature), clientX, clientY);
    } else {
      clearHoverPreview();
    }
    return;
  }

  if (vectorFeature) {
    const projectId =
      getFeatureSourceLayer(vectorFeature) === "overlay-footprints"
        ? getFeatureProperty(vectorFeature, "project_id")
        : getFeatureProperty(vectorFeature, "id");
    if (projectId !== null) {
      triggerProjectHover(projectId, getHoverDataFromFeature(vectorFeature), clientX, clientY);
      return;
    }
  }

  clearHoverPreview();
}

// Tile properties are scalars, so a missing key and a blank value both mean "no value here".
function getFeatureProperty(feature: MapGeoJSONFeature, key: string): string | null {
  const value: unknown = feature.properties[key];
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

// The source layer sits on the feature for MVT features and in the properties for the GeoJSON
// pending sources.
function getFeatureSourceLayer(feature: MapGeoJSONFeature): string {
  return feature.sourceLayer ?? String(feature.properties.sourceLayer ?? "");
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
    promoteId: { "overlay-footprints": "id", "project-shapes": "id", "project-points": "id" },
  });

  for (const spec of PROJECT_SHAPE_LAYER_SPECS) {
    mlMap.addLayer({
      ...spec,
      source: "project-sources",
      "source-layer": "project-shapes",
      minzoom: PROJECT_SHAPES_MIN_ZOOM,
    });
  }

  const hiddenIds = computeHiddenOverlayIds();
  hiddenOverlayIdsCache = hiddenIds;
  const hiddenFilter = hiddenIds.length > 0 ? buildHiddenIdExclusionFilter(hiddenIds) : undefined;

  // Transparent fill so queryRenderedFeatures hits the interior of each footprint polygon,
  // not just its outline pixels. Without this, hover only fires on the dashed border.
  const footprintsFillLayer: FillLayerSpecification = {
    id: "overlay-footprints-fill",
    type: "fill",
    source: "project-sources",
    "source-layer": "overlay-footprints",
    minzoom: overlayMinZoom(),
    paint: {
      "fill-color": getProjectLineColorExpression(),
      "fill-opacity": 0.001,
    },
  };
  if (hiddenFilter !== undefined) footprintsFillLayer.filter = hiddenFilter;
  mlMap.addLayer(footprintsFillLayer, FOOTPRINT_BAND_BEFORE_ID);

  // Permanent border for overlays. Without a shape outline these images can blend into the basemap,
  // so trace their footprint edge. Sits below the back rasters, so a neighbouring overlay image
  // covers any border that intrudes into it (the outer half of the double-width stroke still shows
  // against the basemap). On hover/selection the opacity rises to full via feature-state, which is
  // what previously took a separate stacked hover layer.
  const footprintsOutlineLayer: LineLayerSpecification = {
    id: "overlay-footprints-outline",
    type: "line",
    source: "project-sources",
    "source-layer": "overlay-footprints",
    minzoom: overlayMinZoom(),
    layout: { "line-cap": "round" },
    paint: {
      "line-color": getProjectLineColorExpression(),
      "line-width": FOOTPRINT_LINE_WIDTH,
      "line-opacity": withHoverState(0.6, 1),
    },
  };
  if (hiddenFilter !== undefined) footprintsOutlineLayer.filter = hiddenFilter;
  mlMap.addLayer(footprintsOutlineLayer, FOOTPRINT_BAND_BEFORE_ID);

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

  mlMap.addSource(PENDING_FOOTPRINTS_SOURCE, {
    type: "geojson",
    data: {
      type: "FeatureCollection",
      features: [],
    },
    promoteId: "id",
  });

  mlMap.addLayer(
    {
      id: "pending-overlay-footprints-fill",
      type: "fill",
      source: PENDING_FOOTPRINTS_SOURCE,
      minzoom: PROJECT_SHAPES_MIN_ZOOM,
      paint: {
        "fill-color": getProjectLineColorExpression(),
        "fill-opacity": 0.001,
      },
    },
    FOOTPRINT_BAND_BEFORE_ID,
  );

  mlMap.addLayer(
    {
      id: "pending-overlay-footprints-outline",
      type: "line",
      source: PENDING_FOOTPRINTS_SOURCE,
      minzoom: PROJECT_SHAPES_MIN_ZOOM,
      layout: { "line-cap": "round" },
      paint: {
        "line-color": getProjectLineColorExpression(),
        "line-dasharray": [3, 2],
        "line-width": FOOTPRINT_LINE_WIDTH,
        "line-opacity": withHoverState(0.6, 1),
      },
    },
    FOOTPRINT_BAND_BEFORE_ID,
  );

  applyTagFiltersToVectorLayers(mlMap);
}
