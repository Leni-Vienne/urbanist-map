<template>
  <div
    v-if="importSourceUrl || lastOsmEditDate"
    class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm leading-5 text-muted-color"
  >
    <a
      v-if="importSourceUrl"
      :href="importSourceUrl"
      target="_blank"
      rel="noopener noreferrer"
      class="min-w-0 wrap-anywhere underline underline-offset-2 hover:text-color"
      @click.stop
    >
      {{ $t("project.importedFrom", { name: project?.importSource?.name ?? "OpenStreetMap" }) }}
    </a>
    <time v-if="lastOsmEditDate" :datetime="lastOsmEditDate.iso">
      {{ $t("project.modifiedOn", { date: lastOsmEditDate.display }) }}
    </time>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { Project } from "@/types/index";

const props = defineProps<{
  project?: Project;
  sourceHref?: string;
}>();

const { t: $t, locale } = useI18n();

const importSourceUrl = computed(() => {
  const project = props.project;
  const template = project?.importSource?.urlTemplate;
  if (!template) return null;
  const url = template.replace("{id}", project.externalId);
  return url === props.sourceHref ? null : url;
});

const lastOsmEditDate = computed(() => {
  const externalLastModified = props.project?.externalLastModified;
  if (!externalLastModified) return null;
  const date = new Date(externalLastModified);
  if (Number.isNaN(date.getTime())) return null;
  return {
    iso: date.toISOString(),
    display: new Intl.DateTimeFormat(locale.value, {
      dateStyle: "medium",
    }).format(date),
  };
});
</script>
