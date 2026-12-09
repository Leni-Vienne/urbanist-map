<template>
  <div
    id="project-detail-panel"
    ref="detailPanel"
    tabindex="-1"
    class="flex flex-col flex-1 min-h-0 bg-project-card"
  >
    <div
      ref="scrollArea"
      class="detail-scroll-area min-h-0 flex-1 overflow-y-auto overscroll-contain"
      :style="{ '--project-title-height': `${titleHeight}px` }"
    >
      <!-- Keep the close button outside the banner's clipping area as the cover scrolls away. -->
      <div
        v-if="coverAsBanner"
        class="pointer-events-none sticky top-2 z-20 flex h-0 items-start justify-end pr-2"
      >
        <button
          ref="closeButton"
          type="button"
          :aria-label="$t('common.close')"
          :class="headerButtonClass"
          @click="focusStore.setSelectionTarget(null)"
        >
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
      </div>
      <header class="contents">
        <div
          class="detail-title isolate sticky z-10 overflow-clip"
          :class="[
            coverAsBanner ? 'collapsing-cover bg-neutral-900' : 'bg-project-card',
            coverAsBanner && canContribute && 'compact-cover',
            mobile && cover && 'flex items-center gap-2.5 pl-4',
          ]"
        >
          <button
            v-if="cover"
            id="project-cover-button"
            type="button"
            :aria-label="$t('overlay.viewFullImage')"
            class="group cursor-zoom-in focus-visible:outline-2"
            :class="
              coverAsBanner
                ? 'absolute inset-0 -z-10 focus-visible:-outline-offset-2 focus-visible:outline-white'
                : 'relative size-14 shrink-0 overflow-hidden rounded-lg focus-visible:outline-offset-2 focus-visible:outline-primary-color'
            "
            @click="openCover"
          >
            <img
              :key="cover.url"
              :src="cover.url"
              :crossorigin="cover.crossorigin"
              :referrerpolicy="cover.referrerpolicy"
              alt=""
              class="absolute inset-0 size-full object-cover"
              @error="handleImageError(cover.url)"
            />
            <span
              v-if="coverAsBanner"
              class="absolute inset-0 bg-linear-to-t from-black/90 to-black/10"
              aria-hidden="true"
            />
            <span
              class="absolute flex items-center justify-center rounded-full bg-black/60 text-white"
              :class="
                coverAsBanner
                  ? 'right-3 bottom-2 size-6 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                  : 'right-1 bottom-1 size-5 text-xs'
              "
              aria-hidden="true"
            >
              <i class="pi pi-search-plus" />
            </span>
          </button>
          <div
            ref="titleBar"
            class="flex min-w-0 flex-1 items-center gap-2 pr-3"
            :class="
              coverAsBanner
                ? 'pointer-events-none min-h-18 py-2 pl-4'
                : cover
                  ? 'min-h-18 py-2'
                  : 'pt-3 pb-2 pl-4'
            "
          >
            <div
              v-if="displayedProject"
              class="min-w-0 flex-1"
              :class="coverAsBanner && (canEditOsm && !canContribute ? 'pr-17' : 'pr-8')"
            >
              <h1
                class="flex min-w-0 max-w-full items-center gap-1.5 leading-snug"
                :class="coverAsBanner ? 'text-xl' : 'text-base'"
              >
                <img
                  v-if="squareLogoUrl"
                  :src="squareLogoUrl"
                  alt=""
                  class="size-[1lh] shrink-0 self-start rounded-[2px] object-contain"
                  referrerpolicy="no-referrer"
                  loading="eager"
                />
                <button
                  type="button"
                  :aria-label="$t('project.centerOnMap')"
                  class="min-w-0 self-baseline p-0 text-left font-semibold wrap-break-word bg-transparent border-0 cursor-pointer pointer-events-auto underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-color"
                  :class="titleColor"
                  @click="handleRecenter"
                >
                  {{ displayTitle.name }}
                </button>
              </h1>
              <p
                v-if="projectLocation && !titleFromLocation"
                class="mt-0.5 truncate"
                :class="coverAsBanner ? 'text-sm text-white/90' : 'text-xs text-muted-color'"
                :title="projectLocation"
              >
                {{ projectLocation }}
              </p>
            </div>
            <div
              v-else-if="loadStatus === 'loading'"
              class="h-4 w-2/3 self-center rounded bg-(--p-content-hover-background)"
              aria-hidden="true"
            ></div>
            <span v-else class="self-center font-semibold">{{ $t("project.detailsTitle") }}</span>
            <div
              class="ml-auto flex shrink-0 gap-1 self-start"
              :class="coverAsBanner && 'absolute top-2 right-11'"
            >
              <button
                v-if="displayedProject && !canContribute"
                type="button"
                :aria-label="$t('project.images')"
                :title="$t('project.images')"
                :class="headerButtonClass"
                @click="showImages"
              >
                <i class="pi pi-images" aria-hidden="true"></i>
              </button>
              <button
                v-if="canEditOsm"
                type="button"
                :aria-label="$t('project.editOsmData')"
                :title="$t('project.editOsmData')"
                :class="headerButtonClass"
                @click="editOsmWay"
              >
                <i class="pi pi-pencil" aria-hidden="true"></i>
              </button>
              <button
                v-if="!coverAsBanner"
                ref="closeButton"
                type="button"
                :aria-label="$t('common.close')"
                :class="headerButtonClass"
                @click="focusStore.setSelectionTarget(null)"
              >
                <i class="pi pi-times" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </div>
        <div
          v-if="titleTags?.length || timelineStatusLabel"
          class="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 px-4"
        >
          <TagChip
            v-for="tag in titleTags"
            :key="tag"
            :tag="tag"
            tinted
            class="max-w-full wrap-anywhere"
          />
          <span v-if="timelineStatusLabel" class="text-sm font-semibold text-color">
            {{ timelineStatusLabel }}
          </span>
        </div>
      </header>

      <div :key="displayedProject?.id" class="px-4 pt-1 pb-2">
        <div v-if="!displayedProject && loadStatus === 'loading'" role="status">
          <span class="sr-only">{{ $t("common.loading") }}</span>
          <div class="flex flex-col gap-3" aria-hidden="true">
            <div class="h-3 w-3/4 rounded bg-(--p-content-hover-background)"></div>
            <div class="h-3 w-full rounded bg-(--p-content-hover-background)"></div>
            <div class="h-3 w-1/2 rounded bg-(--p-content-hover-background)"></div>
            <div class="h-32 w-full rounded-lg bg-(--p-content-hover-background)"></div>
          </div>
        </div>
        <div
          v-else-if="loadStatus === 'error' || !displayedProject"
          role="status"
          class="flex flex-col items-start gap-2 text-sm"
          :class="{ 'mb-3': displayedProject }"
        >
          <p>{{ $t(loadStatus === "error" ? "project.loadError" : "project.unavailable") }}</p>
          <Button
            v-if="loadStatus === 'error'"
            :label="$t('common.retry')"
            icon="pi pi-refresh"
            size="small"
            severity="secondary"
            @click="handleRetry"
          />
        </div>
        <p v-if="description" class="mb-1 text-sm leading-5 wrap-break-word whitespace-pre-line">
          {{ description }}
        </p>

        <dl
          v-if="details.length"
          class="grid grid-cols-[max-content_1fr] items-baseline gap-x-2 text-sm leading-[1.375rem]"
        >
          <template v-for="entry in details" :key="entry.key">
            <dt class="text-muted-color">{{ entry.label }}</dt>
            <dd class="font-medium text-color wrap-anywhere">
              <a
                v-if="entry.href"
                :href="entry.href"
                :title="entry.href"
                target="_blank"
                rel="noopener noreferrer"
                class="font-normal text-primary-color underline decoration-primary-color/40 underline-offset-2 hover:decoration-current focus-visible:decoration-current"
                @click.stop
                >{{ entry.display }}</a
              >
              <template v-else>{{ entry.display }}</template>
            </dd>
          </template>
        </dl>
        <ProjectSourceRow
          :project="displayedProject"
          :source-href="source?.href"
          :class="{ 'mt-2': description || details.length }"
        />
        <details v-if="canContribute && typeof osmEditTarget === 'string'">
          <summary
            class="w-fit cursor-pointer rounded-sm py-1.5 text-sm text-muted-color underline-offset-2 hover:text-color hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-color"
          >
            {{ $t("project.osmEditUnavailable") }}
          </summary>
          <p class="mb-1 text-sm leading-5 text-muted-color">{{ $t(osmEditTarget) }}</p>
        </details>
        <ProjectOverlayImages
          v-if="displayedProject && canContribute"
          :project="displayedProject"
          :wikidata="wikidataEntity"
          :render="projectRender"
          :cover-url="cover?.url"
          @preview="openGalleryImage"
        />
      </div>
    </div>

    <footer
      v-if="displayedProject && canContribute"
      class="project-actions grid shrink-0 grid-flow-col auto-cols-fr gap-2 px-4 pb-2"
    >
      <AddProjectImageButton :project="displayedProject" class="min-w-0" />
      <ProjectImageSubmitButton
        v-if="!mobile || hasImageChanges"
        :project="displayedProject"
        :disabled="uiStore.editor?.type === 'upload'"
        class="min-w-0"
      />
    </footer>
    <ImageLightbox ref="lightbox" />
  </div>
</template>

<script setup lang="ts">
import AddProjectImageButton from "@/components/project/AddProjectImageButton.vue";
import ProjectImageSubmitButton from "@/components/project/ProjectImageSubmitButton.vue";
import ProjectOverlayImages from "@/components/project/ProjectOverlayImages.vue";
import ProjectSourceRow from "@/components/layout/ProjectSourceRow.vue";
import ImageLightbox from "@/components/common/ImageLightbox.vue";
import TagChip from "@/components/common/TagChip.vue";

import { computed, nextTick, ref, useTemplateRef, watch, watchPostEffect } from "vue";
import { useI18n } from "vue-i18n";

import { useDetailProject } from "@/composables/project/useDetailProject";
import { useProjectRender, type ProjectImage } from "@/composables/project/useProjectImages";
import { useWikidataEntity } from "@/composables/project/useWikidataEntity";
import { useImageErrors } from "@/composables/ui/useImageErrors";

import { useAuthStore } from "@/stores/authStore";
import { useFocusStore } from "@/stores/focusStore";
import { DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT, useUiStore } from "@/stores/uiStore";

import { mobileAwareFlyToBounds } from "@/services/core/mapNavigation";
import { mapLabelLanguageRef, pickBoundaryName } from "@/services/map/mapLabelLanguage";
import { isProjectUnsaved } from "@/services/overlay/unsavedState";
import { getOsmEditTarget } from "@/services/project/osmEditTarget";

import { formatProjectDate, readProjectDates } from "@shared/projectDates";
import { deriveSourceUrl, projectDescription } from "@shared/projectProperties";
import { selectBoundaryLevels } from "@shared/types/boundary";
import { buildShapeBounds } from "@/utils/cornersBounds";
import { getProjectDisplayTitle } from "@/utils/projectDisplayName";
import {
  formatProjectCapacity,
  formatProjectHeight,
  formatProjectLevels,
  formatProjectStreet,
} from "@/utils/projectFacts";
import { imageRequiresCredentials } from "@/utils/imageUrl";
import { formatReferenceUrl, formatWikipediaLink } from "@/utils/urlFormat";

const { mobile } = defineProps<{ mobile?: boolean }>();
const i18n = useI18n();
const detailPanel = useTemplateRef<HTMLElement>("detailPanel");
const scrollArea = useTemplateRef<HTMLElement>("scrollArea");
const closeButton = useTemplateRef<HTMLButtonElement>("closeButton");
const titleBar = useTemplateRef<HTMLElement>("titleBar");
const lightbox = useTemplateRef<InstanceType<typeof ImageLightbox>>("lightbox");

const authStore = useAuthStore();
const focusStore = useFocusStore();
const uiStore = useUiStore();
const canContribute = computed(() => uiStore.activeTab === "contribute");
const { project, gallery, loadStatus, retry } = useDetailProject();
const displayedProject = computed(() => {
  const awaitingGallery = canContribute.value && loadStatus.value === "loading" && !gallery.value;
  return loadStatus.value === "unavailable" || awaitingGallery ? undefined : project.value;
});

// The SEO shell renders a summary for clients that do not run JS. Drop it only once this panel
// can show the same project, so a failed deep-link fetch keeps the server-rendered fallback.
function replaceProjectSummary(): void {
  if (detailPanel.value && displayedProject.value) {
    document.getElementById("project-summary")?.remove();
  }
}

watchPostEffect(replaceProjectSummary);
const osmEditTarget = computed(() => {
  const current = displayedProject.value;
  return current && loadStatus.value === "ready"
    ? getOsmEditTarget(current, authStore.osmSandbox)
    : null;
});
const canEditOsm = computed(() => typeof osmEditTarget.value === "number");
const hasImageChanges = computed(() =>
  displayedProject.value ? isProjectUnsaved(displayedProject.value) : false,
);

const { entity: wikidataEntity } = useWikidataEntity(
  computed(() => project.value?.externalProperties ?? null),
);
const projectRender = useProjectRender(displayedProject, canContribute);
const { imageErrors, handleImageError } = useImageErrors();
const showSelectedRender = computed(() => {
  const selection = focusStore.selection;
  return selection?.kind === "project" && selection.media === "render";
});
const squareLogoUrl = ref<string | null>(null);
watch(
  () => wikidataEntity.value?.logoUrl,
  (url) => {
    squareLogoUrl.value = null;
    if (!url) return;
    const probe = new Image();
    probe.onload = () => {
      if (url !== wikidataEntity.value?.logoUrl) return;
      // allowing only square logos, others don't really fit and are often text-heavy
      if (probe.naturalWidth > 0 && probe.naturalWidth === probe.naturalHeight)
        squareLogoUrl.value = url;
    };
    probe.src = url;
  },
  { immediate: true },
);
const cover = computed<{
  url: string;
  crossorigin?: "use-credentials";
  referrerpolicy?: "no-referrer";
} | null>(() => {
  const current = displayedProject.value;
  if (!current) return null;
  const photo = wikidataEntity.value?.imageUrl;
  const photoCover =
    photo && !imageErrors.value[photo]
      ? { url: photo, referrerpolicy: "no-referrer" as const }
      : null;
  const render = projectRender.value;
  if (!render || imageErrors.value[render.url]) return photoCover;
  if (photoCover && render.status === "approved" && !showSelectedRender.value) return photoCover;

  return {
    url: render.url,
    crossorigin: imageRequiresCredentials(render.url) ? "use-credentials" : undefined,
  };
});
const coverAsBanner = computed(() => !mobile && Boolean(cover.value));
const titleHeight = ref(0);
watch(
  titleBar,
  (title, _, onCleanup) => {
    if (!title) return;
    const measure = () => {
      titleHeight.value = title.offsetHeight;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(title);
    measure();
    onCleanup(() => observer.disconnect());
  },
  { flush: "post" },
);

const headerButtonClass = computed(() => [
  "flex items-center justify-center border-0 text-sm cursor-pointer",
  mobile ? "size-9" : "size-8",
  coverAsBanner.value
    ? "pointer-events-auto rounded-full bg-content-background text-color hover:text-primary-color"
    : "rounded-md bg-transparent text-muted-color hover:text-color hover:bg-(--p-content-hover-background)",
]);

const projectLocation = computed(() => {
  const current = displayedProject.value;
  const path = current?.boundaryPath ?? [];
  const { city, state, country } = selectBoundaryLevels(path);
  const neighborhood = path.find((entry) => entry.adminLevel >= 9);
  const entries = city ? [neighborhood, city] : [state, country];
  const names = entries.map(
    (entry) => entry && pickBoundaryName(entry, mapLabelLanguageRef.value, i18n.locale.value),
  );
  const street = formatProjectStreet(current?.externalProperties);
  return [...new Set([street, ...names])].filter(Boolean).join(", ");
});
const titleFromLocation = computed(
  () => !displayedProject.value?.name?.trim() && Boolean(projectLocation.value),
);
const displayTitle = computed(() =>
  titleFromLocation.value
    ? { name: projectLocation.value, categoryTag: undefined }
    : getProjectDisplayTitle(displayedProject.value, i18n),
);
const titleColor = computed(() => {
  const isPlaceholder = !titleFromLocation.value && !displayedProject.value?.name?.trim();
  return [
    coverAsBanner.value ? "text-white" : "hover:text-primary-color",
    isPlaceholder && "italic",
    isPlaceholder && !coverAsBanner.value && "text-muted-color",
  ];
});
const titleTags = computed(() =>
  displayedProject.value?.tags.filter((tag) => tag !== displayTitle.value.categoryTag),
);

const timelineStatusLabel = computed(readTimelineStatusLabel);

function readTimelineStatusLabel(): string {
  const status = displayedProject.value?.timelineStatus;
  if (!status) return "";
  return i18n.te(`timelineStatus.${status}`) ? i18n.t(`timelineStatus.${status}`) : status;
}

const description = computed(() => projectDescription(displayedProject.value?.externalProperties));

interface DetailEntry {
  key: string;
  label: string;
  display: string;
  href?: string;
}

const website = computed(() =>
  formatReferenceUrl(String(displayedProject.value?.externalProperties?.website ?? "")),
);

const source = computed(() => {
  const value = formatReferenceUrl(deriveSourceUrl(displayedProject.value?.externalProperties));
  const site = website.value;
  return (value?.href ?? value?.display) === (site?.href ?? site?.display) ? null : value;
});

const details = computed<DetailEntry[]>(() => {
  const current = displayedProject.value;
  if (!current) return [];

  const entries: DetailEntry[] = [];
  const properties = current.externalProperties;
  for (const { key, value } of readProjectDates(properties, current.timelineStatus)) {
    entries.push({
      key,
      label: i18n.t(`project.dates.${key}`),
      display: formatProjectDate(value, i18n.locale.value, "short"),
    });
  }
  const height = formatProjectHeight(properties);
  if (height) entries.push({ key: "height", label: i18n.t("project.height"), display: height });
  const levels = formatProjectLevels(properties);
  if (levels) entries.push({ key: "floors", label: i18n.t("project.floors"), display: levels });
  const capacity = formatProjectCapacity(properties, i18n.locale.value);
  if (capacity)
    entries.push({ key: "capacity", label: i18n.t("project.capacity"), display: capacity });

  if (website.value)
    entries.push({ key: "website", label: i18n.t("project.website"), ...website.value });
  if (source.value)
    entries.push({ key: "source", label: i18n.t("project.source"), ...source.value });
  if (!properties) return entries;

  const specs: {
    key: string;
    label: string;
    format?: (value: string) => Pick<DetailEntry, "display" | "href">;
  }[] = [
    { key: "developer", label: i18n.t("project.developer") },
    { key: "architect", label: i18n.t("project.architect") },
    { key: "alt_name", label: i18n.t("project.altName") },
    { key: "from", label: i18n.t("project.from") },
    { key: "to", label: i18n.t("project.to") },
    { key: "wikipedia", label: "Wikipedia", format: formatWikipediaLink },
    {
      key: "wikidata",
      label: "Wikidata",
      format: (value) => ({
        display: value,
        href: `https://www.wikidata.org/wiki/${encodeURIComponent(value)}`,
      }),
    },
  ];

  for (const spec of specs) {
    const value = String(properties[spec.key] ?? "").trim();
    if (!value) continue;
    const formatted = spec.format ? spec.format(value) : { display: value };
    if (!formatted.display) continue;
    entries.push({ key: spec.key, label: spec.label, ...formatted });
  }
  return entries;
});

function resetDetailScroll(): void {
  scrollArea.value?.scrollTo({ top: 0 });
}

watch(
  [
    () => displayedProject.value?.id,
    () => (canContribute.value ? null : focusStore.selectedOverlayId),
    () => (projectRender.value?.status === null ? projectRender.value.id : undefined),
    showSelectedRender,
    canContribute,
  ],
  resetDetailScroll,
  { flush: "post" },
);

function handleRecenter(): void {
  const bounds = buildShapeBounds(displayedProject.value?.geometry);
  if (bounds) mobileAwareFlyToBounds(bounds, { maxZoom: 17 });
}

function openCover(): void {
  if (cover.value) lightbox.value?.open({ ...cover.value, header: displayTitle.value.name });
}

function openGalleryImage(image: ProjectImage): void {
  const photo = image.kind === "photo";
  lightbox.value?.open({
    url: image.url,
    header: image.header,
    crossorigin: !photo && imageRequiresCredentials(image.url) ? "use-credentials" : undefined,
    referrerpolicy: photo ? "no-referrer" : undefined,
  });
}

async function showImages(): Promise<void> {
  if (!uiStore.selectTab("contribute")) return;
  if (mobile) {
    uiStore.mobileDrawerHeightPercent = Math.max(
      uiStore.mobileDrawerHeightPercent,
      DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT,
    );
  }
  await nextTick();
  const action = detailPanel.value?.querySelector<HTMLButtonElement>(
    "#project-add-image:not(:disabled)",
  );
  (action ?? detailPanel.value)?.focus({ preventScroll: true });
}

async function editOsmWay(): Promise<void> {
  const wayId = osmEditTarget.value;
  if (typeof wayId !== "number") return;
  const ownsNavigation = focusStore.beginNavigation();
  if (!(await authStore.initialize()) || !ownsNavigation() || osmEditTarget.value !== wayId) return;
  uiStore.openOsmEditor(wayId);
}

async function handleRetry(): Promise<void> {
  const projectId = focusStore.selectedProjectId;
  const restoreFocus = detailPanel.value?.contains(document.activeElement);
  await retry();
  await nextTick();
  if (
    restoreFocus &&
    focusStore.selectedProjectId === projectId &&
    document.activeElement === document.body
  ) {
    closeButton.value?.focus();
  }
}
</script>

<style scoped>
.detail-scroll-area {
  --title-height: var(--project-title-height, 0px);
  --body-space: 2rem;
  scroll-padding-top: clamp(0px, calc(100% - var(--body-space)), var(--title-height));
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--p-text-muted-color) 35%, transparent) transparent;
}

.detail-title {
  --cover-space: 0px;
  /* Keep part of the body scrollable when the title is taller than the available space. */
  top: calc(min(0px, 100% - var(--title-height) - var(--body-space)) - var(--cover-space));
  padding-top: var(--cover-space);
}

.collapsing-cover {
  --cover-space: 6rem;
}

.compact-cover {
  --cover-space: 2.25rem;
}

.project-actions :deep(.p-button-outlined) {
  background-color: var(--p-content-background);
  border-color: color-mix(in srgb, var(--p-text-muted-color) 42%, var(--p-content-border-color));
}

.project-actions :deep(.p-button-outlined:enabled:hover) {
  background-color: var(--p-content-hover-background);
  border-color: var(--p-text-muted-color);
}
</style>
