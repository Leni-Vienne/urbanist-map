import type { JsonObject } from "@shared/json";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../database";
import { projectPolygonGeometry } from "../db/geometry";
import { captureProjectMapState } from "../db/projectMapState";
import { deletedProjects, importSources, projects } from "../db/schema";
import { osmProjectSource, osmSandbox } from "../lib/osmServer";
import {
  arealDisplayProperties,
  arealStatus,
  evaluateArealProject,
} from "../scripts/osmArealPolicy";
import { osmProjectFields } from "../scripts/osmDerive";
import { buildProjectSlug } from "../utils/projectSlug";
import { readPublishedOsmWay } from "./osmEditor";
import { reconcileProjectChanges } from "./projectEffects";

type PublicationSync =
  | { urbanistSync: "updated"; projectId: string }
  | { urbanistSync: "outsideCoverage" | "removed" | "deferred"; projectId: null };

function currentReceipt(project: { id: string; slug: string | null; inProjectIndex: boolean }) {
  if (project.inProjectIndex) return { urbanistSync: "updated", projectId: project.id } as const;
  return { urbanistSync: project.slug ? "removed" : "outsideCoverage", projectId: null } as const;
}

async function loadOsmSourceId() {
  const values = osmProjectSource(osmSandbox);
  const findSource = () =>
    db
      .select({ id: importSources.id })
      .from(importSources)
      .where(eq(importSources.slug, values.slug));
  let [source] = await findSource();
  if (!source) {
    await db
      .insert(importSources)
      .values(values)
      .onConflictDoNothing({ target: importSources.slug });
    [source] = await findSource();
  }
  if (!source) throw new Error("Could not load the OSM import source");
  return source.id;
}

function isStandaloneWay(properties: JsonObject | null, externalId: string, indexed: boolean) {
  const ids = properties?.osm_ids;
  const kind = properties?.transport_type;
  return (
    Array.isArray(ids) &&
    ids.length === 1 &&
    ids[0] === externalId &&
    (!indexed || kind === "building" || kind === "park")
  );
}

export async function syncPublishedOsmWay(
  wayId: number,
  wayVersion: number,
): Promise<PublicationSync> {
  const externalId = `way/${wayId}`;
  const { tags, modified, version, polygon } = await readPublishedOsmWay(wayId, wayVersion);
  const { geom, values: geometryValues } = projectPolygonGeometry(polygon);
  const [shape] = await db.execute<{ area: number }>(sql`
    SELECT ST_Area(geom) * 111320 ^ 2 * cos(radians(ST_Y(ST_Centroid(geom)))) AS area
    FROM (SELECT ${geom} AS geom) g
    WHERE NOT ST_IsEmpty(geom)
  `);
  if (!shape) throw new Error("Published OSM way has no polygon geometry");
  const modifiedIso = modified.toISOString();
  const eligible = evaluateArealProject(tags, shape.area, externalId, modifiedIso, version);
  const inProjectIndex = eligible !== null;
  const slugId = osmSandbox ? `sandbox/${wayId}` : externalId;
  const fields = osmProjectFields(
    eligible ?? {
      ...arealDisplayProperties(tags),
      project_status: arealStatus(tags, "completed"),
      osm_ids: [externalId],
      osm_last_modified: modifiedIso,
      osm_way_version: version,
    },
  );
  const publishedFields = {
    ...fields,
    externalLastModified: modified,
    externalRevision: null,
    inProjectIndex,
  };
  const publishedSlug = inProjectIndex
    ? buildProjectSlug({ name: fields.name, externalId: slugId })
    : null;
  const importSourceId = await loadOsmSourceId();
  const afterWrite = await db.transaction(async (tx) => {
    const lockProject = () =>
      tx
        .select({
          id: projects.id,
          slug: projects.slug,
          inProjectIndex: projects.inProjectIndex,
          properties: projects.externalProperties,
          modified: projects.externalLastModified,
          lat: sql<number>`ST_Y(${projects.centerCoordinate})`,
          lng: sql<number>`ST_X(${projects.centerCoordinate})`,
          sameGeometry: sql<boolean>`ST_Equals(ST_CollectionExtract(${projects.geometry}, 3), ${geom})`,
          geometrySizeM: projects.geometrySizeM,
        })
        .from(projects)
        .where(
          and(eq(projects.importSourceId, importSourceId), eq(projects.externalId, externalId)),
        )
        .for("update");
    let [project] = await lockProject();
    if (!project) {
      const [inserted] = await tx
        .insert(projects)
        .values({
          ...publishedFields,
          ...geometryValues,
          importSourceId,
          externalId,
          slug: publishedSlug,
        })
        .onConflictDoNothing({ target: [projects.importSourceId, projects.externalId] })
        .returning({ id: projects.id });
      if (inserted) {
        return {
          receipt: currentReceipt({ ...inserted, inProjectIndex, slug: publishedSlug }),
          before: inProjectIndex ? { projectIds: [inserted.id], bounds: [] } : undefined,
        };
      }
      [project] = await lockProject();
      if (!project) throw new Error("Project disappeared while syncing the published way");
    }

    if (!isStandaloneWay(project.properties, externalId, project.inProjectIndex)) {
      return { receipt: { urbanistSync: "deferred", projectId: null } as const };
    }
    const previousReceipt = currentReceipt(project);
    const previousVersion = project.properties?.osm_way_version;
    if (
      typeof previousVersion === "number"
        ? previousVersion > version
        : project.modified && project.modified > modified
    )
      return { receipt: previousReceipt };

    const before =
      previousReceipt.urbanistSync !== "outsideCoverage" || inProjectIndex
        ? await captureProjectMapState(tx, [project.id])
        : undefined;
    const slug = project.slug ?? publishedSlug;
    await tx
      .update(projects)
      .set({
        ...publishedFields,
        slug,
        ...(!inProjectIndex && { indexable: false }),
        ...((!project.sameGeometry || project.geometrySizeM === null) && geometryValues),
      })
      .where(eq(projects.id, project.id));
    if (project.inProjectIndex && !inProjectIndex && slug) {
      await tx
        .insert(deletedProjects)
        .values({
          slug,
          lat: project.lat,
          lng: project.lng,
          status: fields.timelineStatus === "completed" ? "completed" : "removed",
        })
        .onConflictDoNothing();
    }
    return { receipt: currentReceipt({ id: project.id, inProjectIndex, slug }), before };
  });
  if (afterWrite.before) await reconcileProjectChanges(afterWrite.before);
  return afterWrite.receipt;
}
