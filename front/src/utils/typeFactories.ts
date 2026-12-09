import type { ProjectWire, LatLng } from "@/types/index";

// Rename a complete backend overlay's `corners` to the frontend domain baseline fields.
export function overlayWireToData<T extends { corners: LatLng[]; caption?: string | null }>(
  wire: T,
): Omit<T, "corners"> & {
  baselineCorners: T["corners"];
  baselineCaption: string | null;
} {
  const { corners, ...rest } = wire;
  return {
    ...rest,
    baselineCorners: corners,
    baselineCaption: rest.caption ?? null,
  };
}

export function projectFromWire<T extends ProjectWire>(
  data: T,
): Omit<T, "tags"> & { tags: string[] } {
  return {
    ...data,
    tags: data.tags ?? [],
  };
}
