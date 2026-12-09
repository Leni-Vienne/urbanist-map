import { expect, test } from "bun:test";
import type { OsmAreaWay, OsmCoordinate } from "@shared/osmEditor";
import { findOsmSnap } from "./osmSnapping";

const points: OsmCoordinate[] = [
  [0, 0],
  [100, 0],
  [100, 100],
  [0, 100],
];
const owner = { id: 21, version: 3 };
const way: OsmAreaWay = {
  id: owner.id,
  vertices: points.map(([x, y], i) => ({
    id: i + 1,
    version: 1,
    position: [2 + x / 100000, 48 + y / 100000],
  })),
  walls: [[owner], [owner], [owner], null],
};

test("prefers a nearby OSM corner over the middle of its wall", () => {
  expect(findOsmSnap([6, 1], [{ way, points }], 12)).toMatchObject({
    point: [0, 0],
    target: { type: "node", wayId: 21, node: { id: 1, version: 1 } },
  });
});

test("finds the closest point on an eligible wall and carries its owners", () => {
  expect(findOsmSnap([60, 7], [{ way, points }], 12)).toMatchObject({
    point: [60, 0],
    target: { type: "edge", start: { id: 1 }, end: { id: 2 }, ways: [owner] },
  });
});

test("prevents corner and wall snapping right next to a protected node", () => {
  const protectedWay: OsmAreaWay = {
    ...way,
    vertices: way.vertices.map((vertex) =>
      vertex.id === 1 ? { ...vertex, snapBlocked: true } : vertex,
    ),
  };
  const projected = [{ way: protectedWay, points }];
  expect(findOsmSnap([6, 1], projected, 12)).toBeNull();
  expect(findOsmSnap([60, 7], projected, 12)?.target.type).toBe("edge");
  expect(findOsmSnap([96, 1], projected, 12)?.target.type).toBe("node");
});

test("ignores out-of-range points and walls whose owners cannot be edited", () => {
  expect(findOsmSnap([50, 20], [{ way, points }], 12)).toBeNull();
  expect(findOsmSnap([4, 50], [{ way, points }], 12)).toBeNull();
});

test("keeps shared IDs available and rejects ambiguous coincident geometry", () => {
  const sameNodes = { ...way, id: 22 };
  expect(
    findOsmSnap(
      [2, 1],
      [
        { way, points },
        { way: sameNodes, points },
      ],
      12,
    )?.target.type,
  ).toBe("node");
  const distinctNodes = {
    ...sameNodes,
    vertices: way.vertices.map((node) => ({ ...node, id: node.id + 100 })),
  };
  const overlapping = [
    { way, points },
    { way: distinctNodes, points },
  ];
  expect(findOsmSnap([2, 1], overlapping, 12)).toBeNull();
  expect(findOsmSnap([60, 7], overlapping, 12)).toBeNull();
});
