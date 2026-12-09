<template>
  <Dialog
    :visible="true"
    @update:visible="closeWhenHidden"
    modal
    :draggable="false"
    :closable="!isSubmitting"
    :close-on-escape="!isSubmitting"
    :header="$t('submission.confirmTitle')"
    class="w-full max-w-lg mx-3"
  >
    <div v-if="summary" class="flex flex-col gap-3">
      <div>
        <p v-if="summary.entityName" class="font-semibold wrap-break-word">
          {{ summary.entityName }}
        </p>
        <p class="text-sm text-muted-color">
          {{
            $t(
              summary.requiresModeration
                ? "submission.requiresModeration"
                : "submission.immediateUpdate",
            )
          }}
        </p>
      </div>

      <ul class="divide-y divide-surface border border-surface rounded-border px-3">
        <li
          v-for="change in summary.changes"
          :key="change.field + (change.overlayId ?? '')"
          class="flex items-center gap-2 py-2"
        >
          <img
            v-if="change.thumbnailUrl"
            :src="change.thumbnailUrl"
            alt=""
            class="size-10 shrink-0 rounded object-cover"
            @error="handleImageError"
          />
          <div class="flex-1 min-w-0 text-sm wrap-break-word">
            <p class="font-medium">{{ change.displayLabel }}</p>
            <p v-if="change.field === 'caption'" class="text-muted-color" dir="auto">
              <del>{{ change.oldValue || $t("common.noValue") }}</del>
              <i class="pi pi-arrow-right mx-1 text-xs" aria-hidden="true"></i>
              {{ change.newValue || $t("common.noValue") }}
            </p>
            <p v-else-if="change.newValue" class="text-muted-color" dir="auto">
              {{ change.newValue }}
            </p>
          </div>
          <Button
            icon="pi pi-trash"
            severity="secondary"
            text
            rounded
            :aria-label="$t('submission.removeChange')"
            :disabled="isSubmitting"
            @click="handleRemoveChange(change.field, change.overlayId)"
          />
        </li>
      </ul>
    </div>

    <template #footer>
      <Button
        :label="$t('common.cancel')"
        severity="secondary"
        :disabled="isSubmitting"
        @click="cancelSubmission"
      />
      <Button
        :label="$t('project.submitChangeRequest')"
        :loading="isSubmitting"
        :disabled="!summary?.changes.length"
        @click="confirmSubmission()"
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import {
  useSubmissionSummary,
  confirmSubmission,
  cancelSubmission,
  handleRemoveChange,
} from "@/services/submission/submissionWorkflow";
import { useSubmissionStore } from "@/stores/submissionStore";
import { storeToRefs } from "pinia";
import { handleImageError } from "@/utils/imageErrorHandler";

const { isSubmitting } = storeToRefs(useSubmissionStore());
const summary = useSubmissionSummary();

function closeWhenHidden(visible: boolean): void {
  if (!visible) cancelSubmission();
}
</script>
