import { Hono } from "hono";
import { tilesSqlClientLowZoom, tilesSqlClientHighZoom } from "../database";
import type { TileBounds } from "../db/projectMapState";

// The startup cache covers zoom levels 4 through 6.
// The cache for zoom levels 7 through 10 is bounded by tile count and total bytes.
const LOW_ZOOM_MAX = 6;
const MIN_PROJECT_ZOOM = 4;
const HIGH_ZOOM_MAX = 10;
const LOW_ZOOM_CACHE_MAX = 8000; // > 5376 (count of all z4-z6 tiles), so nothing ever evicts
const HIGH_ZOOM_CACHE_MAX_ENTRIES = 12_000;
const HIGH_ZOOM_CACHE_MAX_BYTES = 256 * 1024 * 1024;

type TileData = Uint8Array<ArrayBuffer> | null;

function entryBytes(tile: TileData): number {
  return tile?.byteLength ?? 0;
}

function parseTileCoordinate(value: string): number {
  return /^\d+$/.test(value) ? Number(value) : Number.NaN;
}

function lngLatToTileXY(lng: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, Math.max(0, Math.min(n - 1, y))];
}

// Minimum geometry_size_m to show a shape at a given zoom level.
// NULL means show all shapes (no size gate).
// Passed as $4 to the tile query so the planner can use partial GIST indexes.
function shapesMinSizeM(z: number): number | null {
  if (z >= 13) return null;
  if (z >= 12) return 50;
  if (z >= 11) return 100;
  if (z >= 10) return 200;
  if (z >= 9) return 500;
  if (z >= 8) return 1000;
  if (z >= 7) return 10_000;
  if (z >= 5) return 50_000;
  return 100_000; // z4
}

// Production runs the bundle beside the mounted routes directory.
const tileSqlPath =
  process.env.NODE_ENV === "development"
    ? `${process.cwd()}/back/src/routes/tiles.sql`
    : "/home/bun/app/routes/tiles.sql";

function getCachedTile(cache: Map<string, TileData>, key: string): TileData | undefined {
  const val = cache.get(key);
  if (val === undefined) return undefined;
  // Promote to end (most recently used)
  cache.delete(key);
  cache.set(key, val);
  return val;
}

// Map insertion order = LRU order (oldest first). null = empty tile (204), Uint8Array = tile data.
const lowZoomCache = new Map<string, TileData>();
const highZoomCache = new Map<string, TileData>();

// In-flight tile generations, keyed by `${z}/${x}/${y}`. Concurrent requests for the same uncached
// tile share one promise so the expensive query runs once.
const inFlightTiles = new Map<string, Promise<TileData>>();
let cacheRevision = 0;

// Summed bytes of highZoomCache entries (null entries count as 0).
// Must be kept in sync by routing all writes/deletes through the helpers below.
let highZoomCacheBytes = 0;

function cacheForZoom(z: number): Map<string, TileData> {
  return z <= LOW_ZOOM_MAX ? lowZoomCache : highZoomCache;
}

function deleteCachedTile(cache: Map<string, TileData>, key: string) {
  const val = cache.get(key);
  if (val === undefined) return;
  if (cache === highZoomCache) highZoomCacheBytes -= entryBytes(val);
  cache.delete(key);
}

function clearCachedTiles() {
  lowZoomCache.clear();
  highZoomCache.clear();
  highZoomCacheBytes = 0;
}

// Include neighboring tiles for features clipped with an MVT buffer.
// Return false when the range is too large for selective eviction.
function evictTilesAtBounds({ minLng, minLat, maxLng, maxLat }: TileBounds): boolean {
  for (let z = MIN_PROJECT_ZOOM; z <= HIGH_ZOOM_MAX; z += 1) {
    const n = 2 ** z;
    const [xA, yA] = lngLatToTileXY(minLng, minLat, z);
    const [xB, yB] = lngLatToTileXY(maxLng, maxLat, z);
    const xMin = Math.max(0, Math.min(xA, xB) - 1);
    const xMax = Math.min(n - 1, Math.max(xA, xB) + 1);
    const yMin = Math.max(0, Math.min(yA, yB) - 1);
    const yMax = Math.min(n - 1, Math.max(yA, yB) + 1);
    if ((xMax - xMin + 1) * (yMax - yMin + 1) > 256) return false;
    const cache = cacheForZoom(z);
    for (let x = xMin; x <= xMax; x += 1) {
      for (let y = yMin; y <= yMax; y += 1) {
        deleteCachedTile(cache, `${z}/${x}/${y}`);
      }
    }
  }
  return true;
}

function setCachedTile(cache: Map<string, TileData>, key: string, val: TileData) {
  deleteCachedTile(cache, key);
  if (cache === highZoomCache) {
    // Evict oldest entries until both the entry-count and byte budgets fit the new entry.
    while (
      cache.size >= HIGH_ZOOM_CACHE_MAX_ENTRIES ||
      highZoomCacheBytes + entryBytes(val) > HIGH_ZOOM_CACHE_MAX_BYTES
    ) {
      const firstKey = cache.keys().next().value;
      if (firstKey === undefined) break;
      deleteCachedTile(cache, firstKey);
    }
    highZoomCacheBytes += entryBytes(val);
  } else if (cache.size >= LOW_ZOOM_CACHE_MAX) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, val);
}

// Runs the tile query against the zoom-appropriate pool. Returns the MVT bytes, or null for an
// empty tile. The DB Buffer is copied once into a standalone Uint8Array: the Buffer may be a view
// into a larger pooled ArrayBuffer, so copying both detaches it (the cache retains only the tile's
// bytes) and yields a value that can be served directly on every subsequent cache hit.
async function generateTile(z: number, x: number, y: number): Promise<TileData> {
  const client = z <= LOW_ZOOM_MAX ? tilesSqlClientLowZoom : tilesSqlClientHighZoom;
  const [row] = await client.file<{ tile: Buffer }[]>(tileSqlPath, [z, x, y, shapesMinSizeM(z)]);
  const rawTile = row?.tile;
  return Buffer.isBuffer(rawTile) && rawTile.length > 0 ? new Uint8Array(rawTile) : null;
}

async function getTile(z: number, x: number, y: number): Promise<TileData> {
  const cacheKey = `${z}/${x}/${y}`;
  const cache = z <= HIGH_ZOOM_MAX ? cacheForZoom(z) : undefined;
  const cached = cache && getCachedTile(cache, cacheKey);
  if (cached !== undefined) return cached;

  // Concurrent misses share the query and its cache write.
  const existing = inFlightTiles.get(cacheKey);
  if (existing !== undefined) return existing;

  const revision = cacheRevision;
  const promise = (async () => {
    const data = await generateTile(z, x, y);
    // A query started before invalidation must not repopulate the cache with stale bytes.
    if (cache && revision === cacheRevision) setCachedTile(cache, cacheKey, data);
    return data;
  })().finally(() => {
    if (inFlightTiles.get(cacheKey) === promise) inFlightTiles.delete(cacheKey);
  });

  inFlightTiles.set(cacheKey, promise);
  return promise;
}

// Pre-generate z4-z6 with bounded concurrency on the low-zoom pool.
export async function warmLowZoomTileCache(): Promise<void> {
  const started = Date.now();
  const coords: [number, number, number][] = [];
  for (let z = MIN_PROJECT_ZOOM; z <= LOW_ZOOM_MAX; z += 1) {
    const n = 2 ** z;
    for (let x = 0; x < n; x += 1) {
      for (let y = 0; y < n; y += 1) coords.push([z, x, y]);
    }
  }
  console.log(`Warming ${coords.length} low-zoom tiles...`);

  let next = 0;
  let warmed = 0;
  async function worker(): Promise<void> {
    while (next < coords.length) {
      const coord = coords[next];
      next += 1;
      if (coord === undefined) continue;
      const [z, x, y] = coord;
      try {
        const revision = cacheRevision;
        const tile = await generateTile(z, x, y);
        if (revision === cacheRevision) setCachedTile(lowZoomCache, `${z}/${x}/${y}`, tile);
        warmed += 1;
      } catch (error) {
        console.error(`Tile cache warm failed for ${z}/${x}/${y}:`, error);
      }
    }
  }

  const workers: Promise<void>[] = [];
  for (let i = 0; i < 3; i += 1) workers.push(worker());
  await Promise.all(workers);
  console.log(`Warmed ${warmed}/${coords.length} low-zoom tiles in ${Date.now() - started}ms`);
}

export const tilesApp = new Hono().get("/projects/:z/:x/:y", async (c) => {
  try {
    const z = parseTileCoordinate(c.req.param("z"));
    const x = parseTileCoordinate(c.req.param("x"));
    const y = parseTileCoordinate(c.req.param("y"));

    if (
      ![z, x, y].every((value) => Number.isInteger(value) && value >= 0) ||
      z > 22 ||
      x >= 2 ** z ||
      y >= 2 ** z
    ) {
      return c.json({ error: "Invalid tile coordinates" }, 400);
    }

    if (z < MIN_PROJECT_ZOOM) return new Response(null, { status: 204 });

    const tileData = await getTile(z, x, y);
    if (tileData === null) {
      // Return empty 204 No Content for empty tiles (standard for MVT)
      return new Response(null, { status: 204 });
    }

    return tileResponse(tileData, z);
  } catch (error) {
    // SQLSTATE 57014 = query_canceled, raised by Postgres when statement_timeout fires.
    const isTimeout =
      typeof error === "object" && error !== null && "code" in error && error.code === "57014";
    if (isTimeout) {
      console.error(
        `MVT tile statement_timeout hit for ${c.req.param("z")}/${c.req.param("x")}/${c.req.param("y")}`,
      );
    } else {
      console.error("Error generating MVT tile:", error);
    }
    return Response.json(
      { error: "Failed to generate MVT tile" },
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
});

function tileResponse(tileData: Uint8Array<ArrayBuffer>, z: number): Response {
  const cacheControl = z <= LOW_ZOOM_MAX ? "public, max-age=86400" : "public, max-age=3600";
  return new Response(tileData, {
    headers: {
      "Content-Type": "application/vnd.mapbox-vector-tile",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": cacheControl,
    },
  });
}

// null means the post-commit spatial read failed; an empty list means no public geometry.
// Callers pass captured bounds, so deletion never requires looking up a row that is gone.
export function invalidateTileBounds(bounds: readonly TileBounds[] | null): void {
  if (bounds?.length === 0) return;
  cacheRevision += 1;
  inFlightTiles.clear();

  if (bounds === null) {
    clearCachedTiles();
    return;
  }
  for (const bbox of bounds) {
    const { minLng, minLat, maxLng, maxLat } = bbox;
    if (![minLng, minLat, maxLng, maxLat].every(Number.isFinite) || !evictTilesAtBounds(bbox)) {
      clearCachedTiles();
      return;
    }
  }
}
