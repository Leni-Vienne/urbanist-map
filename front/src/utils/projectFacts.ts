import type { JsonObject } from "@shared/json";

function text(properties: JsonObject | null | undefined, key: string): string {
  const value = properties?.[key];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

// OSM height values are meters unless a unit is written: 12, 12 m, 40 ft, ~30.
export function formatProjectHeight(properties: JsonObject | null | undefined): string {
  const raw = text(properties, "height").split(";")[0]?.trim() ?? "";
  const match = /^(~|≈)?\s*(\d+(?:[.,]\d+)?)\s*(m|ft|cm|mm)?$/i.exec(raw);
  const [, approximate, number, unit] = match ?? [];
  if (!number) return "";
  return `${approximate ? "~" : ""}${number.replace(",", ".")} ${unit?.toLowerCase() ?? "m"}`;
}

export function formatProjectLevels(properties: JsonObject | null | undefined): string {
  const match = /^(\d+(?:[.,]\d+)?)/.exec(text(properties, "building:levels"));
  return match?.[1]?.replace(",", ".") ?? "";
}

export function formatProjectStreet(properties: JsonObject | null | undefined): string {
  const housenumber = text(properties, "addr:housenumber");
  const street = text(properties, "addr:street");
  return [housenumber, street].filter(Boolean).join(" ");
}

export function formatProjectCapacity(
  properties: JsonObject | null | undefined,
  locale: string,
): string {
  const match = /(\d[\d\s.,]*)/.exec(text(properties, "capacity"));
  const digits = match?.[1]?.replace(/\D/g, "") ?? "";
  return digits ? new Intl.NumberFormat(locale).format(Number(digits)) : "";
}
