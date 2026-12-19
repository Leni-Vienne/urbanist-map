<template>
  <OsmEditorFrame
    :target="target"
    :copy-language="copyLanguage"
    :view="screen.kind === 'edit' && screen.draft.polygon ? 'draw' : screen.kind"
    :review-disabled="!form?.input"
    :error-message="screen.kind === 'edit' ? message(screen.error) : ''"
    :back="screen.kind === 'choices' || (draft && target.wayId === null) ? back : undefined"
    @review="review"
  >
    <template #actions>
      <Button
        v-if="screen.kind === 'edit' && screen.error?.key === 'conflict' && screen.draft.way"
        size="small"
        severity="secondary"
        outlined
        :label="t('ui.openLatest')"
        @click="pick({ reopen: screen.draft.way })"
      />
    </template>
    <OsmSignInButton
      v-if="screen.kind === 'signIn'"
      :label="auth.isAuthenticated ? t('ui.authorize') : t('ui.signIn')"
      :before-redirect="saveBeforeAuthorization"
    >
      <template #error="{ error }">
        {{ error === "rateLimited" ? t("ui.rateLimited") : t("ui.signInFailed") }}
      </template>
    </OsmSignInButton>
    <div v-else-if="screen.kind === 'unknown'" class="flex flex-col gap-2 text-sm" role="status">
      <p>{{ t("ui.unknown") }}</p>
      <a
        v-if="screen.changesetId"
        :href="`${website}/changeset/${screen.changesetId}`"
        target="_blank"
        rel="noopener"
        class="text-primary-color underline"
      >
        {{ t("ui.changeset") }}
      </a>
    </div>
    <template v-else-if="screen.kind === 'picker'">
      <p class="mb-3 text-sm" role="status">{{ t("ui.chooseEditArea") }}</p>
      <Button
        v-if="target.wayId === null"
        size="small"
        severity="secondary"
        outlined
        :label="t('ui.draw')"
        icon="pi pi-plus"
        :disabled="!editor"
        @click="draw"
      />
    </template>
    <template v-else-if="screen.kind === 'choices'">
      <p class="mb-3 text-sm" role="status">{{ t("ui.selectHint") }}</p>
      <ul class="mb-3 flex flex-wrap gap-2">
        <li v-for="way in screen.ways" :key="way.base.id">
          <Button
            size="small"
            severity="secondary"
            outlined
            :label="wayLabel(way)"
            @click="choose(way)"
          />
        </li>
      </ul>
    </template>
    <form v-else-if="draft && form" class="flex flex-col gap-3" @submit.prevent="review">
      <a
        v-if="draft.way"
        :href="`${website}/way/${draft.way.base.id}`"
        target="_blank"
        rel="noopener"
        class="text-xs text-primary-color underline-offset-2 hover:underline"
      >
        {{ t(auth.osmSandbox ? "ui.sandboxObject" : "ui.osmObject", { id: draft.way.base.id }) }}
      </a>
      <p v-if="draft.way" class="text-sm text-muted-color">{{ t("ui.geometryReadOnly") }}</p>
      <template v-else>
        <p class="text-sm text-muted-color">
          {{ t(draft.polygon.current.closed ? "ui.dragHint" : "ui.drawHint") }}
        </p>
        <p class="text-sm text-muted-color" role="status">{{ areaStatus }}</p>
        <Button
          v-if="area.failed"
          size="small"
          severity="secondary"
          text
          class="self-start"
          :label="t('ui.retryArea')"
          @click="tiles.retry()"
        />
      </template>
      <div v-if="!draft.way || form.category">
        <label
          id="osm-preset-label"
          for="osm-preset"
          :lang="field('featureType').lang"
          class="block text-sm font-medium mb-1"
        >
          {{ field("featureType").label }}
        </label>
        <Select
          :model-value="selected"
          inputId="osm-preset"
          :options="choices"
          option-label="label"
          ariaLabelledby="osm-preset-label"
          filter
          :filter-locale="fieldLanguage"
          :filter-placeholder="field('featureTypeSearch').label"
          :filter-message="t('ui.featureTypesFound', ['{0}'])"
          :empty-filter-message="t('ui.noFeatureTypesFound')"
          :selection-message="t('ui.featureTypeSelected')"
          :empty-selection-message="t('ui.noFeatureTypeSelected')"
          :pt="{
            overlay: { lang: copyLanguage },
            pcFilter: { root: { lang: field('featureTypeSearch').lang } },
          }"
          :disabled="publishing"
          class="w-full"
          :placeholder="field('featureType').label"
          @update:model-value="selectType"
        >
          <template #value="{ placeholder }">
            <span v-if="selected" :lang="selected.lang" dir="auto">
              {{ selected.label }}
            </span>
            <span v-else :lang="field('featureType').lang">{{ placeholder }}</span>
          </template>
          <template #option="{ option }">
            <span class="block whitespace-normal" :lang="option.lang" dir="auto">{{
              option.label
            }}</span>
          </template>
        </Select>
        <p
          v-if="draft.polygon && (!form.preset || isConstructionPreset(form.preset))"
          class="mt-1 text-xs text-muted-color"
        >
          {{ t("ui.constructionOutlineHint") }}
        </p>
      </div>
      <div v-if="uses">
        <label for="osm-construction" class="block text-sm font-medium mb-1">
          {{ t("ui.intendedUse") }}
        </label>
        <select
          id="osm-construction"
          :value="draft.tags.get('construction') ?? ''"
          :disabled="publishing"
          :class="inputClass"
          @change="editField('construction', $event)"
        >
          <option value="">{{ t("ui.unspecified") }}</option>
          <option
            v-for="option in uses"
            :key="option.value"
            :value="option.value"
            :lang="option.lang"
          >
            {{ option.label }}
          </option>
        </select>
      </div>
      <div v-for="item in fields" :key="item.key">
        <label :for="`osm-${item.key}`" :lang="item.lang" class="block text-sm font-medium mb-1">
          {{ item.label }}
        </label>
        <component
          :is="item.key === 'description' ? 'textarea' : 'input'"
          :id="`osm-${item.key}`"
          :value="draft.tags.get(item.key) ?? ''"
          :disabled="publishing"
          :inputmode="item.key === 'website' ? 'url' : 'text'"
          :aria-describedby="item.hint || item.error ? `osm-help-${item.key}` : undefined"
          :aria-invalid="Boolean(item.error)"
          dir="auto"
          :class="inputClass"
          @input="editField(item.key, $event)"
        />
        <p
          v-if="item.error || item.hint"
          :id="`osm-help-${item.key}`"
          class="mt-1 text-xs"
          :class="
            item.error ? 'text-(--p-form-field-invalid-placeholder-color)' : 'text-muted-color'
          "
        >
          {{ item.error || item.hint }}
        </p>
      </div>
      <OsmAllTags
        :key="draft.way?.base.id ?? 'new'"
        v-model:new-key="draft.newTagKey"
        :tags="form.tags"
        :errors="form.errors"
        :disabled="publishing"
        @set="editRaw"
      />
      <p v-if="form.typeError" class="text-sm text-(--p-form-field-invalid-placeholder-color)">
        {{ t("ui.tagFeatureType") }}
      </p>
    </form>
    <OsmPublishReview
      v-if="screen.kind === 'review' || screen.kind === 'publishing'"
      v-model="screen.draft.source"
      :input="screen.input"
      :error-message="message(screen.error)"
      :sandbox="auth.osmSandbox"
      :language="copyLanguage"
      :publishing="publishing"
      :conflict="screen.error?.key === 'conflict'"
      @back="back"
      @publish="publish"
    />
    <select
      v-if="screen.kind !== 'unknown'"
      v-model="language"
      @change="saveOsmEditorLocale(language)"
      :aria-label="t('ui.language')"
      class="mt-4 text-xs text-muted-color bg-content-background border border-surface rounded-border px-1 py-1"
    >
      <option value="">{{ t("ui.automaticLanguage") }}</option>
      <optgroup :label="t('ui.fullEditorLanguages')">
        <option
          v-for="{ code, label } in osmEditorLanguages.full"
          :key="code"
          :value="code"
          :lang="code"
        >
          {{ label }}
        </option>
      </optgroup>
      <optgroup :label="t('ui.fieldLanguages')">
        <option
          v-for="{ code, label } in osmEditorLanguages.fields"
          :key="code"
          :value="code"
          :lang="code"
        >
          {{ label }}
        </option>
      </optgroup>
    </select>
  </OsmEditorFrame>
</template>

<script setup lang="ts">
import OsmSignInButton from "@/components/auth/OsmSignInButton.vue";
import OsmAllTags from "./OsmAllTags.vue";
import OsmEditorFrame from "./OsmEditorFrame.vue";
import OsmPublishReview from "./OsmPublishReview.vue";

import { computed, onBeforeUnmount, ref, shallowRef, watch, watchEffect } from "vue";
import { onBeforeRouteLeave, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { LngLatBounds, type Map as MaplibreMap } from "maplibre-gl";

import { TRPCClientError } from "@trpc/client";
import { trpc, type RouterOutput } from "@/client";
import { useAuthStore } from "@/stores/authStore";
import { useProjectStore } from "@/stores/projectStore";
import { useUiStore, type OsmEditorTarget } from "@/stores/uiStore";
import { getProjectTagColor } from "@/constants/projectTags";
import { attachOsmEditorMap, type OsmMapLookup } from "@/services/shape/osmEditorMap";
import { createOsmEditorTileLoader, type OsmTileView } from "@/services/shape/osmEditorTileLoader";
import {
  changePreset,
  inspectDraft,
  openDraft,
  restoreDraft,
  serializeDraft,
  setTag,
  type Draft,
  type ReviewInput,
} from "@/services/shape/osmDraft";
import { usePublishedStore } from "@/stores/publishedStore";
import { refreshProjectTiles } from "@/services/map/tiles/layers";
import { getOsmEditTarget } from "@/services/project/osmEditTarget";
import { onMapReady, onStyleSwitch } from "@/services/core/map";
import { toastInfo, toastSuccess, toastWarn } from "@/services/core/toast";
import {
  getMobileDrawerOcclusionPx,
  MOBILE_CONTENT_TOP_INSET,
  mobileAwareFlyToBounds,
} from "@/services/core/mapNavigation";
import { osmEditorCallbackUrl } from "@/services/core/osmEditorNavigation";
import { fullEditorLocale, saveOsmEditorLocale } from "@/locales/osmEditorCopy";
import {
  detectOsmEditorLocale,
  isOsmEditorMessageKey,
  loadOsmEditorLocale,
  osmEditorLanguages,
  osmEditorMessages,
  type OsmEditorFieldKey,
  type OsmEditorMessageKey,
} from "@/locales/osmEditorLocale";
import {
  constructionUses,
  hasOtherOsmConstruction,
  isConstructionPreset,
  liveOsmWebsite,
  osmDateField,
  osmDetailKeys,
  osmEditorFeatureKind,
  osmFieldError,
  osmPresets,
  sandboxOsmWebsite,
  type OsmAreaWay,
  type OsmDetailKey,
} from "@shared/osmEditor";
import { coverOsmEditorViewport, type OsmEditorTileCover } from "@shared/osmEditorTiles";

const publicationMessages = {
  sandbox: "ui.sandboxPublished",
  updated: "ui.publishedUpdated",
  removed: "ui.publishedRemoved",
  outsideCoverage: "ui.publishedOutsideCoverage",
  deferred: "ui.publishedDeferred",
} as const;
const sandboxPublicationMessages = {
  ...publicationMessages,
  updated: "ui.sandboxUpdated",
  removed: "ui.sandboxRemoved",
  outsideCoverage: "ui.sandboxOutsideCoverage",
  deferred: "ui.sandboxDeferred",
} as const;
type PresetChoice = { label: string; lang: string; value: string };
const presetProjectTags: Record<(typeof osmPresets)[number], string> = {
  "building/construction": "construction",
  "landuse/construction": "construction",
  "building/yes": "building",
  "building/residential": "residential",
  "building/apartments": "residential",
  "building/house": "residential",
  "building/commercial": "commercial",
  "building/industrial": "industrial",
};
const auth = useAuthStore();
const ui = useUiStore();
const router = useRouter();
const props = defineProps<{ target: OsmEditorTarget }>();
const { locale, t: tApp } = useI18n({ useScope: "global" });
const language = ref(loadOsmEditorLocale());
const appLanguage = computed(() => (locale.value === "fr" ? "fr" : "en"));
const fieldLanguage = computed(
  () => language.value || detectOsmEditorLocale(navigator.languages, appLanguage.value),
);
const copyLanguage = computed(() => fullEditorLocale(fieldLanguage.value) ?? appLanguage.value);
const editorI18n = useI18n({
  useScope: "local",
  inheritLocale: false,
  locale: fieldLanguage.value,
  fallbackLocale: copyLanguage.value,
  messages: osmEditorMessages,
});
editorI18n.missingWarn = false;
editorI18n.fallbackWarn = false;
editorI18n.fallbackRoot = false;
const { t, tm } = editorI18n;
watchEffect(() => {
  editorI18n.fallbackLocale.value = copyLanguage.value;
  editorI18n.locale.value = fieldLanguage.value;
});

type Candidate = RouterOutput["osmEditor"]["lookup"]["candidates"][number];
type PublishResult = RouterOutput["osmEditor"]["publish"];
type Problem = { key: OsmEditorMessageKey; detail?: string };
type Editing = { kind: "edit"; draft: Draft; error?: Problem };
type Picker = { kind: "picker"; draft?: never };
type Screen =
  | { kind: "loading" }
  | { kind: "signIn"; saved?: Draft }
  | Picker
  | { kind: "choices"; ways: Candidate[]; previous: Editing | Picker }
  | Editing
  | { kind: "review" | "publishing"; draft: Draft; input: ReviewInput; error?: Problem }
  | { kind: "unknown"; changesetId?: number };

const screen = ref<Screen>({ kind: "loading" });
const draft = computed(() => ("draft" in screen.value ? screen.value.draft : undefined));
const form = computed(() => draft.value && inspectDraft(draft.value));
const publishing = computed(() => screen.value.kind === "publishing");
const website = computed(() => (auth.osmSandbox ? sandboxOsmWebsite : liveOsmWebsite));
const editor = shallowRef<ReturnType<typeof attachOsmEditorMap>>();
const lifetime = new AbortController();
const requestOptions = { signal: lifetime.signal, context: { skipBatch: true } };
let lookup: AbortController | undefined;

function draw() {
  cancelLookup();
  screen.value = { kind: "edit", draft: openDraft() };
}

function unsaved(): boolean {
  const view = screen.value.kind === "choices" ? screen.value.previous : screen.value;
  if (view.kind === "signIn") return view.saved !== undefined && inspectDraft(view.saved).dirty;
  if (view.kind === "edit") return inspectDraft(view.draft).dirty;
  return view.kind === "review" || view.kind === "publishing";
}

function mayClose() {
  return !publishing.value && (!unsaved() || globalThis.confirm(t("ui.discardConfirm")));
}

function cancelLookup() {
  lookup?.abort();
  lookup = undefined;
}

function back() {
  cancelLookup();
  const view = screen.value;
  if (view.kind === "choices") screen.value = view.previous;
  else if (view.kind === "review")
    screen.value = { kind: "edit", draft: view.draft, error: view.error };
  else if (view.kind === "edit" && props.target.wayId === null && mayClose()) {
    screen.value = { kind: "picker" };
  }
}

function review() {
  const input = form.value?.input;
  const view = screen.value;
  if (view.kind !== "edit" || !input || editor.value?.isDragging()) return;
  cancelLookup();
  screen.value = { ...view, kind: "review", input };
}

function problem(error: unknown): OsmEditorMessageKey {
  if (error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED") return "authorize";
  const key =
    error instanceof Error && error.message.match(/^osmEditor\.(?<key>.+)$/u)?.groups?.key;
  return key && isOsmEditorMessageKey(key) ? key : "apiError";
}

function message(error?: Problem) {
  return error ? [t(`ui.${error.key}`), error.detail].filter(Boolean).join(" ") : "";
}

function draftKey(userId: string) {
  const prefix = auth.osmSandbox ? "urbanist-osm-sandbox-way-draft" : "urbanist-osm-draft";
  const suffix = props.target.wayId === null ? "" : `/${props.target.wayId}`;
  return `${prefix}:/edit-osm${suffix}:${userId}`;
}

function saveBeforeAuthorization() {
  const view = screen.value;
  if (view.kind === "signIn" && view.saved && auth.user) {
    try {
      sessionStorage.setItem(draftKey(auth.user.id), serializeDraft(view.saved, auth.user.id));
    } catch {
      toastWarn(t("ui.draftStorageError"));
      return false;
    }
  }
  return osmEditorCallbackUrl(props.target);
}

function resume(userId: string) {
  const key = draftKey(userId);
  try {
    const text = sessionStorage.getItem(key);
    if (!text) return;
    sessionStorage.removeItem(key);
    return restoreDraft(text, userId);
  } catch {
    toastWarn(t("ui.draftStorageError"));
  }
}

async function initialize() {
  await auth.initialize();
  if (requestOptions.signal.aborted) return;
  const userId = auth.user?.id;
  try {
    if (!userId || !(await trpc.osmEditor.authorization.query(undefined, requestOptions))) {
      screen.value = { kind: "signIn" };
      return;
    }
    requestOptions.signal.throwIfAborted();
    const restored = resume(userId);
    if (restored) {
      screen.value = { kind: "edit", draft: restored };
      const projectId = restored.way?.projectId;
      if (projectId !== undefined) ui.select(projectId ? { kind: "project", projectId } : null);
      return;
    }
    const id = props.target.wayId;
    if (id === null) {
      screen.value = { kind: "picker" };
      return;
    }
    const way = await trpc.osmEditor.way.query({ id }, requestOptions);
    requestOptions.signal.throwIfAborted();
    screen.value = { kind: "edit", draft: openDraft(way) };
    if (props.target.locateOnOpen) {
      const bounds = new LngLatBounds();
      for (const point of way.ring) bounds.extend(point);
      const stop = onMapReady(() => {
        mobileAwareFlyToBounds(bounds, {
          mobileTopInset: MOBILE_CONTENT_TOP_INSET,
          maxZoom: 19,
          instant: true,
        });
      });
      requestOptions.signal.addEventListener("abort", stop);
    }
  } catch (error) {
    if (requestOptions.signal.aborted) return;
    const key = problem(error);
    screen.value = { kind: key === "authorize" ? "signIn" : "picker" };
    if (key !== "authorize") toastWarn(t(`ui.${key}`));
  }
}

function picker() {
  const view = screen.value;
  if (view.kind === "choices") return view.previous;
  if (view.kind === "picker" || view.kind === "edit") return view;
  return null;
}

function choose(way: Candidate) {
  cancelLookup();
  const view = picker();
  if (!view) return;
  if (view.draft?.way?.base.id === way.base.id) {
    screen.value = view;
    return;
  }
  if (!mayClose()) return;
  screen.value = { kind: "edit", draft: openDraft(way) };
  ui.select(way.projectId ? { kind: "project", projectId: way.projectId } : null);
}

async function projectWayId(projectId: string) {
  const projects = useProjectStore();
  const project = await projects.loadProjectDetail(projectId);
  if (project) return getOsmEditTarget(project, auth.osmSandbox);
  return projects.details.get(projectId)?.status === "unavailable"
    ? "project.unavailable"
    : "project.loadError";
}

async function pick(input: OsmMapLookup | { reopen: NonNullable<Draft["way"]> }) {
  const previous = picker();
  if (!previous) return;
  cancelLookup();
  lookup = new AbortController();
  const ownsNavigation = ui.beginNavigation();
  const { signal } = lookup;
  const current = () => !signal.aborted && ownsNavigation();
  const read = { ...requestOptions, signal };
  try {
    if ("reopen" in input) {
      const { base, projectId } = input.reopen;
      const way = await trpc.osmEditor.way.query({ id: base.id }, read);
      if (current() && mayClose())
        screen.value = { kind: "edit", draft: openDraft({ ...way, projectId }) };
      return;
    }
    if ("projectId" in input) {
      const projectId = input.projectId;
      const id = await projectWayId(projectId);
      if (!current()) return;
      if (typeof id !== "number") return toastInfo(tApp(id));
      if (previous.draft?.way?.base.id === id) {
        screen.value = previous;
        return;
      }
      const way = await trpc.osmEditor.way.query({ id }, read);
      if (current()) choose({ ...way, projectId });
      return;
    }
    const { way, candidates } = await trpc.osmEditor.lookup.query(input, read);
    if (!current()) return;
    if (way) choose(way);
    else if (candidates.length > 0) screen.value = { kind: "choices", ways: candidates, previous };
    else if (input.footprint)
      toastInfo(t(auth.osmSandbox ? "ui.noSandboxMatch" : "ui.noEditableMatch"));
  } catch (error) {
    if (!current()) return;
    const key = problem(error);
    if (key === "authorize") {
      screen.value = { kind: "signIn", saved: previous.draft };
    } else toastWarn(t(`ui.${key}`));
  }
}

async function publish() {
  const view = screen.value;
  if (view.kind !== "review" || view.error?.key === "conflict") return;
  const source = view.draft.source.trim();
  if (osmFieldError("source", source)) return;
  screen.value = { kind: "publishing", draft: view.draft, input: view.input };
  const tagChanges = view.input.tagChanges.map(({ key, value }) => ({ key, value }));
  let result: PublishResult;
  try {
    result = await trpc.osmEditor.publish.mutate(
      { ...view.input, tagChanges, source },
      requestOptions,
    );
  } catch (error) {
    if (requestOptions.signal.aborted) return;
    if (
      !(error instanceof TRPCClientError) ||
      !error.data ||
      error.data.code === "INTERNAL_SERVER_ERROR"
    ) {
      screen.value = { kind: "unknown" };
      return;
    }
    const key = problem(error);
    if (key === "authorize") screen.value = { kind: "signIn", saved: view.draft };
    else if (key === "snapConflict") {
      screen.value = { kind: "edit", draft: view.draft, error: { key } };
      tiles.show([]);
      updateViewport();
    } else screen.value = { ...view, error: { key } };
    return;
  }
  if (requestOptions.signal.aborted) return;
  if (result.status === "unknown")
    screen.value = { kind: "unknown", changesetId: result.changesetId };
  else if (result.status === "rejected") {
    screen.value = { ...view, error: { key: "rejected", detail: result.reason } };
  } else await finishPublication(result);
}

async function finishPublication(result: Extract<PublishResult, { status: "published" }>) {
  const { projectId, urbanistSync: sync } = result;
  if (projectId || sync === "removed") {
    refreshProjectTiles();
    void usePublishedStore().refreshAfterChange();
  }
  if (projectId) await useProjectStore().loadProjectDetail(projectId, true);
  if (requestOptions.signal.aborted) return;
  screen.value = { kind: "picker" };
  if (projectId) {
    if (router.currentRoute.value.name === "Home") {
      await router.replace({
        path: "/projects",
        query: router.currentRoute.value.query,
        hash: location.hash,
      });
      if (requestOptions.signal.aborted) return;
    }
    ui.selectTab("explore");
    ui.select({ kind: "project", projectId });
  } else {
    if (sync === "removed") ui.select(null);
    ui.closeOsmEditor();
  }
  const toast = sync === "deferred" ? toastWarn : toastSuccess;
  const messages = auth.osmSandbox ? sandboxPublicationMessages : publicationMessages;
  toast(t(messages[sync]));
}

function field(key: OsmEditorFieldKey): { label: string; lang: string } {
  return tm(`fields.${key}`);
}

function wayLabel(way: Candidate) {
  const { tags, base } = way;
  if (tags.name) return `${tags.name} #${base.id}`;
  const kind = osmEditorFeatureKind(tags);
  const key = kind && { building: "ui.buildingWay", landuse: "ui.constructionWay" }[kind];
  return t(key ?? "ui.featureWay", { id: base.id });
}

const choices = computed(() => {
  const { category, preset } = form.value ?? {};
  const way = draft.value?.way;
  const types = osmPresets.filter((type) => !way || type.startsWith(`${category}/`));
  const options: PresetChoice[] = types.map((value) => ({ value, ...field(value) }));
  const original = way && category && `${category}/${way.tags[category]}`;
  if (original && !types.some((type) => type === original))
    options.push({ value: original, label: t("ui.currentType"), lang: copyLanguage.value });
  if (preset && !options.some((type) => type.value === preset))
    options.push({ value: preset, label: preset, lang: "und" });
  return options;
});

const uses = computed(() => {
  const current = form.value;
  if (
    !current?.kind ||
    !isConstructionPreset(current.preset) ||
    hasOtherOsmConstruction(current.tags, current.kind)
  )
    return null;
  const options: PresetChoice[] = constructionUses[current.preset].map((key) => {
    const { label, lang } = field(key);
    return { label, lang, value: key.slice(key.indexOf("/") + 1) };
  });
  const value = current.tags.get("construction");
  if (value && !options.some((option) => option.value === value))
    options.push({ value, label: value, lang: "und" });
  return options;
});

const inputClass = "w-full bg-content-background border border-surface rounded-border px-3 py-2";
const fields = computed(() => {
  const current = form.value;
  if (!current) return [];
  const date = osmDateField(current.preset);
  return osmDetailKeys.flatMap((key) => {
    if (key === "construction") return [];
    const isDate = key === "opening_date" || key === "construction_date";
    if (isDate && date !== key && !current.tags.has(key) && !draft.value?.way?.tags[key]) return [];
    const label =
      key === "construction_date"
        ? { label: t("ui.buildingCompleted"), lang: copyLanguage.value }
        : field(key);
    const error = current.errors.get(key);
    let hint = isDate ? t("ui.dateHelp") : "";
    if (key === "website") hint = t("ui.websiteHelp");
    return [{ key, ...label, hint, error: error && t(`ui.${error}`) }];
  });
});

function editField(key: OsmDetailKey, event: Event) {
  const input = event.target;
  if (
    draft.value &&
    (input instanceof HTMLInputElement ||
      input instanceof HTMLTextAreaElement ||
      input instanceof HTMLSelectElement)
  )
    setTag(draft.value, key, input.value, true);
}

const selected = computed(() => choices.value.find(({ value }) => value === form.value?.preset));

function selectType(option: PresetChoice) {
  if (draft.value && form.value) changePreset(draft.value, form.value.preset, option.value);
}

function editRaw(key: string, value: string | null) {
  if (draft.value) setTag(draft.value, key, value);
}

const cover = shallowRef<OsmEditorTileCover>();
const area = shallowRef<OsmTileView<OsmAreaWay[]>>({ data: [], loading: false, failed: false });
const tiles = createOsmEditorTileLoader(
  (tile, signal) => trpc.osmEditor.snappingTile.query(tile, { ...requestOptions, signal }),
  (view) => {
    area.value = view;
  },
);

function visibleCover(map: MaplibreMap): OsmEditorTileCover | undefined {
  const { clientWidth: width, clientHeight } = map.getContainer();
  const height = clientHeight - getMobileDrawerOcclusionPx();
  if (width <= 0 || height <= 0) return undefined;
  const bounds = new LngLatBounds();
  for (const x of [0, width]) {
    for (const y of [0, height]) bounds.extend(map.unproject([x, y]));
  }
  const center = map.unproject([width / 2, height / 2]);
  return coverOsmEditorViewport(
    [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
    map.getZoom(),
    [center.lng, center.lat],
  );
}

function updateViewport() {
  const map = editor.value?.map;
  cover.value = map && draft.value?.polygon ? visibleCover(map) : undefined;
  tiles.show(cover.value?.tiles ?? []);
}

const areaStatus = computed(() => {
  if (!cover.value) return t("ui.loading");
  if (cover.value.tiles.length === 0) return t("ui.areaTooLarge");
  if (area.value.failed) return t("ui.areaIncomplete");
  const empty = area.value.data.every((ways) => ways.length === 0);
  if (empty && area.value.loading) return t("ui.loadingArea");
  const hint = t(empty ? "ui.emptyArea" : "ui.snapHint");
  return cover.value.limited ? `${hint} ${t("ui.areaLimited")}` : hint;
});

const color = computed(() => {
  const preset = form.value?.preset;
  const type = osmPresets.find((value) => value === preset);
  const tag = type ? presetProjectTags[type] : "building";
  return preset ? getProjectTagColor([tag]) : undefined;
});

function attach(map: MaplibreMap) {
  try {
    editor.value = attachOsmEditorMap(map, {
      pick,
      available: () => picker() !== null,
      select(id) {
        const view = screen.value;
        const way = view.kind === "choices" && view.ways.find(({ base }) => base.id === id);
        if (way) choose(way);
      },
    });
  } catch (error) {
    console.error(error);
    toastWarn(t("ui.mapUnavailable"));
  }
}

const stopMap = onMapReady((map) => {
  attach(map);
  map.on("movestart", cancelLookup);
  map.on("moveend", updateViewport);
  map.on("resize", updateViewport);
  const stopStyle = onStyleSwitch((phase) => {
    if (phase === "after") attach(map);
    else {
      editor.value?.destroy();
      editor.value = undefined;
    }
  });
  requestOptions.signal.addEventListener("abort", () => {
    stopStyle();
    map.off("movestart", cancelLookup);
    map.off("moveend", updateViewport);
    map.off("resize", updateViewport);
    editor.value?.destroy();
  });
});

watch([editor, () => draft.value?.polygon, () => ui.mobileDrawerHeightPercent], updateViewport, {
  flush: "post",
});
watchEffect(() => {
  editor.value?.showDraft(draft.value, screen.value.kind === "edit", color.value);
});
watchEffect(() => {
  const view = screen.value;
  editor.value?.setCandidates(view.kind === "choices" ? view.ways : [], area.value.data.flat());
});

const unguard = ui.registerOsmEditorGuard({ mayClose, hasUnsavedWork: unsaved });
onBeforeRouteLeave((to) => {
  // Project selection changes the route while the same editor stays mounted.
  if (to.name === "Home" || to.name === "Projects" || to.name === "ProjectBySlug") return true;
  if (to.name === "Places") return ui.closeEditor();
  return mayClose();
});
onBeforeUnmount(() => {
  lifetime.abort();
  stopMap();
  cancelLookup();
  tiles.show([]);
  unguard();
});
void initialize();
</script>
