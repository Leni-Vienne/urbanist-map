import { publicProcedure, router, TRPCError } from "../trpc";
import { z } from "zod";
import { db } from "../database";
import { overlayCornersJsonSql } from "../db/geometry";
import { overlays, projects } from "../db/schema";
import { sql, eq, and, or, desc, type SQL } from "drizzle-orm";
import { mapImageCaption, PROJECT_BOUNDS, PROJECT_COORDINATES, textArray } from "../db/helpers";
import { boundaryPathSql } from "../db/projectLocation";
import { selectBoundaryLevels, type BoundaryPathEntry } from "@shared/types/boundary";

// One row per project makes its UUID a unique tie-breaker across all contribution sources.
const feedCursorSchema = z.object({
  date: z.iso.datetime(),
  projectId: z.uuid(),
});

const MAX_WEB_MERCATOR_LATITUDE = 85.05112878;

const mapAreaSchema = z
  .object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-MAX_WEB_MERCATOR_LATITUDE).max(MAX_WEB_MERCATOR_LATITUDE),
    east: z.number().min(-180).max(180),
    north: z.number().min(-MAX_WEB_MERCATOR_LATITUDE).max(MAX_WEB_MERCATOR_LATITUDE),
  })
  .refine((bounds) => bounds.south < bounds.north, {
    message: "Map area must have a positive height",
  })
  .refine(
    (bounds) => {
      const longitudeSpan =
        bounds.west <= bounds.east ? bounds.east - bounds.west : 360 - bounds.west + bounds.east;
      return longitudeSpan <= 90 && bounds.north - bounds.south <= 50;
    },
    { message: "Map area is too large" },
  );

const feedQuerySchema = z.object({
  source: z.enum(["all", "community", "osm"]).optional().default("all"),
  tags: z.array(z.string()).optional().default([]),
  includeUntagged: z.boolean().optional(),
  statuses: z.array(z.string()).optional().default([]),
  minSizeM: z.number().optional(),
  maxSizeM: z.number().optional(),
  modifiedAfterMs: z.number().optional(),
  modifiedBeforeMs: z.number().optional(),
  named: z.enum(["named", "unnamed"]).optional(),
  onlyWithImages: z.boolean().optional(),
  mapArea: mapAreaSchema.optional(),
});

const getLatestContributionsSchema = feedQuerySchema.extend({
  limit: z.number().min(1).max(50).optional().default(20),
  cursor: feedCursorSchema.nullish(),
});

type FeedFilters = Omit<z.infer<typeof feedQuerySchema>, "source">;
type FeedPageInput = z.infer<typeof getLatestContributionsSchema>;
type MapArea = z.infer<typeof mapAreaSchema>;

function projectFilterConditions(input: FeedFilters): SQL[] {
  const conditions: SQL[] = [];

  const tagMatches: SQL[] = [];
  if (input.tags.length > 0) {
    tagMatches.push(sql`${projects.tags} && ${textArray(input.tags)}`);
  }
  if (input.includeUntagged) {
    tagMatches.push(sql`COALESCE(cardinality(${projects.tags}), 0) = 0`);
  }
  if (tagMatches.length > 0) {
    const combined = or(...tagMatches);
    if (combined) conditions.push(combined);
  }

  if (input.statuses.length > 0) {
    conditions.push(sql`${projects.timelineStatus} = ANY(${textArray(input.statuses)})`);
  }
  if (input.minSizeM !== undefined) {
    conditions.push(sql`${projects.geometrySizeM} >= ${input.minSizeM}`);
  }
  if (input.maxSizeM !== undefined) {
    conditions.push(sql`COALESCE(${projects.geometrySizeM}, 0) <= ${input.maxSizeM}`);
  }
  if (input.named === "named") {
    conditions.push(sql`NULLIF(BTRIM(${projects.name}), '') IS NOT NULL`);
  } else if (input.named === "unnamed") {
    conditions.push(sql`NULLIF(BTRIM(${projects.name}), '') IS NULL`);
  }

  return conditions;
}

function dateRangeConditions(input: FeedFilters, dateExpr: SQL): SQL[] {
  const conditions: SQL[] = [];
  if (input.modifiedAfterMs !== undefined) {
    conditions.push(sql`${dateExpr} >= ${new Date(input.modifiedAfterMs)}`);
  }
  if (input.modifiedBeforeMs !== undefined) {
    conditions.push(sql`${dateExpr} <= ${new Date(input.modifiedBeforeMs)}`);
  }
  return conditions;
}

function intersectsMapArea(geometry: SQL, area: MapArea): SQL {
  const westToEast = sql`ST_MakeEnvelope(${area.west}, ${area.south}, ${area.east}, ${area.north}, 4326)`;
  if (area.west <= area.east) {
    return sql`(${geometry} && ${westToEast} AND ST_Intersects(${geometry}, ${westToEast}))`;
  }

  const westToDateline = sql`ST_MakeEnvelope(${area.west}, ${area.south}, 180, ${area.north}, 4326)`;
  const datelineToEast = sql`ST_MakeEnvelope(-180, ${area.south}, ${area.east}, ${area.north}, 4326)`;
  return sql`(
    (${geometry} && ${westToDateline} AND ST_Intersects(${geometry}, ${westToDateline}))
    OR (${geometry} && ${datelineToEast} AND ST_Intersects(${geometry}, ${datelineToEast}))
  )`;
}

function projectIntersectsMapArea(area: MapArea): SQL {
  return sql`(
    ${intersectsMapArea(sql`${projects.geometry}`, area)}
    OR ${intersectsMapArea(sql`${projects.centerCoordinate}`, area)}
  )`;
}

function imageMapAreaConditions(input: FeedFilters): SQL[] {
  if (!input.mapArea) return [];
  const area = input.mapArea;
  return [
    sql`(
      (${overlays.kind} = 'map' AND ${intersectsMapArea(sql`${overlays.corners}`, area)})
      OR (${overlays.kind} = 'render' AND ${projectIntersectsMapArea(area)})
    )`,
  ];
}

// Keyset predicate. Row comparison orders by date then id, matching the ORDER BY, so rows sharing
// a timestamp are still split at an exact position.
function keysetCondition(
  dateExpr: SQL,
  idExpr: SQL | typeof projects.id,
  cursor: FeedPageInput["cursor"],
): SQL[] {
  if (!cursor) return [];
  return [sql`(${dateExpr}, ${idExpr}) < (${cursor.date}::timestamptz, ${cursor.projectId}::uuid)`];
}

const projectModifiedAt = sql<Date>`COALESCE(${projects.externalLastModified}, ${projects.updatedAt})`;

function osmProjectConditions(input: FeedFilters): SQL[] {
  return [
    sql`${projects.inProjectIndex}`,
    sql`NOT EXISTS (
      SELECT 1 FROM ${overlays}
      WHERE ${overlays.projectId} = ${projects.id}
      AND ${overlays.status} = 'approved'
      AND ${overlays.kind} IN ('map', 'render')
    )`,
    ...projectFilterConditions(input),
    ...dateRangeConditions(input, projectModifiedAt),
    ...(input.mapArea ? [projectIntersectsMapArea(input.mapArea)] : []),
  ];
}

// Limit each indexed branch before merging, then load location and bounds for the final page.
function osmCandidates(input: FeedPageInput) {
  return db
    .select({
      projectId: projects.id,
      overlayId: sql<string | null>`NULL::uuid`.as("overlayId"),
      updatedAt: projectModifiedAt.as("updatedAt"),
    })
    .from(projects)
    .where(
      and(
        ...osmProjectConditions(input),
        ...keysetCondition(projectModifiedAt, projects.id, input.cursor),
        input.source === "community" || input.onlyWithImages ? sql`FALSE` : undefined,
      ),
    )
    .orderBy(sql`${projectModifiedAt} DESC, ${projects.id} DESC`)
    .limit(input.limit + 1);
}

function imageConditions(input: FeedFilters): SQL[] {
  return [
    eq(overlays.status, "approved"),
    sql`${overlays.kind} IN ('map', 'render')`,
    ...projectFilterConditions(input),
    ...dateRangeConditions(input, projectModifiedAt),
    ...imageMapAreaConditions(input),
  ];
}

// Choose the latest approved image before applying the cursor, so an older image from the
// same project cannot reappear on a later page. UUID breaks ties between equally recent images.
function imageCandidates(input: FeedPageInput) {
  const latestImagePerProject = db
    .selectDistinctOn([overlays.projectId], {
      projectId: projects.id,
      overlayId: sql<string | null>`${overlays.id}`.as("overlayId"),
      // Newer of the image date and the OSM edit date. projects.updated_at is a row-write
      // timestamp that bulk OSM imports bump, which would float every image project to the top.
      updatedAt: sql<Date>`GREATEST(${projects.externalLastModified}, ${overlays.updatedAt})`.as(
        "updatedAt",
      ),
    })
    .from(overlays)
    .innerJoin(projects, eq(overlays.projectId, projects.id))
    .where(and(...imageConditions(input), input.source === "osm" ? sql`FALSE` : undefined))
    .orderBy(overlays.projectId, desc(overlays.updatedAt), desc(overlays.id))
    .as("latest_image_per_project");

  return db
    .select()
    .from(latestImagePerProject)
    .where(
      and(
        ...keysetCondition(
          sql`${latestImagePerProject.updatedAt}`,
          sql`${latestImagePerProject.projectId}`,
          input.cursor,
        ),
      ),
    )
    .orderBy(desc(latestImagePerProject.updatedAt), desc(latestImagePerProject.projectId))
    .limit(input.limit + 1);
}

export function buildFeedQuery(input: FeedPageInput) {
  const candidates = osmCandidates(input).unionAll(imageCandidates(input)).as("feed_candidates");
  const page = db
    .select()
    .from(candidates)
    .orderBy(desc(candidates.updatedAt), desc(candidates.projectId))
    .limit(input.limit + 1)
    .as("feed_page");

  return db
    .select({
      projectId: sql<string>`${projects.id}`.as("projectId"),
      name: sql<string | null>`COALESCE(${projects.name}, ${mapImageCaption})`.as("name"),
      updatedAt: page.updatedAt,
      // Keep PostgreSQL microseconds: converting through Date would skip rows within the same ms.
      cursorDate:
        sql<string>`to_char(${page.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
          "cursorDate",
        ),
      boundaryPath: boundaryPathSql().as("boundary_path"),
      tags: projects.tags,
      ...PROJECT_COORDINATES,
      bounds: PROJECT_BOUNDS,
      image: {
        id: overlays.id,
        filename: overlays.filename,
        kind: overlays.kind,
        caption: overlays.caption,
        version: overlays.version,
        corners: sql<{ lat: number; lng: number }[] | null>`
          CASE WHEN ${overlays.kind} = 'map' THEN ${overlayCornersJsonSql(overlays.corners)} END
        `.as("image_corners"),
      },
    })
    .from(page)
    .innerJoin(projects, eq(projects.id, page.projectId))
    .leftJoin(overlays, eq(overlays.id, page.overlayId))
    .orderBy(desc(page.updatedAt), desc(page.projectId));
}

function boundaryDisplayName(entry: BoundaryPathEntry | null) {
  if (!entry) return null;
  const { name, nameEn, names } = entry;
  return { name, nameEn, names };
}

function mapContribution(row: Awaited<ReturnType<typeof buildFeedQuery>>[number]) {
  const { image, projectId, cursorDate: _cursorDate, boundaryPath, ...project } = row;
  const { city, state, country } = selectBoundaryLevels(boundaryPath);
  const common = {
    ...project,
    projectId,
    tags: project.tags ?? [],
    city: boundaryDisplayName(city),
    state: boundaryDisplayName(state),
    country: boundaryDisplayName(country),
  };
  if (!image) return { ...common, type: "project" as const, id: projectId, filename: null };
  const { id, filename, kind } = image;
  const item = { ...common, type: "overlay" as const, id, filename };
  return kind === "map"
    ? { ...item, kind, corners: image.corners, caption: image.caption, version: image.version }
    : { ...item, kind };
}

type FeedPage = {
  items: ReturnType<typeof mapContribution>[];
  nextCursor: z.infer<typeof feedCursorSchema> | null;
};

// Only the default, unfiltered first page is cached: it is the one every visitor requests, and
// keying the cache on a filter combination would make it unbounded.
const CACHE_TTL = 2 * 60 * 1000; // 2 minutes
const firstPageCache = new Map<string, { page: FeedPage; timestamp: number }>();
const COUNT_CACHE_MAX_ENTRIES = 128;
type ContributionCounts = { community: number; osm: number };
const contributionCountCache = new Map<string, { counts: ContributionCounts; timestamp: number }>();
const pendingContributionCounts = new Map<string, Promise<ContributionCounts>>();
let feedCacheGeneration = 0;

export function invalidateLatestContributionsCache() {
  firstPageCache.clear();
  contributionCountCache.clear();
  feedCacheGeneration += 1;
}

function cacheKey(input: FeedPageInput): string | null {
  const isDefaultPage =
    !input.cursor &&
    input.tags.length === 0 &&
    !input.includeUntagged &&
    input.statuses.length === 0 &&
    input.minSizeM === undefined &&
    input.maxSizeM === undefined &&
    input.modifiedAfterMs === undefined &&
    input.modifiedBeforeMs === undefined &&
    input.named === undefined &&
    !input.onlyWithImages &&
    input.mapArea === undefined;
  return isDefaultPage ? `${input.source}|${input.limit}` : null;
}

function contributionCountCacheKey(input: FeedFilters): string {
  return JSON.stringify({
    ...input,
    tags: input.tags.toSorted(),
    statuses: input.statuses.toSorted(),
  });
}

function cacheContributionCount(key: string, counts: ContributionCounts, timestamp: number): void {
  contributionCountCache.delete(key);
  contributionCountCache.set(key, { counts, timestamp });
  while (contributionCountCache.size > COUNT_CACHE_MAX_ENTRIES) {
    const oldestKey = contributionCountCache.keys().next().value;
    if (oldestKey === undefined) return;
    contributionCountCache.delete(oldestKey);
  }
}

function osmProjectCount(input: FeedFilters): SQL<number> {
  if (input.onlyWithImages) return sql<number>`0`;
  return sql<number>`(
    SELECT COUNT(*)::int
    FROM ${projects}
    WHERE ${and(...osmProjectConditions(input))}
  )`;
}

function imageProjectCount(input: FeedFilters): SQL<number> {
  return sql<number>`(
    SELECT COUNT(DISTINCT ${overlays.projectId})::int
    FROM ${overlays}
    INNER JOIN ${projects} ON ${overlays.projectId} = ${projects.id}
    WHERE ${and(...imageConditions(input))}
  )`;
}

async function countLatestContributions(input: FeedFilters): Promise<ContributionCounts> {
  const [row] = await db
    .select({
      community: imageProjectCount(input),
      osm: osmProjectCount(input),
    })
    .from(sql`(SELECT 1) AS count_source`);
  return row!;
}

async function getCachedContributionCounts(input: FeedFilters): Promise<ContributionCounts> {
  const key = contributionCountCacheKey(input);
  const now = Date.now();
  const hit = contributionCountCache.get(key);
  if (hit && now - hit.timestamp < CACHE_TTL) {
    contributionCountCache.delete(key);
    contributionCountCache.set(key, hit);
    return hit.counts;
  }

  const generation = feedCacheGeneration;
  const pendingKey = `${generation}|${key}`;
  let pending = pendingContributionCounts.get(pendingKey);
  if (!pending) {
    pending = countLatestContributions(input);
    pendingContributionCounts.set(pendingKey, pending);
  }

  try {
    const counts = await pending;
    if (generation === feedCacheGeneration) {
      cacheContributionCount(key, counts, now);
    }
    return counts;
  } finally {
    if (pendingContributionCounts.get(pendingKey) === pending) {
      pendingContributionCounts.delete(pendingKey);
    }
  }
}

export const feedRouter = router({
  getContributionCount: publicProcedure.input(feedQuerySchema).query(async ({ input }) => {
    try {
      const { source, ...filters } = input;
      const counts = await getCachedContributionCounts(filters);
      const count = source === "all" ? counts.community + counts.osm : counts[source];
      return { count, community: counts.community };
    } catch (error) {
      console.error("Error in getContributionCount:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to count contributions",
        cause: error,
      });
    }
  }),

  getLatestContributions: publicProcedure
    .input(getLatestContributionsSchema)
    .query(async ({ input }): Promise<FeedPage> => {
      try {
        const now = Date.now();
        const generation = feedCacheGeneration;
        const key = cacheKey(input);
        if (key) {
          const hit = firstPageCache.get(key);
          if (hit && now - hit.timestamp < CACHE_TTL) {
            return hit.page;
          }
        }

        const rows = await buildFeedQuery(input);
        const items = rows.slice(0, input.limit);
        const last = items.at(-1);
        const page: FeedPage = {
          items: items.map(mapContribution),
          nextCursor:
            rows.length > input.limit && last
              ? { date: last.cursorDate, projectId: last.projectId }
              : null,
        };

        if (key && generation === feedCacheGeneration) {
          firstPageCache.set(key, { page, timestamp: now });
        }

        return page;
      } catch (error) {
        console.error("Error in getLatestContributions:", error);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to fetch latest contributions",
          cause: error,
        });
      }
    }),
});
