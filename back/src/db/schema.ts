import {
  pgTable,
  pgView,
  check,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  doublePrecision,
  boolean,
  pgEnum,
  index,
  uniqueIndex,
  char,
  geometry,
  customType,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { APPROVAL_STATUS_VALUES, type TimelineStatus } from "@shared/types/project";
import { jsonObject } from "./jsonObject";

export type { ApprovalStatus, TimelineStatus } from "@shared/types/project";

// Custom column type for PostGIS GeometryCollection.
// Drizzle's built-in geometry() hardcodes getSQLType() to "geometry(point)" and
// cannot represent complex geometry types. This customType declares the correct
// SQL type for DDL generation and provides the right TypeScript data type.
// Reads always use ST_AsGeoJSON(...) SQL expressions; writes always use ST_GeomFromGeoJSON(...).
const geometryCollectionType = customType<{
  data: GeoJSON.GeometryCollection | null;
  driverData: string;
}>({
  dataType() {
    return "geometry(geometrycollection,4326)";
  },
});

// Custom column type for PostGIS MultiPolygon, used for administrative boundary shapes.
// Same rationale as geometryCollectionType: Drizzle's geometry() can't express this SQL type.
// Reads use ST_AsGeoJSON(...); writes use ST_GeomFromGeoJSON(...) / ST_Multi(...).
const multiPolygonType = customType<{
  data: GeoJSON.MultiPolygon | null;
  driverData: string;
}>({
  dataType() {
    return "geometry(multipolygon,4326)";
  },
});

// Custom column type for PostGIS Polygon, used for overlay corner footprints.
// Same rationale as the types above: Drizzle's built-in geometry() ignores the `type`
// option and always emits "geometry(point,...)", so a polygon column must be declared here.
// Reads use ST_DumpPoints(...); writes use ST_MakePolygon(...).
const polygonType = customType<{
  data: GeoJSON.Polygon | null;
  driverData: string;
}>({
  dataType() {
    return "geometry(polygon,4326)";
  },
});

export const approvalStatusEnum = pgEnum("approval_status", APPROVAL_STATUS_VALUES);

// Exported so drizzle-kit collects it; unexported pgEnum declarations are invisible to the
// migration generator, which then reads the type as dropped.
export const changeRequestStatusEnum = pgEnum("change_request_status", [
  "pending",
  "approved",
  "rejected",
  "conflicted",
]);

export type ChangeRequestStatus = (typeof changeRequestStatusEnum.enumValues)[number];

export type EntityType = "project" | "overlay";

// Import sources table for tracking external data origins (OSM, city datasets, etc.)
export const importSources = pgTable(
  "import_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: text("slug").unique().notNull(), // e.g., "osm_germany", "osm_france"
    name: text("name").notNull(), // Display name: "OpenStreetMap Germany"
    type: text("type").notNull(), // "osm", "citydata", etc.
    urlTemplate: text("url_template"), // e.g., "https://www.openstreetmap.org/{id}"
    attribution: text("attribution"), // e.g., "(c) OpenStreetMap contributors"
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }), // When last import completed
    lastSyncStartedAt: timestamp("last_sync_started_at", { withTimezone: true }), // For pruning stale data
    enabled: boolean("enabled").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("idx_import_sources_type").on(table.type)],
);

// Application users, shared with Better Auth.
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").unique().notNull(),
  username: text("username").unique(),
  image: text("image"),
  role: text("role").default("user"), // Role can be 'user', 'admin', etc.
  emailVerified: boolean("email_verified").default(false).notNull(),
  // Moderation stats for spam prevention - tracks approval/rejection counts across all entity types
  approvedCount: integer("approved_count").default(0).notNull(),
  rejectedCount: integer("rejected_count").default(0).notNull(),
  // Soft ban fields for spam/abuse prevention
  banned: boolean("banned").default(false).notNull(),
  bannedAt: timestamp("banned_at", { withTimezone: true }),
  bannedBy: uuid("banned_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  banReason: text("ban_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

// Better Auth accounts: linked provider identities and email/password credentials.
export const oauthAccounts = pgTable(
  "oauth_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" })
      .notNull(),
    provider: text("provider").notNull(), // "credential", "google", "osm", ...
    providerAccountId: text("provider_account_id").notNull(), // the provider's unique user id
    password: text("password"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("idx_oauth_accounts_provider_account").on(table.provider, table.providerAccountId),
    index("idx_oauth_accounts_user_id").on(table.userId),
  ],
);

// Sessions table for database-backed session storage
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    token: text("token").unique().notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  // eslint-disable-next-line eslint/no-shadow
  (sessions) => [
    index("idx_sessions_expires_at").on(sessions.expiresAt),
    index("idx_sessions_user_id").on(sessions.userId), // Index for cleanup queries
  ],
);

// Better Auth owns email/reset tokens and transient OAuth authorization state.
export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_auth_verifications_identifier").on(table.identifier)],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name"), // Nullable: OSM-imported projects may lack a name
    slug: text("slug").unique(), // Nullable: generated from name
    // Timeline status - project lifecycle stage
    timelineStatus: text("timeline_status").$type<TimelineStatus>().default("proposed").notNull(),
    importSourceId: uuid("import_source_id")
      .notNull()
      .references(() => importSources.id),
    externalId: text("external_id").notNull(),
    externalProperties: jsonObject("external_properties"),
    externalLastModified: timestamp("external_last_modified", { withTimezone: true }), // When source data was last modified (e.g., osm_last_modified)
    externalRevision: text("external_revision"),
    lastImportedAt: timestamp("last_imported_at", { withTimezone: true }), // For pruning stale imports
    // srid omitted (see overlays.centroid): values are SRID 4326, column typmod is unconstrained.
    centerCoordinate: geometry("center_coordinate", { type: "point", mode: "xy" }).notNull(),
    geometry: geometryCollectionType("geometry").notNull(), // PostGIS GeometryCollection for project shapes (lines + polygons)
    geometrySizeM: doublePrecision("geometry_size_m"), // Shape extent in meters: traced length or perimeter, capped by the bounding box. Computed after import.
    tags: text("tags").array(), // Project category tags (e.g. 'tram', 'rail', 'bike')
    inProjectIndex: boolean("in_project_index").default(true).notNull(),
    indexable: boolean("indexable").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check("projects_external_id_present", sql`btrim(${table.externalId}) <> ''`),
    check(
      "projects_shape_present",
      sql`NOT ST_IsEmpty(${table.geometry}) AND ST_Dimension(${table.geometry}) >= 1`,
    ),
    index("idx_projects_timeline_status").on(table.timelineStatus),
    index("idx_projects_external_id").on(table.externalId),
    index("idx_projects_last_imported").on(table.lastImportedAt),
    index("idx_projects_external_last_modified").on(table.externalLastModified), // For filtering stale imported data
    index("idx_projects_feed_recency").on(
      sql`COALESCE(${table.externalLastModified}, ${table.updatedAt})`,
      table.id,
    ),
    // Partial: the sitemap and SEO lookups only ever scan indexable rows (~4.5k of ~500k).
    index("idx_projects_indexable")
      .on(table.slug)
      .where(sql`${table.indexable} = true`),
    index("idx_projects_center_coordinate").using("gist", table.centerCoordinate),
    index("idx_projects_geometry").using("gist", table.geometry),
    // Low-zoom tiles query geometries above these size thresholds.
    index("idx_projects_geometry_100k")
      .using("gist", table.geometry)
      .where(sql`${table.geometrySizeM} >= 100000`),
    index("idx_projects_geometry_50k")
      .using("gist", table.geometry)
      .where(sql`${table.geometrySizeM} >= 50000`),
    index("idx_projects_geometry_10k")
      .using("gist", table.geometry)
      .where(sql`${table.geometrySizeM} >= 10000`),
    index("idx_projects_tags").using("gin", table.tags),
    // Unique constraint for external data - prevents duplicate imports from same source
    uniqueIndex("idx_projects_source_external").on(table.importSourceId, table.externalId),
  ],
);

export const overlays = pgTable(
  "overlays",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    filename: text("filename").notNull(),
    caption: text("caption"),
    status: approvalStatusEnum("status").default("pending").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onUpdate: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    replacesOverlayId: uuid("replaces_overlay_id"), // Reference to the overlay this replaces (set by user during upload)
    replacedByOverlayId: uuid("replaced_by_overlay_id"), // Reference to the overlay that replaced this one (set by moderator during approval)

    // 'map' = georeferenced image placed on the map (has corners/centroid).
    // 'render' = a non-georeferenced project image (artist's impression); corners/centroid are null.
    kind: text("kind").$type<"map" | "render">().default("map").notNull(),

    // Null for renders, which are not placed on the map.
    corners: polygonType("corners"),
    // srid omitted: the column typmod is unconstrained (srid 0); values are stored as
    // SRID 4326 via ST_SetSRID in overlay writes. Declaring srid here would emit
    // "geometry(point,4326)" and force a no-op typmod rewrite.
    centroid: geometry("centroid", { type: "point", mode: "xy" }),

    version: integer("version").default(1).notNull(), // Version for optimistic locking during moderation
    rejectionReason: text("rejection_reason"), // Moderator-selected reason when rejecting (NULL for approved/pending)
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("idx_overlays_status").on(table.status),
    index("idx_overlays_author_id").on(table.authorId),
    index("idx_overlays_project").on(table.projectId),
    index("idx_overlays_replaces").on(table.replacesOverlayId),
    index("idx_overlays_kind").on(table.kind),
    index("idx_overlays_corners").using("gist", table.corners),
    uniqueIndex("idx_overlays_active_render_per_project")
      .on(table.projectId, table.status)
      .where(sql`${table.kind} = 'render' AND ${table.status} IN ('approved', 'pending')`),
  ],
);

export const archivedProjectImages = pgTable(
  "archived_project_images",
  {
    id: uuid("id").primaryKey(),
    filename: text("filename").notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    originalProject: jsonb("original_project").notNull(),
    image: jsonb("image").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_archived_project_images_filename").on(table.filename)],
);

// Keep a URL reserved even when a boundary temporarily falls below directory thresholds.
export const placeSlugs = pgTable("place_slugs", {
  osmId: text("osm_id").primaryKey(),
  slug: text("slug").notNull().unique(),
});

export const placeDirectory = pgView("place_directory", {
  osmId: text("osm_id").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  nameFr: text("name_fr"),
  nativeName: text("native_name").notNull(),
  countryCode: char("country_code", { length: 3 }).notNull(),
  country: text("country").notNull(),
  countryFr: text("country_fr"),
  countryNative: text("country_native"),
  projectCount: integer("project_count").notNull(),
  west: doublePrecision("west").notNull(),
  east: doublePrecision("east").notNull(),
  south: doublePrecision("south").notNull(),
  north: doublePrecision("north").notNull(),
}).existing();

// Administrative boundaries (country/state/city/neighborhood) imported from OSM.
export const adminBoundaries = pgTable(
  "admin_boundaries",
  {
    osmId: text("osm_id").primaryKey(),
    adminLevel: integer("admin_level").notNull(), // OSM admin_level: 2=country, 4=state, 6=county, 8=city, 10=neighborhood
    parentId: text("parent_id").references((): AnyPgColumn => adminBoundaries.osmId, {
      onDelete: "set null",
      onUpdate: "cascade",
    }), // Smallest containing boundary one level up; computed at import via containment
    name: text("name").notNull(), // OSM `name` tag (usually the local-language name)
    nameEn: text("name_en"), // OSM `name:en` tag
    names: jsonb("names"), // All `name:*` tag variants, keyed by language code
    countryCode: char("country_code", { length: 3 }), // ISO 3166-1 alpha-3, denormalized for filtering
    geom: multiPolygonType("geom"), // Simplified boundary polygon, GIST indexed for containment
    externalLastModified: timestamp("external_last_modified", { withTimezone: true }), // OSM last-edit timestamp
    lastImportedAt: timestamp("last_imported_at", { withTimezone: true }), // For pruning stale boundaries
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("idx_admin_boundaries_admin_level").on(table.adminLevel),
    index("idx_admin_boundaries_parent").on(table.parentId),
    index("idx_admin_boundaries_country").on(table.countryCode),
    index("idx_admin_boundaries_geom").using("gist", table.geom),
    // Match the normalization used by location search; the function is defined in migrations.
    index("idx_admin_boundaries_name_trgm").using(
      "gin",
      sql`immutable_search_text(${table.name}) gin_trgm_ops`,
    ),
    index("idx_admin_boundaries_name_en_trgm").using(
      "gin",
      sql`immutable_search_text(coalesce(${table.nameEn}, '')) gin_trgm_ops`,
    ),
    index("idx_admin_boundaries_names_trgm").using(
      "gin",
      sql`immutable_search_text(coalesce(${table.names}::text, '')) gin_trgm_ops`,
    ),
  ],
);

export const changeRequests = pgTable(
  "change_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    entityType: text("entity_type").$type<EntityType>().notNull(),
    entityId: uuid("entity_id").notNull(),
    fieldName: text("field_name").notNull(),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"), // Nullable: null is a valid new value (e.g. clearing a geometry field)
    changeReason: text("change_reason"),
    status: changeRequestStatusEnum("status").default("pending").notNull(),
    requestedBy: uuid("requested_by").references(() => users.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    index("idx_change_requests_entity").on(table.entityType, table.entityId),
    index("idx_change_requests_requested_by").on(table.requestedBy),
    index("idx_change_requests_status").on(table.status),
  ],
);

export const changeHistory = pgTable(
  "change_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    changeRequestId: uuid("change_request_id").references(() => changeRequests.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    entityType: text("entity_type").$type<EntityType>().notNull(),
    entityId: uuid("entity_id").notNull(),
    fieldName: text("field_name").notNull(),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"), // Nullable: mirrors change_requests.new_value
    changedBy: uuid("changed_by").references(() => users.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    approvedBy: uuid("approved_by").references(() => users.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    appliedAt: timestamp("applied_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index("idx_change_history_entity").on(table.entityType, table.entityId),
    index("idx_change_history_request").on(table.changeRequestId),
  ],
);

// Attribution index for every file written by the upload endpoint, recorded before the bytes hit
// disk. An upload exists on disk from the moment it is stored, but an overlay row only appears if
// the user goes on to submit; without this table those in-between files have no owner, so they
// escape the per-user pending storage quota and no cleanup path can ever find them.
export const uploadedFiles = pgTable(
  "uploaded_files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Compressed image filename, joined against overlays.filename to find the submission (if any).
    filename: text("filename").notNull(),
    // Retained pre-compression source; null when the original could not be written.
    originalFilename: text("original_filename"),
    uploaderId: uuid("uploader_id")
      .references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("idx_uploaded_files_filename").on(table.filename),
    index("idx_uploaded_files_uploader").on(table.uploaderId),
    index("idx_uploaded_files_created_at").on(table.createdAt),
  ],
);

// Config table for application-wide settings (single row with id=1)
export const config = pgTable("config", {
  id: integer("id").primaryKey().default(1),
  infoMessage: text("info_message"), // Optional info message to display at top of website
  reportThreshold: integer("report_threshold").default(2).notNull(), // Number of moderator reports before user is blocked
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

// User reports table for spam prevention
// Tracks which moderators have reported which users
// Rules: 1 report = hide for that moderator, 2+ reports = warning for all, 3+ or admin = global hide
export const userReports = pgTable(
  "user_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reportedUserId: uuid("reported_user_id")
      .references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" })
      .notNull(),
    reportedBy: uuid("reported_by")
      .references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" })
      .notNull(),
    reason: text("reason"), // Optional reason for the report
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_user_reports_reported_user").on(table.reportedUserId),
    index("idx_user_reports_reported_by").on(table.reportedBy),
  ],
);

// Tombstones for hard-deleted projects, written by the OSM prune step immediately before deletion.
// A minimal record (not a full copy) so the SEO route can answer HTTP 410 for a public URL whose
// project is gone, and the SPA can center the map on the last known location.
export const deletedProjects = pgTable(
  "deleted_projects",
  {
    slug: text("slug").primaryKey(), // Matches the deleted project's permanent slug
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    status: text("status").$type<"completed" | "removed">().default("removed").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_deleted_projects_deleted_at").on(table.deletedAt)],
);
