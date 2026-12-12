import { useSubmissionStore } from "@/stores/submissionStore";
import { defineStore, acceptHMRUpdate } from "pinia";
import {
  computed,
  onScopeDispose,
  reactive,
  readonly,
  shallowReactive,
  shallowRef,
  watch,
} from "vue";
import { trpc } from "@/client";
import { useAuthStore } from "@/stores/authStore";
import { useImageStore } from "@/stores/imageStore";
import { useContributionStore } from "./contributionStore";
import { buildImageUrl } from "@/utils/imageUrl";
import { sameCorners } from "@/services/overlay/transform";
import { isValidQuad } from "@shared/overlayValidation";
import { OverlayHistory } from "@/services/overlay/overlayHistory";
import { createSharedRequests } from "@/utils/sharedRequests";
import type {
  MapImage,
  MapUpload,
  PublicPlacement,
  LatLng,
  NormalizedRect,
  OverlayHistoryState,
} from "@/types";

export interface RenderUpload {
  id: string;
  file: File;
  previewUrl: string;
}

type Edit = { caption?: string | null; history?: OverlayHistory };
type Draft = Edit & ({ kind: "upload"; source: MapUpload } | { kind: "edit" });

function makeHistoryState(
  corners: LatLng[],
  imageUrl: string,
  cropRect?: NormalizedRect,
): OverlayHistoryState {
  return { corners: corners.map((c) => ({ lat: c.lat, lng: c.lng })), imageUrl, cropRect };
}

function sameCropRect(a: NormalizedRect | undefined, b: NormalizedRect | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.u0 === b.u0 && a.u1 === b.u1 && a.v0 === b.v0 && a.v1 === b.v1;
}

export const useOverlayStore = defineStore("overlay", () => {
  const submissionStore = useSubmissionStore();
  const authStore = useAuthStore();
  const images = useImageStore();
  const contributions = useContributionStore();
  const detailRequests = createSharedRequests<MapImage>();
  const comparing = reactive(new Set<string>());
  const tileOverlayIds = shallowRef<ReadonlySet<string>>(new Set());
  const drafts = shallowReactive(new Map<string, Draft>());
  const stagedRenders = shallowReactive(new Map<string, RenderUpload>());
  const draftIds = computed(() => [...drafts.keys()]);
  // Persist through map remounts and source rebuilds; reset with the user's overlay state.
  const frontOverlayIds = reactive(new Set<string>());
  const overlayOpacities = reactive(new Map<string, number>());

  function getMapImage(id: string): MapImage | null {
    const draft = drafts.get(id);
    return draft?.kind === "upload" ? draft.source : (images.getServerOverlay(id) ?? null);
  }

  function history(id: string) {
    return drafts.get(id)?.history;
  }

  function originalCaption(image: MapImage) {
    const proposed = contributions.getOwnProposal(image.id)?.caption;
    return proposed === undefined ? image.caption : proposed;
  }

  function caption(image: MapImage) {
    const local = drafts.get(image.id)?.caption;
    return local === undefined ? originalCaption(image) : local;
  }

  function imageUrl(image: MapImage) {
    if (image.status === "draft") return history(image.id)?.current.imageUrl ?? image.imageUrl;
    return buildImageUrl(image.filename, image.status === "pending");
  }

  function showsApproved(id: string) {
    return comparing.has(id) && Boolean(contributions.getOwnProposal(id)?.corners);
  }

  function draftCorners(image: MapImage) {
    const steps = history(image.id);
    if (steps?.edited) return steps.current.corners;
    const proposal = contributions.getOwnProposal(image.id);
    return showsApproved(image.id) ? image.corners : (proposal?.corners ?? image.corners);
  }

  function setStagedRender(projectId: string, render: Omit<RenderUpload, "id">) {
    if (!submissionStore.isSubmitting)
      stagedRenders.set(projectId, { ...render, id: crypto.randomUUID() });
  }

  function clearStagedRender(projectId: string) {
    if (!submissionStore.isSubmitting) stagedRenders.delete(projectId);
  }

  function addLocalOverlay(source: MapUpload) {
    if (!submissionStore.isSubmitting) drafts.set(source.id, { kind: "upload", source });
  }

  function updateDraft(id: string, updates: Edit) {
    if (submissionStore.isSubmitting) return;
    const next: Draft = { ...(drafts.get(id) ?? { kind: "edit" }), ...updates };
    if (next.kind === "edit" && next.caption === undefined && !next.history) drafts.delete(id);
    else drafts.set(id, next);
  }

  function setCaption(id: string, value: string | null | undefined) {
    const image = getMapImage(id);
    if (image) updateDraft(id, { caption: value === originalCaption(image) ? undefined : value });
  }

  async function loadOverlay(id: string, force = false): Promise<MapImage | null> {
    const image = images.getImage(id);
    if (image === null || image?.kind === "render") return null;
    if (force) detailRequests.cancel(id);
    if (
      drafts.get(id)?.kind === "upload" ||
      (!force &&
        image &&
        (image.status === "pending" || contributions.hasDetail(id, image.version)))
    )
      return getMapImage(id);
    return detailRequests.share(id, async (signal) => {
      // Initial session discovery can fill in the user ID during a public detail read.
      const { signal: sessionSignal } = authStore.currentSession();
      const order = contributions.beginOwnRequestRead();
      const { ownRequests, kind, ...row } = await trpc.overlay.getOverlay.query({ id }, { signal });
      if (signal.aborted || sessionSignal.aborted || kind !== "map") return null;
      images.ingest({ ...row, kind });
      contributions.applyOwnRequests(id, ownRequests, order, row.version);
      return getMapImage(id);
    });
  }

  function ingestPlacement(image: PublicPlacement) {
    images.ingest({ ...image, kind: "map", status: "approved" });
  }

  function replaceTileOverlays(overlays: ReadonlyMap<string, PublicPlacement>): void {
    for (const image of overlays.values()) ingestPlacement(image);
    tileOverlayIds.value = new Set(overlays.keys());
  }

  function discardDraft(overlayId: string): void {
    comparing.delete(overlayId);
    drafts.delete(overlayId);
  }

  // Commit a completed gesture or crop. Seed the first undo with the untouched image and the
  // chosen approved/suggested position; subsequent moves carry the active crop window forward.
  function commitOverlayEdit(
    overlayId: string,
    corners: LatLng[],
    image?: Pick<OverlayHistoryState, "imageUrl" | "cropRect">,
  ) {
    const overlay = getMapImage(overlayId);
    if (!overlay || submissionStore.isSubmitting || !isValidQuad(corners)) return;
    if (image && overlay.status !== "draft") return;
    const steps = history(overlayId);
    const url = imageUrl(overlay);
    const current = makeHistoryState(
      corners,
      image?.imageUrl ?? url,
      image ? image.cropRect : steps?.current.cropRect,
    );
    const previous = steps?.edited
      ? steps.current
      : {
          corners: draftCorners(overlay) ?? [],
          imageUrl: url,
        };
    if (
      sameCorners(current.corners, previous.corners) &&
      current.imageUrl === previous.imageUrl &&
      sameCropRect(current.cropRect, steps?.current.cropRect)
    )
      return;
    const branch = steps?.edited ? steps : OverlayHistory.baseline(previous);
    updateDraft(overlayId, { history: branch.push(current) });
  }

  function resetHistoryBaseline(overlayId: string) {
    updateDraft(overlayId, { history: undefined });
  }

  function comparePosition(id: string, approved: boolean) {
    if (submissionStore.isSubmitting || history(id)) return;
    if (approved) comparing.add(id);
    else comparing.delete(id);
  }

  function resetUneditedPositionComparison(id: string) {
    if (!history(id)) comparing.delete(id);
  }

  function stepHistory(id: string, direction: "undo" | "redo"): OverlayHistoryState | null {
    if (submissionStore.isSubmitting) return null;
    const next = history(id)?.[direction]();
    if (!next) return null;
    updateDraft(id, { history: next });
    return next.current;
  }

  function removeOverlay(overlayId: string, deleted = false): void {
    detailRequests.cancel(overlayId);
    if (tileOverlayIds.value.has(overlayId)) {
      const next = new Set(tileOverlayIds.value);
      next.delete(overlayId);
      tileOverlayIds.value = next;
    }
    discardDraft(overlayId);
    images.removeImage(overlayId, deleted);
    frontOverlayIds.delete(overlayId);
    overlayOpacities.delete(overlayId);
  }

  function clearDrafts() {
    detailRequests.cancelAll();
    drafts.clear();
    stagedRenders.clear();
    comparing.clear();
  }

  function clearAllState() {
    clearDrafts();
    tileOverlayIds.value = new Set();
    frontOverlayIds.clear();
    overlayOpacities.clear();
  }

  watch(
    () => authStore.user?.id,
    (_, previous) => {
      if (previous) clearDrafts();
    },
    { flush: "sync" },
  );

  onScopeDispose(clearAllState);

  return {
    tileOverlayIds,
    draftIds,
    stagedRenders: readonly(stagedRenders),
    setStagedRender,
    clearStagedRender,
    acknowledgeStagedRender: (projectId: string) => stagedRenders.delete(projectId),
    history,
    caption,
    originalCaption,
    imageUrl,
    draftCorners,
    showsApproved,
    frontOverlayIds,
    overlayOpacities,
    getMapImage,
    loadOverlay,
    addLocalOverlay,
    setCaption,
    replaceTileOverlays,
    ingestPlacement,
    discardDraft,
    commitOverlayEdit,
    resetHistoryBaseline,
    comparePosition,
    resetUneditedPositionComparison,
    stepHistory,
    removeOverlay,
    clearAllState,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useOverlayStore, import.meta.hot));
}
