<template>
  <OsmEditorFrame
    :target="target"
    :copy-language="copyLanguage"
    :has-base="showDraft && Boolean(draft?.base)"
    :creating="newWayDraft"
    :loading="initializing"
    :publishing="publishing"
    :review-action="showDraft"
    :review-disabled="!reviewInput || publishing"
    :error-message="showReview ? '' : errorMessage"
    :back="backAction"
    @review="openReview"
  >
    <OsmSignInButton
      v-if="signInRequired"
      :label="auth.isAuthenticated ? t('ui.authorize') : t('ui.signIn')"
      :before-redirect="saveBeforeAuthorization"
    >
      <template #error="{ error }">
        {{ error === "rateLimited" ? t("ui.rateLimited") : t("ui.signInFailed") }}
      </template>
    </OsmSignInButton>
    <div v-else-if="uncertainPublication" class="flex flex-col gap-2 text-sm" role="status">
      <p>{{ t("ui.unknown") }}</p>
      <a
        v-if="uncertainPublication.changesetId !== undefined"
        :href="`${osmWebsite}/changeset/${uncertainPublication.changesetId}`"
        target="_blank"
        rel="noopener"
        class="text-primary-color underline"
      >
        {{ t("ui.changeset") }}
      </a>
    </div>
    <template v-else-if="editorAvailable">
      <p v-if="!errorMessage && (choosingWay || nearbyWays)" class="mb-3 text-sm" role="status">
        {{ t(nearbyWays ? "ui.selectHint" : "ui.chooseEditArea") }}
      </p>
      <ul v-if="nearbyWays?.length" class="mb-3 flex flex-wrap gap-2">
        <li v-for="way in nearbyWays" :key="way.base.id">
          <Button
            size="small"
            severity="secondary"
            outlined
            :label="wayLabel(way)"
            :disabled="pickerBusy || draft?.base?.base.id === way.base.id"
            @click="selectCandidate(way.base.id)"
          />
        </li>
      </ul>
      <Button
        v-if="choosingWay && !openedFromProject"
        size="small"
        severity="secondary"
        outlined
        :label="t('ui.draw')"
        icon="pi pi-plus"
        :disabled="pickerBusy || !editor"
        @click="startNew"
      />
    </template>
    <a
      v-if="showDraft && draft?.base"
      :href="`${osmWebsite}/way/${draft.base.base.id}`"
      target="_blank"
      rel="noopener"
      class="mb-3 inline-block text-xs text-primary-color underline-offset-2 hover:underline"
    >
      {{ t(auth.osmSandbox ? "ui.sandboxObject" : "ui.osmObject", { id: draft.base.base.id }) }}
    </a>
    <form v-if="showDraft && draft" class="flex flex-col gap-3" @submit.prevent="openReview">
      <p v-if="editor" class="text-sm text-muted-color">
        {{ drawing ? t("ui.drawHint") : newWayDraft ? t("ui.dragHint") : t("ui.geometryReadOnly") }}
      </p>
      <Button
        v-if="newWayDraft && tileView.failed"
        size="small"
        severity="secondary"
        text
        class="self-start"
        :label="t('ui.retryArea')"
        :disabled="publishing || !editor"
        @click="tileLoader.retry()"
      />
      <p v-if="newWayDraft && !errorMessage" class="text-sm text-muted-color" role="status">
        {{ areaStatus }}
      </p>
      <div v-if="showFeatureType">
        <label
          id="osm-preset-label"
          for="osm-preset"
          :lang="featureTypeField.lang"
          class="block text-sm font-medium mb-1"
        >
          {{ featureTypeField.label }}
        </label>
        <Select
          :model-value="preset"
          inputId="osm-preset"
          :options="choices"
          option-label="label"
          option-value="value"
          ariaLabelledby="osm-preset-label"
          filter
          :filter-locale="fieldLanguage"
          :filter-placeholder="featureTypeSearchField.label"
          :filter-message="t('ui.featureTypesFound', ['{0}'])"
          :empty-filter-message="t('ui.noFeatureTypesFound')"
          :selection-message="t('ui.featureTypeSelected')"
          :empty-selection-message="t('ui.noFeatureTypeSelected')"
          :pt="{
            overlay: { lang: copyLanguage },
            pcFilter: { root: { lang: featureTypeSearchField.lang } },
            option: optionLanguage,
          }"
          :disabled="publishing"
          class="w-full"
          :placeholder="featureTypeField.label"
          @update:model-value="changePreset"
        >
          <template #value="{ placeholder }">
            <span v-if="selectedChoice" :lang="selectedChoice.lang" dir="auto">
              {{ selectedChoice.label }}
            </span>
            <span v-else :lang="featureTypeField.lang">{{ placeholder }}</span>
          </template>
          <template #option="{ option }">
            <span class="block whitespace-normal" dir="auto">{{ option.label }}</span>
          </template>
        </Select>
        <p
          v-if="newWayDraft && (!preset || isConstructionPreset(preset))"
          class="mt-1 text-xs text-muted-color"
        >
          {{ t("ui.constructionOutlineHint") }}
        </p>
      </div>
      <div v-if="useOptions">
        <label for="osm-construction" class="block text-sm font-medium mb-1">
          {{ t("ui.intendedUse") }}
        </label>
        <select
          id="osm-construction"
          :value="draft.tags.get('construction') ?? ''"
          :disabled="publishing"
          :class="inputClass"
          @change="changeGuidedTag('construction', $event)"
        >
          <option value="">{{ t("ui.unspecified") }}</option>
          <option
            v-for="option in useOptions"
            :key="option.value"
            :value="option.value"
            :lang="option.lang"
          >
            {{ option.label }}
          </option>
        </select>
      </div>
      <template v-for="field in detailFields" :key="field.key">
        <OsmDateInput
          v-if="field.key === 'opening_date' || field.key === 'construction_date'"
          :model-value="draft.tags.get(field.key) ?? ''"
          :label="field.label"
          :label-language="field.lang"
          :language="copyLanguage"
          :disabled="publishing"
          :error="fieldErrors[field.key]"
          @update:model-value="setGuidedTag(field.key, $event)"
        />
        <div v-else>
          <label
            :for="`osm-${field.key}`"
            :lang="field.lang"
            class="block text-sm font-medium mb-1"
          >
            {{ field.label }}
          </label>
          <textarea
            v-if="field.key === 'description'"
            :id="`osm-${field.key}`"
            :value="draft.tags.get(field.key) ?? ''"
            :disabled="publishing"
            :aria-describedby="fieldErrors.description ? 'osm-help-description' : undefined"
            :aria-invalid="Boolean(fieldErrors[field.key])"
            rows="2"
            dir="auto"
            :class="inputClass"
            @input="changeGuidedTag(field.key, $event)"
          />
          <input
            v-else
            :id="`osm-${field.key}`"
            :value="draft.tags.get(field.key) ?? ''"
            :disabled="publishing"
            :inputmode="field.key === 'website' ? 'url' : 'text'"
            :aria-describedby="
              field.hint || fieldErrors[field.key] ? `osm-help-${field.key}` : undefined
            "
            :aria-invalid="Boolean(fieldErrors[field.key])"
            dir="auto"
            :class="inputClass"
            @input="changeGuidedTag(field.key, $event)"
          />
          <p
            v-if="fieldErrors[field.key] || field.hint"
            :id="`osm-help-${field.key}`"
            class="mt-1 text-xs"
            :class="
              fieldErrors[field.key]
                ? 'text-(--p-form-field-invalid-placeholder-color)'
                : 'text-muted-color'
            "
          >
            {{ fieldErrors[field.key] || field.hint }}
          </p>
        </div>
      </template>
      <OsmAllTags
        :key="draft.base?.base.id ?? 'new'"
        v-model:new-key="draft.newTagKey"
        :tags="wayTags"
        :errors="tagErrors"
        :disabled="publishing"
        @set="setRawTag"
      />
      <p v-if="tagTypeError" class="text-sm text-(--p-form-field-invalid-placeholder-color)">
        {{ t("ui.tagFeatureType") }}
      </p>
    </form>
    <OsmPublishReview
      v-if="draft"
      v-model="draft.source"
      :visible="showReview"
      :changes="tagChanges"
      :way-id="draft.base?.base.id"
      :vertex-count="geometry?.vertices.length ?? 0"
      :connected-corners="connectedCorners"
      :connected-walls="connectedWalls"
      :error-message="errorMessage"
      :source-error="sourceError"
      :sandbox="auth.osmSandbox"
      :language="copyLanguage"
      :publishing="publishing"
      :can-publish="Boolean(reviewInput) && !publishBlocked"
      @update:visible="reviewing = $event"
      @publish="publish"
    />
    <select
      v-if="!uncertainPublication"
      v-model="language"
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
import OsmDateInput from "./OsmDateInput.vue";
import OsmEditorFrame from "./OsmEditorFrame.vue";
import OsmPublishReview from "./OsmPublishReview.vue";

import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import { useI18n } from "vue-i18n";
import { LngLatBounds, type Map as MaplibreMap } from "maplibre-gl";

import { TRPCClientError } from "@trpc/client";
import { trpc, type RouterInput, type RouterOutput } from "@/client";
import { useAuthStore } from "@/stores/authStore";
import { useFocusStore } from "@/stores/focusStore";
import { useLatestContributionsStore } from "@/stores/latestContributionsStore";
import { useProjectStore } from "@/stores/projectStore";
import { useUiStore, type OsmEditorTarget } from "@/stores/uiStore";
import { getProjectTagColor } from "@/constants/projectTags";
import { attachOsmEditorMap, type OsmMapLookup } from "@/services/shape/osmEditorMap";
import { createOsmEditorTileLoader, type OsmTileView } from "@/services/shape/osmEditorTileLoader";
import { OsmPolygonDraft } from "@/services/shape/osmPolygonDraft";
import {
  isSavedOsmDraft,
  type OpenOsmWay,
  type SavedOsmDraft,
} from "@/services/shape/savedOsmDraft";
import { usePublishedStore } from "@/stores/publishedStore";
import { refreshProjectTiles } from "@/services/map/tiles/layers";
import { getOsmEditTarget } from "@/services/project/osmEditTarget";
import { onMapReady, onStyleSwitch, type StyleSwitchPhase } from "@/services/core/map";
import { toastInfo, toastSuccess, toastWarn } from "@/services/core/toast";
import {
  getMobileDrawerOcclusionPx,
  MOBILE_CONTENT_TOP_INSET,
  mobileAwareFlyToBounds,
} from "@/services/core/mapNavigation";
import { osmEditorCallbackUrl } from "@/services/core/osmEditorNavigation";
import { isTypingTarget } from "@/utils/keyboard";
import { registerKeyboardCommand } from "@/services/core/keyboardCommands";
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
  applyOsmPreset,
  constructionUses,
  diffOsmTags,
  hasOtherOsmConstruction,
  isConstructionPreset,
  liveOsmWebsite,
  osmDateField,
  osmDetailKeys,
  osmEditorFeatureKind,
  osmFieldError,
  osmPresets,
  osmTagError,
  sandboxOsmWebsite,
  type OsmAreaWay,
  type OsmCoordinate,
  type OsmDetailKey,
} from "@shared/osmEditor";
import {
  coverOsmEditorViewport,
  type OsmBounds,
  type OsmEditorTileCover,
} from "@shared/osmEditorTiles";

type WayCandidate = RouterOutput["osmEditor"]["lookup"]["candidates"][number];
type PublishResult = RouterOutput["osmEditor"]["publish"];
type UncertainPublication = { status: "unknown"; changesetId?: number };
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
type Draft = {
  base: OpenOsmWay | null;
  polygon: OsmPolygonDraft | null;
  tags: Map<string, string>;
  guidedFields: Set<OsmDetailKey>;
  newTagKey: string;
  removedConstruction?: { preset: string; value: string };
  source: string;
};
type ProjectLookupRejection = {
  reason:
    | Exclude<ReturnType<typeof getOsmEditTarget>, number>
    | "project.editUnavailable.sandbox"
    | "project.unavailable"
    | "project.loadError";
};

const auth = useAuthStore();
const ui = useUiStore();
const props = defineProps<{ target: OsmEditorTarget }>();
const openedFromProject = computed(() => props.target.wayId !== null);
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
const featureTypeField = computed(() => localizedField("featureType"));
const featureTypeSearchField = computed(() => localizedField("featureTypeSearch"));
const tileCover = shallowRef<OsmEditorTileCover | null>(null);
let map: MaplibreMap | null = null;
const editor = shallowRef<ReturnType<typeof attachOsmEditorMap> | null>(null);
const tileView = shallowRef<OsmTileView<OsmAreaWay[]>>({ data: [], loading: false, failed: false });
const visibleTiles = computed(() => tileView.value.data);
const snapWays = computed(() => visibleTiles.value.flat());
const nearbyWays = shallowRef<WayCandidate[] | null>(null);
const lookupRequest = shallowRef<AbortController | null>(null);
let frameOnAttach: OsmCoordinate[] | null = null;
let stopWaitingForMap: (() => void) | undefined;
let stopStyleWatch: (() => void) | undefined;
let unregisterKeyboard: (() => void) | null = null;
const lifecycle = new AbortController();

const requestOptions = { signal: lifecycle.signal, context: { skipBatch: true } };
const publication = shallowRef<UncertainPublication | "publishing" | "conflict" | null>(null);
const uncertainPublication = computed(() =>
  typeof publication.value === "object" ? publication.value : null,
);
const publishing = computed(() => publication.value === "publishing");
const initializing = ref(true);
const needsAuthorization = ref(false);
const signInRequired = computed(() => needsAuthorization.value || !auth.isAuthenticated);
const draft = ref<Draft | null>(null);
const reviewing = ref(false);
const showReview = computed(
  () =>
    reviewing.value && Boolean(draft.value) && !signInRequired.value && !uncertainPublication.value,
);
const editorAvailable = computed(
  () => !initializing.value && !signInRequired.value && !uncertainPublication.value,
);
const showDraft = computed(
  () => editorAvailable.value && draft.value !== null && nearbyWays.value === null,
);
const choosingWay = computed(() => editorAvailable.value && !draft.value && !nearbyWays.value);
const backAction = computed(() => {
  if (editorAvailable.value && nearbyWays.value) return closeCandidates;
  return editorAvailable.value && !openedFromProject.value && draft.value
    ? returnToPicker
    : undefined;
});
const newWayDraft = computed(() => editorAvailable.value && draft.value?.base === null);
const tileLoader = createOsmEditorTileLoader<OsmAreaWay[]>(
  (tile, signal) => trpc.osmEditor.snappingTile.query(tile, { ...requestOptions, signal }),
  (view) => {
    tileView.value = view;
  },
);
const pickerBusy = computed(() => publishing.value || lookupRequest.value !== null);
const canLookupWay = computed(
  () => editorAvailable.value && !newWayDraft.value && !publishing.value && !showReview.value,
);
const areaStatus = computed(readAreaStatus);
const geometry = computed(() => draft.value?.polygon?.current);
const drawing = computed(() => geometry.value?.closed === false);
const originalTags = computed(() => readOriginalTags(draft.value?.base ?? null));
const wayTags = computed(() => {
  const tags = new Map(draft.value?.tags);
  for (const key of draft.value?.guidedFields ?? []) {
    if (tags.get(key) === originalTags.value.get(key)) continue;
    const value = tags.get(key)?.trim();
    if (value) tags.set(key, value);
    else tags.delete(key);
  }
  return tags;
});
const featureKind = computed(() => osmEditorFeatureKind(Object.fromEntries(wayTags.value)));
const showFeatureType = computed(() => draft.value?.base?.kind !== null);
const preset = computed(() =>
  featureKind.value ? `${featureKind.value}/${wayTags.value.get(featureKind.value)}` : null,
);
const tagTypeError = computed(() => {
  const base = draft.value?.base;
  if (base) return base.kind !== null && featureKind.value !== base.kind;
  return (
    !featureKind.value &&
    (wayTags.value.has("building") ||
      wayTags.value.has("landuse") ||
      wayTags.value.get("area") === "no")
  );
});
const draftColor = computed(() => {
  const value = preset.value;
  return value
    ? getProjectTagColor([isOsmPreset(value) ? presetProjectTags[value] : "building"])
    : undefined;
});
const connectedCorners = computed(
  () => geometry.value?.vertices.filter(({ snap }) => snap?.type === "node").length ?? 0,
);
const connectedWalls = computed(
  () =>
    new Set(
      geometry.value?.vertices.flatMap(({ snap }) =>
        snap?.type === "edge" ? snap.ways.map(({ id }) => id) : [],
      ),
    ).size,
);
const inputClass = "w-full bg-content-background border border-surface rounded-border px-3 py-2";
const detailFields = computed(readDetailFields);
const useOptions = computed(readUseOptions);
const tagChanges = computed(() => diffOsmTags(originalTags.value, wayTags.value));
const tagErrors = computed(() => {
  const errors = new Map<string, string>();
  for (const { key, value } of tagChanges.value) {
    const error = osmTagError(key, value);
    if (error) errors.set(key, t(`ui.${error}`));
  }
  return errors;
});
const fieldErrors = computed(() => {
  const errors: Partial<Record<OsmDetailKey, string>> = {};
  for (const key of draft.value?.guidedFields ?? []) {
    const value = wayTags.value.get(key) ?? "";
    if (value === (originalTags.value.get(key) ?? "")) continue;
    const error = osmFieldError(key, value);
    if (error) errors[key] = t(`ui.${error}`);
  }
  return errors;
});
const sourceError = computed(() => {
  const error = osmFieldError("source", draft.value?.source.trim() ?? "");
  return error ? t(`ui.${error}`) : "";
});
const editorError = shallowRef<{ key: OsmEditorMessageKey; detail: string } | null>(null);
const errorMessage = computed(localizedError);
const choices = computed(localizedChoices);
const selectedChoice = computed(readSelectedChoice);
const reviewInput = computed(readReviewInput);
const publishBlocked = computed(() => Boolean(publication.value || sourceError.value));
const osmWebsite = computed(() => (auth.osmSandbox ? sandboxOsmWebsite : liveOsmWebsite));

function draftKey(userId: string): string {
  const prefix = auth.osmSandbox ? "urbanist-osm-sandbox-way-draft" : "urbanist-osm-draft";
  const wayId = props.target.wayId;
  const path = wayId === null ? "/edit-osm" : `/edit-osm/${wayId}`;
  return `${prefix}:${path}:${userId}`;
}

function syncEditorLanguage(): void {
  editorI18n.fallbackLocale.value = copyLanguage.value;
  editorI18n.locale.value = fieldLanguage.value;
}

function readAreaStatus(): string {
  const cover = tileCover.value;
  if (!editor.value || !cover) return t("ui.loading");
  if (cover.tiles.length === 0) return t("ui.areaTooLarge");
  if (tileView.value.failed) return t("ui.areaIncomplete");
  if (snapWays.value.length === 0 && tileView.value.loading) return t("ui.loadingArea");
  const hint = snapWays.value.length > 0 ? t("ui.snapHint") : t("ui.emptyArea");
  return cover.limited ? `${hint} ${t("ui.areaLimited")}` : hint;
}

function localizedError(): string {
  const status = publication.value;
  if (status === "conflict") return t("ui.conflict");
  const error = editorError.value;
  if (!error) return "";
  const message = t(`ui.${error.key}`);
  return error.detail ? `${message} ${error.detail}` : message;
}

function localizedField(key: OsmEditorFieldKey): { label: string; lang: string } {
  return tm(`fields.${key}`);
}

function readDetailFields() {
  type Field = { key: OsmDetailKey; label: string; lang: string; hint?: string };
  const fields: Field[] = [
    { key: "name", ...localizedField("name") },
    { key: "description", ...localizedField("description") },
  ];
  const dateField = osmDateField(preset.value);
  if (
    dateField === "opening_date" ||
    originalTags.value.has("opening_date") ||
    wayTags.value.has("opening_date")
  )
    fields.push({ key: "opening_date", ...localizedField("opening_date") });
  if (
    dateField === "construction_date" ||
    originalTags.value.has("construction_date") ||
    wayTags.value.has("construction_date")
  )
    fields.push({
      key: "construction_date",
      label: t("ui.buildingCompleted"),
      lang: copyLanguage.value,
    });
  fields.push({ key: "website", ...localizedField("website"), hint: t("ui.websiteHelp") });
  return fields;
}

function readUseOptions() {
  const value = preset.value;
  const kind = featureKind.value;
  if (!kind || !isConstructionPreset(value) || hasOtherOsmConstruction(wayTags.value, kind))
    return null;
  const options: PresetChoice[] = constructionUses[value].map((key) => {
    const { label, lang } = localizedField(key);
    return { label, lang, value: key.slice(key.indexOf("/") + 1) };
  });
  const existing = wayTags.value.get("construction");
  if (existing && !options.some((option) => option.value === existing))
    options.push({ value: existing, label: existing, lang: "und" });
  return options;
}

function readOriginalTags(feature: OpenOsmWay | null): Map<string, string> {
  if (!feature) return new Map();
  if (feature.tags) return new Map(Object.entries(feature.tags));
  const tags = new Map<string, string>();
  if (feature.kind) tags.set(feature.kind, feature.value);
  for (const key of osmDetailKeys) if (feature[key]) tags.set(key, feature[key]);
  return tags;
}

function optionLanguage({ context }: { context: { option: PresetChoice } }): { lang: string } {
  return { lang: context.option.lang };
}

function wayLabel(way: WayCandidate): string {
  if (way.name) return way.name;
  let key = "ui.featureWay";
  if (way.kind === "building") key = "ui.buildingWay";
  else if (way.kind === "landuse") key = "ui.constructionWay";
  return t(key, { id: way.base.id });
}

function localizedChoices(): PresetChoice[] {
  const feature = draft.value?.base;
  const kind = feature?.kind ?? null;
  const options: PresetChoice[] = [];
  for (const value of osmPresets) {
    if (!feature || (kind !== null && value.startsWith(`${kind}/`))) {
      options.push({ ...localizedField(value), value });
    }
  }
  const original = feature && kind ? `${kind}/${feature.value}` : null;
  const extraChoices: PresetChoice[] = [];
  if (original && !isOsmPreset(original))
    extraChoices.push({ value: original, label: t("ui.currentType"), lang: copyLanguage.value });
  const value = preset.value;
  if (value && value !== original && !options.some((option) => option.value === value)) {
    extraChoices.push({
      label: value,
      lang: "und",
      value,
    });
  }
  const currentTypeIndex = options[0]?.value === "building/construction" ? 1 : 0;
  options.splice(currentTypeIndex, 0, ...extraChoices);
  return options;
}

function readSelectedChoice(): PresetChoice | undefined {
  return choices.value.find((choice) => choice.value === preset.value);
}

function isOsmPreset(value: string | null): value is (typeof osmPresets)[number] {
  for (const available of osmPresets) if (available === value) return true;
  return false;
}

function changePreset(value: string | null): void {
  const current = draft.value;
  if (!current || !value || value === preset.value) return;
  const original = current.base?.kind ? `${current.base.kind}/${current.base.value}` : null;
  if (value !== original && !isOsmPreset(value)) return;
  const previous = preset.value;
  const construction = current.tags.get("construction");
  applyOsmPreset(current.tags, value, previous);
  if (current.removedConstruction?.preset === value) {
    current.tags.set("construction", current.removedConstruction.value);
    current.removedConstruction = undefined;
  } else if (previous && construction !== undefined && !current.tags.has("construction")) {
    current.removedConstruction = { preset: previous, value: construction };
  }
}

function setRawTag(key: string, value: string | null): void {
  const current = draft.value;
  if (!current) return;
  const detail = osmDetailKeys.find((field) => field === key);
  if (detail) current.guidedFields.delete(detail);
  if (key === "construction") current.removedConstruction = undefined;
  if (value === null) current.tags.delete(key);
  else current.tags.set(key, value);
}

function setGuidedTag(key: OsmDetailKey, value: string): void {
  const current = draft.value;
  if (!current) return;
  setRawTag(key, value);
  current.guidedFields.add(key);
}

function changeGuidedTag(key: OsmDetailKey, event: Event): void {
  const input = event.target;
  if (
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement ||
    input instanceof HTMLSelectElement
  )
    setGuidedTag(key, input.value);
}

function hasDraftChanges(): boolean {
  const current = draft.value;
  if (!current || uncertainPublication.value) return false;
  if (tagChanges.value.length > 0 || current.source.trim() || current.newTagKey) return true;
  return Boolean(current.polygon?.current.vertices.length);
}

function readReviewInput(): RouterInput["osmEditor"]["publish"] | null {
  const current = draft.value;
  if (
    !current ||
    initializing.value ||
    signInRequired.value ||
    (!current.base && !featureKind.value) ||
    tagTypeError.value ||
    current.newTagKey ||
    tagErrors.value.size > 0 ||
    tagChanges.value.length === 0 ||
    Object.keys(fieldErrors.value).length > 0
  )
    return null;

  const changes = {
    tagChanges: tagChanges.value.map(({ key, value }) => ({ key, value })),
  };
  if (current.base) return { ...changes, base: current.base.base };
  return current.polygon?.current.closed
    ? { ...changes, base: null, vertices: current.polygon.current.vertices }
    : null;
}

function openReview(): void {
  if (!reviewInput.value || publishing.value || editor.value?.isDragging()) return;
  cancelLookup();
  reviewing.value = true;
}

function setError(key: OsmEditorMessageKey | null, detail = ""): void {
  editorError.value = key ? { key, detail } : null;
}

function report(error: unknown, display: (key: OsmEditorMessageKey) => void = setError): void {
  if (error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED") {
    needsAuthorization.value = true;
    return;
  }
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("osmEditor.")) {
    const key = message.slice("osmEditor.".length);
    if (isOsmEditorMessageKey(key)) {
      if (key === "authorize") needsAuthorization.value = true;
      else display(key);
      return;
    }
  }
  display("apiError");
}

function updateViewport(): void {
  if (!map || !newWayDraft.value) {
    tileCover.value = null;
    tileLoader.show([]);
    return;
  }
  const { clientWidth, clientHeight } = map.getContainer();
  const occlusion = getMobileDrawerOcclusionPx();
  const bottom = clientHeight - occlusion;
  if (clientWidth <= 0 || bottom <= 0) {
    tileCover.value = null;
    tileLoader.show([]);
    return;
  }
  let bounds = map.getBounds();
  let center = map.getCenter();
  if (occlusion > 0) {
    bounds = new LngLatBounds();
    bounds.extend(map.unproject([0, 0]));
    bounds.extend(map.unproject([clientWidth, 0]));
    bounds.extend(map.unproject([0, bottom]));
    bounds.extend(map.unproject([clientWidth, bottom]));
    center = map.unproject([clientWidth / 2, bottom / 2]);
  }
  const zoom = map.getZoom();
  const view: OsmBounds = [
    bounds.getWest(),
    bounds.getSouth(),
    bounds.getEast(),
    bounds.getNorth(),
  ];
  const cover = coverOsmEditorViewport(view, zoom, [center.lng, center.lat]);
  tileCover.value = cover;
  tileLoader.show(cover.tiles);
}

function handleGeometryShortcut(event: KeyboardEvent): boolean {
  const polygon = draft.value?.polygon;
  if (
    !polygon ||
    publishing.value ||
    showReview.value ||
    signInRequired.value ||
    publication.value ||
    !editor.value ||
    editor.value.isDragging() ||
    event.isComposing ||
    event.altKey ||
    isTypingTarget(event.target)
  )
    return false;
  const key = event.key.toLowerCase();
  if (!(event.ctrlKey || event.metaKey) || (key !== "z" && key !== "y")) return false;
  return polygon.step(key === "z" && !event.shiftKey ? -1 : 1);
}

function mayDiscard(): boolean {
  return !hasDraftChanges() || globalThis.confirm(t("ui.discardConfirm"));
}

function startNew(): void {
  nearbyWays.value = null;
  draft.value = {
    base: null,
    polygon: new OsmPolygonDraft(),
    tags: new Map(),
    guidedFields: new Set(),
    newTagKey: "",
    source: "",
  };
  setError(null);
}

function returnToPicker(): void {
  if (!mayClose()) return;
  cancelLookup();
  draft.value = null;
  publication.value = null;
  setError(null);
}

function closeCandidates(): void {
  cancelLookup();
  nearbyWays.value = null;
}

function frameWay(coordinates: OsmCoordinate[]): void {
  const bounds = new LngLatBounds();
  for (const point of coordinates) bounds.extend(point);
  mobileAwareFlyToBounds(bounds, {
    mobileTopInset: MOBILE_CONTENT_TOP_INSET,
    maxZoom: 19,
    instant: true,
  });
}

function setWay(feature: OpenOsmWay, locate = false): void {
  setError(null);
  publication.value = null;
  draft.value = {
    base: feature,
    polygon: null,
    tags: readOriginalTags(feature),
    guidedFields: new Set(),
    newTagKey: "",
    source: "",
  };
  if (!locate) return;
  if (editor.value) frameWay(feature.ring);
  else frameOnAttach = feature.ring;
}

function openCandidate(way: WayCandidate): void {
  if (draft.value?.base?.base.id !== way.base.id) {
    if (!mayDiscard()) return;
    setWay(way);
    const focus = useFocusStore();
    if (way.projectId) focus.selectProject(way.projectId);
    else focus.setSelectionTarget(null);
  }
  nearbyWays.value = null;
}

function selectCandidate(id: number): void {
  if (!canLookupWay.value) return;
  const way = nearbyWays.value?.find(({ base }) => base.id === id);
  if (way) {
    cancelLookup();
    openCandidate(way);
  }
}

async function lookupProjectWay(
  projectId: string,
  options: typeof requestOptions,
  isCurrent: () => boolean,
): Promise<RouterOutput["osmEditor"]["lookup"] | ProjectLookupRejection | null> {
  const projects = useProjectStore();
  const project = await projects.loadProjectDetail(projectId);
  if (!isCurrent()) return null;
  if (!project) {
    return {
      reason:
        projects.details.get(projectId)?.status === "unavailable"
          ? "project.unavailable"
          : "project.loadError",
    };
  }
  const wayId = getOsmEditTarget(project, auth.osmSandbox);
  if (typeof wayId !== "number") {
    return {
      reason:
        wayId === "project.editUnavailable.source" && auth.osmSandbox
          ? "project.editUnavailable.sandbox"
          : wayId,
    };
  }
  const currentWay = draft.value?.base;
  const way =
    currentWay?.base.id === wayId
      ? currentWay
      : await trpc.osmEditor.way.query({ id: wayId }, options).catch((error: unknown) => {
          if (
            error instanceof TRPCClientError &&
            (error.message === "osmEditor.missing" || error.message === "osmEditor.unsupported")
          )
            return null;
          throw error;
        });
  return way
    ? { way: { ...way, projectId }, candidates: [] }
    : { reason: "project.editUnavailable.way" };
}

async function lookupWayAt(input: OsmMapLookup): Promise<void> {
  cancelLookup();
  const request = new AbortController();
  lookupRequest.value = request;
  const ownsNavigation = useFocusStore().beginNavigation();
  const isCurrent = () => !request.signal.aborted && ownsNavigation();
  const options = { ...requestOptions, signal: request.signal };
  if (!draft.value) setError(null);
  try {
    const result =
      "projectId" in input
        ? await lookupProjectWay(input.projectId, options, isCurrent)
        : await trpc.osmEditor.lookup.query(input, options);
    if (!result || !isCurrent()) return;
    if ("reason" in result) toastInfo(tApp(result.reason));
    else if (result.way) openCandidate(result.way);
    else if (result.candidates.length > 0) nearbyWays.value = result.candidates;
    else if ("footprint" in input)
      toastInfo(t(auth.osmSandbox ? "ui.noSandboxMatch" : "ui.noEditableMatch"));
  } catch (error) {
    if (isCurrent()) report(error, (key) => toastWarn(t(`ui.${key}`)));
  } finally {
    if (lookupRequest.value === request) lookupRequest.value = null;
  }
}

function cancelLookup(): void {
  lookupRequest.value?.abort();
  lookupRequest.value = null;
}

async function publish(): Promise<void> {
  const input = reviewInput.value;
  if (!showReview.value || !input || publishBlocked.value) return;
  const source = draft.value?.source.trim() || undefined;
  publication.value = "publishing";
  setError(null);
  const result = await trpc.osmEditor.publish
    .mutate({ ...input, source }, requestOptions)
    .catch(publishError);
  if (!result || lifecycle.signal.aborted) return;
  if (result.status === "published") {
    await finishPublication(result);
  } else if (result.status === "unknown") {
    publication.value = result;
  } else {
    publication.value = null;
    setError("rejected", result.reason);
  }
}

function publishError(error: unknown): void {
  if (lifecycle.signal.aborted) return;
  if (!(error instanceof TRPCClientError) || !error.data) publication.value = { status: "unknown" };
  else if (error.message === "osmEditor.conflict") publication.value = "conflict";
  else {
    publication.value = null;
    if (error.message === "osmEditor.snapConflict") {
      reviewing.value = false;
      tileLoader.show([]);
      updateViewport();
    }
    report(error);
  }
}

async function finishPublication(result: Extract<PublishResult, { status: "published" }>) {
  const { projectId, urbanistSync: sync } = result;
  const feed = useLatestContributionsStore();
  if (projectId || sync === "removed") {
    feed.invalidateLatestContributions();
    refreshProjectTiles();
    void usePublishedStore().refresh();
  }
  if (projectId) await useProjectStore().loadProjectDetail(projectId, true);
  if (lifecycle.signal.aborted) return;
  draft.value = null;
  publication.value = null;
  if (projectId) {
    feed.isOsmIncluded = true;
    ui.selectTab("explore");
    useFocusStore().selectProject(projectId);
  } else {
    if (sync === "removed") useFocusStore().clearAllState();
    ui.closeOsmEditor();
  }
  const toast = sync === "deferred" ? toastWarn : toastSuccess;
  const messages = auth.osmSandbox ? sandboxPublicationMessages : publicationMessages;
  toast(t(messages[sync]));
}

function saveBeforeAuthorization(): URL | false {
  const callback = osmEditorCallbackUrl(props.target);
  const userId = auth.user?.id;
  if (!userId || !draft.value) return callback;
  try {
    const { polygon, tags, guidedFields, ...fields } = draft.value;
    sessionStorage.setItem(
      draftKey(userId),
      JSON.stringify({
        userId,
        ...fields,
        tags: [...tags],
        guidedFields: [...guidedFields],
        geometry: polygon?.current,
      }),
    );
    return callback;
  } catch {
    setError("draftStorageError");
    return false;
  }
}

function fromSavedDraft(saved: Omit<SavedOsmDraft, "userId">): Draft {
  return {
    base: saved.base,
    polygon: saved.base ? null : new OsmPolygonDraft(saved.geometry),
    tags: new Map(saved.tags),
    guidedFields: new Set(saved.guidedFields),
    newTagKey: saved.newTagKey,
    removedConstruction: saved.removedConstruction,
    source: saved.source,
  };
}

async function restoreDraft(userId: string): Promise<boolean> {
  const savedKey = draftKey(userId);
  try {
    const saved = sessionStorage.getItem(savedKey);
    if (!saved) return false;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(saved);
    } catch {
      // A corrupt entry must not fail again on every open.
    }
    if (!isSavedOsmDraft(parsed)) {
      sessionStorage.removeItem(savedKey);
      setError("draftStorageError");
      return false;
    }
    if (parsed.userId !== userId) return false;
    const { userId: _owner, ...savedDraft } = parsed;
    if (props.target.wayId !== null && savedDraft.base?.base.id !== props.target.wayId)
      return false;
    const original = savedDraft.base;
    if (original && !original.tags) {
      const latest = await trpc.osmEditor.way.query({ id: original.base.id }, requestOptions);
      if (lifecycle.signal.aborted || auth.user?.id !== userId) return false;
      if (latest.base.version !== original.base.version) publication.value = "conflict";
      else savedDraft.base = { ...latest, base: original.base, ring: original.ring };
    }
    sessionStorage.removeItem(savedKey);
    draft.value = fromSavedDraft(savedDraft);
    return true;
  } catch (error) {
    if (error instanceof TRPCClientError) throw error;
    setError("draftStorageError");
    return false;
  }
}

async function initialize(): Promise<void> {
  await auth.initialize();
  if (lifecycle.signal.aborted) return;
  const userId = auth.user?.id;
  if (userId) {
    try {
      const authorized = await trpc.osmEditor.authorization.query(undefined, requestOptions);
      if (lifecycle.signal.aborted) return;
      needsAuthorization.value = !authorized;
      const restored = authorized && (await restoreDraft(userId));
      const id = props.target.wayId;
      if (authorized && !restored && id !== null && !lifecycle.signal.aborted) {
        const way = await trpc.osmEditor.way.query({ id }, requestOptions);
        if (!lifecycle.signal.aborted) setWay(way, props.target.locateOnOpen);
      }
    } catch (error) {
      if (!lifecycle.signal.aborted) report(error);
    }
  }
  initializing.value = false;
}

function attach(): void {
  if (!map || editor.value || !map.getStyle()) return;
  try {
    const mapEditor = attachOsmEditorMap(map, selectCandidate, {
      available: () => canLookupWay.value,
      onClick: lookupWayAt,
    });
    editor.value = mapEditor;
    if (frameOnAttach) {
      frameWay(frameOnAttach);
      frameOnAttach = null;
    }
  } catch (error) {
    mapError(error);
  }
}

function mapError(error: unknown): void {
  console.error("Could not display the OSM editor map", error);
  if (!lifecycle.signal.aborted) setError("mapUnavailable");
}

function detach(): void {
  const mapEditor = editor.value;
  editor.value = null;
  mapEditor?.destroy();
}

function handleStyleSwitch(phase: StyleSwitchPhase): void {
  if (phase === "before") detach();
  else attach();
}

function bindMap(target: MaplibreMap): void {
  map = target;
  target.on("movestart", cancelLookup);
  target.on("moveend", updateViewport);
  target.on("resize", updateViewport);
  updateViewport();
  attach();
}

const unguard = ui.registerOsmEditorGuard({
  mayClose,
  hasUnsavedWork: () => publishing.value || hasDraftChanges(),
});

function mount(): void {
  unregisterKeyboard = registerKeyboardCommand(handleGeometryShortcut);
  stopStyleWatch = onStyleSwitch(handleStyleSwitch);
  stopWaitingForMap = onMapReady(bindMap);
  void initialize();
}

function destroy(): void {
  unregisterKeyboard?.();
  unregisterKeyboard = null;
  lifecycle.abort();
  cancelLookup();
  tileLoader.show([]);
  unguard();
  stopWaitingForMap?.();
  stopStyleWatch?.();
  if (map) {
    map.off("movestart", cancelLookup);
    map.off("moveend", updateViewport);
    map.off("resize", updateViewport);
  }
  detach();
}

function mayClose(): boolean {
  return !publishing.value && mayDiscard();
}

onMounted(mount);
onBeforeUnmount(destroy);
onBeforeRouteLeave(mayClose);
watch(
  [editor, draft, geometry, uncertainPublication, showDraft],
  ([mapEditor, current, , uncertain, draftVisible]) => {
    mapEditor?.showDraft(
      uncertain ? null : (current?.polygon ?? null),
      uncertain ? undefined : (current?.base ?? undefined),
      draftVisible,
    );
  },
  { flush: "sync" },
);
watch([editor, draftColor], ([mapEditor, color]) => mapEditor?.setDraftColor(color), {
  flush: "sync",
});
watch([fieldLanguage, copyLanguage], syncEditorLanguage, { flush: "sync" });
watch(language, saveOsmEditorLocale, { flush: "sync" });
watch([newWayDraft, () => ui.mobileDrawerHeightPercent], updateViewport, { flush: "post" });
watch(
  [editor, nearbyWays, snapWays, uncertainPublication],
  ([mapEditor, nearby, snaps, uncertain]) => {
    if (!mapEditor) return;
    void mapEditor
      .setCandidates(uncertain ? [] : (nearby ?? []), uncertain ? [] : snaps)
      .catch((error: unknown) => {
        if (editor.value === mapEditor) mapError(error);
      });
  },
  { flush: "post" },
);
</script>
