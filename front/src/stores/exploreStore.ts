import { computed, onScopeDispose, onWatcherCleanup, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { trpc, type RouterOutput } from "@/client";
import { loadOrNull } from "@/services/core/errorHandling";
import { useUiStore } from "@/stores/uiStore";
import { usePublishedStore } from "./publishedStore";
import { usePlaceStore } from "./placeStore";
import { useRoute } from "vue-router";
import { projectFilterInput, mapArea, type MapArea } from "@/services/core/filters";

type LoadedFeed = RouterOutput["project"]["list"] & {
  queryKey: string;
  source: ExploreView;
};
type FeedCursor = LoadedFeed["nextCursor"];

export type ExploreView = "images" | "location" | "all";

const PAGE_SIZE = 20;
const FILTER_SETTLE_MS = 300;

export const useExploreStore = defineStore("explore", () => {
  const uiStore = useUiStore();

  // Public feed state is shared within this application and survives panel remounts.
  const loadedFeed = shallowRef<LoadedFeed | null>(null);
  const hasLoadError = ref(false);
  const hasLoadMoreError = ref(false);
  const hasCountError = ref(false);
  const projectCount = ref<number | null>(null);

  const route = useRoute();
  const place = usePlaceStore();
  const exploreView = computed<ExploreView>(() => {
    if (place.path) return "location";
    return route.name === "Home" ? "images" : "all";
  });
  const visibleFeed = computed(() =>
    loadedFeed.value?.source === exploreView.value ? loadedFeed.value : null,
  );
  const items = computed(() => visibleFeed.value?.items ?? []);
  const filters = computed(() => ({
    ...projectFilterInput.value,
    ...(mapArea.value && { mapArea: mapArea.value }),
  }));
  const countKey = computed(() => JSON.stringify(filters.value));
  const queryKey = computed(() => `${exploreView.value}|${countKey.value}`);
  const loadedCountKey = ref<string | null>(null);
  const isFeedStale = computed(() => visibleFeed.value?.queryKey !== queryKey.value);

  const pageRequest = shallowRef<{ controller: AbortController; more: boolean } | null>(null);
  let countRequest: AbortController | null = null;
  const isLoading = computed(() => pageRequest.value?.more === false);
  const isLoadingMore = computed(() => pageRequest.value?.more === true);

  const hasMore = computed(() => Boolean(visibleFeed.value?.nextCursor));
  const isFeedActive = computed(
    () => uiStore.activeTab === "explore" && exploreView.value !== "location",
  );

  async function refreshProjectCount(): Promise<void> {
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
          trpc.project.count.query(filters.value, {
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

  function observeProjectCount(): void {
    watch([countKey, loadedCountKey], scheduleProjectCount);
    watch(() => place.path, loadCount);
    loadCount();
  }

  function loadCount(): void {
    if (!place.path) void refreshProjectCount();
  }

  function scheduleProjectCount([key, loadedCount]: [string, string | null]): void {
    if (key === loadedCount) return;
    const timer = setTimeout(loadCount, FILTER_SETTLE_MS);
    onWatcherCleanup(() => clearTimeout(timer));
  }

  async function loadFirstPage(): Promise<void> {
    if (place.path || !isFeedStale.value || pageRequest.value) return;
    await loadPage(null);
  }

  async function loadMore(): Promise<void> {
    const pageCursor = visibleFeed.value?.nextCursor;
    if (!pageCursor || pageRequest.value || isFeedStale.value) return;
    await loadPage(pageCursor);
  }

  async function loadPage(pageCursor: FeedCursor): Promise<void> {
    const key = queryKey.value;
    const input = { ...filters.value, limit: PAGE_SIZE, cursor: pageCursor };
    const source = exploreView.value;
    const request = { controller: new AbortController(), more: pageCursor !== null };
    const { signal } = request.controller;
    pageRequest.value = request;
    try {
      const result = await loadOrNull(
        () =>
          source === "images"
            ? trpc.overlay.list.query(input, { signal })
            : trpc.project.list.query(input, { signal }),
        { signal },
      );
      if (pageRequest.value !== request) return;
      if (request.more) hasLoadMoreError.value = !result;
      else hasLoadError.value = !result;
      if (!result) return;
      loadedFeed.value = {
        queryKey: key,
        source,
        items: request.more ? [...items.value, ...result.items] : result.items,
        nextCursor: result.nextCursor,
      };
    } finally {
      if (pageRequest.value === request) pageRequest.value = null;
    }
  }

  const published = usePublishedStore();
  watch(
    () => published.revision,
    () => {
      if (place.path) place.refresh();
      cancelPageRequest();
      cancelCountRequest();
      loadedFeed.value = null;
      loadedCountKey.value = null;
      projectCount.value = null;
      if (isFeedActive.value) void loadFirstPage();
    },
    { flush: "sync" },
  );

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

  function setMapArea(bounds: MapArea | null) {
    const previous = countKey.value;
    mapArea.value = bounds;
    if (!place.path && previous !== countKey.value) void loadFirstPage();
  }

  // Cancel synchronously so active requests always belong to the live query, even after away/back.
  watch(queryKey, cancelPageRequest, { flush: "sync" });
  watch(countKey, cancelCountRequest, { flush: "sync" });

  watch([exploreView, countKey], refreshOnQueryChange);

  function refreshOnQueryChange(
    [nextSource]: [ExploreView, string],
    [previousSource]: [ExploreView, string],
  ): void {
    if (nextSource !== previousSource) {
      if (isFeedActive.value) void loadFirstPage();
      return;
    }
    // A range slider rewrites the filters on every step of a drag.
    const timer = setTimeout(() => {
      if (isFeedActive.value) void loadFirstPage();
    }, FILTER_SETTLE_MS);
    onWatcherCleanup(() => {
      clearTimeout(timer);
    });
  }

  onScopeDispose(() => {
    cancelPageRequest();
    cancelCountRequest();
  });

  return {
    items,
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
    loadFirstPage,
    observeProjectCount,
    loadMore,
    setMapArea,
    clearMapArea: () => setMapArea(null),
  };
});
