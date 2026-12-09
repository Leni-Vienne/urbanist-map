<template>
  <DraggableDrawer
    v-model:height-percent="uiStore.mobileDrawerHeightPercent"
    :background-class="uiStore.detailVisible ? 'bg-project-card' : undefined"
    :peek-target="peekTarget"
  >
    <template #above>
      <SatellitePreview in-drawer />
    </template>

    <template #header="{ collapsed }">
      <PanelTabs
        v-if="!uiStore.detailVisible"
        class="h-(--drawer-tab-height)"
        :active-tab="collapsed ? null : uiStore.activeTab"
        variant="mobile"
        @select="expandDrawer(collapsed)"
      />
    </template>

    <div class="relative flex-1 flex flex-col min-h-0">
      <div
        v-if="uiStore.contributionTabActive && !uiStore.detailVisible && !uiStore.dockedEditor"
        class="flex min-h-11 shrink-0 items-center justify-between gap-2 px-4"
      >
        <h2 class="text-sm font-semibold">{{ $t("project.images") }}</h2>
        <Button
          size="small"
          severity="secondary"
          text
          icon="pi pi-map"
          :label="$t('contribute.editOpenStreetMap')"
          @click="uiStore.openOsmEditor(null)"
        />
      </div>
      <PanelContent editor-dock-id="osm-editor-mobile" :inert="uiStore.detailVisible" />
      <div v-if="uiStore.detailVisible" class="absolute inset-0 z-20 flex flex-col bg-project-card">
        <ProjectDetailPanel mobile />
      </div>
    </div>

    <template #footer>
      <PanelFooter compact />
    </template>
  </DraggableDrawer>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from "vue";
import { DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT, useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";

import DraggableDrawer from "./DraggableDrawer.vue";
import PanelContent from "./PanelContent.vue";
import PanelFooter from "./PanelFooter.vue";
import PanelTabs from "./PanelTabs.vue";
import SatellitePreview from "@/components/map/SatellitePreview.vue";

const ProjectDetailPanel = defineAsyncComponent(() => import("./ProjectDetailPanel.vue"));

const uiStore = useUiStore();
const focusStore = useFocusStore();

const peekTarget = computed(getPeekTarget);

function expandDrawer(collapsed: boolean): void {
  if (collapsed) uiStore.mobileDrawerHeightPercent = DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT;
}

function expandForPanel(minimum: number): void {
  uiStore.mobileDrawerHeightPercent = Math.max(uiStore.mobileDrawerHeightPercent, minimum);
}

function minimumPanelHeight(): number {
  if (uiStore.osmEditorOpen || uiStore.editingOverlayId) {
    return DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT;
  }
  return 0;
}

watch(minimumPanelHeight, expandForPanel, { immediate: true, flush: "post" });

function getPeekTarget(): string | null {
  const selection = focusStore.selection;
  if (!uiStore.detailVisible || !selection) return null;
  return selection.kind === "overlay"
    ? `overlay:${selection.overlayId}`
    : `project:${selection.projectId}`;
}
</script>
