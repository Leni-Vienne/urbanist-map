CREATE TABLE "archived_project_images" (
	"id" uuid PRIMARY KEY,
	"filename" text NOT NULL,
	"author_id" uuid,
	"original_project" jsonb NOT NULL,
	"image" jsonb NOT NULL,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
LOCK TABLE projects, overlays IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TEMP TABLE retired_project_ids ON COMMIT DROP AS
SELECT p.id
FROM projects p LEFT JOIN import_sources s ON s.id = p.import_source_id
WHERE s.type IS DISTINCT FROM 'osm'
   OR NULLIF(btrim(p.external_id), '') IS NULL
   OR p.geometry IS NULL OR ST_IsEmpty(p.geometry) OR ST_Dimension(p.geometry) < 1
   OR p.center_coordinate IS NULL;
--> statement-breakpoint
INSERT INTO archived_project_images (id, filename, author_id, image, original_project)
SELECT o.id, o.filename, o.author_id,
  to_jsonb(o) - ARRAY['id', 'filename', 'author_id', 'project_id'],
  jsonb_build_object('id', p.id, 'name', p.name, 'slug', p.slug,
    'external_id', p.external_id, 'import_source_id', p.import_source_id,
    'external_properties', p.external_properties)
FROM overlays o
LEFT JOIN projects p ON p.id = o.project_id
WHERE o.project_id IS NULL OR o.project_id IN (SELECT id FROM retired_project_ids);
--> statement-breakpoint
INSERT INTO deleted_projects (slug, lat, lng, status)
SELECT p.slug, p.lat, p.lng, 'removed'
FROM projects p JOIN retired_project_ids retired ON retired.id = p.id
WHERE p.slug IS NOT NULL AND p.status = 'approved'
ON CONFLICT (slug) DO UPDATE
  SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, status = EXCLUDED.status, deleted_at = NOW();
--> statement-breakpoint
DELETE FROM overlays WHERE id IN (SELECT id FROM archived_project_images);
--> statement-breakpoint
DELETE FROM projects WHERE id IN (SELECT id FROM retired_project_ids);
--> statement-breakpoint
UPDATE projects SET external_revision = NULL WHERE import_locked_at IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "overlays" DROP CONSTRAINT "overlays_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_owner_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_import_source_id_import_sources_id_fk";--> statement-breakpoint
DROP INDEX "idx_projects_status";--> statement-breakpoint
DROP INDEX "idx_projects_owner_id";--> statement-breakpoint
DROP INDEX "idx_projects_feed_imported_recency";--> statement-breakpoint
DROP INDEX "idx_projects_feed_direct_recency";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "owner_id";--> statement-breakpoint
DROP INDEX "idx_projects_geometry_10k";--> statement-breakpoint
DROP INDEX "idx_projects_geometry_50k";--> statement-breakpoint
DROP INDEX "idx_projects_geometry_100k";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "version";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "rejection_reason";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "detached_at";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "import_locked_at";--> statement-breakpoint
ALTER TABLE "overlays" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "lat";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "lng";--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "center_coordinate" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "geometry" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "import_source_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "external_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_projects_geometry_100k" ON "projects" USING gist ("geometry") WHERE "geometry_size_m" >= 100000;--> statement-breakpoint
CREATE INDEX "idx_projects_geometry_50k" ON "projects" USING gist ("geometry") WHERE "geometry_size_m" >= 50000;--> statement-breakpoint
CREATE INDEX "idx_projects_geometry_10k" ON "projects" USING gist ("geometry") WHERE "geometry_size_m" >= 10000;--> statement-breakpoint
CREATE INDEX "idx_archived_project_images_filename" ON "archived_project_images" ("filename");--> statement-breakpoint
CREATE INDEX "idx_projects_feed_recency" ON "projects" (COALESCE("external_last_modified", "updated_at"),"id");--> statement-breakpoint
ALTER TABLE "archived_project_images" ADD CONSTRAINT "archived_project_images_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "overlays" ADD CONSTRAINT "overlays_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_import_source_id_import_sources_id_fkey" FOREIGN KEY ("import_source_id") REFERENCES "import_sources"("id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_external_id_present" CHECK (btrim("external_id") <> '');--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_shape_present" CHECK (NOT ST_IsEmpty("geometry") AND ST_Dimension("geometry") >= 1);