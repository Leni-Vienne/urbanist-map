import { expect, test } from "bun:test";
import { evaluateArealProject } from "./osmArealPolicy";

function project(tags: Record<string, string>, area = 1_000) {
  return evaluateArealProject(tags, area, "way/123", "2026-12-06T12:00:00Z", 7);
}

test("indexes new and converted ways and drops an outline when construction ends", () => {
  expect(project({ building: "apartments", name: "Site" })).toBeNull();
  expect(
    project({ building: "construction", construction: "apartments", name: "Site" }, 10),
  ).toMatchObject({
    display_name: "Site",
    transport_type: "building",
    building_category: "residential",
    project_status: "under_construction",
    osm_ids: ["way/123"],
    osm_way_version: 7,
  });
  expect(
    project({ landuse: "construction", construction: "park", name: "Site" }, 10),
  ).toMatchObject({ transport_type: "park" });
  expect(project({ leisure: "park", name: "Site" })).toBeNull();
});

test("keeps the existing areal precedence and future-use rules", () => {
  expect(project({ landuse: "retail", "planned:landuse": "residential" })).toMatchObject({
    building_category: "residential",
    project_status: "planned",
  });
  expect(project({ landuse: "retail", "planned:landuse": "yes" }, 100)).toBeNull();
  expect(project({ landuse: "construction", "construction:railway": "subway" })).toMatchObject({
    transport_type: "building",
  });
  expect(project({ planned: "cultural_centre", name: "Future Centre" })).toMatchObject({
    transport_type: "building",
    project_status: "planned",
  });
  expect(project({ planned: "yes", proposed: "yes", construction: "yes" })).toMatchObject({
    project_status: "proposed",
  });
  expect(project({ boundary: "protected_area", proposed: "park" }, 10)).toMatchObject({
    transport_type: "park",
  });
});

test("excludes administrative, utility, and linear features before applying area", () => {
  for (const stage of ["construction", "proposed", "planned"]) {
    expect(project({ boundary: stage, [stage]: "administrative" })).toBeNull();
    expect(
      project({ boundary: stage, [stage]: "yes", [`${stage}:boundary`]: "administrative" }),
    ).toBeNull();
  }
  expect(project({ boundary: "administrative", proposed: "yes" })).toBeNull();
  expect(project({ landuse: "construction", man_made: "pipeline" })).toBeNull();
  expect(project({ building: "construction", highway: "cycleway" })).toBeNull();
});

test("treats future amenity targets as development areas", () => {
  expect(project({ "proposed:amenity": "prison", name: "Prison" })).toMatchObject({
    transport_type: "building",
    project_status: "proposed",
  });
  expect(project({ "construction:amenity": "school", name: "School" })).toMatchObject({
    transport_type: "building",
    project_status: "under_construction",
  });
  expect(project({ "proposed:amenity": "no", name: "Nothing" })).toBeNull();
});

test("applies the 400 square metre floor area gate to generic developments", () => {
  const tags = { building: "construction", "building:levels": "2" };
  expect(project(tags, 199)).toBeNull();
  expect(project(tags, 200)).toMatchObject({ area_sqm: 200 });
  for (const levels of ["", "unknown", "0", "-2"]) {
    const generic = { ...tags, "building:levels": levels };
    expect(project(generic, 399)).toBeNull();
    expect(project(generic, 400)).toMatchObject({ area_sqm: 400 });
  }
  expect(project({ building: "construction", name: "Site" }, 10)).not.toBeNull();
  expect(project({ "planned:landuse": "education" }, 10)).not.toBeNull();
});

test("keeps the name precedence and source link from the areal extractor", () => {
  const tags = { planned: "yes", description: "Future site (draft) https://example.com/plan" };
  expect(project({ ...tags, name: "Project" })).toMatchObject({
    display_name: "Project",
    description: "Future site (draft)",
    source: "https://example.com/plan",
  });
  expect(project({ ...tags, "name:en": "Project" })).toMatchObject({ display_name: "Future site" });
  expect(project({ proposed: "park", "name:en": "Future park", ref: "2" }, 10.5)).toMatchObject({
    display_name: null,
    area_sqm: 10,
  });
});
