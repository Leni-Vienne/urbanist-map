<template>
  <div ref="explorePanel" class="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
    <div
      v-if="hasFeedFilters"
      class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-surface px-2 py-2"
    >
      <button v-if="mapArea" type="button" :class="filterChipClass" @click="clearMapArea">
        {{ t("contribution.mapArea") }}
        <i class="pi pi-times text-[0.6rem] text-muted-color"></i>
      </button>
      <button
        v-for="filter in activeFilters"
        :key="filterKey(filter)"
        type="button"
        :class="filterChipClass"
        @click="clearActiveFilter(filter)"
      >
        {{ filterLabel(filter) }}
        <i class="pi pi-times text-[0.6rem] text-muted-color"></i>
      </button>
    </div>

    <div
      ref="feedResults"
      class="relative flex min-h-0 flex-1 flex-col"
      tabindex="-1"
      role="region"
      :aria-label="t('contribution.projects')"
    >
      <div
        v-if="hasLoadError"
        class="feed-load-error flex items-center gap-2 px-2 py-2 text-sm"
        :class="
          rows.length > 0
            ? 'shrink-0 justify-between border-b border-surface'
            : 'flex-1 flex-col justify-center text-center'
        "
        role="status"
      >
        <span>{{
          t(rows.length > 0 ? "contribution.refreshError" : "contribution.loadError")
        }}</span>
        <Button
          :label="t('common.retry')"
          :loading="isLoading"
          severity="secondary"
          size="small"
          @click="retryFeed"
        />
      </div>
      <div v-else-if="isFeedStale && rows.length > 0" class="sr-only" role="status">
        {{ t("contribution.updatingResults") }}
      </div>
      <Listbox
        v-if="rows.length > 0"
        ref="projectList"
        class="explore-project-list flex! min-h-0 min-w-0 flex-1 flex-col rounded-none! border-0! shadow-none!"
        :model-value="selectedRowId"
        :options="rows"
        option-label="title"
        option-value="contribution.id"
        data-key="contribution.id"
        :ariaLabel="t('contribution.projects')"
        :select-on-focus="false"
        :meta-key-selection="true"
        :auto-option-focus="true"
        :focus-on-hover="false"
        scroll-height="100%"
        :virtual-scroller-options="virtualScrollerOptions"
        :pt="{
          listContainer: { class: 'min-h-0 flex-1 overflow-hidden!' },
          hiddenFirstFocusableEl: { class: 'project-list-entry' },
          list: {
            class: 'w-full! min-w-0! p-0! gap-0!',
            'aria-busy': isLoading || (isFeedStale && !hasLoadError) || isLoadingMore,
          },
          option: { class: 'p-0! rounded-none!', 'aria-setsize': hasMore ? -1 : rows.length },
          virtualScroller: {
            root: { class: 'contribution-scroll-area panel-scrollbar h-full! overscroll-contain' },
          },
        }"
        @change="handleRowChange"
      >
        <template #option="{ option: row }">
          <div
            :ref="(element) => setRowElement(row.contribution.id, element)"
            class="flex h-full min-w-0 w-full items-center gap-3 py-2 pr-2 transition-colors duration-150 hover:bg-black/5 dark:hover:bg-white/10"
            :class="isMobile ? 'pl-2' : 'pl-4'"
            @mouseenter="handleContributionHover(row.contribution, row.color)"
            @mouseleave="clearContributionHover(row.contribution.id)"
          >
            <img
              v-if="row.thumbnailUrl && !imageErrors[row.contribution.id]"
              :src="row.thumbnailUrl"
              class="size-13 shrink-0 rounded-lg border border-surface object-cover min-[769px]:size-15"
              alt=""
              :crossorigin="row.crossorigin"
              @error="handleImageError(row.contribution.id)"
            />

            <!-- Contribution info -->
            <div class="flex-1 min-w-0">
              <h2
                class="text-sm font-semibold truncate leading-tight mb-0.5"
                :class="row.isPlaceholderTitle ? 'text-muted-color italic' : 'text-color'"
              >
                {{ row.title }}
              </h2>
              <p
                v-if="row.tag || row.subtitle"
                class="flex min-w-0 items-center gap-2 text-[13px] text-muted-color"
              >
                <span v-if="row.tag" class="flex min-w-0 max-w-[55%] shrink-0 items-center gap-1.5">
                  <ProjectTagIcon
                    :tag="row.tag"
                    :style="{ color: row.color }"
                    class="size-3.5 shrink-0 text-sm!"
                  />
                  <span class="truncate">{{ row.tagLabel }}</span>
                </span>
                |
                <span v-if="row.subtitle" class="min-w-0 truncate">{{ row.subtitle }}</span>
              </p>
            </div>
          </div>
        </template>
      </Listbox>
      <PanelEmptyState
        v-else-if="!isFeedStale && hasNarrowedQuery"
        icon="filter-slash"
        :message="t('contribution.noMatchingContributions')"
        :sub-message="t('contribution.tryWideningFilters')"
      />

      <PanelEmptyState
        v-else-if="!isFeedStale"
        icon="image"
        :message="t('contribution.noContributionsFound')"
        :sub-message="t('contribution.beFirstToAdd')"
      />

      <div
        v-if="isFeedStale && !hasLoadError && rows.length === 0"
        class="flex flex-col items-center justify-center p-12 text-center text-(--p-text-color-secondary)"
      >
        <i class="pi pi-spin pi-spinner text-2xl mb-4"></i>
        <p>{{ t("contribution.loadingContributions") }}</p>
      </div>
    </div>

    <!-- Listbox's footer is outside its scroller; place this after the virtual rows instead. -->
    <Teleport
      v-if="
        scrollAreaRef &&
        rows.length > 0 &&
        !hasMore &&
        !isOsmIncluded &&
        !hasFeedFilters &&
        !isLoading &&
        !isFeedStale &&
        !hasLoadMoreError
      "
      :to="scrollAreaRef"
    >
      <div
        class="absolute inset-x-0 flex p-2 transition-colors duration-150 hover:bg-black/5 dark:hover:bg-white/10"
        :style="{ top: `${rows.length * virtualScrollerOptions.itemSize}px` }"
      >
        <Button
          :label="t('contribution.moreProjectsWithOsm')"
          variant="text"
          size="small"
          class="w-full hover:bg-transparent!"
          @click="isOsmIncluded = true"
        />
      </div>
    </Teleport>

    <div
      v-if="rows.length > 0 && hasLoadMoreError && !isFeedStale"
      class="feed-load-error shrink-0 flex items-center justify-between gap-2 border-t border-surface px-2 py-1 text-xs"
      role="status"
    >
      <span>{{ t("contribution.loadMoreError") }}</span>
      <Button
        :label="t('common.retry')"
        :loading="isLoadingMore"
        :disabled="isLoading || isFeedStale"
        severity="secondary"
        size="small"
        text
        @click="retryFeed"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  useTemplateRef,
  type ComponentPublicInstance,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import Listbox, { type ListboxChangeEvent } from "primevue/listbox";
import type { VirtualScrollerLazyEvent } from "primevue/virtualscroller";
import { storeToRefs } from "pinia";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";
import {
  activeFilters,
  clearActiveFilter,
  formatSizeM,
  type ActiveFilter,
} from "@/services/core/filters";
import { buildThumbnailUrl, imageRequiresCredentials } from "@/utils/imageUrl";
import { getProjectTagColor } from "@/constants/projectTags";
import PanelEmptyState from "@/components/common/PanelEmptyState.vue";
import ProjectTagIcon from "@/components/common/ProjectTagIcon.vue";
import { boundaryLocationParts, formatBoundaryLocation } from "@/utils/locationDisplay";
import { useImageErrors } from "@/composables/ui/useImageErrors";
import { useFocusStore, type FocusTarget } from "@/stores/focusStore";
import { useUiStore } from "@/stores/uiStore";
import { isMobile } from "@/services/core/viewport";

import { useScrollAnchor } from "@/composables/ui/useScrollAnchor";
import { mobileAwareFlyToBounds } from "@/services/core/mapNavigation";
import type { LatestContribution } from "@/types/index";
import { selectAndCenterOverlay } from "@/services/overlay/navigation";
import { isValidQuad } from "@/services/overlay/transform";
import { overlayWireToData } from "@/utils/typeFactories";
import { getMapOrNull } from "@/services/core/map";

import { LngLatBounds, Marker } from "maplibre-gl";

const feedStore = useLatestContributionsStore();
const {
  contributions,
  isLoading,
  isLoadingMore,
  hasLoadError,
  hasLoadMoreError,
  isFeedStale,
  hasMore,
  isOsmIncluded,
  mapArea,
} = storeToRefs(feedStore);
const { activateLatestContributions, loadMoreLatestContributions, clearMapArea } = feedStore;

const { t, te, locale } = useI18n();
const uiStore = useUiStore();
const focusStore = useFocusStore();
const { detailVisible } = storeToRefs(uiStore);
const explorePanel = useTemplateRef<HTMLElement>("explorePanel");

const { imageErrors, handleImageError } = useImageErrors();

const hasFeedFilters = computed(() => activeFilters.value.length > 0 || mapArea.value !== null);
// Drives the empty-state copy: an empty list means something different when the query was narrowed.
// Leaving OSM out is itself a narrowing, so the default community-only view counts.
const hasNarrowedQuery = computed(() => hasFeedFilters.value || !isOsmIncluded.value);

// Applied-filter pill, shared by the map-area chip and the per-filter chips.
const filterChipClass =
  "inline-flex items-center gap-1 pl-2 pr-1.5 py-0.5 rounded-full text-xs font-medium bg-(--p-content-hover-background) text-color border border-surface cursor-pointer transition-colors duration-150 hover:bg-black/5 dark:hover:bg-white/10";

// A nameless contribution is identified by where it is: the deepest known place becomes its title
// and the rest of the breadcrumb its subtitle. Only one that is nameless and placeless falls back
// to a placeholder.
function getHeadings(contribution: LatestContribution) {
  if (contribution.name) {
    const location = formatBoundaryLocation(contribution, locale.value);
    return {
      title: contribution.name,
      isPlaceholder: false,
      subtitle: location || t("project.noLocation"),
    };
  }
  const [place, ...ancestors] = boundaryLocationParts(contribution, locale.value);
  if (place) {
    return {
      title: place,
      isPlaceholder: false,
      subtitle: ancestors.join(", "),
    };
  }
  const fallback =
    targetOf(contribution).kind === "overlay" ? "overlay.untitled" : "project.unnamed";
  return { title: t(fallback), isPlaceholder: true, subtitle: t("project.noLocation") };
}

const rows = computed(() =>
  contributions.value.map((contribution) => {
    const { filename } = contribution;
    const tag = contribution.tags[0];
    const thumbnailUrl = filename ? buildThumbnailUrl(filename) : null;
    const { title, isPlaceholder, subtitle } = getHeadings(contribution);
    return {
      contribution,
      thumbnailUrl,
      title,
      subtitle,
      tag,
      tagLabel: tag && (te(`tags.${tag}`) ? t(`tags.${tag}`) : tag),
      isPlaceholderTitle: isPlaceholder,
      color: getProjectTagColor(contribution.tags),
      crossorigin:
        thumbnailUrl && imageRequiresCredentials(thumbnailUrl)
          ? ("use-credentials" as const)
          : undefined,
    };
  }),
);
function filterKey(filter: ActiveFilter): string {
  return JSON.stringify(filter);
}

function formatFilterDate(ms: number): string {
  return new Date(ms).toLocaleDateString(locale.value);
}

function filterLabel(filter: ActiveFilter): string {
  switch (filter.kind) {
    case "tag":
      return te(`tags.${filter.slug}`) ? t(`tags.${filter.slug}`) : filter.slug;
    case "untagged":
      return t("map.controls.untagged");
    case "status":
      return t(`timelineStatus.${filter.status}`);
    case "name":
      return t(`map.controls.${filter.value}`);
    case "size":
      return filter.min > 0 ? `≥ ${formatSizeM(filter.min)}` : `≤ ${formatSizeM(filter.max)}`;
    case "date":
      return filter.min > 0
        ? `${t("map.controls.lastModifiedFrom")} ${formatFilterDate(filter.min)}`
        : `${t("map.controls.lastModifiedTo")} ${formatFilterDate(filter.max)}`;
    case "images":
      return t("map.controls.onlyWithImages");
    default:
      return "";
  }
}

function targetOf(contribution: LatestContribution): FocusTarget {
  const { projectId } = contribution;
  if (contribution.type === "overlay") {
    if (contribution.kind === "map" && isValidQuad(contribution.corners))
      return { kind: "overlay", overlayId: contribution.id, projectId };
    if (contribution.kind === "render") return { kind: "project", projectId, media: "render" };
  }
  return { kind: "project", projectId };
}

function handleContributionClick(contribution: LatestContribution) {
  if (isMobile.value) {
    clearContributionHover();
  }

  if (
    contribution.type === "overlay" &&
    contribution.kind === "map" &&
    isValidQuad(contribution.corners)
  ) {
    const { id, filename, projectId, caption, corners, version } = contribution;
    selectAndCenterOverlay(
      overlayWireToData({
        id,
        filename,
        projectId,
        caption,
        corners,
        version,
        status: "approved" as const,
      }),
    );
    return;
  }
  const media =
    contribution.type === "overlay" && contribution.kind === "render" ? "render" : undefined;
  focusStore.selectProject(contribution.projectId, media);
  if (contribution.bounds) {
    mobileAwareFlyToBounds(new LngLatBounds(contribution.bounds), { maxZoom: 18 });
  }
}

// The row whose detail is shown above the list, so the list still says which one the panel
// describes. An overlay selection carries its parent project id too, so match on the row's own kind.
function isSelectedRow(contribution: LatestContribution): boolean {
  const target = targetOf(contribution);
  if (target.kind === "overlay") return target.overlayId === focusStore.selectedOverlayId;
  return target.projectId === focusStore.selectedProjectId;
}

let hoveredContributionId: string | null = null;
let locationBeacon: Marker | null = null;

function handleContributionHover(contribution: LatestContribution, color: string): void {
  hoveredContributionId = contribution.id;
  focusStore.setHoverTarget(targetOf(contribution));

  locationBeacon?.remove();
  locationBeacon = null;
  if (typeof contribution.lat !== "number" || typeof contribution.lng !== "number") return;
  const map = getMapOrNull();
  if (!map) return;

  const element = document.createElement("div");
  element.className = "explore-project-beacon";
  element.style.setProperty("--beacon-color", color);
  locationBeacon = new Marker({ element, anchor: "center" })
    .setLngLat([contribution.lng, contribution.lat])
    .addTo(map);
}

function clearContributionHover(contributionId?: string): void {
  if (!hoveredContributionId) return;
  if (contributionId && contributionId !== hoveredContributionId) return;
  hoveredContributionId = null;
  focusStore.setHoverTarget(null);
  locationBeacon?.remove();
  locationBeacon = null;
}

const projectList = useTemplateRef<ComponentPublicInstance>("projectList");
const feedResults = useTemplateRef<HTMLElement>("feedResults");
const rowElements = new Map<string, HTMLElement>();

function setRowElement(
  contributionId: string,
  element: Element | ComponentPublicInstance | null,
): void {
  if (element instanceof HTMLElement) {
    rowElements.set(contributionId, element);
  } else {
    rowElements.delete(contributionId);
    clearContributionHover(contributionId);
  }
}

const listElement = computed(() => {
  const element: unknown = projectList.value?.$el;
  return element instanceof HTMLElement ? element : null;
});
const scrollAreaRef = computed(
  () => listElement.value?.querySelector<HTMLElement>(".contribution-scroll-area") ?? null,
);
const { captureRow, clearAnchor } = useScrollAnchor(scrollAreaRef);
const selectedRowId = computed(
  () => rows.value.find((row) => isSelectedRow(row.contribution))?.contribution.id ?? null,
);

const virtualScrollerOptions = computed(() => ({
  itemSize: isMobile.value ? 68 : 76,
  numToleratedItems: 5,
  lazy: true,
  onLazyLoad: loadMoreForRange,
}));

function handleRowChange(event: ListboxChangeEvent): void {
  if (event.value === null) {
    focusStore.setSelectionTarget(null);
    return;
  }
  const row = rows.value.find((item) => item.contribution.id === event.value);
  if (!row) return;
  if (!isMobile.value) {
    const option = rowElements.get(row.contribution.id);
    if (option) captureRow(option);
  }
  handleContributionClick(row.contribution);
}

function loadMoreForRange(range: VirtualScrollerLazyEvent): void {
  if (!hasLoadMoreError.value && range.last >= rows.value.length - 4) {
    void loadMoreLatestContributions();
  }
}

function focusProjectList(): void {
  const entry = listElement.value?.querySelector<HTMLElement>(".project-list-entry");
  (entry ?? feedResults.value)?.focus();
}

async function retryFeed(): Promise<void> {
  const restoreFocus = Boolean(document.activeElement?.closest(".feed-load-error"));
  if (hasLoadError.value) {
    await activateLatestContributions();
  } else {
    await loadMoreLatestContributions();
  }
  await nextTick();
  if (
    restoreFocus &&
    !isLoading.value &&
    !isLoadingMore.value &&
    uiStore.activeTab === "explore" &&
    document.activeElement === document.body
  ) {
    const retryButton =
      explorePanel.value?.querySelector<HTMLButtonElement>(".feed-load-error button");
    if (retryButton) retryButton.focus();
    else focusProjectList();
  }
}

function resetScrollForRefresh(loading: boolean): void {
  if (loading) {
    clearAnchor();
    scrollAreaRef.value?.scrollTo({ top: 0 });
  }
}

watch(isLoading, resetScrollForRefresh);

watch(isOsmIncluded, () => clearContributionHover());

function anchorClosingDetail(visible: boolean): void {
  if (!visible && !isMobile.value && uiStore.activeTab === "explore") captureTopFeedRow();
}

function captureTopFeedRow(): void {
  const area = scrollAreaRef.value;
  if (!area) return;
  const top = area.getBoundingClientRect().top;
  const row = [...area.querySelectorAll<HTMLElement>("[role=option]")].find(
    (option) => option.getBoundingClientRect().bottom > top,
  );
  if (row) captureRow(row);
}

// Capture before Vue removes the panel, while the rows still have their old screen positions.
watch(detailVisible, anchorClosingDetail);

function handleDetailVisibilityChange(visible: boolean): void {
  if (visible) return;
  if (uiStore.activeTab === "explore" && document.activeElement?.closest("#project-detail-panel")) {
    // Enter through Listbox's focus entry so its internal Tab sentinels are reset as well.
    void nextTick().then(focusProjectList);
  }
}

watch(detailVisible, handleDetailVisibilityChange);

function handleActiveTabChange(activeTab: typeof uiStore.activeTab): void {
  if (activeTab === "explore") {
    void activateLatestContributions();
  } else {
    clearAnchor();
    clearContributionHover();
  }
}

function teardownExplorePanel(): void {
  clearContributionHover();
}

watch(() => uiStore.activeTab, handleActiveTabChange, { immediate: true });
onBeforeUnmount(teardownExplorePanel);
</script>

<style scoped>
:deep(.p-listbox-list:focus-visible .p-listbox-option.p-focus) {
  outline: 2px solid var(--p-primary-color);
  outline-offset: -2px;
}

.explore-project-list {
  --p-listbox-option-selected-background: color-mix(
    in srgb,
    var(--p-primary-color) 15%,
    transparent
  );
  --p-listbox-option-selected-focus-background: color-mix(
    in srgb,
    var(--p-primary-color) 20%,
    transparent
  );
}

:deep(.p-listbox-option[aria-selected="true"]) {
  box-shadow: inset 3px 0 var(--p-primary-color);
}

:global(.explore-project-beacon) {
  width: 18px;
  height: 18px;
  border: 3px solid white;
  border-radius: 9999px;
  background: var(--beacon-color);
  box-shadow: 0 0 0 2px rgb(15 23 42 / 55%);
  pointer-events: none;
}
</style>
