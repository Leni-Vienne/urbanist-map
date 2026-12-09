import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Transaction } from "../database";

// Queries run through a PostgreSQL proxy; these tests never open a database connection.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:1/test";
process.env.CORS_ORIGIN ??= "http://localhost";
process.env.COOKIE_SECRET ??= "cleanup-test-secret-at-least-32-characters";
const [database, images, cleanup, logging] = await Promise.all([
  import("../database"),
  import("../lib/imageCleanup"),
  import("./cleanupService"),
  import("./logger"),
]);

afterEach(() => mock.restore());

const cutoff = new Date("2026-07-22T00:00:00Z");
const projectId = "11111111-1111-4111-8111-111111111111";

function stubImageRemoval(deleteSucceeds = true) {
  let removed = false;
  const proxy = drizzle(async function execute(query) {
    if (query.includes('returning "filename"')) {
      expect(query).toContain('delete from "overlays"');
      expect(query).not.toContain('"project_id"');
      if (!deleteSucceeds) throw new Error("Delete failed");
      removed = true;
      return { rows: [["rejected.webp"], ["replaced.webp"]] };
    }
    return { rows: [] };
  });
  spyOn(database.db, "delete").mockImplementation(proxy.delete.bind(proxy));
  spyOn(database.db, "transaction").mockImplementation(function transaction(work) {
    // oxlint-disable-next-line no-unsafe-type-assertion
    return work(proxy as Transaction);
  });
  return spyOn(images, "deleteImagesEverywhere").mockImplementation(async function deleteFiles() {
    expect(removed).toBe(true);
  });
}

describe("reviewed submission retention", () => {
  test("cleans up rejected and replaced images after deletion, without cascading project removal", async () => {
    const deleted = stubImageRemoval();
    await cleanup.pruneReviewedSubmissions(cutoff);
    expect(deleted.mock.calls).toEqual([["rejected.webp"], ["replaced.webp"]]);
  });

  test("keeps every file when database deletion fails", async () => {
    const deleted = stubImageRemoval(false);
    const failure = await cleanup.pruneReviewedSubmissions(cutoff).catch((error: unknown) => error);
    expect(failure).toHaveProperty("cause.message", "Delete failed");
    expect(deleted).not.toHaveBeenCalled();
  });

  test("one image cleanup failure does not prevent the remaining images from being cleaned", async () => {
    const deleted = stubImageRemoval();
    deleted.mockRejectedValueOnce(new Error("Storage unavailable"));
    const logged = spyOn(logging.logger, "error").mockImplementation(() => undefined);
    await cleanup.pruneReviewedSubmissions(cutoff);
    expect(deleted).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

test("cleanup rechecks image references after requesting the upload lock", async () => {
  const queries: string[] = [];
  const proxy = drizzle(async (query) => {
    queries.push(query);
    return { rows: query.includes(" AS claimed") ? [{ claimed: true }] : [[projectId]] };
  });
  spyOn(database.db, "transaction").mockImplementation(async (work) => work(proxy as Transaction));
  const remove = mock(async () => undefined);
  expect(await cleanup.deleteUnclaimedImage("claimed.webp", remove)).toBe(false);
  expect(queries[0]).toContain('from "uploaded_files"');
  expect(queries[0]).toContain("for update");
  expect(queries[1]?.toLowerCase()).toContain('from "overlays"');
  expect(queries[1]?.toLowerCase()).toContain('from "archived_project_images"');
  expect(remove).not.toHaveBeenCalled();
});
