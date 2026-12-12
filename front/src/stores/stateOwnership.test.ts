import { mapQuad, type Quad } from "@/services/overlay/transform";
import { projectPreview } from "@/testUtils/published";
import { usePublishedStore } from "@/stores/publishedStore";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import superjson from "superjson";
import type { Map as MaplibreMap } from "maplibre-gl";
import * as map from "@/services/core/map";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import type { LocationQuery } from "vue-router";
import { useSubmissionStore } from "./submissionStore";

import { useOverlayStore } from "./overlayStore";
import { useProjectStore } from "./projectStore";
import { useFocusStore } from "./focusStore";
import { getMapOverlayPlacements } from "@/services/map/viewportRenderLoop";
import { polygonFromCorners } from "@shared/geometry";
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
  PublishedMap,
  ContributionImageEntry,
  MapUpload,
  PendingChangeRequest,
  Project,
} from "@/types/index";

function makePersistedProject(name: string, description: string): Project {
  return projectFixture({ id: "project-1", name, externalProperties: { description } });
}

function makeBackendOverlay(caption: string): PublishedMap & { corners: Quad } {
  return { ...makeMap("overlay-1"), caption, filename: "overlay.webp" };
}

function makeMap(id: string, projectId = "project-1"): PublishedMap & { corners: Quad } {
  return {
    kind: "map",
    status: "approved",
    project: projectPreview(projectId),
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
      ? { fieldName, oldValue: makeMap(entityId).corners, newValue }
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

function publish(image: PublishedMap) {
  const store = usePublishedStore();
  store.snapshot = [...(store.snapshot ?? []).filter((i) => i.id !== image.id), image];
}

function setProposals(id: string, requests: PendingChangeRequest[]) {
  const image = useOverlayStore().getMapImage(id)!;
  useContributionStore().applyImageUpdates({
    [id]: {
      ...makePanelOverlay(id, image.projectId),
      status: "approved",
      caption: image.caption,
      requests,
    },
  });
}

test("withdrawing a caption suggestion leaves the published overlay in place", async () => {
  authenticateTestUser();
  const overlays = useOverlayStore();
  const image = makeBackendOverlay("Published");
  const proposal = ownRequest(image.id, "caption", "Suggested caption");
  publish(image);
  setProposals(image.id, [proposal]);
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
    const detail = useContributionStore().refresh();
    await detailStarted.promise;
    const withdrawal = deleteChangeRequest(proposal.id);
    useUiStore().selectTab("explore");
    expect(await withdrawal).toBe(true);
    staleDetail.resolve(
      Response.json([
        {
          result: {
            data: superjson.serialize({
              projectsById: {},
              imagesById: {
                [image.id]: {
                  ...makePanelOverlay(image.id, image.projectId),
                  requests: [proposal],
                },
              },
            }),
          },
        },
      ]),
    );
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
    pending.resolve(
      Response.json([
        { result: { data: superjson.serialize([makeBackendOverlay("Old response")]) } },
      ]),
    );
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
    corners: makeMap(id).corners,
  };
}

test("deleting a pending upload removes its row even if the contribution list does not refresh", async () => {
  authenticateTestUser();
  const image = makePanelOverlay("overlay-1", "project-1");
  const contributions = useContributionStore();
  contributions.applyImageUpdates({ [image.id]: image });
  const overlays = useOverlayStore();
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
    corners: makeMap(id).corners,
    imageUrl: "data:image/webp;base64," + id,
  };
}

let pinia: ReturnType<typeof createPinia>;
function activateFreshPinia() {
  pinia = createPinia();
  setActivePinia(pinia);
}
afterEach(() => disposePinia(pinia));

test("reverting a caption releases the edit without losing redo", () => {
  const store = useOverlayStore();
  const image = makeBackendOverlay("Published");
  publish(image);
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

test("Explore can select an offscreen published image before loading project tiles", () => {
  const image = makeMap("feed-image");
  publish(image);
  useFocusStore().setSelectionTarget({
    kind: "overlay",
    overlayId: image.id,
    projectId: image.projectId,
  });
  expect(useFocusStore().selectedOverlayId).toBe(image.id);
  expect(useOverlayStore().getMapImage(image.id)?.corners).toEqual(image.corners);
  useFocusStore().setSelectionTarget(null);
  expect(usePublishedStore().byId.has(image.id)).toBeTrue();
});
function overlayDraftTest() {
  const store = useOverlayStore();
  publish(makeBackendOverlay("Server caption"));
  store.setCaption("overlay-1", "Draft caption");
  publish({ ...makeBackendOverlay("Fresh server caption"), version: 2 });

  expect(store.getMapImage("overlay-1")?.caption).toBe("Fresh server caption");
  expect(store.caption(store.getMapImage("overlay-1")!)).toBe("Draft caption");

  store.discardDraft("overlay-1");
  publish({ ...makeBackendOverlay("Submitted caption"), version: 3 });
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
    useProjectStore().ingestProjectDetail(makePersistedProject("Project", "Description"));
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

  test("preserves a draft across backend refresh and drops it after replacement", overlayDraftTest);
  test("keeps a submitted caption removal through wire decoding and backend refresh", () => {
    const store = useOverlayStore();
    const baseline = makeBackendOverlay("Server caption");
    publish(baseline);
    store.setCaption(baseline.id, null);
    expect(isOverlayUnsaved(baseline)).toBe(true);

    store.discardDraft(baseline.id);
    publish(baseline);
    setProposals(baseline.id, [ownRequest(baseline.id, "caption", null)]);
    const submitted = store.getMapImage(baseline.id)!;
    expect(store.caption(baseline)).toBeNull();
    expect(store.showsApproved(baseline.id)).toBe(false);
    expect(hasOpenChangeRequest(submitted)).toBe(true);
    expect(isOverlayUnsaved(baseline)).toBe(false);
    expect(getProjectImageEdits("project-1")).toEqual([]);

    publish(baseline);
    expect(store.caption(baseline)).toBeNull();
  });
  test("a corners-only proposal leaves the caption at its baseline", () => {
    const store = useOverlayStore();
    const baseline = makeBackendOverlay("Server caption");
    publish(baseline);
    setProposals(baseline.id, [ownRequest(baseline.id, "corners", baseline.corners)]);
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
      publish(baseline);
      setProposals(baseline.id, [ownRequest(baseline.id, "corners", suggested)]);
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
      publish(baseline);
      setProposals(baseline.id, [ownRequest(baseline.id, "caption", null)]);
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
    const ownCorners = mapQuad(makeMap("own").corners, (c) => ({
      lat: c.lat + 1,
      lng: c.lng,
    }));
    const foreignCorners = mapQuad(ownCorners, (c) => ({ lat: c.lat + 1, lng: c.lng }));
    publish(baseline);
    setProposals(baseline.id, [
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
    const placement = getMapOverlayPlacements().get(overlay.id);
    expect(placement?.corners).toEqual(foreignCorners);
    expect(placement?.footprint?.geometry).toEqual(polygonFromCorners(baseline.corners));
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
    projectStore.ingestProjectDetail(makePersistedProject("Project", "Description"));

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
    const focusStore = useFocusStore();
    const externalProject = {
      ...makePersistedProject("External", "Description"),
      id: "external-project",
      ownerId: "another-user",
    };
    projectStore.ingestProjectDetail(externalProject);
    publish(makeMap("external-overlay", "external-project"));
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
    useProjectStore().ingestProjectDetail(project);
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
      const images = usePublishedStore();
      const { corners: _corners, ...original } = makeBackendOverlay("Original");
      const { id, projectId } = original;
      const upload = {
        ...makePanelOverlay("upload", projectId),
        kind,
        corners: makeMap("upload").corners,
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
      images.snapshot = [kind === "map" ? makeMap(id) : { ...original, kind }];
      if (kind === "map") {
        overlays.setCaption(id, "Local draft");
        useContributionStore().applyImageUpdates({
          competitor: makePanelOverlay(competitor.id, projectId),
          other: makePanelOverlay(other.id, projectId),
        });
        overlays.setCaption(other.id, "Unrelated");
        overlays.setCaption(competitor.id, "Competing draft");
        expect(overlays.draftIds).toContain(competitor.id);
      }
      const retiredIds = kind === "map" ? [id, competitor.id] : [id];
      const approved = { ...makeMap(upload.id), kind, version: 2 };
      const batch = (...rows: unknown[]) =>
        Response.json(rows.map((row) => ({ result: { data: superjson.serialize(row) } })));
      const request = spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(batch({ success: true, retiredIds }))
        .mockResolvedValueOnce(
          kind === "map"
            ? batch([approved], {
                projectsById: {},
                imagesById: { other: makePanelOverlay(other.id, projectId) },
              })
            : batch([approved]),
        );
      try {
        expect(await useModeration().setOverlayStatus(upload.id, "approved")).toEqual({
          success: true,
        });
        expect(String(request.mock.calls[1]?.[0])).toContain("overlay.published");
        expect(images.byId.has(id)).toBeFalse();
        expect(images.byId.get(upload.id)).toMatchObject({ kind, status: "approved", version: 2 });
        expect(overlays.draftIds).not.toContain(id);
        expect(overlays.draftIds).not.toContain(competitor.id);
        if (kind === "map") expect(overlays.draftIds).toContain(other.id);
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
      corners: makeMap("upload").corners,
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
  publish({
    ...baseline,
    id: "unrelated",
    projectId: "project-2",
  });
  setProposals("unrelated", [ownRequest("unrelated", "corners", proposed)]);
  const unrelated = store.getMapImage("unrelated")!;
  publish(baseline);
  setProposals(baseline.id, [ownRequest(baseline.id, "corners", proposed)]);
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
    publish({ ...makeBackendOverlay("Original"), projectId: project.id });
    await useContributionStore().refresh();
    const contributions = useUserContributions();
    expect(contributions.value.pending).toMatchObject([{ id: overlay.id, projectId: project.id }]);
    expect(useContributionStore().getOwnRequestsForImage(overlay.id)).toEqual([validChange]);
    expect(useModerationStore().mapOverlayIds).toEqual([]);
    expect(useProjectStore().getProjectById(project.id)).toBeNull();
    expect(useContributionStore().projects[project.id]?.boundaryPath).toEqual(project.boundaryPath);
    expect(useContributionStore().getOwnProposal(overlay.id)).toEqual({
      caption: "New caption",
    });

    useOverlayStore().setCaption(overlay.id, "Next edit");
    useContributionStore().removeOwnRequests([validChange.id]);
    await useContributionStore().refresh();
    expect(useOverlayStore().getMapImage(overlay.id)?.caption).toBe("Original");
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
