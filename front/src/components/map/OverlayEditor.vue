<template>
  <section :class="{ 'min-h-0 overflow-y-auto px-4 py-3': !inline }">
    <header v-if="!inline" class="flex items-center justify-between gap-2">
      <h2 class="text-base font-semibold">{{ $t("contribute.editImage") }}</h2>
      <Button
        icon="pi pi-times"
        size="small"
        text
        rounded
        severity="secondary"
        :aria-label="$t('common.close')"
        @click="closeImageEditor(overlayId)"
      />
    </header>
    <div v-if="!inline" class="mt-2 flex items-center gap-3">
      <img
        v-if="preview"
        :src="preview"
        alt=""
        class="size-16 rounded-lg object-cover"
        :crossorigin="imageRequiresCredentials(preview) ? 'use-credentials' : undefined"
      />
      <div class="min-w-0">
        <p class="truncate text-sm font-medium">{{ getProjectDisplayName(project, i18n) }}</p>
        <p class="text-sm text-muted-color">
          {{ $t(mapImage ? imageStatusKey(mapImage) : "approvalStatus.draft") }}
        </p>
      </div>
    </div>
    <label v-if="mapImage" class="block text-sm font-medium" :class="{ 'mt-3': !inline }">
      <span class="mb-1 block">{{ $t("contribute.caption") }}</span>
      <InputText
        :id="inline ? `overlay-caption-${mapImage.id}` : undefined"
        :size="inline ? 'small' : undefined"
        class="w-full"
        :model-value="overlays.caption(mapImage) ?? ''"
        maxlength="500"
        :disabled="busy"
        @update:model-value="overlays.setCaption(mapImage.id, $event || null)"
      />
    </label>
    <p
      v-if="mapImage && proposal?.caption !== undefined"
      class="mt-1 wrap-anywhere text-xs text-muted-color"
    >
      {{ $t("contribute.publishedCaption") }} ·
      {{ mapImage.caption || $t("admin.userContributions.noCaption") }}
    </p>
    <div
      v-if="mapImage && proposal?.corners && !overlays.history(overlayId)"
      class="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
    >
      <span class="text-sm font-medium">{{ $t("submission.overlayPosition") }}</span>
      <div
        role="group"
        :aria-label="$t('submission.overlayPosition')"
        class="inline-flex rounded-lg bg-(--p-content-hover-background) p-0.5"
      >
        <button
          v-for="side in sides"
          :key="side"
          type="button"
          class="cursor-pointer rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-color hover:text-color aria-pressed:bg-content-background aria-pressed:text-color aria-pressed:shadow-sm disabled:cursor-default disabled:opacity-50"
          :aria-pressed="overlays.showsApproved(overlayId) === (side === 'published')"
          :disabled="busy"
          @click="comparePosition(mapImage.id, side === 'published')"
        >
          {{ $t(side === "published" ? "contribute.published" : "contribute.proposed") }}
        </button>
      </div>
    </div>
    <footer v-if="!inline" class="mt-3 flex flex-wrap items-center gap-2">
      <Button
        size="small"
        icon="pi pi-send"
        :label="$t('project.submitChangeRequest') + '...'"
        :disabled="busy || !hasDraft"
        @click="prepareSubmission(project, mapImage && overlays.caption(mapImage))"
      />
      <Button
        v-if="mapImage?.status === 'draft' || mapImage?.status === 'pending'"
        size="small"
        text
        severity="secondary"
        :label="$t('contribute.deleteOverlay')"
        :disabled="busy"
        @click="remove"
      />
    </footer>
  </section>
</template>
<script setup lang="ts">
import { computed, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useOverlayStore } from "@/stores/overlayStore";
import { useProjectStore } from "@/stores/projectStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { isProjectUnsaved, imageStatusKey } from "@/services/overlay/unsavedState";
import { closeImageEditor } from "@/services/overlay/navigation";
import { openOverlayDetail } from "@/services/overlay/selection";
import { useContributionStore } from "@/stores/contributionStore";
import { prepareSubmission } from "@/services/submission/submissionWorkflow";
import { confirmAndDeleteOverlay } from "@/services/entity/entityRemoval";
import { imageRequiresCredentials } from "@/utils/imageUrl";
import { getProjectDisplayName } from "@/utils/projectDisplayName";

const i18n = useI18n();
const overlays = useOverlayStore();
const projects = useProjectStore();
const submission = useSubmissionStore();
const sides = ["published", "proposed"] as const;
const { overlayId, inline } = defineProps<{
  overlayId: string;
  inline?: boolean;
}>();
const mapImage = computed(() => overlays.getMapImage(overlayId));
const project = computed(() => projects.getProjectById(mapImage.value?.projectId ?? ""));
const proposals = useContributionStore();
const proposal = computed(() => proposals.getOwnProposal(overlayId));
const preview = computed(() => mapImage.value && overlays.imageUrl(mapImage.value));
const busy = computed(() => submission.isSubmitting || submission.showSubmissionDialog);
const hasDraft = computed(() => Boolean(project.value && isProjectUnsaved(project.value)));

watch(
  () => Boolean(mapImage.value),
  (available) => {
    if (!available) closeImageEditor(overlayId);
  },
  { immediate: true },
);
function comparePosition(id: string, published: boolean): void {
  openOverlayDetail(id);
  overlays.comparePosition(id, published);
}

async function remove(): Promise<void> {
  const current = overlayId;
  if (mapImage.value && (await confirmAndDeleteOverlay(current, overlays.caption(mapImage.value))))
    closeImageEditor(current);
}
</script>
