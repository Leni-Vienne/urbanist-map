import { osmEditorTileKey, type OsmEditorTile } from "@shared/osmEditorTiles";

type Tile<T> =
  | { status: "queued" | "failed"; tile: OsmEditorTile }
  | { status: "loading"; request: AbortController }
  | { status: "loaded"; data: T };

export type OsmTileView<T> = { data: T[]; loading: boolean; failed: boolean };

export function createOsmEditorTileLoader<T>(
  read: (tile: OsmEditorTile, signal: AbortSignal) => Promise<T>,
  change: (view: OsmTileView<T>) => void,
) {
  const visible = new Map<number, Tile<T>>();

  function show(tiles: OsmEditorTile[]) {
    const keys = new Set(tiles.map(osmEditorTileKey));
    if (keys.size === visible.size && tiles.every((tile) => visible.has(osmEditorTileKey(tile))))
      return;
    for (const [key, state] of visible) {
      if (keys.has(key)) continue;
      if (state.status === "loading") state.request.abort();
      visible.delete(key);
    }
    for (const tile of tiles) {
      const key = osmEditorTileKey(tile);
      if (!visible.has(key)) visible.set(key, { status: "queued", tile });
    }
    update();
  }

  function update() {
    const states = [...visible.values()];
    let active = states.filter(({ status }) => status === "loading").length;
    for (const [key, state] of visible) {
      if (active >= 2) break;
      if (state.status !== "queued") continue;
      active++;
      void load(key, state.tile);
    }
    change({
      data: states.flatMap((state) => (state.status === "loaded" ? [state.data] : [])),
      loading: active > 0,
      failed: states.some(({ status }) => status === "failed"),
    });
  }

  async function load(key: number, tile: OsmEditorTile) {
    const request = new AbortController();
    visible.set(key, { status: "loading", request });
    try {
      const data = await read(tile, request.signal);
      if (request.signal.aborted) return;
      visible.set(key, { status: "loaded", data });
    } catch {
      if (request.signal.aborted) return;
      visible.set(key, { status: "failed", tile });
    }
    update();
  }

  function retry() {
    for (const state of visible.values()) if (state.status === "failed") state.status = "queued";
    update();
  }

  return { show, retry };
}
