ALTER TABLE listing_details ADD COLUMN photo_key TEXT;
--> statement-breakpoint
CREATE TABLE store_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
