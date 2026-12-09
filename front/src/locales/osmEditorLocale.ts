import editorCopy from "./osm-editor.json";
import fieldCatalogs from "./osm-presets.json";
import {
  fullEditorLocale,
  readOsmEditorLanguagePreference,
  type OsmEditorCopyLocale,
} from "./osmEditorCopy";

export type OsmEditorMessageKey = keyof typeof editorCopy.en;
export type OsmEditorFieldKey = keyof typeof fieldCatalogs.en.labels;

const catalogs = Object.entries(fieldCatalogs);
const languages = catalogs.map(([code, catalog]) => ({
  code,
  label: catalog.language,
}));
export const osmEditorLanguages = {
  full: languages.filter(({ code }) => Boolean(fullEditorLocale(code))),
  fields: languages.filter(({ code }) => !fullEditorLocale(code)),
};

export const osmEditorMessages = Object.fromEntries(
  catalogs.map(([code, { labels }]) => [
    code,
    {
      ui: code === "en" || code === "fr" ? editorCopy[code] : {},
      fields: Object.fromEntries(
        Object.entries(labels).map(([key, label]) => [key, { label, lang: code }]),
      ),
    },
  ]),
);

function isSupportedLocale(value: string): boolean {
  return Object.hasOwn(fieldCatalogs, value);
}

function localeCandidates(code: string): string[] {
  const locale = new Intl.Locale(code);
  const candidates = [code, locale.baseName];
  if (locale.region) {
    const regional = `${locale.language}-${locale.region}`;
    if (!locale.script || locale.script === new Intl.Locale(regional).maximize().script)
      candidates.push(regional);
  }
  if (locale.language === "zh") {
    candidates.push(locale.maximize().script === "Hant" ? "zh-TW" : "zh-CN");
  }
  if (locale.script) candidates.push(`${locale.language}-${locale.script}`);
  candidates.push(locale.language);
  return candidates;
}

export function detectOsmEditorLocale(
  browserLanguages: readonly string[],
  appLocale: OsmEditorCopyLocale,
): string {
  for (const code of browserLanguages) {
    const available = localeCandidates(code).find(isSupportedLocale);
    if (available) return fullEditorLocale(available) ? appLocale : available;
  }
  return appLocale;
}

export function isOsmEditorMessageKey(key: string): key is OsmEditorMessageKey {
  return Object.hasOwn(editorCopy.en, key);
}

export function loadOsmEditorLocale(): string {
  const saved = readOsmEditorLanguagePreference();
  return isSupportedLocale(saved) ? saved : "";
}
