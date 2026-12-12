import type { RouterOutput } from "@/client";
import type { Quad } from "@shared/overlayValidation";

export type LatLng = { lat: number; lng: number };

export type MarkerColor = "blue" | "green" | "orange" | "red" | "yellow" | "purple" | "grey";

export type PendingChangeRequest =
  RouterOutput["moderation"]["getPendingSubmissions"]["changeRequests"][number];
export type PositionChangeRequest = Extract<PendingChangeRequest, { fieldName: "corners" }>;

export type LatestContribution = RouterOutput["feed"]["getLatestContributions"]["items"][number];

// API shapes are the source for server data; frontend models normalize tags and add local state.
export type ProjectDetailWire = NonNullable<RouterOutput["project"]["getById"]>;
export type Project = Omit<ProjectDetailWire, "tags"> & { tags: string[] };

export type ContributionImageEntry =
  RouterOutput["project"]["getUsersContributions"]["imagesById"][string];
export type ReviewImage =
  RouterOutput["moderation"]["getPendingSubmissions"]["overlaysById"][string];
export type PublishedImage = RouterOutput["overlay"]["published"][number];
export type PublishedMap = Extract<PublishedImage, { kind: "map" }>;
export type ProjectPreview = PublishedMap["project"];
export type ServerImage = ContributionImageEntry | PublishedImage;

export interface MapUpload {
  kind: "map";
  status: "draft";
  id: string;
  projectId: string;
  file: File;
  imageUrl: string;
  corners: Quad;
  caption: string | null;
  replacesOverlayId?: string;
}

export type MapImage =
  | MapUpload
  | PublishedMap
  | Extract<ContributionImageEntry, { kind: "map" }>
  | (ReviewImage & { kind: "map" });

// Property bag of a vector-tile feature. The MVT wire format carries scalars only, so a list value
// such as `tags` arrives as a JSON string and has to be parsed by the reader.
export type TileProperties = Record<string, string | number | boolean | null>;

export interface NormalizedRect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

// One step in an overlay's edit history. Carries both the footprint corners and the image they
// belong to, so undo/redo restores the right pixels for a step (a crop changes the image, a
// move/resize reuses the same imageUrl string by reference, so position steps cost no extra memory).
// cropRect is the region of the history baseline's original image URL that this step's image
// shows; absent means the full original. It lets each crop re-bake from the original instead of
// the previous crop, so repeated crops stay a single compression generation from the source.
export interface OverlayHistoryState {
  corners: LatLng[];
  imageUrl: string;
  cropRect?: NormalizedRect;
}

export type PanelTab = "explore" | "filter" | "contribute" | "moderation";

// Author identity + spam-detection stats forwarded up the contributor-click chain to UserStatsDialog.
// The counts are optional because list endpoints hydrate them, but map/editor contexts do not.
export interface UserStatsPayload {
  userId: string;
  username?: string | null;
  approvedCount?: number | null;
  rejectedCount?: number | null;
  reportCount?: number;
}
