<template>
  <div class="h-full flex flex-col">
    <!-- Replacement Conflicts Dialog -->
    <ReplacementConflictsDialog
      v-if="replacement"
      :visible="true"
      :conflicts="replacement.conflicts"
      :is-loading="processingItemKeys.has(replacement.id)"
      @confirm="handleConfirmReplacement"
      @cancel="replacement = null"
    />

    <!-- Report User Dialog -->
    <ReportUserDialog
      v-model:visible="showReportDialog"
      :is-loading="isProcessingReport"
      @report="handleReportConfirm"
    />

    <!-- User Stats Dialog -->
    <UserStatsDialog
      v-if="userStats"
      :visible="true"
      :user-id="userStats.userId"
      :username="userStats.username"
      :approved-count="userStats.approvedCount"
      :rejected-count="userStats.rejectedCount"
      :report-count="userStats.reportCount"
      @update:visible="userStats = null"
      @report="openReportDialog"
    />

    <!-- Rejection Dialog with optional report user -->
    <RejectionDialog
      v-model:visible="showRejectConfirmDialog"
      :user-id="pendingRejection?.userId ?? null"
      :is-loading="isProcessingRejection"
      @confirm="handleRejectionConfirm"
      :is-image="pendingRejection?.type === 'overlay'"
    />

    <div class="panel-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <h2 class="mb-2 text-base font-semibold">{{ $t("moderation.pendingImages") }}</h2>
      <p v-if="isLoading" role="status" class="text-sm text-muted-color">
        {{ $t("common.loading") }}
      </p>
      <p v-else-if="moderationStore.reviewImages.length === 0" class="text-sm text-muted-color">
        {{ $t("moderation.noPendingItems") }}
      </p>
      <ul class="m-0 divide-y divide-content-border-color p-0">
        <li
          v-for="{ image, changes } in moderationStore.reviewImages"
          :key="image.id"
          class="list-none py-3"
        >
          <div
            class="flex items-start gap-3"
            :class="{
              'border-l-2 border-primary-color pl-2': focusStore.selectedOverlayId === image.id,
            }"
          >
            <button
              type="button"
              class="size-14 shrink-0 cursor-zoom-in overflow-hidden rounded-md bg-(--p-content-hover-background)"
              :aria-label="$t('overlay.viewFullImage')"
              @click="openImage(image)"
            >
              <img
                :src="thumbnailUrl(image)"
                :crossorigin="
                  imageRequiresCredentials(thumbnailUrl(image)) ? 'use-credentials' : undefined
                "
                alt=""
                loading="lazy"
                class="size-full object-cover"
              />
            </button>
            <div class="min-w-0 flex-1">
              <p class="break-words text-sm font-medium">{{ projectLabel(image) }}</p>
              <p v-if="image.caption" class="break-words text-sm text-muted-color">
                {{ image.caption }}
              </p>
              <ContributorInfo
                v-if="image.status === 'pending'"
                class="block text-xs text-muted-color"
                :date="image.updatedAt"
                :contributor-id="image.authorId"
                :contributor-username="image.authorUsername"
                :report-count="image.authorReportCount ?? 0"
                :clickable="Boolean(image.authorId)"
                @click-contributor="
                  userStats = {
                    ...$event,
                    approvedCount: image.authorApprovedCount,
                    rejectedCount: image.authorRejectedCount,
                  }
                "
              />
              <div v-if="image.kind === 'map'" class="mt-1 flex flex-wrap items-center gap-x-3">
                <button
                  type="button"
                  class="cursor-pointer text-xs text-primary-color hover:underline"
                  @click="handleViewOverlayPosition(image)"
                >
                  {{ $t("moderation.showOnMap") }}
                </button>
                <button
                  v-if="image.replacesOverlayId"
                  type="button"
                  class="cursor-pointer text-xs text-primary-color hover:underline"
                  @click="showOverlayOnMap(image.replacesOverlayId)"
                >
                  {{ $t("overlay.viewOriginalOverlay") }}
                </button>
              </div>
              <p
                v-if="
                  image.replacesOverlayId && viewedOverlayVersions.get(image.id) !== image.version
                "
                class="mt-1 text-xs text-muted-color"
              >
                {{ $t("overlay.viewPositionRequired") }}
              </p>
            </div>
            <ModerationActionButtons
              v-if="image.status === 'pending'"
              :disabled="
                Boolean(image.replacesOverlayId) &&
                viewedOverlayVersions.get(image.id) !== image.version
              "
              :loading="processingItemKeys.has(image.id)"
              @approve="handleApproveOverlay(image.id)"
              @reject="pendingRejection = { type: 'overlay', id: image.id, userId: image.authorId }"
            />
          </div>

          <ul v-if="changes.length > 0" class="m-0 mt-2 space-y-2 p-0">
            <li
              v-for="change in changes"
              :key="change.id"
              class="flex list-none items-center gap-2 rounded-md border border-surface p-2"
            >
              <div class="min-w-0 flex-1">
                <p class="text-xs font-medium text-muted-color">
                  {{
                    $t(
                      change.fieldName === "corners"
                        ? "submission.overlayPosition"
                        : "contribute.caption",
                    )
                  }}
                  <span v-if="change.hasConflict" class="text-(--p-tag-warn-color)">
                    · {{ $t("moderation.conflictDetected") }}</span
                  >
                </p>
                <p v-if="change.invalid" class="text-sm">{{ $t("overlay.invalidChange") }}</p>
                <div
                  v-else-if="change.fieldName === 'corners'"
                  class="flex flex-wrap items-center gap-x-3"
                >
                  <button
                    v-for="side in positionSides"
                    :key="side.value"
                    type="button"
                    class="inline-flex min-h-6 cursor-pointer items-center text-xs text-primary-color hover:underline aria-pressed:font-semibold aria-pressed:underline"
                    :aria-pressed="
                      moderationStore.previewState?.change.id === change.id &&
                      moderationStore.previewState.side === side.preview
                    "
                    @click="previewGeometry(change, side.value)"
                  >
                    {{
                      $t(
                        side.value === "new" && !viewedChangeRequestIds.has(change.id)
                          ? "moderation.viewProposal"
                          : side.label,
                      )
                    }}
                  </button>
                </div>
                <p v-else class="my-1 break-words text-sm" dir="auto">
                  <del class="text-muted-color">{{ change.oldValue || $t("overlay.notSet") }}</del>
                  <i class="pi pi-arrow-right mx-1 text-xs text-muted-color" aria-hidden="true" />
                  {{ change.newValue || $t("overlay.notSet") }}
                </p>
                <p v-if="change.changeReason" class="break-words text-xs text-muted-color">
                  {{ change.changeReason }}
                </p>
                <ContributorInfo
                  class="block text-xs text-muted-color"
                  :date="change.createdAt"
                  :contributor-id="change.requestedBy"
                  :contributor-username="change.requestedByUsername"
                  :report-count="change.requestedByReportCount"
                  :clickable="Boolean(change.requestedBy)"
                  @click-contributor="userStats = $event"
                />
              </div>
              <ModerationActionButtons
                :approval-disabled="change.invalid"
                :disabled="
                  !change.invalid &&
                  change.fieldName === 'corners' &&
                  !viewedChangeRequestIds.has(change.id)
                "
                :loading="processingItemKeys.has(change.id)"
                @approve="handleApproveChange(change.id)"
                @reject="
                  pendingRejection = { type: 'change', id: change.id, userId: change.requestedBy }
                "
              />
            </li>
          </ul>
        </li>
      </ul>
    </div>
    <ImageLightbox ref="lightbox" />
  </div>
</template>

<script setup lang="ts">
import { toastSuccess, toastInfo, toastWarn, toastError } from "@/services/core/toast";
import { computed, onMounted, reactive, ref, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useModeration, type ApprovalResult } from "@/composables/moderation/useModeration";
import { rejectChangeRequests } from "@/services/changes/changeRequests";
import { useModerationStore } from "@/stores/moderationStore";
import { useAuthStore } from "@/stores/authStore";
import type { Overlay, ProjectPanelOverlay, UserStatsPayload } from "@/types/index";
import { trpc } from "@/client";
import { handleOverlayClickNavigation } from "@/services/overlay/clickHandler";
import { useFocusStore } from "@/stores/focusStore";
import { useProjectStore } from "@/stores/projectStore";
import { previewGeometry } from "@/services/overlay/changeRequestPreview";
import { showOverlayOnMap } from "@/services/overlay/navigation";
import { getProjectDisplayName } from "@/utils/projectDisplayName";
import { buildImageUrl, buildThumbnailUrl, imageRequiresCredentials } from "@/utils/imageUrl";

import ReplacementConflictsDialog, {
  type ReplacementConflicts,
} from "@/components/moderation/ReplacementConflictsDialog.vue";
import ReportUserDialog from "@/components/moderation/ReportUserDialog.vue";
import UserStatsDialog from "@/components/moderation/UserStatsDialog.vue";
import ModerationActionButtons from "@/components/moderation/ModerationActionButtons.vue";
import RejectionDialog from "@/components/moderation/RejectionDialog.vue";
import ContributorInfo from "@/components/common/ContributorInfo.vue";
import ImageLightbox from "@/components/common/ImageLightbox.vue";

const i18n = useI18n();
const { t, te } = i18n;

const moderationStore = useModerationStore();
const authStore = useAuthStore();

const { setOverlayStatus, fetchPendingSubmissions, refreshAfterDecision } = useModeration();
onMounted(fetchPendingSubmissions);

const focusStore = useFocusStore();
const projects = useProjectStore();
const lightbox = useTemplateRef<InstanceType<typeof ImageLightbox>>("lightbox");
const isLoading = computed(() => moderationStore.isLoading);
const positionSides = [
  { value: "old", preview: "current", label: "overlay.viewCurrentPosition" },
  { value: "new", preview: "suggested", label: "overlay.viewSuggestedPosition" },
] as const;
const viewedOverlayVersions = reactive(new Map<string, number>());
const viewedChangeRequestIds = reactive(new Set<string>());

function projectLabel(image: ProjectPanelOverlay): string {
  const project = image.projectId ? projects.getProjectById(image.projectId) : null;
  return getProjectDisplayName(project, i18n);
}

function thumbnailUrl(image: ProjectPanelOverlay): string {
  return buildThumbnailUrl(image.filename, image.status === "pending");
}

function openImage(image: ProjectPanelOverlay) {
  const url = buildImageUrl(image.filename, image.status === "pending");
  lightbox.value?.open({
    url,
    header: image.caption || projectLabel(image),
    crossorigin: imageRequiresCredentials(url) ? "use-credentials" : undefined,
  });
}

const replacement = ref<{ id: string; version: number; conflicts: ReplacementConflicts } | null>(
  null,
);

const showReportDialog = ref(false);
let userToReport: string | null = null;
const isProcessingReport = ref(false);

const isProcessingRejection = ref(false);
const processingItemKeys = reactive(new Set<string>());

interface PendingRejection {
  type: "overlay" | "change";
  id: string;
  userId: string | null;
}

interface RejectionOptions {
  rejectionReason: string;
  reportUser: boolean;
  reportReason: string;
}

const pendingRejection = ref<PendingRejection | null>(null);
const showRejectConfirmDialog = computed({
  get: () => pendingRejection.value !== null,
  set: (visible) => {
    if (!visible) pendingRejection.value = null;
  },
});

const userStats = ref<UserStatsPayload | null>(null);

watch(
  () => moderationStore.previewState,
  (state) => {
    if (state?.side === "suggested") {
      viewedChangeRequestIds.add(state.change.id);
    }
  },
);
async function handleViewOverlayPosition(image: Overlay) {
  if (await handleOverlayClickNavigation(image)) viewedOverlayVersions.set(image.id, image.version);
}

function showReviewConflict(id: string) {
  if (moderationStore.overlaysById[id]?.status === "pending") {
    toastWarn(t("moderation.imageChanged"), t("moderation.reviewLatestVersion"));
  } else {
    toastWarn(t("moderation.noLongerPending"));
  }
}

function showImageDecisionError(id: string, result: ApprovalResult, failureKey: string) {
  if (result.error === "version_conflict") showReviewConflict(id);
  else toastError(t(result.error === "not_found" ? "moderation.noLongerPending" : failureKey));
}

async function handleApproveOverlay(id: string) {
  const image = moderationStore.overlaysById[id];
  if (!image || processingItemKeys.has(id)) return;
  if (image.replacesOverlayId && viewedOverlayVersions.get(id) !== image.version) return;

  processingItemKeys.add(id);
  const session = authStore.currentSession();
  try {
    if (image.replacesOverlayId) {
      const conflicts = await trpc.moderation.checkReplacementConflicts.query({ overlayId: id });
      if (!session.isCurrent()) return;
      if (conflicts) {
        replacement.value = { id, version: image.version, conflicts };
        return;
      }
    }
    await approveReviewedImage(id, image.version);
  } catch (error) {
    if (session.isCurrent())
      toastError(error instanceof Error ? error.message : t("errors.checkConflictsFailed"));
  } finally {
    processingItemKeys.delete(id);
  }
}

async function approveReviewedImage(id: string, version: number) {
  if (moderationStore.overlaysById[id]?.version !== version) {
    showReviewConflict(id);
    return;
  }
  const result = await setOverlayStatus(id, "approved");
  if (result.success) {
    toastSuccess(t("moderation.overlayApproved"));
  } else {
    showImageDecisionError(id, result, "moderation.overlayApprovalFailed");
  }
}

async function handleConfirmReplacement() {
  const item = replacement.value;
  if (!item || processingItemKeys.has(item.id)) return;
  processingItemKeys.add(item.id);
  try {
    await approveReviewedImage(item.id, item.version);
  } finally {
    processingItemKeys.delete(item.id);
    if (replacement.value === item) replacement.value = null;
  }
}

function openReportDialog(userId: string | null) {
  if (!userId) return;
  userToReport = userId;
  showReportDialog.value = true;
}

async function reportUser(userId: string, reason: string): Promise<boolean> {
  try {
    await trpc.moderation.reportUser.mutate({
      userId,
      reason: reason || undefined,
    });
    toastSuccess(t("moderation.reportUser.reportSuccess"));
    await fetchPendingSubmissions();
    return true;
  } catch (error) {
    console.error("Failed to report user:", error);
    toastError(
      t("moderation.reportUser.reportFailed"),
      error instanceof Error ? error.message : undefined,
    );
    return false;
  }
}

async function handleReportConfirm(reason: string) {
  if (!userToReport) return;

  isProcessingReport.value = true;
  try {
    if (await reportUser(userToReport, reason)) {
      showReportDialog.value = false;
      userToReport = null;
    }
  } finally {
    isProcessingReport.value = false;
  }
}

async function executeRejectOverlay(id: string, rejectionReason?: string): Promise<boolean> {
  const result = await setOverlayStatus(id, "rejected", rejectionReason);

  if (result.success) {
    toastInfo(t("moderation.overlayRejected"));
  } else {
    showImageDecisionError(id, result, "moderation.overlayRejectionFailed");
  }

  return result.success;
}

async function refreshAfterChangeRequest(): Promise<void> {
  await fetchPendingSubmissions();
}

// Handle change request approval with toast notifications
async function handleApproveChange(changeId: string) {
  if (processingItemKeys.has(changeId)) return;
  processingItemKeys.add(changeId);
  const session = authStore.currentSession();

  try {
    const affected = await trpc.changes.approveChangeRequests.mutate({
      changeRequestIds: [changeId],
    });
    if (!session.isCurrent()) return;
    await refreshAfterDecision(affected);
    if (!session.isCurrent()) return;
    toastSuccess(t("moderation.changeApproved"));
  } catch (error) {
    if (!session.isCurrent()) return;
    await refreshAfterChangeRequest();
    const message = error instanceof Error ? error.message : undefined;
    toastError(t("moderation.approvalFailed"), message && te(message) ? t(message) : message);
  } finally {
    processingItemKeys.delete(changeId);
  }
}

async function handleRejectionConfirm(options: RejectionOptions) {
  if (!pendingRejection.value) return;

  const rejection = pendingRejection.value;
  if (processingItemKeys.has(rejection.id)) return;
  processingItemKeys.add(rejection.id);
  isProcessingRejection.value = true;
  const session = authStore.currentSession();
  try {
    const rejected =
      rejection.type === "overlay"
        ? await executeRejectOverlay(rejection.id, options.rejectionReason)
        : await executeRejectChange(rejection.id);

    if (rejected && options.reportUser && rejection.userId && session.isCurrent()) {
      await reportUser(rejection.userId, options.reportReason);
    }
  } finally {
    processingItemKeys.delete(rejection.id);
    isProcessingRejection.value = false;
    if (pendingRejection.value === rejection) pendingRejection.value = null;
  }
}

// Execute change request rejection after confirmation
async function executeRejectChange(changeId: string): Promise<boolean> {
  const rejected = await rejectChangeRequests([changeId]);
  await refreshAfterChangeRequest();

  if (rejected) {
    toastInfo(t("moderation.changeRejected"));
  } else {
    toastError(t("moderation.rejectionFailed"));
  }

  return rejected;
}
</script>
