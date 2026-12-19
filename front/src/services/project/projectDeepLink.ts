import superjson from "superjson";
import { trpc, type RouterOutput } from "@/client";
import { t } from "@/locales";
import { useProjectStore } from "@/stores/projectStore";
import { useUiStore } from "@/stores/uiStore";
import { useRoute, useRouter } from "vue-router";
import { usePlaceStore } from "@/stores/placeStore";
import { nextTick, watch } from "vue";
import * as camera from "@/services/core/mapNavigation";
import { LngLatBounds } from "maplibre-gl";
import * as map from "@/services/core/map";
import { loadOrNull } from "@/services/core/errorHandling";
import { toastInfo } from "@/services/core/toast";

export function projectCloseTarget(path: string | null, page: number, back: unknown, hash: string) {
  if (!path) return `/${hash}`;
  const target = page > 1 ? `${path}?page=${page}` : path;
  // Going back to an old #map hash would make MapLibre jump to that camera.
  return back === target ? null : target + hash;
}

export function useProjectPath(signal: AbortSignal) {
  const route = useRoute();
  const router = useRouter();
  const place = usePlaceStore();
  const ui = useUiStore();
  const projects = useProjectStore();
  const id = () => ui.selectedProjectId;
  const slug = () => ui.selectedProjectId && projects.getProjectById(ui.selectedProjectId)?.slug;

  watch(
    id,
    (projectId) => {
      if (projectId) void projects.loadProjectDetail(projectId);
    },
    { immediate: true },
  );

  watch(
    () => route.path,
    () => {
      const target = route.params.slug;
      if (route.name === "ProjectBySlug" && typeof target === "string" && target !== slug()) {
        void handleProjectDeepLink(target, signal);
      } else if (
        route.name === "Home" &&
        !ui.editor &&
        router.options.history.state.pendingSelection !== id()
      ) {
        ui.select(null);
      }
    },
  );

  watch([id, slug, () => ui.osmEditorOpen], ([selected, value, editing]) => {
    if (editing && place.path) return;
    if (route.name !== "Home" && route.name !== "ProjectBySlug" && route.name !== "Places") return;
    if (selected && !value) {
      if (route.name === "ProjectBySlug" && !place.path)
        void router.replace({
          path: "/",
          hash: location.hash,
          state: { pendingSelection: selected },
        });
      return;
    }
    if (value) {
      if (value === route.params.slug) return;
      const path = `/project/${encodeURIComponent(value)}`;
      if (route.name === "Places") void router.push(path);
      else void router.replace({ path, query: route.query, hash: location.hash });
    } else if (route.name === "ProjectBySlug") {
      const target = projectCloseTarget(
        place.path,
        place.page,
        router.options.history.state.back,
        location.hash,
      );
      if (target === null) router.back();
      else void router.replace(target);
    }
  });
}

type SlugResult = RouterOutput["project"]["getBySlug"];

function takeInitialProject(slug: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const script = document.getElementById("initial-project");
  if (!script) return undefined;
  script.remove();
  return script.dataset.slug === slug ? script.textContent : undefined;
}

function readInitialProject(slug: string, payload: string): SlugResult | undefined {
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
  options: { initialLoad?: boolean; payload?: string } = {},
) {
  const projects = useProjectStore();
  const ui = useUiStore();
  const current = ui.beginNavigation(signal);
  const read = projects.beginRead();
  const payload = options.initialLoad ? (options.payload ?? takeInitialProject(slug)) : undefined;
  const initial = payload ? readInitialProject(slug, payload) : undefined;
  const result =
    initial ??
    (await loadOrNull(() => trpc.project.getBySlug.query({ slug }, { signal }), {
      signal,
    }));
  if (!result || !current()) return;

  if (result.found) {
    const project = projects.ingestProjectDetail(result.project, read);
    if (!project) return;
    ui.select({ kind: "project", projectId: project.id });
    if (!project.bounds || ui.osmEditorOpen) return;
    const bounds = new LngLatBounds(project.bounds);
    frame(() =>
      camera.mobileAwareFlyToBounds(bounds, {
        maxZoom: map.DEEPLINK_FIT_MAX_ZOOM,
        mobileTopInset: camera.MOBILE_CONTENT_TOP_INSET,
        instant: options.initialLoad && map.bootedFromDeeplinkView.value,
      }),
    );
  } else if (result.gone) {
    toastInfo(t("project.deepLink.goneTitle"), t("project.deepLink.goneDetail"));
    const { lat, lng } = result;
    if (lat !== null && lng !== null)
      frame(() => camera.mobileAwareFlyTo({ lat, lng }, Math.max(map.getMap().getZoom(), 14)));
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
