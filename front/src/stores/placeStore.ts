import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { useRoute } from "vue-router";
import { parsePlacePage, placePageSize, type PlaceProject, type PlacesPage } from "@shared/places";
import { trpc } from "@/client";
import { projectFilterInput } from "@/services/core/filters";

export const usePlaceStore = defineStore("places", () => {
  const route = useRoute();
  const path = computed(() => (route.name === "Places" ? route.path : null));
  const page = computed(() => parsePlacePage(route.query.page) ?? 0);
  const data = shallowRef<PlacesPage | null>(null);
  const city = computed(() => (data.value?.kind === "city" ? data.value : null));
  const revision = ref(0);
  const loading = ref(false);
  const failed = ref(false);
  const refresh = () => revision.value++;

  // The URL identifies the starting page. Scrolling never changes the route or the camera.
  const appended = shallowRef<PlaceProject[][]>([]);
  const batches = computed(() => (city.value ? [city.value.projects, ...appended.value] : []));
  const nextPage = computed(() => {
    const current = city.value;
    if (!current) return null;
    const last = current.page + appended.value.length;
    return last * placePageSize < current.count ? last + 1 : null;
  });
  const loadingMore = ref(false);
  const moreFailed = ref(false);
  let request: AbortController | undefined;

  function cancelMore() {
    request?.abort();
    request = undefined;
    loadingMore.value = false;
    moreFailed.value = false;
  }

  watch(
    [city, loading, projectFilterInput],
    ([current], [previous]) => {
      cancelMore();
      if (current !== previous) appended.value = [];
    },
    { flush: "sync" },
  );
  onScopeDispose(cancelMore);

  async function loadMore() {
    const current = city.value;
    const next = nextPage.value;
    if (!current || next === null || loading.value || failed.value || request) return;
    request = new AbortController();
    const { signal } = request;
    loadingMore.value = true;
    moreFailed.value = false;
    try {
      const result = await trpc.places.results.query(
        {
          slug: current.place.slug,
          page: next,
          ...projectFilterInput.value,
        },
        { signal },
      );
      if (signal.aborted) return;
      if (!result || result.count !== current.count) {
        refresh();
        return;
      }
      appended.value = [...appended.value, result.projects];
    } catch {
      if (!signal.aborted) moreFailed.value = true;
    } finally {
      if (!signal.aborted) {
        loadingMore.value = false;
        request = undefined;
      }
    }
  }

  return {
    path,
    page,
    data,
    city,
    revision,
    refresh,
    loading,
    failed,
    batches,
    nextPage,
    loadMore,
    loadingMore,
    moreFailed,
  };
});
