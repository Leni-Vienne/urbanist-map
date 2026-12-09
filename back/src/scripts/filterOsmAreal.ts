import { createInterface } from "node:readline";
import { evaluateArealProject } from "./osmArealPolicy";

type Candidate = {
  id: string;
  geometry: GeoJSON.Geometry;
  tags: Record<string, string>;
  area: number;
  modified: string | null;
  version: number | null;
};

const output = process.argv[2];
if (!output) throw new Error("Provide an output path for the areal GeoJSON.");
const writer = Bun.file(output).writer();
let written = 0;
try {
  writer.write('{"type":"FeatureCollection","features":[\n');
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { id, geometry, tags, area, modified, version } = JSON.parse(line) as Candidate;
    const properties = evaluateArealProject(tags, area, id, modified, version);
    if (!properties) continue;
    if (written > 0) writer.write(",\n");
    writer.write(JSON.stringify({ type: "Feature", id, geometry, properties }));
    written += 1;
    if (written % 1000 === 0) await writer.flush();
  }
  writer.write("\n]}\n");
} finally {
  await writer.end();
}
console.log(written);
