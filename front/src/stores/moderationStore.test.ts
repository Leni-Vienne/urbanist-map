import { expect, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import superjson from "superjson";
import { useAuthStore } from "./authStore";
import { useUiStore } from "./uiStore";
import { useMapSessionStore } from "./mapSessionStore";
import { useModerationStore } from "./moderationStore";

test("leaving moderation invalidates its pending queue request before re-entry", async () => {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: "moderator",
    email: "moderator@example.com",
    username: "Moderator",
    role: "admin",
    emailVerified: true,
  };
  useUiStore().selectTab("moderation");
  const store = useModerationStore();

  const started = Promise.withResolvers<undefined>();
  const delayed = Promise.withResolvers<Response>();
  const originalFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () => {
        started.resolve(undefined);
        return delayed.promise;
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
  try {
    const request = store.fetchPendingSubmissions();
    await started.promise;
    useMapSessionStore().snapshot = {
      mode: "moderation",
      overlayIds: [],
    };
    useUiStore().selectTab("contribute");
    expect(useMapSessionStore().snapshot).toBeNull();
    useUiStore().selectTab("moderation");
    delayed.resolve(
      Response.json([
        {
          result: {
            data: superjson.serialize({
              projectsById: {},
              overlaysById: {},
              mapOverlays: [],
              changeRequests: [],
            }),
          },
        },
      ]),
    );
    await request;
    expect(store.isLoading).toBeFalse();
    expect(useMapSessionStore().snapshot).toBeNull();
  } finally {
    fetchSpy.mockRestore();
  }
});
