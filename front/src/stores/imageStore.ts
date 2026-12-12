import { defineStore, acceptHMRUpdate } from "pinia";
import { shallowReactive, watch } from "vue";
import { useAuthStore } from "./authStore";
import type { ServerImage } from "@/types";

function refreshMetadata(old: ServerImage, image: ServerImage) {
  // Undated tile and gallery reads can fill missing geometry, never undo a dated edit.
  const fresh = image.updatedAt && (!old.updatedAt || image.updatedAt >= old.updatedAt);
  if (!fresh && (old.kind === "render" || old.corners)) return old;
  const next = { ...old };
  if (fresh) {
    next.updatedAt = image.updatedAt;
    next.createdAt ??= image.createdAt;
    if (old.authorId !== null && image.authorId !== undefined) next.authorId = image.authorId;
    if (image.rejectionReason !== undefined) next.rejectionReason = image.rejectionReason;
  }
  if (next.kind === "map" && image.kind === "map") {
    next.corners ??= image.corners;
    if (fresh && next.replacesOverlayId !== null && image.replacesOverlayId !== undefined)
      next.replacesOverlayId = image.replacesOverlayId;
  }
  return next;
}

export const useImageStore = defineStore("images", () => {
  const auth = useAuthStore();
  // Only a confirmed deletion leaves a tombstone. Tile eviction never removes a record.
  const records = shallowReactive(new Map<string, ServerImage | null>());

  function getImage(id: string) {
    return records.get(id);
  }

  function getServerOverlay(id: string) {
    const image = getImage(id);
    return image?.kind === "map" ? image : undefined;
  }

  function getRender(id: string) {
    const image = getImage(id);
    return image?.kind === "render" ? image : undefined;
  }

  function ingest(image: ServerImage) {
    const old = records.get(image.id);
    if (old === null || (old && (old.kind !== image.kind || old.version > image.version))) return;
    if (!old || image.version > old.version) {
      records.set(
        image.id,
        old
          ? {
              authorId: old.authorId,
              createdAt: old.createdAt,
              updatedAt: old.updatedAt,
              ...image,
            }
          : image,
      );
      return;
    }

    // Status changes must bump version. Equal versions can still lose an author or replacement link.
    const updated = refreshMetadata(old, image);
    if (updated !== old) records.set(image.id, updated);
  }

  function removeImage(id: string, deleted: boolean) {
    if (deleted) records.set(id, null);
    else {
      const current = records.get(id);
      if (current && current.status !== "replaced") records.delete(id);
    }
  }

  watch(
    () => auth.user?.id,
    (_, previous) => {
      if (!previous) return;
      for (const [id, image] of records) {
        if (image && image.status !== "approved" && image.status !== "replaced") records.delete(id);
      }
    },
    { flush: "sync" },
  );

  return {
    getImage,
    getServerOverlay,
    getRender,
    ingest,
    removeImage,
    clearAllState: () => records.clear(),
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useImageStore, import.meta.hot));
}
