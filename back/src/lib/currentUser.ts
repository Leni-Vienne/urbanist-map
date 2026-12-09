import type { Context } from "hono";
import { and, eq, exists } from "drizzle-orm";
import { auth, deleteUserSessions } from "./auth";
import { db } from "../database";
import { oauthAccounts, users } from "../db/schema";
import { osmProvider } from "./osmServer";
import type { AppEnv, SessionUser } from "./types";

// Better Auth validates the session; application capabilities always come from
// the current user row so bans and moderation changes take effect immediately.
export async function resolveSessionUser<E extends AppEnv>(
  c: Context<E>,
): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return null;

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      username: users.username,
      role: users.role,
      emailVerified: users.emailVerified,
      banned: users.banned,
    })
    .from(users)
    .where(
      and(
        eq(users.id, session.user.id),
        exists(
          db
            .select({ id: oauthAccounts.id })
            .from(oauthAccounts)
            .where(
              and(eq(oauthAccounts.userId, users.id), eq(oauthAccounts.provider, osmProvider)),
            ),
        ),
      ),
    );
  if (!user) return null;
  if (user.banned) {
    await deleteUserSessions(session.user.id);
    return null;
  }
  const { banned: _banned, ...currentUser } = user;
  c.set("user", currentUser);
  return currentUser;
}
