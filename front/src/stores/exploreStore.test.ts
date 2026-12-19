import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import superjson from "superjson";
import { createApp, effectScope, nextTick, watch, type App } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import type { RouterOutput } from "@/client";
import {
  activeFilterCount,
  mapArea,
  activeFilters,
  projectFilterInput,
  selectedProjectTags,
  showOnlyWithImages,
} from "@/services/core/filters";
import { useUiStore } from "@/stores/uiStore";
import { usePlaceStore } from "@/stores/placeStore";
import { useOpenCity, useOpenExploreView } from "@/services/project/placeNavigation";
import { useProjectPath } from "@/services/project/projectDeepLink";
import { useDetailProject } from "@/composables/project/useDetailProject";
import { useProjectStore } from "./projectStore";
import { projectFixture } from "@/testUtils/projectFixture";
import type { ExploreItem } from "@/types/index";
import { usePublishedStore } from "@/stores/publishedStore";
import { useExploreStore } from "@/stores/exploreStore";

type FeedPage = RouterOutput["project"]["list"];
const originalFetch = globalThis.fetch;

let router: Router;
let app: App;
beforeEach(async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "Home", component: {} },
      { path: "/projects", name: "Projects", component: {} },
      { path: "/places/:place?", name: "Places", component: {} },
      { path: "/project/:slug", name: "ProjectBySlug", component: {} },
    ],
  });
  app = createApp({}).use(pinia).use(router);
  await router.push("/");
  // Drive requests explicitly so debounce timers cannot start background requests.
  useUiStore().selectTab("filter");
  selectedProjectTags.value = [];
});

afterEach(() => {
  useExploreStore().$dispose();
  showOnlyWithImages.value = false;
  mapArea.value = null;
  selectedProjectTags.value = [];
  globalThis.fetch = originalFetch;
});

function project(id: string): ExploreItem {
  return {
    kind: null,
    status: "planned",
    slug: id,
    id,
    projectId: id,
    name: id,
    filename: null,
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    city: null,
    state: null,
    country: null,
    tag: null,
    lat: 48,
    lng: 2,
    bounds: [2, 48, 3, 49],
  };
}

function pageResponse(items: ExploreItem[], nextCursor: FeedPage["nextCursor"] = null) {
  return Response.json([{ result: { data: superjson.serialize({ items, nextCursor }) } }]);
}

function countResponse(count: number): Response {
  return Response.json({ result: { data: superjson.serialize({ count }) } });
}

function respondToPages(
  respond: () => Promise<Response>,
  respondToCount: () => Promise<Response> = async () => countResponse(42),
): void {
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: URL | RequestInfo) => {
        if (String(url).includes("project.count")) {
          return respondToCount();
        }
        return respond();
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
}

function navigated() {
  return new Promise<void>((resolve) => {
    const stop = router.afterEach(() => {
      stop();
      resolve();
    });
  });
}

describe("Explore", () => {
  test.each(["museum", null])(
    "switches the card and URL directly to the loaded project (%s)",
    async (slug) => {
      const list = "/places/paris-france?page=2";
      const hash = "#map=16/48.85/2.35";
      await router.push(list + "&project=station" + hash);
      const ui = useUiStore();
      const projects = useProjectStore();
      usePublishedStore().snapshot = [];
      const station = projectFixture({ slug: "station" });
      const next = projectFixture({ slug });
      projects.ingestProjectDetail(station);
      ui.select({ kind: "project", projectId: station.id });
      const scope = effectScope();
      scope.run(() => app.runWithContext(() => useProjectPath(new AbortController().signal)));
      const detail = useDetailProject();
      const replace = spyOn(router, "replace");
      const pending = Promise.withResolvers<Response>();
      respondToPages(() => pending.promise);
      try {
        expect(detail.displayedProject.value?.id).toBe(station.id);
        ui.select({ kind: "project", projectId: next.id });
        await nextTick();
        expect(ui.selectedProjectId).toBe(next.id);
        expect(detail.switching.value).toBeTrue();
        expect(detail.displayedProject.value?.id).toBe(station.id);
        expect(replace).not.toHaveBeenCalled();

        const done = navigated();
        pending.resolve(Response.json([{ result: { data: superjson.serialize(next) } }]));
        await done;
        expect(detail.switching.value).toBeFalse();
        expect(detail.displayedProject.value?.id).toBe(next.id);
        expect(replace).toHaveBeenCalledTimes(1);
        expect(router.currentRoute.value.fullPath).toBe(
          list + "&project=" + (slug ?? "id:" + next.id) + hash,
        );
      } finally {
        scope.stop();
      }
    },
  );

  test.each([
    ["city", "/places/paris-france"],
    ["back", "/"],
    ["list", "/?project=station"],
  ])("navigating via %s while the first project is loading", async (destination, expectedPath) => {
    await router.push("/projects");
    const ui = useUiStore();
    const projects = useProjectStore();
    const station = projectFixture({ slug: "station" });
    const pending = Promise.withResolvers<Response>();
    respondToPages(() => pending.promise);
    const scope = effectScope();
    scope.run(() => app.runWithContext(() => useProjectPath(new AbortController().signal)));
    try {
      ui.select({ kind: "project", projectId: station.id });
      await nextTick();
      const request = projects.loadProjectDetail(station.id);
      expect(router.currentRoute.value.fullPath).toBe("/projects");

      const done = navigated();
      if (destination === "city") app.runWithContext(useOpenCity)("paris-france");
      else if (destination === "back") router.back();
      else app.runWithContext(useOpenExploreView)("images");
      await done;

      const keep = destination === "list";
      expect(ui.selectedProjectId).toBe(keep ? station.id : null);
      const resolved = keep ? navigated() : null;
      pending.resolve(Response.json([{ result: { data: superjson.serialize(station) } }]));
      await request;
      await resolved;
      expect(ui.selectedProjectId).toBe(keep ? station.id : null);
      expect(router.currentRoute.value.fullPath).toBe(expectedPath);
    } finally {
      scope.stop();
    }
  });

  test.each(["central-station", null])(
    "list switches keep the project and image (%s)",
    async (slug) => {
      const id = "39b51f62-2a25-4206-879c-f5df89078e7c";
      const key = slug ?? "id:" + id;
      const hash = "#map=16/51.22/4.44";
      const url = "/places/antwerp-belgium?page=2&project=" + key + hash;
      await router.push(url);
      const open = app.runWithContext(useOpenExploreView);
      const place = usePlaceStore();
      const feed = useExploreStore();
      const ui = useUiStore();
      const selection = { kind: "overlay", projectId: id, overlayId: "photo" } as const;
      useProjectStore().ingestProjectDetail(projectFixture({ id, slug }));
      ui.select(selection);
      respondToPages(async () => pageResponse([]));
      const scope = effectScope();
      scope.run(() => app.runWithContext(() => useProjectPath(new AbortController().signal)));
      try {
        expect(place.page).toBe(2);
        let done = navigated();
        expect(open("all")).toBeTrue();
        await done;
        expect(router.currentRoute.value.fullPath).toBe("/projects?project=" + key + hash);
        expect(feed.exploreView).toBe("all");
        if (feed.isLoading) {
          await new Promise<void>((resolve) =>
            watch(
              () => feed.isLoading,
              () => resolve(),
              { once: true },
            ),
          );
        }
        expect(ui.selection).toEqual(selection);
        done = navigated();
        expect(open("location")).toBeTrue();
        await done;
        expect(router.currentRoute.value.fullPath).toBe("/places?project=" + key + hash);
        expect(feed.exploreView).toBe("location");
        expect(ui.selection).toEqual(selection);
        expect(place.page).toBe(1);
        ui.selectTab("filter");
        done = navigated();
        router.back();
        await done;
        expect(feed.exploreView).toBe("all");
        expect(router.currentRoute.value.fullPath).toBe("/projects?project=" + key + hash);
        done = navigated();
        router.back();
        await done;
        expect(router.currentRoute.value.fullPath).toBe(url);
        expect(place.page).toBe(2);
        expect(ui.selection).toEqual(selection);
        done = navigated();
        router.go(2);
        await done;
        expect(ui.selection).toEqual(selection);
        done = navigated();
        ui.select(null);
        await done;
        expect(router.currentRoute.value.fullPath).toBe("/places" + hash);
      } finally {
        scope.stop();
      }
    },
  );

  test.each([
    ["/project/station", "/projects"],
    ["/places/paris-france?page=2&project=station", "/places/paris-france?page=2"],
    ["/?project=station", "/"],
  ])("closing a project keeps its list and camera from %s", async (url, list) => {
    const hash = "#map=16/48.85/2.35";
    await router.push(url + hash);
    const ui = useUiStore();
    const id = "station-project";
    useProjectStore().ingestProjectDetail(projectFixture({ id, slug: "station" }));
    ui.select({ kind: "project", projectId: id });
    const scope = effectScope();
    scope.run(() => app.runWithContext(() => useProjectPath(new AbortController().signal)));
    try {
      const closed = navigated();
      ui.select(null);
      await closed;
      expect(router.currentRoute.value.fullPath).toBe(list + hash);
    } finally {
      scope.stop();
    }
  });

  test("a malformed project link clears the previous selection and preserves the city page", async () => {
    const list = "/places/paris-france?page=2";
    const hash = "#map=16/48.85/2.35";
    await router.push(list + "&project=station" + hash);
    const ui = useUiStore();
    const id = crypto.randomUUID();
    useProjectStore().ingestProjectDetail(projectFixture({ id, slug: "station" }));
    ui.select({ kind: "project", projectId: id });
    const scope = effectScope();
    scope.run(() => app.runWithContext(() => useProjectPath(new AbortController().signal)));
    try {
      await router.push(list + "&project=id:bad" + hash);
      await navigated();
      expect(router.currentRoute.value.fullPath).toBe(list + hash);
      expect(ui.selection).toBeNull();
    } finally {
      scope.stop();
    }
  });

  test("the URL owns the list and the images filter only narrows the query", async () => {
    const feed = useExploreStore();
    expect(feed.exploreView).toBe("images");
    selectedProjectTags.value = ["rail"];
    expect(feed.exploreView).toBe("images");
    await router.push("/projects");
    showOnlyWithImages.value = true;
    expect(feed.exploreView).toBe("all");
    expect(projectFilterInput.value.onlyWithImages).toBeTrue();
    expect(activeFilters.value).toEqual([{ kind: "tag", slug: "rail" }]);
    expect(activeFilterCount.value).toBe(2);
    await router.push("/places/paris-france");
    showOnlyWithImages.value = false;
    expect(feed.exploreView).toBe("location");
    expect(projectFilterInput.value.onlyWithImages).toBeUndefined();
  });

  test("loads the total count while observed and reuses it across tab changes", async function () {
    const feed = useExploreStore();
    const filters = effectScope();
    const pendingCount = Promise.withResolvers<Response>();
    const pendingFilteredCount = Promise.withResolvers<Response>();
    const filteredCountStarted = Promise.withResolvers<undefined>();
    const countReady = Promise.withResolvers<number>();
    const filteredCountReady = Promise.withResolvers<number>();
    let pageRequests = 0;
    let countRequests = 0;
    respondToPages(
      async function fetchPage() {
        pageRequests += 1;
        return pageResponse([project("first")]);
      },
      async function fetchCount() {
        countRequests += 1;
        if (countRequests === 1) return pendingCount.promise;
        filteredCountStarted.resolve(undefined);
        return pendingFilteredCount.promise;
      },
    );
    const stop = watch(
      function readCount() {
        return feed.projectCount;
      },
      function captureCount(count) {
        if (count === 123) countReady.resolve(count);
        if (count === 12) filteredCountReady.resolve(count);
      },
    );
    try {
      await Promise.all([feed.loadFirstPage(), feed.loadFirstPage()]);
      expect(feed.items.map((item) => item.id)).toEqual(["first"]);
      expect(feed.isFeedStale).toBeFalse();
      await feed.loadFirstPage();
      expect(pageRequests).toBe(1);
      expect(countRequests).toBe(0);

      filters.run(feed.observeProjectCount);
      expect(feed.projectCount).toBeNull();
      pendingCount.resolve(countResponse(123));
      expect(await countReady.promise).toBe(123);
      await router.push("/projects");
      await feed.loadFirstPage();
      expect(pageRequests).toBe(2);
      expect(countRequests).toBe(1);
      expect(feed.projectCount).toBe(123);
      await router.push("/");
      await feed.loadFirstPage();
      expect(pageRequests).toBe(3);
      expect(countRequests).toBe(1);
      expect(feed.projectCount).toBe(123);
      selectedProjectTags.value = ["rail"];
      expect(feed.projectCount).toBe(123);
      await filteredCountStarted.promise;
      expect(feed.projectCount).toBe(123);
      pendingFilteredCount.resolve(countResponse(12));
      expect(await filteredCountReady.promise).toBe(12);
      expect(countRequests).toBe(2);

      selectedProjectTags.value = [];
      await nextTick();
      filters.stop();
      await Bun.sleep(350);
      expect(countRequests).toBe(2);
    } finally {
      filters.stop();
      stop();
    }
  });

  test("distinguishes a failed first page from a successful empty result and allows retry", async () => {
    const feed = useExploreStore();
    respondToPages(async () => {
      throw new Error("Network unavailable");
    });
    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await feed.loadFirstPage();
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.isLoading).toBeFalse();
    expect(feed.hasLoadError).toBeTrue();
    expect(feed.isFeedStale).toBeTrue();
    expect(feed.items).toEqual([]);

    respondToPages(async () => pageResponse([]));
    await feed.loadFirstPage();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.items).toEqual([]);
  });

  test.each([false, true])(
    "hides the previous tab's rows on returning from Contribute (OSM initially included: %s)",
    async (wasOsmIncluded) => {
      const feed = useExploreStore();
      const ui = useUiStore();
      const previous = project("previous");
      const next = project("next");
      const nextCursor = { date: previous.updatedAt.toISOString(), id: previous.id };
      await router.push(wasOsmIncluded ? "/projects" : "/");
      respondToPages(async () => pageResponse([previous], nextCursor));
      ui.selectTab("explore");
      await feed.loadFirstPage();
      expect(feed.items).toEqual([previous]);
      expect(feed.hasMore).toBeTrue();

      ui.selectTab("contribute");
      const pending = Promise.withResolvers<Response>();
      respondToPages(() => pending.promise);
      await router.push(wasOsmIncluded ? "/" : "/projects");
      ui.selectTab("explore");
      expect(feed.items).toEqual([]);
      expect(feed.hasMore).toBeFalse();
      expect(feed.isFeedStale).toBeTrue();

      const request = feed.loadFirstPage();
      expect(feed.isLoading).toBeTrue();
      expect(feed.items).toEqual([]);
      pending.resolve(pageResponse([next]));
      await request;
      expect(feed.items).toEqual([next]);
      expect(feed.isFeedStale).toBeFalse();
    },
  );

  test("retains previous results during a filter refresh and after failure, replacing them on retry", async () => {
    const feed = useExploreStore();
    await router.push("/projects");
    const previous = project("previous");
    respondToPages(async () => pageResponse([previous]));
    await feed.loadFirstPage();

    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    selectedProjectTags.value = ["rail"];
    const request = feed.loadFirstPage();
    await started.promise;
    expect(feed.isLoading).toBeTrue();
    expect(feed.isFeedStale).toBeTrue();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.items).toEqual([previous]);

    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      pending.reject(new Error("Network unavailable"));
      await request;
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.hasLoadError).toBeTrue();
    expect(feed.isLoading).toBeFalse();
    expect(feed.items).toEqual([previous]);

    const updated = project("updated");
    respondToPages(async () => pageResponse([updated]));
    await feed.loadFirstPage();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.items).toEqual([updated]);
  });

  test("a late filtered response cannot replace cached results after the filter is removed", async () => {
    const feed = useExploreStore();
    await router.push("/projects");
    const previous = project("previous");
    respondToPages(async () => pageResponse([previous]));
    await feed.loadFirstPage();

    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    selectedProjectTags.value = ["rail"];
    const request = feed.loadFirstPage();
    await started.promise;
    selectedProjectTags.value = [];
    await feed.loadFirstPage();
    // Returning to retained data must settle immediately, even if the retired fetch hangs.
    expect(feed.isLoading).toBeFalse();
    pending.resolve(pageResponse([project("filtered")]));
    await request;

    expect(feed.items).toEqual([previous]);
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.isLoading).toBeFalse();
  });

  test("setting the map area loads projects while the list is inactive", async () => {
    await router.push("/projects");
    const feed = useExploreStore();
    respondToPages(async () => pageResponse([]));
    const finished = Promise.withResolvers<undefined>();
    const stop = watch(
      () => feed.isFeedStale,
      () => finished.resolve(undefined),
      { once: true },
    );
    try {
      feed.setMapArea({ west: 1, south: 47, east: 3, north: 49 });
      await finished.promise;
      expect(feed.exploreView).toBe("all");
    } finally {
      stop();
    }
  });

  test("a late failure cannot mark a newer successful query as failed", async () => {
    const feed = useExploreStore();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    const first = feed.loadFirstPage();
    await started.promise;
    selectedProjectTags.value = ["rail"];
    const current = project("current");
    respondToPages(async () => pageResponse([current]));
    await feed.loadFirstPage();

    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      pending.reject(new Error("Old request failed"));
      await first;
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.items).toEqual([current]);
  });

  test("an active list reloads after publication without a tab switch", async () => {
    const feed = useExploreStore();
    useUiStore().selectTab("explore");
    let requests = 0;
    respondToPages(async () => pageResponse([project(String(++requests))]));
    await feed.loadFirstPage();
    expect(feed.items[0]?.id).toBe("1");
    usePublishedStore().revision++;
    expect(feed.isLoading).toBeTrue();
    await new Promise<void>((resolve) =>
      watch(
        () => feed.isLoading,
        () => resolve(),
        { once: true },
      ),
    );
    expect(feed.items[0]?.id).toBe("2");
    expect(feed.isFeedStale).toBeFalse();
  });

  test("invalidation clears loading and prevents an in-flight response from repopulating the feed", async () => {
    const feed = useExploreStore();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    const request = feed.loadFirstPage();
    await started.promise;
    usePublishedStore().revision++;
    expect(feed.isLoading).toBeFalse();
    pending.resolve(pageResponse([project("obsolete")]));
    await request;
    expect(feed.items).toEqual([]);
    expect(feed.isFeedStale).toBeTrue();
    expect(feed.hasLoadError).toBeFalse();
  });

  test("pagination failure keeps loaded rows and retries the same page", async () => {
    const feed = useExploreStore();
    const first = project("first");
    const cursor = { date: first.updatedAt.toISOString(), id: first.id };
    respondToPages(async () => pageResponse([first], cursor));
    await feed.loadFirstPage();
    respondToPages(async () => {
      throw new Error("Next page failed");
    });
    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await feed.loadMore();
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.hasLoadMoreError).toBeTrue();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isLoadingMore).toBeFalse();
    expect(feed.items).toEqual([first]);
    expect(feed.hasMore).toBeTrue();

    const second = project("second");
    respondToPages(async () => pageResponse([second]));
    await feed.loadMore();
    expect(feed.hasLoadMoreError).toBeFalse();
    expect(feed.items).toEqual([first, second]);
    expect(feed.hasMore).toBeFalse();
  });
});

test("disposing the feed cancels its scheduled filter refresh", async () => {
  const feed = useExploreStore();
  await router.push("/projects");
  await nextTick();
  const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
  useUiStore().selectTab("explore");
  selectedProjectTags.value = ["rail"];
  // Let the watcher schedule its debounce before disposing its owning store.
  await nextTick();
  feed.$dispose();
  await Bun.sleep(350);
  expect(fetchSpy).not.toHaveBeenCalled();
});
