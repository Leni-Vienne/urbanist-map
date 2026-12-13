import { expect, test } from "bun:test";
import {
  changePreset,
  inspectDraft,
  openDraft,
  restoreDraft,
  serializeDraft,
  setTag,
} from "./osmDraft";
import type { OsmCoordinate, OsmDraftVertex } from "@shared/osmEditor";

const way = {
  base: { id: 2, version: 3 },
  ring: [
    [2, 48],
    [2.001, 48],
    [2.001, 47.999],
  ] satisfies OsmCoordinate[],
  tags: {
    building: "museum",
    name: "  Musée ",
    opening_date: "circa 2022",
    website: "old.example",
  },
  projectId: "project-b",
};

const corner: OsmDraftVertex = {
  position: [1, 2],
  snap: { type: "node", wayId: 7, node: { id: 8, version: 3, position: [1, 2] } },
};

test("a draft stays clean until the first corner or field edit, including after Escape", () => {
  const draft = openDraft();
  expect(inspectDraft(draft)).toMatchObject({ dirty: false, input: null });
  draft.polygon?.place(corner);
  expect(inspectDraft(draft)).toMatchObject({ dirty: true, input: null });
  draft.polygon?.cancel();
  expect(inspectDraft(draft).dirty).toBeFalse();
  draft.newTagKey = "addr:city";
  expect(inspectDraft(draft)).toMatchObject({ dirty: true, input: null });
  draft.newTagKey = "";
  draft.source = "survey";
  expect(inspectDraft(draft).dirty).toBeTrue();
});

test("authorization restores a partial drawing, including its snap, and a closed drawing can publish", () => {
  const draft = openDraft();
  draft.polygon?.place(corner);
  changePreset(draft, null, "building/yes");
  const restored = restoreDraft(serializeDraft(draft, "owner"), "owner");
  expect(inspectDraft(restored).input).toBeNull();
  restored.polygon?.place({ position: [2, 2] });
  restored.polygon?.place({ position: [2, 3] });
  restored.polygon?.finish();
  const input = inspectDraft(restored).input;
  expect(input?.vertices?.[0]).toEqual(corner);
  expect(input?.base).toBeNull();
  restored.polygon?.step(-1);
  expect(inspectDraft(restored).input).toBeNull();
  expect(input?.vertices).toHaveLength(3);
});

test("a card entry point can restore a different way with its actual opening version and project", () => {
  const draft = openDraft(way);
  expect(inspectDraft(draft)).toMatchObject({ dirty: false, input: null });
  setTag(draft, "description", "  Survey  ", true);
  draft.source = "notes";
  const text = serializeDraft(draft, "owner");
  expect(() => restoreDraft(text, "different")).toThrow();
  const restored = restoreDraft(text, "owner");
  expect(restored.way).toEqual(way);
  expect(restored.source).toBe("notes");
  expect(inspectDraft(restored).input).toEqual({
    base: way.base,
    tagChanges: [{ key: "description", previous: null, value: "Survey" }],
  });
});

test("rejects malformed or mixed draft data before opening it", () => {
  const data: Record<string, unknown> = JSON.parse(serializeDraft(openDraft(), "owner"));
  for (const invalid of [
    { userId: 1 },
    { tags: [["building"]] },
    { guidedFields: ["building"] },
    { removedConstruction: { preset: "building/construction" } },
    { geometry: { closed: true, vertices: [corner] } },
    { geometry: { closed: false, vertices: [{ position: [1, 2], snap: { type: "node" } }] } },
    { geometry: { closed: false, vertices: [{ position: [1, 91] }] } },
    { base: way },
    { base: { ...way, tags: undefined }, geometry: undefined },
    { base: { ...way, base: { id: "2", version: 2 } }, geometry: undefined },
  ]) {
    expect(() => restoreDraft(JSON.stringify({ ...data, ...invalid }), "owner")).toThrow();
  }
  expect(() => restoreDraft('{"userId":"owner","preset":"building/yes"}', "owner")).toThrow();
});

test("a guided blank removes the tag, an incomplete raw row blocks review", () => {
  const draft = openDraft(way);
  setTag(draft, "name", "", true);
  expect(inspectDraft(draft).input?.tagChanges).toEqual([
    { key: "name", previous: way.tags.name, value: null },
  ]);
  setTag(draft, "name", "");
  expect(inspectDraft(draft).errors.get("name")).toBe("missingTagValue");
  expect(inspectDraft(draft).input).toBeNull();
  setTag(draft, "name", "  Raw  ");
  expect(inspectDraft(draft).input?.tagChanges[0]?.value).toBe("  Raw  ");
  setTag(draft, "name", way.tags.name, true);
  expect(inspectDraft(draft).dirty).toBeFalse();
});

test.each([
  ["website", "javascript:alert(1)", "invalidWebsite"],
  ["opening_date", "2099-02-29", "invalidDate"],
  ["opening_date", "2001", "openingInPast"],
  ["construction_date", "2099", "completionInFuture"],
  ["description", "🏠".repeat(256), "invalidText"],
] as const)("checks changed guided %s values", (key, value, error) => {
  const draft = openDraft(way);
  setTag(draft, key, value, true);
  expect(inspectDraft(draft).errors.get(key)).toBe(error);
  expect(inspectDraft(draft).input).toBeNull();
});

test.each(["2020", "2020-02", "2020-02-29"])("preserves date precision for %s", (value) => {
  const draft = openDraft(way);
  setTag(draft, "construction_date", value, true);
  expect(inspectDraft(draft).input?.tagChanges[0]?.value).toBe(value);
});

test("switching construction categories replaces the previous preset only on a new outline", () => {
  const draft = openDraft();
  changePreset(draft, null, "building/construction");
  setTag(draft, "construction", "house", true);
  changePreset(draft, "building/construction", "landuse/construction");
  expect([...draft.tags]).toEqual([["landuse", "construction"]]);
  changePreset(draft, "landuse/construction", "building/construction");
  expect(draft.tags.get("construction")).toBe("house");
  const existing = openDraft(way);
  setTag(existing, "building", null);
  expect(inspectDraft(existing)).toMatchObject({ typeError: true, input: null });
});

test("raw edits can keep an unlisted original use or an area outside the guided categories", () => {
  const park = openDraft({ ...way, tags: { leisure: "park" } });
  setTag(park, "opening_date", "circa 1999");
  expect(inspectDraft(park).input?.tagChanges[0]?.value).toBe("circa 1999");
  const museum = openDraft(way);
  setTag(museum, "name", "Art");
  expect(inspectDraft(museum).input?.tagChanges).toHaveLength(1);
});
