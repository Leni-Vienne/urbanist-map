import { formatConstructionName } from "@shared/osmConstructionName";
import type { JsonObject } from "@shared/json";

export interface ProjectDisplayData {
  name: string | null;
  externalProperties?: JsonObject | null;
}

interface ProjectTitleTranslations {
  t: (key: string) => string;
  te: (key: string) => boolean;
  locale: { readonly value: string };
}

export function getProjectDisplayName(
  project: ProjectDisplayData | null | undefined,
  translations: ProjectTitleTranslations,
): string {
  return getProjectDisplayTitle(project, translations).name;
}

export function getProjectDisplayTitle(
  project: ProjectDisplayData | null | undefined,
  { t, te, locale }: ProjectTitleTranslations,
): { name: string; categoryTag?: string } {
  if (project?.name?.trim()) return { name: project.name };
  const construction = project?.externalProperties?.construction;
  const constructionName =
    typeof construction === "string" ? formatConstructionName(construction) : null;
  if (constructionName) {
    const slug = constructionName.toLowerCase().replaceAll(" ", "_");
    const categoryKey = `tags.${slug}`;
    if (te(categoryKey)) return { name: t(categoryKey), categoryTag: slug };
    if (locale.value === "en") return { name: constructionName, categoryTag: slug };
  }
  return { name: t(project ? "project.osmName" : "project.unnamed") };
}
