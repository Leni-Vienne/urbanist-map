import { beforeEach, describe, expect, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "@/stores/authStore";
import { useModerationStore } from "@/stores/moderationStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import type { PositionChangeRequest } from "@/types/index";
import type { Quad } from "@shared/overlayValidation";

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

function footprint(lat: number): Quad {
  return [
    { lat, lng: 2 },
    { lat, lng: 2.001 },
    { lat: lat - 0.001, lng: 2.001 },
    { lat: lat - 0.001, lng: 2 },
  ];
}

function makeFootprintChange(overlayId: string): PositionChangeRequest {
  return {
    id: `change-${overlayId}`,
    entityType: "overlay",
    entityId: overlayId,
    fieldName: "corners",
    oldValue: footprint(48),
    newValue: footprint(48.001),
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
  test("an unreadable position cannot take over a valid preview", () => {
    const store = useModerationStore();
    const valid = makeFootprintChange("image-1");
    const invalid = {
      ...valid,
      id: "invalid",
      invalid: true as const,
      oldValue: null,
      newValue: null,
    };
    store.changeRequests = [invalid, valid];
    store.previewIntent = { changeId: invalid.id, side: "suggested" };
    useFocusStore().setSelectionTarget({ kind: "overlay", overlayId: "image-1", projectId: "p" });
    expect(store.previewState).toEqual({ change: valid, side: "current" });
    store.changeRequests = [invalid];
    expect(store.previewState).toBeNull();
  });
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
      newValue: footprint(48.002),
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
