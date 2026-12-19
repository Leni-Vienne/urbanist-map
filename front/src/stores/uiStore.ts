import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import type { PanelTab } from "@/types/index";
import { useAuthStore } from "@/stores/authStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useOverlayStore } from "@/stores/overlayStore";

export const DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT = 40;

export type OsmEditorTarget = Readonly<{
  type: "osm";
  wayId: number | null;
  locateOnOpen: boolean;
}>;
type Upload = Readonly<{ type: "upload"; projectId: string; step: "choose" | "render" }>;
export type ImageUploadTarget =
  | Upload
  | Readonly<{
      type: "upload";
      projectId: string;
      step: "overlay";
      replacesOverlayId: string;
    }>;
type OsmEditorGuard = { mayClose: () => boolean; hasUnsavedWork: () => boolean };
type MapMode = "view" | "contributions" | "moderation";

type ProjectTarget = { kind: "project" | "render"; projectId: string; overlayId?: never };
type ImageTarget = { kind: "overlay" | "edit"; projectId: string; overlayId: string };
type Selection = ProjectTarget | ImageTarget;
export type FocusTarget = ProjectTarget | (ImageTarget & { kind: "overlay" });

export const useUiStore = defineStore("ui", () => {
  const auth = useAuthStore();
  const submission = useSubmissionStore();
  const overlays = useOverlayStore();
  const activeTab = ref<PanelTab>("explore");
  const mobileDrawerHeightPercent = ref(DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT);
  const desktopFiltersOpen = ref(false);
  const selection = shallowRef<Selection | null>(null);
  const hover = shallowRef<FocusTarget | null>(null);
  const editor = shallowRef<OsmEditorTarget | ImageUploadTarget | null>(null);
  let osmEditorGuard: OsmEditorGuard | undefined;
  let revision = 0;

  function beginNavigation(signal = auth.currentSession().signal) {
    const current = ++revision;
    return () => revision === current && !signal.aborted;
  }

  const osmEditorOpen = computed(() => editor.value?.type === "osm");
  const contributionTabActive = computed(
    () => activeTab.value === "contribute" && auth.isAuthenticated,
  );
  const mapMode = computed<MapMode>(() => {
    if (contributionTabActive.value && !osmEditorOpen.value) return "contributions";
    return activeTab.value === "moderation" && auth.isModerator ? "moderation" : "view";
  });
  const inlineOverlayId = computed(() =>
    selection.value?.kind === "edit" && !osmEditorOpen.value ? selection.value.overlayId : null,
  );

  function select(target: Selection | null) {
    revision++;
    const previous = selection.value;
    if (
      previous?.kind === "edit" &&
      (target?.kind !== "edit" || previous.overlayId !== target.overlayId)
    )
      overlays.resetUneditedPositionComparison(previous.overlayId);
    selection.value = target;
    hover.value = null;
  }

  function closeOverlayEditor(id: string) {
    const current = selection.value;
    if (current?.overlayId !== id) return;
    select(
      overlays.getMapImage(id)?.status === "approved"
        ? { kind: "overlay", overlayId: id, projectId: current.projectId }
        : { kind: "project", projectId: current.projectId },
    );
  }

  const editorBlocked = () =>
    editor.value !== null || submission.isSubmitting || submission.showSubmissionDialog;
  const canEditImages = () =>
    !editorBlocked() && auth.isAuthenticated && mapMode.value !== "moderation";

  function openOverlayEditor(id: string, action: "edit" | "replace" = "edit") {
    const image = overlays.getMapImage(id);
    if (
      !image ||
      !canEditImages() ||
      (action === "replace" && image.status !== "approved") ||
      (image.status === "pending" && image.authorId !== auth.user?.id)
    )
      return false;
    const { projectId } = image;
    activeTab.value = "contribute";
    select({ kind: "edit", overlayId: id, projectId });
    if (action === "replace")
      editor.value = { type: "upload", step: "overlay", projectId, replacesOverlayId: id };
    return true;
  }

  function openImageUpload(target: Upload) {
    if (!canEditImages()) return false;
    revision++;
    editor.value = target;
    return true;
  }

  function openOsmEditor(wayId: number | null, locateOnOpen = false) {
    if (editorBlocked()) return;
    if (activeTab.value === "moderation") select(null);
    revision++;
    editor.value = { type: "osm", wayId, locateOnOpen };
    activeTab.value = "contribute";
  }

  function closeEditor(target = editor.value) {
    if (target !== editor.value || (target?.type === "osm" && osmEditorGuard?.mayClose() === false))
      return false;
    revision++;
    editor.value = null;
    return true;
  }

  function expandDrawer() {
    mobileDrawerHeightPercent.value = Math.max(
      mobileDrawerHeightPercent.value,
      DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT,
    );
  }

  function selectTab(tab: PanelTab) {
    if (tab === "moderation" && !auth.isModerator) return false;
    if (!closeEditor()) return false;
    if (tab === "moderation") {
      desktopFiltersOpen.value = false;
      expandDrawer();
    }
    if ((tab === "moderation") !== (activeTab.value === "moderation")) select(null);
    else if (activeTab.value === "contribute" && selection.value?.overlayId)
      closeOverlayEditor(selection.value.overlayId);
    activeTab.value = tab;
    return true;
  }

  function clearAllState() {
    editor.value = null;
    select(null);
    activeTab.value = "explore";
  }

  watch(
    [() => auth.user?.id, () => auth.isModerator],
    ([id, moderator], [previous]) => {
      if ((previous && previous !== id) || (!moderator && activeTab.value === "moderation"))
        clearAllState();
    },
    { flush: "sync" },
  );

  // A refresh can retire the image or link it to a different project.
  watch(
    () => {
      const target = selection.value;
      return (
        target?.kind === "edit" &&
        overlays.getMapImage(target.overlayId)?.projectId !== target.projectId
      );
    },
    (stale) => {
      if (!stale || !selection.value) return;
      if (editor.value?.type === "upload" && editor.value.step === "overlay") editor.value = null;
      select({ kind: "project", projectId: selection.value.projectId });
    },
    { flush: "sync" },
  );

  return {
    activeTab: computed(() => activeTab.value),
    authModalVisible: ref(false),
    mobileDrawerHeightPercent,
    desktopFiltersOpen,
    expandDrawer,
    hover,
    selection: computed(() => selection.value),
    selectedProjectId: computed(() => selection.value?.projectId ?? null),
    selectedOverlayId: computed(() => selection.value?.overlayId ?? null),
    beginNavigation,
    select: (target: FocusTarget | null) => select(target),
    selectTab,
    mapMode,
    contributionTabActive,
    editor: computed(() => editor.value),
    inlineOverlayId,
    editingOverlayId: computed(() => (editor.value ? null : inlineOverlayId.value)),
    osmEditorOpen,
    detailVisible: computed(
      () => selection.value !== null && !osmEditorOpen.value && mapMode.value !== "moderation",
    ),
    openOverlayEditor,
    closeOverlayEditor,
    openImageUpload,
    closeEditor,
    openOsmEditor,
    closeOsmEditor: () => !osmEditorOpen.value || closeEditor(),
    registerOsmEditorGuard(guard: OsmEditorGuard) {
      osmEditorGuard = guard;
      return () => {
        if (osmEditorGuard === guard) osmEditorGuard = undefined;
      };
    },
    hasUnsavedOsmWork: () => osmEditorOpen.value && osmEditorGuard?.hasUnsavedWork() === true,
    clearAllState,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useUiStore, import.meta.hot));
}
