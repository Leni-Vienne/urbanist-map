import { osmEditorTileKey, type OsmEditorTile } from "@shared/osmEditorTiles";

export type OsmTileView<T> = {
  data: T[];
  loading: boolean;
  failed: boolean;
};

const maxConcurrent = 2;

export function createOsmEditorTileLoader<T>(
  read: (tile: OsmEditorTile, signal: AbortSignal) => Promise<T>,
  change: (view: OsmTileView<T>) => void,
) {
  const loaded = new Map<number, T>();
  const pending = new Map<number, AbortController>();
  const failures = new Set<number>();
  let visible = new Map<number, OsmEditorTile>();
  let view: OsmTileView<T> = { data: [], loading: false, failed: false };

  function show(tiles: OsmEditorTile[]): void {
    visible = new Map(tiles.map((tile) => [osmEditorTileKey(tile), tile]));
    for (const [key, request] of pending) {
      if (visible.has(key)) continue;
      pending.delete(key);
      request.abort();
    }
    for (const key of failures) if (!visible.has(key)) failures.delete(key);
    for (const key of loaded.keys()) if (!visible.has(key)) loaded.delete(key);
    update();
  }

  function update(): void {
    for (const [key, tile] of visible) {
      if (pending.size >= maxConcurrent) break;
      if (!loaded.has(key) && !pending.has(key) && !failures.has(key)) load(key, tile);
    }
    const data = [...loaded.values()];
    const loading = pending.size > 0;
    const failed = failures.size > 0;
    const sameData =
      data.length === view.data.length && data.every((item, index) => item === view.data[index]);
    if (sameData && loading === view.loading && failed === view.failed) return;
    view = { data: sameData ? view.data : data, loading, failed };
    change(view);
  }

  function load(key: number, tile: OsmEditorTile): void {
    const request = new AbortController();
    pending.set(key, request);
    void read(tile, request.signal)
      .then(
        (data) => {
          if (request.signal.aborted) return;
          loaded.set(key, data);
        },
        () => {
          if (!request.signal.aborted) failures.add(key);
        },
      )
      .finally(() => {
        if (request.signal.aborted) return;
        pending.delete(key);
        update();
      });
  }

  function retry(): void {
    failures.clear();
    update();
  }

  return { show, retry };
}
