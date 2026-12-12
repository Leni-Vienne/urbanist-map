import type { RouterOutput } from "@/client";
import type { OsmCoordinate, OsmDetailKey, OsmDraftVertex } from "@shared/osmEditor";
import type { OsmPolygonGeometry } from "./osmPolygonDraft";

export type OpenOsmWay = RouterOutput["osmEditor"]["way"];

interface RemovedConstruction {
  preset: string;
  value: string;
}

// The sessionStorage format written by OsmEditorPanel before an OAuth redirect. Everything is
// untrusted on read: an entry can survive a deploy that changed the format.
export interface SavedOsmDraft {
  userId: string;
  base: OpenOsmWay | null;
  removedConstruction?: RemovedConstruction;
  source: string;
  newTagKey: string;
  tags: [string, string][];
  guidedFields: OsmDetailKey[];
  geometry?: OsmPolygonGeometry;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCoordinate(value: unknown): value is OsmCoordinate {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  );
}

function isVertex(value: unknown): value is OsmDraftVertex {
  return isRecord(value) && isCoordinate(value.position);
}

function isTagPair(value: unknown): value is [string, string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "string"
  );
}

function isBase(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !isRecord(value.base)) return false;
  if (typeof value.base.id !== "number" || typeof value.base.version !== "number") return false;
  if (value.kind !== null && typeof value.kind !== "string") return false;
  if (typeof value.value !== "string") return false;
  if (!Array.isArray(value.ring) || !value.ring.every(isCoordinate)) return false;
  return value.tags === undefined || isRecord(value.tags);
}

function isGeometry(value: unknown): value is OsmPolygonGeometry {
  return (
    isRecord(value) &&
    Array.isArray(value.vertices) &&
    value.vertices.every(isVertex) &&
    typeof value.closed === "boolean"
  );
}

export function isSavedOsmDraft(value: unknown): value is SavedOsmDraft {
  if (!isRecord(value) || typeof value.userId !== "string") return false;
  if (!("base" in value) || !isBase(value.base)) return false;
  if (!(Array.isArray(value.tags) && value.tags.every(isTagPair))) return false;
  if (!(
    Array.isArray(value.guidedFields) && value.guidedFields.every((key) => typeof key === "string")
  ))
    return false;
  if (value.geometry !== undefined && !isGeometry(value.geometry)) return false;
  if (typeof value.source !== "string" || typeof value.newTagKey !== "string") return false;
  if (value.removedConstruction !== undefined) {
    const removed = value.removedConstruction;
    if (
      !isRecord(removed) ||
      typeof removed.preset !== "string" ||
      typeof removed.value !== "string"
    )
      return false;
  }
  return true;
}
