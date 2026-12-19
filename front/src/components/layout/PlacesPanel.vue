<template>
  <section class="flex min-h-0 flex-1 flex-col" :aria-busy="store.loading">
    <div
      v-if="store.failed"
      class="flex items-center justify-between gap-2 p-3 text-sm"
      role="alert"
    >
      {{ t(store.data ? "contribution.refreshError" : "contribution.loadError") }}
      <Button :label="t('common.retry')" size="small" severity="secondary" @click="store.refresh" />
    </div>
    <div ref="scroll" class="min-h-0 flex-1 overflow-y-auto overscroll-contain text-color">
      <template v-if="directory">
        <h1 class="px-4 pt-4 text-xl font-semibold tracking-tight">
          {{ directory.kind === "country" ? name(directory.country) : t("places.directory") }}
          <span
            v-if="directory.kind === 'country'"
            class="ms-2 text-sm font-normal text-muted-color tabular-nums"
          >
            {{ n(directory.country.count) }}
          </span>
        </h1>
        <input
          v-model="search"
          type="search"
          maxlength="100"
          @keydown.enter.prevent="openFirst"
          :placeholder="searchLabel"
          :aria-label="searchLabel"
          class="mx-4 mt-3 w-[calc(100%-2rem)] rounded-md border border-surface bg-content-background px-3 py-2 text-sm text-color focus:outline-primary-color"
        />
        <nav class="mt-3" :aria-busy="searching">
          <RouterLink
            v-for="{ place, detail } in entries"
            :key="place.slug"
            :to="placePath(place.slug)"
            class="flex items-center gap-3 border-t border-surface px-4 py-3 text-sm hover:bg-(--p-content-hover-background)"
          >
            <span class="min-w-0 flex-1 font-medium">
              <bdi>{{ name(place) }}</bdi>
              <span
                v-if="place.nativeName && place.nativeName !== name(place)"
                class="block text-xs font-normal text-muted-color"
                dir="auto"
              >
                {{ place.nativeName }}
              </span>
            </span>
            <span class="text-muted-color tabular-nums">{{ detail }}</span>
            <i class="pi pi-chevron-right text-xs! text-muted-color" aria-hidden="true" />
          </RouterLink>
        </nav>
        <button
          v-if="hasMorePlaces && !searchFailed"
          ref="morePlaces"
          type="button"
          :disabled="searching"
          class="w-full cursor-pointer p-3 text-sm text-primary-color hover:underline"
          @click="loadPlaces()"
        >
          {{ t(searching ? "common.loading" : "places.morePlaces") }}
        </button>
        <div v-if="searchFailed" class="flex items-center justify-between p-4 text-sm" role="alert">
          {{ t("contribution.loadError") }}
          <Button
            :label="t('common.retry')"
            size="small"
            severity="secondary"
            @click="loadPlaces()"
          />
        </div>
        <p v-else-if="!entries.length" class="p-4 text-sm text-muted-color" role="status">
          {{ t(searching ? "common.loading" : "places.noResults") }}
        </p>
      </template>

      <template v-else-if="city">
        <div class="px-4 py-3">
          <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <component
              :is="ui.detailVisible ? 'h2' : 'h1'"
              class="min-w-0 text-xl leading-tight font-semibold tracking-tight"
            >
              <button
                type="button"
                class="flex max-w-full cursor-pointer items-center gap-2 text-start hover:text-primary-color"
                :title="t('places.showOnMap', { city: name(city.place) })"
                @click="frameCity()"
              >
                <bdi class="min-w-0 wrap-break-word">{{ name(city.place) }}</bdi>
                <svg
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  class="shrink-0 text-muted-color"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="8" r="3.5" />
                  <path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3" />
                </svg>
              </button>
            </component>
            <RouterLink
              :to="placePath(city.country.slug)"
              class="text-sm wrap-break-word text-primary-color hover:underline"
            >
              <bdi>{{ name(city.country) }}</bdi>
            </RouterLink>
          </div>
          <div class="mt-1 flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
            <span class="font-medium tabular-nums" role="status">{{ total(city.count) }}</span>
            <button
              v-if="activeFilterCount"
              class="cursor-pointer text-primary-color hover:underline"
              @click="resetFilters"
            >
              {{ t("places.clearFilters") }}
            </button>
          </div>
          <template v-if="city.statuses.length">
            <div class="mt-2.5 flex h-1 overflow-hidden rounded-full" aria-hidden="true">
              <span
                v-for="{ status, count } in city.statuses"
                :key="status"
                class="min-w-px basis-0"
                :class="[
                  statusColor[status],
                  {
                    'opacity-30':
                      selectedStatusFilters.length && !selectedStatusFilters.includes(status),
                  },
                ]"
                :style="{ flexGrow: count }"
              />
            </div>
            <div class="mt-1.5 flex flex-wrap gap-x-3 text-xs">
              <button
                v-for="{ status, count } in city.statuses"
                :key="status"
                type="button"
                class="inline-flex min-h-6 cursor-pointer items-center gap-1 text-muted-color hover:underline aria-pressed:text-primary-color aria-pressed:underline"
                :aria-pressed="selectedStatusFilters.includes(status)"
                @click="toggleFilter(status)"
              >
                <span
                  class="size-1.5 shrink-0 rounded-full"
                  :class="statusColor[status]"
                  aria-hidden="true"
                />
                <span class="font-medium tabular-nums">{{ n(count) }}</span>
                {{ t("timelineStatus." + status) }}
              </button>
            </div>
          </template>
        </div>
        <div v-if="!city.count" class="p-4 text-sm text-muted-color">{{ t("places.empty") }}</div>
        <RouterLink
          v-if="city.page > 1 && !activeFilterCount"
          :to="placePath(city.place.slug, city.page - 1)"
          class="block border-t border-surface p-3 text-center text-sm text-primary-color hover:underline"
        >
          {{ t("places.previousProjects") }}
        </RouterLink>
        <ul
          v-for="(batch, index) in store.batches"
          :key="index"
          class="m-0 list-none p-0 [content-visibility:auto] [contain-intrinsic-block-size:auto_1800px]"
        >
          <li v-for="row in batch" :key="row.id" class="border-t border-content-border-color/50">
            <component
              :is="row.slug ? 'a' : 'button'"
              v-bind="
                row.slug ? { href: '/project/' + encodeURIComponent(row.slug) } : { type: 'button' }
              "
              class="block w-full cursor-pointer"
              :aria-current="ui.selectedProjectId === row.id ? 'true' : undefined"
              @click="selectProject($event, row)"
            >
              <ExploreRow
                class="project-row"
                :target="{ kind: 'project', projectId: row.id }"
                :location="row"
                :filename="row.filename"
                :title="row.name || tag(row.tag) || t('project.unnamed')"
                :tag="row.name ? row.tag : null"
                :subtitle="t('timelineStatus.' + row.status)"
              >
                <span
                  v-if="row.opening && upcoming(row.opening)"
                  class="block text-xs text-muted-color"
                >
                  {{ t("project.dates.expectedOpening") }} ·
                  {{ formatProjectDate(row.opening, locale, "short") }}
                </span>
              </ExploreRow>
            </component>
          </li>
        </ul>
        <div
          v-if="store.nextPage && !store.failed"
          ref="more"
          class="flex items-center justify-center gap-2 border-t border-surface p-3 text-sm"
          :aria-busy="store.loadingMore"
        >
          <span v-if="store.moreFailed" role="alert">{{ t("contribution.loadMoreError") }}</span>
          <component
            :is="activeFilterCount ? 'button' : 'a'"
            v-bind="
              activeFilterCount
                ? { type: 'button' }
                : { href: placePath(city.place.slug, store.nextPage) }
            "
            class="cursor-pointer text-primary-color hover:underline"
            @click="loadMore"
          >
            {{
              t(
                store.moreFailed
                  ? "common.retry"
                  : store.loadingMore
                    ? "common.loading"
                    : "places.moreProjects",
              )
            }}
          </component>
        </div>
      </template>
      <p v-else-if="!store.failed" role="status" class="p-4 text-sm text-muted-color">
        {{ t(store.loading ? "common.loading" : "places.missing") }}
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, shallowRef, ref, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { frameProject } from "@/services/project/projectDeepLink";
import { useI18n } from "vue-i18n";
import { storeToRefs } from "pinia";
import { formatProjectDate } from "@shared/projectDates";
import { placeName, placePath, type PlaceProject } from "@shared/places";
import type { TimelineStatus } from "@shared/types/project";
import { usePlaceStore } from "@/stores/placeStore";
import { useUiStore } from "@/stores/uiStore";
import { trpc, type RouterOutput } from "@/client";
import { frameCity } from "@/services/project/placeNavigation";
import {
  activeFilters,
  activeFilterCount,
  clearActiveFilter,
  selectedStatusFilters,
  showOnlyWithImages,
  toggleFilter,
} from "@/services/core/filters";
import ExploreRow from "./ExploreRow.vue";
import { normalizePlaceName, directoryEntries } from "@/services/project/placeSearch";

const { t, te, n, locale } = useI18n();
const statusColor: Record<TimelineStatus, string> = {
  under_construction: "bg-primary-color",
  proposed: "bg-(--p-text-muted-color)",
  planned: "bg-amber-600 dark:bg-amber-400",
  completed: "bg-emerald-600 dark:bg-emerald-400",
  canceled: "bg-red-600 dark:bg-red-400",
};
const ui = useUiStore();
const store = usePlaceStore();
const { city } = storeToRefs(store);
const scroll = useTemplateRef("scroll");
const directory = computed(() => (store.data && store.data.kind !== "city" ? store.data : null));
const more = useTemplateRef("more");
const search = ref("");
const searchLabel = computed(() =>
  t(directory.value?.kind === "country" ? "places.findPlace" : "places.findLocation"),
);
const name = (place: Parameters<typeof placeName>[0]) => placeName(place, locale.value);
const total = (count: number) => t("places.total", { count: n(count) }, count);
const tag = (value: string | null) => (value && te(`tags.${value}`) ? t(`tags.${value}`) : value);
const upcoming = (date: string | null) =>
  date && date >= new Date().toISOString().slice(0, date.length);
const router = useRouter();
const results = shallowRef<RouterOutput["places"]["search"]["rows"]>([]);
const morePlaces = useTemplateRef("morePlaces");
const hasMorePlaces = ref(false);
const searching = ref(false);
const searchFailed = ref(false);
let searchSignal: AbortSignal | undefined;
const term = computed(() => search.value.trim());
const normalized = computed(() => normalizePlaceName(term.value));

watch([term, directory, locale], ([, data], _, onCleanup) => {
  results.value = [];
  hasMorePlaces.value = false;
  searchFailed.value = false;
  searching.value = false;
  scroll.value?.scrollTo({ top: 0 });
  if (data?.kind !== "directory" || !normalized.value || /^[a-z0-9]$/.test(normalized.value))
    return;

  const controller = new AbortController();
  searchSignal = controller.signal;
  searching.value = true;
  const timer = setTimeout(() => void fetchPlaces(controller.signal), 180);
  onCleanup(() => {
    clearTimeout(timer);
    controller.abort();
  });
});

function loadPlaces() {
  if (!searchSignal || searchSignal.aborted || searching.value) return;
  searching.value = true;
  void fetchPlaces(searchSignal);
}

async function fetchPlaces(signal: AbortSignal) {
  searchFailed.value = false;
  try {
    const result = await trpc.places.search.query(
      {
        term: term.value,
        locale: locale.value === "fr" ? "fr" : "en",
        offset: results.value.length,
      },
      { signal },
    );
    if (signal.aborted) return;
    results.value = [...results.value, ...result.rows];
    hasMorePlaces.value = result.hasMore;
  } catch {
    if (!signal.aborted) searchFailed.value = true;
  } finally {
    if (!signal.aborted) searching.value = false;
  }
}

const entries = computed(() =>
  directory.value
    ? directoryEntries(directory.value, results.value, normalized.value, locale.value, total, n)
    : [],
);

function loadMore(event: MouseEvent) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)
    return;
  event.preventDefault();
  void store.loadMore();
}

function observeMore(
  element: HTMLElement | null,
  load: () => void,
  cleanup: (stop: () => void) => void,
) {
  if (!element || typeof IntersectionObserver === "undefined") return;
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (entry?.isIntersecting) load();
    },
    { root: scroll.value, rootMargin: "0px 0px 400px" },
  );
  observer.observe(element);
  cleanup(() => observer.disconnect());
}

watch(
  [morePlaces, searching],
  ([element, busy], _, cleanup) => {
    if (!busy) observeMore(element, loadPlaces, cleanup);
  },
  { flush: "post" },
);

watch(
  [more, () => store.nextPage, () => store.loading, () => store.moreFailed],
  ([element, page, loading, failed], _, cleanup) => {
    if (!page || loading || failed) return;
    observeMore(
      element,
      () => {
        if (page === store.nextPage) void store.loadMore();
      },
      cleanup,
    );
  },
  { flush: "post" },
);

function openFirst(event: KeyboardEvent) {
  const first = entries.value[0];
  if (first && !event.isComposing) void router.push(placePath(first.place.slug));
}

function resetFilters() {
  for (const filter of activeFilters.value) clearActiveFilter(filter);
  showOnlyWithImages.value = false;
}

function selectProject(event: MouseEvent, project: PlaceProject) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
    return;
  event.preventDefault();
  ui.select({ kind: "project", projectId: project.id });
  frameProject(project);
}

watch(
  () => store.data,
  () => {
    search.value = "";
    scroll.value?.scrollTo({ top: 0 });
  },
);
</script>

<style scoped>
[aria-current="true"] .project-row {
  background-color: color-mix(in srgb, var(--p-primary-color) 15%, transparent);
  box-shadow: inset 3px 0 var(--p-primary-color);
}
</style>
