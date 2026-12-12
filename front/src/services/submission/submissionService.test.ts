import { useImageStore } from "@/stores/imageStore";
import { useSubmissionStore } from "@/stores/submissionStore";
// The single-overlay fixtures and seeded stores below guarantee these lookups exist.
/* oxlint-disable typescript/no-non-null-assertion */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { computed, ref } from "vue";
import superjson from "superjson";
import type { RouterOutput } from "@/client";
import type { ContributionImageEntry, MapUpload } from "@/types/index";
import { useAuthStore } from "@/stores/authStore";
import { useProjectStore } from "@/stores/projectStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import { projectFixture } from "@/testUtils/projectFixture";
import { projectFromWire } from "@/utils/typeFactories";
import { getProjectImageEdits, isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { editImage } from "@/services/overlay/navigation";
import { useUserContributions } from "@/composables/project/useUserContributions";
import { useProjectRender } from "@/composables/project/useProjectImages";

import { submitDraft, type SubmissionDraft } from "./submissionService";
import {
  prepareSubmission,
  confirmSubmission,
  handleRemoveChange,
  useSubmissionSummary,
} from "./submissionWorkflow";
import { signOut } from "@/services/auth/signOut";
import { acknowledgeSubmission } from "./submissionReceipt";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OVERLAY_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const originalFetch = globalThis.fetch;
type SubmissionResult = RouterOutput["submission"]["submit"];
const corners: MapUpload["corners"] = [
  { lat: 48, lng: 2 },
  { lat: 48, lng: 2.001 },
  { lat: 47.999, lng: 2.001 },
  { lat: 47.999, lng: 2 },
];

function imageWire(status: "pending" | "approved" = "pending") {
  return {
    kind: "map" as const,
    id: OVERLAY_ID,
    filename: "123456-image.webp",
    caption: "Submitted caption",
    status,
    projectId: PROJECT_ID,
    authorId: USER_ID,
    version: 2,
    replacesOverlayId: null,
    corners,
    createdAt: new Date(0),
    updatedAt: new Date(1),
  };
}

function imageEntry(
  status: "pending" | "approved" = "pending",
): Extract<ContributionImageEntry, { kind: "map" }> {
  return { ...imageWire(status), rejectionReason: null, requests: [] };
}

function receipt(image: ContributionImageEntry = imageEntry()): SubmissionResult {
  return {
    outcome: { createdEntities: 1, changeRequests: 0 },
    receipt: {
      project: {
        ...projectFixture({
          id: PROJECT_ID,
          name: "Example project",
          lat: 48,
          lng: 2,
        }),
      },
      imageUpdates: { [image.id]: image },
    },
  };
}

function localOverlay(): MapUpload {
  return {
    ...imageWire(),
    status: "draft",
    replacesOverlayId: undefined,
    file: new File(["image"], "original.png", { type: "image/png" }),
    imageUrl: "data:image/png;base64,aGVsbG8=",
  };
}

function currentCaption() {
  const store = useOverlayStore();
  return store.caption(store.getMapImage(OVERLAY_ID)!);
}

function draft(): SubmissionDraft {
  return {
    projectId: PROJECT_ID,
    edits: getProjectImageEdits(PROJECT_ID),
  };
}

function seedNewImage(): void {
  useProjectStore().upsertProjectSummary(projectFromWire(receipt().receipt.project));
  useOverlayStore().addLocalOverlay(localOverlay());
}

function response(
  result: SubmissionResult | NonNullable<RouterOutput["project"]["getById"]>,
): Response {
  return Response.json([{ result: { data: superjson.serialize(result) } }]);
}

beforeEach(() => {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: USER_ID,
    email: "user@example.com",
    username: "User",
    role: null,
    emailVerified: true,
  };
  useUiStore().activeTab = "contribute";
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("submission acknowledgement", () => {
  test("a replacement stays in the personal render slot until approval, with a full-size preview", async () => {
    const drafts = useOverlayStore();
    const previewUrl = "data:image/png;base64,cmVuZGVy";
    drafts.setStagedRender(PROJECT_ID, {
      file: new File(["render"], "render.png"),
      previewUrl,
    });
    const staged = drafts.stagedRenders.get(PROJECT_ID)!;
    const pending = {
      ...imageEntry(),
      id: staged.id,
      filename: "123456-new-render.webp",
      kind: "render" as const,
    };
    const result = receipt(pending);
    const published = {
      id: crypto.randomUUID(),
      filename: "123456-published.webp",
      status: "approved" as const,
      version: 1,
    };
    const oldDetail = {
      ...projectFromWire(result.receipt.project),
      slug: "example-project",
      importSource: { name: "OpenStreetMap", urlTemplate: null },
      boundaryPath: [],
      render: published,
      mapOverlays: [],
    };
    const store = useProjectStore();
    store.ingestProjectDetail(oldDetail);
    const personal = ref(true);
    const render = useProjectRender(
      computed(() => store.getProjectById(PROJECT_ID) ?? undefined),
      personal,
    );
    expect(render.value?.url).toBe(previewUrl);
    const oldResponse = Promise.withResolvers<Response>();
    const oldStarted = Promise.withResolvers<void>();
    spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        Object.assign(
          () => {
            oldStarted.resolve();
            return oldResponse.promise;
          },
          { preconnect: originalFetch.preconnect },
        ),
      )
      .mockResolvedValueOnce(response(oldDetail));
    const oldRead = store.loadProjectDetail(PROJECT_ID, true);
    await oldStarted.promise;
    acknowledgeSubmission(result, {
      projectId: PROJECT_ID,
      overlays: [],
      render: { id: pending.id, filename: pending.filename },
    });
    expect(drafts.stagedRenders.get(PROJECT_ID)).toBeUndefined();
    expect(render.value?.id).toBe(pending.id);
    expect(render.value?.url).toEndWith(`/uploads/${pending.filename}`);
    expect(render.value?.thumbnailUrl).toEndWith(`/uploads/thumbnails/${pending.filename}`);
    expect(store.details.get(PROJECT_ID)?.gallery?.renderId).toBe(published.id);
    await store.loadProjectDetail(PROJECT_ID);
    oldResponse.resolve(response({ ...oldDetail, render: null }));
    expect(await oldRead).toBeNull();
    expect(render.value?.id).toBe(pending.id);
    personal.value = false;
    expect(render.value?.id).toBe(published.id);
    personal.value = true;
    useContributionStore().applyImageUpdates({ [pending.id]: null });
    expect(render.value?.id).toBe(published.id);
  });

  test("one acknowledgement feeds the pending list and the map without a contributions request", async () => {
    seedNewImage();
    const contributions = useContributionStore();
    contributions.applyImageUpdates({ unrelated: { ...imageEntry(), id: "unrelated" } });
    const sidebar = useUserContributions();
    const image = imageEntry();
    image.filename = "server-confirmed.webp";
    image.corners = corners.map((corner) => ({ ...corner, lng: corner.lng + 0.001 }));
    const fetchSpy = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ filename: "123456-upload.webp" }))
      .mockResolvedValueOnce(response(receipt(image)));
    await submitDraft(draft());
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("upload-image");
    expect(String(fetchSpy.mock.calls[1]?.[0])).toContain("submission.submit");
    expect(useProjectStore().getProjectById(PROJECT_ID)?.id).toBe(PROJECT_ID);
    const saved = useOverlayStore().getMapImage(OVERLAY_ID)!;
    expect(saved.status).toBe("pending");
    if (saved.status === "draft") throw Error("Expected server image");
    expect(saved.version).toBe(2);
    expect(saved.filename).toBe(image.filename);
    expect(saved.caption).toBe(image.caption);
    expect(saved.corners).toEqual(image.corners);
    expect(isOverlayUnsaved(saved)).toBeFalse();
    expect(sidebar.value.pending.map((image) => image.id)).toContain(OVERLAY_ID);
    expect(contributions.mapOverlayIds).toEqual(["unrelated", OVERLAY_ID]);
    expect(useOverlayStore().draftIds).not.toContain(OVERLAY_ID);
    expect(useImageStore().getServerOverlay(OVERLAY_ID)?.status).toBe("pending");
  });

  test("edits the caption of a pending image using its existing file", async () => {
    const result = receipt();
    const wire = imageWire();
    const overlays = useOverlayStore();
    const project = projectFromWire(result.receipt.project);
    useProjectStore().upsertProjectSummary(project);
    useImageStore().ingest({ ...wire, caption: "Previous caption" });
    await editImage(OVERLAY_ID, "replace");
    expect(useUiStore().editor).toBeNull();
    expect(useUiStore().editingOverlayId).toBeNull();
    await editImage(OVERLAY_ID);
    expect(useUiStore().editingOverlayId).toBe(OVERLAY_ID);
    overlays.setCaption(OVERLAY_ID, wire.caption);

    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(response(result));
    prepareSubmission(project);
    expect(useSubmissionSummary().value?.changes).toMatchObject([
      { field: "caption", overlayId: OVERLAY_ID },
    ]);
    await confirmSubmission();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const mutation = fetchSpy.mock.calls[0];
    expect(String(mutation?.[0])).toContain("submission.submit");
    expect(String(mutation?.[1]?.body)).toContain(`"filename":"${wire.filename}"`);
    expect(useImageStore().getServerOverlay(OVERLAY_ID)?.filename).toBe(wire.filename);
    expect(getProjectImageEdits(PROJECT_ID)).toEqual([]);
  });

  test("an undone move cannot overwrite a refreshed pending position on caption submit", async () => {
    const store = useOverlayStore();
    const wire = imageWire();
    useImageStore().ingest(wire);
    store.commitOverlayEdit(
      wire.id,
      corners.map((c) => ({ ...c, lng: c.lng + 0.001 })),
    );
    store.stepHistory(wire.id, "undo");
    const fresh = corners.map((c) => ({ ...c, lng: c.lng + 0.002 }));
    useImageStore().ingest({ ...wire, corners: fresh, version: 3 });
    store.setCaption(wire.id, "Only caption");
    expect(store.history(wire.id)?.canRedo).toBeTrue();
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(response(receipt()));
    await submitDraft(draft());
    const body = String(fetchSpy.mock.calls[0]?.[1]?.body);
    expect(body).toContain(JSON.stringify(fresh));
    expect(body).toContain('"changedFields":["caption"]');
  });

  test("removing one field from review sends only the remaining field", async () => {
    const result = receipt(imageEntry("approved"));
    const wire = imageWire("approved");
    const project = projectFromWire(result.receipt.project);
    useProjectStore().upsertProjectSummary(project);
    const store = useOverlayStore();
    useImageStore().ingest(wire);
    store.setCaption(wire.id, null);
    store.commitOverlayEdit(
      wire.id,
      corners.map((corner) => ({ ...corner, lng: corner.lng + 0.001 })),
    );
    prepareSubmission(project);
    const review = useSubmissionSummary();
    expect(review.value?.changes.map((change) => change.field)).toEqual(["caption", "corners"]);
    await handleRemoveChange("corners", wire.id);
    expect(review.value?.changes).toMatchObject([{ field: "caption", newValue: null }]);

    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(response(result));
    await confirmSubmission();
    const body = String(fetchSpy.mock.calls[0]?.[1]?.body);
    expect(body).toContain('"changedFields":["caption"]');
    expect(body).toContain('"caption":null');
  });

  test("returns to the approved image editor after closing replacement upload", async () => {
    const { project } = receipt().receipt;
    useProjectStore().upsertProjectSummary(projectFromWire(project));
    useImageStore().ingest(imageWire("approved"));
    useContributionStore().applyOwnRequests(OVERLAY_ID, []);
    await editImage(OVERLAY_ID, "replace");
    const ui = useUiStore();
    expect(ui.editor).toEqual({
      type: "upload",
      step: "overlay",
      projectId: PROJECT_ID,
      replacesOverlayId: OVERLAY_ID,
    });
    expect(ui.overlayEditors.has(OVERLAY_ID)).toBeTrue();
    ui.closeEditor();
    expect(ui.editingOverlayId).toBe(OVERLAY_ID);
  });

  test("clears submitted overlay edits while retaining the server's open proposal", async () => {
    const wire = { ...imageWire("approved"), caption: "Approved caption" };
    const image = imageEntry("approved");
    image.caption = wire.caption;
    const result = receipt(image);
    useProjectStore().upsertProjectSummary(projectFromWire(result.receipt.project));
    useImageStore().ingest(wire);
    useOverlayStore().setCaption(OVERLAY_ID, "Submitted caption");
    image.requests = [
      {
        id: crypto.randomUUID(),
        entityType: "overlay",
        entityId: OVERLAY_ID,
        fieldName: "caption",
        oldValue: "Approved caption",
        newValue: "Submitted caption",
        changeReason: null,
        status: "pending",
        requestedBy: USER_ID,
        requestedByUsername: "User",
        requestedByReportCount: 0,
        createdAt: new Date(),
        hasConflict: false,
      },
    ];
    spyOn(globalThis, "fetch").mockResolvedValue(response(result));
    await submitDraft(draft());
    const saved = useOverlayStore().getMapImage(OVERLAY_ID)!;
    expect(saved.caption).toBe("Approved caption");
    expect(currentCaption()).toBe("Submitted caption");
    expect(isOverlayUnsaved(saved)).toBeFalse();
    expect(useContributionStore().getOwnRequestsForImage(OVERLAY_ID)?.[0]?.newValue).toBe(
      "Submitted caption",
    );
  });

  test("a render stays project-level and out of the overlay edit list", function renderCaption() {
    const result = receipt();
    const wire = imageWire("approved");
    useProjectStore().upsertProjectSummary(projectFromWire(result.receipt.project));
    useImageStore().ingest({
      kind: "render",
      id: wire.id,
      projectId: PROJECT_ID,
      filename: wire.filename,
      status: "approved",
      version: wire.version,
    });
    expect(getProjectImageEdits(PROJECT_ID)).toEqual([]);
    expect(useOverlayStore().getMapImage(OVERLAY_ID)).toBeNull();
  });

  test("freezes draft edits and undo/redo until the submission is acknowledged", async () => {
    seedNewImage();
    const overlayStore = useOverlayStore();
    const moved = corners.map((corner) => ({ lat: corner.lat + 0.001, lng: corner.lng }));
    overlayStore.commitOverlayEdit(OVERLAY_ID, moved);
    overlayStore.commitOverlayEdit(OVERLAY_ID, corners);
    overlayStore.stepHistory(OVERLAY_ID, "undo");
    const file = new File(["first"], "first.png", { type: "image/png" });
    useOverlayStore().setStagedRender(PROJECT_ID, { file, previewUrl: "first" });
    const started = Promise.withResolvers<undefined>();
    const delayed = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (url: URL | RequestInfo) => {
          if (String(url).includes("upload-image"))
            return Response.json({ filename: "123456-render.webp" });
          started.resolve(undefined);
          return delayed.promise;
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const request = submitDraft({
      ...draft(),
      pendingRender: { id: crypto.randomUUID(), file, previewUrl: "first" },
    });
    await started.promise;
    expect(useSubmissionStore().isSubmitting).toBeTrue();
    const duplicate = await submitDraft(draft()).catch((error: unknown) => error);
    expect(duplicate).toBeInstanceOf(Error);
    expect(useSubmissionStore().isSubmitting).toBeTrue();
    overlayStore.setCaption(OVERLAY_ID, "Later caption");
    expect(overlayStore.stepHistory(OVERLAY_ID, "undo")).toBeNull();
    expect(overlayStore.stepHistory(OVERLAY_ID, "redo")).toBeNull();
    const laterFile = new File(["second"], "second.png");
    useOverlayStore().setStagedRender(PROJECT_ID, { file: laterFile, previewUrl: "second" });
    useOverlayStore().clearStagedRender(PROJECT_ID);
    expect(currentCaption()).toBe("Submitted caption");
    expect(useOverlayStore().stagedRenders.get(PROJECT_ID)?.file).toBe(file);
    delayed.resolve(response(receipt()));
    await request;
    expect(useSubmissionStore().isSubmitting).toBeFalse();
    expect(overlayStore.history(OVERLAY_ID)).toBeUndefined();
    expect(useOverlayStore().stagedRenders.get(PROJECT_ID)).toBeUndefined();
    overlayStore.setCaption(OVERLAY_ID, "Next edit");
    expect(currentCaption()).toBe("Next edit");
  });

  test("freezes edits during uploads and releases them when an upload fails", async () => {
    seedNewImage();
    const file = new File(["render"], "render.png", { type: "image/png" });
    const started = Promise.withResolvers<undefined>();
    const delayed = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          started.resolve(undefined);
          return delayed.promise;
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const request = submitDraft({
      ...draft(),
      pendingRender: { id: crypto.randomUUID(), file, previewUrl: "render" },
    });
    await started.promise;
    expect(useSubmissionStore().isSubmitting).toBeTrue();
    useOverlayStore().setCaption(OVERLAY_ID, "Blocked edit");
    expect(currentCaption()).toBe("Submitted caption");
    delayed.resolve(Response.json({ error: "upload.error.uploadFailed" }, { status: 500 }));
    expect(await request.catch((error: unknown) => error)).toBeInstanceOf(Error);
    expect(useSubmissionStore().isSubmitting).toBeFalse();
    useOverlayStore().setCaption(OVERLAY_ID, "Retry caption");
    expect(currentCaption()).toBe("Retry caption");
  });

  test("validation failure releases the edit lock without sending a request", async () => {
    seedNewImage();
    useOverlayStore().setCaption(OVERLAY_ID, "x".repeat(1000));
    const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    expect(await submitDraft(draft()).catch((error: unknown) => error)).toBeInstanceOf(Error);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useSubmissionStore().isSubmitting).toBeFalse();
    useOverlayStore().setCaption(OVERLAY_ID, "Corrected caption");
    expect(currentCaption()).toBe("Corrected caption");
  });

  test("rejects an overlay from a different project before starting a render upload", async () => {
    seedNewImage();
    const file = new File(["render"], "render.png", { type: "image/png" });
    const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    const submission = {
      ...draft(),
      projectId: crypto.randomUUID(),
      pendingRender: { id: crypto.randomUUID(), file, previewUrl: "render" },
    };

    expect(await submitDraft(submission).catch((error: unknown) => error)).toBeInstanceOf(Error);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useSubmissionStore().isSubmitting).toBeFalse();
  });

  test("retains local work and uploads fresh images on mutation retry", async () => {
    seedNewImage();
    const imageUrl = "data:image/png;base64,Y3JvcA==";
    useOverlayStore().commitOverlayEdit(OVERLAY_ID, corners, { imageUrl });
    const file = new File(["render"], "render.png", { type: "image/png" });
    const submission = {
      ...draft(),
      pendingRender: { id: crypto.randomUUID(), file, previewUrl: "render" },
    };
    let uploads = 0;
    let mutations = 0;
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (url: URL | RequestInfo) => {
          if (String(url).startsWith("data:")) return originalFetch(url);
          if (String(url).includes("upload-image")) {
            uploads += 1;
            return Response.json({ filename: `123456-image${uploads}.webp` });
          }
          mutations += 1;
          if (mutations === 1) throw new Error("Network unavailable");
          return response(receipt());
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const failure = await submitDraft(submission).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(useProjectStore().getProjectById(PROJECT_ID)?.id).toBe(PROJECT_ID);
    expect(useOverlayStore().getMapImage(OVERLAY_ID)?.status).toBe("draft");
    expect(useSubmissionStore().isSubmitting).toBeFalse();
    await submitDraft(submission);
    expect(uploads).toBe(4);
    expect(mutations).toBe(2);
  });

  test("an older contributions response cannot overwrite the acknowledged state", async () => {
    seedNewImage();
    const started = Promise.withResolvers<undefined>();
    const delayed = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (url: URL | RequestInfo) => {
          if (String(url).includes("upload-image"))
            return Response.json({ filename: "123456-image.webp" });
          if (String(url).includes("getUsersContributions")) {
            started.resolve(undefined);
            return delayed.promise;
          }
          return response(receipt());
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const refresh = useContributionStore().refresh();
    await started.promise;
    await submitDraft(draft());
    delayed.resolve(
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
    await refresh;
    expect(useContributionStore().entries.find((image) => image.id === OVERLAY_ID)?.projectId).toBe(
      PROJECT_ID,
    );
    expect(useOverlayStore().getMapImage(OVERLAY_ID)?.status).toBe("pending");
    expect(useContributionStore().mapOverlayIds).toContain(OVERLAY_ID);
  });

  test("resetting contributions invalidates a request without needing an auth or map change", async () => {
    const started = Promise.withResolvers<undefined>();
    const delayed = Promise.withResolvers<Response>();
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          started.resolve(undefined);
          return delayed.promise;
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const store = useContributionStore();
    const request = store.refresh();
    await started.promise;
    store.clearAllState();
    delayed.resolve(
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
    await request;
    expect(store.loaded).toBeFalse();
    expect(store.entries).toEqual([]);
    fetchSpy.mockRestore();
  });

  test("sign-out clears confirmation immediately and a late response leaves the next account alone", async () => {
    seedNewImage();
    useOverlayStore().setStagedRender("other-project", {
      file: new File(["image"], "render.png", { type: "image/png" }),
      previewUrl: "data:image/png;base64,aW1hZ2U=",
    });
    useContributionStore().applyImageUpdates({ unrelated: { ...imageEntry(), id: "unrelated" } });
    prepareSubmission(useProjectStore().getProjectById(PROJECT_ID));
    expect(useSubmissionStore().showSubmissionDialog).toBeTrue();
    const started = Promise.withResolvers<undefined>();
    const delayed = Promise.withResolvers<Response>();
    const delayedLogout = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (url: URL | RequestInfo) => {
          if (String(url).includes("upload-image"))
            return Response.json({ filename: "123456-image.webp" });
          if (String(url).includes("/api/auth/sign-out")) return delayedLogout.promise;
          if (String(url).includes("/api/check-session"))
            return Response.json({ user: null, infoMessage: null, osmSandbox: false });
          started.resolve(undefined);
          return delayed.promise;
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const request = confirmSubmission();
    await started.promise;
    const nextUser = { ...useAuthStore().user!, id: "another-user" };
    const logout = signOut();
    expect(useSubmissionStore().showSubmissionDialog).toBeFalse();
    expect(useSubmissionStore().pendingSubmission).toBeNull();
    expect(useOverlayStore().stagedRenders.size).toBe(0);
    expect(useContributionStore().mapOverlayIds).toEqual([]);
    expect(useSubmissionStore().isSubmitting).toBeTrue();
    delayedLogout.resolve(new Response(null, { status: 204 }));
    await logout;

    useAuthStore().user = nextUser;
    const nextProject = projectFixture({ id: "another-project", name: "Next project" });
    prepareSubmission(nextProject);
    useFocusStore().setSelectionTarget({ kind: "project", projectId: nextProject.id });
    delayed.resolve(response(receipt()));
    await request;
    expect(useProjectStore().getProjectById(PROJECT_ID)).toBeNull();
    expect(useOverlayStore().getMapImage(OVERLAY_ID)).toBeNull();
    expect(useContributionStore().entries).toEqual([]);
    expect(useSubmissionStore().pendingSubmission?.projectId).toBe(nextProject.id);
    expect(useFocusStore().selectedProjectId).toBe(nextProject.id);
    expect(useSubmissionStore().isSubmitting).toBeFalse();
  });
});
