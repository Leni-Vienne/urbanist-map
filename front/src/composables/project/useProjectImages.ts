import { useImageStore } from "@/stores/imageStore";
import { useProjectStore } from "@/stores/projectStore";
import { computed, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import { t } from "@/locales";
import { isOverlayUnsaved } from "@/services/overlay/unsavedState";
import { useOverlayStore } from "@/stores/overlayStore";
import { useContributionStore } from "@/stores/contributionStore";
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

type EditableImageStatus = "approved" | "pending" | "draft";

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
  const overlays = useOverlayStore();
  const contributions = useContributionStore();
  const images = useImageStore();
  const projects = useProjectStore();
  return computed<ProjectRenderImage | null>(() => {
    const current = project.value;
    if (!current) return null;
    const header = t("render.label");
    const draft = showPersonalRender.value ? overlays.stagedRenders.get(current.id) : undefined;
    if (draft)
      return { kind: "render", id: draft.id, status: "draft", header, url: draft.previewUrl };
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
    const pending = contributions.entries.filter(
      (image) =>
        image.kind === "map" && image.projectId === current.id && image.status === "pending",
    );
    const gallery = projects.details.get(current.id)?.gallery?.overlayIds ?? [];
    const stored = new Set([...pending.map((image) => image.id), ...gallery]);
    const local = new Set([...overlays.draftIds.toReversed(), ...ui.overlayEditors]);
    const images: MapImage[] = [];
    for (const id of stored) local.delete(id);
    for (const id of [...local, ...stored]) {
      const image = overlays.getMapImage(id);
      if (
        image?.projectId !== current.id ||
        image.status === "replaced" ||
        image.status === "rejected"
      )
        continue;
      const draft = isOverlayUnsaved(image);
      const showEdit = draft || ui.overlayEditors.has(id);
      if (local.has(id) && !showEdit) continue;
      const caption = showEdit ? overlays.caption(image) : image.caption;
      images.push({
        id,
        kind: "map",
        draft,
        status: image.status,
        deletable:
          image.status === "draft" ||
          (image.status === "pending" && image.authorId === auth.user?.id),
        header: caption || i18n.t("overlay.untitled"),
        url:
          image.status === "draft"
            ? overlays.imageUrl(image)
            : buildThumbnailUrl(image.filename, image.status === "pending"),
      });
    }
    return images;
  }
}
