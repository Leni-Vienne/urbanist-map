import { expect, test } from "bun:test";
import { directoryEntries, normalizePlaceName } from "./placeSearch";

const france = { slug: "in-fra", name: "France", nameFr: null, count: 88 };
const germany = {
  slug: "in-deu",
  name: "Germany",
  nameFr: "Allemagne",
  nativeName: "Deutschland",
  count: 355,
};
const directory = { kind: "directory" as const, countries: [germany, france] };
const frankfurt = {
  slug: "frankfurt-germany",
  name: "Francfort",
  nativeName: "Frankfurt",
  countrySlug: germany.slug,
};

test("a country match leads to the full country and a city match has country context", () => {
  const entries = directoryEntries(
    directory,
    [frankfurt],
    normalizePlaceName("Fran"),
    "fr",
    String,
    String,
  );
  expect(entries).toEqual([
    { place: france, detail: "88" },
    { place: frankfurt, detail: "Allemagne" },
  ]);
});

test("countries match native names without requiring city previews", () => {
  const entries = directoryEntries(
    directory,
    [],
    normalizePlaceName("Deutsch"),
    "en",
    String,
    String,
  );
  expect(entries).toEqual([{ place: germany, detail: "355" }]);
});

test("country navigation exposes every place and matches accented names", () => {
  const places = Array.from({ length: 88 }, (_, i) => ({
    ...frankfurt,
    slug: String(i),
    name: i ? "Town " + i : "Saint-Étienne",
    nameFr: null,
    nativeName: null,
    count: 75,
  }));
  const country = { kind: "country", country: france, places } as const;
  expect(directoryEntries(country, [], "", "en", String, String)).toHaveLength(88);
  const hits = directoryEntries(
    country,
    [],
    normalizePlaceName("saint etienne"),
    "en",
    String,
    String,
  );
  expect(hits.map((hit) => hit.place.name)).toEqual(["Saint-Étienne"]);
});
