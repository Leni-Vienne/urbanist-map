import { watch } from "vue";

import { useUiStore } from "@/stores/uiStore";
import { useProjectStore } from "@/stores/projectStore";
import { useFocusStore } from "@/stores/focusStore";

// "/" and "/project/:slug" are the only paths that render the map, so they are the only ones whose
// path describes the open project. On any other route (legal, contact, admin) a selection change
// must not touch the address bar: rewriting the path there would silently replace the destination
// the user navigated to.
function isProjectPathRoute(): boolean {
  const path = globalThis.location.pathname;
  return path === "/" || path.startsWith("/project/");
}

// Rewrite only the path (via history.replaceState), leaving the map-state hash (managed in
// services/core/map.ts) and any query string intact. Bypassing vue-router is intentional: both "/"
// and "/project/:slug" render Home, and the deep-link handler reads the slug only once on mount, so
// swapping the path never remounts Home nor re-triggers that handler (mirroring map.ts's hash writes).
function writeProjectPath(slug: string | null): void {
  if (!isProjectPathRoute()) return;
  const url = new URL(globalThis.location.href);
  const nextPath = slug ? `/project/${encodeURIComponent(slug)}` : "/";
  if (url.pathname === nextPath) return;
  history.replaceState(history.state, "", nextPath + url.search + url.hash);
}

function selectedProjectSlug(): string | null {
  const projectStore = useProjectStore();
  const projectId = useFocusStore().selectedProjectId;
  if (!projectId) return null;

  return projectStore.getProjectById(projectId)?.slug ?? null;
}

function watchSelectedProjectHydration(): void {
  const focus = useFocusStore();

  watch(
    () => focus.selectedProjectId,
    (projectId) => {
      if (!projectId) return;
      void useProjectStore().loadProjectDetail(projectId);
    },
    { immediate: true },
  );
}

function watchProjectUrlSync(): void {
  const focus = useFocusStore();

  // Wait for selection on a deep-link load so the initial slug survives hydration.
  watch([() => focus.selectedProjectId, selectedProjectSlug], ([, slug]) => {
    writeProjectPath(slug);
  });
}

// Entering or leaving moderation drops the previous selection.
function watchModerationSelectionIsolation(): void {
  const uiStore = useUiStore();

  // Clear the old context before a mode-switching action can establish its new selection.
  watch(
    () => uiStore.mapMode === "moderation",
    () => useFocusStore().setSelectionTarget(null),
    { flush: "sync" },
  );
}

/**
 * Install the app-lifetime focus projections that do not require a MapLibre instance. They live
 * until the page is torn down and are never stopped.
 */
export function startDetailWatcher(): void {
  watchSelectedProjectHydration();
  watchProjectUrlSync();
  watchModerationSelectionIsolation();
}
