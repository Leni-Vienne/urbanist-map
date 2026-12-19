<template>
  <div class="p-8 max-w-300 mx-auto h-full overflow-y-auto">
    <RouterLink
      :to="{ name: 'AdminReports' }"
      class="mb-4 inline-flex items-center gap-2 text-sm font-medium text-primary-color hover:underline"
    >
      <i class="pi pi-arrow-left" aria-hidden="true"></i>
      {{ t("admin.reports.title") }}
    </RouterLink>
    <h1 class="mb-8 text-2xl font-semibold">
      {{ t("admin.userContributions.title") }}
    </h1>

    <div v-if="loadState === 'loading'" class="flex justify-center items-center min-h-75">
      <ProgressSpinner />
    </div>

    <div v-else-if="loadState === 'error'" class="flex justify-center items-center min-h-75">
      <Message severity="error" :closable="false">
        {{ t("admin.userContributions.messages.loadError") }}
      </Message>
    </div>

    <template v-else-if="data">
      <!-- User header card -->
      <div
        class="flex items-center gap-8 p-6 bg-(--p-content-hover-background) rounded-lg mb-8 flex-wrap"
      >
        <div class="flex items-center gap-4">
          <i
            class="pi pi-user text-[2rem] p-4 rounded-full text-primary-color bg-[color-mix(in_srgb,var(--p-primary-color)_12%,transparent)]"
          ></i>
          <div class="flex flex-col">
            <span class="text-xl font-semibold">{{ data.user.username ?? data.user.email }}</span>
            <span class="text-muted-color text-sm">{{ data.user.email }}</span>
          </div>
        </div>
        <div class="flex items-center gap-2 ml-auto">
          <Badge :value="data.user.approvedCount" severity="success" />
          <span>{{ t("common.approved") }}</span>
          <Badge :value="data.user.rejectedCount" severity="danger" />
          <span>{{ t("approvalStatus.rejected") }}</span>
        </div>
        <Badge v-if="data.user.banned" severity="danger" class="ml-4">
          {{ t("admin.userContributions.banned") }}
        </Badge>
      </div>

      <div v-if="data.images.length === 0" class="flex justify-center items-center min-h-75">
        <Message severity="info" :closable="false">
          {{ t("admin.userContributions.messages.noContributions") }}
        </Message>
      </div>
      <ul v-else class="mt-4 divide-y divide-content-border-color">
        <li v-for="image in data.images" :key="image.id" class="flex items-center gap-3 py-2">
          <img
            :src="getThumbnailUrl(image.filename)"
            alt=""
            class="size-16 shrink-0 rounded object-cover"
          />
          <div class="min-w-0 flex-1 flex flex-col gap-1">
            <span class="truncate">{{ image.projectName ?? t("project.osmName") }}</span>
            <span v-if="image.caption" class="text-xs truncate">{{ image.caption }}</span>
            <Badge
              :value="
                t(
                  image.status === 'approved'
                    ? 'common.approved'
                    : `approvalStatus.${image.status}`,
                )
              "
              :severity="getStatusSeverity(image.status)"
              class="self-start"
            />
          </div>
          <Button
            icon="pi pi-trash"
            severity="danger"
            size="small"
            v-tooltip.top="t('admin.userContributions.deleteOverlayDialog.title')"
            :aria-label="t('admin.userContributions.deleteOverlayDialog.title')"
            :disabled="isDeleting"
            @click="confirmDeleteOverlay(image)"
          />
        </li>
      </ul>
    </template>

    <Dialog
      v-if="deleteDialog"
      :visible="true"
      @update:visible="!$event && closeDeleteDialog()"
      :closable="!isDeleting"
      :close-on-escape="!isDeleting"
      :header="t('admin.userContributions.deleteOverlayDialog.title')"
      :modal="true"
      :style="{ width: '450px' }"
    >
      <p>{{ t("admin.userContributions.deleteOverlayDialog.message") }}</p>
      <div class="mt-4">
        <label for="deleteReason" class="block mb-2 font-semibold">{{
          t("admin.userContributions.deleteDialog.reason")
        }}</label>
        <Textarea
          id="deleteReason"
          v-model="deleteDialog.reason"
          :disabled="isDeleting"
          :placeholder="t('admin.userContributions.deleteDialog.reasonPlaceholder')"
          :autoResize="true"
          rows="2"
          class="w-full"
          dir="auto"
        />
      </div>
      <template #footer>
        <Button
          :label="t('common.cancel')"
          severity="secondary"
          :disabled="isDeleting"
          @click="closeDeleteDialog"
        />
        <Button
          :label="t('admin.userContributions.deleteDialog.confirm')"
          severity="danger"
          icon="pi pi-trash"
          :loading="isDeleting"
          :disabled="isDeleting"
          @click="executeDelete"
        />
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { toastError, toastSuccess } from "@/services/core/toast";

import { ref, computed, watch, onScopeDispose } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";

import { usePublishedStore } from "@/stores/publishedStore";
import { trpc, type RouterOutput } from "@/client";
import { buildThumbnailUrl } from "@/utils/imageUrl";
import { getStatusSeverity } from "@/utils/statusHelpers";

type UserContributions = RouterOutput["admin"]["adminGetUserContributions"];
type ContributionImage = UserContributions["images"][number];

const route = useRoute();
const { t } = useI18n();

const userId = computed(() => String(route.params.userId));

const data = ref<UserContributions | null>(null);
const loadState = ref<"loading" | "ready" | "error">("loading");

const deleteDialog = ref<{
  overlayId: string;
  reason: string;
  phase: "confirming" | "submitting";
} | null>(null);
const isDeleting = computed(() => deleteDialog.value?.phase === "submitting");
let pageRequests = new AbortController();
onScopeDispose(() => pageRequests.abort());

async function loadUserContributions() {
  const page = pageRequests;
  try {
    const result = await trpc.admin.adminGetUserContributions.query(
      { userId: userId.value },
      { signal: page.signal },
    );
    if (page.signal.aborted) return;
    data.value = result;
    loadState.value = "ready";
  } catch (error) {
    if (page.signal.aborted) return;
    console.error("Error loading user contributions:", error);
    loadState.value = "error";
    toastError(
      t("admin.userContributions.messages.loadError"),
      error instanceof Error ? error.message : undefined,
    );
  }
}

function getThumbnailUrl(filename: string): string {
  // Force backend URL for pending images that aren't on R2 yet
  return buildThumbnailUrl(filename, true);
}

function confirmDeleteOverlay(overlay: ContributionImage) {
  if (isDeleting.value) return;
  deleteDialog.value = {
    overlayId: overlay.id,
    reason: "",
    phase: "confirming",
  };
}

function closeDeleteDialog() {
  if (!isDeleting.value) deleteDialog.value = null;
}

async function executeDelete() {
  const dialog = deleteDialog.value;
  const page = pageRequests;
  if (!dialog || dialog.phase !== "confirming" || page.signal.aborted) return;
  dialog.phase = "submitting";
  const { overlayId } = dialog;
  try {
    const reason = dialog.reason || undefined;
    await trpc.moderation.adminDeleteOverlay.mutate({ id: overlayId, reason });
    void usePublishedStore().refreshAfterChange([overlayId]);
    if (page.signal.aborted || deleteDialog.value !== dialog) return;

    if (data.value) data.value.images = data.value.images.filter((image) => image.id !== overlayId);

    toastSuccess(t("contribute.overlayDeleted"));
    deleteDialog.value = null;
  } catch (error) {
    if (page.signal.aborted || deleteDialog.value !== dialog) return;
    console.error("Error deleting contribution:", error);
    toastError(
      t("admin.userContributions.messages.deleteError"),
      error instanceof Error ? error.message : undefined,
    );
  } finally {
    if (deleteDialog.value === dialog) dialog.phase = "confirming";
  }
}

watch(
  userId,
  () => {
    pageRequests.abort();
    pageRequests = new AbortController();
    data.value = null;
    deleteDialog.value = null;
    loadState.value = "loading";
    void loadUserContributions();
  },
  { immediate: true, flush: "sync" },
);
</script>
