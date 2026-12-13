<template>
  <Dialog
    :visible="true"
    @update:visible="emit('back')"
    :header="t('ui.reviewChanges')"
    modal
    :closable="false"
    :close-on-escape="!publishing"
    :draggable="false"
    :base-z-index="1150"
    class="w-[calc(100%-2rem)] max-w-xl"
    :pt="{
      root: { lang: language },
      content: { class: 'flex flex-col gap-4' },
      footer: { class: 'flex-wrap' },
    }"
  >
    <a
      v-if="input.base"
      :href="`${sandbox ? sandboxOsmWebsite : liveOsmWebsite}/way/${input.base.id}`"
      target="_blank"
      rel="noopener"
      class="self-start text-sm text-primary-color underline-offset-2 hover:underline"
    >
      {{ t(sandbox ? "ui.sandboxObject" : "ui.osmObject", { id: input.base.id }) }}
    </a>
    <div v-if="vertices.length" class="rounded-border border border-surface px-3 py-2 text-sm">
      <p class="font-medium">{{ t("ui.newOutline", vertices.length) }}</p>
      <p v-if="connectedCorners" class="mt-1 text-xs text-muted-color">
        {{ t("ui.connectedCorners", connectedCorners) }}
      </p>
      <p v-if="connectedWalls" class="mt-1 text-xs text-muted-color">
        {{ t("ui.connectedWalls", connectedWalls) }}
      </p>
    </div>
    <div class="overflow-hidden rounded-border border border-surface">
      <table class="w-full table-fixed text-start text-sm">
        <caption class="sr-only">
          {{ t("ui.tagChanges") }}
        </caption>
        <thead class="bg-(--p-content-hover-background) text-xs text-muted-color">
          <tr>
            <th scope="col" class="w-2/5 wrap-anywhere px-2.5 py-2 text-start font-medium">
              {{ t("ui.tagKey") }}
            </th>
            <th
              v-if="input.base"
              scope="col"
              class="wrap-anywhere px-2.5 py-2 text-start font-medium"
            >
              {{ t("ui.tagPreviousValue") }}
            </th>
            <th scope="col" class="wrap-anywhere px-2.5 py-2 text-start font-medium">
              {{ t("ui.tagValue") }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="{ key, previous, value } in input.tagChanges"
            :key="key"
            class="border-t border-surface align-top"
          >
            <th scope="row" class="wrap-anywhere px-2.5 py-2 text-start font-normal">
              <code dir="auto">{{ key }}</code>
            </th>
            <td
              v-if="input.base"
              class="wrap-anywhere whitespace-pre-wrap px-2.5 py-2 text-muted-color"
              dir="auto"
            >
              {{ previous === null ? t("ui.tagNotSet") : previous || t("ui.emptyTagValue") }}
            </td>
            <td class="wrap-anywhere whitespace-pre-wrap px-2.5 py-2 font-medium" dir="auto">
              {{ value === null ? t("ui.tagRemoved") : value || t("ui.emptyTagValue") }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div>
      <label for="osm-edit-source" class="mb-1.5 block text-sm font-medium">
        {{ t("ui.editSource") }}
        <span class="font-normal text-muted-color">({{ t("ui.optional") }})</span>
      </label>
      <input
        id="osm-edit-source"
        v-model="source"
        class="w-full rounded-border border border-surface bg-content-background px-3 py-2 aria-invalid:border-(--p-form-field-invalid-border-color)"
        :disabled="publishing"
        aria-describedby="osm-edit-source-help"
        :aria-invalid="Boolean(sourceError)"
        dir="auto"
      />
      <p
        id="osm-edit-source-help"
        class="mt-1.5 text-xs"
        :class="
          sourceError ? 'text-(--p-form-field-invalid-placeholder-color)' : 'text-muted-color'
        "
      >
        {{ sourceError || t("ui.editSourceHelp") }}
      </p>
    </div>
    <template #footer>
      <Message v-if="errorMessage" severity="error" class="w-full">{{ errorMessage }}</Message>
      <Button
        type="button"
        severity="secondary"
        text
        autofocus
        :label="t('ui.backToEditing')"
        :disabled="publishing"
        @click="emit('back')"
      />
      <Button
        type="button"
        :label="t(sandbox ? 'ui.publishSandbox' : 'ui.publish')"
        :loading="publishing"
        :disabled="publishing || conflict || Boolean(sourceError)"
        @click="emit('publish')"
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { computed } from "vue";
import { liveOsmWebsite, sandboxOsmWebsite, osmFieldError } from "@shared/osmEditor";
import type { ReviewInput } from "@/services/shape/osmDraft";

const props = defineProps<{
  input: ReviewInput;
  sandbox: boolean;
  language: string;
  errorMessage: string;
  publishing: boolean;
  conflict: boolean;
}>();
const emit = defineEmits<{ publish: []; back: [] }>();
const source = defineModel<string>({ required: true });
const { t } = useI18n({ useScope: "parent" });

const sourceError = computed(() => {
  const error = osmFieldError("source", source.value.trim());
  return error && t(`ui.${error}`);
});
const vertices = computed(() => props.input.vertices ?? []);
const connectedCorners = computed(
  () => vertices.value.filter(({ snap }) => snap?.type === "node").length,
);
const connectedWalls = computed(() => {
  const ids = vertices.value.flatMap(({ snap }) =>
    snap?.type === "edge" ? snap.ways.map(({ id }) => id) : [],
  );
  return new Set(ids).size;
});
</script>
