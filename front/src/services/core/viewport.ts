import { ref } from "vue";

const MOBILE_BREAKPOINT = 768;

export const isMobile = ref(false);
export const isWideDesktop = ref(false);

function onMobileQueryChange(event: MediaQueryListEvent): void {
  isMobile.value = event.matches;
}

export function initViewport(): void {
  if (typeof globalThis.matchMedia !== "function") return;
  const mobileQuery = globalThis.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
  isMobile.value = mobileQuery.matches;
  mobileQuery.addEventListener("change", onMobileQueryChange);

  const wideDesktopQuery = globalThis.matchMedia("(min-width: 1200px)");
  isWideDesktop.value = wideDesktopQuery.matches;
  wideDesktopQuery.addEventListener("change", (event) => {
    isWideDesktop.value = event.matches;
  });
}
