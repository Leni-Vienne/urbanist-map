import type { RouterOutput } from "@/client";
import { placeName, type Place, type PlacesPage } from "@shared/places";

export function normalizePlaceName(text: string) {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function rank(place: Place, term: string) {
  if (!term) return 0;
  const labels = [place.name, place.nameFr, place.nativeName].map((label) =>
    normalizePlaceName(label ?? ""),
  );
  if (labels.includes(term)) return 0;
  if (labels.some((label) => label.startsWith(term))) return 1;
  return labels.some((label) => label.includes(term)) ? 2 : 3;
}

export function directoryEntries(
  data: Exclude<PlacesPage, { kind: "city" }>,
  results: RouterOutput["places"]["search"]["rows"],
  term: string,
  locale: string,
  projects: (count: number) => string,
  number: (count: number) => string,
) {
  const compare = new Intl.Collator(locale).compare;
  function sorted(places: Place[]) {
    return places
      .map((place) => ({ place, score: rank(place, term) }))
      .filter((entry) => entry.score < 3)
      .toSorted((a, b) =>
        a.score !== b.score
          ? a.score - b.score
          : compare(placeName(a.place, locale), placeName(b.place, locale)),
      )
      .map((entry) => entry.place);
  }

  if (data.kind === "country") {
    return sorted(data.places).map((place) => ({ place, detail: projects(place.count) }));
  }
  const countries = new Map(
    data.countries.map((country) => [country.slug, placeName(country, locale)]),
  );
  return [
    ...sorted(data.countries).map((place) => ({ place, detail: number(place.count) })),
    ...results.map((place) => ({ place, detail: countries.get(place.countrySlug) })),
  ];
}
