import { STORAGE_KEYS } from "@/utils/storageKeys";

export type OsmEditorCopyLocale = "en" | "fr";

const storageKey = STORAGE_KEYS.osmEditorLocale;

export function fullEditorLocale(code: string): OsmEditorCopyLocale | undefined {
  const primary = code.split("-")[0];
  return primary === "en" || primary === "fr" ? primary : undefined;
}

export function readOsmEditorLanguagePreference(): string {
  try {
    return localStorage.getItem(storageKey) ?? "";
  } catch {
    return "";
  }
}

export function saveOsmEditorLocale(locale: string): void {
  try {
    localStorage.setItem(storageKey, locale);
  } catch {
    // The editor's current language remains selected.
  }
}
