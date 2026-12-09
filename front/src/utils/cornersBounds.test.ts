import { describe, expect, test } from "bun:test";
import { LngLatBounds } from "maplibre-gl";
import { buildShapeBounds, cornersIntersectBounds } from "./cornersBounds";

describe("cornersIntersectBounds", () => {
  const corners = [
    { lat: 0, lng: -175 },
    { lat: 0, lng: -170 },
    { lat: 1, lng: -170 },
    { lat: 1, lng: -175 },
  ];

  test("matches a viewport shifted across the antimeridian", () => {
    expect(cornersIntersectBounds(corners, new LngLatBounds([170, -1], [190, 2]))).toBeTrue();
    expect(cornersIntersectBounds(corners, new LngLatBounds([-190, -1], [-170, 2]))).toBeTrue();
  });

  test("matches a viewport crossing the antimeridian", () => {
    expect(cornersIntersectBounds(corners, new LngLatBounds([170, -1], [-170, 2]))).toBeTrue();
  });

  test("still rejects a disjoint viewport", () => {
    expect(cornersIntersectBounds(corners, new LngLatBounds([0, -1], [10, 2]))).toBeFalse();
  });

  test("matches repeated world copies", () => {
    const centered = [
      { lat: 0, lng: -1 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 1 },
      { lat: 1, lng: -1 },
    ];
    expect(cornersIntersectBounds(centered, new LngLatBounds([350, -1], [370, 2]))).toBeTrue();
    expect(cornersIntersectBounds(centered, new LngLatBounds([710, -1], [730, 2]))).toBeTrue();
    expect(cornersIntersectBounds(centered, new LngLatBounds([-730, -1], [-710, 2]))).toBeTrue();
  });
});

describe("buildShapeBounds", () => {
  test("combines nested shapes and ignores point markers and altitude", () => {
    const bounds = buildShapeBounds({
      type: "GeometryCollection",
      geometries: [
        { type: "Point", coordinates: [100, 80] },
        {
          type: "GeometryCollection",
          geometries: [
            {
              type: "LineString",
              coordinates: [
                [2, 3, 200],
                [4, 5, 400],
              ],
            },
          ],
        },
        {
          type: "MultiLineString",
          coordinates: [
            [
              [1, 2],
              [6, 7],
            ],
          ],
        },
      ],
    });
    expect(bounds?.toArray()).toEqual([
      [1, 2],
      [6, 7],
    ]);
    expect(buildShapeBounds(null)).toBeNull();
    expect(buildShapeBounds({ type: "GeometryCollection", geometries: [] })).toBeNull();
    expect(
      buildShapeBounds({
        type: "GeometryCollection",
        geometries: [{ type: "Point", coordinates: [2, 3] }],
      }),
    ).toBeNull();
  });
});
