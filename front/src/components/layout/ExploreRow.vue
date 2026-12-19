<template>
  <span
    :id="id"
    class="flex h-full w-full min-w-0 items-center gap-3 px-4 py-2 text-left text-sm hover:bg-(--p-content-hover-background)"
    @mouseenter="hover"
    @mouseleave="leave"
    @click="isMobile && leave()"
  >
    <img
      v-if="thumbnail && thumbnail !== failedImage"
      :src="thumbnail"
      alt=""
      loading="lazy"
      class="size-13 shrink-0 rounded-lg border border-surface object-cover min-[769px]:size-15"
      :crossorigin="imageRequiresCredentials(thumbnail) ? 'use-credentials' : undefined"
      @error="failedImage = thumbnail"
    />
    <span class="min-w-0 flex-1">
      <span
        class="mb-0.5 block font-semibold leading-tight"
        :class="[
          compact ? 'truncate' : 'wrap-break-word',
          { 'text-muted-color italic': placeholder },
        ]"
      >
        {{ title }}
      </span>
      <span
        v-if="tag || subtitle"
        class="flex min-w-0 items-center gap-2 text-[13px] text-muted-color"
      >
        <span v-if="tag" class="flex min-w-0 max-w-[55%] shrink-0 items-center gap-1.5">
          <ProjectTagIcon :tag="tag" :style="{ color }" class="size-3.5 shrink-0 text-sm!" />
          <span class="truncate">{{ te("tags." + tag) ? t("tags." + tag) : tag }}</span>
        </span>
        <span v-if="tag && subtitle" aria-hidden="true">·</span>
        <span v-if="subtitle" class="truncate">{{ subtitle }}</span>
      </span>
      <slot />
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Marker } from "maplibre-gl";
import ProjectTagIcon from "@/components/common/ProjectTagIcon.vue";
import { getProjectTagColor } from "@/constants/projectTags";
import { getMapOrNull } from "@/services/core/map";
import { isMobile } from "@/services/core/viewport";
import { useUiStore, type FocusTarget } from "@/stores/uiStore";
import { buildThumbnailUrl, imageRequiresCredentials } from "@/utils/imageUrl";

const props = defineProps<{
  id?: string;
  target: FocusTarget;
  location: { lat: number | null; lng: number | null };
  title: string;
  subtitle: string;
  tag?: string | null;
  filename: string | null;
  placeholder?: boolean;
  compact?: boolean;
}>();
const { t, te } = useI18n();
const ui = useUiStore();
const color = computed(() => getProjectTagColor(props.tag ? [props.tag] : []));
const thumbnail = computed(() => (props.filename ? buildThumbnailUrl(props.filename) : null));
const failedImage = ref<string | null>(null);
let marker: Marker | undefined;
let hovered: FocusTarget | undefined;

function hover() {
  leave();
  hovered = props.target;
  ui.hover = hovered;
  const { lat, lng } = props.location;
  const map = getMapOrNull();
  if (!map || lat === null || lng === null) return;
  const element = document.createElement("div");
  element.className = "explore-project-beacon";
  element.style.setProperty("--beacon-color", color.value);
  marker = new Marker({ element, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
}

function leave() {
  if (hovered && ui.hover === hovered) ui.hover = null;
  hovered = undefined;
  marker?.remove();
  marker = undefined;
}

watch([() => ui.activeTab, () => props.location], leave);
onBeforeUnmount(leave);
</script>

<style scoped>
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
