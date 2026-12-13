<template>
  <details class="rounded-border border border-surface">
    <summary
      class="cursor-pointer rounded-border px-3 py-2 text-sm font-medium hover:bg-(--p-content-hover-background)"
    >
      {{ t("ui.allTags") }}
      <span
        v-if="errors.size || newKey"
        class="ms-2 text-xs text-(--p-form-field-invalid-placeholder-color)"
      >
        {{ t("ui.checkTags") }}
      </span>
    </summary>
    <div class="space-y-2 border-t border-surface p-3">
      <div v-for="([key, value], index) in rows" :key="key">
        <label :for="`${id}-value-${index}`" class="block wrap-anywhere text-xs" dir="auto">
          <code>{{ key }}</code>
        </label>
        <div class="mt-1 flex items-start gap-1.5">
          <textarea
            :id="`${id}-value-${index}`"
            ref="values"
            :value="value"
            rows="1"
            :disabled="disabled"
            :aria-invalid="errors.has(key)"
            :aria-describedby="errors.has(key) ? `${id}-error-${index}` : undefined"
            dir="auto"
            spellcheck="false"
            class="resize-y supports-[field-sizing:content]:resize-none [field-sizing:content]"
            :class="inputClass"
            @input="changeValue(key, $event)"
          />
          <Button
            type="button"
            size="small"
            severity="secondary"
            text
            icon="pi pi-times"
            class="min-h-9 shrink-0"
            :disabled="disabled"
            :aria-label="t('ui.removeTag', [key])"
            @click="emit('set', key, null)"
          />
        </div>
        <p
          v-if="errors.has(key)"
          :id="`${id}-error-${index}`"
          class="mt-1 text-xs text-(--p-form-field-invalid-placeholder-color)"
        >
          {{ t(`ui.${errors.get(key)}`) }}
        </p>
      </div>
      <div class="flex items-start gap-2">
        <input
          v-model="newKey"
          :disabled="disabled"
          :placeholder="t('ui.tagKey')"
          :aria-label="t('ui.tagKey')"
          :aria-invalid="Boolean(keyError)"
          :aria-describedby="keyError ? `${id}-key-error` : undefined"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :class="inputClass"
          @keydown.enter.prevent="addTag"
        />
        <Button
          type="button"
          size="small"
          severity="secondary"
          outlined
          class="shrink-0"
          :label="t('ui.addTag')"
          :disabled="disabled || !newKey || Boolean(keyError)"
          @click="addTag"
        />
      </div>
      <p
        v-if="keyError"
        :id="`${id}-key-error`"
        class="text-xs text-(--p-form-field-invalid-placeholder-color)"
      >
        {{ keyError }}
      </p>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, nextTick, useId, useTemplateRef } from "vue";
import { useI18n } from "vue-i18n";
import { isOsmTagKey } from "@shared/osmEditor";

const props = defineProps<{
  tags: ReadonlyMap<string, string>;
  errors: ReadonlyMap<string, string>;
  disabled: boolean;
}>();
const emit = defineEmits<{ set: [key: string, value: string | null] }>();
const newKey = defineModel<string>("newKey", { required: true });
const { t } = useI18n({ useScope: "parent" });
const id = useId();
const values = useTemplateRef<HTMLTextAreaElement[]>("values");
const inputClass =
  "min-h-9 min-w-0 w-full rounded-border border border-surface bg-content-background px-2.5 py-1.5 text-sm disabled:opacity-50";
const rows = computed(() => [...props.tags].toSorted(([a], [b]) => a.localeCompare(b)));
const keyError = computed(() => {
  if (!newKey.value) return "";
  const key = newKey.value.trim();
  if (props.tags.has(key)) return t("ui.duplicateTagKey");
  return isOsmTagKey(key) ? "" : t("ui.invalidTagKey");
});

function changeValue(key: string, event: Event): void {
  if (event.target instanceof HTMLTextAreaElement) emit("set", key, event.target.value);
}

async function addTag(): Promise<void> {
  if (props.disabled || !newKey.value || keyError.value) return;
  const key = newKey.value.trim();
  emit("set", key, "");
  newKey.value = "";
  await nextTick();
  const index = rows.value.findIndex(([rowKey]) => rowKey === key);
  values.value?.find((input) => input.id === `${id}-value-${index}`)?.focus();
}
</script>
