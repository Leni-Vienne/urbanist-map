import { parseArgs } from "node:util";
import { eq, isNull, lte, or } from "drizzle-orm";
import { db } from "../database";
import { projectPolygonGeometry } from "../db/geometry";
import { importSources, projects } from "../db/schema";
import { localOsmSandbox, osmProjectSource } from "../lib/osmServer";
import { readPublishedOsmWay } from "../services/osmEditor";
import { buildProjectSlug } from "../utils/projectSlug";
import { arealDisplayProperties, arealStatus } from "./osmArealPolicy";
import { osmProjectFields } from "./osmDerive";
import { logOsmEvent } from "./osmLog";

const defaultWayIds = [4305696781, 4305438091];
const log = logOsmEvent.bind(null, "seed_osm_sandbox");

async function seed() {
  if (!localOsmSandbox)
    throw new Error("Use OSM_SANDBOX=1 with NODE_ENV=development and a local database");
  const { positionals } = parseArgs({
    allowPositionals: true,
  });
  const wayIds = positionals.length ? [...new Set(positionals.map(Number))] : defaultWayIds;
  if (wayIds.some((id) => !Number.isSafeInteger(id) || id < 1))
    throw new Error("Provide numeric sandbox way IDs");

  log("download_started", { ways: wayIds.length });
  const progressEvery = Math.ceil(wayIds.length / 10);
  const ways: (Awaited<ReturnType<typeof readPublishedOsmWay>> & { id: number })[] = [];
  for (const id of wayIds) {
    try {
      ways.push({ id, ...(await readPublishedOsmWay(id, 1)) });
    } catch (error) {
      throw new Error(`Could not load editable sandbox way ${id}`, { cause: error });
    }
    if (ways.length % progressEvery === 0 || ways.length === wayIds.length)
      log("download_progress", { downloaded: ways.length, total: wayIds.length });
  }

  log("import_started", { ways: ways.length });
  const sourceValues = osmProjectSource(true);
  const updated = await db.transaction(async (tx) => {
    await tx
      .insert(importSources)
      .values(sourceValues)
      .onConflictDoNothing({ target: importSources.slug });
    const [source] = await tx
      .select({ id: importSources.id })
      .from(importSources)
      .where(eq(importSources.slug, sourceValues.slug));
    if (!source) throw new Error("Could not load the sandbox import source");

    const slugs: string[] = [];
    for (const way of ways) {
      const externalId = `way/${way.id}`;
      const data = {
        ...osmProjectFields({
          ...arealDisplayProperties(way.tags),
          project_status: arealStatus(way.tags, "completed"),
          transport_type: "building",
          osm_ids: [externalId],
          osm_last_modified: way.modified.toISOString(),
          osm_way_version: way.version,
        }),
        externalLastModified: way.modified,
        ...projectPolygonGeometry(way.polygon).values,
      };
      const [row] = await tx
        .insert(projects)
        .values({
          ...data,
          externalId,
          importSourceId: source.id,
          slug: buildProjectSlug({ name: data.name, externalId: `sandbox/${way.id}` }),
        })
        .onConflictDoUpdate({
          target: [projects.importSourceId, projects.externalId],
          set: data,
          setWhere: or(
            isNull(projects.externalLastModified),
            lte(projects.externalLastModified, way.modified),
          ),
        })
        .returning({ slug: projects.slug });
      if (row?.slug) slugs.push(row.slug);
    }
    return slugs;
  });
  log("import_completed", { upserted: updated.length, projects: updated });
}

try {
  await seed();
} catch (error) {
  log("seed_failed", { error }, "error");
  process.exitCode = 1;
} finally {
  await db.$client.close();
}
