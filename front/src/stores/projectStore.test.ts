import { usePublishedStore } from "@/stores/publishedStore";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import type { Map as MaplibreMap } from "maplibre-gl";
import superjson from "superjson";
import { nextTick } from "vue";
import * as map from "@/services/core/map";
import { useUiStore } from "@/stores/uiStore";
import { useProjectStore } from "@/stores/projectStore";
import { useAuthStore } from "./authStore";
import { projectFixture } from "@/testUtils/projectFixture";
import type { ProjectDetailWire } from "@/types/index";
import { useDetailProject } from "@/composables/project/useDetailProject";
import { frameProject, handleProjectDeepLink } from "@/services/project/projectDeepLink";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  setActivePinia(createPinia());
  usePublishedStore().snapshot = [];
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function select(projectId: string): void {
  useUiStore().select({ kind: "project", projectId });
}

function project(id: string): ProjectDetailWire {
  return {
    ...projectFixture({ id, name: "Example project" }),
    slug: id,
    importSource: { name: "OpenStreetMap", urlTemplate: null },
    boundaryPath: [],
  };
}

function response(data: unknown): Response {
  return Response.json([{ result: { data: superjson.serialize(data) } }]);
}

describe("project detail loading", () => {
  test("only the initial deep link jumps, a later project at zoom 17 flies", async () => {
    const moves: string[] = [];
    const target = {
      getZoom: () => 17,
      getMinZoom: () => 0,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 800 }),
      cameraForBounds: () => ({ center: [4.5, 51.2], zoom: 17 }),
      jumpTo: () => moves.push("jump"),
      easeTo: () => moves.push("ease"),
      flyTo: () => moves.push("fly"),
    } as unknown as MaplibreMap;
    const mounted = spyOn(map, "getMap").mockReturnValue(target);
    const current = spyOn(map, "getMapOrNull").mockReturnValue(target);
    const ready = spyOn(map, "onMapReady").mockImplementation((run) => {
      run(target);
      return () => undefined;
    });
    const booted = map.bootedFromDeeplinkView.value;
    const { signal } = new AbortController();
    try {
      map.bootedFromDeeplinkView.value = true;
      const first = { ...project("first"), bounds: [4.4, 51.2, 4.401, 51.201] };
      const second = { ...project("second"), bounds: [4.5, 51.2, 4.501, 51.201] };
      const payload = superjson.stringify({ found: true, project: first });
      await handleProjectDeepLink("first", signal, { initialLoad: true, payload });
      await nextTick();
      expect(moves).toEqual(["jump"]);
      spyOn(globalThis, "fetch").mockResolvedValue(response({ found: true, project: second }));
      await handleProjectDeepLink("second", signal);
      await nextTick();
      expect(moves).toEqual(["jump", "fly"]);
      const point = { lat: 51.2, lng: 4.5, bounds: null };
      frameProject(point);
      frameProject(point);
      expect(moves).toEqual(["jump", "fly", "fly", "fly"]);
    } finally {
      map.bootedFromDeeplinkView.value = booted;
      ready.mockRestore();
      current.mockRestore();
      mounted.mockRestore();
    }
  });

  test("opens the embedded public project without fetching or losing dates", async () => {
    const fetch = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected lookup"));
    const detail = project("maryland");
    const payload = superjson.stringify({ found: true, project: detail });
    await handleProjectDeepLink("maryland", new AbortController().signal, {
      initialLoad: true,
      payload,
    });
    expect(useUiStore().selectedProjectId).toBe(detail.id);
    expect(useProjectStore().getProjectById(detail.id)?.updatedAt).toEqual(detail.updatedAt);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("a mismatched embedded slug falls back to the requested project", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      response({ found: true, project: project("requested") }),
    );
    const payload = superjson.stringify({ found: true, project: project("different") });
    await handleProjectDeepLink("requested", new AbortController().signal, {
      initialLoad: true,
      payload,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useUiStore().selectedProjectId).toBe("requested");
  });

  test("a public detail read survives initial session discovery", async () => {
    const store = useProjectStore();
    const id = crypto.randomUUID();
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response(project(id)));
    const pending = store.loadProjectDetail(id);
    useAuthStore().user = {
      id: "user",
      username: "test",
      email: "test@example.com",
      role: null,
      emailVerified: true,
    };
    expect((await pending)?.id).toBe(id);
    expect(store.details.get(id)?.status).toBe("ready");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("replacement is atomic and older versions cannot roll back a detail", () => {
    const store = useProjectStore();
    const current = { ...project("p"), updatedAt: new Date(2), slug: "new" };
    store.ingestProjectDetail(current);
    store.ingestProjectDetail({ ...current, updatedAt: new Date(1), slug: "old" });
    expect(store.getProjectById("p")?.slug).toBe("new");
    store.ingestProjectDetail({ ...current, slug: null });
    expect(store.getProjectById("p")?.slug).toBeNull();
  });

  test("a delayed slug read cannot replace a project already refreshed by id", async () => {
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
      const lookup = handleProjectDeepLink(id, route.signal);
      await started.promise;
      await store.loadProjectDetail(id);
      pending.resolve(
        response({
          found: true,
          project: { ...current, name: "Old" },
        }),
      );
      await lookup;
      expect(useUiStore().selectedProjectId).toBe(id);
      expect(store.getProjectById(id)?.name).toBe(current.name);
    } finally {
      route.abort();
    }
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
    const request = store.loadProjectDetail(id);
    await started.promise;
    expect(await store.loadProjectDetail(id, true)).toBeNull();
    pending.resolve(response(project(id)));

    expect(await request).toBeNull();
    expect(store.getProjectById(id)).toBeNull();
    expect(store.details.get(id)?.status).toBe("unavailable");
  });

  test("a superseded project never replaces the card or reopens it after dismissal", async () => {
    const store = useProjectStore();
    const detail = useDetailProject();
    store.ingestProjectDetail(project("first"));
    store.ingestProjectDetail(project("last"));
    select("first");
    expect(detail.displayedProject.value?.id).toBe("first");

    const pending = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch").mockReturnValueOnce(pending.promise);
    const id = crypto.randomUUID();
    select(id);
    const request = store.loadProjectDetail(id);
    expect(detail.displayedProject.value?.id).toBe("first");
    select("last");
    expect(detail.displayedProject.value?.id).toBe("last");
    select(id);
    expect(detail.displayedProject.value?.id).toBe("last");
    useUiStore().select(null);
    expect(detail.displayedProject.value).toBeUndefined();
    pending.resolve(response(project(id)));
    await request;
    expect(detail.displayedProject.value).toBeUndefined();
  });

  test("distinguishes an unavailable project from a pending request", async () => {
    const store = useProjectStore();
    const detail = useDetailProject();
    store.ingestProjectDetail(project("previous"));
    select("previous");
    expect(detail.displayedProject.value?.id).toBe("previous");
    const id = crypto.randomUUID();
    spyOn(globalThis, "fetch").mockResolvedValue(response(null));
    select(id);
    const request = store.loadProjectDetail(id);
    expect(detail.loadStatus.value).toBe("loading");
    expect(detail.displayedProject.value?.id).toBe("previous");
    await request;
    expect(detail.loadStatus.value).toBe("unavailable");
    expect(detail.displayedProject.value).toBeUndefined();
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
        expect(Boolean(store.getProjectById(id))).toBe(cached);
        await detail.retry();
        expect(detail.loadStatus.value).toBe("ready");
        expect(useUiStore().selectedProjectId).toBe(id);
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
