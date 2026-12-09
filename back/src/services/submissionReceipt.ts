import { eq } from "drizzle-orm";
import type { SubmissionBatchInput } from "@shared/validation/schemas";
import type { Transaction } from "../database";
import { projects } from "../db/schema";
import { PROJECT_COLUMNS } from "../db/helpers";
import type { SessionUser } from "../lib/types";
import { getContributionImages } from "./contributions";

export async function getSubmissionReceipt(
  tx: Transaction,
  input: SubmissionBatchInput,
  user: SessionUser,
) {
  const overlayIds = input.overlays.map((overlay) => overlay.id);
  const imageIds = input.render ? [...overlayIds, input.render.id] : overlayIds;
  const [[project], imagesById] = await Promise.all([
    tx.select(PROJECT_COLUMNS).from(projects).where(eq(projects.id, input.projectId)),
    getContributionImages(tx, user.id, imageIds),
  ]);
  if (!project) throw new Error("Submitted project disappeared before acknowledgement");
  return {
    project,
    imageUpdates: Object.fromEntries(imageIds.map((id) => [id, imagesById[id] ?? null])),
  };
}
