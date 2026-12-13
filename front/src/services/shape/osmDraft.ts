import * as z from "zod";
import type { UnwrapRef } from "vue";
import type { RouterOutput } from "@/client";
import {
  applyOsmPreset,
  coordinate,
  diffOsmTags,
  draftVertex,
  osmDetailKeys,
  osmEditorFeatureKind,
  osmFieldError,
  osmTagError,
  wayRevision,
  type OsmDetailKey,
} from "@shared/osmEditor";
import { OsmPolygonDraft } from "./osmPolygonDraft";

type Way = RouterOutput["osmEditor"]["way"] & { projectId?: string | null };
const saved = z.object({
  userId: z.string(),
  tags: z.array(z.tuple([z.string(), z.string()])),
  guidedFields: z.array(z.enum(osmDetailKeys)),
  newTagKey: z.string(),
  source: z.string(),
  removedConstruction: z.object({ preset: z.string(), value: z.string() }).optional(),
});
const savedDraft = z.union([
  saved.extend({
    base: z.object({
      base: wayRevision,
      ring: z.array(coordinate).min(3),
      tags: z.record(z.string(), z.string()),
      projectId: z.string().nullable().optional(),
    }),
    geometry: z.never().optional(),
  }),
  saved.extend({
    base: z.null(),
    geometry: z
      .object({
        closed: z.boolean(),
        vertices: z.array(draftVertex).max(1999),
      })
      .refine(({ closed, vertices }) => !closed || vertices.length >= 3),
  }),
]);

export type Draft = {
  tags: Map<string, string>;
  guidedFields: Set<OsmDetailKey>;
  newTagKey: string;
  source: string;
  removedConstruction?: { preset: string; value: string };
} & ({ way: Way; polygon?: never } | { way?: never; polygon: UnwrapRef<OsmPolygonDraft> });

export function openDraft(way?: Way): Draft {
  return {
    ...(way ? { way } : { polygon: new OsmPolygonDraft() }),
    tags: new Map(Object.entries(way?.tags ?? {})),
    guidedFields: new Set(),
    newTagKey: "",
    source: "",
  };
}

export function serializeDraft(
  { way, polygon, tags, guidedFields, ...fields }: Draft,
  userId: string,
) {
  return JSON.stringify({
    ...fields,
    userId,
    base: way ?? null,
    geometry: polygon?.current,
    tags: [...tags],
    guidedFields: [...guidedFields],
  });
}

export function restoreDraft(text: string, owner: string): Draft {
  const { userId, tags, guidedFields, base, geometry, ...fields } = savedDraft.parse(
    JSON.parse(text),
  );
  if (userId !== owner) throw new Error("Wrong draft owner");
  return {
    ...fields,
    ...(base ? { way: base } : { polygon: new OsmPolygonDraft(geometry) }),
    tags: new Map(tags),
    guidedFields: new Set(guidedFields),
  };
}

export function setTag(draft: Draft, key: string, value: string | null, guided = false) {
  const field = osmDetailKeys.find((name) => name === key);
  if (field && guided) draft.guidedFields.add(field);
  else if (field) draft.guidedFields.delete(field);
  if (key === "construction") draft.removedConstruction = undefined;
  if (value === null) draft.tags.delete(key);
  else draft.tags.set(key, value);
}

export function changePreset(draft: Draft, previous: string | null, preset: string) {
  const { tags, removedConstruction } = draft;
  const construction = tags.get("construction");
  const previousKey = previous?.split("/")[0];
  if (!draft.way && previousKey && !preset.startsWith(`${previousKey}/`)) tags.delete(previousKey);
  applyOsmPreset(tags, preset, previous);
  if (removedConstruction?.preset === preset) {
    setTag(draft, "construction", removedConstruction.value);
  } else if (previous && construction !== undefined && !tags.has("construction")) {
    draft.removedConstruction = { preset: previous, value: construction };
  }
}

function changedTags({ way, tags: fields, guidedFields }: Draft) {
  const original = new Map(Object.entries(way?.tags ?? {}));
  const tags = new Map(fields);
  const errors = new Map<
    string,
    NonNullable<ReturnType<typeof osmFieldError | typeof osmTagError>>
  >();
  for (const key of guidedFields) {
    if (tags.get(key) === original.get(key)) continue;
    const value = tags.get(key)?.trim() ?? "";
    if (value) tags.set(key, value);
    else tags.delete(key);
    if (value === original.get(key)) continue;
    const error = osmFieldError(key, value);
    if (error) errors.set(key, error);
  }
  const tagChanges = diffOsmTags(original, tags);
  for (const { key, value } of tagChanges) {
    const error = osmTagError(key, value);
    if (error) errors.set(key, error);
  }
  return { tags, tagChanges, errors };
}

export type ReviewInput = { tagChanges: ReturnType<typeof diffOsmTags> } & (
  | { base: Way["base"]; vertices?: never }
  | { base: null; vertices: z.infer<typeof draftVertex>[] }
);

export function inspectDraft(draft: Draft) {
  const { tags, tagChanges, errors } = changedTags(draft);
  const { way, polygon, newTagKey, source } = draft;
  const category = osmEditorFeatureKind(way?.tags);
  const kind = osmEditorFeatureKind(Object.fromEntries(tags));
  const preset = kind && `${kind}/${tags.get(kind)}`;
  const invalidType = way ? Boolean(category && kind !== category) : kind === null;
  const changed = tagChanges.length > 0;
  const dirty =
    changed || Boolean(newTagKey || source.trim()) || Boolean(polygon?.current.vertices.length);
  const typeError = invalidType && changed;
  let input: ReviewInput | null = null;
  if (changed && !newTagKey && errors.size === 0 && !invalidType) {
    if (way) input = { base: way.base, tagChanges };
    else if (polygon.current.closed)
      input = { base: null, vertices: polygon.current.vertices, tagChanges };
  }
  return { tags, kind, category, preset, errors, typeError, dirty, input };
}
