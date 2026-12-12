import type { MapImage } from "@/types/index";
import type { MapMode } from "@/stores/uiStore";
import { activeFilterCount, matchesProjectFilters } from "@/services/core/filters";
import { useProjectStore } from "@/stores/projectStore";

export function isOverlayVisible(
  overlay: MapImage,
  mode: MapMode,
  currentUserId?: string,
): boolean {
  if (overlay.status === "approved") return true;
  if (mode === "moderation") return overlay.status === "pending";
  if (mode === "view") return false;
  return (
    overlay.status === "draft" ||
    (overlay.status === "pending" && overlay.authorId === currentUserId)
  );
}

export function matchesMapFilters(overlay: MapImage): boolean {
  const project = useProjectStore().getProjectById(overlay.projectId);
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
