<template>
  <section v-if="mapImage">
    <label class="block text-sm font-medium">
      <span class="mb-1 block">{{ $t("contribute.caption") }}</span>
      <InputText
        :id="`overlay-caption-${mapImage.id}`"
        size="small"
        class="w-full"
        :model-value="overlays.caption(mapImage) ?? ''"
        maxlength="500"
        :disabled="busy"
        @update:model-value="overlays.setCaption(mapImage.id, $event || null)"
      />
    </label>
    <p v-if="proposal?.caption !== undefined" class="mt-1 wrap-anywhere text-xs text-muted-color">
      {{ $t("contribute.publishedCaption") }} ·
      {{ mapImage.caption || $t("admin.userContributions.noCaption") }}
    </p>
    <div
      v-if="proposal?.corners && !overlays.history(overlayId)"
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
          @click="overlays.comparePosition(mapImage.id, side === 'published')"
        >
          {{ $t(side === "published" ? "contribute.published" : "contribute.proposed") }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useOverlayStore } from "@/stores/overlayStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useContributionStore } from "@/stores/contributionStore";

const { overlayId } = defineProps<{ overlayId: string }>();
const overlays = useOverlayStore();
const submission = useSubmissionStore();
const proposals = useContributionStore();
const sides = ["published", "proposed"] as const;
const mapImage = computed(() => overlays.getMapImage(overlayId));
const proposal = computed(() => proposals.getOwnProposal(overlayId));
const busy = computed(() => submission.isSubmitting || submission.showSubmissionDialog);
</script>
