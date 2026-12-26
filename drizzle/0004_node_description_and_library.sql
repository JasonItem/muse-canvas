ALTER TABLE nodes ADD COLUMN description text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE nodes ADD COLUMN source_kind text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE nodes ADD COLUMN source_ref text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE nodes ADD COLUMN library_item_id integer;
--> statement-breakpoint
UPDATE nodes SET description = content WHERE type IN ('image', 'result') AND description = '';
--> statement-breakpoint
CREATE TABLE library_items (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  category text NOT NULL,
  code text NOT NULL,
  title text NOT NULL,
  description text DEFAULT '' NOT NULL,
  source_path text NOT NULL,
  thumb_blob_key text,
  source_size integer DEFAULT 0 NOT NULL,
  source_mtime_ms integer DEFAULT 0 NOT NULL,
  created_at integer NOT NULL,
  updated_at integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX library_items_category_code_idx ON library_items (category, code);
