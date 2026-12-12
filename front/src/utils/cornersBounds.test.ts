import { describe, expect, test } from "bun:test";
import { LngLatBounds } from "maplibre-gl";
import { cornersIntersectBounds } from "./cornersBounds";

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
