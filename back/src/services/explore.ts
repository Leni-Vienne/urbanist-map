import {
  projectFilters,
  projectFilterConditions,
  projectModifiedAt,
  indexedProjectConditions,
  previewImageId,
  projectListFields,
} from "../db/projectFilters";
import { z } from "zod";
import { db } from "../database";
import { overlays, projects } from "../db/schema";
import { sql, eq, and, desc, count, type SQL } from "drizzle-orm";
import { mapImageCaption, PROJECT_BOUNDS } from "../db/helpers";
import { boundaryPathSql } from "../db/projectLocation";
import { selectBoundaryLevels, type BoundaryPathEntry } from "@shared/types/boundary";

const cursorSchema = z.object({ date: z.iso.datetime(), id: z.uuid() });

const MAX_WEB_MERCATOR_LATITUDE = 85.05112878;

const mapAreaSchema = z
  .object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-MAX_WEB_MERCATOR_LATITUDE).max(MAX_WEB_MERCATOR_LATITUDE),
    east: z.number().min(-180).max(180),
    north: z.number().min(-MAX_WEB_MERCATOR_LATITUDE).max(MAX_WEB_MERCATOR_LATITUDE),
  })
  .refine((bounds) => bounds.south < bounds.north, {
    error: "Map area must have a positive height",
  })
  .refine(
    (bounds) => {
      const longitudeSpan =
        bounds.west <= bounds.east ? bounds.east - bounds.west : 360 - bounds.west + bounds.east;
      return longitudeSpan <= 90 && bounds.north - bounds.south <= 50;
    },
    { error: "Map area is too large" },
  );

export const filters = projectFilters.extend({ mapArea: mapAreaSchema.optional() });
export const pageSchema = filters.extend({
  limit: z.number().int().min(1).max(50).default(20),
  cursor: cursorSchema.nullish(),
});

type Filters = z.output<typeof filters>;
type PageInput = z.output<typeof pageSchema>;
type MapArea = z.infer<typeof mapAreaSchema>;
type List = "projects" | "images";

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

function imageMapAreaConditions(input: Filters): SQL[] {
  if (!input.mapArea) return [];
  const area = input.mapArea;
  return [
    sql`(
      (${overlays.kind} = 'map' AND ${intersectsMapArea(sql`${overlays.corners}`, area)})
      OR (${overlays.kind} = 'render' AND ${projectIntersectsMapArea(area)})
    )`,
  ];
}

function projectConditions(input: Filters) {
  return [
    ...indexedProjectConditions(input),
    input.mapArea && projectIntersectsMapArea(input.mapArea),
  ];
}

export function buildListQuery(list: List, input: PageInput) {
  const images = list === "images";
  const date = images ? sql<Date>`${overlays.createdAt}` : projectModifiedAt;
  const id = images ? overlays.id : projects.id;
  const { cursor, limit } = input;
  const after = cursor
    ? sql`(${date}, ${id}) < (${cursor.date}::timestamptz, ${cursor.id}::uuid)`
    : undefined;
  const keys = {
    projectId: sql<string>`${projects.id}`.as("project_id"),
    rowId: sql<string>`${id}`.as("row_id"),
    date: date.as("modified"),
  };
  const page = (
    images
      ? db
          .select(keys)
          .from(overlays)
          .innerJoin(projects, eq(projects.id, overlays.projectId))
          .where(
            and(
              eq(overlays.status, "approved"),
              ...projectFilterConditions(input),
              ...imageMapAreaConditions(input),
              after,
            ),
          )
      : db
          .select(keys)
          .from(projects)
          .where(and(...projectConditions(input), after))
  )
    .orderBy(desc(date), desc(id))
    .limit(limit + 1)
    .as("page");

  // Hydrate only the requested page. PostgreSQL's microseconds must survive the cursor round trip.
  return db
    .select({
      ...projectListFields,
      slug: projects.slug,
      id: page.rowId,
      projectId: page.projectId,
      updatedAt: page.date,
      cursorDate:
        sql<string>`to_char(${page.date} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
          "cursor_date",
        ),
      boundaryPath: boundaryPathSql().as("boundary_path"),
      bounds: PROJECT_BOUNDS,
      filename: overlays.filename,
      kind: (images
        ? sql<typeof overlays.$inferSelect.kind>`${overlays.kind}`
        : sql<null>`null`
      ).as("kind"),
      caption: (images ? mapImageCaption : sql<null>`null`).as("caption"),
    })
    .from(page)
    .innerJoin(projects, eq(projects.id, page.projectId))
    .leftJoin(
      overlays,
      eq(overlays.id, images ? page.rowId : previewImageId(sql`${page.projectId}`)),
    )
    .orderBy(desc(page.date), desc(page.rowId));
}

function boundaryDisplayName(entry: BoundaryPathEntry | null) {
  if (!entry) return null;
  const { name, nameEn, names } = entry;
  return { name, nameEn, names };
}

function mapItem(row: Awaited<ReturnType<typeof buildListQuery>>[number]) {
  const { cursorDate: _, boundaryPath, caption, ...item } = row;
  const { city, state, country } = selectBoundaryLevels(boundaryPath);
  return {
    ...item,
    name: item.name ?? caption,
    city: boundaryDisplayName(city),
    state: boundaryDisplayName(state),
    country: boundaryDisplayName(country),
  };
}

async function loadPage(list: List, input: PageInput) {
  const rows = await buildListQuery(list, input);
  const items = rows.slice(0, input.limit);
  const last = items.at(-1);
  return {
    items: items.map(mapItem),
    nextCursor: rows.length > input.limit && last ? { date: last.cursorDate, id: last.id } : null,
  };
}

const pages = new Map<string, Cached<Awaited<ReturnType<typeof loadPage>>>>();
const counts = new Map<string, Cached<{ count: number }>>();
type Cached<T> = { expires: number; request: Promise<T> };

export function invalidateExploreCache() {
  pages.clear();
  counts.clear();
}

function cacheKey(input: Filters) {
  return JSON.stringify({
    ...input,
    tags: input.tags.toSorted(),
    statuses: input.statuses.toSorted(),
  });
}

function cached<T>(cache: Map<string, Cached<T>>, key: string, load: () => Promise<T>) {
  const now = Date.now();
  const hit = cache.get(key);
  cache.delete(key);
  if (hit && hit.expires > now) {
    cache.set(key, hit);
    return hit.request;
  }
  const oldest = cache.keys().next().value;
  if (cache.size >= 128 && oldest !== undefined) cache.delete(oldest);
  const request = load().catch((error: unknown) => {
    if (cache.get(key)?.request === request) cache.delete(key);
    throw error;
  });
  cache.set(key, { expires: now + 120_000, request });
  return request;
}

export function getPage(list: List, input: PageInput) {
  if (input.cursor || input.mapArea) return loadPage(list, input);
  return cached(pages, list + cacheKey(input), () => loadPage(list, input));
}

export function countProjects(input: Filters) {
  return cached(counts, cacheKey(input), async () => {
    const [result] = await db
      .select({ count: count() })
      .from(projects)
      .where(and(...projectConditions(input)));
    return { count: result?.count ?? 0 };
  });
}
