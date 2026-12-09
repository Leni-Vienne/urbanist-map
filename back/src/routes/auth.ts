import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { auth } from "../lib/auth";
import { resolveSessionUser } from "../lib/currentUser";
import { osmProvider, osmSandbox } from "../lib/osmServer";
import { db } from "../database";
import { config } from "../db/schema";
import type { AppEnv } from "../lib/types";

export const authApp = new Hono<AppEnv>();
authApp.post("/api/auth/sign-in/social", function signIn(c) {
  return auth.handler(c.req.raw);
});
authApp.get(`/api/auth/callback/${osmProvider}`, function osmCallback(c) {
  return auth.handler(c.req.raw);
});
authApp.post("/api/auth/sign-out", function signOut(c) {
  return auth.handler(c.req.raw);
});
authApp.all("/api/auth/*", function unknownAuthRoute(c) {
  return c.notFound();
});

// Application profile and site configuration, separate from the auth protocol.
authApp.get("/api/check-session", async (c) => {
  const user = await resolveSessionUser(c);
  const [settings] = await db
    .select({ infoMessage: config.infoMessage })
    .from(config)
    .where(eq(config.id, 1));
  return c.json({ user, infoMessage: settings?.infoMessage ?? null, osmSandbox });
});
