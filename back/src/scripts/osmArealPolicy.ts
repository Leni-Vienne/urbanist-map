import type { JsonObject } from "@shared/json";

type OsmTags = Readonly<Record<string, string | undefined>>;
type ArealKind = "park" | "building";

const EXCLUDE_BUILDINGS = new Set([
  "house",
  "detached",
  "semidetached_house",
  "garage",
  "garages",
  "shed",
  "hut",
  "cabin",
  "roof",
  "carport",
]);
const NONHOUSE_TYPES = new Set([
  "apartments",
  "commercial",
  "office",
  "retail",
  "industrial",
  "hospital",
  "school",
  "hotel",
  "university",
  "warehouse",
  "public",
  "civic",
  "college",
  "kindergarten",
  "church",
  "dormitory",
  "clinic",
  "sports_centre",
  "train_station",
  "transportation",
  "education",
  "government",
  "farm",
  "terrace",
]);
const CATEGORY_BY_VALUE: Readonly<Record<string, string | undefined>> = {
  apartments: "residential",
  residential: "residential",
  dormitory: "residential",
  terrace: "residential",
  commercial: "commercial",
  retail: "retail",
  office: "office",
  industrial: "industrial",
  warehouse: "industrial",
};
const DEVELOPMENT_LANDUSES = new Set([
  "construction",
  "yes",
  "residential",
  "commercial",
  "retail",
  "industrial",
  "education",
  "institutional",
  "civic_admin",
  "religious",
]);
const PARK_TYPES = new Set([
  "park",
  "garden",
  "playground",
  "recreation_ground",
  "stadium",
  "pitch",
  "golf_course",
  "sports_centre",
]);
const LIFECYCLE_STATES = ["construction", "proposed", "planned"];
const UTILITY_KEYS = ["power", "telecom", "man_made"];
const UTILITY_VALUES = new Set([
  "pipeline",
  "line",
  "minor_line",
  "cable",
  "power",
  "power_plant",
  "generator",
  "substation",
  "solar_plant",
  "wind_farm",
]);
const TRANSPORT_KEYS = [
  "highway",
  "railway",
  "waterway",
  "public_transport",
  "aerialway",
  "aeroway",
];
const LINEAR_HIGHWAY_VALUES = new Set([
  "motorway",
  "motorway_link",
  "trunk",
  "trunk_link",
  "primary",
  "primary_link",
  "secondary",
  "secondary_link",
  "tertiary",
  "tertiary_link",
  "residential",
  "unclassified",
  "service",
  "living_street",
  "road",
  "bus_guideway",
  "busway",
  "cycleway",
]);
const INFRASTRUCTURE_VALUES = new Set([
  "tram",
  "rail",
  "railway",
  "light_rail",
  "subway",
  "metro",
  "narrow_gauge",
  "train",
  "monorail",
  "funicular",
  "miniature",
  "highway",
  "motorway",
  "motorway_link",
  "trunk",
  "trunk_link",
  "primary",
  "primary_link",
  "secondary",
  "secondary_link",
  "tertiary",
  "tertiary_link",
  "unclassified",
  "residential",
  "service",
  "living_street",
  "road",
  "bridge",
  "tunnel",
  "minor",
  "cycleway",
  "cyclepath",
  "footway",
  "pedestrian",
  "path",
  "track",
  "steps",
  "bridleway",
  "corridor",
  "sidewalk",
  "aerialway",
  "cable_car",
  "gondola",
  "chair_lift",
  "zip_line",
  "aeroway",
  "runway",
  "taxiway",
  "airstrip",
  "canal",
  "river",
  "stream",
  "ditch",
  "drain",
  "waterway",
]);
const LIFECYCLE_PREFIXES = ["", "construction:", "proposed:", "planned:"];
const IDENTITY_KEYS = ["name", "wikidata", "description", "website"];
const RECREATION_LANDUSES = new Set([...PARK_TYPES, "village_green"]);
const PROJECT_LANDUSES = new Set([...DEVELOPMENT_LANDUSES, ...RECREATION_LANDUSES]);
const TYPED_DEVELOPMENT_LANDUSES = new Set(
  [...DEVELOPMENT_LANDUSES].filter((value) => value !== "yes" && value !== "construction"),
);

const active = (value: string | undefined) => Boolean(value && value !== "no");
const areaTargets = (tags: OsmTags, kind: string) =>
  LIFECYCLE_STATES.map((state) => tags[`${state}:${kind}`] ?? "");

function hasFutureAreaTarget(tags: OsmTags): boolean {
  return ["building", "landuse", "leisure"].some((key) => areaTargets(tags, key).some(active));
}

function hasPrefixedKey(tags: OsmTags, keys: string[]): boolean {
  return LIFECYCLE_PREFIXES.some((prefix) => keys.some((key) => Object.hasOwn(tags, prefix + key)));
}

function classifyArealTags(tags: OsmTags): ArealKind | null {
  const { building = "", landuse = "", leisure = "", amenity = "", construction = "" } = tags;
  const lifecycleValues = LIFECYCLE_STATES.map((state) => tags[state] ?? "");
  const futureBuildings = areaTargets(tags, "building");
  const futureLanduses = areaTargets(tags, "landuse");
  const futureLeisure = areaTargets(tags, "leisure");
  const futureAmenities = areaTargets(tags, "amenity");
  if (
    [tags.boundary, ...areaTargets(tags, "boundary"), ...lifecycleValues].includes("administrative")
  )
    return null;

  const buildingType = [
    "construction",
    "construction:building",
    "proposed",
    "planned",
    "proposed:building",
    "planned:building",
    "building:use",
    "building",
  ]
    .map((key) => tags[key] ?? "")
    .find((value) => active(value) && value !== "yes");
  if (buildingType && EXCLUDE_BUILDINGS.has(buildingType)) return null;

  if (
    hasPrefixedKey(tags, UTILITY_KEYS) ||
    lifecycleValues.some((value) => UTILITY_VALUES.has(value))
  )
    return null;

  const areaContext =
    landuse === "construction" ||
    building !== "" ||
    [leisure, amenity].some((value) => LIFECYCLE_STATES.includes(value)) ||
    [...futureBuildings, ...futureLanduses, ...futureAmenities].some(Boolean) ||
    futureLeisure.some((value) => PARK_TYPES.has(value));
  if (
    areaContext
      ? LINEAR_HIGHWAY_VALUES.has(tags.highway ?? "")
      : hasPrefixedKey(tags, TRANSPORT_KEYS) ||
        lifecycleValues.some((value) => INFRASTRUCTURE_VALUES.has(value))
  )
    return null;

  if (
    (PARK_TYPES.has(leisure) && !hasFutureAreaTarget(tags) && lifecycleValues.some(Boolean)) ||
    [...lifecycleValues, ...futureLeisure].some((value) => PARK_TYPES.has(value)) ||
    futureLanduses.some((value) => RECREATION_LANDUSES.has(value))
  )
    return "park";

  if (
    [building, leisure, amenity].some((value) => LIFECYCLE_STATES.includes(value)) ||
    landuse === "construction" ||
    lifecycleValues.some((value) => NONHOUSE_TYPES.has(value)) ||
    futureBuildings.some(active) ||
    futureAmenities.some(active) ||
    futureLanduses.some((value) => DEVELOPMENT_LANDUSES.has(value)) ||
    (!futureLanduses.some(active) &&
      (construction === "yes" || active(tags.proposed) || active(tags.planned)))
  )
    return "building";

  return null;
}

export function arealStatus(tags: OsmTags, fallback = "under_construction"): string {
  for (const stage of LIFECYCLE_STATES) {
    const hasStageTag = active(tags[stage]) && (stage !== "construction" || tags[stage] !== "yes");
    if (
      hasStageTag ||
      [tags.building, tags.leisure, tags.amenity].includes(stage) ||
      (stage === "construction" && tags.landuse === stage) ||
      active(tags[`${stage}:building`]) ||
      active(tags[`${stage}:amenity`]) ||
      PROJECT_LANDUSES.has(tags[`${stage}:landuse`] ?? "") ||
      PARK_TYPES.has(tags[`${stage}:leisure`] ?? "")
    ) {
      return stage === "construction" ? "under_construction" : stage;
    }
  }
  return tags.construction === "yes" ? "under_construction" : fallback;
}

export function arealDisplayProperties(tags: Record<string, string>): JsonObject {
  const description = tags.description ?? "";
  const urls = /https?:\/\/\S+/gu;
  const firstUrl = description.match(urls)?.[0];
  const cleanDescription = description.replace(urls, "").replace(/\s+/gu, " ").trim();
  return {
    ...tags,
    ...(firstUrl && {
      description: cleanDescription,
      source: tags.source?.trim() ? tags.source : firstUrl,
    }),
    display_name:
      tags.name?.trim() || cleanDescription.replace(/\s*\([^)]*\)\s*$/u, "").trim() || null,
  };
}

export function evaluateArealProject(
  tags: Record<string, string>,
  area: number,
  externalId: string,
  modified?: string | null,
  version?: number | null,
): JsonObject | null {
  const kind = classifyArealTags(tags);
  if (!kind) return null;

  const futureValues = [
    ...LIFECYCLE_STATES.map((stage) => tags[stage] ?? ""),
    ...["building", "landuse"].flatMap((key) =>
      ["proposed", "planned", "construction"].map((stage) => tags[`${stage}:${key}`] ?? ""),
    ),
  ];
  const namespaced = hasFutureAreaTarget(tags);
  const categoryValues = namespaced
    ? futureValues
    : [...futureValues, tags.building ?? "", tags.landuse ?? ""];
  const category = categoryValues
    .map((value) =>
      Object.hasOwn(CATEGORY_BY_VALUE, value) ? CATEGORY_BY_VALUE[value] : undefined,
    )
    .find(Boolean);
  const isTyped =
    futureValues.some((value) => NONHOUSE_TYPES.has(value)) ||
    areaTargets(tags, "landuse").some((value) => TYPED_DEVELOPMENT_LANDUSES.has(value)) ||
    (!namespaced &&
      (NONHOUSE_TYPES.has(tags.building ?? "") ||
        ["commercial", "retail", "industrial", "residential"].includes(tags.landuse ?? "")));
  const levels = Math.max(Number(tags["building:levels"]) || 1, 1);
  if (
    kind === "building" &&
    !category &&
    !isTyped &&
    !IDENTITY_KEYS.some((key) => tags[key]?.trim()) &&
    area * levels < 400
  )
    return null;

  const roundedArea = Math.round(area);
  return {
    ...arealDisplayProperties(tags),
    transport_type: kind,
    ...(kind === "building" && category && { building_category: category }),
    project_status: arealStatus(tags),
    osm_ids: [externalId],
    area_sqm: roundedArea - area === 0.5 && roundedArea % 2 !== 0 ? roundedArea - 1 : roundedArea,
    ...(modified && { osm_last_modified: modified }),
    ...(version && { osm_way_version: version }),
  };
}
