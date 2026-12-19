import { expect, spyOn, test } from "bun:test";
import ToastEventBus from "primevue/toasteventbus";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "@/stores/authStore";
import { useContributionStore } from "@/stores/contributionStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT, useUiStore } from "@/stores/uiStore";
import { editImage } from "@/services/overlay/navigation";

const OVERLAY_ID = "image-1";
const PROJECT_ID = "project-1";

function signIn(): void {
  useAuthStore().user = {
    id: "user-1",
    email: "user@example.com",
    username: "user",
    role: null,
    emailVerified: true,
  };
}

import { projectPreview } from "@/testUtils/published";

function ingestMapOverlay(projectId = PROJECT_ID, version = 1): void {
  usePublishedStore().snapshot = [
    {
      kind: "map",
      id: OVERLAY_ID,
      projectId,
      filename: "image.webp",
      status: "approved",
      caption: "Server caption",
      corners: [],
      project: projectPreview(projectId),
      version,
    },
  ];
  useContributionStore().loaded = true;
}

function selectOverlay(): void {
  useUiStore().select({
    kind: "overlay",
    overlayId: OVERLAY_ID,
    projectId: PROJECT_ID,
  });
}

test("a map image opens inline in Contribute and OSM suspends the edit until Back", async () => {
  setActivePinia(createPinia());
  signIn();
  const ui = useUiStore();

  ingestMapOverlay();
  const selection = { kind: "overlay", overlayId: OVERLAY_ID, projectId: PROJECT_ID } as const;
  ui.select(selection);
  expect(ui.detailVisible).toBe(true);
  await editImage(OVERLAY_ID);
  expect(ui.activeTab).toBe("contribute");
  expect(ui.mapMode).toBe("contributions");
  expect(ui.selection).toEqual({ ...selection, kind: "edit" });
  expect(ui.inlineOverlayId).toBe(OVERLAY_ID);
  expect(ui.detailVisible).toBe(true);
  await editImage(OVERLAY_ID, "replace");
  expect(ui.editor?.type).toBe("upload");
  expect(ui.editingOverlayId).toBeNull();
  expect(ui.inlineOverlayId).toBe(OVERLAY_ID);
  const upload = ui.editor;
  expect(ui.closeEditor(upload)).toBe(true);
  expect(ui.inlineOverlayId).toBe(OVERLAY_ID);
  expect(ui.editingOverlayId).toBe(OVERLAY_ID);

  ui.openOsmEditor(123);
  expect(ui.closeEditor(upload)).toBe(false);
  expect(ui.editingOverlayId).toBeNull();
  expect(ui.inlineOverlayId).toBeNull();
  expect(ui.detailVisible).toBe(false);
  expect(ui.osmEditorOpen).toBe(true);
  expect(ui.closeOsmEditor()).toBe(true);
  expect(ui.editingOverlayId).toBe(OVERLAY_ID);
  expect(ui.detailVisible).toBe(true);
  expect(ui.selectedProjectId).toBe(PROJECT_ID);

  ui.openOsmEditor(null);
  expect(ui.editor).toEqual({ type: "osm", wayId: null, locateOnOpen: false });
  expect(ui.detailVisible).toBeFalse();
});

test("opening moderation checks access and unsaved edits before revealing the queue", () => {
  setActivePinia(createPinia());
  signIn();
  const ui = useUiStore();
  const auth = useAuthStore();
  if (!auth.user) throw new Error("Missing test user");
  ui.desktopFiltersOpen = true;
  ui.mobileDrawerHeightPercent = 0;
  expect(ui.selectTab("moderation")).toBeFalse();
  expect(ui.activeTab).toBe("explore");

  auth.user.role = "image_moderator";
  ui.openOsmEditor(null);
  const release = ui.registerOsmEditorGuard({ mayClose: () => false, hasUnsavedWork: () => true });
  expect(ui.selectTab("moderation")).toBeFalse();
  expect(ui.osmEditorOpen).toBeTrue();
  expect(ui.desktopFiltersOpen).toBeTrue();
  expect(ui.mobileDrawerHeightPercent).toBe(0);
  release();
  expect(ui.selectTab("moderation")).toBeTrue();
  expect(ui.mapMode).toBe("moderation");
  expect(ui.desktopFiltersOpen).toBeFalse();
  expect(ui.mobileDrawerHeightPercent).toBe(DEFAULT_MOBILE_DRAWER_HEIGHT_PERCENT);
  auth.user.role = null;
  expect(ui.activeTab).toBe("explore");
});

test("moderation never inherits an image or leaks a review selection back to Explore", () => {
  setActivePinia(createPinia());
  signIn();
  const auth = useAuthStore();
  if (!auth.user) throw new Error("Missing test user");
  auth.user.role = "admin";
  ingestMapOverlay();
  const ui = useUiStore();
  ui.openOverlayEditor(OVERLAY_ID);
  ui.selectTab("moderation");
  expect(ui.selection).toBeNull();
  selectOverlay();
  expect(ui.openOverlayEditor(OVERLAY_ID)).toBeFalse();
  expect(ui.detailVisible).toBeFalse();
  ui.selectTab("explore");
  expect(ui.selection).toBeNull();
});

test("a later tab change cancels a pending edit even after returning to the same tab", async () => {
  setActivePinia(createPinia());
  signIn();
  ingestMapOverlay();
  const ui = useUiStore();
  selectOverlay();
  const opening = editImage(OVERLAY_ID);
  ui.selectTab("contribute");
  ui.selectTab("explore");
  await opening;
  expect(ui.activeTab).toBe("explore");
  expect(ui.editingOverlayId).toBeNull();
  expect(ui.selectedOverlayId).toBe(OVERLAY_ID);
});

test("updating a caption while a replacement opens preserves navigation", async () => {
  setActivePinia(createPinia());
  signIn();
  const ui = useUiStore();
  ingestMapOverlay();
  selectOverlay();
  expect(ui.openOverlayEditor(OVERLAY_ID)).toBe(true);
  const opening = editImage(OVERLAY_ID, "replace");

  useOverlayStore().setCaption(OVERLAY_ID, "Changed caption");

  await opening;
  expect(ui.editor).toEqual({
    type: "upload",
    step: "overlay",
    projectId: PROJECT_ID,
    replacesOverlayId: OVERLAY_ID,
  });
});

test("closing and reopening the same overlay cancels an earlier replacement", async () => {
  setActivePinia(createPinia());
  signIn();
  ingestMapOverlay();
  selectOverlay();
  const ui = useUiStore();
  ui.openOverlayEditor(OVERLAY_ID);
  const opening = editImage(OVERLAY_ID, "replace");
  ui.closeOverlayEditor(OVERLAY_ID);
  ui.openOverlayEditor(OVERLAY_ID);

  await opening;
  expect(ui.editor).toBeNull();
  expect(ui.editingOverlayId).toBe(OVERLAY_ID);
  expect(ui.activeTab).toBe("contribute");
});

test("a newer image linked to another project leaves the old card's inline editor", () => {
  setActivePinia(createPinia());
  signIn();
  const ui = useUiStore();
  ingestMapOverlay();
  ui.selectTab("contribute");
  selectOverlay();
  ui.openOverlayEditor(OVERLAY_ID);
  expect(ui.inlineOverlayId).toBe(OVERLAY_ID);

  ingestMapOverlay("project-2", 2);
  expect(ui.inlineOverlayId).toBeNull();
  expect(ui.selection).toEqual({ kind: "project", projectId: PROJECT_ID });
});

test("a refresh cannot leave a replacement open against the wrong project", async () => {
  setActivePinia(createPinia());
  signIn();
  ingestMapOverlay();
  const ui = useUiStore();
  await editImage(OVERLAY_ID, "replace");
  expect(ui.editor?.type).toBe("upload");
  ingestMapOverlay("project-2", 2);
  expect(ui.editor).toBeNull();
  expect(ui.selection).toEqual({ kind: "project", projectId: PROJECT_ID });
});

test("a replacement failure leaves the selection intact and shows its error", async () => {
  setActivePinia(createPinia());
  signIn();
  ingestMapOverlay();
  const ui = useUiStore();
  selectOverlay();
  const toast = spyOn(ToastEventBus, "emit");
  const unsubscribe = ui.$onAction(({ name }) => {
    if (name === "openOverlayEditor") throw new Error("Replacement failed");
  });
  try {
    await editImage(OVERLAY_ID, "replace");
    expect(ui.selectedOverlayId).toBe(OVERLAY_ID);
    expect(ui.editor).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      "add",
      expect.objectContaining({ summary: "Replacement failed" }),
    );
  } finally {
    unsubscribe();
    toast.mockRestore();
  }
});

test("an image upload does not open an inline editor for a merely selected image", () => {
  setActivePinia(createPinia());
  signIn();
  const ui = useUiStore();
  ingestMapOverlay();
  ui.selectTab("contribute");
  selectOverlay();

  expect(ui.openImageUpload({ type: "upload", projectId: PROJECT_ID, step: "choose" })).toBe(true);
  expect(ui.inlineOverlayId).toBeNull();

  ui.closeEditor();
  expect(ui.openOverlayEditor(OVERLAY_ID)).toBe(true);
  expect(ui.inlineOverlayId).toBe(OVERLAY_ID);
});
