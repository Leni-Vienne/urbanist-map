import { beforeEach, describe, expect, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "@/stores/authStore";
import { useModerationStore } from "@/stores/moderationStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import type { PendingChangeRequest } from "@/types/index";

function activateFreshPinia(): void {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: "moderator",
    email: "moderator@example.com",
    username: "moderator",
    role: "admin",
    emailVerified: true,
  };
  useUiStore().selectTab("moderation");
}

function makeFootprintChange(overlayId: string): PendingChangeRequest {
  return {
    id: `change-${overlayId}`,
    entityType: "overlay",
    entityId: overlayId,
    fieldName: "corners",
    oldValue: null,
    newValue: null,
    changeReason: null,
    status: "pending",
    requestedBy: "user-1",
    requestedByUsername: "user",
    requestedByReportCount: 0,
    createdAt: new Date(0),
    hasConflict: false,
  };
}

function previewFollowsSelection(): void {
  const moderation = useModerationStore();
  const focusStore = useFocusStore();
  moderation.changeRequests = [makeFootprintChange("image-1"), makeFootprintChange("image-2")];

  focusStore.setSelectionTarget({ kind: "overlay", overlayId: "image-2", projectId: "project-1" });
  expect(moderation.previewState).toEqual({
    side: "current",
    change: makeFootprintChange("image-2"),
  });

  moderation.previewIntent = {
    changeId: "change-image-1",
    side: "suggested",
  };
  expect(moderation.previewState).toEqual({
    side: "current",
    change: makeFootprintChange("image-2"),
  });

  moderation.previewIntent = {
    changeId: "change-image-2",
    side: "suggested",
  };
  expect(moderation.previewState).toEqual({
    side: "suggested",
    change: makeFootprintChange("image-2"),
  });

  focusStore.setSelectionTarget(null);
  expect(moderation.previewState).toBeNull();

  focusStore.setSelectionTarget({ kind: "project", projectId: "project-1" });
  expect(moderation.previewState).toBeNull();
}

beforeEach(activateFreshPinia);
function changeRequestPreviewOwnership(): void {
  test("scopes footprint previews to the selected image", previewFollowsSelection);
  test("follows a competing request through refresh and falls back when it resolves", () => {
    const store = useModerationStore();
    const first = makeFootprintChange("image-1");
    const competing = { ...first, id: "competing" };
    store.changeRequests = [first, competing];
    useFocusStore().setSelectionTarget({
      kind: "overlay",
      overlayId: "image-1",
      projectId: "project-1",
    });
    store.previewIntent = { changeId: competing.id, side: "suggested" };
    expect(store.previewState).toEqual({ change: competing, side: "suggested" });

    const refreshed = {
      ...competing,
      newValue: [{ lat: 48, lng: 2 }],
    };
    store.changeRequests = [first, refreshed];
    expect(store.previewState?.change.newValue).toEqual(refreshed.newValue);

    store.changeRequests = [first];
    expect(store.previewState).toEqual({ change: first, side: "current" });
    store.changeRequests = [];
    expect(store.previewState).toBeNull();
  });
}

describe("change request preview ownership", changeRequestPreviewOwnership);
