import { useImageStore } from "@/stores/imageStore";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import superjson from "superjson";
import { useFocusStore } from "@/stores/focusStore";
import { useProjectStore } from "@/stores/projectStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { projectFixture } from "@/testUtils/projectFixture";
import type { ProjectDetailWire } from "@/types/index";
import { useDetailProject } from "@/composables/project/useDetailProject";
import { handleProjectDeepLink } from "@/services/project/projectDeepLink";

const originalFetch = globalThis.fetch;

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function select(projectId: string): void {
  useFocusStore().setSelectionTarget({ kind: "project", projectId });
}

function project(id: string): ProjectDetailWire {
  return {
    ...projectFixture({ id, name: "Example project" }),
    slug: id,
    importSource: { name: "OpenStreetMap", urlTemplate: null },
    boundaryPath: [],
    render: null,
    mapOverlays: [],
  };
}

function response(data: unknown): Response {
  return Response.json([{ result: { data: superjson.serialize(data) } }]);
}

test.each(["summary", "detail"])(
  "a delayed older %s cannot downgrade the project baseline",
  (source) => {
    const store = useProjectStore();
    const current = {
      ...project(crypto.randomUUID()),
      name: "Current name",
      updatedAt: new Date(3),
    };
    store.ingestProjectDetail(current);
    const stored = store.getProjectById(current.id);
    const older = projectFixture({ id: current.id, name: "Old name", updatedAt: new Date(2) });
    if (source === "summary") store.upsertProjectSummary(older);
    else store.ingestProjectDetail({ ...current, name: older.name, updatedAt: older.updatedAt });
    expect(store.getProjectById(current.id)?.name).toBe("Current name");
    expect(store.getProjectById(current.id)?.updatedAt).toEqual(new Date(3));
    expect(store.getProjectById(current.id)).toBe(stored);
  },
);

test("a newer summary updates location but cannot overwrite the gallery", () => {
  const id = crypto.randomUUID();
  const store = useProjectStore();
  store.ingestProjectDetail({
    ...project(id),
    updatedAt: new Date(1),
    slug: "old-slug",
    boundaryPath: [{ name: "Old place", nameEn: null, names: null, adminLevel: 8 }],
    importSource: { name: "Old source", urlTemplate: null },
    render: { id: "render-1", filename: "render.webp", status: "approved", version: 1 },
    mapOverlays: [{ id: "image-1", filename: "map.webp", caption: null, version: 1, corners: [] }],
  });

  // Contribution summaries carry project-row fields but never gallery rows.
  const summary = projectFixture({
    id,
    name: "New summary",
    updatedAt: new Date(5),
    slug: "new-slug",
    boundaryPath: [{ name: "New place", nameEn: null, names: null, adminLevel: 8 }],
    importSource: { name: "New source", urlTemplate: null },
  });
  store.upsertProjectSummary(summary);

  const stored = store.getProjectById(id);
  expect(stored?.name).toBe("New summary");
  expect(stored?.slug).toBe("new-slug");
  expect(stored?.boundaryPath?.[0]?.name).toBe("New place");
  expect(stored?.importSource?.name).toBe("New source");
  expect(store.details.get(id)?.gallery).toEqual({ renderId: "render-1", overlayIds: ["image-1"] });
});

describe("project detail loading", () => {
  test("a thin receipt leaves omitted fields open to a more recent detail value", () => {
    const store = useProjectStore();
    const id = crypto.randomUUID();
    store.ingestProjectDetail({ ...project(id), updatedAt: new Date(1), slug: "old" });
    store.upsertProjectSummary(projectFixture({ id, name: "Latest", updatedAt: new Date(3) }));
    store.ingestProjectDetail({ ...project(id), updatedAt: new Date(2), slug: null });
    expect(store.getProjectById(id)).toMatchObject({ name: "Latest", slug: null });
  });

  test("a delayed slug read cannot replace a gallery already refreshed by id", async () => {
    const store = useProjectStore();
    const id = crypto.randomUUID();
    const current = project(id);
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        Object.assign(
          () => {
            started.resolve();
            return pending.promise;
          },
          { preconnect: originalFetch.preconnect },
        ),
      )
      .mockResolvedValueOnce(response(current));
    const route = new AbortController();
    try {
      const lookup = handleProjectDeepLink(id, (key) => key, route.signal);
      await started.promise;
      await store.loadProjectDetail(id);
      pending.resolve(
        response({
          found: true,
          project: {
            ...current,
            render: { id: "old", filename: "old.webp", status: "approved", version: 1 },
          },
        }),
      );
      await lookup;
      expect(useFocusStore().selectedProjectId).toBe(id);
      expect(store.details.get(id)?.gallery).toEqual({ renderId: null, overlayIds: [] });
    } finally {
      route.abort();
    }
  });

  test("a moderation refresh replaces already hydrated fields", async () => {
    const id = crypto.randomUUID();
    const store = useProjectStore();
    store.ingestProjectDetail({ ...project(id), updatedAt: new Date(1) });
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      response({ ...project(id), name: "Approved name", updatedAt: new Date(2) }),
    );
    await store.loadProjectDetail(id, true);
    expect(store.getProjectById(id)?.name).toBe("Approved name");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test.each([
    { name: "New summary", updatedAt: new Date(2) },
    { name: "Example project", updatedAt: new Date(3) },
  ])(
    "a concurrent summary wins without retaining an old gallery: %o",
    async ({ name, updatedAt }) => {
      const id = crypto.randomUUID();
      const store = useProjectStore();
      const original = { ...project(id), updatedAt: new Date(1) };
      store.ingestProjectDetail(original);
      const pending = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();
      spyOn(globalThis, "fetch").mockImplementationOnce(
        Object.assign(
          () => {
            started.resolve();
            return pending.promise;
          },
          { preconnect: originalFetch.preconnect },
        ),
      );
      const loading = store.loadProjectDetail(id, true);
      await started.promise;
      store.upsertProjectSummary({
        ...projectFixture({ id, name, updatedAt }),
      });
      const filename = "123-image.webp";
      const mapOverlays = [
        { id: "image", filename, caption: "Old image", version: 1, corners: [] },
      ];
      const overlays = useOverlayStore();
      overlays.ingestPlacement({
        id: "image",
        filename,
        projectId: id,
        version: 2,
        caption: "New image",
        corners: [
          { lat: 0, lng: 0 },
          { lat: 0, lng: 1 },
          { lat: 1, lng: 1 },
          { lat: 1, lng: 0 },
        ],
      });
      pending.resolve(response({ ...original, mapOverlays, updatedAt: new Date(2) }));
      await loading;
      expect(store.getProjectById(id)?.name).toBe(name);
      expect(store.getProjectById(id)?.updatedAt).toEqual(updatedAt);
      expect(store.details.get(id)?.gallery?.overlayIds).toEqual(["image"]);
      expect(useImageStore().getServerOverlay("image")?.caption).toBe("New image");
    },
  );

  test("fills detail without overwriting a newer summary received during the request", async () => {
    const id = crypto.randomUUID();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    spyOn(globalThis, "fetch").mockImplementationOnce(
      Object.assign(
        () => {
          started.resolve();
          return pending.promise;
        },
        { preconnect: originalFetch.preconnect },
      ),
    );
    const store = useProjectStore();
    const request = store.loadProjectDetail(id);
    await started.promise;
    store.upsertProjectSummary({
      ...projectFixture({ id, name: "New row", updatedAt: new Date(2) }),
      slug: null,
      boundaryPath: [{ name: "New place", nameEn: null, names: null, adminLevel: 8 }],
      importSource: { name: "New source", urlTemplate: null },
    });
    pending.resolve(response({ ...project(id), updatedAt: new Date(1) }));

    expect(await request).toMatchObject({
      name: "New row",
      updatedAt: new Date(2),
      slug: null,
      boundaryPath: [{ name: "New place" }],
      importSource: { name: "New source" },
    });
    expect(store.details.get(id)).toMatchObject({
      status: "ready",
      gallery: { renderId: null, overlayIds: [] },
    });
  });

  test("a late detail response cannot restore a project that a newer read found unavailable", async () => {
    const id = crypto.randomUUID();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        Object.assign(
          () => {
            started.resolve();
            return pending.promise;
          },
          { preconnect: originalFetch.preconnect },
        ),
      )
      .mockResolvedValueOnce(response(null));
    const store = useProjectStore();
    store.upsertProjectSummary(projectFixture({ id }));
    const request = store.loadProjectDetail(id);
    await started.promise;
    expect(await store.loadProjectDetail(id, true)).toBeNull();
    pending.resolve(response(project(id)));

    expect(await request).toBeNull();
    expect(store.getProjectById(id)).toBeNull();
    expect(store.details.get(id)?.status).toBe("unavailable");
  });

  test("distinguishes an unavailable project from a pending request", async () => {
    const id = crypto.randomUUID();
    spyOn(globalThis, "fetch").mockResolvedValue(response(null));
    select(id);
    const request = useProjectStore().loadProjectDetail(id);
    expect(useDetailProject().loadStatus.value).toBe("loading");
    await request;
    expect(useDetailProject().loadStatus.value).toBe("unavailable");
  });

  test("keeps the previous gallery retryable when a missing detail races a newer summary", async () => {
    const id = crypto.randomUUID();
    const original = { ...project(id), updatedAt: new Date(1) };
    const store = useProjectStore();
    store.ingestProjectDetail({
      ...original,
      mapOverlays: [{ id: "old", filename: "map.webp", caption: null, version: 1, corners: [] }],
    });
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const fetchSpy = spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        Object.assign(
          () => {
            started.resolve();
            return pending.promise;
          },
          { preconnect: originalFetch.preconnect },
        ),
      )
      .mockResolvedValueOnce(response({ ...original, name: "New row", updatedAt: new Date(2) }));
    select(id);
    const detail = useDetailProject();
    const request = store.loadProjectDetail(id, true);
    await started.promise;
    store.upsertProjectSummary(projectFixture({ id, name: "New row", updatedAt: new Date(2) }));
    pending.resolve(response(null));
    expect(await request).toBeNull();
    expect(detail.project.value?.name).toBe("New row");
    expect(detail.gallery.value?.overlayIds).toEqual(["old"]);
    expect(detail.loadStatus.value).toBe("error");

    await detail.retry();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(detail.loadStatus.value).toBe("ready");
    expect(detail.gallery.value?.overlayIds).toEqual([]);
  });

  test.each(["uncached", "cached"])(
    "retries a failed request for a %s project without changing selection",
    async (cache) => {
      const id = crypto.randomUUID();
      const store = useProjectStore();
      const cached = cache === "cached";
      if (cached) store.ingestProjectDetail(project(id));
      const fetchSpy = spyOn(globalThis, "fetch")
        .mockRejectedValueOnce(new Error("Network unavailable"))
        .mockResolvedValueOnce(response(project(id)));
      const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
      try {
        select(id);
        const detail = useDetailProject();
        const request = store.loadProjectDetail(id, cached);
        expect(detail.loadStatus.value).toBe("loading");
        await request;
        expect(detail.loadStatus.value).toBe("error");
        expect(Boolean(store.details.get(id)?.gallery)).toBe(cached);
        await detail.retry();
        expect(detail.loadStatus.value).toBe("ready");
        expect(useFocusStore().selectedProjectId).toBe(id);
        expect(store.getProjectById(id)?.name).toBe("Example project");
        expect(fetchSpy).toHaveBeenCalledTimes(2);
      } finally {
        consoleSpy.mockRestore();
      }
    },
  );

  test("a late unavailable response cannot overwrite the current project's successful state", async () => {
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        Object.assign(
          async () => {
            started.resolve(undefined);
            return pending.promise;
          },
          { preconnect: originalFetch.preconnect },
        ),
      )
      .mockResolvedValueOnce(response(project(secondId)));
    select(firstId);
    const first = useProjectStore().loadProjectDetail(firstId);
    await started.promise;
    select(secondId);
    await useProjectStore().loadProjectDetail(secondId);
    pending.resolve(response(null));
    await first;
    expect(useDetailProject().loadStatus.value).toBe("ready");
  });
});

test("resetting the project store prevents a late detail response from replacing the new session's data", async () => {
  const id = crypto.randomUUID();
  const delayed = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<undefined>();
  spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      Object.assign(
        async () => {
          started.resolve(undefined);
          return delayed.promise;
        },
        { preconnect: originalFetch.preconnect },
      ),
    )
    .mockResolvedValueOnce(response({ ...project(id), name: "New session" }));

  const store = useProjectStore();
  const oldRequest = store.loadProjectDetail(id);
  await started.promise;
  store.clearAllState();
  await store.loadProjectDetail(id);
  delayed.resolve(response({ ...project(id), name: "Old session" }));

  expect(await oldRequest).toBeNull();
  expect(store.getProjectById(id)?.name).toBe("New session");
});
