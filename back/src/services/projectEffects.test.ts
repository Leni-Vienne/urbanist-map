import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ProjectMapState } from "../db/projectMapState";

// These tests stub database execution and side effects, never opening a connection.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:1/test";
process.env.CORS_ORIGIN ??= "http://localhost";
process.env.COOKIE_SECRET ??= "project-effects-test-secret-32-characters";
const [database, indexable, tiles, explore, effects] = await Promise.all([
  import("../database"),
  import("../db/indexable"),
  import("../routes/tiles"),
  import("./explore"),
  import("./projectEffects"),
]);

afterEach(() => mock.restore());

const projectId = "11111111-1111-4111-8111-111111111111";
const oldBounds = { minLng: 2, minLat: 40, maxLng: 3, maxLat: 41 };
const newBounds = { minLng: 4, minLat: 42, maxLng: 5, maxLat: 43 };
const before: ProjectMapState = { projectIds: [projectId], bounds: [oldBounds] };

function stubEffects() {
  return {
    execute: spyOn(database.db, "execute").mockResolvedValue([newBounds]),
    indexable: spyOn(indexable, "refreshProjectIndexable").mockResolvedValue(undefined),
    tiles: spyOn(tiles, "invalidateTileBounds").mockImplementation(() => undefined),
    explore: spyOn(explore, "invalidateExploreCache").mockImplementation(() => undefined),
  };
}

describe("project post-commit effects", () => {
  test("refreshes SEO data and invalidates old and new locations", async () => {
    const calls = stubEffects();
    await effects.reconcileProjectChanges(before);
    expect(calls.indexable).toHaveBeenCalledWith(database.db, projectId);
    expect(calls.tiles).toHaveBeenCalledWith([oldBounds, newBounds]);
    expect(calls.explore).toHaveBeenCalledTimes(1);
  });

  test("a deleted project's old extent is retained without a global cache clear", async () => {
    const calls = stubEffects();
    calls.execute.mockResolvedValue([]);
    await effects.reconcileProjectChanges(before);
    expect(calls.tiles).toHaveBeenCalledWith([oldBounds]);
  });

  test("failed SEO refresh still invalidates map and Explore caches", async () => {
    const calls = stubEffects();
    spyOn(console, "error").mockImplementation(() => undefined);
    calls.indexable.mockRejectedValue(new Error("SEO refresh unavailable"));
    await effects.reconcileProjectChanges(before);
    expect(calls.indexable).toHaveBeenCalledWith(database.db, projectId);
    expect(calls.tiles).toHaveBeenCalledWith([oldBounds, newBounds]);
    expect(calls.explore).toHaveBeenCalledTimes(1);
  });

  test("a failed bounds read clears tile caches and still invalidates Explore", async () => {
    const calls = stubEffects();
    spyOn(console, "error").mockImplementation(() => undefined);
    calls.execute.mockRejectedValue(new Error("Database unavailable"));
    await effects.reconcileProjectChanges(before);
    expect(calls.tiles).toHaveBeenCalledWith(null);
    expect(calls.explore).toHaveBeenCalledTimes(1);
  });
});
