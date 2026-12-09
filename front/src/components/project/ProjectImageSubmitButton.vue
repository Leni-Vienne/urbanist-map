<template>
  <Button
    size="small"
    :label="$t('project.submitChangeRequest') + '...'"
    :disabled="
      disabled ||
      !auth.isAuthenticated ||
      submission.isSubmitting ||
      submission.showSubmissionDialog ||
      !isProjectUnsaved(project)
    "
    @click="prepareSubmission(project)"
  />
</template>

<script setup lang="ts">
import { isProjectUnsaved } from "@/services/overlay/unsavedState";
import { prepareSubmission } from "@/services/submission/submissionWorkflow";
import { useAuthStore } from "@/stores/authStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import type { Project } from "@/types";

defineProps<{ project: Project; disabled?: boolean }>();
const auth = useAuthStore();
const submission = useSubmissionStore();
</script>
