import { useAuthStore } from "@/stores/authStore";
import { useFocusStore } from "@/stores/focusStore";
import { useUiStore } from "@/stores/uiStore";
import { useImageStore } from "@/stores/imageStore";
import { useProjectStore } from "@/stores/projectStore";
import { t } from "@/locales";
import { toastError } from "@/services/core/toast";
import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import type { ReviewImage, PendingChangeRequest, PositionChangeRequest } from "@/types/index";
import { trpc } from "@/client";

type PreviewIntent = { changeId: string; side: "current" | "suggested" } | null;
type PreviewState = { change: PositionChangeRequest; side: "current" | "suggested" } | null;

export const useModerationStore = defineStore("moderation", () => {
  const authStore = useAuthStore();
  const focusStore = useFocusStore();
  const uiStore = useUiStore();
  let moderationFetchToken = 0;
  const overlaysById = shallowRef<Record<string, ReviewImage>>({});
  const changeRequests = shallowRef<PendingChangeRequest[]>([]);
  const previewIntent = ref<PreviewIntent>(null);

  const previewState = computed<PreviewState>(() => {
    if (uiStore.mapMode !== "moderation") return null;
    const overlayId = focusStore.selectedOverlayId;
    if (overlayId === null) return null;
    const matchesSelection = (change: PendingChangeRequest): change is PositionChangeRequest =>
      change.entityId === overlayId && change.fieldName === "corners" && !change.invalid;

    const intent = previewIntent.value;
    const intended = changeRequests.value.find((change) => change.id === intent?.changeId);
    const change =
      intended && matchesSelection(intended)
        ? intended
        : changeRequests.value.find(matchesSelection);
    if (!change) return null;

    return { change, side: intent && change === intended ? intent.side : "current" };
  });

  const reviewImages = computed(() => {
    const changesByImage = new Map<string, PendingChangeRequest[]>();
    for (const change of changeRequests.value) {
      if (change.status !== "pending") continue;
      const changes = changesByImage.get(change.entityId);
      if (changes) changes.push(change);
      else changesByImage.set(change.entityId, [change]);
    }
    return Object.values(overlaysById.value)
      .map((image) => ({ image, changes: changesByImage.get(image.id) ?? [] }))
      .filter(({ image, changes }) => image.status === "pending" || changes.length > 0);
  });

  const isLoading = ref(false);

  function setModerationData(data: {
    overlaysById: Record<string, ReviewImage>;
    changeRequests: PendingChangeRequest[];
  }) {
    overlaysById.value = data.overlaysById;
    changeRequests.value = data.changeRequests;
  }

  const mapOverlayIds = computed(() =>
    reviewImages.value
      .flatMap(({ image }) => (image.kind === "map" ? [image] : []))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((image) => image.id),
  );

  function invalidateModerationData() {
    moderationFetchToken += 1;
    isLoading.value = false;
    overlaysById.value = {};
    changeRequests.value = [];
  }

  async function fetchPendingSubmissions() {
    if (!authStore.isModerator || uiStore.mapMode !== "moderation") return;

    moderationFetchToken += 1;
    const requestToken = moderationFetchToken;
    const session = authStore.currentSession();
    isLoading.value = true;

    function isCurrentRequest(): boolean {
      return (
        requestToken === moderationFetchToken &&
        uiStore.mapMode === "moderation" &&
        authStore.isModerator &&
        session.isCurrent()
      );
    }

    try {
      const response = await trpc.moderation.getPendingSubmissions.query();

      if (!isCurrentRequest()) return;

      const projectStore = useProjectStore();
      for (const project of Object.values(response.projectsById)) {
        projectStore.upsertProjectSummary(project);
      }

      const images = useImageStore();
      for (const {
        authorReportCount: _reports,
        authorUsername: _user,
        authorApprovedCount: _approved,
        authorRejectedCount: _rejected,
        ...image
      } of Object.values(response.overlaysById)) {
        if (image.kind === "map") images.ingest({ ...image, kind: image.kind });
      }
      setModerationData(response);
    } catch (error) {
      if (!isCurrentRequest()) return;
      console.error("Failed to load pending submissions:", error);
      toastError(t("moderation.fetchSubmissionsFailed"));
    } finally {
      if (requestToken === moderationFetchToken) isLoading.value = false;
    }
  }

  watch(
    () => uiStore.mapMode,
    (mode) => {
      if (mode !== "moderation") clearAllState();
    },
    { flush: "sync" },
  );

  // Clear all state on logout or account switch.
  function clearAllState() {
    previewIntent.value = null;
    invalidateModerationData();
  }

  return {
    reviewImages,
    overlaysById,
    changeRequests,
    previewIntent,
    previewState,
    isLoading,
    mapOverlayIds,
    setModerationData,
    fetchPendingSubmissions,
    clearAllState,
  };
});

// Enable HMR for this store
// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useModerationStore, import.meta.hot));
}
