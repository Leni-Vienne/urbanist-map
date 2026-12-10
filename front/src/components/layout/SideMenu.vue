<template>
  <div
    class="relative z-10 flex w-100 shrink-0 flex-col shadow-[2px_0_8px_rgba(0,0,0,0.1),6px_0_24px_-6px_rgba(0,0,0,0.12)]"
    style="
      --p-accordion-header-hover-background: var(--p-content-hover-background);
      --p-accordion-header-active-hover-background: var(--p-content-hover-background);
    "
  >
    <div
      class="flex min-h-0 flex-1 flex-col overflow-hidden bg-content-background"
      :class="{ invisible: filtersOpen && !isWideDesktop }"
    >
      <div
        class="flex min-h-12 shrink-0 items-center justify-between gap-3 border-b border-surface px-4"
      >
        <h2 class="text-xl leading-none font-semibold tracking-tight text-color">
          {{ $t("app.title") }}
        </h2>
        <Button
          v-if="authStore.isAuthenticated && !uiStore.osmEditorOpen && !uiStore.dockedEditor"
          size="small"
          severity="secondary"
          text
          icon="pi pi-map"
          :label="$t('contribute.editOpenStreetMap')"
          @click="uiStore.openOsmEditor(null)"
        />
      </div>

      <div class="flex min-h-0 flex-1 flex-col [container-type:size]">
        <div
          v-if="uiStore.inlineOsmEditor || uiStore.detailVisible"
          class="mx-3 mt-3 mb-1.5 flex min-h-0 max-h-(--project-card-max-height) shrink-0 flex-col overflow-hidden rounded-lg border border-project-card-border bg-project-card"
          style="--project-card-max-height: max(50cqh, calc(100cqh - 192px))"
          :style="{
            maxHeight:
              !uiStore.inlineOsmEditor && uiStore.activeTab === 'contribute'
                ? 'min(450px, var(--project-card-max-height))'
                : undefined,
            height: uiStore.inlineOsmEditor ? '70%' : undefined,
          }"
        >
          <div
            v-if="uiStore.inlineOsmEditor"
            id="osm-editor-desktop"
            class="flex min-h-0 flex-1 flex-col"
          />
          <ProjectDetailPanel v-else />
        </div>

        <PanelTabs
          :active-tab="uiStore.activeTab"
          variant="desktop"
          :filters-open="filtersOpen"
          @toggle-filters="toggleFilters"
        />
        <PanelContent class="overflow-hidden" editor-dock-id="osm-editor-desktop" />
      </div>

      <PanelFooter />
    </div>

    <Teleport to="#map-filter-dock" :disabled="!isWideDesktop" defer>
      <aside
        v-if="filtersOpen"
        id="desktop-filters"
        ref="filterPanel"
        class="pointer-events-auto absolute inset-0 overflow-y-auto overflow-x-hidden scroll-pt-12 bg-content-background px-4 pb-4"
        :class="{ 'rounded-e-lg border-y border-e border-surface shadow-lg': isWideDesktop }"
        :aria-label="$t('map.controls.filterByStatusAndTags')"
        tabindex="-1"
        @keydown.esc.stop="closeFilters"
      >
        <FilterPanelContent>
          <template #heading-actions>
            <Button
              icon="pi pi-times"
              size="small"
              severity="secondary"
              text
              class="ms-auto shrink-0"
              :aria-label="$t('common.close')"
              @click="closeFilters"
            />
          </template>
        </FilterPanelContent>
      </aside>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent, nextTick, ref, useTemplateRef } from "vue";
import FilterPanelContent from "@/components/map/FilterPanelContent.vue";
import PanelContent from "./PanelContent.vue";
import PanelFooter from "./PanelFooter.vue";
import PanelTabs from "./PanelTabs.vue";
import { isWideDesktop } from "@/services/core/viewport";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

const ProjectDetailPanel = defineAsyncComponent(() => import("./ProjectDetailPanel.vue"));

const authStore = useAuthStore();
const uiStore = useUiStore();
const filtersOpen = ref(uiStore.activeTab === "filter");
if (filtersOpen.value) uiStore.activeTab = "explore";

const filterPanel = useTemplateRef<HTMLElement>("filterPanel");
let filterTrigger: HTMLElement | null = null;

async function toggleFilters(event: MouseEvent): Promise<void> {
  if (filtersOpen.value) {
    await closeFilters();
    return;
  }
  if (event.currentTarget instanceof HTMLElement) filterTrigger = event.currentTarget;
  filtersOpen.value = true;
  await nextTick();
  filterPanel.value?.focus();
}

async function closeFilters(): Promise<void> {
  filtersOpen.value = false;
  await nextTick();
  filterTrigger?.focus();
}
</script>
