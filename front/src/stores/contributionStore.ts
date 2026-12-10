import { trpc } from "@/client";
import { t } from "@/locales";
import { loadOrNull } from "@/services/core/errorHandling";
import { toastError } from "@/services/core/toast";
import { useAuthStore } from "@/stores/authStore";
import { useImageStore } from "@/stores/imageStore";
import { useProjectStore } from "@/stores/projectStore";
import { changeRequestsFromWire } from "@/services/changes/changeRequestData";

import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import type { ContributionImageEntry } from "@/types/index";

type Membership = { lastReview: ContributionImageEntry["lastReview"]; ownPending: boolean };

export const useContributionStore = defineStore("contribution", () => {
  const authStore = useAuthStore();
  const images = useImageStore();
  const membership = shallowRef(new Map<string, Membership>());
  const entries = computed(() =>
    [...membership.value].flatMap(([id, { lastReview }]) => {
      const image = images.getImage(id);
      return image?.projectId ? [{ ...image, projectId: image.projectId, lastReview }] : [];
    }),
  );
  const mapOverlayIds = computed(() =>
    entries.value
      .flatMap((image) => {
        if (image.kind !== "map" || !image.placement.corners || !image.createdAt) return [];
        const ownPending = membership.value.get(image.id)?.ownPending && image.status === "pending";
        const hasRequests = (images.getOwnRequestsForImage(image.id)?.length ?? 0) > 0;
        return ownPending || hasRequests ? [{ id: image.id, createdAt: image.createdAt }] : [];
      })
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((image) => image.id),
  );
  const activeRequest = shallowRef<AbortController | null>(null);
  const loading = computed(() => activeRequest.value !== null);
  const loaded = ref(false);

  function getPendingRender(projectId: string) {
    return entries.value.find(
      (image) =>
        image.kind === "render" &&
        image.projectId === projectId &&
        image.status === "pending" &&
        image.authorId === authStore.user?.id,
    );
  }

  function applyRows(
    updates: Record<string, ContributionImageEntry | null>,
    order: number,
    next: Map<string, Membership>,
  ): Map<string, Membership> {
    for (const [id, entry] of Object.entries(updates)) {
      if (!entry) {
        images.applyOwnRequests(id, [], order);
        next.delete(id);
        continue;
      }
      const { lastReview, ...image } = entry;
      let ownPending = false;
      if (image.kind === "map") {
        const { placement, requests, ...metadata } = image;
        if (placement) {
          const { corners, centroid, createdAt } = placement;
          images.ingest({
            ...metadata,
            centroid,
            createdAt,
            placement: { corners, detail: true },
          });
          ownPending = placement.ownPending;
        } else {
          images.ingest({ ...metadata, placement: { corners: null, detail: false } });
        }
        images.applyOwnRequests(id, changeRequestsFromWire(requests), order);
      } else {
        images.ingest(image);
      }
      next.set(id, { lastReview, ownPending });
    }
    return next;
  }

  function invalidateRequests(): void {
    activeRequest.value?.abort();
    activeRequest.value = null;
  }

  async function refresh(): Promise<void> {
    const projectStore = useProjectStore();
    const session = authStore.currentSession();
    if (!session.userId) return;

    invalidateRequests();
    const request = new AbortController();
    activeRequest.value = request;
    const order = images.beginOwnRequestRead();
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
      for (const project of Object.values(result.projectsById)) {
        projectStore.upsertProjectSummary(project);
      }
      const next = applyRows(result.imagesById, order, new Map());
      images.finishContributionSnapshot(new Set(next.keys()), order);
      membership.value = next;
      loaded.value = true;
    } finally {
      if (activeRequest.value === request) activeRequest.value = null;
    }
  }

  function applyImageUpdates(updates: Record<string, ContributionImageEntry | null>): void {
    invalidateRequests();
    membership.value = applyRows(updates, images.beginOwnRequestRead(), new Map(membership.value));
  }

  function clearAllState(): void {
    invalidateRequests();
    membership.value = new Map();
    loaded.value = false;
  }

  watch(() => authStore.user?.id, clearAllState, { flush: "sync" });
  onScopeDispose(clearAllState);

  return {
    entries,
    mapOverlayIds,
    loading,
    loaded,
    getPendingRender,
    applyImageUpdates,
    refresh,
    invalidateRequests,
    clearAllState,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useContributionStore, import.meta.hot));
}
