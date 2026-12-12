import type { Project } from "@/types/index";

// eslint-disable-next-line complexity
export function projectFixture(data: Partial<Project> = {}): Project {
  const id = data.id ?? crypto.randomUUID();

  return {
    id,
    name: data.name ?? "",
    createdAt: data.createdAt ?? new Date(),
    updatedAt: data.updatedAt ?? new Date(),
    timelineStatus: data.timelineStatus ?? "proposed",
    externalId: data.externalId ?? "way/1",
    externalProperties: data.externalProperties ?? null,
    externalLastModified: data.externalLastModified ?? null,
    lat: data.lat ?? 0,
    lng: data.lng ?? 0,
    bounds: data.bounds ?? null,
    hasLines: data.hasLines ?? false,
    geometrySizeM: data.geometrySizeM ?? null,
    tags: data.tags ?? [],
    boundaryPath: data.boundaryPath ?? [],
    slug: data.slug ?? null,
    importSource: data.importSource ?? { name: "OpenStreetMap", urlTemplate: null },
  };
}
