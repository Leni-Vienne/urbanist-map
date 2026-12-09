ALTER TABLE "projects" DROP CONSTRAINT "projects_admin_boundary_id_admin_boundaries_osm_id_fk";--> statement-breakpoint
DROP INDEX "idx_projects_admin_boundary";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "moderated_countries";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "country_code";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "admin_boundary_id";