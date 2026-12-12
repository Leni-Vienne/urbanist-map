import { computed } from "vue";
import type { ContributionImageEntry, MapUpload, ServerImage } from "@/types/index";
import { t } from "@/locales";
import { useContributionStore } from "@/stores/contributionStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useAuthStore } from "@/stores/authStore";
import { isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { buildImageUrl, buildThumbnailUrl } from "@/utils/imageUrl";

export type ImageGroup = "drafts" | "pending" | "history";

export interface ContributionImage {
  id: string;
  projectId: string;
  kind: "map" | "render";
  group: ImageGroup;
  label: string;
  statusKey: string;
  thumbnail: string;
  url: string;
  updated: number;
  rejectionReason?: string | null;
}

export function useUserContributions() {
  const contributions = useContributionStore();
  const overlays = useOverlayStore();
  const auth = useAuthStore();
  return computed(groupImages);

  function groupImages() {
    const groups: Record<ImageGroup, ContributionImage[]> = {
      drafts: [],
      pending: [],
      history: [],
    };
    if (!auth.user) return groups;
    const remaining = new Set(overlays.draftIds);
    for (const image of contributions.entries) {
      remaining.delete(image.id);
      add(image, image.lastReview);
    }
    for (const id of remaining) {
      const image = overlays.getMapImage(id);
      if (image && isOverlayUnsaved(image)) add(image);
    }
    for (const [projectId, render] of overlays.stagedRenders) {
      groups.drafts.push({
        id: render.id,
        projectId,
        kind: "render",
        group: "drafts",
        label: t("render.label"),
        statusKey: "approvalStatus.draft",
        thumbnail: render.previewUrl,
        url: render.previewUrl,
        updated: render.file.lastModified,
      });
    }
    for (const rows of Object.values(groups)) rows.sort(newest);
    return groups;

    function preview(image: ServerImage | MapUpload) {
      if (image.status === "draft") {
        const url = overlays.imageUrl(image);
        return {
          url,
          thumbnail: url,
          label: overlays.caption(image)?.trim() || image.file.name,
          updated: image.file.lastModified,
        };
      }
      const local = image.status === "pending" || image.status === "rejected";
      return {
        label: image.kind === "render" ? t("render.label") : overlays.caption(image)?.trim() || "",
        url: buildImageUrl(image.filename, local),
        thumbnail: buildThumbnailUrl(image.filename, local),
        updated: "updatedAt" in image ? image.updatedAt.getTime() : 0,
        rejectionReason: "rejectionReason" in image ? image.rejectionReason : undefined,
      };
    }

    function add(
      image: ServerImage | MapUpload,
      lastReview?: ContributionImageEntry["lastReview"],
    ) {
      const { id, kind, status, projectId } = image;
      const requests = contributions.getOwnRequestsForImage(id);
      const request = requests?.some((change) => change.status === "conflicted")
        ? "conflicted"
        : requests?.[0]?.status;
      const dirty = image.kind === "map" && isOverlayUnsaved(overlays.getMapImage(id) ?? image);
      if (
        status !== "draft" &&
        !dirty &&
        !request &&
        !lastReview &&
        (!("authorId" in image) || image.authorId !== auth.user?.id)
      )
        return;
      let group: ImageGroup = "history";
      if (dirty) group = "drafts";
      else if (request || status === "pending") group = "pending";
      groups[group].push({
        id,
        projectId,
        kind,
        group,
        statusKey: rowStatus(status, lastReview, request, dirty),
        ...preview(image),
      });
    }
  }
}

function rowStatus(
  status: ServerImage["status"] | "draft",
  lastReview: ContributionImageEntry["lastReview"],
  request: string | undefined,
  dirty: boolean,
) {
  if (request === "conflicted") return "approvalStatus.conflicted";
  if (request) return "contribute.pendingEdit";
  if (status === "pending") return "approvalStatus.pending";
  if (dirty) return "approvalStatus.draft";
  if (status !== "approved") return `approvalStatus.${status}`;
  if (lastReview === "rejected") return "contribute.editRejected";
  if (lastReview === "approved") return "contribute.editApproved";
  return "contribute.published";
}
function newest(a: ContributionImage, b: ContributionImage) {
  const timeOrder = b.updated - a.updated;
  if (timeOrder !== 0 || a.kind === b.kind) return timeOrder;
  return a.kind === "map" ? -1 : 1;
}
