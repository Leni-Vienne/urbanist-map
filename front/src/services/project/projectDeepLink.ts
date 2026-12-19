import superjson from "superjson";
import { trpc, type RouterOutput } from "@/client";
import { t } from "@/locales";
import type { Project } from "@/types";
import { useProjectStore } from "@/stores/projectStore";
import { useUiStore } from "@/stores/uiStore";
import { useRoute, useRouter, type RouteLocationNormalizedLoaded } from "vue-router";
import { nextTick, watch } from "vue";
import * as camera from "@/services/core/mapNavigation";
import { LngLatBounds } from "maplibre-gl";
import * as map from "@/services/core/map";
import { loadOrNull } from "@/services/core/errorHandling";
import { toastInfo } from "@/services/core/toast";

export function projectReference(id: string, slug?: string | null) {
  return slug || `id:${id}`;
}

export function projectKey(route: RouteLocationNormalizedLoaded) {
  const value = route.name === "ProjectBySlug" ? route.params.slug : route.query.project;
  return typeof value === "string" && value ? value : undefined;
}

// MapLibre updates the hash independently of Vue Router.
export function mapHash(route: RouteLocationNormalizedLoaded) {
  return typeof location === "undefined" ? route.hash : location.hash;
}

export function frameProject(project: Pick<Project, "bounds" | "lat" | "lng">, instant = false) {
  const { bounds, lat, lng } = project;
  if (bounds) {
    camera.mobileAwareFlyToBounds(new LngLatBounds(bounds), {
      maxZoom: map.DEEPLINK_FIT_MAX_ZOOM,
      mobileTopInset: camera.MOBILE_CONTENT_TOP_INSET,
      instant,
    });
  } else {
    camera.mobileAwareFlyTo({ lat, lng }, 16);
  }
}

export function useProjectPath(signal: AbortSignal) {
  const route = useRoute();
  const router = useRouter();
  const ui = useUiStore();
  const projects = useProjectStore();
  const id = () => ui.selectedProjectId;
  const reference = () => {
    const selected = id();
    const detail = selected ? projects.details.get(selected) : undefined;
    // Wait for the slug before falling back to an ID in the URL.
    if (selected && (!detail || detail.status === "loading")) return null;
    return selected ? projectReference(selected, detail?.project?.slug) : undefined;
  };

  function openLink(key: string, initialLoad = false) {
    void handleProjectDeepLink(key, signal, {
      initialLoad,
      onMissing() {
        if (route.name === "ProjectBySlug" || projectKey(route) !== key) return;
        void router.replace({
          query: { ...route.query, project: undefined },
          hash: mapHash(route),
        });
      },
    });
  }

  watch(
    id,
    (projectId) => {
      if (projectId) void projects.loadProjectDetail(projectId);
    },
    { immediate: true },
  );

  watch([() => projectKey(route), () => route.path], ([target], [previous]) => {
    const selected = id();
    if (!target) {
      if ((previous || selected) && !ui.editor && ui.mapMode !== "moderation") ui.select(null);
      return;
    }
    if (target === previous || target === reference()) return;
    if (!selected || target !== projectReference(selected)) openLink(target);
  });

  watch([reference, () => ui.osmEditorOpen, () => ui.mapMode], ([value, editing, mode]) => {
    if (editing) return;
    if (!["Home", "Projects", "Places", "ProjectBySlug"].includes(String(route.name))) return;
    const project = mode === "moderation" ? undefined : value;
    if (project === null || project === projectKey(route)) return;
    void router.replace({
      path: route.name === "ProjectBySlug" ? "/projects" : route.path,
      query: { ...route.query, project },
      hash: mapHash(route),
    });
  });
  return openLink;
}

type SlugResult = RouterOutput["project"]["getBySlug"];

function takeInitialProject(slug: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const script = document.getElementById("initial-project");
  if (!script) return undefined;
  script.remove();
  return script.dataset.slug === slug ? script.textContent : undefined;
}

function readInitialProject(
  slug: string,
  payload = takeInitialProject(slug),
): SlugResult | undefined {
  if (!payload) return undefined;
  try {
    const result = superjson.parse<SlugResult>(payload);
    if (!result.found || result.project.slug === slug) return result;
  } catch {
    // An incompatible cached shell can still use the public lookup.
  }
  return undefined;
}

export async function handleProjectDeepLink(
  slug: string,
  signal: AbortSignal,
  options: { initialLoad?: boolean; payload?: string; onMissing?: () => void } = {},
) {
  const projects = useProjectStore();
  const ui = useUiStore();
  const current = ui.beginNavigation(signal);
  if (slug.startsWith("id:")) {
    const id = slug.slice(3);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
      options.onMissing?.();
      return;
    }
    const project = await projects.loadProjectDetail(id);
    if (!current()) return;
    if (project) open(project);
    else if (projects.details.get(id)?.status === "unavailable") options.onMissing?.();
    return;
  }
  const read = projects.beginRead();
  const initial = options.initialLoad ? readInitialProject(slug, options.payload) : undefined;
  const result =
    initial ??
    (await loadOrNull(() => trpc.project.getBySlug.query({ slug }, { signal }), { signal }));
  if (!result || !current()) return;
  if (result.found) {
    const project = projects.ingestProjectDetail(result.project, read);
    if (project) open(project);
    return;
  }
  options.onMissing?.();
  if (result.gone) {
    toastInfo(t("project.deepLink.goneTitle"), t("project.deepLink.goneDetail"));
    const { lat, lng } = result;
    if (lat !== null && lng !== null)
      frame(() => camera.mobileAwareFlyTo({ lat, lng }, Math.max(map.getMap().getZoom(), 14)));
  }

  function open(project: Project) {
    ui.select({ kind: "project", projectId: project.id });
    if (!ui.osmEditorOpen)
      frame(() => frameProject(project, options.initialLoad && map.bootedFromDeeplinkView.value));
  }

  function frame(move: () => void) {
    const ownsFrame = ui.beginNavigation(signal);
    const cancel = map.onMapReady((target) => {
      // Measure the drawer after the selected card has rendered.
      void nextTick().then(() => {
        if (ownsFrame() && target === map.getMapOrNull()) move();
      });
    });
    signal.addEventListener("abort", cancel, { once: true });
  }
}
