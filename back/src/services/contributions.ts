import { and, eq, exists, inArray, or } from "drizzle-orm";
import type { DatabaseExecutor } from "../database";
import { getMyChangeRequests, supportedOverlayChange } from "../db/changeRequests";
import {
  OVERLAY_COLUMNS,
  OVERLAY_MODERATION_COLUMNS,
  type buildOverlayModerationQuery,
  type fetchMapOverlaysById,
} from "../db/helpers";
import { changeRequests, overlays, users } from "../db/schema";

type Image = Awaited<ReturnType<typeof buildOverlayModerationQuery>>[number];
type Request = Awaited<ReturnType<typeof getMyChangeRequests>>[number];
type Placement = Pick<
  Awaited<ReturnType<typeof fetchMapOverlaysById>>[number],
  "corners" | "centroid" | "createdAt"
>;
type ContributionImage = Omit<Image, "kind"> & {
  lastReview?: "approved" | "rejected";
} & (
    | { kind: "render" }
    | {
        kind: "map";
        requests: Request[];
        placement: (Placement & { ownPending: boolean }) | null;
      }
  );

export async function getContributionImages(
  database: DatabaseExecutor,
  userId: string,
  imageIds?: string[],
): Promise<Record<string, ContributionImage>> {
  if (imageIds?.length === 0) return {};

  const personalRequests = database
    .select({ id: changeRequests.id })
    .from(changeRequests)
    .where(
      and(
        eq(changeRequests.requestedBy, userId),
        supportedOverlayChange,
        eq(changeRequests.entityId, overlays.id),
      ),
    );
  const [images, requests] = await Promise.all([
    database
      .select({
        ...OVERLAY_MODERATION_COLUMNS,
        corners: OVERLAY_COLUMNS.corners,
        centroid: OVERLAY_COLUMNS.centroid,
        createdAt: overlays.createdAt,
      })
      .from(overlays)
      .leftJoin(users, eq(overlays.authorId, users.id))
      .where(
        and(
          or(eq(overlays.authorId, userId), exists(personalRequests)),
          imageIds && inArray(overlays.id, imageIds),
        ),
      ),
    getMyChangeRequests(database, userId, imageIds && inArray(changeRequests.entityId, imageIds)),
  ]);

  const reviewed = new Map<string, "approved" | "rejected">();
  const openByImage = new Map<string, Request[]>();
  for (const request of requests) {
    if (request.status === "approved" || request.status === "rejected") {
      reviewed.set(request.entityId, request.status);
    } else {
      const open = openByImage.get(request.entityId) ?? [];
      open.push(request);
      openByImage.set(request.entityId, open);
    }
  }

  const imagesById: Record<string, ContributionImage> = {};
  for (const { kind, corners, centroid, createdAt, ...image } of images) {
    const row = { ...image, lastReview: reviewed.get(image.id) };
    if (kind === "render") {
      imagesById[image.id] = { ...row, kind };
      continue;
    }
    const ownPending = image.status === "pending" && image.authorId === userId;
    imagesById[image.id] = {
      ...row,
      kind,
      requests: openByImage.get(image.id) ?? [],
      placement:
        image.status === "approved" || ownPending
          ? { corners, centroid, createdAt, ownPending }
          : null,
    };
  }
  return imagesById;
}
