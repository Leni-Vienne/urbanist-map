<template>
  <div>
    <div class="flex items-center gap-2">
      <button
        type="button"
        class="relative size-10 shrink-0 overflow-hidden rounded-md bg-(--p-content-hover-background) cursor-pointer hover:outline-2 hover:outline-primary-color"
        :aria-label="`${$t(image.kind === 'map' && image.status !== 'draft' ? 'project.centerOnMap' : 'overlay.viewFullImage')} (${image.header})`"
        :aria-current="image.id === focus.selectedOverlayId ? 'true' : undefined"
        @click="$emit('open')"
      >
        <img
          v-if="!imageErrors[thumbnailUrl]"
          :src="thumbnailUrl"
          :crossorigin="
            image.kind !== 'photo' && imageRequiresCredentials(thumbnailUrl)
              ? 'use-credentials'
              : undefined
          "
          :referrerpolicy="image.kind === 'photo' ? 'no-referrer' : undefined"
          loading="lazy"
          alt=""
          class="size-full"
          :class="image.kind === 'render' ? 'object-contain' : 'object-cover'"
          @error="handleImageError(thumbnailUrl)"
        />
        <i v-else class="pi pi-image text-muted-color" aria-hidden="true" />
      </button>
      <div class="min-w-0 flex-1">
        <h3 v-if="editing" class="text-sm font-semibold">{{ $t("contribute.editImage") }}</h3>
        <p v-else class="truncate text-sm" :title="image.header">{{ image.header }}</p>
        <p v-if="status" class="text-xs text-muted-color">{{ $t(status) }}</p>
      </div>
      <Button
        v-if="editing"
        icon="pi pi-times"
        size="small"
        text
        rounded
        severity="secondary"
        :aria-label="$t('common.close')"
        :disabled="busy"
        @click="$emit('close')"
      />
      <Button
        v-else-if="hasActions"
        :id="`project-image-actions-${image.id}`"
        icon="pi pi-ellipsis-h"
        size="small"
        text
        rounded
        severity="secondary"
        class="shrink-0"
        :aria-label="`${$t('common.actions')} (${image.header})`"
        aria-haspopup="dialog"
        :aria-expanded="actions?.visible ?? false"
        :disabled="busy"
        @click="actions?.toggle($event)"
      />
    </div>
    <OverlayEditor v-if="editing" class="mt-3" :overlay-id="image.id" inline />
    <component
      :is="editing ? 'div' : Popover"
      v-if="hasActions"
      :ref="editing ? undefined : 'actions'"
      :pt="
        editing
          ? undefined
          : { root: { 'aria-label': $t('common.actions') }, content: { class: 'p-1!' } }
      "
    >
      <div class="flex gap-1" :class="editing ? 'mt-2 flex-wrap items-center' : 'flex-col'">
        <Button
          v-if="canEdit"
          icon="pi pi-pencil"
          size="small"
          severity="secondary"
          text
          class="justify-start!"
          :label="$t('contribute.editImage')"
          :disabled="busy"
          autofocus
          @click="runAction(() => emit('edit'))"
        />
        <Button
          v-if="canReplace"
          size="small"
          severity="secondary"
          text
          :class="editing ? 'px-1.5! text-xs!' : 'justify-start!'"
          :label="$t('overlay.replaceImage')"
          :disabled="busy"
          :autofocus="!editing && !canEdit"
          @click="runAction(() => emit('replace'))"
        />
        <Button
          v-if="canRemove"
          icon="pi pi-trash"
          size="small"
          severity="danger"
          text
          :class="{ 'justify-start!': !editing }"
          :label="$t('contribute.deleteOverlay')"
          :disabled="busy"
          :autofocus="!editing && !canEdit && !canReplace"
          @click="runAction(() => emit('remove'))"
        />
        <WithdrawOverlayChangesButton
          v-if="requests?.length"
          :requests="requests"
          :disabled="busy"
          :inline="!editing"
          @withdrawn="closeActions"
        />
      </div>
    </component>
  </div>
</template>

<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import Popover, { type PopoverMethods } from "primevue/popover";
import type { ProjectImage } from "@/composables/project/useProjectImages";
import { useImageErrors } from "@/composables/ui/useImageErrors";
import OverlayEditor from "@/components/map/OverlayEditor.vue";
import { useFocusStore } from "@/stores/focusStore";
import { useContributionStore } from "@/stores/contributionStore";
import { imageRequiresCredentials } from "@/utils/imageUrl";
import WithdrawOverlayChangesButton from "./WithdrawOverlayChangesButton.vue";

const { image, editing } = defineProps<{
  image: ProjectImage;
  editing: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{
  open: [];
  edit: [];
  close: [];
  replace: [];
  remove: [];
}>();

const focus = useFocusStore();
const overlays = useContributionStore();
const { imageErrors, handleImageError } = useImageErrors();
const thumbnailUrl = computed(() => image.thumbnailUrl ?? image.url);
const actions = useTemplateRef<PopoverMethods & { visible: boolean }>("actions");
const requests = computed(() =>
  image.kind === "map" && image.status === "approved"
    ? overlays.getOwnRequestsForImage(image.id)
    : undefined,
);
const canEdit = computed(
  () => !editing && image.kind === "map" && (image.status !== "pending" || image.deletable),
);
const canReplace = computed(
  () =>
    (image.kind === "render" && image.status !== "pending") ||
    (image.kind === "map" && image.status === "approved" && !requests.value?.length),
);
const canRemove = computed(
  () =>
    (image.kind === "render" && image.status !== "approved") ||
    (image.kind === "map" && image.deletable),
);
const hasActions = computed(
  () => canEdit.value || canReplace.value || canRemove.value || Boolean(requests.value?.length),
);
const status = computed(() => {
  if (image.kind !== "photo" && image.status === "pending") return "approvalStatus.pending";
  if (requests.value?.length)
    return requests.value.some((request) => request.status === "conflicted")
      ? "approvalStatus.conflicted"
      : "contribute.pendingEdit";
  return (image.kind === "render" && image.status === "draft") ||
    (image.kind === "map" && image.draft)
    ? "approvalStatus.draft"
    : undefined;
});

function closeActions(): void {
  if (editing) return;
  actions.value?.hide();
  document.getElementById(`project-image-actions-${image.id}`)?.focus({ preventScroll: true });
}

function runAction(action: () => void): void {
  closeActions();
  action();
}
</script>
