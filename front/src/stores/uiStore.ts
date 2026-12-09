import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, ref, shallowReactive, shallowRef, watch } from "vue";
import type { PanelTab } from "@/types/index";
import { useAuthStore } from "@/stores/authStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useFocusStore } from "@/stores/focusStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { isMobile } from "@/services/core/viewport";

export const DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT = 40;

export type OsmEditorTarget = Readonly<{
  type: "osm";
  wayId: number | null;
  locateOnOpen: boolean;
}>;
export type ImageUploadTarget = Readonly<
  { type: "upload"; projectId: string } & (
    | { step: "choose" | "render" }
    | { step: "overlay"; replacesOverlayId: string }
  )
>;
type OsmEditorGuard = { mayClose: () => boolean; hasUnsavedWork: () => boolean };
export type MapMode = "view" | "contributions" | "moderation";

export const useUiStore = defineStore("ui", () => {
  const auth = useAuthStore();
  const focus = useFocusStore();
  const submission = useSubmissionStore();
  const authModalVisible = ref(false);
  const activeTab = ref<PanelTab>("explore");
  const mobileDrawerHeightPercent = ref(DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT);
  const overlayEditors = shallowReactive(new Set<string>());
  const editor = shallowRef<OsmEditorTarget | ImageUploadTarget | null>(null);
  let osmEditorGuard: OsmEditorGuard | undefined;

  const osmEditorOpen = computed(() => editor.value?.type === "osm");
  const contributionTabActive = computed(
    () => activeTab.value === "contribute" && auth.isAuthenticated,
  );
  const mapMode = computed<MapMode>(() => {
    if (contributionTabActive.value && !osmEditorOpen.value) return "contributions";
    return activeTab.value === "moderation" && auth.isModerator ? "moderation" : "view";
  });
  const selectedEditorId = computed(() => {
    const id = focus.selectedOverlayId;
    return id && overlayEditors.has(id) ? id : null;
  });
  const editingOverlayId = computed(() => (editor.value ? null : selectedEditorId.value));
  const inlineOverlayId = computed(() => {
    const id = selectedEditorId.value;
    if (!id || osmEditorOpen.value || activeTab.value !== "contribute" || !focus.selectedProjectId)
      return null;
    return useOverlayStore().getOverlayById(id)?.projectId === focus.selectedProjectId ? id : null;
  });
  const inlineOsmEditor = computed(
    () => editor.value?.type === "osm" && editor.value.wayId !== null && !isMobile.value,
  );
  const dockedEditor = computed(() => {
    if (editor.value?.type === "osm" && !inlineOsmEditor.value) return editor.value;
    if (editingOverlayId.value && !inlineOverlayId.value)
      return { type: "overlay", id: editingOverlayId.value } as const;
    return null;
  });
  const detailVisible = computed(
    () =>
      focus.selection !== null &&
      !osmEditorOpen.value &&
      !dockedEditor.value &&
      mapMode.value !== "moderation",
  );

  watch([editor, editingOverlayId], focus.cancelNavigation, { flush: "sync" });

  const canOpenEditor = computed(
    () => !osmEditorOpen.value && !submission.isSubmitting && !submission.showSubmissionDialog,
  );
  const canEditImages = computed(
    () => canOpenEditor.value && auth.isAuthenticated && mapMode.value !== "moderation",
  );

  function openOverlayEditor(id: string): boolean {
    if (!canEditImages.value) return false;
    overlayEditors.add(id);
    editor.value = null;
    return true;
  }

  function openImageUpload(target: ImageUploadTarget): boolean {
    if (
      !canEditImages.value ||
      (target.step === "overlay" && !overlayEditors.has(target.replacesOverlayId))
    )
      return false;
    editor.value = target;
    return true;
  }

  function closeOverlayEditor(id: string): void {
    if (overlayEditors.delete(id)) useOverlayStore().resetUneditedPositionComparison(id);
  }

  function openOsmEditor(wayId: number | null, locateOnOpen = false): void {
    if (!canOpenEditor.value) return;
    editor.value = { type: "osm", wayId, locateOnOpen };
    activeTab.value = "contribute";
  }

  function registerOsmEditorGuard(guard: OsmEditorGuard): () => void {
    osmEditorGuard = guard;
    return () => {
      if (osmEditorGuard === guard) osmEditorGuard = undefined;
    };
  }

  function closeEditor(target = editor.value): boolean {
    if (target !== editor.value) return false;
    if (target?.type === "osm" && osmEditorGuard?.mayClose() === false) return false;
    editor.value = null;
    return true;
  }

  function closeOsmEditor(): boolean {
    return !osmEditorOpen.value || closeEditor();
  }

  function selectTab(tab: PanelTab): boolean {
    if (!closeOsmEditor()) return false;
    focus.cancelNavigation();
    overlayEditors.forEach(closeOverlayEditor);
    if (tab !== activeTab.value) editor.value = null;
    activeTab.value = tab;
    return true;
  }

  function clearEditors(): void {
    focus.cancelNavigation();
    overlayEditors.forEach(closeOverlayEditor);
    editor.value = null;
  }

  watch(
    () => auth.user?.id,
    (_, previousId) => {
      if (previousId) clearEditors();
    },
    { flush: "sync" },
  );
  watch(
    () => focus.selectedProjectId,
    (projectId) => {
      for (const id of overlayEditors) {
        if (useOverlayStore().getOverlayById(id)?.projectId !== projectId) closeOverlayEditor(id);
      }
    },
    { flush: "sync" },
  );

  function hasOpenOverlayEditor(id: string): boolean {
    return !osmEditorOpen.value && overlayEditors.has(id);
  }

  return {
    activeTab,
    authModalVisible,
    mobileDrawerHeightPercent,
    mapMode,
    contributionTabActive,
    editor: computed(() => editor.value),
    overlayEditors,
    editingOverlayId,
    inlineOverlayId,
    osmEditorOpen,
    inlineOsmEditor,
    dockedEditor,
    detailVisible,
    canEditImages,
    openOverlayEditor,
    closeOverlayEditor,
    openImageUpload,
    closeEditor,
    openOsmEditor,
    closeOsmEditor,
    selectTab,
    hasOpenOverlayEditor,
    registerOsmEditorGuard,
    hasUnsavedOsmWork: () => osmEditorOpen.value && osmEditorGuard?.hasUnsavedWork() === true,
    showsOverlayDraft: (id: string) =>
      mapMode.value === "contributions" || hasOpenOverlayEditor(id),
    openAuthModal() {
      authModalVisible.value = true;
    },
    clearAllState() {
      clearEditors();
      activeTab.value = "explore";
    },
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useUiStore, import.meta.hot));
}
