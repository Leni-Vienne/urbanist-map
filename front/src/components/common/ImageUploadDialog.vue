<template>
  <Dialog
    :visible="true"
    :header="dialogHeader"
    :modal="true"
    :closable="true"
    :closeOnEscape="true"
    :dismissableMask="true"
    :draggable="false"
    :style="{ width: '600px' }"
    @update:visible="handleVisibilityChange"
  >
    <!-- Step 1: choose which kind of image to add -->
    <div v-if="step === 'choose'" class="flex flex-col gap-3 py-2">
      <button
        type="button"
        class="flex items-start gap-3 text-left p-3 rounded-lg border border-surface bg-content-background cursor-pointer transition-all duration-150 hover:border-primary-color hover:bg-(--p-content-hover-background)"
        @click="step = 'overlay'"
      >
        <i class="pi pi-map text-xl text-primary-color mt-0.5 shrink-0"></i>
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-semibold text-color">
            {{ $t("imageUpload.overlayOption.title") }}
          </span>
          <span class="text-xs text-muted-color leading-relaxed">
            {{ $t("imageUpload.overlayOption.description") }}
          </span>
        </span>
      </button>

      <button
        type="button"
        class="flex items-start gap-3 text-left p-3 rounded-lg border border-surface bg-content-background cursor-pointer transition-all duration-150 enabled:hover:border-primary-color enabled:hover:bg-(--p-content-hover-background) disabled:cursor-default disabled:opacity-60"
        :disabled="Boolean(pendingRender)"
        @click="step = 'render'"
      >
        <i class="pi pi-image text-xl text-primary-color mt-0.5 shrink-0"></i>
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-semibold text-color">
            {{ renderAction }}
          </span>
          <span class="text-xs text-muted-color leading-relaxed">
            {{
              $t(
                pendingRender
                  ? "submission.renderPendingReview"
                  : "imageUpload.renderOption.description",
              )
            }}
          </span>
        </span>
      </button>
    </div>

    <!-- Step 2: upload (shared UI between overlay and render) -->
    <div v-else class="flex flex-col gap-4 py-2">
      <div v-if="step === 'overlay'" class="flex flex-col gap-1">
        <p class="text-sm text-(--p-text-color-secondary) leading-relaxed m-0">
          {{ $t("imageUpload.uploadDescription") }}
        </p>
        <i18n-t
          keypath="imageUpload.pdfExtractionDescription"
          tag="p"
          scope="global"
          class="text-sm text-(--p-text-color-secondary) leading-relaxed m-0"
        >
          <template #toolLink>
            <a
              href="https://www.rptools.net/toolbox/token-tool/"
              target="_blank"
              rel="noopener noreferrer"
              class="text-primary-color no-underline font-medium transition-colors duration-200 hover:text-primary-hover-color hover:underline"
            >
              {{ $t("imageUpload.tokenToolLink") }}
            </a>
          </template>
        </i18n-t>
      </div>

      <!-- File Upload Drop Zone - compact with integrated preview -->
      <div
        class="rounded-lg p-4 transition-all duration-200 min-h-30 flex items-center justify-center border-2 border-dashed"
        :class="
          selectedFile
            ? 'border-green-300 bg-green-50 dark:border-green-700 dark:bg-green-950 cursor-default'
            : 'border-surface bg-(--p-content-hover-background) cursor-pointer hover:border-primary-color hover:bg-primary-color/5'
        "
        @drop.prevent="handleDrop"
        @dragover.prevent="handleDragOver"
      >
        <input
          ref="fileInputRef"
          type="file"
          accept="image/png,image/jpeg,image/jpg,image/webp"
          style="display: none"
          @change="handleFileInputChange"
        />

        <!-- Show preview and filename when file selected -->
        <div v-if="selectedFile" class="flex items-center gap-4 w-full cursor-pointer group">
          <img
            v-if="imagePreviewUrl"
            :src="imagePreviewUrl"
            alt=""
            class="w-20 h-20 object-cover rounded-md border-2 border-green-200 dark:border-green-700 shrink-0 group-hover:opacity-90 transition-opacity"
          />
          <div class="flex-1 flex flex-col gap-2 items-start">
            <p
              class="text-sm font-medium text-green-900 dark:text-green-300 font-mono break-all m-0"
            >
              {{ selectedFile.name }}
            </p>
            <Button
              :label="$t('imageUpload.changeImage')"
              icon="pi pi-refresh"
              @click="triggerFileInput"
              severity="secondary"
              outlined
              size="small"
            />
          </div>
        </div>

        <!-- Show drop zone when no file selected -->
        <button
          v-else
          type="button"
          class="flex w-full cursor-pointer flex-col items-center gap-2 border-0 bg-transparent p-0 text-center"
          @click="triggerFileInput"
        >
          <i class="pi pi-cloud-upload text-[2rem] text-primary-color" aria-hidden="true"></i>
          <span class="text-sm font-medium text-color">
            {{ $t("imageUpload.dragDrop") }}
          </span>
          <span class="text-[0.7rem] text-muted-color">
            {{ $t("imageUpload.supportedFormats", { maxSize: MAX_UPLOAD_FILE_SIZE_MB }) }}
          </span>
        </button>
      </div>

      <!-- Note when a render will replace the existing one -->
      <p
        v-if="step === 'render' && hasExistingRender"
        class="flex items-start gap-2 text-(--p-text-color-secondary) text-xs m-0"
      >
        <i class="pi pi-info-circle mt-0.5 shrink-0"></i>
        {{ $t("imageUpload.renderReplaceNote") }}
      </p>

      <!-- Inline error message for file validation -->
      <p
        v-if="fileSizeError"
        class="flex items-center gap-2 text-red-600 dark:text-red-400 text-sm font-medium m-0"
      >
        <i class="pi pi-exclamation-triangle"></i>
        {{ fileSizeError }}
      </p>
    </div>

    <template #footer>
      <Button
        v-if="step !== 'choose' && dialogTarget.step === 'choose'"
        :label="$t('common.back')"
        icon="pi pi-arrow-left"
        @click="goBack"
        severity="secondary"
        text
      />
      <Button
        v-if="step !== 'choose' && selectedFile"
        :label="$t(step === 'overlay' ? 'imageUpload.positionOnMap' : 'imageUpload.addToDraft')"
        icon="pi pi-check"
        @click="handleConfirm"
        :disabled="
          selection.type !== 'ready' ||
          submissionStore.isSubmitting ||
          (step === 'render' && Boolean(pendingRender))
        "
        severity="primary"
      />
      <Button
        v-else
        :label="$t('common.cancel')"
        icon="pi pi-times"
        @click="handleClose"
        severity="secondary"
        outlined
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { useOverlayStore } from "@/stores/overlayStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { toastError, toastSuccess } from "@/services/core/toast";

import { ref, shallowRef, computed, onScopeDispose } from "vue";
import { useI18n } from "vue-i18n";
import { useFocusStore } from "@/stores/focusStore";
import { useImageStore } from "@/stores/imageStore";
import { useUiStore, type ImageUploadTarget } from "@/stores/uiStore";
import { useProjectStore } from "@/stores/projectStore";
import { useContributionStore } from "@/stores/contributionStore";

import { createLocalOverlay } from "@/services/overlay/editing";
import { MAX_UPLOAD_FILE_SIZE_BYTES, MAX_UPLOAD_FILE_SIZE_MB } from "@shared/uploadLimits";

type ImageSelection =
  | { type: "empty" }
  | { type: "reading"; file: File }
  | { type: "ready"; file: File; previewUrl: string }
  | { type: "error"; message: string };

const { t } = useI18n();
const focus = useFocusStore();
const uiStore = useUiStore();
const submissionStore = useSubmissionStore();
const drafts = useOverlayStore();
const projectStore = useProjectStore();
const { target: dialogTarget } = defineProps<{
  target: ImageUploadTarget;
}>();
const { projectId } = dialogTarget;
const replacementId = dialogTarget.step === "overlay" ? dialogTarget.replacesOverlayId : undefined;
const overlays = useImageStore();
const contributions = useContributionStore();

const fileInputRef = ref<HTMLInputElement>();
const selection = shallowRef<ImageSelection>({ type: "empty" });
const selectedFile = computed(() => ("file" in selection.value ? selection.value.file : null));
const imagePreviewUrl = computed(() =>
  selection.value.type === "ready" ? selection.value.previewUrl : "",
);
const fileSizeError = computed(() =>
  selection.value.type === "error" ? selection.value.message : "",
);
let reader: FileReader | null = null;

const step = ref<ImageUploadTarget["step"]>(dialogTarget.step);
const hasExistingRender = computed(() => {
  const id = projectStore.details.get(projectId)?.gallery?.renderId;
  return Boolean(id && overlays.getRender(id)?.status === "approved");
});
const pendingRender = computed(() => contributions.getPendingRender(projectId));
const replacingRender = computed(
  () => hasExistingRender.value || drafts.stagedRenders.has(projectId),
);
const renderAction = computed(() =>
  t(replacingRender.value ? "imageUpload.replaceRenderTitle" : "imageUpload.renderOption.title"),
);

const dialogHeader = computed(() => {
  if (replacementId) return t("imageUpload.replacementDialogTitle");
  if (step.value === "render")
    return t(
      replacingRender.value ? "imageUpload.replaceRenderTitle" : "imageUpload.renderDialogTitle",
    );
  return t("imageUpload.dialogTitle");
});

function clearSelection() {
  const previous = reader;
  reader = null;
  previous?.abort();
  selection.value = { type: "empty" };
  if (fileInputRef.value) {
    fileInputRef.value.value = "";
  }
}

onScopeDispose(clearSelection);

function goBack() {
  clearSelection();
  step.value = "choose";
}

function triggerFileInput() {
  fileInputRef.value?.click();
}

function handleFileInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];

  if (!file) return;

  processFile(file);
}

function handleDragOver(event: DragEvent) {
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "copy";
  }
}

function handleDrop(event: DragEvent) {
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;

  processFile(file);
}

function processFile(file: File) {
  clearSelection();
  try {
    // Validate file size (shared cap, matches the backend Zod guard)
    if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
      selection.value = {
        type: "error",
        message: t("upload.fileTooLarge", {
          maxSize: MAX_UPLOAD_FILE_SIZE_MB,
        }),
      };
      return;
    }

    selection.value = { type: "reading", file };
    const currentReader = new FileReader();
    reader = currentReader;
    currentReader.addEventListener("load", () => {
      if (reader !== currentReader || typeof currentReader.result !== "string") return;
      reader = null;
      selection.value = { type: "ready", file, previewUrl: currentReader.result };
    });
    currentReader.addEventListener("error", () => {
      if (reader !== currentReader) return;
      reader = null;
      selection.value = { type: "error", message: t("imageUpload.readFailed") };
    });
    currentReader.readAsDataURL(file);
  } catch (error) {
    clearSelection();
    console.error("Error handling file selection:", error);
    toastError(t("imageUpload.readFailed"));
  }
}

function handleConfirm() {
  if (
    selection.value.type !== "ready" ||
    submissionStore.isSubmitting ||
    uiStore.editor !== dialogTarget
  )
    return;

  if (replacementId && overlays.getServerOverlay(replacementId)?.status !== "approved") {
    toastError(t("overlay.replacementRequiresApproval"));
    return;
  }

  if (step.value === "render") {
    if (pendingRender.value) return;
    drafts.setStagedRender(projectId, {
      file: selection.value.file,
      previewUrl: selection.value.previewUrl,
    });
    handleClose();
    if (focus.selectedProjectId === projectId && uiStore.activeTab === "contribute") {
      focus.selectProject(projectId, "render");
      return;
    }
    toastSuccess(t("imageUpload.renderStaged"), t("imageUpload.renderStagedDetail"));
  } else {
    void confirmOverlay(projectId);
  }
}

async function confirmOverlay(targetProjectId: string) {
  if (selection.value.type !== "ready") return;
  const { file, previewUrl } = selection.value;
  handleClose();

  try {
    await createLocalOverlay(previewUrl, file, targetProjectId, replacementId);
  } catch (error) {
    console.error("Error creating overlay:", error);
    toastError(t("imageUpload.placementFailed"));
  }
}

function handleClose() {
  clearSelection();
  uiStore.closeEditor(dialogTarget);
}

function handleVisibilityChange(visible: boolean) {
  if (!visible) handleClose();
}
</script>
