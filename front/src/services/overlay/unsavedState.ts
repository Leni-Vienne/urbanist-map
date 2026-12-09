import { useSubmissionStore } from "@/stores/submissionStore";
import type { OverlayObject, Project } from "@/types/index";
import type { OverlayFieldName } from "@shared/validation/schemas";
import { useOverlayStore } from "@/stores/overlayStore";
import { getDraftDefaultCaption } from "@/services/overlay/defaultState";
import { sameCorners } from "@/services/overlay/transform";

export interface OverlayEdit {
  overlay: OverlayObject;
  changedFields: OverlayFieldName[];
}

function readOverlayEdit(overlay: OverlayObject): OverlayEdit | null {
  const changedFields: OverlayFieldName[] = [];
  if (overlay.status === null) return { overlay, changedFields };
  if (overlay.caption !== getDraftDefaultCaption(overlay)) changedFields.push("caption");
  const history = overlay.history;
  if (history && !sameCorners(history.baseline.corners, history.current.corners)) {
    changedFields.push("corners");
  }
  return changedFields.length > 0 ? { overlay, changedFields } : null;
}

export function getProjectImageEdits(projectId: string): OverlayEdit[] {
  const store = useOverlayStore();
  const added: OverlayEdit[] = [];
  const modified: OverlayEdit[] = [];
  for (const id of store.draftIds) {
    const overlay = store.getOverlayById(id);
    if (overlay?.projectId !== projectId) continue;
    const edit = readOverlayEdit(overlay);
    if (!edit) continue;
    if (overlay.status === null) added.push(edit);
    else modified.push(edit);
  }
  return [...added, ...modified];
}

export function isOverlayUnsaved(image: Pick<OverlayObject, "id" | "status">): boolean {
  if (image.status === null) return true;
  const overlay = useOverlayStore().getOverlayById(image.id);
  return overlay !== null && readOverlayEdit(overlay) !== null;
}

export function isProjectUnsaved(project: Pick<Project, "id">): boolean {
  return (
    useSubmissionStore().stagedRenders.has(project.id) ||
    getProjectImageEdits(project.id).length > 0
  );
}

export function hasUnsavedChanges(): boolean {
  if (useSubmissionStore().stagedRenders.size > 0) return true;
  const store = useOverlayStore();
  return store.draftIds.some((id) => {
    const overlay = store.getOverlayById(id);
    return overlay !== null && readOverlayEdit(overlay) !== null;
  });
}

export function imageStatusKey(
  image: Pick<OverlayObject, "id" | "status" | "ownProposal">,
): string {
  if (isOverlayUnsaved(image)) return "approvalStatus.draft";
  if (image.ownProposal) return "contribute.pendingEdit";
  return image.status === "approved" ? "contribute.published" : `approvalStatus.${image.status}`;
}
