import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import superjson from "superjson";
import { createSSRApp, effectScope, nextTick, watch } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { RouterOutput } from "@/client";
import {
  activeFilterCount,
  activeFilters,
  feedFilterInput,
  selectedProjectFeed,
  selectedProjectTags,
  setOnlyWithImages,
  showOnlyWithImages,
} from "@/services/core/filters";
import { useUiStore } from "@/stores/uiStore";
import { usePlaceStore } from "@/stores/placeStore";
import { useOpenExploreView } from "@/services/project/placeNavigation";
import { projectCloseTarget } from "@/services/project/projectDeepLink";
import type { LatestContribution } from "@/types/index";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";

type FeedPage = RouterOutput["feed"]["getLatestContributions"];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  setActivePinia(createPinia());
  // Drive requests explicitly so debounce timers cannot start background requests.
  useUiStore().selectTab("filter");
  selectedProjectTags.value = [];
});

afterEach(() => {
  useLatestContributionsStore().$dispose();
  selectedProjectFeed.value = null;
  selectedProjectTags.value = [];
  globalThis.fetch = originalFetch;
});

function project(id: string): LatestContribution {
  return {
    type: "project",
    id,
    projectId: id,
    name: id,
    filename: null,
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    city: null,
    state: null,
    country: null,
    tags: [],
    lat: 48,
    lng: 2,
    bounds: [2, 48, 3, 49],
  };
}

function pageResponse(items: LatestContribution[], nextCursor: FeedPage["nextCursor"] = null) {
  return Response.json([{ result: { data: superjson.serialize({ items, nextCursor }) } }]);
}

function countResponse(count: number, community = count): Response {
  return Response.json({ result: { data: superjson.serialize({ count, community }) } });
}

function respondToPages(
  respond: () => Promise<Response>,
  respondToCount: () => Promise<Response> = async () => countResponse(42),
): void {
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: URL | RequestInfo) => {
        if (String(url).includes("feed.getContributionCount")) {
          return respondToCount();
        }
        return respond();
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
}

describe("latest contribution loading", () => {
  test("switching project lists keeps the selected project URL until the card closes", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", name: "Home", component: {} },
        { path: "/places/:place?", name: "Places", component: {} },
        { path: "/project/:slug", name: "ProjectBySlug", component: {} },
      ],
    });
    const app = createSSRApp({}).use(router);
    const url = "/project/central-station#map=16/51.22/4.44";
    await router.push(url);
    const open = app.runWithContext(useOpenExploreView);
    const place = usePlaceStore();
    const feed = useLatestContributionsStore();
    const ui = useUiStore();
    const selection = { kind: "overlay", projectId: "station", overlayId: "photo" } as const;
    ui.select(selection);
    place.path = "/places/antwerp-belgium";
    place.page = 2;

    expect(open("all")).toBeTrue();
    expect(feed.exploreView).toBe("all");
    expect(ui.selection).toEqual(selection);
    expect(projectCloseTarget(place.path, place.page, null, "")).toBe("/");
    expect(open("location")).toBeTrue();
    expect(feed.exploreView).toBe("location");
    expect(ui.selection).toEqual(selection);
    expect(projectCloseTarget(place.path, place.page, null, "")).toBe("/places");
    await nextTick();
    expect(router.currentRoute.value.fullPath).toBe(url);
  });

  test("OpenStreetMap defaults to places and keeps the selected view while browsing", () => {
    const feed = useLatestContributionsStore();
    const place = usePlaceStore();
    expect(feed.exploreView).toBe("images");
    expect(feed.osmTabTarget).toBe("location");

    place.path = "/places";
    useUiStore().selectTab("explore");
    expect(feed.exploreView).toBe("location");
    expect(feed.isFeedActive).toBeFalse();
    place.path = "/places/paris-france";
    selectedProjectTags.value = ["rail"];
    expect(feed.exploreView).toBe("location");
    expect(feed.osmTabTarget).toBe("location");

    feed.isOsmIncluded = true;
    place.path = null;
    expect(feed.exploreView).toBe("all");
    expect(feed.isFeedActive).toBeTrue();
    expect(feed.osmTabTarget).toBe("all");
    feed.isOsmIncluded = false;
    expect(feed.exploreView).toBe("images");
    expect(feed.osmTabTarget).toBe("location");
    useUiStore().selectTab("filter");
  });

  test("opens OpenStreetMap on the first filter and narrows image scope only via the checkbox", () => {
    const feed = useLatestContributionsStore();
    expect(feed.isOsmIncluded).toBeFalse();
    expect(showOnlyWithImages.value).toBeFalse();

    selectedProjectTags.value = ["rail"];
    expect(feed.isOsmIncluded).toBeTrue();

    feed.isOsmIncluded = false;
    expect(feed.isOsmIncluded).toBeFalse();
    expect(showOnlyWithImages.value).toBeFalse();
    expect(feedFilterInput.value.onlyWithImages).toBeUndefined();

    feed.isOsmIncluded = true;
    setOnlyWithImages(true);
    expect(feed.isOsmIncluded).toBeFalse();
    expect(showOnlyWithImages.value).toBeTrue();
    expect(feedFilterInput.value.onlyWithImages).toBeTrue();
    selectedProjectTags.value = ["tram"];
    expect(feed.isOsmIncluded).toBeFalse();
    expect(activeFilters.value).toEqual([{ kind: "tag", slug: "tram" }]);
    expect(activeFilterCount.value).toBe(2);

    feed.isOsmIncluded = false;
    expect(showOnlyWithImages.value).toBeTrue();
    feed.isOsmIncluded = true;
    expect(showOnlyWithImages.value).toBeFalse();

    setOnlyWithImages(true);
    setOnlyWithImages(false);
    expect(feed.isOsmIncluded).toBeTrue();
    expect(showOnlyWithImages.value).toBeFalse();
    expect(feedFilterInput.value.onlyWithImages).toBeUndefined();
  });

  test("loads the total count while observed and reuses it across tab changes", async function () {
    const feed = useLatestContributionsStore();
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
      await Promise.all([feed.activateLatestContributions(), feed.activateLatestContributions()]);
      expect(feed.contributions.map((item) => item.id)).toEqual(["first"]);
      expect(feed.isFeedStale).toBeFalse();
      await feed.activateLatestContributions();
      expect(pageRequests).toBe(1);
      expect(countRequests).toBe(0);

      filters.run(feed.observeContributionCount);
      expect(feed.projectCount).toBeNull();
      pendingCount.resolve(countResponse(123, 7));
      expect(await countReady.promise).toBe(123);
      feed.isOsmIncluded = true;
      await feed.activateLatestContributions();
      expect(pageRequests).toBe(2);
      expect(countRequests).toBe(1);
      expect(feed.projectCount).toBe(123);
      feed.isOsmIncluded = false;
      await feed.activateLatestContributions();
      expect(pageRequests).toBe(3);
      expect(countRequests).toBe(1);
      expect(feed.projectCount).toBe(123);
      selectedProjectTags.value = ["rail"];
      expect(feed.projectCount).toBe(123);
      await filteredCountStarted.promise;
      expect(feed.projectCount).toBe(123);
      pendingFilteredCount.resolve(countResponse(12, 3));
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
    const feed = useLatestContributionsStore();
    respondToPages(async () => {
      throw new Error("Network unavailable");
    });
    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await feed.activateLatestContributions();
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.isLoading).toBeFalse();
    expect(feed.hasLoadError).toBeTrue();
    expect(feed.isFeedStale).toBeTrue();
    expect(feed.contributions).toEqual([]);

    respondToPages(async () => pageResponse([]));
    await feed.activateLatestContributions();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.contributions).toEqual([]);
  });

  test.each([false, true])(
    "hides the previous tab's rows on returning from Contribute (OSM initially included: %s)",
    async (wasOsmIncluded) => {
      const feed = useLatestContributionsStore();
      const ui = useUiStore();
      const previous = project("previous");
      const next = project("next");
      const nextCursor = { date: previous.updatedAt.toISOString(), projectId: previous.id };
      feed.isOsmIncluded = wasOsmIncluded;
      respondToPages(async () => pageResponse([previous], nextCursor));
      ui.selectTab("explore");
      await feed.activateLatestContributions();
      expect(feed.contributions).toEqual([previous]);
      expect(feed.hasMore).toBeTrue();

      ui.selectTab("contribute");
      const pending = Promise.withResolvers<Response>();
      respondToPages(() => pending.promise);
      ui.selectTab("explore");
      feed.isOsmIncluded = !wasOsmIncluded;
      expect(feed.contributions).toEqual([]);
      expect(feed.hasMore).toBeFalse();
      expect(feed.isFeedStale).toBeTrue();

      const request = feed.activateLatestContributions();
      expect(feed.isLoading).toBeTrue();
      expect(feed.contributions).toEqual([]);
      pending.resolve(pageResponse([next]));
      await request;
      expect(feed.contributions).toEqual([next]);
      expect(feed.isFeedStale).toBeFalse();
    },
  );

  test("retains previous results during a filter refresh and after failure, replacing them on retry", async () => {
    const feed = useLatestContributionsStore();
    feed.isOsmIncluded = true;
    const previous = project("previous");
    respondToPages(async () => pageResponse([previous]));
    await feed.activateLatestContributions();

    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    selectedProjectTags.value = ["rail"];
    const request = feed.activateLatestContributions();
    await started.promise;
    expect(feed.isLoading).toBeTrue();
    expect(feed.isFeedStale).toBeTrue();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.contributions).toEqual([previous]);

    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      pending.reject(new Error("Network unavailable"));
      await request;
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.hasLoadError).toBeTrue();
    expect(feed.isLoading).toBeFalse();
    expect(feed.contributions).toEqual([previous]);

    const updated = project("updated");
    respondToPages(async () => pageResponse([updated]));
    await feed.activateLatestContributions();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.contributions).toEqual([updated]);
  });

  test("a late filtered response cannot replace cached results after the filter is removed", async () => {
    const feed = useLatestContributionsStore();
    feed.isOsmIncluded = true;
    const previous = project("previous");
    respondToPages(async () => pageResponse([previous]));
    await feed.activateLatestContributions();

    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    selectedProjectTags.value = ["rail"];
    const request = feed.activateLatestContributions();
    await started.promise;
    selectedProjectTags.value = [];
    await feed.activateLatestContributions();
    // Returning to retained data must settle immediately, even if the retired fetch hangs.
    expect(feed.isLoading).toBeFalse();
    pending.resolve(pageResponse([project("filtered")]));
    await request;

    expect(feed.contributions).toEqual([previous]);
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.isLoading).toBeFalse();
  });

  test("setting the map area loads while the feed is inactive and includes OSM", async () => {
    const feed = useLatestContributionsStore();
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
      expect(feed.isOsmIncluded).toBeTrue();
      feed.isOsmIncluded = false;
      expect(feed.osmTabTarget).toBe("all");
    } finally {
      stop();
    }
  });

  test("a late failure cannot mark a newer successful query as failed", async () => {
    const feed = useLatestContributionsStore();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    const first = feed.activateLatestContributions();
    await started.promise;
    selectedProjectTags.value = ["rail"];
    const current = project("current");
    respondToPages(async () => pageResponse([current]));
    await feed.activateLatestContributions();

    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      pending.reject(new Error("Old request failed"));
      await first;
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isFeedStale).toBeFalse();
    expect(feed.contributions).toEqual([current]);
  });

  test("invalidation clears loading and prevents an in-flight response from repopulating the feed", async () => {
    const feed = useLatestContributionsStore();
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<undefined>();
    respondToPages(async () => {
      started.resolve(undefined);
      return pending.promise;
    });
    const request = feed.activateLatestContributions();
    await started.promise;
    feed.invalidateLatestContributions();
    expect(feed.isLoading).toBeFalse();
    pending.resolve(pageResponse([project("obsolete")]));
    await request;
    expect(feed.contributions).toEqual([]);
    expect(feed.isFeedStale).toBeTrue();
    expect(feed.hasLoadError).toBeFalse();
  });

  test("pagination failure keeps loaded rows and retries the same page", async () => {
    const feed = useLatestContributionsStore();
    const first = project("first");
    const cursor = { date: first.updatedAt.toISOString(), projectId: first.id };
    respondToPages(async () => pageResponse([first], cursor));
    await feed.activateLatestContributions();
    respondToPages(async () => {
      throw new Error("Next page failed");
    });
    const consoleSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await feed.loadMoreLatestContributions();
    } finally {
      consoleSpy.mockRestore();
    }
    expect(feed.hasLoadMoreError).toBeTrue();
    expect(feed.hasLoadError).toBeFalse();
    expect(feed.isLoadingMore).toBeFalse();
    expect(feed.contributions).toEqual([first]);
    expect(feed.hasMore).toBeTrue();

    const second = project("second");
    respondToPages(async () => pageResponse([second]));
    await feed.loadMoreLatestContributions();
    expect(feed.hasLoadMoreError).toBeFalse();
    expect(feed.contributions).toEqual([first, second]);
    expect(feed.hasMore).toBeFalse();
  });
});

test("disposing the feed cancels its scheduled filter refresh", async () => {
  const feed = useLatestContributionsStore();
  feed.isOsmIncluded = true;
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
