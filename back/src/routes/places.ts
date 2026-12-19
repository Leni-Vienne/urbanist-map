import { and, count, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  countryCode,
  minIndexedCountryPlaces,
  placePageSize,
  type CityMetadata,
  type CityResults,
  type PlacesPage,
} from "@shared/places";
import { readDate } from "@shared/projectDates";
import { publicProcedure, router } from "../trpc";
import { db } from "../database";
import { adminBoundaries, overlays, placeDirectory as places, projects } from "../db/schema";
import { PROJECT_COORDINATES, textArray } from "../db/helpers";
import { jsonObjectSql } from "../db/jsonObject";
import { matchPlaceLabel, placeLabel } from "../db/placeLabel";
import { projectFilterConditions, projectFilters, projectModifiedAt } from "../db/projectFilters";

export const slugSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9-]+$/);
const resultsSchema = projectFilters.extend({
  slug: slugSchema,
  page: z.number().int().min(1).max(9999).default(1),
});
const pageSchema = resultsSchema.extend({ slug: slugSchema.optional() });

const countryFields = {
  slug: sql<string>`'in-' || lower(${places.countryCode})`.as("country_slug"),
  name: places.country,
  nameFr: places.countryFr,
  nativeName: places.countryNative,
};

const placeFields = {
  slug: places.slug,
  name: places.name,
  nameFr: places.nameFr,
  nativeName: places.nativeName,
  count: places.projectCount,
};

export async function getPlaceSlugs() {
  const countries = db
    .select({ slug: countryFields.slug })
    .from(places)
    .groupBy(places.countryCode)
    .having(sql`count(*) >= ${minIndexedCountryPlaces}`);
  const rows = await db
    .select({ slug: places.slug })
    .from(places)
    .unionAll(countries)
    .orderBy(places.slug);
  return rows.map((row) => row.slug);
}

async function directoryPage(code: string | null): Promise<PlacesPage | null> {
  if (!code) {
    const countries = await db
      .select({ ...countryFields, count: count() })
      .from(places)
      .groupBy(places.countryCode, places.country, places.countryFr, places.countryNative)
      .orderBy(places.countryCode);
    return { kind: "directory", countries };
  }

  const rows = await db
    .select({ country: countryFields, place: placeFields })
    .from(places)
    .where(eq(places.countryCode, code));
  if (!rows[0]) return null;
  const country = { ...rows[0].country, count: rows.length };
  return { kind: "country", country, places: rows.map((row) => row.place) };
}

const searchSchema = z.object({
  term: z.string().trim().min(1).max(100),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  locale: z.enum(["en", "fr"]).default("en"),
});

async function searchPlaces({ term, offset, locale }: z.output<typeof searchSchema>) {
  const size = 50;
  const query = sql`immutable_search_text(${term})`;
  const positions = [places.name, places.nameFr, places.nativeName].map(
    (name) => sql`strpos(immutable_search_text(${name}), ${query})`,
  );
  const rank = sql`CASE
    WHEN ${query} IN (immutable_search_text(${places.name}), immutable_search_text(${places.nameFr}), immutable_search_text(${places.nativeName})) THEN 0
    WHEN 1 IN (${sql.join(positions, sql`, `)}) THEN 1 ELSE 2 END`;
  const label =
    locale === "fr" ? sql<string>`coalesce(${places.nameFr}, ${places.name})` : places.name;
  const rows = await db
    .select({
      slug: places.slug,
      name: label,
      countrySlug: countryFields.slug,
      nativeName: sql<string | null>`nullif(${places.nativeName}, ${label})`,
    })
    .from(places)
    .where(and(sql`${query} !~ '^[a-z0-9]?$'`, or(...positions.map((pos) => sql`${pos} > 0`))))
    .orderBy(rank, sql`immutable_search_text(${label})`, places.slug)
    .offset(offset)
    .limit(size + 1);
  const hasMore = rows.length > size;
  if (hasMore) rows.pop();
  return { rows, hasMore };
}

async function cityMetadata(slug: string): Promise<CityMetadata | null> {
  const { geom } = adminBoundaries;
  const [row] = await db
    .select({
      place: placeFields,
      country: {
        ...countryFields,
        count: sql<number>`(SELECT count(*)::int FROM place_directory p WHERE p.country_code = ${places.countryCode})`,
      },
      bounds: sql<
        CityMetadata["bounds"]
      >`json_build_array(ST_XMin(${geom}), ST_YMin(${geom}), ST_XMax(${geom}), ST_YMax(${geom}))`,
      west: places.west,
      south: places.south,
      east: places.east,
      north: places.north,
    })
    .from(places)
    .innerJoin(adminBoundaries, eq(places.osmId, adminBoundaries.osmId))
    .where(eq(places.slug, slug));
  if (!row) return null;

  // Outlying islands can put the projects entirely off screen at the boundary's zoom.
  const { west, south, east, north, bounds, place, country } = row;
  const fitProjects =
    east > west &&
    north > south &&
    (bounds[2] - bounds[0] > 3 * (east - west) || bounds[3] - bounds[1] > 3 * (north - south));
  return { place, country, bounds: fitProjects ? [west, south, east, north] : bounds };
}

function matchingProjects(input: z.output<typeof resultsSchema>) {
  const image = db
    .selectDistinctOn([overlays.projectId], {
      projectId: overlays.projectId,
      filename: overlays.filename,
    })
    .from(overlays)
    .where(eq(overlays.status, "approved"))
    .orderBy(overlays.projectId, desc(overlays.updatedAt), desc(overlays.id))
    .as("image");

  return db.$with("matches").as(
    db
      .select({
        id: projects.id,
        slug: projects.slug,
        name: sql<string | null>`nullif(trim(${projects.name}), '')`.as("name"),
        status: sql`${projects.timelineStatus}`.as("status"),
        tag: sql<string | null>`${projects.tags}[1]`.as("tag"),
        size: projects.geometrySizeM,
        modified: projectModifiedAt.as("modified"),
        ...PROJECT_COORDINATES,
        filename: image.filename,
      })
      .from(places)
      .innerJoin(adminBoundaries, eq(places.osmId, adminBoundaries.osmId))
      .innerJoin(projects, sql`ST_Covers(${adminBoundaries.geom}, ${projects.centerCoordinate})`)
      .leftJoin(image, eq(projects.id, image.projectId))
      .where(
        and(
          eq(places.slug, input.slug),
          projects.inProjectIndex,
          input.onlyWithImages ? isNotNull(image.filename) : undefined,
          ...projectFilterConditions({ ...input, statuses: [] }),
        ),
      ),
  );
}

async function cityResults(input: z.output<typeof resultsSchema>): Promise<CityResults | null> {
  const offset = (input.page - 1) * placePageSize;
  const matches = matchingProjects(input);
  // Keep the clickable status breakdown available while narrowing the project list.
  const selected =
    input.statuses.length > 0 ? sql`status = ANY(${textArray(input.statuses)})` : undefined;
  const inactive = sql`status IN ('completed', 'canceled')`;
  const bySize = sql`${matches.size} DESC NULLS LAST, modified DESC, id`;
  const page = db
    .select()
    .from(matches)
    .where(selected)
    .orderBy(
      inactive,
      sql`name IS NULL`,
      sql`row_number() OVER (PARTITION BY lower(name) ORDER BY ${inactive}, ${bySize})`,
      bySize,
    )
    .limit(placePageSize)
    .offset(offset);

  const properties = jsonObjectSql(projects.externalProperties);
  const [results] = await db
    .with(matches)
    .select({
      count: count(),
      statuses: sql<CityResults["statuses"]>`COALESCE((SELECT json_agg(s) FROM (
      SELECT status, count(*) AS count FROM matches GROUP BY status ORDER BY count DESC, status
    ) s), '[]'::json)`,
      projects: sql<CityResults["projects"]>`COALESCE((SELECT json_agg(item) FROM (
      SELECT p.id, p.slug, p.name, p.tag, p.status, p.filename, p.lat, p.lng,
        (SELECT ${properties}->>'opening_date' FROM projects WHERE projects.id = p.id) AS opening
      FROM (${page}) p
    ) item), '[]'::json)`,
    })
    .from(matches)
    .where(selected);
  if (!results || (offset > 0 && offset >= results.count)) return null;
  for (const project of results.projects) project.opening = readDate(project.opening);
  return { ...results, page: input.page, indexable: input.page === 1 && results.count > 0 };
}

export async function getPlacesPage(input: z.input<typeof pageSchema>): Promise<PlacesPage | null> {
  const { slug, ...filters } = pageSchema.parse(input);
  const code = slug ? countryCode(slug) : null;
  if (!slug || code) return filters.page === 1 ? directoryPage(code) : null;
  const [metadata, results] = await Promise.all([
    cityMetadata(slug),
    cityResults({ slug, ...filters }),
  ]);
  return metadata && results ? { kind: "city", ...metadata, ...results } : null;
}

export const placesRouter = router({
  resolveLabel: publicProcedure.input(placeLabel).query(async ({ input }) => {
    const covering = await db
      .select({
        slug: places.slug,
        name: adminBoundaries.name,
        nameEn: adminBoundaries.nameEn,
      })
      .from(adminBoundaries)
      .innerJoin(places, eq(places.osmId, adminBoundaries.osmId))
      .where(
        sql`ST_Covers(${adminBoundaries.geom}, ST_SetSRID(ST_Point(${input.lng}, ${input.lat}), 4326))`,
      );
    return matchPlaceLabel(input, covering);
  }),
  page: publicProcedure.input(pageSchema).query(({ input }) => getPlacesPage(input)),
  results: publicProcedure.input(resultsSchema).query(({ input }) => cityResults(input)),
  search: publicProcedure.input(searchSchema).query(({ input }) => searchPlaces(input)),
});
