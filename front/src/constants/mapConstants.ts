import { isMobile } from "@/services/core/viewport";

// All thresholds are native MapLibre zoom levels.
export const MAP_CONFIG = {
  // For switching to country specific satellite layers
  MIN_ZOOM_FOR_COUNTRY_LAYERS: 7,
} as const;

// Mobile screens reveal overlay content one zoom level earlier.
export function overlayMinZoom(): number {
  return isMobile.value ? 12 : 13;
}
