import { computed } from "vue";

import { useFocusStore } from "@/stores/focusStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { useProjectStore } from "@/stores/projectStore";

export function useDetailProject() {
  const projectStore = useProjectStore();
  const focusStore = useFocusStore();

  const project = computed(() => {
    const id = focusStore.selectedProjectId;
    return id ? (projectStore.getProjectById(id) ?? undefined) : undefined;
  });

  const detail = computed(() => {
    const id = focusStore.selectedProjectId;
    return id ? projectStore.details.get(id) : undefined;
  });
  const published = usePublishedStore();
  const loadStatus = computed(() => {
    if (!focusStore.selectedProjectId) return "unavailable";
    const status = detail.value?.status ?? "loading";
    if (status !== "ready" || published.ready) return status;
    return published.failed ? "error" : "loading";
  });

  async function retry(): Promise<void> {
    const id = focusStore.selectedProjectId;
    if (id) await Promise.all([projectStore.loadProjectDetail(id), published.ensureLoaded()]);
  }

  return { project, loadStatus, retry };
}
