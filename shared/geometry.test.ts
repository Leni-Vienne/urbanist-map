import { expect, test } from "bun:test";
import type { MultiPolygon } from "geojson";
import { polygonAtPoint, polygonContains, polygonFromCorners } from "./geometry";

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

test("image clicks use the same footprint across wrapped map copies", () => {
  const { coordinates } = polygonFromCorners([
    { lng: 179, lat: 1 },
    { lng: 181, lat: 1 },
    { lng: 181, lat: 0 },
    { lng: 179, lat: 0 },
  ]);
  expect(polygonContains(coordinates, [-179.5, 0.5])).toBeTrue();
  expect(polygonContains(coordinates, [539.5, 0.5])).toBeTrue();
  expect(polygonContains(coordinates, [0, 0.5])).toBeFalse();
});
