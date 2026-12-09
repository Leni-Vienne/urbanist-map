import type { RouterOutput } from "@/client";
import type { ApprovalStatus } from "@shared/types/project";
import type { OverlayFieldName } from "@shared/validation/schemas";
import type { OverlayHistory } from "@/services/overlay/overlayHistory";
import type { buildOwnOverlayProposal } from "@shared/overlayProposal";

export type LatLng = { lat: number; lng: number };

export type MarkerColor = "blue" | "green" | "orange" | "red" | "yellow" | "purple" | "grey";

export type PendingChangeRequestWire =
  RouterOutput["moderation"]["getPendingSubmissions"]["changeRequests"][0];

export type PendingChangeRequest = Omit<PendingChangeRequestWire, "fieldName" | "entityType"> & {
  entityType: "overlay";
  fieldName: OverlayFieldName;
};

export type LatestContribution = RouterOutput["feed"]["getLatestContributions"]["items"][number];

// API shapes are the source for server data; frontend models normalize tags and add local state.
export type ProjectDetailWire = NonNullable<RouterOutput["project"]["getById"]>;
type ProjectMetadata = Pick<ProjectDetailWire, "slug" | "boundaryPath" | "importSource">;
export type ProjectWire = Omit<
  ProjectDetailWire,
  keyof ProjectMetadata | "render" | "mapOverlays"
> &
  Partial<ProjectMetadata>;
export type Project = Omit<ProjectWire, "tags"> & { tags: string[] };

// Wire format from backend API - derived automatically from tRPC route output
type ApiOverlayData = Omit<RouterOutput["overlay"]["getOverlay"], "ownRequests" | "projectName">;

// Frontend overlay data type - extends API type with:
// - null status for local overlays not yet submitted to the backend
// - optional fields that are absent on locally-constructed overlays
export type OverlayData = Omit<ApiOverlayData, "status" | "corners" | "kind" | "projectId"> & {
  status: ApprovalStatus | null;
  projectId: string | null;
  // The published or original corners, or null until placement is available.
  baselineCorners: LatLng[] | null;
  // The immutable backend/approved caption, copied from the wire `caption` at ingest and never
  // overwritten by edits (the mirror of baselineCorners). The live edited caption stays on `caption`.
  baselineCaption: string | null;
  // The current user's own open proposal, absent when none exists. Missing fields are unchanged;
  // caption: null clears the caption. Never another requester's proposal, in any mode.
  ownProposal?: ReturnType<typeof buildOwnOverlayProposal>;
};

export type BackendOverlayData = OverlayData & {
  status: ApprovalStatus;
  projectId: string;
};

type RuntimeOverlayCore = Pick<
  OverlayData,
  "id" | "filename" | "caption" | "status" | "projectId" | "baselineCorners" | "baselineCaption"
>;

export type RuntimeOverlayData = RuntimeOverlayCore &
  Partial<Omit<OverlayData, keyof RuntimeOverlayCore>>;

// Property bag of a vector-tile feature. The MVT wire format carries scalars only, so a list value
// such as `tags` arrives as a JSON string and has to be parsed by the reader.
export type TileProperties = Record<string, string | number | boolean | null>;

// Public placement shared by vector tiles and Explore. Editing requires the full overlay detail.
export interface TileOverlayData {
  id: string;
  version?: number;
  filename: string;
  caption: string | null;
  status: "approved";
  projectId: string | null;
  baselineCorners: LatLng[];
  baselineCaption: string | null;
}

// A render is a project-level image: no map footprint, no change requests, one visible per
// project. It is deliberately not an Overlay, whose lifecycle is placement and editing.
export interface ProjectRender {
  kind: "render";
  id: string;
  projectId: string;
  filename: string;
  status: ApprovalStatus;
  version?: number;
  authorId?: string | null;
  updatedAt?: Date;
}

// A normalized sub-rectangle of an image, u left->right, v top->bottom, each in [0, 1].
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

export type OverlayObject = RuntimeOverlayData & {
  imageUrl: string;

  // The first committed move, resize, or crop creates the history.
  history?: OverlayHistory;
  // Explicit viewing choice; staged edits are determined by history, not a separate flag.
  showApprovedPosition: boolean;
};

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

// Wire shape of an overlay row as the contribution/moderation endpoints return it.
export type ContributionImageEntry =
  RouterOutput["project"]["getUsersContributions"]["imagesById"][string];

type BackendOverlayMetadata = Omit<ContributionImageEntry, "placement" | "requests">;

// List-metadata overlay: the lightweight overlay shape used by My Contributions and Moderation
// (OverlayObject is the heavier map/editor runtime overlay). Core fields are present in every
// context; the grouped optionals are hydrated only by specific endpoints.
export type Overlay = Omit<
  BackendOverlayMetadata,
  "status" | "authorUsername" | "authorApprovedCount" | "authorRejectedCount"
> & {
  // null for local overlays not yet submitted to the backend
  status: ApprovalStatus | null;
  // data URL or server URL used to render the thumbnail; absent until the image is uploaded
  imageUrl?: string;

  // Author display + spam-detection stats, populated by moderation/contribution endpoints.
  authorUsername?: string | null;
  authorApprovedCount?: number | null;
  authorRejectedCount?: number | null;
  // Number of reports for this overlay's author, populated only by moderation getPendingSubmissions.
  authorReportCount?: number;
};

export type ProjectPanelOverlay = Pick<
  Overlay,
  "id" | "caption" | "filename" | "status" | "projectId" | "imageUrl"
> &
  Partial<Overlay>;
