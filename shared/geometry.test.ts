import { expect, test } from "bun:test";
import type { MultiPolygon } from "geojson";
import { polygonAtPoint } from "./geometry";

test("a multipart footprint highlights only the component under the pointer", () => {
  const first = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
  ];
  const courtyard = [
    [1, 1],
    [1, 3],
    [3, 3],
    [3, 1],
    [1, 1],
  ];
  const second = [
    [5, 0],
    [6, 0],
    [6, 1],
    [5, 1],
    [5, 0],
  ];
  const tile: MultiPolygon = { type: "MultiPolygon", coordinates: [[first, courtyard], [second]] };
  expect(polygonAtPoint(tile, [5.5, 0.5])).toEqual({ type: "Polygon", coordinates: [second] });
  expect(polygonAtPoint(tile, [0.5, 0.5])).toEqual({
    type: "Polygon",
    coordinates: [first, courtyard],
  });
  expect(polygonAtPoint(tile, [2, 2])).toBeUndefined();
  expect(polygonAtPoint(tile, [4.5, 0.5])).toBeUndefined();
});

test("a footprint can be selected in a wrapped copy of the map", () => {
  const ring = [
    [179.9, 0],
    [-179.9, 0],
    [-179.9, 1],
    [179.9, 1],
    [179.9, 0],
  ];
  const tile: MultiPolygon = { type: "MultiPolygon", coordinates: [[ring]] };
  expect(polygonAtPoint(tile, [180.01, 0.5])).toEqual({ type: "Polygon", coordinates: [ring] });
  expect(polygonAtPoint(tile, [0, 0.5])).toBeUndefined();
});
