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
import { useModeration } from "@/composables/moderation/useModeration";
import { restoreOsmEditor } from "@/services/core/osmEditorNavigation";
import { projectFixture } from "@/testUtils/projectFixture";
import { getProjectImageEdits, isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { deleteOverlayDirect } from "@/services/entity/entityRemoval";
import { deleteChangeRequest } from "@/services/changes/changeRequests";
import { hasOpenChangeRequest } from "@/services/overlay/positionState";
import { displayedCaption, resolveOverlayCorners } from "@/services/overlay/data";
import type {
  ServerImage,
  ContributionImageEntry,
  MapUpload,
  PendingChangeRequest,
  Project,
  PublicPlacement,
} from "@/types/index";

function makePersistedProject(name: string, description: string): Project {
  return projectFixture({ id: "project-1", name, externalProperties: { description } });
}

function makeBackendOverlay(
  caption: string,
): Extract<ServerImage, { kind: "map" }> & { corners: Quad } {
  return {
    id: "overlay-1",
    kind: "map",
    version: 1,
    filename: "overlay.webp",
    caption,
    authorId: "user-1",
    projectId: "project-1",
    replacesOverlayId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    corners: [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 1 },
      { lat: 1, lng: 0 },
    ],
    status: "approved",
  };
}

function makeTileOverlay(id: string, projectId = "project-1"): PublicPlacement & { corners: Quad } {
  return {
    id,
    filename: `${id}.webp`,
    caption: id,
    version: 0,
    projectId,
    corners: [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 1 },
      { lat: 1, lng: 0 },
    ],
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
      ? { fieldName, oldValue: makeTileOverlay(entityId).corners, newValue }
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
  const data = makeBackendOverlay(caption);
  return Response.json([
    {
      result: {
        data: superjson.serialize({
          ...data,
          id: ownRequests[0]?.entityId ?? data.id,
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
    useImageStore().ingest(makeBackendOverlay("New receipt"));
    pending.resolve(overlayResponse("Old response"));
    expect((await first)?.caption).toBe("New receipt");
    expect((await second)?.caption).toBe("New receipt");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
  }
});

test.each(["restore", "switch"] as const)(
  "overlay detail while accounts change (%s)",
  async (action) => {
    const auth = useAuthStore();
    if (action === "switch") authenticateTestUser();
    const request = spyOn(globalThis, "fetch").mockImplementationOnce(
      Object.assign(
        async () => {
          if (action === "restore") authenticateTestUser();
          else auth.user = { ...auth.user!, id: "user-2" };
          return overlayResponse("Published");
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    try {
      const result = await useOverlayStore().loadOverlay("overlay-1");
      expect(request).toHaveBeenCalledTimes(1);
      if (action === "restore") expect(result?.caption).toBe("Published");
      else expect(result).toBeNull();
      expect(useContributionStore().hasDetail("overlay-1", 1)).toBe(action === "restore");
    } finally {
      request.mockRestore();
    }
  },
);

test("a newer tile replaces an older detail without keeping detail fields from the old version", async () => {
  const store = useOverlayStore();
  const baseline = makeBackendOverlay("Old publication");
  useImageStore().ingest(baseline);
  const placement = {
    ...makeTileOverlay(baseline.id),
    version: 2,
    caption: "New publication",
  };
  store.replaceTileOverlays(new Map([[placement.id, placement]]));
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
    overlayResponse("Old publication"),
  );
  try {
    const overlay = await store.loadOverlay(baseline.id);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(overlay).toMatchObject({ version: 2, caption: "New publication" });
    expect(overlay).not.toHaveProperty("replacesOverlayId");
    expect(overlay).toMatchObject({ authorId: baseline.authorId });
  } finally {
    fetchSpy.mockRestore();
  }
});

test("an equal-version tile does not discard a detail refresh", async () => {
  const store = useOverlayStore();
  const baseline = { ...makeBackendOverlay("Published"), replacesOverlayId: "stale-link" };
  useImageStore().ingest(baseline);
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
    expect(store.caption((await store.loadOverlay(request.entityId))!)).toBe("Proposed");
    expect(useContributionStore().getOwnRequestsForImage(request.entityId)).toEqual([request]);
    expect((await store.loadOverlay(request.entityId, true))?.caption).toBe("Published");
    expect(useContributionStore().getOwnRequestsForImage(request.entityId)).toEqual([]);
    expect(useContributionStore().getOwnRequestsForImage(other.entityId)).toEqual([other]);
    expect(useModerationStore().mapOverlayIds).toEqual([]);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("withdrawing a caption suggestion leaves the published overlay in place", async () => {
  authenticateTestUser();
  const overlays = useOverlayStore();
  const image = makeBackendOverlay("Published");
  const proposal = ownRequest(image.id, "caption", "Suggested caption");
  useImageStore().ingest(image);
  useContributionStore().applyOwnRequests(image.id, [proposal]);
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
    expect(overlays.getMapImage(image.id)).toMatchObject({
      status: "approved",
      caption: "Published",
      filename: image.filename,
    });
    expect(overlays.caption(image)).toBe("Draft caption");
    expect(useContributionStore().getOwnProposal(image.id)).toBeUndefined();
    overlays.discardDraft(image.id);
    expect(overlays.getMapImage(image.id)?.caption).toBe("Published");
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
    expect(store.getMapImage("overlay-1")).toBeNull();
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
    createdAt: new Date(0),
    replacesOverlayId: null,
    rejectionReason: null,
    updatedAt: new Date(0),
    requests: [],
    corners: makeTileOverlay(id).corners,
  };
}

test("deleting a pending upload removes its row even if the contribution list does not refresh", async () => {
  authenticateTestUser();
  const image = makePanelOverlay("overlay-1", "project-1");
  const contributions = useContributionStore();
  contributions.applyImageUpdates({ [image.id]: image });
  const overlays = useOverlayStore();
  useImageStore().ingest({ ...makeBackendOverlay("Pending"), status: "pending" });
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
    expect(overlays.getMapImage(image.id)).toBeNull();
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

function makeLocalOverlay(id: string, projectId: string): MapUpload {
  return {
    id,
    projectId,
    caption: id,
    status: "draft",
    kind: "map",
    file: new File([id], id + ".webp"),
    corners: makeTileOverlay(id).corners,
    imageUrl: "data:image/webp;base64," + id,
  };
}

function activateFreshPinia() {
  setActivePinia(createPinia());
}

test("reverting a caption releases the edit without losing redo", () => {
  const store = useOverlayStore();
  const image = makeBackendOverlay("Published");
  useImageStore().ingest(image);
  store.setCaption(image.id, "Edited");
  store.setCaption(image.id, image.caption);
  expect(store.draftIds).toEqual([]);
  store.commitOverlayEdit(
    image.id,
    mapQuad(image.corners, (c) => ({ ...c, lng: c.lng + 1 })),
  );
  store.stepHistory(image.id, "undo");
  store.setCaption(image.id, "Edited");
  store.setCaption(image.id, image.caption);
  expect(store.history(image.id)?.canRedo).toBeTrue();
  expect(isOverlayUnsaved(image)).toBeFalse();
});

test("editing a caption keeps other overlays and their history snapshots stable", () => {
  const store = useOverlayStore();
  const first = makeLocalOverlay("first", "project-1");
  const second = makeLocalOverlay("second", "project-1");
  store.addLocalOverlay(first);
  store.addLocalOverlay(second);
  const untouched = store.getMapImage(second.id);
  store.setCaption(first.id, "Edited");
  const after = store.getMapImage(second.id);
  expect(after?.caption).toBe(untouched?.caption);
  expect(after).toBe(untouched);
  expect(store.caption(first)).toBe("Edited");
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
  expect(useOverlayStore().getMapImage(image.id)?.corners).toEqual(image.corners);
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
  const tileOverlay = store.getMapImage("tile-1");
  expect(tileOverlay?.caption).toBe("tile-1");
  expect("updatedAt" in (tileOverlay ?? {})).toBe(false);
  expect("authorId" in (tileOverlay ?? {})).toBe(false);
  expect(tileOverlay).toMatchObject({ version: 0 });
  expect("replacesOverlayId" in (tileOverlay ?? {})).toBe(false);
  const updated = {
    ...first,
    version: 2,
    caption: "Updated caption",
    corners: mapQuad(first.corners, (corner) => ({ ...corner, lng: corner.lng + 2 })),
  };
  store.replaceTileOverlays(new Map([[first.id, updated]]));
  store.replaceTileOverlays(new Map([[first.id, { ...first, version: 1 }]]));

  store.replaceTileOverlays(new Map([["tile-2", makeTileOverlay("tile-2")]]));
  expect(store.tileOverlayIds.has(first.id)).toBeFalse();
  expect(store.getMapImage(first.id)).toMatchObject({
    caption: updated.caption,
    corners: updated.corners,
    version: 2,
  });
  expect(store.getMapImage("tile-2")).not.toBeNull();

  focus.setSelectionTarget(null);
  store.replaceTileOverlays(new Map([[first.id, { ...first, version: 1 }]]));
  expect(store.getMapImage(first.id)?.caption).toBe(updated.caption);
}

function overlayDraftTest() {
  const store = useOverlayStore();
  useImageStore().ingest(makeBackendOverlay("Server caption"));
  store.setCaption("overlay-1", "Draft caption");
  useImageStore().ingest({ ...makeBackendOverlay("Fresh server caption"), version: 2 });

  expect(useImageStore().getServerOverlay("overlay-1")?.caption).toBe("Fresh server caption");
  expect(store.caption(store.getMapImage("overlay-1")!)).toBe("Draft caption");

  store.discardDraft("overlay-1");
  useImageStore().ingest({ ...makeBackendOverlay("Submitted caption"), version: 3 });
  expect(store.draftIds).not.toContain("overlay-1");
  expect(store.getMapImage("overlay-1")?.caption).toBe("Submitted caption");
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
    useImageStore().ingest(baseline);
    store.setCaption(baseline.id, null);
    expect(isOverlayUnsaved(baseline)).toBe(true);

    store.discardDraft(baseline.id);
    useImageStore().ingest(baseline);
    useContributionStore().applyOwnRequests(baseline.id, [
      ownRequest(baseline.id, "caption", null),
    ]);
    const submitted = store.getMapImage(baseline.id)!;
    expect(store.caption(baseline)).toBeNull();
    expect(store.showsApproved(baseline.id)).toBe(false);
    expect(hasOpenChangeRequest(submitted)).toBe(true);
    expect(isOverlayUnsaved(baseline)).toBe(false);
    expect(getProjectImageEdits("project-1")).toEqual([]);

    useImageStore().ingest(baseline);
    expect(store.caption(baseline)).toBeNull();
  });
  test("a corners-only proposal leaves the caption at its baseline", () => {
    const store = useOverlayStore();
    const baseline = makeBackendOverlay("Server caption");
    useImageStore().ingest(baseline);
    useContributionStore().applyOwnRequests(baseline.id, [
      ownRequest(baseline.id, "corners", baseline.corners),
    ]);
    expect(store.caption(baseline)).toBe("Server caption");
    expect(isOverlayUnsaved(baseline)).toBe(false);
  });
  test.each([false, true])(
    "undo preserves the approved-position choice: %s",
    (showApprovedPosition) => {
      authenticateTestUser();
      useUiStore().selectTab("contribute");
      const store = useOverlayStore();
      const baseline = makeBackendOverlay("Server caption");
      const approved = baseline.corners;
      const suggested = mapQuad(approved, (c) => ({ ...c, lat: c.lat + 1 }));
      useImageStore().ingest(baseline);
      useContributionStore().applyOwnRequests(baseline.id, [
        ownRequest(baseline.id, "corners", suggested),
      ]);
      store.comparePosition(baseline.id, showApprovedPosition);
      const resting = showApprovedPosition ? approved : suggested;
      const moved = mapQuad(resting, (c) => ({ ...c, lng: c.lng + 1 }));

      store.commitOverlayEdit(baseline.id, moved);
      expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(moved);
      expect(isOverlayUnsaved(baseline)).toBe(true);
      store.stepHistory(baseline.id, "undo");
      expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(resting);
      expect(store.showsApproved(baseline.id)).toBe(showApprovedPosition);
      expect(isOverlayUnsaved(baseline)).toBe(false);
      store.stepHistory(baseline.id, "redo");
      expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(moved);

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
    const cropped = mapQuad(local.corners, (c) => ({ ...c, lat: c.lat + 0.1 }));
    const image = {
      imageUrl: "data:image/webp;base64,cropped",
      cropRect: { u0: 0, u1: 1, v0: 0.1, v1: 1 },
    };
    store.commitOverlayEdit(local.id, cropped, image);
    store.commitOverlayEdit(local.id, cropped, { ...image, cropRect: { ...image.cropRect } });
    expect(store.history(local.id)?.size).toBe(2);
    expect(store.imageUrl(local)).toBe(image.imageUrl);
    expect(resolveOverlayCorners(store.getMapImage(local.id)!)).toEqual(cropped);
    store.stepHistory(local.id, "undo");
    expect(store.imageUrl(local)).toBe(local.imageUrl);
    expect(resolveOverlayCorners(store.getMapImage(local.id)!)).toEqual(local.corners);
    store.stepHistory(local.id, "redo");
    expect(store.imageUrl(local)).toBe(image.imageUrl);

    const replacement = "data:image/webp;base64,replacement";
    store.commitOverlayEdit(local.id, cropped, { imageUrl: replacement });
    expect(store.history(local.id)?.current).toEqual({ corners: cropped, imageUrl: replacement });
    store.stepHistory(local.id, "undo");
    expect(store.history(local.id)?.current.cropRect).toEqual(image.cropRect);

    store.stepHistory(local.id, "undo");
    store.commitOverlayEdit(local.id, cropped);
    expect(store.imageUrl(local)).toBe(local.imageUrl);
    expect(store.history(local.id)?.canRedo).toBeFalse();
    expect(store.history(local.id)?.current.cropRect).toBeUndefined();
    store.commitOverlayEdit(local.id, cropped, image);
    store.resetHistoryBaseline(local.id);
    expect(store.imageUrl(local)).toBe(local.imageUrl);
    expect(resolveOverlayCorners(store.getMapImage(local.id)!)).toEqual(local.corners);
  });
  test.each([undefined, "Local caption"])(
    "clears a caption removal proposal while preserving a subsequent edit: %s",
    (localCaption) => {
      const store = useOverlayStore();
      const baseline = makeBackendOverlay("Server caption");
      useImageStore().ingest(baseline);
      useContributionStore().applyOwnRequests(baseline.id, [
        ownRequest(baseline.id, "caption", null),
      ]);
      if (localCaption !== undefined) {
        store.setCaption(baseline.id, localCaption);
      }
      useContributionStore().removeOwnRequests([ownRequest(baseline.id, "caption", null).id]);
      expect(useContributionStore().getOwnProposal(baseline.id)).toBeUndefined();
      expect(store.caption(baseline)).toBe(localCaption ?? baseline.caption);
      expect(store.showsApproved(baseline.id)).toBe(false);
      expect(isOverlayUnsaved(baseline)).toBe(localCaption !== undefined);
    },
  );
  test("keeps moderation geometry previews separate from the user's own proposal", () => {
    authenticateTestUser("admin");
    const store = useOverlayStore();
    const ui = useUiStore();
    const baseline = makeBackendOverlay("Server caption");
    const ownCorners = mapQuad(makeTileOverlay("own").corners, (c) => ({
      lat: c.lat + 1,
      lng: c.lng,
    }));
    const foreignCorners = mapQuad(ownCorners, (c) => ({ lat: c.lat + 1, lng: c.lng }));
    useImageStore().ingest(baseline);
    useContributionStore().applyOwnRequests(baseline.id, [
      ownRequest(baseline.id, "corners", ownCorners),
      ownRequest(baseline.id, "caption", null),
    ]);
    const overlay = store.getMapImage(baseline.id)!;
    ui.selectTab("contribute");
    expect(resolveOverlayCorners(overlay)).toEqual(ownCorners);
    expect(store.draftCorners(overlay)).toEqual(ownCorners);
    store.comparePosition(overlay.id, true);
    expect(store.draftCorners(overlay)).toEqual(baseline.corners);
    store.comparePosition(overlay.id, false);
    store.setCaption(overlay.id, "Private draft");

    useModerationStore().setModerationData({
      overlaysById: {},
      changeRequests: [
        {
          id: "foreign-change",
          entityType: "overlay",
          entityId: baseline.id,
          fieldName: "corners",
          oldValue: baseline.corners,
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
    expect(displayedCaption(overlay)).toBe("Server caption");
    ui.selectTab("explore");
    expect(resolveOverlayCorners(overlay)).toEqual(baseline.corners);
    ui.selectTab("contribute");
    expect(resolveOverlayCorners(overlay)).toEqual(ownCorners);
    expect(useContributionStore().getOwnProposal(baseline.id)).toEqual({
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

    const pending = makePanelOverlay("overlay-1", "project-1");
    const render = {
      ...makePanelOverlay("render-1", "project-1"),
      kind: "render" as const,
      status: "approved" as const,
    };
    const rejected = {
      ...makePanelOverlay("rejected-1", "project-1"),
      status: "rejected" as const,
      rejectionReason: "low_quality",
    };
    contributionStore.applyImageUpdates({
      "overlay-1": pending,
      "render-1": render,
      "rejected-1": rejected,
    });

    useImageStore().ingest({
      ...makeBackendOverlay("Server caption"),
      status: "pending",
    });
    overlayStore.setCaption("overlay-1", "Local caption");

    overlayStore.addLocalOverlay(makeLocalOverlay("local-overlay", "project-1"));

    const contributions = useUserContributions();
    expect(contributions.value.drafts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "overlay-1",
          label: "Local caption",
          statusKey: "approvalStatus.pending",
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

  test("keeps the rejection reason for a reviewed render", () => {
    authenticateTestUser();
    const render = {
      ...makePanelOverlay("r", "project-1"),
      kind: "render" as const,
      status: "rejected" as const,
      rejectionReason: "low_quality",
    };
    useContributionStore().applyImageUpdates({ r: render });
    expect(useUserContributions().value.history).toMatchObject([
      { id: "r", rejectionReason: "low_quality" },
    ]);
  });

  test("lists a staged render after its project is deselected", function stagedRenderContribution() {
    authenticateTestUser();
    const project = makePersistedProject("Project with a local render", "Description");
    useProjectStore().upsertProjectSummary(project);
    const contributions = useUserContributions();
    expect(contributions.value.drafts).toEqual([]);

    const drafts = useOverlayStore();
    const previewUrl = "data:image/webp;base64,preview";
    drafts.setStagedRender(project.id, { file: new File([], "render.webp"), previewUrl });
    expect(contributions.value.drafts.map((entry) => entry.id)).toEqual([
      drafts.stagedRenders.get(project.id)!.id,
    ]);
    expect(contributions.value.drafts[0]?.thumbnail).toBe(previewUrl);
    drafts.clearStagedRender(project.id);
    expect(contributions.value.drafts).toEqual([]);
  });
}

function moderationStateOwnership() {
  test.each(["map", "render"] as const)(
    "approving a %s retires only the replaced images",
    async (kind) => {
      authenticateTestUser("admin");
      const overlays = useOverlayStore();
      const images = useImageStore();
      const { corners: _corners, ...original } = makeBackendOverlay("Original");
      const { id, projectId } = original;
      const upload = {
        ...makePanelOverlay("upload", projectId),
        kind,
        corners: makeTileOverlay("upload").corners,
        replacesOverlayId: kind === "map" ? id : null,
        authorUsername: "user",
        authorApprovedCount: 0,
        authorRejectedCount: 0,
        authorReportCount: 0,
      };
      const competitor = { ...upload, id: "competitor" };
      const other = { ...upload, id: "other", replacesOverlayId: "other-original" };
      useModerationStore().setModerationData({
        overlaysById: kind === "map" ? { upload, competitor, other } : { upload },
        changeRequests: [],
      });
      const tile = { ...makeTileOverlay(id), version: 1 };
      if (kind === "map") {
        overlays.replaceTileOverlays(new Map([[id, tile]]));
        overlays.setCaption(id, "Local draft");
        images.ingest({ ...competitor, kind });
        images.ingest({ ...other, kind });
      } else {
        images.ingest({ ...original, kind });
      }

      const replaced = [{ ...original, kind, status: "replaced", version: 2 }];
      const approved = {
        ...upload,
        status: "approved",
        version: 2,
        ownRequests: [],
        replacesOverlayId: null,
      };
      const batch = (...rows: unknown[]) =>
        Response.json(rows.map((row) => ({ result: { data: superjson.serialize(row) } })));
      const request = spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(batch({ success: true, replaced }))
        .mockResolvedValueOnce(kind === "map" ? batch(null, approved) : batch(null));
      try {
        expect(await useModeration().setOverlayStatus(upload.id, "approved")).toEqual({
          success: true,
        });
        expect(String(request.mock.calls[1]?.[0])).toContain("project.getById");
        if (kind === "map") {
          expect(images.getImage(upload.id)?.status).toBe("approved");
          expect(overlays.tileOverlayIds.has(id)).toBeFalse();
          expect(overlays.draftIds).not.toContain(id);
          expect(images.getImage(competitor.id)).toBeUndefined();
          expect(images.getImage(other.id)?.status).toBe("pending");
          overlays.replaceTileOverlays(new Map([[id, tile]]));
          expect(overlays.tileOverlayIds.has(id)).toBeTrue();
          expect(overlays.getMapImage(id)?.corners).toBeNull();
        } else {
          expect(String(request.mock.calls[1]?.[0])).not.toContain("overlay.getOverlay");
          images.ingest({ ...original, kind });
          expect(images.getRender(id)).not.toHaveProperty("corners");
        }
        expect(images.getImage(id)).toMatchObject({ kind, status: "replaced", version: 2 });
      } finally {
        request.mockRestore();
      }
    },
  );

  test("shows only pending images and images with pending edits", () => {
    const store = useModerationStore();
    const metadata = {
      authorUsername: "user",
      authorApprovedCount: 0,
      authorRejectedCount: 0,
      authorReportCount: 0,
    };
    const upload = {
      ...makePanelOverlay("upload", "project-1"),
      ...metadata,
      corners: makeTileOverlay("upload").corners,
    };
    const edit = { ...upload, id: "edit", status: "approved" as const };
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
    expect(overlays.getMapImage(first.id)?.caption).toBe(first.id);
    expect(overlays.getMapImage(second.id)?.caption).toBe(second.id);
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
  expect(overlays.history(first.id)).toBeUndefined();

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
  const published = baseline.corners;
  const proposed = mapQuad(published, (corner) => ({ ...corner, lng: corner.lng + 3 }));
  const edited = mapQuad(published, (corner) => ({ ...corner, lng: corner.lng + 2 }));
  useImageStore().ingest({
    ...baseline,
    id: "unrelated",
    projectId: "project-2",
  });
  useContributionStore().applyOwnRequests("unrelated", [
    ownRequest("unrelated", "corners", proposed),
  ]);
  const unrelated = store.getMapImage("unrelated")!;
  useImageStore().ingest(baseline);
  useContributionStore().applyOwnRequests(baseline.id, [
    ownRequest(baseline.id, "corners", proposed),
  ]);
  ui.openOverlayEditor(baseline.id);
  expect(ui.mapMode).toBe("view");
  expect(resolveOverlayCorners(unrelated)).toEqual(published);
  expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(proposed);

  store.comparePosition(baseline.id, true);
  ui.closeOverlayEditor(baseline.id);
  ui.openOverlayEditor(baseline.id);
  expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(proposed);

  store.comparePosition(baseline.id, true);
  store.commitOverlayEdit(baseline.id, edited);
  ui.closeOverlayEditor(baseline.id);
  expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(published);
  ui.openOverlayEditor(baseline.id);
  expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(edited);
  store.stepHistory(baseline.id, "undo");
  expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(published);

  ui.closeOverlayEditor(baseline.id);
  ui.openOverlayEditor(baseline.id);
  store.stepHistory(baseline.id, "redo");
  expect(resolveOverlayCorners(store.getMapImage(baseline.id)!)).toEqual(edited);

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
      },
    },
  });
  const reviewed = {
    ...overlay,
    status: "approved",
    version: 2,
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
    expect(useContributionStore().getOwnRequestsForImage(overlay.id)).toEqual([validChange]);
    expect(useContributionStore().mapOverlayIds).toEqual([overlay.id]);
    expect(useModerationStore().mapOverlayIds).toEqual([]);
    expect(useProjectStore().getProjectById(project.id)?.boundaryPath).toEqual(
      project.boundaryPath,
    );
    expect(useContributionStore().getOwnProposal(overlay.id)).toEqual({
      caption: "New caption",
    });

    useOverlayStore().setCaption(overlay.id, "Next edit");
    useContributionStore().removeOwnRequests([validChange.id]);
    expect(useContributionStore().mapOverlayIds).toEqual([]);
    await useContributionStore().refresh();
    expect(useContributionStore().mapOverlayIds).toEqual([]);
    expect(useOverlayStore().getMapImage(overlay.id)?.caption).toBe("New caption");
    expect(useOverlayStore().caption(overlay)).toBe("Next edit");
    expect(useContributionStore().getOwnProposal(overlay.id)).toBeUndefined();
    expect(contributions.value.drafts).toMatchObject([{ id: overlay.id, label: "Next edit" }]);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("a fresh application does not inherit submission drafts, locks, or map membership", () => {
  const submission = useSubmissionStore();
  const contributions = useContributionStore();
  const image = makePanelOverlay("overlay-1", "project-1");
  const drafts = useOverlayStore();
  submission.pendingSubmission = { projectId: "project-1", entityName: "Draft" };
  drafts.setStagedRender("project-1", {
    file: new File(["image"], "render.png", { type: "image/png" }),
    previewUrl: "data:image/png;base64,aW1hZ2U=",
  });
  submission.beginSubmission();
  contributions.applyImageUpdates({ [image.id]: image });

  const fresh = createPinia();
  const freshSubmission = useSubmissionStore(fresh);
  expect(freshSubmission.pendingSubmission).toBeNull();
  expect(freshSubmission.isSubmitting).toBeFalse();
  expect(useOverlayStore(fresh).stagedRenders.size).toBe(0);
  expect(useContributionStore(fresh).entries).toEqual([]);
  // Creating another application must not clear work in the original one either.
  expect(drafts.stagedRenders.has("project-1")).toBeTrue();
  expect(contributions.entries).toMatchObject([{ id: image.id, status: image.status }]);
});
