import type { ProjectPreview } from "@/types";

export function projectPreview(id: string, name = "Project"): ProjectPreview {
  return {
    id,
    name,
    tags: [],
    timelineStatus: "proposed",
    geometrySizeM: null,
    lastModifiedMs: 0,
    externalProperties: { construction: null },
  };
}
