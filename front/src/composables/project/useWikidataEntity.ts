import { computed, ref, watch, type Ref } from "vue";
import type { JsonObject } from "@shared/json";

export interface WikidataEntity {
  /** P154: logo image URL (Wikimedia Commons) */
  logoUrl: string | null;
  /** P18: main image URL (Wikimedia Commons) */
  imageUrl: string | null;
}

const cache = new Map<string, WikidataEntity>();
const pending = new Map<string, Promise<WikidataEntity | null>>();

function commonsUrl(filename: string): string {
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename.replace(/ /g, "_"))}`;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Wikidata data model, simplified:
//   entity.claims , object keyed by property ID (e.g. "P18"), each value is an array of statements
//   statement.mainsnak , the "snak" (property + value pair) that holds the actual data
//   snak.snaktype , "value" | "novalue" | "somevalue"; we only care about "value"
//   snak.datavalue, { type: "string" | "quantity" | "wikibase-entityid" | …, value: … }
function getStringClaim(claims: JsonObject, property: string): string | null {
  const statements = claims[property];
  if (!Array.isArray(statements)) return null;
  for (const statement of statements) {
    if (!isRecord(statement)) continue;
    const snak = statement.mainsnak;
    if (!isRecord(snak) || snak.snaktype !== "value") continue;
    const value = snak.datavalue;
    if (
      isRecord(value) &&
      value.type === "string" &&
      typeof value.value === "string" &&
      value.value
    )
      return value.value;
  }
  return null;
}

async function fetchEntity(id: string): Promise<WikidataEntity | null> {
  const url =
    `https://www.wikidata.org/w/api.php?action=wbgetentities` +
    `&ids=${encodeURIComponent(id)}&props=claims&format=json&origin=*`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (!isRecord(data) || !isRecord(data.entities)) return null;
    const entity = data.entities[id];
    if (!isRecord(entity) || "missing" in entity) return null;

    const claims = isRecord(entity.claims) ? entity.claims : {};
    const logoFilename = getStringClaim(claims, "P154");
    const imageFilename = getStringClaim(claims, "P18");

    return {
      logoUrl: logoFilename ? commonsUrl(logoFilename) : null,
      imageUrl: imageFilename ? commonsUrl(imageFilename) : null,
    };
  } catch {
    return null;
  }
}

function extractWikidataId(externalProperties: JsonObject | null): string | null {
  const id = externalProperties?.wikidata;
  return typeof id === "string" ? id : null;
}

export function useWikidataEntity(externalProperties: Ref<JsonObject | null>) {
  const entity = ref<WikidataEntity | null>(null);
  const wikidataId = computed(() => extractWikidataId(externalProperties.value));

  watch(
    wikidataId,
    async (id, _prev, onCleanup) => {
      let stale = false;
      onCleanup(() => {
        stale = true;
      });

      if (!id) {
        entity.value = null;
        return;
      }

      const cached = cache.get(id);
      if (cached) {
        entity.value = cached;
        return;
      }

      entity.value = null;

      const inflight = pending.get(id);
      if (inflight) {
        const result = await inflight;
        // oxlint-disable-next-line no-unnecessary-condition
        if (!stale) entity.value = result;
        return;
      }

      const promise = fetchEntity(id);
      pending.set(id, promise);
      try {
        const result = await promise;
        if (result) cache.set(id, result);
        // oxlint-disable-next-line no-unnecessary-condition
        if (!stale) entity.value = result;
      } finally {
        pending.delete(id);
      }
    },
    { immediate: true },
  );

  return { entity };
}
