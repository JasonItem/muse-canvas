ALTER TABLE canvases ADD COLUMN last_opened_at INTEGER;
--> statement-breakpoint
UPDATE canvases SET last_opened_at = updated_at;
