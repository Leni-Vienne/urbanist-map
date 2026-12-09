import { liveOsmWebsite, osmEditorFeatureKind, sandboxOsmWebsite } from "@shared/osmEditor";
import type { Project } from "@/types";

export function getOsmEditTarget(
  { externalId, externalProperties, geometry, importSource }: Project,
  sandbox: boolean,
) {
  const members = externalProperties?.osm_ids;
  if (Array.isArray(members) && members.length > 1) return "project.editUnavailable.group";
  if (/^r(?:elation\/?)?\d+$/u.test(externalId)) return "project.editUnavailable.relation";
  if (geometry.geometries.some(({ type }) => type === "LineString" || type === "MultiLineString"))
    return "project.editUnavailable.line";
  if (!osmEditorFeatureKind(externalProperties)) return "project.editUnavailable.type";
  const website = sandbox ? sandboxOsmWebsite : liveOsmWebsite;
  if (!importSource?.urlTemplate?.startsWith(`${website}/`))
    return "project.editUnavailable.source";
  const id = Number(/^w(?:ay\/?)?(?<id>\d+)$/u.exec(externalId)?.groups?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : "project.editUnavailable.way";
}
