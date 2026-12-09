<template>
  <fieldset class="min-w-0" :aria-describedby="error ? errorId : undefined">
    <legend :lang="labelLanguage" class="mb-1 text-sm font-medium">{{ label }}</legend>
    <div class="grid grid-cols-[1fr_1.6fr_1fr] gap-2">
      <input
        :value="year"
        :aria-label="t('ui.dateYear')"
        :placeholder="t('ui.dateYear')"
        :disabled="disabled"
        :aria-invalid="invalid"
        inputmode="numeric"
        maxlength="4"
        :class="inputClass"
        @input="changeYear"
      />
      <select
        :value="month"
        :aria-label="t('ui.dateMonth')"
        :disabled="disabled || year.length !== 4"
        :aria-invalid="invalid"
        :class="inputClass"
        @change="changeMonth"
      >
        <option value="">{{ t("ui.dateMonth") }}</option>
        <option v-for="{ value, label } in months" :key="value" :value="value">{{ label }}</option>
      </select>
      <select
        :value="day"
        :aria-label="t('ui.dateDay')"
        :disabled="disabled || year.length !== 4 || !month"
        :aria-invalid="invalid"
        :class="inputClass"
        @change="changeDay"
      >
        <option value="">{{ t("ui.dateDay") }}</option>
        <option v-for="number in dayCount" :key="number" :value="twoDigits(number)">
          {{ number }}
        </option>
      </select>
    </div>
    <div v-if="model && !year" class="flex flex-wrap items-center gap-x-2 text-xs text-muted-color">
      <span>{{ t("ui.existingDate", [model]) }}</span>
      <button
        type="button"
        :disabled="disabled"
        class="text-primary-color underline disabled:opacity-50"
        @click="model = ''"
      >
        {{ t("ui.clearDate") }}
      </button>
    </div>
    <p
      v-if="error"
      :id="errorId"
      class="mt-1 text-xs text-(--p-form-field-invalid-placeholder-color)"
    >
      {{ error }}
    </p>
  </fieldset>
</template>

<script setup lang="ts">
import { computed, useId } from "vue";
import { useI18n } from "vue-i18n";
import type { OsmEditorCopyLocale } from "@/locales/osmEditorCopy";

const props = defineProps<{
  label: string;
  labelLanguage: string;
  language: OsmEditorCopyLocale;
  disabled: boolean;
  error?: string;
}>();
const model = defineModel<string>({ default: "" });
const { t } = useI18n({ useScope: "parent" });
const errorId = useId();
const invalid = computed(() => Boolean(props.error));
const inputClass =
  "min-w-0 w-full bg-content-background border border-surface rounded-border px-2 py-2 disabled:opacity-50 disabled:cursor-not-allowed";

const parts = computed(
  () =>
    /^(?<year>\d{1,4})(?:-(?<month>0[1-9]|1[0-2])(?:-(?<day>0[1-9]|[12]\d|3[01]))?)?$/u.exec(
      model.value,
    )?.groups,
);
const year = computed(() => parts.value?.year ?? "");
const month = computed(() => parts.value?.month ?? "");
const day = computed(() => parts.value?.day ?? "");
const months = computed(() => {
  const format = new Intl.DateTimeFormat(props.language, { month: "short", timeZone: "UTC" });
  return Array.from({ length: 12 }, (_, index) => ({
    value: twoDigits(index + 1),
    label: format.format(Date.UTC(2000, index, 1)),
  }));
});
const dayCount = computed(() => {
  if (year.value.length !== 4 || !month.value) return Number(day.value);
  const date = new Date(`${year.value}-${month.value}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return Math.max(date.getUTCDate(), Number(day.value));
});

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

function changeYear(event: Event): void {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const value = input.value.replace(/[^0-9]/gu, "");
  if (input.value !== value) input.value = value;
  if (value === year.value) return;
  model.value = value ? [value, month.value, day.value].filter(Boolean).join("-") : "";
}

function changeMonth(event: Event): void {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement)) return;
  model.value = [year.value, select.value, select.value && day.value].filter(Boolean).join("-");
}

function changeDay(event: Event): void {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement)) return;
  model.value = [year.value, month.value, select.value].filter(Boolean).join("-");
}
</script>
