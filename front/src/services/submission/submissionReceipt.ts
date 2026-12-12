import type { RouterOutput } from "@/client";
import { useOverlayStore } from "@/stores/overlayStore";
import { useContributionStore } from "@/stores/contributionStore";
import type { SubmissionBatchInput } from "@shared/validation/schemas";

type SubmissionResult = RouterOutput["submission"]["submit"];

export function acknowledgeSubmission(result: SubmissionResult, batch: SubmissionBatchInput): void {
  const contributionStore = useContributionStore();
  const overlays = useOverlayStore();
  const { receipt } = result;

  const imageIds = batch.overlays.map((image) => image.id);
  for (const id of imageIds) overlays.discardDraft(id);
  contributionStore.applyImageUpdates(receipt.imageUpdates);
  if (batch.render) overlays.acknowledgeStagedRender(batch.projectId);
}
