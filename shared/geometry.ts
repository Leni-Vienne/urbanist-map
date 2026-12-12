import type { MultiPolygon, Polygon, Position } from "geojson";

export function polygonFromRing(ring: readonly [number, number][]): Polygon {
  const first = ring[0];
  return { type: "Polygon", coordinates: first ? [[...ring, first]] : [] };
}

export function polygonFromCorners(corners: readonly { lng: number; lat: number }[]): Polygon {
  return polygonFromRing(corners.map(({ lng, lat }) => [lng, lat]));
}

function longitudeOffset(longitude: number, reference: number): number {
  const offset = longitude - reference;
  return offset - Math.round(offset / 360) * 360;
}

function ringContains(ring: Position[], [longitude, latitude]: [number, number]): boolean {
  const reference = ring[0]?.[0];
  if (reference === undefined) return false;
  const x = longitudeOffset(longitude, reference);
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [lonA, latA] = ring[i - 1] ?? [];
    const [lonB, latB] = ring[i] ?? [];
    if (lonA === undefined || lonB === undefined || latA === undefined || latB === undefined)
      continue;
    if (latA > latitude === latB > latitude) continue;
    const a = longitudeOffset(lonA, reference);
    const b = longitudeOffset(lonB, reference);
    if (x < a + ((b - a) * (latitude - latA)) / (latB - latA)) inside = !inside;
  }
  return inside;
}

export function polygonContains(rings: Position[][], point: [number, number]): boolean {
  const outer = rings[0];
  return (
    outer !== undefined &&
    ringContains(outer, point) &&
    !rings.slice(1).some((hole) => ringContains(hole, point))
  );
}

export function polygonAtPoint(
  geometry: MultiPolygon,
  point: [number, number],
): Polygon | undefined {
  const coordinates = geometry.coordinates.find((rings) => polygonContains(rings, point));
  return coordinates && { type: "Polygon", coordinates };
}
