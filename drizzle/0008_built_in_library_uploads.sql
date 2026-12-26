ALTER TABLE library_items ADD COLUMN original_blob_key text;
--> statement-breakpoint
ALTER TABLE library_items ADD COLUMN media_mime text;
--> statement-breakpoint
CREATE TABLE library_meta (
  key text PRIMARY KEY,
  value text NOT NULL
);
