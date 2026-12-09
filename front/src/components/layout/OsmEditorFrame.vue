<template>
  <section :lang="language" class="flex min-h-0 flex-1 flex-col">
    <header class="flex min-h-12 shrink-0 items-center gap-2 px-4 py-2">
      <Button
        type="button"
        icon="pi pi-arrow-left"
        severity="secondary"
        outlined
        size="small"
        class="shrink-0"
        :aria-label="copy.back"
        :disabled="publishing"
        @click="goBack"
      />
      <h2 class="me-auto text-lg font-semibold">
        {{ editingExistingWay || hasBase ? copy.edit : creating ? copy.add : copy.editMap }}
      </h2>
      <span v-if="auth.osmSandbox" class="text-end text-xs text-muted-color">{{
        copy.sandbox
      }}</span>
    </header>
    <div
      ref="body"
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 [scrollbar-gutter:stable]"
    >
      <Message v-if="errorMessage" severity="error" class="mb-3">{{ errorMessage }}</Message>
      <p v-if="loading" role="status" class="text-sm">{{ copy.loading }}</p>
      <slot v-else />
    </div>
    <footer v-if="reviewAction" class="flex shrink-0 justify-end border-t border-surface px-4 py-2">
      <Button
        type="button"
        size="small"
        :label="copy.reviewChanges"
        :disabled="reviewDisabled"
        @click="emit('review')"
      />
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import editorCopy from "@/locales/osm-editor.json";
import {
  fullEditorLocale,
  readOsmEditorLanguagePreference,
  type OsmEditorCopyLocale,
} from "@/locales/osmEditorCopy";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore, type OsmEditorTarget } from "@/stores/uiStore";

const props = withDefaults(
  defineProps<{
    target: OsmEditorTarget;
    copyLanguage?: OsmEditorCopyLocale;
    hasBase?: boolean;
    creating?: boolean;
    loading?: boolean;
    publishing?: boolean;
    reviewAction?: boolean;
    reviewDisabled?: boolean;
    errorMessage?: string;
    back?: () => void;
  }>(),
  { copyLanguage: undefined, loading: true, errorMessage: "", back: undefined },
);
const emit = defineEmits<{ review: [] }>();

const auth = useAuthStore();
const ui = useUiStore();
const { locale } = useI18n({ useScope: "global" });
const language = computed(
  () =>
    props.copyLanguage ??
    fullEditorLocale(readOsmEditorLanguagePreference()) ??
    fullEditorLocale(locale.value) ??
    "en",
);
const copy = computed(() => editorCopy[language.value]);
const editingExistingWay = computed(() => props.target.wayId !== null);
const body = useTemplateRef<HTMLElement>("body");

function goBack(): void {
  if (props.back) {
    props.back();
    return;
  }
  if (ui.closeOsmEditor() && editingExistingWay.value) {
    void nextTick().then(() => {
      document.getElementById("project-detail-panel")?.focus({ preventScroll: true });
    });
  }
}

watch(
  () => props.errorMessage,
  (message) => {
    if (message) body.value?.scrollTo({ top: 0 });
  },
  { flush: "post" },
);
</script>
