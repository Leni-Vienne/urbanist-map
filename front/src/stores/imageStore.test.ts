import { beforeEach, describe, expect, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "./authStore";
import { useImageStore } from "./imageStore";
import type { PendingChangeRequest } from "@/types/index";
import type { Quad } from "@shared/overlayValidation";

const corners: Quad = [
  { lat: 48, lng: 2 },
  { lat: 48, lng: 2.001 },
  { lat: 47.999, lng: 2.001 },
  { lat: 47.999, lng: 2 },
];

function user(id: string) {
  return {
    id,
    email: `${id}@example.com`,
    username: id,
    role: null,
    emailVerified: true,
  };
}

function overlay(id: string, version: number, caption: string) {
  return {
    id,
    kind: "map" as const,
    placement: { corners: null, detail: false },
    version,
    filename: `${id}.webp`,
    caption,
    projectId: "project-1",
    authorId: "author",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    status: "approved" as const,
  };
}

function request(
  id: string,
  ...[fieldName, newValue]: ["caption", string | null] | ["corners", Quad]
): PendingChangeRequest {
  return {
    id,
    entityId: "a",
    entityType: "overlay",
    ...(fieldName === "corners"
      ? { fieldName, oldValue: corners, newValue }
      : { fieldName, oldValue: null, newValue }),
    changeReason: null,
    status: "pending",
    requestedBy: "user-1",
    requestedByUsername: "user",
    requestedByReportCount: 0,
    createdAt: new Date(0),
    hasConflict: false,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
});

describe("server record merge", () => {
  test("a lower version never downgrades a record", () => {
    const store = useImageStore();
    store.ingest(overlay("a", 2, "v2"));
    store.ingest(overlay("a", 1, "v1"));
    expect(store.getServerOverlay("a")?.caption).toBe("v2");
  });

  test("a higher version replaces data but keeps ownership fields the payload omits", () => {
    const store = useImageStore();
    store.ingest(overlay("a", 1, "v1"));
    const {
      authorId: _author,
      createdAt: _created,
      updatedAt: _updated,
      ...thin
    } = overlay("a", 2, "v2");
    store.ingest(thin);
    expect(store.getServerOverlay("a")).toMatchObject({
      caption: "v2",
      version: 2,
      authorId: "author",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
  });

  test("a same-version summary refreshes its fields and preserves detail", () => {
    const store = useImageStore();
    const detail = {
      ...overlay("a", 2, "Detailed caption"),
      placement: { corners, detail: true },
      authorUsername: "Author",
      authorApprovedCount: 1,
      replacesOverlayId: "removed-image",
    };
    store.ingest(detail);
    store.ingest({
      ...overlay("a", 2, "Summary caption"),
      projectId: "other-project",
      authorApprovedCount: 2,
      replacesOverlayId: null,
    });
    expect(store.getServerOverlay("a")).toEqual({
      ...detail,
      authorApprovedCount: 2,
      replacesOverlayId: null,
    });
  });

  test.each(["cached", "uncached"])(
    "a confirmed deletion blocks late payloads for a %s id",
    (state) => {
      const store = useImageStore();
      if (state === "cached") store.ingest(overlay("a", 1, "v1"));
      store.removeImage("a", true);
      store.ingest(overlay("a", 9, "late"));
      expect(store.getImage("a")).toBeNull();
      expect(store.getServerOverlay("a")).toBeUndefined();
      expect(store.mapImageIds).not.toContain("a");
    },
  );

  test("renders use the same version and deletion rules without becoming map images", () => {
    const store = useImageStore();
    const render = {
      kind: "render" as const,
      id: "render",
      projectId: "project-1",
      filename: "render.webp",
      status: "approved" as const,
      version: 2,
    };
    store.ingest(render);
    store.ingest({ ...render, status: "pending", version: 1 });
    expect(store.getRender(render.id)).toEqual(render);
    expect(store.getImage(render.id)).toEqual(render);
    expect(store.getServerOverlay(render.id)).toBeUndefined();
    expect(store.mapImageIds).toEqual([]);
    store.removeImage(render.id, true);
    store.ingest({ ...render, version: 3 });
    expect(store.getRender(render.id)).toBeUndefined();
  });

  test("an equal-version read clears an author id deleted on the server", () => {
    const store = useImageStore();
    store.ingest(overlay("a", 1, "v1"));
    store.ingest({ ...overlay("a", 1, "v1"), authorId: null, updatedAt: new Date(1) });
    expect(store.getServerOverlay("a")?.authorId).toBeNull();
  });

  test("an older equal-version read cannot revive stale metadata", () => {
    const store = useImageStore();
    store.ingest({ ...overlay("a", 1, "new"), replacesOverlayId: null, updatedAt: new Date(2) });
    store.ingest({ ...overlay("a", 1, "old"), replacesOverlayId: "stale", updatedAt: new Date(1) });
    expect(store.getServerOverlay("a")?.replacesOverlayId).toBeNull();
    expect(store.getServerOverlay("a")?.caption).toBe("new");
  });

  test("removing an unconfirmed record frees the id", () => {
    const store = useImageStore();
    store.ingest(overlay("a", 1, "v1"));
    store.removeImage("a", false);
    expect(store.getServerOverlay("a")).toBeUndefined();
    expect(store.mapImageIds).not.toContain("a");
  });
});

describe("own request snapshots", () => {
  test("an older read cannot replace a newer snapshot", () => {
    const store = useImageStore();
    const first = request("caption-1", "caption", "First");
    const second = request("caption-2", "caption", "Second");
    const order = store.beginOwnRequestRead();
    store.applyOwnRequests("a", [first], order);
    store.applyOwnRequests("a", [second], order - 1);
    expect(store.getOwnRequestsForImage("a")).toEqual([first]);
    store.applyOwnRequests("a", [second], store.beginOwnRequestRead());
    expect(store.getOwnRequestsForImage("a")).toEqual([second]);
  });

  test("a contribution snapshot drops requests for images it no longer contains", () => {
    const store = useImageStore();
    const order = store.beginOwnRequestRead();
    store.applyOwnRequests("a", [request("a-1", "caption", "A")], order);
    store.applyOwnRequests("b", [request("b-1", "caption", "B")], order);
    store.finishContributionSnapshot(new Set(["a"]), order);
    expect(store.getOwnRequestsForImage("a")).toBeDefined();
    expect(store.getOwnRequestsForImage("b")).toBeUndefined();
  });

  test("the proposal is rebuilt from pending requests only", () => {
    const store = useImageStore();
    store.applyOwnRequests("a", [request("corners", "corners", corners)]);
    expect(store.getOwnProposal("a")).toEqual({ corners });
    expect(store.proposedPlacementIds).toContain("a");

    store.applyOwnRequests("a", [
      { ...request("corners", "corners", corners), status: "conflicted" },
    ]);
    expect(store.getOwnProposal("a")).toBeUndefined();
    expect(store.proposedPlacementIds).not.toContain("a");
  });

  test("withdrawing one request keeps the others", () => {
    const store = useImageStore();
    const caption = request("caption", "caption", "New");
    const placement = request("corners", "corners", corners);
    store.applyOwnRequests("a", [caption, placement]);
    store.removeOwnRequests([caption.id]);
    expect(store.getOwnRequestsForImage("a")).toEqual([placement]);
    expect(store.getOwnProposal("a")).toEqual({ corners });
  });
});

describe("account changes", () => {
  test("switching accounts clears requests and non-approved records, keeping published ones", () => {
    const auth = useAuthStore();
    auth.user = user("user-1");
    const store = useImageStore();
    store.ingest({ ...overlay("approved", 1, "published") });
    store.ingest({ ...overlay("pending", 1, "pending"), status: "pending" });
    const render = {
      kind: "render" as const,
      id: "render",
      projectId: "project-1",
      filename: "render.webp",
      status: "pending" as const,
      version: 1,
    };
    store.ingest(render);
    store.ingest({ ...render, id: "published-render", status: "approved" });
    store.applyOwnRequests("approved", [request("caption", "caption", "mine")]);

    auth.user = user("user-2");

    expect(store.getServerOverlay("approved")).toBeDefined();
    expect(store.getServerOverlay("pending")).toBeUndefined();
    expect(store.getRender(render.id)).toBeUndefined();
    expect(store.getRender("published-render")).toBeDefined();
    expect(store.getOwnRequestsForImage("approved")).toBeUndefined();
  });

  test("clearing the store drops records and requests", () => {
    const store = useImageStore();
    store.ingest(overlay("a", 1, "v1"));
    store.applyOwnRequests("a", [request("caption", "caption", "New")]);
    store.clearAllState();
    expect(store.mapImageIds).toEqual([]);
    expect(store.getOwnRequestsForImage("a")).toBeUndefined();
  });
});
