import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { Context } from "hono";
import type { Transaction } from "../database";
import type { Quad } from "@shared/overlayValidation";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:1/test";
process.env.CORS_ORIGIN ??= "http://localhost";
process.env.COOKIE_SECRET ??= "submission-test-secret-at-least-32-characters";
const [{ db }, helpers, { submissionRouter }] = await Promise.all([
  import("../database"),
  import("../db/helpers"),
  import("./submission"),
]);

afterEach(() => mock.restore());

test("renames a pending image whose upload and thumbnail are absent from local storage", async () => {
  const projectId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const user = {
    id: crypto.randomUUID(),
    email: "author@example.com",
    username: "Author",
    role: null,
    emailVerified: true,
  };
  const filename = `123-${id.replaceAll("-", "")}.webp`;
  const caption = "New caption";
  const corners: Quad = [
    { lat: 48.85, lng: 2.35 },
    { lat: 48.85, lng: 2.351 },
    { lat: 48.851, lng: 2.351 },
    { lat: 48.851, lng: 2.35 },
  ];
  const queries = mock(async (query: string, _params: unknown[]) => {
    if (query.includes('from "projects"')) return { rows: [[projectId]] };
    if (query.includes('from "overlays"') && query.endsWith("for update")) {
      return {
        rows: [
          [id, "pending", user.id, filename, "Old caption", "map", projectId, corners, 48.85, 2.35],
        ],
      };
    }
    if (query.includes("count(*) FILTER")) return { rows: [[1, 1]] };
    if (query.includes('from "uploaded_files"')) return { rows: [[user.id]] };
    if (query.startsWith('update "overlays"')) return { rows: [[id]] };
    return { rows: [] };
  });
  const proxy = drizzle(queries);
  spyOn(helpers, "isUserBlocked").mockResolvedValue(false);
  spyOn(db, "transaction").mockImplementation(async (work) => work(proxy as Transaction));
  const caller = submissionRouter.createCaller({
    user,
    hono: new Context(new Request("http://localhost")),
  });

  const result = await caller.submit({
    projectId,
    overlays: [{ id, projectId, filename, caption, corners, changedFields: ["caption"] }],
  });

  expect(result.outcome).toEqual({ createdEntities: 0, changeRequests: 0 });
  const update = queries.mock.calls.find(([query]) => query.startsWith('update "overlays"'));
  expect(update?.[0]).not.toContain('"filename"');
  expect(update?.[0]).not.toContain('"corners"');
  expect(update?.[0]).not.toContain('"centroid"');
  expect(update?.[0]).not.toContain('"replaces_overlay_id"');
  expect(update?.[1]).toContain(caption);
  expect(queries.mock.calls.some(([query]) => query.includes('from "uploaded_files"'))).toBe(false);
});
