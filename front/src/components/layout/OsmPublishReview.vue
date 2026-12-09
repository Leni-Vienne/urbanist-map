<template>
  <Dialog
    v-model:visible="visible"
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
      v-if="wayId"
      :href="`${sandbox ? sandboxOsmWebsite : liveOsmWebsite}/way/${wayId}`"
      target="_blank"
      rel="noopener"
      class="self-start text-sm text-primary-color underline-offset-2 hover:underline"
    >
      {{ t(sandbox ? "ui.sandboxObject" : "ui.osmObject", { id: wayId }) }}
    </a>
    <div v-if="vertexCount" class="rounded-border border border-surface px-3 py-2 text-sm">
      <p class="font-medium">{{ t("ui.newOutline", vertexCount) }}</p>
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
              v-if="!vertexCount"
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
            v-for="{ key, previous, value } in changes"
            :key="key"
            class="border-t border-surface align-top"
          >
            <th scope="row" class="wrap-anywhere px-2.5 py-2 text-start font-normal">
              <code dir="auto">{{ key }}</code>
            </th>
            <td
              v-if="!vertexCount"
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
        @click="visible = false"
      />
      <Button
        type="button"
        :label="t(sandbox ? 'ui.publishSandbox' : 'ui.publish')"
        :loading="publishing"
        :disabled="!canPublish"
        @click="emit('publish')"
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { liveOsmWebsite, sandboxOsmWebsite, type diffOsmTags } from "@shared/osmEditor";

defineProps<{
  changes: ReturnType<typeof diffOsmTags>;
  wayId?: number;
  vertexCount: number;
  connectedCorners: number;
  connectedWalls: number;
  sandbox: boolean;
  language: string;
  errorMessage: string;
  sourceError: string;
  publishing: boolean;
  canPublish: boolean;
}>();
const emit = defineEmits<{ publish: [] }>();
const visible = defineModel<boolean>("visible", { required: true });
const source = defineModel<string>({ required: true });
const { t } = useI18n({ useScope: "parent" });
</script>
