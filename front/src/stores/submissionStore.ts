import { defineStore } from "pinia";
import { computed, reactive, readonly, ref } from "vue";

// User-scoped drafts and confirmation state survive component and map remounts.
export const useSubmissionStore = defineStore("submission", () => {
  interface PendingSubmission {
    projectId: string;
    entityName: string | null;
  }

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

  interface StagedRender {
    id: string;
    file: File;
    previewUrl: string;
  }

  const stagedRenders = reactive(new Map<string, StagedRender>());

  function setStagedRender(projectId: string, render: Omit<StagedRender, "id">): void {
    if (isSubmitting.value) return;
    stagedRenders.set(projectId, { ...render, id: crypto.randomUUID() });
  }

  function clearStagedRender(projectId: string): void {
    if (isSubmitting.value) return;
    stagedRenders.delete(projectId);
  }

  // Receipt cleanup runs while editing is still locked.
  function acknowledgeStagedRender(projectId: string): void {
    stagedRenders.delete(projectId);
  }

  function clearAllState(): void {
    clearPendingSubmission();
    stagedRenders.clear();
    // The request that acquired the edit lock releases it in finally, even after sign-out.
  }

  return {
    pendingSubmission,
    showSubmissionDialog,
    isSubmitting,
    beginSubmission,
    clearPendingSubmission,
    setStagedRender,
    stagedRenders: readonly(stagedRenders),
    clearStagedRender,
    acknowledgeStagedRender,
    clearAllState,
  };
});
