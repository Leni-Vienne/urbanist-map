import type { Quad } from "./overlayValidation";
import type { OverlayChange, OverlayFieldName } from "./validation/schemas";

// Keep unreadable requests addressable for withdrawal and rejection.
export type StoredOverlayChange =
  | (OverlayChange & { invalid?: false })
  | { fieldName: OverlayFieldName; invalid: true; oldValue: null; newValue: null };

interface OverlayProposal {
  caption?: string | null;
  corners?: Quad;
}

// Input must already be scoped to the caller's own open requests. Missing fields mean unchanged;
// an explicit null caption means clear.
export function buildOwnOverlayProposal(
  changes: StoredOverlayChange[],
): OverlayProposal | undefined {
  let proposal: OverlayProposal | undefined;
  for (const change of changes) {
    if (change.invalid) continue;
    proposal ??= {};
    if (change.fieldName === "corners") proposal.corners ??= change.newValue;
    else if (proposal.caption === undefined) proposal.caption = change.newValue;
  }
  return proposal;
}
