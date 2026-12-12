import { expect, spyOn, test } from "bun:test";
import ToastEventBus from "primevue/toasteventbus";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "@/stores/authStore";
import { useFocusStore } from "@/stores/focusStore";
import { useContributionStore } from "@/stores/contributionStore";
import { usePublishedStore } from "@/stores/publishedStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { editImage } from "@/services/overlay/navigation";
import { isMobile } from "@/services/core/viewport";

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
  useFocusStore().setSelectionTarget({
    kind: "overlay",
    overlayId: OVERLAY_ID,
    projectId: PROJECT_ID,
  });
}

test("a map image opens inline in Contribute and a desktop OSM edit replaces the card", async () => {
  const originalMobile = isMobile.value;
  setActivePinia(createPinia());
  signIn();
  const ui = useUiStore();
  const focus = useFocusStore();

  try {
    isMobile.value = false;
    ingestMapOverlay();
    const selection = { kind: "overlay", overlayId: OVERLAY_ID, projectId: PROJECT_ID } as const;
    focus.setSelectionTarget(selection);
    expect(ui.detailVisible).toBe(true);
    await editImage(OVERLAY_ID);
    expect(ui.activeTab).toBe("contribute");
    expect(ui.mapMode).toBe("contributions");
    expect(focus.selection).toEqual(selection);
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
    expect(ui.inlineOsmEditor).toBe(true);
    expect(ui.editingOverlayId).toBeNull();
    expect(ui.inlineOverlayId).toBeNull();
    expect(ui.dockedEditor).toBeNull();
    expect(ui.detailVisible).toBe(false);
    isMobile.value = true;
    expect(ui.dockedEditor?.type).toBe("osm");
    expect(ui.inlineOsmEditor).toBe(false);
    expect(ui.closeOsmEditor()).toBe(true);
    expect(ui.editingOverlayId).toBe(OVERLAY_ID);
    expect(ui.detailVisible).toBe(true);
    expect(focus.selectedProjectId).toBe(PROJECT_ID);

    isMobile.value = false;
    ui.openOsmEditor(null);
    expect(ui.inlineOsmEditor).toBe(false);
  } finally {
    isMobile.value = originalMobile;
  }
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
  expect(ui.dockedEditor).toEqual({ type: "overlay", id: OVERLAY_ID });
  expect(ui.activeTab).toBe("explore");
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
  expect(ui.dockedEditor).toEqual({ type: "overlay", id: OVERLAY_ID });
});

test("a replacement failure after navigation shows its error", async () => {
  setActivePinia(createPinia());
  signIn();
  ingestMapOverlay();
  const ui = useUiStore();
  const toast = spyOn(ToastEventBus, "emit");
  const unsubscribe = ui.$onAction(({ name }) => {
    if (name === "openImageUpload") throw new Error("Replacement failed");
  });
  try {
    await editImage(OVERLAY_ID, "replace");
    expect(ui.editingOverlayId).toBe(OVERLAY_ID);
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
