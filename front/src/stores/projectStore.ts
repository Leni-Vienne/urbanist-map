import { defineStore, acceptHMRUpdate } from "pinia";
import { onScopeDispose, shallowReactive } from "vue";
import { trpc } from "@/client";
import type { Project, ProjectDetailWire, ProjectWire } from "@/types/index";
import { createSharedRequests } from "@/utils/sharedRequests";
import { projectFromWire } from "@/utils/typeFactories";
import { useAuthStore } from "./authStore";
import { useImageStore } from "./imageStore";

type Gallery = { renderId: string | null; overlayIds: string[] };
type Detail = { read: number } & (
  | { status: "ready"; gallery: Gallery }
  | { status: "loading" | "error"; gallery: Gallery | undefined }
  | { status: "unavailable"; gallery?: never }
);
type Revision = { updatedAt: Date; read: number };
type MetadataKey = "boundaryPath" | "slug" | "importSource";
type Row = {
  project: Project;
  revision: Revision;
  metadata: Partial<Record<MetadataKey, Revision>>;
};

function isNewer(next: Revision, previous: Revision | undefined): boolean {
  return (
    !previous ||
    next.updatedAt > previous.updatedAt ||
    (next.updatedAt.getTime() === previous.updatedAt.getTime() && next.read >= previous.read)
  );
}

export const useProjectStore = defineStore("project", () => {
  const auth = useAuthStore();
  const rows = shallowReactive(new Map<string, Row>());
  const details = shallowReactive(new Map<string, Detail>());
  const requests = createSharedRequests<Project>();
  let sequence = 0;

  function beginRead(): number {
    return ++sequence;
  }

  function getProjectById(id: string): Project | null {
    return rows.get(id)?.project ?? null;
  }

  function upsertProjectSummary(
    wire: ProjectWire & { render?: never; mapOverlays?: never },
    read = beginRead(),
  ): Project {
    const current = rows.get(wire.id);
    const incoming: Project = projectFromWire(wire);
    const revision = { updatedAt: wire.updatedAt, read };
    const newerRow = current && !isNewer(revision, current.revision) ? current : undefined;
    let metadata: Row["metadata"] | undefined;
    // Compare each field against the last response that supplied it. An older detail
    // can still fill a field omitted by a newer receipt.
    function field<K extends MetadataKey>(key: K): Project[K] {
      if (incoming[key] !== undefined && isNewer(revision, current?.metadata[key])) {
        metadata ??= { ...current?.metadata };
        metadata[key] = revision;
        return incoming[key];
      }
      return current?.project[key];
    }
    const fields = {
      boundaryPath: field("boundaryPath"),
      slug: field("slug"),
      importSource: field("importSource"),
    };
    if (newerRow && !metadata) return newerRow.project;
    const project = { ...(newerRow?.project ?? incoming), ...fields };
    rows.set(wire.id, {
      project,
      metadata: metadata ?? current?.metadata ?? {},
      revision: newerRow?.revision ?? revision,
    });
    return project;
  }

  function ingestProjectDetail(
    { render, mapOverlays, ...wire }: ProjectDetailWire,
    read = beginRead(),
  ): Project | null {
    const previous = details.get(wire.id);
    const superseded = previous && previous.read > read;
    if (superseded && previous.status === "unavailable") return null;
    const project = upsertProjectSummary(wire, read);
    if (superseded) return project;
    const images = useImageStore();
    if (render) images.ingest({ ...render, kind: "render", projectId: wire.id });
    for (const { corners, ...image } of mapOverlays) {
      images.ingest({
        ...image,
        kind: "map",
        placement: { kind: "gallery", corners },
        projectId: wire.id,
        status: "approved",
      });
    }
    details.set(wire.id, {
      status: "ready",
      read,
      gallery: { renderId: render?.id ?? null, overlayIds: mapOverlays.map((image) => image.id) },
    });
    return project;
  }

  async function loadProjectDetail(id: string, force = false): Promise<Project | null> {
    const previous = details.get(id);
    if (!force && previous?.status === "ready") return getProjectById(id);
    if (force) requests.cancel(id);
    return requests.share(id, async (signal) => {
      const session = auth.currentSession();
      const read = beginRead();
      const gallery = previous?.gallery;
      details.set(id, { status: "loading", read, gallery });
      try {
        const fresh = await trpc.project.getById.query({ id }, { signal });
        if (signal.aborted || !session.isCurrent() || details.get(id)?.read !== read) return null;
        if (fresh) return ingestProjectDetail(fresh, read);
        // A concurrent summary keeps the row, but only a successful detail read refreshes the gallery.
        if ((rows.get(id)?.revision.read ?? 0) > read) return null;
        rows.delete(id);
        details.set(id, { status: "unavailable", read });
      } catch (error) {
        if (!signal.aborted && session.isCurrent()) {
          console.error("Failed to load project detail:", error);
        }
      } finally {
        const state = details.get(id);
        if (state?.read === read && state.status === "loading") {
          details.set(id, { status: "error", read, gallery });
        }
      }
      return null;
    });
  }

  function clearAllState(): void {
    requests.cancelAll();
    details.clear();
    rows.clear();
  }

  onScopeDispose(clearAllState);
  return {
    details,
    getProjectById,
    upsertProjectSummary,
    beginRead,
    ingestProjectDetail,
    loadProjectDetail,
    clearAllState,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useProjectStore, import.meta.hot));
}
