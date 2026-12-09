import { db } from "../database";
import { refreshProjectIndexable } from "../db/indexable";
import { captureProjectMapState, type ProjectMapState } from "../db/projectMapState";
import { invalidateLatestContributionsCache } from "../routes/feed";
import { invalidateTileBounds } from "../routes/tiles";

// Refresh SEO and invalidate caches independently so a post-commit failure cannot invite a retry.
export async function reconcileProjectChanges(before: ProjectMapState): Promise<void> {
  for (const projectId of before.projectIds) {
    try {
      await refreshProjectIndexable(projectId);
    } catch (error) {
      console.error(`Failed to refresh project indexability for ${projectId}:`, error);
    }
  }

  try {
    const after = await captureProjectMapState(db, before.projectIds);
    invalidateTileBounds([...before.bounds, ...after.bounds]);
  } catch (error) {
    console.error("Failed to capture changed project bounds; clearing tile cache:", error);
    invalidateTileBounds(null);
  }

  invalidateLatestContributionsCache();
}
