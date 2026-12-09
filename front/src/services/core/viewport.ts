import { ref } from "vue";

const MOBILE_BREAKPOINT = 768;

// Singleton viewport size class: one media-query listener feeds every consumer, component or
// plain module alike. It stays false until initViewport() runs at boot.
export const isMobile = ref(false);

function onMobileQueryChange(event: MediaQueryListEvent): void {
  isMobile.value = event.matches;
}

export function initViewport(): void {
  if (typeof globalThis.matchMedia !== "function") return;
  const mobileQuery = globalThis.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
  isMobile.value = mobileQuery.matches;
  mobileQuery.addEventListener("change", onMobileQueryChange);
}
