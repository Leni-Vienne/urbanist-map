<template>
  <div
    class="flex bg-content-background border-b border-surface shrink-0"
    :class="{ 'overflow-x-auto': variant === 'mobile' }"
  >
    <template v-for="tab in TABS" :key="tab.labelKey">
      <button
        v-if="
          (!tab.mobileOnly || variant === 'mobile') &&
          (!tab.requiresModerator || authStore.isModerator)
        "
        type="button"
        :class="[
          'flex-1 text-sm border-b-2 bg-transparent font-medium cursor-pointer transition-all duration-150 text-center hover:bg-(--p-content-hover-background)',
          variant === 'desktop' ? 'py-2.5' : 'py-2 min-[360px]:px-0.5',
          variant === 'desktop' && (authStore.isModerator ? 'px-0.5' : 'px-1'),
          variant === 'mobile' && authStore.isModerator && 'max-[389px]:text-xs',
          isSelected(tab)
            ? 'font-semibold text-primary-color border-primary-color hover:text-primary-hover-color'
            : 'text-(--p-text-color-secondary) border-transparent hover:text-color',
        ]"
        :aria-current="isSelected(tab) ? 'true' : undefined"
        @click="selectTab(tab)"
      >
        {{ $t(variant === "desktop" ? (tab.desktopLabelKey ?? tab.labelKey) : tab.labelKey) }}
      </button>
    </template>

    <div
      v-if="variant === 'desktop'"
      class="relative inline-flex shrink-0 items-center pl-1"
      :class="authStore.isModerator ? 'mr-1' : 'mr-3'"
    >
      <span
        v-if="showFilterDot"
        class="absolute top-0.5 right-0.5 w-2.5 h-2.5 bg-red-500 rounded-full border-2 border-content-background pointer-events-none z-10"
      />
      <Button
        icon="pi pi-sliders-h"
        :label="authStore.isModerator ? undefined : $t('navigation.filter')"
        size="small"
        severity="secondary"
        :outlined="!filtersOpen"
        :aria-label="$t('navigation.filter')"
        :aria-expanded="filtersOpen"
        :aria-controls="filtersOpen ? 'desktop-filters' : undefined"
        v-tooltip.top="authStore.isModerator ? $t('navigation.filter') : undefined"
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
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";

const authStore = useAuthStore();
const uiStore = useUiStore();
const feedStore = useLatestContributionsStore();
const showFilterDot = computed(
  () => activeFilterCount.value > 0 || feedStore.mapArea !== null || !filtersSeen.value,
);

type Tab = {
  key: PanelTab;
  labelKey: string;
  desktopLabelKey?: string;
  includesOsm?: boolean;
  mobileOnly?: boolean;
  requiresModerator?: boolean;
};

const TABS: Tab[] = [
  {
    key: "explore",
    labelKey: "navigation.urbanistmap",
    desktopLabelKey: "project.images",
    includesOsm: false,
  },
  { key: "explore", labelKey: "project.osmSource", includesOsm: true },
  { key: "filter", labelKey: "navigation.filter", mobileOnly: true },
  { key: "contribute", labelKey: "navigation.contribute" },
  { key: "moderation", labelKey: "moderation.title", requiresModerator: true },
];

const props = defineProps<{
  activeTab: PanelTab | null;
  variant?: "desktop" | "mobile";
  filtersOpen?: boolean;
}>();

const emit = defineEmits<{
  select: [];
  "toggle-filters": [event: MouseEvent];
}>();

function isSelected(tab: Tab): boolean {
  return (
    props.activeTab === tab.key &&
    (tab.includesOsm === undefined || tab.includesOsm === feedStore.isOsmIncluded)
  );
}

function selectTab(tab: Tab): void {
  if (!uiStore.selectTab(tab.key)) return;
  if (tab.includesOsm !== undefined) feedStore.isOsmIncluded = tab.includesOsm;
  emit("select");
}
</script>
