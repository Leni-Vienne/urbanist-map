import { computed } from "vue";

import { useUiStore } from "@/stores/uiStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { useProjectStore } from "@/stores/projectStore";
import type { Project } from "@/types";

export function useDetailProject() {
  const projectStore = useProjectStore();
  const ui = useUiStore();

  const detail = computed(() => {
    const id = ui.selectedProjectId;
    return id ? projectStore.details.get(id) : undefined;
  });
  const published = usePublishedStore();
  const loadStatus = computed(() => {
    if (!ui.selectedProjectId) return "unavailable";
    const status = detail.value?.status ?? "loading";
    if (status !== "ready" || published.ready) return status;
    return published.failed ? "error" : "loading";
  });
  const displayedProject = computed<Project | undefined>((previous) => {
    if (loadStatus.value === "loading") return previous;
    return loadStatus.value === "ready" ? detail.value?.project : undefined;
  });
  const switching = computed(
    () => loadStatus.value === "loading" && Boolean(displayedProject.value),
  );

  async function retry(): Promise<void> {
    const id = ui.selectedProjectId;
    if (id) await Promise.all([projectStore.loadProjectDetail(id), published.ensureLoaded()]);
  }

  return { displayedProject, switching, loadStatus, retry };
}
