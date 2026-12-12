import { defineStore } from "pinia";
import { useAuthStore } from "./authStore";
import { computed, ref, watch } from "vue";

export const useSubmissionStore = defineStore("submission", () => {
  interface PendingSubmission {
    projectId: string;
    entityName: string | null;
  }

  const auth = useAuthStore();
  const pendingSubmission = ref<PendingSubmission | null>(null);
  const showSubmissionDialog = computed(() => pendingSubmission.value !== null);
  // Execution and the review target are independent: sign-out can close review while a request
  // still owns the lock. Only the execution that acquired it may release it.
  const activeExecution = ref<symbol | null>(null);
  const isSubmitting = computed(() => activeExecution.value !== null);

  function beginSubmission() {
    if (isSubmitting.value) return null;
    const execution = Symbol("submission");
    activeExecution.value = execution;
    return {
      finish(): void {
        if (activeExecution.value !== execution) return;
        activeExecution.value = null;
      },
    };
  }

  function clearPendingSubmission(): void {
    pendingSubmission.value = null;
  }

  watch(() => auth.user?.id, clearPendingSubmission, { flush: "sync" });

  return {
    pendingSubmission,
    showSubmissionDialog,
    isSubmitting,
    beginSubmission,
    clearPendingSubmission,
    clearAllState: clearPendingSubmission,
  };
});
