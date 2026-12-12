<template>
  <div class="min-h-0 overflow-y-auto px-4 py-3">
    <section v-for="group in visibleGroups" :key="group" class="not-first:mt-4">
      <h3 class="text-sm font-semibold">
        <button
          type="button"
          class="flex items-center gap-2 text-muted-color cursor-pointer"
          :aria-expanded="openGroups[group]"
          @click="openGroups[group] = !openGroups[group]"
        >
          <i
            :class="openGroups[group] ? 'pi pi-chevron-down' : 'pi pi-chevron-right'"
            class="text-xs"
            aria-hidden="true"
          />
          {{ $t(groupLabels[group]) }} ({{ groups[group].length }})
        </button>
      </h3>
      <ul v-if="openGroups[group]" class="m-0 mt-1 list-none p-0">
        <li v-for="image in groups[group]" :key="image.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-lg p-2 text-left cursor-pointer hover:bg-(--p-content-hover-background)"
            :class="{
              'bg-(--p-content-hover-background) ring-1 ring-inset ring-primary-color':
                isSelected(image),
            }"
            :aria-current="isSelected(image) ? 'true' : undefined"
            @click="openImage(image)"
          >
            <img
              :src="image.thumbnail"
              alt=""
              class="size-12 shrink-0 rounded-md object-cover"
              :crossorigin="
                imageRequiresCredentials(image.thumbnail) ? 'use-credentials' : undefined
              "
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">{{
                projectLabel(image.projectId)
              }}</span>
              <span v-if="image.label" class="block truncate text-xs text-muted-color">{{
                image.label
              }}</span>
              <span v-if="showStatus(image)" class="text-xs text-muted-color">{{
                $t(image.statusKey)
              }}</span>
              <span v-if="image.rejectionReason" class="block text-xs text-muted-color">{{
                $t(`moderation.rejectionReason.${image.rejectionReason}`)
              }}</span>
            </span>
            <template v-if="!isViewOnly(image)">
              <i class="pi pi-pencil text-xs text-muted-color" aria-hidden="true" />
              <span class="sr-only">{{ $t("contribute.editImage") }}</span>
            </template>
          </button>
        </li>
      </ul>
    </section>
    <p v-if="!visibleGroups.length" role="status" class="text-sm text-muted-color">
      {{ $t(contributions.loading ? "common.loading" : "contribute.emptyImages") }}
    </p>
    <ImageLightbox ref="lightbox" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  useUserContributions,
  type ContributionImage,
  type ImageGroup,
} from "@/composables/project/useUserContributions";
import { editImage } from "@/services/overlay/navigation";
import { useFocusStore } from "@/stores/focusStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useProjectStore } from "@/stores/projectStore";
import { getProjectDisplayName } from "@/utils/projectDisplayName";
import { imageRequiresCredentials } from "@/utils/imageUrl";
import ImageLightbox from "@/components/common/ImageLightbox.vue";

const groups = useUserContributions();
const order: ImageGroup[] = ["drafts", "pending", "history"];
const groupLabels: Record<ImageGroup, string> = {
  drafts: "contribute.drafts",
  pending: "approvalStatus.pending",
  history: "contribute.history",
};
const visibleGroups = computed(() => order.filter((key) => groups.value[key].length > 0));
const contributions = useContributionStore();
const focus = useFocusStore();
const projects = useProjectStore();
const i18n = useI18n();
const openGroups = ref<Record<ImageGroup, boolean>>({
  drafts: true,
  pending: true,
  history: false,
});
const lightbox = useTemplateRef<InstanceType<typeof ImageLightbox>>("lightbox");
const selectedGroup = computed(() => order.find((group) => groups.value[group].some(isSelected)));

watch(
  [() => focus.selectedOverlayId, selectedGroup],
  ([, group]) => {
    if (group) openGroups.value[group] = true;
  },
  { immediate: true },
);

function isSelected(image: ContributionImage) {
  const selection = focus.selection;
  if (image.kind === "render")
    return (
      image.group !== "history" &&
      selection?.kind === "project" &&
      selection.projectId === image.projectId &&
      selection.media === "render"
    );
  return image.id === focus.selectedOverlayId;
}
function isViewOnly(image: ContributionImage) {
  return (
    image.statusKey === "approvalStatus.rejected" ||
    image.statusKey === "approvalStatus.replaced" ||
    (image.kind === "render" && image.group === "history")
  );
}
function projectLabel(id: string) {
  const project = projects.getProjectById(id) ?? contributions.projects[id];
  return (
    project?.name?.trim() ||
    project?.boundaryPath?.[0]?.name ||
    getProjectDisplayName(project, i18n)
  );
}
function showStatus(image: ContributionImage) {
  return (
    image.statusKey !==
    (image.group === "drafts" ? "approvalStatus.draft" : "approvalStatus.pending")
  );
}
function openImage(image: ContributionImage) {
  if (isViewOnly(image))
    lightbox.value?.open({
      url: image.url,
      header: image.label || projectLabel(image.projectId),
      crossorigin: imageRequiresCredentials(image.url) ? "use-credentials" : undefined,
    });
  else if (image.kind === "render") focus.selectProject(image.projectId, "render");
  else void editImage(image.id);
}
</script>
