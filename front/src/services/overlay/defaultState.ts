import type { LatLng, OverlayObject } from "@/types/index";
import { isValidQuad } from "@/services/overlay/transform";

type CaptionDefaults = Pick<OverlayObject, "ownProposal" | "baselineCaption">;

export function getDraftDefaultCaption(overlay: CaptionDefaults): string | null {
  const proposedCaption = overlay.ownProposal?.caption;
  return proposedCaption === undefined ? overlay.baselineCaption : proposedCaption;
}

// The first undo target follows the approved/proposed position toggle.
export function getDraftRestingCorners(
  overlay: Pick<OverlayObject, "ownProposal" | "baselineCorners"> &
    Partial<Pick<OverlayObject, "showApprovedPosition">>,
): LatLng[] | null {
  const suggested = overlay.showApprovedPosition ? undefined : overlay.ownProposal?.corners;
  return isValidQuad(suggested) ? suggested : overlay.baselineCorners;
}
