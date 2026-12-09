LOCK TABLE overlays IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
WITH kept AS (
  SELECT DISTINCT ON (project_id, status) id, project_id, status
  FROM overlays
  WHERE kind = 'render' AND status IN ('approved', 'pending')
  ORDER BY project_id, status, updated_at DESC, id
)
UPDATE overlays image
SET status = CASE WHEN kept.status = 'approved' THEN 'replaced' ELSE 'rejected' END::approval_status,
    replaced_by_overlay_id = CASE WHEN kept.status = 'approved' THEN kept.id END,
    version = image.version + 1,
    updated_at = NOW()
FROM kept
WHERE image.project_id = kept.project_id
  AND image.kind = 'render'
  AND image.status = kept.status
  AND image.id <> kept.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_overlays_active_render_per_project" ON "overlays" ("project_id","status") WHERE "kind" = 'render' AND "status" IN ('approved', 'pending');
