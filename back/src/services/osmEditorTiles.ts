import { TRPCError } from "@trpc/server";
import { osmEditorTileBounds, osmEditorTileKey, type OsmEditorTile } from "@shared/osmEditorTiles";
import { findOsmFeatures } from "./osmEditor";
import type { OsmAreaWay } from "@shared/osmEditor";

type TileData = {
  ways: OsmAreaWay[];
  expires: number;
  weight: number;
};

const cache = new Map<number, TileData>();
let inFlight = new Map<number, { data: Promise<OsmAreaWay[]>; clients: Set<AbortSignal> }>();
const tileLifetimeMs = 120_000;
const cacheWeightLimit = 64_000;
let cacheWeight = 0;
let queued = 0;
let downloadQueue = Promise.resolve();

export function invalidateOsmSnappingTiles(): void {
  cache.clear();
  cacheWeight = 0;
  inFlight = new Map();
}

function deleteCachedTile(key: number): void {
  const cached = cache.get(key);
  if (!cached) return;
  cacheWeight -= cached.weight;
  cache.delete(key);
}

export async function getOsmSnappingTile(
  tile: OsmEditorTile,
  signal: AbortSignal,
): Promise<OsmAreaWay[]> {
  signal.throwIfAborted();
  const key = osmEditorTileKey(tile);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) {
    cache.delete(key);
    cache.set(key, cached);
    return cached.ways;
  }
  deleteCachedTile(key);
  const pending = inFlight.get(key);
  if (pending) {
    pending.clients.add(signal);
    return pending.data;
  }
  if (queued >= 12)
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "osmEditor.rateLimited" });

  // Leave the second OSM download slot available for opening and publishing a way.
  const requests = inFlight;
  const clients = new Set([signal]);
  queued++;
  const download = downloadQueue
    .then(async () => {
      if ([...clients].every((client) => client.aborted))
        throw new DOMException("Tile request aborted", "AbortError");
      const ways = await findOsmFeatures(osmEditorTileBounds(tile));
      const weight = ways.reduce(
        (total, { vertices, walls }) =>
          total + vertices.length + walls.reduce((owners, wall) => owners + (wall?.length ?? 0), 0),
        0,
      );
      if (requests !== inFlight || weight > cacheWeightLimit) return ways;
      cache.set(key, { ways, expires: Date.now() + tileLifetimeMs, weight });
      cacheWeight += weight;
      while (cache.size > 48 || cacheWeight > cacheWeightLimit) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        deleteCachedTile(oldest);
      }
      return ways;
    })
    .finally(() => {
      requests.delete(key);
      queued--;
    });
  inFlight.set(key, { data: download, clients });
  downloadQueue = download.then(
    () => undefined,
    () => undefined,
  );
  return download;
}
