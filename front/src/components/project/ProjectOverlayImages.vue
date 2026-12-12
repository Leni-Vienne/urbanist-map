<template>
  <section v-if="gallery.length" class="mt-3 border-t border-project-card-border">
    <ul class="-mx-1.5 list-none divide-y divide-project-card-border p-0">
      <li v-for="image in gallery" :key="image.id">
        <ProjectOverlayImageRow
          :image="image"
          :editing="image.id === ui.inlineOverlayId"
          :busy="busy"
          class="min-w-0 rounded-lg px-1.5 py-2"
          :class="{ 'bg-primary-color/10': image.id === focus.selectedOverlayId }"
          @open="openImage(image)"
          @edit="editFromGallery(image.id)"
          @close="closeEditor(image.id)"
          @replace="image.kind === 'map' ? editImage(image.id, 'replace') : replaceRender()"
          @remove="removeImage(image)"
        />
      </li>
    </ul>
    <Button
      v-if="originalImageId"
      class="mt-2"
      size="small"
      severity="secondary"
      :label="$t('overlay.viewOriginalOverlay')"
      @click="showOverlayOnMap(originalImageId)"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, toRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import ProjectOverlayImageRow from "./ProjectOverlayImageRow.vue";
import {
  useProjectImages,
  type ProjectImage,
  type ProjectRenderImage,
} from "@/composables/project/useProjectImages";
import type { WikidataEntity } from "@/composables/project/useWikidataEntity";
import { closeImageEditor, editImage, showOverlayOnMap } from "@/services/overlay/navigation";
import { confirmAndDeleteOverlay } from "@/services/entity/entityRemoval";
import { useFocusStore } from "@/stores/focusStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useUiStore } from "@/stores/uiStore";
import type { Project } from "@/types";

const props = defineProps<{
  project: Project;
  wikidata: WikidataEntity | null;
  render: ProjectRenderImage | null;
  coverUrl?: string;
}>();
const emit = defineEmits<{ preview: [image: ProjectImage] }>();
const { t } = useI18n();
const focus = useFocusStore();
const overlays = useOverlayStore();
const submission = useSubmissionStore();
const ui = useUiStore();
const images = useProjectImages(
  toRef(props, "project"),
  toRef(props, "wikidata"),
  toRef(props, "render"),
);
const gallery = computed(() =>
  images.value.filter((image) => image.kind !== "photo" || image.url !== props.coverUrl),
);
const deleting = ref(false);
const busy = computed(
  () =>
    deleting.value ||
    ui.editor?.type === "upload" ||
    submission.showSubmissionDialog ||
    submission.isSubmitting,
);
const originalImageId = computed(() => {
  const id = focus.selectedOverlayId;
  const image = id && overlays.getMapImage(id);
  return image && image.status === "pending" ? image.replacesOverlayId : null;
});

watch(
  () => gallery.value.find((image) => image.id === ui.inlineOverlayId)?.id,
  async (id) => {
    if (!id) return;
    await nextTick();
    if (ui.inlineOverlayId === id) {
      document.getElementById(`overlay-caption-${id}`)?.scrollIntoView({ block: "nearest" });
    }
  },
  { immediate: true },
);

async function editFromGallery(id: string): Promise<void> {
  await editImage(id);
  await nextTick();
  if (ui.editingOverlayId === id)
    document.getElementById(`overlay-caption-${id}`)?.focus({ preventScroll: true });
}

async function closeEditor(id: string): Promise<void> {
  closeImageEditor(id);
  await nextTick();
  if (!ui.editingOverlayId) document.getElementById(`project-image-actions-${id}`)?.focus();
}

function openImage(image: ProjectImage): void {
  if (image.kind === "map" && image.status !== "draft") {
    void showOverlayOnMap(image.id);
    return;
  }
  emit("preview", image);
}

function replaceRender(): void {
  ui.openImageUpload({ type: "upload", projectId: props.project.id, step: "render" });
}

async function removeImage(image: ProjectImage): Promise<void> {
  if (busy.value) return;
  if (image.kind === "render" && image.status === "draft") {
    if (confirm(t("common.confirmDelete", { name: image.header }))) {
      overlays.clearStagedRender(props.project.id);
    }
  } else if (
    (image.kind === "render" && image.status === "pending") ||
    (image.kind === "map" && image.deletable)
  ) {
    deleting.value = true;
    try {
      await confirmAndDeleteOverlay(image.id, image.header);
    } finally {
      deleting.value = false;
    }
  }
}
</script>
