import { trpc } from "@/client";

import { useProjectStore } from "@/stores/projectStore";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import { nextTick } from "vue";
import {
  mobileAwareFlyTo,
  mobileAwareFlyToBounds,
  MOBILE_CONTENT_TOP_INSET,
} from "@/services/core/mapNavigation";
import { LngLatBounds } from "maplibre-gl";
import {
  onMapReady,
  getMapOrNull,
  bootedFromDeeplinkView,
  DEEPLINK_FIT_MAX_ZOOM,
} from "@/services/core/map";

import { loadOrNull } from "@/services/core/errorHandling";
import { toastInfo } from "@/services/core/toast";

// Handle a /project/:slug deep link: a visitor arriving from Google or a pasted link lands directly
// in the live app focused on the project. Resolves the slug to a project (or a deletion tombstone),
// then opens the detail panel and frames the project when the map is ready.
//
// `slug` and `t` are passed in (not read via useRoute/useI18n here) because this runs after an
// await, with no active component instance, so those composables would return undefined.
export async function handleProjectDeepLink(
  slug: string | string[] | undefined,
  t: (key: string) => string,
  signal: AbortSignal,
): Promise<void> {
  const resolvedSlug = Array.isArray(slug) ? slug[0] : slug;
  if (signal.aborted || typeof resolvedSlug !== "string" || resolvedSlug.length === 0) return;

  const projectStore = useProjectStore();
  const session = useAuthStore().currentSession();
  const focus = useFocusStore();
  let ownsNavigation = focus.beginNavigation();
  function isCurrent(): boolean {
    return !signal.aborted && ownsNavigation() && !session.signal.aborted;
  }

  // Reserve the read before the request so a later lookup by ID can supersede its gallery.
  const read = projectStore.beginRead();
  const result = await loadOrNull(
    () => trpc.project.getBySlug.query({ slug: resolvedSlug }, { signal }),
    { signal },
  );

  if (!result || !isCurrent()) return;

  if (result.found) {
    const project = projectStore.ingestProjectDetail(result.project, read);
    if (!project) return;
    // In production the map already booted framed on this project (the SEO shell injected its
    // bounds), so set the final camera instantly instead of flying in from the default view. On the
    // dev server, where nothing is injected, it falls back to the animated move.
    const instant = bootedFromDeeplinkView.value;
    const camera = { mobileTopInset: MOBILE_CONTENT_TOP_INSET, instant };
    const shapeBounds = project.bounds && new LngLatBounds(project.bounds);
    focus.selectProject(project.id);
    ownsNavigation = focus.beginNavigation();
    const selection = focus.selection;
    const cancelFrame = onMapReady((target) => {
      if (!isCurrent()) return;
      function frameProject(): void {
        if (
          !isCurrent() ||
          useUiStore().osmEditorOpen ||
          getMapOrNull() !== target ||
          focus.selection !== selection
        )
          return;
        if (shapeBounds)
          mobileAwareFlyToBounds(shapeBounds, { maxZoom: DEEPLINK_FIT_MAX_ZOOM, ...camera });
      }

      // Frame only once the detail is rendered: on mobile the bottom inset is measured off the
      // drawer, and estimating it while the drawer is absent leaves the project under it.
      void nextTick(frameProject);
    });
    signal.addEventListener("abort", cancelFrame, { once: true });
    return;
  }

  // Project gone (tombstone): center on the last known location when recorded and tell the visitor.
  // An entirely unknown slug just leaves the visitor on the default map view.
  if (result.gone) {
    if (typeof result.lat === "number" && typeof result.lng === "number") {
      const lat = result.lat;
      const lng = result.lng;
      const cancelFrame = onMapReady((target) => {
        if (!isCurrent()) return;
        mobileAwareFlyTo([lat, lng], Math.max(target.getZoom(), 14));
      });
      signal.addEventListener("abort", cancelFrame, { once: true });
    }
    toastInfo(t("project.deepLink.goneTitle"), t("project.deepLink.goneDetail"));
  }
}
