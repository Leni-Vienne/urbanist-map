<template>
  <div
    class="z-10 shrink-0 w-100 bg-content-background shadow-[2px_0_8px_rgba(0,0,0,0.1),6px_0_24px_-6px_rgba(0,0,0,0.12)] flex flex-col overflow-hidden"
    style="
      --p-accordion-header-hover-background: var(--p-content-hover-background);
      --p-accordion-header-active-hover-background: var(--p-content-hover-background);
    "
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

      <PanelTabs :active-tab="uiStore.activeTab" variant="desktop" />
      <PanelContent class="overflow-hidden" editor-dock-id="osm-editor-desktop" />
    </div>

    <PanelFooter />
  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import PanelContent from "./PanelContent.vue";
import PanelFooter from "./PanelFooter.vue";
import PanelTabs from "./PanelTabs.vue";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

const ProjectDetailPanel = defineAsyncComponent(() => import("./ProjectDetailPanel.vue"));

const authStore = useAuthStore();
const uiStore = useUiStore();
</script>
