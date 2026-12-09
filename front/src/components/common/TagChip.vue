<template>
  <span
    class="rounded-full font-semibold"
    :class="[
      size === 'sm' ? 'text-[0.65rem] px-1.5 py-0.5' : 'text-xs px-2 py-0.5',
      { 'tag-tinted inline-flex items-center gap-1': tinted },
    ]"
    :style="tinted ? { '--tag-color': colors.backgroundColor } : colors"
  >
    <ProjectTagIcon v-if="tinted" :tag="tag" class="size-3 shrink-0 text-xs!" />
    {{ label }}
  </span>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { getTagChipStyle } from "@/constants/projectTags";
import { UNTAGGED_PROJECT_FILTER } from "@/services/core/filters";
import ProjectTagIcon from "./ProjectTagIcon.vue";

const {
  tag,
  size = "md",
  tinted = false,
} = defineProps<{
  tag: string;
  size?: "sm" | "md";
  tinted?: boolean;
}>();

const { t, te } = useI18n();
const colors = computed(() => getTagChipStyle(tag));

// Unknown slugs (tags added to the data before the locales catch up) show the raw slug.
const label = computed(() => {
  if (tag === UNTAGGED_PROJECT_FILTER) return t("map.controls.untagged");
  return te(`tags.${tag}`) ? t(`tags.${tag}`) : tag;
});
</script>

<style scoped>
.tag-tinted {
  background-color: color-mix(in srgb, var(--tag-color) 20%, transparent);
  color: color-mix(in srgb, var(--p-text-color) 80%, var(--tag-color));
}
</style>
