import type { TimelineStatus } from "./types/project";

export const minIndexedCountryPlaces = 5;

export function countryCode(slug: string): string | null {
  return /^in-[a-z]{3}$/.test(slug) ? slug.slice(3).toUpperCase() : null;
}

export const placePageSize = 30;

export function placePath(slug: string, page = 1): string {
  return `/places/${slug}${page > 1 ? `?page=${page}` : ""}`;
}

export function parsePlacePage(value: unknown): number | null {
  if (value === undefined || value === null) return 1;
  return typeof value === "string" && /^[1-9]\d{0,3}$/.test(value) ? Number(value) : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function matchesCity(data: Record<string, unknown>, slug: string, page: number | null) {
  return (
    data.kind === "city" &&
    record(data.place) &&
    data.place.slug === slug &&
    data.page === page &&
    Array.isArray(data.bounds) &&
    data.bounds.length === 4 &&
    data.bounds.every(Number.isFinite) &&
    Array.isArray(data.projects) &&
    Array.isArray(data.statuses) &&
    record(data.country)
  );
}

export function matchesPlacePage(
  value: unknown,
  slug: string | undefined,
  page: number | null,
): value is PlacesPage {
  if (!record(value)) return false;
  if (!slug) return page === 1 && value.kind === "directory" && Array.isArray(value.countries);
  if (!countryCode(slug)) return matchesCity(value, slug, page);
  return (
    page === 1 &&
    value.kind === "country" &&
    record(value.country) &&
    value.country.slug === slug &&
    Array.isArray(value.places)
  );
}

export interface Place {
  slug: string;
  name: string;
  nameFr: string | null;
  nativeName?: string | null;
  count: number;
}

export function placeName(place: { name: string; nameFr?: string | null }, locale: string) {
  return locale === "fr" && place.nameFr ? place.nameFr : place.name;
}

export interface PlaceProject {
  id: string;
  slug: string | null;
  name: string | null;
  tag: string | null;
  status: TimelineStatus;
  opening: string | null;
  lat: number;
  lng: number;
  bounds: [number, number, number, number] | null;
  filename: string | null;
}

export interface CityMetadata {
  place: Place;
  country: Place;
  bounds: [number, number, number, number];
}

export interface CityResults {
  page: number;
  count: number;
  statuses: { status: TimelineStatus; count: number }[];
  projects: PlaceProject[];
  indexable: boolean;
}

export type CityPage = { kind: "city" } & CityMetadata & CityResults;

export type PlacesPage =
  | CityPage
  | { kind: "directory"; countries: Place[] }
  | { kind: "country"; country: Place; places: Place[] };
