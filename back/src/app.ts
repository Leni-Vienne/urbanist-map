import { sql } from "drizzle-orm";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { trpcServer } from "@hono/trpc-server";
import { secureHeaders } from "hono/secure-headers";
import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import { appRouter } from "./routes";
import { db } from "./database";
import { tilesApp } from "./routes/tiles";
import { devApp } from "./routes/dev";
import { seoApp } from "./routes/seo";
import { authApp } from "./routes/auth";
import { uploadsApp } from "./routes/uploads";
import { isAllowedCorsOrigin } from "./lib/corsConfig";
import type { AppEnv } from "./lib/types";
import { resolveSessionUser } from "./lib/currentUser";
import { requestLogger } from "./middleware/requestLogger";
import { logger } from "./services/logger";

const app = new Hono<AppEnv>();

app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return null;

      if (process.env.NODE_ENV === "development") {
        return origin; // Allow all origins in development
      }

      return isAllowedCorsOrigin(origin) ? origin : null;
    },
    credentials: true,
  }),
);

const applySecureHeaders: MiddlewareHandler<AppEnv> = secureHeaders();
app.use("*", (c: Context<AppEnv, string>, next) => {
  if (c.req.path.startsWith("/uploads/")) {
    // Skip secureHeaders for uploads to allow custom CORS/CORP headers
    return next();
  }
  return applySecureHeaders(c, next);
});

// Grafana alerts on missing successful heartbeats. Keep failures out of the request logger.
app.get("/api/health", async (c) => {
  c.header("Cache-Control", "no-store");
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    return c.json({ status: "unavailable" }, 503);
  }
  const timestamp = new Date().toISOString();
  logger.info(
    {
      method: "GET",
      path: "/api/health",
      status: 200,
      timestamp,
    },
    "Health check",
  );

  return c.json({ status: "ok", timestamp });
});

// Request logging for everything past the health check, including the cookie-free tile and SEO
// routes below. Authenticated routes attach the current user for logging.
app.use("*", requestLogger);

// Public tile endpoints do not resolve authentication.
app.route("/api/tiles", tilesApp);

if (process.env.NODE_ENV === "development") app.route("/api/dev", devApp);

// Public SEO endpoints (project metadata + sitemap) do not resolve authentication.
app.route("/", seoApp);

app.route("/", authApp);

if (process.env.NODE_ENV === "development") app.use("/trpc/osmEditor.snappingTile", compress());

// tRPC routes
app.use(
  "/trpc/*",
  trpcServer({
    router: appRouter,
    async createContext(_opts: FetchCreateContextFnOptions, c: Context<AppEnv>) {
      return {
        user: await resolveSessionUser(c),
        hono: c,
      };
    },
  }),
);

// Image routes resolve authentication only when an operation needs it.
app.route("/", uploadsApp);

export default app;
