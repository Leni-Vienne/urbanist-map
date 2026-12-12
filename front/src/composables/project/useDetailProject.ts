import { computed } from "vue";

import { useUiStore } from "@/stores/uiStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { useProjectStore } from "@/stores/projectStore";

export function useDetailProject() {
  const projectStore = useProjectStore();
  const ui = useUiStore();

  const detail = computed(() => {
    const id = ui.selectedProjectId;
    return id ? projectStore.details.get(id) : undefined;
  });
  const project = computed(() => detail.value?.project);
  const published = usePublishedStore();
  const loadStatus = computed(() => {
    if (!ui.selectedProjectId) return "unavailable";
    const status = detail.value?.status ?? "loading";
    if (status !== "ready" || published.ready) return status;
    return published.failed ? "error" : "loading";
  });

  async function retry(): Promise<void> {
    const id = ui.selectedProjectId;
    if (id) await Promise.all([projectStore.loadProjectDetail(id), published.ensureLoaded()]);
  }

  return { project, loadStatus, retry };
}
