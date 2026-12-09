import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, ref } from "vue";

// What is currently emphasized on the map and in the docked detail panel. A project target is a
// project selection; an overlay target is a selected overlay (its parent project rides
// along for the sister highlight, and is null for a project-less overlay).
export type FocusTarget =
  | { kind: "project"; projectId: string; media?: "render" }
  | { kind: "overlay"; overlayId: string; projectId: string | null };

function overlayIdOf(target: FocusTarget | null): string | null {
  return target?.kind === "overlay" ? target.overlayId : null;
}

// Single source of truth for hover/selection across the map render layers and the detail panel.
// `hover` is transient (mousemove, sidebar row, DOM marker, shape enter/leave); `selection` is
// pinned by a click. Writing `selection` replaces whatever was there, so overlay/project detail
// mutual exclusivity is free.
export const useFocusStore = defineStore("focus", () => {
  const hover = ref<FocusTarget | null>(null);
  const selection = ref<FocusTarget | null>(null);
  let navigationToken = 0;

  // Any later navigation or selection retires an asynchronous navigation's effects.
  function cancelNavigation(): void {
    navigationToken += 1;
  }

  function beginNavigation(): () => boolean {
    cancelNavigation();
    const token = navigationToken;
    return () => token === navigationToken;
  }

  // Emphasized project: the pinned selection first, then the transient hover. Drives the vector
  // tile "selected" feature-state and the GeoJSON shape outline.
  const highlightedProjectId = computed<string | null>(
    () => selection.value?.projectId ?? hover.value?.projectId ?? null,
  );
  // Emphasized overlay footprint (vector feature-state), pinned selection first then hover.
  const highlightedOverlayId = computed<string | null>(
    () => overlayIdOf(selection.value) ?? overlayIdOf(hover.value),
  );
  const selectedOverlayId = computed<string | null>(() => overlayIdOf(selection.value));
  const selectedProjectId = computed<string | null>(() => selection.value?.projectId ?? null);

  function setHoverTarget(target: FocusTarget | null): void {
    hover.value = target;
  }

  function setSelectionTarget(target: FocusTarget | null): void {
    cancelNavigation();
    selection.value = target;
  }

  function selectProject(projectId: string, media?: "render"): void {
    setSelectionTarget({ kind: "project", projectId, ...(media && { media }) });
    setHoverTarget(null);
  }

  function clearAllState(): void {
    hover.value = null;
    setSelectionTarget(null);
  }

  return {
    selection,
    highlightedProjectId,
    highlightedOverlayId,
    selectedOverlayId,
    selectedProjectId,
    setHoverTarget,
    setSelectionTarget,
    selectProject,
    beginNavigation,
    cancelNavigation,
    clearAllState,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useFocusStore, import.meta.hot));
}
