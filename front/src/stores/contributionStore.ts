import { buildOwnOverlayProposal } from "@shared/overlayProposal";
import { trpc, type RouterOutput } from "@/client";
import { t } from "@/locales";
import { loadOrNull } from "@/services/core/errorHandling";
import { toastError } from "@/services/core/toast";
import { useAuthStore } from "@/stores/authStore";
import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { usePublishedStore } from "./publishedStore";
import type { ContributionImageEntry } from "@/types/index";

type Contributions = RouterOutput["project"]["getUsersContributions"];

export const useContributionStore = defineStore("contribution", () => {
  const authStore = useAuthStore();
  const published = usePublishedStore();
  const images = shallowRef<Contributions["imagesById"]>({});
  const projects = shallowRef<Contributions["projectsById"]>({});
  const entries = computed(() => Object.values(images.value));

  function getOwnRequestsForImage(id: string) {
    const image = images.value[id];
    return image?.kind === "map" ? image.requests : undefined;
  }

  const proposals = computed(() => {
    const result = new Map<string, ReturnType<typeof buildOwnOverlayProposal>>();
    for (const image of entries.value) {
      if (image.kind !== "map") continue;
      const proposal = buildOwnOverlayProposal(
        image.requests.filter((r) => r.status === "pending"),
      );
      if (proposal) result.set(image.id, proposal);
    }
    return result;
  });

  function removeOwnRequests(ids: string[]) {
    invalidateRequests();
    const removed = new Set(ids);
    images.value = Object.fromEntries(
      entries.value.map((image) => [
        image.id,
        image.kind === "map"
          ? { ...image, requests: image.requests.filter((request) => !removed.has(request.id)) }
          : image,
      ]),
    );
  }

  const activeRequest = shallowRef<AbortController | null>(null);
  const loading = computed(() => activeRequest.value !== null);
  const loaded = ref(false);

  function getPendingRender(projectId: string) {
    return entries.value.find(
      (image) =>
        image.kind === "render" &&
        image.projectId === projectId &&
        image.status === "pending" &&
        !published.byId.has(image.id) &&
        image.authorId === authStore.user?.id,
    );
  }

  let pending: Promise<void> | undefined;
  function invalidateRequests(): void {
    pending = undefined;
    activeRequest.value?.abort();
    activeRequest.value = null;
  }

  function refresh() {
    invalidateRequests();
    pending = readContributions();
    return pending;
  }

  async function readContributions(): Promise<void> {
    const session = authStore.currentSession();
    if (!session.userId) return;

    const request = new AbortController();
    activeRequest.value = request;
    try {
      const result = await loadOrNull(
        () => trpc.project.getUsersContributions.query(undefined, { signal: request.signal }),
        { signal: request.signal },
      );
      if (activeRequest.value !== request || !session.isCurrent()) return;
      if (!result) {
        toastError(t("contribute.loadContributionsError"));
        return;
      }
      projects.value = result.projectsById;
      images.value = result.imagesById;
      loaded.value = true;
    } finally {
      if (activeRequest.value === request) {
        activeRequest.value = null;
        pending = undefined;
      }
    }
  }

  function applyImageUpdates(updates: Record<string, ContributionImageEntry | null>): void {
    invalidateRequests();
    const next = { ...images.value };
    for (const [id, image] of Object.entries(updates)) {
      if (image) next[id] = image;
      else Reflect.deleteProperty(next, id);
    }
    images.value = next;
  }

  function clearAllState(): void {
    invalidateRequests();
    images.value = {};
    projects.value = {};
    loaded.value = false;
  }

  watch(() => authStore.user?.id, clearAllState, { flush: "sync" });
  onScopeDispose(clearAllState);

  return {
    images,
    entries,
    projects,
    getOwnProposal: (id: string) => proposals.value.get(id),
    getOwnRequestsForImage,
    removeOwnRequests,
    loading,
    loaded,
    getPendingRender,
    applyImageUpdates,
    refresh,
    ensureLoaded: () => pending ?? (loaded.value ? Promise.resolve() : refresh()),
    invalidateRequests,
    clearAllState,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useContributionStore, import.meta.hot));
}
