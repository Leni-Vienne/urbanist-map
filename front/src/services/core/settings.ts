import { ref } from "vue";
import { STORAGE_KEYS } from "@/utils/storageKeys";

// Persisted map display settings. Module-level singleton refs so components (menus, controls)
// and map services can read or watch the same state; toggles write through to localStorage.

const BUILDINGS_3D_KEY = STORAGE_KEYS.show3DBuildings;
const ROTATION_KEY = STORAGE_KEYS.mapRotation;
const FILTERS_SEEN_KEY = STORAGE_KEYS.filtersSeen;

function loadSetting(storageKey: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(storageKey);
    return stored === null ? fallback : stored !== "false";
  } catch {
    return fallback;
  }
}

function saveSetting(storageKey: string, value: boolean): void {
  try {
    localStorage.setItem(storageKey, String(value));
  } catch {
    // localStorage may be unavailable (private mode); preference stays in-memory only
  }
}

// The map ships with both display settings enabled. Persisted values are applied by initSettings
// at boot, so importing this module never touches storage.
export const show3DBuildings = ref(true);
export const mapRotationEnabled = ref(true);
// Whether the filter surface has ever been opened, so its entry point can wear a hint dot until it
// has been found once.
export const filtersSeen = ref(false);

export function initSettings(): void {
  show3DBuildings.value = loadSetting(BUILDINGS_3D_KEY, true);
  mapRotationEnabled.value = loadSetting(ROTATION_KEY, true);
  filtersSeen.value = loadSetting(FILTERS_SEEN_KEY, false);
}

export function toggle3DBuildings(): void {
  show3DBuildings.value = !show3DBuildings.value;
  saveSetting(BUILDINGS_3D_KEY, show3DBuildings.value);
}

export function toggleMapRotation(): void {
  mapRotationEnabled.value = !mapRotationEnabled.value;
  saveSetting(ROTATION_KEY, mapRotationEnabled.value);
}

export function markFiltersSeen(): void {
  if (filtersSeen.value) return;
  filtersSeen.value = true;
  saveSetting(FILTERS_SEEN_KEY, true);
}
