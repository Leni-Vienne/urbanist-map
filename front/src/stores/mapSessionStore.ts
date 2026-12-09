import { defineStore } from "pinia";
import { shallowRef } from "vue";
import { useOverlayStore } from "@/stores/overlayStore";
import type { BackendOverlayData } from "@/types/index";

interface MapSessionSnapshot {
  mode: "moderation";
  overlayIds: string[];
}

export const useMapSessionStore = defineStore("mapSession", () => {
  const overlayStore = useOverlayStore();

  // Retained application state, including while no map is mounted. Writers replace the snapshot.
  const snapshot = shallowRef<MapSessionSnapshot | null>(null);

  function clearAllState(): void {
    snapshot.value = null;
  }

  function removeMapSessionOverlay(overlayId: string): void {
    if (!snapshot.value) return;
    snapshot.value = {
      ...snapshot.value,
      overlayIds: snapshot.value.overlayIds.filter((id) => id !== overlayId),
    };
  }

  function applyMapSessionRows(images: BackendOverlayData[]): void {
    const overlayIds = images.flatMap((image) =>
      overlayStore.ingestBackendOverlay(image) ? [image.id] : [],
    );
    snapshot.value = { mode: "moderation", overlayIds };
  }

  return {
    snapshot,
    clearAllState,
    removeMapSessionOverlay,
    applyMapSessionRows,
  };
});
