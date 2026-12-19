import { computed, nextTick, onScopeDispose, watch } from "vue";
import { onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import { LngLatBounds } from "maplibre-gl";
import {
  countryCode,
  matchesPlacePage,
  parsePlacePage,
  placePath,
  type PlacesPage,
} from "@shared/places";
import { trpc } from "@/client";
import type { LatLng } from "@/types";
import { usePlaceStore } from "@/stores/placeStore";
import { useUiStore } from "@/stores/uiStore";
import { useLatestContributionsStore, type ExploreView } from "@/stores/latestContributionsStore";
import { feedFilterInput, activeFilterCount } from "@/services/core/filters";
import { getMapOrNull, onMapReady } from "@/services/core/map";
import { mobileAwareFlyToBounds, MOBILE_CONTENT_TOP_INSET } from "@/services/core/mapNavigation";

export function useOpenExploreView() {
  const router = useRouter();
  const ui = useUiStore();
  const place = usePlaceStore();
  const feed = useLatestContributionsStore();
  return (view: ExploreView) => {
    if (!ui.selectTab("explore")) return false;
    const byLocation = view === "location";
    if (!byLocation) feed.isOsmIncluded = view === "all";
    if (byLocation === Boolean(place.path)) return true;

    const selected = ui.selectedProjectId;
    if (selected && router.currentRoute.value.name === "ProjectBySlug") {
      // The project owns the URL until its card closes.
      place.path = byLocation ? "/places" : null;
      place.page = 1;
      if (byLocation) feed.clearMapArea();
    } else {
      void router.push({
        path: byLocation ? "/places" : "/",
        hash: byLocation ? undefined : location.hash,
        state: selected ? { pendingSelection: selected } : undefined,
      });
    }
    return true;
  };
}

export function useOpenCity() {
  const router = useRouter();
  const store = usePlaceStore();
  const ui = useUiStore();
  return (slug: string | null, center?: LatLng) => {
    if (!slug) {
      if (store.path) void router.push("/");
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
  const ui = useUiStore();
  const feed = useLatestContributionsStore();
  let frame: (() => void) | undefined;
  let needsFit = false;
  let first = true;

  onBeforeRouteUpdate((to) => {
    if (to.name === "Places" && ui.editor && !ui.closeEditor()) return false;
    return true;
  });

  watch(
    [() => route.path, () => route.query.page],
    () => {
      if (route.name === "ProjectBySlug") return;
      if (route.name !== "Places") {
        store.path = null;
        return;
      }
      const changingPlace = store.path !== route.path;
      if (changingPlace) {
        store.path = route.path;
        feed.clearMapArea();
        ui.expandDrawer();
        needsFit = !first || !location.hash.startsWith("#map=");
      }
      if (changingPlace || ui.selectedProjectId) ui.selectTab("explore");
      if (router.options.history.state.pendingSelection !== ui.selectedProjectId) ui.select(null);
      store.page = parsePlacePage(route.query.page) ?? 0;
    },
    { immediate: true },
  );

  const slug = computed(() => store.path?.split("/")[2] || undefined);
  const filters = computed(() =>
    slug.value && !countryCode(slug.value) ? feedFilterInput.value : undefined,
  );
  watch(filters, (next, previous) => {
    if (!store.path || store.page <= 1 || !next || !previous) return;
    store.page = 1;
    if (route.name === "Places") void router.replace(store.path);
  });

  watch(
    [() => store.path, () => store.page, filters, () => store.revision],
    ([path, page, query], previous, onCleanup) => {
      const changing = path !== previous[0];
      if (changing) {
        frame?.();
        store.data = null;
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
    store.path = null;
    store.data = null;
  });
}
