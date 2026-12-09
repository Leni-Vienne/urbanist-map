<template>
  <Button
    v-if="!inline || requests.length === 1"
    icon="pi pi-trash"
    size="small"
    severity="secondary"
    text
    :class="{ 'justify-start!': inline }"
    :label="$t('contribute.withdrawChanges')"
    :aria-haspopup="requests.length > 1 ? 'dialog' : undefined"
    :disabled="disabled || withdrawing"
    @click="open"
  />
  <component
    :is="inline ? 'div' : Popover"
    v-if="!inline || requests.length > 1"
    :ref="inline ? undefined : 'popover'"
    :pt="inline ? undefined : { root: { 'aria-label': $t('contribute.withdrawChanges') } }"
  >
    <p v-if="inline" class="px-2 pt-1 text-xs text-muted-color">
      {{ $t("contribute.withdrawChanges") }}
    </p>
    <ul class="m-0 flex list-none flex-col gap-1" :class="inline ? 'px-2 pb-1' : 'p-0'">
      <li
        v-for="request in requests"
        :key="request.id"
        class="flex items-center justify-between gap-4"
      >
        <div>
          <p class="text-sm">{{ fieldLabel(request) }}</p>
          <p v-if="request.status === 'conflicted'" class="text-xs text-muted-color">
            {{ $t("approvalStatus.conflicted") }}
          </p>
        </div>
        <Button
          size="small"
          severity="secondary"
          :label="$t('contribute.withdraw')"
          :disabled="disabled || withdrawing"
          @click="withdraw(request)"
        />
      </li>
    </ul>
  </component>
</template>

<script setup lang="ts">
import { ref, useTemplateRef } from "vue";
import { useI18n } from "vue-i18n";
import Popover, { type PopoverMethods } from "primevue/popover";
import { deleteChangeRequest } from "@/services/changes/changeRequests";
import { toastError } from "@/services/core/toast";
import type { PendingChangeRequest } from "@/types";

const props = defineProps<{
  requests: PendingChangeRequest[];
  disabled?: boolean;
  inline?: boolean;
}>();
const emit = defineEmits<{ withdrawn: [] }>();
const { t } = useI18n();
const popover = useTemplateRef<PopoverMethods>("popover");
const withdrawing = ref(false);

function fieldLabel(request: PendingChangeRequest): string {
  return t(request.fieldName === "caption" ? "contribute.caption" : "submission.overlayPosition");
}

function open(event: MouseEvent): void {
  const [onlyRequest] = props.requests;
  if (props.requests.length === 1 && onlyRequest) void withdraw(onlyRequest);
  else popover.value?.toggle(event);
}

async function withdraw(request: PendingChangeRequest): Promise<void> {
  if (
    withdrawing.value ||
    !confirm(t("contribute.confirmDeleteChangeRequest", { field: fieldLabel(request) }))
  )
    return;
  withdrawing.value = true;
  try {
    if (!(await deleteChangeRequest(request.id))) {
      toastError(t("contribute.changeRequestDeleteError"));
    } else {
      if (props.requests.length <= 1) popover.value?.hide();
      emit("withdrawn");
    }
  } finally {
    withdrawing.value = false;
  }
}
</script>
