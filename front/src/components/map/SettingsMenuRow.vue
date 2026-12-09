<template>
  <component
    :is="as"
    :type="as === 'button' ? 'button' : undefined"
    :href="href"
    class="appearance-none bg-transparent border-0 text-left flex items-center justify-between gap-3 px-2 py-[0.35rem] w-full cursor-pointer rounded text-color transition-colors duration-200 text-[0.9rem] whitespace-nowrap hover:bg-black/5 dark:hover:bg-white/10"
    @click="emit('click', $event)"
    @dblclick.stop
  >
    <span class="flex items-center gap-[0.35rem]">
      <slot name="icon">
        <i :class="icon" aria-hidden="true"></i>
      </slot>
      <span>{{ label }}</span>
    </span>
    <slot />
  </component>
</template>

<script setup lang="ts">
const {
  as = "label",
  href = null,
  icon = "",
  label,
} = defineProps<{
  as?: "label" | "button" | "a";
  href?: string | null;
  icon?: string;
  label: string;
}>();

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();
</script>
