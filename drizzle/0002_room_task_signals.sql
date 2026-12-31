CREATE TABLE task_signals (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE signal_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
