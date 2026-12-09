import type { LatLng } from "@/types/index";

/** A position in the rectangle's local frame: (0,0) is its top-left corner, (1,1) its bottom-right. */
export interface NormPoint {
  u: number;
  v: number;
}

// Web Mercator is undefined beyond ~±85.06°. A corner that is finite but out of range (or
// otherwise malformed) projects to Infinity inside cameraForBounds and crashes the camera, so
// bad quads are rejected before they reach marker placement, navigation, or image rendering.
const MAX_MERCATOR_LAT = 85.06;
// The same sphere MapLibre uses for MercatorCoordinate, so editor meters and map meters agree.
const EARTH_RADIUS_M = 6_371_008.8;
const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * EARTH_RADIUS_M;

export interface MercatorPoint {
  x: number;
  y: number;
}

// Web Mercator math matching MapLibre's MercatorCoordinate, kept local so the geometry layer
// does not depend on the map renderer. The map chunk and the editor must share this scale.
export function toMercatorPoint({ lat, lng }: LatLng): MercatorPoint {
  const latRad = (lat * Math.PI) / 180;
  return {
    x: (lng + 180) / 360,
    y: (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2,
  };
}

function fromMercatorPoint({ x, y }: MercatorPoint): LatLng {
  return {
    lat: (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * y))),
    lng: x * 360 - 180,
  };
}

// Ground length of one mercator unit at this latitude.
function metersPerUnit(lat: number): number {
  return EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180);
}

/** Mercator units for one meter at this latitude, matching MapLibre's MercatorCoordinate. */
export function meterInMercatorCoordinateUnits(lat: number): number {
  return 1 / metersPerUnit(lat);
}

function isValidCorner(c: LatLng): boolean {
  return (
    Number.isFinite(c.lng) &&
    Number.isFinite(c.lat) &&
    Math.abs(c.lat) <= MAX_MERCATOR_LAT &&
    Math.abs(c.lng) <= 180
  );
}

export type Quad<T = LatLng> = [T, T, T, T];
export type Corner = 0 | 1 | 2 | 3;
export const cornerIndices: readonly Corner[] = [0, 1, 2, 3];

export function mapQuad<A, B>([a, b, c, d]: Quad<A>, fn: (point: A) => B): Quad<B> {
  return [fn(a), fn(b), fn(c), fn(d)];
}

export function isValidQuad(corners: LatLng[] | undefined | null): corners is Quad {
  return corners?.length === 4 && corners.every(isValidCorner);
}

// Shape guards for untyped wire values (change-request JSONB geometry).
function isLatLng(value: unknown): value is LatLng {
  return (
    typeof value === "object" &&
    value !== null &&
    "lat" in value &&
    "lng" in value &&
    typeof value.lat === "number" &&
    typeof value.lng === "number"
  );
}

function isLatLngArray(value: unknown): value is LatLng[] {
  return Array.isArray(value) && value.length > 0 && value.every(isLatLng);
}

// Parse an untyped wire geometry value into a validated 4-corner quad, or null.
export function parseQuadValue(value: unknown): Quad | null {
  return isLatLngArray(value) && isValidQuad(value) ? value : null;
}

// Exact per-coordinate compare. Valid only for corners that both come from wire/store data, never
// from a GL read-back (the rigid transform is not float-stable through cornersToTransform).
export function sameCorners(a: LatLng[] | null, b: LatLng[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((c, i) => c.lat === b[i]?.lat && c.lng === b[i].lng);
}

// Rigid overlay model used while editing. Storage stays as 4 corners; this is in-memory only.
export interface OverlayTransform {
  center: { lat: number; lng: number };
  width: number; // meters
  height: number; // meters
  bearing: number; // degrees, clockwise in mercator space
}

// Corner order matches the DB ring: [TL, TR, BR, BL].
const SIGN: Quad<[number, number]> = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

// Map a normalized (u, v) point of the rigid rectangle to geographic coordinates. u runs
// left->right along width, v top->bottom along height; (0.5, 0.5) is the center.
export function normToLngLat(t: OverlayTransform, u: number, v: number): LatLng {
  const center = toMercatorPoint(t.center);
  const unit = 1 / metersPerUnit(t.center.lat);
  const mx = (u - 0.5) * t.width * unit;
  const my = (v - 0.5) * t.height * unit;
  const angle = (t.bearing * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return fromMercatorPoint({
    x: center.x + mx * cos - my * sin,
    y: center.y + mx * sin + my * cos,
  });
}

// Inverse of normToLngLat: a geographic position back to the rectangle's normalized (u, v).
export function lngLatToNorm(t: OverlayTransform, lng: number, lat: number): NormPoint {
  const center = toMercatorPoint(t.center);
  const unit = 1 / metersPerUnit(t.center.lat);
  const c = toMercatorPoint({ lng, lat });
  const dx = c.x - center.x;
  const dy = c.y - center.y;
  const angle = (t.bearing * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const lx = (dx * cos + dy * sin) / unit;
  const ly = (-dx * sin + dy * cos) / unit;
  return { u: lx / t.width + 0.5, v: ly / t.height + 0.5 };
}

// Rigid transform -> 4 rectangle corners, in [TL, TR, BR, BL] order.
export function transformToCorners(transform: OverlayTransform): Quad {
  return mapQuad(SIGN, ([sx, sy]) => normToLngLat(transform, (sx + 1) / 2, (sy + 1) / 2));
}

// Convert 4 rectangle corners [TL, TR, BR, BL] to the rigid transform. Width and bearing come
// from the top edge, height from the left edge, center from the corner average.
export function cornersToTransform(corners: Quad): OverlayTransform {
  const [tl, tr, br, bl] = mapQuad(corners, toMercatorPoint);
  const centerMercator: MercatorPoint = {
    x: (tl.x + tr.x + br.x + bl.x) / 4,
    y: (tl.y + tr.y + br.y + bl.y) / 4,
  };
  const center = fromMercatorPoint(centerMercator);
  const unit = 1 / metersPerUnit(center.lat);

  const top = { x: tr.x - tl.x, y: tr.y - tl.y };
  const left = { x: bl.x - tl.x, y: bl.y - tl.y };

  return {
    center,
    width: Math.hypot(top.x, top.y) / unit,
    height: Math.hypot(left.x, left.y) / unit,
    bearing: (Math.atan2(top.y, top.x) * 180) / Math.PI,
  };
}

export function resizeFromCorner(
  base: OverlayTransform,
  corner: Corner,
  pointer: LatLng,
): OverlayTransform {
  const [sx, sy] = SIGN[corner];
  const anchor = toMercatorPoint(normToLngLat(base, (1 - sx) / 2, (1 - sy) / 2));
  const point = toMercatorPoint(pointer);
  const center = fromMercatorPoint({ x: (anchor.x + point.x) / 2, y: (anchor.y + point.y) / 2 });
  const dx = point.x - anchor.x;
  const dy = point.y - anchor.y;
  const aspect = base.width / base.height;
  const height = Math.max(
    1,
    (Math.hypot(dx, dy) * metersPerUnit(center.lat)) / Math.hypot(aspect, 1),
  );
  return {
    center,
    height,
    width: Math.max(1, aspect * height),
    bearing: ((Math.atan2(dy, dx) - Math.atan2(sy, sx * aspect)) * 180) / Math.PI,
  };
}
