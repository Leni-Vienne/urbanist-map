import { and, eq, exists, inArray, or } from "drizzle-orm";
import type { DatabaseExecutor } from "../database";
import { getMyChangeRequests, supportedOverlayChange } from "../db/changeRequests";
import { OVERLAY_COLUMNS, type buildOverlayQuery } from "../db/helpers";
import { changeRequests, overlays } from "../db/schema";

type Image = Awaited<ReturnType<typeof buildOverlayQuery>>[number];
type Request = Awaited<ReturnType<typeof getMyChangeRequests>>[number];
type ContributionImage = Omit<Image, "kind" | "corners" | "caption" | "replacesOverlayId"> & {
  lastReview?: "approved" | "rejected";
  rejectionReason: string | null;
} & (
    | { kind: "render" }
    | {
        kind: "map";
        caption: string | null;
        replacesOverlayId: string | null;
        requests: Request[];
        corners: Image["corners"] | null;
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
      .select({ ...OVERLAY_COLUMNS, rejectionReason: overlays.rejectionReason })
      .from(overlays)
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
  for (const { kind, corners, caption, replacesOverlayId, ...image } of images) {
    const row = { ...image, lastReview: reviewed.get(image.id) };
    if (kind === "render") {
      imagesById[image.id] = { ...row, kind };
      continue;
    }
    const ownPending = image.status === "pending" && image.authorId === userId;
    imagesById[image.id] = {
      ...row,
      kind,
      caption,
      replacesOverlayId,
      requests: openByImage.get(image.id) ?? [],
      corners: image.status === "approved" || ownPending ? corners : null,
    };
  }
  return imagesById;
}
