import * as z from "zod";
import { PRESENT_STATE_OSM_KEYS } from "./osmRules";

export const liveOsmWebsite = "https://www.openstreetmap.org";
export const sandboxOsmWebsite = "https://master.apis.dev.openstreetmap.org";

export const osmPresets = [
  "building/construction",
  "landuse/construction",
  "building/yes",
  "building/residential",
  "building/apartments",
  "building/house",
  "building/commercial",
  "building/industrial",
] as const;

export const constructionUses = {
  "building/construction": [
    "building/residential",
    "building/apartments",
    "building/house",
    "building/commercial",
    "building/industrial",
  ],
  "landuse/construction": [
    "landuse/residential",
    "landuse/commercial",
    "landuse/industrial",
    "landuse/retail",
  ],
} as const;

export function isConstructionPreset(value: string | null): value is keyof typeof constructionUses {
  return value !== null && Object.hasOwn(constructionUses, value);
}

export function osmDateField(preset: string | null) {
  if (
    isConstructionPreset(preset) ||
    preset === "building/proposed" ||
    preset === "building/planned"
  )
    return "opening_date";
  if (preset?.startsWith("building/")) return "construction_date";
  return null;
}

export const osmDetailKeys = [
  "name",
  "description",
  "website",
  "opening_date",
  "construction_date",
  "construction",
] as const;
export type OsmDetailKey = (typeof osmDetailKeys)[number];

// OSM limits tag values to 255 Unicode code points. XML 1.0 excludes these characters.
export function isOsmText(value: string): boolean {
  // oxlint-disable-next-line no-control-regex
  return /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]{0,255}$/u.test(value);
}

export function isOsmTagKey(key: string): boolean {
  return Boolean(key.trim()) && isOsmText(key);
}

export function osmTagError(key: string, value: string | null) {
  if (value === null) return null;
  if (!isOsmTagKey(key)) return "invalidTagKey";
  if (!value.trim()) return "missingTagValue";
  return isOsmText(value) ? null : "invalidText";
}

export function diffOsmTags(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
) {
  return [...new Set([...before.keys(), ...after.keys()])].toSorted().flatMap((key) => {
    const previous = before.get(key) ?? null;
    const value = after.get(key) ?? null;
    return previous === value ? [] : [{ key, previous, value }];
  });
}

export function hasOtherOsmConstruction(tags: ReadonlyMap<string, string>, kind: string): boolean {
  return [...tags].some(
    ([key, value]) =>
      key !== kind &&
      value === "construction" &&
      (PRESENT_STATE_OSM_KEYS.has(key) || key === "power"),
  );
}

export function applyOsmPreset(
  tags: Map<string, string>,
  preset: string,
  previousPreset: string | null,
): void {
  const separator = preset.indexOf("/");
  const key = preset.slice(0, separator);
  const value = preset.slice(separator + 1);
  if (separator <= 0 || !value) return;
  if (
    isConstructionPreset(previousPreset) &&
    previousPreset !== preset &&
    !hasOtherOsmConstruction(tags, key)
  )
    tags.delete("construction");
  tags.set(key, value);
}

export function osmFieldError(key: OsmDetailKey | "source", value: string) {
  if (!value) return null;
  if (!isOsmText(value)) return "invalidText";
  if (key === "website" && (!URL.canParse(value) || !/^https?:\/\//iu.test(value)))
    return "invalidWebsite";
  if (key === "opening_date" || key === "construction_date") {
    const day = `${value}-01-01`.slice(0, 10);
    const date = new Date(`${day}T00:00:00Z`);
    if (
      !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(value) ||
      !Number.isFinite(date.getTime()) ||
      !date.toISOString().startsWith(day)
    )
      return "invalidDate";
    const today = new Date().toISOString().slice(0, value.length);
    if (key === "opening_date" && value < today) return "openingInPast";
    if (key === "construction_date" && value > today) return "completionInFuture";
  }
  return null;
}

export const osmElementId = z.int().positive();
export const osmVersion = osmElementId;
export const osmLongitude = z.number().min(-180).max(180);
export const osmLatitude = z.number().min(-90).max(90);
export const coordinate = z.tuple([osmLongitude, osmLatitude]);
export const wayRevision = z.object({ id: osmElementId, version: osmVersion });
const snapNode = wayRevision.extend({ position: coordinate });
export const draftVertex = z.object({
  position: coordinate,
  snap: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("node"), wayId: osmElementId, node: snapNode }),
      z.object({
        type: z.literal("edge"),
        start: snapNode,
        end: snapNode,
        ways: z.array(wayRevision).min(1),
      }),
    ])
    .optional(),
});

export type OsmCoordinate = z.infer<typeof coordinate>;
export type OsmWayRevision = z.infer<typeof wayRevision>;
export type OsmSnapNode = z.infer<typeof snapNode>;
export type OsmDraftVertex = z.infer<typeof draftVertex>;
export type OsmSnapTarget = NonNullable<OsmDraftVertex["snap"]>;
export type OsmAreaWay = {
  id: number;
  vertices: (OsmSnapNode & { snapBlocked?: true })[];
  walls: (OsmWayRevision[] | null)[];
};

export function roundOsmCoordinate([lon, lat]: OsmCoordinate): OsmCoordinate {
  return [Number(lon.toFixed(7)), Number(lat.toFixed(7))];
}

export function positionOnOsmSegment(
  point: OsmCoordinate,
  start: OsmCoordinate,
  end: OsmCoordinate,
): { fraction: number; position: OsmCoordinate } | null {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return null;
  const fraction = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared;
  return { fraction, position: [start[0] + fraction * dx, start[1] + fraction * dy] };
}

const osmApiAreaLimit = 0.01;

// Guided-form classification. The editor accepts other OSM areas through All tags.
export function osmEditorFeatureKind(tags: Record<string, unknown> | null | undefined) {
  if (!tags || tags.area === "no") return null;
  if (typeof tags.building === "string" && tags.building && tags.building !== "no")
    return "building";
  return tags.landuse === "construction" ? "landuse" : null;
}

export function isOsmEditorArea([west, south, east, north]: readonly number[]): boolean {
  return (
    west !== undefined &&
    south !== undefined &&
    east !== undefined &&
    north !== undefined &&
    west >= -180 &&
    east <= 180 &&
    south >= -90 &&
    north <= 90 &&
    east > west &&
    north > south &&
    (east - west) * (north - south) <= osmApiAreaLimit
  );
}
