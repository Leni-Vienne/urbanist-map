import type { JsonObject } from "./json";
import type { TimelineStatus } from "./types/project";

export interface ProjectDate {
  key:
    | "built"
    | "featureSince"
    | "constructionStarted"
    | "expectedConstructionStart"
    | "expectedOpening"
    | "endOfUse";
  value: string;
}

const unfinishedTypes = ["construction", "proposed", "planned"];

export function readDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const iso = value.trim();
  if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(iso)) return null;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

function hasEndOfUse(properties: JsonObject): boolean {
  return (
    properties.disused === "yes" ||
    properties.abandoned === "yes" ||
    Object.keys(properties).some((key) => /^(?:disused|abandoned|demolished|removed):/.test(key))
  );
}

export function readProjectDates(
  properties: JsonObject | null | undefined,
  status: TimelineStatus,
): ProjectDate[] {
  if (!properties) return [];
  const today = new Date().toISOString().slice(0, 10);
  const actualDate = (raw: unknown): string | null => {
    const value = readDate(raw);
    return value && value <= today.slice(0, value.length) ? value : null;
  };
  const { building, highway, railway, amenity, leisure } = properties;
  const unfinished = [building, highway, railway, amenity, leisure].some(
    (type) => typeof type === "string" && unfinishedTypes.includes(type),
  );
  const existingBuilding =
    typeof building === "string" && !["", "no", ...unfinishedTypes].includes(building);
  const constructionSite = properties.landuse === "construction" && !existingBuilding;
  const built =
    existingBuilding || status === "completed" ? actualDate(properties.construction_date) : null;
  const start = actualDate(properties.start_date);
  const values: [ProjectDate["key"], string | null][] = [
    ["built", built],
    ["featureSince", !constructionSite && !unfinished && start !== built ? start : null],
    ["constructionStarted", constructionSite ? start : null],
    [
      "expectedConstructionStart",
      constructionSite && start ? null : readDate(properties.construction_start_expected),
    ],
    ["expectedOpening", readDate(properties.opening_date)],
    [
      "endOfUse",
      typeof properties.end_date === "string" && hasEndOfUse(properties)
        ? readDate(properties.end_date)
        : null,
    ],
  ];
  return values.flatMap(([key, value]) => (value ? [{ key, value }] : []));
}

export function formatProjectDate(
  value: string,
  locale: string,
  month: "short" | "long" = "long",
): string {
  if (value.length === 4) return value;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month,
    ...(value.length === 10 && { day: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(value));
}
