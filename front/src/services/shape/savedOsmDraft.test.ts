import { expect, test } from "bun:test";
import { isSavedOsmDraft, type SavedOsmDraft } from "./savedOsmDraft";

const base = {
  base: { id: 1, version: 2 },
  kind: "building",
  value: "yes",
  ring: [
    [2, 48],
    [2.001, 48],
    [2.001, 47.999],
  ],
} as unknown as SavedOsmDraft["base"];

const empty = {
  userId: "user-1",
  base: null,
  source: "",
  newTagKey: "",
  tags: [],
  guidedFields: [],
};

test("accepts an empty draft and a fully shaped one", () => {
  expect(isSavedOsmDraft(empty)).toBeTrue();
  expect(isSavedOsmDraft({ ...empty, base: { ...base, kind: null, value: "" } })).toBeTrue();
  expect(
    isSavedOsmDraft({
      ...empty,
      base,
      tags: [["building", "yes"]],
      guidedFields: ["name"],
      source: "survey",
      newTagKey: "opening_date",
      geometry: { vertices: [{ position: [2, 48] }], closed: true },
    }),
  ).toBeTrue();
});

test("rejects the pre-geometry draft format instead of migrating it", () => {
  expect(
    isSavedOsmDraft({
      userId: "user-1",
      base: null,
      ring: [[2, 48]],
      preset: "building/yes",
      details: { name: "Old" },
      name: "Old",
    }),
  ).toBeFalse();
});

test("rejects a base that cannot be read", () => {
  expect(isSavedOsmDraft({ ...empty, base: {} })).toBeFalse();
  expect(
    isSavedOsmDraft({
      ...empty,
      base: { base: { id: "1", version: 2 }, kind: "building", value: "yes", ring: [] },
    }),
  ).toBeFalse();
  expect(isSavedOsmDraft({ userId: "user-1" })).toBeFalse();
});

test("rejects malformed nested fields before restore touches them", () => {
  expect(isSavedOsmDraft({ ...empty, userId: 1 })).toBeFalse();
  expect(isSavedOsmDraft({ ...empty, tags: [["building"]] })).toBeFalse();
  expect(isSavedOsmDraft({ ...empty, geometry: { vertices: [], closed: "yes" } })).toBeFalse();
  expect(isSavedOsmDraft({ ...empty, removedConstruction: { preset: "a" } })).toBeFalse();
});
