import app from "./app";
import { config } from "./config";
import { osmApi, osmSandbox } from "./lib/osmServer";
import { generateMissingThumbnails } from "./lib/startup";
import { warmLowZoomTileCache } from "./routes/tiles";
import { startCleanupJob } from "./services/cleanupService";
import { logger } from "./services/logger";

logger.info(
  {
    event: "server_startup",
    env: process.env.COMPOSE_PROJECT_NAME ?? "source",
    osmSandbox,
    osmApi,
  },
  osmSandbox ? "OpenStreetMap sandbox mode" : "OpenStreetMap live mode",
);

// Generate missing thumbnails on startup
// This runs asynchronously and doesn't block server startup
generateMissingThumbnails().catch((error: unknown) => {
  console.error("Failed to generate missing thumbnails:", error);
});

// Pre-warm the z4-z6 tile cache at startup.
// Runs on any deployed env (preview + production). Skipped in local dev by default (hot reloads
// would re-run it on every reload); enable with WARM_TILE_CACHE=true to test locally.
if (process.env.NODE_ENV !== "development" || process.env.WARM_TILE_CACHE === "true") {
  warmLowZoomTileCache().catch((error: unknown) => {
    console.error("Failed to warm low-zoom tile cache:", error);
  });
}

startCleanupJob();

export type { AppRouter } from "./routes";

export default {
  port: config.PORT,
  idleTimeout: 60, // because tile generation for low zoom level on server start can be very slow
  fetch: app.fetch,
};
