import { expect, test } from "bun:test";
import { matchPlaceLabel, placeLabel } from "./placeLabel";

const london = { name: "London", lng: -0.1277, lat: 51.5075 };
const greaterLondon = { name: "Greater London", nameEn: null, slug: "greater-london" };
const westminster = { name: "City of Westminster", nameEn: null, slug: "westminster" };

test("the label must name a covering place, even when only one boundary covers it", () => {
  expect(matchPlaceLabel(london, [westminster, greaterLondon])).toBe("greater-london");
  expect(matchPlaceLabel(london, [westminster])).toBeNull();
  expect(matchPlaceLabel({ ...london, name: "City of London" }, [greaterLondon])).toBeNull();
  expect(matchPlaceLabel({ ...london, name: "Westminster" }, [greaterLondon, westminster])).toBe(
    "westminster",
  );
});

test("exact native and English names beat administrative variants, ambiguous names stay inactive", () => {
  const city = { name: "London", nameEn: null, slug: "london" };
  expect(matchPlaceLabel(london, [greaterLondon, city])).toBe("london");
  expect(matchPlaceLabel(london, [city, { ...city, slug: "another" }])).toBeNull();
  const tokyo = { name: "東京都", nameEn: "Tokyo", slug: "tokyo" };
  expect(matchPlaceLabel({ name: "東京", nameEn: "Tokyo", lng: 139.76, lat: 35.67 }, [tokyo])).toBe(
    "tokyo",
  );
  expect(placeLabel.safeParse({ ...london, lng: 181 }).success).toBeFalse();
});
