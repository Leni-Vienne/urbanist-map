import { watchEffect } from "vue";
import { getMapOrNull } from "@/services/core/map";
import type { GeoJSONSource } from "maplibre-gl";
import type { Project, OverlayObject } from "@/types/index";
import { resolveOverlayCorners } from "@/services/overlay/data";
import { isValidQuad } from "@/services/overlay/transform";
import { useProjectStore } from "@/stores/projectStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { matchesMapFilters } from "@/services/overlay/visibility";
import { readMapContextIds, usesDraftFootprint } from "@/services/overlay/mapContext";
import { polygonFromCorners } from "@shared/geometry";

function createOverlayFootprint(project: Project, overlay: OverlayObject): GeoJSON.Feature | null {
  const corners = resolveOverlayCorners(overlay);
  if (!isValidQuad(corners)) return null;
  const construction = project.externalProperties?.construction;
  return {
    type: "Feature",
    geometry: polygonFromCorners(corners),
    properties: {
      id: overlay.id,
      project_id: project.id,
      sourceLayer: "overlay-footprints",
      status: overlay.status,
      name: project.name,
      construction: typeof construction === "string" ? construction : null,
      timeline_status: project.timelineStatus,
      tags: JSON.stringify(project.tags),
      first_tag: project.tags[0] ?? null,
    },
  };
}

function addDraftFootprintIds(ids: Set<string>) {
  const store = useOverlayStore();
  for (const id of store.draftIds) {
    const image = store.getOverlayById(id);
    if (image && (image.status === null || usesDraftFootprint(image))) ids.add(id);
  }
}

function collectPendingFootprints(): GeoJSON.Feature[] {
  const features: GeoJSON.Feature[] = [];
  const ui = useUiStore();
  const { mapMode, editingOverlayId } = ui;
  const projectStore = useProjectStore();
  const overlayStore = useOverlayStore();
  const { background, editors } = readMapContextIds();
  const ids = new Set(background);
  if (mapMode === "contributions") addDraftFootprintIds(ids);
  if (!ui.osmEditorOpen) for (const id of editors) ids.add(id);
  for (const id of ids) {
    const overlay = overlayStore.getOverlayById(id);
    if (!overlay?.projectId || (editingOverlayId === id && !overlay.showApprovedPosition)) continue;
    const project = projectStore.getProjectById(overlay.projectId);
    if (!project || (!ui.hasOpenOverlayEditor(id) && !matchesMapFilters(overlay))) continue;
    if (overlay.status === "approved" && !usesDraftFootprint(overlay)) continue;
    const footprint = createOverlayFootprint(project, overlay);
    if (footprint) features.push(footprint);
  }
  return features;
}

export const PENDING_FOOTPRINTS_SOURCE = "pending-overlay-footprints-source";

export function renderPendingFootprints(): void {
  const map = getMapOrNull();
  const features = collectPendingFootprints();
  void map?.getSource<GeoJSONSource>(PENDING_FOOTPRINTS_SOURCE)?.setData({
    type: "FeatureCollection",
    features,
  });
}

export function watchPendingFootprints(): () => void {
  return watchEffect(renderPendingFootprints);
}
