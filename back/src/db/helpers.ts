import { sql, eq, type SQL } from "drizzle-orm";
import { db, type DatabaseExecutor } from "../database";
import { projects, overlays, users, userReports, importSources } from "./schema";
import { overlayCornersJsonSql } from "./geometry";
import { boundaryPathSql } from "./projectLocation";

// Binds one param per element, so the value reaches Postgres as an array rather than as a
// comma-separated parameter list.
export function textArray(values: string[]): SQL {
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

export const mapImageCaption = sql<
  string | null
>`CASE WHEN ${overlays.kind} = 'map' THEN ${overlays.caption} END`;

// Overlay fields shared by API reads, with PostGIS geometry decoded into coordinates.
export const OVERLAY_COLUMNS = {
  id: overlays.id,
  version: overlays.version,
  kind: overlays.kind,
  filename: overlays.filename,
  caption: mapImageCaption,
  status: overlays.status,
  projectId: overlays.projectId,
  authorId: overlays.authorId,
  replacesOverlayId: overlays.replacesOverlayId,
  corners: overlayCornersJsonSql(overlays.corners),
  createdAt: overlays.createdAt,
  updatedAt: overlays.updatedAt,
};

export function buildOverlayQuery(database: DatabaseExecutor) {
  return database.select(OVERLAY_COLUMNS).from(overlays);
}

// Public source metadata, excluding importer scheduling and synchronization state.
export const IMPORT_SOURCE_COLUMNS = {
  name: importSources.name,
  urlTemplate: importSources.urlTemplate,
} as const;

export const PROJECT_COORDINATES = {
  lat: sql<number>`ST_Y(${projects.centerCoordinate})`.as("lat"),
  lng: sql<number>`ST_X(${projects.centerCoordinate})`.as("lng"),
};

export function publicProjectCondition(): SQL {
  return sql`(${projects.inProjectIndex} OR EXISTS (
    SELECT 1 FROM overlays
    WHERE overlays.project_id = projects.id AND overlays.status = 'approved'
  ))`;
}

export const PROJECT_BOUNDS = sql<
  [west: number, south: number, east: number, north: number] | null
>`
  CASE WHEN NOT ST_IsEmpty(${projects.geometry}) THEN ARRAY[
    ST_XMin(${projects.geometry}), ST_YMin(${projects.geometry}),
    ST_XMax(${projects.geometry}), ST_YMax(${projects.geometry})
  ] END
`.as("bounds");

export const PROJECT_PREVIEW = {
  id: projects.id,
  name: projects.name,
  timelineStatus: projects.timelineStatus,
  tags: projects.tags,
  geometrySizeM: projects.geometrySizeM,
  lastModifiedMs:
    sql<number>`extract(epoch from coalesce(${projects.externalLastModified}, ${projects.updatedAt})) * 1000`.mapWith(
      Number,
    ),
  externalProperties: sql<{
    construction: string | null;
  }>`json_build_object('construction', ${projects.externalProperties}->>'construction')`,
};
export const PROJECT_COLUMNS = {
  id: projects.id,
  name: projects.name,
  timelineStatus: projects.timelineStatus,
  externalId: projects.externalId,
  externalProperties: projects.externalProperties,
  externalLastModified: projects.externalLastModified,
  ...PROJECT_COORDINATES,
  tags: projects.tags,
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
  // Camera framing excludes standalone points even on a mixed project.
  bounds: sql<[number, number, number, number] | null>`(
    SELECT CASE WHEN count(*) > 0 THEN ARRAY[
      min(ST_XMin(part)), min(ST_YMin(part)), max(ST_XMax(part)), max(ST_YMax(part))
    ] END
    FROM ST_Dump(${projects.geometry}) AS d(path, part)
    WHERE ST_Dimension(part) > 0 AND NOT ST_IsEmpty(part)
  )`,
  hasLines: sql<boolean>`NOT ST_IsEmpty(ST_CollectionExtract(${projects.geometry}, 2))`,
  geometrySizeM: projects.geometrySizeM,
} as const;

export function buildProjectWithLocationQuery(database: DatabaseExecutor, requestLanguage: string) {
  return database
    .select({
      ...PROJECT_PREVIEW,
      boundaryPath: boundaryPathSql(requestLanguage),
    })
    .from(projects);
}

export function buildOverlayModerationQuery(database: DatabaseExecutor) {
  return database
    .select({
      ...OVERLAY_COLUMNS,
      authorUsername: users.username,
      authorApprovedCount: users.approvedCount,
      authorRejectedCount: users.rejectedCount,
    })
    .from(overlays)
    .leftJoin(users, eq(overlays.authorId, users.id));
}

interface ConflictableChange {
  entityType: string;
  entityId: string;
  fieldName: string;
}

// Sets hasConflict: true when 2+ pending changes target the same entity+field
export function addConflictFlags<T extends ConflictableChange>(
  changes: T[],
): (T & { hasConflict: boolean })[] {
  const conflictMap = new Map<string, number>();

  for (const change of changes) {
    const key = `${change.entityType}:${change.entityId}:${change.fieldName}`;
    conflictMap.set(key, (conflictMap.get(key) ?? 0) + 1);
  }

  return changes.map((change) => {
    const key = `${change.entityType}:${change.entityId}:${change.fieldName}`;
    return { ...change, hasConflict: (conflictMap.get(key) ?? 0) > 1 };
  });
}

// Blocked if banned OR reported by >= threshold distinct moderators.
export async function isUserBlocked(userId: string): Promise<boolean> {
  try {
    const userResult = await db
      .select({ banned: users.banned })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const user = userResult[0];
    if (!user || user.banned) return true;

    // Get report threshold from config (default to 2)
    const configResult = await db
      .select({ reportThreshold: sql<number>`coalesce(report_threshold, 2)` })
      .from(sql`config`)
      .limit(1);

    const threshold = configResult[0]?.reportThreshold ?? 2;

    // Count how many distinct moderators have reported this user
    const reportCountResult = await db
      .select({ count: sql<number>`count(distinct ${userReports.reportedBy})::int` })
      .from(userReports)
      .where(eq(userReports.reportedUserId, userId))
      .limit(1);

    const reportCount = reportCountResult[0]?.count ?? 0;

    // Block if report count meets or exceeds threshold
    return reportCount >= threshold;
  } catch (error) {
    console.error("Error checking if user is blocked:", error);
    // Default to blocking on error for safety
    return true;
  }
}
