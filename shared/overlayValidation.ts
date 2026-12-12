import * as z from "zod";

// Keep stored footprints inside the editor's Web Mercator range.
const corner = z.object({
  lat: z
    .number()
    .min(-85.06, "validation.invalidLatitude")
    .max(85.06, "validation.invalidLatitude"),
  lng: z.number().min(-180, "validation.invalidLongitude").max(180, "validation.invalidLongitude"),
});
export const overlayCornersSchema = z.tuple(
  [corner, corner, corner, corner],
  "validation.cornersRequired",
);
type Corner = z.infer<typeof corner>;
export type Quad<T = Corner> = [T, T, T, T];

export function isValidQuad(value: unknown): value is Quad {
  return Array.isArray(value) && overlayCornersSchema.safeParse(value).success;
}

// Maximum dimensions in meters
const MAX_WIDTH_METERS = 1000;
const MAX_HEIGHT_METERS = 1000;
const MAX_DIAGONAL_METERS = 1450;

// Distance between two lat/lng points using the Haversine formula
function calculateDistance(point1: Corner, point2: Corner): number {
  const R = 6_371_000; // Earth's radius in meters
  const lat1 = (point1.lat * Math.PI) / 180;
  const lat2 = (point2.lat * Math.PI) / 180;
  const deltaLat = ((point2.lat - point1.lat) * Math.PI) / 180;
  const deltaLng = ((point2.lng - point1.lng) * Math.PI) / 180;

  const a =
    Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) * Math.sin(deltaLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

export function fitsOverlaySizeLimit([a, b, c, d]: Quad): boolean {
  return (
    calculateDistance(a, b) <= MAX_WIDTH_METERS &&
    calculateDistance(d, c) <= MAX_WIDTH_METERS &&
    calculateDistance(a, d) <= MAX_HEIGHT_METERS &&
    calculateDistance(b, c) <= MAX_HEIGHT_METERS &&
    calculateDistance(a, c) <= MAX_DIAGONAL_METERS &&
    calculateDistance(b, d) <= MAX_DIAGONAL_METERS
  );
}

export function calculateCentroidFromCorners([a, b, c, d]: Quad): Corner {
  return {
    lat: (a.lat + b.lat + c.lat + d.lat) / 4,
    lng: (a.lng + b.lng + c.lng + d.lng) / 4,
  };
}
