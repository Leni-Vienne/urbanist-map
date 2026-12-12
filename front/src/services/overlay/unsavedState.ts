import type { MapImage, Project } from "@/types";
import type { OverlayFieldName } from "@shared/validation/schemas";
import { useContributionStore } from "@/stores/contributionStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { sameCorners } from "./transform";

function changedFields(image: MapImage) {
  const store = useOverlayStore();
  const fields: OverlayFieldName[] = [];
  if (image.status !== "pending" && image.status !== "approved") return fields;
  if (store.caption(image) !== store.originalCaption(image)) fields.push("caption");
  const history = store.history(image.id);
  if (history && !sameCorners(history.baseline.corners, history.current.corners))
    fields.push("corners");
  return fields;
}

export function isOverlayUnsaved(image: MapImage) {
  return image.status === "draft" || changedFields(image).length > 0;
}

export function getProjectImageEdits(projectId: string) {
  const store = useOverlayStore();
  const edits = [];
  for (const id of store.draftIds) {
    const overlay = store.getMapImage(id);
    if (overlay?.projectId !== projectId) continue;
    const fields = changedFields(overlay);
    if (overlay.status !== "draft" && fields.length === 0) continue;
    edits.push({
      overlay,
      changedFields: fields,
      caption: store.caption(overlay),
      corners: store.draftCorners(overlay),
      imageUrl: store.imageUrl(overlay),
    });
  }
  return edits.toSorted(
    (a, b) => Number(b.overlay.status === "draft") - Number(a.overlay.status === "draft"),
  );
}

export function isProjectUnsaved(project: Pick<Project, "id">) {
  return (
    useOverlayStore().stagedRenders.has(project.id) || getProjectImageEdits(project.id).length > 0
  );
}

export function hasUnsavedChanges() {
  const store = useOverlayStore();
  return (
    store.stagedRenders.size > 0 ||
    store.draftIds.some((id) => {
      const image = store.getMapImage(id);
      return image && isOverlayUnsaved(image);
    })
  );
}

export function imageStatusKey(image: MapImage) {
  if (isOverlayUnsaved(image)) return "approvalStatus.draft";
  if (useContributionStore().getOwnProposal(image.id)) return "contribute.pendingEdit";
  return image.status === "approved" ? "contribute.published" : `approvalStatus.${image.status}`;
}
