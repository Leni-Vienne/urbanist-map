import { composeRect, cropCorners, edgeMidpoints, fullImage, trimEdge } from "./crop";
import { cornerIndices, resizeFromCorner, mapQuad } from "./transform";
import { expect, test } from "bun:test";
import { MercatorCoordinate } from "maplibre-gl";
import type { LatLng } from "@/types/index";
import {
  cornersToTransform,
  lngLatToNorm,
  meterInMercatorCoordinateUnits,
  normToLngLat,
  toMercatorPoint,
  transformToCorners,
  type OverlayTransform,
} from "./transform";

function distanceMeters(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(h));
}

const transforms: OverlayTransform[] = [
  { center: { lat: 0, lng: 0 }, width: 1000, height: 500, bearing: 0 },
  { center: { lat: 48.85, lng: 2.35 }, width: 1000, height: 500, bearing: 0 },
  { center: { lat: -33.9, lng: 151.2 }, width: 250, height: 900, bearing: 30 },
];

test("a transform round-trips through its corners", () => {
  for (const transform of transforms) {
    const restored = cornersToTransform(transformToCorners(transform));
    expect(restored.center.lat).toBeCloseTo(transform.center.lat, 6);
    expect(restored.center.lng).toBeCloseTo(transform.center.lng, 6);
    expect(restored.width).toBeCloseTo(transform.width, 3);
    expect(restored.height).toBeCloseTo(transform.height, 3);
    expect(restored.bearing).toBeCloseTo(transform.bearing, 6);
  }
});

test("the center maps to (0.5, 0.5) and normalized points round-trip", () => {
  for (const transform of transforms) {
    const center = normToLngLat(transform, 0.5, 0.5);
    expect(center.lat).toBeCloseTo(transform.center.lat, 6);
    expect(center.lng).toBeCloseTo(transform.center.lng, 6);

    const point = normToLngLat(transform, 0.25, 0.75);
    const normalized = lngLatToNorm(transform, point.lng, point.lat);
    expect(normalized.u).toBeCloseTo(0.25, 6);
    expect(normalized.v).toBeCloseTo(0.75, 6);
  }
});

test("mercator projection and scale match the map", () => {
  for (const position of [
    { lat: 0, lng: 0 },
    { lat: 48.85, lng: 2.35 },
    { lat: -33.9, lng: 151.2 },
  ]) {
    const expected = MercatorCoordinate.fromLngLat(position);
    const actual = toMercatorPoint(position);
    expect(actual.x).toBeCloseTo(expected.x, 12);
    expect(actual.y).toBeCloseTo(expected.y, 12);
    expect(meterInMercatorCoordinateUnits(position.lat)).toBeCloseTo(
      expected.meterInMercatorCoordinateUnits(),
      12,
    );
  }
});

test("width and height are meters on the ground", () => {
  for (const transform of transforms) {
    const [tl, tr, , bl] = transformToCorners(transform);
    if (!tl || !tr || !bl) throw new Error("expected four corners");
    // The scale is evaluated at the center latitude, so allow a small curvature error.
    expect(distanceMeters(tl, tr)).toBeCloseTo(transform.width, -1);
    expect(distanceMeters(tl, bl)).toBeCloseTo(transform.height, -1);
  }
});

test("resizing pins the opposite corner and preserves aspect at every bearing", () => {
  for (const base of transforms) {
    const quad = transformToCorners(base);
    for (const i of cornerIndices) {
      const fixed = ([2, 3, 0, 1] as const)[i];
      const result = resizeFromCorner(base, i, { ...quad[i], lng: quad[i].lng + 0.002 });
      const resized = transformToCorners(result);
      expect(distanceMeters(quad[fixed], resized[fixed])).toBeLessThan(0.001);
      expect(result.width / result.height).toBeCloseTo(base.width / base.height, 9);
    }
  }
});

test("crop edges clamp independently and repeated crops stay in original image coordinates", () => {
  const base = transforms[0];
  if (!base) throw new Error("Missing test transform");
  const bounds = trimEdge(trimEdge(fullImage, 0, { u: 1, v: 0.25 }), 1, { u: 0.8, v: 0.9 });
  expect(bounds).toEqual({ u0: 0, u1: 0.8, v0: 0.25, v1: 1 });
  expect(trimEdge(bounds, 3, { u: 1, v: 0 }).u0).toBeCloseTo(0.75);
  expect(trimEdge(bounds, 2, { u: 0, v: 0 }).v1).toBeCloseTo(0.3);
  const normalized = mapQuad(edgeMidpoints(base, bounds), (p) => lngLatToNorm(base, p.lng, p.lat));
  expect(normalized[0].u).toBeCloseTo(0.4);
  expect(normalized[0].v).toBeCloseTo(0.25);
  expect(composeRect(bounds, { u0: 0.5, u1: 1, v0: 0, v1: 0.5 })).toEqual({
    u0: 0.4,
    u1: 0.8,
    v0: 0.25,
    v1: 0.625,
  });
  const end = cropCorners(base, bounds)[2];
  expect(end).toEqual(normToLngLat(base, 0.8, 1));
});
