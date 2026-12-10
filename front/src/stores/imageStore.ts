import { buildOwnOverlayProposal } from "@shared/overlayProposal";
import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, shallowReactive, watch } from "vue";
import { useAuthStore } from "@/stores/authStore";
import type {
  BackendOverlayData,
  Overlay,
  ProjectRender,
  PendingChangeRequest,
  RuntimeOverlayData,
} from "@/types/index";

type ServerOverlay = Omit<
  RuntimeOverlayData,
  "status" | "ownProposal" | "baselineCorners" | "baselineCaption"
> &
  Partial<
    Pick<
      Overlay,
      "rejectionReason" | "authorUsername" | "authorApprovedCount" | "authorRejectedCount"
    >
  > & {
    kind: "map";
    status: BackendOverlayData["status"];
    // Two monotonic facts instead of a ranked source: a read can add corners or detail, never
    // remove them.
    placement: { corners: RuntimeOverlayData["baselineCorners"]; detail: boolean };
  };
type ServerImage = ServerOverlay | ProjectRender;

// Fields that can change without a version bump. Everything else is content, and only a new
// version may change it.
const mutableAtEqualVersion = [
  "status",
  "authorId",
  "authorUsername",
  "authorApprovedCount",
  "authorRejectedCount",
  "replacesOverlayId",
  "replacedByOverlayId",
  "rejectionReason",
  "updatedAt",
] as const satisfies readonly (keyof ServerOverlay)[];

type RequestSnapshot = {
  order: number;
  requests: PendingChangeRequest[];
  proposal: ReturnType<typeof buildOwnOverlayProposal>;
};

export const useImageStore = defineStore("images", () => {
  const auth = useAuthStore();
  // A null record prevents a stale response from resurrecting a confirmed deletion. Records live
  // for the session: viewport membership is overlayStore.tileOverlayIds, and nothing here evicts
  // until sign-out or an explicit removeImage. Published records survive account switches.
  const records = shallowReactive(new Map<string, ServerImage | null>());
  const ownRequests = shallowReactive(new Map<string, RequestSnapshot>());
  let requestOrder = 0;
  let contributionSnapshotOrder = 0;
  const mapImageIds = computed(() =>
    [...records.entries()].flatMap(([id, image]) => (image?.kind === "map" ? [id] : [])),
  );

  const proposedPlacementIds = computed(() => {
    const ids: string[] = [];
    for (const [id, snapshot] of ownRequests) if (snapshot.proposal?.corners) ids.push(id);
    return ids;
  });

  function getOwnProposal(id: string) {
    return ownRequests.get(id)?.proposal;
  }

  function getImage(id: string) {
    return records.get(id);
  }

  function getServerOverlay(id: string): ServerOverlay | undefined {
    const image = getImage(id);
    return image?.kind === "map" ? image : undefined;
  }

  function getRender(id: string): ProjectRender | undefined {
    const image = getImage(id);
    return image?.kind === "render" ? image : undefined;
  }

  function ingest(image: ServerImage): void {
    const current = records.get(image.id);
    if (current === null) return;
    if (!current) {
      records.set(image.id, image);
      return;
    }
    const version = image.version ?? 0;
    const previousVersion = current.version ?? 0;
    if (version < previousVersion || current.kind !== image.kind) return;
    if (current.kind === "map" && image.kind === "map") {
      if (version > previousVersion) {
        // A new version is a new truth: its placement replaces the old one, detail included.
        records.set(image.id, {
          authorId: current.authorId,
          updatedAt: current.updatedAt,
          createdAt: current.createdAt,
          ...image,
        });
        return;
      }
      // Equal version means the same row, so content is frozen: only review and ownership
      // metadata can move, and only from a read that is not older. Those fields change without a
      // version bump (account deletion, replacement links), so an in-flight response cannot be
      // told apart from a fresh one by identity, only by its updatedAt.
      const merged: ServerOverlay = { ...current };
      const incomingUpdated = image.updatedAt;
      const currentUpdated = current.updatedAt;
      if (!incomingUpdated || !currentUpdated || incomingUpdated >= currentUpdated) {
        for (const field of mutableAtEqualVersion) {
          const value = image[field];
          if (value !== undefined) Object.assign(merged, { [field]: value });
        }
      }
      merged.placement = {
        corners: image.placement.corners ?? current.placement.corners,
        detail: current.placement.detail || image.placement.detail,
      };
      records.set(image.id, merged);
      return;
    }
    if (current.kind === "render" && image.kind === "render") {
      records.set(image.id, { ...current, ...image, projectId: current.projectId });
    }
  }

  function getOwnRequestsForImage(id: string): PendingChangeRequest[] | undefined {
    return ownRequests.get(id)?.requests;
  }

  function beginOwnRequestRead(): number {
    return ++requestOrder;
  }

  function applyOwnRequests(
    id: string,
    requests: PendingChangeRequest[],
    order = beginOwnRequestRead(),
  ): void {
    if (order < Math.max(ownRequests.get(id)?.order ?? 0, contributionSnapshotOrder)) return;
    const proposal = buildOwnOverlayProposal(
      requests.filter((request) => request.status === "pending"),
    );
    ownRequests.set(id, { order, requests, proposal });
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
    for (const [imageId, { requests }] of ownRequests) {
      const remaining = requests.filter((request) => !removed.has(request.id));
      if (remaining.length !== requests.length) applyOwnRequests(imageId, remaining, order);
    }
  }

  function removeImage(id: string, deleted: boolean): void {
    // Deletion can be confirmed while the first read of this ID is still in flight.
    if (deleted) records.set(id, null);
    else records.delete(id);
    ownRequests.delete(id);
  }

  function clearAllState(): void {
    records.clear();
    ownRequests.clear();
  }

  watch(
    () => auth.user?.id,
    (_, previous) => {
      if (!previous) return;
      ownRequests.clear();
      for (const [id, image] of records) {
        if (image && image.status !== "approved") records.delete(id);
      }
    },
    { flush: "sync" },
  );

  return {
    mapImageIds,
    proposedPlacementIds,
    getOwnProposal,
    getServerOverlay,
    getImage,
    getRender,
    ingest,
    removeImage,
    clearAllState,
    getOwnRequestsForImage,
    beginOwnRequestRead,
    applyOwnRequests,
    finishContributionSnapshot,
    removeOwnRequests,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useImageStore, import.meta.hot));
}
