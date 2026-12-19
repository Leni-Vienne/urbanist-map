<template>
  <div class="flex h-screen">
    <SideMenu v-if="!isMobile" />

    <MobileDrawer v-if="isMobile" />

    <Teleport
      v-if="editor?.type === 'osm'"
      :to="isMobile ? '#osm-editor-mobile' : '#osm-editor-desktop'"
      defer
    >
      <OsmEditorPanel :target="editor" />
    </Teleport>

    <div class="grow min-w-0 flex flex-col relative">
      <Message
        v-if="authStore.infoMessage && !authStore.version && !infoBannerDismissed"
        severity="info"
        :closable="true"
        @close="infoBannerDismissed = true"
        class="shrink-0 m-0 rounded-none!"
        icon="pi pi-info-circle"
      >
        {{ authStore.infoMessage }}
      </Message>

      <Message
        v-if="maintenanceBannerText && !maintenanceBannerDismissed"
        severity="warn"
        :closable="true"
        @close="dismissedMaintenanceDay = now.toISOString().slice(0, 10)"
        class="shrink-0 m-0 rounded-none!"
        icon="pi pi-exclamation-triangle"
      >
        {{ maintenanceBannerText }}
      </Message>

      <div class="flex-1 relative overflow-hidden">
        <MapView />
        <div
          v-if="!isMobile"
          id="map-filter-dock"
          class="pointer-events-none absolute start-0 top-16 bottom-28 z-950 w-96"
        />
      </div>

      <!-- Hover preview card, always mounted so it can show before any detail panel is opened -->
      <HoverPreviewCard />
    </div>

    <ImageUploadDialog
      v-if="editor?.type === 'upload'"
      :key="
        editor.projectId +
        ':' +
        (editor.step === 'overlay' ? editor.replacesOverlayId : editor.step)
      "
      :target="editor"
    />

    <SubmissionConfirmationDialog v-if="showSubmissionDialog" />
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from "pinia";
import { useSubmissionStore } from "@/stores/submissionStore";
import { toastError } from "@/services/core/toast";

import { onMounted, ref, onUnmounted, computed, defineAsyncComponent, watch } from "vue";

import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { placeName } from "@shared/places";
import { usePlaceStore } from "@/stores/placeStore";
import { useProjectStore } from "@/stores/projectStore";
import { usePlaceNavigation } from "@/services/project/placeNavigation";
import { useProjectPath, projectKey, projectReference } from "@/services/project/projectDeepLink";
import { restoreOsmEditor } from "@/services/core/osmEditorNavigation";
import { isMobile } from "@/services/core/viewport";

import MapView from "@/components/map/MapView.vue";
import SideMenu from "@/components/layout/SideMenu.vue";
import MobileDrawer from "@/components/layout/MobileDrawer.vue";
import OsmEditorFrame from "@/components/layout/OsmEditorFrame.vue";
import HoverPreviewCard from "@/components/map/popups/HoverPreviewCard.vue";

const OsmEditorPanel = defineAsyncComponent({
  loader: loadOsmEditorPanel,
  loadingComponent: OsmEditorFrame,
  delay: 0,
});
const ImageUploadDialog = defineAsyncComponent(
  () => import("@/components/common/ImageUploadDialog.vue"),
);
// Keep the submission-service imports behind this async boundary until a submission is triggered.
const SubmissionConfirmationDialog = defineAsyncComponent(loadSubmissionConfirmationDialog);

const { showSubmissionDialog } = storeToRefs(useSubmissionStore());

const infoBannerDismissed = ref(false);
const dismissedMaintenanceDay = ref<string | null>(null);
const now = ref(new Date());
const maintenanceBannerDismissed = computed(
  () => dismissedMaintenanceDay.value === now.value.toISOString().slice(0, 10),
);
let maintenanceTickInterval: ReturnType<typeof globalThis.setInterval> | undefined;

const authStore = useAuthStore();
const uiStore = useUiStore();
const { editor } = storeToRefs(uiStore);

const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n();
const places = usePlaceStore();
const projects = useProjectStore();

watch(
  () => {
    const key = projectKey(route);
    if (route.name !== "Places" && key && uiStore.selectedProjectId) {
      const project = projects.getProjectById(uiStore.selectedProjectId);
      if (project?.name && projectReference(project.id, project.slug) === key)
        return `${project.name} | ${t("app.title")}`;
    }
    if (route.name === "Home") return t("app.title");
    if (route.name === "Projects") return `${t("contribution.projects")} | ${t("app.title")}`;
    if (route.name !== "Places") return;
    if (!places.data || places.data.kind === "directory")
      return `${t("places.directory")} | ${t("app.title")}`;
    if (places.data.kind === "country") {
      const { country } = places.data;
      const label = placeName(country, locale.value);
      return `${label} | ${t("places.directory")} | ${t("app.title")}`;
    }
    const { place, page } = places.data;
    const city = placeName(place, locale.value);
    return `${t("places.heading", { city })}${page > 1 ? ` (${page})` : ""} | ${t("app.title")}`;
  },
  (title) => {
    if (title) document.title = title;
  },
  { immediate: true },
);

function loadOsmEditorPanel() {
  return import("@/components/layout/OsmEditorPanel.vue");
}

function loadSubmissionConfirmationDialog() {
  return import("@/components/submission/SubmissionConfirmationDialog.vue");
}

// Window: 30 min before 4:00 UTC through the end of the 15 min maintenance
const MAINTENANCE_START_MIN = 4 * 60;
const MAINTENANCE_END_MIN = MAINTENANCE_START_MIN + 15;
const MAINTENANCE_WINDOW_OPEN_MIN = MAINTENANCE_START_MIN - 30;
const MAINTENANCE_WINDOW_CLOSE_MIN = MAINTENANCE_END_MIN;

function formatMaintenanceEndTime(reference: Date): string {
  const end = new Date(reference);
  const endHours = Math.floor(MAINTENANCE_END_MIN / 60);
  const endMinutes = MAINTENANCE_END_MIN % 60;
  end.setUTCHours(endHours, endMinutes, 0, 0);
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(end);
}

const maintenanceBannerText = computed(() => {
  const n = now.value;
  const utcMin = n.getUTCHours() * 60 + n.getUTCMinutes();
  if (utcMin < MAINTENANCE_WINDOW_OPEN_MIN || utcMin >= MAINTENANCE_WINDOW_CLOSE_MIN) {
    return null;
  }
  const minutesUntil = MAINTENANCE_START_MIN - utcMin;
  if (minutesUntil > 0) {
    return t("pages.home.maintenance.upcoming", { minutes: minutesUntil });
  }
  return t("pages.home.maintenance.ongoing", { endTime: formatMaintenanceEndTime(n) });
});

const viewController = new AbortController();
usePlaceNavigation();
const openProject = useProjectPath(viewController.signal);

onMounted(() => {
  maintenanceTickInterval = globalThis.setInterval(() => {
    now.value = new Date();
  }, 30_000);

  void initializePage();
});

async function initializePage() {
  const slug = projectKey(route);
  const authReturn =
    route.query["osm-edit"] !== undefined || route.query["auth-return"] || route.query.error;
  const session = authStore.initialize();
  if (!authReturn) {
    if (slug) openProject(slug, true);
    return;
  }

  const current = uiStore.beginNavigation();
  await session;
  if (viewController.signal.aborted) return;

  if (current()) {
    restoreOsmEditor(route.query);
    if (route.query["auth-return"] === "contribute") uiStore.selectTab("contribute");
    else if (slug) openProject(slug, true);
  }
  if (typeof route.query.error === "string") {
    if (route.query["auth-return"] === "dialog") uiStore.authModalVisible = true;
    toastError(getErrorMessage(route.query.error));
  }

  // Keep the live map hash when replacing the OAuth callback route.
  const url = new URL(globalThis.location.href);
  for (const key of [
    "error",
    "error_description",
    "auth-return",
    "osm-edit",
    "osm-frame",
    "osm-return",
  ])
    url.searchParams.delete(key);
  const path = url.pathname.replace(/\/{2,}/g, "/");
  void router.replace(path + url.search + url.hash);
}

function getErrorMessage(error: string): string {
  switch (error) {
    case "USER_BANNED":
      return t("auth.error.accountBlocked");
    case "access_denied":
      return t("pages.home.errors.signInCancelled");
    case "too_many_requests":
      return t("auth.error.tooManyRequests");
    default:
      return t("pages.home.errors.authenticationFailed");
  }
}

onUnmounted(() => {
  viewController.abort();
  uiStore.closeEditor();
  if (maintenanceTickInterval !== undefined) {
    globalThis.clearInterval(maintenanceTickInterval);
  }
});
</script>
