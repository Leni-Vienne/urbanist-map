import * as z from "zod";
import { publicProcedure, router, TRPCError } from "../trpc";
import { searchBoundaries } from "../db/boundarySearch";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "../database";
import { countAlphanumeric, MIN_LOCATION_SEARCH_ALNUM } from "@shared/locationSearch";
import {
  selectBoundaryLevels,
  type BoundaryLevels,
  type BoundaryPathEntry,
} from "@shared/types/boundary";

const searchBoundariesNearLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  search: z.string().min(1).max(100),
  limit: z.number().min(1).max(25).default(10),
});

async function resolveAncestors(
  tx: Transaction,
  osmIds: string[],
): Promise<Map<string, BoundaryLevels>> {
  const byRoot = new Map<string, BoundaryLevels>();
  if (osmIds.length === 0) return byRoot;

  const idList = sql.join(
    osmIds.map((id) => sql`${id}`),
    sql`, `,
  );

  const rows = await tx.execute<{
    root_id: string;
    admin_level: number;
    name: string;
    name_en: string | null;
    names: Record<string, string> | null;
  }>(sql`
    WITH RECURSIVE chain AS (
      SELECT osm_id AS root_id, osm_id, parent_id, admin_level, name, name_en, names, 1 AS depth
      FROM admin_boundaries
      WHERE osm_id IN (${idList})
      UNION ALL
      SELECT c.root_id, ab.osm_id, ab.parent_id, ab.admin_level, ab.name, ab.name_en, ab.names, c.depth + 1
      FROM admin_boundaries ab
      JOIN chain c ON ab.osm_id = c.parent_id
      WHERE c.depth < 12
    )
    SELECT root_id, admin_level, name, name_en, names FROM chain
  `);

  const paths = new Map<string, BoundaryPathEntry[]>();
  for (const row of rows) {
    const path = paths.get(row.root_id) ?? [];
    path.push({
      name: row.name,
      nameEn: row.name_en,
      names: row.names,
      adminLevel: row.admin_level,
    });
    paths.set(row.root_id, path);
  }
  for (const [id, path] of paths) byRoot.set(id, selectBoundaryLevels(path));

  return byRoot;
}

export const boundariesRouter = router({
  searchBoundariesNearLocation: publicProcedure
    .input(searchBoundariesNearLocationSchema)
    .query(async ({ input }) => {
      try {
        const search = input.search.trim();
        if (countAlphanumeric(search) < MIN_LOCATION_SEARCH_ALNUM) return [];

        return await db.transaction(async (tx) => {
          // Recursive row estimates trigger hundreds of milliseconds of JIT compilation even for a handful of matches.
          await tx.execute(sql`SET LOCAL jit = off`);
          const matches = await searchBoundaries(tx, { ...input, search });
          const ancestors = await resolveAncestors(
            tx,
            matches.map((m) => m.osmId),
          );
          return matches.map((m) => {
            const a = ancestors.get(m.osmId);
            return Object.assign({}, m, {
              city: a?.city ?? null,
              state: a?.state ?? null,
              country: a?.country ?? null,
            });
          });
        });
      } catch (error) {
        console.error("Error searching boundaries near location:", error);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to search boundaries near location",
        });
      }
    }),
});
