import type { LngLatBounds, JumpToOptions, PaddingOptions } from "maplibre-gl";
import { getMap } from "@/services/core/map";
import { isMobile } from "@/services/core/viewport";
import type { LatLng } from "@/types";

interface FlyToBoundsOptions {
  mobileTopInset?: number;
  instant?: boolean;
  minZoom?: number;
  maxZoom?: number;
}

const MOBILE_OVERLAY_TOP_INSET = 140;
export const MOBILE_CONTENT_TOP_INSET = 70;

export function getMobileDrawerOcclusionPx(): number {
  if (!isMobile.value) return 0;
  const drawer = document.querySelector(".draggable-drawer");
  if (!drawer) return 0;
  return Math.max(
    0,
    getMap().getContainer().getBoundingClientRect().bottom - drawer.getBoundingClientRect().top,
  );
}

export function resolveMapPadding(mobileTopInset = MOBILE_OVERLAY_TOP_INSET): PaddingOptions {
  const { clientWidth, clientHeight } = getMap().getContainer();
  const width = Math.max(0, clientWidth - 1);
  const height = Math.max(0, clientHeight - 1);
  const side = Math.min(50, width / 2);
  const top = Math.min(isMobile.value ? mobileTopInset : 50, height / 2);
  const bottom = Math.min(isMobile.value ? getMobileDrawerOcclusionPx() + 30 : 50, height - top);
  return { top, bottom, left: side, right: side };
}

function moveCamera(camera: JumpToOptions, instant = false) {
  const map = getMap();
  if (instant) return map.jumpTo(camera);
  const zoom = map.getZoom();
  if (Math.abs((camera.zoom ?? zoom) - zoom) < 0.1) return map.easeTo({ ...camera, duration: 300 });
  return map.flyTo({ ...camera, duration: 900 });
}

export function mobileAwareFlyTo(center: LatLng, zoom: number): void {
  if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) return;
  moveCamera({ center, zoom, padding: resolveMapPadding() });
}

export function mobileAwareFlyToBounds(
  bounds: LngLatBounds,
  options: FlyToBoundsOptions = {},
): void {
  const map = getMap();
  if (bounds.isEmpty() || !bounds.toArray().flat().every(Number.isFinite)) return;
  const camera = map.cameraForBounds(bounds, {
    absolutePadding: true,
    padding: resolveMapPadding(options.mobileTopInset),
    maxZoom: options.maxZoom ?? map.getMaxZoom(),
  });
  if (!camera) return;
  camera.zoom = Math.max(options.minZoom ?? map.getMinZoom(), camera.zoom ?? map.getZoom());
  moveCamera(camera, options.instant);
}
