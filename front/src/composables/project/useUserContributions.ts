import { useImageStore } from "@/stores/imageStore";
import { computed } from "vue";
import type { ProjectRender } from "@/types/index";
import { t } from "@/locales";
import { useContributionStore } from "@/stores/contributionStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useAuthStore } from "@/stores/authStore";
import { isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { buildImageUrl, buildThumbnailUrl } from "@/utils/imageUrl";
import type { ProjectPanelOverlay } from "@/types";

export type ImageGroup = "drafts" | "pending" | "history";
const publishedImageStatuses = new Set<ProjectPanelOverlay["status"]>(["approved", "replaced"]);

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
  const imageStore = useImageStore();
  const overlays = useOverlayStore();
  const submission = useSubmissionStore();
  const auth = useAuthStore();
  return computed(groupImages);

  function groupImages() {
    const groups: Record<ImageGroup, ContributionImage[]> = {
      drafts: [],
      pending: [],
      history: [],
    };
    if (!auth.user) return groups;
    const mapImages = new Map<string, ProjectPanelOverlay>();
    for (const image of contributions.entries) {
      if (image.kind === "map") {
        const caption = imageStore.getOwnProposal(image.id)?.caption;
        mapImages.set(image.id, caption === undefined ? image : { ...image, caption });
        continue;
      }
      const row = makeRenderRow(image);
      if (row) groups[row.group].push(row);
    }
    for (const id of overlays.draftIds) {
      const live = overlays.getOverlayById(id);
      if (live?.projectId && isOverlayUnsaved(live)) {
        mapImages.set(id, { ...mapImages.get(id), ...live, projectId: live.projectId });
      }
    }
    for (const image of mapImages.values()) {
      const row = makeRow(image);
      if (row) groups[row.group].push(row);
    }
    for (const [projectId, render] of submission.stagedRenders) {
      groups.drafts.push({
        id: projectId,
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
  }
  function makeRow(image: ProjectPanelOverlay): ContributionImage | null {
    const requests = imageStore.getOwnRequestsForImage(image.id);
    const request = requests?.some((change) => change.status === "conflicted")
      ? "conflicted"
      : requests?.[0]?.status;
    const dirty = isOverlayUnsaved(image);
    if (!dirty && !request && !image.lastReview && image.authorId !== auth.user?.id) return null;
    let group: ImageGroup = "history";
    if (dirty) group = "drafts";
    else if (request || image.status === "pending") group = "pending";
    const local = image.imageUrl?.startsWith("data:") ? image.imageUrl : null;
    const storedLocally = !publishedImageStatuses.has(image.status);
    return {
      id: image.id,
      projectId: image.projectId,
      kind: "map",
      group,
      statusKey: rowStatus(image, request, dirty),
      label: imageLabel(image),
      thumbnail: local ?? buildThumbnailUrl(image.filename, storedLocally),
      url: local ?? buildImageUrl(image.filename, storedLocally),
      updated: image.updatedAt ? new Date(image.updatedAt).getTime() : 0,
      rejectionReason: image.rejectionReason,
    };
  }

  function makeRenderRow(
    render: ProjectRender & { lastReview?: ProjectPanelOverlay["lastReview"] },
  ): ContributionImage | null {
    if (!render.lastReview && render.status !== "pending" && render.authorId !== auth.user?.id) {
      return null;
    }
    const group: ImageGroup = render.status === "pending" ? "pending" : "history";
    const storedLocally = !publishedImageStatuses.has(render.status);
    return {
      id: render.id,
      projectId: render.projectId,
      kind: "render",
      group,
      statusKey: rowStatus(render, undefined, false),
      label: t("render.label"),
      thumbnail: buildThumbnailUrl(render.filename, storedLocally),
      url: buildImageUrl(render.filename, storedLocally),
      updated: render.updatedAt ? new Date(render.updatedAt).getTime() : 0,
    };
  }
}

function imageLabel(image: ProjectPanelOverlay): string {
  return image.caption?.trim() || (image.status === null ? image.filename : "");
}

function rowStatus(
  image: Pick<ProjectPanelOverlay, "status" | "lastReview">,
  request: string | undefined,
  dirty: boolean,
) {
  if (request === "conflicted") return "approvalStatus.conflicted";
  if (request) return "contribute.pendingEdit";
  if (image.status === "pending") return "approvalStatus.pending";
  if (dirty) return "approvalStatus.draft";
  if (image.status !== "approved") return `approvalStatus.${image.status}`;
  if (image.lastReview === "rejected") return "contribute.editRejected";
  if (image.lastReview === "approved") return "contribute.editApproved";
  return "contribute.published";
}
function newest(a: ContributionImage, b: ContributionImage) {
  const timeOrder = b.updated - a.updated;
  if (timeOrder !== 0 || a.kind === b.kind) return timeOrder;
  return a.kind === "map" ? -1 : 1;
}
