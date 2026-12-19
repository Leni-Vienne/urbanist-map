import { sql } from "drizzle-orm";
import type { Database } from "../database";

export function refreshPlaceDirectory(db: Database) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY place_candidates`);
    await tx.execute(sql`SELECT assign_place_slugs()`);
  });
}
