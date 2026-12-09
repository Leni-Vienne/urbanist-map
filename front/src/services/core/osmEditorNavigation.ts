import type { LocationQuery } from "vue-router";
import { useUiStore, type OsmEditorTarget } from "@/stores/uiStore";

export function osmEditorCallbackUrl(target: OsmEditorTarget): URL {
  const url = new URL(globalThis.location.href);
  url.searchParams.set("osm-edit", target.wayId?.toString() ?? "");
  if (target.wayId !== null) url.searchParams.set("osm-frame", target.locateOnOpen ? "1" : "0");
  return url;
}

export function restoreOsmEditor(query: LocationQuery): void {
  const id = query["osm-edit"];
  if (id === undefined || Array.isArray(id)) return;
  const wayId = id ? Number(id) : null;
  if (wayId !== null && (!Number.isSafeInteger(wayId) || wayId <= 0)) return;
  const frame = query["osm-frame"];
  const locateOnOpen =
    wayId !== null && (frame === undefined ? query["osm-return"] === undefined : frame === "1");
  useUiStore().openOsmEditor(wayId, locateOnOpen);
}
