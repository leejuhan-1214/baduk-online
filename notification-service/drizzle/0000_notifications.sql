CREATE TABLE IF NOT EXISTS baduk_entities (
  kind TEXT NOT NULL, entity_id TEXT NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(kind,entity_id,part)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS push_routes (
  device TEXT PRIMARY KEY, channel TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL, last_move INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS push_routes_channel ON push_routes(channel);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS push_routes_age ON push_routes(updated_at);
