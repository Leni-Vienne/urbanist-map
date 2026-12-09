import { betterAuth, APIError, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { genericOAuth } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { db } from "../database";
import { users, oauthAccounts, sessions, authVerifications } from "../db/schema";
import { config } from "../config";
import { isAllowedCorsOrigin } from "./corsConfig";
import { osmProvider, osmSandbox, osmWebsite } from "./osmServer";
import { SYNTHETIC_EMAIL_DOMAIN } from "@shared/types";

const frontendURL = process.env.FRONTEND_URL ?? "http://127.0.0.1:5173";

function getAuthBaseURL(): BetterAuthOptions["baseURL"] {
  const apiURL = process.env.VITE_API_BASE_URL;
  if (apiURL) return apiURL;
  if (process.env.NODE_ENV !== "development") return frontendURL;

  const frontend = new URL(frontendURL);
  if (
    frontend.protocol !== "http:" ||
    (frontend.hostname !== "localhost" && frontend.hostname !== "127.0.0.1")
  ) {
    return frontendURL;
  }

  const port = frontend.port ? `:${frontend.port}` : "";
  return {
    allowedHosts: [`localhost${port}`, `127.0.0.1${port}`],
    protocol: "http",
    fallback: frontendURL,
  };
}

export const auth = betterAuth({
  appName: "Urbanist Map",
  baseURL: getAuthBaseURL(),
  secret: config.COOKIE_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: users,
      account: oauthAccounts,
      session: sessions,
      verification: authVerifications,
    },
    transaction: true,
  }),
  trustedOrigins(request) {
    const origin = request?.headers.get("origin");
    return origin && isAllowedCorsOrigin(origin) ? [frontendURL, origin] : [frontendURL];
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/social": { window: 60, max: 10 },
    },
  },
  advanced: {
    cookiePrefix: osmSandbox ? "urbanist-osm-sandbox" : undefined,
    database: { generateId: () => crypto.randomUUID() },
    defaultCookieAttributes: {
      httpOnly: true,
      secure: process.env.NODE_ENV !== "development",
      sameSite: process.env.NODE_ENV === "development" ? "lax" : "none",
    },
    ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
  },
  user: { fields: { name: "username" } },
  session: {
    expiresIn: 30 * 24 * 60 * 60,
    disableSessionRefresh: true,
    cookieCache: { enabled: false },
  },
  account: {
    fields: { providerId: "provider", accountId: "providerAccountId" },
    encryptOAuthTokens: true,
    storeStateStrategy: "database",
    accountLinking: { enabled: false },
  },
  onAPIError: { errorURL: `${frontendURL}/` },
  plugins: [
    genericOAuth({
      config: [
        {
          providerId: osmProvider,
          clientId:
            (osmSandbox ? process.env.OSM_SANDBOX_CLIENT_ID : process.env.OSM_CLIENT_ID) ?? "",
          clientSecret: osmSandbox
            ? process.env.OSM_SANDBOX_CLIENT_SECRET
            : process.env.OSM_CLIENT_SECRET,
          authorizationUrl: `${osmWebsite}/oauth2/authorize`,
          tokenUrl: `${osmWebsite}/oauth2/token`,
          userInfoUrl: `${osmWebsite}/oauth2/userinfo`,
          scopes: ["openid", "write_api"],
          pkce: true,
          accountSubject: ({ profile }) => String(profile.sub),
          mapProfileToUser(profile) {
            if (typeof profile.sub !== "string" || !/^\d+$/.test(profile.sub)) {
              throw new APIError("BAD_REQUEST", { message: "Invalid OSM identity" });
            }
            return {
              name:
                typeof profile.preferred_username === "string"
                  ? profile.preferred_username
                  : `osm_${profile.sub}`,
              email: `${osmProvider}-${profile.sub}@${SYNTHETIC_EMAIL_DOMAIN}`,
              emailVerified: true,
            };
          },
        },
      ],
    }),
  ],
  databaseHooks: {
    user: {
      create: {
        async before(user) {
          const [existing] = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.username, user.name));
          if (!existing) return;
          // Display names remain unique; provider identity is always the stable subject.
          // Better Auth accepts both no return (keep the user) and a patch (change it).
          // oxlint-disable-next-line typescript/consistent-return
          return {
            data: {
              ...user,
              name: `${user.name.slice(0, 40)}-${crypto.randomUUID().slice(0, 8)}`,
            },
          };
        },
      },
    },
    session: {
      create: {
        async before(session) {
          const [user] = await db
            .select({ banned: users.banned })
            .from(users)
            .where(eq(users.id, session.userId));
          if (!user || user.banned)
            throw new APIError("FORBIDDEN", {
              code: "USER_BANNED",
              message: "This Urbanist Map account is blocked.",
            });
        },
      },
    },
  },
});

export async function deleteUserSessions(userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}
