import { useUiStore } from "@/stores/uiStore";
import { hasUnsavedChanges as hasUnsavedImageChanges } from "@/services/overlay/unsavedState";

function hasUnsavedWork(): boolean {
  return useUiStore().hasUnsavedOsmWork() || hasUnsavedImageChanges();
}

/** Unload and bfcache policy. Installed once at boot. */
export function installAppLifecycle(): void {
  window.addEventListener("beforeunload", (event) => {
    if (hasUnsavedWork()) event.preventDefault();
  });

  // The bfcache preserves this document's memory; another document's timestamp is irrelevant.
  let lastHiddenAt: number | null = null;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      lastHiddenAt = Date.now();
    }
  });

  // On bfcache restore, reload if the page was hidden for more than 6 hours.
  // Normal back navigation happens in seconds; "came back next day" is hours.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    const sixHours = 6 * 60 * 60 * 1000;
    if (lastHiddenAt !== null && Date.now() - lastHiddenAt > sixHours && !hasUnsavedWork()) {
      globalThis.location.reload();
    }
  });
}
