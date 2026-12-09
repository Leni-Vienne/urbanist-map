import { expect, test } from "bun:test";
import {
  coverOsmEditorViewport,
  osmEditorTileBounds,
  osmEditorTileSide,
  type OsmEditorTile,
} from "@shared/osmEditorTiles";
import { createOsmEditorTileLoader, type OsmTileView } from "./osmEditorTileLoader";

test("covers a small viewport with canonical tiles and skips a city-wide request", () => {
  const tile: OsmEditorTile = [66370, 45092];
  const bounds = osmEditorTileBounds(tile);
  expect(coverOsmEditorViewport(bounds, 18, [bounds[0], bounds[3]]).tiles).toEqual([tile]);
  expect(
    coverOsmEditorViewport([2.25247, 48.83966, 2.33072, 48.87204], 14, [2.28, 48.85]).tiles,
  ).toEqual([]);
  expect(
    coverOsmEditorViewport([179.9995, -0.001, 180.0005, 0], 18, [-180, -0.0005]).tiles.toSorted(),
  ).toEqual([
    [0, osmEditorTileSide / 2],
    [osmEditorTileSide - 1, osmEditorTileSide / 2],
  ]);
});

test("wide and pitched edit views load a bounded area around the map center", () => {
  const tilted = coverOsmEditorViewport(
    [2.326271, 48.849632, 2.347729, 48.864976],
    18,
    [2.337, 48.851],
  );
  const wide = coverOsmEditorViewport(
    [2.332387, 48.849729, 2.341613, 48.852271],
    18,
    [2.337, 48.851],
  );
  const [west, south, east, north] = osmEditorTileBounds(tilted.tiles[0] ?? [0, 0]);
  expect(west).toBeLessThan(2.337);
  expect(east).toBeGreaterThan(2.337);
  expect(south).toBeLessThan(48.851);
  expect(north).toBeGreaterThan(48.851);
  expect(tilted.limited).toBe(true);
  expect(tilted.tiles).toHaveLength(12);
  expect(wide.tiles.length).toBeGreaterThan(0);
  expect(wide.tiles.length).toBeLessThanOrEqual(12);
});

test("panning retains overlapping tiles and re-reads returning tiles from the server", async () => {
  const first: OsmEditorTile = [10, 10];
  const second: OsmEditorTile = [11, 10];
  const third: OsmEditorTile = [12, 10];
  const calls: OsmEditorTile[] = [];
  const loader = createOsmEditorTileLoader(
    async (tile) => {
      calls.push(tile);
      return tile;
    },
    () => {},
  );

  loader.show([first, second]);
  await Bun.sleep(0);
  loader.show([second, third]);
  await Bun.sleep(0);
  loader.show([first, second]);
  expect(calls).toEqual([first, second, third, first]);
});

test("leaving a view aborts old work and a failed tile retries by itself", async () => {
  type Load = {
    signal: AbortSignal;
    result: ReturnType<typeof Promise.withResolvers<string>>;
  };
  const oldTile: OsmEditorTile = [10, 10];
  const shared: OsmEditorTile = [11, 10];
  const other: OsmEditorTile = [12, 10];
  const loads: Load[] = [];
  let view: OsmTileView<string> | undefined;
  const loader = createOsmEditorTileLoader(
    (_, signal) => {
      const result = Promise.withResolvers<string>();
      loads.push({ signal, result });
      return result.promise;
    },
    (next) => {
      view = next;
    },
  );

  loader.show([oldTile, shared, other]);
  expect(loads).toHaveLength(2);
  loader.show([shared, other]);
  expect(loads[0]?.signal.aborted).toBe(true);
  expect(loads[1]?.signal.aborted).toBe(false);
  loads[0]?.result.resolve("old");
  loads[1]?.result.resolve("shared");
  loads[2]?.result.reject(new Error("network"));
  await Bun.sleep(0);
  expect(view).toEqual({ data: ["shared"], failed: true, loading: false });
  loader.retry();
  expect(loads).toHaveLength(4);
  loads[3]?.result.resolve("other");
  await Bun.sleep(0);
  expect(view).toEqual({ data: ["shared", "other"], failed: false, loading: false });
  loader.show([oldTile]);
  loader.show([]);
  expect(loads[4]?.signal.aborted).toBe(true);
});
