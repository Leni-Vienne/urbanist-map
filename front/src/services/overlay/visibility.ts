import type { OverlayData } from "@/types/index";
import type { MapMode } from "@/stores/uiStore";
import { activeFilterCount, matchesProjectFilters } from "@/services/core/filters";
import { useProjectStore } from "@/stores/projectStore";

type OverlayVisibilityInput = {
  status: OverlayData["status"];
  authorId?: OverlayData["authorId"];
  projectId?: OverlayData["projectId"];
};

export function isOverlayVisible(
  overlay: OverlayVisibilityInput,
  mode: MapMode,
  currentUserId?: string,
): boolean {
  if (overlay.status === "approved") return true;
  if (mode === "moderation") return overlay.status === "pending";
  if (mode === "view") return false;
  return (
    overlay.status === null || (overlay.status === "pending" && overlay.authorId === currentUserId)
  );
}

export function matchesMapFilters(overlay: OverlayVisibilityInput): boolean {
  const project = overlay.projectId ? useProjectStore().getProjectById(overlay.projectId) : null;
  if (!project) return activeFilterCount.value === 0;
  const lastModified = project.externalLastModified ?? project.updatedAt;
  return matchesProjectFilters({
    tags: project.tags,
    timelineStatus: project.timelineStatus,
    name: project.name,
    geometrySizeM: project.geometrySizeM,
    lastModifiedMs: lastModified.getTime(),
  });
}
