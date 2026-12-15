import * as fs from "node:fs";

/**
 * Stream the features of a GeoJSON FeatureCollection.
 *
 * The OSM extractors write collections of hundreds of MB and the importer only
 * needs one feature at a time: parsing the whole file keeps the entire object
 * graph alive (several GB) for the duration of the import.
 *
 * Features may span chunk boundaries and tag values may contain braces,
 * brackets and escaped quotes, so the scanner tracks string state instead of
 * searching for the next object.
 */

const STRUCTURAL = /["{}[\]]/g;

export async function* parseGeoJsonFeatures(
  chunks: AsyncIterable<string>,
): AsyncGenerator<GeoJSON.Feature> {
  let depth = 0;
  let inString = false;
  // A quote is a string delimiter unless an odd number of backslashes precedes
  // it. Runs can straddle chunks, so the previous chunk's trailing run is kept.
  let carriedBackslashes = 0;
  let inFeatures = false;
  let featuresClosed = false;
  let documentClosed = false;
  let sawFeatures = false;
  let parts: string[] = [];

  for await (const chunk of chunks) {
    STRUCTURAL.lastIndex = 0;
    // Where the current feature text starts in this chunk, -1 outside the array.
    let featureStart = inFeatures ? 0 : -1;
    let match: RegExpExecArray | null;

    while ((match = STRUCTURAL.exec(chunk))) {
      const char = match[0];
      if (char === '"') {
        let backslashes = 0;
        for (let i = match.index - 1; i >= 0 && chunk[i] === "\\"; i--) backslashes++;
        if (backslashes === match.index) backslashes += carriedBackslashes;
        if (backslashes % 2 === 0) inString = !inString;
        continue;
      }
      if (inString) continue;
      if (char === "{" || char === "[") {
        depth += 1;
        // The first array at depth 2 is the features array of the top object.
        if (char === "[" && depth === 2 && !inFeatures && !featuresClosed) {
          inFeatures = true;
          sawFeatures = true;
          parts = [];
          featureStart = match.index + 1;
        }
      } else {
        depth -= 1;
        if (depth === 0) documentClosed = true;
        if (inFeatures && char === "}" && depth === 2) {
          parts.push(chunk.slice(featureStart, match.index + 1));
          const text = parts.join("").replace(/^[\s,]+/, "");
          parts = [];
          featureStart = match.index + 1;
          yield JSON.parse(text) as GeoJSON.Feature;
        } else if (inFeatures && char === "]" && depth === 1) {
          inFeatures = false;
          featuresClosed = true;
          featureStart = -1;
        }
      }
    }

    if (inFeatures && featureStart >= 0) {
      parts.push(chunk.slice(featureStart));
    }

    let trailing = 0;
    for (let i = chunk.length - 1; i >= 0 && chunk[i] === "\\"; i--) trailing++;
    carriedBackslashes = trailing === chunk.length ? trailing + carriedBackslashes : trailing;
  }

  if (!sawFeatures || !featuresClosed || !documentClosed) {
    throw new Error("Incomplete GeoJSON FeatureCollection");
  }
}

export function readGeoJsonFeatures(path: string): AsyncGenerator<GeoJSON.Feature> {
  return parseGeoJsonFeatures(
    fs.createReadStream(path, { encoding: "utf8", highWaterMark: 1 << 20 }),
  );
}
