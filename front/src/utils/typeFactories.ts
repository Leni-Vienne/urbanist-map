import type { ProjectWire } from "@/types/index";

export function projectFromWire<T extends ProjectWire>(
  data: T,
): Omit<T, "tags"> & { tags: string[] } {
  return {
    ...data,
    tags: data.tags ?? [],
  };
}
