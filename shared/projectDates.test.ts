import { expect, test } from "bun:test";
import { formatProjectDate, readProjectDates } from "./projectDates";
import { deriveSourceUrl, projectDescription } from "./projectProperties";

test("distinguishes a building's original completion from its expected opening", () => {
  expect(
    readProjectDates(
      {
        building: "apartments",
        construction: "yes",
        construction_date: "1994",
        start_date: "1994",
        opening_date: "2028-06",
      },
      "under_construction",
    ),
  ).toEqual([
    { key: "built", value: "1994" },
    { key: "expectedOpening", value: "2028-06" },
  ]);
});

test("interprets start_date according to the mapped feature", () => {
  expect(
    readProjectDates(
      {
        landuse: "construction",
        start_date: "2025-02-13",
        construction_start_expected: "2025-02",
        end_date: "2028",
      },
      "under_construction",
    ),
  ).toEqual([{ key: "constructionStarted", value: "2025-02-13" }]);
  expect(readProjectDates({ building: "apartments", start_date: "1994" }, "completed")).toEqual([
    { key: "featureSince", value: "1994" },
  ]);
  expect(readProjectDates({ "disused:amenity": "library", end_date: "2024" }, "proposed")).toEqual([
    { key: "endOfUse", value: "2024" },
  ]);
});

test("requires explicit lifecycle tags to display an end-of-use date", () => {
  expect(
    readProjectDates(
      {
        landuse: "construction",
        start_date: "2025-03-02",
        end_date: "2030-01-01",
        opening_hours: "closed",
      },
      "under_construction",
    ),
  ).toEqual([{ key: "constructionStarted", value: "2025-03-02" }]);
  expect(readProjectDates({ building: "apartments", end_date: "2030" }, "completed")).toEqual([]);
});

test("keeps calendar precision and avoids asserting unclear or invalid dates", () => {
  expect(formatProjectDate("1994", "en-US")).toBe("1994");
  expect(formatProjectDate("1994-06", "fr-FR")).toBe("juin 1994");
  expect(formatProjectDate("1994-06-15", "en-US")).toBe("June 15, 1994");
  expect(
    readProjectDates(
      {
        building: "construction",
        construction_date: "2025",
        start_date: "2025",
        opening_date: "2028-02-30",
      },
      "under_construction",
    ),
  ).toEqual([]);
  expect(
    readProjectDates({ building: "apartments", construction_date: "2099" }, "completed"),
  ).toEqual([]);
});

test("derives descriptions and source links from imported properties", () => {
  expect(projectDescription({ description: "  An apartment conversion  " })).toBe(
    "An apartment conversion",
  );
  expect(
    deriveSourceUrl({
      source: "survey; https://example.com/permit",
      website: "https://example.com",
    }),
  ).toBe("https://example.com/permit");
  expect(
    deriveSourceUrl({
      "source:url": "https://example.com/source",
      source: "https://example.com/other",
    }),
  ).toBe("https://example.com/source");
  expect(projectDescription(null)).toBeNull();
  expect(deriveSourceUrl({ source: 42, website: "https://example.com" })).toBe(
    "https://example.com",
  );
});
