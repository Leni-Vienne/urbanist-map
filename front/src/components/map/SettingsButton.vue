<template>
  <Button
    @click.stop="toggleSettings"
    @dblclick.stop
    raised
    icon="pi pi-cog"
    :aria-label="$t('controls.settings')"
    :aria-expanded="isOpen"
    aria-haspopup="dialog"
    v-tooltip.bottom="{
      value: $t('controls.settings'),
      disabled: isMobile,
    }"
    :severity="isOpen ? undefined : 'secondary'"
  />

  <Popover ref="settingsPopover" class="settings-popover">
    <div class="flex flex-col w-max min-w-48" @click.stop @dblclick.stop>
      <SettingsMenuItems />
      <div v-if="authStore.isModerator" class="mt-1 border-t border-content-border-color pt-1">
        <SettingsMenuRow
          as="button"
          icon="pi pi-images"
          :label="$t('moderation.title')"
          @click="openModeration"
        >
          <i class="pi pi-chevron-right text-xs text-muted-color" aria-hidden="true"></i>
        </SettingsMenuRow>
        <RouterLink
          v-if="authStore.isAdmin"
          :to="{ name: 'AdminReports' }"
          custom
          v-slot="{ href, navigate }"
        >
          <SettingsMenuRow
            as="a"
            :href="href"
            icon="pi pi-shield"
            :label="$t('admin.reports.title')"
            @click="openAdminReports($event, navigate)"
          >
            <i class="pi pi-chevron-right text-xs text-muted-color" aria-hidden="true"></i>
          </SettingsMenuRow>
        </RouterLink>
      </div>
    </div>
  </Popover>
</template>

<script setup lang="ts">
import { ref, computed } from "vue";
import SettingsMenuItems from "@/components/map/SettingsMenuItems.vue";
import SettingsMenuRow from "@/components/map/SettingsMenuRow.vue";
import { isMobile } from "@/services/core/viewport";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

const authStore = useAuthStore();
const uiStore = useUiStore();
const settingsPopover = ref<{
  visible: boolean;
  toggle: (event: Event) => void;
  hide: () => void;
} | null>(null);
const isOpen = computed<boolean>(() => settingsPopover.value?.visible ?? false);

function toggleSettings(event: Event) {
  settingsPopover.value?.toggle(event);
}

function openModeration() {
  if (uiStore.selectTab("moderation")) settingsPopover.value?.hide();
}

function openAdminReports(event: MouseEvent, navigate: (event: MouseEvent) => Promise<unknown>) {
  if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.button !== 0)
    return;
  if (!uiStore.closeOsmEditor()) {
    event.preventDefault();
    return;
  }
  settingsPopover.value?.hide();
  void navigate(event);
}
</script>
