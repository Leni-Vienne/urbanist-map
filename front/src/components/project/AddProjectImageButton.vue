<template>
  <Button
    id="project-add-image"
    size="small"
    severity="secondary"
    outlined
    :label="$t('project.addImages')"
    :disabled="
      ui.editor?.type === 'upload' || submission.isSubmitting || submission.showSubmissionDialog
    "
    @click.stop="addImage"
  >
    <template #icon>
      <ImagePlus :size="16" aria-hidden="true" />
    </template>
  </Button>
</template>

<script setup lang="ts">
import ImagePlus from "@lucide/vue/dist/esm/icons/image-plus.mjs";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import type { Project } from "@/types";

const props = defineProps<{ project: Project }>();
const auth = useAuthStore();
const ui = useUiStore();
const submission = useSubmissionStore();

function addImage(): void {
  if (!auth.isAuthenticated) {
    ui.authModalVisible = true;
    return;
  }
  ui.openImageUpload({ type: "upload", projectId: props.project.id, step: "choose" });
}
</script>
