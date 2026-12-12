import { TRPCError } from "@trpc/server";
import * as z from "zod";
import {
  applyOsmPreset,
  constructionUses,
  diffOsmTags,
  hasOtherOsmConstruction,
  isConstructionPreset,
  isOsmEditorArea,
  isOsmText,
  osmDateField,
  osmDetailKeys,
  osmEditorFeatureKind,
  osmFieldError,
  osmPresets,
  osmTagError,
  positionOnOsmSegment,
  roundOsmCoordinate,
  type OsmAreaWay,
  type OsmCoordinate,
  type OsmDraftVertex,
} from "@shared/osmEditor";
import { polygonFromRing } from "@shared/geometry";
import type { OsmBounds } from "@shared/osmEditorTiles";
import { osmApi } from "../lib/osmServer";
import { logger } from "./logger";
import {
  indexOsmWalls,
  isAddressOrEntranceNode,
  isEditableOsmArea,
  isOsmRing,
  isOsmSnapOutline,
  nodeIndex,
  osmDataSchema,
  osmElementId as elementId,
  osmLatitude as latitude,
  osmLongitude as longitude,
  osmVersion,
  planOsmConnections,
  type OsmData,
  type OsmNode,
  type OsmWay,
} from "./osmTopology";

const agent = "UrbanistMapEditor/1.0 (https://urbanistmap.org; contact@urbanistmap.org)";
let activeDownloads = 0;
const coordinate = z.tuple([longitude, latitude]);
const wayRevision = z.object({ id: elementId, version: osmVersion });
const snapNode = wayRevision.extend({ position: coordinate });
const draftVertex = z.object({
  position: coordinate,
  snap: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("node"), wayId: elementId, node: snapNode }),
      z.object({
        type: z.literal("edge"),
        start: snapNode,
        end: snapNode,
        ways: z.array(wayRevision).min(1),
      }),
    ])
    .optional(),
});

export const osmWayIdSchema = z.object({ id: elementId });
export const osmWayLookupSchema = z.object({
  point: coordinate,
  footprint: z.tuple([longitude, latitude, longitude, latitude]).optional(),
  corner: coordinate.optional(),
});
const changesSchema = {
  tagChanges: z.array(z.object({ key: z.string(), value: z.string().nullable() })).optional(),
  name: z.string().optional(),
  description: z.string().trim().optional(),
  website: z.string().trim().optional(),
  opening_date: z.string().trim().optional(),
  construction_date: z.string().trim().optional(),
  construction: z.string().optional(),
  source: z.string().trim().optional(),
  comment: z.string().trim().refine(isOsmText, "osmEditor.invalidComment").optional(),
};
const newWaySchema = z.object({
  ...changesSchema,
  base: z.null(),
  preset: z.enum(osmPresets).optional(),
});
export const osmPublishSchema = z.union([
  newWaySchema.extend({
    vertices: z.array(draftVertex).min(3).max(1999),
    ring: z.never().optional(),
  }),
  newWaySchema
    .extend({
      ring: z.array(coordinate).min(3).max(1999),
      vertices: z.never().optional(),
    })
    .transform(({ ring, ...input }) => ({
      ...input,
      vertices: ring.map((position): OsmDraftVertex => ({ position })),
    })),
  z.object({
    ...changesSchema,
    base: wayRevision,
    ring: z.never().optional(),
    vertices: z.never().optional(),
    preset: z.enum(osmPresets).optional(),
  }),
]);

type PublishInput = z.infer<typeof osmPublishSchema>;
type FeatureKind = ReturnType<typeof osmEditorFeatureKind>;
type EditableWay = { way: OsmWay; kind: FeatureKind };
type Feature = EditableWay & { nodes: OsmNode[] };

function osmFailure(status: number): TRPCError {
  if (status === 401)
    return new TRPCError({ code: "UNAUTHORIZED", message: "osmEditor.authorize" });
  if (status === 403)
    return new TRPCError({ code: "FORBIDDEN", message: "osmEditor.osmForbidden" });
  if (status === 404 || status === 410)
    return new TRPCError({ code: "NOT_FOUND", message: "osmEditor.missing" });
  if (status === 409 || status === 412) return editConflict();
  if (status === 429)
    return new TRPCError({ code: "TOO_MANY_REQUESTS", message: "osmEditor.rateLimited" });
  return new TRPCError({ code: "BAD_GATEWAY", message: "osmEditor.apiError" });
}

async function osmRequest(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("User-Agent", agent);
  headers.set("Referer", "https://urbanistmap.org/");
  return fetch(`${osmApi}${path}`, {
    ...init,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(9_000),
  });
}

async function readOsmJson(path: string, token?: string): Promise<unknown> {
  if (activeDownloads >= 2) throw osmFailure(429);
  activeDownloads += 1;
  try {
    const response = await osmRequest(path, {
      cache: "no-store",
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (token && response.status === 401) return { permissions: [] };
    if (
      response.status === 400 &&
      path.startsWith("/map.json?") &&
      (await response.text()).includes("too many nodes")
    )
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.areaTooLarge" });
    if (!response.ok) throw osmFailure(response.status);
    return await response.json();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw osmFailure(502);
  } finally {
    activeDownloads -= 1;
  }
}

async function readElements(path: string): Promise<OsmData> {
  const data = osmDataSchema.safeParse(await readOsmJson(path));
  if (!data.success) throw osmFailure(502);
  return data.data.elements;
}

export async function readOsmScopes(token: string): Promise<string[]> {
  const data = z
    .object({ permissions: z.array(z.string()) })
    .safeParse(await readOsmJson("/permissions.json", token));
  if (!data.success) throw osmFailure(502);
  return data.data.permissions.flatMap(function scope(value) {
    return value.startsWith("allow_") ? [value.slice(6)] : [];
  });
}

function findFeature(way: OsmWay, index: Map<number, OsmNode>): Feature | null {
  if (!isOsmRing(way)) return null;
  const nodes: OsmNode[] = [];
  for (const id of way.nodes.slice(0, -1)) {
    const node = index.get(id);
    if (!node) return null;
    nodes.push(node);
  }
  return { way, nodes, kind: osmEditorFeatureKind(way.tags) };
}

async function readFeature(id: number): Promise<Feature> {
  const elements = await readElements(`/way/${id}/full.json`);
  const way = elements.find(function matches(element): element is OsmWay {
    return element.type === "way" && element.id === id;
  });
  const feature = way && findFeature(way, nodeIndex(elements));
  if (!feature) throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.unsupported" });
  return feature;
}

function featureRing(feature: Feature): OsmCoordinate[] {
  return feature.nodes.map(function position(node): OsmCoordinate {
    return [node.lon, node.lat];
  });
}

export async function readPublishedOsmWay(id: number, minimumVersion: number) {
  const feature = await readFeature(id);
  const modified = new Date(feature.way.timestamp ?? "");
  if (feature.way.version < minimumVersion || !Number.isFinite(modified.getTime()))
    throw new Error("Could not read the published OSM way version");
  return {
    modified,
    version: feature.way.version,
    tags: feature.way.tags ?? {},
    polygon: polygonFromRing(featureRing(feature)),
  };
}

function boundsForCoordinates(coordinates: OsmCoordinate[]): OsmBounds {
  const padding = 0.000001;
  const lons = coordinates.map(([lon]) => lon);
  const lats = coordinates.map(([, lat]) => lat);
  return [
    Math.max(-180, Math.min(...lons) - padding),
    Math.max(-90, Math.min(...lats) - padding),
    Math.min(180, Math.max(...lons) + padding),
    Math.min(90, Math.max(...lats) + padding),
  ];
}

function editConflict(): TRPCError {
  return new TRPCError({ code: "CONFLICT", message: "osmEditor.conflict" });
}

export async function loadOsmFeature(id: number) {
  const feature = await readFeature(id);
  if (!isEditableOsmArea(feature.way))
    throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.unsupported" });
  return openWay(feature);
}

function openWay(feature: Feature, ring = featureRing(feature)) {
  const { way, kind } = feature;
  const tags = way.tags ?? {};
  return {
    base: { id: way.id, version: way.version },
    kind,
    value: kind ? (tags[kind] ?? "") : "",
    name: tags.name ?? "",
    description: tags.description ?? "",
    website: tags.website ?? "",
    opening_date: tags.opening_date ?? "",
    construction_date: tags.construction_date ?? "",
    construction: tags.construction ?? "",
    otherConstruction:
      kind !== null && hasOtherOsmConstruction(new Map(Object.entries(tags)), kind),
    tags,
    ring,
  };
}

function measureOutline(point: OsmCoordinate, ring: OsmCoordinate[], longitudeScale: number) {
  const offsets = ring.map(([lon, lat]): OsmCoordinate => [
    (((lon - point[0] + 540) % 360) - 180) * longitudeScale,
    lat - point[1],
  ]);
  let inside = false;
  let distance = Infinity;
  let twiceArea = 0;
  for (const [i, start] of offsets.entries()) {
    const end = offsets[(i + 1) % offsets.length];
    if (!end) continue;
    const [x, y] = start;
    const [nx, ny] = end;
    twiceArea += x * ny - nx * y;
    if (y > 0 !== ny > 0 && x - (y * (nx - x)) / (ny - y) > 0) inside = !inside;
    const projection = positionOnOsmSegment([0, 0], start, end);
    let closest = start;
    if (projection && projection.fraction > 0)
      closest = projection.fraction >= 1 ? end : projection.position;
    distance = Math.min(distance, Math.hypot(...closest));
  }
  return { distance: inside ? 0 : distance * 111_320, area: Math.abs(twiceArea) / 2 };
}

function lookupBounds([lon, lat]: OsmCoordinate, footprint?: OsmBounds): OsmBounds {
  const scale = Math.max(0.08, Math.cos((lat * Math.PI) / 180));
  const dy = 35 / 111_320;
  const dx = dy / scale;
  const limit = 160 / 35;
  const [west, south, east, north] = footprint ?? [lon, lat, lon, lat];
  return [
    Math.max(-180, lon - dx * limit, Math.min(lon, west) - dx),
    Math.max(-90, lat - dy * limit, Math.min(lat, south) - dy),
    Math.min(180, lon + dx * limit, Math.max(lon, east) + dx),
    Math.min(90, lat + dy * limit, Math.max(lat, north) + dy),
  ];
}

export async function lookupOsmWays({
  point,
  footprint,
  corner,
}: z.infer<typeof osmWayLookupSchema>) {
  const matches = new Map<
    number,
    { feature: Feature; ring: OsmCoordinate[]; distance: number; area: number }
  >();
  const scale = Math.max(0.08, Math.cos((point[1] * Math.PI) / 180));
  async function search(bounds: OsmBounds): Promise<void> {
    const elements = await readElements(`/map.json?bbox=${bounds.join(",")}`);
    const nodes = nodeIndex(elements);
    for (const way of elements) {
      if (way.type !== "way" || matches.has(way.id) || !isEditableOsmArea(way)) continue;
      const feature = findFeature(way, nodes);
      if (!feature) continue;
      const ring = featureRing(feature);
      const measure = measureOutline(point, ring, scale);
      if (measure.distance <= 30) matches.set(way.id, { feature, ring, ...measure });
    }
  }
  const bounds = lookupBounds(point, footprint);
  await search(bounds);
  const [west, south, east, north] = bounds;
  if (
    corner &&
    (corner[0] < west || corner[0] > east || corner[1] < south || corner[1] > north) &&
    Math.hypot((corner[0] - point[0]) * scale, corner[1] - point[1]) < 0.02
  )
    await search(lookupBounds(corner));

  const ordered = [...matches.values()].toSorted(
    (a, b) => a.distance - b.distance || a.area - b.area || a.feature.way.id - b.feature.way.id,
  );
  const hits = ordered.filter(({ distance }) => distance <= 0.05);
  const [first] = hits;
  if (hits.length === 1 && first)
    return { way: openWay(first.feature, first.ring), candidates: [] };
  return {
    way: null,
    candidates: (hits.length > 0 ? hits : ordered.slice(0, 8)).map(({ feature, ring }) =>
      openWay(feature, ring),
    ),
  };
}

export async function findOsmFeatures(bounds: OsmBounds): Promise<OsmAreaWay[]> {
  const elements = await readElements(`/map.json?bbox=${bounds.join(",")}`);
  const nodes = nodeIndex(elements);
  const { wallWays } = indexOsmWalls(elements);
  const [west, south, east, north] = bounds;
  function inside(node: OsmNode): boolean {
    return node.lon >= west && node.lon <= east && node.lat >= south && node.lat <= north;
  }
  return elements.flatMap((element) => {
    if (element.type !== "way" || !isOsmSnapOutline(element)) return [];
    const feature = findFeature(element, nodes);
    if (!feature || !feature.nodes.some(inside)) return [];
    const vertices = feature.nodes.map((node): OsmAreaWay["vertices"][number] => ({
      id: node.id,
      version: node.version,
      position: [node.lon, node.lat],
      ...(isAddressOrEntranceNode(node) && { snapBlocked: true }),
    }));
    const walls = feature.nodes.map((node, i) => {
      const next = feature.nodes[(i + 1) % feature.nodes.length];
      if (!next || (!inside(node) && !inside(next))) return null;
      return wallWays(node.id, next.id)?.map(({ id, version }) => ({ id, version })) ?? null;
    });
    return [{ id: element.id, vertices, walls }];
  });
}

function cross(a: OsmCoordinate, b: OsmCoordinate, c: OsmCoordinate): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function intersects(
  a: OsmCoordinate,
  b: OsmCoordinate,
  c: OsmCoordinate,
  d: OsmCoordinate,
): boolean {
  return (
    Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) &&
    Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) &&
    Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) &&
    Math.max(c[1], d[1]) >= Math.min(a[1], b[1]) &&
    cross(a, b, c) * cross(a, b, d) <= 0 &&
    cross(c, d, a) * cross(c, d, b) <= 0
  );
}

function validRing(input: OsmCoordinate[]): OsmCoordinate[] {
  const ring = input.map(roundOsmCoordinate);
  const first = ring[0];
  if (
    !first ||
    new Set(
      ring.map(function key(point) {
        return point.join(",");
      }),
    ).size !== ring.length
  )
    throw invalidPolygon();
  let area = 0;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length];
    if (!b || Math.abs(a[0] - b[0]) > 180) throw invalidPolygon();
    area += cross(first, a, b);
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) break;
      const c = ring[j];
      const d = ring[(j + 1) % ring.length];
      if (c && d && intersects(a, b, c, d)) throw invalidPolygon();
    }
  }
  if (Math.abs(area) < 1e-14) throw invalidPolygon();
  return ring;
}

function invalidPolygon(): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.invalidPolygon" });
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\t", "&#9;");
}

function tagXml([key, value]: [string, string]): string {
  return `<tag k="${escapeXml(key)}" v="${escapeXml(value)}"/>`;
}

function nodeXml(id: number, [lon, lat]: OsmCoordinate, changeset: number): string {
  return `<node id="${id}" changeset="${changeset}" lat="${lat}" lon="${lon}"/>`;
}

async function readSnapshot(base: NonNullable<PublishInput["base"]>): Promise<EditableWay> {
  const elements = await readElements(`/way/${base.id}.json`).catch((error: unknown) => {
    if (error instanceof TRPCError && error.code === "NOT_FOUND") throw editConflict();
    throw error;
  });
  const way = elements.find(
    (element): element is OsmWay => element.type === "way" && element.id === base.id,
  );
  if (!way || way.version !== base.version || !isEditableOsmArea(way)) throw editConflict();
  return { way, kind: osmEditorFeatureKind(way.tags) };
}

function applyDetailChanges(
  input: PublishInput,
  nextTags: Map<string, string>,
  preset: string | null,
  otherConstruction: boolean,
) {
  for (const key of osmDetailKeys) {
    const value = input[key];
    if (value === undefined || value === (nextTags.get(key) ?? "")) continue;
    const error = osmFieldError(key, value);
    if (error) throw new TRPCError({ code: "BAD_REQUEST", message: `osmEditor.${error}` });
    if (
      key === "construction" &&
      (otherConstruction ||
        !isConstructionPreset(preset) ||
        (value !== "" && !constructionUses[preset].some((use) => use.endsWith(`/${value}`))))
    ) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.unsupported" });
    }
    if (
      (key === "opening_date" || key === "construction_date") &&
      !nextTags.has(key) &&
      key !== osmDateField(preset)
    )
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.unsupported" });
    if (value) nextTags.set(key, value);
    else nextTags.delete(key);
  }
}

function nextFeatureTags(input: PublishInput, feature: EditableWay | null): Map<string, string> {
  const nextTags = new Map(Object.entries(feature?.way.tags ?? {}));
  if (input.tagChanges) {
    if (input.preset || osmDetailKeys.some((key) => input[key] !== undefined))
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.unsupported" });
    const seen = new Set<string>();
    for (const { key, value } of input.tagChanges) {
      const error = seen.has(key)
        ? "duplicateTagKey"
        : (nextTags.get(key) ?? null) === value
          ? null
          : osmTagError(key, value);
      if (error) throw new TRPCError({ code: "BAD_REQUEST", message: `osmEditor.${error}` });
      seen.add(key);
      if (value === null) nextTags.delete(key);
      else nextTags.set(key, value);
    }
    const kind = osmEditorFeatureKind(Object.fromEntries(nextTags));
    let preservesType = kind !== null;
    if (feature) preservesType = feature.kind === null || kind === feature.kind;
    if (!preservesType)
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.tagFeatureType" });
    return nextTags;
  }

  const featureKind = feature?.kind ?? null;
  const previousPreset = featureKind ? `${featureKind}/${nextTags.get(featureKind)}` : null;
  const preset = input.preset ?? previousPreset;
  if (!preset && !feature)
    throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.tagFeatureType" });
  const otherConstruction = featureKind !== null && hasOtherOsmConstruction(nextTags, featureKind);
  if (input.preset) {
    if (featureKind && !input.preset.startsWith(`${featureKind}/`)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.unsupported" });
    }
    applyOsmPreset(nextTags, input.preset, previousPreset);
  }
  applyDetailChanges(input, nextTags, preset, otherConstruction);
  return nextTags;
}

async function prepareConnections(vertices: OsmDraftVertex[], ring: OsmCoordinate[]) {
  const anchors = vertices.flatMap(({ snap }) => {
    if (!snap) return [];
    return snap.type === "node" ? [snap.node.position] : [snap.start.position, snap.end.position];
  });
  if (anchors.length === 0) return { refs: ring.map((_, i) => -i - 1), modified: [] };

  const bounds = boundsForCoordinates(anchors);
  if (!isOsmEditorArea(bounds))
    throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.areaTooLarge" });
  const elements = await readElements(`/map.json?bbox=${bounds.join(",")}`);
  const connections = planOsmConnections(vertices, ring, elements);
  if (!connections) throw new TRPCError({ code: "CONFLICT", message: "osmEditor.snapConflict" });
  return connections;
}

function renderWayXml(
  id: number,
  refs: number[],
  tags: Iterable<[string, string]>,
  changeset: number,
  version?: number,
): string {
  const revision = version === undefined ? "" : ` version="${version}"`;
  const body = refs.map((ref) => `<nd ref="${ref}"/>`).join("") + Array.from(tags, tagXml).join("");
  return `<way id="${id}" changeset="${changeset}"${revision}>${body}</way>`;
}

async function prepareDiff(input: PublishInput) {
  const root = '<osmChange version="0.6" generator="Urbanist Map">';
  if (input.base !== null) {
    const feature = await readSnapshot(input.base);
    const { way } = feature;
    const nextTags = nextFeatureTags(input, feature);
    if (diffOsmTags(new Map(Object.entries(way.tags ?? {})), nextTags).length === 0)
      throw new TRPCError({ code: "BAD_REQUEST", message: "osmEditor.noChanges" });
    return {
      originalWayId: way.id,
      buildXml: (changeset: number) =>
        `${root}<modify>${renderWayXml(way.id, way.nodes, nextTags, changeset, way.version)}</modify></osmChange>`,
    };
  }
  const nextTags = nextFeatureTags(input, null);
  const ring = validRing(input.vertices.map(({ position }) => position));
  const connections = await prepareConnections(input.vertices, ring);
  return { originalWayId: null, buildXml };

  function buildXml(changeset: number): string {
    const nodes = ring.map((position, i) =>
      (connections.refs[i] ?? 0) < 0 ? nodeXml(-i - 1, position, changeset) : "",
    );
    const xml = renderWayXml(
      -1,
      connections.refs.concat(connections.refs.slice(0, 1)),
      nextTags,
      changeset,
    );
    const modified = connections.modified.map((neighbor) =>
      renderWayXml(
        neighbor.id,
        neighbor.nodes,
        Object.entries(neighbor.tags ?? {}),
        changeset,
        neighbor.version,
      ),
    );
    const modifications = modified.length > 0 ? `<modify>${modified.join("")}</modify>` : "";
    return `${root}<create>${nodes.join("")}${xml}</create>${modifications}</osmChange>`;
  }
}

function uploadFailure(status: number, input: PublishInput): TRPCError {
  if (
    (status === 409 || status === 412) &&
    input.base === null &&
    input.vertices.some(({ snap }) => snap)
  )
    return new TRPCError({ code: "CONFLICT", message: "osmEditor.snapConflict" });
  return osmFailure(status);
}

export async function publishOsmFeature(input: PublishInput, token: string) {
  const sourceError = osmFieldError("source", input.source ?? "");
  if (sourceError)
    throw new TRPCError({ code: "BAD_REQUEST", message: `osmEditor.${sourceError}` });
  const { originalWayId, buildXml } = await prepareDiff(input);
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "text/xml; charset=utf-8" };
  const comment = input.comment ? tagXml(["comment", input.comment]) : "";
  const source = input.source ? tagXml(["source", input.source]) : "";
  const created = await osmRequest("/changeset/create", {
    method: "PUT",
    headers,
    body: `<osm><changeset>${tagXml(["created_by", "Urbanist Map"])}${comment}${source}</changeset></osm>`,
  }).catch(function unavailable() {
    throw osmFailure(503);
  });
  if (!created.ok) throw osmFailure(created.status);
  const changesetId = elementId.safeParse(Number(await created.text()));
  if (!changesetId.success) throw osmFailure(502);
  const id = changesetId.data;
  const path = `/changeset/${id}`;
  try {
    const result = await osmRequest(`${path}/upload`, {
      method: "POST",
      headers,
      body: buildXml(id),
    });
    if (!result.ok) {
      if (result.status >= 500)
        return { status: "unknown" as const, changesetId: id, wayId: originalWayId };
      if (result.status === 400 || result.status === 403) {
        const message = await result.text();
        return {
          status: "rejected" as const,
          changesetId: id,
          wayId: originalWayId,
          reason: message.slice(0, 500),
        };
      }
      throw uploadFailure(result.status, input);
    }
    const way = uploadedWay(await result.text(), originalWayId ?? -1);
    if (!way) return { status: "unknown" as const, changesetId: id, wayId: originalWayId };
    return { status: "published" as const, changesetId: id, ...way };
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    return { status: "unknown" as const, changesetId: id, wayId: originalWayId };
  } finally {
    try {
      const closed = await osmRequest(`${path}/close`, { method: "PUT", headers });
      if (!closed.ok)
        logger.warn({ changesetId: id, status: closed.status }, "Failed to close OSM changeset");
    } catch {
      logger.warn({ changesetId: id }, "Failed to close OSM changeset");
    }
  }
}

function uploadedWay(xml: string, previousId: number) {
  if (!/<diffResult\b/u.test(xml) || !xml.trimEnd().endsWith("</diffResult>")) return null;
  for (const [entry] of xml.matchAll(/<way\b[^>]*>/gu)) {
    const oldId = /\bold_id="(?<id>-?\d+)"/u.exec(entry)?.groups?.id;
    if (Number(oldId) !== previousId) continue;
    const newId = elementId.safeParse(Number(/\bnew_id="(?<id>\d+)"/u.exec(entry)?.groups?.id));
    const newVersion = osmVersion.safeParse(
      Number(/\bnew_version="(?<version>\d+)"/u.exec(entry)?.groups?.version),
    );
    return newId.success
      ? { wayId: newId.data, wayVersion: newVersion.success ? newVersion.data : null }
      : null;
  }
  return null;
}
