import { useSubmissionStore } from "@/stores/submissionStore";
import type { RouterOutput } from "@/client";
import { useProjectStore } from "@/stores/projectStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useContributionStore } from "@/stores/contributionStore";
import type { SubmissionBatchInput } from "@shared/validation/schemas";

type SubmissionResult = RouterOutput["submission"]["submit"];

export function acknowledgeSubmission(result: SubmissionResult, batch: SubmissionBatchInput): void {
  const projectStore = useProjectStore();
  const contributionStore = useContributionStore();
  const overlays = useOverlayStore();
  const { receipt } = result;
  projectStore.upsertProjectSummary(receipt.project);

  const imageIds = batch.overlays.map((image) => image.id);
  for (const id of imageIds) overlays.discardDraft(id);
  contributionStore.applyImageUpdates(receipt.imageUpdates);
  if (batch.render) useSubmissionStore().acknowledgeStagedRender(batch.projectId);

  // Supersede any detail read started before the commit.
  const detail = projectStore.details.get(batch.projectId);
  if (detail?.gallery || detail?.status === "loading") {
    void projectStore.loadProjectDetail(batch.projectId, true);
  }
}
