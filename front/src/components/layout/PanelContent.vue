<template>
  <div class="relative flex-1 flex flex-col min-h-0" :inert="inert || uiStore.inlineOsmEditor">
    <ContributePanel v-if="uiStore.contributionTabActive" v-show="!uiStore.dockedEditor" />
    <ExplorePanel v-show="uiStore.activeTab === 'explore' && !uiStore.dockedEditor" />
    <div
      v-if="uiStore.dockedEditor?.type === 'osm'"
      :id="editorDockId"
      class="flex min-h-0 flex-1 flex-col"
    />
    <OverlayEditor
      v-else-if="uiStore.dockedEditor?.type === 'overlay'"
      :key="uiStore.dockedEditor.id"
      :overlay-id="uiStore.dockedEditor.id"
    />
    <!-- overflow-x hidden removes the spurious horizontal scrollbar from the sliders -->
    <div
      v-else-if="uiStore.activeTab === 'filter'"
      class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden scroll-pt-9 px-4 pb-4"
    >
      <FilterPanelContent :show-heading="false" />
    </div>
    <ContributeGuestPanel
      v-else-if="
        uiStore.activeTab === 'contribute' &&
        !uiStore.contributionTabActive &&
        !uiStore.osmEditorOpen
      "
    />
    <ModerationPanel v-else-if="uiStore.mapMode === 'moderation'" />
  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import { useUiStore } from "@/stores/uiStore";

import FilterPanelContent from "@/components/map/FilterPanelContent.vue";
import ExplorePanel from "./ExplorePanel.vue";

const ModerationPanel = defineAsyncComponent(() => import("./ModerationPanel.vue"));
const OverlayEditor = defineAsyncComponent(() => import("../map/OverlayEditor.vue"));
const ContributePanel = defineAsyncComponent(() => import("./ContributePanel.vue"));
const ContributeGuestPanel = defineAsyncComponent(() => import("./ContributeGuestPanel.vue"));

const uiStore = useUiStore();

defineProps<{ editorDockId: string; inert?: boolean }>();
</script>
