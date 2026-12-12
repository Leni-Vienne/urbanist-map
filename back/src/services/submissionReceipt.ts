import type { SubmissionBatchInput } from "@shared/validation/schemas";
import type { Transaction } from "../database";
import type { SessionUser } from "../lib/types";
import { getContributionImages } from "./contributions";

export async function getSubmissionReceipt(
  tx: Transaction,
  input: SubmissionBatchInput,
  user: SessionUser,
) {
  const overlayIds = input.overlays.map((overlay) => overlay.id);
  const imageIds = input.render ? [...overlayIds, input.render.id] : overlayIds;
  const imagesById = await getContributionImages(tx, user.id, imageIds);
  return {
    imageUpdates: Object.fromEntries(imageIds.map((id) => [id, imagesById[id] ?? null])),
  };
}
