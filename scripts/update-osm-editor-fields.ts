import { constructionUses, osmPresets } from "../shared/osmEditor";

const translationsDir = "package/dist/translations/";
const inspectorDir = "package/dist/locales/";
const output = new URL("../front/src/locales/osm-presets.json", import.meta.url);

type TaggingTranslation = {
  fields?: Record<string, { label?: string }>;
  presets?: Record<string, { name?: string }>;
};
type InspectorTranslation = { feature_type?: string; search_feature_type?: string };

function log(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

async function download(packageName: string, version: string): Promise<Bun.Archive> {
  log(`Downloading @openstreetmap/${packageName} ${version}`);
  const url = `https://registry.npmjs.org/@openstreetmap/${packageName}/-/${packageName}-${version}.tgz`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${packageName} download failed (HTTP ${response.status})`);
  return new Bun.Archive(await response.arrayBuffer());
}

const [schema, editor] = await Promise.all([
  download("id-tagging-schema", "7.3.0"),
  download("id", "2.42.3"),
]);
const [files, inspectorFiles] = await Promise.all([
  schema.files([
    `${translationsDir}*.json`,
    `!${translationsDir}*.min.json`,
    `!${translationsDir}index.json`,
  ]),
  editor.files(`${inspectorDir}*.min.json`),
]);
log(`Extracting field labels from ${files.size} locale files`);

const catalogs: Record<string, { language: string; labels: Record<string, string> }> = {};
const fields = ["name", "description", "website", "opening_date"];
const presets = [...new Set([...osmPresets, ...Object.values(constructionUses).flat()])];
const labelCount = fields.length + presets.length + 2;
let complete = 0;
for (const [path, file] of Array.from(files).sort(([left], [right]) =>
  left.localeCompare(right, "en"),
)) {
  const upstreamLocale = path.slice(translationsDir.length, -".json".length);
  const data: Record<string, { presets?: TaggingTranslation }> = await file.json();
  const translation = data[upstreamLocale]?.presets;
  const labels: Record<string, string> = {};
  for (const field of fields) {
    const label = translation?.fields?.[field]?.label;
    if (label) labels[field] = label;
  }
  for (const preset of presets) {
    const upstreamId = preset === "building/yes" ? "building" : preset;
    const label = translation?.presets?.[upstreamId]?.name;
    if (label) labels[preset] = label;
  }
  if (!Object.keys(labels).length) continue;
  const code = upstreamLocale.replace("@", "-");
  const inspectorFile = inspectorFiles.get(`${inspectorDir}${code}.min.json`);
  const core: Record<string, { inspector?: InspectorTranslation }> | undefined =
    await inspectorFile?.json();
  const inspector = core?.[code]?.inspector ?? core?.[upstreamLocale]?.inspector;
  if (inspector?.feature_type) labels.featureType = inspector.feature_type;
  if (inspector?.search_feature_type) labels.featureTypeSearch = inspector.search_feature_type;
  if (Object.keys(labels).length === labelCount) complete++;
  const language = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  catalogs[code] = { language, labels };
}

for (const code of ["en", "fr"]) {
  if (Object.keys(catalogs[code]?.labels ?? {}).length !== labelCount)
    throw new Error(`Incomplete iD source labels for fallback locale ${code}`);
}
await Bun.write(output, `${JSON.stringify(catalogs, null, 2)}\n`);
log(`Generated ${Object.keys(catalogs).length} OSM field locales (${complete} with all labels)`);
