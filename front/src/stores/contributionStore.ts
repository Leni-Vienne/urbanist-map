import { buildOwnOverlayProposal } from "@shared/overlayProposal";
import { trpc } from "@/client";
import { t } from "@/locales";
import { loadOrNull } from "@/services/core/errorHandling";
import { toastError } from "@/services/core/toast";
import { useAuthStore } from "@/stores/authStore";
import { useImageStore } from "@/stores/imageStore";
import { useProjectStore } from "@/stores/projectStore";

import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from "vue";
import type { ContributionImageEntry, OwnRequest } from "@/types/index";

type RequestSnapshot = {
  order: number;
  version?: number;
  requests: OwnRequest[];
  proposal: ReturnType<typeof buildOwnOverlayProposal>;
};

type Membership = ContributionImageEntry["lastReview"];

export const useContributionStore = defineStore("contribution", () => {
  const authStore = useAuthStore();
  const images = useImageStore();
  const ownRequests = shallowReactive(new Map<string, RequestSnapshot>());
  let requestOrder = 0;
  let contributionSnapshotOrder = 0;
  const proposedPlacementIds = computed(() => {
    const ids: string[] = [];
    for (const [id, snapshot] of ownRequests) if (snapshot.proposal?.corners) ids.push(id);
    return ids;
  });

  function getOwnProposal(id: string) {
    return ownRequests.get(id)?.proposal;
  }

  function getOwnRequestsForImage(id: string): OwnRequest[] | undefined {
    return ownRequests.get(id)?.requests;
  }

  function beginOwnRequestRead(): number {
    return ++requestOrder;
  }

  function applyOwnRequests(
    id: string,
    requests: OwnRequest[],
    order = beginOwnRequestRead(),
    version = images.getImage(id)?.version,
  ): void {
    if (order < Math.max(ownRequests.get(id)?.order ?? 0, contributionSnapshotOrder)) return;
    const proposal = buildOwnOverlayProposal(
      requests.filter((request) => request.status === "pending"),
    );
    ownRequests.set(id, { order, version, requests, proposal });
  }

  function finishContributionSnapshot(ids: ReadonlySet<string>, order: number): void {
    contributionSnapshotOrder = order;
    for (const [id, snapshot] of ownRequests) {
      if (!ids.has(id) && snapshot.order <= order) ownRequests.delete(id);
    }
  }

  function removeOwnRequests(ids: string[]): void {
    const removed = new Set(ids);
    const order = beginOwnRequestRead();
    for (const [imageId, { requests, version }] of ownRequests) {
      const remaining = requests.filter((request) => !removed.has(request.id));
      if (remaining.length !== requests.length)
        applyOwnRequests(imageId, remaining, order, version);
    }
  }

  const membership = shallowRef(new Map<string, Membership>());
  const entries = computed(() =>
    [...membership.value].flatMap(([id, lastReview]) => {
      const image = images.getImage(id);
      return image ? [{ ...image, lastReview }] : [];
    }),
  );
  const mapOverlayIds = computed(() =>
    entries.value
      .flatMap((image) => {
        if (image.kind !== "map" || !image.corners || !image.createdAt) return [];
        const ownPending = image.authorId === authStore.user?.id && image.status === "pending";
        const hasRequests = (getOwnRequestsForImage(image.id)?.length ?? 0) > 0;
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
        applyOwnRequests(id, [], order);
        next.delete(id);
        continue;
      }
      const { lastReview, ...image } = entry;
      if (image.kind === "map") {
        const { requests, ...row } = image;
        images.ingest(row);
        applyOwnRequests(id, requests, order, image.version);
      } else images.ingest(image);
      next.set(id, lastReview);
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
    const order = beginOwnRequestRead();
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
      finishContributionSnapshot(new Set(next.keys()), order);
      membership.value = next;
      loaded.value = true;
    } finally {
      if (activeRequest.value === request) activeRequest.value = null;
    }
  }

  function applyImageUpdates(updates: Record<string, ContributionImageEntry | null>): void {
    invalidateRequests();
    membership.value = applyRows(updates, beginOwnRequestRead(), new Map(membership.value));
  }

  function clearAllState(): void {
    invalidateRequests();
    ownRequests.clear();
    membership.value = new Map();
    loaded.value = false;
  }

  watch(() => authStore.user?.id, clearAllState, { flush: "sync" });
  onScopeDispose(clearAllState);

  return {
    entries,
    hasDetail: (id: string, version: number) => ownRequests.get(id)?.version === version,
    proposedPlacementIds,
    getOwnProposal,
    getOwnRequestsForImage,
    applyOwnRequests,
    beginOwnRequestRead,
    finishContributionSnapshot,
    removeOwnRequests,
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
