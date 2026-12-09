import { expect, test } from "bun:test";
import {
  formatProjectCapacity,
  formatProjectHeight,
  formatProjectLevels,
  formatProjectStreet,
} from "./projectFacts";

test("formats height values in meters when no unit is written", () => {
  expect(formatProjectHeight({ height: "12" })).toBe("12 m");
  expect(formatProjectHeight({ height: "12,5 m" })).toBe("12.5 m");
  expect(formatProjectHeight({ height: "~30" })).toBe("~30 m");
  expect(formatProjectHeight({ height: "40 ft" })).toBe("40 ft");
  expect(formatProjectHeight({ height: "12;15" })).toBe("12 m");
  expect(formatProjectHeight({ height: "unknown" })).toBe("");
  expect(formatProjectHeight(null)).toBe("");
});

test("keeps the first numeric building:levels value", () => {
  expect(formatProjectLevels({ "building:levels": "3" })).toBe("3");
  expect(formatProjectLevels({ "building:levels": "3;4" })).toBe("3");
  expect(formatProjectLevels({ "building:levels": "3,5" })).toBe("3.5");
  expect(formatProjectLevels({ "building:levels": "ground" })).toBe("");
});

test("builds a street address from its OSM parts", () => {
  expect(formatProjectStreet({ "addr:housenumber": "12", "addr:street": "Rue de la Paix" })).toBe(
    "12 Rue de la Paix",
  );
  expect(formatProjectStreet({ "addr:street": "Rue de la Paix" })).toBe("Rue de la Paix");
  expect(formatProjectStreet({ "addr:postcode": "75002", "addr:city": "Paris" })).toBe("");
});

test("formats capacity as a localized number and drops non-numeric values", () => {
  expect(formatProjectCapacity({ capacity: "1200" }, "en")).toBe("1,200");
  expect(formatProjectCapacity({ capacity: "1 200 places" }, "en")).toBe("1,200");
  expect(formatProjectCapacity({ capacity: "yes" }, "en")).toBe("");
});
