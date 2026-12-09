import type { JsonObject } from "./json";

export function projectDescription(properties: JsonObject | null | undefined): string | null {
  const description = properties?.description;
  return typeof description === "string" ? description.trim() || null : null;
}

export function deriveSourceUrl(properties: JsonObject | null | undefined): string | null {
  const direct = properties?.["source:url"];
  if (typeof direct === "string" && direct.trim()) return direct.trim();

  const source = properties?.source;
  if (typeof source === "string") {
    const url = source
      .split(";")
      .map((part) => part.trim())
      .find((part) => /^https?:\/\//i.test(part));
    if (url) return url;
  }

  const website = properties?.website;
  return typeof website === "string" ? website.trim() || null : null;
}
