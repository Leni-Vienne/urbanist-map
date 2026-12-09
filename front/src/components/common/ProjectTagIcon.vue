<template>
  <i
    v-if="typeof icon === 'string'"
    :class="icon"
    class="before:block before:scale-75 before:leading-none"
    aria-hidden="true"
  />
  <component v-else-if="icon" :is="icon" :stroke-width="1.75" aria-hidden="true" />
</template>

<script setup lang="ts">
import { computed } from "vue";
import { PROJECT_TAG_MAP } from "@/constants/projectTags";

const props = defineProps<{ tag: string }>();
const icon = computed(() => PROJECT_TAG_MAP.get(props.tag)?.icon);
</script>
