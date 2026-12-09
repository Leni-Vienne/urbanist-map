import { overlayChangeFieldSchema } from "@shared/validation/schemas";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { DatabaseExecutor } from "../database";
import { changeRequests, overlays, users, userReports } from "./schema";

export const supportedOverlayChange = and(
  eq(changeRequests.entityType, "overlay"),
  inArray(changeRequests.fieldName, overlayChangeFieldSchema.options),
);

// Common select fields for change requests with user info
const changeRequestSelectFields = {
  id: changeRequests.id,
  entityType: changeRequests.entityType,
  entityId: changeRequests.entityId,
  fieldName: changeRequests.fieldName,
  oldValue: changeRequests.oldValue,
  newValue: changeRequests.newValue,
  changeReason: changeRequests.changeReason,
  status: changeRequests.status,
  requestedBy: changeRequests.requestedBy,
  requestedByUsername: users.username,
  requestedByReportCount:
    sql<number>`(SELECT COUNT(DISTINCT ${userReports.reportedBy})::int FROM ${userReports} WHERE ${userReports.reportedUserId} = ${changeRequests.requestedBy})`.as(
      "requestedByReportCount",
    ),
  createdAt: changeRequests.createdAt,
} as const;

export async function getMyChangeRequests(database: DatabaseExecutor, userId: string, scope?: SQL) {
  const rows = await database
    .select(changeRequestSelectFields)
    .from(changeRequests)
    .innerJoin(overlays, eq(changeRequests.entityId, overlays.id))
    .leftJoin(users, eq(changeRequests.requestedBy, users.id))
    .where(
      and(
        eq(changeRequests.requestedBy, userId),
        supportedOverlayChange,
        eq(overlays.kind, "map"),
        scope,
      ),
    )
    .orderBy(changeRequests.createdAt);

  return rows.map((change) =>
    Object.assign({}, change, { hasConflict: change.status === "conflicted" }),
  );
}
