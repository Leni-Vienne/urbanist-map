import { computed } from "vue";

import { useFocusStore } from "@/stores/focusStore";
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
  const loadStatus = computed(() =>
    focusStore.selectedProjectId ? (detail.value?.status ?? "loading") : "unavailable",
  );
  const gallery = computed(() => detail.value?.gallery);

  async function retry(): Promise<void> {
    const id = focusStore.selectedProjectId;
    if (id) await projectStore.loadProjectDetail(id);
  }

  return { project, gallery, loadStatus, retry };
}
