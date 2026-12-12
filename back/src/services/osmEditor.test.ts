import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  applyOsmPreset,
  diffOsmTags,
  type OsmCoordinate,
  type OsmDraftVertex,
  type OsmSnapNode,
  type OsmSnapTarget,
} from "@shared/osmEditor";
import { coverOsmEditorViewport, type OsmEditorTile } from "@shared/osmEditorTiles";
import { osmSandbox } from "../lib/osmServer";
import {
  findOsmFeatures,
  loadOsmFeature,
  lookupOsmWays,
  osmPublishSchema,
  publishOsmFeature,
  readOsmScopes,
  readPublishedOsmWay,
} from "./osmEditor";
import { getOsmSnappingTile, invalidateOsmSnappingTiles } from "./osmEditorTiles";

const ring: OsmCoordinate[] = [
  [2, 48],
  [2.001, 48],
  [2.001, 48.001],
  [2, 48.001],
];
const nodes = ring.map(function node([lon, lat], index) {
  return { type: "node", id: 100 + index, version: 10 + index, lon, lat };
});
const way = {
  type: "way",
  id: 42,
  version: 7,
  timestamp: "2026-01-02T12:00:00Z",
  nodes: [100, 101, 102, 103, 100],
  tags: { building: "residential", "name:zh": "住宅", "ref:local": "A&1" },
};
const base = { id: 42, version: 7 };
const snapNodes = nodes.map(({ id, version, lon, lat }): OsmSnapNode => ({
  id,
  version,
  position: [lon, lat],
}));
const originalFetch = globalThis.fetch;

afterEach(function restore() {
  mock.restore();
});

function osmStub(
  options: {
    tags?: Record<string, string>;
    context?: unknown[];
    mapResponse?: Response | ((bbox: string | null) => Response);
    upload?: Response | Error;
  } = {},
) {
  const calls: { path: string; bbox: string | null; body: BodyInit | null | undefined }[] = [];
  const elements = [...nodes, { ...way, tags: options.tags ?? way.tags }];
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async function request(input: string | URL | Request, init?: RequestInit) {
      const { origin, pathname: path, searchParams } = new URL(String(input));
      const readsFeature = path.endsWith(".json") && !path.endsWith("/permissions.json");
      expect(origin).toBe(
        osmSandbox ? "https://master.apis.dev.openstreetmap.org" : "https://api.openstreetmap.org",
      );
      const authorization = new Headers(init?.headers).get("Authorization");
      expect(authorization).toBe(readsFeature ? null : "Bearer contributor");
      calls.push({ path, bbox: searchParams.get("bbox"), body: init?.body });
      if (path.endsWith(`/way/${way.id}.json`))
        return Response.json({ elements: [elements.at(-1)] });
      if (path.endsWith("/full.json")) return Response.json({ elements });
      if (path.endsWith("/map.json") && typeof options.mapResponse === "function")
        return options.mapResponse(searchParams.get("bbox"));
      if (path.endsWith("/map.json"))
        return options.mapResponse ?? Response.json({ elements: options.context ?? elements });
      if (path.endsWith("/permissions.json"))
        return Response.json({ permissions: ["allow_openid", "allow_write_api"] });
      if (path.endsWith("/create")) return new Response("77");
      if (path.endsWith("/upload")) {
        if (options.upload instanceof Error) throw options.upload;
        const oldId = Number(/<way id="(?<id>-?\d+)"/u.exec(String(init?.body))?.groups?.id);
        const newId = oldId === -1 ? 83 : oldId;
        return (
          options.upload ??
          new Response(
            `<diffResult><way old_id="${oldId}" new_id="${newId}" new_version="8"/></diffResult>`,
          )
        );
      }
      if (path.endsWith("/close")) return new Response("");
      throw new Error(`Unexpected request ${path}`);
    }, originalFetch),
  );
  return calls;
}

test("clicking inside one editable way opens it from the area response", async () => {
  const calls = osmStub();
  const result = await lookupOsmWays({ point: [2.0005, 48.0005], footprint: [1, 47, 3, 49] });
  expect(result.way).toMatchObject({ base, ring });
  expect(result.candidates).toEqual([]);
  expect(calls).toHaveLength(1);
  const [west = 0, south = 0, east = 0, north = 0] = calls[0]?.bbox?.split(",").map(Number) ?? [];
  expect(east - west).toBeLessThan(0.005);
  expect(north - south).toBeLessThan(0.003);
});

test("overlapping and nearby ways are ready to edit from one lookup", async () => {
  const calls = osmStub({
    context: [
      ...nodes,
      way,
      {
        ...way,
        id: 43,
        version: 3,
        tags: { landuse: "construction", description: "Surveyed site" },
      },
    ],
  });
  const overlap = await lookupOsmWays({ point: [2.0005, 48.0005] });
  expect(overlap.way).toBeNull();
  expect(overlap.candidates).toMatchObject([
    { base, ring, kind: "building" },
    {
      base: { id: 43, version: 3 },
      ring,
      kind: "landuse",
      value: "construction",
      description: "Surveyed site",
    },
  ]);
  expect(calls.map(({ path }) => path)).toEqual(["/api/0.6/map.json"]);
  const outside = await lookupOsmWays({ point: [2.0011, 48.0005] });
  expect(outside.way).toBeNull();
  expect(outside.candidates).toEqual(overlap.candidates);
  const distant = await lookupOsmWays({ point: [2.005, 48.0005] });
  expect(distant).toEqual({ way: null, candidates: [] });
});

test("a visible park corner locates a way whose nodes are far from the click", async () => {
  const largeRing: OsmCoordinate[] = [
    [2, 48],
    [2.008, 48],
    [2.008, 48.008],
    [2, 48.008],
  ];
  const largeNodes = largeRing.map(([lon, lat], index) => ({ ...nodes[index], lat, lon }));
  const calls = osmStub({
    mapResponse: (bbox) => {
      const west = Number(bbox?.split(",")[0]);
      const park = { ...way, tags: { leisure: "park" } };
      return Response.json({ elements: west < 2 ? [...largeNodes, park] : [] });
    },
  });
  const result = await lookupOsmWays({
    point: [2.004, 48.004],
    footprint: [2, 48, 2.008, 48.008],
    corner: [2, 48],
  });
  expect(result.way).toMatchObject({ base, kind: null, ring: largeRing });
  expect(calls).toHaveLength(2);
});

test("keeps all ways under a click and orders smaller outlines first", async () => {
  const outerNodes = nodes.map(({ id, lat, lon, ...node }) => ({
    ...node,
    id: id + 100,
    lat: 48.0005 + (lat - 48.0005) * 2,
    lon: 2.0005 + (lon - 2.0005) * 2,
  }));
  const parks = Array.from({ length: 8 }, (_, id) => ({
    ...way,
    id: id + 10,
    nodes: way.nodes.map((ref) => ref + 100),
    tags: { leisure: "park" },
  }));
  osmStub({ context: [...nodes, ...outerNodes, ...parks, way] });
  const result = await lookupOsmWays({ point: [2.0005, 48.0005] });
  expect(result.way).toBeNull();
  expect(result.candidates.map(({ base }) => base.id)).toEqual([
    way.id,
    ...parks.map(({ id }) => id),
  ]);
});

test.each<[string, Record<string, string>]>([
  ["roundabout", { highway: "residential", junction: "roundabout" }],
  ["park tagged area=no", { leisure: "park", area: "no" }],
  ["ambiguous track", { leisure: "track" }],
  ["administrative boundary", { boundary: "administrative", area: "yes" }],
  ["untagged ring", {}],
])("excludes a closed %s from editing and snapping", async (_label, tags) => {
  const calls = osmStub({ tags });
  expect(await lookupOsmWays({ point: [2.0005, 48.0005] })).toEqual({ way: null, candidates: [] });
  expect(await findOsmFeatures([1.999, 47.999, 2.002, 48.002])).toEqual([]);
  await expect(loadOsmFeature(way.id)).rejects.toThrow("osmEditor.unsupported");
  await expect(
    publishOsmFeature({ base, tagChanges: [{ key: "name", value: "Changed" }] }, "contributor"),
  ).rejects.toThrow("osmEditor.conflict");
  expect(calls.some(({ path }) => path.endsWith("/create"))).toBe(false);
});

test("opens an explicit pedestrian area and a proposed building area", async () => {
  osmStub({
    context: [
      ...nodes,
      { ...way, tags: { highway: "pedestrian", area: "yes" } },
      { ...way, id: 43, tags: { "proposed:building": "apartments" } },
    ],
  });
  const result = await lookupOsmWays({ point: [2.0005, 48.0005] });
  expect(result.candidates.map(({ base }) => base.id)).toEqual([way.id, 43]);
});

test("simultaneous snapping requests for one tile share a download", async () => {
  const calls = osmStub();
  const [tile] = coverOsmEditorViewport([2, 48, 2.00001, 48.00001], 18, [2, 48]).tiles;
  if (!tile) throw new Error("Fixture should fit in a tile");
  const signal = new AbortController().signal;
  const [first, topology] = await Promise.all([
    getOsmSnappingTile(tile, signal),
    getOsmSnappingTile(tile, signal),
  ]);
  const owner = [{ id: 42, version: 7 }];
  expect(topology).toEqual([{ id: 42, vertices: snapNodes, walls: [owner, owner, null, owner] }]);
  expect(first).toBe(topology);
  expect(await getOsmSnappingTile(tile, signal)).toBe(topology);
  expect(calls).toHaveLength(1);
});

test("invalidation during a download keeps its old response out of the next lookup", async () => {
  const calls = osmStub();
  const tile: OsmEditorTile = [66372, 45092];
  const signal = new AbortController().signal;
  const stale = getOsmSnappingTile(tile, signal);
  invalidateOsmSnappingTiles();
  const fresh = getOsmSnappingTile(tile, signal);
  const [before, after] = await Promise.all([stale, fresh]);
  expect(after).not.toBe(before);
  expect(await getOsmSnappingTile(tile, signal)).toBe(after);
  expect(calls.filter(({ path }) => path.endsWith("/map.json"))).toHaveLength(2);
});

test("a tile abandoned while queued never gets downloaded", async () => {
  const calls = osmStub();
  const request = new AbortController();
  const first = getOsmSnappingTile([66373, 45094], new AbortController().signal);
  const abandoned = getOsmSnappingTile([66374, 45094], request.signal);
  request.abort();
  const [download, skipped] = await Promise.allSettled([first, abandoned]);
  expect(download.status).toBe("fulfilled");
  expect(skipped).toMatchObject({ status: "rejected", reason: { name: "AbortError" } });
  expect(calls).toHaveLength(1);
});

test("edits tags while preserving the node references of an existing way", async function editWay() {
  const calls = osmStub();
  const candidates = await findOsmFeatures([1.999, 47.999, 2.002, 48.002]);
  expect(candidates).toEqual([
    { id: 42, vertices: snapNodes, walls: ring.map(() => [{ id: 42, version: 7 }]) },
  ]);
  const feature = await loadOsmFeature(42);
  expect(feature).toMatchObject({ base, ring });
  const receipt = await publishOsmFeature(
    { base: feature.base, comment: "Field survey", name: 'A & "B"' },
    "contributor",
  );
  expect(receipt).toEqual({
    status: "published",
    changesetId: 77,
    wayId: 42,
    wayVersion: 8,
  });
  const changeset = calls.find(function isCreate(call) {
    return call.path.endsWith("/create");
  });
  expect(changeset?.body).toContain('<tag k="comment" v="Field survey"/>');
  const upload = calls.find(function isUpload(call) {
    return call.path.endsWith("/upload");
  });
  expect(upload?.body).toContain(
    '<modify><way id="42" changeset="77" version="7"><nd ref="100"/><nd ref="101"/><nd ref="102"/><nd ref="103"/><nd ref="100"/>',
  );
  expect(upload?.body).not.toContain("<node ");
  expect(upload?.body).toContain('<tag k="name:zh" v="住宅"/>');
  expect(upload?.body).toContain('<tag k="ref:local" v="A&amp;1"/>');
  expect(upload?.body).toContain('<tag k="name" v="A &amp; &quot;B&quot;"/>');
  expect(calls.filter(({ path }) => path.endsWith("/map.json"))).toHaveLength(1);
  expect(calls.at(-1)?.path).toEndWith("/close");
});

test("finds and edits a park using only OpenStreetMap data", async function editPark() {
  const calls = osmStub({ tags: { leisure: "park", name: "Playground" } });
  const result = await lookupOsmWays({ point: [2.0005, 48.0005] });
  expect(result).toMatchObject({ way: { base, kind: null, name: "Playground" }, candidates: [] });
  const feature = await loadOsmFeature(42);
  expect(feature).toMatchObject({ base, kind: null, value: "" });
  await publishOsmFeature(
    {
      base,
      tagChanges: [
        { key: "surface", value: "grass" },
        { key: "leisure", value: null },
      ],
    },
    "contributor",
  );
  const upload = calls.find((call) => call.path.endsWith("/upload"))?.body;
  expect(upload).toContain('<tag k="surface" v="grass"/>');
  expect(upload).not.toContain('k="leisure"');
  expect(upload).toContain('<tag k="name" v="Playground"/>');
  await expect(
    publishOsmFeature(
      osmPublishSchema.parse({
        base: null,
        ring,
        tagChanges: [{ key: "surface", value: "grass" }],
      }),
      "contributor",
    ),
  ).rejects.toThrow("osmEditor.tagFeatureType");
});

test("asks the editor to zoom in when OSM rejects a dense area", async function denseArea() {
  osmStub({
    mapResponse: new Response("You requested too many nodes (limit is 50000).", { status: 400 }),
  });
  await expect(findOsmFeatures([1.999, 47.999, 2.002, 48.002])).rejects.toThrow(
    "osmEditor.areaTooLarge",
  );
});

function cornerSnap(index: number): OsmDraftVertex {
  const node = snapNodes[index]!;
  return { position: node.position, snap: { type: "node", wayId: way.id, node } };
}

const adjoiningCorners: OsmDraftVertex[] = [
  cornerSnap(0),
  { position: [2, 47.999] },
  { position: [2.001, 47.999] },
  cornerSnap(1),
];

function adjoiningWall(ways: { id: number; version: number }[]): OsmDraftVertex[] {
  const snap: OsmSnapTarget = { type: "edge", start: snapNodes[0]!, end: snapNodes[1]!, ways };
  return [
    { position: [2.00075, 48], snap },
    { position: [2.00075, 47.999] },
    { position: [2.00025, 47.999] },
    { position: [2.00025, 48], snap },
  ];
}

test("reuses existing corners without uploading changes to the existing way or nodes", async () => {
  const calls = osmStub();
  const input = osmPublishSchema.parse({
    base: null,
    vertices: adjoiningCorners,
    preset: "building/house",
  });
  expect(await publishOsmFeature(input, "contributor")).toMatchObject({
    status: "published",
    wayId: 83,
  });
  const upload = calls.find(({ path }) => path.endsWith("/upload"))?.body;
  expect(upload).toContain(
    '<nd ref="100"/><nd ref="-2"/><nd ref="-3"/><nd ref="101"/><nd ref="100"/>',
  );
  expect(upload).not.toContain('<node id="-1"');
  expect(upload).not.toContain('<node id="-4"');
  expect(upload).not.toContain("<modify>");
});

test.each([
  ["addr:housenumber", "24"],
  ["entrance", "main"],
])("keeps %s on the outline while refusing to reuse its node", async (key, value) => {
  const calls = osmStub({
    context: [{ ...nodes[0], tags: { [key]: value } }, ...nodes.slice(1), way],
  });
  const [candidate] = await findOsmFeatures([1.999, 47.999, 2.002, 48.002]);
  expect(candidate?.vertices[0]).toMatchObject({ ...snapNodes[0], snapBlocked: true });
  expect(candidate?.vertices[1]?.snapBlocked).toBeUndefined();
  expect(candidate?.walls[0]).toEqual([{ id: way.id, version: way.version }]);
  await expect(
    publishOsmFeature(
      { base: null, vertices: adjoiningCorners, preset: "building/house" },
      "contributor",
    ),
  ).rejects.toThrow("osmEditor.snapConflict");
  expect(calls.some(({ path }) => path.endsWith("/create"))).toBe(false);
});

test("inserts both snapped corners in order into each outline sharing a wall", async () => {
  const other = {
    ...way,
    id: 43,
    version: 3,
    nodes: [101, 100, 103, 102, 101],
    tags: { landuse: "construction" },
  };
  const calls = osmStub({
    context: [...nodes, way, other],
    upload: new Response(
      '<diffResult><way old_id="42" new_id="42" new_version="8"/><way old_id="-1" new_id="83" new_version="1"/></diffResult>',
    ),
  });
  const owners = [
    { id: way.id, version: way.version },
    { id: other.id, version: other.version },
  ];
  const candidates = await findOsmFeatures([1.999, 47.999, 2.002, 48.002]);
  expect(candidates[0]?.walls[0]).toEqual(owners);
  expect(
    await publishOsmFeature(
      { base: null, vertices: adjoiningWall(owners), preset: "building/house" },
      "contributor",
    ),
  ).toMatchObject({ status: "published", wayId: 83, wayVersion: 1 });
  const upload = calls.find(({ path }) => path.endsWith("/upload"))?.body;
  expect(upload).toContain(
    '<way id="-1" changeset="77"><nd ref="-1"/><nd ref="-2"/><nd ref="-3"/><nd ref="-4"/><nd ref="-1"/>',
  );
  expect(upload).toContain(
    '<way id="42" changeset="77" version="7"><nd ref="100"/><nd ref="-4"/><nd ref="-1"/><nd ref="101"/>',
  );
  expect(upload).toContain(
    '<way id="43" changeset="77" version="3"><nd ref="101"/><nd ref="-1"/><nd ref="-4"/><nd ref="100"/>',
  );
  expect(upload).toContain('<tag k="ref:local" v="A&amp;1"/>');
  expect(upload).toContain('<tag k="landuse" v="construction"/>');
});

test("rejects stale corner or wall requests before opening a changeset", async () => {
  const calls = osmStub({
    context: [{ ...nodes[0], version: 11 }, ...nodes.slice(1), { ...way, version: 8 }],
  });
  for (const vertices of [
    adjoiningCorners,
    adjoiningWall([{ id: way.id, version: way.version }]),
  ]) {
    await expect(
      publishOsmFeature({ base: null, vertices, preset: "building/house" }, "contributor"),
    ).rejects.toThrow("osmEditor.snapConflict");
  }
  expect(calls.map(({ path }) => path)).toEqual(["/api/0.6/map.json", "/api/0.6/map.json"]);
});

test("a revision conflict during a snapped upload lets the draft reconnect", async () => {
  const calls = osmStub({ upload: new Response(null, { status: 409 }) });
  await expect(
    publishOsmFeature(
      { base: null, vertices: adjoiningCorners, preset: "building/house" },
      "contributor",
    ),
  ).rejects.toThrow("osmEditor.snapConflict");
  expect(calls.at(-1)?.path).toEndWith("/close");
});

test.each([
  { ...way, id: 43, nodes: [100, 101], tags: { highway: "residential" } },
  { ...way, id: 43, tags: { leisure: "park" } },
])("does not offer or modify a wall shared with a way outside snapping scope", async (other) => {
  const calls = osmStub({ context: [...nodes, way, other] });
  const candidates = await findOsmFeatures([1.999, 47.999, 2.002, 48.002]);
  expect(candidates.map(({ id }) => id)).toEqual([way.id]);
  const [candidate] = candidates;
  expect(candidate?.walls[0]).toBeNull();
  await expect(
    publishOsmFeature(
      {
        base: null,
        vertices: adjoiningWall([base, { id: other.id, version: other.version }]),
        preset: "building/house",
      },
      "contributor",
    ),
  ).rejects.toThrow("osmEditor.snapConflict");
  expect(calls.some(({ path }) => path.endsWith("/create"))).toBe(false);
});

test("rejects a wall connection whose inserted point would move the outline", async () => {
  const calls = osmStub();
  const vertices = adjoiningWall([{ id: way.id, version: way.version }]);
  const first = vertices[0];
  if (!first) throw new Error("Missing wall corner in fixture");
  first.position = [2.00075, 48.00005];
  await expect(
    publishOsmFeature({ base: null, vertices, preset: "building/house" }, "contributor"),
  ).rejects.toThrow("osmEditor.snapConflict");
  expect(calls.some(({ path }) => path.endsWith("/create"))).toBe(false);
});

test("rejects geometry in existing-way publish requests", () => {
  const moved: OsmCoordinate[] = [[1.9999, 48], ...ring.slice(1)];
  expect(osmPublishSchema.safeParse({ base, ring: moved, name: "Changed" }).success).toBe(false);
  expect(
    osmPublishSchema.safeParse({ base, vertices: adjoiningCorners, name: "Changed" }).success,
  ).toBe(false);
});

test("reads the published way fields and rejects an older version", async function publishedRead() {
  const tags = { building: "residential", name: "Updated project" };
  osmStub({ tags });
  expect(await readPublishedOsmWay(42, 7)).toEqual({
    tags,
    modified: new Date(way.timestamp),
    version: way.version,
    polygon: { type: "Polygon", coordinates: [[...ring, ring[0]!]] },
  });
  await expect(readPublishedOsmWay(42, 8)).rejects.toThrow("published OSM way version");
});

test("a legacy tag edit ignores child revisions and writes only the current way", async () => {
  const calls = osmStub();
  const input = osmPublishSchema.parse({
    base: { ...base, nodeVersions: [1, 1, 1, 1] },
    name: "Surveyed",
  });
  expect(await publishOsmFeature(input, "contributor")).toMatchObject({ status: "published" });
  const xml = String(calls.find(({ path }) => path.endsWith("/upload"))?.body);
  expect(xml).not.toContain("<node ");
  expect(xml).toContain(way.nodes.map((id) => `<nd ref="${id}"/>`).join(""));
});

test("refuses stale way versions before opening a changeset", async function staleNodes() {
  const calls = osmStub();
  await expect(
    publishOsmFeature(
      {
        base: { ...base, version: 6 },
        name: "Changed",
        comment: "Survey",
      },
      "contributor",
    ),
  ).rejects.toThrow("osmEditor.conflict");
  expect(
    calls.map(function path(call) {
      return call.path;
    }),
  ).toEqual(["/api/0.6/way/42.json"]);
});

test("reads an upgraded grant from OSM and reports new way and changeset IDs", async function createWay() {
  const calls = osmStub();
  expect(await readOsmScopes("contributor")).toEqual(["openid", "write_api"]);
  expect(
    await publishOsmFeature(
      osmPublishSchema.parse({ base: null, ring, preset: "landuse/construction" }),
      "contributor",
    ),
  ).toEqual({ status: "published", wayId: 83, changesetId: 77, wayVersion: 8 });
  const changeset = calls.find(function isCreate(call) {
    return call.path.endsWith("/create");
  });
  expect(changeset?.body).toBe(
    '<osm><changeset><tag k="created_by" v="Urbanist Map"/></changeset></osm>',
  );
  const upload = calls.find(function isUpload(call) {
    return call.path.endsWith("/upload");
  });
  expect(upload?.body).toContain(
    '<nd ref="-1"/><nd ref="-2"/><nd ref="-3"/><nd ref="-4"/><nd ref="-1"/>',
  );
  expect(upload?.body).toContain('<tag k="landuse" v="construction"/>');
});

test.each([
  ["building/construction", "apartments"],
  ["landuse/construction", "residential"],
])(
  "creates %s with its intended use and puts evidence on the changeset",
  async (preset, construction) => {
    const calls = osmStub();
    const input = osmPublishSchema.parse({
      base: null,
      ring,
      preset,
      construction,
      description: "First & second phase",
      opening_date: "2096-02",
      website: "https://example.org/site",
      source: "Survey & planning notice",
    });
    await publishOsmFeature(input, "contributor");
    const upload = calls.find((call) => call.path.endsWith("/upload"))?.body;
    expect(upload).toContain(`<tag k="${preset.split("/")[0]}" v="construction"/>`);
    expect(upload).toContain(`<tag k="construction" v="${construction}"/>`);
    expect(upload).toContain('<tag k="opening_date" v="2096-02"/>');
    expect(upload).toContain('<tag k="description" v="First &amp; second phase"/>');
    expect(upload).toContain('<tag k="website" v="https://example.org/site"/>');
    expect(upload).not.toContain('k="source"');
    expect(calls[0]?.body).toContain('<tag k="source" v="Survey &amp; planning notice"/>');
  },
);

test("reads original values, clears explicit blanks and preserves other tags verbatim", async () => {
  const tags = {
    building: "construction",
    construction: "museum",
    website: "legacy.example",
    description: "Old description",
    opening_date: "circa 2022",
    "description:fr": "Musée",
    source: "Old survey",
  };
  const calls = osmStub({ tags });
  expect(await loadOsmFeature(42)).toMatchObject({
    construction: tags.construction,
    website: tags.website,
    description: tags.description,
    opening_date: tags.opening_date,
  });
  await publishOsmFeature({ base, description: "", source: "New survey" }, "contributor");
  const upload = calls.find((call) => call.path.endsWith("/upload"))?.body;
  expect(upload).not.toContain('k="description"');
  for (const key of [
    "construction",
    "website",
    "opening_date",
    "description:fr",
    "source",
  ] as const)
    expect(upload).toContain(`<tag k="${key}" v="${tags[key]}"/>`);
});

test("records actual building completion and removes the obsolete construction use", async () => {
  const calls = osmStub({ tags: { building: "construction", construction: "apartments" } });
  await publishOsmFeature(
    { base, preset: "building/apartments", construction_date: "2020" },
    "contributor",
  );
  const upload = calls.find((call) => call.path.endsWith("/upload"))?.body;
  expect(upload).toContain('<tag k="construction_date" v="2020"/>');
  expect(upload).not.toContain('k="construction"');
  expect(upload).not.toMatch(/k="(?:start_date|end_date|opening_date)"/);
});

test("preserves construction use when the same way also maps a construction site", async () => {
  const calls = osmStub({
    tags: { building: "construction", landuse: "construction", construction: "residential" },
  });
  expect(await loadOsmFeature(42)).toMatchObject({ otherConstruction: true });
  await publishOsmFeature({ base, preset: "building/apartments" }, "contributor");
  expect(calls.find((call) => call.path.endsWith("/upload"))?.body).toContain(
    '<tag k="construction" v="residential"/>',
  );
});

test("publishes the previewed additions, replacements and removals on the same way", async () => {
  const tags = {
    ...way.tags,
    building: "construction",
    construction: "apartments",
    opening_hours: "Mo-Fr 09:00-17:00",
    construction_date: "1880",
  };
  const calls = osmStub({ tags });
  const feature = await loadOsmFeature(42);
  expect(feature.tags).toEqual(tags);
  const original = new Map(Object.entries(feature.tags));
  const next = new Map(original);
  applyOsmPreset(next, "building/apartments", "building/construction");
  next.delete("opening_hours");
  next.set("building:levels", "5");
  const preview = diffOsmTags(original, next);
  expect(preview).toEqual([
    { key: "building", previous: "construction", value: "apartments" },
    { key: "building:levels", previous: null, value: "5" },
    { key: "construction", previous: "apartments", value: null },
    { key: "opening_hours", previous: "Mo-Fr 09:00-17:00", value: null },
  ]);
  const input = osmPublishSchema.parse({
    base: feature.base,
    tagChanges: preview.map(({ key, value }) => ({ key, value })),
    source: "New survey",
  });
  await publishOsmFeature(input, "contributor");
  const upload = calls.find((call) => call.path.endsWith("/upload"))?.body;
  expect(upload).toContain('<tag k="building" v="apartments"/>');
  expect(upload).toContain('<tag k="building:levels" v="5"/>');
  expect(upload).not.toContain('k="construction"');
  expect(upload).not.toContain('k="opening_hours"');
  expect(upload).toContain('<tag k="construction_date" v="1880"/>');
  expect(upload).toContain('<tag k="ref:local" v="A&amp;1"/>');
  expect(upload).not.toContain('k="source"');
});

test("creates a way from raw tag edits and rejects invalid tag edits before a changeset", async () => {
  const calls = osmStub();
  for (const [tagChanges, error] of [
    [[{ key: "building", value: null }], "tagFeatureType"],
    [[{ key: " ", value: "name" }], "invalidTagKey"],
    [[{ key: "height", value: " " }], "missingTagValue"],
    [
      [
        { key: "height", value: "12" },
        { key: "height", value: "13" },
      ],
      "duplicateTagKey",
    ],
  ] as const) {
    await expect(
      publishOsmFeature(osmPublishSchema.parse({ base, tagChanges }), "contributor"),
    ).rejects.toThrow(`osmEditor.${error}`);
  }
  expect(calls.some((call) => call.path.endsWith("/create"))).toBe(false);
  await publishOsmFeature(
    osmPublishSchema.parse({
      base: null,
      ring,
      tagChanges: [
        { key: "building", value: "retail" },
        { key: "opening_hours", value: "Mo-Fr 09:00-17:00" },
      ],
    }),
    "contributor",
  );
  const upload = calls.find((call) => call.path.endsWith("/upload"))?.body;
  expect(upload).toContain('<tag k="building" v="retail"/>');
  expect(upload).toContain('<tag k="opening_hours" v="Mo-Fr 09:00-17:00"/>');
});

test("rejects invalid edits before opening a changeset", async () => {
  const calls = osmStub();
  for (const [changes, error] of [
    [{ description: "🏠".repeat(256) }, "invalidText"],
    [{ source: "x\u0000y" }, "invalidText"],
    [{ website: "javascript:alert(1)" }, "invalidWebsite"],
    [{ opening_date: "2099-02-29" }, "invalidDate"],
    [{ opening_date: "2001" }, "openingInPast"],
    [{ construction_date: "2099" }, "completionInFuture"],
    [{ construction: "apartments" }, "unsupported"],
  ] as const) {
    await expect(
      publishOsmFeature(
        {
          base: null,
          vertices: ring.map((position) => ({ position })),
          preset: "landuse/construction",
          ...changes,
        },
        "contributor",
      ),
    ).rejects.toThrow(`osmEditor.${error}`);
  }
  await expect(publishOsmFeature({ base, source: "survey" }, "contributor")).rejects.toThrow(
    "osmEditor.noChanges",
  );
  expect(calls.some((call) => call.path.endsWith("/create"))).toBe(false);
});

test("preserves the changeset link when an upload response is lost", async function lostResponse() {
  const calls = osmStub({ upload: new Error("connection lost") });
  expect(
    await publishOsmFeature(
      {
        base: null,
        vertices: ring.map((position) => ({ position })),
        preset: "building/yes",
        comment: "Survey",
      },
      "contributor",
    ),
  ).toEqual({ status: "unknown", wayId: null, changesetId: 77 });
  expect(
    calls.map(function path(call) {
      return call.path.split("/").at(-1);
    }),
  ).toEqual(["create", "upload", "close"]);
});

test("links only to an existing way on the destination server when an edit response is lost", async function lostEditResponse() {
  osmStub({ upload: new Error("connection lost") });
  expect(await publishOsmFeature({ base, name: "Changed" }, "contributor")).toEqual({
    status: "unknown",
    wayId: 42,
    changesetId: 77,
  });
});

test("does not upload if the new polygon intersects itself", async function invalidPolygon() {
  const calls = osmStub();
  const crossing: OsmCoordinate[] = [
    [2, 48],
    [2.001, 48.001],
    [2.001, 48],
    [2, 48.001],
  ];
  await expect(
    publishOsmFeature(
      {
        base: null,
        vertices: crossing.map((position) => ({ position })),
        preset: "building/yes",
        comment: "Survey",
      },
      "contributor",
    ),
  ).rejects.toThrow("osmEditor.invalidPolygon");
  expect(calls).toEqual([]);
});
