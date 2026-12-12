import { mapQuad, type Quad } from "@/services/overlay/transform";
import { useImageStore } from "@/stores/imageStore";
import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import superjson from "superjson";
import type { Map as MaplibreMap } from "maplibre-gl";
import * as map from "@/services/core/map";
import { createPinia, setActivePinia } from "pinia";
import type { LocationQuery } from "vue-router";
import { useSubmissionStore } from "./submissionStore";

import { useOverlayStore } from "./overlayStore";
import { useProjectStore } from "./projectStore";
import { useFocusStore } from "./focusStore";
import { useLatestContributionsStore } from "./latestContributionsStore";
import { useModerationStore } from "./moderationStore";
import { useContributionStore } from "./contributionStore";
import { useAuthStore } from "./authStore";
import { useUiStore } from "./uiStore";
import { useUserContributions } from "@/composables/project/useUserContributions";
import { restoreOsmEditor } from "@/services/core/osmEditorNavigation";
import { projectFixture } from "@/testUtils/projectFixture";
import { overlayWireToData } from "@/utils/typeFactories";
import { getProjectImageEdits, isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { getDraftRestingCorners } from "@/services/overlay/defaultState";
import { deleteOverlayDirect } from "@/services/entity/entityRemoval";
import { deleteChangeRequest } from "@/services/changes/changeRequests";
import { hasOpenChangeRequest } from "@/services/overlay/positionState";
import { resolveOverlayCorners } from "@/services/overlay/data";
import type {
  BackendOverlayData,
  ContributionImageEntry,
  OverlayObject,
  PendingChangeRequest,
  Project,
  TileOverlayData,
} from "@/types/index";

function makePersistedProject(name: string, description: string): Project {
  return projectFixture({ id: "project-1", name, externalProperties: { description } });
}

function makeBackendOverlay(caption: string): BackendOverlayData & { baselineCorners: Quad } {
  return {
    id: "overlay-1",
    version: 1,
    filename: "overlay.webp",
    caption,
    authorId: "user-1",
    projectId: "project-1",
    replacesOverlayId: null,
    replacedByOverlayId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    centroid: { lat: 0.5, lng: 0.5 },
    baselineCaption: caption,
    baselineCorners: [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 1 },
      { lat: 1, lng: 0 },
    ],
    status: "approved",
  };
}

function makeTileOverlay(
  id: string,
  projectId = "project-1",
): TileOverlayData & { baselineCorners: Quad } {
  return {
    id,
    filename: `${id}.webp`,
    caption: id,
    status: "approved",
    projectId,
    baselineCorners: [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 1 },
      { lat: 1, lng: 0 },
    ],
    baselineCaption: id,
  };
}

function ownRequest(
  entityId: string,
  ...[fieldName, newValue]: ["caption", string | null] | ["corners", Quad]
): PendingChangeRequest {
  return {
    id: `${entityId}-${fieldName}`,
    entityId,
    entityType: "overlay",
    ...(fieldName === "corners"
      ? { fieldName, oldValue: makeTileOverlay(entityId).baselineCorners, newValue }
      : { fieldName, oldValue: null, newValue }),
    changeReason: null,
    status: "pending",
    requestedBy: "user-1",
    requestedByUsername: "user",
    requestedByReportCount: 0,
    createdAt: new Date(0),
    hasConflict: false,
  };
}

function overlayResponse(caption: string, ownRequests: PendingChangeRequest[] = []): Response {
  const {
    baselineCorners,
    baselineCaption: _baselineCaption,
    ...data
  } = makeBackendOverlay(caption);
  return Response.json([
    {
      result: {
        data: superjson.serialize({
          ...data,
          id: ownRequests[0]?.entityId ?? data.id,
          corners: baselineCorners,
          ownRequests,
        }),
      },
    },
  ]);
}

test("overlay hydration shares a request and preserves a newer backend snapshot", async () => {
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const originalFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementationOnce(
    Object.assign(
      () => {
        started.resolve();
        return pending.promise;
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
  try {
    const store = useOverlayStore();
    const first = store.loadOverlay("overlay-1");
    const second = store.loadOverlay("overlay-1");
    await started.promise;
    store.ingestBackendOverlay(makeBackendOverlay("New receipt"));
    pending.resolve(overlayResponse("Old response"));
    expect((await first)?.caption).toBe("New receipt");
    expect((await second)?.caption).toBe("New receipt");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("a newer tile replaces an older detail without keeping detail fields from the old version", async () => {
  const store = useOverlayStore();
  const baseline = makeBackendOverlay("Old publication");
  store.ingestBackendOverlay(baseline);
  const placement = {
    ...makeTileOverlay(baseline.id),
    version: 2,
    caption: "New publication",
    baselineCaption: "New publication",
  };
  store.replaceTileOverlays(new Map([[placement.id, placement]]));
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
    overlayResponse("Old publication"),
  );
  try {
    const overlay = await store.loadOverlay(baseline.id);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(overlay).toMatchObject({ version: 2, caption: "New publication" });
    expect(overlay?.centroid).toBeUndefined();
    expect(overlay?.authorId).toBe(baseline.authorId);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("an equal-version tile does not discard a detail refresh", async () => {
  const store = useOverlayStore();
  const baseline = { ...makeBackendOverlay("Published"), replacesOverlayId: "stale-link" };
  store.ingestBackendOverlay(baseline);
  // Equal version, less complete: keeps the detail flag but replaces the cached object.
  store.ingestPlacement({ ...makeTileOverlay(baseline.id), version: baseline.version });
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(overlayResponse("Published"));
  try {
    const overlay = await store.loadOverlay(baseline.id, true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(overlay?.replacesOverlayId).toBeNull();
  } finally {
    fetchSpy.mockRestore();
  }
});

test("an overlay detail refresh in Explore updates only that image's own requests", async () => {
  authenticateTestUser();
  const request = {
    id: "caption-request",
    entityType: "overlay",
    entityId: "overlay-1",
    fieldName: "caption",
    oldValue: "Published",
    newValue: "Proposed",
    changeReason: null,
    status: "pending",
    requestedBy: "user-1",
    requestedByUsername: "user",
    requestedByReportCount: 0,
    createdAt: new Date(0),
    hasConflict: false,
  } satisfies PendingChangeRequest;
  const other = { ...request, id: "other-request", entityId: "other-image" };
  const store = useOverlayStore();
  const fetchSpy = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(overlayResponse("Other", [other]))
    .mockResolvedValueOnce(overlayResponse("Published", [request]))
    .mockResolvedValueOnce(overlayResponse("Published"));
  try {
    await store.loadOverlay(other.entityId);
    expect((await store.loadOverlay(request.entityId))?.caption).toBe("Proposed");
    expect(useImageStore().getOwnRequestsForImage(request.entityId)).toEqual([request]);
    expect((await store.loadOverlay(request.entityId, true))?.caption).toBe("Published");
    expect(useImageStore().getOwnRequestsForImage(request.entityId)).toEqual([]);
    expect(useImageStore().getOwnRequestsForImage(other.entityId)).toEqual([other]);
    expect(useModerationStore().mapSession).toBeNull();
  } finally {
    fetchSpy.mockRestore();
  }
});

test("withdrawing a caption suggestion leaves the published overlay in place", async () => {
  authenticateTestUser();
  const overlays = useOverlayStore();
  const image = makeBackendOverlay("Published");
  const proposal = ownRequest(image.id, "caption", "Suggested caption");
  overlays.ingestBackendOverlay(image);
  useImageStore().applyOwnRequests(image.id, [proposal]);
  overlays.setCaption(image.id, "Draft caption");
  useUiStore().selectTab("contribute");
  const staleDetail = Promise.withResolvers<Response>();
  const detailStarted = Promise.withResolvers<void>();
  const fetchRequest = spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      Object.assign(
        () => {
          detailStarted.resolve();
          return staleDetail.promise;
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    .mockResolvedValueOnce(Response.json([{ result: { data: superjson.serialize(undefined) } }]))
    .mockResolvedValueOnce(
      Response.json([
        {
          result: {
            data: superjson.serialize({
              projectsById: {},
              imagesById: {},
            }),
          },
        },
      ]),
    );
  try {
    const detail = overlays.loadOverlay(image.id, true);
    await detailStarted.promise;
    const withdrawal = deleteChangeRequest(proposal.id);
    useUiStore().selectTab("explore");
    expect(await withdrawal).toBe(true);
    staleDetail.resolve(overlayResponse("Published", [proposal]));
    await detail;
    expect(fetchRequest.mock.calls).toHaveLength(3);
    expect(String(fetchRequest.mock.calls[1]?.[0])).toContain("changes.deleteChangeRequest");
    expect(String(fetchRequest.mock.calls[2]?.[0])).toContain("project.getUsersContributions");
    expect(overlays.getOverlayById(image.id)).toMatchObject({
      status: "approved",
      caption: "Draft caption",
      baselineCaption: "Published",
      filename: image.filename,
    });
    expect(overlays.getOverlayById(image.id)?.ownProposal).toBeUndefined();
    overlays.discardDraft(image.id);
    expect(overlays.getOverlayById(image.id)?.caption).toBe("Published");
  } finally {
    fetchRequest.mockRestore();
  }
});

test("an overlay request cannot resurrect an overlay removed while it was loading", async () => {
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const originalFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementationOnce(
    Object.assign(
      () => {
        started.resolve();
        return pending.promise;
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
  try {
    const store = useOverlayStore();
    const request = store.loadOverlay("overlay-1");
    await started.promise;
    store.removeOverlay("overlay-1");
    pending.resolve(overlayResponse("Old response"));
    expect(await request).toBeNull();
    expect(store.getOverlayById("overlay-1")).toBeNull();
  } finally {
    fetchSpy.mockRestore();
  }
});

test("a late overlay navigation cannot replace a later project selection", async () => {
  const originalMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (media) =>
    Object.assign(new EventTarget(), {
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
    });
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const originalFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementationOnce(
    Object.assign(
      () => {
        started.resolve();
        return pending.promise;
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
  // Only map identity is needed: retired navigation must never reach camera or layer methods.
  const currentMap = spyOn(map, "getMapOrNull").mockReturnValue({} as MaplibreMap);
  try {
    const { navigateToOverlay } = await import("@/services/overlay/navigation");
    const request = navigateToOverlay("overlay-1");
    await started.promise;
    useFocusStore().selectProject("project-2");
    pending.resolve(overlayResponse("Old response"));
    expect(await request).toBeFalse();
    expect(useFocusStore().selectedProjectId).toBe("project-2");
  } finally {
    fetchSpy.mockRestore();
    currentMap.mockRestore();
    globalThis.matchMedia = originalMatchMedia;
  }
});

function makePanelOverlay(
  id: string,
  projectId: string,
): Extract<ContributionImageEntry, { kind: "map" }> {
  return {
    id,
    caption: id,
    filename: `${id}.webp`,
    status: "pending",
    kind: "map",
    version: 1,
    projectId,
    authorId: "user-1",
    authorUsername: "user",
    authorApprovedCount: 0,
    authorRejectedCount: 0,
    replacesOverlayId: null,
    replacedByOverlayId: null,
    rejectionReason: null,
    updatedAt: new Date(0),
    requests: [],
    placement: null,
  };
}

test("deleting a pending upload removes its row even if the contribution list does not refresh", async () => {
  authenticateTestUser();
  const image = makePanelOverlay("overlay-1", "project-1");
  const contributions = useContributionStore();
  contributions.applyImageUpdates({ [image.id]: image });
  const overlays = useOverlayStore();
  overlays.ingestBackendOverlay({ ...makeBackendOverlay("Pending"), status: "pending" });
  const focus = useFocusStore();
  focus.setSelectionTarget({ kind: "overlay", overlayId: image.id, projectId: image.projectId });
  const logError = spyOn(console, "error").mockImplementation(() => undefined);
  const fetchRequest = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json([{ result: { data: superjson.serialize(undefined) } }]))
    .mockRejectedValueOnce(new Error("Offline"));
  try {
    expect(await deleteOverlayDirect(image.id)).toBe(true);
    expect(String(fetchRequest.mock.calls[0]?.[0])).toContain("overlay.deleteOverlay");
    expect(contributions.entries.find((row) => row.id === image.id)).toBeUndefined();
    overlays.replaceTileOverlays(
      new Map([[image.id, { ...makeTileOverlay(image.id), version: 1 }]]),
    );
    expect(overlays.getOverlayById(image.id)).toBeNull();
    expect(focus.selection).toEqual({ kind: "project", projectId: image.projectId });
  } finally {
    fetchRequest.mockRestore();
    logError.mockRestore();
  }
});

function authenticateTestUser(role: "admin" | null = null): void {
  useAuthStore().user = {
    id: "user-1",
    email: "user@example.com",
    username: "user",
    role,
    emailVerified: true,
  };
}

function makeLocalOverlay(
  id: string,
  projectId: string,
): OverlayObject & { status: null; baselineCorners: Quad } {
  const baseline = makeBackendOverlay(id);
  const imageUrl = `data:image/webp;base64,${id}`;
  return {
    ...baseline,
    id,
    filename: `${id}.webp`,
    caption: id,
    status: null,
    projectId,
    imageUrl,
    showApprovedPosition: false,
  };
}

function activateFreshPinia() {
  setActivePinia(createPinia());
}

test("editing a caption keeps other overlays and their history snapshots stable", () => {
  const store = useOverlayStore();
  const first = makeLocalOverlay("first", "project-1");
  const second = makeLocalOverlay("second", "project-1");
  store.addLocalOverlay(first);
  store.addLocalOverlay(second);
  const untouched = store.getOverlayById(second.id);
  store.setCaption(first.id, "Edited");
  const after = store.getOverlayById(second.id);
  expect(after?.caption).toBe(untouched?.caption);
  expect(after?.history).toBe(untouched?.history);
  expect(store.getOverlayById(first.id)?.caption).toBe("Edited");
});

test("Explore can select an offscreen image from its feed row before its tile arrives", () => {
  const image = makeTileOverlay("feed-image");
  useOverlayStore().ingestPlacement(image);
  useFocusStore().setSelectionTarget({
    kind: "overlay",
    overlayId: image.id,
    projectId: image.projectId,
  });
  expect(useFocusStore().selectedOverlayId).toBe(image.id);
  expect(useOverlayStore().getOverlayById(image.id)?.baselineCorners).toEqual(
    image.baselineCorners,
  );
  expect(useOverlayStore().tileOverlayIds.has(image.id)).toBeFalse();
  useFocusStore().setSelectionTarget(null);
  expect(useOverlayStore().tileOverlayIds.has(image.id)).toBeFalse();
  expect(useImageStore().getServerOverlay(image.id)?.id).toBe(image.id);
});

function tileTest() {
  const store = useOverlayStore();
  const first = makeTileOverlay("tile-1");
  const focus = useFocusStore();
  store.replaceTileOverlays(new Map([[first.id, first]]));
  focus.setSelectionTarget({ kind: "overlay", overlayId: first.id, projectId: first.projectId });
  const tileOverlay = store.getOverlayById("tile-1");
  expect(tileOverlay?.caption).toBe("tile-1");
  expect("updatedAt" in (tileOverlay ?? {})).toBe(false);
  expect("authorId" in (tileOverlay ?? {})).toBe(false);
  expect("version" in (tileOverlay ?? {})).toBe(false);
  expect("replacesOverlayId" in (tileOverlay ?? {})).toBe(false);
  const updated = {
    ...first,
    version: 2,
    caption: "Updated caption",
    baselineCaption: "Updated caption",
    baselineCorners: first.baselineCorners.map((corner) => ({ ...corner, lng: corner.lng + 2 })),
  };
  store.replaceTileOverlays(new Map([[first.id, updated]]));
  store.replaceTileOverlays(new Map([[first.id, { ...first, version: 1 }]]));

  store.replaceTileOverlays(new Map([["tile-2", makeTileOverlay("tile-2")]]));
  expect(store.tileOverlayIds.has(first.id)).toBeFalse();
  expect(store.getOverlayById(first.id)).toMatchObject({
    caption: updated.caption,
    baselineCorners: updated.baselineCorners,
    version: 2,
  });
  expect(store.getOverlayById("tile-2")).not.toBeNull();

  focus.setSelectionTarget(null);
  store.replaceTileOverlays(new Map([[first.id, { ...first, version: 1 }]]));
  expect(store.getOverlayById(first.id)?.caption).toBe(updated.caption);
}

function overlayDraftTest() {
  const store = useOverlayStore();
  store.ingestBackendOverlay(makeBackendOverlay("Server caption"));
  store.setCaption("overlay-1", "Draft caption");
  store.ingestBackendOverlay({ ...makeBackendOverlay("Fresh server caption"), version: 2 });

  expect(useImageStore().getServerOverlay("overlay-1")?.caption).toBe("Fresh server caption");
  expect(store.getOverlayById("overlay-1")?.caption).toBe("Draft caption");

  store.discardDraft("overlay-1");
  store.ingestBackendOverlay({ ...makeBackendOverlay("Submitted caption"), version: 3 });
  expect(store.draftIds).not.toContain("overlay-1");
  expect(store.getOverlayById("overlay-1")?.caption).toBe("Submitted caption");
}

function projectStateOwnership() {
  test("selects an uncached project immediately by id and clears the hovered overlay", () => {
    const focus = useFocusStore();
    focus.selectProject("project-a");
    focus.setHoverTarget({ kind: "overlay", overlayId: "overlay-1", projectId: "project-a" });
    expect(focus.highlightedOverlayId).toBe("overlay-1");

    focus.selectProject("project-b");

    expect(focus.selectedProjectId).toBe("project-b");
    expect(focus.highlightedOverlayId).toBeNull();
  });
}

function overlayStateOwnership() {
  test("keeps rejected and replaced feedback in Reviewed while pending work stays separate", () => {
    authenticateTestUser();
    useProjectStore().upsertProjectSummary(makePersistedProject("Project", "Description"));
    useContributionStore().applyImageUpdates({
      rejected: {
        ...makePanelOverlay("rejected", "project-1"),
        status: "rejected",
        rejectionReason: "low_quality",
      },
      replaced: { ...makePanelOverlay("replaced", "project-1"), status: "replaced" },
    });

    const contributions = useUserContributions();
    expect(contributions.value.history).toMatchObject([
      { id: "rejected", rejectionReason: "low_quality" },
      { id: "replaced", statusKey: "approvalStatus.replaced" },
    ]);
    expect(contributions.value.pending).toEqual([]);
  });

  test("keeps the newest placement after deselection and a stale tile re-entry", tileTest);
  test("preserves a draft across backend refresh and drops it after replacement", overlayDraftTest);
  test("keeps a submitted caption removal through wire decoding and backend refresh", () => {
    const store = useOverlayStore();
    const baseline = makeBackendOverlay("Server caption");
    store.ingestBackendOverlay(baseline);
    store.setCaption(baseline.id, null);
    expect(isOverlayUnsaved(baseline)).toBe(true);

    const { baselineCorners, baselineCaption: _baselineCaption, ...wire } = baseline;
    store.discardDraft(baseline.id);
    store.ingestBackendOverlay(
      overlayWireToData({
        ...wire,
        corners: baselineCorners ?? [],
      }),
    );
    useImageStore().applyOwnRequests(baseline.id, [ownRequest(baseline.id, "caption", null)]);
    const submitted = store.getOverlayById(baseline.id)!;
    expect(store.getOverlayById(baseline.id)?.caption).toBeNull();
    expect(store.getOverlayById(baseline.id)?.showApprovedPosition).toBe(false);
    expect(hasOpenChangeRequest(submitted)).toBe(true);
    expect(isOverlayUnsaved(baseline)).toBe(false);
    expect(getProjectImageEdits("project-1")).toEqual([]);

    store.ingestBackendOverlay(baseline);
    expect(store.getOverlayById(baseline.id)?.caption).toBeNull();
  });
  test("a corners-only proposal leaves the caption at its baseline", () => {
    const store = useOverlayStore();
    const baseline = makeBackendOverlay("Server caption");
    store.ingestBackendOverlay(baseline);
    useImageStore().applyOwnRequests(baseline.id, [
      ownRequest(baseline.id, "corners", baseline.baselineCorners),
    ]);
    expect(store.getOverlayById(baseline.id)?.caption).toBe("Server caption");
    expect(isOverlayUnsaved(baseline)).toBe(false);
  });
  test.each([false, true])(
    "undo preserves the approved-position choice: %s",
    (showApprovedPosition) => {
      authenticateTestUser();
      useUiStore().selectTab("contribute");
      const store = useOverlayStore();
      const baseline = makeBackendOverlay("Server caption");
      const approved = baseline.baselineCorners;
      const suggested = mapQuad(approved, (c) => ({ ...c, lat: c.lat + 1 }));
      store.ingestBackendOverlay(baseline);
      useImageStore().applyOwnRequests(baseline.id, [
        ownRequest(baseline.id, "corners", suggested),
      ]);
      store.comparePosition(baseline.id, showApprovedPosition);
      const resting = showApprovedPosition ? approved : suggested;
      const moved = mapQuad(resting, (c) => ({ ...c, lng: c.lng + 1 }));

      store.commitOverlayEdit(baseline.id, moved);
      expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(moved);
      expect(isOverlayUnsaved(baseline)).toBe(true);
      store.stepHistory(baseline.id, "undo");
      expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(resting);
      expect(store.getOverlayById(baseline.id)?.showApprovedPosition).toBe(showApprovedPosition);
      expect(isOverlayUnsaved(baseline)).toBe(false);
      store.stepHistory(baseline.id, "redo");
      expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(moved);

      // Returning to the seed keeps undo useful without making the submission dirty.
      store.commitOverlayEdit(baseline.id, resting);
      expect(isOverlayUnsaved(baseline)).toBe(false);
    },
  );
  test("crop undo/redo restores image URLs and corners, including a new edit after undo", () => {
    authenticateTestUser();
    useUiStore().selectTab("contribute");
    const store = useOverlayStore();
    const local = makeLocalOverlay("local-overlay", "project-1");
    store.addLocalOverlay(local);
    const cropped = mapQuad(local.baselineCorners, (c) => ({ ...c, lat: c.lat + 0.1 }));
    const image = {
      imageUrl: "data:image/webp;base64,cropped",
      cropRect: { u0: 0, u1: 1, v0: 0.1, v1: 1 },
    };
    store.commitOverlayEdit(local.id, cropped, image);
    store.commitOverlayEdit(local.id, cropped, { ...image, cropRect: { ...image.cropRect } });
    expect(store.getOverlayById(local.id)?.history?.size).toBe(2);
    expect(store.getOverlayById(local.id)?.imageUrl).toBe(image.imageUrl);
    expect(resolveOverlayCorners(store.getOverlayById(local.id)!)).toEqual(cropped);
    store.stepHistory(local.id, "undo");
    expect(store.getOverlayById(local.id)?.imageUrl).toBe(local.imageUrl);
    expect(resolveOverlayCorners(store.getOverlayById(local.id)!)).toEqual(local.baselineCorners);
    store.stepHistory(local.id, "redo");
    expect(store.getOverlayById(local.id)?.imageUrl).toBe(image.imageUrl);

    const replacement = "data:image/webp;base64,replacement";
    store.commitOverlayEdit(local.id, cropped, { imageUrl: replacement });
    const replaced = store.getOverlayById(local.id);
    expect(replaced?.history?.current).toEqual({ corners: cropped, imageUrl: replacement });
    store.stepHistory(local.id, "undo");
    expect(store.getOverlayById(local.id)?.history?.current.cropRect).toEqual(image.cropRect);

    store.stepHistory(local.id, "undo");
    store.commitOverlayEdit(local.id, cropped);
    expect(store.getOverlayById(local.id)?.imageUrl).toBe(local.imageUrl);
    expect(store.getOverlayById(local.id)?.history?.canRedo).toBeFalse();
    expect(store.getOverlayById(local.id)?.history?.current.cropRect).toBeUndefined();
    store.commitOverlayEdit(local.id, cropped, image);
    store.resetHistoryBaseline(local.id);
    expect(store.getOverlayById(local.id)?.imageUrl).toBe(local.imageUrl);
    expect(resolveOverlayCorners(store.getOverlayById(local.id)!)).toEqual(local.baselineCorners);
  });
  test.each([undefined, "Local caption"])(
    "clears a caption removal proposal while preserving a subsequent edit: %s",
    (localCaption) => {
      const store = useOverlayStore();
      const baseline = makeBackendOverlay("Server caption");
      store.ingestBackendOverlay(baseline);
      useImageStore().applyOwnRequests(baseline.id, [ownRequest(baseline.id, "caption", null)]);
      if (localCaption !== undefined) {
        store.setCaption(baseline.id, localCaption);
      }
      useImageStore().removeOwnRequests([ownRequest(baseline.id, "caption", null).id]);
      const overlay = store.getOverlayById(baseline.id);
      expect(overlay?.ownProposal).toBeUndefined();
      expect(overlay?.caption).toBe(localCaption ?? baseline.caption);
      expect(overlay?.showApprovedPosition).toBe(false);
      expect(isOverlayUnsaved(baseline)).toBe(localCaption !== undefined);
    },
  );
  test("keeps moderation geometry previews separate from the user's own proposal", () => {
    authenticateTestUser("admin");
    const store = useOverlayStore();
    const ui = useUiStore();
    const baseline = makeBackendOverlay("Server caption");
    const ownCorners = mapQuad(makeTileOverlay("own").baselineCorners, (c) => ({
      lat: c.lat + 1,
      lng: c.lng,
    }));
    const foreignCorners = mapQuad(ownCorners, (c) => ({ lat: c.lat + 1, lng: c.lng }));
    store.ingestBackendOverlay(baseline);
    useImageStore().applyOwnRequests(baseline.id, [
      ownRequest(baseline.id, "corners", ownCorners),
      ownRequest(baseline.id, "caption", null),
    ]);
    const overlay = store.getOverlayById(baseline.id)!;
    ui.selectTab("contribute");
    expect(resolveOverlayCorners(overlay)).toEqual(ownCorners);
    expect(getDraftRestingCorners(overlay)).toEqual(ownCorners);
    expect(getDraftRestingCorners({ ...overlay, showApprovedPosition: true })).toEqual(
      baseline.baselineCorners,
    );

    useModerationStore().setModerationData({
      overlaysById: {},
      changeRequests: [
        {
          id: "foreign-change",
          entityType: "overlay",
          entityId: baseline.id,
          fieldName: "corners",
          oldValue: baseline.baselineCorners,
          newValue: foreignCorners,
          changeReason: null,
          status: "pending",
          requestedBy: "another-user",
          requestedByUsername: "another-user",
          requestedByReportCount: 0,
          createdAt: new Date(0),
          hasConflict: false,
        },
      ],
    });
    useFocusStore().setSelectionTarget({
      kind: "overlay",
      overlayId: baseline.id,
      projectId: baseline.projectId,
    });
    useModerationStore().previewIntent = { changeId: "foreign-change", side: "suggested" };
    ui.selectTab("moderation");
    expect(resolveOverlayCorners(overlay)).toEqual(foreignCorners);
    ui.selectTab("explore");
    expect(resolveOverlayCorners(overlay)).toEqual(baseline.baselineCorners);
    ui.selectTab("contribute");
    expect(resolveOverlayCorners(overlay)).toEqual(ownCorners);
    expect(store.getOverlayById(baseline.id)?.ownProposal).toEqual({
      corners: ownCorners,
      caption: null,
    });
  });
  test("projects local overlay edits into contribution rows without dropping list metadata", () => {
    authenticateTestUser();
    const projectStore = useProjectStore();
    const overlayStore = useOverlayStore();
    const contributionStore = useContributionStore();
    projectStore.upsertProjectSummary(makePersistedProject("Project", "Description"));

    const pending = {
      ...makePanelOverlay("overlay-1", "project-1"),
      authorApprovedCount: 7,
      authorRejectedCount: 2,
    };
    const render = {
      ...makePanelOverlay("render-1", "project-1"),
      kind: "render" as const,
      status: "approved" as const,
    };
    const rejected = {
      ...makePanelOverlay("rejected-1", "project-1"),
      status: "rejected" as const,
      replacedByOverlayId: "replacement-1",
    };
    contributionStore.applyImageUpdates({
      "overlay-1": pending,
      "render-1": render,
      "rejected-1": rejected,
    });

    overlayStore.ingestBackendOverlay({
      ...makeBackendOverlay("Server caption"),
      status: "pending",
    });
    overlayStore.setCaption("overlay-1", "Local caption");
    overlayStore.commitOverlayEdit("overlay-1", makeTileOverlay("preview").baselineCorners, {
      imageUrl: "data:image/webp;base64,local-preview",
    });
    overlayStore.addLocalOverlay(makeLocalOverlay("local-overlay", "project-1"));

    const contributions = useUserContributions();
    expect(contributions.value.drafts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "overlay-1",
          label: "Local caption",
          thumbnail: "data:image/webp;base64,local-preview",
        }),
        expect.objectContaining({ id: "local-overlay" }),
      ]),
    );
    // Both rows carry the same timestamp, so the history order between them is unspecified.
    expect(
      contributions.value.history
        .map(function imageId(image) {
          return image.id;
        })
        .toSorted(),
    ).toEqual(["rejected-1", "render-1"]);
    expect(contributions.value.pending).toEqual([]);
  });

  test("keeps unrelated map selections out of personal contributions", () => {
    authenticateTestUser();
    const projectStore = useProjectStore();
    const overlayStore = useOverlayStore();
    const focusStore = useFocusStore();
    const externalProject = {
      ...makePersistedProject("External", "Description"),
      id: "external-project",
      ownerId: "another-user",
    };
    projectStore.upsertProjectSummary(externalProject);
    overlayStore.replaceTileOverlays(
      new Map([["external-overlay", makeTileOverlay("external-overlay", "external-project")]]),
    );
    focusStore.setSelectionTarget({ kind: "project", projectId: "external-project" });

    const contributions = useUserContributions();
    expect(contributions.value).toEqual({ drafts: [], pending: [], history: [] });
  });

  test("lists a staged render after its project is deselected", function stagedRenderContribution() {
    authenticateTestUser();
    const project = makePersistedProject("Project with a local render", "Description");
    useProjectStore().upsertProjectSummary(project);
    const contributions = useUserContributions();
    expect(contributions.value.drafts).toEqual([]);

    const submission = useSubmissionStore();
    const previewUrl = "data:image/webp;base64,preview";
    submission.setStagedRender(project.id, { file: new File([], "render.webp"), previewUrl });
    expect(contributions.value.drafts.map((entry) => entry.id)).toEqual([project.id]);
    expect(contributions.value.drafts[0]?.thumbnail).toBe(previewUrl);
    submission.clearStagedRender(project.id);
    expect(contributions.value.drafts).toEqual([]);
  });
}

function moderationStateOwnership() {
  test("shows only pending images and images with pending edits", () => {
    const store = useModerationStore();
    const upload = makePanelOverlay("upload", "project-1");
    const edit = { ...makePanelOverlay("edit", "project-1"), status: "approved" as const };
    const sibling = { ...edit, id: "sibling" };
    const change = {
      id: "caption-change",
      entityId: edit.id,
      entityType: "overlay",
      fieldName: "caption",
      oldValue: "Old",
      newValue: "New",
      status: "pending",
      changeReason: null,
      requestedBy: "user-1",
      requestedByUsername: "user",
      requestedByReportCount: 0,
      createdAt: new Date(0),
      hasConflict: false,
    } satisfies PendingChangeRequest;
    const competing = {
      ...change,
      id: "competing",
      requestedBy: "user-2",
      newValue: "Alternative",
    };
    store.setModerationData({
      overlaysById: { upload, edit, sibling },
      changeRequests: [
        change,
        { ...change, id: "resolved", entityId: sibling.id, status: "rejected" },
        competing,
      ],
    });
    expect(store.reviewImages).toEqual([
      { image: upload, changes: [] },
      { image: edit, changes: [change, competing] },
    ]);
  });
}

beforeEach(activateFreshPinia);
describe("project state ownership", projectStateOwnership);
describe("overlay state ownership", overlayStateOwnership);
describe("moderation state ownership", moderationStateOwnership);

test("opens Add image in Explore and starts replacement from an open image editor", function addImageEditor() {
  const ui = useUiStore();
  const target = { type: "upload", projectId: "project-1", step: "choose" } as const;
  expect(ui.openImageUpload(target)).toBe(false);

  authenticateTestUser();
  expect(ui.openImageUpload({ ...target, step: "overlay", replacesOverlayId: "overlay-1" })).toBe(
    false,
  );
  expect(ui.openImageUpload(target)).toBe(true);
  expect(ui.editor).toEqual(target);
  expect(ui.activeTab).toBe("explore");
  expect(ui.mapMode).toBe("view");
  ui.selectTab("filter");
  expect(ui.editor).toBeNull();

  ui.selectTab("explore");
  expect(ui.openOverlayEditor("overlay-1")).toBe(true);
  expect(ui.openImageUpload({ ...target, step: "overlay", replacesOverlayId: "overlay-1" })).toBe(
    true,
  );
  expect(ui.mapMode).toBe("view");
  ui.closeEditor();

  ui.openOsmEditor(123);
  expect(ui.openImageUpload(target)).toBe(false);
  expect(ui.osmEditorOpen).toBe(true);
});

test.each(["explore", "contribute"] as const)(
  "selecting %s closes image editors and preserves drafts",
  (tab) => {
    authenticateTestUser();
    const ui = useUiStore();
    const focus = useFocusStore();
    const overlays = useOverlayStore();
    const first = makeLocalOverlay("first", "project-1");
    const second = makeLocalOverlay("second", "project-1");
    for (const image of [first, second]) {
      overlays.addLocalOverlay(image);
      focus.setSelectionTarget({ kind: "overlay", overlayId: image.id, projectId: "project-1" });
      expect(ui.openOverlayEditor(image.id)).toBe(true);
      overlays.setCaption(image.id, image.id);
    }
    expect(ui.overlayEditors.size).toBe(2);
    expect(ui.mapMode).toBe("view");

    expect(ui.selectTab(tab)).toBe(true);
    expect(ui.overlayEditors.size).toBe(0);
    expect(ui.editingOverlayId).toBeNull();
    expect(ui.mapMode).toBe(tab === "explore" ? "view" : "contributions");
    expect(overlays.getOverlayById(first.id)?.caption).toBe(first.id);
    expect(overlays.getOverlayById(second.id)?.caption).toBe(second.id);
  },
);

test("changing projects closes the previous image editors and keeps a newly opened editor", () => {
  authenticateTestUser();
  const ui = useUiStore();
  const focus = useFocusStore();
  const overlays = useOverlayStore();
  const first = makeLocalOverlay("first", "project-1");
  const next = makeLocalOverlay("next", "project-2");
  overlays.addLocalOverlay(first);
  overlays.addLocalOverlay(next);
  const firstSelection = { kind: "overlay", overlayId: first.id, projectId: "project-1" } as const;

  focus.setSelectionTarget(firstSelection);
  ui.openOverlayEditor(first.id);
  focus.setSelectionTarget({ kind: "project", projectId: firstSelection.projectId });
  expect(ui.overlayEditors.has(first.id)).toBe(true);

  focus.setSelectionTarget({ kind: "project", projectId: "project-2" });
  expect(ui.overlayEditors.size).toBe(0);
  expect(ui.mapMode).toBe("view");
  expect(overlays.getOverlayById(first.id)?.history).toBeUndefined();

  focus.setSelectionTarget(firstSelection);
  ui.openOverlayEditor(first.id);
  expect(ui.openOverlayEditor(next.id)).toBe(true);
  focus.setSelectionTarget({ kind: "overlay", overlayId: next.id, projectId: "project-2" });
  expect([...ui.overlayEditors.keys()]).toEqual([next.id]);
  expect(ui.editingOverlayId).toBe(next.id);
});

test("Explore shows proposed positions only for open images and preserves edits on close", () => {
  authenticateTestUser();
  const store = useOverlayStore();
  const ui = useUiStore();
  const baseline = makeBackendOverlay("Published");
  const published = baseline.baselineCorners;
  const proposed = mapQuad(published, (corner) => ({ ...corner, lng: corner.lng + 3 }));
  const edited = mapQuad(published, (corner) => ({ ...corner, lng: corner.lng + 2 }));
  store.ingestBackendOverlay({
    ...baseline,
    id: "unrelated",
    projectId: "project-2",
  });
  useImageStore().applyOwnRequests("unrelated", [ownRequest("unrelated", "corners", proposed)]);
  const unrelated = store.getOverlayById("unrelated")!;
  store.ingestBackendOverlay(baseline);
  useImageStore().applyOwnRequests(baseline.id, [ownRequest(baseline.id, "corners", proposed)]);
  ui.openOverlayEditor(baseline.id);
  expect(ui.mapMode).toBe("view");
  expect(resolveOverlayCorners(unrelated)).toEqual(published);
  expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(proposed);

  store.comparePosition(baseline.id, true);
  ui.closeOverlayEditor(baseline.id);
  ui.openOverlayEditor(baseline.id);
  expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(proposed);

  store.comparePosition(baseline.id, true);
  store.commitOverlayEdit(baseline.id, edited);
  ui.closeOverlayEditor(baseline.id);
  expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(published);
  ui.openOverlayEditor(baseline.id);
  expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(edited);
  store.stepHistory(baseline.id, "undo");
  expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(published);

  ui.closeOverlayEditor(baseline.id);
  ui.openOverlayEditor(baseline.id);
  store.stepHistory(baseline.id, "redo");
  expect(resolveOverlayCorners(store.getOverlayById(baseline.id)!)).toEqual(edited);

  ui.selectTab("contribute");
  expect(resolveOverlayCorners(unrelated)).toEqual(proposed);
});

test.each<{ query: LocationQuery; wayId: number | null; locateOnOpen: boolean }>([
  { query: { "osm-edit": "123", "osm-frame": "0" }, wayId: 123, locateOnOpen: false },
  { query: { "osm-edit": "123", "osm-frame": "1" }, wayId: 123, locateOnOpen: true },
  { query: { "osm-edit": "123", "osm-return": "osm" }, wayId: 123, locateOnOpen: false },
  { query: { "osm-edit": "123" }, wayId: 123, locateOnOpen: true },
  { query: { "osm-edit": null }, wayId: null, locateOnOpen: false },
])("restores an OSM editor in Contribute from $query", ({ query, wayId, locateOnOpen }) => {
  const ui = useUiStore();
  const feed = useLatestContributionsStore();
  restoreOsmEditor(query);
  expect(ui.activeTab).toBe("contribute");
  expect(ui.editor).toEqual({ type: "osm", wayId, locateOnOpen });
  expect(feed.isOsmIncluded).toBe(false);
});

test("edits a selected overlay's OSM project in Contribute and returns to the selection", function osmEditorTab() {
  const ui = useUiStore();
  const focus = useFocusStore();
  const selection = { kind: "overlay", overlayId: "overlay-1", projectId: "project-1" } as const;
  focus.setSelectionTarget(selection);
  ui.openOsmEditor(123);
  expect(ui.activeTab).toBe("contribute");
  expect(ui.editor).toEqual({ type: "osm", wayId: 123, locateOnOpen: false });
  expect(ui.mapMode).toBe("view");

  let unsaved = false;
  const mayClose = mock(() => false);
  const unguard = ui.registerOsmEditorGuard({ mayClose, hasUnsavedWork: () => unsaved });
  expect(ui.hasUnsavedOsmWork()).toBe(false);
  unsaved = true;
  expect(ui.hasUnsavedOsmWork()).toBe(true);
  expect(mayClose).not.toHaveBeenCalled();

  expect(ui.selectTab("explore")).toBe(false);
  expect(ui.closeEditor()).toBe(false);
  expect(ui.closeOsmEditor()).toBe(false);
  expect(ui.osmEditorOpen).toBe(true);

  unguard();
  expect(ui.hasUnsavedOsmWork()).toBe(false);
  expect(ui.closeOsmEditor()).toBe(true);
  expect(ui.activeTab).toBe("contribute");
  expect(focus.selection).toEqual(selection);
  expect(ui.editor).toBeNull();
});

test("one contribution read feeds the sidebar, map placement and editor proposal", async () => {
  authenticateTestUser();
  useUiStore().selectTab("contribute");
  const project = {
    ...makePersistedProject("Project", "Description"),
    boundaryPath: [{ name: "Paris", nameEn: null, names: null, adminLevel: 8 }],
  };
  const overlay = {
    ...makePanelOverlay("overlay-1", project.id),
    status: "approved" as const,
    authorId: "another-user",
  };
  const validChange = {
    id: "caption-change",
    entityType: "overlay",
    entityId: overlay.id,
    fieldName: "caption",
    oldValue: null,
    newValue: "New caption",
    changeReason: null,
    status: "pending",
    requestedBy: "user-1",
    requestedByUsername: "user",
    requestedByReportCount: 0,
    createdAt: new Date(0),
    hasConflict: false,
  } satisfies PendingChangeRequest;
  const data = superjson.serialize({
    projectsById: { [project.id]: project },
    imagesById: {
      [overlay.id]: {
        ...overlay,
        requests: [validChange],
        placement: {
          corners: makeTileOverlay(overlay.id).baselineCorners,
          createdAt: new Date(0),
          centroid: { lat: 0.5, lng: 0.5 },
          ownPending: false,
        },
      },
    },
  });
  const reviewed = {
    ...overlay,
    status: "approved",
    version: 2,
    placement: {
      corners: makeTileOverlay(overlay.id).baselineCorners,
      createdAt: new Date(0),
      centroid: { lat: 0.5, lng: 0.5 },
      ownPending: false,
    },
    lastReview: "approved",
    caption: "New caption",
  };
  const fetchSpy = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json([{ result: { data } }]))
    .mockResolvedValueOnce(
      Response.json([
        {
          result: {
            data: superjson.serialize({
              projectsById: { [project.id]: project },
              imagesById: { [overlay.id]: reviewed },
            }),
          },
        },
      ]),
    );
  try {
    await useContributionStore().refresh();
    const contributions = useUserContributions();
    expect(contributions.value.pending).toMatchObject([{ id: overlay.id, projectId: project.id }]);
    expect(useImageStore().getOwnRequestsForImage(overlay.id)).toEqual([validChange]);
    expect(useContributionStore().mapOverlayIds).toEqual([overlay.id]);
    expect(useModerationStore().mapSession).toBeNull();
    expect(useProjectStore().getProjectById(project.id)?.boundaryPath).toEqual(
      project.boundaryPath,
    );
    expect(useOverlayStore().getOverlayById(overlay.id)?.ownProposal).toEqual({
      caption: "New caption",
    });

    useOverlayStore().setCaption(overlay.id, "Next edit");
    useImageStore().removeOwnRequests([validChange.id]);
    expect(useContributionStore().mapOverlayIds).toEqual([]);
    await useContributionStore().refresh();
    expect(useContributionStore().mapOverlayIds).toEqual([]);
    expect(useOverlayStore().getOverlayById(overlay.id)).toMatchObject({
      baselineCaption: "New caption",
      caption: "Next edit",
      ownProposal: undefined,
    });
    expect(contributions.value.drafts).toMatchObject([{ id: overlay.id, label: "Next edit" }]);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("a fresh application does not inherit submission drafts, locks, or map membership", () => {
  const submission = useSubmissionStore();
  const contributions = useContributionStore();
  const image = makePanelOverlay("overlay-1", "project-1");
  submission.pendingSubmission = { projectId: "project-1", entityName: "Draft" };
  submission.setStagedRender("project-1", {
    file: new File(["image"], "render.png", { type: "image/png" }),
    previewUrl: "data:image/png;base64,aW1hZ2U=",
  });
  submission.beginSubmission();
  contributions.applyImageUpdates({ [image.id]: image });

  const fresh = createPinia();
  const freshSubmission = useSubmissionStore(fresh);
  expect(freshSubmission.pendingSubmission).toBeNull();
  expect(freshSubmission.isSubmitting).toBeFalse();
  expect(freshSubmission.stagedRenders.size).toBe(0);
  expect(useContributionStore(fresh).entries).toEqual([]);
  // Creating another application must not clear work in the original one either.
  expect(submission.stagedRenders.has("project-1")).toBeTrue();
  expect(contributions.entries).toMatchObject([{ id: image.id, status: image.status }]);
});
