<template>
  <div
    class="flex bg-content-background border-b border-surface shrink-0"
    :class="{ 'overflow-x-auto': variant === 'mobile' }"
  >
    <button
      v-for="tab in tabs"
      :key="tab.key"
      type="button"
      :class="[
        'flex-1 text-sm border-b-2 bg-transparent font-medium cursor-pointer transition-all duration-150 text-center hover:bg-(--p-content-hover-background)',
        variant === 'desktop' ? 'px-1 py-2.5' : 'py-2 min-[360px]:px-0.5',
        selected === tab.key
          ? 'font-semibold text-primary-color border-primary-color hover:text-primary-hover-color'
          : 'text-(--p-text-color-secondary) border-transparent hover:text-color',
      ]"
      :aria-current="selected === tab.key ? 'true' : undefined"
      @click="selectTab(tab.key)"
    >
      {{ $t(tab.labelKey) }}
    </button>

    <div v-if="variant === 'desktop'" class="relative mr-3 inline-flex shrink-0 items-center pl-1">
      <span
        v-if="showFilterDot"
        class="absolute top-0.5 right-0.5 w-2.5 h-2.5 bg-red-500 rounded-full border-2 border-content-background pointer-events-none z-10"
      />
      <Button
        icon="pi pi-sliders-h"
        :label="$t('navigation.filter')"
        size="small"
        severity="secondary"
        :outlined="!uiStore.desktopFiltersOpen"
        :aria-expanded="uiStore.desktopFiltersOpen"
        :aria-controls="uiStore.desktopFiltersOpen ? 'desktop-filters' : undefined"
        @click="emit('toggle-filters', $event)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { activeFilterCount } from "@/services/core/filters";
import { filtersSeen } from "@/services/core/settings";
import type { PanelTab } from "@/types";
import { useOpenExploreView } from "@/services/project/placeNavigation";
import { useUiStore } from "@/stores/uiStore";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";

const uiStore = useUiStore();
const openExploreView = useOpenExploreView();
const feedStore = useLatestContributionsStore();
const showFilterDot = computed(
  () => activeFilterCount.value > 0 || feedStore.mapArea !== null || !filtersSeen.value,
);

const props = defineProps<{
  activeTab: PanelTab | null;
  variant: "desktop" | "mobile";
}>();

const emit = defineEmits<{
  select: [];
  "toggle-filters": [event: MouseEvent];
}>();

type Tab = "images" | "osm" | "filter" | "contribute";
const tabs = computed(() => {
  const mobile = props.variant === "mobile";
  const items: { key: Tab; labelKey: string }[] = [
    { key: "images", labelKey: mobile ? "navigation.urbanistmap" : "project.images" },
    { key: "osm", labelKey: "project.osmSource" },
  ];
  if (mobile) items.push({ key: "filter", labelKey: "navigation.filter" });
  items.push({ key: "contribute", labelKey: "navigation.contribute" });
  return items;
});

const selected = computed(() => {
  if (props.activeTab !== "explore") return props.activeTab;
  return feedStore.exploreView === "images" ? "images" : "osm";
});

function selectTab(tab: Tab): void {
  const opened =
    tab === "osm" || tab === "images"
      ? openExploreView(tab === "osm" ? feedStore.osmTabTarget : "images")
      : uiStore.selectTab(tab);
  if (opened) emit("select");
}
</script>
