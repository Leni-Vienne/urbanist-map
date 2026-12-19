import { computed, nextTick, onScopeDispose, watch } from "vue";
import { onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import { LngLatBounds } from "maplibre-gl";
import { countryCode, matchesPlacePage, placePath, type PlacesPage } from "@shared/places";
import { trpc } from "@/client";
import type { LatLng } from "@/types";
import { projectKey, projectReference, mapHash } from "./projectDeepLink";
import { useExploreStore, type ExploreView } from "@/stores/exploreStore";
import { usePlaceStore } from "@/stores/placeStore";
import { useUiStore } from "@/stores/uiStore";
import { projectFilterInput, activeFilterCount } from "@/services/core/filters";
import { getMapOrNull, onMapReady } from "@/services/core/map";
import { mobileAwareFlyToBounds, MOBILE_CONTENT_TOP_INSET } from "@/services/core/mapNavigation";

const explorePaths = { images: "/", all: "/projects", location: "/places" };

export function usePushExploreList() {
  const router = useRouter();
  const route = useRoute();
  const ui = useUiStore();
  return (view: ExploreView) => {
    const id = ui.detailVisible ? ui.selectedProjectId : null;
    // The first selection can still be loading when the user changes lists.
    const project = projectKey(route) ?? (id ? projectReference(id) : undefined);
    return router.push({ path: explorePaths[view], query: { project }, hash: mapHash(route) });
  };
}

export function useOpenExploreView() {
  const route = useRoute();
  const ui = useUiStore();
  const pushList = usePushExploreList();
  return (view: ExploreView) => {
    if (ui.activeTab !== "explore" && !ui.selectTab("explore")) return false;
    if (view === "location" && route.name === "Places") return true;
    if (explorePaths[view] !== route.path) void pushList(view);
    return true;
  };
}

export function useOpenCity() {
  const router = useRouter();
  const store = usePlaceStore();
  const ui = useUiStore();
  return (slug: string | null, center?: LatLng) => {
    if (!slug) {
      if (store.path) void router.push("/projects");
      else ui.select(null);
      return;
    }
    const path = placePath(slug);
    if (router.currentRoute.value.path !== path) {
      void router.push({
        path,
        state: center ? { labelLat: center.lat, labelLng: center.lng } : undefined,
      });
    }
    if (store.path === path) frameCity(false, center);
  };
}

export function frameCity(instant = false, center?: LatLng) {
  const city = usePlaceStore().city;
  if (city && getMapOrNull())
    mobileAwareFlyToBounds(new LngLatBounds(city.bounds), {
      maxZoom: 16,
      instant,
      center,
      mobileTopInset: MOBILE_CONTENT_TOP_INSET,
    });
}

function initialData(slug: string | undefined, page: number): PlacesPage | null {
  const script = document.getElementById("initial-places");
  if (!script) return null;
  script.remove();
  try {
    const data: unknown = JSON.parse(script.textContent);
    return matchesPlacePage(data, slug, page) ? data : null;
  } catch {
    // A missing bootstrap payload falls through to the same API as in-app navigation.
  }
  return null;
}

export function usePlaceNavigation() {
  const route = useRoute();
  const router = useRouter();
  const store = usePlaceStore();
  const explore = useExploreStore();
  const ui = useUiStore();
  let frame: (() => void) | undefined;
  let needsFit = false;
  let first = true;

  onBeforeRouteUpdate((to) => {
    if (to.name === "Places" && to.path !== route.path && ui.editor && !ui.closeEditor())
      return false;
    return true;
  });

  const slug = computed(() => {
    const value = route.params.place;
    return typeof value === "string" && value ? value : undefined;
  });
  const filters = computed(() =>
    slug.value && !countryCode(slug.value) ? projectFilterInput.value : undefined,
  );
  watch(filters, (next, previous) => {
    if (!store.path || store.page <= 1 || !next || !previous) return;
    void router.replace({ query: { ...route.query, page: undefined }, hash: mapHash(route) });
  });

  watch(
    [() => store.path, () => store.page, filters, () => store.revision],
    ([path, page, query], previous, onCleanup) => {
      const changing = path !== previous[0];
      if (changing) {
        frame?.();
        store.data = null;
        if (path) {
          explore.clearMapArea();
          if (ui.activeTab !== "explore") ui.selectTab("explore");
          ui.expandDrawer();
          needsFit = !projectKey(route) && (!first || !mapHash(route).startsWith("#map="));
        }
      }
      store.failed = false;
      store.loading = path !== null && page > 0;
      if (!path || page === 0) {
        store.data = null;
        return;
      }

      const controller = new AbortController();
      const bootstrap =
        first && activeFilterCount.value === 0 ? initialData(slug.value, page) : null;
      const city = store.city;
      const instant = first;
      const timer =
        !changing && page === previous[1]
          ? setTimeout(() => {
              void load();
            }, 180)
          : undefined;
      if (!timer) void load();
      onCleanup(() => {
        clearTimeout(timer);
        controller.abort();
      });

      async function load() {
        const { signal } = controller;
        try {
          if (city && !bootstrap) {
            const results = await trpc.places.results.query(
              { slug: city.place.slug, page, ...query },
              { signal },
            );
            if (signal.aborted) return;
            const { place, country, bounds } = city;
            store.data = results && { kind: "city", place, country, bounds, ...results };
            return;
          }
          const result =
            bootstrap ??
            (await trpc.places.page.query({ slug: slug.value, page, ...query }, { signal }));
          if (signal.aborted) return;
          store.data = result;
          if (result?.kind === "city" && needsFit) {
            needsFit = false;
            const { labelLat, labelLng } = router.options.history.state;
            const center =
              typeof labelLat === "number" && typeof labelLng === "number"
                ? { lat: labelLat, lng: labelLng }
                : undefined;
            frame = onMapReady(() => {
              void nextTick().then(() => {
                if (route.path === path && !ui.selectedProjectId) frameCity(instant, center);
              });
            });
          }
        } catch (error) {
          if (signal.aborted) return;
          console.error("Could not load places", error);
          store.failed = true;
        } finally {
          if (!signal.aborted) store.loading = false;
        }
      }
    },
    { immediate: true },
  );
  first = false;
  onScopeDispose(() => {
    frame?.();
    store.data = null;
  });
}
