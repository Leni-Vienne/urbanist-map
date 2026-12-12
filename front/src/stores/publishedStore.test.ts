import { afterEach, beforeEach, expect, spyOn, test, mock } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { usePublishedStore } from "./publishedStore";
import { useAuthStore } from "./authStore";
import { useContributionStore } from "./contributionStore";
import { useOverlayStore } from "./overlayStore";
import type { PublishedImage } from "@/types";

const render = {
  kind: "render",
  id: "image",
  projectId: "project",
  filename: "example.webp",
  version: 1,
  status: "approved",
} satisfies PublishedImage;

function response(...images: PublishedImage[]) {
  return Response.json([{ result: { data: { json: images } } }]);
}

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => mock.restore());

test.each([
  { change: "replacement", next: [{ ...render, id: "replacement" }], retired: [render.id] },
  { change: "deletion", next: [], retired: [render.id] },
  { change: "equal-version update", next: [{ ...render, filename: "new.webp" }], retired: [] },
])("a delayed snapshot cannot undo a $change", async ({ next, retired }) => {
  const store = usePublishedStore();
  store.snapshot = [render];
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<Response>();
  spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      Object.assign(
        () => {
          started.resolve();
          return delayed.promise;
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    )
    .mockResolvedValueOnce(response(...next));
  const old = store.refresh();
  await started.promise;
  const fresh = store.refresh(retired);
  expect(store.byId.has(render.id)).toBe(retired.length === 0);
  await fresh;
  delayed.resolve(response(render));
  await old;
  expect(store.snapshot).toEqual(next);
  expect(store.gallery.get(render.projectId)?.render).toEqual(next[0]);
});

test("shared public reads survive initial authentication and retry a failed refresh", async () => {
  const store = usePublishedStore();
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response(render))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(response());
  spyOn(console, "error").mockImplementation(() => undefined);
  const loaded = Promise.all([store.ensureLoaded(), store.ensureLoaded()]);
  useAuthStore().user = {
    id: "user",
    role: null,
    email: "test@example.com",
    username: "test",
    emailVerified: true,
  };
  await loaded;
  expect(fetch).toHaveBeenCalledTimes(1);
  await store.refresh();
  expect(store.failed).toBeTrue();
  expect(store.snapshot).toEqual([render]);
  await store.ensureLoaded();
  expect(store.snapshot).toEqual([]);
  expect(store.failed).toBeFalse();
});

test("switching accounts preserves public records and drops personal rows and uploads", () => {
  const auth = useAuthStore();
  auth.user = {
    id: "one",
    role: null,
    email: "test@example.com",
    username: "test",
    emailVerified: true,
  };
  const published = usePublishedStore();
  published.snapshot = [render];
  const contributions = useContributionStore();
  const pending = {
    ...render,
    status: "pending" as const,
    id: "private",
    authorId: "one",
    createdAt: new Date(),
    updatedAt: new Date(),
    rejectionReason: null,
  };
  contributions.applyImageUpdates({ private: pending });
  const drafts = useOverlayStore();
  drafts.setStagedRender("p", { file: new File(["a"], "image.jpg"), previewUrl: "private" });
  auth.user = { ...auth.user, id: "two" };
  expect(contributions.entries).toEqual([]);
  expect(drafts.stagedRenders.size).toBe(0);
  expect(published.snapshot).toEqual([render]);
});
