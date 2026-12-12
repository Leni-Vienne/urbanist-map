import { computed, watch } from "vue";
import type { GeoJSONSource, LngLatBounds, Map as MaplibreMap } from "maplibre-gl";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import { getMapOrNull } from "@/services/core/map";
import type { MapImage, Project, ProjectPreview } from "@/types/index";
import { createOverlayMarker, updateMarkerPosition } from "@/services/overlay/markers";
import { usePublishedStore } from "@/stores/publishedStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useModerationStore } from "@/stores/moderationStore";
import { useProjectStore } from "@/stores/projectStore";
import { activeFilterCount, matchesProjectFilters } from "@/services/core/filters";
import { FOOTPRINTS_SOURCE } from "./tiles/queryLayers";
import { polygonFromCorners } from "@shared/geometry";
import { displayedMapImage, resolveOverlayCorners } from "@/services/overlay/data";
import type { Quad } from "@/services/overlay/transform";
import * as registry from "@/services/overlay/mapLayers";
import { cornersIntersectBounds } from "@/utils/cornersBounds";
import { overlayMinZoom } from "@/constants/mapConstants";

interface OverlayPlacement {
  overlay: MapImage;
  imageUrl: string;
  corners: Quad;
  pinned: boolean;
  footprint?: GeoJSON.Feature;
  showMarker: boolean;
}

function projectForImage(overlay: MapImage) {
  const { projectId } = overlay;
  if ("project" in overlay) return overlay.project;
  if (useUiStore().mapMode === "moderation") return useModerationStore().projectsById[projectId];
  return useContributionStore().projects[projectId] ?? useProjectStore().getProjectById(projectId);
}

function matchesFilters(project: ProjectPreview | Project | null | undefined) {
  if (!project) return activeFilterCount.value === 0;
  if ("lastModifiedMs" in project) return matchesProjectFilters(project);
  return matchesProjectFilters({
    ...project,
    lastModifiedMs: (project.externalLastModified ?? project.updatedAt).getTime(),
  });
}

function buildFootprint(
  image: MapImage,
  corners: Quad,
  project: ProjectPreview | Project,
): GeoJSON.Feature | undefined {
  const ui = useUiStore();
  if (ui.editingOverlayId === image.id && !useOverlayStore().showsApproved(image.id))
    return undefined;
  // A suggested moderation raster is compared against the published border.
  const compare = ui.mapMode === "moderation" && image.status === "approved";
  const border = compare ? image.corners : corners;
  if (!border) return undefined;
  return {
    type: "Feature",
    geometry: polygonFromCorners(border),
    properties: {
      id: image.id,
      project_id: image.projectId,
      sourceLayer: FOOTPRINTS_SOURCE,
      pending: image.status !== "approved" || border !== image.corners,
      name: project.name,
      construction: project.externalProperties?.construction,
      timeline_status: project.timelineStatus,
      tags: JSON.stringify(project.tags ?? []),
      first_tag: project.tags?.[0] ?? null,
    },
  };
}

export function getMapOverlayPlacements(): Map<string, OverlayPlacement> {
  const overlays = useOverlayStore();
  const ui = useUiStore();
  const placements = new Map<string, OverlayPlacement>();
  const ids = new Set<string>();
  for (const image of usePublishedStore().byId.values())
    if (image.kind === "map") ids.add(image.id);
  if (ui.mapMode === "contributions") {
    for (const image of useContributionStore().entries) {
      if (image.kind === "map" && image.status === "pending") ids.add(image.id);
    }
    for (const id of overlays.draftIds) ids.add(id);
  }
  if (ui.mapMode === "moderation") for (const id of useModerationStore().mapOverlayIds) ids.add(id);
  for (const id of ui.overlayEditors) if (ui.hasOpenOverlayEditor(id)) ids.add(id);

  for (const id of ids) {
    const overlay = displayedMapImage(id);
    if (!overlay) continue;
    const project = projectForImage(overlay);
    const open = ui.hasOpenOverlayEditor(id);
    if (!open && !matchesFilters(project)) continue;
    const corners = resolveOverlayCorners(overlay);
    if (!corners) continue;
    placements.set(id, {
      overlay,
      corners,
      pinned: open,
      imageUrl: overlays.imageUrl(overlay),
      showMarker: ui.mapMode !== "view" || open,
      footprint: project ? buildFootprint(overlay, corners, project) : undefined,
    });
  }
  return placements;
}

/** Own the scheduled reconciliation and teardown work for one mounted map. */
export function createViewportRenderLoop(target: MaplibreMap) {
  let renderLoopRafId: number | null = null;
  let stopped = false;

  const placements = computed(getMapOverlayPlacements);
  function renderFootprints() {
    const source = target.getSource<GeoJSONSource>(FOOTPRINTS_SOURCE);
    if (!source) return;
    const features: GeoJSON.Feature[] = [];
    for (const { footprint } of placements.value.values()) if (footprint) features.push(footprint);
    void source.setData({ type: "FeatureCollection", features });
  }
  const stopFootprints = watch(placements, renderFootprints);
  const unwatch = watch([placements, registry.preview], run);

  // Coalesce camera, style and state changes into one pass over the latest state per frame.
  function run(): void {
    if (stopped || renderLoopRafId !== null) return;
    renderLoopRafId = requestAnimationFrame(() => {
      renderLoopRafId = null;
      if (getMapOrNull() !== target || !target.getSource("project-sources")) return;
      reconcileOverlayExistence(target.getBounds());
    });
  }

  function stop(): void {
    unwatch();
    stopFootprints();
    stopped = true;
    if (renderLoopRafId !== null) {
      cancelAnimationFrame(renderLoopRafId);
      renderLoopRafId = null;
    }
  }

  function reconcileOverlayExistence(bounds: LngLatBounds): void {
    const visible = new Set<string>();
    let newlyRenderedSelection: string | null = null;
    const selected = useFocusStore().selectedOverlayId;
    if (target.getZoom() >= overlayMinZoom()) {
      for (const [id, placement] of placements.value) {
        const { overlay, corners, pinned, showMarker } = placement;
        if (!pinned && !cornersIntersectBounds(corners, bounds)) continue;
        visible.add(id);
        const placementCorners =
          registry.preview.value?.id === id ? registry.preview.value.corners : corners;
        const previous = registry.getRasterCorners(id);
        const marker = registry.getMarker(id);
        if (showMarker && !marker) createOverlayMarker(overlay);
        else if (!showMarker && marker) registry.removeMarker(id);
        registry.syncRaster(id, placement.imageUrl, placementCorners);
        if (previous !== placementCorners) updateMarkerPosition(id, placementCorners);
        if (!previous && id === selected) newlyRenderedSelection = id;
      }
    }
    for (const id of registry.getEntryIds()) {
      if (!visible.has(id) && registry.preview.value?.id !== id) registry.clearEntry(id);
    }
    if (newlyRenderedSelection) registry.raiseOverlayImage(newlyRenderedSelection);
  }

  return { run, stop, renderFootprints };
}
