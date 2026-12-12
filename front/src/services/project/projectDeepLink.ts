import { trpc } from "@/client";
import { t } from "@/locales";
import { useProjectStore } from "@/stores/projectStore";
import { useUiStore } from "@/stores/uiStore";
import { nextTick, watch } from "vue";
import * as camera from "@/services/core/mapNavigation";
import { LngLatBounds } from "maplibre-gl";
import * as map from "@/services/core/map";
import { loadOrNull } from "@/services/core/errorHandling";
import { toastInfo } from "@/services/core/toast";

export function useProjectPath() {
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

  // Keep the entry slug until a selection is made. An uncached selection clears the old slug.
  watch([id, slug], ([, value]) => {
    const { pathname, search, hash } = location;
    if (pathname !== "/" && !pathname.startsWith("/project/")) return;
    const path = value ? `/project/${encodeURIComponent(value)}` : "/";
    if (pathname !== path) history.replaceState(history.state, "", path + search + hash);
  });
}

export async function handleProjectDeepLink(slug: string, signal: AbortSignal) {
  const projects = useProjectStore();
  const ui = useUiStore();
  const current = ui.beginNavigation(signal);
  const read = projects.beginRead();
  const result = await loadOrNull(() => trpc.project.getBySlug.query({ slug }, { signal }), {
    signal,
  });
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
        instant: map.bootedFromDeeplinkView.value,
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
