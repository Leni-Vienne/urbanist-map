import {
  positionOnOsmSegment,
  type OsmAreaWay,
  type OsmCoordinate,
  type OsmSnapTarget,
} from "@shared/osmEditor";

export type ProjectedOsmWay = { way: OsmAreaWay; points: OsmCoordinate[] };
type SnapMatch<T extends OsmSnapTarget> = { point: OsmCoordinate; target: T; distance: number };
type NodeSnap = Extract<OsmSnapTarget, { type: "node" }>;
type WallSnap = Extract<OsmSnapTarget, { type: "edge" }>;

function distanceSquared(a: OsmCoordinate, b: OsmCoordinate): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
}

function nearSegment(
  point: OsmCoordinate,
  a: OsmCoordinate,
  b: OsmCoordinate,
  radius: number,
): boolean {
  return (
    point[0] >= Math.min(a[0], b[0]) - radius &&
    point[0] <= Math.max(a[0], b[0]) + radius &&
    point[1] >= Math.min(a[1], b[1]) - radius &&
    point[1] <= Math.max(a[1], b[1]) + radius
  );
}

function nearestCorner(pointer: OsmCoordinate, projected: ProjectedOsmWay[], limit: number) {
  let match: SnapMatch<NodeSnap> | null = null;
  let blocked = false;
  for (const { way, points } of projected) {
    for (const [i, point] of points.entries()) {
      const start = way.vertices[i];
      if (!start) continue;
      const distance = distanceSquared(pointer, point);
      if (distance <= limit && (!match || distance < match.distance)) {
        match = { point, distance, target: { type: "node", wayId: way.id, node: start } };
        blocked = start.snapBlocked === true;
      } else if (match && distanceSquared(point, match.point) === 0) {
        blocked ||= match.target.node.id !== start.id || start.snapBlocked === true;
      }
    }
  }
  return { match, blocked };
}

function nearestWall(pointer: OsmCoordinate, projected: ProjectedOsmWay[], radius: number) {
  const limit = radius ** 2;
  let match: SnapMatch<WallSnap> | null = null;
  let ambiguous = false;
  for (const { way, points } of projected) {
    for (const [i, point] of points.entries()) {
      const ways = way.walls[i];
      const next = (i + 1) % points.length;
      const endPoint = points[next];
      const start = way.vertices[i];
      const end = way.vertices[next];
      if (!ways || !endPoint || !start || !end || !nearSegment(pointer, point, endPoint, radius))
        continue;
      const nearest = positionOnOsmSegment(pointer, point, endPoint);
      if (!nearest || nearest.fraction <= 0 || nearest.fraction >= 1) continue;
      const wallDistance = distanceSquared(pointer, nearest.position);
      if (wallDistance <= limit && (!match || wallDistance < match.distance)) {
        match = {
          point: nearest.position,
          distance: wallDistance,
          target: { type: "edge", start, end, ways },
        };
        ambiguous = false;
      } else if (match && distanceSquared(nearest.position, match.point) === 0) {
        ambiguous ||= !sameEdge(match.target, start.id, end.id);
      }
    }
  }
  return ambiguous ? null : match;
}

function sameEdge(target: WallSnap, start: number, end: number): boolean {
  const first = target.start.id;
  const last = target.end.id;
  return (first === start && last === end) || (first === end && last === start);
}

export function findOsmSnap(pointer: OsmCoordinate, projected: ProjectedOsmWay[], radius: number) {
  const { match, blocked } = nearestCorner(pointer, projected, radius ** 2);
  if (match) return blocked ? null : match;
  return nearestWall(pointer, projected, radius);
}
