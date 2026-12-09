import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "./authStore";
import type { AuthUser } from "@shared/types/auth";

const originalFetch = globalThis.fetch;
const user: AuthUser = {
  id: "user-1",
  email: "osm-1@example.com",
  username: "User",
  role: "user",
  emailVerified: true,
};

afterEach(function restoreMocks() {
  mock.restore();
});

test("worldwide image moderation requires an explicit role", () => {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  auth.user = user;
  expect(auth.isModerator).toBeFalse();
  auth.user = { ...user, role: "image_moderator" };
  expect(auth.isModerator).toBeTrue();
  expect(auth.isAdmin).toBeFalse();
  auth.user = { ...user, role: "admin" };
  expect(auth.isModerator).toBeTrue();
});

test("a failed session check stops OpenStreetMap sign-in before requesting OAuth", async () => {
  setActivePinia(createPinia());
  spyOn(console, "error").mockImplementation(() => {});
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => new Response(null, { status: 503 }), originalFetch),
  );
  const auth = useAuthStore();
  expect(await auth.signInWithOpenStreetMap(new URL("http://localhost/"))).toBe("failed");
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(String(fetchSpy.mock.calls[0]?.[0])).toEndWith("/api/check-session");
});

test("a session response started before sign-out cannot restore the old user", async function staleSession() {
  setActivePinia(createPinia());
  const session = Promise.withResolvers<Response>();
  const logout = Promise.withResolvers<Response>();
  const fetchSpy = spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      Object.assign(function oldSession() {
        return session.promise;
      }, originalFetch),
    )
    .mockImplementationOnce(
      Object.assign(function signOut() {
        return logout.promise;
      }, originalFetch),
    )
    .mockImplementation(
      Object.assign(async function signedOutSession() {
        return Response.json({ user: null, infoMessage: null, osmSandbox: false });
      }, originalFetch),
    );
  const auth = useAuthStore();
  const loading = auth.initialize();
  const signOut = auth.signOut();
  session.resolve(Response.json({ user, infoMessage: null, osmSandbox: false }));
  logout.resolve(Response.json({ success: true }));
  await Promise.all([loading, signOut]);
  expect(auth.user).toBeNull();
  expect(String(fetchSpy.mock.calls[1]?.[0])).toEndWith("/api/auth/sign-out");
});

test("a guest session snapshot expires when the user becomes known", () => {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  const guestSession = auth.currentSession();
  expect(guestSession.isCurrent()).toBeTrue();

  auth.user = user;
  expect(guestSession.isCurrent()).toBeFalse();
  expect(auth.currentSession().isCurrent()).toBeTrue();
});

test("a failed sign-out restores the account if the session is still active", async function failedSignOut() {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  auth.user = user;
  const session = auth.currentSession();
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async function request(url: RequestInfo | URL) {
      if (String(url).endsWith("/api/auth/sign-out")) {
        return Response.json({ message: "Sign-out failed" }, { status: 500 });
      }
      return Response.json({ user, infoMessage: null, osmSandbox: false });
    }, originalFetch),
  );

  const result = await auth.signOut();
  expect(result.success).toBeFalse();
  expect(auth.user).toEqual(user);
  expect(session.isCurrent()).toBeFalse();
});
