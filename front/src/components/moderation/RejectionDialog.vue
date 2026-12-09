<template>
  <Dialog
    v-model:visible="isVisible"
    modal
    :header="$t(isImage ? 'moderation.confirmImageRejection' : 'moderation.confirmEditRejection')"
    :style="{ width: '450px' }"
    :closable="!isLoading"
    :close-on-escape="!isLoading"
  >
    <!-- Rejection reason dropdown -->
    <div v-if="isImage" class="flex flex-col gap-2 mb-4">
      <label for="rejection-reason-select" class="text-sm font-medium text-color">
        {{ $t("moderation.rejectionReason.label") }}
      </label>
      <Select
        inputId="rejection-reason-select"
        v-model="rejectionReason"
        :options="rejectionReasons"
        option-label="label"
        option-value="value"
        :placeholder="$t('moderation.rejectionReason.placeholder')"
        class="w-full"
      />
    </div>

    <!-- Report user checkbox (only show if userId is provided) -->
    <div
      v-if="userId"
      class="flex flex-col gap-3 p-4 bg-(--p-content-hover-background) rounded-md border border-surface"
    >
      <div class="flex items-center gap-2">
        <Checkbox v-model="reportUser" input-id="report-user" :binary="true" />
        <label for="report-user" class="cursor-pointer font-medium text-color">
          {{ $t("moderation.reportUser.report") }}
        </label>
      </div>

      <!-- Report reason field (only visible when checkbox is checked) -->
      <div v-if="reportUser" class="flex flex-col gap-2">
        <p class="text-sm text-muted-color">{{ $t("moderation.reportUser.reportDescription") }}</p>
        <label for="report-reason" class="text-sm font-medium text-color">
          {{ $t("moderation.reportUser.reason") }}
        </label>
        <Textarea
          id="report-reason"
          v-model="reportReason"
          rows="3"
          auto-resize
          class="w-full"
          dir="auto"
        />
      </div>
    </div>

    <template #footer>
      <div class="flex justify-end gap-3">
        <Button
          :label="$t('common.cancel')"
          severity="secondary"
          :disabled="isLoading"
          @click="isVisible = false"
        />
        <Button
          :label="$t('moderation.reject')"
          severity="danger"
          icon="pi pi-times"
          :loading="isLoading"
          @click="handleConfirm"
        />
      </div>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, watch, computed } from "vue";
import { useI18n } from "vue-i18n";

interface Props {
  isImage: boolean;
  userId?: string | null;
  isLoading?: boolean;
}

withDefaults(defineProps<Props>(), {
  userId: null,
  isLoading: false,
});

const { t } = useI18n();

const emit = defineEmits<{
  confirm: [
    options: {
      rejectionReason: string;
      reportUser: boolean;
      reportReason: string;
    },
  ];
}>();

const rejectionReasons = computed(() => [
  {
    label: t("moderation.rejectionReason.low_quality"),
    value: "low_quality",
  },
  {
    label: t("moderation.rejectionReason.incorrect_location"),
    value: "incorrect_location",
  },
  { label: t("moderation.rejectionReason.duplicate"), value: "duplicate" },
  {
    label: t("moderation.rejectionReason.insufficient_info"),
    value: "insufficient_info",
  },
  {
    label: t("moderation.rejectionReason.not_construction"),
    value: "not_construction",
  },
  { label: t("moderation.rejectionReason.spam"), value: "spam" },
]);

const isVisible = defineModel<boolean>("visible", { default: false });
const rejectionReason = ref("");
const reportUser = ref(false);
const reportReason = ref("");

watch(isVisible, (visible) => {
  if (visible) {
    rejectionReason.value = "";
    reportUser.value = false;
    reportReason.value = "";
  }
});

function handleConfirm() {
  emit("confirm", {
    rejectionReason: rejectionReason.value,
    reportUser: reportUser.value,
    reportReason: reportReason.value,
  });
}
</script>
