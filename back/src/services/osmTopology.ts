import * as z from "zod";
import {
  osmEditorFeatureKind,
  positionOnOsmSegment,
  type OsmCoordinate,
  type OsmDraftVertex,
  type OsmSnapNode,
  type OsmSnapTarget,
  type OsmWayRevision,
} from "@shared/osmEditor";
import osmAreaKeys from "./osmAreaKeys.json";

export const osmElementId = z.int().positive();
export const osmVersion = z.int().positive();
export const osmLongitude = z.number().min(-180).max(180);
export const osmLatitude = z.number().min(-90).max(90);
const tags = z.record(z.string(), z.string()).optional();
const nodeSchema = z.object({
  type: z.literal("node"),
  id: osmElementId,
  version: osmVersion,
  lon: osmLongitude,
  lat: osmLatitude,
  tags,
});
const waySchema = z.object({
  type: z.literal("way"),
  id: osmElementId,
  version: osmVersion,
  timestamp: z.string().optional(),
  nodes: z.array(osmElementId),
  tags,
});
const relationSchema = z.object({
  type: z.literal("relation"),
  members: z.array(z.object({ type: z.enum(["node", "way", "relation"]), ref: osmElementId })),
});
export const osmDataSchema = z.object({
  error: z.never().optional(),
  elements: z.array(z.discriminatedUnion("type", [nodeSchema, waySchema, relationSchema])),
});
export type OsmData = z.infer<typeof osmDataSchema>["elements"];
export type OsmNode = z.infer<typeof nodeSchema>;
export type OsmWay = z.infer<typeof waySchema>;

export function isOsmRing(way: OsmWay): boolean {
  return way.nodes.length >= 4 && way.nodes.length <= 2000 && way.nodes[0] === way.nodes.at(-1);
}

const linearAreaValues = new Map<string, readonly string[]>(Object.entries(osmAreaKeys));
const lifecyclePrefix =
  /^(?:proposed|planned|construction|disused|abandoned|was|dismantled|razed|demolished|destroyed|removed|intermittent):/u;

export function isEditableOsmArea(way: OsmWay): boolean {
  const { tags } = way;
  if (!tags || tags.area === "no" || !isOsmRing(way) || new Set(way.nodes).size < 3) return false;
  let isArea = tags.area === "yes";
  for (const [tag, value] of Object.entries(tags)) {
    const key = tag.replace(lifecyclePrefix, "");
    if (key === "boundary" && value === "administrative") return false;
    const linearValues = linearAreaValues.get(key);
    if (value && value !== "no" && linearValues && !linearValues.includes(value)) isArea = true;
  }
  return isArea;
}

export function isOsmSnapOutline(way: OsmWay): boolean {
  return Boolean(osmEditorFeatureKind(way.tags)) && isEditableOsmArea(way);
}

export function nodeIndex(elements: OsmData): Map<number, OsmNode> {
  const nodes = new Map<number, OsmNode>();
  for (const element of elements) if (element.type === "node") nodes.set(element.id, element);
  return nodes;
}

export function isAddressOrEntranceNode(node: OsmNode): boolean {
  return Object.keys(node.tags ?? {}).some((key) => key === "entrance" || key.startsWith("addr:"));
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}/${b}` : `${b}/${a}`;
}

export function indexOsmWalls(elements: OsmData) {
  const ways = new Map<number, OsmWay>();
  const edges = new Map<string, OsmWay[]>();
  const relationWays = new Set<number>();
  for (const element of elements) {
    if (element.type === "relation") {
      for (const member of element.members) if (member.type === "way") relationWays.add(member.ref);
    } else if (element.type === "way") {
      ways.set(element.id, element);
      for (let i = 1; i < element.nodes.length; i++) {
        const from = element.nodes[i - 1];
        const to = element.nodes[i];
        if (from === undefined || to === undefined || from === to) continue;
        const key = edgeKey(from, to);
        const owners = edges.get(key);
        if (owners) owners.push(element);
        else edges.set(key, [element]);
      }
    }
  }
  const supported = new Set<number>();
  for (const way of ways.values()) {
    if (
      !relationWays.has(way.id) &&
      isOsmSnapOutline(way) &&
      way.nodes.length < 2000 &&
      new Set(way.nodes).size === way.nodes.length - 1
    )
      supported.add(way.id);
  }
  function wallWays(from: number, to: number): OsmWay[] | undefined {
    const owners = edges.get(edgeKey(from, to));
    return owners?.every((way) => supported.has(way.id)) ? owners : undefined;
  }
  return { ways, wallWays };
}

function unchangedNode(snap: OsmSnapNode, node: OsmNode | undefined): boolean {
  return (
    node?.version === snap.version && node.lon === snap.position[0] && node.lat === snap.position[1]
  );
}

function sameWays(expected: OsmWayRevision[], actual: OsmWay[]): boolean {
  if (expected.length !== actual.length) return false;
  const versions = new Map(expected.map(({ id, version }) => [id, version]));
  return actual.every((way) => versions.get(way.id) === way.version);
}

type Insertion = { id: number; fraction: number };

function existingCorner(
  snap: Extract<OsmSnapTarget, { type: "node" }>,
  position: OsmCoordinate,
  ways: Map<number, OsmWay>,
  nodes: Map<number, OsmNode>,
): boolean {
  const way = ways.get(snap.wayId);
  const node = nodes.get(snap.node.id);
  return Boolean(
    way &&
    isOsmSnapOutline(way) &&
    way.nodes.includes(snap.node.id) &&
    node &&
    !isAddressOrEntranceNode(node) &&
    unchangedNode(snap.node, node) &&
    snap.node.position[0] === position[0] &&
    snap.node.position[1] === position[1],
  );
}

function wallFraction(
  position: OsmCoordinate,
  start: OsmSnapNode,
  end: OsmSnapNode,
): number | null {
  const onWall = positionOnOsmSegment(position, start.position, end.position);
  // OSM stores seven decimal places, so a rounded point can be slightly off the original line.
  if (
    !onWall ||
    onWall.fraction <= 0 ||
    onWall.fraction >= 1 ||
    Math.abs(position[0] - onWall.position[0]) > 1e-7 ||
    Math.abs(position[1] - onWall.position[1]) > 1e-7
  )
    return null;
  return start.id < end.id ? onWall.fraction : 1 - onWall.fraction;
}

function insertWallNodes(way: OsmWay, insertions: Map<string, Insertion[]>): OsmWay {
  const updated: number[] = [];
  for (const [i, ref] of way.nodes.entries()) {
    updated.push(ref);
    const next = way.nodes[i + 1];
    if (next === undefined) continue;
    const adds = insertions.get(edgeKey(ref, next));
    if (adds) updated.push(...(ref < next ? adds : adds.toReversed()).map(({ id }) => id));
  }
  return { ...way, nodes: updated };
}

export function planOsmConnections(
  vertices: OsmDraftVertex[],
  ring: OsmCoordinate[],
  elements: OsmData,
) {
  const nodes = nodeIndex(elements);
  const { ways, wallWays } = indexOsmWalls(elements);
  const insertions = new Map<string, Insertion[]>();
  const affected = new Set<OsmWay>();
  const refs: number[] = [];
  for (const [i, { snap }] of vertices.entries()) {
    const ref = -i - 1;
    const position = ring[i];
    if (!position) return null;
    if (!snap) {
      refs.push(ref);
      continue;
    }
    if (snap.type === "node") {
      if (!existingCorner(snap, position, ways, nodes)) return null;
      refs.push(snap.node.id);
      continue;
    }

    const { start, end } = snap;
    const owners = wallWays(start.id, end.id);
    if (
      !owners ||
      !sameWays(snap.ways, owners) ||
      !unchangedNode(start, nodes.get(start.id)) ||
      !unchangedNode(end, nodes.get(end.id))
    )
      return null;

    const fraction = wallFraction(position, start, end);
    if (fraction === null) return null;
    const key = edgeKey(start.id, end.id);
    const entry = { id: ref, fraction };
    const onEdge = insertions.get(key);
    if (onEdge) onEdge.push(entry);
    else insertions.set(key, [entry]);
    refs.push(ref);
    for (const way of owners) affected.add(way);
  }

  for (const values of insertions.values()) values.sort((a, b) => a.fraction - b.fraction);
  const modified = [...affected].map((way) => insertWallNodes(way, insertions));
  if (modified.some((way) => way.nodes.length > 2000)) return null;
  return { refs, modified };
}
