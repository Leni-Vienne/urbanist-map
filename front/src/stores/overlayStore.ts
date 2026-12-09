import { useSubmissionStore } from "@/stores/submissionStore";
import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, onScopeDispose, reactive, shallowReactive, shallowRef, watch } from "vue";
import { trpc } from "@/client";
import { useAuthStore } from "@/stores/authStore";
import { useImageStore } from "@/stores/imageStore";
import { changeRequestsFromWire } from "@/services/changes/changeRequestData";
import { overlayWireToData } from "@/utils/typeFactories";
import { buildImageUrl } from "@/utils/imageUrl";
import { getDraftDefaultCaption, getDraftRestingCorners } from "@/services/overlay/defaultState";
import { isValidQuad, sameCorners } from "@/services/overlay/transform";
import { OverlayHistory } from "@/services/overlay/overlayHistory";
import { createSharedRequests } from "@/utils/sharedRequests";
import type {
  BackendOverlayData,
  LatLng,
  NormalizedRect,
  OverlayHistoryState,
  OverlayObject,
  RuntimeOverlayData,
  TileOverlayData,
} from "@/types/index";

type EditFields = Partial<Pick<OverlayObject, "caption" | "history" | "showApprovedPosition">>;
type Upload = RuntimeOverlayData & { status: null; imageUrl: string };
type OverlayDraft = EditFields & ({ kind: "upload"; source: Upload } | { kind: "edit" });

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
  const detailRequests = createSharedRequests<OverlayObject>();
  const tileOverlayIds = shallowRef<ReadonlySet<string>>(new Set());
  const drafts = shallowReactive(new Map<string, OverlayDraft>());
  const draftIds = computed(() => [...drafts.keys()]);
  // Persist through map remounts and source rebuilds; reset with the user's overlay state.
  const frontOverlayIds = reactive(new Set<string>());
  const overlayOpacities = reactive(new Map<string, number>());

  const overlayIds = computed(() => new Set([...draftIds.value, ...images.mapImageIds]));

  // Keep the projection stable until this image's source, draft, or proposal changes.
  const views = new WeakMap<
    object,
    {
      draft: OverlayDraft | undefined;
      view: OverlayObject;
    }
  >();

  function getOverlayById(id: string): OverlayObject | null {
    const draft = drafts.get(id);
    const upload = draft?.kind === "upload" ? draft.source : undefined;
    const base = images.getServerOverlay(id) ?? upload;
    if (!base) return null;
    const ownProposal = images.getOwnProposal(id);
    const cached = views.get(base);
    if (cached && cached.draft === draft && cached.view.ownProposal === ownProposal)
      return cached.view;
    const { baselineCaption, baselineCorners } =
      "placement" in base
        ? { baselineCaption: base.caption, baselineCorners: base.placement.corners ?? null }
        : base;
    const history = draft?.history;
    const view: OverlayObject = {
      ...base,
      baselineCorners,
      baselineCaption,
      ownProposal,
      caption:
        draft?.caption === undefined
          ? getDraftDefaultCaption({ baselineCaption, ownProposal })
          : draft.caption,
      history,
      showApprovedPosition: Boolean(draft?.showApprovedPosition && ownProposal),
      imageUrl:
        history?.current.imageUrl ??
        upload?.imageUrl ??
        (base.filename.startsWith("data:")
          ? base.filename
          : buildImageUrl(base.filename, base.status === "pending")),
    };
    views.set(base, { draft, view });
    return view;
  }

  function addLocalOverlay(overlay: Upload) {
    if (submissionStore.isSubmitting) return;
    drafts.set(overlay.id, {
      kind: "upload",
      source: overlay,
      caption: overlay.caption,
    });
  }

  function updateDraft(overlayId: string, updates: EditFields) {
    if (submissionStore.isSubmitting) return;
    const overlay = getOverlayById(overlayId);
    if (!overlay) return;
    const existing = drafts.get(overlayId) ?? { kind: "edit" };
    const next = { ...existing, ...updates };
    if (next.caption === getDraftDefaultCaption(overlay)) next.caption = undefined;
    drafts.set(overlayId, next);
  }

  function setCaption(id: string, caption: string | null) {
    updateDraft(id, { caption });
  }

  async function fetchOverlay(
    overlayId: string,
    signal: AbortSignal,
  ): Promise<OverlayObject | null> {
    const session = authStore.currentSession();
    const order = images.beginOwnRequestRead();
    const original = images.getServerOverlay(overlayId);
    const {
      ownRequests: requests,
      projectName: _projectName,
      kind,
      ...result
    } = await trpc.overlay.getOverlay.query({ id: overlayId }, { signal });
    if (signal.aborted || !session.isCurrent()) return null;
    // A render is project-level: it has no footprint and no overlay editor.
    if (kind === "render") return null;
    images.applyOwnRequests(overlayId, changeRequestsFromWire(requests), order);
    const current = images.getServerOverlay(overlayId);
    if (
      current !== original &&
      current?.placement.kind === "detail" &&
      current.version === result.version
    ) {
      return getOverlayById(overlayId);
    }
    return ingestBackendOverlay(overlayWireToData(result));
  }

  async function loadOverlay(overlayId: string, force = false): Promise<OverlayObject | null> {
    const image = images.getImage(overlayId);
    if (image === null || image?.kind === "render") return null;
    if (force) detailRequests.cancel(overlayId);
    if ((!force && image?.placement.kind === "detail") || drafts.get(overlayId)?.kind === "upload")
      return getOverlayById(overlayId);
    return detailRequests.share(overlayId, (signal) => fetchOverlay(overlayId, signal));
  }

  function ingestBackendOverlay(data: BackendOverlayData): OverlayObject | null {
    const {
      ownProposal: _proposal,
      baselineCaption: _caption,
      baselineCorners: corners,
      ...image
    } = data;
    images.ingest({ ...image, kind: "map", placement: { kind: "detail", corners } });
    return getOverlayById(data.id);
  }

  function ingestPlacement({
    baselineCorners: corners,
    baselineCaption: _caption,
    ...image
  }: TileOverlayData): void {
    images.ingest({ ...image, kind: "map", placement: { kind: "tile", corners } });
  }

  function replaceTileOverlays(overlays: ReadonlyMap<string, TileOverlayData>): void {
    for (const image of overlays.values()) ingestPlacement(image);
    tileOverlayIds.value = new Set(overlays.keys());
  }

  function discardDraft(overlayId: string): void {
    drafts.delete(overlayId);
  }

  // Commit a completed gesture or crop. Seed the first undo with the untouched image and the
  // chosen approved/suggested position; subsequent moves carry the active crop window forward.
  function commitOverlayEdit(
    overlayId: string,
    corners: LatLng[],
    image?: Pick<OverlayHistoryState, "imageUrl" | "cropRect">,
  ) {
    const overlay = getOverlayById(overlayId);
    if (!overlay || !isValidQuad(corners)) return;
    const current = makeHistoryState(
      corners,
      image?.imageUrl ?? overlay.imageUrl,
      image ? image.cropRect : overlay.history?.current.cropRect,
    );
    const previous = overlay.history?.current ?? {
      corners: getDraftRestingCorners(overlay) ?? [],
      imageUrl: overlay.imageUrl,
    };
    if (
      sameCorners(current.corners, previous.corners) &&
      current.imageUrl === previous.imageUrl &&
      sameCropRect(current.cropRect, overlay.history?.current.cropRect)
    )
      return;
    const history = overlay.history ?? OverlayHistory.baseline(previous);
    updateDraft(overlayId, { history: history.push(current) });
  }

  function resetHistoryBaseline(overlayId: string) {
    updateDraft(overlayId, { history: undefined });
  }

  function comparePosition(overlayId: string, showApprovedPosition: boolean): void {
    updateDraft(overlayId, { showApprovedPosition, history: undefined });
  }

  function resetUneditedPositionComparison(overlayId: string): void {
    const overlay = getOverlayById(overlayId);
    if (overlay?.showApprovedPosition && !overlay.history) {
      comparePosition(overlayId, false);
    }
  }

  function stepHistory(id: string, direction: "undo" | "redo"): OverlayHistoryState | null {
    if (submissionStore.isSubmitting) return null;
    const history = getOverlayById(id)?.history?.[direction]();
    if (!history) return null;
    updateDraft(id, { history });
    return history.current;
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

  function clearAllState() {
    detailRequests.cancelAll();
    tileOverlayIds.value = new Set();
    drafts.clear();
    frontOverlayIds.clear();
    overlayOpacities.clear();
  }

  watch(
    () => authStore.user?.id,
    (_, previous) => {
      if (!previous) return;
      detailRequests.cancelAll();
      drafts.clear();
    },
    { flush: "sync" },
  );

  onScopeDispose(clearAllState);

  return {
    tileOverlayIds,
    draftIds,
    overlayIds,
    frontOverlayIds,
    overlayOpacities,
    getOverlayById,
    loadOverlay,
    addLocalOverlay,
    setCaption,
    ingestBackendOverlay,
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
