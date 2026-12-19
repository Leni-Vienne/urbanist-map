import { expect, test } from "bun:test";
import { boundarySuggestion } from "./boundarySearch";

const caen = {
  name: "Caen",
  nameEn: null,
  names: null,
  adminLevel: 8,
  placeSlug: "caen-france",
  countryCode: "FRA",
  city: { name: "Caen", nameEn: null, names: null },
  state: { name: "Normandie", nameEn: "Normandy", names: { fr: "Normandie" } },
  country: { name: "France", nameEn: null, names: null },
};

test("search labels show the localized hierarchy once, regardless of the project page", () => {
  expect(boundarySuggestion(caen, "en")).toEqual({
    boundary: caen,
    primary: "Caen",
    secondary: "Normandy, France",
    displayName: "Caen, Normandy, France",
  });
  expect(boundarySuggestion({ ...caen, placeSlug: null }, "fr").displayName).toBe(
    "Caen, Normandie, France",
  );
});

test("a missing country falls back to the country code", () => {
  expect(boundarySuggestion({ ...caen, country: null }, "fr").secondary).toBe("Normandie, FRA");
});
