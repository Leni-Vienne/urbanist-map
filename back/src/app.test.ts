import { afterEach, expect, mock, spyOn, test } from "bun:test";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:1/test";
process.env.CORS_ORIGIN ??= "http://localhost";
process.env.COOKIE_SECRET ??= "http-app-test-secret-at-least-32-characters";
const { default: app } = await import("./app");
const { db } = await import("./database");
const { logger } = await import("./services/logger");

afterEach(() => mock.restore());

test("health checks report database readiness without logging requests", async () => {
  const query = spyOn(db, "execute")
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("offline"));
  const info = spyOn(logger, "info").mockImplementation(() => undefined);
  const error = spyOn(logger, "error").mockImplementation(() => undefined);
  const ready = await app.request("/api/health");
  expect(ready.status).toBe(200);
  expect(await ready.json()).toMatchObject({ status: "ok" });
  expect(ready.headers.get("cache-control")).toBe("no-store");

  const unavailable = await app.request("/api/health");
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toMatchObject({ status: "unavailable" });
  expect(unavailable.headers.get("cache-control")).toBe("no-store");
  expect(query).toHaveBeenCalledTimes(2);
  expect(info).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

test("the mounted tile and image routes apply their respective security headers", async () => {
  const tile = await app.request("/api/tiles/projects/0/0/0");
  expect(tile.status).toBe(204);
  expect(tile.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");

  const image = await app.request("/uploads/invalid%20file.png");
  expect(image.status).toBe(400);
  expect(image.headers.get("Cross-Origin-Resource-Policy")).toBeNull();
});

test("the mounted tRPC adapter returns an authorization error for each batched procedure", async () => {
  const response = await app.request("/trpc/osmEditor.authorization,account.exportMyData?batch=1");
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject([
    { error: { json: { data: { code: "UNAUTHORIZED", path: "osmEditor.authorization" } } } },
    { error: { json: { data: { code: "UNAUTHORIZED", path: "account.exportMyData" } } } },
  ]);
});
