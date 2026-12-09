import { readonly, ref } from "vue";
import { STORAGE_KEYS } from "@/utils/storageKeys";

type Theme = "light" | "dark";

const STORAGE_KEY = STORAGE_KEYS.theme;
const DARK_CLASS = "dark-mode";

function getInitialTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
    return "light";
  } catch {
    return "light";
  }
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle(DARK_CLASS, theme === "dark");
}

const theme = ref<Theme>("light");

// Apply the saved preference once at boot; importing this module has no side effect.
export function initTheme(): void {
  theme.value = getInitialTheme();
  applyTheme(theme.value);
}

export function useTheme() {
  function toggle() {
    theme.value = theme.value === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(STORAGE_KEY, theme.value);
    } catch {
      // localStorage may be unavailable (private mode); the theme still applies for this session.
    }
    applyTheme(theme.value);
  }

  return { theme: readonly(theme), toggle };
}
