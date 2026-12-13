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
        :disabled="view === 'publishing'"
        @click="goBack"
      />
      <h2 class="me-auto text-lg font-semibold">
        {{ view === "edit" ? copy.edit : view === "draw" ? copy.add : copy.editMap }}
      </h2>
      <span v-if="auth.osmSandbox" class="text-end text-xs text-muted-color">{{
        copy.sandbox
      }}</span>
    </header>
    <div
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 [scrollbar-gutter:stable]"
    >
      <p v-if="view === 'loading'" role="status" class="text-sm">{{ copy.loading }}</p>
      <slot v-else />
    </div>
    <Message v-if="errorMessage" severity="error" class="mx-4 mb-2">{{ errorMessage }}</Message>
    <footer
      v-if="view === 'edit' || view === 'draw'"
      class="flex shrink-0 flex-wrap justify-end gap-2 border-t border-surface px-4 py-2"
    >
      <slot name="actions" />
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
import { computed, nextTick } from "vue";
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
    view?:
      | "loading"
      | "signIn"
      | "unknown"
      | "picker"
      | "choices"
      | "edit"
      | "draw"
      | "review"
      | "publishing";
    reviewDisabled?: boolean;
    errorMessage?: string;
    back?: () => void;
  }>(),
  {
    copyLanguage: undefined,
    view: "loading",
    errorMessage: "",
    back: undefined,
  },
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

function goBack(): void {
  if (props.back) {
    props.back();
    return;
  }
  if (ui.closeOsmEditor() && props.target.wayId !== null) {
    void nextTick().then(() => {
      document.getElementById("project-detail-panel")?.focus({ preventScroll: true });
    });
  }
}
</script>
