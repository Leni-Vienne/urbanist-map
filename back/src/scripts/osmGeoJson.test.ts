import { expect, test } from "bun:test";
import { parseGeoJsonFeatures } from "./osmGeoJson";

async function* chunks(...parts: string[]): AsyncGenerator<string> {
  for (const part of parts) yield part;
}

async function collect(...parts: string[]): Promise<GeoJSON.Feature[]> {
  const features: GeoJSON.Feature[] = [];
  for await (const feature of parseGeoJsonFeatures(chunks(...parts))) features.push(feature);
  return features;
}

const collection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "way/1",
      properties: { name: 'a { [ "quoted" ] } b', note: "back\\slash" },
      geometry: null,
    },
    {
      type: "Feature",
      id: "way/2",
      properties: { name: "日本語", lifecycle: "construction" },
      geometry: { type: "Point", coordinates: [1.5, 2.5] },
    },
  ],
} as const;
const text = JSON.stringify(collection);

test("parses every feature of a FeatureCollection", async () => {
  expect(await collect(text)).toEqual(collection.features as unknown as GeoJSON.Feature[]);
});

test("is insensitive to chunk boundaries", async () => {
  for (let split = 0; split <= text.length; split++) {
    expect(await collect(text.slice(0, split), text.slice(split))).toEqual(
      collection.features as unknown as GeoJSON.Feature[],
    );
  }
});

test("accepts the newline separated writer output", async () => {
  const separated = `{"type":"FeatureCollection","features":[\r\n${collection.features
    .map((feature) => JSON.stringify(feature))
    .join(",\r\n")}\r\n]}`;
  expect(await collect(separated)).toEqual(collection.features as unknown as GeoJSON.Feature[]);
});

test("accepts an empty collection", async () => {
  expect(await collect('{"type":"FeatureCollection","features":[]}')).toEqual([]);
});

test("rejects truncated input instead of importing a prefix", async () => {
  await expect(collect(text.slice(0, -1))).rejects.toThrow();
  await expect(collect(text.slice(0, text.indexOf("way/2")))).rejects.toThrow();
});

test("rejects a document without a features array", async () => {
  await expect(collect('{"type":"FeatureCollection"}')).rejects.toThrow();
});
