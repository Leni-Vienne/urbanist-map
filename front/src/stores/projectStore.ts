import { defineStore, acceptHMRUpdate } from "pinia";
import { onScopeDispose, shallowReactive } from "vue";
import { trpc } from "@/client";
import type { Project, ProjectDetailWire } from "@/types/index";
import { createSharedRequests } from "@/utils/sharedRequests";

type Detail = { read: number } & (
  | { status: "ready"; project: Project }
  | { status: "loading" | "error"; project?: Project }
  | { status: "unavailable"; project?: never }
);

export const useProjectStore = defineStore("project", () => {
  const details = shallowReactive(new Map<string, Detail>());
  const requests = createSharedRequests<Project>();
  let sequence = 0;
  const beginRead = () => ++sequence;
  const getProjectById = (id: string) => details.get(id)?.project ?? null;

  function ingestProjectDetail(wire: ProjectDetailWire, read = beginRead()) {
    const current = details.get(wire.id);
    if (current && current.read > read) return current.project ?? null;
    const project =
      current?.project && current.project.updatedAt > wire.updatedAt
        ? current.project
        : { ...wire, tags: wire.tags ?? [] };
    details.set(wire.id, { status: "ready", read, project });
    return project;
  }

  async function loadProjectDetail(id: string, force = false): Promise<Project | null> {
    const previous = details.get(id);
    if (!force && previous?.status === "ready") return previous.project;
    if (force) requests.cancel(id);
    return requests.share(id, async (signal) => {
      const read = beginRead();
      const project = previous?.project;
      details.set(id, { status: "loading", read, project });
      try {
        const fresh = await trpc.project.getById.query({ id }, { signal });
        if (signal.aborted || details.get(id)?.read !== read) return null;
        if (fresh) return ingestProjectDetail(fresh, read);
        details.set(id, { status: "unavailable", read });
      } catch (error) {
        if (!signal.aborted && details.get(id)?.read === read) {
          details.set(id, { status: "error", read, project });
          console.error("Failed to load project detail:", error);
        }
      }
      return null;
    });
  }

  function clearAllState() {
    requests.cancelAll();
    details.clear();
  }

  onScopeDispose(clearAllState);
  return {
    details,
    getProjectById,
    loadProjectDetail,
    beginRead,
    ingestProjectDetail,
    clearAllState,
  };
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useProjectStore, import.meta.hot));
}
