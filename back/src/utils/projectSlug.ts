// The suffix uses the OSM ID or the project UUID for rows without a source ID.

const MAX_BASE_LENGTH = 60;

// Accent-fold, lowercase, replace any run of non-alphanumerics with a single hyphen, trim hyphens
// and cap the length. Returns "" when the name has no usable alphanumeric content (the suffix then
// carries the whole slug).
function slugifyName(name: string | null | undefined): string {
  if (!name) return "";
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip combining diacritics left by NFKD
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_BASE_LENGTH)
    .replace(/-+$/g, ""); // re-trim in case the slice landed on a hyphen
}

// "relation/19141658" -> "r19141658", "way/789" -> "w789", "node/42" -> "n42".
// The type letter prevents a way and a relation that share a numeric id from colliding.
function fromExternalId(externalId: string): string {
  const [type, id] = externalId.split("/", 2);
  const letter = type?.[0]?.toLowerCase() ?? "x";
  const numeric = (id ?? "").replace(/[^a-z0-9]/gi, "");
  return `${letter}${numeric}`;
}

// "u" + base36 of the first 5 bytes (10 hex chars) of the row uuid.
function fromUuid(id: string): string {
  const hex = id.replace(/-/g, "").slice(0, 10);
  const value = Number.parseInt(hex, 16);
  return `u${Number.isNaN(value) ? hex : value.toString(36)}`;
}

export function buildProjectSlug(input: {
  name: string | null | undefined;
  externalId: string | null | undefined;
  id?: string | null;
}): string {
  const base = slugifyName(input.name);
  const suffix = input.externalId ? fromExternalId(input.externalId) : fromUuid(input.id ?? "");
  return base ? `${base}-${suffix}` : suffix;
}
