import { computed, onScopeDispose, onWatcherCleanup, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { trpc, type RouterInput, type RouterOutput } from "@/client";
import { loadOrNull } from "@/services/core/errorHandling";
import { useUiStore } from "@/stores/uiStore";
import { usePlaceStore } from "./placeStore";
import { activeFilterCount, feedFilterInput, selectedProjectFeed } from "@/services/core/filters";

type LoadedFeed = RouterOutput["feed"]["getLatestContributions"] & {
  queryKey: string;
  source: ContributionSource;
};
type FeedCursor = LoadedFeed["nextCursor"];

type ContributionSource = "all" | "community";
export type ExploreView = "images" | "location" | "all";
export type MapArea = NonNullable<RouterInput["feed"]["getLatestContributions"]["mapArea"]>;

const PAGE_SIZE = 20;
const FILTER_SETTLE_MS = 300;

export const useLatestContributionsStore = defineStore("latestContributions", () => {
  const uiStore = useUiStore();

  // Public feed state is shared within this application and survives panel remounts.
  const loadedFeed = shallowRef<LoadedFeed | null>(null);
  const hasLoadError = ref(false);
  const hasLoadMoreError = ref(false);
  const hasCountError = ref(false);
  const projectCount = ref<number | null>(null);

  const mapArea = ref<MapArea | null>(null);

  const source = computed<ContributionSource>(() =>
    selectedProjectFeed.value === "all" ? "all" : "community",
  );
  const isOsmIncluded = computed({
    get: () => source.value === "all",
    set: (included: boolean) => {
      if (included) selectedProjectFeed.value = "all";
      else if (selectedProjectFeed.value !== "images-only") selectedProjectFeed.value = "community";
    },
  });
  const visibleFeed = computed(() =>
    loadedFeed.value?.source === source.value ? loadedFeed.value : null,
  );
  const contributions = computed(() => visibleFeed.value?.items ?? []);
  const countKey = computed(countQueryKey);
  const queryKey = computed(pageQueryKey);
  const loadedCountKey = ref<string | null>(null);
  const isFeedStale = computed(() => visibleFeed.value?.queryKey !== queryKey.value);

  const pageRequest = shallowRef<{ controller: AbortController; more: boolean } | null>(null);
  let countRequest: AbortController | null = null;
  const isLoading = computed(() => pageRequest.value?.more === false);
  const isLoadingMore = computed(() => pageRequest.value?.more === true);

  const hasMore = computed(() => Boolean(visibleFeed.value?.nextCursor));
  const place = usePlaceStore();
  const exploreView = computed<ExploreView>(() => {
    if (place.path) return "location";
    return isOsmIncluded.value ? "all" : "images";
  });
  const osmTabTarget = computed(() => {
    if (exploreView.value !== "images") return exploreView.value;
    return mapArea.value ? "all" : "location";
  });
  const isFeedActive = computed(
    () => uiStore.activeTab === "explore" && exploreView.value !== "location",
  );

  function countQueryKey(): string {
    return JSON.stringify(buildFilterQueryInput());
  }

  function pageQueryKey(): string {
    return `${source.value}|${countKey.value}`;
  }

  function buildFilterQueryInput() {
    return {
      ...(mapArea.value && { mapArea: mapArea.value }),
      ...feedFilterInput.value,
    };
  }

  function buildQueryInput(pageCursor: FeedCursor) {
    return {
      limit: PAGE_SIZE,
      source: source.value,
      ...buildFilterQueryInput(),
      ...(pageCursor && { cursor: pageCursor }),
    };
  }

  async function refreshContributionCount(): Promise<void> {
    const key = countKey.value;
    if (loadedCountKey.value === key || countRequest) return;
    hasCountError.value = false;
    const request = new AbortController();
    countRequest = request;
    try {
      const result = await loadOrNull(
        () =>
          // Out of the batch: counting is far slower than fetching a page, and the list must not wait
          // on it.
          trpc.feed.getContributionCount.query(buildFilterQueryInput(), {
            context: { skipBatch: true },
            signal: request.signal,
          }),
        { signal: request.signal },
      );
      if (countRequest !== request) return;
      if (!result) {
        hasCountError.value = true;
        return;
      }
      projectCount.value = result.count;
      loadedCountKey.value = key;
    } finally {
      if (countRequest === request) countRequest = null;
    }
  }

  function observeContributionCount(): void {
    watch([countKey, loadedCountKey], scheduleContributionCount);
    watch(() => place.path, loadCount);
    loadCount();
  }

  function loadCount(): void {
    if (!place.path) void refreshContributionCount();
  }

  function scheduleContributionCount([key, loadedCount]: [string, string | null]): void {
    if (key === loadedCount) return;
    const timer = setTimeout(loadCount, FILTER_SETTLE_MS);
    onWatcherCleanup(cancelScheduledCount);

    function cancelScheduledCount(): void {
      clearTimeout(timer);
    }
  }

  // Loads page one unless the live query is already shown or already on its way, so a query change, a
  // tab switch and a panel activation cannot each start the same request.
  async function activateLatestContributions(): Promise<void> {
    if (!isFeedStale.value || pageRequest.value) return;
    await loadPage(null);
  }

  async function loadMoreLatestContributions(): Promise<void> {
    const pageCursor = visibleFeed.value?.nextCursor;
    if (!pageCursor || pageRequest.value || isFeedStale.value) return;
    await loadPage(pageCursor);
  }

  async function loadPage(pageCursor: FeedCursor): Promise<void> {
    const key = queryKey.value;
    const input = buildQueryInput(pageCursor);
    const request = { controller: new AbortController(), more: pageCursor !== null };
    const { signal } = request.controller;
    pageRequest.value = request;
    try {
      const result = await loadOrNull(
        () => trpc.feed.getLatestContributions.query(input, { signal }),
        { signal },
      );
      if (pageRequest.value !== request) return;
      if (request.more) hasLoadMoreError.value = !result;
      else hasLoadError.value = !result;
      if (!result) return;
      loadedFeed.value = {
        queryKey: key,
        source: input.source,
        items: request.more ? [...contributions.value, ...result.items] : result.items,
        nextCursor: result.nextCursor,
      };
    } finally {
      if (pageRequest.value === request) pageRequest.value = null;
    }
  }

  function invalidateLatestContributions(): void {
    if (place.path) place.refresh();
    cancelPageRequest();
    cancelCountRequest();
    loadedFeed.value = null;
    loadedCountKey.value = null;
    projectCount.value = null;
  }

  function cancelPageRequest(): void {
    pageRequest.value?.controller.abort();
    pageRequest.value = null;
    hasLoadError.value = false;
    hasLoadMoreError.value = false;
  }

  function cancelCountRequest(): void {
    countRequest?.abort();
    countRequest = null;
    hasCountError.value = false;
  }

  function setMapArea(bounds: MapArea): void {
    if (sameMapArea(mapArea.value, bounds)) return;
    changeMapArea(bounds);
  }

  function clearMapArea(): void {
    if (!mapArea.value) return;
    changeMapArea(null);
  }

  // Fetch immediately after a map gesture, even with the tab closed, so the results can be ready
  // when the user opens it.
  function changeMapArea(bounds: MapArea | null): void {
    mapArea.value = bounds;
    if (!place.path) void activateLatestContributions();
  }

  function sameMapArea(left: MapArea | null, right: MapArea): boolean {
    if (!left) return false;
    return (
      left.west === right.west &&
      left.south === right.south &&
      left.east === right.east &&
      left.north === right.north
    );
  }

  watch(
    [activeFilterCount, mapArea],
    ([count, area]) => {
      if (selectedProjectFeed.value === null && (count > 0 || area)) isOsmIncluded.value = true;
    },
    { flush: "sync", immediate: true },
  );

  // Cancel synchronously so active requests always belong to the live query, even after away/back.
  watch(queryKey, cancelPageRequest, { flush: "sync" });
  watch(countKey, cancelCountRequest, { flush: "sync" });

  watch([source, countKey], refreshOnQueryChange);

  function refreshOnQueryChange(
    [nextSource]: [ContributionSource, string],
    [previousSource]: [ContributionSource, string],
  ): void {
    if (nextSource !== previousSource) {
      if (isFeedActive.value) void activateLatestContributions();
      return;
    }
    // A range slider rewrites the filters on every step of a drag.
    const timer = setTimeout(() => {
      if (isFeedActive.value) void activateLatestContributions();
    }, FILTER_SETTLE_MS);
    onWatcherCleanup(() => {
      clearTimeout(timer);
    });
  }

  // Responses arriving after disposal must not repopulate the retired store.
  onScopeDispose(invalidateLatestContributions);

  return {
    loadedFeed,
    contributions,
    isLoading,
    isLoadingMore,
    hasLoadMoreError,
    projectCount,
    hasLoadError,
    hasCountError,
    isFeedStale,
    isFeedActive,
    hasMore,
    exploreView,
    osmTabTarget,
    isOsmIncluded,
    mapArea,
    activateLatestContributions,
    observeContributionCount,
    loadMoreLatestContributions,
    invalidateLatestContributions,
    setMapArea,
    clearMapArea,
  };
});
