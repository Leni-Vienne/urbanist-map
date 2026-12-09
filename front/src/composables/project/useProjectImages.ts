import { useImageStore } from "@/stores/imageStore";
import { useProjectStore } from "@/stores/projectStore";
import { computed, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import { t } from "@/locales";
import { isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { useOverlayStore } from "@/stores/overlayStore";
import { useContributionStore } from "@/stores/contributionStore";
import { useSubmissionStore } from "@/stores/submissionStore";
import { useUiStore } from "@/stores/uiStore";
import { useAuthStore } from "@/stores/authStore";
import { buildImageUrl, buildThumbnailUrl } from "@/utils/imageUrl";
import { getProjectDisplayName } from "@/utils/projectDisplayName";
import type { Project } from "@/types";
import type { WikidataEntity } from "./useWikidataEntity";

interface ImagePreview {
  id: string;
  header: string;
  url: string;
  thumbnailUrl?: string;
}

type EditableImageStatus = "approved" | "pending" | null;

type MapImage = ImagePreview & {
  kind: "map";
  status: EditableImageStatus;
  draft?: boolean;
  deletable?: boolean;
};
export type ProjectRenderImage = ImagePreview & { kind: "render"; status: EditableImageStatus };
export type ProjectImage = MapImage | ProjectRenderImage | (ImagePreview & { kind: "photo" });

export function useProjectRender(
  project: Ref<Project | undefined>,
  showPersonalRender: Ref<boolean>,
) {
  const submission = useSubmissionStore();
  const contributions = useContributionStore();
  const images = useImageStore();
  const projects = useProjectStore();
  return computed<ProjectRenderImage | null>(() => {
    const current = project.value;
    if (!current) return null;
    const header = t("render.label");
    const draft = showPersonalRender.value ? submission.stagedRenders.get(current.id) : undefined;
    if (draft) return { kind: "render", id: draft.id, status: null, header, url: draft.previewUrl };
    const pending = showPersonalRender.value
      ? contributions.getPendingRender(current.id)
      : undefined;
    const renderId = projects.details.get(current.id)?.gallery?.renderId;
    const published = renderId ? images.getRender(renderId) : undefined;
    const render = pending ?? (published?.status === "approved" ? published : undefined);
    if (render?.status !== "pending" && render?.status !== "approved") return null;
    return {
      kind: "render",
      id: render.id,
      status: render.status,
      header,
      url: buildImageUrl(render.filename, Boolean(pending)),
      thumbnailUrl: buildThumbnailUrl(render.filename, Boolean(pending)),
    };
  });
}

export function useProjectImages(
  project: Ref<Project | undefined>,
  wikidata: Ref<WikidataEntity | null>,
  render: Ref<ProjectRenderImage | null>,
) {
  const i18n = useI18n();
  const overlays = useOverlayStore();
  const records = useImageStore();
  const projects = useProjectStore();
  const contributions = useContributionStore();
  const ui = useUiStore();
  const auth = useAuthStore();

  return computed<ProjectImage[]>(() => {
    const current = project.value;
    if (!current) return [];

    const images = mapImages(current);

    if (render.value) images.unshift(render.value);

    const taggedPhoto = String(current.externalProperties?.image ?? "").trim();
    const wikidataPhoto = wikidata.value?.imageUrl;
    const header = getProjectDisplayName(current, i18n);
    if (taggedPhoto) images.push({ id: "osm", kind: "photo", header, url: taggedPhoto });
    if (wikidataPhoto && wikidataPhoto !== taggedPhoto) {
      images.push({ id: "wikidata", kind: "photo", header, url: wikidataPhoto });
    }

    return images;
  });

  function mapImages(current: Project): ProjectImage[] {
    const drafts = new Map(editedImages(current.id).map((image) => [image.id, image]));
    const images: MapImage[] = [];

    for (const image of contributions.entries) {
      if (image.kind !== "map" || image.projectId !== current.id || image.status !== "pending")
        continue;
      images.push(
        drafts.get(image.id) ?? {
          kind: "map",
          id: image.id,
          status: "pending",
          deletable: image.authorId === auth.user?.id,
          header: image.caption || i18n.t("overlay.untitled"),
          url: buildThumbnailUrl(image.filename, true),
        },
      );
      drafts.delete(image.id);
    }
    for (const id of projects.details.get(current.id)?.gallery?.overlayIds ?? []) {
      const image = records.getServerOverlay(id);
      if (image?.status !== "approved") continue;
      images.push(
        drafts.get(image.id) ?? {
          kind: "map",
          id: image.id,
          status: "approved",
          header: image.caption || i18n.t("overlay.untitled"),
          url: buildThumbnailUrl(image.filename),
        },
      );
      drafts.delete(image.id);
    }
    images.unshift(...drafts.values());

    return images;
  }

  function editedImages(projectId: string): MapImage[] {
    const images: MapImage[] = [];
    const ids = new Set([...overlays.draftIds.toReversed(), ...ui.overlayEditors.keys()]);
    for (const id of ids) {
      const image = overlays.getOverlayById(id);
      if (
        image?.projectId !== projectId ||
        (image.status !== null && image.status !== "approved" && image.status !== "pending")
      )
        continue;
      const draft = isOverlayUnsaved(image);
      if (!draft && !ui.overlayEditors.has(id)) continue;
      images.push({
        id,
        kind: "map",
        draft,
        status: image.status,
        deletable:
          image.status === null || (image.status === "pending" && image.authorId === auth.user?.id),
        header: image.caption || i18n.t("overlay.untitled"),
        url: draft ? image.imageUrl : buildThumbnailUrl(image.filename, image.status === "pending"),
      });
    }
    return images;
  }
}
