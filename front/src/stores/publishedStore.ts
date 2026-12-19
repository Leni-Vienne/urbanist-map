import { computed, onScopeDispose, shallowRef } from "vue";
import { defineStore } from "pinia";
import { trpc } from "@/client";
import type { PublishedImage } from "@/types";

export const usePublishedStore = defineStore("published", () => {
  const revision = shallowRef(0);
  const snapshot = shallowRef<readonly PublishedImage[]>();
  const failed = shallowRef(false);
  const byId = computed(() => new Map(snapshot.value?.map((image) => [image.id, image])));
  const gallery = computed(() => {
    const projects = new Map<
      string,
      { render?: Extract<PublishedImage, { kind: "render" }>; maps: string[] }
    >();
    for (const image of snapshot.value ?? []) {
      let entry = projects.get(image.projectId);
      if (!entry) {
        entry = { maps: [] };
        projects.set(image.projectId, entry);
      }
      if (image.kind === "render") entry.render = image;
      else entry.maps.push(image.id);
    }
    return projects;
  });

  let active: AbortController | undefined;
  let pending: Promise<void> | undefined;
  function refresh(retired: readonly string[] = []) {
    active?.abort();
    const request = new AbortController();
    active = request;
    if (retired.length > 0)
      snapshot.value = snapshot.value?.filter((image) => !retired.includes(image.id));
    failed.value = false;
    pending = trpc.overlay.published
      .query(undefined, { signal: request.signal })
      .then((images) => {
        if (!request.signal.aborted) snapshot.value = images;
      })
      .catch((error: unknown) => {
        if (request.signal.aborted) return;
        failed.value = true;
        console.error("Failed to load published images:", error);
      })
      .finally(() => {
        if (active === request) pending = undefined;
      });
    return pending;
  }

  function refreshAfterChange(retired?: readonly string[]) {
    revision.value++;
    return refresh(retired);
  }

  function ensureLoaded() {
    return pending ?? (snapshot.value && !failed.value ? Promise.resolve() : refresh());
  }

  onScopeDispose(() => active?.abort());
  return {
    snapshot,
    byId,
    gallery,
    ready: computed(() => snapshot.value !== undefined),
    failed,
    ensureLoaded,
    refresh,
    refreshAfterChange,
    revision,
  };
});
